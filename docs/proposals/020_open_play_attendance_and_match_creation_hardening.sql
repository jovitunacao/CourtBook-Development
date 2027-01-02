-- ==============================================================================
-- LockaCourt — PROPOSED Migration 020 (REVIEW ONLY — DO NOT APPLY YET)
-- Location: docs/proposals/ (intentionally outside supabase/migrations/)
-- Hardens:
--   1. public.update_open_play_attendance_status(UUID, UUID, TEXT)
--   2. public.create_open_play_match(UUID, UUID, UUID[], UUID[], TEXT)
-- Retains unchanged:
--   - Function signatures, return shapes, SECURITY DEFINER, search_path, grants
--   - Authorization checks, tenant isolation, queue management, audit events
--   - Unique partial indexes uq_open_play_active_match_court & uq_op_player_one_active_match
-- Note:
--   - Migration 018 is reserved for the pending audit fix; 019 is Rebook.
--   - Does NOT touch HitPay, payments, ledger, or booking reservations.
-- ==============================================================================

-- Retain existing unique partial indexes unchanged (idempotent no-op guard).
CREATE UNIQUE INDEX IF NOT EXISTS uq_open_play_active_match_court
    ON public.open_play_matches (session_id, court_id)
    WHERE status IN ('scheduled', 'in_progress');

CREATE UNIQUE INDEX IF NOT EXISTS uq_op_player_one_active_match
    ON public.open_play_match_participants (session_id, user_id)
    WHERE is_active = TRUE;

