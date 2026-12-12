-- Kadam Cloud PostgreSQL Schema & Row Level Security (Supabase)
-- Storage bucket expected: kadam-cloud-files

create extension if not exists "pgcrypto";

-- 1. Profiles
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text not null,
  full_name text not null default '',
  avatar_path text,
  plan_name text not null default 'Free',
  storage_limit_bytes bigint not null default 21474836480, -- 20 GB
  default_view text not null default 'list' check (default_view in ('list', 'grid')),
  birth_day text not null default '',
  birth_month text not null default '',
  birth_year text not null default '',
  country text not null default 'India',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.profiles enable row level security;

drop policy if exists "Profiles: select own" on public.profiles;
create policy "Profiles: select own"
  on public.profiles for select
  using (auth.uid() = id);

drop policy if exists "Profiles: insert own" on public.profiles;
create policy "Profiles: insert own"
  on public.profiles for insert
  with check (auth.uid() = id);

drop policy if exists "Profiles: update own" on public.profiles;
create policy "Profiles: update own"
  on public.profiles for update
  using (auth.uid() = id)
  with check (auth.uid() = id);

drop policy if exists "Profiles: delete own" on public.profiles;
create policy "Profiles: delete own"
  on public.profiles for delete
  using (auth.uid() = id);

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer set search_path = public
as $$
begin
  insert into public.profiles (id, email, full_name)
  values (
    new.id,
    coalesce(new.email, ''),
    coalesce(new.raw_user_meta_data->>'full_name', split_part(coalesce(new.email, ''), '@', 1))
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute procedure public.handle_new_user();

-- 2. Folders
create table if not exists public.folders (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  parent_id uuid references public.folders(id) on delete cascade,
  name text not null,
  is_favorite boolean not null default false,
  icon_variant text not null default 'folder',
  deleted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_folders_user_parent on public.folders(user_id, parent_id, deleted_at);
alter table public.folders enable row level security;

drop policy if exists "Folders: select own" on public.folders;
create policy "Folders: select own"
  on public.folders for select
  using (auth.uid() = user_id);

drop policy if exists "Folders: insert own" on public.folders;
create policy "Folders: insert own"
  on public.folders for insert
  with check (
    auth.uid() = user_id
    and (
      parent_id is null
      or exists (
        select 1
        from public.folders p
        where p.id = folders.parent_id
          and p.user_id = auth.uid()
      )
    )
  );

drop policy if exists "Folders: update own" on public.folders;
create policy "Folders: update own"
  on public.folders for update
  using (auth.uid() = user_id)
  with check (
    auth.uid() = user_id
    and (
      parent_id is null
      or exists (
        select 1
        from public.folders p
        where p.id = folders.parent_id
          and p.user_id = auth.uid()
      )
    )
  );

drop policy if exists "Folders: delete own" on public.folders;
create policy "Folders: delete own"
  on public.folders for delete
  using (auth.uid() = user_id);

-- 3. Files
create table if not exists public.files (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  folder_id uuid references public.folders(id) on delete set null,
  name text not null,
  storage_path text not null,
  mime_type text not null default 'application/octet-stream',
  size_bytes bigint not null default 0,
  category text not null default 'other' check (category in ('image', 'video', 'audio', 'pdf', 'document', 'archive', 'other')),
  is_favorite boolean not null default false,
  deleted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_files_user_folder on public.files(user_id, folder_id, deleted_at);
create index if not exists idx_files_user_category on public.files(user_id, category, deleted_at);
alter table public.files enable row level security;

drop policy if exists "Files: select own" on public.files;
create policy "Files: select own"
  on public.files for select
  using (auth.uid() = user_id);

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

drop policy if exists "Files: delete own" on public.files;
create policy "Files: delete own"
  on public.files for delete
  using (auth.uid() = user_id);

-- 4. Shared Links
create table if not exists public.shared_links (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  file_id uuid references public.files(id) on delete cascade,
  folder_id uuid references public.folders(id) on delete cascade,
  token text not null unique,
  is_public boolean not null default true,
  expires_at timestamptz,
  view_count integer not null default 0,
  created_at timestamptz not null default now(),
  constraint shared_links_target_check check (
    (file_id is not null and folder_id is null) or
    (file_id is null and folder_id is not null)
  )
);

create index if not exists idx_shared_links_user on public.shared_links(user_id);
create index if not exists idx_shared_links_token on public.shared_links(token);
alter table public.shared_links enable row level security;

drop policy if exists "Shared links: select own" on public.shared_links;
create policy "Shared links: select own"
  on public.shared_links for select
  using (auth.uid() = user_id);

drop policy if exists "Shared links: insert own" on public.shared_links;
create policy "Shared links: insert own"
  on public.shared_links for insert
  with check (
    auth.uid() = user_id
    and (
      (
        file_id is not null
        and folder_id is null
        and exists (
          select 1
          from public.files f
          where f.id = shared_links.file_id
            and f.user_id = auth.uid()
        )
      )
      or
      (
        folder_id is not null
        and file_id is null
        and exists (
          select 1
          from public.folders d
          where d.id = shared_links.folder_id
            and d.user_id = auth.uid()
        )
      )
    )
  );

drop policy if exists "Shared links: update own" on public.shared_links;
create policy "Shared links: update own"
  on public.shared_links for update
  using (auth.uid() = user_id)
  with check (
    auth.uid() = user_id
    and (
      (
        file_id is not null
        and folder_id is null
        and exists (
          select 1
          from public.files f
          where f.id = shared_links.file_id
            and f.user_id = auth.uid()
        )
      )
      or
      (
        folder_id is not null
        and file_id is null
        and exists (
          select 1
          from public.folders d
          where d.id = shared_links.folder_id
            and d.user_id = auth.uid()
        )
      )
    )
  );

drop policy if exists "Shared links: delete own" on public.shared_links;
create policy "Shared links: delete own"
  on public.shared_links for delete
  using (auth.uid() = user_id);

-- 5. Albums & Album Items
create table if not exists public.albums (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null,
  description text not null default '',
  cover_file_id uuid references public.files(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.albums enable row level security;

drop policy if exists "Albums: select own" on public.albums;
create policy "Albums: select own" on public.albums for select using (auth.uid() = user_id);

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

drop policy if exists "Albums: delete own" on public.albums;
create policy "Albums: delete own" on public.albums for delete using (auth.uid() = user_id);

create table if not exists public.album_items (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  album_id uuid not null references public.albums(id) on delete cascade,
  file_id uuid not null references public.files(id) on delete cascade,
  position integer not null default 0,
  created_at timestamptz not null default now(),
  unique(album_id, file_id)
);

alter table public.album_items enable row level security;

drop policy if exists "Album items: select own" on public.album_items;
create policy "Album items: select own" on public.album_items for select using (auth.uid() = user_id);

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

drop policy if exists "Album items: delete own" on public.album_items;
create policy "Album items: delete own" on public.album_items for delete using (auth.uid() = user_id);

-- 6. Playlists & Playlist Items
create table if not exists public.playlists (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null,
  description text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.playlists enable row level security;

drop policy if exists "Playlists: select own" on public.playlists;
create policy "Playlists: select own" on public.playlists for select using (auth.uid() = user_id);

drop policy if exists "Playlists: insert own" on public.playlists;
create policy "Playlists: insert own" on public.playlists for insert with check (auth.uid() = user_id);

drop policy if exists "Playlists: update own" on public.playlists;
create policy "Playlists: update own" on public.playlists for update using (auth.uid() = user_id) with check (auth.uid() = user_id);

drop policy if exists "Playlists: delete own" on public.playlists;
create policy "Playlists: delete own" on public.playlists for delete using (auth.uid() = user_id);

create table if not exists public.playlist_items (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  playlist_id uuid not null references public.playlists(id) on delete cascade,
  file_id uuid not null references public.files(id) on delete cascade,
  position integer not null default 0,
  created_at timestamptz not null default now(),
  unique(playlist_id, file_id)
);

alter table public.playlist_items enable row level security;

drop policy if exists "Playlist items: select own" on public.playlist_items;
create policy "Playlist items: select own" on public.playlist_items for select using (auth.uid() = user_id);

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

drop policy if exists "Playlist items: delete own" on public.playlist_items;
create policy "Playlist items: delete own" on public.playlist_items for delete using (auth.uid() = user_id);

-- 7. User Contacts (RLS-protected table replacing auth.users.user_metadata.contacts)
create table if not exists public.user_contacts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null default '',
  email text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_user_contacts_user on public.user_contacts(user_id, created_at desc);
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

-- 8. User Notes (RLS-protected table replacing auth.users.user_metadata.notes)
create table if not exists public.user_notes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  text text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_user_notes_user on public.user_notes(user_id, created_at desc);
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

-- 9. User Devices (RLS-protected table replacing auth.users.user_metadata.devices and localStorage)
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

-- 10. Supabase Storage Bucket Policies (kadam-cloud-files)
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
