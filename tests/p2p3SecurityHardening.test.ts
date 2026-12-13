import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { executeAccountDeletion, type AccountDeletionAdminClient } from '../src/lib/accountDeletion.ts';
import { validateAvatarObjectPath } from '../src/lib/avatarPath.ts';
import {
  PersistentDevicePairingService,
  type AtomicConfirmOutcome,
  type PairingPersistenceBackend,
  type PersistedPairingChallenge,
} from '../src/lib/devicePairing.ts';
import { isMissingTableOrColumnError, sanitizeSupabaseError } from '../src/lib/errorSanitizer.ts';
import { validateStrongPassword } from '../src/lib/passwordPolicy.ts';
import { createRateLimiter, extractClientIp, type RateLimitStore } from '../src/lib/rateLimit.ts';
import { generateSecureShareToken, hashShareToken } from '../src/lib/shareToken.ts';

const ALICE_UID = '11111111-1111-4111-8111-111111111111';
const BOB_UID = '22222222-2222-4222-8222-222222222222';
const BUCKET = 'kadam-cloud-files';

function createMockAccountAdmin(options?: {
  failStorageRemove?: boolean;
  failTableDelete?: string;
  failAuthDelete?: boolean;
}) {
  const storageFiles = new Map<string, { name: string; id: string | null; metadata?: unknown }[]>([
    [
      ALICE_UID,
      [
        { name: 'avatars', id: null },
        { name: 'doc1.pdf', id: 'obj-1', metadata: { size: 1200 } },
      ],
    ],
    [
      `${ALICE_UID}/avatars`,
      [{ name: '1700000-pic.png', id: 'obj-avatar-alice', metadata: { size: 500 } }],
    ],
    [BOB_UID, [{ name: 'bob-secret.pdf', id: 'obj-bob-1', metadata: { size: 999 } }]],
  ]);

  const tables: Record<string, Array<Record<string, unknown>>> = {
    device_pairing_challenges: [
      { id: 'dp-alice', user_id: ALICE_UID, code: 'AAAA-BBBB', token_hash: 'hash-a' },
      { id: 'dp-bob', user_id: BOB_UID, code: 'CCCC-DDDD', token_hash: 'hash-b' },
    ],
    user_contacts: [
      { id: 'c-alice', user_id: ALICE_UID, name: 'Contact', email: 'c@example.com' },
      { id: 'c-bob', user_id: BOB_UID, name: 'Bob Contact', email: 'bc@example.com' },
    ],
    user_notes: [
      { id: 'n-alice', user_id: ALICE_UID, text: 'Private note' },
      { id: 'n-bob', user_id: BOB_UID, text: 'Bob note' },
    ],
    user_devices: [
      { id: 'd-alice', user_id: ALICE_UID, name: 'Pixel' },
      { id: 'd-bob', user_id: BOB_UID, name: 'Bob Phone' },
    ],
    shared_links: [
      { id: 's-alice', user_id: ALICE_UID, token_hash: 'tok-hash-a' },
      { id: 's-bob', user_id: BOB_UID, token_hash: 'tok-hash-b' },
    ],
    album_items: [
      { id: 'ai-alice', user_id: ALICE_UID },
      { id: 'ai-bob', user_id: BOB_UID },
    ],
    playlist_items: [
      { id: 'pi-alice', user_id: ALICE_UID },
      { id: 'pi-bob', user_id: BOB_UID },
    ],
    albums: [
      { id: 'a-alice', user_id: ALICE_UID },
      { id: 'a-bob', user_id: BOB_UID },
    ],
    playlists: [
      { id: 'p-alice', user_id: ALICE_UID },
      { id: 'p-bob', user_id: BOB_UID },
    ],
    files: [
      { id: 'f-alice', user_id: ALICE_UID, storage_path: `${ALICE_UID}/doc1.pdf` },
      { id: 'f-alice-ext', user_id: ALICE_UID, storage_path: `${ALICE_UID}/extra.jpg` },
      { id: 'f-alice-bad', user_id: ALICE_UID, storage_path: `${BOB_UID}/bob-secret.pdf` },
      { id: 'f-bob', user_id: BOB_UID, storage_path: `${BOB_UID}/bob-secret.pdf` },
    ],
    folders: [
      { id: 'fl-alice', user_id: ALICE_UID },
      { id: 'fl-bob', user_id: BOB_UID },
    ],
    profiles: [
      { id: ALICE_UID, email: 'alice@example.com', avatar_path: `${ALICE_UID}/avatars/1700000-pic.png` },
      { id: BOB_UID, email: 'bob@example.com', avatar_path: `${BOB_UID}/avatars/bob.png` },
    ],
  };

  const removedPaths: string[] = [];
  const deletedAuthUsers: string[] = [];

  const adminClient: AccountDeletionAdminClient = {
    from(table: string) {
      let mode: 'select' | 'delete' = 'select';
      const filters: Array<{ col: string; val: unknown }> = [];

      const builder: any = {
        select() {
          mode = 'select';
          return builder;
        },
        delete() {
          mode = 'delete';
          return builder;
        },
        eq(col: string, val: unknown) {
          filters.push({ col, val });
          if (mode === 'delete') {
            if (options?.failTableDelete === table) {
              return Promise.resolve({
                data: null,
                error: { message: `simulated delete failure on ${table}` },
              });
            }
            if (!(table in tables)) {
              return Promise.resolve({
                data: null,
                error: { message: `Could not find the table 'public.${table}' in the schema cache` },
              });
            }
            const existing = tables[table] || [];
            const remaining = existing.filter(
              (row) => !filters.every((f) => row[f.col] === f.val)
            );
            tables[table] = remaining;
            return Promise.resolve({ data: [], error: null });
          }
          return builder;
        },
        maybeSingle() {
          if (!(table in tables)) {
            return Promise.resolve({
              data: null,
              error: { message: `Could not find the table 'public.${table}' in the schema cache` },
            });
          }
          const rows = (tables[table] || []).filter((row) =>
            filters.every((f) => row[f.col] === f.val)
          );
          return Promise.resolve({ data: rows[0] ? { ...rows[0] } : null, error: null });
        },
        then(resolve: (val: { data: Array<Record<string, unknown>> | null; error: { message: string } | null }) => void) {
          if (!(table in tables)) {
            resolve({
              data: null,
              error: { message: `Could not find the table 'public.${table}' in the schema cache` },
            });
            return;
          }
          const rows = (tables[table] || []).filter((row) =>
            filters.every((f) => row[f.col] === f.val)
          );
          resolve({ data: rows, error: null });
        },
      };
      return builder;
    },
    storage: {
      from() {
        return {
          async list(prefix = '') {
            return { data: storageFiles.get(prefix) || [], error: null };
          },
          async remove(paths: string[]) {
            if (options?.failStorageRemove) {
              return { data: null, error: { message: 'storage remove failed' } };
            }
            removedPaths.push(...paths);
            return { data: paths.map((name) => ({ name })), error: null };
          },
        };
      },
    },
    auth: {
      admin: {
        async deleteUser(userId: string) {
          if (options?.failAuthDelete) {
            return { data: null, error: { message: 'auth delete failed' } };
          }
          deletedAuthUsers.push(userId);
          return { data: {}, error: null };
        },
      },
    },
  };

  return { adminClient, tables, removedPaths, deletedAuthUsers };
}

