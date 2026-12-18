-- Order tracker, step 1: every paid Shopify web order from checkout to delivery,
-- with team alerts. Base for the later customer service AI (cases, getOrderStatus).
-- See docs/OPERATOR_HANDBOOK.md, "Order tracker".
--
-- NOT APPLIED. Review, then apply with the Supabase connector to project
-- mhdyurnrmpjxsjbhbxrp after the operator's explicit OK. Nothing runs until it is applied.
--
-- Privacy: these tables hold customer names, phones, emails and addresses. RLS is on with
-- no policies, and every grant except service_role is revoked: only the server (service
-- role) reads or writes them, behind the admin/ops checks in the API routes.

-- ── 1. order_tracking: one row per Shopify order ─────────────────────────────────────────
create table if not exists public.order_tracking (
  id uuid primary key default gen_random_uuid(),
  shopify_order_id text not null unique,          -- gid://shopify/Order/...
  order_name text not null,                       -- "#27804"
  channel text not null default 'web' check (channel in ('web', 'shopee', 'tiktok')),
  placed_at timestamptz,
  paid_at timestamptz,
  customer_name text,
  email text,
  phone text,                                     -- normalizePhone() digits, e.g. 60123456789
  ship_state text,
  region text check (region in ('peninsula', 'east')),
  shopify_fulfilled_at timestamptz,
  shopify_tracking_no text,
  shopify_cancelled boolean not null default false,
  flexship_status text,
  flexship_refused_reason text,
  flexship_stock_issue boolean not null default false,
  flexship_read_at timestamptz,
  label_at timestamptz,
  tracking_no text,
  courier text,
  picked_up_at timestamptz,
  last_scan_at timestamptz,
  last_scan_place text,
  out_for_delivery_at timestamptz,
  delivered_at timestamptz,
  problem_scan_at timestamptz,
  checked_in_at timestamptz,
  stage text not null default 'placed_paid' check (stage in (
    'placed_paid', 'in_flexship', 'label', 'picked_up', 'in_transit', 'out_for_delivery',
    'delivered', 'check_in_due', 'done', 'refused', 'cancelled')),
  due_at timestamptz,
  is_test boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists order_tracking_stage_due_idx on public.order_tracking (stage, due_at);
create index if not exists order_tracking_order_name_idx on public.order_tracking (order_name);
create index if not exists order_tracking_phone_idx on public.order_tracking (phone);
create index if not exists order_tracking_email_idx on public.order_tracking (lower(email));
create index if not exists order_tracking_paid_idx on public.order_tracking (paid_at desc);

-- ── 2. order_tracking_events: the timeline ──────────────────────────────────────────────
create table if not exists public.order_tracking_events (
  id uuid primary key default gen_random_uuid(),
  order_tracking_id uuid not null references public.order_tracking(id) on delete cascade,
  at timestamptz not null,
  source text not null check (source in ('shopify', 'flexship', 'courier')),
  kind text not null check (kind in (
    'placed', 'paid', 'imported', 'refused', 'insufficient_stock', 'label', 'picked_up',
    'departed', 'arrived', 'out_for_delivery', 'delivered', 'problem', 'fulfilled_in_shopify',
    'cancelled')),
  place text,
  raw_label text,
  created_at timestamptz not null default now(),
  unique (order_tracking_id, source, kind, at)    -- re-reads never duplicate
);
create index if not exists order_tracking_events_order_idx on public.order_tracking_events (order_tracking_id, at);

-- ── 3. cases: the shared log of anything needing a person ───────────────────────────────
create table if not exists public.cases (
  id uuid primary key default gen_random_uuid(),
  case_no text not null unique,                   -- C-0001 (lib/sequence-code.ts, MAX+1)
  order_tracking_id uuid references public.order_tracking(id) on delete set null,
  order_name text,
  channel text,
  -- Extend this list in a later migration (drop + add the constraint) when new types come.
  type text not null constraint cases_type_check check (type in (
    'refused_by_flexship', 'insufficient_stock', 'fulfilled_not_shipped', 'not_shipped',
    'not_picked_up', 'stuck', 'problem_scan', 'late_delivery',
    'escalation')),                               -- escalation: reserved for the customer service AI
  status text not null default 'open' check (status in ('open', 'acknowledged', 'resolved', 'auto_resolved')),
  source text not null default 'tracker' check (source in ('tracker', 'customer')),
  customer_name text,
  email text,
  phone text,
  summary text not null,
  opened_at timestamptz not null default now(),
  acknowledged_at timestamptz,
  resolved_at timestamptz,
  resolved_by text,                               -- user id, or 'system'
  -- Filled later by the customer service AI. The tracker leaves them empty, except
  -- promised_update_at (the firm time we promised the next update; overdue = red).
  promised_update_at timestamptz,
  customer_words text,
  ai_tried text,
  compensation text,
  updated_at timestamptz not null default now()
);
-- One open case per order per type (open or acknowledged both count as open).
create unique index if not exists cases_one_open_per_order_type
  on public.cases (order_tracking_id, type)
  where status in ('open', 'acknowledged') and order_tracking_id is not null;
create index if not exists cases_status_opened_idx on public.cases (status, opened_at);

-- ── 4. case_events: the case history ────────────────────────────────────────────────────
create table if not exists public.case_events (
  id uuid primary key default gen_random_uuid(),
  case_id uuid not null references public.cases(id) on delete cascade,
  at timestamptz not null default now(),
  actor text not null,                            -- user id, or 'system'
  kind text not null check (kind in ('opened', 'note', 'status_change', 'alert_sent', 'auto_resolved')),
  body text
);
create index if not exists case_events_case_idx on public.case_events (case_id, at);

-- ── 5. Run log (sync, refresh, Flexship test, emails) and the targets change log ───────
create table if not exists public.order_tracker_runs (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('sync', 'refresh', 'flexship_test', 'daily_digest', 'weekly_report')),
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  ok boolean,
  flexship_connected boolean,
  flexship_ok boolean,
  flexship_error text,                            -- never holds a password or a customer detail
  summary jsonb
);
create index if not exists order_tracker_runs_started_idx on public.order_tracker_runs (kind, started_at desc);

