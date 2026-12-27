import express, { type Request, type Response, type NextFunction } from 'express';
import dotenv from 'dotenv';
import path from 'path';
import { createClient } from '@supabase/supabase-js';
import { createServer as createViteServer } from 'vite';
import { validateAvatarObjectPath } from './src/lib/avatarPath.ts';
import { resolveShareLinkFromClient } from './src/lib/shareResolution.ts';
import { executeAccountDeletion } from './src/lib/accountDeletion.ts';
import {
  PersistentDevicePairingService,
  SupabasePairingBackend,
} from './src/lib/devicePairing.ts';
import { sanitizeSupabaseError } from './src/lib/errorSanitizer.ts';
import {
  createRateLimiter,
  extractClientIp,
  SupabaseRateLimitStore,
} from './src/lib/rateLimit.ts';
import {
  decryptShareTokenSecret,
  deriveShareSecretCipherKey,
  encryptShareTokenSecret,
  hashShareSecretSha256,
} from './src/lib/shareVault.ts';
import { RemoteImportWorker } from './src/lib/remoteImportWorker.ts';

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
const SHARE_SECRET_CIPHER_KEY = deriveShareSecretCipherKey(
  process.env.SHARE_TOKEN_ENCRYPTION_KEY || SUPABASE_SERVICE_ROLE_KEY
);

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
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'image/jpeg';
  }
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

function normalizeOrigin(raw: string): string {
  try {
    return new URL(raw.trim()).origin.toLowerCase();
  } catch {
    return '';
  }
}

function isAllowedApiOrigin(originHeader: string, req: Request): boolean {
  const normalized = normalizeOrigin(originHeader);
  if (!normalized) return false;

  const allowed = new Set<string>();
  for (const envUrl of [process.env.PUBLIC_APP_URL, process.env.RENDER_EXTERNAL_URL]) {
    if (envUrl) {
      const origin = normalizeOrigin(envUrl);
      if (origin) allowed.add(origin);
    }
  }

  const forwardedHost =
    typeof req.headers['x-forwarded-host'] === 'string'
      ? req.headers['x-forwarded-host'].split(',')[0].trim()
      : '';
  const host = forwardedHost || (req.get('host') || '').trim();
  if (host) {
    allowed.add(`https://${host.toLowerCase()}`);
    allowed.add(`http://${host.toLowerCase()}`);
  }

  if (allowed.has(normalized)) return true;

  if (process.env.NODE_ENV !== 'production') {
    if (
      normalized.startsWith('http://localhost:') ||
      normalized.startsWith('http://127.0.0.1:') ||
      normalized === 'http://localhost' ||
      normalized === 'http://127.0.0.1'
    ) {
      return true;
    }
  }

  return false;
}

const missingVars: string[] = [];
if (!SUPABASE_URL) missingVars.push('SUPABASE_URL');
if (!SUPABASE_ANON_KEY) missingVars.push('SUPABASE_ANON_KEY');

const isSupabaseConfigured = Boolean(SUPABASE_URL && SUPABASE_ANON_KEY);
const serviceKeyRole = SUPABASE_SERVICE_ROLE_KEY ? getJwtRole(SUPABASE_SERVICE_ROLE_KEY) : null;
const isModernSupabaseSecretKey =
  SUPABASE_SERVICE_ROLE_KEY.startsWith('sb_secret_') && SUPABASE_SERVICE_ROLE_KEY.length >= 20;
const hasValidServiceRoleKey = Boolean(
  SUPABASE_SERVICE_ROLE_KEY && (serviceKeyRole === 'service_role' || isModernSupabaseSecretKey)
);

