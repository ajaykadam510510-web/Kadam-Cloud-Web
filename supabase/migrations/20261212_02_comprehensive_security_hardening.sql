-- =============================================================================
-- Kadam Cloud Comprehensive Security Hardening Migration (Migration 02)
-- Target Supabase Project Ref: ptwlvtjvmudisxauolzl
-- Storage Bucket: kadam-cloud-files
--
-- IMPORTANT — DO NOT EXECUTE WITHOUT EXPLICIT APPROVAL & BACKUP!
--
-- WHY THIS MIGRATION SUPERSEDES 20261212_p2_p3_security_hardening.sql:
--   1. Audits and drops ALL pre-existing policies on public tables (including any
--      legacy permissive policies that PostgreSQL would OR-combine) via pg_policies,
--      and also inspects/secures legacy tables (contacts, notes, sync_configs)
--      if present on the database.
--   2. Dynamically inspects information_schema.columns on storage.objects before
--      referencing "owner" or "owner_id" (no assumed column names/types).
--   3. Protects privileged columns (profiles.plan_name, profiles.storage_limit_bytes,
--      profiles.email, profiles.id, shared_links.view_count, and *.user_id) via
--      column-level REVOKE/GRANT and BEFORE UPDATE triggers.
--   4. Adds shared_links.token_hash (SHA-256), conditionally detects both legacy
--      "token" and "share_token" columns alongside "token_hash", drops NOT NULL on
--      legacy token / share_token / signed_url columns, checks duplicate normalized
--      tokens across all present token columns before hashing, backfills token_hash
--      safely while preserving existing legacy tokens (Phase 1 compatibility behind
--      owner-only RLS) + encrypted public.shared_link_secrets vault, scrubs leaked
--      static signed_url values, and blocks client mutation of token/share_token/
--      view_count/user_id via trigger.
--   5. Creates persistent, atomic Supabase backing tables and RPCs for device
--      pairing challenges (token_hash only) and rate limiting.
--   6. Adds segment-aware traversal checks allowing legitimate filenames containing
--      ".." (e.g. report..final.pdf) while blocking ../, ./, %2e%2e, %2f, %5c,
--      and inspects ALL storage.objects policies + enforces RESTRICTIVE policies.
--
-- DOCUMENTED EXISTING POLICIES & EFFECT OF CHANGES:
--   - public.profiles: previously had "Profiles: select/insert/update/delete own"
--     without blocking authenticated users from updating plan_name or
--     storage_limit_bytes. Effect: revokes anon access, restricts UPDATE columns,
--     attaches trg_protect_profile_privileged_fields, and syncs verified auth email.
--   - public.folders, files, shared_links, albums, album_items, playlists,
--     playlist_items, user_devices (plus legacy contacts, notes, sync_configs
--     if present): drops any legacy/unknown policies via pg_policies loop, revokes
--     anon, enforces TO authenticated auth.uid() = user_id plus foreign-key
--     ownership checks and immutable user_id triggers.
--   - public.shared_link_secrets: encrypted token vault locked strictly to service_role.
--   - storage.objects (bucket 'kadam-cloud-files'): inspects ALL storage.objects
--     policies (logging any unscoped policies lacking bucket_id filtering into
--     security_migration_conflicts), drops policies targeting kadam-cloud-files,
--     inspects owner/owner_id types, recreates strict TO authenticated
--     SELECT/INSERT/UPDATE(WITH CHECK)/DELETE policies, and adds RESTRICTIVE
--     policies to block bypass by any legacy permissive policy.
--
-- EXECUTION ORDER:
--   0. Fresh project only: apply supabase/schema.sql first (superseded draft
--      20261212_p2_p3_security_hardening.sql must NEVER be executed).
--   1. Backup:
--     pg_dump --schema=public --schema=auth --format=custom \
--       -f kadam_cloud_pre_hardening02_backup.dump "$SUPABASE_DB_URL"
--   2. Read-Only Inspection:
--     Execute supabase/migrations/20261212_02_preflight_readonly_inspection.sql
--     and confirm existing policies, grants, storage owner/owner_id, and whether
--     any duplicate normalized share tokens or unsafe paths exist.
--   3. Resolve Duplicates If Reported:
--     If Step 2 reports duplicate normalized share tokens, manually revoke or
--     rotate duplicates before running Step 4 (this migration aborts cleanly on
--     duplicates without deleting or overwriting rows).
--   4. Atomic Migration Execution:
--     Run this file inside its single BEGIN; ... COMMIT; transaction after
--     explicit production approval.
--   5. Post-Migration Audit:
--     SELECT * FROM public.security_migration_conflicts ORDER BY detected_at DESC;
--     Verify client Web + Android flows (sign-in, upload, update, share, pairing).
-- =============================================================================

begin;

create extension if not exists "pgcrypto";

-- -----------------------------------------------------------------------------
-- 1. Shared Ownership & Privilege Protection Triggers
-- -----------------------------------------------------------------------------
create or replace function public.enforce_immutable_user_id()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_role text := coalesce(current_setting('request.jwt.claim.role', true), auth.role());
begin
  if v_role is distinct from 'service_role' and new.user_id is distinct from old.user_id then
    raise exception 'Ownership column user_id cannot be modified.' using errcode = '42501';
  end if;
  return new;
end;
$$;

-- -----------------------------------------------------------------------------
-- 2. Audit & Drop Pre-Existing Policies Safely on All Public App Tables
-- -----------------------------------------------------------------------------
do $$
declare
  v_table text;
  v_pol record;
  v_app_tables text[] := array[
    'profiles',
    'folders',
    'files',
    'shared_links',
    'shared_link_secrets',
    'albums',
    'album_items',
    'playlists',
    'playlist_items',
    'user_devices',
    'contacts',
    'notes',
    'sync_configs',
    'device_pairing_challenges',
    'security_rate_limits',
    'security_migration_conflicts'
  ];
begin
  foreach v_table in array v_app_tables loop
    if to_regclass(format('public.%I', v_table)) is not null then
      execute format('alter table public.%I enable row level security', v_table);
      execute format('revoke all on table public.%I from public, anon', v_table);
      for v_pol in
        select policyname, cmd, permissive, roles
        from pg_policies
        where schemaname = 'public'
          and tablename = v_table
      loop
        raise notice 'Dropping existing policy % on public.% (cmd=%, permissive=%, roles=%)',
          v_pol.policyname, v_table, v_pol.cmd, v_pol.permissive, v_pol.roles;
        execute format('drop policy if exists %I on public.%I', v_pol.policyname, v_table);
      end loop;
    end if;
  end loop;
end $$;

-- -----------------------------------------------------------------------------
-- 3. Ensure Required Tables & Hardened Columns Exist
-- -----------------------------------------------------------------------------
alter table public.profiles
  add column if not exists full_name text not null default '',
  add column if not exists avatar_path text,
  -- Add canonical billing columns nullable first so legacy values can be copied
  -- before defaults are applied (otherwise a default would mask paid quotas).
  add column if not exists plan_name text,
  add column if not exists storage_limit_bytes bigint,
  add column if not exists default_view text not null default 'list',
  add column if not exists birth_day text not null default '',
  add column if not exists birth_month text not null default '',
  add column if not exists birth_year text not null default '',
  add column if not exists country text not null default 'India',
  add column if not exists updated_at timestamptz not null default now();

