-- Event Layout Builder — fixture height (for the 3D view).
--
-- Adds an optional height to the fixture library. It is in the fixture's own
-- unit (the same unit as its width and depth). NULL = use the default height
-- for the fixture, chosen by name in code (lib/layout/heights.ts), so existing
-- fixtures need no backfill and nothing else changes.
--
-- Touches only layout_fixtures. No layout content, version, stock output,
-- event stock or Office (HQ) stock is read or written.
--
-- NOT APPLIED. Apply with the Supabase connector (apply_migration) or paste
-- into the SQL editor after operator OK.

ALTER TABLE public.layout_fixtures
  ADD COLUMN IF NOT EXISTS height NUMERIC(8,2) CHECK (height IS NULL OR height > 0);
