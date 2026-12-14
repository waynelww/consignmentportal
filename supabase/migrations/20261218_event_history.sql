-- Event history (past events, sheet + XCMS snapshots) and Shopify colour-level sales.
-- Not applied yet: operator approval required before running against the database.
-- Seed rows come from supabase/seed/event_history_sheet.csv and event_history_shopify_map.csv.

ALTER TABLE public.events
  ADD COLUMN IF NOT EXISTS category text NOT NULL DEFAULT 'other'
  CHECK (category IN ('bazaar','mall','festival','sport','other'));

CREATE TABLE IF NOT EXISTS public.event_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id uuid UNIQUE REFERENCES public.events(id) ON DELETE SET NULL,
  name text NOT NULL,
  start_date date NOT NULL,
  end_date date NOT NULL,
  days integer NOT NULL CHECK (days > 0),
  category text NOT NULL DEFAULT 'other' CHECK (category IN ('bazaar','mall','festival','sport','other')),
  sales numeric(12,2) NOT NULL DEFAULT 0,
  rental numeric(12,2) NOT NULL DEFAULT 0,
  pt_cost numeric(12,2) NOT NULL DEFAULT 0,
  pt_days integer NOT NULL DEFAULT 0,
  ft_cost numeric(12,2) NOT NULL DEFAULT 0,
  delivery numeric(12,2) NOT NULL DEFAULT 0,
  ankle integer NOT NULL DEFAULT 0,
  half integer NOT NULL DEFAULT 0,
  crew integer NOT NULL DEFAULT 0,
  no_show integer NOT NULL DEFAULT 0,
  designed integer NOT NULL DEFAULT 0,
  kids integer NOT NULL DEFAULT 0,
  patches integer NOT NULL DEFAULT 0,
  totebags integer NOT NULL DEFAULT 0,
  source text NOT NULL CHECK (source IN ('sheet','xcms')),
  notes text,
  fixed_cost numeric(12,2) GENERATED ALWAYS AS (rental + pt_cost + ft_cost + delivery) STORED,
  profit numeric(12,2) GENERATED ALWAYS AS (sales - (rental + pt_cost + ft_cost + delivery)) STORED,
  sales_per_day numeric(12,2) GENERATED ALWAYS AS (sales / days) STORED,
  pairs integer GENERATED ALWAYS AS (ankle + half + crew + no_show + designed + kids) STORED,
  shopify_location_id text,
  shopify_from date,
  shopify_to date,
  shopify_sales numeric(12,2),
  shopify_synced_at timestamptz,
  shopify_import_attempts integer NOT NULL DEFAULT 0,
  shopify_import_error text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.event_history_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  history_id uuid NOT NULL REFERENCES public.event_history(id) ON DELETE CASCADE,
  sku text NOT NULL,
  product_id uuid REFERENCES public.products(id) ON DELETE SET NULL,
  qty integer NOT NULL DEFAULT 0,
  net_sales numeric(12,2) NOT NULL DEFAULT 0,
  is_pair boolean NOT NULL DEFAULT true,
  UNIQUE (history_id, sku)
);

CREATE TABLE IF NOT EXISTS public.event_history_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  history_id uuid NOT NULL REFERENCES public.event_history(id) ON DELETE CASCADE,
  field text NOT NULL,
  old_value text,
  new_value text,
  reason text NOT NULL,
  changed_by text,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.event_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.event_history_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.event_history_log ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.event_history, public.event_history_items, public.event_history_log FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.event_history, public.event_history_items, public.event_history_log TO service_role;

