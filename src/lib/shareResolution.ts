import type { FileCategory, PublicShareFileItem, PublicSharePayload } from '../types/cloud.ts';
import { isMissingTableOrColumnError } from './errorSanitizer.ts';
import { hashShareToken } from './shareToken.ts';
import {
  detectRowTrashMetadata,
  extractOriginalFileName,
  normalizeStoragePath,
} from './trashUtils.ts';

export interface ShareStorageBucketApi {
  createSignedUrl(
    path: string,
    expiresIn: number,
    options?: { download?: string | boolean }
  ): Promise<{
    data: { signedUrl: string } | null;
    error: { message?: string } | null;
  }>;
}

export interface ShareSupabaseLikeClient {
  from(table: string): any;
  rpc?: (
    fn: string,
    args?: Record<string, unknown>
  ) => PromiseLike<{ data: unknown; error: { message?: string } | null }>;
  storage: {
    from(bucket: string): ShareStorageBucketApi;
  };
}

export type ShareResolutionOutcome =
  | {
      ok: true;
      status: 200;
      payload: PublicSharePayload;
    }
  | {
      ok: false;
      status: 400 | 404 | 410 | 500 | 503;
      error: string;
    };

// Short-lived signed URL TTL (15 minutes) generated on-demand at share resolution time
export const SHARE_SIGNED_URL_TTL_SECONDS = 900;

export function isOwnedStoragePath(
  storagePath: string | null | undefined,
  ownerId: string,
  storageBucket: string
): boolean {
  const cleanOwner = (ownerId || '').trim();
  if (!cleanOwner) return false;
  if (
    typeof storagePath !== 'string' ||
    storagePath.includes('\\') ||
    storagePath.includes('\0') ||
    storagePath.trim().startsWith('/') ||
    /%2f|%5c/i.test(storagePath)
  ) {
    return false;
  }
  const cleanPath = normalizeStoragePath(storagePath, storageBucket);
  if (!cleanPath) return false;
  const segments = cleanPath.split('/');
  if (segments.length < 2) return false;
  if (
    segments.some((seg) => {
      if (!seg) return true;
      if (/^(?:\.|%2e){1,2}$/i.test(seg)) return true;
      try {
        const decodedSeg = decodeURIComponent(seg);
        if (decodedSeg === '.' || decodedSeg === '..' || decodedSeg.includes('/') || decodedSeg.includes('\\')) {
          return true;
        }
      } catch {
        return true;
      }
      return false;
    })
  ) {
    return false;
  }
  return segments[0] === cleanOwner;
}

