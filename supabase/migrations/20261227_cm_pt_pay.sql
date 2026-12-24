-- Central Market: part-timer (PT) weekly pay.
--
-- NOT APPLIED. Apply with the Supabase connector's apply_migration after the operator's OK
-- (docs/OPERATOR_HANDBOOK.md, rule 1), BEFORE deploying the code that ships with it.
--
-- WHY
--   CM PT pay was worked out by hand in Google Sheet "Faiz Sheets (Event Management)", tab
--   "CM PT". It moves into XCMS with a saved record for every pay week. The team pulls payroll
--   history from it, so an approved week must never change silently.
--
-- WHAT IT DOES
--   * cm_staff: bank_name, bank_account_no (admin only; the PT/till code selects named columns
--     and never these). Reuses cm_staff as the PT list.
--   * cm_pt_roster: one row per business_day + shift ('morning' | 'evening') -> staff_id
--     (NULL = nobody) + note. Unique (business_day, shift).
--   * cm_pay_weeks: one row per pay week. week_start is a Thursday (unique), week_end the
--     Wednesday after. status 'draft' | 'approved'. hourly_sales caches the hourly
--     numbers the lines were built from ({h, s, src}: Shopify POS before CM_TILL_START, XCMS
--     till from it), so an approved week never moves if the source data shifts later. totals holds the slots, flags, per-PT totals and, once approved, the
--     payout snapshot (names and bank details as they were at approval).
--   * cm_pay_lines: one row per rostered shift. pay is NULL on the evening line of a full day.
--   * cm_pay_week_events: who did what to a week (calculated, cron draft, approved, reopened
--     with its reason, written to the sheet). Never updated or deleted by the app.
--   * Lock: triggers refuse any change to an approved week's content or lines. The only ways
--     out are cm_pay_reopen() (admin, reason of 5+ letters, logged), which sets it back to
--     draft, and the sheet-written stamp.
--   * Functions (one transaction each): cm_pay_save_week, cm_pay_approve, cm_pay_reopen,
--     cm_pay_mark_sheet.
--   * pg_cron: every Wednesday 14:10 UTC (22:10 MYT) run_cm_pt_pay_job() POSTs a single-use
--     cron_tokens token (job 'cm-pt-pay') to /api/cron/cm-pt-pay, which saves the week as a
--     DRAFT and sends one in-app notification. It never approves.
--
-- RULES KEPT
--   * RLS on, no policies. REVOKE ALL FROM PUBLIC, anon, authenticated; service_role only
--     (same pattern as cm_parked_items).
--   * Never touches stock, sales, Office (HQ) or Shopify.
--   * Bank details are never written to logs by the app.

-- 1 ─────────────────────────────────────────────────────────────────────────
ALTER TABLE public.cm_staff ADD COLUMN IF NOT EXISTS bank_name TEXT;
ALTER TABLE public.cm_staff ADD COLUMN IF NOT EXISTS bank_account_no TEXT;

-- 2 ─────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.cm_pt_roster (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_day DATE NOT NULL,
  shift TEXT NOT NULL CHECK (shift IN ('morning', 'evening')),
  staff_id UUID REFERENCES public.cm_staff(id) ON DELETE SET NULL,
  note TEXT NOT NULL DEFAULT '',
  updated_by UUID REFERENCES public.profiles(id),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT cm_pt_roster_day_shift UNIQUE (business_day, shift)
);

-- 3 ─────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.cm_pay_weeks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  week_start DATE NOT NULL UNIQUE CHECK (extract(isodow FROM week_start) = 4),
  week_end DATE NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved')),
  approved_by UUID REFERENCES public.profiles(id),
  approved_at TIMESTAMPTZ,
  sales_source_note TEXT NOT NULL DEFAULT '',
  hourly_sales JSONB NOT NULL DEFAULT '[]'::jsonb,
  sales_fetched_at TIMESTAMPTZ,
  totals JSONB NOT NULL DEFAULT '{}'::jsonb,
  calculated_at TIMESTAMPTZ,
  calculated_by UUID REFERENCES public.profiles(id),
  sheet_written_at TIMESTAMPTZ,
  sheet_written_by UUID REFERENCES public.profiles(id),
  sheet_summary JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT cm_pay_weeks_end CHECK (week_end = week_start + 6),
  CONSTRAINT cm_pay_weeks_approved CHECK ((status = 'approved') = (approved_at IS NOT NULL AND approved_by IS NOT NULL))
);

