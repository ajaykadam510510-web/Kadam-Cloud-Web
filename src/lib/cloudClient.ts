import { AuthChangeEvent, createClient, Session, SupabaseClient } from '@supabase/supabase-js';
import {
  Album,
  CloudDeviceEntry,
  CloudFile,
  CloudFolder,
  Playlist,
  PublicConfig,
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
  if (!error) return fallback;
  if (import.meta.env.DEV) {
    const meta = [error.code, error.status ? `HTTP ${error.status}` : null]
      .filter(Boolean)
      .join(' · ');
    return meta ? `${error.message} (${meta})` : error.message;
  }
  return error.message || fallback;
}

class CloudClient {
  private config: PublicConfig | null = null;
  private supabase: SupabaseClient | null = null;
  private folderColumns: Set<string> | null = null;
  private fileColumns: Set<string> | null = null;

  private recordColumns(table: 'folders' | 'files', rows: Record<string, any>[] | null | undefined) {
    if (!Array.isArray(rows) || rows.length === 0) return;
    const cols = new Set(Object.keys(rows[0]));
    if (table === 'folders') {
      this.folderColumns = cols;
    } else {
      this.fileColumns = cols;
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

  private async updateRowWithSchemaFallback(
    table: 'folders' | 'files',
    id: string,
    rawUpdates: Record<string, unknown>,
    onNoTrashColumnFallback?: () => Record<string, unknown>
  ): Promise<void> {
    const sb = this.getSupabase();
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

      const { error } = await sb.from(table).update(updates).eq('id', id);
      if (!error) return;

      const missingCol = this.extractMissingColumnError(error.message || '');
      if (missingCol && missingCol in updates) {
        const cols = table === 'folders' ? this.folderColumns : this.fileColumns;
        cols?.delete(missingCol);
        delete updates[missingCol];
        continue;
      }

      throw new Error(error.message);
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

  async fetchSupabaseProfile(
    uid: string,
    email: string,
    fallbackName = '',
    createdAt?: string
  ): Promise<UserProfile> {
    const sb = this.getSupabase();
    const [{ data, error }, { data: authData }] = await Promise.all([
      sb.from('profiles').select('*').eq('id', uid).maybeSingle(),
      sb.auth.getUser(),
    ]);
    let row = data;

    if (!row && !error) {
      const inserted = await sb
        .from('profiles')
        .upsert({
          id: uid,
          email,
          full_name: fallbackName || email.split('@')[0] || 'User',
        })
        .select('*')
        .maybeSingle();
      if (!inserted.error) {
        row = inserted.data;
      }
    }

    const meta = (authData?.user?.user_metadata || {}) as Record<string, unknown>;
    const bucket = this.config!.storageBucket;
    const rawAvatarPath = row?.avatar_path || null;
    const resolvedAvatarPath = rawAvatarPath
      ? rawAvatarPath.trim().replace(/^\/+/, '').replace(new RegExp(`^${bucket}/`), '')
      : null;

    const avatarUrl = await this.resolveAvatarUrl(resolvedAvatarPath);

    const resolvedFullName = row?.full_name || fallbackName || email.split('@')[0] || 'User';
    const nameParts = resolvedFullName.trim().split(/\s+/);
    const defaultFirst = nameParts[0] || '';
    const defaultLast = nameParts.slice(1).join(' ');

    const preferences: UserPreferences = {
      firstName: typeof meta.first_name === 'string' ? meta.first_name : defaultFirst,
      lastName: typeof meta.last_name === 'string' ? meta.last_name : defaultLast,
      birthDay: typeof meta.birth_day === 'string' ? meta.birth_day : '',
      birthMonth: typeof meta.birth_month === 'string' ? meta.birth_month : '',
      birthYear: typeof meta.birth_year === 'string' ? meta.birth_year : '',
      country: typeof meta.country === 'string' && meta.country ? meta.country : 'India',
      qrEnabled: typeof meta.qr_enabled === 'boolean' ? meta.qr_enabled : true,
      qrAutoAccept: typeof meta.qr_auto_accept === 'boolean' ? meta.qr_auto_accept : true,
      qrToken:
        typeof meta.qr_token === 'string' && meta.qr_token
          ? meta.qr_token
          : uid.replace(/-/g, '').slice(0, 12),
      appearance:
        meta.appearance === 'light' || meta.appearance === 'dark' ? meta.appearance : 'system',
      dateFormat: meta.date_format === 'iso' ? 'iso' : 'locale',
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
      contacts: Array.isArray(meta.contacts) ? meta.contacts : [],
      notes: Array.isArray(meta.notes) ? meta.notes : [],
      devices: (() => {
        if (Array.isArray(meta.devices)) {
          try {
            window.localStorage.setItem(`kadam_devices_v1_${uid}`, JSON.stringify(meta.devices));
          } catch {
            // ignore
          }
          return meta.devices;
        }
        try {
          const cached = window.localStorage.getItem(`kadam_devices_v1_${uid}`);
          if (cached) {
            const parsed = JSON.parse(cached);
            if (Array.isArray(parsed)) return parsed;
          }
        } catch {
          // ignore
        }
        return [];
      })(),
      dismissedDeviceFolderIds: Array.isArray(meta.dismissed_device_folder_ids)
        ? meta.dismissed_device_folder_ids
        : [],
    };

    return {
      id: uid,
      email: row?.email || email,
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

  private async resolveAvatarUrl(avatarPath: string | null): Promise<string | null> {
    if (!avatarPath) return null;
    if (/^(https?:|data:|blob:)/i.test(avatarPath)) {
      return avatarPath;
    }

    const sb = this.getSupabase();
    const bucket = this.config!.storageBucket;
    const cleanPath = avatarPath
      .trim()
      .replace(/^\/+/, '')
      .replace(new RegExp(`^${bucket}/`), '');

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
    bucket: string,
    storagePath: string,
    fallbackSignedUrl: string | null
  ): Promise<string> {
    const sb = this.getSupabase();
    const slashIdx = storagePath.lastIndexOf('/');
    const folder = slashIdx >= 0 ? storagePath.slice(0, slashIdx) : '';
    const fileName = slashIdx >= 0 ? storagePath.slice(slashIdx + 1) : storagePath;

    const { data: listed } = await sb.storage.from(bucket).list(folder, {
      limit: 20,
      search: fileName,
    });
    const foundInList = Array.isArray(listed) && listed.some((item) => item.name === fileName);

    const signedUrl = (await this.resolveAvatarUrl(storagePath)) || fallbackSignedUrl;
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
    const cleanPath = rawPath
      ? rawPath.trim().replace(/^\/+/, '').replace(new RegExp(`^${bucket}/`), '')
      : null;
    const freshUrl = await this.resolveAvatarUrl(cleanPath);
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
    const { error } = await sb.auth.signOut();
    if (error) {
      throw new Error(formatSupabaseAuthError(error, 'Sign out failed'));
    }
  }

  async updatePassword(newPassword: string): Promise<void> {
    await this.init();
    const sb = this.getSupabase();
    const { error } = await sb.auth.updateUser({ password: newPassword });
    if (error) {
      throw new Error(formatSupabaseAuthError(error, 'Unable to update password'));
    }
  }

  async updateEmail(newEmail: string): Promise<void> {
    await this.init();
    const sb = this.getSupabase();
    const { error } = await sb.auth.updateUser({ email: newEmail });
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
    const updates: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if (patch.fullName !== undefined) updates.full_name = patch.fullName;
    if (patch.defaultView !== undefined) updates.default_view = patch.defaultView;
    if (patch.planName !== undefined) {
      const limits: Record<string, number> = {
        Free: 20 * 1024 * 1024 * 1024,
        Pro: 200 * 1024 * 1024 * 1024,
        Business: 2000 * 1024 * 1024 * 1024,
      };
      updates.plan_name = patch.planName;
      if (limits[patch.planName]) updates.storage_limit_bytes = limits[patch.planName];
    }
    const { data, error } = await sb
      .from('profiles')
      .update(updates)
      .eq('id', userId)
      .select('*')
      .single();
    if (error) throw new Error(error.message);
    return this.fetchSupabaseProfile(userId, data.email, data.full_name, data.created_at);
  }

  async updatePreferences(
    userId: string,
    patch: Partial<UserPreferences>,
    emailFallback = ''
  ): Promise<UserProfile> {
    await this.init();
    const sb = this.getSupabase();

    const metaUpdates: Record<string, unknown> = {};
    if (patch.firstName !== undefined) metaUpdates.first_name = patch.firstName;
    if (patch.lastName !== undefined) metaUpdates.last_name = patch.lastName;
    if (patch.birthDay !== undefined) metaUpdates.birth_day = patch.birthDay;
    if (patch.birthMonth !== undefined) metaUpdates.birth_month = patch.birthMonth;
    if (patch.birthYear !== undefined) metaUpdates.birth_year = patch.birthYear;
    if (patch.country !== undefined) metaUpdates.country = patch.country;
    if (patch.qrEnabled !== undefined) metaUpdates.qr_enabled = patch.qrEnabled;
    if (patch.qrAutoAccept !== undefined) metaUpdates.qr_auto_accept = patch.qrAutoAccept;
    if (patch.qrToken !== undefined) metaUpdates.qr_token = patch.qrToken;
    if (patch.appearance !== undefined) metaUpdates.appearance = patch.appearance;
    if (patch.dateFormat !== undefined) metaUpdates.date_format = patch.dateFormat;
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
    if (patch.contacts !== undefined) metaUpdates.contacts = patch.contacts;
    if (patch.notes !== undefined) metaUpdates.notes = patch.notes;
    if (patch.devices !== undefined) {
      metaUpdates.devices = patch.devices;
      try {
        window.localStorage.setItem(`kadam_devices_v1_${userId}`, JSON.stringify(patch.devices));
      } catch {
        // ignore
      }
    }
    if (patch.dismissedDeviceFolderIds !== undefined) {
      metaUpdates.dismissed_device_folder_ids = patch.dismissedDeviceFolderIds;
    }

    if (patch.firstName !== undefined || patch.lastName !== undefined) {
      const combined = [patch.firstName ?? '', patch.lastName ?? ''].join(' ').trim();
      if (combined) {
        metaUpdates.full_name = combined;
        await sb
          .from('profiles')
          .update({ full_name: combined, updated_at: new Date().toISOString() })
          .eq('id', userId);
      }
    }

    const { data: userRes, error: authErr } = await sb.auth.updateUser({ data: metaUpdates });
    if (authErr) {
      throw new Error(formatSupabaseAuthError(authErr, 'Unable to update preferences'));
    }

    const resolvedEmail = userRes.user?.email || emailFallback;
    return this.fetchSupabaseProfile(
      userId,
      resolvedEmail,
      (userRes.user?.user_metadata?.full_name as string | undefined) || '',
      userRes.user?.created_at
    );
  }

  async deleteOwnAccountData(userId: string): Promise<void> {
    const cfg = await this.init();
    const sb = this.getSupabase();

    const { data: allFiles } = await sb
      .from('files')
      .select('storage_path')
      .eq('user_id', userId);
    const paths = (allFiles || []).map((f) => f.storage_path).filter(Boolean);
    if (paths.length) {
      await sb.storage.from(cfg.storageBucket).remove(paths);
    }

    await sb.from('shared_links').delete().eq('user_id', userId);
    await sb.from('album_items').delete().eq('user_id', userId);
    await sb.from('playlist_items').delete().eq('user_id', userId);
    await sb.from('albums').delete().eq('user_id', userId);
    await sb.from('playlists').delete().eq('user_id', userId);
    await sb.from('files').delete().eq('user_id', userId);
    await sb.from('folders').delete().eq('user_id', userId);
    await sb.auth.signOut();
  }

  private async cleanupAvatarObject(
    userId: string,
    targetPath: string
  ): Promise<{ removed: boolean; error?: string }> {
    const cfg = await this.init();
    const sb = this.getSupabase();

    const validation = validateAvatarObjectPath(userId, targetPath);
    if (!validation.valid) {
      return { removed: false, error: validation.reason };
    }
    const validPath = validation.path;

    const { data: currentCheck, error: profErr } = await sb
      .from('profiles')
      .select('avatar_path')
      .eq('id', userId)
      .maybeSingle();
    if (profErr) {
      return { removed: false, error: profErr.message };
    }

    const currentClean = currentCheck?.avatar_path
      ? currentCheck.avatar_path
          .trim()
          .replace(/^\/+/, '')
          .replace(new RegExp(`^${cfg.storageBucket}/`), '')
      : null;
    if (currentClean === validPath) {
      return { removed: false, error: 'Cannot remove the currently active avatar.' };
    }

    const { data: matchedFiles, error: filesErr } = await sb
      .from('files')
      .select('id')
      .eq('user_id', userId)
      .eq('storage_path', validPath)
      .limit(1);
    if (filesErr) {
      return { removed: false, error: filesErr.message };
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
        error: rmErr?.message || 'Unable to authenticate previous avatar cleanup.',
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
        error: body.error || rmErr?.message || `Previous avatar cleanup failed (${res.status}).`,
      };
    } catch (err) {
      return {
        removed: false,
        error:
          err instanceof Error
            ? err.message
            : rmErr?.message || 'Previous avatar cleanup request failed.',
      };
    }
  }

  async uploadAvatar(userId: string, file: File): Promise<UserProfile> {
    const cfg = await this.init();
    const sb = this.getSupabase();
    if (!file.type.startsWith('image/')) {
      throw new Error('Please choose a valid image file.');
    }
    if (file.size > 6 * 1024 * 1024) {
      throw new Error('Please choose an image smaller than 6 MB.');
    }

    const { data: existingProfile } = await sb
      .from('profiles')
      .select('avatar_path')
      .eq('id', userId)
      .maybeSingle();
    const oldAvatarPath = existingProfile?.avatar_path
      ? existingProfile.avatar_path
          .trim()
          .replace(/^\/+/, '')
          .replace(new RegExp(`^${cfg.storageBucket}/`), '')
      : null;

    const safeName = file.name.replace(/[^\w.\-]/g, '_') || 'avatar.png';
    const contentType = file.type || 'image/png';
    let storagePath = `${userId}/avatars/${Date.now()}-${safeName}`;
    let fallbackSignedUrl: string | null = null;

    const { error: uploadErr } = await sb.storage
      .from(cfg.storageBucket)
      .upload(storagePath, file, { contentType, upsert: false });

    if (uploadErr) {
      const { data: sessionRes } = await sb.auth.getSession();
      const token = sessionRes.session?.access_token;
      if (!token) throw new Error(uploadErr.message);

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
        throw new Error(body.error || uploadErr.message);
      }
      storagePath = body.storagePath;
      fallbackSignedUrl = body.signedUrl || null;
    }

    let verifiedSignedUrl: string;
    try {
      verifiedSignedUrl = await this.verifyStorageObjectAndImage(
        cfg.storageBucket,
        storagePath,
        fallbackSignedUrl
      );
    } catch (verifyErr) {
      await this.cleanupAvatarObject(userId, storagePath);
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
      .eq('id', userId)
      .select('*')
      .maybeSingle();

    if (updatedRow) {
      profileRow = updatedRow;
    } else if (!updateErr) {
      const { data: insertedRow, error: insertErr } = await sb
        .from('profiles')
        .insert({
          id: userId,
          email: userEmail,
          full_name: userMetaName || userEmail.split('@')[0] || 'User',
          avatar_path: storagePath,
          updated_at: new Date().toISOString(),
        })
        .select('*')
        .maybeSingle();
      if (insertErr) {
        await this.cleanupAvatarObject(userId, storagePath);
        throw new Error(insertErr.message);
      }
      profileRow = insertedRow;
    } else {
      await this.cleanupAvatarObject(userId, storagePath);
      throw new Error(updateErr.message);
    }

    const updated = await this.fetchSupabaseProfile(
      userId,
      (profileRow?.email as string | undefined) || userEmail,
      (profileRow?.full_name as string | undefined) || userMetaName,
      profileRow?.created_at as string | undefined
    );

    const finalProfile: UserProfile = updated.avatarUrl
      ? { ...updated, avatarCleanupWarning: null }
      : { ...updated, avatarUrl: verifiedSignedUrl, avatarCleanupWarning: null };

    // Only delete the previous avatar after new upload, verification, and DB update all succeed
    if (oldAvatarPath && oldAvatarPath !== storagePath) {
      const cleanupRes = await this.cleanupAvatarObject(userId, oldAvatarPath);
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
      albumItemsRes,
      playlistsRes,
      playlistItemsRes,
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
        .order('position', { ascending: true }),
      sb
        .from('playlists')
        .select('*')
        .eq('user_id', userId)
        .order('created_at', { ascending: false }),
      sb
        .from('playlist_items')
        .select('*')
        .eq('user_id', userId)
        .order('position', { ascending: true }),
    ]);

    if (foldersRes.error) throw new Error(foldersRes.error.message);
    if (filesRes.error) throw new Error(filesRes.error.message);

    this.recordColumns('folders', foldersRes.data);
    this.recordColumns('files', filesRes.data);

    const folders: CloudFolder[] = (foldersRes.data || []).map((r) => mapFolderRow(r));

    const files: CloudFile[] = (filesRes.data || []).map((r) => mapFileRow(r));

    const shares: SharedLink[] = (sharesRes.data || []).map((r) => ({
      id: r.id,
      userId: r.user_id,
      fileId: r.file_id,
      folderId: r.folder_id,
      token: r.token,
      isPublic: Boolean(r.is_public),
      expiresAt: r.expires_at,
      viewCount: Number(r.view_count || 0),
      createdAt: r.created_at,
    }));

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
    const { data, error } = await sb
      .from('folders')
      .insert({
        user_id: userId,
        parent_id: parentId,
        name,
        icon_variant: iconVariant,
      })
      .select('*')
      .single();
    if (error) throw new Error(error.message);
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
    }>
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
    await this.updateRowWithSchemaFallback('folders', id, updates);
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
    await this.updateRowWithSchemaFallback('folders', folder.id, updates, () => ({
      name: makeTrashedName(folder.name),
    }));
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
    await this.updateRowWithSchemaFallback('folders', folder.id, updates);
  }

  async deleteFolderPermanently(
    id: string,
    allFolders: CloudFolder[] = [],
    allFiles: CloudFile[] = []
  ): Promise<void> {
    const cfg = await this.init();
    const sb = this.getSupabase();

    const mergedFoldersMap = new Map<string, CloudFolder>();
    for (const folder of allFolders) {
      mergedFoldersMap.set(folder.id, folder);
    }
    const { data: dbFolders } = await sb.from('folders').select('id, parent_id');
    for (const row of dbFolders || []) {
      if (!mergedFoldersMap.has(row.id)) {
        mergedFoldersMap.set(row.id, {
          id: row.id,
          userId: '',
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

    const folderIdsToDelete = collectDescendantFolderIds([id], Array.from(mergedFoldersMap.values()));
    const folderIdList = Array.from(folderIdsToDelete);

    const fileIdSet = new Set<string>();
    const storagePathSet = new Set<string>();

    for (const file of allFiles) {
      if (file.folderId && folderIdsToDelete.has(file.folderId)) {
        fileIdSet.add(file.id);
        const cleanPath = normalizeStoragePath(file.storagePath, cfg.storageBucket);
        if (cleanPath) storagePathSet.add(cleanPath);
      }
    }

    for (const folderChunk of chunkArray(folderIdList, 100)) {
      const { data: childFiles, error: childErr } = await sb
        .from('files')
        .select('id, storage_path')
        .in('folder_id', folderChunk);
      if (childErr) throw new Error(childErr.message);
      for (const f of childFiles || []) {
        if (f.id) fileIdSet.add(f.id);
        const cleanPath = normalizeStoragePath(f.storage_path || '', cfg.storageBucket);
        if (cleanPath) storagePathSet.add(cleanPath);
      }
    }

    const storagePaths = Array.from(storagePathSet);
    for (const pathChunk of chunkArray(storagePaths, 100)) {
      const { error: storageErr } = await sb.storage.from(cfg.storageBucket).remove(pathChunk);
      if (storageErr) throw new Error(storageErr.message);
    }

    const fileIds = Array.from(fileIdSet);
    for (const fileChunk of chunkArray(fileIds, 100)) {
      const { error: deleteFilesErr } = await sb.from('files').delete().in('id', fileChunk);
      if (deleteFilesErr) throw new Error(deleteFilesErr.message);
    }

    const { error } = await sb.from('folders').delete().in('id', folderIdList);
    if (error) throw new Error(error.message);
  }

  async uploadFiles(
    userId: string,
    fileList: File[],
    folderId: string | null,
    onProgress?: (completed: number, total: number) => void,
    parallelConnections = 6
  ): Promise<CloudFile[]> {
    const cfg = await this.init();
    const sb = this.getSupabase();
    const created: CloudFile[] = new Array(fileList.length);
    let nextIndex = 0;
    let completedCount = 0;

    const workerCount = Math.max(1, Math.min(8, Math.round(parallelConnections / 2), fileList.length));

    const runWorker = async () => {
      while (true) {
        const idx = nextIndex;
        nextIndex += 1;
        if (idx >= fileList.length) break;

        const file = fileList[idx];
        const safeName = file.name.replace(/[^\w.\- ()]/g, '_');
        const storagePath = `${userId}/${crypto.randomUUID()}-${safeName}`;
        const { error: uploadErr } = await sb.storage
          .from(cfg.storageBucket)
          .upload(storagePath, file, { contentType: file.type || 'application/octet-stream' });
        if (uploadErr) throw new Error(uploadErr.message);

        const category = detectFileCategory(file.type || '', file.name);
        const { data, error } = await sb
          .from('files')
          .insert({
            user_id: userId,
            folder_id: folderId,
            name: file.name,
            storage_path: storagePath,
            mime_type: file.type || 'application/octet-stream',
            size_bytes: file.size,
            category,
          })
          .select('*')
          .single();
        if (error) throw new Error(error.message);

        this.recordColumns('files', [data]);
        created[idx] = mapFileRow(data);
        completedCount += 1;
        onProgress?.(completedCount, fileList.length);
      }
    };

    await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
    return created.filter(Boolean);
  }

  async updateFile(
    id: string,
    patch: Partial<{ name: string; isFavorite: boolean; folderId: string | null; deletedAt: string | null }>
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
    await this.updateRowWithSchemaFallback('files', id, updates);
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
    await this.updateRowWithSchemaFallback('files', file.id, updates, () => ({
      name: makeTrashedName(file.name),
    }));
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
    await this.updateRowWithSchemaFallback('files', file.id, updates);
  }

  async copyFileToFolder(
    userId: string,
    file: CloudFile,
    targetFolderId: string | null
  ): Promise<CloudFile> {
    const cfg = await this.init();
    const sb = this.getSupabase();
    const cleanSourcePath = normalizeStoragePath(file.storagePath, cfg.storageBucket);
    const displayName = getDisplayFileName(file) || 'file';
    const safeName = displayName.replace(/[^\w.\- ()]/g, '_');
    const destPath = `${userId}/${crypto.randomUUID()}-${safeName}`;

    if (cleanSourcePath) {
      const { error: copyErr } = await sb.storage
        .from(cfg.storageBucket)
        .copy(cleanSourcePath, destPath);
      if (copyErr) throw new Error(copyErr.message);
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
        user_id: userId,
        folder_id: targetFolderId,
        name: copyName,
        storage_path: destPath,
        mime_type: file.mimeType,
        size_bytes: file.sizeBytes,
        category: file.category,
      })
      .select('*')
      .single();
    if (error) throw new Error(error.message);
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

  async deleteFilePermanently(file: CloudFile): Promise<void> {
    const cfg = await this.init();
    const sb = this.getSupabase();
    const cleanPath = normalizeStoragePath(file.storagePath, cfg.storageBucket);
    if (cleanPath) {
      const { error: storageErr } = await sb.storage.from(cfg.storageBucket).remove([cleanPath]);
      if (storageErr) throw new Error(storageErr.message);
    }
    const { error } = await sb.from('files').delete().eq('id', file.id);
    if (error) throw new Error(error.message);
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

    const folderIdsToDelete = collectDescendantFolderIds(
      trashedFolders.map((f) => f.id),
      allFolders
    );

    const fileMap = new Map<string, CloudFile>();
    for (const file of trashedFiles) {
      fileMap.set(file.id, file);
    }
    for (const file of allFiles) {
      if (file.folderId && folderIdsToDelete.has(file.folderId)) {
        fileMap.set(file.id, file);
      }
    }

    const storagePathSet = new Set<string>();
    const fileIdsToDelete: string[] = [];
    for (const file of fileMap.values()) {
      fileIdsToDelete.push(file.id);
      const cleanPath = normalizeStoragePath(file.storagePath, cfg.storageBucket);
      if (cleanPath) storagePathSet.add(cleanPath);
    }

    const storagePaths = Array.from(storagePathSet);
    for (const pathChunk of chunkArray(storagePaths, 100)) {
      const { error: storageErr } = await sb.storage.from(cfg.storageBucket).remove(pathChunk);
      if (storageErr) throw new Error(storageErr.message);
    }

    for (const fileChunk of chunkArray(fileIdsToDelete, 100)) {
      const { error: delFilesErr } = await sb
        .from('files')
        .delete()
        .eq('user_id', userId)
        .in('id', fileChunk);
      if (delFilesErr) throw new Error(delFilesErr.message);
    }

    if (this.hasTableColumn('files', undefined, 'deleted_at', undefined, false)) {
      const { error: extraFilesErr } = await sb
        .from('files')
        .delete()
        .eq('user_id', userId)
        .not('deleted_at', 'is', null);
      if (extraFilesErr && !this.extractMissingColumnError(extraFilesErr.message || '')) {
        throw new Error(extraFilesErr.message);
      }
    }

    const folderIdList = Array.from(folderIdsToDelete);
    for (const folderChunk of chunkArray(folderIdList, 100)) {
      const { error: delFoldersErr } = await sb
        .from('folders')
        .delete()
        .eq('user_id', userId)
        .in('id', folderChunk);
      if (delFoldersErr) throw new Error(delFoldersErr.message);
    }

    if (this.hasTableColumn('folders', undefined, 'deleted_at', undefined, false)) {
      const { error: extraFoldersErr } = await sb
        .from('folders')
        .delete()
        .eq('user_id', userId)
        .not('deleted_at', 'is', null);
      if (extraFoldersErr && !this.extractMissingColumnError(extraFoldersErr.message || '')) {
        throw new Error(extraFoldersErr.message);
      }
    }
  }

  async getFileObjectUrl(file: CloudFile): Promise<string> {
    const cfg = await this.init();
    const sb = this.getSupabase();
    const cleanPath = normalizeStoragePath(file.storagePath, cfg.storageBucket);
    const { data, error } = await sb.storage
      .from(cfg.storageBucket)
      .createSignedUrl(cleanPath, 3600);
    if (error || !data?.signedUrl) throw new Error(error?.message || 'Unable to load file');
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
    target: { fileId?: string; folderId?: string; expiresAt?: string | null }
  ): Promise<SharedLink> {
    await this.init();
    const sb = this.getSupabase();
    const token = crypto.randomUUID().replace(/-/g, '').slice(0, 16);
    const { data, error } = await sb
      .from('shared_links')
      .insert({
        user_id: userId,
        file_id: target.fileId || null,
        folder_id: target.folderId || null,
        token,
        is_public: true,
        expires_at: target.expiresAt || null,
      })
      .select('*')
      .single();
    if (error) throw new Error(error.message);
    return {
      id: data.id,
      userId: data.user_id,
      fileId: data.file_id,
      folderId: data.folder_id,
      token: data.token,
      isPublic: Boolean(data.is_public),
      expiresAt: data.expires_at,
      viewCount: Number(data.view_count || 0),
      createdAt: data.created_at,
    };
  }

  async updateShareLink(id: string, patch: { isPublic?: boolean; expiresAt?: string | null }): Promise<void> {
    await this.init();
    const sb = this.getSupabase();
    const updates: Record<string, unknown> = {};
    if (patch.isPublic !== undefined) updates.is_public = patch.isPublic;
    if (patch.expiresAt !== undefined) updates.expires_at = patch.expiresAt;
    const { error } = await sb.from('shared_links').update(updates).eq('id', id);
    if (error) throw new Error(error.message);
  }

  async deleteShareLink(id: string): Promise<void> {
    await this.init();
    const sb = this.getSupabase();
    const { error } = await sb.from('shared_links').delete().eq('id', id);
    if (error) throw new Error(error.message);
  }

  async createAlbum(userId: string, name: string, description: string): Promise<Album> {
    await this.init();
    const sb = this.getSupabase();
    const { data, error } = await sb
      .from('albums')
      .insert({ user_id: userId, name, description })
      .select('*')
      .single();
    if (error) throw new Error(error.message);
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

  async deleteAlbum(id: string): Promise<void> {
    await this.init();
    const sb = this.getSupabase();
    const { error } = await sb.from('albums').delete().eq('id', id);
    if (error) throw new Error(error.message);
  }

  async addItemToAlbum(userId: string, albumId: string, fileId: string): Promise<void> {
    await this.init();
    const sb = this.getSupabase();
    const { error } = await sb
      .from('album_items')
      .upsert(
        { user_id: userId, album_id: albumId, file_id: fileId },
        { onConflict: 'album_id,file_id' }
      );
    if (error) throw new Error(error.message);
    await sb
      .from('albums')
      .update({ cover_file_id: fileId })
      .eq('id', albumId)
      .is('cover_file_id', null);
  }

  async removeItemFromAlbum(albumId: string, fileId: string): Promise<void> {
    await this.init();
    const sb = this.getSupabase();
    const { error } = await sb
      .from('album_items')
      .delete()
      .eq('album_id', albumId)
      .eq('file_id', fileId);
    if (error) throw new Error(error.message);
  }

  async createPlaylist(userId: string, name: string, description: string): Promise<Playlist> {
    await this.init();
    const sb = this.getSupabase();
    const { data, error } = await sb
      .from('playlists')
      .insert({ user_id: userId, name, description })
      .select('*')
      .single();
    if (error) throw new Error(error.message);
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

  async deletePlaylist(id: string): Promise<void> {
    await this.init();
    const sb = this.getSupabase();
    const { error } = await sb.from('playlists').delete().eq('id', id);
    if (error) throw new Error(error.message);
  }

  async addItemToPlaylist(userId: string, playlistId: string, fileId: string): Promise<void> {
    await this.init();
    const sb = this.getSupabase();
    const { error } = await sb
      .from('playlist_items')
      .upsert(
        { user_id: userId, playlist_id: playlistId, file_id: fileId },
        { onConflict: 'playlist_id,file_id' }
      );
    if (error) throw new Error(error.message);
  }

  async removeItemFromPlaylist(playlistId: string, fileId: string): Promise<void> {
    await this.init();
    const sb = this.getSupabase();
    const { error } = await sb
      .from('playlist_items')
      .delete()
      .eq('playlist_id', playlistId)
      .eq('file_id', fileId);
    if (error) throw new Error(error.message);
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
