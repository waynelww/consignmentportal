-- Event POS sign-in log — for "Joined" / "Hours on" on the admin event page.
--
-- NOT APPLIED YET. Apply with the Supabase connector only after the operator
-- has reviewed this SQL and given the OK (AGENTS.md / handbook rule 1).
--
-- What this adds:
--   1. pos_event_signins — one row per part-timer, event and Malaysia day:
--      first_at = first successful till sign-in that day, last_at = latest.
--   2. pos_record_signin() — the only writer. It keeps first_at on conflict
--      and moves last_at forward. Service role only.
--
-- Service role only: RLS on, no policies, and anon / authenticated get no
-- access. The till and the admin API reach the table with the service key.

CREATE TABLE IF NOT EXISTS public.pos_event_signins (
  event_id  UUID        NOT NULL REFERENCES public.events(id) ON DELETE CASCADE,
  staff_id  UUID        NOT NULL REFERENCES public.pos_staff(id) ON DELETE CASCADE,
  day       DATE        NOT NULL,
  first_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (event_id, staff_id, day),
  CHECK (last_at >= first_at)
);

ALTER TABLE public.pos_event_signins ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.pos_event_signins FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.pos_event_signins TO service_role;

CREATE OR REPLACE FUNCTION public.pos_record_signin(p_event_id UUID, p_staff_id UUID, p_day DATE)
RETURNS VOID
LANGUAGE sql
AS $$
  INSERT INTO public.pos_event_signins (event_id, staff_id, day, first_at, last_at)
  VALUES (p_event_id, p_staff_id, p_day, now(), now())
  ON CONFLICT (event_id, staff_id, day)
  DO UPDATE SET last_at = GREATEST(public.pos_event_signins.last_at, EXCLUDED.last_at);
$$;

REVOKE ALL ON FUNCTION public.pos_record_signin(UUID, UUID, DATE) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pos_record_signin(UUID, UUID, DATE) TO service_role;
