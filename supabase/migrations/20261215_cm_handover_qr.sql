-- Central Market: QR + spot-check handover.
--
-- NOT APPLIED. Written for review. Apply after 20261208_central_market.sql,
-- 20261209_cm_writeoffs_exchanges.sql and 20261214_cm_cash_breakdown.sql, before
-- deploying the code that calls these functions.
--
-- Flow (see docs/OPERATOR_HANDBOOK.md, "Handover by QR and spot check"):
--   1. Outgoing PT counts on the till and taps Hand over: cm_handover_start stores the
--      submission as a PENDING handover. Nothing is closed. A one-time token (QR) and a
--      6-character short code are issued. Only the token's hash is stored.
--   2. Incoming PT scans, signs in with their own PIN: cm_handover_join (the server
--      picks the spot-check SKUs and stores them on round 1).
--   3. Incoming PT counts the picked SKUs blind and enters the cash: cm_handover_submit.
--   4. Every match: cm_handover_complete verifies the agreement itself, then runs
--      cm_handover_cash UNCHANGED (close + open in one transaction) and marks the token used.
--      Any mismatch: cm_handover_mismatch opens a recount round for those lines (and/or
--      cash). Both PTs recount blind; cm_handover_complete accepts only when they agree.
--   5. While a handover is pending, no sale, refill, void, write-off or exchange can be
--      recorded on its shift (trigger), so the counted figures stay true.
--
-- Nothing here touches products, location_stock, stock_transfers or Office stock beyond
-- what cm_handover_cash / cm_handover already do. Test handovers use is_test rows only.
-- RLS on, no policies, revoked from anon/authenticated. Functions: service_role only.

-- 1 ─────────────────────────────────────────────────────────────────────────
-- Settings (public.settings, ON CONFLICT DO NOTHING).
INSERT INTO public.settings (key, value, description) VALUES
  ('cm_handover_token_minutes', '10',
     'Central Market handover: minutes the QR and short code stay valid (the window restarts with each step once a PT has joined)'),
  ('cm_handover_spot_skus', '5',
     'Central Market handover: SKUs the incoming PT counts blind (about half at random, the rest where the outgoing count differs most)'),
  ('cm_handover_cash_mode', 'total',
     'Central Market handover: how the incoming PT enters the drawer. total = one RM figure; denominations = note and coin counts')
ON CONFLICT (key) DO NOTHING;

-- 2 ─────────────────────────────────────────────────────────────────────────
-- A handover token. One open token per shift (a new Hand over cancels the old one).
-- short_code: 6 characters from 2-9 A-H J K M N P-Z (no 0, 1, I, L, O).
CREATE TABLE IF NOT EXISTS public.cm_handover_tokens (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash TEXT NOT NULL UNIQUE,                 -- sha256 of the QR token. The token itself is never stored.
  short_code TEXT NOT NULL CHECK (short_code ~ '^[2-9A-HJKMNP-Z]{6}$'),
  shift_id UUID NOT NULL REFERENCES public.cm_shifts(id) ON DELETE CASCADE,
  outgoing_staff_id UUID NOT NULL REFERENCES public.cm_staff(id),
  -- The outgoing submission: display counts (every SKU), cash_counted, cash_breakdown,
  -- card_terminal_total, keep_helper. Never sent to an incoming phone.
  outgoing_payload JSONB NOT NULL,
  incoming_staff_id UUID REFERENCES public.cm_staff(id),
  new_shift_id UUID REFERENCES public.cm_shifts(id) ON DELETE SET NULL,
  round_no INT NOT NULL DEFAULT 0 CHECK (round_no >= 0),
  recount_skus UUID[] NOT NULL DEFAULT '{}',       -- the lines both PTs recount (set by the first mismatch)
  recount_cash BOOLEAN NOT NULL DEFAULT false,     -- cash is recounted too
  ttl_minutes INT NOT NULL CHECK (ttl_minutes BETWEEN 1 AND 60),
  expires_at TIMESTAMPTZ NOT NULL,                 -- sliding once a PT has joined (see cm_handover_join)
  used_at TIMESTAMPTZ,
  cancelled_at TIMESTAMPTZ,
  is_test BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS cm_handover_open_code
  ON public.cm_handover_tokens (short_code) WHERE used_at IS NULL AND cancelled_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_cm_handover_tokens_shift ON public.cm_handover_tokens (shift_id);

-- Each round: 'spot' (incoming counts the picked SKUs and cash; the outgoing figures are
-- copied in for the admin view) or 'recount' (both PTs count the same lines blind).
-- Counts are JSON arrays of { product_id, counted }. Cash is { total_sen, breakdown? }.
CREATE TABLE IF NOT EXISTS public.cm_handover_checks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  handover_id UUID NOT NULL REFERENCES public.cm_handover_tokens(id) ON DELETE CASCADE,
  round INT NOT NULL CHECK (round >= 1),
  kind TEXT NOT NULL CHECK (kind IN ('spot', 'recount')),
  picked_skus UUID[] NOT NULL DEFAULT '{}',        -- spot: the server's picks. recount: the lines recounted
  cash_recount BOOLEAN NOT NULL DEFAULT false,
  incoming_staff_id UUID REFERENCES public.cm_staff(id),
  incoming_counts JSONB,
  incoming_cash JSONB,
  incoming_at TIMESTAMPTZ,
  outgoing_staff_id UUID REFERENCES public.cm_staff(id),
  outgoing_counts JSONB,
  outgoing_cash JSONB,
  outgoing_at TIMESTAMPTZ,
  result TEXT NOT NULL DEFAULT 'open' CHECK (result IN ('open', 'match', 'mismatch')),
  decided_at TIMESTAMPTZ,
  is_test BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (handover_id, round)
);

