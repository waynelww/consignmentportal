-- GDEX return pickups for the CS team (CS AI step 2, 28 Dec 2026). A person in XCMS books a GDEX
-- reverse-charge (RC) pickup from the customer's address to our office, gets the consignment note
-- PDF, attaches it to the CS reply draft (draft-first: a person sends it in Gmail) and follows the
-- status. NOTHING is booked without a person pressing "Book pickup". See
-- docs/OPERATOR_HANDBOOK.md, "GDEX pickups".
--
-- NOT APPLIED. Apply only with the operator's OK (handbook "Hard-won rules": migration files,
-- never ad-hoc DDL). Apply it BEFORE deploying the code: the CS conversation page and the
-- order-tracker sync read gdex_pickups.
--
-- Adds:
--   gdex_pickups        one row per pickup (customer address + phone: server only, sent only to GDEX)
--   gdex_pickup_events  append-only history per pickup (no tokens, no full address)
--   gdex_calls          one row per GDEX API call (operation, ok/fail, GDEX's error text, CN) for
--                       /admin/gdex/test-report; never a token, key, request body or address
--   settings            gdex_account_no, gdex_default_weight_kg, gdex_transport, gdex_pickups_enabled
--   storage bucket      gdex-cn (private; consignment note PDFs; service role only, admins get
--                       short signed URLs through the API)
-- RLS on for all three tables, NO policies, no anon/authenticated grants: service role only.

create table if not exists public.gdex_pickups (
  id uuid primary key default gen_random_uuid(),
  cs_conversation_id uuid references public.cs_conversations(id) on delete set null,
  order_no text not null check (char_length(order_no) between 1 and 40),
  channel text not null default 'web' check (channel in ('web', 'shopee', 'tiktok', 'other')),
  reason text not null check (reason in ('change_design', 'return_refund', 'other')),
  payment_rule text not null check (payment_rule in ('free', 'rm5_30_paid')),
  payment_proof_seen_by text,
  payment_proof_seen_at timestamptz,
  sender_name text not null check (char_length(sender_name) <= 100),
  sender_mobile text not null check (char_length(sender_mobile) <= 20),
  sender_email text check (sender_email is null or char_length(sender_email) <= 120),
  sender_address1 text not null check (char_length(sender_address1) <= 150),
  sender_address2 text check (sender_address2 is null or char_length(sender_address2) <= 150),
  sender_address3 text check (sender_address3 is null or char_length(sender_address3) <= 150),
  sender_postcode text not null check (sender_postcode ~ '^[0-9]{5}$'),
  sender_city text not null check (char_length(sender_city) <= 80),
  sender_state text not null check (char_length(sender_state) <= 80),
  weight_kg numeric(6, 2) not null default 0.3 check (weight_kg > 0 and weight_kg <= 30),
  pickup_date date,
  consignment_no text unique,
  pickup_reference_no text,
  status text not null default 'draft'
    check (status in ('draft', 'booked', 'picked_up', 'in_transit', 'delivered', 'cancelled', 'failed')),
  last_status_text text check (last_status_text is null or char_length(last_status_text) <= 300),
  last_checked_at timestamptz,
  env text not null check (env in ('test', 'live')),
  -- Set when CreateRCShipment timed out or answered unclearly: Book stays blocked until
  -- "Look up booking" asks GDEX (GetShipmentStatusDetail) whether the pickup exists, so we never
  -- book twice.
  booking_unclear_at timestamptz,
  booked_by text,
  booked_at timestamptz,
  cn_pdf_path text,
  cn_pdf_fetched_at timestamptz,
  delivered_at timestamptz,
  arrival_alerted_at timestamptz,
  created_by text not null,
  cancelled_by text,
  cancelled_at timestamptz,
  cancel_reason text check (cancel_reason is null or char_length(cancel_reason) <= 300),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- change_design via GDEX = RM5.30 bank transfer: a person ticks "Payment proof seen" before Book.
  constraint gdex_pickups_proof_before_booking check (
    payment_rule <> 'rm5_30_paid' or consignment_no is null
    or (payment_proof_seen_by is not null and payment_proof_seen_at is not null)
  ),
  constraint gdex_pickups_cancel_reason check (status <> 'cancelled' or (cancelled_by is not null and cancel_reason is not null))
);
create index if not exists gdex_pickups_conv_idx on public.gdex_pickups (cs_conversation_id);
create index if not exists gdex_pickups_order_idx on public.gdex_pickups (order_no);
create index if not exists gdex_pickups_status_idx on public.gdex_pickups (status, last_checked_at);
-- One live (booked or on its way) pickup per order and environment: a second Book is refused.
create unique index if not exists gdex_pickups_one_open_per_order
  on public.gdex_pickups (env, order_no) where status in ('booked', 'picked_up', 'in_transit');

create table if not exists public.gdex_pickup_events (
  id uuid primary key default gen_random_uuid(),
  pickup_id uuid not null references public.gdex_pickups(id) on delete cascade,
  kind text not null check (kind in ('created', 'booked', 'pdf_fetched', 'status', 'cancelled', 'error')),
  detail text check (detail is null or char_length(detail) <= 500), -- never a token or full address
  at timestamptz not null default now(),
  by text
);
create index if not exists gdex_pickup_events_pickup_idx on public.gdex_pickup_events (pickup_id, at);

-- Append-only: events are history, never edited or removed (except with their pickup: the
-- cascade from deleting the pickup row runs after that row is gone, so it is let through).
create or replace function public.gdex_pickup_events_append_only() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' and not exists (select 1 from public.gdex_pickups p where p.id = old.pickup_id) then
    return old;
  end if;
  raise exception 'gdex_pickup_events is append-only';
end $$;
drop trigger if exists gdex_pickup_events_no_update on public.gdex_pickup_events;
create trigger gdex_pickup_events_no_update before update or delete on public.gdex_pickup_events
  for each row execute function public.gdex_pickup_events_append_only();

create table if not exists public.gdex_calls (
  id uuid primary key default gen_random_uuid(),
  at timestamptz not null default now(),
  env text not null check (env in ('test', 'live')),
  operation text not null check (operation in (
    'GetPostcodeValidity', 'GetPickupDateListing', 'GetAvailablePickUpTimeSlots', 'CreateRCShipment',
    'GetConsignmentNotePDF', 'GetShipmentStatusDetail', 'CancelConsignment', 'CancelPickUp'
  )),
  ok boolean not null,
  http_status int,
  error_text text check (error_text is null or char_length(error_text) <= 300), -- GDEX's "e", redacted
  consignment_no text,
  pickup_id uuid references public.gdex_pickups(id) on delete set null,
  ms int
);
create index if not exists gdex_calls_at_idx on public.gdex_calls (env, at desc);

alter table public.gdex_pickups enable row level security;
alter table public.gdex_pickup_events enable row level security;
alter table public.gdex_calls enable row level security;
revoke all on public.gdex_pickups from public, anon, authenticated;
revoke all on public.gdex_pickup_events from public, anon, authenticated;
revoke all on public.gdex_calls from public, anon, authenticated;
grant all on public.gdex_pickups to service_role;
grant all on public.gdex_pickup_events to service_role;
grant all on public.gdex_calls to service_role;

insert into public.settings (key, value, description) values
  ('gdex_account_no', '1323719', 'GDEX account number for RC pickups and consignment notes.'),
  ('gdex_default_weight_kg', '0.3', 'Default parcel weight (kg) for a GDEX return pickup.'),
  ('gdex_transport', 'Motorbike', 'GDEX transportationId for pickups (Motorbike / Car / Van ...).'),
  ('gdex_pickups_enabled', 'true', 'Show the GDEX return pickup card and allow booking (true/false).')
on conflict (key) do nothing;

-- Private bucket for consignment note PDFs.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('gdex-cn', 'gdex-cn', false, 5242880, array['application/pdf'])
on conflict (id) do nothing;

drop policy if exists "gdex cn service access" on storage.objects;
create policy "gdex cn service access" on storage.objects
  for all to service_role
  using (bucket_id = 'gdex-cn')
  with check (bucket_id = 'gdex-cn');
