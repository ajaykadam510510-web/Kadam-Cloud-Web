import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { CloudClient, mapShareRow } from '../src/lib/cloudClient.ts';
import { hashShareToken } from '../src/lib/shareToken.ts';
import { getPublicShareUrl } from '../src/lib/shareUrl.ts';
import {
  decryptShareTokenSecret,
  deriveShareSecretCipherKey,
  encryptShareTokenSecret,
  hashShareSecretSha256,
} from '../src/lib/shareVault.ts';

const USER_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const USER_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const BUCKET = 'kadam-cloud-files';

const schemaSql = fs.readFileSync(path.resolve('supabase/schema.sql'), 'utf8');
const migration02Sql = fs.readFileSync(
  path.resolve('supabase/migrations/20261212_02_comprehensive_security_hardening.sql'),
  'utf8'
);
const legacyP2P3Sql = fs.readFileSync(
  path.resolve('supabase/migrations/20261212_p2_p3_security_hardening.sql'),
  'utf8'
);
const preflightSql = fs.readFileSync(
  path.resolve('supabase/migrations/20261212_02_preflight_readonly_inspection.sql'),
  'utf8'
);
const cloudClientSource = fs.readFileSync(path.resolve('src/lib/cloudClient.ts'), 'utf8');
const serverSource = fs.readFileSync(path.resolve('server.ts'), 'utf8');