-- ==============================================================================
-- 1. Hardened attendance status update RPC
-- Lock order: open_play_sessions (FOR UPDATE)
--          -> open_play_attendance (FOR UPDATE)
--          -> plain SELECT EXISTS on open_play_match_participants (no row lock)
-- ==============================================================================
CREATE OR REPLACE FUNCTION public.update_open_play_attendance_status(
    p_session_id UUID,
    p_user_id UUID,
    p_new_status TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_session public.open_play_sessions%ROWTYPE;
    v_att public.open_play_attendance%ROWTYPE;
BEGIN
    -- Lock session first to match create_open_play_match and serialize per session.
    SELECT *
    INTO v_session
    FROM public.open_play_sessions
    WHERE id = p_session_id
    FOR UPDATE;

    IF NOT FOUND OR v_uid IS NULL OR NOT public.is_facility_staff(v_session.facility_id) THEN
        RAISE EXCEPTION 'Unauthorized or participant not found.';
    END IF;

    -- Explicitly validate permitted canonical attendance statuses.
    IF p_new_status IS NULL OR p_new_status NOT IN (
        'registered', 'checked_in', 'waiting', 'playing',
        'resting', 'withdrawn', 'no_show', 'completed'
    ) THEN
        RAISE EXCEPTION 'Invalid attendance status "%". Permitted statuses are: registered, checked_in, waiting, playing, resting, withdrawn, no_show, completed.',
            COALESCE(p_new_status, '<null>');
    END IF;

    -- Lock participant row scoped to both session and facility.
    SELECT *
    INTO v_att
    FROM public.open_play_attendance
    WHERE session_id = v_session.id
      AND user_id = p_user_id
      AND facility_id = v_session.facility_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Unauthorized or participant not found.';
    END IF;

    -- Only the authorized match lifecycle may transition attendance to 'playing'.
    IF p_new_status = 'playing' THEN
        RAISE EXCEPTION 'Attendance status cannot be changed to playing directly. Start a match to assign players to a court.';
    END IF;

    -- Block any status change that conflicts with an active match assignment
    -- (regardless of whether attendance_status drifted away from 'playing').
    IF EXISTS (
        SELECT 1
        FROM public.open_play_match_participants mp
        WHERE mp.session_id = v_session.id
          AND mp.user_id = p_user_id
          AND mp.is_active = TRUE
    ) THEN
        RAISE EXCEPTION 'Complete or cancel the player''s active match before changing attendance status.';
    END IF;

    UPDATE public.open_play_attendance
    SET attendance_status = p_new_status,
        checked_in_at = CASE
            WHEN p_new_status IN ('checked_in', 'waiting') THEN COALESCE(checked_in_at, now())
            ELSE checked_in_at
        END,
        updated_at = now()
    WHERE id = v_att.id;

    RETURN jsonb_build_object('success', true, 'attendance_status', p_new_status);
END;
$$;

REVOKE ALL ON FUNCTION public.update_open_play_attendance_status(UUID, UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_open_play_attendance_status(UUID, UUID, TEXT) TO authenticated;

-- ==============================================================================
-- 2. Hardened atomic doubles match creation RPC
-- Lock order: open_play_sessions (FOR UPDATE)
--          -> open_play_attendance (ORDER BY user_id ASC, FOR UPDATE)
--          -> INSERT open_play_matches
--          -> INSERT open_play_match_participants
--          -> UPDATE open_play_attendance
--          -> INSERT open_play_match_audit_events
-- ==============================================================================
CREATE OR REPLACE FUNCTION public.create_open_play_match(
    p_session_id UUID,
    p_court_id UUID,
    p_team_a_user_ids UUID[],
    p_team_b_user_ids UUID[],
    p_rotation_mode TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_session public.open_play_sessions%ROWTYPE;
    v_all_users UUID[];
    v_next_round INT;
    v_next_match INT;
    v_match public.open_play_matches%ROWTYPE;
    v_u UUID;
    v_att public.open_play_attendance%ROWTYPE;
BEGIN
    SELECT *
    INTO v_session
    FROM public.open_play_sessions
    WHERE id = p_session_id
    FOR UPDATE;

    IF NOT FOUND OR v_uid IS NULL OR NOT public.is_facility_staff(v_session.facility_id) THEN
        RAISE EXCEPTION 'Unauthorized or Open Play session not found.';
    END IF;

    IF v_session.status NOT IN ('published', 'in_progress') THEN
        RAISE EXCEPTION 'Matches can only be started on published or in-progress sessions.';
    END IF;

    IF array_ndims(p_team_a_user_ids) IS DISTINCT FROM 1
       OR array_ndims(p_team_b_user_ids) IS DISTINCT FROM 1
       OR array_length(p_team_a_user_ids, 1) IS DISTINCT FROM 2
       OR array_length(p_team_b_user_ids, 1) IS DISTINCT FROM 2 THEN
        RAISE EXCEPTION 'Doubles matches require exactly 2 players per team.';
    END IF;

    v_all_users := p_team_a_user_ids || p_team_b_user_ids;
    IF EXISTS (SELECT 1 FROM unnest(v_all_users) AS u WHERE u IS NULL) THEN
        RAISE EXCEPTION 'All 4 match participants must be valid players.';
    END IF;

    IF (SELECT COUNT(DISTINCT u) FROM unnest(v_all_users) AS u) != 4 THEN
        RAISE EXCEPTION 'All 4 match participants must be distinct players.';
    END IF;

    IF p_court_id IS NULL OR NOT EXISTS (
        SELECT 1
        FROM public.open_play_session_courts
        WHERE session_id = p_session_id
          AND court_id = p_court_id
    ) THEN
        RAISE EXCEPTION 'Selected court is not assigned to this Open Play session.';
    END IF;

    -- Explicit court occupancy pre-check for clear stale-suggestion errors.
    IF EXISTS (
        SELECT 1
        FROM public.open_play_matches
        WHERE session_id = p_session_id
          AND court_id = p_court_id
          AND status IN ('scheduled', 'in_progress')
    ) THEN
        RAISE EXCEPTION 'This court already has an active match. Refresh the live board and select an available court.';
    END IF;

    -- Validate & lock every player's attendance row deterministically (UUID ascending).
    FOR v_u IN SELECT u FROM unnest(v_all_users) AS u ORDER BY u ASC LOOP
        SELECT *
        INTO v_att
        FROM public.open_play_attendance
        WHERE session_id = p_session_id
          AND user_id = v_u
          AND facility_id = v_session.facility_id
        FOR UPDATE;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'One or more selected players are not registered in this Open Play session. Refresh the live board and try again.';
        END IF;

        IF v_att.attendance_status = 'resting' THEN
            RAISE EXCEPTION 'One or more selected players are currently resting. Return them to waiting before starting a match.';
        END IF;

        IF v_att.attendance_status = 'playing' THEN
            RAISE EXCEPTION 'One or more selected players are already assigned to an active match. Refresh the live board and try again.';
        END IF;

        IF v_att.attendance_status NOT IN ('checked_in', 'waiting') THEN
            RAISE EXCEPTION 'All selected players must be checked in and waiting (current status: %). Refresh the live board and try again.',
                v_att.attendance_status;
        END IF;

        -- Defense-in-depth against any attendance_status drift.
        IF EXISTS (
            SELECT 1
            FROM public.open_play_match_participants mp
            WHERE mp.session_id = p_session_id
              AND mp.user_id = v_u
              AND mp.is_active = TRUE
        ) THEN
            RAISE EXCEPTION 'One or more selected players are already assigned to an active match. Refresh the live board and try again.';
        END IF;
    END LOOP;

    -- Auto-transition session to in_progress only after all validations pass.
    IF v_session.status = 'published' THEN
        UPDATE public.open_play_sessions
        SET status = 'in_progress', updated_at = now()
        WHERE id = v_session.id;
    END IF;

    SELECT COALESCE(MAX(match_number), 0) + 1 INTO v_next_match
    FROM public.open_play_matches
    WHERE session_id = p_session_id;

    v_next_round := GREATEST(
        1,
        ((v_next_match - 1) / GREATEST(1, (SELECT COUNT(*)::INT FROM public.open_play_session_courts WHERE session_id = p_session_id))) + 1
    );

    INSERT INTO public.open_play_matches (
        session_id, organization_id, facility_id, court_id, round_number, match_number,
        rotation_mode, status, created_by
    ) VALUES (
        v_session.id, v_session.organization_id, v_session.facility_id, p_court_id,
        v_next_round, v_next_match, COALESCE(p_rotation_mode, v_session.rotation_mode),
        'in_progress', v_uid
    )
    RETURNING * INTO v_match;

    FOREACH v_u IN ARRAY p_team_a_user_ids LOOP
        INSERT INTO public.open_play_match_participants (match_id, session_id, user_id, team_side, is_active)
        VALUES (v_match.id, v_session.id, v_u, 'team_a', TRUE);
    END LOOP;

    FOREACH v_u IN ARRAY p_team_b_user_ids LOOP
        INSERT INTO public.open_play_match_participants (match_id, session_id, user_id, team_side, is_active)
        VALUES (v_match.id, v_session.id, v_u, 'team_b', TRUE);
    END LOOP;

    UPDATE public.open_play_attendance
    SET attendance_status = 'playing',
        updated_at = now()
    WHERE session_id = p_session_id AND user_id = ANY(v_all_users);

    INSERT INTO public.open_play_match_audit_events (
        match_id, session_id, facility_id, event_type, actor_user_id, new_state
    ) VALUES (
        v_match.id, v_session.id, v_session.facility_id, 'match_created', v_uid,
        jsonb_build_object('court_id', p_court_id, 'team_a', p_team_a_user_ids, 'team_b', p_team_b_user_ids)
    );

    RETURN jsonb_build_object('success', true, 'match_id', v_match.id, 'match_number', v_match.match_number);
EXCEPTION
    WHEN unique_violation THEN
        RAISE EXCEPTION 'This court or one of the selected players is already assigned to another active match. Refresh the live board and try again.';
END;
$$;

REVOKE ALL ON FUNCTION public.create_open_play_match(UUID, UUID, UUID[], UUID[], TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_open_play_match(UUID, UUID, UUID[], UUID[], TEXT) TO authenticated;