do $$
begin
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'profiles' and column_name = 'display_name'
  ) then
    execute $q$
      update public.profiles
      set full_name = coalesce(nullif(full_name, ''), nullif(display_name, ''), '')
      where full_name = ''
    $q$;
  end if;

  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'profiles' and column_name = 'plan'
  ) then
    execute $q$
      update public.profiles
      set plan_name = coalesce(nullif(plan_name, ''), nullif(plan, ''), 'Free')
      where plan_name is null or plan_name = ''
    $q$;
  end if;

  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'profiles' and column_name = 'storage_quota_bytes'
  ) then
    execute $q$
      update public.profiles
      set storage_limit_bytes = coalesce(storage_limit_bytes, storage_quota_bytes, 21474836480)
      where storage_limit_bytes is null
    $q$;
  end if;

  update public.profiles set plan_name = 'Free' where plan_name is null or plan_name = '';
  update public.profiles set storage_limit_bytes = 21474836480 where storage_limit_bytes is null;
end $$;

alter table public.profiles
  alter column plan_name set default 'Free',
  alter column plan_name set not null,
  alter column storage_limit_bytes set default 21474836480,
  alter column storage_limit_bytes set not null;

-- Keep the Android app's legacy read columns in sync with the canonical Web
-- billing columns. Only service_role may change billing fields.
create or replace function public.sync_profile_legacy_billing_fields()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_role text := coalesce(current_setting('request.jwt.claim.role', true), auth.role());
  v_new jsonb := to_jsonb(new);
  v_old jsonb;
begin
  if v_role = 'service_role' then
    if tg_op = 'UPDATE' then
      v_old := to_jsonb(old);
      if v_new->>'plan_name' is distinct from v_old->>'plan_name' then
        v_new := jsonb_set(v_new, '{plan}', coalesce(to_jsonb(v_new->>'plan_name'), 'null'::jsonb), true);
      elsif v_new->>'plan' is distinct from v_old->>'plan' then
        v_new := jsonb_set(v_new, '{plan_name}', coalesce(to_jsonb(v_new->>'plan'), 'null'::jsonb), true);
      end if;
      if v_new->>'storage_limit_bytes' is distinct from v_old->>'storage_limit_bytes' then
        v_new := jsonb_set(v_new, '{storage_quota_bytes}', coalesce(to_jsonb(v_new->>'storage_limit_bytes'), 'null'::jsonb), true);
      elsif v_new->>'storage_quota_bytes' is distinct from v_old->>'storage_quota_bytes' then
        v_new := jsonb_set(v_new, '{storage_limit_bytes}', coalesce(to_jsonb(v_new->>'storage_quota_bytes'), 'null'::jsonb), true);
      end if;
    else
      if coalesce(v_new->>'plan_name', 'Free') = 'Free' and coalesce(v_new->>'plan', 'Free') <> 'Free' then
        v_new := jsonb_set(v_new, '{plan_name}', to_jsonb(v_new->>'plan'), true);
      else
        v_new := jsonb_set(v_new, '{plan}', coalesce(to_jsonb(v_new->>'plan_name'), 'null'::jsonb), true);
      end if;
      if coalesce(v_new->>'storage_limit_bytes', '21474836480') = '21474836480'
         and coalesce(v_new->>'storage_quota_bytes', '21474836480') <> '21474836480' then
        v_new := jsonb_set(v_new, '{storage_limit_bytes}', to_jsonb(v_new->>'storage_quota_bytes'), true);
      else
        v_new := jsonb_set(v_new, '{storage_quota_bytes}', coalesce(to_jsonb(v_new->>'storage_limit_bytes'), 'null'::jsonb), true);
      end if;
    end if;
    new := jsonb_populate_record(new, v_new);
  end if;
  return new;
end;
$$;
drop trigger if exists trg_sync_profile_legacy_billing_fields on public.profiles;
create trigger trg_sync_profile_legacy_billing_fields
  before insert or update on public.profiles
  for each row execute procedure public.sync_profile_legacy_billing_fields();

