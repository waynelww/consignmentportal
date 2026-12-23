-- Customer service: the email gate (23 Dec 2026). XCMS now judges each new email BEFORE storing it
-- and imports only customer-service enquiries that still need our reply. Skipped mail is NOT
-- stored in cs_messages / cs_conversations (no body kept): it gets one row here, so it is never
-- fetched or judged again, can be listed on /admin/cs (Skipped tab) and moved in with
-- "Import anyway". See docs/OPERATOR_HANDBOOK.md, "Customer service (email)" → "The email gate".
--
-- NOT APPLIED. Apply only with the operator's OK (handbook "Hard-won rules": migration files,
-- never ad-hoc DDL).
--
-- Only: one new table, cs_skipped. RLS on, NO policies, no anon/authenticated grants:
-- service role only (it holds sender names and subjects). Existing cs_* tables and rows are not
-- touched.

create table if not exists public.cs_skipped (
  id uuid primary key default gen_random_uuid(),
  gmail_message_id text not null unique,
  gmail_thread_id text not null,
  from_email text,
  from_name text,
  subject text check (subject is null or char_length(subject) <= 200),
  received_at timestamptz,
  reason text not null check (reason in ('sender', 'already_replied', 'not_cs')),
  ai_note text check (ai_note is null or char_length(ai_note) <= 200), -- short, never quoted email text
  created_at timestamptz not null default now()
);
create index if not exists cs_skipped_created_idx on public.cs_skipped (created_at desc);
create index if not exists cs_skipped_thread_idx on public.cs_skipped (gmail_thread_id);

alter table public.cs_skipped enable row level security;
revoke all on public.cs_skipped from public, anon, authenticated;
grant all on public.cs_skipped to service_role;