-- 4 ─────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.cm_pay_lines (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  pay_week_id UUID NOT NULL REFERENCES public.cm_pay_weeks(id) ON DELETE RESTRICT,
  business_day DATE NOT NULL,
  shift TEXT NOT NULL CHECK (shift IN ('morning', 'evening')),
  staff_id UUID NOT NULL REFERENCES public.cm_staff(id),
  staff_name TEXT NOT NULL DEFAULT '',
  hours NUMERIC(5,2),
  sales NUMERIC(12,2) NOT NULL DEFAULT 0,
  base_pay NUMERIC(10,2),
  commission NUMERIC(10,2) NOT NULL DEFAULT 0,
  commission_tier INT NOT NULL DEFAULT 0 CHECK (commission_tier IN (0, 20, 50, 100)),
  pay NUMERIC(10,2),
  full_day BOOLEAN NOT NULL DEFAULT false,
  note TEXT NOT NULL DEFAULT '',
  CONSTRAINT cm_pay_lines_slot UNIQUE (pay_week_id, business_day, shift)
);
CREATE INDEX IF NOT EXISTS idx_cm_pay_lines_staff ON public.cm_pay_lines (staff_id, business_day);

CREATE TABLE IF NOT EXISTS public.cm_pay_week_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  pay_week_id UUID NOT NULL REFERENCES public.cm_pay_weeks(id) ON DELETE RESTRICT,
  kind TEXT NOT NULL CHECK (kind IN ('calculated', 'cron_draft', 'approved', 'reopened', 'sheet_written')),
  actor UUID REFERENCES public.profiles(id),
  reason TEXT,
  detail JSONB NOT NULL DEFAULT '{}'::jsonb,
  at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_cm_pay_week_events ON public.cm_pay_week_events (pay_week_id, at);

ALTER TABLE public.cm_pt_roster ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cm_pay_weeks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cm_pay_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cm_pay_week_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.cm_pt_roster, public.cm_pay_weeks, public.cm_pay_lines, public.cm_pay_week_events
  FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.cm_pt_roster, public.cm_pay_weeks, public.cm_pay_lines, public.cm_pay_week_events TO service_role;

-- 5 ── Lock: an approved week is read-only ──────────────────────────────────
CREATE OR REPLACE FUNCTION public.cm_pay_weeks_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status = 'approved' THEN RAISE EXCEPTION 'CM:PAY_LOCKED:'; END IF;
    RETURN OLD;
  END IF;
  IF OLD.status <> 'approved' THEN RETURN NEW; END IF;
  -- Approved -> draft only through cm_pay_reopen (transaction-local setting).
  IF NEW.status = 'draft' THEN
    IF current_setting('xcms.cm_pay_reopen', true) = 'on' THEN RETURN NEW; END IF;
    RAISE EXCEPTION 'CM:PAY_LOCKED:';
  END IF;
  -- Still approved: only the sheet-written stamp may change.
  IF NEW.week_start IS DISTINCT FROM OLD.week_start OR NEW.week_end IS DISTINCT FROM OLD.week_end
     OR NEW.totals IS DISTINCT FROM OLD.totals OR NEW.hourly_sales IS DISTINCT FROM OLD.hourly_sales
     OR NEW.sales_source_note IS DISTINCT FROM OLD.sales_source_note OR NEW.sales_fetched_at IS DISTINCT FROM OLD.sales_fetched_at
     OR NEW.approved_by IS DISTINCT FROM OLD.approved_by OR NEW.approved_at IS DISTINCT FROM OLD.approved_at
     OR NEW.calculated_at IS DISTINCT FROM OLD.calculated_at OR NEW.calculated_by IS DISTINCT FROM OLD.calculated_by THEN
    RAISE EXCEPTION 'CM:PAY_LOCKED:';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS cm_pay_weeks_guard ON public.cm_pay_weeks;
