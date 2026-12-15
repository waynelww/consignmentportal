-- LOCAL TEST DATABASE ONLY. Not a migration: never apply to the live project.
-- Columns the live database has that no file in supabase/migrations creates (found by the phone audit
-- against a fresh local stack). Added here so the local test copy behaves like the live one.
ALTER TABLE public.products ADD COLUMN IF NOT EXISTS image_url TEXT;
ALTER TABLE public.commission_periods ADD COLUMN IF NOT EXISTS invoice_no INT;
NOTIFY pgrst, 'reload schema';