function createMockPairingBackend(nowFn: () => number) {
  const challenges = new Map<string, PersistedPairingChallenge>();
  const savedDevices: Array<{ userId: string; device: Record<string, unknown> }> = [];

  const backend: PairingPersistenceBackend = {
    async createChallenge(record) {
      challenges.set(record.code, { ...record });
    },
    async getChallengeByCode(code) {
      const found = challenges.get(code.toUpperCase());
      return found ? { ...found } : null;
    },
    async confirmChallengeAtomic(params): Promise<AtomicConfirmOutcome> {
      const row = challenges.get(params.code.toUpperCase());
      if (!row) return { outcome: 'not_found' };
      if (row.userId !== params.userId) return { outcome: 'forbidden_owner', expiresAt: row.expiresAt };
      if (row.consumedAt) return { outcome: 'already_consumed', expiresAt: row.expiresAt };
      if (new Date(row.expiresAt).getTime() <= nowFn()) {
        return { outcome: 'expired', expiresAt: row.expiresAt };
      }
      if (row.tokenHash !== params.tokenHash) {
        return { outcome: 'invalid_token', expiresAt: row.expiresAt };
      }
      row.consumedAt = new Date(nowFn()).toISOString();
      row.pairedDevice = params.pairedDevice;
      return {
        outcome: 'confirmed',
        expiresAt: row.expiresAt,
        pairedDevice: params.pairedDevice,
      };
    },
    async savePairedDevice(userId, device) {
      savedDevices.push({ userId, device });
    },
  };

  return { backend, challenges, savedDevices };
}