function createMockSupabase(options: {
  sessionUid?: string | null;
  email?: string;
  userMetadata?: Record<string, unknown>;
  profiles?: Array<Record<string, any>>;
  files?: Array<Record<string, any>>;
  folders?: Array<Record<string, any>>;
  sharedLinks?: Array<Record<string, any>>;
  userContacts?: Array<Record<string, any>>;
  userNotes?: Array<Record<string, any>>;
  userDevices?: Array<Record<string, any>>;
  albums?: Array<Record<string, any>>;
  albumItems?: Array<Record<string, any>>;
  playlists?: Array<Record<string, any>>;
  playlistItems?: Array<Record<string, any>>;
  missingAlbumPosition?: boolean;
  missingPlaylistPosition?: boolean;
  simulateShareDuplicateOnce?: boolean;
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
  const userContacts = (options.userContacts || []).map((r) => ({ ...r }));
  const userNotes = (options.userNotes || []).map((r) => ({ ...r }));
  const userDevices = (options.userDevices || []).map((r) => ({ ...r }));
  const albums = (options.albums || []).map((r) => ({ ...r }));
  const albumItems = (options.albumItems || []).map((r) => ({ ...r }));
  const playlists = (options.playlists || []).map((r) => ({ ...r }));
  const playlistItems = (options.playlistItems || []).map((r) => ({ ...r }));
  const queriedTables: string[] = [];
  let dupShareTriggered = false;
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
    if (table === 'user_contacts') return userContacts;
    if (table === 'user_notes') return userNotes;
    if (table === 'user_devices') return userDevices;
    if (table === 'albums') return albums;
    if (table === 'album_items') return albumItems;
    if (table === 'playlists') return playlists;
    if (table === 'playlist_items') return playlistItems;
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
      async signOut() {
        return { error: null };
      },
    },
    from(table: string) {
      queriedTables.push(table);
      const filters: Array<{ col: string; val: unknown }> = [];
      let op: 'select' | 'insert' | 'update' | 'upsert' | 'delete' = 'select';
      let writePayload: any = null;
      let wantReturn = false;
      let orderCols: Array<{ col: string; ascending: boolean }> = [];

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
          const rowsToUpsert = Array.isArray(writePayload) ? writePayload : [writePayload];
          const upserted: Array<Record<string, any>> = [];
          for (const rawRow of rowsToUpsert) {
            const candidate = { created_at: new Date().toISOString(), ...rawRow };
            const idx = store.findIndex((existing) => existing.id === candidate.id);
            if (idx >= 0) {
              store[idx] = { ...store[idx], ...candidate };
              upserted.push({ ...store[idx] });
            } else {
              store.push(candidate);
              upserted.push({ ...candidate });
            }
          }
          if (!wantReturn) return { data: null, error: null };
          if (singleMode === 'maybe') return { data: upserted[0] || null, error: null };
          if (singleMode === 'single') return { data: upserted[0] || null, error: null };
          return { data: upserted, error: null };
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

          if (table === 'shared_links' && options.simulateShareDuplicateOnce && !dupShareTriggered) {
            dupShareTriggered = true;
            return {
              data: null,
              error: {
                code: '23505',
                message: 'duplicate key value violates unique constraint "idx_shared_links_user_file"',
              },
            };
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

        if (
          op === 'select' &&
          table === 'album_items' &&
          orderCols.some((o) => o.col === 'position') &&
          options.missingAlbumPosition
        ) {
          return {
            data: null,
            error: {
              code: '42703',
              message: 'column album_items.position does not exist',
            },
          };
        }

        if (
          op === 'select' &&
          table === 'playlist_items' &&
          orderCols.some((o) => o.col === 'position') &&
          options.missingPlaylistPosition
        ) {
          return {
            data: null,
            error: {
              code: '42703',
              message: 'column playlist_items.position does not exist',
            },
          };
        }

        const matched = applyFilters(store).map((r) => ({ ...r }));
        if (orderCols.length > 0) {
          matched.sort((a, b) => {
            for (const { col, ascending } of orderCols) {
              const av = a[col];
              const bv = b[col];
              if (av === bv) continue;
              if (av === undefined || av === null) return ascending ? 1 : -1;
              if (bv === undefined || bv === null) return ascending ? -1 : 1;
              if (av < bv) return ascending ? -1 : 1;
              if (av > bv) return ascending ? 1 : -1;
            }
            return 0;
          });
        }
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
        order(col?: string, opts?: { ascending?: boolean }) {
          if (col) orderCols.push({ col, ascending: opts?.ascending !== false });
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

  return { client, profiles, sharedLinks, userContacts, userNotes, userDevices, playlistItems, queriedTables, upsertCalls };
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

test('Blocker 2: Storage UPDATE/UPSERT policy handles NULL owner + owner_id text, RESTRICTIVE guards, and segment-aware traversal safely', () => {
  for (const sql of [migration02Sql, schemaSql]) {
    // Queries both storage.objects.owner and storage.objects.owner_id types dynamically
    assert.match(sql, /table_schema\s*=\s*'storage'\s+and\s+table_name\s*=\s*'objects'\s+and\s+column_name\s*=\s*'owner'/i);
    assert.match(sql, /table_schema\s*=\s*'storage'\s+and\s+table_name\s*=\s*'objects'\s+and\s+column_name\s*=\s*'owner_id'/i);

    // Allows owner to be NULL when owner_id::text = auth.uid()::text, while rejecting foreign owner/owner_id and stripping both
    assert.match(sql, /\(owner is null or %s = %s\)\s+and\s+\(owner_id is null or owner_id::text = auth\.uid\(\)::text\)/i);
    assert.match(sql, /and\s+\(%s = %s or owner_id::text = auth\.uid\(\)::text\)/i);

    // Uses segment-aware traversal & encoded slash checks (allowing filenames like report..final.pdf)
    assert.match(sql, /not\s*\(name\s*~\*\s*'\(\^\|\/\)\(\\\.\|%%2e\)\{1,2\}\(\/\|\$\)'\)/i);
    assert.match(sql, /not\s*\(name\s*~\*\s*'%%2f\|%%5c'\)/i);
    assert.match(sql, /not\s*\(files\.storage_path\s*~\*\s*'\(\^\|\/\)\(\\\.\|%2e\)\{1,2\}\(\/\|\$\)'\)/i);
    assert.match(sql, /not\s*\(avatar_path\s*~\*\s*'\(\^\|\/\)\(\\\.\|%2e\)\{1,2\}\(\/\|\$\)'\)/i);

    // Adds RESTRICTIVE policies on storage.objects preventing unscoped permissive policy bypass
    assert.match(sql, /create policy "Storage: restrict kadam-cloud-files access"\s+on storage\.objects as restrictive/i);
    assert.match(sql, /create policy "Storage: restrict kadam-cloud-files update ownership"\s+on storage\.objects as restrictive/i);
  }
  assert.match(migration02Sql, /'unscoped_storage_policy'/);
});

test('Blocker 3: Legacy metadata backfills restore user_devices idempotently, omit unused user_contacts/user_notes, and harden legacy tables safely', () => {
  // Unused user_contacts / user_notes tables and backfills are removed from schema.sql and Migration 02
  for (const sql of [schemaSql, migration02Sql]) {
    assert.equal(/create table if not exists public\.user_contacts/i.test(sql), false);
    assert.equal(/create table if not exists public\.user_notes/i.test(sql), false);
    assert.match(sql, /create table if not exists public\.user_devices/i);
  }
  assert.equal(/insert into public\.user_(contacts|notes)/i.test(migration02Sql), false);

  // Active user_devices metadata backfill uses auth.users.raw_user_meta_data->'devices' + deterministic UUID + ON CONFLICT DO NOTHING
  assert.match(migration02Sql, /insert into public\.user_devices/i);
  assert.match(migration02Sql, /from auth\.users u,\s*lateral jsonb_array_elements\([\s\S]*?raw_user_meta_data->'devices'/i);
  assert.match(migration02Sql, /md5\(u\.id::text \|\| ':device:'/i);
  assert.match(migration02Sql, /on conflict \(id\) do nothing/i);

  // Conditionally hardens legacy contacts/notes/sync_configs tables if present without dropping or mutating raw_user_meta_data
  for (const legacyTable of ['contacts', 'notes', 'sync_configs']) {
    assert.match(migration02Sql, new RegExp(`'${legacyTable}'`, 'i'));
  }
  assert.equal(/update\s+auth\.users\s+set\s+raw_user_meta_data/i.test(migration02Sql), false);
  assert.equal(/drop table[^;]*(contacts|notes|sync_configs)/i.test(migration02Sql), false);
});

test('Blocker 4: Duplicate normalized share tokens abort before unique index, Phase 1 preserves legacy tokens, and vault/conflicts protect secrets', () => {
  const dupCheckIdx = migration02Sql.indexOf(
    'Detect duplicate normalized tokens across token_hash, token, and share_token BEFORE hashing'
  );
  const scrubIdx = migration02Sql.indexOf('Phase 1 Safe Migration Strategy');
  const uniqueIdx = migration02Sql.indexOf('create unique index if not exists idx_shared_links_token_hash');

  assert.ok(dupCheckIdx !== -1 && scrubIdx !== -1 && uniqueIdx !== -1);
  assert.ok(dupCheckIdx < scrubIdx, 'Duplicate token check must run BEFORE hashing');
  assert.ok(scrubIdx < uniqueIdx, 'Hash backfill & duplicate abort must run BEFORE creating unique index');

  assert.match(migration02Sql, /column_name\s*=\s*'share_token'/i);

  // Phase 1 preserves shared_links.token and shared_links.share_token (never bulk-wipes them) while still clearing static signed_url = null
  assert.equal(/set\s+(?:token|share_token)\s*=\s*null/i.test(migration02Sql), false);
  assert.match(migration02Sql, /set\s+signed_url\s*=\s*null/i);
  assert.match(migration02Sql, /encode\(sha256\(convert_to\(trim\(token\), 'UTF8'\)\), 'hex'\)/i);
  assert.match(migration02Sql, /encode\(sha256\(convert_to\(trim\(share_token\), 'UTF8'\)\), 'hex'\)/i);
  assert.match(migration02Sql, /alter table public\.shared_links alter column share_token drop not null/i);
  assert.match(migration02Sql, /raise exception 'Migration 02 aborted before creating unique index: detected % duplicate normalized share token group/i);
  assert.equal(/delete\s+from\s+public\.shared_links/i.test(migration02Sql), false);

  // Encrypted share vault & immutable legacy token/share_token protection in both schema.sql and Migration 02
  for (const sql of [schemaSql, migration02Sql]) {
    assert.match(sql, /create table if not exists public\.shared_link_secrets/i);
    assert.match(sql, /revoke all on table public\.shared_link_secrets from public, anon, authenticated/i);
    assert.match(sql, /grant all on table public\.shared_link_secrets to service_role/i);
    assert.match(sql, /Legacy share link token column cannot be modified by clients/i);
    assert.match(sql, /to_jsonb\(new\)->>'share_token'/i);
    assert.match(sql, /sync_profile_email_from_auth_user/i);
  }

  // Conflict table is restricted strictly to service_role and included in pg_policies cleanup array
  assert.match(migration02Sql, /create table if not exists public\.security_migration_conflicts/i);
  assert.match(migration02Sql, /revoke all on table public\.security_migration_conflicts from public, anon, authenticated/i);
  assert.match(migration02Sql, /grant all on table public\.security_migration_conflicts to service_role/i);
  assert.match(migration02Sql, /'security_migration_conflicts'/);
  assert.match(migration02Sql, /'shared_link_secrets'/);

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

test('Share vault AES-256-GCM encryption round-trips securely and rejects tampered ciphertexts or wrong keys', () => {
  const keyA = deriveShareSecretCipherKey('secret-key-material-A');
  const keyB = deriveShareSecretCipherKey('secret-key-material-B');
  assert.ok(keyA && keyB);

  const plain = 'legacy-or-fresh-share-token-0123456789';
  assert.equal(hashShareSecretSha256(plain).length, 64);

  const sealed = encryptShareTokenSecret(plain, keyA);
  assert.equal(decryptShareTokenSecret(sealed, keyA), plain);
  assert.equal(decryptShareTokenSecret(sealed, keyB), null);

  const parts = sealed.split(':');
  assert.equal(parts.length, 4);
  const flipped = parts[3][0] === 'A' ? 'B' : 'A';
  const tampered = `${parts[0]}:${parts[1]}:${parts[2]}:${flipped}${parts[3].slice(1)}`;
  assert.equal(decryptShareTokenSecret(tampered, keyA), null);
});

test('getPublicShareUrl never emits empty "/?share=" URLs', () => {
  const originalWindow = (globalThis as any).window;
  (globalThis as any).window = {
    location: { origin: 'https://cloud.example.test', hostname: 'cloud.example.test' },
  };
  const makeShare = (token: string) => ({
    id: 'sl-url-1',
    userId: USER_A,
    fileId: 'file-a-1',
    folderId: null,
    token,
    isPublic: true,
    expiresAt: null,
    viewCount: 0,
    createdAt: '2026-01-01T00:00:00.000Z',
  });
  try {
    const empty = getPublicShareUrl(makeShare(''));
    assert.equal(empty.hasToken, false);
    assert.equal(empty.url, '');
    assert.equal(empty.url.includes('?share='), false);

    const ws = getPublicShareUrl(makeShare('   '));
    assert.equal(ws.hasToken, false);
    assert.equal(ws.url, '');

    const valid = getPublicShareUrl(makeShare('tok_abc_123'));
    assert.equal(valid.hasToken, true);
    assert.equal(valid.url, 'https://cloud.example.test/?share=tok_abc_123');
  } finally {
    if (originalWindow === undefined) {
      delete (globalThis as any).window;
    } else {
      (globalThis as any).window = originalWindow;
    }
  }
});

test('Share links survive page reload without silent rotation, fall back to vault/legacy token, and clear local cache on signOut', async () => {
  const storeMap = new Map<string, string>();
  const originalWindow = (globalThis as any).window;
  const originalFetch = globalThis.fetch;
  const vaultTokens = new Map<string, string>();

  (globalThis as any).window = {
    location: { origin: 'https://cloud.example.test' },
    localStorage: {
      getItem: (k: string) => (storeMap.has(k) ? storeMap.get(k)! : null),
      setItem: (k: string, v: string) => {
        storeMap.set(k, String(v));
      },
      removeItem: (k: string) => {
        storeMap.delete(k);
      },
    },
  };

  globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const postMatch = /\/api\/share-links\/([^/]+)\/secret/.exec(url);
    if (postMatch && init?.method === 'POST') {
      const shareId = decodeURIComponent(postMatch[1]);
      const body = JSON.parse(String(init.body || '{}')) as { token?: string };
      if (body.token) vaultTokens.set(shareId, body.token);
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }
    const getMatch = /\/api\/share-links\/([^/]+)\/token/.exec(url);
    if (getMatch) {
      const shareId = decodeURIComponent(getMatch[1]);
      const tok = vaultTokens.get(shareId);
      if (tok) {
        return new Response(JSON.stringify({ token: tok, recoverable: true }), { status: 200 });
      }
      return new Response(JSON.stringify({ error: 'Unavailable', recoverable: false }), { status: 404 });
    }
    return new Response('{}', { status: 404 });
  }) as typeof fetch;

  try {
    const { client, sharedLinks } = createMockSupabase({
      files: [{ id: 'file-a-1', user_id: USER_A, storage_path: `${USER_A}/doc.pdf`, name: 'doc.pdf' }],
      sharedLinks: [
        {
          id: 'legacy-db-link',
          user_id: USER_A,
          file_id: 'file-a-1',
          folder_id: null,
          token: 'legacy-permanent-token-xyz',
          token_hash: await hashShareToken('legacy-permanent-token-xyz'),
          is_public: true,
          view_count: 4,
          created_at: '2026-01-01T00:00:00.000Z',
        },
        {
          id: 'unrecoverable-link',
          user_id: USER_A,
          file_id: 'file-a-1',
          folder_id: null,
          token: null,
          token_hash: 'hash-without-cached-secret',
          is_public: true,
          view_count: 1,
          created_at: '2026-01-02T00:00:00.000Z',
        },
      ],
    });

    const cloudSession1 = attachMockClient(client);
    const created = await cloudSession1.createShareLink(USER_A, {
      fileId: 'file-a-1',
      itemName: 'doc.pdf',
    });
    assert.ok(created.token);
    // Allow microtask vault POST to settle
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(vaultTokens.get(created.id), created.token);

    // Simulate full page reload with a brand-new CloudClient instance sharing backend DB + owner localStorage
    const cloudSession2 = attachMockClient(client);
    const ws = await cloudSession2.fetchWorkspace(USER_A);
    const reloadedLink = ws.shares.find((l) => l.id === created.id);
    assert.equal(reloadedLink?.token, created.token);

    // Even if localStorage cache is cleared (e.g., different browser), vault endpoint recovers exact same token without rotating
    storeMap.clear();
    const cloudSession3 = attachMockClient(client);
    const vaultRecovered = await cloudSession3.resolveExistingShareToken(created.id, USER_A);
    assert.equal(vaultRecovered, created.token);
    assert.equal(
      sharedLinks.find((l) => l.id === created.id)?.token_hash,
      await hashShareToken(created.token)
    );

    // Phase 1 legacy DB token recovers permanently without silent rotation
    const legacyRecovered = await cloudSession3.resolveExistingShareToken('legacy-db-link', USER_A);
    assert.equal(legacyRecovered, 'legacy-permanent-token-xyz');
    assert.equal(
      sharedLinks.find((l) => l.id === 'legacy-db-link')?.token_hash,
      await hashShareToken('legacy-permanent-token-xyz')
    );

    // Missing token returns null WITHOUT silently rotating the hash
    const missingRecovered = await cloudSession3.resolveExistingShareToken('unrecoverable-link', USER_A);
    assert.equal(missingRecovered, null);
    assert.equal(
      sharedLinks.find((l) => l.id === 'unrecoverable-link')?.token_hash,
      'hash-without-cached-secret'
    );

    // signOut clears owner-scoped share token cache
    assert.ok(storeMap.has(`kadam_share_tokens_v1_${USER_A}`));
    await cloudSession3.signOut();
    assert.equal(storeMap.has(`kadam_share_tokens_v1_${USER_A}`), false);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalWindow === undefined) {
      delete (globalThis as any).window;
    } else {
      (globalThis as any).window = originalWindow;
    }
  }
});

test('fetchSupabaseProfile merges non-duplicate legacy devices without querying unused user_contacts/user_notes and prioritizes verified auth email', async () => {
  const { client, userDevices, queriedTables } = createMockSupabase({
    email: 'verified-new@example.com',
    profiles: [
      {
        id: USER_A,
        email: 'stale-profile@example.com',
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
    userDevices: [
      {
        id: 'd-existing',
        user_id: USER_A,
        name: 'Primary Phone',
        platform: 'android',
        kind: 'backup',
        status: 'active',
        device_identifier: 'DEV-001',
      },
    ],
    userMetadata: {
      full_name: 'Alice',
      devices: [
        { id: 'd-dup', name: 'Primary Phone', deviceIdentifier: 'DEV-001', platform: 'android', kind: 'backup', status: 'active' },
        { id: '33333333-3333-4333-8333-333333333399', name: 'Old Tablet', deviceIdentifier: 'DEV-OLD', platform: 'tablet', kind: 'sync', status: 'active' },
      ],
    },
  });

  const cloud = attachMockClient(client);
  const profile = await cloud.fetchSupabaseProfile(USER_A, 'stale-profile@example.com', 'Alice');

  // Verified auth email takes precedence over stale profiles.email
  assert.equal(profile.email, 'verified-new@example.com');

  // Unused user_contacts / user_notes tables are never queried (eliminates 404 console spam)
  assert.equal(queriedTables.includes('user_contacts'), false);
  assert.equal(queriedTables.includes('user_notes'), false);
  assert.deepEqual(profile.preferences?.contacts, []);
  assert.deepEqual(profile.preferences?.notes, []);

  // Existing devices preserved AND non-duplicate legacy devices merged (2 total, duplicate skipped)
  assert.equal(userDevices.length, 2);
  assert.equal(profile.preferences?.devices?.length, 2);
  assert.ok(userDevices.some((d) => d.device_identifier === 'DEV-001'));
  assert.ok(userDevices.some((d) => d.device_identifier === 'DEV-OLD'));

  // Trying to persist contacts or notes fails closed cleanly without querying DB or user_metadata
  await assert.rejects(
    () => cloud.updatePreferences(USER_A, { contacts: [] }),
    /Contacts and Notes storage is not enabled in this workspace/i
  );
  await assert.rejects(
    () => cloud.updatePreferences(USER_A, { notes: [] }),
    /Contacts and Notes storage is not enabled in this workspace/i
  );
  assert.equal(queriedTables.includes('user_contacts'), false);
  assert.equal(queriedTables.includes('user_notes'), false);
});

test('Duplicate 23505 on createShareLink recovers existing share without rotating token_hash, and fetchWorkspace falls back cleanly if playlist_items.position is missing', async () => {
  const existingToken = 'existing-live-share-token-012345';
  const existingHash = await hashShareToken(existingToken);

  const { client, sharedLinks } = createMockSupabase({
    files: [{ id: 'file-a-1', user_id: USER_A, storage_path: `${USER_A}/doc.pdf`, name: 'doc.pdf' }],
    sharedLinks: [
      {
        id: 'existing-share-1',
        user_id: USER_A,
        file_id: 'file-a-1',
        folder_id: null,
        token: existingToken,
        token_hash: existingHash,
        is_public: true,
        view_count: 2,
        created_at: '2026-01-01T00:00:00.000Z',
      },
    ],
    playlistItems: [
      { id: 'pi-1', user_id: USER_A, playlist_id: 'pl-1', file_id: 'file-a-1', created_at: '2026-01-01T00:00:00.000Z' },
    ],
    missingPlaylistPosition: true,
    simulateShareDuplicateOnce: true,
  });

  const cloud = attachMockClient(client);
  const recoveredShare = await cloud.createShareLink(USER_A, {
    fileId: 'file-a-1',
    itemName: 'doc.pdf',
  });
  assert.equal(recoveredShare.id, 'existing-share-1');
  assert.equal(recoveredShare.token, existingToken);
  assert.equal(sharedLinks[0].token_hash, existingHash, '23505 duplicate recovery must never rotate existing token_hash');

  const workspace = await cloud.fetchWorkspace(USER_A);
  assert.equal(workspace.files.length, 1);

  for (const sql of [schemaSql, migration02Sql]) {
    assert.match(sql, /album_items[\s\S]*?position integer not null default 0/i);
    assert.match(sql, /playlist_items[\s\S]*?position integer not null default 0/i);
    assert.match(sql, /idx_album_items_order\s+on\s+public\.album_items\s*\(\s*album_id,\s*position,\s*created_at\s*\)/i);
    assert.match(sql, /idx_playlist_items_order\s+on\s+public\.playlist_items\s*\(\s*playlist_id,\s*position,\s*created_at\s*\)/i);
  }
});

test('Migration 02 share_token compatibility, superseded P2/P3 execution guard, preflight checks, and deterministic collection ordering', async () => {
  // 1. Legacy P2/P3 migration is explicitly marked SUPERSEDED and aborts immediately before begin;
  assert.match(legacyP2P3Sql, /\[SUPERSEDED — DO NOT EXECUTE\]/);
  const raiseIdx = legacyP2P3Sql.indexOf("raise exception '20261212_p2_p3_security_hardening.sql is SUPERSEDED");
  const beginIdx = legacyP2P3Sql.indexOf('begin;');
  assert.ok(raiseIdx !== -1 && beginIdx !== -1 && raiseIdx < beginIdx);

  // 2. Preflight inspection also checks share_token alongside token and token_hash
  assert.match(preflightSql, /to_jsonb\(sl\)->>'share_token'/i);

  // 3. Server share-vault recovery checks both token and share_token
  assert.match(serverSource, /\[linkRow\.token,\s*linkRow\.share_token\]/);

  // 4. Client createShareLink rejects NOT NULL constraints on legacy share_token without writing plaintext secrets
  const { client: notNullClient } = createMockSupabase({
    files: [{ id: 'file-a-1', user_id: USER_A, storage_path: `${USER_A}/doc.pdf` }],
    sharedLinkColumns: new Set(['id', 'user_id', 'file_id', 'folder_id', 'token_hash', 'share_token', 'is_public']),
    notNullSharedLinkColumns: new Set(['share_token']),
  });
  const cloudNotNull = attachMockClient(notNullClient);
  await assert.rejects(
    () => cloudNotNull.createShareLink(USER_A, { fileId: 'file-a-1', itemName: 'doc.pdf' }),
    /Legacy share-link schema constraints must be migrated before creating links/i
  );

  // 5. Client recovers legacy share_token without rotation, and ignores stale share_token after explicit rotation
  const rotatedHash = await hashShareToken('rotated-new-token-xyz');
  const { client: shareTokenClient } = createMockSupabase({
    files: [{ id: 'file-a-1', user_id: USER_A, storage_path: `${USER_A}/doc.pdf`, name: 'doc.pdf' }],
    sharedLinks: [
      {
        id: 'legacy-share-token-row',
        user_id: USER_A,
        file_id: 'file-a-1',
        folder_id: null,
        share_token: 'legacy-share-token-abc',
        token_hash: await hashShareToken('legacy-share-token-abc'),
        is_public: true,
        created_at: '2026-01-01T00:00:00.000Z',
      },
      {
        id: 'rotated-share-token-row',
        user_id: USER_A,
        file_id: 'file-a-1',
        folder_id: null,
        share_token: 'stale-legacy-share-token',
        token_hash: rotatedHash,
        is_public: true,
        created_at: '2026-01-02T00:00:00.000Z',
      },
    ],
  });
  const cloudShareTok = attachMockClient(shareTokenClient);
  assert.equal(
    await cloudShareTok.resolveExistingShareToken('legacy-share-token-row', USER_A),
    'legacy-share-token-abc'
  );
  assert.equal(
    await cloudShareTok.resolveExistingShareToken('rotated-share-token-row', USER_A),
    null
  );

  // 6. fetchWorkspace orders both album_items and playlist_items by (position ASC, created_at ASC)
  const { client: orderedClient } = createMockSupabase({
    albums: [{ id: 'alb-1', user_id: USER_A, name: 'Photos', description: '', created_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-01T00:00:00.000Z' }],
    albumItems: [
      { id: 'ai-2', user_id: USER_A, album_id: 'alb-1', file_id: 'f-pos1-late', position: 1, created_at: '2026-01-03T00:00:00.000Z' },
      { id: 'ai-1', user_id: USER_A, album_id: 'alb-1', file_id: 'f-pos0-b', position: 0, created_at: '2026-01-02T00:00:00.000Z' },
      { id: 'ai-0', user_id: USER_A, album_id: 'alb-1', file_id: 'f-pos0-a', position: 0, created_at: '2026-01-01T00:00:00.000Z' },
    ],
    playlists: [{ id: 'pl-1', user_id: USER_A, name: 'Mix', description: '', created_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-01T00:00:00.000Z' }],
    playlistItems: [
      { id: 'pi-2', user_id: USER_A, playlist_id: 'pl-1', file_id: 'p-pos2', position: 2, created_at: '2026-01-01T00:00:00.000Z' },
      { id: 'pi-1', user_id: USER_A, playlist_id: 'pl-1', file_id: 'p-pos0-b', position: 0, created_at: '2026-01-04T00:00:00.000Z' },
      { id: 'pi-0', user_id: USER_A, playlist_id: 'pl-1', file_id: 'p-pos0-a', position: 0, created_at: '2026-01-02T00:00:00.000Z' },
    ],
  });
  const wsOrdered = await attachMockClient(orderedClient).fetchWorkspace(USER_A);
  assert.deepEqual(wsOrdered.albums[0].itemIds, ['f-pos0-a', 'f-pos0-b', 'f-pos1-late']);
  assert.deepEqual(wsOrdered.playlists[0].itemIds, ['p-pos0-a', 'p-pos0-b', 'p-pos2']);

  // 7. Missing album_items.position & playlist_items.position pre-migration fall back cleanly to created_at ASC
  const { client: legacyPosClient } = createMockSupabase({
    albums: [{ id: 'alb-1', user_id: USER_A, name: 'Photos', description: '', created_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-01T00:00:00.000Z' }],
    albumItems: [
      { id: 'ai-b', user_id: USER_A, album_id: 'alb-1', file_id: 'f-later', created_at: '2026-01-05T00:00:00.000Z' },
      { id: 'ai-a', user_id: USER_A, album_id: 'alb-1', file_id: 'f-earlier', created_at: '2026-01-01T00:00:00.000Z' },
    ],
    playlists: [{ id: 'pl-1', user_id: USER_A, name: 'Mix', description: '', created_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-01T00:00:00.000Z' }],
    playlistItems: [
      { id: 'pi-b', user_id: USER_A, playlist_id: 'pl-1', file_id: 'p-later', created_at: '2026-01-06T00:00:00.000Z' },
      { id: 'pi-a', user_id: USER_A, playlist_id: 'pl-1', file_id: 'p-earlier', created_at: '2026-01-02T00:00:00.000Z' },
    ],
    missingAlbumPosition: true,
    missingPlaylistPosition: true,
  });
  const wsFallback = await attachMockClient(legacyPosClient).fetchWorkspace(USER_A);
  assert.deepEqual(wsFallback.albums[0].itemIds, ['f-earlier', 'f-later']);
  assert.deepEqual(wsFallback.playlists[0].itemIds, ['p-earlier', 'p-later']);
});

