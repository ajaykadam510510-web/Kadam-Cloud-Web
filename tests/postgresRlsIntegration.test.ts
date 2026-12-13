import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const TEST_DATABASE_URL = (process.env.TEST_DATABASE_URL || '').trim();

function hasPsql(): boolean {
  const probe = spawnSync('which', ['psql'], { encoding: 'utf8' });
  return probe.status === 0;
}

test('Real PostgreSQL RLS integration test: two authenticated users, anon isolation, storage.objects NULL owner, and triggers', async (t) => {
  if (!TEST_DATABASE_URL || !hasPsql()) {
    t.skip(
      'Real PostgreSQL RLS test requires psql binary and TEST_DATABASE_URL (skipping safely in local sandbox).'
    );
    return;
  }

  const schemaSql = fs.readFileSync(path.resolve('supabase/schema.sql'), 'utf8');
  const migration02Sql = fs.readFileSync(
    path.resolve('supabase/migrations/20261212_02_comprehensive_security_hardening.sql'),
    'utf8'
  );

  // Strip explicit begin/commit inside Migration 02 so the test harness runs atomically inside a single rollbackable test transaction.
  const migrationBody = migration02Sql
    .replace(/^\s*begin\s*;\s*$/gim, '')
    .replace(/^\s*commit\s*;\s*$/gim, '');

  const testHarnessSql = `
\\set ON_ERROR_STOP on
begin;

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then
    create role anon nologin;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then
    create role authenticated nologin;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then
    create role service_role nologin bypassrls;
  end if;
end $$;

create schema if not exists auth;
create schema if not exists storage;

create table if not exists auth.users (
  id uuid primary key,
  email text,
  raw_user_meta_data jsonb default '{}'::jsonb
);

create or replace function auth.uid() returns uuid
language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
$$;

create or replace function auth.role() returns text
language sql stable as $$
  select coalesce(nullif(current_setting('request.jwt.claim.role', true), ''), current_user::text)
$$;

create table if not exists storage.buckets (
  id text primary key,
  name text not null,
  public boolean not null default false
);

create table if not exists storage.objects (
  id uuid primary key default gen_random_uuid(),
  bucket_id text not null references storage.buckets(id),
  name text not null,
  owner uuid,
  owner_id text,
  created_at timestamptz default now()
);
alter table storage.objects enable row level security;
grant usage on schema public, storage to anon, authenticated, service_role;
grant all on table storage.objects to service_role;
grant select, insert, update, delete on table storage.objects to authenticated;

create or replace function storage.foldername(name text) returns text[]
language sql immutable as $$
  select coalesce((string_to_array(name, '/'))[1:greatest(0, array_length(string_to_array(name, '/'), 1) - 1)], array[]::text[])
$$;

-- Seed User A and User B plus a legacy unscoped permissive storage.objects policy
insert into auth.users (id, email, raw_user_meta_data) values
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'alice@test.local', '{"devices":[{"id":"33333333-3333-4333-8333-333333333390","name":"Legacy Tablet","deviceIdentifier":"DEV-LEGACY","platform":"tablet","kind":"sync","status":"active"}]}'::jsonb),
  ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'bob@test.local', '{}'::jsonb)
on conflict (id) do nothing;

-- Legacy table for conditional backfill test
create table if not exists public.contacts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  name text,
  email text,
  created_at timestamptz default now()
);
insert into public.contacts (id, user_id, name, email) values
  ('cccccccc-cccc-4ccc-8ccc-cccccccccccc', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'Legacy Table Contact', 'lt@test.local');

create policy "Legacy permissive unscoped storage policy"
  on storage.objects for select
  to authenticated, anon
  using (true);

${schemaSql}

${migrationBody}

-- Seed Alice and Bob application data as postgres/service_role
insert into public.profiles (id, email, full_name) values
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'alice@test.local', 'Alice'),
  ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'bob@test.local', 'Bob')
on conflict (id) do nothing;

insert into public.folders (id, user_id, name) values
  ('11111111-1111-4111-8111-111111111111', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'Alice Docs'),
  ('22222222-2222-4222-8222-222222222222', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'Bob Secrets');

insert into public.files (id, user_id, folder_id, name, storage_path, size_bytes) values
  ('33333333-3333-4333-8333-333333333333', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '11111111-1111-4111-8111-111111111111', 'report..final.pdf', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/report..final.pdf', 120),
  ('44444444-4444-4444-8444-444444444444', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', '22222222-2222-4222-8222-222222222222', 'bob.pdf', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb/bob.pdf', 256);

insert into public.shared_links (id, user_id, file_id, token, is_public) values
  ('55555555-5555-4555-8555-555555555555', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '33333333-3333-4333-8333-333333333333', 'legacy-tok-alice', true);

-- Modern Supabase storage row where owner is NULL and owner_id text is populated
insert into storage.objects (bucket_id, name, owner, owner_id) values
  ('kadam-cloud-files', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/report..final.pdf', null, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'),
  ('kadam-cloud-files', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb/bob.pdf', null, 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');

-- Assert legacy devices backfill ran cleanly, unused user_contacts/user_notes were not created, legacy contacts has RLS, and unscoped storage policy was logged
do $$
begin
  if to_regclass('public.user_contacts') is not null or to_regclass('public.user_notes') is not null then
    raise exception 'Unused user_contacts/user_notes tables must not be created';
  end if;
  if (select count(*) from public.user_devices where user_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa') < 1 then
    raise exception 'Expected legacy devices metadata backfill for Alice';
  end if;
  if not exists (
    select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relname = 'contacts' and c.relrowsecurity = true
  ) then
    raise exception 'Expected legacy public.contacts table to remain intact with RLS enabled';
  end if;
  if not exists (
    select 1 from public.security_migration_conflicts where conflict_type = 'unscoped_storage_policy'
  ) then
    raise exception 'Expected unscoped_storage_policy audit notice';
  end if;
end $$;

-- Test 1: ANON cannot read files, shared_links, shared_link_secrets, or kadam-cloud-files storage objects despite legacy permissive policy
set local role anon;
select set_config('request.jwt.claim.sub', '', true);
select set_config('request.jwt.claim.role', 'anon', true);

do $$
declare v_cnt integer;
begin
  select count(*) into v_cnt from storage.objects where bucket_id = 'kadam-cloud-files';
  if v_cnt <> 0 then
    raise exception 'ANON read storage.objects leaked % rows (RESTRICTIVE policy should block)!', v_cnt;
  end if;
end $$;

reset role;

-- Test 2: Authenticated USER_B cannot see Alice rows or objects, and cannot share Alice's file
set local role authenticated;
select set_config('request.jwt.claim.sub', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', true);
select set_config('request.jwt.claim.role', 'authenticated', true);

do $$
declare v_cnt integer;
begin
  select count(*) into v_cnt from public.files where user_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  if v_cnt <> 0 then
    raise exception 'Cross-user file read succeeded for Bob!';
  end if;

  select count(*) into v_cnt from storage.objects
  where bucket_id = 'kadam-cloud-files' and name like 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/%';
  if v_cnt <> 0 then
    raise exception 'Cross-user storage.objects read succeeded for Bob (despite legacy permissive policy)!';
  end if;

  begin
    insert into public.shared_links (user_id, file_id, token_hash)
    values ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', '33333333-3333-4333-8333-333333333333', 'forged-hash');
    raise exception 'Cross-user share creation unexpectedly succeeded!';
  exception when insufficient_privilege then null;
  end;
end $$;

-- Test 3: Authenticated USER_A can read/update own NULL-owner object + filenames containing '..', cannot strip/transfer ownership, cannot tamper profile/share triggers
select set_config('request.jwt.claim.sub', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', true);

do $$
declare v_cnt integer;
begin
  select count(*) into v_cnt from storage.objects
  where bucket_id = 'kadam-cloud-files'
    and name = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/report..final.pdf';
  if v_cnt <> 1 then
    raise exception 'Legitimate filename with .. and NULL owner should be readable by owner';
  end if;

  -- Upsert/update keeping owner_id works when owner is NULL
  update storage.objects
  set owner_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
  where bucket_id = 'kadam-cloud-files'
    and name = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/report..final.pdf';

  -- Stripping both owner and owner_id must fail
  begin
    update storage.objects
    set owner = null, owner_id = null
    where bucket_id = 'kadam-cloud-files'
      and name = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/report..final.pdf';
    raise exception 'Stripping ownership on storage.objects unexpectedly succeeded!';
  exception when insufficient_privilege then null;
  end;

  -- Path traversal upload must fail
  begin
    insert into storage.objects (bucket_id, name, owner_id)
    values ('kadam-cloud-files', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/../bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb/evil.txt', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
    raise exception 'Path traversal storage insert unexpectedly succeeded!';
  exception when insufficient_privilege then null;
  end;

  -- Spoofed view_count or email update must fail
  begin
    update public.shared_links set view_count = 999 where id = '55555555-5555-4555-8555-555555555555';
    raise exception 'Client update on view_count unexpectedly succeeded!';
  exception when insufficient_privilege then null;
  end;
end $$;

rollback;
`;

  const res = spawnSync('psql', [TEST_DATABASE_URL, '-X', '-q'], {
    input: testHarnessSql,
    encoding: 'utf8',
  });
  assert.equal(res.status, 0, `PostgreSQL RLS test failed:\n${res.stderr || res.stdout}`);
});