-- sheet seed
INSERT INTO public.event_history (name, start_date, end_date, days, category, sales, rental, pt_cost, pt_days, ft_cost, delivery, ankle, half, crew, no_show, designed, kids, patches, totebags, source) VALUES
  ('Slayma', '2025-02-07', '2025-02-09', 3, 'bazaar', 6000, 700, 360, 3, 300, 260, 209, 225, 176, 0, 12, 0, 0, 0, 'sheet'),
  ('Love Music Fest', '2025-02-21', '2025-02-23', 3, 'festival', 5600, 900, 720, 6, 300, 300, 250, 211, 125, 0, 9, 0, 0, 0, 'sheet'),
  ('Daramera Market', '2025-03-14', '2025-03-16', 3, 'bazaar', 872.37, 0, 600, 5, 300, 220, 32, 22, 20, 0, 12, 0, 0, 0, 'sheet'),
  ('Chenta Raya', '2025-03-14', '2025-03-16', 3, 'bazaar', 3005.26, 850, 720, 6, 300, 220, 74, 72, 97, 0, 59, 0, 0, 0, 'sheet'),
  ('Naluri Hati', '2025-03-21', '2025-03-23', 3, 'bazaar', 2478.97, 1450, 720, 6, 300, 220, 73, 59, 56, 0, 33, 0, 0, 0, 'sheet'),
  ('SkateJamz', '2025-04-11', '2025-04-11', 1, 'sport', 326.09, 0, 240, 2, 300, 130, 32, 1, 2, 0, 0, 0, 0, 0, 'sheet'),
  ('Trendsetter Market', '2025-04-12', '2025-04-13', 2, 'mall', 543.17, 450, 480, 4, 300, 190, 28, 121, 14, 0, 1, 0, 0, 0, 'sheet'),
  ('Publika', '2025-04-21', '2025-04-27', 7, 'mall', 5335.87, 1500, 1080, 9, 300, 180, 154, 212, 144, 0, 32, 0, 0, 0, 'sheet'),
  ('SuperHero Alley', '2025-04-26', '2025-04-27', 2, 'mall', 1281.04, 450, 240, 2, 300, 260, 41, 35, 38, 0, 6, 0, 0, 0, 'sheet'),
  ('Slaymaa 2.0', '2025-05-02', '2025-05-04', 3, 'bazaar', 5064.82, 850, 720, 6, 300, 340, 121, 151, 160, 0, 35, 0, 0, 0, 'sheet'),
  ('BNF', '2025-05-23', '2025-05-25', 3, 'festival', 5703.45, 850, 720, 6, 300, 325, 183, 173, 131, 0, 61, 0, 0, 0, 'sheet'),
  ('MessyTRX', '2025-05-30', '2025-06-01', 3, 'bazaar', 5880.48, 1000, 720, 6, 300, 355, 179, 194, 162, 0, 53, 0, 0, 0, 'sheet'),
  ('AEON Metro Prima', '2025-06-13', '2025-06-15', 3, 'mall', 1080.18, 750, 720, 6, 300, 400, 76, 33, 5, 0, 0, 0, 0, 0, 'sheet'),
  ('GreenRoom', '2025-06-28', '2025-06-29', 2, 'bazaar', 2436.74, 500, 480, 4, 300, 290, 39, 47, 65, 0, 0, 0, 0, 0, 'sheet'),
  ('Spring Galore', '2025-07-04', '2025-07-06', 3, 'bazaar', 3464.02, 750, 360, 3, 300, 160, 139, 109, 85, 0, 0, 0, 0, 0, 'sheet'),
  ('AOS', '2025-07-26', '2025-07-27', 2, 'festival', 12121.94, 3040, 720, 6, 300, 530, 283, 392, 373, 0, 110, 0, 0, 0, 'sheet'),
  ('SantaiMaa', '2025-07-31', '2025-08-03', 4, 'bazaar', 7458.15, 900, 1320, 11, 300, 352.7, 176, 346, 212, 0, 18, 0, 0, 0, 'sheet'),
  ('LalaVibe Market', '2025-08-30', '2025-09-01', 3, 'mall', 2547.86, 600, 720, 6, 300, 320, 107, 46, 51, 0, 30, 24, 0, 0, 'sheet'),
  ('Boom+', '2025-09-05', '2025-09-07', 3, 'sport', 9565.65, 0, 240, 2, 300, 524.7, 293, 281, 239, 0, 108, 0, 0, 0, 'sheet'),
  ('Hausboom', '2025-10-11', '2025-10-12', 2, 'festival', 19916.12, 2500, 1690, 14, 1500, 641.8, 522, 657, 479, 0, 463, 27, 229, 0, 'sheet'),
  ('Lahlahland', '2025-11-01', '2025-11-02', 2, 'festival', 9538.11, 0, 720, 6, 300, 320, 244, 496, 264, 0, 0, 0, 65, 0, 'sheet'),
  ('Johor Marathon', '2025-11-07', '2025-11-09', 2, 'sport', 4647.73, 0, 720, 6, 300, 1832, 161, 199, 118, 0, 0, 0, 0, 0, 'sheet'),
  ('Hoholand', '2025-12-11', '2025-12-14', 4, 'festival', 11180.9, 4120, 1940, 16, 300, 300, 494, 474, 256, 0, 0, 0, 0, 0, 'sheet'),
  ('Rocket Event', '2025-12-31', '2026-01-04', 5, 'festival', 5285.77, 0, 2640, 22, 300, 1400, 78, 257, 202, 0, 0, 0, 154, 0, 'sheet'),
  ('SantaiMaa 2026', '2026-03-05', '2026-03-15', 11, 'bazaar', 8803.07, 1300, 2510, 21, 300, 280, 157, 288, 314, 9, 49, 13, 0, 0, 'sheet'),
  ('SummerDaze (1)', '2026-04-10', '2026-04-12', 3, 'bazaar', 1543.45, 825, 720, 6, 300, 280, 54, 44, 29, 7, 6, 0, 117, 0, 'sheet'),
  ('SummerDaze (2)', '2026-04-17', '2026-04-19', 3, 'bazaar', 1390.01, 825, 720, 6, 300, 280, 22, 53, 32, 6, 5, 0, 132, 0, 'sheet'),
  ('TheLorong', '2026-05-11', '2026-05-17', 7, 'bazaar', 1068.55, 800, 1000, 8, 300, 280, 47, 11, 9, 0, 19, 0, 0, 0, 'sheet'),
  ('BNF 2026', '2026-05-22', '2026-05-24', 3, 'festival', 4613.39, 1050, 1080, 9, 300, 280, 70, 188, 69, 0, 44, 0, 378, 0, 'sheet'),
  ('Goodday', '2026-05-30', '2026-05-31', 2, 'bazaar', 2766.27, 900, 0, 0, 300, 280, 53, 123, 69, 0, 2, 12, 254, 0, 'sheet'),
  ('PCFS', '2026-06-14', '2026-06-14', 1, 'bazaar', 797.43, 0, 0, 0, 300, 320, 21, 24, 22, 0, 0, 0, 0, 0, 'sheet'),
  ('Sport Expo', '2026-06-19', '2026-06-21', 3, 'sport', 7374.51, 4452, 1080, 9, 300, 280, 172, 258, 99, 20, 0, 17, 208, 0, 'sheet'),
  ('PestaKita', '2026-06-26', '2026-06-28', 3, 'bazaar', 3621.73, 1000, 1149, 10, 300, 280, 65, 123, 49, 0, 24, 1, 89, 0, 'sheet'),
  ('SantaimaaxLovefoodfest', '2026-07-30', '2026-08-02', 4, 'bazaar', 4490.67, 1250, 1410, 12, 300, 280, 58, 153, 90, 0, 33, 0, 151, 0, 'sheet'),
  ('AOS 26', '2026-08-01', '2026-08-02', 2, 'festival', 14681, 3800, 1960, 16, 300, 280, 197, 396, 233, 48, 160, 0, 711, 0, 'sheet'),
  ('Outdoor Expo', '2026-08-07', '2026-08-09', 3, 'sport', 9222.31, 2000, 870, 7, 300, 280, 180, 294, 132, 0, 63, 30, 482, 0, 'sheet'),
  ('TheMessy x Brik', '2026-08-22', '2026-08-23', 2, 'bazaar', 1524.88, 1350, 270, 2, 300, 280, 14, 20, 17, 0, 0, 0, 34, 0, 'sheet'),
  ('BOOM+', '2026-09-11', '2026-09-13', 3, 'sport', 41623.49, 0, 3641.81, 30, 300, 1629.1, 280, 222, 131, 0, 1395, 0, 936, 0, 'sheet'),
  ('LahLahLand', '2026-10-10', '2026-10-11', 2, 'festival', 13893.78, 4300, 1055, 9, 300, 596, 120, 312, 173, 40, 204, 32, 736, 0, 'sheet'),
  ('MySihat Expo', '2026-10-09', '2026-10-11', 3, 'sport', 5001.89, 3700, 1080, 9, 300, 280, 103, 207, 77, 17, 0, 15, 28, 0, 'sheet'),
  ('Battle Of Purple', '2026-10-24', '2026-10-24', 1, 'sport', 1497.11, 0, 0, 0, 300, 280, 14, 59, 16, 0, 0, 0, 639, 0, 'sheet'),
  ('Boom+ PickleBall', '2026-11-21', '2026-11-21', 1, 'sport', 713.51, 0, 60, 1, 300, 280, 14, 34, 1, 0, 0, 0, 55, 0, 'sheet');

