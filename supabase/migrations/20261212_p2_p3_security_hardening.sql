-- =============================================================================
-- Kadam Cloud P2 & P3 Security Hardening Migration
-- Target Supabase Project Ref: ptwlvtjvmudisxauolzl
-- Storage Bucket: kadam-cloud-files
--
-- IMPORTANT — DO NOT RUN AUTOMATICALLY WITHOUT APPROVAL & BACKUP!
--
-- PRE-MIGRATION BACKUP PROCEDURE:
--   1. Create a manual backup/snapshot in Supabase Dashboard -> Database -> Backups
--      (or export before executing via pg_dump):
--        pg_dump --schema=public --schema=auth --format=custom \
--          -f kadam_cloud_pre_p2p3_backup.dump "$SUPABASE_DB_URL"
--   2. Export storage object metadata snapshot if needed:
--        psql "$SUPABASE_DB_URL" -c "\copy (select id, bucket_id, name, owner, owner_id, created_at from storage.objects where bucket_id = 'kadam-cloud-files') to 'storage_objects_backup.csv' csv header"
--   3. After applying this migration, verify row counts in public.user_contacts,
--      public.user_notes, public.user_devices, and public.profiles before scrubbing
--      legacy auth.users.raw_user_meta_data keys.
-- =============================================================================

begin;

create extension if not exists "pgcrypto";

-- -----------------------------------------------------------------------------
-- 1. Move DOB & country fields from auth.users.user_metadata into public.profiles
-- -----------------------------------------------------------------------------
alter table public.profiles
  add column if not exists birth_day text not null default '',
  add column if not exists birth_month text not null default '',
  add column if not exists birth_year text not null default '',
  add column if not exists country text not null default 'India';

drop policy if exists "Profiles: delete own" on public.profiles;
create policy "Profiles: delete own"
  on public.profiles for delete
  using (auth.uid() = id);

-- Non-destructive backfill of DOB / country from auth.users.raw_user_meta_data
update public.profiles p
set
  birth_day = case
    when coalesce(p.birth_day, '') = '' and coalesce(u.raw_user_meta_data->>'birth_day', '') <> ''
      then u.raw_user_meta_data->>'birth_day'
    else p.birth_day
  end,
  birth_month = case
    when coalesce(p.birth_month, '') = '' and coalesce(u.raw_user_meta_data->>'birth_month', '') <> ''
      then u.raw_user_meta_data->>'birth_month'
    else p.birth_month
  end,
  birth_year = case
    when coalesce(p.birth_year, '') = '' and coalesce(u.raw_user_meta_data->>'birth_year', '') <> ''
      then u.raw_user_meta_data->>'birth_year'
    else p.birth_year
  end,
  country = case
    when coalesce(p.country, 'India') = 'India' and coalesce(u.raw_user_meta_data->>'country', '') <> ''
      then u.raw_user_meta_data->>'country'
    else p.country
  end,
  updated_at = now()
from auth.users u
where u.id = p.id
  and (
    coalesce(u.raw_user_meta_data->>'birth_day', '') <> ''
    or coalesce(u.raw_user_meta_data->>'birth_month', '') <> ''
    or coalesce(u.raw_user_meta_data->>'birth_year', '') <> ''
    or coalesce(u.raw_user_meta_data->>'country', '') <> ''
  );

-- -----------------------------------------------------------------------------
-- 2. Create RLS-protected user_contacts, user_notes, and user_devices tables
-- -----------------------------------------------------------------------------
create table if not exists public.user_contacts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null default '',
  email text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_user_contacts_user
  on public.user_contacts(user_id, created_at desc);

alter table public.user_contacts enable row level security;

drop policy if exists "User contacts: select own" on public.user_contacts;
create policy "User contacts: select own"
  on public.user_contacts for select
  using (auth.uid() = user_id);

drop policy if exists "User contacts: insert own" on public.user_contacts;
create policy "User contacts: insert own"
  on public.user_contacts for insert
  with check (auth.uid() = user_id);

