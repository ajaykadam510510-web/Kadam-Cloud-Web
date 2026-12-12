import express, { type Request, type Response, type NextFunction } from 'express';
import crypto from 'crypto';
import dotenv from 'dotenv';
import path from 'path';
import { createClient } from '@supabase/supabase-js';
import { createServer as createViteServer } from 'vite';
import { validateAvatarObjectPath } from './src/lib/avatarPath.ts';
import {
  detectRowTrashMetadata,
  extractOriginalFileName,
  normalizeStoragePath,
} from './src/lib/trashUtils.ts';

dotenv.config();

const PORT = 3000;
const STORAGE_BUCKET = 'kadam-cloud-files';

const SUPABASE_URL = (
  process.env.SUPABASE_URL ||
  process.env.VITE_SUPABASE_URL ||
  process.env.NEXT_PUBLIC_SUPABASE_URL ||
  ''
).trim();

const SUPABASE_ANON_KEY = (
  process.env.SUPABASE_ANON_KEY ||
  process.env.VITE_SUPABASE_ANON_KEY ||
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
  process.env.SUPABASE_PUBLISHABLE_KEY ||
  process.env.VITE_SUPABASE_PUBLISHABLE_KEY ||
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
  ''
).trim();

const SUPABASE_SERVICE_ROLE_KEY = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();

function getJwtRole(token: string): string | null {
  try {
    if (!token.includes('.')) return null;
    const payload = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
    return typeof payload.role === 'string' ? payload.role : null;
  } catch {
    return null;
  }
}

function getProjectRef(url: string): string {
  try {
    const host = new URL(url).hostname;
    return host.split('.')[0] || '';
  } catch {
    return '';
  }
}

const missingVars: string[] = [];
if (!SUPABASE_URL) missingVars.push('SUPABASE_URL');
if (!SUPABASE_ANON_KEY) missingVars.push('SUPABASE_ANON_KEY');

const isSupabaseConfigured = Boolean(SUPABASE_URL && SUPABASE_ANON_KEY);
const serviceKeyRole = SUPABASE_SERVICE_ROLE_KEY ? getJwtRole(SUPABASE_SERVICE_ROLE_KEY) : null;
const hasValidServiceRoleKey = Boolean(
  SUPABASE_SERVICE_ROLE_KEY && serviceKeyRole !== 'anon'
);

if (SUPABASE_SERVICE_ROLE_KEY && serviceKeyRole === 'anon') {
  console.warn(
    '[Kadam Cloud] SUPABASE_SERVICE_ROLE_KEY has role "anon" instead of "service_role". Admin operations and public share link lookup require the service_role secret key.'
  );
}

const supabasePublic = isSupabaseConfigured
  ? createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      auth: { autoRefreshToken: false, persistSession: false },
    })
  : null;

const supabaseAdmin =
  SUPABASE_URL && hasValidServiceRoleKey
    ? createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
        auth: { autoRefreshToken: false, persistSession: false },
      })
    : null;

function createUserScopedSupabase(accessToken: string) {
  if (!isSupabaseConfigured || !accessToken) return null;
  return createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    global: {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    },
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

interface AuthedRequest extends Request {
  authUser?: {
    id: string;
    email: string;
  };
  accessToken?: string;
}

async function requireSupabaseAuth(req: AuthedRequest, res: Response, next: NextFunction) {
  if (!supabasePublic) {
    return res.status(503).json({
      error: 'Supabase is not configured on the server.',
      missingVars,
    });
  }

  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Missing Bearer access token.' });
  }

  const token = header.slice('Bearer '.length).trim();
  if (!token) {
    return res.status(401).json({ error: 'Empty Bearer access token.' });
  }

  try {
    const { data, error } = await supabasePublic.auth.getUser(token);
    if (error || !data.user) {
      return res.status(401).json({ error: error?.message || 'Invalid or expired Supabase session.' });
    }
    req.authUser = {
      id: data.user.id,
      email: data.user.email || '',
    };
    req.accessToken = token;
    next();
  } catch (err) {
    return res.status(401).json({
      error: err instanceof Error ? err.message : 'Unable to verify session token.',
    });
  }
}