create table if not exists public.order_tracker_settings_log (
  id uuid primary key default gen_random_uuid(),
  key text not null,
  old_value text,
  new_value text,
  changed_by uuid,
  changed_by_name text,
  changed_at timestamptz not null default now()
);

-- ── 6. Privacy: service role only ───────────────────────────────────────────────────────
alter table public.order_tracking enable row level security;
alter table public.order_tracking_events enable row level security;
alter table public.cases enable row level security;
alter table public.case_events enable row level security;
alter table public.order_tracker_runs enable row level security;
alter table public.order_tracker_settings_log enable row level security;
revoke all on public.order_tracking, public.order_tracking_events, public.cases, public.case_events,
  public.order_tracker_runs, public.order_tracker_settings_log from public, anon, authenticated;
grant all on public.order_tracking, public.order_tracking_events, public.cases, public.case_events,
  public.order_tracker_runs, public.order_tracker_settings_log to service_role;

-- ── 7. Targets (settings, same table as Settings → General) ────────────────────────────
insert into public.settings (key, value, description) values
  ('order_label_hours', '24', 'Order tracker: label within this many hours of payment (Sundays skipped)'),
  ('order_pickup_hours', '24', 'Order tracker: J&T pickup within this many hours of the label (Sundays skipped)'),
  ('order_scan_gap_hours', '48', 'Order tracker: a new J&T scan at least every this many hours in transit'),
  ('order_delivery_days_peninsula', '4', 'Order tracker: delivered within this many days of payment (Peninsula)'),
  ('order_delivery_days_east', '10', 'Order tracker: delivered within this many days of payment (Sabah, Sarawak, Labuan)'),
  ('order_checkin_days', '3', 'Order tracker: check-in due this many days after delivery'),
  ('dispatch_batches', '14:00,18:00', 'Order tracker: J&T collection times (MYT), never on Sunday'),
  ('order_tracker_emails', '', 'Order tracker: team emails for the daily digest and weekly report (comma-separated)')
on conflict (key) do nothing;

-- ── 8. In-app notification type 'order_case' ────────────────────────────────────────────
-- Rebuilds notifications_type_check from whatever list the live constraint has, plus
-- 'order_case', so no type the live database allows is lost.
do $$
declare
  def text;
  vals text[];
begin
  select pg_get_constraintdef(c.oid) into def
  from pg_constraint c
  where c.conname = 'notifications_type_check' and c.conrelid = 'public.notifications'::regclass;
  if def is null or def like '%''order_case''%' then
    return;
  end if;
  select array_agg(distinct m[1]) into vals from regexp_matches(def, '''([a-z_]+)''', 'g') as m;
  vals := vals || array['order_case'];
  execute 'alter table public.notifications drop constraint notifications_type_check';
  execute format('alter table public.notifications add constraint notifications_type_check check (type = any (%L::text[]))', vals);
end $$;

-- ── 9. Schedules (pg_cron + pg_net + single-use cron_tokens, like the hourly Shopify sync) ─
-- cron_tokens exists since 20261116_shopify_hourly_sync_cron.sql.
create or replace function public.run_order_tracker_job(p_job text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_token uuid;
  v_path text;
begin
  v_path := case p_job
    when 'order-tracker-sync' then '/api/cron/order-tracker-sync'
    when 'order-tracker-daily' then '/api/cron/order-tracker-report?kind=daily'
    when 'order-tracker-weekly' then '/api/cron/order-tracker-report?kind=weekly'
  end;
  if v_path is null then
    raise exception 'unknown order tracker job %', p_job;
  end if;

  delete from public.cron_tokens where created_at < now() - interval '10 minutes';
  insert into public.cron_tokens (job) values (p_job) returning token into v_token;

  perform net.http_post(
    url := 'https://consignmentportal.vercel.app' || v_path,
    body := '{}'::jsonb,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-token', v_token::text),
    timeout_milliseconds := 60000
  );
end;
$$;
revoke execute on function public.run_order_tracker_job(text) from public, anon, authenticated;

-- Every 30 minutes (UTC). Each run works in batches inside Vercel's 60 s limit.
select cron.schedule('xcms-order-tracker-sync', '*/30 * * * *', $$select run_order_tracker_job('order-tracker-sync')$$);
-- 09:00 MYT = 01:00 UTC. Daily digest, and Monday's weekly report.
select cron.schedule('xcms-order-tracker-daily', '0 1 * * *', $$select run_order_tracker_job('order-tracker-daily')$$);
select cron.schedule('xcms-order-tracker-weekly', '0 1 * * 1', $$select run_order_tracker_job('order-tracker-weekly')$$);
