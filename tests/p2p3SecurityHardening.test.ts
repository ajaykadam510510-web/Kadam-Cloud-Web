import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { executeAccountDeletion, type AccountDeletionAdminClient } from '../src/lib/accountDeletion.ts';
import { validateAvatarObjectPath } from '../src/lib/avatarPath.ts';
import { DevicePairingStore } from '../src/lib/devicePairing.ts';
import { isMissingTableOrColumnError, sanitizeSupabaseError } from '../src/lib/errorSanitizer.ts';
import { validateStrongPassword } from '../src/lib/passwordPolicy.ts';
import { createRateLimiter, extractClientIp } from '../src/lib/rateLimit.ts';
import { generateSecureShareToken } from '../src/lib/shareToken.ts';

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
      { id: 's-alice', user_id: ALICE_UID, token: 'tok-a' },
      { id: 's-bob', user_id: BOB_UID, token: 'tok-b' },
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
      // Even if a malicious row tried referencing Bob's path, deletion must ignore non-owned paths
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
          const rows = (tables[table] || []).filter((row) =>
            filters.every((f) => row[f.col] === f.val)
          );
          return Promise.resolve({ data: rows[0] ? { ...rows[0] } : null, error: null });
        },
        then(resolve: (val: { data: Array<Record<string, unknown>>; error: null }) => void) {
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

test('P2: DELETE /api/account deletes only authenticated user data after confirmation and password re-auth', async () => {
  const { adminClient, tables, removedPaths, deletedAuthUsers } = createMockAccountAdmin();

  const res = await executeAccountDeletion({
    uid: ALICE_UID,
    email: 'alice@example.com',
    confirmation: 'delete',
    password: 'Correct!Password123',
    storageBucket: BUCKET,
    adminClient,
    verifyPassword: async (_email, password) =>
      password === 'Correct!Password123' ? { ok: true, userId: ALICE_UID } : { ok: false },
  });

  assert.equal(res.ok, true);
  assert.equal(res.status, 200);
  assert.equal(res.deleted, true);

  // Alice's owned objects were deleted, and Bob's path (even if injected in Alice's row) was NEVER passed to remove()
  assert.ok(removedPaths.includes(`${ALICE_UID}/doc1.pdf`));
  assert.ok(removedPaths.includes(`${ALICE_UID}/extra.jpg`));
  assert.ok(removedPaths.includes(`${ALICE_UID}/avatars/1700000-pic.png`));
  assert.ok(!removedPaths.some((p) => p.includes(BOB_UID)));

  // Every table retains Bob's rows and purged Alice's rows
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

test('P2: Account deletion enforces auth, confirmation, re-auth, cross-user protection, and safe partial failure abort', async () => {
  const baseMock = createMockAccountAdmin();

  // Cross-user bodyUserId mismatch
  const crossUser = await executeAccountDeletion({
    uid: ALICE_UID,
    email: 'alice@example.com',
    bodyUserId: BOB_UID,
    confirmation: 'DELETE',
    password: 'Correct!Password123',
    storageBucket: BUCKET,
    adminClient: baseMock.adminClient,
    verifyPassword: async () => ({ ok: true, userId: ALICE_UID }),
  });
  assert.equal(crossUser.ok, false);
  assert.equal(crossUser.status, 403);
  assert.equal(baseMock.deletedAuthUsers.length, 0);

  // Missing confirmation
  const badConfirm = await executeAccountDeletion({
    uid: ALICE_UID,
    email: 'alice@example.com',
    confirmation: 'YES',
    password: 'Correct!Password123',
    storageBucket: BUCKET,
    adminClient: baseMock.adminClient,
    verifyPassword: async () => ({ ok: true, userId: ALICE_UID }),
  });
  assert.equal(badConfirm.ok, false);
  assert.equal(badConfirm.status, 400);

  // Failed password re-authentication
  const badPassword = await executeAccountDeletion({
    uid: ALICE_UID,
    email: 'alice@example.com',
    confirmation: 'DELETE',
    password: 'WrongPassword!',
    storageBucket: BUCKET,
    adminClient: baseMock.adminClient,
    verifyPassword: async () => ({ ok: false }),
  });
  assert.equal(badPassword.ok, false);
  assert.equal(badPassword.status, 401);

  // Storage failure must abort BEFORE deleting DB records or auth user
  const storageFailMock = createMockAccountAdmin({ failStorageRemove: true });
  const storageFail = await executeAccountDeletion({
    uid: ALICE_UID,
    email: 'alice@example.com',
    confirmation: 'DELETE',
    password: 'Correct!Password123',
    storageBucket: BUCKET,
    adminClient: storageFailMock.adminClient,
    verifyPassword: async () => ({ ok: true, userId: ALICE_UID }),
  });
  assert.equal(storageFail.ok, false);
  assert.equal(storageFail.status, 500);
  assert.equal(storageFail.stage, 'storage');
  assert.equal(storageFailMock.tables.files.filter((r) => r.user_id === ALICE_UID).length, 3);
  assert.equal(storageFailMock.deletedAuthUsers.length, 0);

  // Database failure must abort BEFORE calling deleteUser(uid)
  const dbFailMock = createMockAccountAdmin({ failTableDelete: 'files' });
  const dbFail = await executeAccountDeletion({
    uid: ALICE_UID,
    email: 'alice@example.com',
    confirmation: 'DELETE',
    password: 'Correct!Password123',
    storageBucket: BUCKET,
    adminClient: dbFailMock.adminClient,
    verifyPassword: async () => ({ ok: true, userId: ALICE_UID }),
  });
  assert.equal(dbFail.ok, false);
  assert.equal(dbFail.status, 500);
  assert.equal(dbFail.stage, 'database');
  assert.equal(dbFailMock.deletedAuthUsers.length, 0);
});

test('P2: DevicePairingStore requires mandatory token, enforces ownership, expiration, and single-use', () => {
  const store = new DevicePairingStore();
  const t0 = 1_700_000_000_000;
  const challenge = store.createChallenge(ALICE_UID, t0);

  // Missing token -> 400
  const missingTok = store.confirmChallenge(
    ALICE_UID,
    { code: challenge.code, deviceName: 'Pixel 9' },
    t0 + 1000
  );
  assert.equal(missingTok.ok, false);
  assert.equal(missingTok.status, 400);

  // Wrong token -> 403
  const wrongTok = store.confirmChallenge(
    ALICE_UID,
    { code: challenge.code, token: 'wrong-token', deviceName: 'Pixel 9' },
    t0 + 1000
  );
  assert.equal(wrongTok.ok, false);
  assert.equal(wrongTok.status, 403);

  // Cross-user attempt even with valid token -> 403
  const crossUser = store.confirmChallenge(
    BOB_UID,
    { code: challenge.code, token: challenge.token, deviceName: 'Pixel 9' },
    t0 + 1000
  );
  assert.equal(crossUser.ok, false);
  assert.equal(crossUser.status, 403);

  // Valid confirmation -> 200 and masks deviceIdentifier
  const okRes = store.confirmChallenge(
    ALICE_UID,
    {
      code: challenge.code,
      token: challenge.token,
      deviceName: 'Pixel 9',
      deviceModel: 'Pixel 9 Pro',
      androidVersion: '15',
      deviceIdentifier: '1234567890ABCDEF',
    },
    t0 + 2000
  );
  assert.equal(okRes.ok, true);
  if (okRes.ok) {
    assert.equal(okRes.device.name, 'Pixel 9');
    assert.equal(okRes.device.deviceIdentifier, '1234…CDEF');
  }

  // Replay attempt -> 409
  const replay = store.confirmChallenge(
    ALICE_UID,
    { code: challenge.code, token: challenge.token, deviceName: 'Pixel 9' },
    t0 + 3000
  );
  assert.equal(replay.ok, false);
  assert.equal(replay.status, 409);

  // Expired challenge is rejected (404 after prune)
  const expChallenge = store.createChallenge(ALICE_UID, t0);
  const expired = store.confirmChallenge(
    ALICE_UID,
    { code: expChallenge.code, token: expChallenge.token, deviceName: 'Pixel 9' },
    t0 + 11 * 60 * 1000
  );
  assert.equal(expired.ok, false);
  assert.equal(expired.status, 404);
});

test('P2: Rate limiter enforces limits, sets headers, isolates IPs, and resets after windowMs', () => {
  let currentNow = 10_000;
  const limiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: 2,
    keyPrefix: 'test-route',
    now: () => currentNow,
  });

  const invoke = (ip: string) => {
    const headers: Record<string, string> = {};
    let statusCode = 200;
    let body: unknown = null;
    let nextCalled = false;

    const req: any = {
      headers: { 'x-forwarded-for': ip },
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
    limiter(req, res, () => {
      nextCalled = true;
    });
    return { headers, statusCode, body, nextCalled };
  };

  assert.equal(extractClientIp({ headers: { 'x-forwarded-for': '203.0.113.9, 10.0.0.1' } } as any), '203.0.113.9');

  const r1 = invoke('198.51.100.1');
  assert.equal(r1.nextCalled, true);
  assert.equal(r1.headers['X-RateLimit-Remaining'], '1');

  const r2 = invoke('198.51.100.1');
  assert.equal(r2.nextCalled, true);
  assert.equal(r2.headers['X-RateLimit-Remaining'], '0');

  const r3 = invoke('198.51.100.1');
  assert.equal(r3.nextCalled, false);
  assert.equal(r3.statusCode, 429);
  assert.ok(Number(r3.headers['Retry-After']) >= 1);

  // Separate client IP is unaffected
  const otherIp = invoke('198.51.100.2');
  assert.equal(otherIp.nextCalled, true);

  // Window reset restores quota
  currentNow += 61_000;
  const rAfterReset = invoke('198.51.100.1');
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

  // Ensure Math.random is never used for token generation in shareToken.ts
  const shareTokenSource = fs.readFileSync(path.resolve('src/lib/shareToken.ts'), 'utf8');
  assert.equal(shareTokenSource.includes('Math.random'), false);

  // Avatar path defense-in-depth validation
  assert.equal(validateAvatarObjectPath(ALICE_UID, `${ALICE_UID}/avatars/pic.png`).valid, true);
  assert.equal(validateAvatarObjectPath(ALICE_UID, `${BOB_UID}/avatars/pic.png`).valid, false);
  assert.equal(validateAvatarObjectPath(ALICE_UID, `${ALICE_UID}/docs/pic.png`).valid, false);
  assert.equal(validateAvatarObjectPath(ALICE_UID, `${ALICE_UID}/avatars/../doc.pdf`).valid, false);
  assert.equal(validateAvatarObjectPath(ALICE_UID, `${ALICE_UID}/avatars/%2e%2e/doc.pdf`).valid, false);
  assert.equal(validateAvatarObjectPath(ALICE_UID, 'https://evil.test/avatar.png').valid, false);

  // Error sanitization strips SQL/PostgREST details while keeping friendly auth guidance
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

test('P2: SQL schema & migration include Storage UPDATE WITH CHECK, ownership path locks, and RLS tables', () => {
  const schemaSql = fs.readFileSync(path.resolve('supabase/schema.sql'), 'utf8');
  const migrationSql = fs.readFileSync(
    path.resolve('supabase/migrations/20261212_p2_p3_security_hardening.sql'),
    'utf8'
  );

  for (const sql of [schemaSql, migrationSql]) {
    assert.match(sql, /create policy "Storage: update own kadam-cloud-files"[\s\S]*?with check\s*\(/i);
    assert.match(sql, /owner = auth\.uid\(\)/i);
    assert.match(sql, /coalesce\(owner_id, auth\.uid\(\)::text\) = auth\.uid\(\)::text/i);
    assert.match(sql, /create table if not exists public\.user_contacts/i);
    assert.match(sql, /create table if not exists public\.user_notes/i);
    assert.match(sql, /create table if not exists public\.user_devices/i);
    assert.match(sql, /birth_day text not null default ''/i);
    assert.match(sql, /split_part\(regexp_replace\(files\.storage_path/i);
  }
});
