import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { CloudClient, mapShareRow } from '../src/lib/cloudClient.ts';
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

function createMockSupabase(options: {
  sessionUid?: string | null;
  email?: string;
  userMetadata?: Record<string, unknown>;
  profiles?: Array<Record<string, any>>;
  files?: Array<Record<string, any>>;
  folders?: Array<Record<string, any>>;
  sharedLinks?: Array<Record<string, any>>;
  sharedLinkColumns?: Set<string>;
  notNullSharedLinkColumns?: Set<string>;
  disallowProfileUpsert?: boolean;
  allowedProfileUpdateCols?: Set<string>;
  simulateProfileInsertRaceRow?: Record<string, any> | null;
  onProfileInsert?: (payload: Record<string, any>) => void;
  onProfileUpdate?: (payload: Record<string, any>) => void;
}) {
  const sessionUid = options.sessionUid === undefined ? USER_A : options.sessionUid;
  const email = options.email || 'alice@example.com';
  const profiles = (options.profiles || []).map((r) => ({ ...r }));
  const files = (options.files || []).map((r) => ({ ...r }));
  const folders = (options.folders || []).map((r) => ({ ...r }));
  const sharedLinks = (options.sharedLinks || []).map((r) => ({ ...r }));
  const allowedUpdateCols =
    options.allowedProfileUpdateCols ||
    new Set([
      'full_name',
      'avatar_path',
      'default_view',
      'birth_day',
      'birth_month',
      'birth_year',
      'country',
      'updated_at',
    ]);

  let raceTriggered = false;
  const upsertCalls: Array<{ table: string; payload: unknown }> = [];

  const getStore = (table: string): Array<Record<string, any>> => {
    if (table === 'profiles') return profiles;
    if (table === 'files') return files;
    if (table === 'folders') return folders;
    if (table === 'shared_links') return sharedLinks;
    return [];
  };

  const client: any = {
    auth: {
      async getSession() {
        return {
          data: {
            session: sessionUid
              ? {
                  access_token: 'mock-jwt-token',
                  user: {
                    id: sessionUid,
                    email,
                    user_metadata: options.userMetadata || { full_name: 'Alice' },
                    created_at: '2026-01-01T00:00:00.000Z',
                  },
                }
              : null,
          },
          error: null,
        };
      },
      async getUser() {
        return {
          data: {
            user: sessionUid
              ? {
                  id: sessionUid,
                  email,
                  user_metadata: options.userMetadata || { full_name: 'Alice' },
                  created_at: '2026-01-01T00:00:00.000Z',
                }
              : null,
          },
          error: null,
        };
      },
      async updateUser(attrs: { data?: Record<string, unknown> }) {
        return {
          data: {
            user: sessionUid
              ? {
                  id: sessionUid,
                  email,
                  user_metadata: {
                    ...(options.userMetadata || { full_name: 'Alice' }),
                    ...(attrs?.data || {}),
                  },
                  created_at: '2026-01-01T00:00:00.000Z',
                }
              : null,
          },
          error: null,
        };
      },
    },
    from(table: string) {
      const filters: Array<{ col: string; val: unknown }> = [];
      let op: 'select' | 'insert' | 'update' | 'upsert' | 'delete' = 'select';
      let writePayload: any = null;
      let wantReturn = false;

      const applyFilters = (rows: Array<Record<string, any>>) =>
        rows.filter((row) => filters.every((f) => row[f.col] === f.val));

      const execute = async (singleMode: 'none' | 'maybe' | 'single') => {
        const store = getStore(table);

        if (op === 'upsert') {
          upsertCalls.push({ table, payload: writePayload });
          if (table === 'profiles' && options.disallowProfileUpsert !== false) {
            return {
              data: null,
              error: {
                code: '42501',
                message: 'permission denied for table profiles (revoked column UPDATE on id, email)',
              },
            };
          }
        }

        if (op === 'insert') {
          const item = { ...(writePayload || {}) };
          if (table === 'shared_links' && options.sharedLinkColumns) {
            for (const key of Object.keys(item)) {
              if (!options.sharedLinkColumns.has(key)) {
                return {
                  data: null,
                  error: {
                    code: 'PGRST204',
                    message: `Could not find the '${key}' column of 'shared_links' in the schema cache`,
                  },
                };
              }
            }
            for (const reqCol of options.notNullSharedLinkColumns || []) {
              if (item[reqCol] === undefined || item[reqCol] === null) {
                return {
                  data: null,
                  error: {
                    code: '23502',
                    message: `null value in column "${reqCol}" of relation "shared_links" violates not-null constraint`,
                  },
                };
              }
            }
          }

          if (table === 'profiles') {
            options.onProfileInsert?.(item);
            if (options.simulateProfileInsertRaceRow && !raceTriggered) {
              raceTriggered = true;
              profiles.push({ ...options.simulateProfileInsertRaceRow });
              return {
                data: null,
                error: {
                  code: '23505',
                  message: 'duplicate key value violates unique constraint "profiles_pkey"',
                },
              };
            }
            const existing = profiles.find((r) => r.id === item.id);
            if (existing) {
              return {
                data: null,
                error: {
                  code: '23505',
                  message: 'duplicate key value violates unique constraint "profiles_pkey"',
                },
              };
            }
            const created = {
              id: item.id,
              email: item.email ?? '',
              full_name: item.full_name ?? '',
              avatar_path: item.avatar_path ?? null,
              plan_name: item.plan_name ?? 'Free',
              storage_limit_bytes: item.storage_limit_bytes ?? 21474836480,
              default_view: 'list',
              birth_day: '',
              birth_month: '',
              birth_year: '',
              country: 'India',
              created_at: '2026-01-01T00:00:00.000Z',
              updated_at: item.updated_at ?? '2026-01-01T00:00:00.000Z',
            };
            profiles.push(created);
            return {
              data: singleMode === 'none' ? [{ ...created }] : { ...created },
              error: null,
            };
          }

          const created = {
            id: item.id || 'generated-id-1',
            created_at: new Date().toISOString(),
            ...item,
          };
          store.push(created);
          return {
            data: singleMode === 'none' ? [{ ...created }] : { ...created },
            error: null,
          };
        }

        if (op === 'update') {
          const patch = { ...(writePayload || {}) };
          if (table === 'profiles') {
            options.onProfileUpdate?.(patch);
            for (const col of Object.keys(patch)) {
              if (!allowedUpdateCols.has(col)) {
                return {
                  data: null,
                  error: {
                    code: '42501',
                    message: `permission denied for column "${col}" of relation "profiles"`,
                  },
                };
              }
            }
          }
          if (table === 'shared_links' && options.sharedLinkColumns) {
            for (const key of Object.keys(patch)) {
              if (!options.sharedLinkColumns.has(key)) {
                return {
                  data: null,
                  error: {
                    code: 'PGRST204',
                    message: `Could not find the '${key}' column of 'shared_links' in the schema cache`,
                  },
                };
              }
            }
          }

          const matched = applyFilters(store);
          for (const row of matched) {
            Object.assign(row, patch);
          }
          const resultRows = matched.map((r) => ({ ...r }));
          if (!wantReturn) return { data: null, error: null };
          if (singleMode === 'maybe') return { data: resultRows[0] || null, error: null };
          if (singleMode === 'single') {
            return resultRows[0]
              ? { data: resultRows[0], error: null }
              : { data: null, error: { code: 'PGRST116', message: 'No rows found' } };
          }
          return { data: resultRows, error: null };
        }

        const matched = applyFilters(store).map((r) => ({ ...r }));
        if (singleMode === 'maybe') return { data: matched[0] || null, error: null };
        if (singleMode === 'single') {
          return matched[0]
            ? { data: matched[0], error: null }
            : { data: null, error: { code: 'PGRST116', message: 'No rows found' } };
        }
        return { data: matched, error: null };
      };

      const builder: any = {
        select() {
          wantReturn = true;
          return builder;
        },
        insert(payload: unknown) {
          op = 'insert';
          writePayload = payload;
          return builder;
        },
        update(payload: unknown) {
          op = 'update';
          writePayload = payload;
          return builder;
        },
        upsert(payload: unknown) {
          op = 'upsert';
          writePayload = payload;
          return builder;
        },
        delete() {
          op = 'delete';
          return builder;
        },
        eq(col: string, val: unknown) {
          filters.push({ col, val });
          return builder;
        },
        order() {
          return builder;
        },
        limit() {
          return builder;
        },
        maybeSingle() {
          return execute('maybe');
        },
        single() {
          return execute('single');
        },
        then(resolve: (res: { data: any; error: any }) => void, reject?: (err: unknown) => void) {
          execute('none').then(resolve, reject);
        },
      };

      return builder;
    },
  };

  return { client, profiles, sharedLinks, upsertCalls };
}

