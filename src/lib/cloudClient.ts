import { AuthChangeEvent, createClient, Session, SupabaseClient } from '@supabase/supabase-js';
import {
  Album,
  CloudDeviceEntry,
  CloudFile,
  CloudFolder,
  FileCategory,
  Playlist,
  PublicConfig,
  PublicSharePayload,
  SharedLink,
  UserPreferences,
  UserProfile,
  ViewMode,
} from '../types/cloud';
import { detectFileCategory } from './format';
import { isHeicLikeNameOrMime } from './heicPreview';
import { validateAvatarObjectPath } from './avatarPath';
import {
  buildFolderMap,
  collectDescendantFolderIds,
  detectRowTrashMetadata,
  getDisplayFileName,
  getDisplayFolderName,
  hasTrashedNamePrefix,
  isDirectlyTrashedFolder,
  isFileTrashed,
  isFolderIdTrashed,
  makeTrashedName,
  normalizeStoragePath,
} from './trashUtils';
import type { TrashMetaFields } from '../types/cloud';
import { isOwnedStoragePath, resolveShareLinkFromClient } from './shareResolution';
import { isMissingTableOrColumnError, sanitizeSupabaseError } from './errorSanitizer';
import { generateSecureShareToken, hashShareToken } from './shareToken';
import { validateStrongPassword } from './passwordPolicy';
import {
  extractExifFromBlobOrBuffer,
  isExifCandidateNameOrMime,
  setCachedExifMetadata,
} from './exifMetadata';

const SHARE_TOKEN_CACHE_PREFIX = 'kadam_share_tokens_v1_';

