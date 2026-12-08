-- Event Layout Builder — "Mark as final" by hand (replaces the automatic
-- Draft → Final one day before the event start).
--
--   1. event_layouts.final_at / final_by — when and by whom the layout was
--      marked final. NULL = Draft. Existing rows start as Draft (no backfill):
--      nobody has marked any layout final yet.
--   2. event_layout_save() — same signature and same base-version check. It now
--      decides "after final" itself from final_at, under the row lock, so a save
--      that races a "Mark as final" cannot slip in without a reason. When the
--      layout is final it needs a reason of at least 3 characters
--      ('layout_reason_required'). p_after_final is kept for the signature and
--      ignored.
--   3. event_layout_set_final() — mark or unmark final in one transaction: row
--      lock, base-version check ('layout_conflict'), then sets/clears
--      final_at/final_by and writes one history line in event_layout_changes
--      against the current version. Unmark needs a reason (3+ characters).
--
-- Touches only event_layouts, event_layout_changes and the two functions. No
-- layout content, stock output, event stock or Office (HQ) stock is read or
-- written. Old versions and change lines are not changed.
--
-- NOT APPLIED. Apply with the Supabase connector (apply_migration) or paste
-- into the SQL editor after operator OK, BEFORE deploying the code that uses
-- it (the layout pages select final_at and call event_layout_set_final).

-- 1 ─────────────────────────────────────────────────────────────────────────
ALTER TABLE public.event_layouts
  ADD COLUMN IF NOT EXISTS final_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS final_by UUID REFERENCES public.profiles(id);

-- 2 ─────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.event_layout_save(
  p_event_id    UUID,
  p_base_version INTEGER,
  p_content     JSONB,
  p_user        UUID,
  p_after_final BOOLEAN,
  p_reason      TEXT,
  p_lines       TEXT[]
) RETURNS INTEGER
LANGUAGE plpgsql
AS $$
DECLARE
  v_cur INTEGER;
  v_final_at TIMESTAMPTZ;
  v_after BOOLEAN;
  v_reason TEXT := NULLIF(btrim(COALESCE(p_reason, '')), '');
  v_new INTEGER;
  v_line TEXT;
BEGIN
  SELECT l.version, l.final_at INTO v_cur, v_final_at
  FROM public.event_layouts l WHERE l.event_id = p_event_id FOR UPDATE;
  IF NOT FOUND THEN
    v_cur := 0;
    v_final_at := NULL;
  END IF;
  IF v_cur <> p_base_version THEN
    RAISE EXCEPTION 'layout_conflict: stored version is %, base was %', v_cur, p_base_version;
  END IF;

  v_after := v_final_at IS NOT NULL;
  IF v_after AND (v_reason IS NULL OR length(v_reason) < 3) THEN
    RAISE EXCEPTION 'layout_reason_required: the layout is final';
  END IF;

  v_new := v_cur + 1;

  INSERT INTO public.event_layouts (event_id, content, version, updated_by, updated_at)
  VALUES (p_event_id, p_content, v_new, p_user, now())
  ON CONFLICT (event_id) DO UPDATE
    SET content = EXCLUDED.content,
        version = EXCLUDED.version,
        updated_by = EXCLUDED.updated_by,
        updated_at = EXCLUDED.updated_at;

  INSERT INTO public.event_layout_versions (event_id, version_no, content, change_count, after_final, reason, created_by)
  VALUES (p_event_id, v_new, p_content, COALESCE(array_length(p_lines, 1), 0), v_after, v_reason, p_user);

  IF p_lines IS NOT NULL THEN
    FOREACH v_line IN ARRAY p_lines LOOP
      INSERT INTO public.event_layout_changes (event_id, version_no, description, after_final, reason, changed_by)
      VALUES (p_event_id, v_new, v_line, v_after, v_reason, p_user);
    END LOOP;
  END IF;

  RETURN v_new;
END;
$$;

-- 3 ─────────────────────────────────────────────────────────────────────────
-- p_final = true marks the current version final; false unmarks it (reason
-- required). Raises layout_not_saved (no saved version yet), layout_conflict
-- (someone saved since the page was opened), layout_already_final,
-- layout_not_final, layout_reason_required. Returns the new final_at (NULL
-- after an unmark).
CREATE OR REPLACE FUNCTION public.event_layout_set_final(
  p_event_id     UUID,
  p_base_version INTEGER,
  p_final        BOOLEAN,
  p_user         UUID,
  p_reason       TEXT
) RETURNS TIMESTAMPTZ
LANGUAGE plpgsql
AS $$
DECLARE
  v_cur INTEGER;
  v_final_at TIMESTAMPTZ;
  v_now TIMESTAMPTZ := now();
  v_reason TEXT := NULLIF(btrim(COALESCE(p_reason, '')), '');
BEGIN
  SELECT l.version, l.final_at INTO v_cur, v_final_at
  FROM public.event_layouts l WHERE l.event_id = p_event_id FOR UPDATE;
  IF NOT FOUND OR v_cur < 1 THEN
    RAISE EXCEPTION 'layout_not_saved: save the layout first';
  END IF;
  IF v_cur <> p_base_version THEN
    RAISE EXCEPTION 'layout_conflict: stored version is %, base was %', v_cur, p_base_version;
  END IF;

  IF p_final THEN
    IF v_final_at IS NOT NULL THEN
      RAISE EXCEPTION 'layout_already_final';
    END IF;
    UPDATE public.event_layouts SET final_at = v_now, final_by = p_user WHERE event_id = p_event_id;
    INSERT INTO public.event_layout_changes (event_id, version_no, description, after_final, reason, changed_by, changed_at)
    VALUES (p_event_id, v_cur, 'Marked as final (version ' || v_cur || ')', false, v_reason, p_user, v_now);
    RETURN v_now;
  END IF;

  IF v_final_at IS NULL THEN
    RAISE EXCEPTION 'layout_not_final';
  END IF;
  IF v_reason IS NULL OR length(v_reason) < 3 THEN
    RAISE EXCEPTION 'layout_reason_required: unmarking final needs a reason';
  END IF;
  UPDATE public.event_layouts SET final_at = NULL, final_by = NULL WHERE event_id = p_event_id;
  INSERT INTO public.event_layout_changes (event_id, version_no, description, after_final, reason, changed_by, changed_at)
  VALUES (
    p_event_id, v_cur,
    'Unmarked final (was final since ' || to_char(v_final_at AT TIME ZONE 'Asia/Kuala_Lumpur', 'DD Mon YYYY HH24:MI') || ' MYT)',
    false, v_reason, p_user, v_now
  );
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.event_layout_save(UUID, INTEGER, JSONB, UUID, BOOLEAN, TEXT, TEXT[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.event_layout_save(UUID, INTEGER, JSONB, UUID, BOOLEAN, TEXT, TEXT[]) TO service_role;
REVOKE ALL ON FUNCTION public.event_layout_set_final(UUID, INTEGER, BOOLEAN, UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.event_layout_set_final(UUID, INTEGER, BOOLEAN, UUID, TEXT) TO service_role;