function attachMockClient(sb: unknown): CloudClient {
  const instance = new CloudClient() as any;
  instance.config = {
    configured: true,
    supabaseUrl: 'https://mock.supabase.co',
    supabaseAnonKey: 'mock-anon-key',
    storageBucket: BUCKET,
  };
  instance.supabase = sb;
  return instance as CloudClient;
}

test('Blocker 1: Migration 02 safely migrates legacy shared_links schemas and client adapts to public/is_active/item_name', async () => {
  // SQL checks information_schema safely without assuming is_public, public, is_active, token, or signed_url exist
  assert.match(migration02Sql, /column_name\s*=\s*'is_public'/i);
  assert.match(migration02Sql, /column_name\s*=\s*'public'/i);
  assert.match(migration02Sql, /column_name\s*=\s*'is_active'/i);
  assert.match(migration02Sql, /column_name\s*=\s*'token'/i);
  assert.match(migration02Sql, /column_name\s*=\s*'signed_url'/i);

  assert.match(
    migration02Sql,
    /add column if not exists token_hash text,\s*add column if not exists is_public boolean not null default true,\s*add column if not exists expires_at timestamptz,\s*add column if not exists view_count integer not null default 0/i
  );

  // Preserves visibility from legacy columns when is_public was newly added
  assert.match(migration02Sql, /if not v_had_is_public then[\s\S]*?set is_public = coalesce\(public, true\)/i);
  assert.match(migration02Sql, /set is_public = coalesce\(is_active, true\)/i);

  // Conditionally grants update on legacy visibility columns if present without failing when absent
  assert.match(migration02Sql, /grant update \(public\) on table public\.shared_links to authenticated/i);
  assert.match(migration02Sql, /grant update \(is_active\) on table public\.shared_links to authenticated/i);
  // Preserves item_name without dropping it
  assert.equal(/drop column[^;]*item_name/i.test(migration02Sql), false);

  // Runtime test against legacy schema: has "public" & "item_name" NOT NULL, lacks "is_public" & "expires_at"
  const { client, sharedLinks } = createMockSupabase({
    files: [{ id: 'file-a-1', user_id: USER_A, storage_path: `${USER_A}/doc.pdf` }],
    sharedLinkColumns: new Set(['id', 'user_id', 'file_id', 'folder_id', 'token_hash', 'public', 'item_name', 'created_at']),
    notNullSharedLinkColumns: new Set(['item_name', 'public']),
  });
  const cloud = attachMockClient(client);

  const created = await cloud.createShareLink(USER_A, {
    fileId: 'file-a-1',
    itemName: 'Quarter Report.pdf',
    expiresAt: '2027-01-01T00:00:00.000Z',
  });
  assert.ok(created.token);
  assert.equal(created.itemName, 'Quarter Report.pdf');
  assert.equal(sharedLinks.length, 1);
  assert.equal(sharedLinks[0].token_hash, await hashShareToken(created.token));
  assert.equal(sharedLinks[0].token, undefined);
  assert.equal(sharedLinks[0].signed_url, undefined);

  // updateShareLink gracefully falls back from missing is_public -> public
  await cloud.updateShareLink(created.id, { isPublic: false }, USER_A);
  assert.equal(sharedLinks[0].public, false);
  assert.equal(mapShareRow(sharedLinks[0]).isPublic, false);

  // Runtime test against legacy schema using is_active instead of is_public / public
  const { client: activeClient, sharedLinks: activeLinks } = createMockSupabase({
    sharedLinks: [{ id: 'share-legacy-active', user_id: USER_A, file_id: 'file-a-1', is_active: true }],
    sharedLinkColumns: new Set(['id', 'user_id', 'file_id', 'folder_id', 'token_hash', 'is_active']),
  });
  const cloudActive = attachMockClient(activeClient);
  await cloudActive.updateShareLink('share-legacy-active', { isPublic: false }, USER_A);
  assert.equal(activeLinks[0].is_active, false);
});