if (!SUPABASE_SERVICE_ROLE_KEY) {
  console.warn(
    '[Kadam Cloud] SUPABASE_SERVICE_ROLE_KEY is not set. Admin operations, persistent rate limiting, and Remote Import are disabled.'
  );
} else if (!hasValidServiceRoleKey) {
  console.warn(
    `[Kadam Cloud] SUPABASE_SERVICE_ROLE_KEY has role "${serviceKeyRole || 'invalid'}" instead of "service_role" (or an sb_secret_ key). Admin operations are disabled.`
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
  if (!token || token.length > 8192) {
    return res.status(401).json({ error: 'Invalid Bearer access token.' });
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

const rateLimitStore = supabaseAdmin ? new SupabaseRateLimitStore(supabaseAdmin) : null;
const pairingService = new PersistentDevicePairingService(
  supabaseAdmin ? new SupabasePairingBackend(supabaseAdmin) : null
);

const shareRateLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  maxRequests: 60,
  keyPrefix: 'share-resolve',
  store: rateLimitStore,
});

const pairingCreateLimiter = createRateLimiter({
  windowMs: 5 * 60 * 1000,
  maxRequests: 20,
  keyPrefix: 'pairing-create',
  store: rateLimitStore,
  keyGenerator: (req) => (req as AuthedRequest).authUser?.id || extractClientIp(req),
});

const pairingStatusLimiter = createRateLimiter({
  windowMs: 5 * 60 * 1000,
  maxRequests: 120,
  keyPrefix: 'pairing-status',
  store: rateLimitStore,
  keyGenerator: (req) => (req as AuthedRequest).authUser?.id || extractClientIp(req),
});

const pairingConfirmLimiter = createRateLimiter({
  windowMs: 5 * 60 * 1000,
  maxRequests: 15,
  keyPrefix: 'pairing-confirm',
  store: rateLimitStore,
  keyGenerator: (req) => (req as AuthedRequest).authUser?.id || extractClientIp(req),
});

const avatarRateLimiter = createRateLimiter({
  windowMs: 5 * 60 * 1000,
  maxRequests: 30,
  keyPrefix: 'avatar',
  store: rateLimitStore,
  keyGenerator: (req) => (req as AuthedRequest).authUser?.id || extractClientIp(req),
});

const accountDeleteLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  maxRequests: 5,
  keyPrefix: 'account-delete',
  store: rateLimitStore,
  keyGenerator: (req) => (req as AuthedRequest).authUser?.id || extractClientIp(req),
});

const planMutationLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  maxRequests: 10,
  keyPrefix: 'plan-change',
  store: rateLimitStore,
  keyGenerator: (req) => (req as AuthedRequest).authUser?.id || extractClientIp(req),
});

const shareSecretLimiter = createRateLimiter({
  windowMs: 5 * 60 * 1000,
  maxRequests: 60,
  keyPrefix: 'share-secret',
  store: rateLimitStore,
  keyGenerator: (req) => (req as AuthedRequest).authUser?.id || extractClientIp(req),
});

const remoteImportInspectLimiter = createRateLimiter({
  windowMs: 5 * 60 * 1000,
  maxRequests: 30,
  keyPrefix: 'remote-import-inspect',
  store: rateLimitStore,
  keyGenerator: (req) => (req as AuthedRequest).authUser?.id || extractClientIp(req),
});

const remoteImportCreateLimiter = createRateLimiter({
  windowMs: 10 * 60 * 1000,
  maxRequests: 20,
  keyPrefix: 'remote-import-create',
  store: rateLimitStore,
  keyGenerator: (req) => (req as AuthedRequest).authUser?.id || extractClientIp(req),
});

const remoteImportControlLimiter = createRateLimiter({
  windowMs: 5 * 60 * 1000,
  maxRequests: 180,
  keyPrefix: 'remote-import-control',
  store: rateLimitStore,
  keyGenerator: (req) => (req as AuthedRequest).authUser?.id || extractClientIp(req),
});

const envRemoteMaxBytes = Number(process.env.REMOTE_IMPORT_MAX_BYTES || '');
const remoteImportWorker = new RemoteImportWorker({
  supabaseAdmin,
  supabaseUrl: SUPABASE_URL,
  serviceRoleKey: SUPABASE_SERVICE_ROLE_KEY,
  storageBucket: STORAGE_BUCKET,
  maxFileSizeBytes:
    Number.isFinite(envRemoteMaxBytes) && envRemoteMaxBytes > 0 ? envRemoteMaxBytes : undefined,
});

const avatarUploadJsonParser = express.json({ limit: '9mb' });
const strictSmallJsonParser = express.json({ limit: '32kb' });