drop policy if exists "User contacts: update own" on public.user_contacts;
create policy "User contacts: update own"
  on public.user_contacts for update
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "User contacts: delete own" on public.user_contacts;
create policy "User contacts: delete own"
  on public.user_contacts for delete
  using (auth.uid() = user_id);

create table if not exists public.user_notes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  text text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_user_notes_user
  on public.user_notes(user_id, created_at desc);

alter table public.user_notes enable row level security;

drop policy if exists "User notes: select own" on public.user_notes;
create policy "User notes: select own"
  on public.user_notes for select
  using (auth.uid() = user_id);

drop policy if exists "User notes: insert own" on public.user_notes;
create policy "User notes: insert own"
  on public.user_notes for insert
  with check (auth.uid() = user_id);

drop policy if exists "User notes: update own" on public.user_notes;
create policy "User notes: update own"
  on public.user_notes for update
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "User notes: delete own" on public.user_notes;
create policy "User notes: delete own"
  on public.user_notes for delete
  using (auth.uid() = user_id);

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

create index if not exists idx_user_devices_user
  on public.user_devices(user_id, created_at desc);

alter table public.user_devices enable row level security;

drop policy if exists "User devices: select own" on public.user_devices;
create policy "User devices: select own"
  on public.user_devices for select
  using (auth.uid() = user_id);

drop policy if exists "User devices: insert own" on public.user_devices;
create policy "User devices: insert own"
  on public.user_devices for insert
  with check (
    auth.uid() = user_id
    and (
      folder_id is null
      or exists (
        select 1
        from public.folders d
        where d.id = user_devices.folder_id
          and d.user_id = auth.uid()
      )
    )
  );

drop policy if exists "User devices: update own" on public.user_devices;
create policy "User devices: update own"
  on public.user_devices for update
  using (auth.uid() = user_id)
  with check (
    auth.uid() = user_id
    and (
      folder_id is null
      or exists (
        select 1
        from public.folders d
        where d.id = user_devices.folder_id
          and d.user_id = auth.uid()
      )
    )
  );

drop policy if exists "User devices: delete own" on public.user_devices;
create policy "User devices: delete own"
  on public.user_devices for delete
  using (auth.uid() = user_id);