test('Blocker 2: Storage UPDATE/UPSERT policy handles NULL owner + owner_id text safely in Migration 02 and schema.sql', () => {
  for (const sql of [migration02Sql, schemaSql]) {
    // Queries both storage.objects.owner and storage.objects.owner_id types dynamically
    assert.match(sql, /table_schema\s*=\s*'storage'\s+and\s+table_name\s*=\s*'objects'\s+and\s+column_name\s*=\s*'owner'/i);
    assert.match(sql, /table_schema\s*=\s*'storage'\s+and\s+table_name\s*=\s*'objects'\s+and\s+column_name\s*=\s*'owner_id'/i);

    // Allows owner to be NULL when owner_id::text = auth.uid()::text, while rejecting foreign owner/owner_id and stripping both
    assert.match(sql, /\(owner is null or %s = %s\)\s+and\s+\(owner_id is null or owner_id::text = auth\.uid\(\)::text\)/i);
    assert.match(sql, /and\s+\(%s = %s or owner_id::text = auth\.uid\(\)::text\)/i);

    // Rejects URL-encoded traversal %2e%2e alongside .., /, and backslash in Storage, Files, and Profiles
    assert.match(sql, /not\s*\(name\s*~\*\s*'%%2e%%2e'\)/i);
    assert.match(sql, /not\s*\(files\.storage_path\s*~\*\s*'%2e%2e'\)/i);
    assert.match(sql, /not\s*\(avatar_path\s*~\*\s*'%2e%2e'\)/i);
  }
});

