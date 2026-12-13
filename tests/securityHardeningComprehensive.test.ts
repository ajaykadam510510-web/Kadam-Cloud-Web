import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { executeAccountDeletion, type AccountDeletionAdminClient } from '../src/lib/accountDeletion.ts';
import { validateAvatarObjectPath } from '../src/lib/avatarPath.ts';
import {
  PersistentDevicePairingService,
  hashPairingToken,
  type AtomicConfirmOutcome,
  type PairingPersistenceBackend,
  type PersistedPairingChallenge,
} from '../src/lib/devicePairing.ts';
import { createRateLimiter, type RateLimitStore } from '../src/lib/rateLimit.ts';
import {
  SHARE_SIGNED_URL_TTL_SECONDS,
  isOwnedStoragePath,
  resolveShareLinkFromClient,
  type ShareSupabaseLikeClient,
} from '../src/lib/shareResolution.ts';
import { hashShareToken } from '../src/lib/shareToken.ts';

const USER_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const USER_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const BUCKET = 'kadam-cloud-files';

const schemaSql = fs.readFileSync(path.resolve('supabase/schema.sql'), 'utf8');
const migration02Sql = fs.readFileSync(
  path.resolve('supabase/migrations/20261212_02_comprehensive_security_hardening.sql'),
  'utf8'
);
const cloudClientSource = fs.readFileSync(path.resolve('src/lib/cloudClient.ts'), 'utf8');
const serverSource = fs.readFileSync(path.resolve('server.ts'), 'utf8');

function createHashedShareClient(
  seed: {
    shared_links: Array<Record<string, unknown>>;
    files: Array<Record<string, unknown>>;
    folders: Array<Record<string, unknown>>;
  },
  options?: { enforceFilters?: boolean }
) {
  const enforceFilters = options?.enforceFilters ?? true;
  const signedCalls: Array<{ path: string; expiresIn: number }> = [];
  const rpcCalls: Array<{ fn: string; args?: Record<string, unknown> }> = [];

  const client: ShareSupabaseLikeClient = {
    from(table: 'shared_links' | 'files' | 'folders') {
      const filters: Array<{ col: string; val: unknown }> = [];
      const apply = (rows: Array<Record<string, unknown>>) =>
        rows.filter((row) =>
          filters.every((f) => {
            if (!enforceFilters && table !== 'shared_links' && f.col === 'user_id') return true;
            return row[f.col] === f.val;
          })
        );
      const builder: any = {
        select() {
          return builder;
        },
        update() {
          return builder;
        },
        eq(col: string, val: unknown) {
          filters.push({ col, val });
          return builder;
        },
        maybeSingle() {
          const rows = apply(seed[table] || []);
          return Promise.resolve({ data: rows[0] ? { ...rows[0] } : null, error: null });
        },
        then(resolve: (res: { data: Array<Record<string, unknown>>; error: null }) => void) {
          resolve({ data: apply(seed[table] || []).map((r) => ({ ...r })), error: null });
        },
      };
      return builder;
    },
    async rpc(fn, args) {
      rpcCalls.push({ fn, args });
      if (fn === 'increment_share_view_count' && args?.p_link_id) {
        const target = seed.shared_links.find((l) => l.id === args.p_link_id);
        if (target) target.view_count = Number(target.view_count || 0) + 1;
      }
      return { data: null, error: null };
    },
    storage: {
      from(bucket: string) {
        return {
          async createSignedUrl(objectPath: string, expiresIn: number) {
            signedCalls.push({ path: objectPath, expiresIn });
            return {
              data: { signedUrl: `https://storage.test/${bucket}/${objectPath}?exp=${expiresIn}` },
              error: null,
            };
          },
        };
      },
    },
  };

  return { client, signedCalls, rpcCalls };
}

