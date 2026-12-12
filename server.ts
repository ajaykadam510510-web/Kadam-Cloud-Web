import express, { type Request, type Response, type NextFunction } from 'express';
import dotenv from 'dotenv';
import path from 'path';
import { createClient } from '@supabase/supabase-js';
import { createServer as createViteServer } from 'vite';
import { validateAvatarObjectPath } from './src/lib/avatarPath.ts';
import { resolveShareLinkFromClient } from './src/lib/shareResolution.ts';
import { executeAccountDeletion } from './src/lib/accountDeletion.ts';
import { DevicePairingStore, PAIRING_TTL_MS } from './src/lib/devicePairing.ts';
import { isMissingTableOrColumnError, sanitizeSupabaseError } from './src/lib/errorSanitizer.ts';
import { createRateLimiter, extractClientIp } from './src/lib/rateLimit.ts';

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

function decodeJwtIssuedAt(token: string): number | null {
  try {
    if (!token.includes('.')) return null;
    const payload = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
    return typeof payload.iat === 'number' ? payload.iat : null;
  } catch {
    return null;
  }
}

function detectImageSignature(buffer: Buffer): string | null {
  if (buffer.length < 12) return null;
  // JPEG
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'image/jpeg';
  }
  // PNG
  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return 'image/png';
  }
  // GIF87a / GIF89a
  if (
    buffer[0] === 0x47 &&
    buffer[1] === 0x49 &&
    buffer[2] === 0x46 &&
    buffer[3] === 0x38 &&
    (buffer[4] === 0x37 || buffer[4] === 0x39) &&
    buffer[5] === 0x61
  ) {
    return 'image/gif';
  }
  // RIFF....WEBP
  if (
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }
  return null;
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
      return res.status(401).json({
        error: sanitizeSupabaseError(error, 'Invalid or expired Supabase session.'),
      });
    }
    req.authUser = {
      id: data.user.id,
      email: data.user.email || '',
    };
    req.accessToken = token;
    next();
  } catch (err) {
    return res.status(401).json({
      error: sanitizeSupabaseError(err, 'Unable to verify session token.'),
    });
  }
}

const pairingStore = new DevicePairingStore();

const shareRateLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  maxRequests: 60,
  keyPrefix: 'share-resolve',
});

const pairingCreateLimiter = createRateLimiter({
  windowMs: 5 * 60 * 1000,
  maxRequests: 20,
  keyPrefix: 'pairing-create',
  keyGenerator: (req) => (req as AuthedRequest).authUser?.id || extractClientIp(req),
});

const pairingStatusLimiter = createRateLimiter({
  windowMs: 5 * 60 * 1000,
  maxRequests: 120,
  keyPrefix: 'pairing-status',
  keyGenerator: (req) => (req as AuthedRequest).authUser?.id || extractClientIp(req),
});

const pairingConfirmLimiter = createRateLimiter({
  windowMs: 5 * 60 * 1000,
  maxRequests: 15,
  keyPrefix: 'pairing-confirm',
  keyGenerator: (req) => (req as AuthedRequest).authUser?.id || extractClientIp(req),
});

const avatarRateLimiter = createRateLimiter({
  windowMs: 5 * 60 * 1000,
  maxRequests: 30,
  keyPrefix: 'avatar',
  keyGenerator: (req) => (req as AuthedRequest).authUser?.id || extractClientIp(req),
});

const accountDeleteLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  maxRequests: 5,
  keyPrefix: 'account-delete',
  keyGenerator: (req) => (req as AuthedRequest).authUser?.id || extractClientIp(req),
});

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);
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
  app.get('/api/avatar-url', requireSupabaseAuth, avatarRateLimiter, async (req: AuthedRequest, res) => {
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
      return res.status(404).json({
        error: sanitizeSupabaseError(error, 'Unable to sign avatar URL.'),
      });
    }
    return res.json({ signedUrl: data.signedUrl });
  });

  // Protected avatar upload fallback when client Storage RLS blocks direct browser uploads
  app.post('/api/avatar/upload', requireSupabaseAuth, avatarRateLimiter, async (req: AuthedRequest, res) => {
    const uid = req.authUser?.id;
    const { fileName, base64 } = (req.body || {}) as {
      fileName?: string;
      mimeType?: string;
      base64?: string;
    };
    if (!uid || typeof fileName !== 'string' || typeof base64 !== 'string' || !base64) {
      return res.status(400).json({ error: 'Invalid avatar payload.' });
    }
    if (!supabaseAdmin) {
      return res.status(503).json({ error: 'Server avatar upload is unavailable.' });
    }

    const buffer = Buffer.from(base64, 'base64');
    if (buffer.length === 0 || buffer.length > 6 * 1024 * 1024) {
      return res.status(400).json({ error: 'Avatar image must be under 6 MB.' });
    }

    const detectedMime = detectImageSignature(buffer);
    if (!detectedMime) {
      return res.status(400).json({ error: 'Only JPEG, PNG, WEBP, or GIF images are allowed.' });
    }

    const safeName =
      fileName.replace(/[^\w.\-]/g, '_').replace(/\.\.+/g, '_') || 'avatar.png';
    const storagePath = `${uid}/avatars/${Date.now()}-${safeName}`;
    const { error: uploadErr } = await supabaseAdmin.storage
      .from(STORAGE_BUCKET)
      .upload(storagePath, buffer, { contentType: detectedMime, upsert: false });
    if (uploadErr) {
      return res.status(500).json({
        error: sanitizeSupabaseError(uploadErr, 'Unable to upload avatar image.'),
      });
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
  app.post('/api/avatar/cleanup', requireSupabaseAuth, avatarRateLimiter, async (req: AuthedRequest, res) => {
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
      return res.status(500).json({
        error: sanitizeSupabaseError(profErr, 'Unable to inspect profile avatar.'),
        removed: false,
      });
    }

    const rawCurrentAvatar = typeof prof?.avatar_path === 'string'
      ? prof.avatar_path
          .trim()
          .replace(/^\/+/, '')
          .replace(new RegExp(`^${STORAGE_BUCKET}/`), '')
      : '';
    const currentValidation = rawCurrentAvatar
      ? validateAvatarObjectPath(uid, rawCurrentAvatar)
      : null;
    const currentAvatarPath = currentValidation?.valid ? currentValidation.path : null;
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
      return res.status(500).json({
        error: sanitizeSupabaseError(filesErr, 'Unable to verify file references.'),
        removed: false,
      });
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
      return res.status(500).json({
        error: sanitizeSupabaseError(removeErr, 'Unable to remove replaced avatar.'),
        removed: false,
      });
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
  app.get('/api/share/:token', shareRateLimiter, async (req, res) => {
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

    const outcome = await resolveShareLinkFromClient({
      client,
      token,
      storageBucket: STORAGE_BUCKET,
      hasAdminClient: Boolean(supabaseAdmin),
      hasUserClient: Boolean(userClient),
      incrementViewCount: true,
    });

    if (!outcome.ok) {
      return res.status(outcome.status).json({ error: outcome.error });
    }

    return res.json(outcome.payload);
  });

  // Authenticated permanent account deletion (requires recent password re-auth + explicit confirmation)
  app.delete('/api/account', requireSupabaseAuth, accountDeleteLimiter, async (req: AuthedRequest, res) => {
    const uid = req.authUser?.id || '';
    const email = req.authUser?.email || '';
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as {
      userId?: unknown;
      confirmation?: unknown;
      password?: unknown;
    };

    const result = await executeAccountDeletion({
      uid,
      email,
      bodyUserId: body.userId,
      confirmation: body.confirmation,
      password: body.password,
      tokenIssuedAtSec: decodeJwtIssuedAt(req.accessToken || ''),
      recentAuthMaxAgeSeconds: 900,
      storageBucket: STORAGE_BUCKET,
      adminClient: supabaseAdmin,
      verifyPassword: async (verifyEmail, verifyPassword) => {
        if (!isSupabaseConfigured) {
          return { ok: false, error: 'Authentication service is unavailable.' };
        }
        const ephemeral = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
          auth: { autoRefreshToken: false, persistSession: false },
        });
        const { data, error } = await ephemeral.auth.signInWithPassword({
          email: verifyEmail,
          password: verifyPassword,
        });
        if (error || !data.user) {
          return {
            ok: false,
            error: sanitizeSupabaseError(error, 'Invalid password.'),
          };
        }
        return { ok: true, userId: data.user.id };
      },
    });

    if (!result.ok) {
      return res.status(result.status).json({
        deleted: false,
        error: result.error,
      });
    }

    return res.json({
      deleted: true,
      removedStorageObjects: result.removedStorageObjects,
    });
  });

  // Temporary, single-use Android device pairing challenge (strictly owned by authenticated user)
  app.post('/api/devices/pairing/create', requireSupabaseAuth, pairingCreateLimiter, (req: AuthedRequest, res) => {
    const uid = req.authUser?.id;
    if (!uid) return res.status(401).json({ error: 'Authenticated user session is required.' });

    const challenge = pairingStore.createChallenge(uid);

    const host = req.get('host') || '';
    const proto = (req.headers['x-forwarded-proto'] as string) || req.protocol || 'https';
    const origin = host ? `${proto}://${host}` : '';
    const qrPayload = JSON.stringify({
      type: 'kadam-cloud-pair-v1',
      code: challenge.code,
      token: challenge.token,
      expiresAt: new Date(challenge.expiresAt).toISOString(),
      endpoint: origin ? `${origin}/api/devices/pairing/confirm` : '/api/devices/pairing/confirm',
      supabaseUrl: SUPABASE_URL,
      projectRef: getProjectRef(SUPABASE_URL),
    });

    return res.json({
      code: challenge.code,
      expiresAt: new Date(challenge.expiresAt).toISOString(),
      ttlSeconds: Math.floor(PAIRING_TTL_MS / 1000),
      status: 'pending',
      qrPayload,
    });
  });

  // Poll pairing status (owner-only)
  app.get('/api/devices/pairing/status/:code', requireSupabaseAuth, pairingStatusLimiter, (req: AuthedRequest, res) => {
    const uid = req.authUser?.id;
    if (!uid) return res.status(401).json({ error: 'Authenticated user session is required.' });

    const challenge = pairingStore.getChallenge(String(req.params.code || ''));
    if (!challenge) {
      return res.status(404).json({ status: 'expired', error: 'Pairing code not found or expired.' });
    }
    if (challenge.userId !== uid) {
      return res.status(403).json({ error: 'Access denied for this pairing code.' });
    }
    if (!challenge.consumed && Date.now() > challenge.expiresAt) {
      pairingStore.pruneExpired();
      return res.json({ status: 'expired', expiresAt: new Date(challenge.expiresAt).toISOString() });
    }

    return res.json({
      code: challenge.code,
      status: challenge.consumed ? 'paired' : 'pending',
      expiresAt: new Date(challenge.expiresAt).toISOString(),
      pairedDevice: challenge.pairedDevice,
    });
  });

  // Confirm pairing from Android app (authenticated user + mandatory token + single-use + expiry + ownership check)
  app.post('/api/devices/pairing/confirm', requireSupabaseAuth, pairingConfirmLimiter, async (req: AuthedRequest, res) => {
    const uid = req.authUser?.id;
    if (!uid) return res.status(401).json({ error: 'Authenticated user session is required.' });

    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as {
      code?: unknown;
      token?: unknown;
      deviceName?: unknown;
      deviceModel?: unknown;
      androidVersion?: unknown;
      deviceIdentifier?: unknown;
    };

    const outcome = pairingStore.confirmChallenge(uid, body);
    if (!outcome.ok) {
      return res.status(outcome.status).json({ error: outcome.error });
    }
    const pairedDevice = outcome.device;

    // Persist directly to RLS-protected user_devices table if admin client is configured (pre-migration metadata fallback)
    if (supabaseAdmin) {
      try {
        const { error: deviceInsertErr } = await supabaseAdmin.from('user_devices').insert({
          id: pairedDevice.id,
          user_id: uid,
          folder_id: null,
          name: pairedDevice.name,
          platform: pairedDevice.platform,
          kind: pairedDevice.kind,
          status: pairedDevice.status,
          folder_ids: [],
          device_model: pairedDevice.deviceModel ?? null,
          android_version: pairedDevice.androidVersion ?? null,
          device_identifier: pairedDevice.deviceIdentifier ?? null,
          paired_at: pairedDevice.pairedAt,
          last_seen_at: pairedDevice.lastSeenAt,
          created_at: pairedDevice.createdAt,
          updated_at: pairedDevice.updatedAt,
        });

        if (deviceInsertErr && isMissingTableOrColumnError(deviceInsertErr.message || '')) {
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
        }
      } catch {
        // Non-fatal: Web polling also persists pairedDevice via updatePreferences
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