function createSharedMockRateLimitStore(nowFn: () => number): RateLimitStore {
  const buckets = new Map<string, { count: number; resetAtMs: number }>();
  return {
    async consume(bucketKey, windowMs, maxRequests) {
      const now = nowFn();
      const existing = buckets.get(bucketKey);
      if (!existing || existing.resetAtMs <= now) {
        const next = { count: 1, resetAtMs: now + windowMs };
        buckets.set(bucketKey, next);
        return {
          allowed: next.count <= maxRequests,
          currentCount: next.count,
          remaining: Math.max(0, maxRequests - next.count),
          resetAtMs: next.resetAtMs,
        };
      }
      existing.count += 1;
      return {
        allowed: existing.count <= maxRequests,
        currentCount: existing.count,
        remaining: Math.max(0, maxRequests - existing.count),
        resetAtMs: existing.resetAtMs,
      };
    },
  };
}

test('P2: DELETE /api/account deletes only authenticated user data after recent auth, confirmation, and password re-auth', async () => {
  const { adminClient, tables, removedPaths, deletedAuthUsers } = createMockAccountAdmin();
  const nowSec = Math.floor(Date.now() / 1000);

  const res = await executeAccountDeletion({
    uid: ALICE_UID,
    email: 'alice@example.com',
    confirmation: 'delete',
    password: 'Correct!Password123',
    tokenIssuedAtSec: nowSec - 10,
    recentAuthMaxAgeSeconds: 900,
    storageBucket: BUCKET,
    adminClient,
    verifyPassword: async (_email, password) =>
      password === 'Correct!Password123' ? { ok: true, userId: ALICE_UID } : { ok: false },
  });

  assert.equal(res.ok, true);
  assert.equal(res.status, 200);
  assert.equal(res.deleted, true);

  assert.ok(removedPaths.includes(`${ALICE_UID}/doc1.pdf`));
  assert.ok(removedPaths.includes(`${ALICE_UID}/extra.jpg`));
  assert.ok(removedPaths.includes(`${ALICE_UID}/avatars/1700000-pic.png`));
  assert.ok(!removedPaths.some((p) => p.includes(BOB_UID)));

  for (const [tableName, rows] of Object.entries(tables)) {
    const ownerKey = tableName === 'profiles' ? 'id' : 'user_id';
    assert.equal(
      rows.filter((r) => r[ownerKey] === ALICE_UID).length,
      0,
      `Expected ${tableName} to have 0 Alice rows`
    );
    assert.equal(
      rows.filter((r) => r[ownerKey] === BOB_UID).length,
      1,
      `Expected ${tableName} to preserve Bob's row`
    );
  }

  assert.deepEqual(deletedAuthUsers, [ALICE_UID]);
});

