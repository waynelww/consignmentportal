-- Xocks Card (CRM) — phase 1: voucher cards, registration, redemption.
--
-- Own module. Tables start crm_. Nothing here touches Gang tables, Gang functions or Gang pages.
-- The Central Market integration is ONE new function, crm_record_cm_sale, which wraps the existing
-- cm_record_sale (20261208_central_market.sql) so the voucher is marked in the SAME transaction as the sale.
--
-- DEPENDS ON: 20261208_central_market.sql (cm_sales, cm_staff, cm_record_sale). Apply that first.
-- NOT APPLIED. Apply with the Supabase connector after review.
--
-- Every table: RLS on, no policies, revoked from anon/authenticated. All access goes through
-- /api/crm/*, /api/cm/xocks-card/* and /api/admin/crm/* with the service role.

-- 0 ─ Settings (public.settings, key/value). Defaults also live in lib/crm/config.ts.
INSERT INTO public.settings (key, value, description, updated_at) VALUES
  ('crm_offer_percent', '10', 'Xocks Card: percent off the whole order', now()),
  ('crm_min_spend',     '25', 'Xocks Card: minimum subtotal in RM', now()),
  ('crm_valid_days',    '90', 'Xocks Card: days a voucher is valid from registration', now())
ON CONFLICT (key) DO NOTHING;

-- 1 ─ Where the card was picked up (picker on the public page). Active rows only are offered.
CREATE TABLE IF NOT EXISTS public.crm_stores (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name       TEXT NOT NULL UNIQUE CHECK (length(btrim(name)) > 0),
  active     BOOLEAN NOT NULL DEFAULT TRUE,
  sort       INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 2 ─ Card holders. One row per person. WhatsApp and email are each unique.
CREATE TABLE IF NOT EXISTS public.crm_members (
  id                       UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  first_name               TEXT NOT NULL CHECK (length(btrim(first_name)) > 0),
  whatsapp                 TEXT NOT NULL UNIQUE CHECK (whatsapp ~ '^\+601[0-9]{8,9}$'),
  email                    TEXT NOT NULL UNIQUE CHECK (email = lower(email) AND length(email) > 3),
  birthday_month           INT NOT NULL CHECK (birthday_month BETWEEN 1 AND 12),
  source_store_id          UUID REFERENCES public.crm_stores(id),
  signup_src               TEXT,
  privacy_notice_version   TEXT NOT NULL,
  privacy_consented_at     TIMESTAMPTZ NOT NULL,
  lucky_draw_opt_in        BOOLEAN NOT NULL DEFAULT FALSE,
  lucky_draw_consented_at  TIMESTAMPTZ,
  created_at               TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 3 ─ Every consent, with the notice version and the time. Granted = false is recorded too.
CREATE TABLE IF NOT EXISTS public.crm_consents (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  member_id       UUID NOT NULL REFERENCES public.crm_members(id) ON DELETE CASCADE,
  kind            TEXT NOT NULL CHECK (kind IN ('privacy', 'lucky_draw')),
  granted         BOOLEAN NOT NULL,
  notice_version  TEXT NOT NULL,
  lang            TEXT CHECK (lang IN ('en', 'ms')),
  recorded_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 4 ─ One voucher per member: the Shopify code and its state, then its redemption (online or CM).
CREATE TABLE IF NOT EXISTS public.crm_vouchers (
  id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  member_id               UUID NOT NULL UNIQUE REFERENCES public.crm_members(id) ON DELETE CASCADE,
  code                    TEXT NOT NULL UNIQUE CHECK (code = upper(code) AND code LIKE 'XCARD-%'),
  shopify_discount_id     TEXT,
  shopify_status          TEXT NOT NULL DEFAULT 'pending' CHECK (shopify_status IN ('pending', 'active', 'failed')),
  percent                 NUMERIC(5,2) NOT NULL CHECK (percent > 0 AND percent <= 100),
  min_spend               NUMERIC(10,2) NOT NULL CHECK (min_spend >= 0),
  valid_from              TIMESTAMPTZ NOT NULL,
  valid_until             TIMESTAMPTZ NOT NULL CHECK (valid_until > valid_from),
  created_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- Redemption (whichever channel is first wins; a voucher is used once)
  redeemed_at             TIMESTAMPTZ,
  redeemed_channel        TEXT CHECK (redeemed_channel IN ('online', 'shopify_other', 'cm')),
  redeemed_order_id       TEXT,
  redeemed_order_number   TEXT,
  redeemed_subtotal       NUMERIC(10,2),
  redeemed_discount       NUMERIC(10,2),
  cm_sale_id              UUID REFERENCES public.cm_sales(id),
  cm_client_id            UUID,
  cm_shift_id             UUID,
  cm_staff_id             UUID REFERENCES public.cm_staff(id),
  cm_subtotal             NUMERIC(10,2),
  cm_discount             NUMERIC(10,2),
  cm_total                NUMERIC(10,2),
  -- After a Central Market sale the Shopify code must be switched off. Retried; flagged on failure.
  deactivate_status       TEXT CHECK (deactivate_status IN ('pending', 'done', 'failed')),
  deactivate_attempts     INT NOT NULL DEFAULT 0,
  deactivate_error        TEXT,
  deactivated_at          TIMESTAMPTZ,
  CONSTRAINT crm_redeemed_needs_channel CHECK (redeemed_at IS NULL OR redeemed_channel IS NOT NULL),
  CONSTRAINT crm_cm_redeemed_has_sale CHECK (redeemed_channel <> 'cm' OR (cm_sale_id IS NOT NULL AND cm_client_id IS NOT NULL))
);
-- An online order can be recorded against a voucher only once.
CREATE UNIQUE INDEX IF NOT EXISTS crm_vouchers_online_order_uq
  ON public.crm_vouchers (redeemed_order_id) WHERE redeemed_channel IN ('online', 'shopify_other');
CREATE INDEX IF NOT EXISTS crm_vouchers_deactivate_idx ON public.crm_vouchers (deactivate_status) WHERE deactivate_status IN ('pending', 'failed');

-- 5 ─ Every visit to /card (QR scans). Logged on the server before the page renders.
CREATE TABLE IF NOT EXISTS public.crm_scans (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  scanned_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  user_agent TEXT,
  src        TEXT
);
CREATE INDEX IF NOT EXISTS crm_scans_time_idx ON public.crm_scans (scanned_at);

-- 6 ─ Things an admin must look at: double redemptions, duplicate identities, and so on.
CREATE TABLE IF NOT EXISTS public.crm_flags (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  kind        TEXT NOT NULL CHECK (kind IN ('double_redemption', 'duplicate_identity', 'redeemed_outside_online')),
  voucher_id  UUID REFERENCES public.crm_vouchers(id) ON DELETE CASCADE,
  member_id   UUID REFERENCES public.crm_members(id) ON DELETE CASCADE,
  detail      TEXT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  resolved_at TIMESTAMPTZ
);

-- RLS: on, no policies. Service role only.
ALTER TABLE public.crm_stores   ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.crm_members  ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.crm_consents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.crm_vouchers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.crm_scans    ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.crm_flags    ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.crm_stores, public.crm_members, public.crm_consents, public.crm_vouchers, public.crm_scans, public.crm_flags
  FROM anon, authenticated;

-- 7 ─ Central Market sale that redeems a Xocks Card. ONE transaction: this function runs inside the
-- caller's transaction, so if anything fails (including cm_record_sale) the voucher is not marked
-- and no sale is written. Checks are repeated here, so a tampered phone cannot skip them.
CREATE OR REPLACE FUNCTION public.crm_record_cm_sale(
  p_voucher_code   TEXT,
  p_client_id      UUID,
  p_shift_id       UUID,
  p_staff_id       UUID,
  p_payment        TEXT,
  p_subtotal       NUMERIC,
  p_discount_label TEXT,
  p_discount_amount NUMERIC,
  p_total          NUMERIC,
  p_cash_received  NUMERIC,
  p_change         NUMERIC,
  p_items          JSONB,
  p_offline        BOOLEAN
)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v           RECORD;
  v_res       JSONB;
  v_expected  NUMERIC;
  v_now       TIMESTAMPTZ := now();
BEGIN
  -- Lock the voucher row first: two tills (or a till and the webhook) cannot both win.
  SELECT * INTO v FROM public.crm_vouchers WHERE code = upper(p_voucher_code) FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CRM:VOUCHER_NOT_FOUND:'; END IF;

  IF v.redeemed_at IS NOT NULL THEN
    -- Same till retry (same client_id) returns the original sale, with no second deduction.
    IF v.cm_client_id IS NOT DISTINCT FROM p_client_id THEN
      RETURN jsonb_build_object('sale_id', v.cm_sale_id, 'sale_no',
        (SELECT sale_no FROM public.cm_sales WHERE id = v.cm_sale_id),
        'total', v.cm_total, 'duplicate', true, 'voucher_code', v.code);
    END IF;
    RAISE EXCEPTION 'CRM:ALREADY_USED:';
  END IF;
  IF v.shopify_status <> 'active' THEN RAISE EXCEPTION 'CRM:NOT_ACTIVE:'; END IF;
  IF v_now >= v.valid_until THEN RAISE EXCEPTION 'CRM:EXPIRED:'; END IF;
  IF p_subtotal < v.min_spend THEN RAISE EXCEPTION 'CRM:BELOW_MIN:'; END IF;

  v_expected := round(p_subtotal * v.percent / 100, 2);
  IF p_discount_amount IS DISTINCT FROM v_expected OR p_total IS DISTINCT FROM (p_subtotal - v_expected) THEN
    RAISE EXCEPTION 'CRM:AMOUNT_MISMATCH:';
  END IF;

  -- The existing sale path: stock off DISPLAY, sale row, items, flags. Raises on any failure.
  v_res := public.cm_record_sale(
    p_client_id, p_shift_id, p_staff_id, p_payment, p_subtotal, p_discount_label,
    p_discount_amount, p_total, p_cash_received, p_change, p_items, p_offline
  );
  IF COALESCE((v_res->>'duplicate')::boolean, false) THEN
    -- A sale already exists under this client_id but was not a voucher sale: refuse, do not mark.
    RAISE EXCEPTION 'CRM:SALE_EXISTS_WITHOUT_VOUCHER:';
  END IF;

  UPDATE public.crm_vouchers SET
    redeemed_at = v_now, redeemed_channel = 'cm',
    cm_sale_id = (v_res->>'sale_id')::uuid, cm_client_id = p_client_id, cm_shift_id = p_shift_id,
    cm_staff_id = p_staff_id, cm_subtotal = p_subtotal, cm_discount = p_discount_amount, cm_total = p_total,
    deactivate_status = 'pending', deactivate_attempts = 0, deactivate_error = NULL, updated_at = v_now
  WHERE id = v.id;

  RETURN v_res || jsonb_build_object('voucher_code', v.code, 'voucher_percent', v.percent);
END;
$$;

REVOKE ALL ON FUNCTION public.crm_record_cm_sale(TEXT, UUID, UUID, UUID, TEXT, NUMERIC, TEXT, NUMERIC, NUMERIC, NUMERIC, NUMERIC, JSONB, BOOLEAN)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_record_cm_sale(TEXT, UUID, UUID, UUID, TEXT, NUMERIC, TEXT, NUMERIC, NUMERIC, NUMERIC, NUMERIC, JSONB, BOOLEAN)
  TO service_role;
