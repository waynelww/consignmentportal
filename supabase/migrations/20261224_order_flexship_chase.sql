-- Order tracker: chase Flexship automatically + refocus on parcel flow (18 Dec 2026).
-- See docs/OPERATOR_HANDBOOK.md, "Order tracker" → "Flexship chase".
--
-- Only:
--   1. cases_type_check gains 'tracking_not_in_shopify' and 'flexship_link_down' (every
--      existing type kept).
--   2. order_flexship_chases: one row per chase / follow-up / reminder message part
--      (draft, sent or failed). RLS on, service role only.
--   3. Settings, insert-if-missing (never overwrites a value someone set).
-- No new cron job: the chase runs inside the existing 30-min sync.

-- ── 1. Case types ───────────────────────────────────────────────────────────────────────
alter table public.cases drop constraint if exists cases_type_check;
alter table public.cases add constraint cases_type_check check (type in (
  'refused_by_flexship', 'insufficient_stock', 'fulfilled_not_shipped', 'not_shipped',
  'not_picked_up', 'stuck', 'problem_scan', 'late_delivery',
  'tracking_not_in_shopify',   -- Flexship shipped it, Shopify has no fulfillment after 6 h
  'flexship_link_down',        -- Flexship stopped pulling Shopify orders (one case, shop-wide)
  'escalation'));              -- reserved for the customer service AI

-- ── 2. Chase history ────────────────────────────────────────────────────────────────────
create table if not exists public.order_flexship_chases (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  kind text not null check (kind in ('chase', 'follow_up', 'reminder')),
  status text not null check (status in ('draft', 'sent', 'failed')),
  sent_to text,                       -- Flexship's WhatsApp number at the time
  message text not null,
  order_names text[] not null default '{}',
  error text,                         -- why a send failed (kept as a draft)
  replied_at timestamptz              -- first reply from that number after it was sent
);
create index if not exists order_flexship_chases_created_idx on public.order_flexship_chases (created_at desc);

alter table public.order_flexship_chases enable row level security;
revoke all on public.order_flexship_chases from public, anon, authenticated;
grant all on public.order_flexship_chases to service_role;

-- ── 3. Settings (insert if missing; never overwrite) ────────────────────────────────────
insert into public.settings (key, value, description) values
  ('order_checkin_enabled', 'false', 'Order tracker: customer check-ins (for the CS build). false = delivered is done, no check-in stage, case or line'),
  ('order_chase_enabled', 'true', 'Order tracker: make Flexship chase messages (drafts unless order_chase_send is true)'),
  ('order_chase_send', 'false', 'Order tracker: SEND Flexship chases on WhatsApp. false = test mode, nothing is sent. Only Vaernand switches this on'),
  ('order_chase_whatsapp', '+60 11-3255 9998', 'Order tracker: Flexship''s WhatsApp number for chases'),
  ('order_chase_hours', '09:00-19:00', 'Order tracker: chase working hours, MYT, Mon-Sat'),
  ('order_chase_after_hours', '24', 'Order tracker: chase an order stuck at Flexship this many hours after it was placed')
on conflict (key) do nothing;