test('P2: Account deletion enforces auth, recent iat, confirmation, re-auth, cross-user protection, and safe partial failure abort', async () => {
  const baseMock = createMockAccountAdmin();
  const nowSec = Math.floor(Date.now() / 1000);

  const crossUser = await executeAccountDeletion({
    uid: ALICE_UID,
    email: 'alice@example.com',
    bodyUserId: BOB_UID,
    confirmation: 'DELETE',
    password: 'Correct!Password123',
    tokenIssuedAtSec: nowSec - 5,
    recentAuthMaxAgeSeconds: 900,
    storageBucket: BUCKET,
    adminClient: baseMock.adminClient,
    verifyPassword: async () => ({ ok: true, userId: ALICE_UID }),
  });
  assert.equal(crossUser.ok, false);
  assert.equal(crossUser.status, 403);
  assert.equal(baseMock.deletedAuthUsers.length, 0);

  const badConfirm = await executeAccountDeletion({
    uid: ALICE_UID,
    email: 'alice@example.com',
    confirmation: 'YES',
    password: 'Correct!Password123',
    tokenIssuedAtSec: nowSec - 5,
    recentAuthMaxAgeSeconds: 900,
    storageBucket: BUCKET,
    adminClient: baseMock.adminClient,
    verifyPassword: async () => ({ ok: true, userId: ALICE_UID }),
  });
  assert.equal(badConfirm.ok, false);
  assert.equal(badConfirm.status, 400);

  const staleSession = await executeAccountDeletion({
    uid: ALICE_UID,
    email: 'alice@example.com',
    confirmation: 'DELETE',
    password: 'Correct!Password123',
    tokenIssuedAtSec: nowSec - 3600,
    recentAuthMaxAgeSeconds: 900,
    storageBucket: BUCKET,
    adminClient: baseMock.adminClient,
    verifyPassword: async () => ({ ok: true, userId: ALICE_UID }),
  });
  assert.equal(staleSession.ok, false);
  assert.equal(staleSession.status, 401);

  const badPassword = await executeAccountDeletion({
    uid: ALICE_UID,
    email: 'alice@example.com',
    confirmation: 'DELETE',
    password: 'WrongPassword!',
    tokenIssuedAtSec: nowSec - 5,
    recentAuthMaxAgeSeconds: 900,
    storageBucket: BUCKET,
    adminClient: baseMock.adminClient,
    verifyPassword: async () => ({ ok: false }),
  });
  assert.equal(badPassword.ok, false);
  assert.equal(badPassword.status, 401);

  const storageFailMock = createMockAccountAdmin({ failStorageRemove: true });
  const storageFail = await executeAccountDeletion({
    uid: ALICE_UID,
    email: 'alice@example.com',
    confirmation: 'DELETE',
    password: 'Correct!Password123',
    tokenIssuedAtSec: nowSec - 5,
    recentAuthMaxAgeSeconds: 900,
    storageBucket: BUCKET,
    adminClient: storageFailMock.adminClient,
    verifyPassword: async () => ({ ok: true, userId: ALICE_UID }),
  });
  assert.equal(storageFail.ok, false);
  assert.equal(storageFail.status, 500);
  assert.equal(storageFail.stage, 'storage');
  assert.equal(storageFailMock.tables.files.filter((r) => r.user_id === ALICE_UID).length, 3);
  assert.equal(storageFailMock.deletedAuthUsers.length, 0);

  const dbFailMock = createMockAccountAdmin({ failTableDelete: 'files' });
  const dbFail = await executeAccountDeletion({
    uid: ALICE_UID,
    email: 'alice@example.com',
    confirmation: 'DELETE',
    password: 'Correct!Password123',
    tokenIssuedAtSec: nowSec - 5,
    recentAuthMaxAgeSeconds: 900,
    storageBucket: BUCKET,
    adminClient: dbFailMock.adminClient,
    verifyPassword: async () => ({ ok: true, userId: ALICE_UID }),
  });
  assert.equal(dbFail.ok, false);
  assert.equal(dbFail.status, 500);
  assert.equal(dbFail.stage, 'database');
  assert.equal(dbFailMock.deletedAuthUsers.length, 0);
});

