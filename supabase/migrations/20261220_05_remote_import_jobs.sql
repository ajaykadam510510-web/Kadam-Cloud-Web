-- =============================================================================
-- Migration 05: Remote Import Jobs (Server-to-Cloud Download)
-- Idempotent, non-destructive migration for Kadam Cloud.
-- Bucket remains PRIVATE ('kadam-cloud-files').
-- Authenticated users can only SELECT their own jobs; all mutations run
-- strictly through the authenticated Express backend via service_role.
-- =============================================================================

begin;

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

-- Prevent duplicate active imports of the exact same URL into the same destination folder per user
create unique index if not exists idx_remote_import_active_dup
  on public.remote_import_jobs (
    user_id,
    source_url_hash,
    coalesce(folder_id, '00000000-0000-0000-0000-000000000000'::uuid)
  )
  where status in ('waiting', 'connecting', 'downloading', 'uploading', 'paused');

-- Enable strict Row Level Security
alter table public.remote_import_jobs enable row level security;

-- Lock down direct client writes; backend service_role enforces SSRF, quota, and ownership
revoke all on table public.remote_import_jobs from public, anon, authenticated;
grant select on table public.remote_import_jobs to authenticated;
grant all on table public.remote_import_jobs to service_role;

drop policy if exists "Remote import jobs: select own" on public.remote_import_jobs;
create policy "Remote import jobs: select own"
  on public.remote_import_jobs for select
  to authenticated
  using (auth.uid() = user_id);

-- Enforce immutable ownership if any service-adjacent role ever updates rows
drop trigger if exists trg_remote_import_jobs_immutable_user on public.remote_import_jobs;
create trigger trg_remote_import_jobs_immutable_user
  before update on public.remote_import_jobs
  for each row execute procedure public.enforce_immutable_user_id();

commit;