test('Scenario 1-3: Cross-user file read, file modify/delete, and folder access are denied by ownership + RLS + triggers', async () => {
  const bSecretToken = 'secret-b-share-token-0001';
  const bSecretHash = await hashShareToken(bSecretToken);

  // Even if User A tries to spoof a shared_link pointing to User B's file or folder, server resolution rejects it
  const { client, signedCalls } = createHashedShareClient(
    {
      shared_links: [
        {
          id: 'link-a-forged-file',
          user_id: USER_A,
          file_id: 'file-b-1',
          folder_id: null,
          token_hash: bSecretHash,
          is_public: true,
          view_count: 0,
        },
        {
          id: 'link-a-forged-folder',
          user_id: USER_A,
          file_id: null,
          folder_id: 'folder-b-1',
          token_hash: await hashShareToken('forged-folder-tok'),
          is_public: true,
          view_count: 0,
        },
      ],
      files: [
        {
          id: 'file-b-1',
          user_id: USER_B,
          folder_id: 'folder-b-1',
          name: 'tax.pdf',
          storage_path: `${USER_B}/tax.pdf`,
          size_bytes: 1024,
        },
      ],
      folders: [
        {
          id: 'folder-b-1',
          user_id: USER_B,
          parent_id: null,
          name: 'Bob Private',
        },
      ],
    },
    { enforceFilters: false }
  );

  const fileRes = await resolveShareLinkFromClient({
    client,
    token: bSecretToken,
    storageBucket: BUCKET,
  });
  assert.equal(fileRes.ok, false);
  assert.equal(fileRes.status, 404);

  const folderRes = await resolveShareLinkFromClient({
    client,
    token: 'forged-folder-tok',
    storageBucket: BUCKET,
  });
  assert.equal(folderRes.ok, false);
  assert.equal(folderRes.status, 404);
  assert.equal(signedCalls.length, 0);

  // Verify SQL policies lock SELECT/INSERT/UPDATE/DELETE on files & folders + parent folder ownership
  for (const sql of [schemaSql, migration02Sql]) {
    assert.match(sql, /create policy "Files: select own"[\s\S]*?auth\.uid\(\) = user_id/i);
    assert.match(sql, /create policy "Files: update own"[\s\S]*?using \(auth\.uid\(\) = user_id\)[\s\S]*?with check/i);
    assert.match(sql, /create policy "Files: delete own"[\s\S]*?auth\.uid\(\) = user_id/i);
    assert.match(sql, /create policy "Folders: select own"[\s\S]*?auth\.uid\(\) = user_id/i);
    assert.match(sql, /create policy "Folders: update own"[\s\S]*?using \(auth\.uid\(\) = user_id\)[\s\S]*?with check/i);
    assert.match(sql, /create policy "Folders: delete own"[\s\S]*?auth\.uid\(\) = user_id/i);
  }
  // Client mutators always verify session uid matches explicit userId and filter .eq('user_id', ownerId)
  assert.match(cloudClientSource, /resolveVerifiedUserId\(/);
});

test('Scenario 4 & 5: Cross-user share creation & foreign child file exposure in shared folders are blocked', async () => {
  const folderTok = 'alice-legit-folder-tok-123456';
  const folderHash = await hashShareToken(folderTok);
  const { client, signedCalls, rpcCalls } = createHashedShareClient(
    {
      shared_links: [
        {
          id: 'share-a-folder',
          user_id: USER_A,
          file_id: null,
          folder_id: 'folder-a',
          token_hash: folderHash,
          is_public: true,
          view_count: 0,
        },
      ],
      folders: [
        { id: 'folder-a', user_id: USER_A, parent_id: null, name: 'Public Assets' },
      ],
      files: [
        {
          id: 'file-a-ok',
          user_id: USER_A,
          folder_id: 'folder-a',
          name: 'logo.png',
          storage_path: `${USER_A}/logo.png`,
          size_bytes: 512,
        },
        {
          id: 'file-b-injected',
          user_id: USER_B,
          folder_id: 'folder-a',
          name: 'b-secret.pdf',
          storage_path: `${USER_B}/b-secret.pdf`,
          size_bytes: 9999,
        },
      ],
    },
    { enforceFilters: false }
  );

  const res = await resolveShareLinkFromClient({
    client,
    token: folderTok,
    storageBucket: BUCKET,
  });
  assert.equal(res.ok, true);
  if (!res.ok) return;
  assert.deepEqual(
    (res.payload.files || []).map((f) => f.id),
    ['file-a-ok']
  );
  assert.ok(signedCalls.every((c) => c.path.startsWith(`${USER_A}/`) && c.expiresIn === SHARE_SIGNED_URL_TTL_SECONDS));
  assert.equal(rpcCalls[0]?.fn, 'increment_share_view_count');

  // SQL RLS forbids inserting or updating shared_links for another user's file_id or folder_id
  for (const sql of [schemaSql, migration02Sql]) {
    assert.match(sql, /create policy "Shared links: insert own"[\s\S]*?from public\.files f[\s\S]*?f\.user_id = auth\.uid\(\)/i);
    assert.match(sql, /create policy "Shared links: insert own"[\s\S]*?from public\.folders d[\s\S]*?d\.user_id = auth\.uid\(\)/i);
  }
});

test('Scenario 6: Expired and revoked/paused share links fail and DB stores token_hash without plaintext tokens or signed URLs', async () => {
  const expiredTok = 'expired-token-12345678901234';
  const pausedTok = 'paused-token-123456789012345';
  const { client, signedCalls } = createHashedShareClient({
    shared_links: [
      {
        id: 'sl-exp',
        user_id: USER_A,
        file_id: 'file-a',
        folder_id: null,
        token_hash: await hashShareToken(expiredTok),
        is_public: true,
        expires_at: '2021-01-01T00:00:00.000Z',
        view_count: 0,
      },
      {
        id: 'sl-paused',
        user_id: USER_A,
        file_id: 'file-a',
        folder_id: null,
        token_hash: await hashShareToken(pausedTok),
        is_public: false,
        expires_at: null,
        view_count: 0,
      },
    ],
    files: [
      {
        id: 'file-a',
        user_id: USER_A,
        folder_id: null,
        name: 'note.txt',
        storage_path: `${USER_A}/note.txt`,
      },
    ],
    folders: [],
  });

  const expRes = await resolveShareLinkFromClient({ client, token: expiredTok, storageBucket: BUCKET });
  assert.equal(expRes.ok, false);
  assert.equal(expRes.status, 410);

  const pausedRes = await resolveShareLinkFromClient({ client, token: pausedTok, storageBucket: BUCKET });
  assert.equal(pausedRes.ok, false);
  assert.equal(pausedRes.status, 404);

  const revokedRes = await resolveShareLinkFromClient({
    client,
    token: 'nonexistent-revoked-token-9999',
    storageBucket: BUCKET,
  });
  assert.equal(revokedRes.ok, false);
  assert.equal(revokedRes.status, 404);
  assert.equal(signedCalls.length, 0);

  // Client createShareLink persists token_hash and never calls Storage signing or stores signed_url
  const createBlock = cloudClientSource.slice(
    cloudClientSource.indexOf('async createShareLink('),
    cloudClientSource.indexOf('async rotateShareLinkToken(')
  );
  assert.match(createBlock, /token_hash:\s*tokenHash/);
  assert.equal(createBlock.includes('createSignedUrl'), false);
  assert.equal(createBlock.includes('payload.signed_url'), false);
  assert.equal(createBlock.includes('payload.token'), false);
});

test('Scenario 7-9: Storage path traversal, cross-user prefix upload, and storage ownership modification are blocked', () => {
  // Traversal & cross-prefix checks on files (including legitimate filenames with '..')
  assert.equal(isOwnedStoragePath(`${USER_A}/doc.pdf`, USER_A, BUCKET), true);
  assert.equal(isOwnedStoragePath(`${USER_A}/report..final.pdf`, USER_A, BUCKET), true);
  assert.equal(isOwnedStoragePath(`${USER_B}/doc.pdf`, USER_A, BUCKET), false);
  assert.equal(isOwnedStoragePath(`${USER_A}/../${USER_B}/doc.pdf`, USER_A, BUCKET), false);
  assert.equal(isOwnedStoragePath(`${USER_A}/%2e%2e/${USER_B}/doc.pdf`, USER_A, BUCKET), false);
  assert.equal(isOwnedStoragePath(`${USER_A}\\doc.pdf`, USER_A, BUCKET), false);
  assert.equal(isOwnedStoragePath(`/${USER_A}/doc.pdf`, USER_A, BUCKET), false);
  assert.equal(isOwnedStoragePath(USER_A, USER_A, BUCKET), false);

  // Avatar path validation blocks traversal, encoded dots, URLs, non-avatar prefixes, and other UIDs
  assert.equal(validateAvatarObjectPath(USER_A, `${USER_A}/avatars/a.png`).valid, true);
  assert.equal(validateAvatarObjectPath(USER_A, `${USER_B}/avatars/a.png`).valid, false);
  assert.equal(validateAvatarObjectPath(USER_A, `${USER_A}/avatars/%2e%2e/b.png`).valid, false);
  assert.equal(validateAvatarObjectPath(USER_A, `${USER_A}/avatars/../b.png`).valid, false);
  assert.equal(validateAvatarObjectPath(USER_A, `${USER_A}/other/a.png`).valid, false);
  assert.equal(validateAvatarObjectPath(USER_A, 'http://localhost/avatar.png').valid, false);

  // Storage SQL policies enforce UPDATE WITH CHECK, RESTRICTIVE guards, owner/owner_id immutability, prefix = auth.uid(), and segment-aware traversal checks
  for (const sql of [schemaSql, migration02Sql]) {
    assert.match(sql, /create policy "Storage: upload own kadam-cloud-files"[\s\S]*?\(storage\.foldername\(name\)\)\[1\]/i);
    assert.match(sql, /create policy "Storage: update own kadam-cloud-files"[\s\S]*?using\s*\([\s\S]*?with check\s*\(/i);
    assert.match(sql, /create policy "Storage: restrict kadam-cloud-files access"[\s\S]*?as restrictive/i);
    assert.match(sql, /not\s*\(name\s*~\*\s*'\(\^\|\/\)\(\\\.\|%%2e\)\{1,2\}\(\/\|\$\)'\)/i);
    assert.match(sql, /not\s*\(name\s*~\*\s*'%%2f\|%%5c'\)/i);
    assert.match(sql, /public = false/i);
  }
  assert.match(migration02Sql, /information_schema\.columns[\s\S]*?storage[\s\S]*?objects/i);
});

test('Scenario 10-12: Pairing token cannot be reused (even concurrently), expired challenges fail, and cross-user view/confirm fails', async () => {
  let now = 1_700_000_000_000;
  const rows = new Map<string, PersistedPairingChallenge>();
  const saved: Array<Record<string, unknown>> = [];

  // Shared persistent backend across two independent service instances ("restarts / multiple servers")
  const sharedBackend: PairingPersistenceBackend = {
    async createChallenge(record) {
      rows.set(record.code, { ...record });
    },
    async getChallengeByCode(code) {
      const r = rows.get(code.toUpperCase());
      return r ? { ...r } : null;
    },
    async confirmChallengeAtomic(params): Promise<AtomicConfirmOutcome> {
      const r = rows.get(params.code.toUpperCase());
      if (!r) return { outcome: 'not_found' };
      if (r.userId !== params.userId) return { outcome: 'forbidden_owner', expiresAt: r.expiresAt };
      if (r.consumedAt) return { outcome: 'already_consumed', expiresAt: r.expiresAt };
      if (new Date(r.expiresAt).getTime() <= now) return { outcome: 'expired', expiresAt: r.expiresAt };
      if (r.tokenHash !== params.tokenHash) return { outcome: 'invalid_token', expiresAt: r.expiresAt };
      // Simulate atomic row lock commit
      r.consumedAt = new Date(now).toISOString();
      r.pairedDevice = params.pairedDevice;
      return { outcome: 'confirmed', expiresAt: r.expiresAt, pairedDevice: params.pairedDevice };
    },
    async savePairedDevice(_userId, device) {
      saved.push(device);
    },
  };

  const instanceA = new PersistentDevicePairingService(sharedBackend);
  const instanceB = new PersistentDevicePairingService(sharedBackend);

  // Missing backend fails closed with 503
  const noBackendSvc = new PersistentDevicePairingService(null);
  const failClosedCreate = await noBackendSvc.createChallenge(USER_A, now);
  assert.equal(failClosedCreate.ok, false);
  assert.equal(failClosedCreate.status, 503);

  const created = await instanceA.createChallenge(USER_A, now);
  assert.equal(created.ok, true);
  if (!created.ok) return;

  // Hash only stored in DB
  assert.equal(rows.get(created.code)?.tokenHash, hashPairingToken(created.token));

  // User B cannot view or confirm User A's pairing challenge
  const bStatus = await instanceB.getChallengeStatus(USER_B, created.code, now + 500);
  assert.equal(bStatus.ok, false);
  assert.equal(bStatus.status, 403);

  const bConfirm = await instanceB.confirmChallenge(
    USER_B,
    { code: created.code, token: created.token, deviceName: 'Attacker Phone' },
    now + 500
  );
  assert.equal(bConfirm.ok, false);
  assert.equal(bConfirm.status, 403);

  // Concurrent confirmation race across instances: exactly 1 succeeds (200) and 1 fails (409)
  const [race1, race2] = await Promise.all([
    instanceA.confirmChallenge(USER_A, { code: created.code, token: created.token, deviceName: 'Phone 1' }, now + 1000),
    instanceB.confirmChallenge(USER_A, { code: created.code, token: created.token, deviceName: 'Phone 2' }, now + 1000),
  ]);
  const statuses = [race1.status, race2.status].sort();
  assert.deepEqual(statuses, [200, 409]);
  assert.equal(saved.length, 1);

  // Subsequent replay across instance B is rejected
  const replay = await instanceB.confirmChallenge(
    USER_A,
    { code: created.code, token: created.token, deviceName: 'Replay Phone' },
    now + 2000
  );
  assert.equal(replay.ok, false);
  assert.equal(replay.status, 409);

  // Expired pairing challenge cannot be confirmed (410) and status reports expired
  const expChallenge = await instanceA.createChallenge(USER_A, now);
  assert.equal(expChallenge.ok, true);
  if (!expChallenge.ok) return;
  now += 10 * 60 * 1000 + 1;

  const expConfirm = await instanceB.confirmChallenge(
    USER_A,
    { code: expChallenge.code, token: expChallenge.token, deviceName: 'Late Phone' },
    now
  );
  assert.equal(expConfirm.ok, false);
  assert.equal(expConfirm.status, 410);

  const expStatus = await instanceA.getChallengeStatus(USER_A, expChallenge.code, now);
  assert.equal(expStatus.ok, true);
  if (expStatus.ok) assert.equal(expStatus.status, 'expired');
});

test('Scenario 13: Persistent rate limits remain enforced across server restarts / multiple instances and fail closed when store unavailable', async () => {
  let now = 50_000;
  const dbBuckets = new Map<string, { count: number; resetAtMs: number }>();
  const sharedStore: RateLimitStore = {
    async consume(key, windowMs, max) {
      const cur = dbBuckets.get(key);
      if (!cur || cur.resetAtMs <= now) {
        const next = { count: 1, resetAtMs: now + windowMs };
        dbBuckets.set(key, next);
        return {
          allowed: 1 <= max,
          currentCount: 1,
          remaining: Math.max(0, max - 1),
          resetAtMs: next.resetAtMs,
        };
      }
      cur.count += 1;
      return {
        allowed: cur.count <= max,
        currentCount: cur.count,
        remaining: Math.max(0, max - cur.count),
        resetAtMs: cur.resetAtMs,
      };
    },
  };

  const serverInstance1 = createRateLimiter({
    windowMs: 60_000,
    maxRequests: 2,
    keyPrefix: 'share-resolve',
    store: sharedStore,
  });
  const serverInstance2Restarted = createRateLimiter({
    windowMs: 60_000,
    maxRequests: 2,
    keyPrefix: 'share-resolve',
    store: sharedStore,
  });
  const unconfiguredLimiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: 2,
    keyPrefix: 'share-resolve',
    store: null,
  });

  const run = async (mw: ReturnType<typeof createRateLimiter>, ip: string) => {
    let status = 200;
    let nextCalled = false;
    const req: any = { ip, headers: {}, socket: { remoteAddress: ip } };
    const res: any = {
      setHeader() {},
      status(code: number) {
        status = code;
        return res;
      },
      json() {
        return res;
      },
    };
    await mw(req, res, () => {
      nextCalled = true;
    });
    return { status, nextCalled };
  };

  assert.equal((await run(serverInstance1, '203.0.113.55')).nextCalled, true);
  assert.equal((await run(serverInstance1, '203.0.113.55')).nextCalled, true);
  // Request hits a brand-new server instance after restart/scale-out: quota is STILL exhausted -> 429
  const blockedOnInstance2 = await run(serverInstance2Restarted, '203.0.113.55');
  assert.equal(blockedOnInstance2.nextCalled, false);
  assert.equal(blockedOnInstance2.status, 429);

  // Missing store fails closed with 503
  const failClosed = await run(unconfiguredLimiter, '203.0.113.55');
  assert.equal(failClosed.nextCalled, false);
  assert.equal(failClosed.status, 503);
});

test('Scenario 14 & 15: Account deletion requires fresh re-auth (iat + password) and supports safe retry after partial failure', async () => {
  const nowSec = Math.floor(Date.now() / 1000);
  const removedPaths: string[] = [];
  const deletedUsers: string[] = [];
  let failFilesDeleteOnce = true;

  const tables: Record<string, Array<Record<string, unknown>>> = {
    device_pairing_challenges: [{ id: 'dp-1', user_id: USER_A }],
    user_contacts: [{ id: 'uc-1', user_id: USER_A }],
    user_notes: [{ id: 'un-1', user_id: USER_A }],
    user_devices: [{ id: 'ud-1', user_id: USER_A }],
    shared_links: [{ id: 'sl-1', user_id: USER_A }],
    album_items: [],
    playlist_items: [],
    albums: [],
    playlists: [],
    files: [{ id: 'f-1', user_id: USER_A, storage_path: `${USER_A}/doc.pdf` }],
    folders: [{ id: 'fl-1', user_id: USER_A }],
    profiles: [{ id: USER_A, email: 'a@test.com', avatar_path: null }],
  };
  let storageObjects = [{ name: 'doc.pdf', id: 'obj-1', metadata: { size: 100 } }];

  const adminClient: AccountDeletionAdminClient = {
    from(table: string) {
      let mode: 'select' | 'delete' = 'select';
      const filters: Array<{ col: string; val: unknown }> = [];
      const b: any = {
        select() {
          mode = 'select';
          return b;
        },
        delete() {
          mode = 'delete';
          return b;
        },
        eq(col: string, val: unknown) {
          filters.push({ col, val });
          if (mode === 'delete') {
            if (table === 'files' && failFilesDeleteOnce) {
              failFilesDeleteOnce = false;
              return Promise.resolve({ data: null, error: { message: 'transient DB failure' } });
            }
            tables[table] = (tables[table] || []).filter(
              (r) => !filters.every((f) => r[f.col] === f.val)
            );
            return Promise.resolve({ data: [], error: null });
          }
          return b;
        },
        maybeSingle() {
          const rows = (tables[table] || []).filter((r) =>
            filters.every((f) => r[f.col] === f.val)
          );
          return Promise.resolve({ data: rows[0] || null, error: null });
        },
        then(resolve: (res: { data: Array<Record<string, unknown>>; error: null }) => void) {
          const rows = (tables[table] || []).filter((r) =>
            filters.every((f) => r[f.col] === f.val)
          );
          resolve({ data: rows, error: null });
        },
      };
      return b;
    },
    storage: {
      from() {
        return {
          async list(prefix = '') {
            return { data: prefix === USER_A ? storageObjects : [], error: null };
          },
          async remove(paths: string[]) {
            removedPaths.push(...paths);
            storageObjects = [];
            return { data: paths, error: null };
          },
        };
      },
    },
    auth: {
      admin: {
        async deleteUser(uid: string) {
          deletedUsers.push(uid);
          return { data: {}, error: null };
        },
      },
    },
  };

  // Missing iat fails 401
  const missingIat = await executeAccountDeletion({
    uid: USER_A,
    email: 'a@test.com',
    confirmation: 'DELETE',
    password: 'Valid!Password123',
    tokenIssuedAtSec: null,
    recentAuthMaxAgeSeconds: 900,
    storageBucket: BUCKET,
    adminClient,
    verifyPassword: async () => ({ ok: true, userId: USER_A }),
  });
  assert.equal(missingIat.ok, false);
  assert.equal(missingIat.status, 401);

  // Stale session iat (> 900s) fails 401 before touching DB or storage
  const staleIat = await executeAccountDeletion({
    uid: USER_A,
    email: 'a@test.com',
    confirmation: 'DELETE',
    password: 'Valid!Password123',
    tokenIssuedAtSec: nowSec - 901,
    recentAuthMaxAgeSeconds: 900,
    storageBucket: BUCKET,
    adminClient,
    verifyPassword: async () => ({ ok: true, userId: USER_A }),
  });
  assert.equal(staleIat.ok, false);
  assert.equal(staleIat.status, 401);
  assert.equal(removedPaths.length, 0);

  // Attempt 1: Storage succeeds, DB delete fails mid-way -> auth user is NOT deleted so user can retry!
  const partialFail = await executeAccountDeletion({
    uid: USER_A,
    email: 'a@test.com',
    confirmation: 'DELETE',
    password: 'Valid!Password123',
    tokenIssuedAtSec: nowSec - 5,
    recentAuthMaxAgeSeconds: 900,
    storageBucket: BUCKET,
    adminClient,
    verifyPassword: async () => ({ ok: true, userId: USER_A }),
  });
  assert.equal(partialFail.ok, false);
  assert.equal(partialFail.status, 500);
  assert.equal(partialFail.stage, 'database');
  assert.equal(deletedUsers.length, 0);

  // Attempt 2: Retry with fresh auth succeeds cleanly (idempotent when storage/prior tables already empty)
  const retryOk = await executeAccountDeletion({
    uid: USER_A,
    email: 'a@test.com',
    confirmation: 'DELETE',
    password: 'Valid!Password123',
    tokenIssuedAtSec: nowSec - 2,
    recentAuthMaxAgeSeconds: 900,
    storageBucket: BUCKET,
    adminClient,
    verifyPassword: async () => ({ ok: true, userId: USER_A }),
  });
  assert.equal(retryOk.ok, true);
  assert.equal(retryOk.status, 200);
  assert.deepEqual(deletedUsers, [USER_A]);

  // Client deleteOwnAccountData acquires fresh re-auth token before calling /api/account
  assert.match(cloudClientSource, /reauthenticateCurrentUser\(currentPassword\)/);
});

test('Scenario 16: Client users cannot modify privileged billing, quota, view_count, or ownership fields & no secrets in client', () => {
  // Database grants & BEFORE UPDATE triggers protect plan_name, storage_limit_bytes, email, id, view_count, and user_id
  for (const sql of [schemaSql, migration02Sql]) {
    assert.match(sql, /grant update \(full_name, avatar_path, default_view, birth_day, birth_month, birth_year, country, updated_at\)\s+on table public\.profiles to authenticated/i);
    assert.match(sql, /new\.plan_name is distinct from old\.plan_name\s+or new\.storage_limit_bytes is distinct from old\.storage_limit_bytes/i);
    assert.match(sql, /grant update \([^)]*is_public[^)]*expires_at[^)]*token_hash[^)]*\)\s+on table public\.shared_links to authenticated/i);
    assert.match(sql, /new\.view_count is distinct from old\.view_count/i);
    assert.match(sql, /new\.user_id is distinct from old\.user_id/i);
    assert.match(sql, /revoke all on function public\.increment_share_view_count\(uuid\) from public, anon, authenticated/i);
  }

  // Migration 02 must revoke inherited table-level grants before applying restricted grants.
  assert.match(migration02Sql, /revoke all on table public\.profiles from public, anon, authenticated/i);
  assert.match(migration02Sql, /revoke all on table public\.shared_links from public, anon, authenticated/i);
  assert.match(migration02Sql, /grant insert \(user_id, file_id, folder_id, token_hash, is_public, expires_at\) on table public\.shared_links to authenticated/i);
  assert.match(migration02Sql, /grant insert \(item_name\) on table public\.shared_links to authenticated/i);
  assert.match(migration02Sql, /grant insert \(allow_download\) on table public\.shared_links to authenticated/i);

  // Client updateProfile cannot mutate plan_name/storage_limit_bytes directly and hits server-side guard
  const updateProfileBlock = cloudClientSource.slice(
    cloudClientSource.indexOf('async updateProfile('),
    cloudClientSource.indexOf('private async syncCollectionRows(')
  );
  assert.equal(updateProfileBlock.includes('plan_name'), false);
  assert.equal(updateProfileBlock.includes('storage_limit_bytes'), false);
  assert.match(updateProfileBlock, /\/api\/account\/plan/);

  // Client updatePreferences fails closed and does NOT fall back to auth.users.user_metadata for PII/devices
  const updatePrefsBlock = cloudClientSource.slice(
    cloudClientSource.indexOf('async updatePreferences('),
    cloudClientSource.indexOf('async deleteOwnAccountData(')
  );
  assert.equal(updatePrefsBlock.includes('metaUpdates.contacts = patch.contacts'), false);
  assert.equal(updatePrefsBlock.includes('metaUpdates.notes = patch.notes'), false);
  assert.equal(updatePrefsBlock.includes('metaUpdates.devices = patch.devices'), false);
  assert.equal(updatePrefsBlock.includes('metaUpdates.birth_day = patch.birthDay'), false);

  // Server blocks /api/account/plan with 403 and disables x-powered-by and wildcard CORS
  assert.match(serverSource, /app\.post\(\s*'\/api\/account\/plan'/);
  assert.match(serverSource, /res\.status\(403\)\.json/);
  assert.match(serverSource, /app\.disable\('x-powered-by'\)/);
  assert.equal(serverSource.includes("Access-Control-Allow-Origin', '*'"), false);

  // Never reference SUPABASE_SERVICE_ROLE_KEY inside client src/
  assert.equal(cloudClientSource.includes('SERVICE_ROLE'), false);
});
