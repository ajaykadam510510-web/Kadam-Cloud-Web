-- =============================================================================
-- Kadam Cloud Security Hardening — Pre-Flight READ-ONLY Inspection Script
-- Target Supabase Project Ref: ptwlvtjvmudisxauolzl
-- Storage Bucket: kadam-cloud-files
--
-- SAFETY: This script contains ONLY read-only SELECT queries.
-- It does NOT modify tables, columns, rows, RLS policies, grants, Auth, or Storage.
-- Run this first in Supabase SQL Editor and review results before executing
-- 20261212_02_comprehensive_security_hardening.sql.
-- =============================================================================

-- 1. Existing tables & RLS status in public schema
select
  c.relname as table_name,
  c.relrowsecurity as rls_enabled,
  c.relforcerowsecurity as rls_forced
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public'
  and c.relkind = 'r'
order by c.relname;

-- 2. Actual columns and types for core & legacy app tables
select
  table_name,
  ordinal_position,
  column_name,
  data_type,
  is_nullable,
  column_default
from information_schema.columns
where table_schema = 'public'
  and table_name in (
    'profiles',
    'folders',
    'files',
    'shared_links',
    'albums',
    'album_items',
    'playlists',
    'playlist_items',
    'user_contacts',
    'user_notes',
    'user_devices',
    'contacts',
    'notes',
    'sync_configs',
    'device_pairing_challenges',
    'security_rate_limits',
    'security_migration_conflicts'
  )
order by table_name, ordinal_position;

-- 3. Existing RLS policies on public tables & storage.objects
select
  schemaname,
  tablename,
  policyname,
  permissive,
  roles,
  cmd,
  qual,
  with_check
from pg_policies
where schemaname = 'public'
   or (schemaname = 'storage' and tablename = 'objects')
order by schemaname, tablename, policyname;

-- 4. Existing table-level and column-level privileges for anon / authenticated / public
select
  table_schema,
  table_name,
  grantee,
  privilege_type
from information_schema.table_privileges
where table_schema = 'public'
  and grantee in ('PUBLIC', 'anon', 'authenticated', 'service_role')
order by table_name, grantee, privilege_type;

select
  table_schema,
  table_name,
  column_name,
  grantee,
  privilege_type
from information_schema.column_privileges
where table_schema = 'public'
  and table_name in ('profiles', 'shared_links')
  and grantee in ('PUBLIC', 'anon', 'authenticated')
order by table_name, grantee, column_name;

-- 5. Storage bucket & storage.objects owner/owner_id schema inspection
select
  id,
  name,
  public,
  file_size_limit,
  allowed_mime_types
from storage.buckets
where id = 'kadam-cloud-files';

select
  column_name,
  data_type,
  is_nullable
from information_schema.columns
where table_schema = 'storage'
  and table_name = 'objects'
  and column_name in ('id', 'bucket_id', 'name', 'owner', 'owner_id')
order by ordinal_position;

-- 6. Read-only check: storage.objects owner vs owner_id population in kadam-cloud-files
select
  count(*) as total_objects,
  count(*) filter (where nullif(trim(to_jsonb(o)->>'owner'), '') is null) as null_owner_count,
  count(*) filter (where nullif(trim(to_jsonb(o)->>'owner_id'), '') is null) as empty_owner_id_count,
  count(*) filter (
    where nullif(trim(to_jsonb(o)->>'owner'), '') is null
      and nullif(trim(to_jsonb(o)->>'owner_id'), '') is null
  ) as unowned_count,
  count(*) filter (
    where position('..' in o.name) > 0
       or o.name ~* '%2e%2e'
       or left(o.name, 1) = '/'
       or position(chr(92) in o.name) > 0
       or nullif(split_part(o.name, '/', 2), '') is null
  ) as unsafe_path_count
from storage.objects o
where o.bucket_id = 'kadam-cloud-files';

-- 7. Read-only check: unsafe public.files & public.profiles paths (never exposes raw secrets)
select
  'public.files' as source_table,
  f.id,
  f.user_id
from public.files f
where f.storage_path is null
   or trim(f.storage_path) = ''
   or position('..' in f.storage_path) > 0
   or f.storage_path ~* '%2e%2e'
   or left(f.storage_path, 1) = '/'
   or position(chr(92) in f.storage_path) > 0
   or split_part(regexp_replace(f.storage_path, '^kadam-cloud-files/', ''), '/', 1) <> f.user_id::text
   or nullif(split_part(regexp_replace(f.storage_path, '^kadam-cloud-files/', ''), '/', 2), '') is null
limit 100;

select
  'public.profiles' as source_table,
  p.id
from public.profiles p
where to_jsonb(p)->>'avatar_path' is not null
  and (
    position('..' in (to_jsonb(p)->>'avatar_path')) > 0
    or (to_jsonb(p)->>'avatar_path') ~* '%2e%2e'
    or left(to_jsonb(p)->>'avatar_path', 1) = '/'
    or position(chr(92) in (to_jsonb(p)->>'avatar_path')) > 0
    or (to_jsonb(p)->>'avatar_path') not like (p.id::text || '/avatars/%')
  )
limit 100;

-- 8. Read-only check: duplicate normalized share tokens in public.shared_links
with candidates as (
  select
    id,
    user_id,
    coalesce(
      nullif(trim(to_jsonb(sl)->>'token_hash'), ''),
      case
        when nullif(trim(to_jsonb(sl)->>'token'), '') is not null
          then encode(sha256(convert_to(trim(to_jsonb(sl)->>'token'), 'UTF8')), 'hex')
        else null
      end
    ) as norm_hash
  from public.shared_links sl
)
select
  left(norm_hash, 12) as hash_prefix,
  count(*) as duplicate_count,
  array_agg(id order by id) as link_ids,
  array_agg(user_id order by id) as owner_ids
from candidates
where norm_hash is not null
group by norm_hash
having count(*) > 1;

-- 9. Read-only check: legacy metadata backfill candidates in auth.users.raw_user_meta_data
select
  count(*) filter (where coalesce(raw_user_meta_data->>'birth_day', '') <> '' or coalesce(raw_user_meta_data->>'country', '') <> '') as users_with_profile_meta,
  count(*) filter (where jsonb_typeof(raw_user_meta_data->'contacts') = 'array' and jsonb_array_length(raw_user_meta_data->'contacts') > 0) as users_with_contacts_meta,
  count(*) filter (where jsonb_typeof(raw_user_meta_data->'notes') = 'array' and jsonb_array_length(raw_user_meta_data->'notes') > 0) as users_with_notes_meta,
  count(*) filter (where jsonb_typeof(raw_user_meta_data->'devices') = 'array' and jsonb_array_length(raw_user_meta_data->'devices') > 0) as users_with_devices_meta
from auth.users;