CREATE TRIGGER cm_pay_weeks_guard BEFORE UPDATE OR DELETE ON public.cm_pay_weeks
  FOR EACH ROW EXECUTE FUNCTION public.cm_pay_weeks_guard();

CREATE OR REPLACE FUNCTION public.cm_pay_lines_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_week UUID := CASE WHEN TG_OP = 'DELETE' THEN OLD.pay_week_id ELSE NEW.pay_week_id END;
BEGIN
  IF EXISTS (SELECT 1 FROM public.cm_pay_weeks WHERE id = v_week AND status = 'approved')
     OR (TG_OP = 'UPDATE' AND EXISTS (SELECT 1 FROM public.cm_pay_weeks WHERE id = OLD.pay_week_id AND status = 'approved')) THEN
    RAISE EXCEPTION 'CM:PAY_LOCKED:';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$;
DROP TRIGGER IF EXISTS cm_pay_lines_guard ON public.cm_pay_lines;
CREATE TRIGGER cm_pay_lines_guard BEFORE INSERT OR UPDATE OR DELETE ON public.cm_pay_lines
  FOR EACH ROW EXECUTE FUNCTION public.cm_pay_lines_guard();

-- The event log is append-only.
CREATE OR REPLACE FUNCTION public.cm_pay_events_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'CM:PAY_LOG_READ_ONLY:';
END;
$$;
DROP TRIGGER IF EXISTS cm_pay_events_guard ON public.cm_pay_week_events;
CREATE TRIGGER cm_pay_events_guard BEFORE UPDATE OR DELETE ON public.cm_pay_week_events
  FOR EACH ROW EXECUTE FUNCTION public.cm_pay_events_guard();

-- 6 ── Save a calculated week (draft only) ──────────────────────────────────
-- p_lines: [{business_day, shift, staff_id, staff_name, hours, sales, base_pay, commission,
--            commission_tier, pay, full_day, note}]
CREATE OR REPLACE FUNCTION public.cm_pay_save_week(
  p_week_start DATE,
  p_lines JSONB,
  p_totals JSONB,
  p_hourly JSONB,
  p_source_note TEXT,
  p_fetched_at TIMESTAMPTZ,
  p_actor UUID,
  p_kind TEXT
) RETURNS public.cm_pay_weeks
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  w public.cm_pay_weeks;
BEGIN
  IF extract(isodow FROM p_week_start) <> 4 THEN RAISE EXCEPTION 'CM:PAY_NOT_THURSDAY:'; END IF;
  IF p_kind NOT IN ('calculated', 'cron_draft') THEN RAISE EXCEPTION 'CM:PAY_BAD_KIND:'; END IF;

  INSERT INTO public.cm_pay_weeks (week_start, week_end) VALUES (p_week_start, p_week_start + 6)
  ON CONFLICT (week_start) DO NOTHING;
  SELECT * INTO w FROM public.cm_pay_weeks WHERE week_start = p_week_start FOR UPDATE;
  IF w.status = 'approved' THEN RAISE EXCEPTION 'CM:PAY_LOCKED:'; END IF;

  DELETE FROM public.cm_pay_lines WHERE pay_week_id = w.id;
  INSERT INTO public.cm_pay_lines (pay_week_id, business_day, shift, staff_id, staff_name, hours, sales,
    base_pay, commission, commission_tier, pay, full_day, note)
  SELECT w.id, (l->>'business_day')::date, l->>'shift', (l->>'staff_id')::uuid, COALESCE(l->>'staff_name', ''),
    (l->>'hours')::numeric, (l->>'sales')::numeric, (l->>'base_pay')::numeric, (l->>'commission')::numeric,
    (l->>'commission_tier')::int, (l->>'pay')::numeric, COALESCE((l->>'full_day')::boolean, false), COALESCE(l->>'note', '')
  FROM jsonb_array_elements(COALESCE(p_lines, '[]'::jsonb)) AS l;
  IF EXISTS (SELECT 1 FROM public.cm_pay_lines WHERE pay_week_id = w.id AND (business_day < w.week_start OR business_day > w.week_end)) THEN
    RAISE EXCEPTION 'CM:PAY_LINE_OUTSIDE_WEEK:';
  END IF;

  UPDATE public.cm_pay_weeks SET
    totals = COALESCE(p_totals, '{}'::jsonb), hourly_sales = COALESCE(p_hourly, '[]'::jsonb),
    sales_source_note = COALESCE(p_source_note, ''), sales_fetched_at = p_fetched_at,
    calculated_at = now(), calculated_by = p_actor, updated_at = now()
  WHERE id = w.id RETURNING * INTO w;

  INSERT INTO public.cm_pay_week_events (pay_week_id, kind, actor, detail)
  VALUES (w.id, p_kind, p_actor, jsonb_build_object('lines', jsonb_array_length(COALESCE(p_lines, '[]'::jsonb)),
    'total_pay', p_totals->'total_pay', 'total_sales', p_totals->'total_sales'));
  RETURN w;
