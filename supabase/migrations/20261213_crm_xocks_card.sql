-- Xocks Card (CRM) — phase 1 (+ expiry, monthly lucky draw, store seed, anonymise).
--
-- Own module. Tables start crm_. Nothing here touches Gang tables/functions/pages, and NOTHING here
-- touches products, location_stock, stock_transfers or any Office (HQ) stock. Gift socks for the
-- lucky draw are recorded in crm_draw_winners only.
--
-- DEPENDS ON: 20261208_central_market.sql, which is ALREADY APPLIED on XCMS (in 3 parts). This file
-- calls public.cm_record_sale with its 12-argument signature (live). Nothing else from CM is needed.
-- Also reads public.stores (status, store_name, is_test), which already exists.
--
-- NOT APPLIED. Apply with the Supabase connector only after review.
--
-- Every table: RLS on, no policies, revoked from anon/authenticated. All access goes through
-- /api/crm/*, /api/cm/xocks-card/*, /api/admin/crm/* and /api/cron/crm-expire with the service role.

-- 0 ─ Settings (public.settings, key/value). Code defaults also live in lib/crm/config.ts.
INSERT INTO public.settings (key, value, description, updated_at) VALUES
  ('crm_offer_percent',  '10', 'Xocks Card: percent off the whole order (new vouchers only)', now()),
  ('crm_min_spend',      '25', 'Xocks Card: minimum subtotal in RM (new vouchers only)', now()),
  ('crm_valid_days',     '90', 'Xocks Card: days a voucher is valid from registration (new vouchers only)', now()),
  ('crm_draw_winners',   '3',  'Xocks Card lucky draw: winners per month', now()),
  ('crm_draw_pairs',     '3',  'Xocks Card lucky draw: pairs of plain socks per winner', now())
ON CONFLICT (key) DO NOTHING;

-- 1 ─ Places a customer can say they got the card. Seeded once; later XCMS store edits do NOT change it.
CREATE TABLE IF NOT EXISTS public.crm_stores (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name       TEXT NOT NULL UNIQUE CHECK (length(btrim(name)) > 0),
  type       TEXT NOT NULL DEFAULT 'consignment' CHECK (type IN ('official', 'consignment', 'pop_up', 'gym')),
  active     BOOLEAN NOT NULL DEFAULT TRUE,
  sort       INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Seed: the two named places, then every ACTIVE, non-test consignment store copied by name.
INSERT INTO public.crm_stores (name, type, active, sort) VALUES
  ('Central Market', 'official', TRUE, 0),
  ('Anytime Fitness', 'gym', TRUE, 1)
ON CONFLICT (name) DO NOTHING;

INSERT INTO public.crm_stores (name, type, active, sort)
SELECT btrim(s.store_name), 'consignment', TRUE, 10
FROM public.stores s
WHERE s.status = 'active'
  AND COALESCE(s.is_test, FALSE) = FALSE
  AND s.store_name IS NOT NULL
  AND btrim(s.store_name) <> ''
ON CONFLICT (name) DO NOTHING;

-- 2 ─ Card holders. One row per person. WhatsApp and email are unique while set.
-- Anonymised rows have whatsapp, email and birthday_month set to NULL (their personal data is gone).
CREATE TABLE IF NOT EXISTS public.crm_members (
  id                       UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  first_name               TEXT NOT NULL CHECK (length(btrim(first_name)) > 0),
  whatsapp                 TEXT UNIQUE CHECK (whatsapp IS NULL OR whatsapp ~ '^\+601[0-9]{8,9}$'),
  email                    TEXT UNIQUE CHECK (email IS NULL OR (email = lower(email) AND length(email) > 3)),
  birthday_month           INT CHECK (birthday_month IS NULL OR birthday_month BETWEEN 1 AND 12),
  source_store_id          UUID REFERENCES public.crm_stores(id),
  signup_src               TEXT,
  privacy_notice_version   TEXT NOT NULL,
  privacy_consented_at     TIMESTAMPTZ NOT NULL,
  lucky_draw_opt_in        BOOLEAN NOT NULL DEFAULT FALSE,
  lucky_draw_consented_at  TIMESTAMPTZ,
  created_at               TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at               TIMESTAMPTZ NOT NULL DEFAULT now(),
  anonymised_at            TIMESTAMPTZ,
  anonymised_by            UUID,
  CONSTRAINT crm_anonymised_has_no_contact CHECK (
    anonymised_at IS NULL OR (whatsapp IS NULL AND email IS NULL AND birthday_month IS NULL AND lucky_draw_opt_in = FALSE)
  )
);
CREATE INDEX IF NOT EXISTS crm_members_created_idx ON public.crm_members (created_at);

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

-- 4 ─ One voucher per member: the Shopify code and its state, then its redemption (online or CM), then expiry.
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
  -- Daily expiry job (/api/cron/crm-expire) stamps this once valid_until has passed and it was never used.
  expired_at              TIMESTAMPTZ,
  CONSTRAINT crm_redeemed_needs_channel CHECK (redeemed_at IS NULL OR redeemed_channel IS NOT NULL),
  CONSTRAINT crm_cm_redeemed_has_sale CHECK (redeemed_channel <> 'cm' OR (cm_sale_id IS NOT NULL AND cm_client_id IS NOT NULL)),
  CONSTRAINT crm_not_expired_and_used CHECK (expired_at IS NULL OR redeemed_at IS NULL)
);
-- An online order can be recorded against a voucher only once.
CREATE UNIQUE INDEX IF NOT EXISTS crm_vouchers_online_order_uq
  ON public.crm_vouchers (redeemed_order_id) WHERE redeemed_channel IN ('online', 'shopify_other');
CREATE INDEX IF NOT EXISTS crm_vouchers_deactivate_idx ON public.crm_vouchers (deactivate_status) WHERE deactivate_status IN ('pending', 'failed');
CREATE INDEX IF NOT EXISTS crm_vouchers_expiry_idx ON public.crm_vouchers (valid_until) WHERE redeemed_at IS NULL AND expired_at IS NULL;

-- 5 ─ Every visit to /card (QR scans). Logged on the server before the page renders.
CREATE TABLE IF NOT EXISTS public.crm_scans (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  scanned_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  user_agent TEXT,
  src        TEXT
);
CREATE INDEX IF NOT EXISTS crm_scans_time_idx ON public.crm_scans (scanned_at);

-- 6 ─ Things an admin must look at: double redemptions, duplicate identities, outside-online use.
CREATE TABLE IF NOT EXISTS public.crm_flags (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  kind        TEXT NOT NULL CHECK (kind IN ('double_redemption', 'duplicate_identity', 'redeemed_outside_online')),
  voucher_id  UUID REFERENCES public.crm_vouchers(id) ON DELETE CASCADE,
  member_id   UUID REFERENCES public.crm_members(id) ON DELETE CASCADE,
  detail      TEXT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  resolved_at TIMESTAMPTZ
);

-- 7 ─ Admin audit log: who changed what, when (edits, anonymise, settings, draws, store edits).
CREATE TABLE IF NOT EXISTS public.crm_admin_log (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id    UUID,
  action      TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id   TEXT,
  detail      TEXT NOT NULL DEFAULT '',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 8 ─ Monthly lucky draw. One ACTIVE draw per calendar month (MYT). A redraw supersedes the old one
-- (kept, with its winners) and needs a reason. Pairs per winner are copied from settings at draw time.
CREATE TABLE IF NOT EXISTS public.crm_draws (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  draw_month        TEXT NOT NULL CHECK (draw_month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  attempt           INT NOT NULL CHECK (attempt >= 1),
  entrant_count     INT NOT NULL CHECK (entrant_count >= 0),
  winners_requested INT NOT NULL CHECK (winners_requested >= 0),
  pairs_per_winner  INT NOT NULL CHECK (pairs_per_winner >= 0),
  reason            TEXT,
  ran_by            UUID,
  ran_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  superseded_at     TIMESTAMPTZ,
  CONSTRAINT crm_redraw_needs_reason CHECK (attempt = 1 OR length(btrim(coalesce(reason, ''))) > 0)
);
CREATE UNIQUE INDEX IF NOT EXISTS crm_draws_one_active_per_month ON public.crm_draws (draw_month) WHERE superseded_at IS NULL;

CREATE TABLE IF NOT EXISTS public.crm_draw_winners (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  draw_id          UUID NOT NULL REFERENCES public.crm_draws(id) ON DELETE RESTRICT,
  member_id        UUID NOT NULL REFERENCES public.crm_members(id) ON DELETE RESTRICT,
  position         INT NOT NULL CHECK (position >= 1),
  contacted_at     TIMESTAMPTZ,
  contacted_note   TEXT,
  contacted_by     UUID,
  gift_handed_at   TIMESTAMPTZ,
  gift_note        TEXT,
  gift_by          UUID,
  UNIQUE (draw_id, member_id),
  UNIQUE (draw_id, position)
);
-- Gift socks are recorded HERE ONLY. No products, location_stock or stock_transfers rows are written.

-- RLS: on, no policies. Service role only.
ALTER TABLE public.crm_stores      ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.crm_members     ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.crm_consents    ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.crm_vouchers    ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.crm_scans       ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.crm_flags       ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.crm_admin_log   ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.crm_draws       ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.crm_draw_winners ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.crm_stores, public.crm_members, public.crm_consents, public.crm_vouchers, public.crm_scans,
  public.crm_flags, public.crm_admin_log, public.crm_draws, public.crm_draw_winners FROM anon, authenticated;

-- 9 ─ Monthly draw, committed in ONE transaction. Eligibility is re-checked here, so a stale client list
-- cannot add an ineligible winner. The advisory lock serialises two runs for the same month.
CREATE OR REPLACE FUNCTION public.crm_commit_draw(
  p_month             TEXT,
  p_winners           UUID[],
  p_entrant_count     INT,
  p_winners_requested INT,
  p_pairs             INT,
  p_actor             UUID,
  p_reason            TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_active  RECORD;
  v_attempt INT := 1;
  v_id      UUID;
  v_member  RECORD;
  i         INT;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('crm_draw:' || p_month));

  SELECT * INTO v_active FROM public.crm_draws WHERE draw_month = p_month AND superseded_at IS NULL FOR UPDATE;
  IF FOUND THEN
    IF length(btrim(coalesce(p_reason, ''))) = 0 THEN RAISE EXCEPTION 'CRM:DRAW_EXISTS:'; END IF;
    v_attempt := v_active.attempt + 1;
    UPDATE public.crm_draws SET superseded_at = now() WHERE id = v_active.id;
  END IF;

  -- Eligibility, re-checked: not anonymised, opted in, joined in this MYT month, never a winner before.
  FOR i IN 1..COALESCE(array_length(p_winners, 1), 0) LOOP
    SELECT * INTO v_member FROM public.crm_members WHERE id = p_winners[i];
    IF NOT FOUND OR v_member.anonymised_at IS NOT NULL OR NOT v_member.lucky_draw_opt_in
       OR to_char(v_member.created_at AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYYY-MM') <> p_month
       OR EXISTS (SELECT 1 FROM public.crm_draw_winners w WHERE w.member_id = p_winners[i]) THEN
      RAISE EXCEPTION 'CRM:NOT_ELIGIBLE:';
    END IF;
  END LOOP;

  INSERT INTO public.crm_draws (draw_month, attempt, entrant_count, winners_requested, pairs_per_winner, reason, ran_by)
  VALUES (p_month, v_attempt, p_entrant_count, p_winners_requested, p_pairs,
          CASE WHEN v_attempt = 1 THEN NULL ELSE btrim(p_reason) END, p_actor)
  RETURNING id INTO v_id;

  FOR i IN 1..COALESCE(array_length(p_winners, 1), 0) LOOP
    INSERT INTO public.crm_draw_winners (draw_id, member_id, position) VALUES (v_id, p_winners[i], i);
  END LOOP;

  RETURN jsonb_build_object('draw_id', v_id, 'attempt', v_attempt);
END;
$$;

-- 10 ─ Central Market sale that redeems a Xocks Card. ONE transaction: this runs inside the caller's
-- transaction, so if anything fails (including cm_record_sale) the voucher is not marked and no sale
-- is written. The checks are repeated here, so a tampered phone cannot skip them.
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
  -- Lock the voucher first: two tills (or a till and the webhook) cannot both win.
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
  IF v.expired_at IS NOT NULL OR v_now >= v.valid_until THEN RAISE EXCEPTION 'CRM:EXPIRED:'; END IF;
  IF p_subtotal < v.min_spend THEN RAISE EXCEPTION 'CRM:BELOW_MIN:'; END IF;

  v_expected := round(p_subtotal * v.percent / 100, 2);
  IF p_discount_amount IS DISTINCT FROM v_expected OR p_total IS DISTINCT FROM (p_subtotal - v_expected) THEN
    RAISE EXCEPTION 'CRM:AMOUNT_MISMATCH:';
  END IF;

  -- The existing sale path (live cm_record_sale, 12 arguments): stock off DISPLAY, sale row, items, flags.
  v_res := public.cm_record_sale(
    p_client_id, p_shift_id, p_staff_id, p_payment, p_subtotal, p_discount_label,
    p_discount_amount, p_total, p_cash_received, p_change, p_items, p_offline
  );
  IF COALESCE((v_res->>'duplicate')::boolean, false) THEN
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

REVOKE ALL ON FUNCTION public.crm_commit_draw(TEXT, UUID[], INT, INT, INT, UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_commit_draw(TEXT, UUID[], INT, INT, INT, UUID, TEXT) TO service_role;
REVOKE ALL ON FUNCTION public.crm_record_cm_sale(TEXT, UUID, UUID, UUID, TEXT, NUMERIC, TEXT, NUMERIC, NUMERIC, NUMERIC, NUMERIC, JSONB, BOOLEAN)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_record_cm_sale(TEXT, UUID, UUID, UUID, TEXT, NUMERIC, TEXT, NUMERIC, NUMERIC, NUMERIC, NUMERIC, JSONB, BOOLEAN)
  TO service_role;