test('Blocker 3: Legacy metadata backfill restores user_contacts, user_notes, and user_devices idempotently without overwriting', () => {
  for (const targetTable of ['user_contacts', 'user_notes', 'user_devices']) {
    assert.match(migration02Sql, new RegExp(`insert into public\\.${targetTable}`, 'i'));
  }

  // Sources from auth.users.raw_user_meta_data
  assert.match(migration02Sql, /from auth\.users u,\s*lateral jsonb_array_elements\([\s\S]*?raw_user_meta_data->'contacts'/i);
  assert.match(migration02Sql, /from auth\.users u,\s*lateral jsonb_array_elements\([\s\S]*?raw_user_meta_data->'notes'/i);
  assert.match(migration02Sql, /from auth\.users u,\s*lateral jsonb_array_elements\([\s\S]*?raw_user_meta_data->'devices'/i);

  // Deterministic UUID fallback for legacy non-UUID entries + ON CONFLICT DO NOTHING + NOT EXISTS non-overwrite guards
  assert.match(migration02Sql, /md5\(u\.id::text \|\| ':contact:'/i);
  assert.match(migration02Sql, /md5\(u\.id::text \|\| ':note:'/i);
  assert.match(migration02Sql, /md5\(u\.id::text \|\| ':device:'/i);
  const onConflictMatches = migration02Sql.match(/on conflict \(id\) do nothing/gi) || [];
  assert.ok(onConflictMatches.length >= 3, 'Expected ON CONFLICT (id) DO NOTHING for contacts/notes/devices');

  // Does not mutate/wipe raw_user_meta_data in Migration 02
  assert.equal(/update\s+auth\.users\s+set\s+raw_user_meta_data/i.test(migration02Sql), false);
});

test('Blocker 4: Duplicate normalized share tokens abort before unique index & unsafe paths record non-destructively', () => {
  const dupCheckIdx = migration02Sql.indexOf('Detect duplicate normalized tokens BEFORE hashing');
  const scrubIdx = migration02Sql.indexOf('Safe hash backfill and legacy plaintext scrub once duplicate check passes');
  const uniqueIdx = migration02Sql.indexOf('create unique index if not exists idx_shared_links_token_hash');

  assert.ok(dupCheckIdx !== -1 && scrubIdx !== -1 && uniqueIdx !== -1);
  assert.ok(dupCheckIdx < scrubIdx, 'Duplicate token check must run BEFORE hashing/scrubbing tokens');
  assert.ok(scrubIdx < uniqueIdx, 'Token scrub & duplicate abort must run BEFORE creating unique index');

  // Normalizes via trim(token) + sha256 and raises exception cleanly without deleting/overwriting rows
  assert.match(migration02Sql, /encode\(sha256\(convert_to\(trim\(token\), 'UTF8'\)\), 'hex'\)/i);
  assert.match(migration02Sql, /raise exception 'Migration 02 aborted before creating unique index: detected % duplicate normalized share token group/i);
  assert.equal(/delete\s+from\s+public\.shared_links/i.test(migration02Sql), false);

  // Conflict table is restricted strictly to service_role and included in pg_policies cleanup array
  assert.match(migration02Sql, /create table if not exists public\.security_migration_conflicts/i);
  assert.match(migration02Sql, /revoke all on table public\.security_migration_conflicts from public, anon, authenticated/i);
  assert.match(migration02Sql, /grant all on table public\.security_migration_conflicts to service_role/i);
  assert.match(migration02Sql, /'security_migration_conflicts'/);

  // Storage unsafe path audit wraps owner mismatch condition safely in parentheses and audits files/profiles/storage.objects
  assert.match(migration02Sql, /'unsafe_file_storage_path'/);
  assert.match(migration02Sql, /'unsafe_profile_avatar_path'/);
  assert.match(migration02Sql, /'unsafe_storage_object_path'/);
  assert.match(migration02Sql, /or\s+\(%s\)/);
  assert.equal(/delete\s+from\s+public\.files|delete\s+from\s+storage\.objects/i.test(migration02Sql), false);
});

test('Blocker 5: Client replaces profiles.upsert with owner-verified insert + 23505 race recovery under revoked UPDATE grants', async () => {
  // Static check: no .from('profiles').upsert( anywhere in src/lib/cloudClient.ts
  assert.equal(/from\(\s*['"]profiles['"]\s*\)\s*\.upsert\s*\(/s.test(cloudClientSource), false);

  // Case 1: Missing profile creates via INSERT (not UPSERT) with default plan_name/storage_limit_bytes
  const insertPayloads: Array<Record<string, any>> = [];
  const mock1 = createMockSupabase({
    disallowProfileUpsert: true,
    onProfileInsert: (p) => {
      insertPayloads.push(p);
    },
  });
  const cloud1 = attachMockClient(mock1.client);
  const profile1 = await cloud1.fetchSupabaseProfile(USER_A, 'alice@example.com', 'Alice');
  assert.equal(profile1.id, USER_A);
  assert.equal(profile1.planName, 'Free');
  assert.equal(profile1.storageLimitBytes, 21474836480);
  assert.equal(mock1.upsertCalls.length, 0);
  assert.equal(insertPayloads.length, 1);
  assert.equal(insertPayloads[0].plan_name, 'Free');
  assert.equal(insertPayloads[0].storage_limit_bytes, 21474836480);

  // Case 2: Concurrent auth trigger creates profile row between SELECT and INSERT (23505 race) -> recovers via re-select
  const mock2 = createMockSupabase({
    disallowProfileUpsert: true,
    simulateProfileInsertRaceRow: {
      id: USER_A,
      email: 'alice@example.com',
      full_name: 'Alice Trigger',
      plan_name: 'Free',
      storage_limit_bytes: 21474836480,
      default_view: 'grid',
      birth_day: '',
      birth_month: '',
      birth_year: '',
      country: 'India',
      created_at: '2026-01-01T00:00:00.000Z',
      updated_at: '2026-01-01T00:00:00.000Z',
    },
  });
  const cloud2 = attachMockClient(mock2.client);
  const profile2 = await cloud2.fetchSupabaseProfile(USER_A, 'alice@example.com', 'Alice');
  assert.equal(profile2.fullName, 'Alice Trigger');
  assert.equal(profile2.defaultView, 'grid');
  assert.equal(mock2.upsertCalls.length, 0);

  // Case 3: Cross-user UID mismatch fails closed
  await assert.rejects(
    () => cloud2.fetchSupabaseProfile(USER_B, 'bob@example.com', 'Bob'),
    /Permission denied for another user account/i
  );

  // Case 4: updateProfile & updatePreferences only UPDATE allowed columns (never id, email, plan_name, storage_limit_bytes)
  const updatePayloads: Array<Record<string, any>> = [];
  const mock3 = createMockSupabase({
    disallowProfileUpsert: true,
    profiles: [
      {
        id: USER_A,
        email: 'alice@example.com',
        full_name: 'Alice',
        plan_name: 'Free',
        storage_limit_bytes: 21474836480,
        default_view: 'list',
        birth_day: '',
        birth_month: '',
        birth_year: '',
        country: 'India',
      },
    ],
    onProfileUpdate: (p) => updatePayloads.push(p),
  });
  const cloud3 = attachMockClient(mock3.client);
  const updatedProfile = await cloud3.updateProfile(USER_A, { fullName: 'Alice K', defaultView: 'grid' });
  assert.equal(updatedProfile.fullName, 'Alice K');
  assert.equal(updatedProfile.defaultView, 'grid');

  const updatedPrefs = await cloud3.updatePreferences(
    USER_A,
    {
      birthDay: '14',
      birthMonth: '08',
      birthYear: '1998',
      country: 'India',
    },
    'alice@example.com'
  );
  assert.equal(updatedPrefs.preferences?.birthDay, '14');
  assert.equal(updatedPrefs.preferences?.country, 'India');
  assert.equal(updatePayloads.length, 2);
  for (const payload of updatePayloads) {
    assert.equal('id' in payload, false);
    assert.equal('email' in payload, false);
    assert.equal('plan_name' in payload, false);
    assert.equal('storage_limit_bytes' in payload, false);
  }
});

test('Preflight read-only inspection script contains zero mutating SQL and Migration 02 ensures profiles columns', () => {
  const preflightSql = fs.readFileSync(
    path.resolve('supabase/migrations/20261212_02_preflight_readonly_inspection.sql'),
    'utf8'
  );
  const withoutComments = preflightSql.replace(/--.*$/gm, '');
  for (const forbidden of [
    /\binsert\b/i,
    /\bupdate\b/i,
    /\bdelete\b/i,
    /\bdrop\b/i,
    /\balter\b/i,
    /\bcreate\b/i,
    /\bgrant\b/i,
    /\brevoke\b/i,
    /\btruncate\b/i,
  ]) {
    assert.equal(forbidden.test(withoutComments), false, `Read-only preflight SQL must not contain ${forbidden}`);
  }

  for (const col of ['full_name', 'avatar_path', 'plan_name', 'storage_limit_bytes', 'default_view', 'updated_at']) {
    assert.match(migration02Sql, new RegExp(`add column if not exists ${col}\\b`, 'i'));
  }
  assert.match(migration02Sql, /nullif\(trim\(token_hash\), ''\) is null/i);
  assert.match(migration02Sql, /ROLLBACK & RECOVERY STRATEGY/i);
});

