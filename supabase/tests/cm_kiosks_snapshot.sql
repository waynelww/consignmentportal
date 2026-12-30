-- Snapshot of every Central Market figure, for the kiosk migration test. SCRATCH database only.
-- Creates kiosk_snap.take(label): one row per table (row count + md5 of every row as JSON, sorted),
-- plus the headline CM figures. After the migration, rows of other kiosks are left out and the
-- kiosk_id column is dropped from each row, so "CM unchanged" means byte-identical rows.
CREATE SCHEMA IF NOT EXISTS kiosk_snap;
CREATE TABLE IF NOT EXISTS kiosk_snap.shots (label TEXT, item TEXT, n BIGINT, digest TEXT, PRIMARY KEY (label, item));

-- p_code: the kiosk whose figures are taken. p_scope 'all' also takes every row of the shared
-- tables (stock everywhere, products, staff); 'kiosk' keeps only this kiosk's location and rows,
-- for "another kiosk's activity never changes this one".
CREATE OR REPLACE FUNCTION kiosk_snap.take(p_label TEXT, p_code TEXT DEFAULT 'cm', p_scope TEXT DEFAULT 'all')
RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  t TEXT;
  v_cm UUID;
  v_has_kiosk BOOLEAN;
  v_filter TEXT;
  v_n BIGINT;
  v_d TEXT;
  v_loc UUID := '204fd1da-b517-4651-81ba-58785b373053';
  v_parent TEXT;
  v_fkcol TEXT;
BEGIN
  DELETE FROM kiosk_snap.shots WHERE label = p_label;
  IF to_regclass('public.cm_kiosks') IS NOT NULL THEN
    EXECUTE 'SELECT id, location_id FROM public.cm_kiosks WHERE code = $1' INTO v_cm, v_loc USING p_code;
  END IF;
  FOR t IN
    SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind = 'r'
      AND (c.relname LIKE 'cm\_%' OR c.relname IN ('location_stock', 'stock_transfers', 'products', 'stock_locations', 'crm_vouchers'))
      AND c.relname <> 'cm_kiosks'
    ORDER BY 1
  LOOP
    v_has_kiosk := EXISTS (SELECT 1 FROM information_schema.columns
                           WHERE table_schema = 'public' AND table_name = t AND column_name = 'kiosk_id');
    -- A child table (sale items, shift staff, …) goes with its parent's kiosk.
    v_parent := NULL; v_fkcol := NULL;
    IF NOT v_has_kiosk AND v_cm IS NOT NULL THEN
      SELECT pc.relname, a.attname INTO v_parent, v_fkcol
      FROM pg_constraint c JOIN pg_class pc ON pc.oid = c.confrelid
      JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
      WHERE c.conrelid = ('public.' || t)::regclass AND c.contype = 'f' AND array_length(c.conkey, 1) = 1
        AND EXISTS (SELECT 1 FROM information_schema.columns
                    WHERE table_schema = 'public' AND table_name = pc.relname AND column_name = 'kiosk_id')
      ORDER BY pc.relname LIMIT 1;
    END IF;
    v_filter := CASE
      WHEN v_has_kiosk AND v_cm IS NOT NULL THEN format('WHERE x.kiosk_id = %L', v_cm)
      WHEN v_parent IS NOT NULL THEN format('WHERE x.%I IS NULL OR EXISTS (SELECT 1 FROM public.%I pp WHERE pp.id = x.%I AND pp.kiosk_id = %L)',
                                            v_fkcol, v_parent, v_fkcol, v_cm)
      WHEN p_scope = 'kiosk' AND t = 'location_stock' THEN format('WHERE x.location_id = %L', v_loc)
      WHEN p_scope = 'kiosk' AND t = 'stock_transfers' THEN format('WHERE x.from_location_id = %L OR x.to_location_id = %L', v_loc, v_loc)
      WHEN t = 'stock_locations' THEN 'WHERE x.name <> ''Sunway Pyramid (Pushcart)'''
      ELSE '' END;
    EXECUTE format(
      'SELECT count(*), md5(COALESCE(string_agg(j, E''\n'' ORDER BY j), '''')) FROM ('
      || 'SELECT (to_jsonb(x) - ''kiosk_id'')::text AS j FROM public.%I x %s) s', t, v_filter)
    INTO v_n, v_d;
    INSERT INTO kiosk_snap.shots VALUES (p_label, 'table:' || t, v_n, v_d);
  END LOOP;

  -- Headline figures (also covered by the table digests; listed so the report reads plainly).
  INSERT INTO kiosk_snap.shots
  SELECT p_label, 'figure:' || k, v, NULL FROM (VALUES
    ('zone_rows_active', (SELECT count(*) FROM public.cm_stock_zones z WHERE z.active
                          AND (v_cm IS NULL OR (to_jsonb(z)->>'kiosk_id')::uuid = v_cm))),
    ('display_pairs', (SELECT COALESCE(sum(display_qty), 0) FROM public.cm_stock_zones z
                       WHERE v_cm IS NULL OR (to_jsonb(z)->>'kiosk_id')::uuid = v_cm)),
    ('back_pairs', (SELECT COALESCE(sum(back_qty), 0) FROM public.cm_stock_zones z
                    WHERE v_cm IS NULL OR (to_jsonb(z)->>'kiosk_id')::uuid = v_cm)),
    ('location_total', (SELECT COALESCE(sum(quantity), 0) FROM public.location_stock
                        WHERE location_id = v_loc)),
    ('open_shifts_real', (SELECT count(*) FROM public.cm_shifts s WHERE status = 'open' AND NOT is_test
                          AND (v_cm IS NULL OR (to_jsonb(s)->>'kiosk_id')::uuid = v_cm))),
    ('sales_today_cents', (SELECT COALESCE(round(sum(total) * 100), 0)::bigint FROM public.cm_sales s
                           WHERE NOT is_test AND voided_at IS NULL
                             AND business_day = (now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date
                             AND (v_cm IS NULL OR (to_jsonb(s)->>'kiosk_id')::uuid = v_cm)))
  ) f(k, v);
END $$;