-- RLS: on, no policies. Service role only (through /api/cm/* and /api/admin/cm/*).
ALTER TABLE public.cm_handover_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cm_handover_checks ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.cm_handover_tokens, public.cm_handover_checks FROM anon, authenticated;

-- 3 ─────────────────────────────────────────────────────────────────────────
-- While a handover is pending on a shift, nothing that changes stock or money on that
-- shift can be recorded. Pending = not used, not cancelled, not expired.
CREATE OR REPLACE FUNCTION public.cm_block_during_handover()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.cm_handover_tokens t
    WHERE t.shift_id = NEW.shift_id AND t.used_at IS NULL AND t.cancelled_at IS NULL AND t.expires_at > now()
  ) THEN
    RAISE EXCEPTION 'CM:HANDOVER_PENDING:';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS cm_sales_block_handover ON public.cm_sales;
CREATE TRIGGER cm_sales_block_handover BEFORE INSERT ON public.cm_sales
  FOR EACH ROW EXECUTE FUNCTION public.cm_block_during_handover();
DROP TRIGGER IF EXISTS cm_sales_void_block_handover ON public.cm_sales;
CREATE TRIGGER cm_sales_void_block_handover BEFORE UPDATE OF voided_at ON public.cm_sales
  FOR EACH ROW WHEN (OLD.voided_at IS NULL AND NEW.voided_at IS NOT NULL)
  EXECUTE FUNCTION public.cm_block_during_handover();
DROP TRIGGER IF EXISTS cm_refills_block_handover ON public.cm_refills;
CREATE TRIGGER cm_refills_block_handover BEFORE INSERT ON public.cm_refills
  FOR EACH ROW EXECUTE FUNCTION public.cm_block_during_handover();
DROP TRIGGER IF EXISTS cm_writeoffs_block_handover ON public.cm_writeoffs;
CREATE TRIGGER cm_writeoffs_block_handover BEFORE INSERT ON public.cm_writeoffs
  FOR EACH ROW EXECUTE FUNCTION public.cm_block_during_handover();
DROP TRIGGER IF EXISTS cm_exchanges_block_handover ON public.cm_exchanges;
CREATE TRIGGER cm_exchanges_block_handover BEFORE INSERT ON public.cm_exchanges
  FOR EACH ROW EXECUTE FUNCTION public.cm_block_during_handover();

-- 4 ─────────────────────────────────────────────────────────────────────────
-- Shared checks. Raises when the handover can no longer be used.
CREATE OR REPLACE FUNCTION public.cm_handover_check_open(t public.cm_handover_tokens)
RETURNS VOID
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF t.used_at IS NOT NULL THEN RAISE EXCEPTION 'CM:HANDOVER_USED:'; END IF;
  IF t.cancelled_at IS NOT NULL THEN RAISE EXCEPTION 'CM:HANDOVER_CANCELLED:'; END IF;
  IF t.expires_at <= now() THEN RAISE EXCEPTION 'CM:HANDOVER_EXPIRED:'; END IF;
END;
$$;

-- Starts a pending handover. The outgoing PT must be the OWNER of the open shift.
-- Cancels any open token for the shift. The payload's counts are checked here for
-- shape (every active SKU counted); the cash total is checked again at completion.
CREATE OR REPLACE FUNCTION public.cm_handover_start(
  p_token_hash TEXT,
  p_short_code TEXT,
  p_shift_id UUID,
  p_outgoing_staff_id UUID,
  p_payload JSONB,
  p_ttl_minutes INT
)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_settings RECORD;
  v_shift public.cm_shifts;
  v_active INT;
  v_id UUID;
  v_expires TIMESTAMPTZ := now() + make_interval(mins => p_ttl_minutes);
BEGIN
  SELECT * INTO v_settings FROM public.cm_settings WHERE id = 1 FOR UPDATE;
  v_shift := public.cm_open_shift_of(p_shift_id, p_outgoing_staff_id);
  IF NOT EXISTS (
    SELECT 1 FROM public.cm_shift_staff
    WHERE shift_id = p_shift_id AND staff_id = p_outgoing_staff_id AND role = 'owner' AND left_at IS NULL
  ) THEN
    RAISE EXCEPTION 'CM:NOT_ON_SHIFT:';
  END IF;
  IF NOT v_shift.is_test AND v_settings.baseline_at IS NULL THEN RAISE EXCEPTION 'CM:NOT_LIVE:'; END IF;

  IF v_shift.is_test THEN
    SELECT COUNT(*) INTO v_active FROM public.cm_test_stock_zones z JOIN public.products p ON p.id = z.product_id
    WHERE z.active AND p.is_active AND public.cm_is_eligible(p.name, p.sku);
  ELSE
    SELECT COUNT(*) INTO v_active FROM public.cm_stock_zones z JOIN public.products p ON p.id = z.product_id
    WHERE z.active AND p.is_active AND public.cm_is_eligible(p.name, p.sku);
  END IF;
  IF (SELECT COUNT(DISTINCT (i->>'product_id')) FROM jsonb_array_elements(COALESCE(p_payload->'display', '[]'::jsonb)) i) <> v_active THEN
    RAISE EXCEPTION 'CM:COUNT_INCOMPLETE:display';
  END IF;

  UPDATE public.cm_handover_tokens SET cancelled_at = now()
  WHERE shift_id = p_shift_id AND used_at IS NULL AND cancelled_at IS NULL;

  INSERT INTO public.cm_handover_tokens (token_hash, short_code, shift_id, outgoing_staff_id, outgoing_payload, ttl_minutes, expires_at, is_test)
  VALUES (p_token_hash, p_short_code, p_shift_id, p_outgoing_staff_id, p_payload, p_ttl_minutes, v_expires, v_shift.is_test)
  RETURNING id INTO v_id;

  RETURN jsonb_build_object('handover_id', v_id, 'expires_at', v_expires, 'is_test', v_shift.is_test);
END;
$$;

-- The incoming PT scans and signs in. Round 1 (the spot check) is created with the SKUs the
-- server picked. Same incoming PT again: no change (a reload). Another PT: refused.
CREATE OR REPLACE FUNCTION public.cm_handover_join(
  p_handover_id UUID,
  p_incoming_staff_id UUID,
  p_picked UUID[]
)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  t public.cm_handover_tokens;
  v_cash JSONB;
BEGIN
  SELECT * INTO t FROM public.cm_handover_tokens WHERE id = p_handover_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CM:HANDOVER_NOT_FOUND:'; END IF;

  IF t.incoming_staff_id IS NOT NULL AND t.incoming_staff_id = p_incoming_staff_id THEN
    RETURN jsonb_build_object('handover_id', t.id, 'round', t.round_no, 'resumed', true);
  END IF;
  PERFORM public.cm_handover_check_open(t);
  IF p_incoming_staff_id = t.outgoing_staff_id THEN RAISE EXCEPTION 'CM:SAME_PT:'; END IF;
  IF t.incoming_staff_id IS NOT NULL THEN RAISE EXCEPTION 'CM:HANDOVER_TAKEN:'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.cm_staff WHERE id = p_incoming_staff_id AND active) THEN
    RAISE EXCEPTION 'CM:INCOMING_UNKNOWN:';
  END IF;
  IF (SELECT is_test FROM public.cm_staff WHERE id = p_incoming_staff_id) IS DISTINCT FROM t.is_test THEN
    RAISE EXCEPTION 'CM:MODE_MISMATCH:';
  END IF;

  v_cash := jsonb_build_object(
    'total_sen', ROUND(((t.outgoing_payload->>'cash_counted')::numeric) * 100)::bigint,
    'breakdown', t.outgoing_payload->'cash_breakdown');

  INSERT INTO public.cm_handover_checks (
    handover_id, round, kind, picked_skus, incoming_staff_id,
    outgoing_staff_id, outgoing_counts, outgoing_cash, outgoing_at, is_test)
  VALUES (
    t.id, 1, 'spot', COALESCE(p_picked, '{}'), p_incoming_staff_id,
    t.outgoing_staff_id,
    -- The outgoing figures for the picked SKUs, copied for the admin view only.
    (SELECT COALESCE(jsonb_agg(jsonb_build_object('product_id', d->>'product_id', 'counted', (d->>'counted')::int)), '[]'::jsonb)
       FROM jsonb_array_elements(t.outgoing_payload->'display') d
      WHERE (d->>'product_id')::uuid = ANY (COALESCE(p_picked, '{}'))),
    v_cash, now(), t.is_test);

  UPDATE public.cm_handover_tokens
  SET incoming_staff_id = p_incoming_staff_id, round_no = 1,
      expires_at = GREATEST(expires_at, now() + make_interval(mins => ttl_minutes))
  WHERE id = t.id;

  RETURN jsonb_build_object('handover_id', t.id, 'round', 1, 'resumed', false);
END;
$$;

-- A PT's counts for the open round. side = 'incoming' (spot and recount) or 'outgoing'
-- (recount only). Each side submits once per round.
CREATE OR REPLACE FUNCTION public.cm_handover_submit(
  p_handover_id UUID,
  p_round INT,
  p_side TEXT,
  p_staff_id UUID,
  p_counts JSONB,
  p_cash JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  t public.cm_handover_tokens;
  c public.cm_handover_checks;
BEGIN
  SELECT * INTO t FROM public.cm_handover_tokens WHERE id = p_handover_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CM:HANDOVER_NOT_FOUND:'; END IF;
  PERFORM public.cm_handover_check_open(t);
  IF t.round_no <> p_round THEN RAISE EXCEPTION 'CM:ROUND_CHANGED:'; END IF;
  SELECT * INTO c FROM public.cm_handover_checks WHERE handover_id = p_handover_id AND round = p_round FOR UPDATE;
  IF NOT FOUND OR c.result <> 'open' THEN RAISE EXCEPTION 'CM:ROUND_CLOSED:'; END IF;

  IF p_side = 'incoming' THEN
    IF p_staff_id IS DISTINCT FROM t.incoming_staff_id THEN RAISE EXCEPTION 'CM:HANDOVER_TAKEN:'; END IF;
    IF c.incoming_counts IS NOT NULL THEN RAISE EXCEPTION 'CM:ALREADY_SUBMITTED:'; END IF;
    UPDATE public.cm_handover_checks
    SET incoming_counts = p_counts, incoming_cash = p_cash, incoming_staff_id = p_staff_id, incoming_at = now()
    WHERE id = c.id;
  ELSIF p_side = 'outgoing' THEN
    IF c.kind <> 'recount' THEN RAISE EXCEPTION 'CM:NOT_RECOUNT:'; END IF;
    IF p_staff_id IS DISTINCT FROM t.outgoing_staff_id THEN RAISE EXCEPTION 'CM:NOT_ON_SHIFT:'; END IF;
    IF c.outgoing_counts IS NOT NULL THEN RAISE EXCEPTION 'CM:ALREADY_SUBMITTED:'; END IF;
    UPDATE public.cm_handover_checks
    SET outgoing_counts = p_counts, outgoing_cash = p_cash, outgoing_at = now()
    WHERE id = c.id;
  ELSE
    RAISE EXCEPTION 'CM:BAD_SIDE:';
  END IF;

  UPDATE public.cm_handover_tokens SET expires_at = GREATEST(expires_at, now() + make_interval(mins => ttl_minutes))
  WHERE id = t.id;

  -- Only who has submitted is returned. The counts stay on the server.
  SELECT * INTO c FROM public.cm_handover_checks WHERE id = c.id;
  RETURN jsonb_build_object(
    'round', c.round, 'kind', c.kind,
    'incoming_submitted', c.incoming_counts IS NOT NULL,
    'outgoing_submitted', c.outgoing_counts IS NOT NULL);
END;
$$;

-- The round does not match: close it and open the next recount round for the given lines.
-- The first mismatch sets the lines; later rounds repeat them.
CREATE OR REPLACE FUNCTION public.cm_handover_mismatch(
  p_handover_id UUID,
  p_round INT,
  p_skus UUID[],
  p_cash BOOLEAN
)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  t public.cm_handover_tokens;
  c public.cm_handover_checks;
BEGIN
  SELECT * INTO t FROM public.cm_handover_tokens WHERE id = p_handover_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CM:HANDOVER_NOT_FOUND:'; END IF;
  PERFORM public.cm_handover_check_open(t);
  IF t.round_no <> p_round THEN RAISE EXCEPTION 'CM:ROUND_CHANGED:'; END IF;
  IF COALESCE(cardinality(p_skus), 0) = 0 AND NOT COALESCE(p_cash, false) THEN RAISE EXCEPTION 'CM:BAD_RECOUNT:'; END IF;
  SELECT * INTO c FROM public.cm_handover_checks WHERE handover_id = p_handover_id AND round = p_round FOR UPDATE;
  IF NOT FOUND OR c.result <> 'open' THEN RAISE EXCEPTION 'CM:ROUND_CLOSED:'; END IF;
  IF c.incoming_counts IS NULL OR (c.kind = 'recount' AND c.outgoing_counts IS NULL) THEN
    RAISE EXCEPTION 'CM:ROUND_INCOMPLETE:';
  END IF;

  UPDATE public.cm_handover_checks SET result = 'mismatch', decided_at = now() WHERE id = c.id;
  INSERT INTO public.cm_handover_checks (handover_id, round, kind, picked_skus, cash_recount, is_test)
  VALUES (t.id, p_round + 1, 'recount', p_skus, COALESCE(p_cash, false), t.is_test);
  UPDATE public.cm_handover_tokens
  SET round_no = p_round + 1, recount_skus = p_skus, recount_cash = COALESCE(p_cash, false),
      expires_at = GREATEST(expires_at, now() + make_interval(mins => ttl_minutes))
  WHERE id = t.id;

  RETURN jsonb_build_object('round', p_round + 1, 'kind', 'recount');
END;
$$;

-- Completes a handover. Checks the agreement itself, from the stored rows:
--   spot round: each picked count equals the outgoing count, cash equals the outgoing cash.
--   recount round: the incoming and outgoing counts agree line by line, and the cash agrees.
-- Then runs cm_handover_cash UNCHANGED for the close and the new shift. The outgoing
-- figures are the base; for a recount, the agreed figures replace them for those lines
-- (the recount entries carry both counts, so cm_handover records the first count too).
CREATE OR REPLACE FUNCTION public.cm_handover_complete(
  p_handover_id UUID,
  p_round INT,
  p_incoming_staff_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  t public.cm_handover_tokens;
  c public.cm_handover_checks;
  v_item JSONB;
  v_pid UUID;
  v_ref INT;
  v_in INT;
  v_out_sen BIGINT;
  v_in_sen BIGINT;
  v_recs JSONB := '[]'::jsonb;
  v_cash NUMERIC;
  v_breakdown JSONB;
  v_result JSONB;
  v_flags UUID[] := '{}';
BEGIN
  SELECT * INTO t FROM public.cm_handover_tokens WHERE id = p_handover_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CM:HANDOVER_NOT_FOUND:'; END IF;
  PERFORM public.cm_handover_check_open(t);
  IF t.round_no <> p_round OR t.incoming_staff_id IS DISTINCT FROM p_incoming_staff_id THEN
    RAISE EXCEPTION 'CM:ROUND_CHANGED:';
  END IF;
  SELECT * INTO c FROM public.cm_handover_checks WHERE handover_id = p_handover_id AND round = p_round FOR UPDATE;
  IF NOT FOUND OR c.result <> 'open' THEN RAISE EXCEPTION 'CM:ROUND_CLOSED:'; END IF;
  IF c.incoming_counts IS NULL OR (c.kind = 'recount' AND c.outgoing_counts IS NULL) THEN
    RAISE EXCEPTION 'CM:ROUND_INCOMPLETE:';
  END IF;

  -- Every picked line counted once, and nothing else.
  IF (SELECT COUNT(*) FROM jsonb_array_elements(c.incoming_counts)) <> cardinality(c.picked_skus)
     OR (SELECT COUNT(DISTINCT e->>'product_id') FROM jsonb_array_elements(c.incoming_counts) e) <> cardinality(c.picked_skus) THEN
    RAISE EXCEPTION 'CM:ROUND_INCOMPLETE:';
  END IF;

  -- Each line of this round: the incoming count must equal the reference.
  --   spot: the outgoing display count (the original count).
  --   recount: the outgoing recount count.
  FOR v_item IN SELECT value FROM jsonb_array_elements(c.incoming_counts) LOOP
    v_pid := (v_item->>'product_id')::uuid;
    IF NOT (v_pid = ANY (c.picked_skus)) THEN RAISE EXCEPTION 'CM:RECOUNT_NOT_FLAGGED:'; END IF;
    v_in := (v_item->>'counted')::int;
    IF c.kind = 'spot' THEN
      SELECT (d->>'counted')::int INTO v_ref FROM jsonb_array_elements(t.outgoing_payload->'display') d
      WHERE (d->>'product_id')::uuid = v_pid;
    ELSE
      SELECT (o->>'counted')::int INTO v_ref FROM jsonb_array_elements(c.outgoing_counts) o
      WHERE (o->>'product_id')::uuid = v_pid;
    END IF;
    IF v_ref IS NULL OR v_ref <> v_in THEN RAISE EXCEPTION 'CM:RECOUNT_MISMATCH:%', v_pid; END IF;
    IF c.kind = 'recount' THEN
      v_recs := v_recs || jsonb_build_array(jsonb_build_object('product_id', v_pid, 'count_a', v_in, 'count_b', v_ref));
      v_flags := array_append(v_flags, v_pid);
    END IF;
  END LOOP;
  IF c.kind = 'recount' AND cardinality(c.picked_skus) <> cardinality(v_flags) THEN
    RAISE EXCEPTION 'CM:ROUND_INCOMPLETE:';
  END IF;

  -- Cash: a spot round always counts the drawer; a recount counts it only when the
  -- mismatch flagged cash. The incoming total must equal the reference total, to the sen.
  IF c.kind = 'recount' AND c.cash_recount THEN
    v_out_sen := COALESCE((c.outgoing_cash->>'total_sen')::bigint, -1);
    v_cash := (c.outgoing_cash->>'total_sen')::numeric / 100;
    v_breakdown := c.outgoing_cash->'breakdown';
  ELSE
    v_out_sen := ROUND(((t.outgoing_payload->>'cash_counted')::numeric) * 100)::bigint;
    v_cash := (t.outgoing_payload->>'cash_counted')::numeric;
    v_breakdown := t.outgoing_payload->'cash_breakdown';
  END IF;
  IF c.kind = 'spot' OR c.cash_recount THEN
    v_in_sen := COALESCE((c.incoming_cash->>'total_sen')::bigint, -1);
    IF v_in_sen < 0 OR v_out_sen < 0 OR v_in_sen <> v_out_sen THEN RAISE EXCEPTION 'CM:CASH_MISMATCH:'; END IF;
  END IF;

  -- A recount round must recount exactly the lines the first mismatch flagged.
  IF c.kind = 'recount' AND NOT (t.recount_skus @> c.picked_skus AND c.picked_skus @> t.recount_skus) THEN
    RAISE EXCEPTION 'CM:RECOUNT_INCOMPLETE:';
  END IF;

  v_result := public.cm_handover_cash(
    t.id,                                       -- the handover is its own idempotency key
    t.shift_id,
    t.outgoing_staff_id,
    p_incoming_staff_id,
    t.outgoing_payload->'display',
    NULL,
    v_cash,
    (t.outgoing_payload->>'card_terminal_total')::numeric,
    v_flags,
    v_recs,
    COALESCE((t.outgoing_payload->>'keep_helper')::boolean, false),
    v_breakdown
  );

  UPDATE public.cm_handover_tokens
  SET used_at = now(), new_shift_id = (v_result->>'new_shift_id')::uuid
  WHERE id = t.id;
  UPDATE public.cm_handover_checks SET result = 'match', decided_at = now() WHERE id = c.id;

  RETURN v_result || jsonb_build_object('handover_id', t.id);
END;
$$;

-- The outgoing PT gives up a pending handover (before it completes).
CREATE OR REPLACE FUNCTION public.cm_handover_cancel(p_handover_id UUID, p_outgoing_staff_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  t public.cm_handover_tokens;
BEGIN
  SELECT * INTO t FROM public.cm_handover_tokens WHERE id = p_handover_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CM:HANDOVER_NOT_FOUND:'; END IF;
  IF t.outgoing_staff_id <> p_outgoing_staff_id THEN RAISE EXCEPTION 'CM:NOT_ON_SHIFT:'; END IF;
  IF t.used_at IS NOT NULL THEN RAISE EXCEPTION 'CM:HANDOVER_USED:'; END IF;
  IF t.cancelled_at IS NULL THEN
    UPDATE public.cm_handover_tokens SET cancelled_at = now() WHERE id = t.id;
  END IF;
  RETURN jsonb_build_object('ok', true);
END;
$$;

-- 5 ─────────────────────────────────────────────────────────────────────────
-- Test reset also deletes test handovers (before the shifts they reference).
-- Everything else is unchanged from 20261209_cm_writeoffs_exchanges.sql.
CREATE OR REPLACE FUNCTION public.cm_test_reset()
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_zones INT;
BEGIN
  DELETE FROM public.cm_flags WHERE is_test;
  DELETE FROM public.cm_writeoffs WHERE is_test;
  DELETE FROM public.cm_exchanges WHERE is_test;   -- cascades cm_exchange_items
  DELETE FROM public.cm_sales WHERE is_test;       -- cascades cm_sale_items, cm_sale_audit
  DELETE FROM public.cm_refills WHERE is_test;
  DELETE FROM public.cm_handover_tokens WHERE is_test;  -- cascades cm_handover_checks
  DELETE FROM public.cm_shifts WHERE is_test;      -- cascades cm_shift_staff, cm_shift_counts, cm_start_checks

  DELETE FROM public.cm_test_stock_zones;
  INSERT INTO public.cm_test_stock_zones (product_id, display_qty, back_qty, par_display, active, updated_at)
  SELECT product_id, display_qty, back_qty, par_display, active, now() FROM public.cm_stock_zones;
  GET DIAGNOSTICS v_zones = ROW_COUNT;

  RETURN jsonb_build_object('ok', true, 'sandbox_zones', v_zones);
END;
$$;

-- Functions: service role only.
REVOKE ALL ON FUNCTION public.cm_block_during_handover() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cm_handover_check_open(public.cm_handover_tokens) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cm_handover_start(TEXT, TEXT, UUID, UUID, JSONB, INT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cm_handover_join(UUID, UUID, UUID[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cm_handover_submit(UUID, INT, TEXT, UUID, JSONB, JSONB) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cm_handover_mismatch(UUID, INT, UUID[], BOOLEAN) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cm_handover_complete(UUID, INT, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cm_handover_cancel(UUID, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cm_test_reset() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cm_handover_start(TEXT, TEXT, UUID, UUID, JSONB, INT) TO service_role;
GRANT EXECUTE ON FUNCTION public.cm_handover_join(UUID, UUID, UUID[]) TO service_role;
GRANT EXECUTE ON FUNCTION public.cm_handover_submit(UUID, INT, TEXT, UUID, JSONB, JSONB) TO service_role;
GRANT EXECUTE ON FUNCTION public.cm_handover_mismatch(UUID, INT, UUID[], BOOLEAN) TO service_role;
GRANT EXECUTE ON FUNCTION public.cm_handover_complete(UUID, INT, UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.cm_handover_cancel(UUID, UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.cm_test_reset() TO service_role;