test('P2: PersistentDevicePairingService requires mandatory token_hash, enforces ownership, expiration, and atomic single-use', async () => {
  let currentNow = 1_700_000_000_000;
  const { backend, challenges, savedDevices } = createMockPairingBackend(() => currentNow);
  const service = new PersistentDevicePairingService(backend);

  const challenge = await service.createChallenge(ALICE_UID, currentNow);
  assert.equal(challenge.ok, true);
  if (!challenge.ok) return;

  // Verify persisted record stores SHA-256 hash only, never plaintext token
  const persisted = challenges.get(challenge.code);
  assert.ok(persisted);
  assert.equal(persisted.tokenHash, await hashShareToken(challenge.token));
  assert.notEqual(persisted.tokenHash, challenge.token);

  const missingTok = await service.confirmChallenge(
    ALICE_UID,
    { code: challenge.code, deviceName: 'Pixel 9' },
    currentNow + 1000
  );
  assert.equal(missingTok.ok, false);
  assert.equal(missingTok.status, 400);

  const wrongTok = await service.confirmChallenge(
    ALICE_UID,
    { code: challenge.code, token: 'wrong-token', deviceName: 'Pixel 9' },
    currentNow + 1000
  );
  assert.equal(wrongTok.ok, false);
  assert.equal(wrongTok.status, 403);

  const crossUserConfirm = await service.confirmChallenge(
    BOB_UID,
    { code: challenge.code, token: challenge.token, deviceName: 'Pixel 9' },
    currentNow + 1000
  );
  assert.equal(crossUserConfirm.ok, false);
  assert.equal(crossUserConfirm.status, 403);

  const crossUserStatus = await service.getChallengeStatus(BOB_UID, challenge.code, currentNow + 1000);
  assert.equal(crossUserStatus.ok, false);
  assert.equal(crossUserStatus.status, 403);

  const okRes = await service.confirmChallenge(
    ALICE_UID,
    {
      code: challenge.code,
      token: challenge.token,
      deviceName: 'Pixel 9',
      deviceModel: 'Pixel 9 Pro',
      androidVersion: '15',
      deviceIdentifier: '1234567890ABCDEF',
    },
    currentNow + 2000
  );
  assert.equal(okRes.ok, true);
  if (okRes.ok) {
    assert.equal(okRes.device.name, 'Pixel 9');
    assert.equal(okRes.device.deviceIdentifier, '1234…CDEF');
  }
  assert.equal(savedDevices.length, 1);

  const replay = await service.confirmChallenge(
    ALICE_UID,
    { code: challenge.code, token: challenge.token, deviceName: 'Pixel 9' },
    currentNow + 3000
  );
  assert.equal(replay.ok, false);
  assert.equal(replay.status, 409);

  const expChallenge = await service.createChallenge(ALICE_UID, currentNow);
  assert.equal(expChallenge.ok, true);
  if (!expChallenge.ok) return;
  currentNow += 11 * 60 * 1000;
  const expired = await service.confirmChallenge(
    ALICE_UID,
    { code: expChallenge.code, token: expChallenge.token, deviceName: 'Pixel 9' },
    currentNow
  );
  assert.equal(expired.ok, false);
  assert.equal(expired.status, 410);
});

test('P2: Persistent Rate limiter enforces limits, sets headers, isolates IPs, and resets after windowMs', async () => {
  let currentNow = 10_000;
  const store = createSharedMockRateLimitStore(() => currentNow);
  const limiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: 2,
    keyPrefix: 'test-route',
    store,
  });

  const invoke = async (ip: string) => {
    const headers: Record<string, string> = {};
    let statusCode = 200;
    let body: unknown = null;
    let nextCalled = false;

    const req: any = {
      headers: {},
      ip,
      socket: { remoteAddress: ip },
    };
    const res: any = {
      setHeader(k: string, v: string) {
        headers[k] = v;
      },
      status(code: number) {
        statusCode = code;
        return res;
      },
      json(payload: unknown) {
        body = payload;
        return res;
      },
    };
    await limiter(req, res, () => {
      nextCalled = true;
    });
    return { headers, statusCode, body, nextCalled };
  };

  assert.equal(
    extractClientIp({
      ip: '203.0.113.9',
      headers: { 'x-forwarded-for': '198.51.100.250' },
      socket: { remoteAddress: '10.0.0.1' },
    } as any),
    '203.0.113.9'
  );

  const r1 = await invoke('198.51.100.1');
  assert.equal(r1.nextCalled, true);
  assert.equal(r1.headers['X-RateLimit-Remaining'], '1');

  const r2 = await invoke('198.51.100.1');
  assert.equal(r2.nextCalled, true);
  assert.equal(r2.headers['X-RateLimit-Remaining'], '0');

  const r3 = await invoke('198.51.100.1');
  assert.equal(r3.nextCalled, false);
  assert.equal(r3.statusCode, 429);
  assert.ok(Number(r3.headers['Retry-After']) >= 1);

  const otherIp = await invoke('198.51.100.2');
  assert.equal(otherIp.nextCalled, true);

  currentNow += 61_000;
  const rAfterReset = await invoke('198.51.100.1');
  assert.equal(rAfterReset.nextCalled, true);
});