export function mapFolderRow(r: Record<string, any>): CloudFolder {
  const trashMeta = detectRowTrashMetadata(r);
  return {
    id: r.id,
    userId: r.user_id,
    parentId: r.parent_id,
    name: r.name,
    isFavorite: Boolean(r.is_favorite),
    iconVariant: r.icon_variant === 'camera' ? 'camera' : 'folder',
    deletedAt: trashMeta.deletedAt,
    isTrashed: trashMeta.isTrashed,
    trashMetaFields: trashMeta.trashMetaFields,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export function mapFileRow(r: Record<string, any>): CloudFile {
  const trashMeta = detectRowTrashMetadata(r);
  const effectiveName = trashMeta.originalName || r.name || '';
  const inferredCategory = detectFileCategory(r.mime_type || '', effectiveName);
  const category =
    !r.category ||
    r.category === 'other' ||
    isHeicLikeNameOrMime(effectiveName, r.mime_type || '')
      ? inferredCategory
      : r.category;

  return {
    id: r.id,
    userId: r.user_id,
    folderId: r.folder_id,
    name: r.name,
    originalName: trashMeta.originalName,
    storagePath: r.storage_path,
    mimeType: r.mime_type,
    sizeBytes: Number(r.size_bytes || 0),
    category,
    isFavorite: Boolean(r.is_favorite),
    deletedAt: trashMeta.deletedAt,
    isTrashed: trashMeta.isTrashed,
    trashMetaFields: trashMeta.trashMetaFields,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export function mapShareRow(r: Record<string, any>): SharedLink {
  const publicVal =
    r.is_public !== undefined
      ? r.is_public
      : r.public !== undefined
        ? r.public
        : r.is_active !== undefined
          ? r.is_active
          : true;
  const rawSignedUrl = r.signed_url ?? r.share_url ?? r.url ?? r.public_url ?? r.download_url;
  return {
    id: r.id,
    userId: r.user_id,
    fileId: r.file_id ?? null,
    folderId: r.folder_id ?? null,
    token: r.token ?? r.share_token ?? r.code ?? '',
    isPublic: publicVal === null ? true : Boolean(publicVal),
    expiresAt: r.expires_at ?? null,
    viewCount: Number(r.view_count || 0),
    createdAt: r.created_at || new Date().toISOString(),
    itemName: typeof r.item_name === 'string' && r.item_name ? r.item_name : undefined,
    itemType: typeof r.item_type === 'string' && r.item_type ? (r.item_type as SharedLink['itemType']) : undefined,
    itemSizeBytes:
      r.item_size_bytes !== undefined && r.item_size_bytes !== null
        ? Number(r.item_size_bytes)
        : undefined,
    signedUrl: typeof rawSignedUrl === 'string' && rawSignedUrl ? rawSignedUrl : undefined,
  };
}

function chunkArray<T>(items: T[], size = 100): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

export interface CloudWorkspaceData {
  folders: CloudFolder[];
  files: CloudFile[];
  shares: SharedLink[];
  albums: Album[];
  playlists: Playlist[];
}

export interface SignUpResult {
  user: UserProfile | null;
  needsEmailConfirmation: boolean;
  message: string;
}

function formatSupabaseAuthError(
  error: { message: string; status?: number; code?: string } | null,
  fallback: string
): string {
  return sanitizeSupabaseError(error, fallback);
}

export class CloudClient {
  private config: PublicConfig | null = null;
  private supabase: SupabaseClient | null = null;
  private folderColumns: Set<string> | null = null;
  private fileColumns: Set<string> | null = null;
  private sharedLinkColumns: Set<string> | null = null;
  private missingSharedLinkColumns = new Set<string>();
  private ephemeralShareTokens = new Map<string, string>();

  private recordColumns(
    table: 'folders' | 'files' | 'shared_links',
    rows: Record<string, any>[] | null | undefined
  ) {
    if (!Array.isArray(rows) || rows.length === 0) return;
    const cols = new Set(Object.keys(rows[0]));
    if (table === 'folders') {
      this.folderColumns = cols;
    } else if (table === 'files') {
      this.fileColumns = cols;
    } else {
      this.sharedLinkColumns = cols;
    }
  }

  private hasTableColumn(
    table: 'folders' | 'files',
    meta: TrashMetaFields | undefined,
    column: string,
    metaFlag?: keyof TrashMetaFields,
    defaultWhenUnknown = false
  ): boolean {
    if (meta && metaFlag) {
      return Boolean(meta[metaFlag]);
    }
    const cols = table === 'folders' ? this.folderColumns : this.fileColumns;
    if (cols) {
      return cols.has(column);
    }
    return defaultWhenUnknown;
  }

  private extractMissingColumnError(message: string): string | null {
    const schemaCacheMatch = /Could not find the '([^']+)' column of '[^']+' in the schema cache/i.exec(
      message
    );
    if (schemaCacheMatch?.[1]) return schemaCacheMatch[1];
    const pgMatch = /column "?([a-zA-Z0-9_]+)"? (?:of relation "[^"]+" )?does not exist/i.exec(
      message
    );
    return pgMatch?.[1] ?? null;
  }

  private isUuid(val: unknown): val is string {
    return (
      typeof val === 'string' &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(val.trim())
    );
  }

  private normalizeUuid(raw: unknown): string {
    return this.isUuid(raw) ? raw.trim() : crypto.randomUUID();
  }

  private getShareTokenCacheKey(userId: string): string {
    return `${SHARE_TOKEN_CACHE_PREFIX}${userId}`;
  }

  private readCachedShareTokens(userId: string): Record<string, string> {
    if (!userId || typeof window === 'undefined' || !window.localStorage) return {};
    try {
      const raw = window.localStorage.getItem(this.getShareTokenCacheKey(userId));
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
      const cleaned: Record<string, string> = {};
      for (const [k, v] of Object.entries(parsed)) {
        if (typeof v === 'string' && v.trim()) {
          cleaned[k] = v.trim();
        }
      }
      return cleaned;
    } catch {
      return {};
    }
  }

  private cacheShareToken(userId: string, shareId: string, token: string): void {
    const cleanToken = (token || '').trim();
    if (!shareId || !cleanToken) return;
    this.ephemeralShareTokens.set(shareId, cleanToken);
    if (!userId || typeof window === 'undefined' || !window.localStorage) return;
    try {
      const existing = this.readCachedShareTokens(userId);
      existing[shareId] = cleanToken;
      window.localStorage.setItem(this.getShareTokenCacheKey(userId), JSON.stringify(existing));
    } catch {
      // ignore storage quota errors
    }
  }

  private removeCachedShareToken(userId: string, shareId: string): void {
    if (!shareId) return;
    this.ephemeralShareTokens.delete(shareId);
    if (!userId || typeof window === 'undefined' || !window.localStorage) return;
    try {
      const existing = this.readCachedShareTokens(userId);
      if (shareId in existing) {
        delete existing[shareId];
        window.localStorage.setItem(this.getShareTokenCacheKey(userId), JSON.stringify(existing));
      }
    } catch {
      // ignore
    }
  }

  private clearCachedShareTokens(userId?: string): void {
    this.ephemeralShareTokens.clear();
    if (typeof window === 'undefined' || !window.localStorage) return;
    try {
      if (userId) {
        window.localStorage.removeItem(this.getShareTokenCacheKey(userId));
      } else if (typeof window.localStorage.length === 'number' && typeof window.localStorage.key === 'function') {
        const keysToRemove: string[] = [];
        for (let i = 0; i < window.localStorage.length; i += 1) {
          const key = window.localStorage.key(i);
          if (key && key.startsWith(SHARE_TOKEN_CACHE_PREFIX)) {
            keysToRemove.push(key);
          }
        }
        for (const k of keysToRemove) {
          window.localStorage.removeItem(k);
        }
      }
    } catch {
      // ignore
    }
  }

  private async persistOwnerShareSecret(shareId: string, token: string): Promise<void> {
    const cleanToken = (token || '').trim();
    if (!shareId || !cleanToken || typeof fetch !== 'function') return;
    try {
      const sb = this.getSupabase();
      const { data } = await sb.auth.getSession();
      const accessToken = data.session?.access_token;
      if (!accessToken) return;
      await fetch(`/api/share-links/${encodeURIComponent(shareId)}/secret`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({ token: cleanToken }),
      });
    } catch {
      // Non-fatal if vault route is unavailable in offline tests
    }
  }

  private sanitizeOwnedAvatarPath(
    uid: string,
    rawPath: string | null | undefined,
    bucket: string
  ): string | null {
    if (typeof rawPath !== 'string' || !rawPath.trim()) return null;
    const cleaned = rawPath
      .trim()
      .replace(/^\/+/, '')
      .replace(new RegExp(`^${bucket}/`), '');
    const validation = validateAvatarObjectPath(uid, cleaned);
    return validation.valid ? validation.path : null;
  }

  private async resolveVerifiedUserId(explicitUserId?: string): Promise<string> {
    const sb = this.getSupabase();
    const { data, error } = await sb.auth.getSession();
    let sessionUid = data.session?.user?.id || '';
    if (!sessionUid && !error) {
      const { data: userRes } = await sb.auth.getUser();
      sessionUid = userRes.user?.id || '';
    }
    if (!sessionUid) {
      throw new Error('Authenticated user session is required.');
    }
    if (explicitUserId && explicitUserId.trim() !== sessionUid) {
      throw new Error('Permission denied for another user account.');
    }
    return sessionUid;
  }

  private async reauthenticateCurrentUser(
    currentPassword: string
  ): Promise<{ uid: string; email: string; accessToken: string }> {
    const cfg = await this.init();
    const sb = this.getSupabase();
    if (!cfg.configured || !cfg.supabaseUrl || !cfg.supabaseAnonKey) {
      throw new Error('Authentication service is not configured.');
    }
    const { data: userRes, error: userErr } = await sb.auth.getUser();
    const currentUser = userRes.user;
    if (userErr || !currentUser?.id || !currentUser.email) {
      throw new Error('Authenticated user session is required.');
    }
    if (!currentPassword) {
      throw new Error('Current password is required to verify your identity.');
    }

    // Use a non-persisting ephemeral client so re-auth never clobbers the active session
    const ephemeral = createClient(cfg.supabaseUrl, cfg.supabaseAnonKey, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
      },
    });
    const { data: reauthData, error: reauthErr } = await ephemeral.auth.signInWithPassword({
      email: currentUser.email,
      password: currentPassword,
    });
    if (
      reauthErr ||
      !reauthData.user ||
      reauthData.user.id !== currentUser.id ||
      !reauthData.session?.access_token
    ) {
      throw new Error('Current password is incorrect.');
    }

    return {
      uid: currentUser.id,
      email: currentUser.email,
      accessToken: reauthData.session.access_token,
    };
  }

  private async updateRowWithSchemaFallback(
    table: 'folders' | 'files',
    id: string,
    rawUpdates: Record<string, unknown>,
    onNoTrashColumnFallback?: () => Record<string, unknown>,
    userId?: string
  ): Promise<void> {
    const sb = this.getSupabase();
    const ownerId = await this.resolveVerifiedUserId(userId);
    const updates: Record<string, unknown> = { ...rawUpdates };
    const trashColumns = new Set([
      'deleted_at',
      'trashed_at',
      'is_trashed',
      'trashed',
      'is_deleted',
      'deleted',
      'status',
    ]);

    for (let attempt = 0; attempt < 8; attempt += 1) {
      if (onNoTrashColumnFallback) {
        const hasAnyTrashMutation = Object.keys(updates).some((k) => trashColumns.has(k));
        if (!hasAnyTrashMutation) {
          Object.assign(updates, onNoTrashColumnFallback());
        }
      }

      if (Object.keys(updates).length === 0) return;

      const { error } = await sb
        .from(table)
        .update(updates)
        .eq('id', id)
        .eq('user_id', ownerId);
      if (!error) return;

      const missingCol = this.extractMissingColumnError(error.message || '');
      if (missingCol && missingCol in updates) {
        const cols = table === 'folders' ? this.folderColumns : this.fileColumns;
        cols?.delete(missingCol);
        delete updates[missingCol];
        continue;
      }

      throw new Error(sanitizeSupabaseError(error, 'Unable to update item.'));
    }
  }

  async init(): Promise<PublicConfig> {
    if (this.config?.configured && this.supabase) return this.config;

    const envUrl = (
      import.meta.env.VITE_SUPABASE_URL ||
      import.meta.env.VITE_SUPABASE_PROJECT_URL ||
      ''
    ).trim();
    const envAnon = (
      import.meta.env.VITE_SUPABASE_ANON_KEY ||
      import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY ||
      ''
    ).trim();

    let serverConfig: PublicConfig | null = null;
    try {
      const res = await fetch('/api/public-config', { cache: 'no-store' });
      if (res.ok) {
        serverConfig = (await res.json()) as PublicConfig;
      }
    } catch {
      // ignore network error and check Vite env fallback
    }

    const url = serverConfig?.configured ? serverConfig.supabaseUrl : envUrl;
    const anon = serverConfig?.configured ? serverConfig.supabaseAnonKey : envAnon;

    if (
      import.meta.env.DEV &&
      serverConfig?.configured &&
      envUrl &&
      envUrl !== serverConfig.supabaseUrl
    ) {
      console.warn(
        '[Kadam Cloud] VITE_SUPABASE_URL differs from server SUPABASE_URL; using server configuration.'
      );
    }

    const missingVars: string[] = [];
    if (!url) missingVars.push('SUPABASE_URL');
    if (!anon) missingVars.push('SUPABASE_ANON_KEY');

    const configured = Boolean(url && anon);
    const projectRef =
      serverConfig?.projectRef ||
      (() => {
        try {
          return new URL(url).hostname.split('.')[0] || '';
        } catch {
          return '';
        }
      })();

    this.config = {
      configured,
      supabaseUrl: url,
      supabaseAnonKey: anon,
      storageBucket: serverConfig?.storageBucket || 'kadam-cloud-files',
      projectRef,
      publicAppUrl: serverConfig?.publicAppUrl,
      missingVars,
    };

    if (configured && !this.supabase) {
      this.supabase = createClient(url, anon, {
        auth: {
          storageKey: `kadam-cloud-auth-${projectRef || 'default'}`,
          persistSession: true,
          autoRefreshToken: true,
          detectSessionInUrl: true,
        },
      });
    }

    return this.config;
  }

  private getSupabase(): SupabaseClient {
    if (!this.supabase || !this.config?.configured) {
      throw new Error(
        'Supabase is not configured. Add SUPABASE_URL and SUPABASE_ANON_KEY in AI Studio Secrets.'
      );
    }
    return this.supabase;
  }

  onAuthStateChange(
    callback: (event: AuthChangeEvent, session: Session | null) => void
  ): () => void {
    if (!this.supabase) return () => {};
    const { data } = this.supabase.auth.onAuthStateChange(callback);
    return () => data.subscription.unsubscribe();
  }

  subscribeToProfileChanges(userId: string, onProfileChanged: () => void): () => void {
    if (!this.supabase) return () => {};
    const channel = this.supabase
      .channel(`profile-sync-${userId}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'profiles',
          filter: `id=eq.${userId}`,
        },
        () => {
          onProfileChanged();
        }
      )
      .subscribe();

    return () => {
      this.supabase?.removeChannel(channel).catch(() => {});
    };
  }

  async verifyServerSession(accessToken: string): Promise<void> {
    try {
      const res = await fetch('/api/auth/session', {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        if (import.meta.env.DEV && body.error) {
          console.warn('Server session verification:', body.error);
        }
      }
    } catch {
      // Non-fatal if server check is unreachable
    }
  }

  async getSessionUser(): Promise<UserProfile | null> {
    const cfg = await this.init();
    if (!cfg.configured || !this.supabase) return null;

    const { data, error } = await this.supabase.auth.getSession();
    if (error) {
      throw new Error(formatSupabaseAuthError(error, 'Unable to read Supabase session'));
    }

    const session = data.session;
    if (!session?.user) return null;

    await this.verifyServerSession(session.access_token);
    return this.fetchSupabaseProfile(
      session.user.id,
      session.user.email || '',
      (session.user.user_metadata?.full_name as string | undefined) || '',
      session.user.created_at
    );
  }

  private mapDeviceRow(row: Record<string, any>): CloudDeviceEntry {
    return {
      id: String(row.id),
      name: String(row.name || 'Device'),
      platform: (row.platform || 'android') as CloudDeviceEntry['platform'],
      kind: row.kind === 'sync' ? 'sync' : 'backup',
      folderId: row.folder_id ?? null,
      folderIds: Array.isArray(row.folder_ids) ? row.folder_ids : [],
      folderStatuses:
        row.folder_statuses && typeof row.folder_statuses === 'object'
          ? row.folder_statuses
          : undefined,
      folderKinds:
        row.folder_kinds && typeof row.folder_kinds === 'object' ? row.folder_kinds : undefined,
      status: (row.status || 'active') as CloudDeviceEntry['status'],
      attentionNote: typeof row.attention_note === 'string' ? row.attention_note : undefined,
      deviceModel: typeof row.device_model === 'string' ? row.device_model : undefined,
      androidVersion: typeof row.android_version === 'string' ? row.android_version : undefined,
      deviceIdentifier:
        typeof row.device_identifier === 'string' ? row.device_identifier : undefined,
      pairedAt: typeof row.paired_at === 'string' ? row.paired_at : undefined,
      lastSeenAt: typeof row.last_seen_at === 'string' ? row.last_seen_at : undefined,
      lastBackupAt: typeof row.last_backup_at === 'string' ? row.last_backup_at : undefined,
      lastSyncAt: typeof row.last_sync_at === 'string' ? row.last_sync_at : undefined,
      backupConfig:
        row.backup_config && typeof row.backup_config === 'object' ? row.backup_config : undefined,
      syncConfigs: Array.isArray(row.sync_configs) ? row.sync_configs : undefined,
      backupHistory: Array.isArray(row.backup_history) ? row.backup_history : undefined,
      createdAt: String(row.created_at || new Date().toISOString()),
      updatedAt: String(row.updated_at || row.created_at || new Date().toISOString()),
    };
  }

  private toDeviceRow(userId: string, d: CloudDeviceEntry): Record<string, unknown> {
    return {
      id: this.normalizeUuid(d.id),
      user_id: userId,
      folder_id: this.isUuid(d.folderId) ? d.folderId : null,
      name: String(d.name || 'Device').slice(0, 120),
      platform: ['android', 'desktop', 'ios', 'tablet'].includes(d.platform)
        ? d.platform
        : 'android',
      kind: d.kind === 'sync' ? 'sync' : 'backup',
      status: ['active', 'attention', 'paused', 'disconnected'].includes(d.status)
        ? d.status
        : 'active',
      folder_ids: Array.isArray(d.folderIds) ? d.folderIds : [],
      folder_statuses: d.folderStatuses || {},
      folder_kinds: d.folderKinds || {},
      attention_note: d.attentionNote ?? null,
      device_model: d.deviceModel ?? null,
      android_version: d.androidVersion ?? null,
      device_identifier: d.deviceIdentifier ?? null,
      paired_at: d.pairedAt ?? null,
      last_seen_at: d.lastSeenAt ?? null,
      last_backup_at: d.lastBackupAt ?? null,
      last_sync_at: d.lastSyncAt ?? null,
      backup_config: d.backupConfig ?? null,
      sync_configs: Array.isArray(d.syncConfigs) ? d.syncConfigs : [],
      backup_history: Array.isArray(d.backupHistory) ? d.backupHistory : [],
      created_at: d.createdAt || new Date().toISOString(),
      updated_at: d.updatedAt || new Date().toISOString(),
    };
  }

  async fetchSupabaseProfile(
    uid: string,
    email: string,
    fallbackName = '',
    createdAt?: string
  ): Promise<UserProfile> {
    const sb = this.getSupabase();
    const verifiedUid = await this.resolveVerifiedUserId(uid);
    const [
      { data, error },
      { data: authData },
      devicesRes,
    ] = await Promise.all([
      sb.from('profiles').select('*').eq('id', verifiedUid).maybeSingle(),
      sb.auth.getUser(),
      sb.from('user_devices').select('*').eq('user_id', verifiedUid).order('created_at', { ascending: false }),
    ]);
    let row = data;
    const verifiedAuthEmail = authData?.user?.email || email || row?.email || '';

    if (!row && !error) {
      const inserted = await sb
        .from('profiles')
        .insert({
          id: verifiedUid,
          email: verifiedAuthEmail,
          full_name: fallbackName || (verifiedAuthEmail ? verifiedAuthEmail.split('@')[0] : '') || 'User',
          plan_name: 'Free',
          storage_limit_bytes: 21474836480,
        })
        .select('*')
        .maybeSingle();
      if (!inserted.error) {
        row = inserted.data;
      } else if (
        inserted.error.code === '23505' ||
        /duplicate key|unique constraint/i.test(inserted.error.message || '')
      ) {
        const { data: existingRow } = await sb
          .from('profiles')
          .select('*')
          .eq('id', verifiedUid)
          .maybeSingle();
        if (existingRow) {
          row = existingRow;
        }
      }
    }

    const meta = (authData?.user?.user_metadata || {}) as Record<string, unknown>;
    const bucket = this.config!.storageBucket;
    const resolvedAvatarPath = this.sanitizeOwnedAvatarPath(uid, row?.avatar_path, bucket);
    const avatarUrl = await this.resolveAvatarUrl(uid, resolvedAvatarPath);

    const devicesTableAvailable = !isMissingTableOrColumnError(devicesRes.error?.message || '');
    const profileDobColumnsAvailable =
      Boolean(row) &&
      'birth_day' in row &&
      'birth_month' in row &&
      'birth_year' in row &&
      'country' in row;

    let legacyDevices: CloudDeviceEntry[] = [];
    try {
      const cached = window.localStorage.getItem(`kadam_devices_v1_${uid}`);
      if (cached) {
        const parsed = JSON.parse(cached);
        if (Array.isArray(parsed)) legacyDevices = parsed;
      }
    } catch {
      // ignore
    }

    let devicesList: CloudDeviceEntry[] = devicesTableAvailable
      ? (devicesRes.data || []).map((r: Record<string, any>) => this.mapDeviceRow(r))
      : Array.isArray(meta.devices)
        ? (meta.devices as CloudDeviceEntry[])
        : legacyDevices;

    let birthDay =
      profileDobColumnsAvailable && typeof row?.birth_day === 'string'
        ? row.birth_day
        : typeof meta.birth_day === 'string'
          ? meta.birth_day
          : '';
    let birthMonth =
      profileDobColumnsAvailable && typeof row?.birth_month === 'string'
        ? row.birth_month
        : typeof meta.birth_month === 'string'
          ? meta.birth_month
          : '';
    let birthYear =
      profileDobColumnsAvailable && typeof row?.birth_year === 'string'
        ? row.birth_year
        : typeof meta.birth_year === 'string'
          ? meta.birth_year
          : '';
    let country =
      profileDobColumnsAvailable && typeof row?.country === 'string' && row.country
        ? row.country
        : typeof meta.country === 'string' && meta.country
          ? meta.country
          : 'India';

    // Non-destructive merge of non-duplicate legacy devices from user_metadata / localStorage into user_devices RLS table
    const metaScrubPatch: Record<string, unknown> = {};
    const legacyDeviceSource =
      Array.isArray(meta.devices) && meta.devices.length > 0
        ? (meta.devices as CloudDeviceEntry[])
        : legacyDevices;
    if (devicesTableAvailable && legacyDeviceSource.length > 0) {
      const existingIds = new Set(devicesList.map((d) => d.id));
      const existingIdentifiers = new Set(
        devicesList.map((d) => (d.deviceIdentifier || '').trim()).filter(Boolean)
      );
      const existingNamePairedKeys = new Set(
        devicesList.map(
          (d) => `${String(d.name || 'Device').trim().toLowerCase()}::${d.pairedAt || ''}`
        )
      );

      const nonDuplicates = legacyDeviceSource.filter((d) => {
        const normalizedId = this.isUuid(d.id) ? d.id.trim() : '';
        if (normalizedId && existingIds.has(normalizedId)) return false;
        const devIdent = (d.deviceIdentifier || '').trim();
        if (devIdent && existingIdentifiers.has(devIdent)) return false;
        const namePairedKey = `${String(d.name || 'Device').trim().toLowerCase()}::${d.pairedAt || ''}`;
        if (existingNamePairedKeys.has(namePairedKey)) return false;
        return true;
      });

      if (nonDuplicates.length > 0) {
        const rows = nonDuplicates.map((d) => this.toDeviceRow(uid, d));
        const { data: migratedDevices, error: migDevErr } = await sb
          .from('user_devices')
          .upsert(rows, { onConflict: 'id' })
          .select('*');
        if (!migDevErr && migratedDevices) {
          const mergedById = new Map(devicesList.map((d) => [d.id, d]));
          for (const raw of migratedDevices as Array<Record<string, any>>) {
            const mapped = this.mapDeviceRow(raw);
            mergedById.set(mapped.id, mapped);
          }
          devicesList = Array.from(mergedById.values());
          metaScrubPatch.devices = null;
          try {
            window.localStorage.removeItem(`kadam_devices_v1_${uid}`);
          } catch {
            // ignore
          }
        }
      } else {
        metaScrubPatch.devices = null;
        try {
          window.localStorage.removeItem(`kadam_devices_v1_${uid}`);
        } catch {
          // ignore
        }
      }
    } else if (devicesTableAvailable) {
      if ('devices' in meta && meta.devices !== null) metaScrubPatch.devices = null;
      try {
        window.localStorage.removeItem(`kadam_devices_v1_${uid}`);
      } catch {
        // ignore
      }
    }

    if (profileDobColumnsAvailable) {
      const dobPatch: Record<string, unknown> = {};
      if (!row?.birth_day && typeof meta.birth_day === 'string' && meta.birth_day) {
        dobPatch.birth_day = meta.birth_day;
        birthDay = meta.birth_day;
      }
      if (!row?.birth_month && typeof meta.birth_month === 'string' && meta.birth_month) {
        dobPatch.birth_month = meta.birth_month;
        birthMonth = meta.birth_month;
      }
      if (!row?.birth_year && typeof meta.birth_year === 'string' && meta.birth_year) {
        dobPatch.birth_year = meta.birth_year;
        birthYear = meta.birth_year;
      }
      if (
        (!row?.country || row.country === 'India') &&
        typeof meta.country === 'string' &&
        meta.country
      ) {
        dobPatch.country = meta.country;
        country = meta.country;
      }
      let dobOk = true;
      if (Object.keys(dobPatch).length > 0) {
        const { error: dobErr } = await sb
          .from('profiles')
          .update({ ...dobPatch, updated_at: new Date().toISOString() })
          .eq('id', uid);
        dobOk = !dobErr;
      }
      if (dobOk) {
        if ('birth_day' in meta && meta.birth_day !== null) metaScrubPatch.birth_day = null;
        if ('birth_month' in meta && meta.birth_month !== null) metaScrubPatch.birth_month = null;
        if ('birth_year' in meta && meta.birth_year !== null) metaScrubPatch.birth_year = null;
        if ('country' in meta && meta.country !== null) metaScrubPatch.country = null;
      }
    }

    if (Object.keys(metaScrubPatch).length > 0) {
      await sb.auth.updateUser({ data: metaScrubPatch }).catch(() => {});
    }

    const resolvedFullName =
      row?.full_name ||
      fallbackName ||
      (verifiedAuthEmail ? verifiedAuthEmail.split('@')[0] : '') ||
      'User';
    const nameParts = resolvedFullName.trim().split(/\s+/);
    const defaultFirst = nameParts[0] || '';
    const defaultLast = nameParts.slice(1).join(' ');

    const preferences: UserPreferences = {
      firstName: typeof meta.first_name === 'string' ? meta.first_name : defaultFirst,
      lastName: typeof meta.last_name === 'string' ? meta.last_name : defaultLast,
      birthDay,
      birthMonth,
      birthYear,
      country,
      qrEnabled: typeof meta.qr_enabled === 'boolean' ? meta.qr_enabled : true,
      qrAutoAccept: typeof meta.qr_auto_accept === 'boolean' ? meta.qr_auto_accept : true,
      qrToken:
        typeof meta.qr_token === 'string' && meta.qr_token
          ? meta.qr_token
          : uid.replace(/-/g, '').slice(0, 12),
      appearance:
        meta.appearance === 'light' || meta.appearance === 'dark' ? meta.appearance : 'system',
      dateFormat: meta.date_format === 'iso' ? 'iso' : 'locale',
      language: (() => {
        if (typeof meta.language === 'string' && meta.language) {
          try {
            window.localStorage.setItem(`kadam_language_v1_${uid}`, meta.language);
          } catch {
            // ignore
          }
          return meta.language;
        }
        try {
          const cached = window.localStorage.getItem(`kadam_language_v1_${uid}`);
          if (cached) return cached;
        } catch {
          // ignore
        }
        return 'en';
      })(),
      homePage:
        typeof meta.home_page === 'string' &&
        ['home', 'drive', 'photos', 'videos', 'recents', 'favourites'].includes(meta.home_page)
          ? (meta.home_page as UserPreferences['homePage'])
          : 'drive',
      notifyUploads: typeof meta.notify_uploads === 'boolean' ? meta.notify_uploads : true,
      notifyShares: typeof meta.notify_shares === 'boolean' ? meta.notify_shares : true,
      notifyQuota: typeof meta.notify_quota === 'boolean' ? meta.notify_quota : true,
      notifyTrash: typeof meta.notify_trash === 'boolean' ? meta.notify_trash : true,
      notifyDesktop: typeof meta.notify_desktop === 'boolean' ? meta.notify_desktop : false,
      emailAll: typeof meta.email_all === 'boolean' ? meta.email_all : true,
      emailShares: typeof meta.email_shares === 'boolean' ? meta.email_shares : true,
      emailActivity: typeof meta.email_activity === 'boolean' ? meta.email_activity : true,
      emailQuota: typeof meta.email_quota === 'boolean' ? meta.email_quota : true,
      binRetentionDays:
        typeof meta.bin_retention_days === 'number' ? meta.bin_retention_days : 7,
      sortScope: meta.sort_scope === 'all' ? 'all' : 'folder',
      subfolderGalleryView:
        typeof meta.subfolder_gallery_view === 'boolean' ? meta.subfolder_gallery_view : true,
      showRecentActivity:
        typeof meta.show_recent_activity === 'boolean' ? meta.show_recent_activity : true,
      folderColorLabels:
        typeof meta.folder_color_labels === 'boolean' ? meta.folder_color_labels : true,
      confirmDragUpload:
        typeof meta.confirm_drag_upload === 'boolean' ? meta.confirm_drag_upload : true,
      confirmTrashMove:
        typeof meta.confirm_trash_move === 'boolean' ? meta.confirm_trash_move : false,
      confirmEmptyBin:
        typeof meta.confirm_empty_bin === 'boolean' ? meta.confirm_empty_bin : true,
      confirmRemoveShare:
        typeof meta.confirm_remove_share === 'boolean' ? meta.confirm_remove_share : true,
      enableVersioning:
        typeof meta.enable_versioning === 'boolean' ? meta.enable_versioning : true,
      parallelUploads:
        typeof meta.parallel_uploads === 'number' ? meta.parallel_uploads : 6,
      parallelDownloads:
        typeof meta.parallel_downloads === 'number' ? meta.parallel_downloads : 4,
      desktopTransferSync:
        typeof meta.desktop_transfer_sync === 'boolean' ? meta.desktop_transfer_sync : false,
      presenceStatus:
        meta.presence_status === 'away' ||
        meta.presence_status === 'busy' ||
        meta.presence_status === 'offline'
          ? meta.presence_status
          : 'online',
      alwaysShowStatus:
        typeof meta.always_show_status === 'boolean' ? meta.always_show_status : false,
      showLastSeen: typeof meta.show_last_seen === 'boolean' ? meta.show_last_seen : true,
      autoAwayEnabled:
        typeof meta.auto_away_enabled === 'boolean' ? meta.auto_away_enabled : true,
      autoAwayHours: typeof meta.auto_away_hours === 'number' ? meta.auto_away_hours : 0,
      autoAwayMinutes: typeof meta.auto_away_minutes === 'number' ? meta.auto_away_minutes : 5,
      notesListView: meta.notes_list_view === 'compact' ? 'compact' : 'preview',
      enableLinkPreviews:
        typeof meta.enable_link_previews === 'boolean' ? meta.enable_link_previews : true,
      doNotDisturb: typeof meta.do_not_disturb === 'boolean' ? meta.do_not_disturb : false,
      contactVerification:
        typeof meta.contact_verification === 'boolean' ? meta.contact_verification : false,
      soundNotifications:
        typeof meta.sound_notifications === 'boolean' ? meta.sound_notifications : true,
      contacts: [],
      notes: [],
      devices: devicesList,
      dismissedDeviceFolderIds: Array.isArray(meta.dismissed_device_folder_ids)
        ? meta.dismissed_device_folder_ids
        : [],
    };

    return {
      id: uid,
      email: verifiedAuthEmail,
      fullName: resolvedFullName,
      avatarPath: resolvedAvatarPath,
      avatarUrl,
      planName: row?.plan_name || 'Free',
      storageLimitBytes: Number(row?.storage_limit_bytes || 20 * 1024 * 1024 * 1024),
      defaultView: (row?.default_view === 'grid' ? 'grid' : 'list') as ViewMode,
      createdAt: row?.created_at || createdAt || new Date().toISOString(),
      preferences,
    };
  }

  private async resolveAvatarUrl(uid: string, avatarPath: string | null): Promise<string | null> {
    if (!avatarPath) return null;
    const sb = this.getSupabase();
    const bucket = this.config!.storageBucket;
    const cleanPath = this.sanitizeOwnedAvatarPath(uid, avatarPath, bucket);
    if (!cleanPath) {
      return null;
    }

    const { data: signed, error: signErr } = await sb.storage
      .from(bucket)
      .createSignedUrl(cleanPath, 3600);
    if (!signErr && signed?.signedUrl) {
      return signed.signedUrl;
    }

    try {
      const { data: sessionRes } = await sb.auth.getSession();
      const token = sessionRes.session?.access_token;
      if (token) {
        const res = await fetch(`/api/avatar-url?path=${encodeURIComponent(cleanPath)}`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (res.ok) {
          const payload = (await res.json()) as { signedUrl?: string };
          if (payload.signedUrl) return payload.signedUrl;
        }
      }
    } catch {
      // ignore server signing fallback error
    }

    return null;
  }

  private async verifyStorageObjectAndImage(
    uid: string,
    bucket: string,
    storagePath: string,
    fallbackSignedUrl: string | null
  ): Promise<string> {
    const sb = this.getSupabase();
    const cleanPath = this.sanitizeOwnedAvatarPath(uid, storagePath, bucket);
    if (!cleanPath) {
      throw new Error('Invalid avatar storage path.');
    }
    const slashIdx = cleanPath.lastIndexOf('/');
    const folder = slashIdx >= 0 ? cleanPath.slice(0, slashIdx) : '';
    const fileName = slashIdx >= 0 ? cleanPath.slice(slashIdx + 1) : cleanPath;

    const { data: listed } = await sb.storage.from(bucket).list(folder, {
      limit: 20,
      search: fileName,
    });
    const foundInList = Array.isArray(listed) && listed.some((item) => item.name === fileName);

    const signedUrl = (await this.resolveAvatarUrl(uid, cleanPath)) || fallbackSignedUrl;
    if (!signedUrl) {
      throw new Error('Uploaded avatar could not be verified with a signed URL.');
    }

    if (!foundInList) {
      const probe = await fetch(signedUrl, { method: 'GET' });
      if (!probe.ok) {
        throw new Error('Uploaded avatar object could not be verified in storage.');
      }
    }

    await new Promise<void>((resolve, reject) => {
      const img = new Image();
      img.referrerPolicy = 'no-referrer';
      img.onload = () => resolve();
      img.onerror = () => reject(new Error('Uploaded image could not be loaded cleanly.'));
      img.src = signedUrl;
    });

    return signedUrl;
  }

  async refreshSignedAvatarUrl(profile: UserProfile): Promise<UserProfile> {
    await this.init();
    const sb = this.getSupabase();
    const bucket = this.config!.storageBucket;
    const { data: row } = await sb
      .from('profiles')
      .select('avatar_path')
      .eq('id', profile.id)
      .maybeSingle();

    const rawPath = row ? row.avatar_path || null : profile.avatarPath || null;
    const cleanPath = this.sanitizeOwnedAvatarPath(profile.id, rawPath, bucket);
    const freshUrl = await this.resolveAvatarUrl(profile.id, cleanPath);
    return {
      ...profile,
      avatarPath: cleanPath,
      avatarUrl: freshUrl,
    };
  }

  async signIn(email: string, password: string): Promise<UserProfile> {
    await this.init();
    const sb = this.getSupabase();
    const { data, error } = await sb.auth.signInWithPassword({ email, password });
    if (error || !data.user || !data.session) {
      throw new Error(formatSupabaseAuthError(error, 'Sign in failed'));
    }

    await this.verifyServerSession(data.session.access_token);
    return this.fetchSupabaseProfile(
      data.user.id,
      data.user.email || email,
      (data.user.user_metadata?.full_name as string | undefined) || '',
      data.user.created_at
    );
  }

  async signUp(email: string, password: string, fullName: string): Promise<SignUpResult> {
    await this.init();
    const sb = this.getSupabase();
    const pwValidation = validateStrongPassword(password, { email });
    if (!pwValidation.valid) {
      throw new Error(pwValidation.reason || 'Password does not meet security requirements.');
    }

    const { data, error } = await sb.auth.signUp({
      email,
      password,
      options: {
        data: { full_name: fullName },
        emailRedirectTo: window.location.origin,
      },
    });

    if (error) {
      throw new Error(formatSupabaseAuthError(error, 'Sign up failed'));
    }

    if (!data.user) {
      throw new Error('Registration did not return a user record.');
    }

    if (!data.session) {
      return {
        user: null,
        needsEmailConfirmation: true,
        message: 'Account created. Check your email inbox to confirm your address before signing in.',
      };
    }

    await this.verifyServerSession(data.session.access_token);
    const profile = await this.fetchSupabaseProfile(
      data.user.id,
      data.user.email || email,
      fullName,
      data.user.created_at
    );

    return {
      user: profile,
      needsEmailConfirmation: false,
      message: 'Account created and signed in.',
    };
  }

  async resetPassword(email: string): Promise<void> {
    await this.init();
    const sb = this.getSupabase();
    const { error } = await sb.auth.resetPasswordForEmail(email, {
      redirectTo: window.location.origin,
    });
    if (error) {
      throw new Error(formatSupabaseAuthError(error, 'Unable to send password reset email'));
    }
  }

  async signOut(): Promise<void> {
    await this.init();
    const sb = this.getSupabase();
    let uid: string | undefined;
    try {
      const { data } = await sb.auth.getSession();
      uid = data.session?.user?.id || undefined;
    } catch {
      // ignore
    }
    try {
      const { error } = await sb.auth.signOut();
      if (error) {
        throw new Error(formatSupabaseAuthError(error, 'Sign out failed'));
      }
    } finally {
      this.clearCachedShareTokens(uid);
    }
  }

  async updatePassword(newPassword: string, currentPassword = ''): Promise<void> {
    await this.init();
    const sb = this.getSupabase();
    const { email } = await this.reauthenticateCurrentUser(currentPassword);
    const pwValidation = validateStrongPassword(newPassword, { email });
    if (!pwValidation.valid) {
      throw new Error(pwValidation.reason || 'Password does not meet security requirements.');
    }
    if (newPassword === currentPassword) {
      throw new Error('New password must be different from your current password.');
    }

    const { error } = await sb.auth.updateUser({ password: newPassword });
    if (error) {
      throw new Error(formatSupabaseAuthError(error, 'Unable to update password'));
    }
  }

  async updateEmail(newEmail: string, currentPassword = ''): Promise<void> {
    await this.init();
    const sb = this.getSupabase();
    const trimmed = newEmail.trim();
    if (!trimmed || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
      throw new Error('Please enter a valid email address.');
    }
    const { email } = await this.reauthenticateCurrentUser(currentPassword);
    if (trimmed.toLowerCase() === email.trim().toLowerCase()) {
      throw new Error('New email address must be different from your current email.');
    }

    const { error } = await sb.auth.updateUser({ email: trimmed });
    if (error) {
      throw new Error(formatSupabaseAuthError(error, 'Unable to update email address'));
    }
  }

  async updateProfile(
    userId: string,
    patch: Partial<{ fullName: string; defaultView: ViewMode; planName: string }>
  ): Promise<UserProfile> {
    await this.init();
    const sb = this.getSupabase();
    const ownerId = await this.resolveVerifiedUserId(userId);

    if (patch.planName !== undefined) {
      const token = await this.getAccessToken();
      if (!token) {
        throw new Error('Authenticated session is required.');
      }
      const res = await fetch('/api/account/plan', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ planName: patch.planName }),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        throw new Error(
          body.error || 'Storage plan and quota changes require verified server-side billing.'
        );
      }
    }

    const updates: Record<string, unknown> = {};
    if (patch.fullName !== undefined) updates.full_name = patch.fullName;
    if (patch.defaultView !== undefined) updates.default_view = patch.defaultView;

    if (Object.keys(updates).length > 0) {
      updates.updated_at = new Date().toISOString();
      const { data, error } = await sb
        .from('profiles')
        .update(updates)
        .eq('id', ownerId)
        .select('*')
        .single();
      if (error) throw new Error(sanitizeSupabaseError(error, 'Unable to update profile.'));
      return this.fetchSupabaseProfile(ownerId, data.email, data.full_name, data.created_at);
    }

    const { data: currentRow, error: readErr } = await sb
      .from('profiles')
      .select('*')
      .eq('id', ownerId)
      .single();
    if (readErr) throw new Error(sanitizeSupabaseError(readErr, 'Unable to load profile.'));
    return this.fetchSupabaseProfile(
      ownerId,
      currentRow.email,
      currentRow.full_name,
      currentRow.created_at
    );
  }

  private async syncCollectionRows(
    table: 'user_devices',
    ownerId: string,
    rows: Array<Record<string, unknown>>
  ): Promise<void> {
    const sb = this.getSupabase();
    const nextIds = rows.map((r) => String(r.id)).filter(Boolean);

    if (rows.length > 0) {
      const { error: upsertErr } = await sb
        .from(table)
        .upsert(rows, { onConflict: 'id' });
      if (upsertErr) {
        if (isMissingTableOrColumnError(upsertErr.message || '')) {
          throw new Error(
            `Secure database table "${table}" is not available. Apply pending migrations before saving.`
          );
        }
        throw new Error(sanitizeSupabaseError(upsertErr, 'Unable to save workspace data.'));
      }
    }

    const { data: existingRows, error: listErr } = await sb
      .from(table)
      .select('id')
      .eq('user_id', ownerId);
    if (listErr) {
      if (isMissingTableOrColumnError(listErr.message || '')) {
        throw new Error(
          `Secure database table "${table}" is not available. Apply pending migrations before saving.`
        );
      }
      throw new Error(sanitizeSupabaseError(listErr, 'Unable to synchronize workspace data.'));
    }

    const keepSet = new Set(nextIds);
    const staleIds = (existingRows || [])
      .map((r: { id?: string }) => String(r.id || ''))
      .filter((id) => id && !keepSet.has(id));
    for (const chunk of chunkArray(staleIds, 100)) {
      const { error: delErr } = await sb
        .from(table)
        .delete()
        .eq('user_id', ownerId)
        .in('id', chunk);
      if (delErr) {
        throw new Error(sanitizeSupabaseError(delErr, 'Unable to remove deleted items.'));
      }
    }
  }

  async updatePreferences(
    userId: string,
    patch: Partial<UserPreferences>,
    emailFallback = ''
  ): Promise<UserProfile> {
    await this.init();
    const sb = this.getSupabase();
    const ownerId = await this.resolveVerifiedUserId(userId);

    const metaUpdates: Record<string, unknown> = {};
    if (patch.firstName !== undefined) metaUpdates.first_name = patch.firstName;
    if (patch.lastName !== undefined) metaUpdates.last_name = patch.lastName;
    if (patch.qrEnabled !== undefined) metaUpdates.qr_enabled = patch.qrEnabled;
    if (patch.qrAutoAccept !== undefined) metaUpdates.qr_auto_accept = patch.qrAutoAccept;
    if (patch.qrToken !== undefined) metaUpdates.qr_token = patch.qrToken;
    if (patch.appearance !== undefined) metaUpdates.appearance = patch.appearance;
    if (patch.dateFormat !== undefined) metaUpdates.date_format = patch.dateFormat;
    if (patch.language !== undefined) {
      metaUpdates.language = patch.language;
      try {
        window.localStorage.setItem(`kadam_language_v1_${ownerId}`, patch.language);
      } catch {
        // ignore
      }
    }
    if (patch.homePage !== undefined) metaUpdates.home_page = patch.homePage;
    if (patch.notifyUploads !== undefined) metaUpdates.notify_uploads = patch.notifyUploads;
    if (patch.notifyShares !== undefined) metaUpdates.notify_shares = patch.notifyShares;
    if (patch.notifyQuota !== undefined) metaUpdates.notify_quota = patch.notifyQuota;
    if (patch.notifyTrash !== undefined) metaUpdates.notify_trash = patch.notifyTrash;
    if (patch.notifyDesktop !== undefined) metaUpdates.notify_desktop = patch.notifyDesktop;
    if (patch.emailAll !== undefined) metaUpdates.email_all = patch.emailAll;
    if (patch.emailShares !== undefined) metaUpdates.email_shares = patch.emailShares;
    if (patch.emailActivity !== undefined) metaUpdates.email_activity = patch.emailActivity;
    if (patch.emailQuota !== undefined) metaUpdates.email_quota = patch.emailQuota;
    if (patch.binRetentionDays !== undefined) metaUpdates.bin_retention_days = patch.binRetentionDays;
    if (patch.sortScope !== undefined) metaUpdates.sort_scope = patch.sortScope;
    if (patch.subfolderGalleryView !== undefined)
      metaUpdates.subfolder_gallery_view = patch.subfolderGalleryView;
    if (patch.showRecentActivity !== undefined)
      metaUpdates.show_recent_activity = patch.showRecentActivity;
    if (patch.folderColorLabels !== undefined)
      metaUpdates.folder_color_labels = patch.folderColorLabels;
    if (patch.confirmDragUpload !== undefined)
      metaUpdates.confirm_drag_upload = patch.confirmDragUpload;
    if (patch.confirmTrashMove !== undefined) metaUpdates.confirm_trash_move = patch.confirmTrashMove;
    if (patch.confirmEmptyBin !== undefined) metaUpdates.confirm_empty_bin = patch.confirmEmptyBin;
    if (patch.confirmRemoveShare !== undefined)
      metaUpdates.confirm_remove_share = patch.confirmRemoveShare;
    if (patch.enableVersioning !== undefined) metaUpdates.enable_versioning = patch.enableVersioning;
    if (patch.parallelUploads !== undefined) metaUpdates.parallel_uploads = patch.parallelUploads;
    if (patch.parallelDownloads !== undefined)
      metaUpdates.parallel_downloads = patch.parallelDownloads;
    if (patch.desktopTransferSync !== undefined)
      metaUpdates.desktop_transfer_sync = patch.desktopTransferSync;
    if (patch.presenceStatus !== undefined) metaUpdates.presence_status = patch.presenceStatus;
    if (patch.alwaysShowStatus !== undefined) metaUpdates.always_show_status = patch.alwaysShowStatus;
    if (patch.showLastSeen !== undefined) metaUpdates.show_last_seen = patch.showLastSeen;
    if (patch.autoAwayEnabled !== undefined) metaUpdates.auto_away_enabled = patch.autoAwayEnabled;
    if (patch.autoAwayHours !== undefined) metaUpdates.auto_away_hours = patch.autoAwayHours;
    if (patch.autoAwayMinutes !== undefined) metaUpdates.auto_away_minutes = patch.autoAwayMinutes;
    if (patch.notesListView !== undefined) metaUpdates.notes_list_view = patch.notesListView;
    if (patch.enableLinkPreviews !== undefined)
      metaUpdates.enable_link_previews = patch.enableLinkPreviews;
    if (patch.doNotDisturb !== undefined) metaUpdates.do_not_disturb = patch.doNotDisturb;
    if (patch.contactVerification !== undefined)
      metaUpdates.contact_verification = patch.contactVerification;
    if (patch.soundNotifications !== undefined)
      metaUpdates.sound_notifications = patch.soundNotifications;
    if (patch.dismissedDeviceFolderIds !== undefined) {
      metaUpdates.dismissed_device_folder_ids = patch.dismissedDeviceFolderIds;
    }

    // Store DOB / Country strictly in profiles table (fail closed if columns are missing)
    const profileUpdates: Record<string, unknown> = {};
    if (patch.firstName !== undefined || patch.lastName !== undefined) {
      const combined = [patch.firstName ?? '', patch.lastName ?? ''].join(' ').trim();
      if (combined) {
        metaUpdates.full_name = combined;
        profileUpdates.full_name = combined;
      }
    }
    if (patch.birthDay !== undefined) profileUpdates.birth_day = patch.birthDay;
    if (patch.birthMonth !== undefined) profileUpdates.birth_month = patch.birthMonth;
    if (patch.birthYear !== undefined) profileUpdates.birth_year = patch.birthYear;
    if (patch.country !== undefined) profileUpdates.country = patch.country;

    if (Object.keys(profileUpdates).length > 0) {
      profileUpdates.updated_at = new Date().toISOString();
      const { error: profErr } = await sb
        .from('profiles')
        .update(profileUpdates)
        .eq('id', ownerId);
      if (profErr) {
        if (isMissingTableOrColumnError(profErr.message || '')) {
          throw new Error(
            'Profile fields are not available in the database schema. Apply pending migrations first.'
          );
        }
        throw new Error(sanitizeSupabaseError(profErr, 'Unable to update profile settings.'));
      }
      if (patch.birthDay !== undefined) metaUpdates.birth_day = null;
      if (patch.birthMonth !== undefined) metaUpdates.birth_month = null;
      if (patch.birthYear !== undefined) metaUpdates.birth_year = null;
      if (patch.country !== undefined) metaUpdates.country = null;
    }

    // Contacts & Notes storage tables are not currently in use (never fire 404 REST writes or store in user_metadata)
    if (patch.contacts !== undefined || patch.notes !== undefined) {
      throw new Error('Contacts and Notes storage is not enabled in this workspace.');
    }

    // Store Devices strictly in user_devices RLS table (never write devices to localStorage or user_metadata)
    if (patch.devices !== undefined) {
      try {
        window.localStorage.removeItem(`kadam_devices_v1_${ownerId}`);
      } catch {
        // ignore
      }
      const rows = patch.devices.map((d) => this.toDeviceRow(ownerId, d));
      await this.syncCollectionRows('user_devices', ownerId, rows);
      metaUpdates.devices = null;
    }

    let resolvedEmail = emailFallback;
    let resolvedFullName = '';
    let resolvedCreatedAt: string | undefined;

    if (Object.keys(metaUpdates).length > 0) {
      const { data: userRes, error: authErr } = await sb.auth.updateUser({ data: metaUpdates });
      if (authErr) {
        throw new Error(formatSupabaseAuthError(authErr, 'Unable to update preferences'));
      }
      resolvedEmail = userRes.user?.email || emailFallback;
      resolvedFullName = (userRes.user?.user_metadata?.full_name as string | undefined) || '';
      resolvedCreatedAt = userRes.user?.created_at;
    } else {
      const { data: userRes } = await sb.auth.getUser();
      resolvedEmail = userRes.user?.email || emailFallback;
      resolvedFullName = (userRes.user?.user_metadata?.full_name as string | undefined) || '';
      resolvedCreatedAt = userRes.user?.created_at;
    }

    return this.fetchSupabaseProfile(
      ownerId,
      resolvedEmail,
      resolvedFullName,
      resolvedCreatedAt
    );
  }

  async deleteOwnAccountData(
    userId: string,
    confirmation = 'DELETE',
    currentPassword = ''
  ): Promise<void> {
    await this.init();
    const sb = this.getSupabase();
    const ownerId = await this.resolveVerifiedUserId(userId);

    if (confirmation.trim().toUpperCase() !== 'DELETE') {
      throw new Error('Type DELETE to confirm permanent account deletion.');
    }
    if (!currentPassword) {
      throw new Error('Current password is required to confirm account deletion.');
    }

    // Always acquire a freshly issued JWT via ephemeral password re-authentication so
    // server-side iat recency checks succeed even for long-lived browser sessions.
    const { accessToken } = await this.reauthenticateCurrentUser(currentPassword);

    const res = await fetch('/api/account', {
      method: 'DELETE',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({
        userId: ownerId,
        confirmation: confirmation.trim(),
        password: currentPassword,
      }),
    });
    const body = (await res.json().catch(() => ({}))) as {
      deleted?: boolean;
      error?: string;
    };
    if (!res.ok || !body.deleted) {
      throw new Error(
        sanitizeSupabaseError(body.error, 'Unable to delete account safely. Please try again.')
      );
    }

    try {
      window.localStorage.removeItem(`kadam_language_v1_${ownerId}`);
      window.localStorage.removeItem(`kadam_devices_v1_${ownerId}`);
    } catch {
      // ignore
    }
    this.clearCachedShareTokens(ownerId);

    await sb.auth.signOut().catch(() => {});
  }

  private async cleanupAvatarObject(
    userId: string,
    targetPath: string
  ): Promise<{ removed: boolean; error?: string }> {
    const cfg = await this.init();
    const sb = this.getSupabase();
    const ownerId = await this.resolveVerifiedUserId(userId);

    const validation = validateAvatarObjectPath(ownerId, targetPath);
    if (!validation.valid) {
      return { removed: false, error: validation.reason };
    }
    const validPath = validation.path;

    const { data: currentCheck, error: profErr } = await sb
      .from('profiles')
      .select('avatar_path')
      .eq('id', ownerId)
      .maybeSingle();
    if (profErr) {
      return {
        removed: false,
        error: sanitizeSupabaseError(profErr, 'Unable to verify active avatar.'),
      };
    }

    const currentClean = this.sanitizeOwnedAvatarPath(
      ownerId,
      currentCheck?.avatar_path,
      cfg.storageBucket
    );
    if (currentClean === validPath) {
      return { removed: false, error: 'Cannot remove the currently active avatar.' };
    }

    const { data: matchedFiles, error: filesErr } = await sb
      .from('files')
      .select('id')
      .eq('user_id', ownerId)
      .eq('storage_path', validPath)
      .limit(1);
    if (filesErr) {
      return {
        removed: false,
        error: sanitizeSupabaseError(filesErr, 'Unable to check existing files.'),
      };
    }
    if (Array.isArray(matchedFiles) && matchedFiles.length > 0) {
      return { removed: false, error: 'Cannot delete a cloud drive file via avatar cleanup.' };
    }

    const { data: removedData, error: rmErr } = await sb.storage
      .from(cfg.storageBucket)
      .remove([validPath]);
    if (!rmErr && Array.isArray(removedData) && removedData.length > 0) {
      return { removed: true };
    }

    const { data: sessionRes } = await sb.auth.getSession();
    const token = sessionRes.session?.access_token;
    if (!token) {
      return {
        removed: false,
        error: sanitizeSupabaseError(rmErr, 'Unable to authenticate previous avatar cleanup.'),
      };
    }

    try {
      const res = await fetch('/api/avatar/cleanup', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ oldPath: validPath }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        removed?: boolean;
        error?: string;
      };
      if (res.ok && body.removed === true) {
        return { removed: true };
      }
      return {
        removed: false,
        error: sanitizeSupabaseError(
          body.error || rmErr,
          `Previous avatar cleanup failed (${res.status}).`
        ),
      };
    } catch (err) {
      return {
        removed: false,
        error: sanitizeSupabaseError(
          err instanceof Error ? err.message : rmErr,
          'Previous avatar cleanup request failed.'
        ),
      };
    }
  }

  async uploadAvatar(userId: string, file: File): Promise<UserProfile> {
    const cfg = await this.init();
    const sb = this.getSupabase();
    const ownerId = await this.resolveVerifiedUserId(userId);
    if (!file.type.startsWith('image/')) {
      throw new Error('Please choose a valid image file.');
    }
    if (file.size > 6 * 1024 * 1024) {
      throw new Error('Please choose an image smaller than 6 MB.');
    }

    const { data: existingProfile } = await sb
      .from('profiles')
      .select('avatar_path')
      .eq('id', ownerId)
      .maybeSingle();
    const oldAvatarPath = this.sanitizeOwnedAvatarPath(
      ownerId,
      existingProfile?.avatar_path,
      cfg.storageBucket
    );

    const safeName =
      file.name.replace(/[^\w.\-]/g, '_').replace(/\.\.+/g, '_') || 'avatar.png';
    const contentType = file.type || 'image/png';
    let storagePath = `${ownerId}/avatars/${Date.now()}-${safeName}`;
    let fallbackSignedUrl: string | null = null;

    const { error: uploadErr } = await sb.storage
      .from(cfg.storageBucket)
      .upload(storagePath, file, { contentType, upsert: false });

    if (uploadErr) {
      const { data: sessionRes } = await sb.auth.getSession();
      const token = sessionRes.session?.access_token;
      if (!token) throw new Error(sanitizeSupabaseError(uploadErr, 'Avatar upload failed.'));

      const base64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
          const result = String(reader.result || '');
          const comma = result.indexOf(',');
          resolve(comma >= 0 ? result.slice(comma + 1) : result);
        };
        reader.onerror = () => reject(new Error('Unable to read selected image file.'));
        reader.readAsDataURL(file);
      });

      const res = await fetch('/api/avatar/upload', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ fileName: safeName, mimeType: contentType, base64 }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        storagePath?: string;
        signedUrl?: string | null;
        error?: string;
      };
      if (!res.ok || !body.storagePath) {
        throw new Error(sanitizeSupabaseError(body.error || uploadErr, 'Avatar upload failed.'));
      }
      const validatedServerPath = this.sanitizeOwnedAvatarPath(
        ownerId,
        body.storagePath,
        cfg.storageBucket
      );
      if (!validatedServerPath) {
        throw new Error('Server returned an invalid avatar path.');
      }
      storagePath = validatedServerPath;
      fallbackSignedUrl = body.signedUrl || null;
    }

    let verifiedSignedUrl: string;
    try {
      verifiedSignedUrl = await this.verifyStorageObjectAndImage(
        ownerId,
        cfg.storageBucket,
        storagePath,
        fallbackSignedUrl
      );
    } catch (verifyErr) {
      await this.cleanupAvatarObject(ownerId, storagePath);
      throw verifyErr instanceof Error
        ? verifyErr
        : new Error('Unable to verify uploaded avatar image.');
    }

    const { data: sessionData } = await sb.auth.getSession();
    const userEmail = sessionData.session?.user?.email || '';
    const userMetaName = (sessionData.session?.user?.user_metadata?.full_name as string) || '';

    let profileRow: Record<string, any> | null = null;
    const { data: updatedRow, error: updateErr } = await sb
      .from('profiles')
      .update({ avatar_path: storagePath, updated_at: new Date().toISOString() })
      .eq('id', ownerId)
      .select('*')
      .maybeSingle();

    if (updatedRow) {
      profileRow = updatedRow;
    } else if (!updateErr) {
      const { data: insertedRow, error: insertErr } = await sb
        .from('profiles')
        .insert({
          id: ownerId,
          email: userEmail,
          full_name: userMetaName || userEmail.split('@')[0] || 'User',
          plan_name: 'Free',
          storage_limit_bytes: 21474836480,
          avatar_path: storagePath,
          updated_at: new Date().toISOString(),
        })
        .select('*')
        .maybeSingle();
      if (!insertErr) {
        profileRow = insertedRow;
      } else if (
        insertErr.code === '23505' ||
        /duplicate key|unique constraint/i.test(insertErr.message || '')
      ) {
        const { data: raceRow, error: raceErr } = await sb
          .from('profiles')
          .update({ avatar_path: storagePath, updated_at: new Date().toISOString() })
          .eq('id', ownerId)
          .select('*')
          .maybeSingle();
        if (raceErr) {
          await this.cleanupAvatarObject(ownerId, storagePath);
          throw new Error(sanitizeSupabaseError(raceErr, 'Unable to save avatar profile.'));
        }
        profileRow = raceRow;
      } else {
        await this.cleanupAvatarObject(ownerId, storagePath);
        throw new Error(sanitizeSupabaseError(insertErr, 'Unable to save avatar profile.'));
      }
    } else {
      await this.cleanupAvatarObject(ownerId, storagePath);
      throw new Error(sanitizeSupabaseError(updateErr, 'Unable to save avatar profile.'));
    }

    const updated = await this.fetchSupabaseProfile(
      ownerId,
      (profileRow?.email as string | undefined) || userEmail,
      (profileRow?.full_name as string | undefined) || userMetaName,
      profileRow?.created_at as string | undefined
    );

    const finalProfile: UserProfile = updated.avatarUrl
      ? { ...updated, avatarCleanupWarning: null }
      : { ...updated, avatarUrl: verifiedSignedUrl, avatarCleanupWarning: null };

    // Only delete the previous avatar after new upload, verification, and DB update all succeed
    if (oldAvatarPath && oldAvatarPath !== storagePath) {
      const cleanupRes = await this.cleanupAvatarObject(ownerId, oldAvatarPath);
      if (!cleanupRes.removed) {
        finalProfile.avatarCleanupWarning =
          cleanupRes.error || 'Previous avatar could not be deleted.';
      }
    }

    return finalProfile;
  }

  async fetchWorkspace(userId: string): Promise<CloudWorkspaceData> {
    await this.init();
    const sb = this.getSupabase();
    const [
      foldersRes,
      filesRes,
      sharesRes,
      albumsRes,
      initialAlbumItemsRes,
      playlistsRes,
      initialPlaylistItemsRes,
    ] = await Promise.all([
      sb.from('folders').select('*').eq('user_id', userId).order('name', { ascending: true }),
      sb.from('files').select('*').eq('user_id', userId).order('created_at', { ascending: false }),
      sb
        .from('shared_links')
        .select('*')
        .eq('user_id', userId)
        .order('created_at', { ascending: false }),
      sb.from('albums').select('*').eq('user_id', userId).order('created_at', { ascending: false }),
      sb
        .from('album_items')
        .select('*')
        .eq('user_id', userId)
        .order('position', { ascending: true })
        .order('created_at', { ascending: true }),
      sb
        .from('playlists')
        .select('*')
        .eq('user_id', userId)
        .order('created_at', { ascending: false }),
      sb
        .from('playlist_items')
        .select('*')
        .eq('user_id', userId)
        .order('position', { ascending: true })
        .order('created_at', { ascending: true }),
    ]);

    let albumItemsRes = initialAlbumItemsRes;
    if (
      albumItemsRes.error &&
      isMissingTableOrColumnError(albumItemsRes.error.message || '')
    ) {
      albumItemsRes = await sb
        .from('album_items')
        .select('*')
        .eq('user_id', userId)
        .order('created_at', { ascending: true });
    }

    let playlistItemsRes = initialPlaylistItemsRes;
    if (
      playlistItemsRes.error &&
      isMissingTableOrColumnError(playlistItemsRes.error.message || '')
    ) {
      playlistItemsRes = await sb
        .from('playlist_items')
        .select('*')
        .eq('user_id', userId)
        .order('created_at', { ascending: true });
    }

    if (foldersRes.error) throw new Error(sanitizeSupabaseError(foldersRes.error, 'Unable to load folders.'));
    if (filesRes.error) throw new Error(sanitizeSupabaseError(filesRes.error, 'Unable to load files.'));

    this.recordColumns('folders', foldersRes.data);
    this.recordColumns('files', filesRes.data);
    this.recordColumns('shared_links', sharesRes.data);

    const folders: CloudFolder[] = (foldersRes.data || []).map((r) => mapFolderRow(r));

    const files: CloudFile[] = (filesRes.data || []).map((r) => mapFileRow(r));

    const cachedShareTokens = this.readCachedShareTokens(userId);
    const shares: SharedLink[] = await Promise.all(
      (sharesRes.data || []).map(async (r) => {
        const mapped = mapShareRow(r);
        const expectedHash =
          typeof r.token_hash === 'string' && r.token_hash.trim() ? r.token_hash.trim() : '';
        if (mapped.token && expectedHash && (await hashShareToken(mapped.token)) !== expectedHash) {
          mapped.token = '';
        }
        if (mapped.token) {
          this.ephemeralShareTokens.set(mapped.id, mapped.token);
        } else {
          const cached = this.ephemeralShareTokens.get(mapped.id) || cachedShareTokens[mapped.id];
          if (cached) {
            mapped.token = cached;
            this.ephemeralShareTokens.set(mapped.id, cached);
          }
        }
        return mapped;
      })
    );

    const albumMap = new Map<string, string[]>();
    for (const item of albumItemsRes.data || []) {
      const arr = albumMap.get(item.album_id) || [];
      arr.push(item.file_id);
      albumMap.set(item.album_id, arr);
    }

    const albums: Album[] = (albumsRes.data || []).map((r) => ({
      id: r.id,
      userId: r.user_id,
      name: r.name,
      description: r.description || '',
      coverFileId: r.cover_file_id,
      itemIds: albumMap.get(r.id) || [],
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    }));

    const playlistMap = new Map<string, string[]>();
    for (const item of playlistItemsRes.data || []) {
      const arr = playlistMap.get(item.playlist_id) || [];
      arr.push(item.file_id);
      playlistMap.set(item.playlist_id, arr);
    }

    const playlists: Playlist[] = (playlistsRes.data || []).map((r) => ({
      id: r.id,
      userId: r.user_id,
      name: r.name,
      description: r.description || '',
      itemIds: playlistMap.get(r.id) || [],
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    }));

    return { folders, files, shares, albums, playlists };
  }

  async createFolder(
    userId: string,
    name: string,
    parentId: string | null,
    iconVariant: 'folder' | 'camera' = 'folder'
  ): Promise<CloudFolder> {
    await this.init();
    const sb = this.getSupabase();
    const ownerId = await this.resolveVerifiedUserId(userId);
    const { data, error } = await sb
      .from('folders')
      .insert({
        user_id: ownerId,
        parent_id: parentId,
        name,
        icon_variant: iconVariant,
      })
      .select('*')
      .single();
    if (error) throw new Error(sanitizeSupabaseError(error, 'Unable to create folder.'));
    this.recordColumns('folders', [data]);
    return mapFolderRow(data);
  }

  async updateFolder(
    id: string,
    patch: Partial<{
      name: string;
      isFavorite: boolean;
      parentId: string | null;
      deletedAt: string | null;
    }>,
    userId?: string
  ): Promise<void> {
    await this.init();
    const updates: Record<string, unknown> = {};
    if (this.hasTableColumn('folders', undefined, 'updated_at', undefined, true)) {
      updates.updated_at = new Date().toISOString();
    }
    if (patch.name !== undefined) updates.name = patch.name;
    if (patch.isFavorite !== undefined) updates.is_favorite = patch.isFavorite;
    if (patch.parentId !== undefined) updates.parent_id = patch.parentId;
    if (
      patch.deletedAt !== undefined &&
      this.hasTableColumn('folders', undefined, 'deleted_at', undefined, true)
    ) {
      updates.deleted_at = patch.deletedAt;
    }
    await this.updateRowWithSchemaFallback('folders', id, updates, undefined, userId);
  }

  async trashFolder(folder: CloudFolder): Promise<void> {
    await this.init();
    const now = new Date().toISOString();
    const meta = folder.trashMetaFields;
    const updates: Record<string, unknown> = {};
    if (this.hasTableColumn('folders', meta, 'updated_at', 'hasUpdatedAt', true)) {
      updates.updated_at = now;
    }
    if (this.hasTableColumn('folders', meta, 'deleted_at', 'hasDeletedAt', true)) {
      updates.deleted_at = now;
    }
    if (this.hasTableColumn('folders', meta, 'trashed_at', 'hasTrashedAt')) {
      updates.trashed_at = now;
    }
    if (this.hasTableColumn('folders', meta, 'is_trashed', 'hasIsTrashed')) {
      updates.is_trashed = true;
    }
    if (this.hasTableColumn('folders', meta, 'trashed', 'hasTrashed')) {
      updates.trashed = true;
    }
    if (this.hasTableColumn('folders', meta, 'is_deleted', 'hasIsDeleted')) {
      updates.is_deleted = true;
    }
    if (this.hasTableColumn('folders', meta, 'deleted', 'hasDeleted')) {
      updates.deleted = true;
    }
    if (this.hasTableColumn('folders', meta, 'status', 'hasStatus')) {
      updates.status = 'trashed';
    }
    await this.updateRowWithSchemaFallback(
      'folders',
      folder.id,
      updates,
      () => ({
        name: makeTrashedName(folder.name),
      }),
      folder.userId
    );
  }

  async restoreFolder(folder: CloudFolder, allFolders: CloudFolder[] = []): Promise<void> {
    await this.init();
    const meta = folder.trashMetaFields;
    const restoredName = getDisplayFolderName(folder);
    const updates: Record<string, unknown> = {};
    if (this.hasTableColumn('folders', meta, 'updated_at', 'hasUpdatedAt', true)) {
      updates.updated_at = new Date().toISOString();
    }
    if (this.hasTableColumn('folders', meta, 'deleted_at', 'hasDeletedAt', true)) {
      updates.deleted_at = null;
    }
    if (restoredName && (restoredName !== folder.name || hasTrashedNamePrefix(folder.name))) {
      updates.name = restoredName;
    }
    const folderMap = buildFolderMap(allFolders);
    if (folder.parentId && isFolderIdTrashed(folder.parentId, folderMap)) {
      updates.parent_id = null;
    }
    if (this.hasTableColumn('folders', meta, 'trashed_at', 'hasTrashedAt')) {
      updates.trashed_at = null;
    }
    if (this.hasTableColumn('folders', meta, 'is_trashed', 'hasIsTrashed')) {
      updates.is_trashed = false;
    }
    if (this.hasTableColumn('folders', meta, 'trashed', 'hasTrashed')) {
      updates.trashed = false;
    }
    if (this.hasTableColumn('folders', meta, 'is_deleted', 'hasIsDeleted')) {
      updates.is_deleted = false;
    }
    if (this.hasTableColumn('folders', meta, 'deleted', 'hasDeleted')) {
      updates.deleted = false;
    }
    if (this.hasTableColumn('folders', meta, 'status', 'hasStatus')) {
      updates.status = 'active';
    }
    await this.updateRowWithSchemaFallback('folders', folder.id, updates, undefined, folder.userId);
  }

  async deleteFolderPermanently(
    id: string,
    allFolders: CloudFolder[] = [],
    allFiles: CloudFile[] = [],
    userId?: string
  ): Promise<void> {
    const cfg = await this.init();
    const sb = this.getSupabase();
    const ownerId = await this.resolveVerifiedUserId(userId);

    const mergedFoldersMap = new Map<string, CloudFolder>();
    for (const folder of allFolders) {
      if (folder.userId === ownerId) {
        mergedFoldersMap.set(folder.id, folder);
      }
    }
    const { data: dbFolders, error: dbFoldersErr } = await sb
      .from('folders')
      .select('id, user_id, parent_id')
      .eq('user_id', ownerId);
    if (dbFoldersErr) {
      throw new Error(sanitizeSupabaseError(dbFoldersErr, 'Unable to load folders for deletion.'));
    }
    for (const row of dbFolders || []) {
      if (!mergedFoldersMap.has(row.id)) {
        mergedFoldersMap.set(row.id, {
          id: row.id,
          userId: row.user_id || ownerId,
          parentId: row.parent_id ?? null,
          name: '',
          isFavorite: false,
          iconVariant: 'folder',
          deletedAt: null,
          createdAt: '',
          updatedAt: '',
        });
      }
    }

    if (!mergedFoldersMap.has(id)) {
      throw new Error('Folder not found or permission denied.');
    }

    const folderIdsToDelete = collectDescendantFolderIds([id], Array.from(mergedFoldersMap.values()));
    const folderIdList = Array.from(folderIdsToDelete);

    const fileIdSet = new Set<string>();
    const storagePathSet = new Set<string>();

    for (const file of allFiles) {
      if (file.userId === ownerId && file.folderId && folderIdsToDelete.has(file.folderId)) {
        fileIdSet.add(file.id);
        const cleanPath = normalizeStoragePath(file.storagePath, cfg.storageBucket);
        if (cleanPath && isOwnedStoragePath(cleanPath, ownerId, cfg.storageBucket)) {
          storagePathSet.add(cleanPath);
        }
      }
    }

    for (const folderChunk of chunkArray(folderIdList, 100)) {
      const { data: childFiles, error: childErr } = await sb
        .from('files')
        .select('id, storage_path')
        .eq('user_id', ownerId)
        .in('folder_id', folderChunk);
      if (childErr) {
        throw new Error(sanitizeSupabaseError(childErr, 'Unable to inspect folder files.'));
      }
      for (const f of childFiles || []) {
        if (f.id) fileIdSet.add(f.id);
        const cleanPath = normalizeStoragePath(f.storage_path || '', cfg.storageBucket);
        if (cleanPath && isOwnedStoragePath(cleanPath, ownerId, cfg.storageBucket)) {
          storagePathSet.add(cleanPath);
        }
      }
    }

    const storagePaths = Array.from(storagePathSet);
    for (const pathChunk of chunkArray(storagePaths, 100)) {
      const { error: storageErr } = await sb.storage.from(cfg.storageBucket).remove(pathChunk);
      if (storageErr) {
        throw new Error(sanitizeSupabaseError(storageErr, 'Unable to delete stored files.'));
      }
    }

    const fileIds = Array.from(fileIdSet);
    for (const fileChunk of chunkArray(fileIds, 100)) {
      const { error: deleteFilesErr } = await sb
        .from('files')
        .delete()
        .eq('user_id', ownerId)
        .in('id', fileChunk);
      if (deleteFilesErr) {
        throw new Error(sanitizeSupabaseError(deleteFilesErr, 'Unable to delete file records.'));
      }
    }

    for (const folderChunk of chunkArray(folderIdList, 100)) {
      const { error } = await sb
        .from('folders')
        .delete()
        .eq('user_id', ownerId)
        .in('id', folderChunk);
      if (error) {
        throw new Error(sanitizeSupabaseError(error, 'Unable to delete folders.'));
      }
    }
  }

  private async uploadStorageObjectWithProgress(
    supabaseUrl: string,
    anonKey: string,
    accessToken: string,
    bucket: string,
    storagePath: string,
    file: File,
    onByteProgress?: (loaded: number, total: number) => void,
    signal?: AbortSignal
  ): Promise<void> {
    if (signal?.aborted) {
      throw new Error('Upload was cancelled.');
    }

    if (typeof XMLHttpRequest === 'undefined' || !supabaseUrl || !anonKey || !accessToken) {
      const sb = this.getSupabase();
      const { error: uploadErr } = await sb.storage
        .from(bucket)
        .upload(storagePath, file, { contentType: file.type || 'application/octet-stream' });
      if (uploadErr) {
        throw new Error(sanitizeSupabaseError(uploadErr, 'Unable to upload file to storage.'));
      }
      onByteProgress?.(file.size, Math.max(1, file.size));
      return;
    }

    const encodedPath = storagePath
      .split('/')
      .map((seg) => encodeURIComponent(seg))
      .join('/');
    const endpoint = `${supabaseUrl.replace(/\/+$/, '')}/storage/v1/object/${encodeURIComponent(bucket)}/${encodedPath}`;

    await new Promise<void>((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      const handleAbortSignal = () => {
        try {
          xhr.abort();
        } catch {
          // ignore
        }
      };
      if (signal) {
        signal.addEventListener('abort', handleAbortSignal, { once: true });
      }
      const cleanupSignal = () => {
        if (signal) {
          signal.removeEventListener('abort', handleAbortSignal);
        }
      };

      xhr.open('POST', endpoint, true);
      xhr.setRequestHeader('Authorization', `Bearer ${accessToken}`);
      xhr.setRequestHeader('apikey', anonKey);
      xhr.setRequestHeader('x-upsert', 'false');
      xhr.setRequestHeader('Content-Type', file.type || 'application/octet-stream');

      xhr.upload.onprogress = (ev) => {
        if (ev.lengthComputable && ev.total > 0) {
          onByteProgress?.(ev.loaded, ev.total);
        }
      };

      xhr.onload = () => {
        cleanupSignal();
        if (xhr.status >= 200 && xhr.status < 300) {
          onByteProgress?.(file.size, Math.max(1, file.size));
          resolve();
          return;
        }
        let message = 'Unable to upload file to storage.';
        try {
          const parsed = JSON.parse(xhr.responseText || '{}') as { message?: string; error?: string };
          if (parsed.message || parsed.error) {
            message = sanitizeSupabaseError(parsed.message || parsed.error, message);
          }
        } catch {
          // ignore JSON parse failure
        }
        reject(new Error(message));
      };

      xhr.onerror = () => {
        cleanupSignal();
        reject(new Error('Network error while uploading file to storage.'));
      };
      xhr.onabort = () => {
        cleanupSignal();
        reject(new Error('Upload was cancelled.'));
      };
      xhr.send(file);
    });
  }

  async uploadFilesWithProgress(
    userId: string,
    fileList: File[],
    folderId: string | null,
    callbacks?: {
      signal?: AbortSignal;
      onOverallProgress?: (completed: number, total: number) => void;
      onFileState?: (
        index: number,
        state: {
          status: 'uploading' | 'success' | 'error';
          progressPct: number;
          loadedBytes: number;
          totalBytes: number;
          error?: string;
          uploadedFile?: CloudFile;
        }
      ) => void;
    },
    parallelConnections = 6
  ): Promise<{ uploaded: CloudFile[]; failedCount: number; errors: string[] }> {
    const cfg = await this.init();
    const sb = this.getSupabase();
    const ownerId = await this.resolveVerifiedUserId(userId);
    const { data: sessionRes } = await sb.auth.getSession();
    const accessToken = sessionRes.session?.access_token || '';
    if (!accessToken) {
      throw new Error('Authenticated user session is required to upload files.');
    }

    const created: Array<CloudFile | undefined> = new Array(fileList.length);
    const errors: string[] = [];
    let nextIndex = 0;
    let completedCount = 0;

    const workerCount = Math.max(
      1,
      Math.min(8, Math.round(parallelConnections / 2), fileList.length)
    );

    const runWorker = async () => {
      while (true) {
        if (callbacks?.signal?.aborted) break;
        const idx = nextIndex;
        nextIndex += 1;
        if (idx >= fileList.length) break;

        const file = fileList[idx];
        const totalBytes = Math.max(1, file.size);
        callbacks?.onFileState?.(idx, {
          status: 'uploading',
          progressPct: 0,
          loadedBytes: 0,
          totalBytes: file.size,
        });

        try {
          if (callbacks?.signal?.aborted) {
            throw new Error('Upload was cancelled.');
          }
          if (!file.name) {
            throw new Error('Invalid file name.');
          }
          // Extract EXIF read-only without mutating the original File object
          const preExif = isExifCandidateNameOrMime(file.name, file.type)
            ? await extractExifFromBlobOrBuffer(file, file.lastModified)
            : null;

          const safeName =
            file.name.replace(/[^\w.\- ()]/g, '_').replace(/\.\.+/g, '_') || 'file';
          const storagePath = `${ownerId}/${crypto.randomUUID()}-${safeName}`;

          await this.uploadStorageObjectWithProgress(
            cfg.supabaseUrl,
            cfg.supabaseAnonKey,
            accessToken,
            cfg.storageBucket,
            storagePath,
            file,
            (loaded, total) => {
              const pct = Math.min(95, Math.round((loaded / Math.max(1, total)) * 95));
              callbacks?.onFileState?.(idx, {
                status: 'uploading',
                progressPct: pct,
                loadedBytes: loaded,
                totalBytes: file.size,
              });
            },
            callbacks?.signal
          );

          const category = detectFileCategory(file.type || '', file.name);
          const { data, error } = await sb
            .from('files')
            .insert({
              user_id: ownerId,
              folder_id: folderId,
              name: file.name,
              storage_path: storagePath,
              mime_type: file.type || 'application/octet-stream',
              size_bytes: file.size,
              category,
            })
            .select('*')
            .single();

          if (error) {
            await sb.storage.from(cfg.storageBucket).remove([storagePath]).catch(() => {});
            throw new Error(sanitizeSupabaseError(error, 'Unable to save uploaded file metadata.'));
          }

          if (preExif) {
            setCachedExifMetadata(storagePath, preExif);
          }

          this.recordColumns('files', [data]);
          const mapped = mapFileRow(data);
          created[idx] = mapped;
          completedCount += 1;
          callbacks?.onOverallProgress?.(completedCount, fileList.length);
          callbacks?.onFileState?.(idx, {
            status: 'success',
            progressPct: 100,
            loadedBytes: file.size,
            totalBytes: file.size,
            uploadedFile: mapped,
          });
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Unable to upload file.';
          errors.push(`${file.name}: ${msg}`);
          completedCount += 1;
          callbacks?.onOverallProgress?.(completedCount, fileList.length);
          callbacks?.onFileState?.(idx, {
            status: 'error',
            progressPct: 0,
            loadedBytes: 0,
            totalBytes: totalBytes === 1 && file.size === 0 ? 0 : file.size,
            error: msg,
          });
        }
      }
    };

    await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
    return {
      uploaded: created.filter((f): f is CloudFile => Boolean(f)),
      failedCount: errors.length,
      errors,
    };
  }

  async uploadFiles(
    userId: string,
    fileList: File[],
    folderId: string | null,
    onProgress?: (completed: number, total: number) => void,
    parallelConnections = 6
  ): Promise<CloudFile[]> {
    const result = await this.uploadFilesWithProgress(
      userId,
      fileList,
      folderId,
      {
        onOverallProgress: onProgress,
      },
      parallelConnections
    );
    if (result.failedCount > 0 && result.uploaded.length === 0) {
      throw new Error(result.errors[0] || 'File upload failed.');
    }
    return result.uploaded;
  }

  async updateFile(
    id: string,
    patch: Partial<{ name: string; isFavorite: boolean; folderId: string | null; deletedAt: string | null }>,
    userId?: string
  ): Promise<void> {
    await this.init();
    const updates: Record<string, unknown> = {};
    if (this.hasTableColumn('files', undefined, 'updated_at', undefined, true)) {
      updates.updated_at = new Date().toISOString();
    }
    if (patch.name !== undefined) updates.name = patch.name;
    if (patch.isFavorite !== undefined) updates.is_favorite = patch.isFavorite;
    if (patch.folderId !== undefined) updates.folder_id = patch.folderId;
    if (
      patch.deletedAt !== undefined &&
      this.hasTableColumn('files', undefined, 'deleted_at', undefined, true)
    ) {
      updates.deleted_at = patch.deletedAt;
    }
    await this.updateRowWithSchemaFallback('files', id, updates, undefined, userId);
  }

  async trashFile(file: CloudFile): Promise<void> {
    await this.init();
    const now = new Date().toISOString();
    const meta = file.trashMetaFields;
    const updates: Record<string, unknown> = {};
    if (this.hasTableColumn('files', meta, 'updated_at', 'hasUpdatedAt', true)) {
      updates.updated_at = now;
    }
    if (this.hasTableColumn('files', meta, 'deleted_at', 'hasDeletedAt', true)) {
      updates.deleted_at = now;
    }
    if (this.hasTableColumn('files', meta, 'trashed_at', 'hasTrashedAt')) {
      updates.trashed_at = now;
    }
    if (this.hasTableColumn('files', meta, 'is_trashed', 'hasIsTrashed')) {
      updates.is_trashed = true;
    }
    if (this.hasTableColumn('files', meta, 'trashed', 'hasTrashed')) {
      updates.trashed = true;
    }
    if (this.hasTableColumn('files', meta, 'is_deleted', 'hasIsDeleted')) {
      updates.is_deleted = true;
    }
    if (this.hasTableColumn('files', meta, 'deleted', 'hasDeleted')) {
      updates.deleted = true;
    }
    if (this.hasTableColumn('files', meta, 'status', 'hasStatus')) {
      updates.status = 'trashed';
    }
    await this.updateRowWithSchemaFallback(
      'files',
      file.id,
      updates,
      () => ({
        name: makeTrashedName(file.name),
      }),
      file.userId
    );
  }

  async restoreFile(file: CloudFile, allFolders: CloudFolder[] = []): Promise<void> {
    await this.init();
    const meta = file.trashMetaFields;
    const restoredName = getDisplayFileName(file);
    const updates: Record<string, unknown> = {};
    if (this.hasTableColumn('files', meta, 'updated_at', 'hasUpdatedAt', true)) {
      updates.updated_at = new Date().toISOString();
    }
    if (this.hasTableColumn('files', meta, 'deleted_at', 'hasDeletedAt', true)) {
      updates.deleted_at = null;
    }
    if (restoredName && (restoredName !== file.name || hasTrashedNamePrefix(file.name))) {
      updates.name = restoredName;
    }
    const folderMap = buildFolderMap(allFolders);
    if (file.folderId && isFolderIdTrashed(file.folderId, folderMap)) {
      updates.folder_id = null;
    }
    if (this.hasTableColumn('files', meta, 'trashed_at', 'hasTrashedAt')) {
      updates.trashed_at = null;
    }
    if (this.hasTableColumn('files', meta, 'is_trashed', 'hasIsTrashed')) {
      updates.is_trashed = false;
    }
    if (this.hasTableColumn('files', meta, 'trashed', 'hasTrashed')) {
      updates.trashed = false;
    }
    if (this.hasTableColumn('files', meta, 'is_deleted', 'hasIsDeleted')) {
      updates.is_deleted = false;
    }
    if (this.hasTableColumn('files', meta, 'deleted', 'hasDeleted')) {
      updates.deleted = false;
    }
    if (this.hasTableColumn('files', meta, 'status', 'hasStatus')) {
      updates.status = 'active';
    }
    await this.updateRowWithSchemaFallback('files', file.id, updates, undefined, file.userId);
  }

  async copyFileToFolder(
    userId: string,
    file: CloudFile,
    targetFolderId: string | null
  ): Promise<CloudFile> {
    const cfg = await this.init();
    const sb = this.getSupabase();
    const ownerId = await this.resolveVerifiedUserId(userId);
    const cleanSourcePath = normalizeStoragePath(file.storagePath, cfg.storageBucket);
    const displayName = getDisplayFileName(file) || 'file';
    const safeName = displayName.replace(/[^\w.\- ()]/g, '_').replace(/\.\.+/g, '_') || 'file';
    const destPath = `${ownerId}/${crypto.randomUUID()}-${safeName}`;

    if (cleanSourcePath) {
      if (!isOwnedStoragePath(cleanSourcePath, ownerId, cfg.storageBucket)) {
        throw new Error('Permission denied to copy this file.');
      }
      const { error: copyErr } = await sb.storage
        .from(cfg.storageBucket)
        .copy(cleanSourcePath, destPath);
      if (copyErr) throw new Error(sanitizeSupabaseError(copyErr, 'Unable to copy file.'));
    }

    let copyName = displayName;
    if (file.folderId === targetFolderId) {
      const dotIdx = displayName.lastIndexOf('.');
      copyName =
        dotIdx > 0
          ? `${displayName.slice(0, dotIdx)} (copy)${displayName.slice(dotIdx)}`
          : `${displayName} (copy)`;
    }

    const { data, error } = await sb
      .from('files')
      .insert({
        user_id: ownerId,
        folder_id: targetFolderId,
        name: copyName,
        storage_path: destPath,
        mime_type: file.mimeType,
        size_bytes: file.sizeBytes,
        category: file.category,
      })
      .select('*')
      .single();
    if (error) {
      await sb.storage.from(cfg.storageBucket).remove([destPath]).catch(() => {});
      throw new Error(sanitizeSupabaseError(error, 'Unable to save copied file record.'));
    }
    this.recordColumns('files', [data]);
    return mapFileRow(data);
  }

  async copyFolderToFolder(
    userId: string,
    folder: CloudFolder,
    targetParentId: string | null,
    allFolders: CloudFolder[],
    allFiles: CloudFile[]
  ): Promise<void> {
    if (targetParentId) {
      const disallowed = collectDescendantFolderIds([folder.id], allFolders);
      if (disallowed.has(targetParentId)) {
        throw new Error('Cannot copy a folder into itself or one of its subfolders.');
      }
    }

    const displayName = getDisplayFolderName(folder) || 'Folder';
    const nextName = folder.parentId === targetParentId ? `${displayName} (copy)` : displayName;
    const createdFolder = await this.createFolder(
      userId,
      nextName,
      targetParentId,
      folder.iconVariant
    );

    const directFiles = allFiles.filter(
      (f) => f.folderId === folder.id && !isFileTrashed(f)
    );
    for (const file of directFiles) {
      await this.copyFileToFolder(userId, file, createdFolder.id);
    }

    const childFolders = allFolders.filter(
      (sub) => sub.parentId === folder.id && !isDirectlyTrashedFolder(sub)
    );
    for (const sub of childFolders) {
      await this.copyFolderToFolder(userId, sub, createdFolder.id, allFolders, allFiles);
    }
  }

  async deleteFilePermanently(file: CloudFile, userId?: string): Promise<void> {
    const cfg = await this.init();
    const sb = this.getSupabase();
    const ownerId = await this.resolveVerifiedUserId(userId || file.userId);
    const cleanPath = normalizeStoragePath(file.storagePath, cfg.storageBucket);
    if (cleanPath) {
      if (!isOwnedStoragePath(cleanPath, ownerId, cfg.storageBucket)) {
        throw new Error('Permission denied for this storage object.');
      }
      const { error: storageErr } = await sb.storage.from(cfg.storageBucket).remove([cleanPath]);
      if (storageErr) {
        throw new Error(sanitizeSupabaseError(storageErr, 'Unable to delete stored file.'));
      }
    }
    const { error } = await sb
      .from('files')
      .delete()
      .eq('id', file.id)
      .eq('user_id', ownerId);
    if (error) throw new Error(sanitizeSupabaseError(error, 'Unable to delete file record.'));
  }

  async emptyRecycleBin(
    userId: string,
    trashedFiles: CloudFile[],
    trashedFolders: CloudFolder[] = [],
    allFolders: CloudFolder[] = [],
    allFiles: CloudFile[] = []
  ): Promise<void> {
    const cfg = await this.init();
    const sb = this.getSupabase();
    const ownerId = await this.resolveVerifiedUserId(userId);

    const folderIdsToDelete = collectDescendantFolderIds(
      trashedFolders.filter((f) => f.userId === ownerId).map((f) => f.id),
      allFolders.filter((f) => f.userId === ownerId)
    );

    const fileMap = new Map<string, CloudFile>();
    for (const file of trashedFiles) {
      if (file.userId === ownerId) fileMap.set(file.id, file);
    }
    for (const file of allFiles) {
      if (file.userId === ownerId && file.folderId && folderIdsToDelete.has(file.folderId)) {
        fileMap.set(file.id, file);
      }
    }

    const storagePathSet = new Set<string>();
    const fileIdsToDelete: string[] = [];
    for (const file of fileMap.values()) {
      fileIdsToDelete.push(file.id);
      const cleanPath = normalizeStoragePath(file.storagePath, cfg.storageBucket);
      if (cleanPath && isOwnedStoragePath(cleanPath, ownerId, cfg.storageBucket)) {
        storagePathSet.add(cleanPath);
      }
    }

    const storagePaths = Array.from(storagePathSet);
    for (const pathChunk of chunkArray(storagePaths, 100)) {
      const { error: storageErr } = await sb.storage.from(cfg.storageBucket).remove(pathChunk);
      if (storageErr) {
        throw new Error(sanitizeSupabaseError(storageErr, 'Unable to delete stored files.'));
      }
    }

    for (const fileChunk of chunkArray(fileIdsToDelete, 100)) {
      const { error: delFilesErr } = await sb
        .from('files')
        .delete()
        .eq('user_id', ownerId)
        .in('id', fileChunk);
      if (delFilesErr) {
        throw new Error(sanitizeSupabaseError(delFilesErr, 'Unable to empty files from bin.'));
      }
    }

    if (this.hasTableColumn('files', undefined, 'deleted_at', undefined, false)) {
      const { error: extraFilesErr } = await sb
        .from('files')
        .delete()
        .eq('user_id', ownerId)
        .not('deleted_at', 'is', null);
      if (extraFilesErr && !this.extractMissingColumnError(extraFilesErr.message || '')) {
        throw new Error(sanitizeSupabaseError(extraFilesErr, 'Unable to empty files from bin.'));
      }
    }

    const folderIdList = Array.from(folderIdsToDelete);
    for (const folderChunk of chunkArray(folderIdList, 100)) {
      const { error: delFoldersErr } = await sb
        .from('folders')
        .delete()
        .eq('user_id', ownerId)
        .in('id', folderChunk);
      if (delFoldersErr) {
        throw new Error(sanitizeSupabaseError(delFoldersErr, 'Unable to empty folders from bin.'));
      }
    }

    if (this.hasTableColumn('folders', undefined, 'deleted_at', undefined, false)) {
      const { error: extraFoldersErr } = await sb
        .from('folders')
        .delete()
        .eq('user_id', ownerId)
        .not('deleted_at', 'is', null);
      if (extraFoldersErr && !this.extractMissingColumnError(extraFoldersErr.message || '')) {
        throw new Error(sanitizeSupabaseError(extraFoldersErr, 'Unable to empty folders from bin.'));
      }
    }
  }

  async getFileObjectUrl(file: CloudFile): Promise<string> {
    const cfg = await this.init();
    const sb = this.getSupabase();
    const ownerId = await this.resolveVerifiedUserId(file.userId);
    const cleanPath = normalizeStoragePath(file.storagePath, cfg.storageBucket);
    if (!cleanPath || !isOwnedStoragePath(cleanPath, ownerId, cfg.storageBucket)) {
      throw new Error('Permission denied for this file.');
    }
    const { data, error } = await sb.storage
      .from(cfg.storageBucket)
      .createSignedUrl(cleanPath, 3600);
    if (error || !data?.signedUrl) {
      throw new Error(sanitizeSupabaseError(error, 'Unable to load file.'));
    }
    return data.signedUrl;
  }

  async downloadFile(file: CloudFile): Promise<void> {
    const url = await this.getFileObjectUrl(file);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = getDisplayFileName(file);
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
  }

  async createShareLink(
    userId: string,
    target: {
      fileId?: string;
      folderId?: string;
      storagePath?: string;
      itemName?: string;
      itemType?: 'folder' | FileCategory;
      itemSizeBytes?: number;
      expiresAt?: string | null;
    }
  ): Promise<SharedLink> {
    const cfg = await this.init();
    const sb = this.getSupabase();
    const ownerId = await this.resolveVerifiedUserId(userId);

    if ((target.fileId && target.folderId) || (!target.fileId && !target.folderId)) {
      throw new Error('Please choose a valid file or folder to share.');
    }

    if (target.fileId) {
      const { data: ownedFile, error: fileCheckErr } = await sb
        .from('files')
        .select('id, user_id, storage_path')
        .eq('id', target.fileId)
        .eq('user_id', ownerId)
        .maybeSingle();
      if (
        fileCheckErr ||
        !ownedFile ||
        String(ownedFile.user_id || '').trim() !== ownerId
      ) {
        throw new Error('You do not have permission to share this file.');
      }
    } else if (target.folderId) {
      const { data: ownedFolder, error: folderCheckErr } = await sb
        .from('folders')
        .select('id, user_id')
        .eq('id', target.folderId)
        .eq('user_id', ownerId)
        .maybeSingle();
      if (
        folderCheckErr ||
        !ownedFolder ||
        String(ownedFolder.user_id || '').trim() !== ownerId
      ) {
        throw new Error('You do not have permission to share this folder.');
      }
    }

    const token = generateSecureShareToken();
    const tokenHash = await hashShareToken(token);
    const resolvedItemName = (target.itemName || '').trim() || 'Shared item';
    const resolvedItemType = target.itemType || (target.folderId ? 'folder' : 'other');
    const resolvedItemSize = Number.isFinite(target.itemSizeBytes)
      ? Math.max(0, Number(target.itemSizeBytes))
      : 0;
    const defaultExpiresAt =
      target.expiresAt || new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();

    const canSendCol = (col: string) =>
      !this.missingSharedLinkColumns.has(col) &&
      (!this.sharedLinkColumns || this.sharedLinkColumns.has(col));

    const payload: Record<string, unknown> = {
      user_id: ownerId,
      token_hash: tokenHash,
    };

    if (target.fileId) {
      payload.file_id = target.fileId;
    } else if (canSendCol('file_id')) {
      payload.file_id = null;
    }

    if (target.folderId) {
      payload.folder_id = target.folderId;
    } else if (canSendCol('folder_id')) {
      payload.folder_id = null;
    }

    if (canSendCol('item_name')) {
      payload.item_name = resolvedItemName;
    }
    if (canSendCol('item_type')) {
      payload.item_type = resolvedItemType;
    }
    if (canSendCol('item_size_bytes')) {
      payload.item_size_bytes = resolvedItemSize;
    }

    if (canSendCol('is_public')) {
      payload.is_public = true;
    } else if (
      this.sharedLinkColumns?.has('public') &&
      !this.missingSharedLinkColumns.has('public')
    ) {
      payload.public = true;
    } else if (
      this.sharedLinkColumns?.has('is_active') &&
      !this.missingSharedLinkColumns.has('is_active')
    ) {
      payload.is_active = true;
    }

    if (target.expiresAt && canSendCol('expires_at')) {
      payload.expires_at = target.expiresAt;
    }

    const optionalCols = new Set([
      'item_name',
      'item_type',
      'item_size_bytes',
      'is_public',
      'public',
      'is_active',
      'expires_at',
      'view_count',
      'updated_at',
      ...(target.fileId ? [] : ['file_id']),
      ...(target.folderId ? [] : ['folder_id']),
    ]);

    const resolveNotNullFallback = (col: string): unknown => {
      switch (col) {
        case 'item_name':
        case 'name':
        case 'title':
          return resolvedItemName;
        case 'item_type':
        case 'type':
        case 'kind':
          return resolvedItemType;
        case 'item_size_bytes':
        case 'size_bytes':
          return resolvedItemSize;
        case 'bucket':
        case 'storage_bucket':
          return cfg.storageBucket;
        case 'expires_at':
          return defaultExpiresAt;
        case 'created_at':
        case 'updated_at':
          return new Date().toISOString();
        case 'expires_in':
        case 'expiry_seconds':
          return 60 * 60 * 24 * 7;
        case 'is_public':
        case 'public':
        case 'is_active':
          return true;
        case 'view_count':
          return 0;
        default:
          return undefined;
      }
    };

    let lastMessage = 'Unable to create share link';
    for (let attempt = 0; attempt < 16; attempt += 1) {
      const { data, error } = await sb
        .from('shared_links')
        .insert(payload)
        .select('*')
        .maybeSingle();
      if (!error) {
        if (data) {
          this.recordColumns('shared_links', [data]);
          const mapped = mapShareRow(data);
          this.cacheShareToken(ownerId, mapped.id, token);
          await this.persistOwnerShareSecret(mapped.id, token);
          return { ...mapped, token, signedUrl: undefined };
        }
        throw new Error('Share link creation succeeded without returning the link record.');
      }

      lastMessage = error.message || lastMessage;
      const missingCol = this.extractMissingColumnError(lastMessage);
      if (missingCol === 'token_hash') {
        throw new Error(
          'Hashed share links require the pending database migration (shared_links.token_hash).'
        );
      }
      if (missingCol && missingCol in payload && optionalCols.has(missingCol)) {
        this.missingSharedLinkColumns.add(missingCol);
        this.sharedLinkColumns?.delete(missingCol);
        delete payload[missingCol];
        continue;
      }

      const notNullMatch = /null value in column "([^"]+)"/i.exec(lastMessage);
      if (notNullMatch?.[1]) {
        const requiredCol = notNullMatch[1];
        if (requiredCol === 'token' || requiredCol === 'share_token' || requiredCol === 'signed_url') {
          throw new Error(
            'Legacy share-link schema constraints must be migrated before creating links.'
          );
        }
        const fallbackVal = resolveNotNullFallback(requiredCol);
        if (fallbackVal !== undefined && payload[requiredCol] !== fallbackVal) {
          this.missingSharedLinkColumns.delete(requiredCol);
          payload[requiredCol] = fallbackVal;
          continue;
        }
      }

      if (/duplicate key|unique constraint/i.test(lastMessage) || error?.code === '23505') {
        const query = sb.from('shared_links').select('*').eq('user_id', ownerId);
        const scoped = target.fileId
          ? query.eq('file_id', target.fileId)
          : target.folderId
            ? query.eq('folder_id', target.folderId)
            : query;
        const { data: existing } = await scoped.limit(1).maybeSingle();
        if (existing) {
          this.recordColumns('shared_links', [existing]);
          const mapped = mapShareRow(existing);
          const recovered =
            mapped.token || (await this.resolveExistingShareToken(mapped.id, ownerId)) || '';
          if (recovered) {
            this.cacheShareToken(ownerId, mapped.id, recovered);
          }
          return { ...mapped, token: recovered, signedUrl: undefined };
        }
      }

      throw new Error(sanitizeSupabaseError(lastMessage, 'Unable to create share link.'));
    }

    throw new Error(sanitizeSupabaseError(lastMessage, 'Unable to create share link.'));
  }

  async resolveExistingShareToken(shareId: string, userId?: string): Promise<string | null> {
    await this.init();
    const sb = this.getSupabase();
    const ownerId = await this.resolveVerifiedUserId(userId);

    const ephemeral = this.ephemeralShareTokens.get(shareId);
    if (ephemeral) return ephemeral;

    const cached = this.readCachedShareTokens(ownerId)[shareId];
    if (cached) {
      this.ephemeralShareTokens.set(shareId, cached);
      return cached;
    }

    if (typeof fetch === 'function') {
      try {
        const { data: sessionData } = await sb.auth.getSession();
        const accessToken = sessionData.session?.access_token;
        if (accessToken) {
          const res = await fetch(`/api/share-links/${encodeURIComponent(shareId)}/token`, {
            headers: { Authorization: `Bearer ${accessToken}` },
            cache: 'no-store',
          });
          if (res.ok) {
            const body = (await res.json().catch(() => ({}))) as { token?: string };
            if (typeof body.token === 'string' && body.token.trim()) {
              const recovered = body.token.trim();
              this.cacheShareToken(ownerId, shareId, recovered);
              return recovered;
            }
          }
        }
      } catch {
        // ignore network error and check legacy DB column fallback
      }
    }

    const { data, error } = await sb
      .from('shared_links')
      .select('*')
      .eq('id', shareId)
      .eq('user_id', ownerId)
      .maybeSingle();
    if (!error && data) {
      const mapped = mapShareRow(data);
      if (mapped.token) {
        const expectedHash =
          typeof data.token_hash === 'string' && data.token_hash.trim()
            ? data.token_hash.trim()
            : '';
        if (!expectedHash || (await hashShareToken(mapped.token)) === expectedHash) {
          this.cacheShareToken(ownerId, shareId, mapped.token);
          return mapped.token;
        }
      }
    }

    return null;
  }

  async rotateShareLinkToken(shareId: string, userId?: string): Promise<string> {
    await this.init();
    const sb = this.getSupabase();
    const ownerId = await this.resolveVerifiedUserId(userId);
    const token = generateSecureShareToken();
    const tokenHash = await hashShareToken(token);
    const { error } = await sb
      .from('shared_links')
      .update({ token_hash: tokenHash })
      .eq('id', shareId)
      .eq('user_id', ownerId);
    if (error) {
      throw new Error(sanitizeSupabaseError(error, 'Unable to refresh share link token.'));
    }
    this.cacheShareToken(ownerId, shareId, token);
    await this.persistOwnerShareSecret(shareId, token);
    return token;
  }

  async getFileShareSignedUrl(storagePath: string): Promise<string | null> {
    try {
      const cfg = await this.init();
      const sb = this.getSupabase();
      const ownerId = await this.resolveVerifiedUserId();
      const cleanPath = normalizeStoragePath(storagePath, cfg.storageBucket);
      if (!cleanPath || !isOwnedStoragePath(cleanPath, ownerId, cfg.storageBucket)) return null;
      const { data, error } = await sb.storage
        .from(cfg.storageBucket)
        .createSignedUrl(cleanPath, 900);
      if (error || !data?.signedUrl) return null;
      return data.signedUrl;
    } catch {
      return null;
    }
  }

  async getAccessToken(): Promise<string | null> {
    try {
      const cfg = await this.init();
      if (!cfg.configured || !this.supabase) return null;
      const { data } = await this.supabase.auth.getSession();
      return data.session?.access_token || null;
    } catch {
      return null;
    }
  }

  async resolveShareAsAuthenticatedUser(token: string): Promise<PublicSharePayload> {
    const cfg = await this.init();
    const sb = this.getSupabase();

    const outcome = await resolveShareLinkFromClient({
      client: sb,
      token,
      storageBucket: cfg.storageBucket,
      hasAdminClient: true,
      hasUserClient: true,
      incrementViewCount: false,
    });

    if (!outcome.ok) {
      throw new Error(outcome.error);
    }

    return outcome.payload;
  }

  async updateShareLink(
    id: string,
    patch: { isPublic?: boolean; expiresAt?: string | null },
    userId?: string
  ): Promise<void> {
    await this.init();
    const sb = this.getSupabase();
    const ownerId = await this.resolveVerifiedUserId(userId);
    const updates: Record<string, unknown> = {};

    const resolveVisibilityCol = (): string | null => {
      for (const candidate of ['is_public', 'public', 'is_active']) {
        if (
          !this.missingSharedLinkColumns.has(candidate) &&
          (!this.sharedLinkColumns || this.sharedLinkColumns.has(candidate))
        ) {
          return candidate;
        }
      }
      return null;
    };

    if (patch.isPublic !== undefined) {
      const visCol = resolveVisibilityCol();
      if (visCol) {
        updates[visCol] = patch.isPublic;
      } else if (patch.expiresAt === undefined) {
        throw new Error(
          'Visibility toggle is not supported by the current shared_links schema; you can revoke the link instead.'
        );
      }
    }
    if (
      patch.expiresAt !== undefined &&
      !this.missingSharedLinkColumns.has('expires_at') &&
      (!this.sharedLinkColumns || this.sharedLinkColumns.has('expires_at'))
    ) {
      updates.expires_at = patch.expiresAt;
    }

    for (let attempt = 0; attempt < 4; attempt += 1) {
      if (Object.keys(updates).length === 0) return;
      const { error } = await sb
        .from('shared_links')
        .update(updates)
        .eq('id', id)
        .eq('user_id', ownerId);
      if (!error) return;

      const missingCol = this.extractMissingColumnError(error.message || '');
      if (missingCol && missingCol in updates) {
        this.missingSharedLinkColumns.add(missingCol);
        this.sharedLinkColumns?.delete(missingCol);
        delete updates[missingCol];
        if (
          patch.isPublic !== undefined &&
          (missingCol === 'is_public' || missingCol === 'public' || missingCol === 'is_active')
        ) {
          const fallbackVisCol = resolveVisibilityCol();
          if (fallbackVisCol) {
            updates[fallbackVisCol] = patch.isPublic;
          } else if (Object.keys(updates).length === 0) {
            throw new Error(
              'Visibility toggle is not supported by the current shared_links schema; you can revoke the link instead.'
            );
          }
        }
        continue;
      }
      throw new Error(sanitizeSupabaseError(error, 'Unable to update share link.'));
    }
  }

  async deleteShareLink(id: string, userId?: string): Promise<void> {
    await this.init();
    const sb = this.getSupabase();
    const ownerId = await this.resolveVerifiedUserId(userId);
    const { error } = await sb
      .from('shared_links')
      .delete()
      .eq('id', id)
      .eq('user_id', ownerId);
    if (error) throw new Error(sanitizeSupabaseError(error, 'Unable to revoke share link.'));
    this.removeCachedShareToken(ownerId, id);
  }

  async createAlbum(userId: string, name: string, description: string): Promise<Album> {
    await this.init();
    const sb = this.getSupabase();
    const ownerId = await this.resolveVerifiedUserId(userId);
    const { data, error } = await sb
      .from('albums')
      .insert({ user_id: ownerId, name, description })
      .select('*')
      .single();
    if (error) throw new Error(sanitizeSupabaseError(error, 'Unable to create album.'));
    return {
      id: data.id,
      userId: data.user_id,
      name: data.name,
      description: data.description || '',
      coverFileId: data.cover_file_id,
      itemIds: [],
      createdAt: data.created_at,
      updatedAt: data.updated_at,
    };
  }

  async deleteAlbum(id: string, userId?: string): Promise<void> {
    await this.init();
    const sb = this.getSupabase();
    const ownerId = await this.resolveVerifiedUserId(userId);
    const { error } = await sb
      .from('albums')
      .delete()
      .eq('id', id)
      .eq('user_id', ownerId);
    if (error) throw new Error(sanitizeSupabaseError(error, 'Unable to delete album.'));
  }

  async addItemToAlbum(userId: string, albumId: string, fileId: string): Promise<void> {
    await this.init();
    const sb = this.getSupabase();
    const ownerId = await this.resolveVerifiedUserId(userId);

    const [{ data: ownedAlbum }, { data: ownedFile }] = await Promise.all([
      sb.from('albums').select('id').eq('id', albumId).eq('user_id', ownerId).maybeSingle(),
      sb.from('files').select('id').eq('id', fileId).eq('user_id', ownerId).maybeSingle(),
    ]);
    if (!ownedAlbum || !ownedFile) {
      throw new Error('Permission denied for album or file.');
    }

    const { error } = await sb
      .from('album_items')
      .upsert(
        { user_id: ownerId, album_id: albumId, file_id: fileId },
        { onConflict: 'album_id,file_id' }
      );
    if (error) throw new Error(sanitizeSupabaseError(error, 'Unable to add item to album.'));
    await sb
      .from('albums')
      .update({ cover_file_id: fileId })
      .eq('id', albumId)
      .eq('user_id', ownerId)
      .is('cover_file_id', null);
  }

  async removeItemFromAlbum(albumId: string, fileId: string, userId?: string): Promise<void> {
    await this.init();
    const sb = this.getSupabase();
    const ownerId = await this.resolveVerifiedUserId(userId);
    const { error } = await sb
      .from('album_items')
      .delete()
      .eq('user_id', ownerId)
      .eq('album_id', albumId)
      .eq('file_id', fileId);
    if (error) throw new Error(sanitizeSupabaseError(error, 'Unable to remove item from album.'));
  }

  async createPlaylist(userId: string, name: string, description: string): Promise<Playlist> {
    await this.init();
    const sb = this.getSupabase();
    const ownerId = await this.resolveVerifiedUserId(userId);
    const { data, error } = await sb
      .from('playlists')
      .insert({ user_id: ownerId, name, description })
      .select('*')
      .single();
    if (error) throw new Error(sanitizeSupabaseError(error, 'Unable to create playlist.'));
    return {
      id: data.id,
      userId: data.user_id,
      name: data.name,
      description: data.description || '',
      itemIds: [],
      createdAt: data.created_at,
      updatedAt: data.updated_at,
    };
  }

  async deletePlaylist(id: string, userId?: string): Promise<void> {
    await this.init();
    const sb = this.getSupabase();
    const ownerId = await this.resolveVerifiedUserId(userId);
    const { error } = await sb
      .from('playlists')
      .delete()
      .eq('id', id)
      .eq('user_id', ownerId);
    if (error) throw new Error(sanitizeSupabaseError(error, 'Unable to delete playlist.'));
  }

  async addItemToPlaylist(userId: string, playlistId: string, fileId: string): Promise<void> {
    await this.init();
    const sb = this.getSupabase();
    const ownerId = await this.resolveVerifiedUserId(userId);

    const [{ data: ownedPlaylist }, { data: ownedFile }] = await Promise.all([
      sb.from('playlists').select('id').eq('id', playlistId).eq('user_id', ownerId).maybeSingle(),
      sb.from('files').select('id').eq('id', fileId).eq('user_id', ownerId).maybeSingle(),
    ]);
    if (!ownedPlaylist || !ownedFile) {
      throw new Error('Permission denied for playlist or file.');
    }

    const { error } = await sb
      .from('playlist_items')
      .upsert(
        { user_id: ownerId, playlist_id: playlistId, file_id: fileId },
        { onConflict: 'playlist_id,file_id' }
      );
    if (error) throw new Error(sanitizeSupabaseError(error, 'Unable to add item to playlist.'));
  }

  async removeItemFromPlaylist(playlistId: string, fileId: string, userId?: string): Promise<void> {
    await this.init();
    const sb = this.getSupabase();
    const ownerId = await this.resolveVerifiedUserId(userId);
    const { error } = await sb
      .from('playlist_items')
      .delete()
      .eq('user_id', ownerId)
      .eq('playlist_id', playlistId)
      .eq('file_id', fileId);
    if (error) throw new Error(sanitizeSupabaseError(error, 'Unable to remove item from playlist.'));
  }

  async createDevicePairing(): Promise<{
    code: string;
    expiresAt: string;
    ttlSeconds: number;
    status: 'pending';
    qrPayload: string;
  }> {
    await this.init();
    const sb = this.getSupabase();
    const { data: sessionData } = await sb.auth.getSession();
    const token = sessionData.session?.access_token;
    if (!token) throw new Error('Sign in required to pair a device.');

    const res = await fetch('/api/devices/pairing/create', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
    });
    const body = (await res.json().catch(() => ({}))) as {
      error?: string;
      code?: string;
      expiresAt?: string;
      ttlSeconds?: number;
      status?: 'pending';
      qrPayload?: string;
    };
    if (!res.ok || !body.code || !body.qrPayload || !body.expiresAt) {
      throw new Error(body.error || 'Unable to generate pairing code.');
    }
    return {
      code: body.code,
      expiresAt: body.expiresAt,
      ttlSeconds: body.ttlSeconds || 600,
      status: 'pending',
      qrPayload: body.qrPayload,
    };
  }

  async pollDevicePairingStatus(code: string): Promise<{
    status: 'pending' | 'paired' | 'expired';
    expiresAt?: string;
    pairedDevice?: CloudDeviceEntry | null;
  }> {
    await this.init();
    const sb = this.getSupabase();
    const { data: sessionData } = await sb.auth.getSession();
    const token = sessionData.session?.access_token;
    if (!token) throw new Error('Sign in required to check pairing status.');

    const res = await fetch(`/api/devices/pairing/status/${encodeURIComponent(code)}`, {
      headers: { Authorization: `Bearer ${token}` },
      cache: 'no-store',
    });
    const body = (await res.json().catch(() => ({}))) as {
      status?: 'pending' | 'paired' | 'expired';
      expiresAt?: string;
      pairedDevice?: CloudDeviceEntry | null;
      error?: string;
    };
    if (res.status === 404 || body.status === 'expired') {
      return { status: 'expired', expiresAt: body.expiresAt };
    }
    if (!res.ok) {
      throw new Error(body.error || 'Unable to check pairing status.');
    }
    return {
      status: body.status || 'pending',
      expiresAt: body.expiresAt,
      pairedDevice: body.pairedDevice || null,
    };
  }
}

export const cloudClient = new CloudClient();
