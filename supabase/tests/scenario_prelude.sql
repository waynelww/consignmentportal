-- SCRATCH databases only (scripts/test-cm-sql-scenarios.sh). The SQL scenarios insert bare products
-- (sku, name, category); the real table needs more columns, so give them harmless defaults here.
ALTER TABLE public.products ALTER COLUMN color SET DEFAULT 'Black';
ALTER TABLE public.products ALTER COLUMN selling_price SET DEFAULT 12;
ALTER TABLE public.products ALTER COLUMN cost_price SET DEFAULT 4;
