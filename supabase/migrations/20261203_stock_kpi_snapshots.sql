-- Weekly stock KPI: one row per location × item per day, written by the
-- daily low-stock job (09:00 MYT). The weekly report reads this history to
-- say how many days each SKU was out of stock or below its level.
--
-- location_key: 'store:<stores.id>' for consignment stores,
--               'shopify:<location id>' for Central Market / IOI kiosks.
-- item_key:     products.id for stores (a store's codes are products),
--               the normalized SKU for kiosks (Shopify inventory is by SKU).
-- Service-role access only (RLS on, no policies), like the other cron tables.

CREATE TABLE IF NOT EXISTS public.stock_daily_snapshots (
  snapshot_date DATE NOT NULL,
  location_key TEXT NOT NULL,
  location_kind TEXT NOT NULL CHECK (location_kind IN ('store', 'retail')),
  location_name TEXT NOT NULL,
  item_key TEXT NOT NULL,
  sku TEXT,
  product_id UUID,
  product_name TEXT,
  on_hand INTEGER NOT NULL,
  benchmark NUMERIC(10, 2) NOT NULL,   -- stocked level (store) / minimum pairs (kiosk)
  threshold NUMERIC(10, 2) NOT NULL,   -- at or below (store) / under (kiosk) = low
  status TEXT NOT NULL CHECK (status IN ('in_stock', 'low_stock', 'out_of_stock')),
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (snapshot_date, location_key, item_key)
);

CREATE INDEX IF NOT EXISTS idx_stock_daily_snapshots_item
  ON public.stock_daily_snapshots (location_key, item_key, snapshot_date);

ALTER TABLE public.stock_daily_snapshots ENABLE ROW LEVEL SECURITY;
