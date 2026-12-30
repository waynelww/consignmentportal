-- Lock down the CM helper functions: pinned search_path, service role only.
-- ALREADY APPLIED on live (30 Dec 2026). Kept here so the repo matches live; do not re-run.

ALTER FUNCTION public.cm_is_eligible(TEXT, TEXT) SET search_path = public;
REVOKE ALL ON FUNCTION public.cm_is_eligible(TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cm_is_eligible(TEXT, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.cm_pay_weeks_guard() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cm_pay_weeks_guard() TO service_role;

REVOKE ALL ON FUNCTION public.cm_pay_lines_guard() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cm_pay_lines_guard() TO service_role;

REVOKE ALL ON FUNCTION public.cm_pay_events_guard() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cm_pay_events_guard() TO service_role;
