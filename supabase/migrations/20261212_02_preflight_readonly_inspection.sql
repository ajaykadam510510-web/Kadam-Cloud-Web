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
    'user_devices',
    'contacts',
    'notes',
    'sync_configs',
    'device_pairing_challenges',
    'security_rate_limits',
    'security_migration_conflicts',
    'shared_link_secrets'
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

-- 3b. Flag permissive storage.objects policies that omit bucket_id scoping
select
  policyname,
  permissive,
  roles,
  cmd,
  qual,
  with_check
from pg_policies
where schemaname = 'storage'
  and tablename = 'objects'
  and permissive = 'PERMISSIVE'
  and coalesce(qual, '') !~* '\bbucket_id\b'
  and coalesce(with_check, '') !~* '\bbucket_id\b'
order by policyname;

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
    where o.name ~* '(^|/)(\.|%2e){1,2}(/|$)'
       or o.name ~* '%2f|%5c'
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
   or f.storage_path ~* '(^|/)(\.|%2e){1,2}(/|$)'
   or f.storage_path ~* '%2f|%5c'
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
    (to_jsonb(p)->>'avatar_path') ~* '(^|/)(\.|%2e){1,2}(/|$)'
    or (to_jsonb(p)->>'avatar_path') ~* '%2f|%5c'
    or left(to_jsonb(p)->>'avatar_path', 1) = '/'
    or position(chr(92) in (to_jsonb(p)->>'avatar_path')) > 0
    or (to_jsonb(p)->>'avatar_path') not like (p.id::text || '/avatars/%')
  )
limit 100;

-- 8. Read-only check: duplicate normalized share tokens (token_hash, token, share_token) in public.shared_links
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
      end,
      case
        when nullif(trim(to_jsonb(sl)->>'share_token'), '') is not null
          then encode(sha256(convert_to(trim(to_jsonb(sl)->>'share_token'), 'UTF8')), 'hex')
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
  count(*) filter (where jsonb_typeof(raw_user_meta_data->'devices') = 'array' and jsonb_array_length(raw_user_meta_data->'devices') > 0) as users_with_devices_meta
from auth.users;

-- 10. Read-only check: shared_links status breakdown, token vs share_token presence & target integrity
select
  count(*) as total_links,
  count(*) filter (where coalesce((to_jsonb(sl)->>'is_public')::boolean, (to_jsonb(sl)->>'public')::boolean, (to_jsonb(sl)->>'is_active')::boolean, true) = true) as active_or_public_links,
  count(*) filter (where coalesce((to_jsonb(sl)->>'is_public')::boolean, (to_jsonb(sl)->>'public')::boolean, (to_jsonb(sl)->>'is_active')::boolean, true) = false) as paused_or_private_links,
  count(*) filter (where nullif(to_jsonb(sl)->>'expires_at', '')::timestamptz is not null and (to_jsonb(sl)->>'expires_at')::timestamptz <= now()) as expired_links,
  count(*) filter (where nullif(trim(to_jsonb(sl)->>'token'), '') is not null) as links_with_token_col,
  count(*) filter (where nullif(trim(to_jsonb(sl)->>'share_token'), '') is not null) as links_with_share_token_col,
  count(*) filter (where nullif(trim(to_jsonb(sl)->>'token_hash'), '') is not null) as links_with_token_hash,
  count(*) filter (
    where nullif(trim(to_jsonb(sl)->>'token'), '') is null
      and nullif(trim(to_jsonb(sl)->>'share_token'), '') is null
      and nullif(trim(to_jsonb(sl)->>'token_hash'), '') is null
  ) as links_missing_all_token_cols,
  count(*) filter (where nullif(trim(to_jsonb(sl)->>'signed_url'), '') is not null) as links_with_signed_url,
  count(*) filter (where not ((sl.file_id is not null and sl.folder_id is null) or (sl.file_id is null and sl.folder_id is not null))) as invalid_target_links
from public.shared_links sl;

-- 11. Read-only check: shared_link_secrets compatibility & existing vault rows
select
  to_regclass('public.shared_link_secrets') is not null as vault_table_exists,
  (select data_type from information_schema.columns where table_schema = 'public' and table_name = 'shared_links' and column_name = 'id') as shared_links_id_type,
  case
    when to_regclass('public.shared_link_secrets') is not null
      then (select count(*) from public.shared_link_secrets)
    else 0
  end as existing_vault_rows;

-- 12. Read-only check: unique constraints and ordering indexes on shared_links, collections & security tables
select
  t.relname as table_name,
  i.relname as index_name,
  ix.indisunique as is_unique,
  pg_get_indexdef(ix.indexrelid) as index_def
from pg_index ix
join pg_class t on t.oid = ix.indrelid
join pg_class i on i.oid = ix.indexrelid
join pg_namespace n on n.oid = t.relnamespace
where n.nspname = 'public'
  and t.relname in ('shared_links', 'shared_link_secrets', 'album_items', 'playlist_items', 'user_devices', 'device_pairing_challenges', 'security_rate_limits')
order by t.relname, i.relname;

-- 13. Read-only check: existing security functions, execute grants & triggers
select
  r.routine_schema,
  r.routine_name,
  r.security_type,
  string_agg(distinct p.grantee || ':' || p.privilege_type, ', ' order by p.grantee || ':' || p.privilege_type) as routine_privileges
from information_schema.routines r
left join information_schema.routine_privileges p
  on p.specific_schema = r.specific_schema
 and p.specific_name = r.specific_name
where r.routine_schema = 'public'
  and r.routine_name in (
    'enforce_immutable_user_id',
    'protect_profile_privileged_fields',
    'sync_profile_email_from_auth_user',
    'handle_new_user',
    'protect_shared_link_columns',
    'increment_share_view_count',
    'confirm_device_pairing',
    'consume_rate_limit'
  )
group by r.routine_schema, r.routine_name, r.security_type
order by r.routine_name;

select
  event_object_schema as schema_name,
  event_object_table as table_name,
  trigger_name,
  action_timing,
  event_manipulation,
  action_statement
from information_schema.triggers
where (event_object_schema = 'public' and event_object_table in ('profiles', 'folders', 'files', 'shared_links', 'albums', 'album_items', 'playlists', 'playlist_items', 'user_devices'))
   or (event_object_schema = 'auth' and event_object_table = 'users')
order by event_object_schema, event_object_table, trigger_name;
