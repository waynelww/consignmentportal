-- Packing photos at pack-out and pack-back (event checklist).
--
-- NOT APPLIED YET. Show the operator this SQL and get an explicit OK before
-- apply_migration (handbook rule 1). Apply it before deploying the code that
-- reads event_pack_photos, or the checklist photo lines fail.
--
-- event_pack_photos: one row per photo. stage 'out' = pack-out, 'back' = pack-back.
-- Files live in the PRIVATE bucket event-pack-photos (5 MB, jpg / png / webp).
-- Photos are served only through short-lived signed URLs, never public.
-- Service role only: the app reads and writes through the server.
CREATE TABLE IF NOT EXISTS public.event_pack_photos (
  id           UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id     UUID        NOT NULL REFERENCES public.events(id) ON DELETE CASCADE,
  stage        TEXT        NOT NULL CHECK (stage IN ('out', 'back')),
  path         TEXT        NOT NULL,
  uploaded_by  UUID        REFERENCES public.profiles(id) ON DELETE SET NULL,
  uploaded_via TEXT        NOT NULL CHECK (uploaded_via IN ('admin', 'share')),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS event_pack_photos_event_stage_idx
  ON public.event_pack_photos (event_id, stage, created_at);

ALTER TABLE public.event_pack_photos ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.event_pack_photos FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.event_pack_photos TO service_role;

-- Append-only log of deletions (admin only, with who and why). The photo row
-- and its file are removed; this row keeps the record.
CREATE TABLE IF NOT EXISTS public.event_pack_photo_log (
  id          BIGINT      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  event_id    UUID        NOT NULL REFERENCES public.events(id) ON DELETE CASCADE,
  photo_id    UUID        NOT NULL,
  stage       TEXT        NOT NULL CHECK (stage IN ('out', 'back')),
  path        TEXT        NOT NULL,
  action      TEXT        NOT NULL CHECK (action IN ('deleted')),
  actor_id    UUID        REFERENCES public.profiles(id) ON DELETE SET NULL,
  reason      TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.event_pack_photo_log ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.event_pack_photo_log FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON public.event_pack_photo_log TO service_role;

-- Private bucket: no public read; the server signs URLs that expire.
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('event-pack-photos', 'event-pack-photos', false, 5242880, ARRAY['image/jpeg', 'image/png', 'image/webp'])
ON CONFLICT (id) DO UPDATE SET public = false, file_size_limit = 5242880,
  allowed_mime_types = ARRAY['image/jpeg', 'image/png', 'image/webp'];