export async function resolveShareLinkFromClient(options: {
  client: ShareSupabaseLikeClient;
  token: string;
  storageBucket: string;
  hasAdminClient?: boolean;
  hasUserClient?: boolean;
  incrementViewCount?: boolean;
}): Promise<ShareResolutionOutcome> {
  const {
    client,
    token,
    storageBucket,
    hasAdminClient = true,
    hasUserClient = false,
    incrementViewCount = true,
  } = options;

  const cleanToken = String(token || '').trim();
  if (!cleanToken || cleanToken.length > 256 || /[\s\0]/.test(cleanToken)) {
    return { ok: false, status: 400, error: 'Missing or invalid share token' };
  }

  const tokenHash = await hashShareToken(cleanToken);

  // Prefer hashed token lookup (token_hash); allow legacy plaintext token / share_token rows only when token_hash is absent or matches
  let { data: link, error } = await client
    .from('shared_links')
    .select('*')
    .eq('token_hash', tokenHash)
    .maybeSingle();

  if (!link && (!error || isMissingTableOrColumnError(String(error.message || '')))) {
    let sawValidLegacyColumn = false;
    for (const legacyCol of ['token', 'share_token'] as const) {
      const legacyRes = await client
        .from('shared_links')
        .select('*')
        .eq(legacyCol, cleanToken)
        .maybeSingle();

      if (!legacyRes.error) {
        sawValidLegacyColumn = true;
        if (legacyRes.data) {
          const rowHash =
            typeof legacyRes.data.token_hash === 'string' ? legacyRes.data.token_hash.trim() : '';
          if (!rowHash || rowHash === tokenHash) {
            link = legacyRes.data;
            error = null;
          }
          break;
        }
        continue;
      }

      if (isMissingTableOrColumnError(String(legacyRes.error.message || ''))) {
        continue;
      }

      error = legacyRes.error;
      break;
    }

    if (
      !link &&
      sawValidLegacyColumn &&
      error &&
      isMissingTableOrColumnError(String(error.message || ''))
    ) {
      error = null;
    }
  }

  if (error && !hasAdminClient) {
    return {
      ok: false,
      status: 503,
      error:
        'Public share links require SUPABASE_SERVICE_ROLE_KEY on the server, or sign in as the owner to open this link.',
    };
  }

  if (!link && !hasAdminClient && !hasUserClient) {
    return {
      ok: false,
      status: 503,
      error:
        'Public share links require SUPABASE_SERVICE_ROLE_KEY on the server, or sign in to open this link.',
    };
  }

  const linkPublic =
    link && 'is_public' in link
      ? link.is_public
      : link && 'public' in link
        ? link.public
        : link && 'is_active' in link
          ? link.is_active
          : true;

  if (error || !link || linkPublic === false) {
    return { ok: false, status: 404, error: 'Shared item not found or link is private' };
  }

  if (link.expires_at) {
    const expiresAtMs = new Date(String(link.expires_at)).getTime();
    if (Number.isFinite(expiresAtMs) && expiresAtMs < Date.now()) {
      return { ok: false, status: 410, error: 'This shared link has expired' };
    }
  }

  const linkOwnerId = typeof link.user_id === 'string' ? link.user_id.trim() : '';
  if (!linkOwnerId) {
    return { ok: false, status: 404, error: 'Shared item not found or link is private' };
  }

  const targetFileId = typeof link.file_id === 'string' ? link.file_id.trim() : '';
  const targetFolderId = typeof link.folder_id === 'string' ? link.folder_id.trim() : '';
  if ((targetFileId && targetFolderId) || (!targetFileId && !targetFolderId)) {
    return { ok: false, status: 404, error: 'Shared item not found' };
  }

  const buildSignedUrls = async (
    storagePath: string,
    fileName: string,
    expectedOwnerId: string
  ) => {
    if (!isOwnedStoragePath(storagePath, expectedOwnerId, storageBucket)) {
      return { viewUrl: null as string | null, downloadUrl: null as string | null };
    }
    const cleanStoragePath = normalizeStoragePath(storagePath || '', storageBucket);
    const [viewRes, downloadRes] = await Promise.all([
      client.storage
        .from(storageBucket)
        .createSignedUrl(cleanStoragePath, SHARE_SIGNED_URL_TTL_SECONDS),
      client.storage
        .from(storageBucket)
        .createSignedUrl(cleanStoragePath, SHARE_SIGNED_URL_TTL_SECONDS, { download: fileName }),
    ]);

    return {
      viewUrl: viewRes.data?.signedUrl || downloadRes.data?.signedUrl || null,
      downloadUrl: downloadRes.data?.signedUrl || viewRes.data?.signedUrl || null,
    };
  };

  const inspectFolderChain = async (
    startFolderId: string | null | undefined,
    expectedOwnerId: string
  ): Promise<{ trashed: boolean; foreignParent: boolean }> => {
    let cursor = typeof startFolderId === 'string' ? startFolderId.trim() : '';
    const visited = new Set<string>();
    while (cursor && visited.size < 20) {
      if (visited.has(cursor)) break;
      visited.add(cursor);
      const { data: parentFolder, error: parentErr } = await client
        .from('folders')
        .select('*')
        .eq('id', cursor)
        .maybeSingle();
      if (parentErr || !parentFolder) break;
      const parentOwnerId =
        typeof parentFolder.user_id === 'string' ? parentFolder.user_id.trim() : '';
      if (parentOwnerId !== expectedOwnerId) {
        return { trashed: false, foreignParent: true };
      }
      if (detectRowTrashMetadata(parentFolder).isTrashed) {
        return { trashed: true, foreignParent: false };
      }
      cursor = typeof parentFolder.parent_id === 'string' ? parentFolder.parent_id.trim() : '';
    }
    return { trashed: false, foreignParent: false };
  };

  const recordShareView = async () => {
    if (!incrementViewCount || !link.id) return;
    try {
      if (typeof client.rpc === 'function') {
        const rpcRes = await client.rpc('increment_share_view_count', { p_link_id: link.id });
        if (!rpcRes.error) return;
        if (!isMissingTableOrColumnError(String(rpcRes.error.message || ''))) {
          return;
        }
      }
      if ('view_count' in link) {
        await client
          .from('shared_links')
          .update({ view_count: (Number(link.view_count) || 0) + 1 })
          .eq('id', link.id);
      }
    } catch {
      // Non-fatal if caller only has read access
    }
  };

  if (targetFileId) {
    const { data: file, error: fileErr } = await client
      .from('files')
      .select('*')
      .eq('id', targetFileId)
      .eq('user_id', linkOwnerId)
      .maybeSingle();

    const fileOwnerId = file && typeof file.user_id === 'string' ? file.user_id.trim() : '';
    if (
      fileErr ||
      !file ||
      fileOwnerId !== linkOwnerId ||
      detectRowTrashMetadata(file).isTrashed
    ) {
      return { ok: false, status: 404, error: 'Shared file no longer exists' };
    }

    const rawFileStoragePath = typeof file.storage_path === 'string' ? file.storage_path.trim() : '';
    if (
      rawFileStoragePath &&
      !isOwnedStoragePath(rawFileStoragePath, linkOwnerId, storageBucket)
    ) {
      return { ok: false, status: 404, error: 'Shared file no longer exists' };
    }

    if (file.folder_id) {
      const chain = await inspectFolderChain(file.folder_id, linkOwnerId);
      if (chain.trashed || chain.foreignParent) {
        return { ok: false, status: 404, error: 'Shared file no longer exists' };
      }
    }

    const displayName = extractOriginalFileName(file.name, file.original_name);
    const { viewUrl, downloadUrl } = await buildSignedUrls(
      rawFileStoragePath,
      displayName,
      linkOwnerId
    );

    await recordShareView();

    return {
      ok: true,
      status: 200,
      payload: {
        kind: 'file',
        name: displayName,
        mimeType:
          typeof file.mime_type === 'string' ? file.mime_type : 'application/octet-stream',
        sizeBytes: Number(file.size_bytes || 0),
        category: (file.category || 'other') as FileCategory,
        createdAt: String(file.created_at || ''),
        viewUrl,
        downloadUrl,
      },
    };
  }

  const { data: folder, error: folderErr } = await client
    .from('folders')
    .select('*')
    .eq('id', targetFolderId)
    .eq('user_id', linkOwnerId)
    .maybeSingle();

  const folderOwnerId =
    folder && typeof folder.user_id === 'string' ? folder.user_id.trim() : '';
  if (
    folderErr ||
    !folder ||
    folderOwnerId !== linkOwnerId ||
    detectRowTrashMetadata(folder).isTrashed
  ) {
    return { ok: false, status: 404, error: 'Shared folder no longer exists' };
  }

  if (folder.parent_id) {
    const chain = await inspectFolderChain(folder.parent_id, linkOwnerId);
    if (chain.trashed || chain.foreignParent) {
      return { ok: false, status: 404, error: 'Shared folder no longer exists' };
    }
  }

  const { data: files, error: filesErr } = await client
    .from('files')
    .select('*')
    .eq('folder_id', folder.id)
    .eq('user_id', folderOwnerId);

  if (filesErr) {
    return { ok: false, status: 500, error: 'Unable to load shared folder' };
  }

  const ownedNonTrashed = (Array.isArray(files) ? files : []).filter(
    (f: Record<string, unknown>) => {
      const childOwnerId = typeof f.user_id === 'string' ? f.user_id.trim() : '';
      const childFolderId = typeof f.folder_id === 'string' ? f.folder_id.trim() : '';
      if (childOwnerId !== folderOwnerId || childOwnerId !== linkOwnerId) {
        return false;
      }
      if (childFolderId !== String(folder.id)) {
        return false;
      }
      if (detectRowTrashMetadata(f).isTrashed) {
        return false;
      }
      const childStoragePath = typeof f.storage_path === 'string' ? f.storage_path.trim() : '';
      if (
        childStoragePath &&
        !isOwnedStoragePath(childStoragePath, folderOwnerId, storageBucket)
      ) {
        return false;
      }
      return true;
    }
  );

  const activeFolderFiles: PublicShareFileItem[] = await Promise.all(
    ownedNonTrashed.map(async (f: Record<string, unknown>) => {
      const displayName = extractOriginalFileName(
        typeof f.name === 'string' ? f.name : '',
        f.original_name
      );
      const childStoragePath = typeof f.storage_path === 'string' ? f.storage_path : '';
      const { viewUrl, downloadUrl } = await buildSignedUrls(
        childStoragePath,
        displayName,
        folderOwnerId
      );
      return {
        id: String(f.id || ''),
        name: displayName,
        mime_type:
          typeof f.mime_type === 'string' ? f.mime_type : 'application/octet-stream',
        size_bytes: Number(f.size_bytes || 0),
        category: (f.category || 'other') as FileCategory,
        created_at: String(f.created_at || ''),
        viewUrl,
        downloadUrl,
      };
    })
  );

  await recordShareView();

  return {
    ok: true,
    status: 200,
    payload: {
      kind: 'folder',
      name: extractOriginalFileName(
        typeof folder.name === 'string' ? folder.name : '',
        folder.original_name
      ),
      createdAt: String(folder.created_at || ''),
      files: activeFolderFiles,
    },
  };
}
