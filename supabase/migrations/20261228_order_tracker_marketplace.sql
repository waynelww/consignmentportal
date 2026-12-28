-- Order tracker: TikTok Shop and Shopee orders next to Shopify web orders (28 Dec 2026).
-- Marketplace orders are matched to Flexship by the platform's own order number, which
-- Flexship keeps in "Marketplace Order ID".
--   1. order_tracking: marketplace_order_id (TikTok order id / Shopee order SN) and ship_by_at
--      (the platform's ship-by time). shopify_order_id becomes nullable: a web row still needs
--      it, a marketplace row needs marketplace_order_id instead (two CHECKs). One row per
--      (channel, marketplace_order_id). Existing web rows are untouched.
--   2. order_tracking_events.source also allows 'tiktok' and 'shopee' (the platforms' own
--      order and tracking events).
--   3. cases_type_check gains 'missed_ship_by' (every existing type kept).
-- RLS and grants are unchanged (service role only). No new table, no new cron job.

-- ── 1. order_tracking ───────────────────────────────────────────────────────────────────
alter table public.order_tracking add column if not exists marketplace_order_id text;
alter table public.order_tracking add column if not exists ship_by_at timestamptz;
alter table public.order_tracking alter column shopify_order_id drop not null;

alter table public.order_tracking drop constraint if exists order_tracking_order_id_check;
alter table public.order_tracking add constraint order_tracking_order_id_check
  check (shopify_order_id is not null or marketplace_order_id is not null);

-- Per channel: a web order is a Shopify order; a TikTok / Shopee order has its platform number.
alter table public.order_tracking drop constraint if exists order_tracking_channel_id_check;
alter table public.order_tracking add constraint order_tracking_channel_id_check
  check ((channel = 'web' and shopify_order_id is not null)
      or (channel in ('tiktok', 'shopee') and marketplace_order_id is not null));

-- NULLs are distinct, so web rows (no marketplace id) never clash. A plain constraint (not a
-- partial index) so the sync can upsert on (channel, marketplace_order_id).
alter table public.order_tracking drop constraint if exists order_tracking_channel_marketplace_key;
alter table public.order_tracking add constraint order_tracking_channel_marketplace_key
  unique (channel, marketplace_order_id);

create index if not exists order_tracking_channel_idx on public.order_tracking (channel);

-- ── 2. Event sources ────────────────────────────────────────────────────────────────────
-- The original CHECK was unnamed (Postgres calls it order_tracking_events_source_check); drop
-- whichever CHECK covers the source column, then add the extended list under a fixed name.
do $$
declare r record;
begin
  for r in
    select c.conname from pg_constraint c
    where c.conrelid = 'public.order_tracking_events'::regclass and c.contype = 'c'
      and pg_get_constraintdef(c.oid) ilike '%source%'
  loop
    execute format('alter table public.order_tracking_events drop constraint %I', r.conname);
  end loop;
end $$;
alter table public.order_tracking_events add constraint order_tracking_events_source_check
  check (source in ('shopify', 'flexship', 'courier', 'tiktok', 'shopee'));

-- ── 3. Case types ───────────────────────────────────────────────────────────────────────
alter table public.cases drop constraint if exists cases_type_check;
alter table public.cases add constraint cases_type_check check (type in (
  'refused_by_flexship', 'insufficient_stock', 'fulfilled_not_shipped', 'not_shipped',
  'not_picked_up', 'stuck', 'problem_scan', 'late_delivery',
  'tracking_not_in_shopify', 'flexship_link_down',
  'missed_ship_by',            -- TikTok / Shopee: label or pickup still not done at the ship-by time
  'escalation'));
