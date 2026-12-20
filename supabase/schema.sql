-- Kadam Cloud PostgreSQL Schema & Row Level Security (Supabase)
-- Storage bucket expected: kadam-cloud-files

create extension if not exists "pgcrypto";

-- Shared trigger helper: prevent client-side modification of user_id ownership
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
revoke all on table public.profiles from public, anon, authenticated;
grant select, insert, delete on table public.profiles to authenticated;
grant update (full_name, avatar_path, default_view, birth_day, birth_month, birth_year, country, updated_at)
  on table public.profiles to authenticated;

drop policy if exists "Profiles: select own" on public.profiles;
create policy "Profiles: select own"
  on public.profiles for select
  to authenticated
  using (auth.uid() = id);

drop policy if exists "Profiles: insert own" on public.profiles;
create policy "Profiles: insert own"
  on public.profiles for insert
  to authenticated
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

drop policy if exists "Profiles: update own" on public.profiles;
create policy "Profiles: update own"
  on public.profiles for update
  to authenticated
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

drop policy if exists "Profiles: delete own" on public.profiles;
create policy "Profiles: delete own"
  on public.profiles for delete
  to authenticated
  using (auth.uid() = id);

create or replace function public.protect_profile_privileged_fields()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_role text := coalesce(current_setting('request.jwt.claim.role', true), auth.role());
begin
  if v_role is distinct from 'service_role' then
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

create or replace function public.sync_profile_email_from_auth_user()
returns trigger
language plpgsql
security definer set search_path = public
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
revoke all on table public.folders from public, anon;
grant select, insert, update, delete on table public.folders to authenticated;

drop trigger if exists trg_folders_immutable_user on public.folders;
create trigger trg_folders_immutable_user
  before update on public.folders
  for each row execute procedure public.enforce_immutable_user_id();

drop policy if exists "Folders: select own" on public.folders;
create policy "Folders: select own"
  on public.folders for select
  to authenticated
  using (auth.uid() = user_id);

drop policy if exists "Folders: insert own" on public.folders;
create policy "Folders: insert own"
  on public.folders for insert
  to authenticated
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
  to authenticated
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
  to authenticated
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
revoke all on table public.files from public, anon;
grant select, insert, update, delete on table public.files to authenticated;

drop trigger if exists trg_files_immutable_user on public.files;
create trigger trg_files_immutable_user
  before update on public.files
  for each row execute procedure public.enforce_immutable_user_id();

drop policy if exists "Files: select own" on public.files;
create policy "Files: select own"
  on public.files for select
  to authenticated
  using (auth.uid() = user_id);

