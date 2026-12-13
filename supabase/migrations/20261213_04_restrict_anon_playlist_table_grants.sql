-- Restrict playlist tables to authenticated sessions only.
-- RLS policies already scope every operation to auth.uid(); remove the
-- accidental anon table grants so anonymous sessions cannot reach these tables.
REVOKE ALL PRIVILEGES ON TABLE public.playlists, public.playlist_items FROM anon;

-- Authenticated clients need row-level CRUD, but must never be able to
-- truncate tables, create foreign-key references, or attach triggers.
REVOKE TRUNCATE, REFERENCES, TRIGGER
ON ALL TABLES IN SCHEMA public
FROM authenticated;
