import { validateAvatarObjectPath } from './avatarPath.ts';
import { isMissingTableOrColumnError, sanitizeSupabaseError } from './errorSanitizer.ts';
import { isOwnedStoragePath } from './shareResolution.ts';
import { normalizeStoragePath } from './trashUtils.ts';

export interface AccountDeletionAdminClient {
  from(table: string): any;
  storage: {
    from(bucket: string): {
      list(
        path?: string,
        options?: { limit?: number; offset?: number }
      ): Promise<{
        data: Array<{ name: string; id?: string | null; metadata?: unknown }> | null;
        error: { message?: string } | null;
      }>;
      remove(paths: string[]): Promise<{
        data: unknown[] | null;
        error: { message?: string } | null;
      }>;
    };
  };
  auth: {
    admin: {
      deleteUser(userId: string): Promise<{
        data: unknown;
        error: { message?: string } | null;
      }>;
    };
  };
}

export interface AccountDeletionInput {
  uid: string;
  email: string;
  bodyUserId?: unknown;
  confirmation?: unknown;
  password?: unknown;
  tokenIssuedAtSec?: number | null;
  recentAuthMaxAgeSeconds?: number;
  storageBucket: string;
  adminClient: AccountDeletionAdminClient | null;
  verifyPassword: (
    email: string,
    password: string
  ) => Promise<{ ok: boolean; userId?: string; error?: string }>;
}

export type AccountDeletionResult =
  | {
      ok: true;
      status: 200;
      deleted: true;
      removedStorageObjects: number;
    }
  | {
      ok: false;
      status: 400 | 401 | 403 | 500 | 503;
      deleted: false;
      error: string;
      stage?: 'auth' | 'validation' | 'storage' | 'database' | 'auth_user';
    };

function chunkPaths<T>(items: T[], size = 100): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

async function listOwnedStorageObjectsRecursive(
  storageApi: AccountDeletionAdminClient['storage']['from'] extends (
    bucket: string
  ) => infer R
    ? R
    : never,
  uid: string,
  storageBucket: string
): Promise<{ paths: string[]; error?: string }> {
  const collected = new Set<string>();
  const queue: string[] = [uid];
  const visitedPrefixes = new Set<string>();

  while (queue.length > 0 && visitedPrefixes.size < 2000) {
    const prefix = queue.shift()!;
    if (visitedPrefixes.has(prefix)) continue;
    visitedPrefixes.add(prefix);

    let offset = 0;
    const limit = 100;
    while (true) {
      const { data, error } = await storageApi.list(prefix, { limit, offset });
      if (error) {
        return {
          paths: [],
          error: sanitizeSupabaseError(error, 'Unable to enumerate stored user files.'),
        };
      }
      const entries = Array.isArray(data) ? data : [];
      for (const entry of entries) {
        const entryName = typeof entry?.name === 'string' ? entry.name.trim() : '';
        if (!entryName || entryName === '.' || entryName === '..') continue;
        const fullKey = `${prefix}/${entryName}`;
        // Supabase Storage returns id === null (and no metadata) for virtual folder prefixes
        const isVirtualFolder = entry.id === null || entry.id === undefined;
        if (isVirtualFolder && !entry.metadata) {
          queue.push(fullKey);
        } else if (
          isOwnedStoragePath(fullKey, uid, storageBucket) ||
          validateAvatarObjectPath(uid, fullKey).valid
        ) {
          collected.add(fullKey);
        }
      }
      if (entries.length < limit) break;
      offset += entries.length;
    }
  }

  return { paths: Array.from(collected) };
}