END;
$$;

-- 7 ── Approve (locks it) ───────────────────────────────────────────────────
-- p_calculated_at must match: the admin approves the calculation they looked at.
CREATE OR REPLACE FUNCTION public.cm_pay_approve(p_week_id UUID, p_actor UUID, p_calculated_at TIMESTAMPTZ, p_payout JSONB)
RETURNS public.cm_pay_weeks
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  w public.cm_pay_weeks;
BEGIN
  IF p_actor IS NULL THEN RAISE EXCEPTION 'CM:PAY_NO_ACTOR:'; END IF;
  SELECT * INTO w FROM public.cm_pay_weeks WHERE id = p_week_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CM:PAY_NOT_FOUND:'; END IF;
  IF w.status = 'approved' THEN RAISE EXCEPTION 'CM:PAY_ALREADY_APPROVED:'; END IF;
  IF w.calculated_at IS NULL THEN RAISE EXCEPTION 'CM:PAY_NOT_CALCULATED:'; END IF;
  IF p_calculated_at IS NULL OR date_trunc('milliseconds', w.calculated_at) <> date_trunc('milliseconds', p_calculated_at) THEN
    RAISE EXCEPTION 'CM:PAY_STALE:';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.cm_pay_lines WHERE pay_week_id = w.id) THEN RAISE EXCEPTION 'CM:PAY_NO_LINES:'; END IF;

  UPDATE public.cm_pay_weeks SET status = 'approved', approved_by = p_actor, approved_at = now(),
    totals = totals || jsonb_build_object('payout', COALESCE(p_payout, '[]'::jsonb)), updated_at = now()
  WHERE id = w.id RETURNING * INTO w;
  INSERT INTO public.cm_pay_week_events (pay_week_id, kind, actor, detail)
  VALUES (w.id, 'approved', p_actor, jsonb_build_object('total_pay', w.totals->'total_pay'));
  RETURN w;
END;
$$;

-- 8 ── Reopen (admin, with a reason; logged) ───────────────────────────────
CREATE OR REPLACE FUNCTION public.cm_pay_reopen(p_week_id UUID, p_actor UUID, p_reason TEXT)
RETURNS public.cm_pay_weeks
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  w public.cm_pay_weeks;
BEGIN
  IF p_actor IS NULL THEN RAISE EXCEPTION 'CM:PAY_NO_ACTOR:'; END IF;
  IF length(regexp_replace(COALESCE(p_reason, ''), '[^[:alpha:]]', '', 'g')) < 5 THEN RAISE EXCEPTION 'CM:PAY_REASON:'; END IF;
  SELECT * INTO w FROM public.cm_pay_weeks WHERE id = p_week_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CM:PAY_NOT_FOUND:'; END IF;
  IF w.status <> 'approved' THEN RAISE EXCEPTION 'CM:PAY_NOT_APPROVED:'; END IF;

  INSERT INTO public.cm_pay_week_events (pay_week_id, kind, actor, reason, detail)
  VALUES (w.id, 'reopened', p_actor, trim(p_reason), jsonb_build_object(
    'was_approved_by', w.approved_by, 'was_approved_at', w.approved_at, 'total_pay', w.totals->'total_pay',
    'payout', w.totals->'payout',
    -- The approved lines as they were: a recalculation after this reopen replaces them.
    'lines', (SELECT COALESCE(jsonb_agg(to_jsonb(l) - 'pay_week_id' ORDER BY l.business_day, l.shift DESC), '[]'::jsonb)
              FROM public.cm_pay_lines l WHERE l.pay_week_id = w.id)));
  PERFORM set_config('xcms.cm_pay_reopen', 'on', true);
  UPDATE public.cm_pay_weeks SET status = 'draft', approved_by = NULL, approved_at = NULL,
    totals = totals - 'payout', updated_at = now()
  WHERE id = w.id RETURNING * INTO w;
  PERFORM set_config('xcms.cm_pay_reopen', 'off', true);
  RETURN w;