-- Shopify mappings (31). Matched on exact event name; names are unique for source 'sheet'.
UPDATE public.event_history SET shopify_location_id = 'gid://shopify/Location/97652212020', shopify_from = '2025-05-23', shopify_to = '2025-05-25', shopify_sales = 5703.45 WHERE source = 'sheet' AND name = 'BNF';
UPDATE public.event_history SET shopify_location_id = 'gid://shopify/Location/97652212020', shopify_from = '2025-05-30', shopify_to = '2025-06-01', shopify_sales = 5880.48 WHERE source = 'sheet' AND name = 'MessyTRX';
UPDATE public.event_history SET shopify_location_id = 'gid://shopify/Location/97652212020', shopify_from = '2025-06-13', shopify_to = '2025-06-15', shopify_sales = 1080.18 WHERE source = 'sheet' AND name = 'AEON Metro Prima';
UPDATE public.event_history SET shopify_location_id = 'gid://shopify/Location/97652212020', shopify_from = '2025-06-28', shopify_to = '2025-06-29', shopify_sales = 2436.74 WHERE source = 'sheet' AND name = 'GreenRoom';
UPDATE public.event_history SET shopify_location_id = 'gid://shopify/Location/97652212020', shopify_from = '2025-07-26', shopify_to = '2025-07-27', shopify_sales = 13594.23 WHERE source = 'sheet' AND name = 'AOS';
UPDATE public.event_history SET shopify_location_id = 'gid://shopify/Location/97652212020', shopify_from = '2025-07-31', shopify_to = '2025-08-04', shopify_sales = 7458.15 WHERE source = 'sheet' AND name = 'SantaiMaa';
UPDATE public.event_history SET shopify_location_id = 'gid://shopify/Location/97652212020', shopify_from = '2025-08-30', shopify_to = '2025-09-01', shopify_sales = 2547.86 WHERE source = 'sheet' AND name = 'LalaVibe Market';
UPDATE public.event_history SET shopify_location_id = 'gid://shopify/Location/97652212020', shopify_from = '2025-09-05', shopify_to = '2025-09-07', shopify_sales = 10314.78 WHERE source = 'sheet' AND name = 'Boom+';
UPDATE public.event_history SET shopify_location_id = 'gid://shopify/Location/97652212020', shopify_from = '2025-10-11', shopify_to = '2025-10-12', shopify_sales = 20916.51 WHERE source = 'sheet' AND name = 'Hausboom';
UPDATE public.event_history SET shopify_location_id = 'gid://shopify/Location/97652212020', shopify_from = '2025-11-01', shopify_to = '2025-11-02', shopify_sales = 9538.29 WHERE source = 'sheet' AND name = 'Lahlahland';
UPDATE public.event_history SET shopify_location_id = 'gid://shopify/Location/97652212020', shopify_from = '2025-11-07', shopify_to = '2025-11-09', shopify_sales = 4647.73 WHERE source = 'sheet' AND name = 'Johor Marathon';
UPDATE public.event_history SET shopify_location_id = 'gid://shopify/Location/97652212020', shopify_from = '2025-12-11', shopify_to = '2025-12-14', shopify_sales = 11180.90 WHERE source = 'sheet' AND name = 'Hoholand';
UPDATE public.event_history SET shopify_location_id = 'gid://shopify/Location/97652212020', shopify_from = '2025-12-31', shopify_to = '2026-01-04', shopify_sales = 5285.77 WHERE source = 'sheet' AND name = 'Rocket Event';
UPDATE public.event_history SET shopify_location_id = 'gid://shopify/Location/97652212020', shopify_from = '2026-03-05', shopify_to = '2026-03-16', shopify_sales = 8803.07 WHERE source = 'sheet' AND name = 'SantaiMaa 2026';
UPDATE public.event_history SET shopify_location_id = 'gid://shopify/Location/97652212020', shopify_from = '2026-04-10', shopify_to = '2026-04-12', shopify_sales = 1543.45 WHERE source = 'sheet' AND name = 'SummerDaze (1)';
UPDATE public.event_history SET shopify_location_id = 'gid://shopify/Location/97652212020', shopify_from = '2026-04-17', shopify_to = '2026-04-19', shopify_sales = 1390.01 WHERE source = 'sheet' AND name = 'SummerDaze (2)';
UPDATE public.event_history SET shopify_location_id = 'gid://shopify/Location/97652212020', shopify_from = '2026-05-11', shopify_to = '2026-05-17', shopify_sales = 1066.75 WHERE source = 'sheet' AND name = 'TheLorong';
UPDATE public.event_history SET shopify_location_id = 'gid://shopify/Location/97652212020', shopify_from = '2026-05-22', shopify_to = '2026-05-24', shopify_sales = 4613.39 WHERE source = 'sheet' AND name = 'BNF 2026';
UPDATE public.event_history SET shopify_location_id = 'gid://shopify/Location/97652212020', shopify_from = '2026-05-30', shopify_to = '2026-05-31', shopify_sales = 2766.27 WHERE source = 'sheet' AND name = 'Goodday';
UPDATE public.event_history SET shopify_location_id = 'gid://shopify/Location/97652212020', shopify_from = '2026-06-14', shopify_to = '2026-06-14', shopify_sales = 797.43 WHERE source = 'sheet' AND name = 'PCFS';
UPDATE public.event_history SET shopify_location_id = 'gid://shopify/Location/97652212020', shopify_from = '2026-06-19', shopify_to = '2026-06-21', shopify_sales = 7374.51 WHERE source = 'sheet' AND name = 'Sport Expo';
UPDATE public.event_history SET shopify_location_id = 'gid://shopify/Location/97652212020', shopify_from = '2026-06-26', shopify_to = '2026-06-28', shopify_sales = 3621.73 WHERE source = 'sheet' AND name = 'PestaKita';
UPDATE public.event_history SET shopify_location_id = 'gid://shopify/Location/97652212020', shopify_from = '2026-07-30', shopify_to = '2026-08-03', shopify_sales = 4490.67 WHERE source = 'sheet' AND name = 'SantaimaaxLovefoodfest';
UPDATE public.event_history SET shopify_location_id = 'gid://shopify/Location/97677377844', shopify_from = '2026-08-01', shopify_to = '2026-08-03', shopify_sales = 14681.24 WHERE source = 'sheet' AND name = 'AOS 26';
UPDATE public.event_history SET shopify_location_id = 'gid://shopify/Location/97652212020', shopify_from = '2026-08-07', shopify_to = '2026-08-09', shopify_sales = 9222.31 WHERE source = 'sheet' AND name = 'Outdoor Expo';
UPDATE public.event_history SET shopify_location_id = 'gid://shopify/Location/97652212020', shopify_from = '2026-08-22', shopify_to = '2026-08-23', shopify_sales = 1693.00 WHERE source = 'sheet' AND name = 'TheMessy x Brik';
UPDATE public.event_history SET shopify_location_id = 'gid://shopify/Location/97652212020', shopify_from = '2026-09-11', shopify_to = '2026-09-13', shopify_sales = 41656.69 WHERE source = 'sheet' AND name = 'BOOM+';
UPDATE public.event_history SET shopify_location_id = 'gid://shopify/Location/97652212020', shopify_from = '2026-10-09', shopify_to = '2026-10-11', shopify_sales = 5001.89 WHERE source = 'sheet' AND name = 'MySihat Expo';
UPDATE public.event_history SET shopify_location_id = 'gid://shopify/Location/97677377844', shopify_from = '2026-10-10', shopify_to = '2026-10-11', shopify_sales = 14115.67 WHERE source = 'sheet' AND name = 'LahLahLand';
UPDATE public.event_history SET shopify_location_id = 'gid://shopify/Location/97652212020', shopify_from = '2026-10-24', shopify_to = '2026-10-24', shopify_sales = 1497.11 WHERE source = 'sheet' AND name = 'Battle Of Purple';
UPDATE public.event_history SET shopify_location_id = 'gid://shopify/Location/97652212020', shopify_from = '2026-11-21', shopify_to = '2026-11-21', shopify_sales = 713.51 WHERE source = 'sheet' AND name = 'Boom+ PickleBall';