export async function executeAccountDeletion(
  input: AccountDeletionInput
): Promise<AccountDeletionResult> {
  const uid = (input.uid || '').trim();
  const email = (input.email || '').trim();

  if (!uid || !email) {
    return {
      ok: false,
      status: 401,
      deleted: false,
      stage: 'auth',
      error: 'Authenticated user session is required.',
    };
  }

  if (
    input.bodyUserId !== undefined &&
    input.bodyUserId !== null &&
    String(input.bodyUserId).trim() !== uid
  ) {
    return {
      ok: false,
      status: 403,
      deleted: false,
      stage: 'auth',
      error: 'Cannot delete another user account.',
    };
  }

  const confirmation =
    typeof input.confirmation === 'string' ? input.confirmation.trim().toUpperCase() : '';
  if (confirmation !== 'DELETE') {
    return {
      ok: false,
      status: 400,
      deleted: false,
      stage: 'validation',
      error: 'Type DELETE to confirm permanent account deletion.',
    };
  }

  const password = typeof input.password === 'string' ? input.password : '';
  if (!password) {
    return {
      ok: false,
      status: 400,
      deleted: false,
      stage: 'validation',
      error: 'Current password is required to confirm account deletion.',
    };
  }

  // Enforce recent session issuance window when max age is configured
  if (input.recentAuthMaxAgeSeconds && input.recentAuthMaxAgeSeconds > 0) {
    if (typeof input.tokenIssuedAtSec !== 'number' || !Number.isFinite(input.tokenIssuedAtSec)) {
      return {
        ok: false,
        status: 401,
        deleted: false,
        stage: 'auth',
        error: 'Recent authentication timestamp missing. Please re-authenticate and retry.',
      };
    }
    const ageSeconds = Math.floor(Date.now() / 1000) - input.tokenIssuedAtSec;
    if (ageSeconds > input.recentAuthMaxAgeSeconds) {
      return {
        ok: false,
        status: 401,
        deleted: false,
        stage: 'auth',
        error: 'Session authentication is too old for account deletion. Please re-authenticate.',
      };
    }
  }

  // Always enforce live password verification on the server
  const reauth = await input.verifyPassword(email, password);
  if (!reauth.ok || reauth.userId !== uid) {
    return {
      ok: false,
      status: 401,
      deleted: false,
      stage: 'auth',
      error: 'Recent authentication failed. Please verify your current password.',
    };
  }

  if (!input.adminClient) {
    return {
      ok: false,
      status: 503,
      deleted: false,
      stage: 'auth_user',
      error: 'Account deletion requires server admin configuration.',
    };
  }

  const admin = input.adminClient;
  const storageBucketApi = admin.storage.from(input.storageBucket);

  // 1. Collect all owned Storage paths (recursive prefix scan + files + profile avatar_path)
  const storageSet = new Set<string>();
  const listed = await listOwnedStorageObjectsRecursive(storageBucketApi, uid, input.storageBucket);
  if (listed.error) {
    return {
      ok: false,
      status: 500,
      deleted: false,
      stage: 'storage',
      error: listed.error,
    };
  }
  for (const p of listed.paths) {
    storageSet.add(p);
  }

  const { data: userFiles, error: filesSelectErr } = await admin
    .from('files')
    .select('storage_path')
    .eq('user_id', uid);
  if (filesSelectErr) {
    return {
      ok: false,
      status: 500,
      deleted: false,
      stage: 'database',
      error: 'Unable to inspect stored files for deletion. Account deletion aborted safely.',
    };
  }
  for (const row of Array.isArray(userFiles) ? userFiles : []) {
    const clean = normalizeStoragePath(String(row?.storage_path || ''), input.storageBucket);
    if (clean && isOwnedStoragePath(clean, uid, input.storageBucket)) {
      storageSet.add(clean);
    }
  }

  const { data: profRow, error: profSelectErr } = await admin
    .from('profiles')
    .select('avatar_path')
    .eq('id', uid)
    .maybeSingle();
  if (profSelectErr) {
    return {
      ok: false,
      status: 500,
      deleted: false,
      stage: 'database',
      error: 'Unable to inspect profile record for deletion. Account deletion aborted safely.',
    };
  }
  if (profRow?.avatar_path) {
    const cleanAvatar = normalizeStoragePath(String(profRow.avatar_path), input.storageBucket);
    if (validateAvatarObjectPath(uid, cleanAvatar).valid) {
      storageSet.add(cleanAvatar);
    }
  }

  const pathsToDelete = Array.from(storageSet).filter(
    (p) =>
      isOwnedStoragePath(p, uid, input.storageBucket) ||
      validateAvatarObjectPath(uid, p).valid
  );

  for (const chunk of chunkPaths(pathsToDelete, 100)) {
    const { error: removeErr } = await storageBucketApi.remove(chunk);
    if (removeErr) {
      return {
        ok: false,
        status: 500,
        deleted: false,
        stage: 'storage',
        error:
          'Unable to delete all stored files. Account deletion was aborted safely; please retry.',
      };
    }
  }

  // 2. Delete all user-owned database rows strictly scoped to uid in dependency-safe order
  const optionalTables: Array<{ table: string; ownerCol: string }> = [
    { table: 'device_pairing_challenges', ownerCol: 'user_id' },
    { table: 'user_contacts', ownerCol: 'user_id' },
    { table: 'user_notes', ownerCol: 'user_id' },
    { table: 'user_devices', ownerCol: 'user_id' },
    // Playlist tables are optional until the feature schema is installed in Supabase.
    { table: 'playlist_items', ownerCol: 'user_id' },
    { table: 'playlists', ownerCol: 'user_id' },
    { table: 'contacts', ownerCol: 'user_id' },
    { table: 'notes', ownerCol: 'user_id' },
    { table: 'sync_configs', ownerCol: 'user_id' },
  ];
  for (const { table, ownerCol } of optionalTables) {
    const { error } = await admin.from(table).delete().eq(ownerCol, uid);
    if (error && !isMissingTableOrColumnError(String(error.message || ''))) {
      return {
        ok: false,
        status: 500,
        deleted: false,
        stage: 'database',
        error: 'Unable to delete account records cleanly. Please retry.',
      };
    }
  }

  const requiredTables: Array<{ table: string; ownerCol: string }> = [
    { table: 'shared_links', ownerCol: 'user_id' },
    { table: 'album_items', ownerCol: 'user_id' },
    { table: 'albums', ownerCol: 'user_id' },
    { table: 'files', ownerCol: 'user_id' },
    { table: 'folders', ownerCol: 'user_id' },
    { table: 'profiles', ownerCol: 'id' },
  ];

  for (const { table, ownerCol } of requiredTables) {
    const { error } = await admin.from(table).delete().eq(ownerCol, uid);
    if (error) {
      return {
        ok: false,
        status: 500,
        deleted: false,
        stage: 'database',
        error: 'Unable to delete account database records safely. Please retry.',
      };
    }
  }

  // 3. Delete Supabase Auth user via supabaseAdmin ONLY after Storage + DB cleanup succeed
  const { error: deleteUserErr } = await admin.auth.admin.deleteUser(uid);
  if (deleteUserErr) {
    return {
      ok: false,
      status: 500,
      deleted: false,
      stage: 'auth_user',
      error:
        'Workspace data was removed, but authentication record deletion failed. Please retry.',
    };
  }

  return {
    ok: true,
    status: 200,
    deleted: true,
    removedStorageObjects: pathsToDelete.length,
  };
}
