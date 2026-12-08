import express, { type Request, type Response, type NextFunction } from 'express';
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

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '10mb' }));

  // Public runtime configuration (never exposes SUPABASE_SERVICE_ROLE_KEY)
  app.get('/api/public-config', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      configured: isSupabaseConfigured,
      supabaseUrl: SUPABASE_URL,
      supabaseAnonKey: SUPABASE_ANON_KEY,
      storageBucket: STORAGE_BUCKET,
      projectRef: getProjectRef(SUPABASE_URL),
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

  // Public Share Link Resolution via server-side Supabase Admin client
  app.get('/api/share/:token', async (req, res) => {
    const token = String(req.params.token || '').trim();
    if (!token) return res.status(400).json({ error: 'Missing share token' });

    if (!isSupabaseConfigured || !supabaseAdmin) {
      return res.status(503).json({
        error:
          'Public share links require SUPABASE_URL and a valid service_role SUPABASE_SERVICE_ROLE_KEY on the server.',
      });
    }

    const { data: link, error } = await supabaseAdmin
      .from('shared_links')
      .select('*')
      .eq('token', token)
      .single();

    if (error || !link || !link.is_public) {
      return res.status(404).json({ error: 'Shared item not found or link is private' });
    }
    if (link.expires_at && new Date(link.expires_at).getTime() < Date.now()) {
      return res.status(410).json({ error: 'This shared link has expired' });
    }

    await supabaseAdmin
      .from('shared_links')
      .update({ view_count: (link.view_count || 0) + 1 })
      .eq('id', link.id);

    const isFolderChainTrashed = async (startFolderId: string | null | undefined) => {
      let cursor = startFolderId || null;
      const visited = new Set<string>();
      while (cursor && visited.size < 20) {
        if (visited.has(cursor)) break;
        visited.add(cursor);
        const { data: parentFolder } = await supabaseAdmin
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
      const { data: file } = await supabaseAdmin
        .from('files')
        .select('*')
        .eq('id', link.file_id)
        .single();
      if (!file || detectRowTrashMetadata(file).isTrashed) {
        return res.status(404).json({ error: 'Shared file no longer exists' });
      }
      if (file.folder_id && (await isFolderChainTrashed(file.folder_id))) {
        return res.status(404).json({ error: 'Shared file no longer exists' });
      }

      const cleanStoragePath = normalizeStoragePath(file.storage_path || '', STORAGE_BUCKET);
      const { data: signed } = await supabaseAdmin.storage
        .from(STORAGE_BUCKET)
        .createSignedUrl(cleanStoragePath, 3600);

      return res.json({
        kind: 'file',
        name: extractOriginalFileName(file.name, file.original_name),
        mimeType: file.mime_type,
        sizeBytes: file.size_bytes,
        category: file.category,
        createdAt: file.created_at,
        downloadUrl: signed?.signedUrl || null,
      });
    }

    if (link.folder_id) {
      const { data: folder } = await supabaseAdmin
        .from('folders')
        .select('*')
        .eq('id', link.folder_id)
        .single();
      if (!folder || detectRowTrashMetadata(folder).isTrashed) {
        return res.status(404).json({ error: 'Shared folder no longer exists' });
      }
      if (folder.parent_id && (await isFolderChainTrashed(folder.parent_id))) {
        return res.status(404).json({ error: 'Shared folder no longer exists' });
      }

      const { data: files } = await supabaseAdmin
        .from('files')
        .select('*')
        .eq('folder_id', folder.id);

      const activeFolderFiles = (files || [])
        .filter((f) => !detectRowTrashMetadata(f).isTrashed)
        .map((f) => ({
          id: f.id,
          name: extractOriginalFileName(f.name, f.original_name),
          mime_type: f.mime_type,
          size_bytes: f.size_bytes,
          category: f.category,
          created_at: f.created_at,
        }));

      return res.json({
        kind: 'folder',
        name: extractOriginalFileName(folder.name, folder.original_name),
        createdAt: folder.created_at,
        files: activeFolderFiles,
      });
    }

    return res.status(404).json({ error: 'Shared item not found' });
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