create table if not exists public.user_devices (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  folder_id uuid references public.folders(id) on delete set null,
  name text not null default 'Device',
  platform text not null default 'android' check (platform in ('android', 'desktop', 'ios', 'tablet')),
  kind text not null default 'backup' check (kind in ('backup', 'sync')),
  status text not null default 'active' check (status in ('active', 'attention', 'paused', 'disconnected')),
  folder_ids jsonb not null default '[]'::jsonb,
  folder_statuses jsonb not null default '{}'::jsonb,
  folder_kinds jsonb not null default '{}'::jsonb,
  attention_note text,
  device_model text,
  android_version text,
  device_identifier text,
  paired_at timestamptz,
  last_seen_at timestamptz,
  last_backup_at timestamptz,
  last_sync_at timestamptz,
  backup_config jsonb,
  sync_configs jsonb not null default '[]'::jsonb,
  backup_history jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_user_devices_user on public.user_devices(user_id, created_at desc);

-- Non-destructive backfill from legacy auth.users.raw_user_meta_data
update public.profiles p
set
  birth_day = case when coalesce(p.birth_day, '') = '' and coalesce(u.raw_user_meta_data->>'birth_day', '') <> '' then u.raw_user_meta_data->>'birth_day' else p.birth_day end,
  birth_month = case when coalesce(p.birth_month, '') = '' and coalesce(u.raw_user_meta_data->>'birth_month', '') <> '' then u.raw_user_meta_data->>'birth_month' else p.birth_month end,
  birth_year = case when coalesce(p.birth_year, '') = '' and coalesce(u.raw_user_meta_data->>'birth_year', '') <> '' then u.raw_user_meta_data->>'birth_year' else p.birth_year end,
  country = case when coalesce(p.country, 'India') = 'India' and coalesce(u.raw_user_meta_data->>'country', '') <> '' then u.raw_user_meta_data->>'country' else p.country end,
  updated_at = now()
from auth.users u
where u.id = p.id;

-- Idempotent, non-overwriting backfill for user_devices from legacy auth.users.raw_user_meta_data
-- Uses deterministic md5-based UUIDs for legacy non-UUID items and checks existing rows so re-runs never duplicate or overwrite data.
insert into public.user_devices (
  id,
  user_id,
  folder_id,
  name,
  platform,
  kind,
  status,
  folder_ids,
  folder_statuses,
  folder_kinds,
  attention_note,
  device_model,
  android_version,
  device_identifier,
  paired_at,
  last_seen_at,
  last_backup_at,
  last_sync_at,
  backup_config,
  sync_configs,
  backup_history,
  created_at,
  updated_at
)
select
  case
    when (elem->>'id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      then (elem->>'id')::uuid
    else md5(u.id::text || ':device:' || coalesce(nullif(elem->>'id', ''), elem::text))::uuid
  end,
  u.id,
  case
    when (elem->>'folderId') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      and exists (
        select 1
        from public.folders d
        where d.id = (elem->>'folderId')::uuid
          and d.user_id = u.id
      )
      then (elem->>'folderId')::uuid
    else null
  end,
  left(coalesce(nullif(elem->>'name', ''), 'Device'), 120),
  case
    when (elem->>'platform') in ('android', 'desktop', 'ios', 'tablet')
      then elem->>'platform'
    else 'android'
  end,
  case
    when (elem->>'kind') = 'sync' then 'sync'
    else 'backup'
  end,
  case
    when (elem->>'status') in ('active', 'attention', 'paused', 'disconnected')
      then elem->>'status'
    else 'active'
  end,
  case when jsonb_typeof(elem->'folderIds') = 'array' then elem->'folderIds' else '[]'::jsonb end,
  case when jsonb_typeof(elem->'folderStatuses') = 'object' then elem->'folderStatuses' else '{}'::jsonb end,
  case when jsonb_typeof(elem->'folderKinds') = 'object' then elem->'folderKinds' else '{}'::jsonb end,
  nullif(elem->>'attentionNote', ''),
  nullif(elem->>'deviceModel', ''),
  nullif(elem->>'androidVersion', ''),
  nullif(elem->>'deviceIdentifier', ''),
  case when coalesce(elem->>'pairedAt', '') ~ '^\d{4}-\d{2}-\d{2}' then (elem->>'pairedAt')::timestamptz else null end,
  case when coalesce(elem->>'lastSeenAt', '') ~ '^\d{4}-\d{2}-\d{2}' then (elem->>'lastSeenAt')::timestamptz else null end,
  case when coalesce(elem->>'lastBackupAt', '') ~ '^\d{4}-\d{2}-\d{2}' then (elem->>'lastBackupAt')::timestamptz else null end,
  case when coalesce(elem->>'lastSyncAt', '') ~ '^\d{4}-\d{2}-\d{2}' then (elem->>'lastSyncAt')::timestamptz else null end,
  case when jsonb_typeof(elem->'backupConfig') = 'object' then elem->'backupConfig' else null end,
  case when jsonb_typeof(elem->'syncConfigs') = 'array' then elem->'syncConfigs' else '[]'::jsonb end,
  case when jsonb_typeof(elem->'backupHistory') = 'array' then elem->'backupHistory' else '[]'::jsonb end,
  case when coalesce(elem->>'createdAt', '') ~ '^\d{4}-\d{2}-\d{2}' then (elem->>'createdAt')::timestamptz else now() end,
  case when coalesce(elem->>'updatedAt', '') ~ '^\d{4}-\d{2}-\d{2}' then (elem->>'updatedAt')::timestamptz else now() end
from auth.users u,
lateral jsonb_array_elements(
  case
    when jsonb_typeof(u.raw_user_meta_data->'devices') = 'array'
      then u.raw_user_meta_data->'devices'
    else '[]'::jsonb
  end
) as elem
where not exists (
  select 1
  from public.user_devices ud
  where ud.user_id = u.id
    and (
      (coalesce(elem->>'deviceIdentifier', '') <> '' and ud.device_identifier = elem->>'deviceIdentifier')
      or (
        ud.name = left(coalesce(nullif(elem->>'name', ''), 'Device'), 120)
        and coalesce(ud.paired_at::text, '') = coalesce(elem->>'pairedAt', '')
      )
    )
)
on conflict (id) do nothing;

-- -----------------------------------------------------------------------------
-- 4. Profiles: Column-Level Privileges & Privileged-Field Trigger
-- -----------------------------------------------------------------------------
alter table public.profiles enable row level security;
revoke all on table public.profiles from public, anon, authenticated;
grant select, delete on table public.profiles to authenticated;
revoke insert on table public.profiles from authenticated;
grant insert (id, email, full_name, avatar_path, default_view, birth_day, birth_month, birth_year, country, updated_at)
  on table public.profiles to authenticated;
grant update (full_name, avatar_path, default_view, birth_day, birth_month, birth_year, country, updated_at)
  on table public.profiles to authenticated;

create or replace function public.protect_profile_privileged_fields()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_role text := coalesce(current_setting('request.jwt.claim.role', true), auth.role());
begin
  if v_role is distinct from 'service_role' and v_role is distinct from 'supabase_auth_admin' then
    if new.id is distinct from old.id then
      raise exception 'Profile id cannot be modified.' using errcode = '42501';
    end if;
    if new.email is distinct from old.email then
      raise exception 'Profile email must be updated through verified auth flow.' using errcode = '42501';
    end if;
    if new.plan_name is distinct from old.plan_name
       or new.storage_limit_bytes is distinct from old.storage_limit_bytes then
      raise exception 'Billing plan and storage quota cannot be modified by client users.' using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_protect_profile_privileged_fields on public.profiles;
create trigger trg_protect_profile_privileged_fields
  before update on public.profiles
  for each row execute procedure public.protect_profile_privileged_fields();

-- Keep profiles.email automatically synchronized when Supabase Auth email changes
create or replace function public.sync_profile_email_from_auth_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.email is not null then
    update public.profiles
    set email = new.email,
        updated_at = now()
    where id = new.id
      and email is distinct from new.email;
  end if;
  return new;
end;
$$;

do $$
begin
  execute 'drop trigger if exists on_auth_user_email_updated on auth.users';
  execute 'create trigger on_auth_user_email_updated after insert or update of email on auth.users for each row execute procedure public.sync_profile_email_from_auth_user()';
exception
  when insufficient_privilege then
    raise notice 'Skipped auth.users email sync trigger due to insufficient_privilege; server /api/auth/session handles email sync.';
end $$;

-- Never trust a client-supplied profile email. Resolve it from the authenticated
-- Auth user on INSERT; the auth.users trigger above keeps it synchronized later.
create or replace function public.set_profile_email_from_auth_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_role text := coalesce(current_setting('request.jwt.claim.role', true), auth.role());
begin
  if v_role is distinct from 'service_role' then
    select u.email into new.email
    from auth.users u
    where u.id = new.id;
    if not found then
      raise exception 'Profile must reference an existing authenticated user.' using errcode = '23503';
    end if;
  end if;
  return new;
end;
$$;

revoke all on function public.set_profile_email_from_auth_user() from public, anon, authenticated;
drop trigger if exists trg_set_profile_email_from_auth_user on public.profiles;
create trigger trg_set_profile_email_from_auth_user
  before insert on public.profiles
  for each row execute procedure public.set_profile_email_from_auth_user();

create policy "Profiles: select own"
  on public.profiles for select to authenticated using (auth.uid() = id);

create policy "Profiles: insert own"
  on public.profiles for insert to authenticated
  with check (
    auth.uid() = id
    and plan_name = 'Free'
    and storage_limit_bytes = 21474836480
    and (
      avatar_path is null
      or (
        not (avatar_path ~* '(^|/)(\.|%2e){1,2}(/|$)')
        and not (avatar_path ~* '%2f|%5c')
        and left(avatar_path, 1) <> '/'
        and position(chr(92) in avatar_path) = 0
        and avatar_path like (auth.uid()::text || '/avatars/%')
      )
    )
  );

create policy "Profiles: update own"
  on public.profiles for update to authenticated
  using (auth.uid() = id)
  with check (
    auth.uid() = id
    and (
      avatar_path is null
      or (
        not (avatar_path ~* '(^|/)(\.|%2e){1,2}(/|$)')
        and not (avatar_path ~* '%2f|%5c')
        and left(avatar_path, 1) <> '/'
        and position(chr(92) in avatar_path) = 0
        and avatar_path like (auth.uid()::text || '/avatars/%')
      )
    )
  );

create policy "Profiles: delete own"
  on public.profiles for delete to authenticated using (auth.uid() = id);

-- -----------------------------------------------------------------------------
-- 5. Folders, Files, Albums, Album Items, Playlists, Playlist Items Policies
-- -----------------------------------------------------------------------------
grant select, insert, update, delete on table public.folders to authenticated;
drop trigger if exists trg_folders_immutable_user on public.folders;
create trigger trg_folders_immutable_user
  before update on public.folders for each row execute procedure public.enforce_immutable_user_id();

create policy "Folders: select own" on public.folders for select to authenticated using (auth.uid() = user_id);
create policy "Folders: insert own" on public.folders for insert to authenticated with check (
  auth.uid() = user_id
  and (parent_id is null or exists (select 1 from public.folders p where p.id = folders.parent_id and p.user_id = auth.uid()))
);
create policy "Folders: update own" on public.folders for update to authenticated
  using (auth.uid() = user_id)
  with check (
    auth.uid() = user_id
    and (parent_id is null or exists (select 1 from public.folders p where p.id = folders.parent_id and p.user_id = auth.uid()))
  );
create policy "Folders: delete own" on public.folders for delete to authenticated using (auth.uid() = user_id);

grant select, insert, update, delete on table public.files to authenticated;
drop trigger if exists trg_files_immutable_user on public.files;
create trigger trg_files_immutable_user
  before update on public.files for each row execute procedure public.enforce_immutable_user_id();

create policy "Files: select own" on public.files for select to authenticated using (auth.uid() = user_id);
create policy "Files: insert own" on public.files for insert to authenticated with check (
  auth.uid() = user_id
  and not (files.storage_path ~* '(^|/)(\.|%2e){1,2}(/|$)')
  and not (files.storage_path ~* '%2f|%5c')
  and left(files.storage_path, 1) <> '/'
  and position(chr(92) in files.storage_path) = 0
  and split_part(regexp_replace(files.storage_path, '^kadam-cloud-files/', ''), '/', 1) = auth.uid()::text
  and nullif(split_part(regexp_replace(files.storage_path, '^kadam-cloud-files/', ''), '/', 2), '') is not null
  and (folder_id is null or exists (select 1 from public.folders d where d.id = files.folder_id and d.user_id = auth.uid()))
);
create policy "Files: update own" on public.files for update to authenticated
  using (auth.uid() = user_id)
  with check (
    auth.uid() = user_id
    and not (files.storage_path ~* '(^|/)(\.|%2e){1,2}(/|$)')
    and not (files.storage_path ~* '%2f|%5c')
    and left(files.storage_path, 1) <> '/'
    and position(chr(92) in files.storage_path) = 0
    and split_part(regexp_replace(files.storage_path, '^kadam-cloud-files/', ''), '/', 1) = auth.uid()::text
    and nullif(split_part(regexp_replace(files.storage_path, '^kadam-cloud-files/', ''), '/', 2), '') is not null
    and (folder_id is null or exists (select 1 from public.folders d where d.id = files.folder_id and d.user_id = auth.uid()))
  );
create policy "Files: delete own" on public.files for delete to authenticated using (auth.uid() = user_id);

-- Existing Kadam Cloud databases may predate the optional album cover column.
alter table public.albums
  add column if not exists cover_file_id uuid references public.files(id) on delete set null;
grant select, insert, update, delete on table public.albums to authenticated;
drop trigger if exists trg_albums_immutable_user on public.albums;
create trigger trg_albums_immutable_user
  before update on public.albums for each row execute procedure public.enforce_immutable_user_id();

create policy "Albums: select own" on public.albums for select to authenticated using (auth.uid() = user_id);
create policy "Albums: insert own" on public.albums for insert to authenticated with check (
  auth.uid() = user_id
  and (cover_file_id is null or exists (select 1 from public.files f where f.id = albums.cover_file_id and f.user_id = auth.uid()))
);
create policy "Albums: update own" on public.albums for update to authenticated
  using (auth.uid() = user_id)
  with check (
    auth.uid() = user_id
    and (cover_file_id is null or exists (select 1 from public.files f where f.id = albums.cover_file_id and f.user_id = auth.uid()))
  );
create policy "Albums: delete own" on public.albums for delete to authenticated using (auth.uid() = user_id);

alter table public.album_items add column if not exists position integer not null default 0;
create index if not exists idx_album_items_order on public.album_items(album_id, position, created_at);
grant select, insert, update, delete on table public.album_items to authenticated;
drop trigger if exists trg_album_items_immutable_user on public.album_items;
create trigger trg_album_items_immutable_user
  before update on public.album_items for each row execute procedure public.enforce_immutable_user_id();

create policy "Album items: select own" on public.album_items for select to authenticated using (auth.uid() = user_id);
create policy "Album items: insert own" on public.album_items for insert to authenticated with check (
  auth.uid() = user_id
  and exists (select 1 from public.albums a where a.id = album_items.album_id and a.user_id = auth.uid())
  and exists (select 1 from public.files f where f.id = album_items.file_id and f.user_id = auth.uid())
);
create policy "Album items: update own" on public.album_items for update to authenticated
  using (auth.uid() = user_id)
  with check (
    auth.uid() = user_id
    and exists (select 1 from public.albums a where a.id = album_items.album_id and a.user_id = auth.uid())
    and exists (select 1 from public.files f where f.id = album_items.file_id and f.user_id = auth.uid())
  );
create policy "Album items: delete own" on public.album_items for delete to authenticated using (auth.uid() = user_id);

-- Create Web playlist tables when upgrading databases that only had Android's
-- albums(kind = 'playlist') representation. Existing Android rows are untouched.
create table if not exists public.playlists (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null,
  description text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.playlist_items (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  playlist_id uuid not null references public.playlists(id) on delete cascade,
  file_id uuid not null references public.files(id) on delete cascade,
  position integer not null default 0,
  created_at timestamptz not null default now(),
  unique (playlist_id, file_id)
);
create index if not exists idx_playlist_items_order
  on public.playlist_items(playlist_id, position, created_at);
grant select, insert, update, delete on table public.playlists to authenticated;
drop trigger if exists trg_playlists_immutable_user on public.playlists;
create trigger trg_playlists_immutable_user
  before update on public.playlists for each row execute procedure public.enforce_immutable_user_id();

create policy "Playlists: select own" on public.playlists for select to authenticated using (auth.uid() = user_id);
create policy "Playlists: insert own" on public.playlists for insert to authenticated with check (auth.uid() = user_id);
create policy "Playlists: update own" on public.playlists for update to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "Playlists: delete own" on public.playlists for delete to authenticated using (auth.uid() = user_id);

alter table public.playlist_items add column if not exists position integer not null default 0;
create index if not exists idx_playlist_items_order on public.playlist_items(playlist_id, position, created_at);
grant select, insert, update, delete on table public.playlist_items to authenticated;
drop trigger if exists trg_playlist_items_immutable_user on public.playlist_items;
create trigger trg_playlist_items_immutable_user
  before update on public.playlist_items for each row execute procedure public.enforce_immutable_user_id();

create policy "Playlist items: select own" on public.playlist_items for select to authenticated using (auth.uid() = user_id);
create policy "Playlist items: insert own" on public.playlist_items for insert to authenticated with check (
  auth.uid() = user_id
  and exists (select 1 from public.playlists p where p.id = playlist_items.playlist_id and p.user_id = auth.uid())
  and exists (select 1 from public.files f where f.id = playlist_items.file_id and f.user_id = auth.uid())
);
create policy "Playlist items: update own" on public.playlist_items for update to authenticated
  using (auth.uid() = user_id)
  with check (
    auth.uid() = user_id
    and exists (select 1 from public.playlists p where p.id = playlist_items.playlist_id and p.user_id = auth.uid())
    and exists (select 1 from public.files f where f.id = playlist_items.file_id and f.user_id = auth.uid())
  );
create policy "Playlist items: delete own" on public.playlist_items for delete to authenticated using (auth.uid() = user_id);

-- -----------------------------------------------------------------------------
-- 6. Shared Links: Schema-Safe Compatibility, Duplicate Detection, Hashing & RLS
-- -----------------------------------------------------------------------------
-- Pre-create non-destructive migration conflict report table (service_role only)
create table if not exists public.security_migration_conflicts (
  id uuid primary key default gen_random_uuid(),
  migration_name text not null default '20261212_02_comprehensive_security_hardening',
  conflict_type text not null,
  table_name text not null,
  record_id text,
  user_id uuid,
  detail text not null,
  resolution_hint text not null,
  detected_at timestamptz not null default now()
);
alter table public.security_migration_conflicts enable row level security;
revoke all on table public.security_migration_conflicts from public, anon, authenticated;
grant all on table public.security_migration_conflicts to service_role;

do $$
declare
  v_had_is_public boolean;
  v_has_public_col boolean;
  v_has_is_active_col boolean;
  v_has_token_col boolean;
  v_has_share_token_col boolean;
  v_has_signed_url_col boolean;
  v_hash_expr text;
  v_dup record;
  v_dup_count integer := 0;
  v_dup_summary text := '';
begin
  select exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'shared_links' and column_name = 'is_public'
  ) into v_had_is_public;

  select exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'shared_links' and column_name = 'public'
  ) into v_has_public_col;

  select exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'shared_links' and column_name = 'is_active'
  ) into v_has_is_active_col;

  select exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'shared_links' and column_name = 'token'
  ) into v_has_token_col;

  select exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'shared_links' and column_name = 'share_token'
  ) into v_has_share_token_col;

  select exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'shared_links' and column_name = 'signed_url'
  ) into v_has_signed_url_col;

  -- Safely add required canonical columns without overwriting existing legacy columns (e.g., item_name, signed_url, share_token, token)
  execute '
    alter table public.shared_links
      add column if not exists token_hash text,
      add column if not exists is_public boolean not null default true,
      add column if not exists expires_at timestamptz,
      add column if not exists view_count integer not null default 0
  ';

  -- Preserve visibility from legacy "public" or "is_active" columns when "is_public" is newly introduced
  if not v_had_is_public then
    if v_has_public_col then
      execute 'update public.shared_links set is_public = coalesce(public, true) where public is not null';
    elsif v_has_is_active_col then
      execute 'update public.shared_links set is_public = coalesce(is_active, true) where is_active is not null';
    end if;
  end if;

  if v_has_public_col then
    execute 'alter table public.shared_links alter column public set default true';
  end if;
  if v_has_is_active_col then
    execute 'alter table public.shared_links alter column is_active set default true';
  end if;

  -- Detect duplicate normalized tokens across token_hash, token, and share_token BEFORE hashing or creating idx_shared_links_token_hash.
  -- Never silently delete or overwrite conflicting rows.
  v_hash_expr := 'nullif(trim(token_hash), '''')';
  if v_has_token_col then
    v_hash_expr := v_hash_expr || ', case when token is not null and trim(token) <> '''' then encode(sha256(convert_to(trim(token), ''UTF8'')), ''hex'') else null end';
  end if;
  if v_has_share_token_col then
    v_hash_expr := v_hash_expr || ', case when share_token is not null and trim(share_token) <> '''' then encode(sha256(convert_to(trim(share_token), ''UTF8'')), ''hex'') else null end';
  end if;

  for v_dup in
    execute format($q$
      with candidates as (
        select
          id,
          user_id,
          coalesce(%s) as norm_hash
        from public.shared_links
      )
      select
        norm_hash,
        count(*) as row_count,
        string_agg(id::text, ', ' order by id::text) as conflict_ids,
        string_agg(coalesce(user_id::text, 'null'), ', ' order by id::text) as conflict_users
      from candidates
      where norm_hash is not null
      group by norm_hash
      having count(*) > 1
    $q$, v_hash_expr)
  loop
    v_dup_count := v_dup_count + 1;
    v_dup_summary := v_dup_summary
      || format('[hash_prefix=%s count=%s ids=(%s) users=(%s)] ',
                left(v_dup.norm_hash, 12), v_dup.row_count, v_dup.conflict_ids, v_dup.conflict_users);
    raise notice 'Duplicate normalized share token conflict: hash_prefix=%, count=%, row_ids=%, user_ids=%',
      left(v_dup.norm_hash, 12), v_dup.row_count, v_dup.conflict_ids, v_dup.conflict_users;
  end loop;

  if v_dup_count > 0 then
    raise exception 'Migration 02 aborted before creating unique index: detected % duplicate normalized share token group(s) in public.shared_links. Conflicting records were NOT deleted or overwritten: %. Review and revoke/rotate duplicate rows manually, then re-run.',
      v_dup_count, trim(v_dup_summary);
  end if;

  -- Phase 1 Safe Migration Strategy (backward-compatible & non-breaking):
  -- Backfill token_hash from any existing plaintext token or share_token while PRESERVING
  -- existing legacy token values in shared_links (now protected by owner-only RLS + anon revoke)
  -- so legacy Android/Web URLs remain recoverable without breaking distributed links.
  if v_has_token_col then
    execute 'alter table public.shared_links alter column token drop not null';
    execute $q$
      update public.shared_links
      set token_hash = encode(sha256(convert_to(trim(token), 'UTF8')), 'hex')
      where token is not null
        and trim(token) <> ''
        and nullif(trim(token_hash), '') is null
    $q$;
  end if;

  if v_has_share_token_col then
    execute 'alter table public.shared_links alter column share_token drop not null';
    execute $q$
      update public.shared_links
      set token_hash = encode(sha256(convert_to(trim(share_token), 'UTF8')), 'hex')
      where share_token is not null
        and trim(share_token) <> ''
        and nullif(trim(token_hash), '') is null
    $q$;
  end if;

  -- Always clear static signed_url values so paused/revoked/expired links cannot be
  -- bypassed via leaked pre-signed Storage URLs; backend issues short-lived 900s URLs.
  if v_has_signed_url_col then
    execute 'alter table public.shared_links alter column signed_url drop not null';
    execute $q$
      update public.shared_links
      set signed_url = null
      where signed_url is not null
    $q$;
  end if;
end $$;

create unique index if not exists idx_shared_links_token_hash
  on public.shared_links(token_hash) where token_hash is not null;

-- Encrypted server-only secret vault so owners keep permanent recoverable URLs across page reloads
create table if not exists public.shared_link_secrets (
  link_id uuid primary key references public.shared_links(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  token_ciphertext text not null,
  updated_at timestamptz not null default now()
);
create index if not exists idx_shared_link_secrets_user on public.shared_link_secrets(user_id);
alter table public.shared_link_secrets enable row level security;
revoke all on table public.shared_link_secrets from public, anon, authenticated;
grant all on table public.shared_link_secrets to service_role;

create or replace function public.protect_shared_link_columns()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_role text := coalesce(current_setting('request.jwt.claim.role', true), auth.role());
begin
  if v_role is distinct from 'service_role' and v_role is distinct from 'supabase_auth_admin' then
    if new.user_id is distinct from old.user_id then
      raise exception 'Ownership column user_id cannot be modified.' using errcode = '42501';
    end if;
    if new.view_count is distinct from old.view_count then
      raise exception 'Share link view_count cannot be modified by clients.' using errcode = '42501';
    end if;
    if (to_jsonb(new)->>'token') is distinct from (to_jsonb(old)->>'token')
       or (to_jsonb(new)->>'share_token') is distinct from (to_jsonb(old)->>'share_token') then
      raise exception 'Legacy share link token column cannot be modified by clients.' using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_protect_shared_link_columns on public.shared_links;
create trigger trg_protect_shared_link_columns
  before update on public.shared_links
  for each row execute procedure public.protect_shared_link_columns();

create or replace function public.increment_share_view_count(p_link_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.shared_links
  set view_count = coalesce(view_count, 0) + 1
  where id = p_link_id;
end;
$$;
revoke all on function public.increment_share_view_count(uuid) from public, anon, authenticated;
grant execute on function public.increment_share_view_count(uuid) to service_role;

revoke all on table public.shared_links from public, anon, authenticated;
grant select, delete on table public.shared_links to authenticated;
grant insert (user_id, file_id, folder_id, token_hash, is_public, expires_at) on table public.shared_links to authenticated;
do $$
begin
  if exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'shared_links' and column_name = 'item_name') then
    execute 'grant insert (item_name) on table public.shared_links to authenticated';
  end if;
  if exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'shared_links' and column_name = 'allow_download') then
    execute 'grant insert (allow_download) on table public.shared_links to authenticated';
  end if;
end $$;
grant update (is_public, expires_at, token_hash) on table public.shared_links to authenticated;

do $$
begin
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'shared_links' and column_name = 'public'
  ) then
    execute 'grant update (public) on table public.shared_links to authenticated';
  end if;
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'shared_links' and column_name = 'is_active'
  ) then
    execute 'grant update (is_active) on table public.shared_links to authenticated';
  end if;
end $$;

create policy "Shared links: select own"
  on public.shared_links for select to authenticated using (auth.uid() = user_id);

create policy "Shared links: insert own"
  on public.shared_links for insert to authenticated
  with check (
    auth.uid() = user_id
    and coalesce(view_count, 0) = 0
    and (
      (file_id is not null and folder_id is null and exists (select 1 from public.files f where f.id = shared_links.file_id and f.user_id = auth.uid()))
      or
      (folder_id is not null and file_id is null and exists (select 1 from public.folders d where d.id = shared_links.folder_id and d.user_id = auth.uid()))
    )
  );

create policy "Shared links: update own"
  on public.shared_links for update to authenticated
  using (auth.uid() = user_id)
  with check (
    auth.uid() = user_id
    and (
      (file_id is not null and folder_id is null and exists (select 1 from public.files f where f.id = shared_links.file_id and f.user_id = auth.uid()))
      or
      (folder_id is not null and file_id is null and exists (select 1 from public.folders d where d.id = shared_links.folder_id and d.user_id = auth.uid()))
    )
  );

create policy "Shared links: delete own"
  on public.shared_links for delete to authenticated using (auth.uid() = user_id);

-- -----------------------------------------------------------------------------
-- 7. User Devices + Any Existing Legacy Tables
-- -----------------------------------------------------------------------------
alter table public.user_devices enable row level security;
revoke all on table public.user_devices from public, anon;
grant select, insert, update, delete on table public.user_devices to authenticated;
drop trigger if exists trg_user_devices_immutable_user on public.user_devices;
create trigger trg_user_devices_immutable_user
  before update on public.user_devices for each row execute procedure public.enforce_immutable_user_id();

create policy "User devices: select own" on public.user_devices for select to authenticated using (auth.uid() = user_id);
create policy "User devices: insert own" on public.user_devices for insert to authenticated with check (
  auth.uid() = user_id
  and (folder_id is null or exists (select 1 from public.folders d where d.id = user_devices.folder_id and d.user_id = auth.uid()))
);
create policy "User devices: update own" on public.user_devices for update to authenticated
  using (auth.uid() = user_id)
  with check (
    auth.uid() = user_id
    and (folder_id is null or exists (select 1 from public.folders d where d.id = user_devices.folder_id and d.user_id = auth.uid()))
  );
create policy "User devices: delete own" on public.user_devices for delete to authenticated using (auth.uid() = user_id);

-- Protect legacy public.contacts, public.notes, and public.sync_configs if present in live DB
do $$
declare
  v_legacy text;
begin
  foreach v_legacy in array array['contacts', 'notes', 'sync_configs'] loop
    if to_regclass(format('public.%I', v_legacy)) is not null then
      if exists (
        select 1 from information_schema.columns
        where table_schema = 'public' and table_name = v_legacy and column_name = 'user_id'
      ) then
        execute format('grant select, insert, update, delete on table public.%I to authenticated', v_legacy);
        execute format('drop trigger if exists trg_%I_immutable_user on public.%I', v_legacy, v_legacy);
        execute format('create trigger trg_%I_immutable_user before update on public.%I for each row execute procedure public.enforce_immutable_user_id()', v_legacy, v_legacy);
        execute format('create policy %I on public.%I for select to authenticated using (auth.uid() = user_id)', v_legacy || ': select own', v_legacy);
        execute format('create policy %I on public.%I for insert to authenticated with check (auth.uid() = user_id)', v_legacy || ': insert own', v_legacy);
        execute format('create policy %I on public.%I for update to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id)', v_legacy || ': update own', v_legacy);
        execute format('create policy %I on public.%I for delete to authenticated using (auth.uid() = user_id)', v_legacy || ': delete own', v_legacy);
      else
        raise notice 'Legacy table public.% exists without user_id column; keeping default-deny RLS.', v_legacy;
      end if;
    end if;
  end loop;
end $$;

-- -----------------------------------------------------------------------------
-- 8. Persistent Pairing Challenges & Atomic Rate Limiting
-- -----------------------------------------------------------------------------
create table if not exists public.device_pairing_challenges (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  code text not null unique,
  token_hash text not null,
  expires_at timestamptz not null,
  consumed_at timestamptz,
  paired_device jsonb,
  created_at timestamptz not null default now()
);
create index if not exists idx_device_pairing_user_created on public.device_pairing_challenges(user_id, created_at desc);
create index if not exists idx_device_pairing_expires on public.device_pairing_challenges(expires_at);
alter table public.device_pairing_challenges enable row level security;
revoke all on table public.device_pairing_challenges from public, anon, authenticated;
grant all on table public.device_pairing_challenges to service_role;

create policy "Device pairing: select own"
  on public.device_pairing_challenges for select
  to authenticated
  using (auth.uid() = user_id);

create or replace function public.confirm_device_pairing(
  p_user_id uuid,
  p_code text,
  p_token_hash text,
  p_paired_device jsonb
)
returns table (
  outcome text,
  challenge_id uuid,
  expires_at timestamptz,
  paired_device jsonb
)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.device_pairing_challenges%rowtype;
begin
  select * into v_row
  from public.device_pairing_challenges
  where code = upper(trim(p_code))
  for update;

  if not found then
    return query select 'not_found'::text, null::uuid, null::timestamptz, null::jsonb;
    return;
  end if;

  if v_row.user_id <> p_user_id then
    return query select 'forbidden_owner'::text, v_row.id, v_row.expires_at, null::jsonb;
    return;
  end if;

  if v_row.consumed_at is not null then
    return query select 'already_consumed'::text, v_row.id, v_row.expires_at, null::jsonb;
    return;
  end if;

  if v_row.expires_at <= now() then
    return query select 'expired'::text, v_row.id, v_row.expires_at, null::jsonb;
    return;
  end if;

  if v_row.token_hash <> p_token_hash then
    return query select 'invalid_token'::text, v_row.id, v_row.expires_at, null::jsonb;
    return;
  end if;

  update public.device_pairing_challenges
  set consumed_at = now(),
      paired_device = p_paired_device
  where id = v_row.id
    and consumed_at is null;

  if not found then
    return query select 'already_consumed'::text, v_row.id, v_row.expires_at, null::jsonb;
    return;
  end if;

  return query select 'confirmed'::text, v_row.id, v_row.expires_at, p_paired_device;
end;
$$;
revoke all on function public.confirm_device_pairing(uuid, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.confirm_device_pairing(uuid, text, text, jsonb) to service_role;

create table if not exists public.security_rate_limits (
  bucket_key text primary key,
  count integer not null default 0,
  reset_at timestamptz not null,
  updated_at timestamptz not null default now()
);
create index if not exists idx_security_rate_limits_reset on public.security_rate_limits(reset_at);
alter table public.security_rate_limits enable row level security;
revoke all on table public.security_rate_limits from public, anon, authenticated;
grant all on table public.security_rate_limits to service_role;

create or replace function public.consume_rate_limit(
  p_bucket_key text,
  p_window_ms integer,
  p_max_requests integer
)
returns table (
  allowed boolean,
  current_count integer,
  remaining integer,
  reset_at timestamptz
)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_now timestamptz := now();
  v_new_reset timestamptz := v_now + make_interval(secs => greatest(1, p_window_ms) / 1000.0);
  v_count integer;
  v_reset timestamptz;
begin
  if random() < 0.02 then
    delete from public.security_rate_limits where security_rate_limits.reset_at < v_now;
  end if;

  insert into public.security_rate_limits (bucket_key, count, reset_at, updated_at)
  values (p_bucket_key, 1, v_new_reset, v_now)
  on conflict (bucket_key) do update
  set
    count = case
      when public.security_rate_limits.reset_at <= v_now then 1
      else public.security_rate_limits.count + 1
    end,
    reset_at = case
      when public.security_rate_limits.reset_at <= v_now then v_new_reset
      else public.security_rate_limits.reset_at
    end,
    updated_at = v_now
  returning public.security_rate_limits.count, public.security_rate_limits.reset_at
  into v_count, v_reset;

  return query select
    (v_count <= p_max_requests),
    v_count,
    greatest(0, p_max_requests - v_count),
    v_reset;
end;
$$;
revoke all on function public.consume_rate_limit(text, integer, integer) from public, anon, authenticated;
grant execute on function public.consume_rate_limit(text, integer, integer) to service_role;

-- -----------------------------------------------------------------------------
-- 9. Storage Security (kadam-cloud-files) & Unsafe Path Conflict Audit
-- -----------------------------------------------------------------------------
insert into storage.buckets (id, name, public)
values ('kadam-cloud-files', 'kadam-cloud-files', false)
on conflict (id) do update set public = false;

do $$
declare
  v_owner_type text;
  v_owner_id_type text;
  v_owner_expr text;
  v_uid_expr text;
  v_owner_using text := '';
  v_owner_check text := '';
  v_pol record;
  v_storage_owner_mismatch text := 'false';
  v_conflict_count integer := 0;
begin
  select data_type into v_owner_type
  from information_schema.columns
  where table_schema = 'storage' and table_name = 'objects' and column_name = 'owner';

  select data_type into v_owner_id_type
  from information_schema.columns
  where table_schema = 'storage' and table_name = 'objects' and column_name = 'owner_id';

  if v_owner_type = 'uuid' then
    v_owner_expr := 'owner';
    v_uid_expr := 'auth.uid()';
  else
    v_owner_expr := 'owner::text';
    v_uid_expr := 'auth.uid()::text';
  end if;

  -- Handle modern Supabase Storage where owner may be NULL while owner_id (text) is populated,
  -- legacy Storage where owner (uuid) is populated without owner_id, and dual-populated schemas.
  if v_owner_type is not null and v_owner_id_type is not null then
    v_owner_using := format(
      ' and (owner is null or %s = %s) and (owner_id is null or owner_id::text = auth.uid()::text)',
      v_owner_expr,
      v_uid_expr
    );
    v_owner_check := format(
      ' and (owner is null or %s = %s) and (owner_id is null or owner_id::text = auth.uid()::text) and (%s = %s or owner_id::text = auth.uid()::text)',
      v_owner_expr,
      v_uid_expr,
      v_owner_expr,
      v_uid_expr
    );
    v_storage_owner_mismatch := '(owner is not null and (storage.foldername(name))[1] <> owner::text) or (owner_id is not null and (storage.foldername(name))[1] <> owner_id::text)';
  elsif v_owner_type is not null then
    v_owner_using := format(' and (owner is null or %s = %s)', v_owner_expr, v_uid_expr);
    v_owner_check := format(' and %s = %s', v_owner_expr, v_uid_expr);
    v_storage_owner_mismatch := '(owner is not null and (storage.foldername(name))[1] <> owner::text)';
  elsif v_owner_id_type is not null then
    v_owner_using := ' and (owner_id is null or owner_id::text = auth.uid()::text)';
    v_owner_check := ' and owner_id::text = auth.uid()::text';
    v_storage_owner_mismatch := '(owner_id is not null and (storage.foldername(name))[1] <> owner_id::text)';
  end if;

  -- Non-destructive pre-flight report for invalid or unsafe storage paths (never deletes/overwrites rows)
  delete from public.security_migration_conflicts
  where migration_name = '20261212_02_comprehensive_security_hardening';

  insert into public.security_migration_conflicts (conflict_type, table_name, record_id, user_id, detail, resolution_hint)
  select
    'unsafe_file_storage_path',
    'public.files',
    f.id::text,
    f.user_id,
    'storage_path fails ownership prefix or traversal validation (value redacted)',
    'Inspect file row and normalize or quarantine before client UPDATE/trash operations.'
  from public.files f
  where f.storage_path is null
     or trim(f.storage_path) = ''
     or f.storage_path ~* '(^|/)(\.|%2e){1,2}(/|$)'
     or f.storage_path ~* '%2f|%5c'
     or left(f.storage_path, 1) = '/'
     or position(chr(92) in f.storage_path) > 0
     or split_part(regexp_replace(f.storage_path, '^kadam-cloud-files/', ''), '/', 1) <> f.user_id::text
     or nullif(split_part(regexp_replace(f.storage_path, '^kadam-cloud-files/', ''), '/', 2), '') is null;

  insert into public.security_migration_conflicts (conflict_type, table_name, record_id, user_id, detail, resolution_hint)
  select
    'unsafe_profile_avatar_path',
    'public.profiles',
    p.id::text,
    p.id,
    'avatar_path fails <uid>/avatars/* or traversal validation',
    'Re-upload or clear avatar_path via admin review for affected profile.'
  from public.profiles p
  where p.avatar_path is not null
    and (
      p.avatar_path ~* '(^|/)(\.|%2e){1,2}(/|$)'
      or p.avatar_path ~* '%2f|%5c'
      or left(p.avatar_path, 1) = '/'
      or position(chr(92) in p.avatar_path) > 0
      or p.avatar_path not like (p.id::text || '/avatars/%')
    );

  execute format($c$
    insert into public.security_migration_conflicts (conflict_type, table_name, record_id, user_id, detail, resolution_hint)
    select
      'unsafe_storage_object_path',
      'storage.objects',
      o.id::text,
      null,
      'storage.objects name or owner/owner_id fails kadam-cloud-files prefix or traversal rules',
      'Inspect object via service_role and move/remove orphaned or mismatched object manually.'
    from storage.objects o
    where o.bucket_id = 'kadam-cloud-files'
      and (
        o.name ~* '(^|/)(\.|%%2e){1,2}(/|$)'
        or o.name ~* '%%2f|%%5c'
        or left(o.name, 1) = '/'
        or position(chr(92) in o.name) > 0
        or nullif(split_part(o.name, '/', 2), '') is null
        or (%s)
      )
  $c$, v_storage_owner_mismatch);

  -- Inspect ALL existing storage.objects policies (including policies NOT mentioning kadam-cloud-files)
  for v_pol in
    select policyname, cmd, permissive, roles, qual, with_check
    from pg_policies
    where schemaname = 'storage'
      and tablename = 'objects'
    order by policyname
  loop
    raise notice 'Existing storage.objects policy: name=%, cmd=%, permissive=%, roles=%',
      v_pol.policyname, v_pol.cmd, v_pol.permissive, v_pol.roles;

    if (
      v_pol.policyname ilike '%kadam-cloud-files%'
      or coalesce(v_pol.qual, '') ilike '%kadam-cloud-files%'
      or coalesce(v_pol.with_check, '') ilike '%kadam-cloud-files%'
    ) then
      raise notice 'Dropping kadam-cloud-files storage.objects policy % (cmd=%)', v_pol.policyname, v_pol.cmd;
      execute format('drop policy if exists %I on storage.objects', v_pol.policyname);
    elsif coalesce(v_pol.qual, '') !~* '\bbucket_id\b'
      and coalesce(v_pol.with_check, '') !~* '\bbucket_id\b'
      and v_pol.permissive = 'PERMISSIVE'
    then
      insert into public.security_migration_conflicts (conflict_type, table_name, record_id, user_id, detail, resolution_hint)
      values (
        'unscoped_storage_policy',
        'storage.objects',
        v_pol.policyname,
        null,
        format('Permissive policy %s (cmd=%s, roles=%s) has no bucket_id scope; RESTRICTIVE kadam-cloud-files policies block bypass.',
               v_pol.policyname, v_pol.cmd, v_pol.roles),
        'Review policy on storage.objects and scope it explicitly to its intended bucket_id.'
      );
    end if;
  end loop;

  select count(*) into v_conflict_count
  from public.security_migration_conflicts
  where migration_name = '20261212_02_comprehensive_security_hardening';

  if v_conflict_count > 0 then
    raise notice 'Migration 02 recorded % storage/path notice(s) in public.security_migration_conflicts without deleting any rows.',
      v_conflict_count;
  end if;

  execute format($p$
    create policy "Storage: read own kadam-cloud-files"
      on storage.objects for select
      to authenticated
      using (
        bucket_id = 'kadam-cloud-files'
        and auth.uid() is not null
        and auth.uid()::text = (storage.foldername(name))[1]
        %s
        and not (name ~* '(^|/)(\.|%%2e){1,2}(/|$)')
        and not (name ~* '%%2f|%%5c')
        and left(name, 1) <> '/'
        and position(chr(92) in name) = 0
      )
  $p$, v_owner_using);

  execute format($p$
    create policy "Storage: upload own kadam-cloud-files"
      on storage.objects for insert
      to authenticated
      with check (
        bucket_id = 'kadam-cloud-files'
        and auth.uid() is not null
        and auth.uid()::text = (storage.foldername(name))[1]
        %s
        and not (name ~* '(^|/)(\.|%%2e){1,2}(/|$)')
        and not (name ~* '%%2f|%%5c')
        and left(name, 1) <> '/'
        and position(chr(92) in name) = 0
        and nullif(split_part(name, '/', 2), '') is not null
      )
  $p$, v_owner_using);

  execute format($p$
    create policy "Storage: update own kadam-cloud-files"
      on storage.objects for update
      to authenticated
      using (
        bucket_id = 'kadam-cloud-files'
        and auth.uid() is not null
        and auth.uid()::text = (storage.foldername(name))[1]
        %s
        and not (name ~* '(^|/)(\.|%%2e){1,2}(/|$)')
        and not (name ~* '%%2f|%%5c')
        and left(name, 1) <> '/'
        and position(chr(92) in name) = 0
      )
      with check (
        bucket_id = 'kadam-cloud-files'
        and auth.uid() is not null
        and auth.uid()::text = (storage.foldername(name))[1]
        %s
        and not (name ~* '(^|/)(\.|%%2e){1,2}(/|$)')
        and not (name ~* '%%2f|%%5c')
        and left(name, 1) <> '/'
        and position(chr(92) in name) = 0
        and nullif(split_part(name, '/', 2), '') is not null
      )
  $p$, v_owner_using, v_owner_check);

  execute format($p$
    create policy "Storage: delete own kadam-cloud-files"
      on storage.objects for delete
      to authenticated
      using (
        bucket_id = 'kadam-cloud-files'
        and auth.uid() is not null
        and auth.uid()::text = (storage.foldername(name))[1]
        %s
        and not (name ~* '(^|/)(\.|%%2e){1,2}(/|$)')
        and not (name ~* '%%2f|%%5c')
        and left(name, 1) <> '/'
        and position(chr(92) in name) = 0
      )
  $p$, v_owner_using);

  -- Defense-in-depth RESTRICTIVE policies: even if a legacy permissive storage.objects
  -- policy does not mention kadam-cloud-files, these block anon & cross-user access/ownership changes.
  execute format($p$
    create policy "Storage: restrict kadam-cloud-files access"
      on storage.objects as restrictive
      for all
      to public
      using (
        bucket_id <> 'kadam-cloud-files'
        or (
          auth.uid() is not null
          and auth.uid()::text = (storage.foldername(name))[1]
          %s
          and not (name ~* '(^|/)(\.|%%2e){1,2}(/|$)')
          and not (name ~* '%%2f|%%5c')
          and left(name, 1) <> '/'
          and position(chr(92) in name) = 0
        )
      )
      with check (
        bucket_id <> 'kadam-cloud-files'
        or (
          auth.uid() is not null
          and auth.uid()::text = (storage.foldername(name))[1]
          %s
          and not (name ~* '(^|/)(\.|%%2e){1,2}(/|$)')
          and not (name ~* '%%2f|%%5c')
          and left(name, 1) <> '/'
          and position(chr(92) in name) = 0
          and nullif(split_part(name, '/', 2), '') is not null
        )
      )
  $p$, v_owner_using, v_owner_using);

  execute format($p$
    create policy "Storage: restrict kadam-cloud-files update ownership"
      on storage.objects as restrictive
      for update
      to public
      using (
        bucket_id <> 'kadam-cloud-files'
        or (
          auth.uid() is not null
          and auth.uid()::text = (storage.foldername(name))[1]
          %s
        )
      )
      with check (
        bucket_id <> 'kadam-cloud-files'
        or (
          auth.uid() is not null
          and auth.uid()::text = (storage.foldername(name))[1]
          %s
          and not (name ~* '(^|/)(\.|%%2e){1,2}(/|$)')
          and not (name ~* '%%2f|%%5c')
          and left(name, 1) <> '/'
          and position(chr(92) in name) = 0
          and nullif(split_part(name, '/', 2), '') is not null
        )
      )
  $p$, v_owner_using, v_owner_check);
end $$;

commit;

-- =============================================================================
-- ROLLBACK & RECOVERY STRATEGY:
--   1. Full recovery (recommended — restores prior policies, grants, triggers,
--      cleared signed_url values, and table structures atomically):
--      pg_restore --clean --if-exists -d "$SUPABASE_DB_URL" kadam_cloud_pre_hardening02_backup.dump
--   2. Emergency trigger/function rollback (if rolling back only DB-side
--      protections without full pg_restore):
--      drop trigger if exists trg_protect_profile_privileged_fields on public.profiles;
--      drop trigger if exists trg_protect_shared_link_columns on public.shared_links;
--      drop function if exists public.sync_profile_email_from_auth_user();
--      drop function if exists public.confirm_device_pairing(uuid, text, text, jsonb);
--      drop function if exists public.consume_rate_limit(text, integer, integer);
--      drop function if exists public.increment_share_view_count(uuid);
--   3. Note on legacy share tokens:
--      Phase 1 preserves existing shared_links.token values alongside token_hash
--      so all existing distributed links keep working seamlessly after reload.
--      Cleared static signed_url values can be restored from the Step 1 backup if needed.
-- =============================================================================

-- Trigger-only SECURITY DEFINER helpers are not RPC endpoints. Trigger execution
-- continues to work after revoking direct EXECUTE from API roles.
revoke all on function public.enforce_immutable_user_id() from public, anon, authenticated;
revoke all on function public.protect_profile_privileged_fields() from public, anon, authenticated;
revoke all on function public.protect_shared_link_columns() from public, anon, authenticated;
revoke all on function public.sync_profile_email_from_auth_user() from public, anon, authenticated;
revoke all on function public.sync_profile_legacy_billing_fields() from public, anon, authenticated;