drop policy if exists "Files: insert own" on public.files;
create policy "Files: insert own"
  on public.files for insert
  to authenticated
  with check (
    auth.uid() = user_id
    and not (files.storage_path ~* '(^|/)(\.|%2e){1,2}(/|$)')
    and not (files.storage_path ~* '%2f|%5c')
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
  to authenticated
  using (auth.uid() = user_id)
  with check (
    auth.uid() = user_id
    and not (files.storage_path ~* '(^|/)(\.|%2e){1,2}(/|$)')
    and not (files.storage_path ~* '%2f|%5c')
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
  to authenticated
  using (auth.uid() = user_id);

-- 4. Shared Links (hashed token storage + server-controlled view_count)
create table if not exists public.shared_links (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  file_id uuid references public.files(id) on delete cascade,
  folder_id uuid references public.folders(id) on delete cascade,
  token text unique,
  token_hash text unique,
  is_public boolean not null default true,
  expires_at timestamptz,
  view_count integer not null default 0,
  created_at timestamptz not null default now(),
  constraint shared_links_target_check check (
    (file_id is not null and folder_id is null) or
    (file_id is null and folder_id is not null)
  ),
  constraint shared_links_token_presence_check check (
    token_hash is not null or token is not null
  )
);

create index if not exists idx_shared_links_user on public.shared_links(user_id);
create index if not exists idx_shared_links_token on public.shared_links(token);
create index if not exists idx_shared_links_token_hash on public.shared_links(token_hash) where token_hash is not null;
alter table public.shared_links enable row level security;
revoke all on table public.shared_links from public, anon, authenticated;
grant select, delete on table public.shared_links to authenticated;
grant insert (user_id, file_id, folder_id, token_hash, is_public, expires_at) on table public.shared_links to authenticated;
grant update (is_public, expires_at, token_hash) on table public.shared_links to authenticated;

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
  if v_role is distinct from 'service_role' then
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

drop policy if exists "Shared links: select own" on public.shared_links;
create policy "Shared links: select own"
  on public.shared_links for select
  to authenticated
  using (auth.uid() = user_id);

drop policy if exists "Shared links: insert own" on public.shared_links;
create policy "Shared links: insert own"
  on public.shared_links for insert
  to authenticated
  with check (
    auth.uid() = user_id
    and coalesce(view_count, 0) = 0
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
  to authenticated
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
  to authenticated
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
revoke all on table public.albums from public, anon;
grant select, insert, update, delete on table public.albums to authenticated;

drop trigger if exists trg_albums_immutable_user on public.albums;
create trigger trg_albums_immutable_user
  before update on public.albums
  for each row execute procedure public.enforce_immutable_user_id();

drop policy if exists "Albums: select own" on public.albums;
create policy "Albums: select own" on public.albums for select to authenticated using (auth.uid() = user_id);

drop policy if exists "Albums: insert own" on public.albums;
create policy "Albums: insert own" on public.albums for insert to authenticated with check (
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
  to authenticated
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
create policy "Albums: delete own" on public.albums for delete to authenticated using (auth.uid() = user_id);

create table if not exists public.album_items (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  album_id uuid not null references public.albums(id) on delete cascade,
  file_id uuid not null references public.files(id) on delete cascade,
  position integer not null default 0,
  created_at timestamptz not null default now(),
  unique(album_id, file_id)
);

create index if not exists idx_album_items_order on public.album_items(album_id, position, created_at);
alter table public.album_items enable row level security;
revoke all on table public.album_items from public, anon;
grant select, insert, update, delete on table public.album_items to authenticated;

drop trigger if exists trg_album_items_immutable_user on public.album_items;
create trigger trg_album_items_immutable_user
  before update on public.album_items
  for each row execute procedure public.enforce_immutable_user_id();

drop policy if exists "Album items: select own" on public.album_items;
create policy "Album items: select own" on public.album_items for select to authenticated using (auth.uid() = user_id);

drop policy if exists "Album items: insert own" on public.album_items;
create policy "Album items: insert own" on public.album_items for insert to authenticated with check (
  auth.uid() = user_id
  and exists (select 1 from public.albums a where a.id = album_items.album_id and a.user_id = auth.uid())
  and exists (select 1 from public.files f where f.id = album_items.file_id and f.user_id = auth.uid())
);

drop policy if exists "Album items: update own" on public.album_items;
create policy "Album items: update own" on public.album_items for update
  to authenticated
  using (auth.uid() = user_id)
  with check (
    auth.uid() = user_id
    and exists (select 1 from public.albums a where a.id = album_items.album_id and a.user_id = auth.uid())
    and exists (select 1 from public.files f where f.id = album_items.file_id and f.user_id = auth.uid())
  );

drop policy if exists "Album items: delete own" on public.album_items;
create policy "Album items: delete own" on public.album_items for delete to authenticated using (auth.uid() = user_id);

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
revoke all on table public.playlists from public, anon;
grant select, insert, update, delete on table public.playlists to authenticated;

drop trigger if exists trg_playlists_immutable_user on public.playlists;
create trigger trg_playlists_immutable_user
  before update on public.playlists
  for each row execute procedure public.enforce_immutable_user_id();

drop policy if exists "Playlists: select own" on public.playlists;
create policy "Playlists: select own" on public.playlists for select to authenticated using (auth.uid() = user_id);

drop policy if exists "Playlists: insert own" on public.playlists;
create policy "Playlists: insert own" on public.playlists for insert to authenticated with check (auth.uid() = user_id);

drop policy if exists "Playlists: update own" on public.playlists;
create policy "Playlists: update own" on public.playlists for update to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);

drop policy if exists "Playlists: delete own" on public.playlists;
create policy "Playlists: delete own" on public.playlists for delete to authenticated using (auth.uid() = user_id);

create table if not exists public.playlist_items (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  playlist_id uuid not null references public.playlists(id) on delete cascade,
  file_id uuid not null references public.files(id) on delete cascade,
  position integer not null default 0,
  created_at timestamptz not null default now(),
  unique(playlist_id, file_id)
);

create index if not exists idx_playlist_items_order on public.playlist_items(playlist_id, position, created_at);
alter table public.playlist_items enable row level security;
revoke all on table public.playlist_items from public, anon;
grant select, insert, update, delete on table public.playlist_items to authenticated;

drop trigger if exists trg_playlist_items_immutable_user on public.playlist_items;
create trigger trg_playlist_items_immutable_user
  before update on public.playlist_items
  for each row execute procedure public.enforce_immutable_user_id();

drop policy if exists "Playlist items: select own" on public.playlist_items;
create policy "Playlist items: select own" on public.playlist_items for select to authenticated using (auth.uid() = user_id);

drop policy if exists "Playlist items: insert own" on public.playlist_items;
create policy "Playlist items: insert own" on public.playlist_items for insert to authenticated with check (
  auth.uid() = user_id
  and exists (select 1 from public.playlists p where p.id = playlist_items.playlist_id and p.user_id = auth.uid())
  and exists (select 1 from public.files f where f.id = playlist_items.file_id and f.user_id = auth.uid())
);

drop policy if exists "Playlist items: update own" on public.playlist_items;
create policy "Playlist items: update own" on public.playlist_items for update
  to authenticated
  using (auth.uid() = user_id)
  with check (
    auth.uid() = user_id
    and exists (select 1 from public.playlists p where p.id = playlist_items.playlist_id and p.user_id = auth.uid())
    and exists (select 1 from public.files f where f.id = playlist_items.file_id and f.user_id = auth.uid())
  );

drop policy if exists "Playlist items: delete own" on public.playlist_items;
create policy "Playlist items: delete own" on public.playlist_items for delete to authenticated using (auth.uid() = user_id);

-- 7. User Devices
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
revoke all on table public.user_devices from public, anon;
grant select, insert, update, delete on table public.user_devices to authenticated;

drop trigger if exists trg_user_devices_immutable_user on public.user_devices;
create trigger trg_user_devices_immutable_user
  before update on public.user_devices
  for each row execute procedure public.enforce_immutable_user_id();

drop policy if exists "User devices: select own" on public.user_devices;
create policy "User devices: select own" on public.user_devices for select to authenticated using (auth.uid() = user_id);

drop policy if exists "User devices: insert own" on public.user_devices;
create policy "User devices: insert own"
  on public.user_devices for insert
  to authenticated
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
  to authenticated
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
create policy "User devices: delete own" on public.user_devices for delete to authenticated using (auth.uid() = user_id);

-- 8. Persistent Device Pairing Challenges (replaces in-memory Map; stores token_hash only)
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

drop policy if exists "Device pairing: select own" on public.device_pairing_challenges;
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

-- 11. Persistent Atomic Rate Limiting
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

-- 12. Supabase Storage Bucket Policies (kadam-cloud-files)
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
  elsif v_owner_type is not null then
    v_owner_using := format(' and (owner is null or %s = %s)', v_owner_expr, v_uid_expr);
    v_owner_check := format(' and %s = %s', v_owner_expr, v_uid_expr);
  elsif v_owner_id_type is not null then
    v_owner_using := ' and (owner_id is null or owner_id::text = auth.uid()::text)';
    v_owner_check := ' and owner_id::text = auth.uid()::text';
  end if;

  execute 'drop policy if exists "Storage: read own kadam-cloud-files" on storage.objects';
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

  execute 'drop policy if exists "Storage: upload own kadam-cloud-files" on storage.objects';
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

  execute 'drop policy if exists "Storage: update own kadam-cloud-files" on storage.objects';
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

  execute 'drop policy if exists "Storage: delete own kadam-cloud-files" on storage.objects';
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

  execute 'drop policy if exists "Storage: restrict kadam-cloud-files access" on storage.objects';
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

  execute 'drop policy if exists "Storage: restrict kadam-cloud-files update ownership" on storage.objects';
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

-- Trigger-only SECURITY DEFINER helpers are not public RPC endpoints.
revoke all on function public.enforce_immutable_user_id() from public, anon, authenticated;
revoke all on function public.protect_profile_privileged_fields() from public, anon, authenticated;
revoke all on function public.protect_shared_link_columns() from public, anon, authenticated;
revoke all on function public.sync_profile_email_from_auth_user() from public, anon, authenticated;

-- 13. Remote Import Jobs (Server-to-Cloud Download)
create table if not exists public.remote_import_jobs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  source_url text not null check (char_length(source_url) between 1 and 2048),
  source_url_hash text not null check (char_length(source_url_hash) = 64),
  folder_id uuid references public.folders(id) on delete set null,
  file_name text not null check (char_length(file_name) between 1 and 255),
  mime_type text not null default 'application/octet-stream',
  storage_path text,
  file_id uuid references public.files(id) on delete set null,
  total_bytes bigint check (total_bytes is null or total_bytes >= 0),
  downloaded_bytes bigint not null default 0 check (downloaded_bytes >= 0),
  uploaded_bytes bigint not null default 0 check (uploaded_bytes >= 0),
  transferred_bytes bigint not null default 0 check (transferred_bytes >= 0),
  progress_pct integer not null default 0 check (progress_pct between 0 and 100),
  speed_bytes_per_sec double precision not null default 0 check (speed_bytes_per_sec >= 0),
  eta_seconds integer check (eta_seconds is null or eta_seconds >= 0),
  status text not null default 'waiting' check (
    status in (
      'waiting',
      'connecting',
      'downloading',
      'uploading',
      'paused',
      'completed',
      'failed',
      'cancelled'
    )
  ),
  supports_range boolean not null default false,
  etag text,
  last_modified text,
  error_message text,
  retry_count integer not null default 0 check (retry_count >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  completed_at timestamptz
);

create index if not exists idx_remote_import_jobs_user_created
  on public.remote_import_jobs (user_id, created_at desc);

create index if not exists idx_remote_import_jobs_status
  on public.remote_import_jobs (status);

create unique index if not exists idx_remote_import_active_dup
  on public.remote_import_jobs (
    user_id,
    source_url_hash,
    coalesce(folder_id, '00000000-0000-0000-0000-000000000000'::uuid)
  )
  where status in ('waiting', 'connecting', 'downloading', 'uploading', 'paused');

alter table public.remote_import_jobs enable row level security;
revoke all on table public.remote_import_jobs from public, anon, authenticated;
grant select on table public.remote_import_jobs to authenticated;
grant all on table public.remote_import_jobs to service_role;

drop policy if exists "Remote import jobs: select own" on public.remote_import_jobs;
create policy "Remote import jobs: select own"
  on public.remote_import_jobs for select
  to authenticated
  using (auth.uid() = user_id);

drop trigger if exists trg_remote_import_jobs_immutable_user on public.remote_import_jobs;
create trigger trg_remote_import_jobs_immutable_user
  before update on public.remote_import_jobs
  for each row execute procedure public.enforce_immutable_user_id();