-- -----------------------------------------------------------------------------
-- 3. Non-destructive backfill of Contacts, Notes, and Devices from user_metadata
-- -----------------------------------------------------------------------------
insert into public.user_contacts (id, user_id, name, email, created_at, updated_at)
select
  case
    when (elem->>'id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      then (elem->>'id')::uuid
    else gen_random_uuid()
  end,
  u.id,
  coalesce(elem->>'name', ''),
  coalesce(elem->>'email', ''),
  case
    when coalesce(elem->>'createdAt', '') ~ '^\d{4}-\d{2}-\d{2}'
      then (elem->>'createdAt')::timestamptz
    else now()
  end,
  now()
from auth.users u,
lateral jsonb_array_elements(
  case
    when jsonb_typeof(u.raw_user_meta_data->'contacts') = 'array'
      then u.raw_user_meta_data->'contacts'
    else '[]'::jsonb
  end
) as elem
on conflict (id) do nothing;

insert into public.user_notes (id, user_id, text, created_at, updated_at)
select
  case
    when (elem->>'id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      then (elem->>'id')::uuid
    else gen_random_uuid()
  end,
  u.id,
  coalesce(elem->>'text', ''),
  case
    when coalesce(elem->>'createdAt', '') ~ '^\d{4}-\d{2}-\d{2}'
      then (elem->>'createdAt')::timestamptz
    else now()
  end,
  now()
from auth.users u,
lateral jsonb_array_elements(
  case
    when jsonb_typeof(u.raw_user_meta_data->'notes') = 'array'
      then u.raw_user_meta_data->'notes'
    else '[]'::jsonb
  end
) as elem
on conflict (id) do nothing;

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
    else gen_random_uuid()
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
  case
    when jsonb_typeof(elem->'folderIds') = 'array' then elem->'folderIds'
    else '[]'::jsonb
  end,
  case
    when jsonb_typeof(elem->'folderStatuses') = 'object' then elem->'folderStatuses'
    else '{}'::jsonb
  end,
  case
    when jsonb_typeof(elem->'folderKinds') = 'object' then elem->'folderKinds'
    else '{}'::jsonb
  end,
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
on conflict (id) do nothing;

-- -----------------------------------------------------------------------------
-- 4. Defense-in-depth ownership checks for files, albums, and playlists
-- -----------------------------------------------------------------------------
drop policy if exists "Files: insert own" on public.files;
create policy "Files: insert own"
  on public.files for insert
  with check (
    auth.uid() = user_id
    and position('..' in files.storage_path) = 0
    and left(files.storage_path, 1) <> '/'
    and position(chr(92) in files.storage_path) = 0
    and split_part(regexp_replace(files.storage_path, '^kadam-cloud-files/', ''), '/', 1) = auth.uid()::text
    and nullif(split_part(regexp_replace(files.storage_path, '^kadam-cloud-files/', ''), '/', 2), '') is not null
    and (
      folder_id is null
      or exists (
        select 1
        from public.folders d
        where d.id = files.folder_id
          and d.user_id = auth.uid()
      )
    )
  );

drop policy if exists "Files: update own" on public.files;
create policy "Files: update own"
  on public.files for update
  using (auth.uid() = user_id)
  with check (
    auth.uid() = user_id
    and position('..' in files.storage_path) = 0
    and left(files.storage_path, 1) <> '/'
    and position(chr(92) in files.storage_path) = 0
    and split_part(regexp_replace(files.storage_path, '^kadam-cloud-files/', ''), '/', 1) = auth.uid()::text
    and nullif(split_part(regexp_replace(files.storage_path, '^kadam-cloud-files/', ''), '/', 2), '') is not null
    and (
      folder_id is null
      or exists (
        select 1
        from public.folders d
        where d.id = files.folder_id
          and d.user_id = auth.uid()
      )
    )
  );

drop policy if exists "Albums: insert own" on public.albums;
create policy "Albums: insert own" on public.albums for insert with check (
  auth.uid() = user_id
  and (
    cover_file_id is null
    or exists (
      select 1 from public.files f where f.id = albums.cover_file_id and f.user_id = auth.uid()
    )
  )
);

drop policy if exists "Albums: update own" on public.albums;
create policy "Albums: update own" on public.albums for update
  using (auth.uid() = user_id)
  with check (
    auth.uid() = user_id
    and (
      cover_file_id is null
      or exists (
        select 1 from public.files f where f.id = albums.cover_file_id and f.user_id = auth.uid()
      )
    )
  );

drop policy if exists "Album items: insert own" on public.album_items;
create policy "Album items: insert own" on public.album_items for insert with check (
  auth.uid() = user_id
  and exists (select 1 from public.albums a where a.id = album_items.album_id and a.user_id = auth.uid())
  and exists (select 1 from public.files f where f.id = album_items.file_id and f.user_id = auth.uid())
);

drop policy if exists "Album items: update own" on public.album_items;
create policy "Album items: update own" on public.album_items for update
  using (auth.uid() = user_id)
  with check (
    auth.uid() = user_id
    and exists (select 1 from public.albums a where a.id = album_items.album_id and a.user_id = auth.uid())
    and exists (select 1 from public.files f where f.id = album_items.file_id and f.user_id = auth.uid())
  );

drop policy if exists "Playlist items: insert own" on public.playlist_items;
create policy "Playlist items: insert own" on public.playlist_items for insert with check (
  auth.uid() = user_id
  and exists (select 1 from public.playlists p where p.id = playlist_items.playlist_id and p.user_id = auth.uid())
  and exists (select 1 from public.files f where f.id = playlist_items.file_id and f.user_id = auth.uid())
);

drop policy if exists "Playlist items: update own" on public.playlist_items;
create policy "Playlist items: update own" on public.playlist_items for update
  using (auth.uid() = user_id)
  with check (
    auth.uid() = user_id
    and exists (select 1 from public.playlists p where p.id = playlist_items.playlist_id and p.user_id = auth.uid())
    and exists (select 1 from public.files f where f.id = playlist_items.file_id and f.user_id = auth.uid())
  );

-- -----------------------------------------------------------------------------
-- 5. Storage Hardening (kadam-cloud-files): add WITH CHECK on UPDATE & prevent
--    changing ownership or moving objects into another user's storage prefix
-- -----------------------------------------------------------------------------
insert into storage.buckets (id, name, public)
values ('kadam-cloud-files', 'kadam-cloud-files', false)
on conflict (id) do update set public = false;

drop policy if exists "Storage: read own kadam-cloud-files" on storage.objects;
create policy "Storage: read own kadam-cloud-files"
  on storage.objects for select
  using (
    bucket_id = 'kadam-cloud-files'
    and auth.uid() is not null
    and auth.uid()::text = (storage.foldername(name))[1]
    and coalesce(owner, auth.uid()) = auth.uid()
    and position('..' in name) = 0
    and left(name, 1) <> '/'
    and position(chr(92) in name) = 0
  );

drop policy if exists "Storage: upload own kadam-cloud-files" on storage.objects;
create policy "Storage: upload own kadam-cloud-files"
  on storage.objects for insert
  with check (
    bucket_id = 'kadam-cloud-files'
    and auth.uid() is not null
    and auth.uid()::text = (storage.foldername(name))[1]
    and coalesce(owner, auth.uid()) = auth.uid()
    and position('..' in name) = 0
    and left(name, 1) <> '/'
    and position(chr(92) in name) = 0
    and nullif(split_part(name, '/', 2), '') is not null
  );

drop policy if exists "Storage: update own kadam-cloud-files" on storage.objects;
create policy "Storage: update own kadam-cloud-files"
  on storage.objects for update
  using (
    bucket_id = 'kadam-cloud-files'
    and auth.uid() is not null
    and auth.uid()::text = (storage.foldername(name))[1]
    and coalesce(owner, auth.uid()) = auth.uid()
    and position('..' in name) = 0
    and left(name, 1) <> '/'
    and position(chr(92) in name) = 0
  )
  with check (
    bucket_id = 'kadam-cloud-files'
    and auth.uid() is not null
    and auth.uid()::text = (storage.foldername(name))[1]
    and owner = auth.uid()
    and coalesce(owner_id, auth.uid()::text) = auth.uid()::text
    and position('..' in name) = 0
    and left(name, 1) <> '/'
    and position(chr(92) in name) = 0
    and nullif(split_part(name, '/', 2), '') is not null
  );

drop policy if exists "Storage: delete own kadam-cloud-files" on storage.objects;
create policy "Storage: delete own kadam-cloud-files"
  on storage.objects for delete
  using (
    bucket_id = 'kadam-cloud-files'
    and auth.uid() is not null
    and auth.uid()::text = (storage.foldername(name))[1]
    and coalesce(owner, auth.uid()) = auth.uid()
    and position('..' in name) = 0
    and left(name, 1) <> '/'
    and position(chr(92) in name) = 0
  );

commit;

-- =============================================================================
-- OPTIONAL POST-VERIFICATION CLEANUP (run ONLY after verifying migrated data):
--   update auth.users
--   set raw_user_meta_data = coalesce(raw_user_meta_data, '{}'::jsonb)
--     - 'contacts' - 'notes' - 'devices' - 'birth_day' - 'birth_month' - 'birth_year' - 'country'
--   where raw_user_meta_data ?| array['contacts', 'notes', 'devices', 'birth_day', 'birth_month', 'birth_year', 'country'];
-- =============================================================================