async function startServer() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  // Baseline security headers on all responses (preserves preview iframe compatibility)
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    res.setHeader('X-DNS-Prefetch-Control', 'off');
    if (req.secure || req.headers['x-forwarded-proto'] === 'https') {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    next();
  });

  // Strict CORS & Origin allowlist for /api/* routes (no wildcard CORS)
  app.use('/api', (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('Vary', 'Origin');

    const originHeader = typeof req.headers.origin === 'string' ? req.headers.origin : '';
    if (originHeader) {
      if (!isAllowedApiOrigin(originHeader, req)) {
        return res.status(403).json({ error: 'Cross-origin request blocked by server policy.' });
      }
      res.setHeader('Access-Control-Allow-Origin', originHeader);
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
      res.setHeader('Access-Control-Max-Age', '600');
    }

    if (req.method === 'OPTIONS') {
      return res.status(204).end();
    }

    next();
  });

  // Apply tight 32 KB JSON limit to all API routes except /api/avatar/upload
  app.use((req, res, next) => {
    if (req.path === '/api/avatar/upload') {
      return avatarUploadJsonParser(req, res, next);
    }
    return strictSmallJsonParser(req, res, next);
  });

  // Reject malformed or oversized JSON cleanly without leaking stack traces
  app.use((err: any, _req: Request, res: Response, next: NextFunction) => {
    if (err?.type === 'entity.too.large') {
      return res.status(413).json({ error: 'Request payload exceeds allowed size limit.' });
    }
    if (err instanceof SyntaxError && 'body' in err) {
      return res.status(400).json({ error: 'Malformed JSON request body.' });
    }
    return next(err);
  });

  // Public runtime configuration (never exposes SUPABASE_SERVICE_ROLE_KEY)
  app.get('/api/public-config', (_req, res) => {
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

  // Protected server-side session verification endpoint (also syncs verified auth email to profiles via service_role)
  app.get('/api/auth/session', requireSupabaseAuth, async (req: AuthedRequest, res) => {
    if (supabaseAdmin && req.authUser?.id && req.authUser.email) {
      await supabaseAdmin
        .from('profiles')
        .update({ email: req.authUser.email, updated_at: new Date().toISOString() })
        .eq('id', req.authUser.id)
        .neq('email', req.authUser.email)
        .then(() => {}, () => {});
    }
    res.json({
      authenticated: true,
      user: req.authUser,
    });
  });

  // Protected server-side plan/quota guard: blocks unilateral client quota upgrades
  app.post(
    '/api/account/plan',
    requireSupabaseAuth,
    planMutationLimiter,
    (_req: AuthedRequest, res) => {
      return res.status(403).json({
        error: 'Storage plan and quota changes require verified server-side billing.',
      });
    }
  );

  // Protected avatar signed-URL resolver
  app.get(
    '/api/avatar-url',
    requireSupabaseAuth,
    avatarRateLimiter,
    async (req: AuthedRequest, res) => {
      const uid = req.authUser?.id;
      const validation = validateAvatarObjectPath(uid || '', req.query.path);
      if (!uid || !validation.valid) {
        return res
          .status(400)
          .json({ error: validation.valid ? 'Invalid avatar path.' : validation.reason });
      }
      const client =
        supabaseAdmin || (req.accessToken ? createUserScopedSupabase(req.accessToken) : null);
      if (!client) {
        return res.status(503).json({ error: 'Server storage signing is unavailable.' });
      }
      const { data, error } = await client.storage
        .from(STORAGE_BUCKET)
        .createSignedUrl(validation.path, 900);
      if (error || !data?.signedUrl) {
        return res.status(404).json({
          error: sanitizeSupabaseError(error, 'Unable to sign avatar URL.'),
        });
      }
      return res.json({ signedUrl: data.signedUrl });
    }
  );

  // Protected avatar upload fallback
  app.post(
    '/api/avatar/upload',
    requireSupabaseAuth,
    avatarRateLimiter,
    async (req: AuthedRequest, res) => {
      const uid = req.authUser?.id;
      const { fileName, base64 } = (req.body && typeof req.body === 'object' ? req.body : {}) as {
        fileName?: unknown;
        base64?: unknown;
      };
      if (
        !uid ||
        typeof fileName !== 'string' ||
        !fileName.trim() ||
        fileName.length > 180 ||
        typeof base64 !== 'string' ||
        !base64
      ) {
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
        return res
          .status(400)
          .json({ error: 'Only JPEG, PNG, WEBP, or GIF images are allowed.' });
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
        .createSignedUrl(storagePath, 900);

      return res.json({
        storagePath,
        signedUrl: signed?.signedUrl || null,
      });
    }
  );

  // Protected cleanup for replaced avatar files after DB update succeeds
  app.post(
    '/api/avatar/cleanup',
    requireSupabaseAuth,
    avatarRateLimiter,
    async (req: AuthedRequest, res) => {
      const uid = req.authUser?.id;
      if (!uid) {
        return res
          .status(401)
          .json({ error: 'Authenticated user session is required.', removed: false });
      }

      const body = (req.body && typeof req.body === 'object' ? req.body : {}) as {
        oldPath?: unknown;
        userId?: unknown;
      };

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

      const client =
        supabaseAdmin || (req.accessToken ? createUserScopedSupabase(req.accessToken) : null);
      if (!client) {
        return res
          .status(503)
          .json({ error: 'Server storage cleanup is unavailable.', removed: false });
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

      const rawCurrentAvatar =
        typeof prof?.avatar_path === 'string'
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
    }
  );

  // Public Share Link Resolution (hashed token lookup + short-lived URLs + persistent rate limit)
  app.get('/api/share/:token', shareRateLimiter, async (req, res) => {
    const token = String(req.params.token || '').trim();
    if (!token || token.length > 256 || /[\s\0]/.test(token)) {
      return res.status(400).json({ error: 'Missing or invalid share token' });
    }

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
      incrementViewCount: Boolean(supabaseAdmin),
    });

    if (!outcome.ok) {
      return res.status(outcome.status).json({ error: outcome.error });
    }

    return res.json(outcome.payload);
  });

  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  // Store owner's share link secret encrypted at rest (AES-256-GCM) so owners never lose active URLs after reload
  app.post(
    '/api/share-links/:id/secret',
    requireSupabaseAuth,
    shareSecretLimiter,
    async (req: AuthedRequest, res) => {
      const uid = req.authUser?.id || '';
      const linkId = String(req.params.id || '').trim();
      const rawToken =
        req.body && typeof req.body === 'object' ? (req.body as { token?: unknown }).token : undefined;
      const token = typeof rawToken === 'string' ? rawToken.trim() : '';

      if (!UUID_RE.test(linkId)) {
        return res.status(400).json({ error: 'Invalid share link identifier.' });
      }
      if (!token || token.length > 256 || /[\s\0]/.test(token)) {
        return res.status(400).json({ error: 'Invalid share link token.' });
      }
      if (!supabaseAdmin || !SHARE_SECRET_CIPHER_KEY) {
        return res.status(503).json({
          error: 'Encrypted share link vault is unavailable on the server.',
        });
      }

      const { data: linkRow, error: linkErr } = await supabaseAdmin
        .from('shared_links')
        .select('id, user_id, token_hash')
        .eq('id', linkId)
        .eq('user_id', uid)
        .maybeSingle();

      if (linkErr) {
        return res.status(500).json({
          error: sanitizeSupabaseError(linkErr, 'Unable to verify share link ownership.'),
        });
      }
      if (!linkRow || String(linkRow.user_id || '') !== uid) {
        return res.status(404).json({ error: 'Share link not found.' });
      }
      if (
        typeof linkRow.token_hash !== 'string' ||
        linkRow.token_hash !== hashShareSecretSha256(token)
      ) {
        return res.status(403).json({ error: 'Share token does not match stored hash.' });
      }

      const ciphertext = encryptShareTokenSecret(token, SHARE_SECRET_CIPHER_KEY);
      const { error: upsertErr } = await supabaseAdmin
        .from('shared_link_secrets')
        .upsert(
          {
            link_id: linkId,
            user_id: uid,
            token_ciphertext: ciphertext,
            updated_at: new Date().toISOString(),
          },
          { onConflict: 'link_id' }
        );

      if (upsertErr) {
        return res.status(500).json({
          error: sanitizeSupabaseError(upsertErr, 'Unable to store encrypted share secret.'),
        });
      }

      return res.json({ saved: true });
    }
  );

  // Recover owner's active share link token without rotating or invalidating distributed URLs
  app.get(
    '/api/share-links/:id/token',
    requireSupabaseAuth,
    shareSecretLimiter,
    async (req: AuthedRequest, res) => {
      const uid = req.authUser?.id || '';
      const linkId = String(req.params.id || '').trim();
      if (!UUID_RE.test(linkId)) {
        return res.status(400).json({ error: 'Invalid share link identifier.', recoverable: false });
      }
      if (!supabaseAdmin || !SHARE_SECRET_CIPHER_KEY) {
        return res.status(503).json({
          error: 'Encrypted share link vault is unavailable on the server.',
          recoverable: false,
        });
      }

      const { data: linkRow, error: linkErr } = await supabaseAdmin
        .from('shared_links')
        .select('*')
        .eq('id', linkId)
        .eq('user_id', uid)
        .maybeSingle();

      if (linkErr) {
        return res.status(500).json({
          error: sanitizeSupabaseError(linkErr, 'Unable to load share link.'),
          recoverable: false,
        });
      }
      if (!linkRow || String(linkRow.user_id || '') !== uid) {
        return res.status(404).json({ error: 'Share link not found.', recoverable: false });
      }

      const expectedHash =
        typeof linkRow.token_hash === 'string' && linkRow.token_hash.trim()
          ? linkRow.token_hash.trim()
          : '';

      const { data: vaultRow } = await supabaseAdmin
        .from('shared_link_secrets')
        .select('token_ciphertext, user_id')
        .eq('link_id', linkId)
        .eq('user_id', uid)
        .maybeSingle();

      if (vaultRow && typeof vaultRow.token_ciphertext === 'string') {
        const decrypted = decryptShareTokenSecret(
          vaultRow.token_ciphertext,
          SHARE_SECRET_CIPHER_KEY
        );
        if (decrypted && (!expectedHash || hashShareSecretSha256(decrypted) === expectedHash)) {
          return res.json({ token: decrypted, recoverable: true });
        }
      }

      const legacyCandidates = [linkRow.token, linkRow.share_token]
        .map((v) => (typeof v === 'string' ? v.trim() : ''))
        .filter(Boolean);
      const legacyToken =
        legacyCandidates.find(
          (candidate) => !expectedHash || hashShareSecretSha256(candidate) === expectedHash
        ) || '';
      if (legacyToken) {
        try {
          const ciphertext = encryptShareTokenSecret(legacyToken, SHARE_SECRET_CIPHER_KEY);
          await supabaseAdmin.from('shared_link_secrets').upsert(
            {
              link_id: linkId,
              user_id: uid,
              token_ciphertext: ciphertext,
              updated_at: new Date().toISOString(),
            },
            { onConflict: 'link_id' }
          );
        } catch {
          // Best-effort sealing into vault
        }
        return res.json({ token: legacyToken, recoverable: true });
      }

      return res.status(404).json({
        recoverable: false,
        error: 'Share link token is not recoverable from the vault.',
      });
    }
  );

  // Authenticated permanent account deletion (enforces recent auth iat + live password re-auth + confirmation)
  app.delete(
    '/api/account',
    requireSupabaseAuth,
    accountDeleteLimiter,
    async (req: AuthedRequest, res) => {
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
    }
  );

  // Persistent, single-use Android device pairing challenge (stores token_hash only; fails closed)
  app.post(
    '/api/devices/pairing/create',
    requireSupabaseAuth,
    pairingCreateLimiter,
    async (req: AuthedRequest, res) => {
      const uid = req.authUser?.id || '';
      const created = await pairingService.createChallenge(uid);
      if (!created.ok) {
        return res.status(created.status).json({ error: created.error });
      }

      const host = req.get('host') || '';
      const proto = (req.headers['x-forwarded-proto'] as string) || req.protocol || 'https';
      const origin = host ? `${proto}://${host}` : '';
      const qrPayload = JSON.stringify({
        type: 'kadam-cloud-pair-v1',
        code: created.code,
        token: created.token,
        expiresAt: created.expiresAt,
        endpoint: origin
          ? `${origin}/api/devices/pairing/confirm`
          : '/api/devices/pairing/confirm',
        supabaseUrl: SUPABASE_URL,
        projectRef: getProjectRef(SUPABASE_URL),
      });

      return res.json({
        code: created.code,
        expiresAt: created.expiresAt,
        ttlSeconds: created.ttlSeconds,
        status: 'pending',
        qrPayload,
      });
    }
  );

  // Poll pairing status (owner-only, persistent)
  app.get(
    '/api/devices/pairing/status/:code',
    requireSupabaseAuth,
    pairingStatusLimiter,
    async (req: AuthedRequest, res) => {
      const uid = req.authUser?.id || '';
      const statusRes = await pairingService.getChallengeStatus(uid, String(req.params.code || ''));
      if (!statusRes.ok) {
        return res.status(statusRes.status).json({
          status: statusRes.status === 404 ? 'expired' : undefined,
          error: statusRes.error,
        });
      }
      return res.json({
        code: statusRes.code,
        status: statusRes.status,
        expiresAt: statusRes.expiresAt,
        pairedDevice: statusRes.pairedDevice,
      });
    }
  );

  // Confirm pairing from Android app (atomic single-use DB lock + mandatory token_hash + fail-closed)
  app.post(
    '/api/devices/pairing/confirm',
    requireSupabaseAuth,
    pairingConfirmLimiter,
    async (req: AuthedRequest, res) => {
      const uid = req.authUser?.id || '';
      const body = (req.body && typeof req.body === 'object' ? req.body : {}) as {
        code?: unknown;
        token?: unknown;
        deviceName?: unknown;
        deviceModel?: unknown;
        androidVersion?: unknown;
        deviceIdentifier?: unknown;
      };

      const outcome = await pairingService.confirmChallenge(uid, body);
      if (!outcome.ok) {
        return res.status(outcome.status).json({ error: outcome.error });
      }

      return res.json({
        paired: true,
        device: outcome.device,
        storageBucket: STORAGE_BUCKET,
      });
    }
  );

  // Search public-domain / openly licensed video catalog (Internet Archive).
  app.post(
    '/api/remote-import/search-title',
    requireSupabaseAuth,
    remoteImportInspectLimiter,
    async (req: AuthedRequest, res) => {
      const raw = (req.body && typeof req.body === 'object' ? (req.body as { query?: unknown }).query : '');
      const query = typeof raw === 'string' ? raw.trim().slice(0, 120) : '';
      if (query.length < 2) return res.status(400).json({ error: 'Enter at least 2 characters.' });
      try {
        const endpoint = new URL('https://archive.org/advancedsearch.php');
        endpoint.searchParams.set('q', `title:(${query.replace(/[+\-!(){}\[\]^"~*?:\\/]/g, ' ')} ) AND mediatype:movies`);
        endpoint.searchParams.set('fl[]', 'identifier');
        endpoint.searchParams.append('fl[]', 'title');
        endpoint.searchParams.set('rows', '20');
        endpoint.searchParams.set('page', '1');
        endpoint.searchParams.set('output', 'json');
        const response = await fetch(endpoint, { headers: { 'User-Agent': 'KadamCloud/1.0 public-media-search' }, signal: AbortSignal.timeout(12000) });
        if (!response.ok) return res.status(502).json({ error: 'Public video catalog is temporarily unavailable.' });
        const payload = await response.json() as { response?: { docs?: Array<{ identifier?: string; title?: string }> } };
        const docs = payload.response?.docs || [];
        const results = await Promise.all(docs.slice(0, 20).map(async (doc) => {
          const identifier = String(doc.identifier || '');
          if (!/^[a-zA-Z0-9._-]{1,160}$/.test(identifier)) return null;
          try {
            const metaRes = await fetch(`https://archive.org/metadata/${encodeURIComponent(identifier)}`, { signal: AbortSignal.timeout(9000) });
            if (!metaRes.ok) return null;
            const meta = await metaRes.json() as { files?: Array<{ name?: string; format?: string; size?: string }> };
            const files = (meta.files || []).filter((f) => {
              const name = String(f.name || '');
              return /\.(mp4|webm|ogv)$/i.test(name) && !/sample|thumb|preview/i.test(name);
            }).slice(0, 5);
            return files.map((file) => {
              const name = String(file.name || '');
              const size = Number(file.size);
              return {
                title: String(doc.title || identifier),
                identifier,
                fileName: name.split('/').pop() || name,
                mimeType: /\.webm$/i.test(name) ? 'video/webm' : /\.ogv$/i.test(name) ? 'video/ogg' : 'video/mp4',
                sizeBytes: Number.isFinite(size) && size > 0 ? size : null,
                url: `https://archive.org/download/${encodeURIComponent(identifier)}/${name.split('/').map(encodeURIComponent).join('/')}`,
                source: 'Internet Archive',
              };
            });
          } catch { return null; }
        }));
        return res.json({ results: results.flat().filter(Boolean).slice(0, 40) });
      } catch {
        return res.status(502).json({ error: 'Unable to search the public video catalog right now.' });
      }
    }
  );

  // Remote Import (Server-to-Cloud Download) — SSRF-protected, authenticated, rate-limited
  app.post(
    '/api/remote-import/inspect',
    requireSupabaseAuth,
    remoteImportInspectLimiter,
    async (req: AuthedRequest, res) => {
      try {
        const body = (req.body && typeof req.body === 'object' ? req.body : {}) as {
          url?: unknown;
        };
        const result = await remoteImportWorker.inspectUrl(body.url);
        if (!result.ok) {
          return res.status(result.status).json({ valid: false, error: result.error });
        }
        return res.json({
          valid: true,
          finalUrl: result.data.finalUrl,
          fileName: result.data.fileName,
          mimeType: result.data.mimeType,
          sizeBytes: result.data.sizeBytes,
          supportsRange: result.data.supportsRange,
        });
      } catch (err) {
        return res.status(500).json({
          valid: false,
          error: sanitizeSupabaseError(err, 'Unable to inspect download URL.'),
        });
      }
    }
  );

  app.post(
    '/api/remote-import/resolve-page',
    requireSupabaseAuth,
    remoteImportInspectLimiter,
    async (req: AuthedRequest, res) => {
      try {
        const body = (req.body && typeof req.body === 'object' ? req.body : {}) as { url?: unknown };
        const result = await remoteImportWorker.resolvePublicVideoPage(body.url);
        if (!result.ok) return res.status(result.status).json({ error: result.error });
        return res.json({ candidates: result.data });
      } catch (err) {
        return res.status(500).json({ error: sanitizeSupabaseError(err, 'Unable to inspect public webpage.') });
      }
    }
  );

  app.post(
    '/api/remote-import/jobs',
    requireSupabaseAuth,
    remoteImportCreateLimiter,
    async (req: AuthedRequest, res) => {
      try {
        const uid = req.authUser?.id || '';
        const body = (req.body && typeof req.body === 'object' ? req.body : {}) as {
          url?: unknown;
          folderId?: unknown;
          fileName?: unknown;
        };
        const result = await remoteImportWorker.createJob({
          userId: uid,
          sourceUrl: body.url,
          folderId: body.folderId,
          fileName: body.fileName,
        });
        if (!result.ok) {
          return res.status(result.status).json({ error: result.error });
        }
        return res.status(201).json({ job: result.job });
      } catch (err) {
        return res.status(500).json({
          error: sanitizeSupabaseError(err, 'Unable to start remote import.'),
        });
      }
    }
  );

  app.get(
    '/api/remote-import/jobs',
    requireSupabaseAuth,
    remoteImportControlLimiter,
    async (req: AuthedRequest, res) => {
      try {
        const uid = req.authUser?.id || '';
        const result = await remoteImportWorker.listJobs(uid);
        if (!result.ok) {
          return res.status(result.status).json({ error: result.error });
        }
        return res.json({ jobs: result.jobs });
      } catch (err) {
        return res.status(500).json({
          error: sanitizeSupabaseError(err, 'Unable to list remote import jobs.'),
        });
      }
    }
  );

  app.delete(
    '/api/remote-import/jobs/:id',
    requireSupabaseAuth,
    remoteImportControlLimiter,
    async (req: AuthedRequest, res) => {
      try {
        const uid = req.authUser?.id || '';
        const result = await remoteImportWorker.deleteFailedJob(uid, String(req.params.id || '').trim());
        if (!result.ok) return res.status(result.status).json({ error: result.error });
        return res.json({ success: true });
      } catch (err) {
        return res.status(500).json({ error: sanitizeSupabaseError(err, 'Unable to remove import.') });
      }
    }
  );

  app.get(
    '/api/remote-import/jobs/:id',
    requireSupabaseAuth,
    remoteImportControlLimiter,
    async (req: AuthedRequest, res) => {
      try {
        const uid = req.authUser?.id || '';
        const result = await remoteImportWorker.getJob(uid, String(req.params.id || '').trim());
        if (!result.ok) {
          return res.status(result.status).json({ error: result.error });
        }
        return res.json({ job: result.job });
      } catch (err) {
        return res.status(500).json({
          error: sanitizeSupabaseError(err, 'Unable to fetch remote import job.'),
        });
      }
    }
  );

  app.post(
    '/api/remote-import/jobs/:id/pause',
    requireSupabaseAuth,
    remoteImportControlLimiter,
    async (req: AuthedRequest, res) => {
      try {
        const uid = req.authUser?.id || '';
        const result = await remoteImportWorker.pauseJob(uid, String(req.params.id || '').trim());
        if (!result.ok) {
          return res.status(result.status).json({ error: result.error });
        }
        return res.json({ job: result.job });
      } catch (err) {
        return res.status(500).json({
          error: sanitizeSupabaseError(err, 'Unable to pause import job.'),
        });
      }
    }
  );

  app.post(
    '/api/remote-import/jobs/:id/resume',
    requireSupabaseAuth,
    remoteImportControlLimiter,
    async (req: AuthedRequest, res) => {
      try {
        const uid = req.authUser?.id || '';
        const result = await remoteImportWorker.resumeJob(uid, String(req.params.id || '').trim());
        if (!result.ok) {
          return res.status(result.status).json({ error: result.error });
        }
        return res.json({ job: result.job });
      } catch (err) {
        return res.status(500).json({
          error: sanitizeSupabaseError(err, 'Unable to resume import job.'),
        });
      }
    }
  );

  app.post(
    '/api/remote-import/jobs/:id/cancel',
    requireSupabaseAuth,
    remoteImportControlLimiter,
    async (req: AuthedRequest, res) => {
      try {
        const uid = req.authUser?.id || '';
        const result = await remoteImportWorker.cancelJob(uid, String(req.params.id || '').trim());
        if (!result.ok) {
          return res.status(result.status).json({ error: result.error });
        }
        return res.json({ job: result.job });
      } catch (err) {
        return res.status(500).json({
          error: sanitizeSupabaseError(err, 'Unable to cancel import job.'),
        });
      }
    }
  );

  app.post(
    '/api/remote-import/jobs/:id/retry',
    requireSupabaseAuth,
    remoteImportControlLimiter,
    async (req: AuthedRequest, res) => {
      try {
        const uid = req.authUser?.id || '';
        const result = await remoteImportWorker.retryJob(uid, String(req.params.id || '').trim());
        if (!result.ok) {
          return res.status(result.status).json({ error: result.error });
        }
        return res.json({ job: result.job });
      } catch (err) {
        return res.status(500).json({
          error: sanitizeSupabaseError(err, 'Unable to retry import job.'),
        });
      }
    }
  );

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

  await remoteImportWorker.recoverInterruptedJobs();

  app.listen(PORT, '0.0.0.0', () => {
    console.log(
      `Kadam Cloud server running on http://0.0.0.0:${PORT} (project: ${getProjectRef(SUPABASE_URL) || 'unconfigured'})`
    );
  });
}

startServer();
