-- Customer service (email) step 1: info@xocks.co read by XCMS, AI drafts checked and approved
-- by a person (22 Dec 2026). See docs/OPERATOR_HANDBOOK.md, "Customer service (email)".
--
-- NOT APPLIED. Apply only with the operator's OK (handbook "Hard-won rules": migration files,
-- never ad-hoc DDL).
--
-- Only:
--   1. Five new tables: cs_conversations, cs_messages, cs_drafts, cs_sops, cs_events.
--      RLS on, NO policies, no anon/authenticated grants: service role only (customer data).
--   2. Settings rows, insert-if-missing (never overwrites a value someone set).
--      cs_send_mode starts at 'gmail_draft' (testing: drafts only); every SOP auto_send = false.
--   3. Seed SOPs (insert-if-missing by key; edits on /admin/cs/sops are never overwritten).
--   4. pg_cron: cs-poll every 5 minutes through run_cs_job() (single-use cron_tokens, like
--      run_order_tracker_job). The route stops cleanly when Gmail is not connected or
--      cs_enabled / cs_paused say so.
-- The Gmail refresh token and history id live in hr_secrets (server-only), not here.

-- ── 1. Tables ───────────────────────────────────────────────────────────────────────────
create table if not exists public.cs_conversations (
  id uuid primary key default gen_random_uuid(),
  channel text not null default 'email' check (channel in ('email')),
  gmail_thread_id text not null unique,
  subject text,
  customer_email text,
  customer_name text,
  order_tracking_id uuid references public.order_tracking(id) on delete set null,
  shopify_order_name text,                       -- "#28123"
  order_candidates text[] not null default '{}', -- several orders, none named: the picker
  topic text,
  status text not null default 'new' check (status in (
    'new', 'draft_ready', 'needs_person', 'approved_draft_in_gmail', 'replied', 'done', 'not_cs')),
  language text not null default 'en' check (language in ('en', 'ms', 'zh')),
  is_angry boolean not null default false,
  asks_for_human boolean not null default false,
  needs_reason text,                             -- why it needs a person (shown on screen)
  last_error text,                               -- "AI couldn't draft this: …" (no email text)
  sender_kind text not null default 'person' check (sender_kind in ('person', 'no_reply', 'marketplace', 'bulk', 'self')),
  not_cs_reason text,
  promised_update_at timestamptz,
  assigned_to uuid references public.profiles(id) on delete set null,
  flexship_pending boolean not null default false, -- address saved in Shopify, Flexship not yet
  last_customer_at timestamptz,
  last_reply_at timestamptz,
  draft_missing_since timestamptz,               -- approved Gmail draft gone, nothing sent
  overdue_alerted_at timestamptz,
  escalated_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists cs_conversations_status_idx on public.cs_conversations (status, updated_at desc);
create index if not exists cs_conversations_order_idx on public.cs_conversations (shopify_order_name);

create table if not exists public.cs_messages (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.cs_conversations(id) on delete cascade,
  gmail_message_id text not null unique,          -- dedupe: a message is stored once
  rfc_message_id text,                            -- Message-ID header (for In-Reply-To)
  direction text not null check (direction in ('in', 'out')),
  from_email text,
  from_name text,
  sent_at timestamptz,
  subject text,
  body_text text,                                 -- quoted history stripped
  has_attachments boolean not null default false,
  attachment_names text[] not null default '{}',
  created_at timestamptz not null default now()
);
create index if not exists cs_messages_conv_idx on public.cs_messages (conversation_id, sent_at);

create table if not exists public.cs_drafts (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.cs_conversations(id) on delete cascade,
  version integer not null,
  kind text not null default 'reply' check (kind in ('reply', 'holding', 'too_late', 'address_update', 'manual')),
  body text not null default '',
  topic text,
  sop_key text,
  facts jsonb not null default '[]'::jsonb,
  actions jsonb not null default '[]'::jsonb,
  checker_ok boolean not null default false,
  checker_reasons text[] not null default '{}',
  check_overridden boolean not null default false, -- a person approved their own text anyway
  status text not null default 'ready' check (status in ('ready', 'blocked', 'approved', 'rejected', 'superseded')),
  gmail_draft_id text,
  edited boolean not null default false,
  approved_by text,                                   -- the person's name (as in cs_events.actor)
  approved_at timestamptz,
  reject_reason text,
  created_at timestamptz not null default now(),
  unique (conversation_id, version)
);
create index if not exists cs_drafts_created_idx on public.cs_drafts (created_at desc);

create table if not exists public.cs_sops (
  id uuid primary key default gen_random_uuid(),
  key text not null unique,
  title text not null,
  when_to_use text not null default '',
  steps text not null default '',                 -- markdown
  allowed_promises text[] not null default '{}',
  needs_person boolean not null default false,
  auto_send boolean not null default false,
  sort integer not null default 100,
  updated_by uuid references public.profiles(id) on delete set null,
  updated_at timestamptz not null default now()
);

create table if not exists public.cs_events (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid references public.cs_conversations(id) on delete cascade, -- null: run / SOP log
  kind text not null,
  actor text not null default 'system',
  body text,
  at timestamptz not null default now()
);
create index if not exists cs_events_conv_idx on public.cs_events (conversation_id, at);
create index if not exists cs_events_kind_idx on public.cs_events (kind, at desc);

alter table public.cs_conversations enable row level security;
alter table public.cs_messages enable row level security;
alter table public.cs_drafts enable row level security;
alter table public.cs_sops enable row level security;
alter table public.cs_events enable row level security;
revoke all on public.cs_conversations, public.cs_messages, public.cs_drafts, public.cs_sops, public.cs_events from public, anon, authenticated;
grant all on public.cs_conversations, public.cs_messages, public.cs_drafts, public.cs_sops, public.cs_events to service_role;

-- ── 2. Settings (insert if missing; never overwrite) ────────────────────────────────────
insert into public.settings (key, value, description) values
  ('cs_enabled', 'true', 'Customer service email: read info@xocks.co and draft replies (true/false).'),
  ('cs_send_mode', 'gmail_draft', 'gmail_draft = testing (approved replies become Gmail drafts); send = auto for topics switched to Auto.'),
  ('cs_paused', 'false', 'Pause all sending (true/false). Drafts are still made.'),
  ('cs_escalation_emails', '', 'Comma-separated emails told when a conversation needs a person.'),
  ('cs_ai_model', 'claude-sonnet-5-5', 'Model for the customer service AI.'),
  ('cs_first_reply_hours', '4', 'Working hours to the first reply / the firm update time of a holding reply.')
on conflict (key) do nothing;

-- ── 3. Seed SOPs (insert if missing by key) ─────────────────────────────────────────────
insert into public.cs_sops (key, title, when_to_use, steps, allowed_promises, needs_person, sort) values
  ('wrong_or_defective', 'Wrong or defective item',
   'The customer got the wrong design/size, or a pair is torn, has holes or a loose patch.',
   E'1. Clear the uncertainty: we will fix it.\n2. Ask for the order number (if missing) and a photo of the pair.\n3. Offer an exchange at the Central Market store (10am–10pm daily, incl. public holidays) first; otherwise we ship the right/new pair free.\n4. If a pair must come back: action GDEX pickup (a person books it).\n5. A worn pair can be kept.',
   array['free replacement pair', 'exchange at the Central Market store', 'we ship the right pair free', 'GDEX pickup at no cost', 'keep the worn pair'], false, 10),
  ('missing_item', 'Missing item',
   'A pair or item from the order is missing from the parcel.',
   E'1. Ask for the order number (if missing) and photos of the parcel and what came.\n2. Offer an exchange at the Central Market store (10am–10pm daily, incl. public holidays) first; else we ship the missing pair free.\n3. Action: GDEX pickup if anything must come back.\n4. Needs a person until the photos are confirmed.',
   array['exchange at the Central Market store', 'we ship the missing pair free', 'GDEX pickup at no cost'], true, 20),
  ('furry_after_wash', 'Furry / pilling after wash',
   'The socks look furry or pill after washing.',
   E'1. Always replace (never refuse because no laundry net was used).\n2. Washing tips: laundry net, gentle cycle, no rough fabrics (jeans, towels) in the same load.\n3. Ask for the order number (if missing) and a photo.',
   array['free replacement pair', 'washing tips'], false, 30),
  ('colour_different', 'Colour different from photo',
   'The colour looks different from the website photo.',
   E'1. Apologise.\n2. Give complimentary pairs on the next purchase.\n3. Confirm colour, length and quantity they want.\n4. Action: Shopify note + tag FREE-PAIR-PENDING (a person does it).',
   array['complimentary pairs on the next purchase'], false, 40),
  ('change_design', 'Change design / exchange',
   'The customer wants a different colour or design.',
   E'Not shipped: confirm the new colour; action: edit order (a person does it).\nShipped: offer the Central Market store exchange (10am–10pm daily, incl. public holidays) first.\nWithin 3 days of delivery: GDEX pickup, then reship. The customer pays RM5.30 by bank transfer to the company account (from settings) and sends proof before we reship.\n4 days or more after delivery: the customer returns the pair at their own cost + RM5.30.',
   array['change the colour before shipping', 'exchange at the Central Market store', 'GDEX pickup then reship after RM5.30 payment proof', 'return at own cost plus RM5.30'], false, 50),
  ('return_refund', 'Return / refund',
   'The customer wants to return the socks or get a refund.',
   E'Within 7 days of delivery and not comfortable: full refund, Xocks pays the return courier.\nAfter 7 days: refund allowed, but the customer arranges and pays the return.\nA worn pair can be kept.\nShopee / TikTok orders: refund through the platform.',
   array['full refund within 7 days of delivery', 'we pay the return shipping within 7 days', 'refund after 7 days with return at own cost', 'keep the worn pair', 'refund through Shopee or TikTok'], false, 60),
  ('where_is_my_order', 'Where is my order',
   'The customer asks where the parcel is, when it ships or arrives.',
   E'Answer only from the order status facts.\nShipped: give the tracking number, link and expected day.\nLate: say sorry, give the fix + 1 free pair on the next purchase.\nNot in the dispatch list / refused / insufficient stock: needs a person + holding reply.\nSaturday is a dispatch day; only Sunday is skipped.',
   array['tracking number and link', 'expected delivery day from the order status', 'ships in the next batch', '1 free pair on the next purchase (late parcel)', 'firm update time'], false, 70),
  ('not_shipped', 'Not shipped yet',
   'The order has not shipped and the customer asks why or when.',
   E'Answer from the order status facts: the next 2pm/6pm batch (never Sunday).\nLate: say sorry + 1 free pair on the next purchase.\nRefused / insufficient stock / not in the dispatch list: needs a person + holding reply.',
   array['ships in the next batch', '1 free pair on the next purchase (late parcel)', 'firm update time'], false, 75),
  ('change_address', 'Change address',
   'The customer wants to change the delivery address.',
   E'Only if the order''s email or phone matches the sender; else a person checks.\nAsk for anything missing (unit/house no., street, postcode, city, state). Never guess.\nThe reply confirms the FULL new address.\nOnly the state wrong but unit + postcode right: reassure, the parcel will arrive.\nAlready shipped: the rider''s number shows in the tracking once it is out for delivery; they can call the rider.',
   array['address updated', 'confirm the full new address', 'parcel will still arrive (state only)', 'call the rider once out for delivery', 'firm update time'], false, 80),
  ('cancel_order', 'Cancel order',
   'The customer wants to cancel an order.',
   E'Not shipped: a person cancels and refunds (action: cancel + refund).\nShipped: cannot cancel; offer return/refund under the 7-day rule.\nGive a firm update time.',
   array['cancel and refund before shipping', 'refund under the 7-day rule', 'firm update time'], true, 90),
  ('payment_problem', 'Payment problem',
   'Payment failed, charged twice, or asks about payment options.',
   E'We do not offer Atome or other buy-now-pay-later.\nNever ask for an OTP, password or card number.\nDouble charge / paid but no order: needs a person + holding reply.',
   array['firm update time', 'we check the payment'], false, 100),
  ('discount_code', 'Discount code',
   'A code does not work or they ask for a code.',
   E'Check the code''s rules if known; never invent a code.\nIf it should have worked: a person checks + holding reply.',
   array['firm update time'], false, 110),
  ('sizes', 'Sizes and types',
   'Questions about size or sock types.',
   E'Free size fits UK 4–12.\nTypes: No Show, Ankle, Half, Crew.',
   array[]::text[], false, 120),
  ('restock', 'Restock',
   'When a design is back in stock.',
   E'Back within 2 weeks, unless it is on the discontinued list (then say it is discontinued and suggest a similar design).',
   array['back within 2 weeks'], false, 130),
  ('free_gift', 'Free gift',
   'The customer asks about or did not get a free gift.',
   E'The website has no free gifts.\nShopee / TikTok order: needs a person + holding reply.',
   array['firm update time'], false, 140),
  ('custom_oem', 'Custom / OEM socks',
   'The customer wants their own design, logo or custom socks made.',
   E'Collect: number of pairs, purpose, sock type and deadline.\nPrinting takes 5–7 working days; knitting 35–42 working days. Never guarantee a date.\nNeeds a person.',
   array['a person will send a quotation', 'firm update time'], true, 150),
  ('central_market_hours', 'Central Market store',
   'Store location or opening hours.',
   E'Xocks store at Central Market, Kuala Lumpur: open 10am–10pm daily, including public holidays.',
   array[]::text[], false, 160),
  ('international_shipping', 'International shipping',
   'Shipping outside Malaysia.',
   E'Needs a person + holding reply with a firm update time.',
   array['firm update time'], true, 170),
  ('delivered_not_received', 'Delivered but not received',
   'Tracking says delivered but the customer does not have it.',
   E'Needs a person + holding reply with a firm update time. Do not blame anyone.',
   array['firm update time', 'we are checking it'], true, 180),
  ('asks_for_human', 'Asks for a person',
   'The customer asks to speak to a person.',
   E'Needs a person + holding reply with a firm update time.',
   array['firm update time'], true, 190),
  ('other', 'Other',
   'Anything that fits no other topic, or the AI is unsure.',
   E'Needs a person + holding reply with a firm update time.',
   array['firm update time'], true, 200)
on conflict (key) do nothing;

-- ── 4. Schedule (pg_cron + pg_net + single-use cron_tokens) ─────────────────────────────
create or replace function public.run_cs_job(p_job text)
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
    when 'cs-poll' then '/api/cron/cs-poll'
  end;
  if v_path is null then
    raise exception 'unknown cs job %', p_job;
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
revoke execute on function public.run_cs_job(text) from public, anon, authenticated;

select cron.schedule('xcms-cs-poll', '*/5 * * * *', $$select run_cs_job('cs-poll')$$);