END;
$$;

-- 9 ── Written to the sheet (approved weeks only) ──────────────────────────
CREATE OR REPLACE FUNCTION public.cm_pay_mark_sheet(p_week_id UUID, p_actor UUID, p_summary JSONB, p_detail JSONB)
RETURNS public.cm_pay_weeks
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  w public.cm_pay_weeks;
BEGIN
  SELECT * INTO w FROM public.cm_pay_weeks WHERE id = p_week_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CM:PAY_NOT_FOUND:'; END IF;
  IF w.status <> 'approved' THEN RAISE EXCEPTION 'CM:PAY_NOT_APPROVED:'; END IF;
  UPDATE public.cm_pay_weeks SET sheet_written_at = now(), sheet_written_by = p_actor, sheet_summary = p_summary, updated_at = now()
  WHERE id = w.id RETURNING * INTO w;
  INSERT INTO public.cm_pay_week_events (pay_week_id, kind, actor, detail) VALUES (w.id, 'sheet_written', p_actor, COALESCE(p_detail, '{}'::jsonb));
  RETURN w;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.cm_pay_save_week(DATE, JSONB, JSONB, JSONB, TEXT, TIMESTAMPTZ, UUID, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.cm_pay_approve(UUID, UUID, TIMESTAMPTZ, JSONB) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.cm_pay_reopen(UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.cm_pay_mark_sheet(UUID, UUID, JSONB, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cm_pay_save_week(DATE, JSONB, JSONB, JSONB, TEXT, TIMESTAMPTZ, UUID, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.cm_pay_approve(UUID, UUID, TIMESTAMPTZ, JSONB) TO service_role;
GRANT EXECUTE ON FUNCTION public.cm_pay_reopen(UUID, UUID, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.cm_pay_mark_sheet(UUID, UUID, JSONB, JSONB) TO service_role;

-- 10 ── Schedule (pg_cron + pg_net + single-use cron_tokens) ───────────────
-- cron_tokens exists since 20261116_shopify_hourly_sync_cron.sql.
CREATE OR REPLACE FUNCTION public.run_cm_pt_pay_job(p_job TEXT)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_token uuid;
BEGIN
  IF p_job <> 'cm-pt-pay' THEN
    RAISE EXCEPTION 'unknown CM PT pay job %', p_job;
  END IF;
  DELETE FROM public.cron_tokens WHERE created_at < now() - interval '10 minutes';
  INSERT INTO public.cron_tokens (job) VALUES (p_job) RETURNING token INTO v_token;
  PERFORM net.http_post(
    url := 'https://consignmentportal.vercel.app/api/cron/cm-pt-pay',
    body := '{}'::jsonb,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-token', v_token::text),
    timeout_milliseconds := 60000
  );
END;
$$;
REVOKE EXECUTE ON FUNCTION public.run_cm_pt_pay_job(TEXT) FROM PUBLIC, anon, authenticated;

-- Wednesday 22:10 MYT = Wednesday 14:10 UTC (the evening shift ends at 22:00 MYT).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.unschedule(jobid) FROM cron.job WHERE jobname = 'xcms-cm-pt-pay';
    PERFORM cron.schedule('xcms-cm-pt-pay', '10 14 * * 3', $job$select run_cm_pt_pay_job('cm-pt-pay')$job$);
  END IF;
END $$;