interface PairingChallenge {
  code: string;
  token: string;
  userId: string;
  createdAt: number;
  expiresAt: number;
  consumed: boolean;
  pairedDevice: Record<string, unknown> | null;
}

const PAIRING_TTL_MS = 10 * 60 * 1000;
const PAIRING_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const pairingChallenges = new Map<string, PairingChallenge>();

function pruneExpiredPairings() {
  const now = Date.now();
  for (const [code, entry] of pairingChallenges.entries()) {
    // Keep consumed challenges for 5 minutes so the waiting Web modal can observe 'paired' status
    if ((!entry.consumed && now > entry.expiresAt) || now > entry.expiresAt + 5 * 60 * 1000) {
      pairingChallenges.delete(code);
    }
  }
}

function generatePairingCode(): string {
  let raw = '';
  for (let i = 0; i < 8; i += 1) {
    raw += PAIRING_ALPHABET[crypto.randomInt(0, PAIRING_ALPHABET.length)];
  }
  return `${raw.slice(0, 4)}-${raw.slice(4)}`;
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '10mb' }));

  // Public runtime configuration (never exposes SUPABASE_SERVICE_ROLE_KEY)
  app.get('/api/public-config', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const rawPublicUrl = (
      process.env.PUBLIC_APP_URL ||
      process.env.RENDER_EXTERNAL_URL ||
      ''
    )
      .trim()
      .replace(/\/+$/, '');
    res.json({
      configured: isSupabaseConfigured,
      supabaseUrl: SUPABASE_URL,
      supabaseAnonKey: SUPABASE_ANON_KEY,
      storageBucket: STORAGE_BUCKET,
      projectRef: getProjectRef(SUPABASE_URL),
      publicAppUrl: rawPublicUrl || undefined,
      missingVars,
    });
  });

  // Protected server-side session verification endpoint
  app.get('/api/auth/session', requireSupabaseAuth, (req: AuthedRequest, res) => {
    res.json({
      authenticated: true,
      user: req.authUser,
    });
  });

  // Protected avatar signed-URL resolver (falls back to admin signer if storage SELECT RLS is missing)
  app.get('/api/avatar-url', requireSupabaseAuth, async (req: AuthedRequest, res) => {
    const uid = req.authUser?.id;
    const validation = validateAvatarObjectPath(uid || '', req.query.path);
    if (!uid || !validation.valid) {
      return res.status(400).json({ error: validation.valid ? 'Invalid avatar path.' : validation.reason });
    }
    const client = supabaseAdmin || (req.accessToken ? createUserScopedSupabase(req.accessToken) : null);
    if (!client) {
      return res.status(503).json({ error: 'Server storage signing is unavailable.' });
    }
    const { data, error } = await client.storage
      .from(STORAGE_BUCKET)
      .createSignedUrl(validation.path, 3600);
    if (error || !data?.signedUrl) {
      return res.status(404).json({ error: error?.message || 'Unable to sign avatar URL.' });
    }
    return res.json({ signedUrl: data.signedUrl });
  });

  // Protected avatar upload fallback when client Storage RLS blocks direct browser uploads
  app.post('/api/avatar/upload', requireSupabaseAuth, async (req: AuthedRequest, res) => {
    const uid = req.authUser?.id;
    const { fileName, mimeType, base64 } = (req.body || {}) as {
      fileName?: string;
      mimeType?: string;
      base64?: string;
    };
    if (!uid || typeof fileName !== 'string' || typeof base64 !== 'string' || !base64) {
      return res.status(400).json({ error: 'Invalid avatar payload.' });
    }
    const allowedMime = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
    const safeMime =
      typeof mimeType === 'string' && allowedMime.includes(mimeType) ? mimeType : 'image/png';
    if (!supabaseAdmin) {
      return res.status(503).json({ error: 'Server avatar upload is unavailable.' });
    }

    const buffer = Buffer.from(base64, 'base64');
    if (buffer.length === 0 || buffer.length > 6 * 1024 * 1024) {
      return res.status(400).json({ error: 'Avatar image must be under 6 MB.' });
    }

    const safeName = fileName.replace(/[^\w.\-]/g, '_') || 'avatar.png';
    const storagePath = `${uid}/avatars/${Date.now()}-${safeName}`;
    const { error: uploadErr } = await supabaseAdmin.storage
      .from(STORAGE_BUCKET)
      .upload(storagePath, buffer, { contentType: safeMime, upsert: false });
    if (uploadErr) {
      return res.status(500).json({ error: uploadErr.message });
    }

    const { data: signed } = await supabaseAdmin.storage
      .from(STORAGE_BUCKET)
      .createSignedUrl(storagePath, 3600);

    return res.json({
      storagePath,
      signedUrl: signed?.signedUrl || null,
    });
  });

  // Protected cleanup for replaced avatar files after DB update succeeds
  app.post('/api/avatar/cleanup', requireSupabaseAuth, async (req: AuthedRequest, res) => {
    const uid = req.authUser?.id;
    if (!uid) {
      return res.status(401).json({ error: 'Authenticated user session is required.', removed: false });
    }

    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as {
      oldPath?: unknown;
      userId?: unknown;
    };

    // Never trust a userId from the request body; reject mismatched user IDs explicitly
    if (body.userId !== undefined && body.userId !== null && String(body.userId) !== uid) {
      return res.status(403).json({
        error: 'Cannot clean up avatars for another user.',
        removed: false,
      });
    }

    const validation = validateAvatarObjectPath(uid, body.oldPath);
    if (!validation.valid) {
      return res.status(400).json({ error: validation.reason, removed: false });
    }
    const validPath = validation.path;

    const client = supabaseAdmin || (req.accessToken ? createUserScopedSupabase(req.accessToken) : null);
    if (!client) {
      return res.status(503).json({ error: 'Server storage cleanup is unavailable.', removed: false });
    }

    const { data: prof, error: profErr } = await client
      .from('profiles')
      .select('avatar_path')
      .eq('id', uid)
      .maybeSingle();
    if (profErr) {
      return res.status(500).json({ error: profErr.message, removed: false });
    }

    const currentAvatarPath = prof?.avatar_path
      ? prof.avatar_path
          .trim()
          .replace(/^\/+/, '')
          .replace(new RegExp(`^${STORAGE_BUCKET}/`), '')
      : null;
    if (currentAvatarPath === validPath) {
      return res.status(409).json({
        error: 'Cannot remove the currently active avatar.',
        removed: false,
      });
    }

    // Never delete any object tracked as a cloud file or Recycle Bin item
    const { data: matchedFiles, error: filesErr } = await client
      .from('files')
      .select('id')
      .eq('user_id', uid)
      .eq('storage_path', validPath)
      .limit(1);
    if (filesErr) {
      return res.status(500).json({ error: filesErr.message, removed: false });
    }
    if (Array.isArray(matchedFiles) && matchedFiles.length > 0) {
      return res.status(403).json({
        error: 'Cannot delete a cloud drive file via avatar cleanup.',
        removed: false,
      });
    }

    const { data: removedObjects, error: removeErr } = await client.storage
      .from(STORAGE_BUCKET)
      .remove([validPath]);
    if (removeErr) {
      return res.status(500).json({ error: removeErr.message, removed: false });
    }
    if (!Array.isArray(removedObjects) || removedObjects.length === 0) {
      return res.status(404).json({
        error: 'Previous avatar object was not found or could not be deleted.',
        removed: false,
      });
    }

    return res.json({ removed: true, path: validPath });
  });

  // Public Share Link Resolution via server-side Supabase client (admin preferred, user/anon fallback)
  app.get('/api/share/:token', async (req, res) => {
    const token = String(req.params.token || '').trim();
    if (!token) return res.status(400).json({ error: 'Missing share token' });

    if (!isSupabaseConfigured) {
      return res.status(503).json({
        error: 'Supabase is not configured on the server.',
      });
    }

    const authHeader = req.headers.authorization;
    const bearerToken =
      authHeader && authHeader.startsWith('Bearer ')
        ? authHeader.slice('Bearer '.length).trim()
        : '';

    const userClient = bearerToken ? createUserScopedSupabase(bearerToken) : null;
    const client = supabaseAdmin || userClient || supabasePublic;

    if (!client) {
      return res.status(503).json({
        error:
          'Public share links require SUPABASE_URL and a valid service_role SUPABASE_SERVICE_ROLE_KEY on the server.',
      });
    }

    const { data: link, error } = await client
      .from('shared_links')
      .select('*')
      .eq('token', token)
      .maybeSingle();

    if (error && !supabaseAdmin) {
      return res.status(503).json({
        error:
          'Public share links require SUPABASE_SERVICE_ROLE_KEY on the server, or sign in as the owner to open this link.',
      });
    }

    if (!link && !supabaseAdmin && !userClient) {
      return res.status(503).json({
        error:
          'Public share links require SUPABASE_SERVICE_ROLE_KEY on the server, or sign in to open this link.',
      });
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
      return res.status(404).json({ error: 'Shared item not found or link is private' });
    }
    if (link.expires_at && new Date(link.expires_at).getTime() < Date.now()) {
      return res.status(410).json({ error: 'This shared link has expired' });
    }

    if ('view_count' in link) {
      try {
        await client
          .from('shared_links')
          .update({ view_count: (Number(link.view_count) || 0) + 1 })
          .eq('id', link.id);
      } catch {
        // Non-fatal if caller only has read access
      }
    }

    const buildSignedUrls = async (storagePath: string, fileName: string) => {
      const cleanStoragePath = normalizeStoragePath(storagePath || '', STORAGE_BUCKET);
      if (!cleanStoragePath) {
        return { viewUrl: null as string | null, downloadUrl: null as string | null };
      }

      const [viewRes, downloadRes] = await Promise.all([
        client.storage.from(STORAGE_BUCKET).createSignedUrl(cleanStoragePath, 3600),
        client.storage
          .from(STORAGE_BUCKET)
          .createSignedUrl(cleanStoragePath, 3600, { download: fileName }),
      ]);

      return {
        viewUrl: viewRes.data?.signedUrl || downloadRes.data?.signedUrl || null,
        downloadUrl: downloadRes.data?.signedUrl || viewRes.data?.signedUrl || null,
      };
    };

    const isFolderChainTrashed = async (startFolderId: string | null | undefined) => {
      let cursor = startFolderId || null;
      const visited = new Set<string>();
      while (cursor && visited.size < 20) {
        if (visited.has(cursor)) break;
        visited.add(cursor);
        const { data: parentFolder } = await client
          .from('folders')
          .select('*')
          .eq('id', cursor)
          .maybeSingle();
        if (!parentFolder) break;
        if (detectRowTrashMetadata(parentFolder).isTrashed) return true;
        cursor = parentFolder.parent_id || null;
      }
      return false;
    };

    if (link.file_id) {
      const { data: file } = await client
        .from('files')
        .select('*')
        .eq('id', link.file_id)
        .maybeSingle();
      if (!file || detectRowTrashMetadata(file).isTrashed) {
        return res.status(404).json({ error: 'Shared file no longer exists' });
      }
      if (file.folder_id && (await isFolderChainTrashed(file.folder_id))) {
        return res.status(404).json({ error: 'Shared file no longer exists' });
      }

      const displayName = extractOriginalFileName(file.name, file.original_name);
      const { viewUrl, downloadUrl } = await buildSignedUrls(file.storage_path || '', displayName);

      return res.json({
        kind: 'file',
        name: displayName,
        mimeType: file.mime_type,
        sizeBytes: Number(file.size_bytes || 0),
        category: file.category,
        createdAt: file.created_at,
        viewUrl,
        downloadUrl,
      });
    }

    if (link.folder_id) {
      const { data: folder } = await client
        .from('folders')
        .select('*')
        .eq('id', link.folder_id)
        .maybeSingle();
      if (!folder || detectRowTrashMetadata(folder).isTrashed) {
        return res.status(404).json({ error: 'Shared folder no longer exists' });
      }
      if (folder.parent_id && (await isFolderChainTrashed(folder.parent_id))) {
        return res.status(404).json({ error: 'Shared folder no longer exists' });
      }

      const { data: files } = await client
        .from('files')
        .select('*')
        .eq('folder_id', folder.id);

      const nonTrashed = (files || []).filter((f) => !detectRowTrashMetadata(f).isTrashed);
      const activeFolderFiles = await Promise.all(
        nonTrashed.map(async (f) => {
          const displayName = extractOriginalFileName(f.name, f.original_name);
          const { viewUrl, downloadUrl } = await buildSignedUrls(
            f.storage_path || '',
            displayName
          );
          return {
            id: f.id,
            name: displayName,
            mime_type: f.mime_type,
            size_bytes: Number(f.size_bytes || 0),
            category: f.category,
            created_at: f.created_at,
            viewUrl,
            downloadUrl,
          };
        })
      );

      return res.json({
        kind: 'folder',
        name: extractOriginalFileName(folder.name, folder.original_name),
        createdAt: folder.created_at,
        files: activeFolderFiles,
      });
    }

    return res.status(404).json({ error: 'Shared item not found' });
  });

  // Temporary, single-use Android device pairing challenge (strictly owned by authenticated user)
  app.post('/api/devices/pairing/create', requireSupabaseAuth, (req: AuthedRequest, res) => {
    const uid = req.authUser?.id;
    if (!uid) return res.status(401).json({ error: 'Authenticated user session is required.' });

    pruneExpiredPairings();

    // Invalidate any older unconsumed pairing codes created by this user
    for (const [existingCode, entry] of pairingChallenges.entries()) {
      if (entry.userId === uid && !entry.consumed) {
        pairingChallenges.delete(existingCode);
      }
    }

    let code = generatePairingCode();
    while (pairingChallenges.has(code)) {
      code = generatePairingCode();
    }

    const now = Date.now();
    const expiresAt = now + PAIRING_TTL_MS;
    const token = crypto.randomBytes(24).toString('base64url');
    const challenge: PairingChallenge = {
      code,
      token,
      userId: uid,
      createdAt: now,
      expiresAt,
      consumed: false,
      pairedDevice: null,
    };
    pairingChallenges.set(code, challenge);

    const host = req.get('host') || '';
    const proto = (req.headers['x-forwarded-proto'] as string) || req.protocol || 'https';
    const origin = host ? `${proto}://${host}` : '';
    const qrPayload = JSON.stringify({
      type: 'kadam-cloud-pair-v1',
      code,
      token,
      expiresAt: new Date(expiresAt).toISOString(),
      endpoint: origin ? `${origin}/api/devices/pairing/confirm` : '/api/devices/pairing/confirm',
      supabaseUrl: SUPABASE_URL,
      projectRef: getProjectRef(SUPABASE_URL),
    });

    return res.json({
      code,
      expiresAt: new Date(expiresAt).toISOString(),
      ttlSeconds: Math.floor(PAIRING_TTL_MS / 1000),
      status: 'pending',
      qrPayload,
    });
  });

  // Poll pairing status (owner-only)
  app.get('/api/devices/pairing/status/:code', requireSupabaseAuth, (req: AuthedRequest, res) => {
    const uid = req.authUser?.id;
    if (!uid) return res.status(401).json({ error: 'Authenticated user session is required.' });

    pruneExpiredPairings();
    const normalizedCode = String(req.params.code || '')
      .trim()
      .toUpperCase();
    const challenge = pairingChallenges.get(normalizedCode);

    if (!challenge) {
      return res.status(404).json({ status: 'expired', error: 'Pairing code not found or expired.' });
    }
    if (challenge.userId !== uid) {
      return res.status(403).json({ error: 'Access denied for this pairing code.' });
    }
    if (!challenge.consumed && Date.now() > challenge.expiresAt) {
      pairingChallenges.delete(normalizedCode);
      return res.json({ status: 'expired', expiresAt: new Date(challenge.expiresAt).toISOString() });
    }

    return res.json({
      code: challenge.code,
      status: challenge.consumed ? 'paired' : 'pending',
      expiresAt: new Date(challenge.expiresAt).toISOString(),
      pairedDevice: challenge.pairedDevice,
    });
  });

  // Confirm pairing from Android app (authenticated user + single-use + expiry + ownership check)
  app.post('/api/devices/pairing/confirm', requireSupabaseAuth, async (req: AuthedRequest, res) => {
    const uid = req.authUser?.id;
    if (!uid) return res.status(401).json({ error: 'Authenticated user session is required.' });

    pruneExpiredPairings();
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as {
      code?: string;
      token?: string;
      deviceName?: string;
      deviceModel?: string;
      androidVersion?: string;
      deviceIdentifier?: string;
    };

    const normalizedCode = String(body.code || '')
      .trim()
      .toUpperCase();
    if (!normalizedCode) {
      return res.status(400).json({ error: 'Pairing code is required.' });
    }

    const challenge = pairingChallenges.get(normalizedCode);
    if (!challenge) {
      return res.status(404).json({ error: 'Pairing code is invalid or has expired.' });
    }
    if (challenge.userId !== uid) {
      return res.status(403).json({ error: 'This pairing code belongs to another account.' });
    }
    if (challenge.consumed) {
      return res.status(409).json({ error: 'This pairing code has already been used.' });
    }
    if (Date.now() > challenge.expiresAt) {
      pairingChallenges.delete(normalizedCode);
      return res.status(410).json({ error: 'Pairing code has expired. Generate a new code.' });
    }
    if (body.token && body.token !== challenge.token) {
      return res.status(403).json({ error: 'Invalid pairing token.' });
    }

    const rawName = String(body.deviceName || body.deviceModel || '').trim();
    if (!rawName) {
      return res.status(400).json({ error: 'Device name or model is required.' });
    }

    const nowIso = new Date().toISOString();
    const rawIdentifier = String(body.deviceIdentifier || '').trim();
    const maskedId = rawIdentifier
      ? rawIdentifier.length > 8
        ? `${rawIdentifier.slice(0, 4)}…${rawIdentifier.slice(-4)}`
        : rawIdentifier
      : undefined;

    const pairedDevice = {
      id: crypto.randomUUID(),
      name: rawName.slice(0, 80),
      platform: 'android',
      kind: 'backup',
      folderId: null,
      folderIds: [],
      status: 'active',
      deviceModel: body.deviceModel ? String(body.deviceModel).trim().slice(0, 80) : rawName.slice(0, 80),
      androidVersion: body.androidVersion ? String(body.androidVersion).trim().slice(0, 32) : undefined,
      deviceIdentifier: maskedId,
      pairedAt: nowIso,
      lastSeenAt: nowIso,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    challenge.consumed = true;
    challenge.pairedDevice = pairedDevice;

    // Persist directly to user_metadata if server admin client is configured
    if (supabaseAdmin) {
      try {
        const { data: userRes } = await supabaseAdmin.auth.admin.getUserById(uid);
        const currentMeta = (userRes?.user?.user_metadata || {}) as Record<string, unknown>;
        const existingDevices = Array.isArray(currentMeta.devices)
          ? (currentMeta.devices as Array<Record<string, unknown>>)
          : [];
        await supabaseAdmin.auth.admin.updateUserById(uid, {
          user_metadata: {
            ...currentMeta,
            devices: [pairedDevice, ...existingDevices],
          },
        });
      } catch {
        // Non-fatal: Web polling also saves pairedDevice to preferences
      }
    }

    return res.json({
      paired: true,
      device: pairedDevice,
      storageBucket: STORAGE_BUCKET,
    });
  });

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(
      `Kadam Cloud server running on http://0.0.0.0:${PORT} (project: ${getProjectRef(SUPABASE_URL) || 'unconfigured'})`
    );
  });
}

startServer();
