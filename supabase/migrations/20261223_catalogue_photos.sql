-- Colour Catalogue photos (one photo per SKU, replaces the Shopify variant image).
--
-- NOT APPLIED YET. Show the operator this SQL and get an explicit OK before
-- apply_migration (handbook rule 1). Until it is applied the Colour Catalogue
-- still works: it falls back to Shopify photos, and the Catalogue photos page
-- says the photo store is not set up yet.
--
-- catalogue_photos: one row per SKU (A6, H13, K3, V6 ...). `path` is the screen
-- copy (longest side 600 px), `pdf_path` the small copy for the PDF (320 px).
-- Files live in the PRIVATE bucket catalogue-photos (2 MB, jpg / png / webp) and
-- are shown only through short-lived signed URLs. Service role only: the app
-- reads and writes through the server (admin and ops upload; stores only see).
CREATE TABLE IF NOT EXISTS public.catalogue_photos (
  sku          TEXT        PRIMARY KEY CHECK (sku ~ '^[A-Z0-9-]{1,20}$'),
  path         TEXT        NOT NULL,
  pdf_path     TEXT        NOT NULL,
  uploaded_by  UUID        REFERENCES public.profiles(id) ON DELETE SET NULL,
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.catalogue_photos ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.catalogue_photos FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.catalogue_photos TO service_role;

-- Append-only history: who uploaded, replaced or removed which photo, and when.
CREATE TABLE IF NOT EXISTS public.catalogue_photo_log (
  id          BIGINT      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  sku         TEXT        NOT NULL,
  action      TEXT        NOT NULL CHECK (action IN ('uploaded', 'replaced', 'removed')),
  via         TEXT        NOT NULL CHECK (via IN ('single', 'zip')),
  path        TEXT,
  actor_id    UUID        REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS catalogue_photo_log_sku_idx ON public.catalogue_photo_log (sku, created_at DESC);

ALTER TABLE public.catalogue_photo_log ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.catalogue_photo_log FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON public.catalogue_photo_log TO service_role;

-- Private bucket: no public read; the server signs URLs that expire.
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('catalogue-photos', 'catalogue-photos', false, 2097152, ARRAY['image/jpeg', 'image/png', 'image/webp'])
ON CONFLICT (id) DO UPDATE SET public = false, file_size_limit = 2097152,
  allowed_mime_types = ARRAY['image/jpeg', 'image/png', 'image/webp'];
