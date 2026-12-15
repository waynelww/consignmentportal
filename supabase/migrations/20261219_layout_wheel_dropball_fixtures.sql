-- Event Layout Builder: two new 3D styles (wheel = spinning wheel, dropball = drop ball)
-- and three seeded display props: Spinning wheel, Stock box, Drop ball.
--
-- NOT APPLIED. Review, then apply with the Supabase connector (apply_migration) after the
-- operator's OK. Running it twice is safe: a fixture whose name already exists is skipped.
--
-- Depends on: 20261207_layout_fixture_height.sql (layout_fixtures.height) and
-- 20261211_event_layout_parts_checklist.sql (layout_fixtures.style, created there).
--
-- Touches only public.layout_fixtures. No products, location_stock, stock_transfers or
-- Office stock. pg_safeupdate is on: this file has no UPDATE or DELETE.

-- 1 ─ Stock flag. A prop holds no sock stock: no pairs, no colours, not in the stock list,
--     Auto colours or backup maths. The Stock box is style 'box', so the style alone cannot say this.
ALTER TABLE public.layout_fixtures
  ADD COLUMN IF NOT EXISTS no_stock BOOLEAN NOT NULL DEFAULT false;

-- 2 ─ Widen the style check. box, pegboard and counter stay; wheel and dropball are new.
ALTER TABLE public.layout_fixtures DROP CONSTRAINT IF EXISTS layout_fixtures_style_check;
ALTER TABLE public.layout_fixtures
  ADD CONSTRAINT layout_fixtures_style_check
  CHECK (style IN ('box', 'pegboard', 'counter', 'wheel', 'dropball'));

-- 3 ─ Seed the three props. quantity_owned 0, display_capacity 0, no product types (the
--     layout never gives them colours). Sizes are in cm.
INSERT INTO public.layout_fixtures
  (name, width, depth, unit, height, quantity_owned, display_capacity, color, accessories, style, no_stock, active)
SELECT v.name, v.width, v.depth, 'cm', v.height, 0, 0, v.color, '[]'::jsonb, v.style, true, true
FROM (VALUES
  ('Spinning wheel', 60.00::numeric, 60.00::numeric, 180.00::numeric, NULL::text, 'wheel'),
  ('Stock box', 70.00::numeric, 75.00::numeric, 50.00::numeric, '#B08A5A'::text, 'box'),
  ('Drop ball', 80.00::numeric, 28.00::numeric, 150.00::numeric, NULL::text, 'dropball')
) AS v(name, width, depth, height, color, style)
WHERE NOT EXISTS (
  SELECT 1 FROM public.layout_fixtures f
  WHERE lower(btrim(f.name)) = lower(v.name)
);