test('P2 & P3: Strong password policy, CSPRNG >=128-bit share tokens, avatar validation, and error sanitization', () => {
  assert.equal(validateStrongPassword('short', { email: 'alice@example.com' }).valid, false);
  assert.equal(validateStrongPassword('alllowercase1!', { email: 'alice@example.com' }).valid, false);
  assert.equal(validateStrongPassword('NoNumbers!!', { email: 'alice@example.com' }).valid, false);
  assert.equal(validateStrongPassword('NoSpecialChar1', { email: 'alice@example.com' }).valid, false);
  assert.equal(validateStrongPassword('AlicePass123!', { email: 'alice@example.com' }).valid, false);
  assert.equal(validateStrongPassword('V@lidKadam#99', { email: 'alice@example.com' }).valid, true);

  const tokens = new Set<string>();
  for (let i = 0; i < 50; i += 1) {
    const tok = generateSecureShareToken();
    assert.ok(tok.length >= 22, 'Share token must encode >= 128 bits of entropy');
    assert.match(tok, /^[A-Za-z0-9_-]+$/);
    tokens.add(tok);
  }
  assert.equal(tokens.size, 50);

  const shareTokenSource = fs.readFileSync(path.resolve('src/lib/shareToken.ts'), 'utf8');
  assert.equal(shareTokenSource.includes('Math.random'), false);

  assert.equal(validateAvatarObjectPath(ALICE_UID, `${ALICE_UID}/avatars/pic.png`).valid, true);
  assert.equal(validateAvatarObjectPath(ALICE_UID, `${BOB_UID}/avatars/pic.png`).valid, false);
  assert.equal(validateAvatarObjectPath(ALICE_UID, `${ALICE_UID}/docs/pic.png`).valid, false);
  assert.equal(validateAvatarObjectPath(ALICE_UID, `${ALICE_UID}/avatars/../doc.pdf`).valid, false);
  assert.equal(validateAvatarObjectPath(ALICE_UID, `${ALICE_UID}/avatars/%2e%2e/doc.pdf`).valid, false);
  assert.equal(validateAvatarObjectPath(ALICE_UID, 'https://evil.test/avatar.png').valid, false);

  assert.equal(
    sanitizeSupabaseError('new row violates row-level security policy for table "files"', 'Safe fallback'),
    'Safe fallback'
  );
  assert.equal(
    sanitizeSupabaseError('null value in column "signed_url" of relation "shared_links" violates not-null constraint', 'Safe fallback'),
    'Safe fallback'
  );
  assert.equal(sanitizeSupabaseError('Invalid login credentials'), 'Invalid email or password.');
  assert.equal(
    isMissingTableOrColumnError('Could not find the table \'public.user_contacts\' in the schema cache'),
    true
  );
});

test('P2: SQL schema & migration 02 enforce Storage UPDATE WITH CHECK, privileged-column triggers, hashed tokens, and RLS tables', () => {
  const schemaSql = fs.readFileSync(path.resolve('supabase/schema.sql'), 'utf8');
  const migration02Sql = fs.readFileSync(
    path.resolve('supabase/migrations/20261212_02_comprehensive_security_hardening.sql'),
    'utf8'
  );

  for (const sql of [schemaSql, migration02Sql]) {
    assert.match(sql, /create policy "Storage: update own kadam-cloud-files"[\s\S]*?with check\s*\(/i);
    assert.match(sql, /protect_profile_privileged_fields/i);
    assert.match(sql, /protect_shared_link_columns/i);
    assert.match(sql, /enforce_immutable_user_id/i);
    assert.match(sql, /confirm_device_pairing/i);
    assert.match(sql, /consume_rate_limit/i);
    assert.match(sql, /increment_share_view_count/i);
    assert.equal(/create table if not exists public\.user_contacts/i.test(sql), false);
    assert.equal(/create table if not exists public\.user_notes/i.test(sql), false);
    assert.match(sql, /create table if not exists public\.user_devices/i);
    assert.match(sql, /create table if not exists public\.device_pairing_challenges/i);
    assert.match(sql, /create table if not exists public\.security_rate_limits/i);
    assert.match(sql, /split_part\(regexp_replace\(files\.storage_path/i);
  }
});
