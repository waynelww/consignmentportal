-- Central Market: cash counted by denomination.
--
-- NOT APPLIED. Written for review. Apply after 20261208_central_market.sql (and after
-- 20261209_cm_writeoffs_exchanges.sql), before deploying the code that calls it.
--
-- Changes:
--   1. cm_shifts.cash_breakdown JSONB (nullable): the cash counted by note and coin on the
--      shift that closed, e.g. {"100":1,"50":12,"20":1,"10":5,"5":3,"1":10,"0.5":0,"0.2":0,"0.1":0,"0.05":0}.
--   2. cm_handover_cash(...): a wrapper. It checks the breakdown (exactly the ten keys, whole
--      counts of 0 or more, and the total must equal cash_counted to the sen), then runs
--      cm_handover UNCHANGED, then stores the breakdown on the closed shift. All in one
--      transaction: a refusal anywhere writes nothing.
--
-- cm_handover itself is not changed. Its checks, grants and idempotency are kept.
-- RLS is unchanged. Nothing touches products, location_stock, stock_transfers or Office stock.

ALTER TABLE public.cm_shifts ADD COLUMN IF NOT EXISTS cash_breakdown JSONB;

CREATE OR REPLACE FUNCTION public.cm_handover_cash(
  p_client_id UUID,
  p_shift_id UUID,
  p_outgoing_staff_id UUID,
  p_incoming_staff_id UUID,
  p_display JSONB,
  p_back JSONB,
  p_cash_counted NUMERIC,
  p_card_terminal NUMERIC,
  p_flags UUID[],
  p_recounts JSONB,
  p_keep_helper BOOLEAN,
  p_cash_breakdown JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_sen BIGINT := 0;
  v_result JSONB;
  v_closed UUID;
  v_business_day DATE;
  v_breakdown JSONB;
BEGIN
  -- 1. The breakdown: an object with exactly the ten keys, each a whole count of 0 or more.
  IF p_cash_breakdown IS NULL OR jsonb_typeof(p_cash_breakdown) <> 'object' THEN
    RAISE EXCEPTION 'CM:CASH_BREAKDOWN_INVALID:';
  END IF;
  IF (SELECT COUNT(*) FROM jsonb_object_keys(p_cash_breakdown)) <> 10
     OR EXISTS (
       SELECT 1 FROM jsonb_object_keys(p_cash_breakdown) k
       WHERE k NOT IN ('100', '50', '20', '10', '5', '1', '0.5', '0.2', '0.1', '0.05')
     ) THEN
    RAISE EXCEPTION 'CM:CASH_BREAKDOWN_INVALID:';
  END IF;
  IF EXISTS (
    SELECT 1 FROM jsonb_each(p_cash_breakdown) e
    WHERE jsonb_typeof(e.value) <> 'number' OR (e.value #>> '{}') !~ '^[0-9]+$'
  ) THEN
    RAISE EXCEPTION 'CM:CASH_BREAKDOWN_INVALID:';
  END IF;

  -- 2. The breakdown adds up to the cash counted, to the sen (sen = integer, no rounding).
  SELECT COALESCE(SUM(d.sen * (p_cash_breakdown ->> d.key)::BIGINT), 0) INTO v_sen
  FROM (VALUES
    ('100', 10000), ('50', 5000), ('20', 2000), ('10', 1000), ('5', 500), ('1', 100),
    ('0.5', 50), ('0.2', 20), ('0.1', 10), ('0.05', 5)
  ) AS d(key, sen);
  IF p_cash_counted IS NULL OR ROUND(p_cash_counted * 100) <> v_sen THEN
    RAISE EXCEPTION 'CM:CASH_MISMATCH:';
  END IF;

  -- Stored in one fixed shape, zeros included.
  v_breakdown := jsonb_build_object(
    '100', (p_cash_breakdown ->> '100')::INT,
    '50', (p_cash_breakdown ->> '50')::INT,
    '20', (p_cash_breakdown ->> '20')::INT,
    '10', (p_cash_breakdown ->> '10')::INT,
    '5', (p_cash_breakdown ->> '5')::INT,
    '1', (p_cash_breakdown ->> '1')::INT,
    '0.5', (p_cash_breakdown ->> '0.5')::INT,
    '0.2', (p_cash_breakdown ->> '0.2')::INT,
    '0.1', (p_cash_breakdown ->> '0.1')::INT,
    '0.05', (p_cash_breakdown ->> '0.05')::INT
  );

  -- 3. The existing handover, unchanged (its own checks, locks and idempotency apply).
  v_result := public.cm_handover(
    p_client_id, p_shift_id, p_outgoing_staff_id, p_incoming_staff_id,
    p_display, p_back, p_cash_counted, p_card_terminal, p_flags, p_recounts, p_keep_helper
  );

  -- 4. Store the breakdown on the shift that closed. On an idempotent replay it is already set.
  v_closed := (v_result ->> 'shift_id')::UUID;
  SELECT business_day INTO v_business_day FROM public.cm_shifts WHERE id = v_closed;
  UPDATE public.cm_shifts
  SET cash_breakdown = v_breakdown
  WHERE id = v_closed AND cash_breakdown IS NULL;

  RETURN v_result || jsonb_build_object('cash_breakdown', v_breakdown, 'business_day', v_business_day);
END;
$$;

REVOKE ALL ON FUNCTION public.cm_handover_cash(UUID, UUID, UUID, UUID, JSONB, JSONB, NUMERIC, NUMERIC, UUID[], JSONB, BOOLEAN, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cm_handover_cash(UUID, UUID, UUID, UUID, JSONB, JSONB, NUMERIC, NUMERIC, UUID[], JSONB, BOOLEAN, JSONB) TO service_role;
