-- ==============================================================================
-- LockaCourt — Database Schema Migration
-- Migration: 013_smart_open_play_matchmaking_attendance_and_stats.sql
-- Stage D & E: Smart Open Play Extensions, Attendance/QR Check-In, Concurrency-
--              Safe Doubles Matchmaking, Audited Score Corrections, TV Display,
--              & Authoritative Player Statistics
--
-- SAFETY:
--   - Preserves 007a/007b/010a/010b triggers, ledger & search_path contracts.
--   - Keeps get_public_open_play_sessions, get_my_open_play_registrations,
--     join_free_open_play_session, cancel_my_open_play_registration with exact
--     SET search_path = public, pg_temp (pgcrypto delegated cleanly).
--   - Prevents double-booked players/courts via partial unique indexes +
--     optimistic concurrency & FOR UPDATE row locking.
-- ==============================================================================

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

-- ==============================================================================
-- 1. Extend open_play_settings & open_play_sessions with Smart Modes & Filters
-- ==============================================================================

DO $$
DECLARE
    v_con RECORD;
BEGIN
    FOR v_con IN
        SELECT conname
        FROM pg_constraint
        WHERE conrelid = 'public.open_play_settings'::regclass
          AND contype = 'c'
          AND pg_get_constraintdef(oid) LIKE '%default_rotation_mode%'
    LOOP
        EXECUTE format('ALTER TABLE public.open_play_settings DROP CONSTRAINT %I', v_con.conname);
    END LOOP;

    FOR v_con IN
        SELECT conname
        FROM pg_constraint
        WHERE conrelid = 'public.open_play_sessions'::regclass
          AND contype = 'c'
          AND pg_get_constraintdef(oid) LIKE '%rotation_mode%'
    LOOP
        EXECUTE format('ALTER TABLE public.open_play_sessions DROP CONSTRAINT %I', v_con.conname);
    END LOOP;
END $$;

ALTER TABLE public.open_play_settings
    ADD CONSTRAINT chk_open_play_settings_rotation_mode CHECK (
        default_rotation_mode IN (
            'four_in_four_out', 'winners_stay', 'paddle_rack', 'manual',
            'skill_matched', 'king_of_the_court', 'round_robin',
            'smart_balanced', 'social', 'skill_based', 'random',
            'fixed_partners', 'hybrid_smart_match'
        )
    );

ALTER TABLE public.open_play_sessions
    ADD COLUMN IF NOT EXISTS club_id UUID NULL REFERENCES public.clubs(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS access_scope TEXT NOT NULL DEFAULT 'public'
        CHECK (access_scope IN ('public', 'members_only', 'tier_restricted')),
    ADD COLUMN IF NOT EXISTS allowed_tier_ids UUID[] NULL,
    ADD COLUMN IF NOT EXISTS min_skill_level TEXT NULL
        CHECK (min_skill_level IS NULL OR min_skill_level IN ('all_levels', 'beginner', 'intermediate', 'advanced', 'competitive')),
    ADD COLUMN IF NOT EXISTS max_skill_level TEXT NULL
        CHECK (max_skill_level IS NULL OR max_skill_level IN ('all_levels', 'beginner', 'intermediate', 'advanced', 'competitive')),
    ADD COLUMN IF NOT EXISTS auto_matchmaking_enabled BOOLEAN NOT NULL DEFAULT TRUE,
    ADD COLUMN IF NOT EXISTS tv_display_token_hash VARCHAR(64) NULL UNIQUE,
    ADD COLUMN IF NOT EXISTS tv_display_token TEXT NULL UNIQUE,
    ADD CONSTRAINT chk_open_play_sessions_rotation_mode CHECK (
        rotation_mode IN (
            'four_in_four_out', 'winners_stay', 'paddle_rack', 'manual',
            'skill_matched', 'king_of_the_court', 'round_robin',
            'smart_balanced', 'social', 'skill_based', 'random',
            'fixed_partners', 'hybrid_smart_match'
        )
    );

-- ==============================================================================
-- 2. Open Play Attendance & QR Pass Lifecycle (LCOP_*)
-- ==============================================================================

CREATE TABLE IF NOT EXISTS public.open_play_attendance (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    registration_id UUID NOT NULL UNIQUE REFERENCES public.open_play_registrations(id) ON DELETE CASCADE,
    session_id UUID NOT NULL REFERENCES public.open_play_sessions(id) ON DELETE CASCADE,
    organization_id UUID NOT NULL,
    facility_id UUID NOT NULL,
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    attendance_status TEXT NOT NULL DEFAULT 'registered'
        CHECK (attendance_status IN (
            'registered', 'checked_in', 'waiting', 'playing', 'resting', 'withdrawn', 'no_show', 'completed'
        )),
    qr_token_hash VARCHAR(64) NULL UNIQUE
        CHECK (qr_token_hash IS NULL OR qr_token_hash ~ '^[0-9a-f]{64}$'),
    qr_token TEXT NULL UNIQUE
        CHECK (qr_token IS NULL OR qr_token ~ '^LCOP_[A-Za-z0-9_-]{32,128}$'),
    checked_in_at TIMESTAMPTZ NULL,
    checked_in_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    games_played INT NOT NULL DEFAULT 0 CHECK (games_played >= 0),
    wins_count INT NOT NULL DEFAULT 0 CHECK (wins_count >= 0),
    losses_count INT NOT NULL DEFAULT 0 CHECK (losses_count >= 0),
    consecutive_wins INT NOT NULL DEFAULT 0 CHECK (consecutive_wins >= 0),
    last_played_at TIMESTAMPTZ NULL,
    queue_position INT NULL,
    fixed_partner_user_id UUID NULL REFERENCES auth.users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT uq_op_attendance_session_user UNIQUE (session_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_op_attendance_session_status
    ON public.open_play_attendance (session_id, attendance_status, queue_position);

DROP TRIGGER IF EXISTS tr_open_play_attendance_updated_at ON public.open_play_attendance;
CREATE TRIGGER tr_open_play_attendance_updated_at
    BEFORE UPDATE ON public.open_play_attendance
    FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

ALTER TABLE public.open_play_attendance ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.open_play_attendance FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.open_play_attendance TO authenticated;
GRANT ALL ON public.open_play_attendance TO service_role;

DROP POLICY IF EXISTS op_attendance_select_own_or_staff ON public.open_play_attendance;
CREATE POLICY op_attendance_select_own_or_staff
    ON public.open_play_attendance FOR SELECT TO authenticated
    USING (user_id = auth.uid() OR public.is_facility_staff(facility_id));

CREATE OR REPLACE FUNCTION public.generate_open_play_qr_token_parts()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
    v_raw TEXT;
    v_hash TEXT;
BEGIN
    v_raw := 'LCOP_' || rtrim(replace(replace(encode(gen_random_bytes(27), 'base64'), '+', '-'), '/', '_'), '=');
    v_hash := encode(digest(v_raw, 'sha256'), 'hex');
    RETURN jsonb_build_object('token', v_raw, 'hash', v_hash);
END;
$$;

REVOKE ALL ON FUNCTION public.generate_open_play_qr_token_parts() FROM PUBLIC, anon, authenticated;

-- Sync confirmed Open Play registrations into attendance + issue LCOP_ QR token
CREATE OR REPLACE FUNCTION public.sync_op_reg_to_attendance()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_parts JSONB;
    v_next_pos INT;
BEGIN
    IF NEW.status = 'confirmed' THEN
        SELECT COALESCE(MAX(queue_position), 0) + 1 INTO v_next_pos
        FROM public.open_play_attendance
        WHERE session_id = NEW.session_id;

        v_parts := public.generate_open_play_qr_token_parts();

        INSERT INTO public.open_play_attendance (
            registration_id, session_id, organization_id, facility_id, user_id,
            attendance_status, qr_token, qr_token_hash, queue_position
        ) VALUES (
            NEW.id, NEW.session_id, NEW.organization_id, NEW.facility_id, NEW.user_id,
            'registered', v_parts->>'token', v_parts->>'hash', v_next_pos
        )
        ON CONFLICT (registration_id) DO NOTHING;
    ELSIF NEW.status IN ('cancelled', 'expired') THEN
        UPDATE public.open_play_attendance
        SET attendance_status = 'withdrawn',
            updated_at = now()
        WHERE registration_id = NEW.id
          AND attendance_status = 'registered';
    END IF;
    RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.sync_op_reg_to_attendance() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS tr_sync_op_reg_to_attendance ON public.open_play_registrations;
CREATE TRIGGER tr_sync_op_reg_to_attendance
    AFTER INSERT OR UPDATE OF status ON public.open_play_registrations
    FOR EACH ROW EXECUTE FUNCTION public.sync_op_reg_to_attendance();

-- Backfill any existing confirmed registrations cleanly
DO $$
DECLARE
    v_reg RECORD;
    v_parts JSONB;
    v_pos INT := 1;
BEGIN
    FOR v_reg IN
        SELECT * FROM public.open_play_registrations WHERE status = 'confirmed'
        ORDER BY joined_at ASC
    LOOP
        v_parts := public.generate_open_play_qr_token_parts();
        INSERT INTO public.open_play_attendance (
            registration_id, session_id, organization_id, facility_id, user_id,
            attendance_status, qr_token, qr_token_hash, queue_position
        ) VALUES (
            v_reg.id, v_reg.session_id, v_reg.organization_id, v_reg.facility_id, v_reg.user_id,
            'registered', v_parts->>'token', v_parts->>'hash', v_pos
        )
        ON CONFLICT (registration_id) DO NOTHING;
        v_pos := v_pos + 1;
    END LOOP;
END $$;

-- ==============================================================================
-- 3. Matches, Participants & Audited Score Corrections (Double-Book Guarded)
-- ==============================================================================

CREATE TABLE IF NOT EXISTS public.open_play_matches (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    session_id UUID NOT NULL REFERENCES public.open_play_sessions(id) ON DELETE CASCADE,
    organization_id UUID NOT NULL,
    facility_id UUID NOT NULL,
    court_id UUID NOT NULL REFERENCES public.courts(id) ON DELETE RESTRICT,
    round_number INT NOT NULL DEFAULT 1 CHECK (round_number >= 1),
    match_number INT NOT NULL DEFAULT 1 CHECK (match_number >= 1),
    rotation_mode TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'in_progress'
        CHECK (status IN ('scheduled', 'in_progress', 'completed', 'cancelled')),
    team_a_score INT NULL CHECK (team_a_score IS NULL OR team_a_score >= 0),
    team_b_score INT NULL CHECK (team_b_score IS NULL OR team_b_score >= 0),
    winning_side TEXT NULL CHECK (winning_side IS NULL OR winning_side IN ('team_a', 'team_b', 'draw')),
    version INT NOT NULL DEFAULT 1 CHECK (version >= 1),
    started_at TIMESTAMPTZ NULL DEFAULT now(),
    completed_at TIMESTAMPTZ NULL,
    corrected_at TIMESTAMPTZ NULL,
    created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    completed_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Guarantees strictly ONE active match per court per session at any instant
CREATE UNIQUE INDEX IF NOT EXISTS uq_open_play_active_match_court
    ON public.open_play_matches (session_id, court_id)
    WHERE status IN ('scheduled', 'in_progress');

DROP TRIGGER IF EXISTS tr_open_play_matches_updated_at ON public.open_play_matches;
CREATE TRIGGER tr_open_play_matches_updated_at
    BEFORE UPDATE ON public.open_play_matches
    FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

CREATE TABLE IF NOT EXISTS public.open_play_match_participants (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    match_id UUID NOT NULL REFERENCES public.open_play_matches(id) ON DELETE CASCADE,
    session_id UUID NOT NULL REFERENCES public.open_play_sessions(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    team_side TEXT NOT NULL CHECK (team_side IN ('team_a', 'team_b')),
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT uq_op_match_participant UNIQUE (match_id, user_id)
);

-- Guarantees strictly ONE active match per player inside a session at any instant
CREATE UNIQUE INDEX IF NOT EXISTS uq_op_player_one_active_match
    ON public.open_play_match_participants (session_id, user_id)
    WHERE is_active = TRUE;

CREATE TABLE IF NOT EXISTS public.open_play_match_audit_events (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    match_id UUID NOT NULL REFERENCES public.open_play_matches(id) ON DELETE CASCADE,
    session_id UUID NOT NULL REFERENCES public.open_play_sessions(id) ON DELETE CASCADE,
    facility_id UUID NOT NULL,
    event_type TEXT NOT NULL CHECK (event_type IN ('match_created', 'score_completed', 'score_corrected', 'match_cancelled')),
    actor_user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    previous_state JSONB,
    new_state JSONB NOT NULL,
    reason TEXT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE OR REPLACE FUNCTION public.prevent_op_match_audit_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
    RAISE EXCEPTION 'Open Play match audit events are strictly immutable.';
END;
$$;

REVOKE ALL ON FUNCTION public.prevent_op_match_audit_mutation() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS tr_prevent_op_match_audit_mutation ON public.open_play_match_audit_events;
CREATE TRIGGER tr_prevent_op_match_audit_mutation
    BEFORE UPDATE OR DELETE ON public.open_play_match_audit_events
    FOR EACH ROW EXECUTE FUNCTION public.prevent_op_match_audit_mutation();

ALTER TABLE public.open_play_matches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.open_play_match_participants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.open_play_match_audit_events ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.open_play_matches, public.open_play_match_participants, public.open_play_match_audit_events
FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.open_play_matches, public.open_play_match_participants, public.open_play_match_audit_events
TO authenticated;
GRANT ALL ON public.open_play_matches, public.open_play_match_participants, public.open_play_match_audit_events
TO service_role;

DROP POLICY IF EXISTS op_matches_select ON public.open_play_matches;
CREATE POLICY op_matches_select ON public.open_play_matches
    FOR SELECT TO authenticated
    USING (
        public.is_facility_staff(facility_id)
        OR EXISTS (
            SELECT 1 FROM public.open_play_registrations r
            WHERE r.session_id = public.open_play_matches.session_id
              AND r.user_id = auth.uid()
              AND r.status = 'confirmed'
        )
    );

DROP POLICY IF EXISTS op_match_parts_select ON public.open_play_match_participants;
CREATE POLICY op_match_parts_select ON public.open_play_match_participants
    FOR SELECT TO authenticated
    USING (
        user_id = auth.uid()
        OR EXISTS (
            SELECT 1 FROM public.open_play_matches m
            WHERE m.id = public.open_play_match_participants.match_id
              AND public.is_facility_staff(m.facility_id)
        )
    );

DROP POLICY IF EXISTS op_match_audit_select ON public.open_play_match_audit_events;
CREATE POLICY op_match_audit_select ON public.open_play_match_audit_events
    FOR SELECT TO authenticated
    USING (public.is_facility_staff(facility_id));

-- ==============================================================================
-- 4. Authoritative Player Match Stats & Sport Aggregations (Idempotent)
-- ==============================================================================

CREATE TABLE IF NOT EXISTS public.player_match_stats (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    match_id UUID NOT NULL REFERENCES public.open_play_matches(id) ON DELETE CASCADE,
    session_id UUID NOT NULL REFERENCES public.open_play_sessions(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    sport_type TEXT NOT NULL,
    team_side TEXT NOT NULL CHECK (team_side IN ('team_a', 'team_b')),
    did_win BOOLEAN NOT NULL,
    did_draw BOOLEAN NOT NULL DEFAULT FALSE,
    points_for INT NOT NULL DEFAULT 0 CHECK (points_for >= 0),
    points_against INT NOT NULL DEFAULT 0 CHECK (points_against >= 0),
    played_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT uq_player_match_stat UNIQUE (match_id, user_id)
);

CREATE TABLE IF NOT EXISTS public.player_sport_stats (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    sport_type TEXT NOT NULL,
    matches_played INT NOT NULL DEFAULT 0 CHECK (matches_played >= 0),
    wins INT NOT NULL DEFAULT 0 CHECK (wins >= 0),
    losses INT NOT NULL DEFAULT 0 CHECK (losses >= 0),
    win_rate_percent NUMERIC(5, 2) NOT NULL DEFAULT 0.00,
    points_for INT NOT NULL DEFAULT 0 CHECK (points_for >= 0),
    points_against INT NOT NULL DEFAULT 0 CHECK (points_against >= 0),
    current_win_streak INT NOT NULL DEFAULT 0 CHECK (current_win_streak >= 0),
    last_played_at TIMESTAMPTZ NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT uq_player_sport_stat UNIQUE (user_id, sport_type)
);

ALTER TABLE public.player_match_stats ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.player_sport_stats ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.player_match_stats, public.player_sport_stats FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.player_match_stats, public.player_sport_stats TO authenticated;
GRANT ALL ON public.player_match_stats, public.player_sport_stats TO service_role;

DROP POLICY IF EXISTS player_select_own_match_stats ON public.player_match_stats;
CREATE POLICY player_select_own_match_stats ON public.player_match_stats
    FOR SELECT TO authenticated
    USING (user_id = auth.uid());

DROP POLICY IF EXISTS player_select_own_sport_stats ON public.player_sport_stats;
CREATE POLICY player_select_own_sport_stats ON public.player_sport_stats
    FOR SELECT TO authenticated
    USING (user_id = auth.uid());

-- Recomputes authoritative player_sport_stats cleanly from player_match_stats
CREATE OR REPLACE FUNCTION public.recompute_player_sport_stats(
    p_user_id UUID,
    p_sport_type TEXT
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_played INT := 0;
    v_wins INT := 0;
    v_losses INT := 0;
    v_pf INT := 0;
    v_pa INT := 0;
    v_last TIMESTAMPTZ := NULL;
    v_streak INT := 0;
    v_row RECORD;
BEGIN
    SELECT
        COUNT(*)::INT,
        COUNT(*) FILTER (WHERE did_win)::INT,
        COUNT(*) FILTER (WHERE NOT did_win AND NOT did_draw)::INT,
        COALESCE(SUM(points_for), 0)::INT,
        COALESCE(SUM(points_against), 0)::INT,
        MAX(played_at)
    INTO v_played, v_wins, v_losses, v_pf, v_pa, v_last
    FROM public.player_match_stats
    WHERE user_id = p_user_id
      AND lower(trim(sport_type)) = lower(trim(p_sport_type));

    FOR v_row IN
        SELECT did_win FROM public.player_match_stats
        WHERE user_id = p_user_id
          AND lower(trim(sport_type)) = lower(trim(p_sport_type))
        ORDER BY played_at DESC, created_at DESC NULLS LAST
    LOOP
        EXIT WHEN NOT v_row.did_win;
        v_streak := v_streak + 1;
    END LOOP;

    INSERT INTO public.player_sport_stats (
        user_id, sport_type, matches_played, wins, losses, win_rate_percent,
        points_for, points_against, current_win_streak, last_played_at, updated_at
    ) VALUES (
        p_user_id, trim(p_sport_type), v_played, v_wins, v_losses,
        CASE WHEN v_played > 0 THEN ROUND((v_wins::numeric / v_played::numeric) * 100, 2) ELSE 0.00 END,
        v_pf, v_pa, v_streak, v_last, now()
    )
    ON CONFLICT (user_id, sport_type) DO UPDATE
    SET matches_played = EXCLUDED.matches_played,
        wins = EXCLUDED.wins,
        losses = EXCLUDED.losses,
        win_rate_percent = EXCLUDED.win_rate_percent,
        points_for = EXCLUDED.points_for,
        points_against = EXCLUDED.points_against,
        current_win_streak = EXCLUDED.current_win_streak,
        last_played_at = EXCLUDED.last_played_at,
        updated_at = now();
END;
$$;

REVOKE ALL ON FUNCTION public.recompute_player_sport_stats(UUID, TEXT) FROM PUBLIC, anon, authenticated;

-- ==============================================================================
-- 5. Session Eligibility Guard + Preserve 010A/010B Join Contract
-- ==============================================================================

CREATE OR REPLACE FUNCTION public.verify_open_play_entry_eligibility(
    p_session_id UUID,
    p_user_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_session public.open_play_sessions%ROWTYPE;
    v_user_skill TEXT;
    v_rank_user INT;
    v_rank_min INT;
    v_rank_max INT;
    v_tier_id UUID;
BEGIN
    SELECT * INTO v_session FROM public.open_play_sessions WHERE id = p_session_id;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('eligible', false, 'reason', 'Open Play session not found.');
    END IF;

    IF v_session.access_scope IN ('members_only', 'tier_restricted') AND v_session.club_id IS NOT NULL THEN
        IF p_user_id IS NULL THEN
            RETURN jsonb_build_object('eligible', false, 'reason', 'Club membership required to join this session.');
        END IF;

        SELECT cm.tier_id INTO v_tier_id
        FROM public.club_memberships cm
        WHERE cm.club_id = v_session.club_id
          AND cm.user_id = p_user_id
          AND cm.status = 'active'
          AND (cm.expires_at IS NULL OR cm.expires_at > now())
        LIMIT 1;

        IF NOT FOUND THEN
            RETURN jsonb_build_object('eligible', false, 'reason', 'This Open Play session is restricted to active club members.');
        END IF;

        IF v_session.access_scope = 'tier_restricted'
           AND v_session.allowed_tier_ids IS NOT NULL
           AND array_length(v_session.allowed_tier_ids, 1) > 0
           AND (v_tier_id IS NULL OR NOT (v_tier_id = ANY(v_session.allowed_tier_ids))) THEN
            RETURN jsonb_build_object('eligible', false, 'reason', 'Your membership tier does not qualify for this Open Play session.');
        END IF;
    END IF;

    IF v_session.min_skill_level IS NOT NULL OR v_session.max_skill_level IS NOT NULL THEN
        IF p_user_id IS NULL THEN
            RETURN jsonb_build_object('eligible', false, 'reason', 'Player profile skill level is required for this session.');
        END IF;

        SELECT ps.self_skill_level INTO v_user_skill
        FROM public.player_sports ps
        WHERE ps.user_id = p_user_id
          AND lower(trim(ps.sport_type)) = lower(trim(v_session.sport_type))
        LIMIT 1;

        IF v_user_skill IS NULL THEN
            RETURN jsonb_build_object('eligible', false, 'reason', 'Add ' || v_session.sport_type || ' to your player profile to verify skill eligibility.');
        END IF;

        v_rank_user := CASE v_user_skill WHEN 'beginner' THEN 1 WHEN 'intermediate' THEN 2 WHEN 'advanced' THEN 3 WHEN 'competitive' THEN 4 ELSE 0 END;
        v_rank_min := CASE v_session.min_skill_level WHEN 'beginner' THEN 1 WHEN 'intermediate' THEN 2 WHEN 'advanced' THEN 3 WHEN 'competitive' THEN 4 ELSE 1 END;
        v_rank_max := CASE v_session.max_skill_level WHEN 'beginner' THEN 1 WHEN 'intermediate' THEN 2 WHEN 'advanced' THEN 3 WHEN 'competitive' THEN 4 ELSE 4 END;

        IF v_rank_user < v_rank_min OR v_rank_user > v_rank_max THEN
            RETURN jsonb_build_object('eligible', false, 'reason', 'Your listed skill level falls outside this session''s skill range.');
        END IF;
    END IF;

    RETURN jsonb_build_object('eligible', true, 'reason', NULL);
END;
$$;

REVOKE ALL ON FUNCTION public.verify_open_play_entry_eligibility(UUID, UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.verify_open_play_entry_eligibility(UUID, UUID) TO anon, authenticated, service_role;

-- Update join_free_open_play_session keeping exact search_path = public, pg_temp (for 010b gate compliance)
CREATE OR REPLACE FUNCTION public.join_free_open_play_session(
    p_session_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_user_id UUID;
    v_session public.open_play_sessions%ROWTYPE;
    v_fac RECORD;
    v_settings RECORD;
    v_elig JSONB;
    v_confirmed_count INT;
    v_new_confirmed INT;
    v_conf_code TEXT;
    v_reg public.open_play_registrations%ROWTYPE;
BEGIN
    v_user_id := auth.uid();
    IF v_user_id IS NULL THEN
        RAISE EXCEPTION 'Authentication required: Please sign in to join an Open Play session.';
    END IF;

    IF p_session_id IS NULL THEN
        RAISE EXCEPTION 'Session ID is required.';
    END IF;

    SELECT * INTO v_session
    FROM public.open_play_sessions
    WHERE id = p_session_id
    FOR UPDATE;

    IF NOT FOUND OR v_session.is_demo THEN
        RAISE EXCEPTION 'Open Play session not found.';
    END IF;

    IF v_session.status = 'cancelled' THEN
        RAISE EXCEPTION 'This Open Play session has been cancelled.';
    END IF;
    IF v_session.status = 'completed' THEN
        RAISE EXCEPTION 'This Open Play session has already ended.';
    END IF;
    IF v_session.status = 'in_progress' THEN
        RAISE EXCEPTION 'This Open Play session is already in progress and registration is closed.';
    END IF;
    IF v_session.status != 'published' THEN
        RAISE EXCEPTION 'This Open Play session is not open for public registration.';
    END IF;

    SELECT id, is_active, is_demo INTO v_fac
    FROM public.facilities
    WHERE id = v_session.facility_id
    FOR SHARE;

    IF NOT FOUND OR NOT v_fac.is_active OR v_fac.is_demo THEN
        RAISE EXCEPTION 'Open Play session is currently unavailable for this venue.';
    END IF;

    SELECT is_enabled INTO v_settings
    FROM public.open_play_settings
    WHERE facility_id = v_session.facility_id
    FOR SHARE;

    IF NOT FOUND OR NOT v_settings.is_enabled THEN
        RAISE EXCEPTION 'Open Play is currently disabled for this facility.';
    END IF;

    v_elig := public.verify_open_play_entry_eligibility(v_session.id, v_user_id);
    IF NOT COALESCE((v_elig->>'eligible')::boolean, false) THEN
        RAISE EXCEPTION '%', COALESCE(v_elig->>'reason', 'You are not eligible to join this Open Play session.');
    END IF;

    IF v_session.price_per_participant > 0 THEN
        RAISE EXCEPTION 'This Open Play session requires online payment. Please select Pay to Join to reserve your spot.';
    END IF;

    IF now() >= v_session.end_time THEN
        RAISE EXCEPTION 'This Open Play session has already ended.';
    END IF;
    IF now() < v_session.registration_opens_at THEN
        RAISE EXCEPTION 'Registration has not opened yet for this Open Play session.';
    END IF;
    IF now() > v_session.registration_closes_at THEN
        RAISE EXCEPTION 'Registration is closed for this Open Play session.';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM public.open_play_registrations
        WHERE session_id = p_session_id
          AND user_id = v_user_id
          AND status IN ('pending_payment', 'confirmed')
    ) THEN
        RAISE EXCEPTION 'You already have an active spot in this Open Play session.';
    END IF;

    SELECT COUNT(*)::INT INTO v_confirmed_count
    FROM public.open_play_registrations
    WHERE session_id = p_session_id
      AND status = 'confirmed';

    v_confirmed_count := GREATEST(v_confirmed_count, v_session.confirmed_participants_count);

    IF (v_confirmed_count + v_session.held_participants_count) >= v_session.max_participants THEN
        RAISE EXCEPTION 'This Open Play session is full. No spots remaining.';
    END IF;

    v_conf_code := public.generate_open_play_confirmation_code();

    INSERT INTO public.open_play_registrations (
        session_id,
        organization_id,
        facility_id,
        user_id,
        status,
        amount_due,
        currency,
        confirmation_code,
        joined_at
    ) VALUES (
        v_session.id,
        v_session.organization_id,
        v_session.facility_id,
        v_user_id,
        'confirmed',
        0.00,
        'PHP',
        v_conf_code,
        now()
    )
    RETURNING * INTO v_reg;

    v_new_confirmed := v_confirmed_count + 1;

    UPDATE public.open_play_sessions
    SET confirmed_participants_count = v_new_confirmed,
        updated_at = now()
    WHERE id = v_session.id;

    RETURN jsonb_build_object(
        'success', true,
        'registration_id', v_reg.id,
        'session_id', v_session.id,
        'confirmation_code', v_reg.confirmation_code,
        'status', v_reg.status,
        'joined_at', v_reg.joined_at,
        'confirmed_participants_count', v_new_confirmed,
        'spots_remaining', GREATEST(0, v_session.max_participants - v_new_confirmed - v_session.held_participants_count)
    );
EXCEPTION
    WHEN unique_violation THEN
        RAISE EXCEPTION 'You already have an active spot in this Open Play session.';
    WHEN check_violation THEN
        RAISE EXCEPTION 'This Open Play session is full. No spots remaining.';
END;
$$;

REVOKE ALL ON FUNCTION public.join_free_open_play_session(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.join_free_open_play_session(UUID) TO authenticated;

-- Update create_open_play_checkout_hold to enforce 013 club/tier/skill eligibility
-- on paid Open Play sessions while preserving 010b lock order, hold caps, and 5% fee.
CREATE OR REPLACE FUNCTION public.create_open_play_checkout_hold(
    p_session_id UUID,
    p_user_id UUID,
    p_idempotency_key TEXT,
    p_provider_name TEXT DEFAULT 'hitpay'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_clean_key TEXT;
    v_clean_provider VARCHAR(50);
    v_session public.open_play_sessions%ROWTYPE;
    v_fac RECORD;
    v_settings RECORD;
    v_elig JSONB;
    v_existing_reg public.open_play_registrations%ROWTYPE;
    v_existing_pay public.payments%ROWTYPE;
    v_confirmed_count INT := 0;
    v_held_count INT := 0;
    v_expired_ids UUID[];
    v_hold_minutes INT := 15;
    v_hold_expires_at TIMESTAMPTZ;
    v_conf_code TEXT;
    v_new_reg public.open_play_registrations%ROWTYPE;
    v_new_payment_id UUID;
    v_comm_rate NUMERIC(6, 4) := 0.0500;
    v_comm_amount NUMERIC(10, 2);
    v_owner_share NUMERIC(10, 2);
    v_user_exists BOOLEAN := false;
    v_user_email TEXT := NULL;
BEGIN
    v_clean_key := NULLIF(trim(COALESCE(p_idempotency_key, '')), '');
    IF v_clean_key IS NULL OR length(v_clean_key) < 16 OR length(v_clean_key) > 128 THEN
        RAISE EXCEPTION 'Invalid idempotency_key length. Must be between 16 and 128 characters.';
    END IF;

    IF p_session_id IS NULL THEN
        RAISE EXCEPTION 'Session ID is required.';
    END IF;

    IF p_user_id IS NULL THEN
        RAISE EXCEPTION 'Authentication required: Valid customer user_id is required to Pay to Join.';
    END IF;

    SELECT EXISTS (SELECT 1 FROM auth.users WHERE id = p_user_id),
           (SELECT email FROM auth.users WHERE id = p_user_id)
    INTO v_user_exists, v_user_email;

    IF NOT v_user_exists THEN
        RAISE EXCEPTION 'Authentication required: Customer account does not exist.';
    END IF;

    v_clean_provider := lower(trim(COALESCE(p_provider_name, 'hitpay')));
    IF v_clean_provider != 'hitpay' THEN
        RAISE EXCEPTION 'Paid Open Play checkout currently supports HitPay sandbox only.';
    END IF;

    -- Lock session FIRST in deterministic lock order (open_play_sessions -> open_play_registrations -> payments)
    SELECT * INTO v_session
    FROM public.open_play_sessions
    WHERE id = p_session_id
    FOR UPDATE;

    IF NOT FOUND OR v_session.is_demo THEN
        RAISE EXCEPTION 'Open Play session not found.';
    END IF;

    IF v_session.status = 'cancelled' THEN
        RAISE EXCEPTION 'This Open Play session has been cancelled.';
    END IF;
    IF v_session.status = 'completed' THEN
        RAISE EXCEPTION 'This Open Play session has already ended.';
    END IF;
    IF v_session.status = 'in_progress' THEN
        RAISE EXCEPTION 'This Open Play session is already in progress and registration is closed.';
    END IF;
    IF v_session.status != 'published' THEN
        RAISE EXCEPTION 'This Open Play session is not open for public registration.';
    END IF;

    SELECT COALESCE(ARRAY(
        SELECT r.id
        FROM public.open_play_registrations r
        WHERE r.session_id = v_session.id
          AND r.status = 'pending_payment'
          AND r.hold_expires_at IS NOT NULL
          AND r.hold_expires_at <= now()
          AND NOT public.is_open_play_reg_protected_by_hitpay_grace(r.id, r.hold_expires_at)
        ORDER BY r.id
        FOR UPDATE
    ), ARRAY[]::UUID[]) INTO v_expired_ids;

    IF cardinality(v_expired_ids) > 0 THEN
        UPDATE public.open_play_registrations
        SET status = 'expired',
            expired_at = COALESCE(expired_at, now()),
            updated_at = now()
        WHERE id = ANY(v_expired_ids);

        SELECT COUNT(*)::INT INTO v_held_count
        FROM public.open_play_registrations
        WHERE session_id = v_session.id
          AND status = 'pending_payment';

        UPDATE public.open_play_sessions
        SET held_participants_count = v_held_count,
            updated_at = now()
        WHERE id = v_session.id
        RETURNING * INTO v_session;
    END IF;

    SELECT id, name, is_active, is_demo INTO v_fac
    FROM public.facilities
    WHERE id = v_session.facility_id
    FOR SHARE;

    IF NOT FOUND OR NOT v_fac.is_active OR v_fac.is_demo THEN
        RAISE EXCEPTION 'Open Play session is currently unavailable for this venue.';
    END IF;

    SELECT is_enabled, default_hold_minutes INTO v_settings
    FROM public.open_play_settings
    WHERE facility_id = v_session.facility_id
    FOR SHARE;

    IF NOT FOUND OR NOT v_settings.is_enabled THEN
        RAISE EXCEPTION 'Open Play is currently disabled for this facility.';
    END IF;

    v_elig := public.verify_open_play_entry_eligibility(v_session.id, p_user_id);
    IF NOT COALESCE((v_elig->>'eligible')::boolean, false) THEN
        RAISE EXCEPTION '%', COALESCE(v_elig->>'reason', 'You are not eligible to join this Open Play session.');
    END IF;

    IF COALESCE(v_session.price_per_participant, 0.00) <= 0.00 THEN
        RAISE EXCEPTION 'Paid checkout is only available for paid Open Play sessions (price_per_participant > 0).';
    END IF;

    IF now() >= v_session.end_time THEN
        RAISE EXCEPTION 'This Open Play session has already ended.';
    END IF;
    IF now() < v_session.registration_opens_at THEN
        RAISE EXCEPTION 'Registration has not opened yet for this Open Play session.';
    END IF;
    IF now() > v_session.registration_closes_at THEN
        RAISE EXCEPTION 'Registration is closed for this Open Play session.';
    END IF;

    SELECT * INTO v_existing_reg
    FROM public.open_play_registrations
    WHERE session_id = v_session.id
      AND user_id = p_user_id
      AND status IN ('pending_payment', 'confirmed')
    FOR UPDATE;

    IF FOUND THEN
        IF v_existing_reg.status = 'confirmed' THEN
            RAISE EXCEPTION 'You already have an active spot in this Open Play session.';
        END IF;

        SELECT * INTO v_existing_pay
        FROM public.payments
        WHERE open_play_registration_id = v_existing_reg.id
        ORDER BY created_at DESC
        FOR UPDATE
        LIMIT 1;

        IF FOUND AND v_existing_pay.status IN ('pending', 'processing', 'requires_action') THEN
            RETURN jsonb_build_object(
                'success', true,
                'reused_existing_hold', true,
                'idempotent_replayed', (
                    v_existing_pay.checkout_session_id IS NOT NULL
                    AND v_existing_pay.checkout_session_id NOT LIKE 'cs_pending_%'
                    AND NULLIF(trim(COALESCE(v_existing_pay.verified_capture_evidence->>'checkout_url', '')), '') IS NOT NULL
                ),
                'target_type', 'open_play',
                'open_play_registration_id', v_existing_reg.id,
                'session_id', v_session.id,
                'facility_id', v_session.facility_id,
                'organization_id', v_session.organization_id,
                'facility_name', v_fac.name,
                'session_title', v_session.title,
                'confirmation_code', v_existing_reg.confirmation_code,
                'registration_status', v_existing_reg.status,
                'hold_expires_at', v_existing_reg.hold_expires_at,
                'payment_id', v_existing_pay.id,
                'payment_status', v_existing_pay.status,
                'provider_name', v_existing_pay.provider_name,
                'checkout_session_id', v_existing_pay.checkout_session_id,
                'checkout_url', NULLIF(trim(COALESCE(v_existing_pay.verified_capture_evidence->>'checkout_url', '')), ''),
                'expected_amount', v_existing_pay.expected_amount,
                'currency', v_existing_pay.currency,
                'customer_email', v_user_email
            );
        END IF;

        UPDATE public.open_play_registrations
        SET status = 'expired',
            expired_at = COALESCE(expired_at, now()),
            updated_at = now()
        WHERE id = v_existing_reg.id;

        SELECT COUNT(*)::INT INTO v_held_count
        FROM public.open_play_registrations
        WHERE session_id = v_session.id
          AND status = 'pending_payment';

        UPDATE public.open_play_sessions
        SET held_participants_count = v_held_count,
            updated_at = now()
        WHERE id = v_session.id
        RETURNING * INTO v_session;
    END IF;

    SELECT COUNT(*) FILTER (WHERE status = 'confirmed')::INT,
           COUNT(*) FILTER (WHERE status = 'pending_payment')::INT
    INTO v_confirmed_count, v_held_count
    FROM public.open_play_registrations
    WHERE session_id = v_session.id;

    v_confirmed_count := GREATEST(v_confirmed_count, v_session.confirmed_participants_count);
    v_held_count := GREATEST(v_held_count, v_session.held_participants_count);

    IF (v_confirmed_count + v_held_count) >= v_session.max_participants THEN
        RAISE EXCEPTION 'This Open Play session is full. No spots remaining.';
    END IF;

    SELECT default_commission_rate INTO v_comm_rate
    FROM public.platform_billing_config
    WHERE id = 1;
    IF NOT FOUND OR v_comm_rate IS NULL THEN
        v_comm_rate := 0.0500;
    END IF;

    v_comm_amount := ROUND(v_session.price_per_participant * v_comm_rate, 2);
    v_owner_share := v_session.price_per_participant - v_comm_amount;

    v_hold_minutes := LEAST(GREATEST(COALESCE(v_settings.default_hold_minutes, 15), 5), 30);
    v_hold_expires_at := now() + (v_hold_minutes || ' minutes')::INTERVAL;
    v_conf_code := public.generate_open_play_confirmation_code();

    INSERT INTO public.open_play_registrations (
        session_id,
        organization_id,
        facility_id,
        user_id,
        status,
        amount_due,
        currency,
        confirmation_code,
        hold_expires_at,
        last_checkout_idempotency_key,
        joined_at
    ) VALUES (
        v_session.id,
        v_session.organization_id,
        v_session.facility_id,
        p_user_id,
        'pending_payment',
        v_session.price_per_participant,
        'PHP',
        v_conf_code,
        v_hold_expires_at,
        v_clean_key,
        now()
    )
    RETURNING * INTO v_new_reg;

    UPDATE public.open_play_sessions
    SET held_participants_count = v_held_count + 1,
        updated_at = now()
    WHERE id = v_session.id;

    INSERT INTO public.payments (
        organization_id,
        facility_id,
        reservation_id,
        open_play_registration_id,
        provider_name,
        status,
        currency,
        expected_amount,
        commission_rate,
        commission_amount,
        owner_gross_share,
        expires_at,
        verified_capture_evidence
    ) VALUES (
        v_session.organization_id,
        v_session.facility_id,
        NULL,
        v_new_reg.id,
        v_clean_provider,
        'pending',
        'PHP',
        v_session.price_per_participant,
        v_comm_rate,
        v_comm_amount,
        v_owner_share,
        v_hold_expires_at,
        jsonb_build_object(
            'target_type', 'open_play',
            'open_play_session_id', v_session.id,
            'confirmation_code', v_new_reg.confirmation_code
        )
    )
    RETURNING id INTO v_new_payment_id;

    RETURN jsonb_build_object(
        'success', true,
        'reused_existing_hold', false,
        'idempotent_replayed', false,
        'target_type', 'open_play',
        'open_play_registration_id', v_new_reg.id,
        'session_id', v_session.id,
        'facility_id', v_session.facility_id,
        'organization_id', v_session.organization_id,
        'facility_name', v_fac.name,
        'session_title', v_session.title,
        'confirmation_code', v_new_reg.confirmation_code,
        'registration_status', v_new_reg.status,
        'hold_expires_at', v_new_reg.hold_expires_at,
        'payment_id', v_new_payment_id,
        'payment_status', 'pending',
        'provider_name', v_clean_provider,
        'checkout_session_id', NULL,
        'checkout_url', NULL,
        'expected_amount', v_session.price_per_participant,
        'currency', 'PHP',
        'customer_email', v_user_email
    );
EXCEPTION
    WHEN unique_violation THEN
        RAISE EXCEPTION 'You already have an active spot in this Open Play session.';
    WHEN check_violation THEN
        IF SQLERRM ~* 'chk_open_play_capacity_in_bounds' THEN
            RAISE EXCEPTION 'This Open Play session is full. No spots remaining.';
        END IF;
        RAISE;
END;
$$;

REVOKE ALL ON FUNCTION public.create_open_play_checkout_hold(UUID, UUID, TEXT, TEXT)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_open_play_checkout_hold(UUID, UUID, TEXT, TEXT)
    TO service_role;

-- Enriched listing RPC (exposes club & skill eligibility flags without breaking 010a signature)
CREATE OR REPLACE FUNCTION public.get_ecosystem_open_play_sessions(
    p_sport_type TEXT DEFAULT NULL,
    p_facility_id UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    SELECT COALESCE(jsonb_agg(
        jsonb_build_object(
            'id', s.id,
            'facility_id', s.facility_id,
            'facility_name', f.name,
            'facility_slug', f.slug,
            'facility_address', f.address,
            'title', s.title,
            'description', s.description,
            'sport_type', s.sport_type,
            'skill_level', s.skill_level,
            'rotation_mode', s.rotation_mode,
            'winners_stay_consecutive_limit', s.winners_stay_consecutive_limit,
            'session_date', s.session_date,
            'start_time', s.start_time,
            'end_time', s.end_time,
            'registration_opens_at', s.registration_opens_at,
            'registration_closes_at', s.registration_closes_at,
            'price_per_participant', s.price_per_participant,
            'currency', s.currency,
            'min_participants', s.min_participants,
            'max_participants', s.max_participants,
            'confirmed_participants_count', s.confirmed_participants_count,
            'held_participants_count', s.held_participants_count,
            'spots_remaining', GREATEST(0, s.max_participants - s.confirmed_participants_count - s.held_participants_count)::INT,
            'court_names', COALESCE(ARRAY(
                SELECT c.name FROM public.open_play_session_courts opsc
                JOIN public.courts c ON c.id = opsc.court_id
                WHERE opsc.session_id = s.id ORDER BY c.name ASC
            ), ARRAY[]::TEXT[]),
            'status', s.status,
            'access_scope', s.access_scope,
            'club_id', s.club_id,
            'club_name', cl.name,
            'allowed_tier_ids', s.allowed_tier_ids,
            'min_skill_level', s.min_skill_level,
            'max_skill_level', s.max_skill_level,
            'is_eligible_for_viewer', COALESCE((public.verify_open_play_entry_eligibility(s.id, auth.uid())->>'eligible')::boolean, TRUE),
            'ineligibility_reason', public.verify_open_play_entry_eligibility(s.id, auth.uid())->>'reason'
        )
        ORDER BY s.start_time ASC, s.id ASC
    ), '[]'::jsonb)
    FROM public.open_play_sessions s
    JOIN public.facilities f ON f.id = s.facility_id
    JOIN public.open_play_settings ops ON ops.facility_id = s.facility_id
    LEFT JOIN public.clubs cl ON cl.id = s.club_id
    WHERE s.status IN ('published', 'in_progress')
      AND s.is_demo = FALSE
      AND s.end_time > now()
      AND f.is_active = TRUE
      AND f.is_demo = FALSE
      AND ops.is_enabled = TRUE
      AND (NULLIF(trim(COALESCE(p_sport_type, '')), '') IS NULL OR lower(trim(s.sport_type)) = lower(trim(p_sport_type)))
      AND (p_facility_id IS NULL OR s.facility_id = p_facility_id);
$$;

REVOKE ALL ON FUNCTION public.get_ecosystem_open_play_sessions(TEXT, UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_ecosystem_open_play_sessions(TEXT, UUID) TO anon, authenticated, service_role;

-- Staff RPC to configure club/skill restrictions & rotation settings on an Open Play session
CREATE OR REPLACE FUNCTION public.configure_open_play_session_access(
    p_session_id UUID,
    p_access_scope TEXT DEFAULT 'public',
    p_club_id UUID DEFAULT NULL,
    p_allowed_tier_ids UUID[] DEFAULT NULL,
    p_min_skill_level TEXT DEFAULT NULL,
    p_max_skill_level TEXT DEFAULT NULL,
    p_auto_matchmaking_enabled BOOLEAN DEFAULT TRUE
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_session public.open_play_sessions%ROWTYPE;
    v_clean_scope TEXT := COALESCE(NULLIF(trim(p_access_scope), ''), 'public');
    v_tier_id UUID;
BEGIN
    SELECT * INTO v_session FROM public.open_play_sessions WHERE id = p_session_id FOR UPDATE;
    IF NOT FOUND OR NOT public.is_facility_staff(v_session.facility_id) THEN
        RAISE EXCEPTION 'Unauthorized or Open Play session not found.';
    END IF;

    IF v_clean_scope NOT IN ('public', 'members_only', 'tier_restricted') THEN
        RAISE EXCEPTION 'Invalid Open Play access_scope.';
    END IF;

    IF v_clean_scope IN ('members_only', 'tier_restricted') AND p_club_id IS NULL THEN
        RAISE EXCEPTION 'Select a club assigned to this facility when restricting Open Play access.';
    END IF;

    IF p_club_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM public.club_facilities cf
        WHERE cf.club_id = p_club_id AND cf.facility_id = v_session.facility_id
    ) THEN
        RAISE EXCEPTION 'Selected club is not assigned to this facility.';
    END IF;

    IF p_allowed_tier_ids IS NOT NULL AND array_length(p_allowed_tier_ids, 1) > 0 THEN
        IF p_club_id IS NULL THEN
            RAISE EXCEPTION 'Club is required when restricting by membership tier.';
        END IF;
        FOREACH v_tier_id IN ARRAY p_allowed_tier_ids LOOP
            IF NOT EXISTS (
                SELECT 1 FROM public.club_membership_tiers t
                WHERE t.id = v_tier_id AND t.club_id = p_club_id
            ) THEN
                RAISE EXCEPTION 'All allowed tiers must belong to the selected club.';
            END IF;
        END LOOP;
    END IF;

    UPDATE public.open_play_sessions
    SET access_scope = v_clean_scope,
        club_id = CASE WHEN v_clean_scope = 'public' THEN NULL ELSE p_club_id END,
        allowed_tier_ids = CASE WHEN v_clean_scope = 'tier_restricted' THEN p_allowed_tier_ids ELSE NULL END,
        min_skill_level = NULLIF(trim(COALESCE(p_min_skill_level, '')), ''),
        max_skill_level = NULLIF(trim(COALESCE(p_max_skill_level, '')), ''),
        auto_matchmaking_enabled = COALESCE(p_auto_matchmaking_enabled, TRUE),
        updated_at = now()
    WHERE id = v_session.id;

    RETURN jsonb_build_object('success', true);
END;
$$;

REVOKE ALL ON FUNCTION public.configure_open_play_session_access(UUID, TEXT, UUID, UUID[], TEXT, TEXT, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.configure_open_play_session_access(UUID, TEXT, UUID, UUID[], TEXT, TEXT, BOOLEAN) TO authenticated;

-- ==============================================================================
-- 6. Check-In, Queue & Concurrency-Safe Matchmaking RPCs
-- ==============================================================================

CREATE OR REPLACE FUNCTION public.checkin_open_play_participant(
    p_facility_id UUID,
    p_session_id UUID DEFAULT NULL,
    p_qr_token TEXT DEFAULT NULL,
    p_confirmation_code TEXT DEFAULT NULL,
    p_user_id UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_att public.open_play_attendance%ROWTYPE;
    v_hash TEXT;
BEGIN
    IF v_uid IS NULL OR NOT public.is_facility_staff(p_facility_id) THEN
        RAISE EXCEPTION 'Unauthorized: facility staff access required.';
    END IF;

    IF p_qr_token IS NOT NULL AND trim(p_qr_token) LIKE 'LCOP_%' THEN
        v_hash := encode(digest(trim(p_qr_token), 'sha256'), 'hex');
        SELECT * INTO v_att FROM public.open_play_attendance
        WHERE qr_token_hash = v_hash AND facility_id = p_facility_id FOR UPDATE;
    ELSIF p_confirmation_code IS NOT NULL AND trim(p_confirmation_code) != '' THEN
        SELECT a.* INTO v_att
        FROM public.open_play_attendance a
        JOIN public.open_play_registrations r ON r.id = a.registration_id
        WHERE r.confirmation_code = upper(trim(p_confirmation_code))
          AND a.facility_id = p_facility_id
        FOR UPDATE;
    ELSIF p_session_id IS NOT NULL AND p_user_id IS NOT NULL THEN
        SELECT * INTO v_att FROM public.open_play_attendance
        WHERE session_id = p_session_id AND user_id = p_user_id AND facility_id = p_facility_id FOR UPDATE;
    END IF;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Confirmed Open Play pass not found for this facility.';
    END IF;

    UPDATE public.open_play_attendance
    SET attendance_status = CASE
            WHEN attendance_status IN ('registered', 'no_show', 'withdrawn', 'checked_in', 'resting') THEN 'waiting'
            ELSE attendance_status
        END,
        checked_in_at = COALESCE(checked_in_at, now()),
        checked_in_by = COALESCE(checked_in_by, v_uid),
        updated_at = now()
    WHERE id = v_att.id
    RETURNING * INTO v_att;

    RETURN jsonb_build_object(
        'success', true,
        'attendance_id', v_att.id,
        'session_id', v_att.session_id,
        'user_id', v_att.user_id,
        'attendance_status', v_att.attendance_status,
        'checked_in_at', v_att.checked_in_at
    );
END;
$$;

REVOKE ALL ON FUNCTION public.checkin_open_play_participant(UUID, UUID, TEXT, TEXT, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.checkin_open_play_participant(UUID, UUID, TEXT, TEXT, UUID) TO authenticated;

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
    v_att public.open_play_attendance%ROWTYPE;
BEGIN
    SELECT * INTO v_att FROM public.open_play_attendance
    WHERE session_id = p_session_id AND user_id = p_user_id FOR UPDATE;

    IF NOT FOUND OR NOT public.is_facility_staff(v_att.facility_id) THEN
        RAISE EXCEPTION 'Unauthorized or participant not found.';
    END IF;

    IF v_att.attendance_status = 'playing' AND p_new_status IN ('resting', 'withdrawn') THEN
        IF EXISTS (
            SELECT 1 FROM public.open_play_match_participants p
            WHERE p.session_id = p_session_id AND p.user_id = p_user_id AND p.is_active = TRUE
        ) THEN
            RAISE EXCEPTION 'Complete or cancel the player''s active match before changing attendance out of playing.';
        END IF;
    END IF;

    UPDATE public.open_play_attendance
    SET attendance_status = p_new_status,
        checked_in_at = CASE WHEN p_new_status IN ('checked_in', 'waiting') THEN COALESCE(checked_in_at, now()) ELSE checked_in_at END,
        updated_at = now()
    WHERE id = v_att.id;

    RETURN jsonb_build_object('success', true, 'attendance_status', p_new_status);
END;
$$;

REVOKE ALL ON FUNCTION public.update_open_play_attendance_status(UUID, UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_open_play_attendance_status(UUID, UUID, TEXT) TO authenticated;

-- Atomic doubles match creation RPC: locks session, validates court & 4 checked-in waiting/resting players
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
    SELECT * INTO v_session FROM public.open_play_sessions WHERE id = p_session_id FOR UPDATE;
    IF NOT FOUND OR NOT public.is_facility_staff(v_session.facility_id) THEN
        RAISE EXCEPTION 'Unauthorized or Open Play session not found.';
    END IF;

    IF v_session.status NOT IN ('published', 'in_progress') THEN
        RAISE EXCEPTION 'Matches can only be started on published or in-progress sessions.';
    END IF;

    IF array_length(p_team_a_user_ids, 1) IS DISTINCT FROM 2 OR array_length(p_team_b_user_ids, 1) IS DISTINCT FROM 2 THEN
        RAISE EXCEPTION 'Doubles matches require exactly 2 players per team.';
    END IF;

    v_all_users := p_team_a_user_ids || p_team_b_user_ids;
    IF (SELECT COUNT(DISTINCT u) FROM unnest(v_all_users) AS u) != 4 THEN
        RAISE EXCEPTION 'All 4 match participants must be distinct players.';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM public.open_play_session_courts
        WHERE session_id = p_session_id AND court_id = p_court_id
    ) THEN
        RAISE EXCEPTION 'Selected court is not assigned to this Open Play session.';
    END IF;

    -- Auto-transition session to in_progress on first started match
    IF v_session.status = 'published' THEN
        UPDATE public.open_play_sessions SET status = 'in_progress', updated_at = now() WHERE id = v_session.id;
    END IF;

    -- Validate & lock every player's attendance row deterministically
    FOR v_u IN SELECT u FROM unnest(v_all_users) AS u ORDER BY u ASC LOOP
        SELECT * INTO v_att FROM public.open_play_attendance
        WHERE session_id = p_session_id AND user_id = v_u FOR UPDATE;

        IF NOT FOUND OR v_att.attendance_status NOT IN ('checked_in', 'waiting', 'resting') THEN
            RAISE EXCEPTION 'All selected players must be checked in and available (not already playing or withdrawn).';
        END IF;
    END LOOP;

    SELECT COALESCE(MAX(match_number), 0) + 1 INTO v_next_match
    FROM public.open_play_matches WHERE session_id = p_session_id;
    v_next_round := GREATEST(1, ((v_next_match - 1) / GREATEST(1, (SELECT COUNT(*)::INT FROM public.open_play_session_courts WHERE session_id = p_session_id))) + 1);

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
        RAISE EXCEPTION 'Court or player is already assigned to another active match.';
END;
$$;

REVOKE ALL ON FUNCTION public.create_open_play_match(UUID, UUID, UUID[], UUID[], TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_open_play_match(UUID, UUID, UUID[], UUID[], TEXT) TO authenticated;

-- Idempotent Match Completion + Authoritative Stats Aggregation
CREATE OR REPLACE FUNCTION public.complete_open_play_match(
    p_match_id UUID,
    p_team_a_score INT,
    p_team_b_score INT,
    p_expected_version INT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_match public.open_play_matches%ROWTYPE;
    v_session public.open_play_sessions%ROWTYPE;
    v_win_side TEXT;
    v_p RECORD;
    v_did_win BOOLEAN;
    v_pf INT;
    v_pa INT;
BEGIN
    SELECT * INTO v_match FROM public.open_play_matches WHERE id = p_match_id FOR UPDATE;
    IF NOT FOUND OR NOT public.is_facility_staff(v_match.facility_id) THEN
        RAISE EXCEPTION 'Unauthorized or match not found.';
    END IF;

    IF p_expected_version IS NOT NULL AND v_match.version != p_expected_version THEN
        RAISE EXCEPTION 'Match was modified concurrently. Please refresh and retry.';
    END IF;

    -- Idempotency if already completed with same score
    IF v_match.status = 'completed' THEN
        RETURN jsonb_build_object(
            'success', true,
            'idempotent_replay', true,
            'match_id', v_match.id,
            'winning_side', v_match.winning_side
        );
    END IF;

    IF v_match.status != 'in_progress' THEN
        RAISE EXCEPTION 'Only in-progress matches can be completed.';
    END IF;

    IF p_team_a_score IS NULL OR p_team_b_score IS NULL OR p_team_a_score < 0 OR p_team_b_score < 0 THEN
        RAISE EXCEPTION 'Valid non-negative match scores are required.';
    END IF;

    SELECT * INTO v_session FROM public.open_play_sessions WHERE id = v_match.session_id;

    v_win_side := CASE
        WHEN p_team_a_score > p_team_b_score THEN 'team_a'
        WHEN p_team_b_score > p_team_a_score THEN 'team_b'
        ELSE 'draw'
    END;

    UPDATE public.open_play_matches
    SET status = 'completed',
        team_a_score = p_team_a_score,
        team_b_score = p_team_b_score,
        winning_side = v_win_side,
        version = version + 1,
        completed_at = now(),
        completed_by = v_uid,
        updated_at = now()
    WHERE id = v_match.id;

    UPDATE public.open_play_match_participants
    SET is_active = FALSE
    WHERE match_id = v_match.id;

    FOR v_p IN
        SELECT * FROM public.open_play_match_participants WHERE match_id = v_match.id
    LOOP
        v_did_win := (v_p.team_side = v_win_side);
        v_pf := CASE WHEN v_p.team_side = 'team_a' THEN p_team_a_score ELSE p_team_b_score END;
        v_pa := CASE WHEN v_p.team_side = 'team_a' THEN p_team_b_score ELSE p_team_a_score END;

        UPDATE public.open_play_attendance
        SET attendance_status = 'waiting',
            games_played = games_played + 1,
            wins_count = wins_count + CASE WHEN v_did_win THEN 1 ELSE 0 END,
            losses_count = losses_count + CASE WHEN NOT v_did_win AND v_win_side != 'draw' THEN 1 ELSE 0 END,
            consecutive_wins = CASE WHEN v_did_win THEN consecutive_wins + 1 ELSE 0 END,
            last_played_at = now(),
            updated_at = now()
        WHERE session_id = v_match.session_id AND user_id = v_p.user_id;

        INSERT INTO public.player_match_stats (
            match_id, session_id, user_id, sport_type, team_side,
            did_win, did_draw, points_for, points_against, played_at
        ) VALUES (
            v_match.id, v_match.session_id, v_p.user_id, v_session.sport_type, v_p.team_side,
            v_did_win, (v_win_side = 'draw'), v_pf, v_pa, now()
        )
        ON CONFLICT (match_id, user_id) DO NOTHING;

        PERFORM public.recompute_player_sport_stats(v_p.user_id, v_session.sport_type);
    END LOOP;

    INSERT INTO public.open_play_match_audit_events (
        match_id, session_id, facility_id, event_type, actor_user_id, new_state
    ) VALUES (
        v_match.id, v_match.session_id, v_match.facility_id, 'score_completed', v_uid,
        jsonb_build_object('team_a_score', p_team_a_score, 'team_b_score', p_team_b_score, 'winning_side', v_win_side)
    );

    RETURN jsonb_build_object('success', true, 'match_id', v_match.id, 'winning_side', v_win_side);
END;
$$;

REVOKE ALL ON FUNCTION public.complete_open_play_match(UUID, INT, INT, INT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.complete_open_play_match(UUID, INT, INT, INT) TO authenticated;

-- Audited Score Correction RPC (recomputes authoritative player stats cleanly)
CREATE OR REPLACE FUNCTION public.correct_open_play_match_score(
    p_match_id UUID,
    p_team_a_score INT,
    p_team_b_score INT,
    p_reason TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_match public.open_play_matches%ROWTYPE;
    v_session public.open_play_sessions%ROWTYPE;
    v_win_side TEXT;
    v_p RECORD;
    v_did_win BOOLEAN;
    v_pf INT;
    v_pa INT;
BEGIN
    SELECT * INTO v_match FROM public.open_play_matches WHERE id = p_match_id FOR UPDATE;
    IF NOT FOUND OR NOT public.is_facility_staff(v_match.facility_id) THEN
        RAISE EXCEPTION 'Unauthorized or match not found.';
    END IF;
    IF v_match.status != 'completed' THEN
        RAISE EXCEPTION 'Only completed matches can have their scores corrected.';
    END IF;
    IF p_team_a_score IS NULL OR p_team_b_score IS NULL OR p_team_a_score < 0 OR p_team_b_score < 0 THEN
        RAISE EXCEPTION 'Valid non-negative match scores are required.';
    END IF;
    IF NULLIF(trim(COALESCE(p_reason, '')), '') IS NULL THEN
        RAISE EXCEPTION 'Correction reason is required for audit trail.';
    END IF;

    SELECT * INTO v_session FROM public.open_play_sessions WHERE id = v_match.session_id;
    v_win_side := CASE
        WHEN p_team_a_score > p_team_b_score THEN 'team_a'
        WHEN p_team_b_score > p_team_a_score THEN 'team_b'
        ELSE 'draw'
    END;

    INSERT INTO public.open_play_match_audit_events (
        match_id, session_id, facility_id, event_type, actor_user_id, previous_state, new_state, reason
    ) VALUES (
        v_match.id, v_match.session_id, v_match.facility_id, 'score_corrected', v_uid,
        jsonb_build_object('team_a_score', v_match.team_a_score, 'team_b_score', v_match.team_b_score, 'winning_side', v_match.winning_side),
        jsonb_build_object('team_a_score', p_team_a_score, 'team_b_score', p_team_b_score, 'winning_side', v_win_side),
        trim(p_reason)
    );

    UPDATE public.open_play_matches
    SET team_a_score = p_team_a_score,
        team_b_score = p_team_b_score,
        winning_side = v_win_side,
        version = version + 1,
        corrected_at = now(),
        updated_at = now()
    WHERE id = v_match.id;

    FOR v_p IN SELECT * FROM public.open_play_match_participants WHERE match_id = v_match.id LOOP
        v_did_win := (v_p.team_side = v_win_side);
        v_pf := CASE WHEN v_p.team_side = 'team_a' THEN p_team_a_score ELSE p_team_b_score END;
        v_pa := CASE WHEN v_p.team_side = 'team_a' THEN p_team_b_score ELSE p_team_a_score END;

        UPDATE public.player_match_stats
        SET did_win = v_did_win,
            did_draw = (v_win_side = 'draw'),
            points_for = v_pf,
            points_against = v_pa,
            updated_at = now()
        WHERE match_id = v_match.id AND user_id = v_p.user_id;

        DECLARE
            v_sess_wins INT := 0;
            v_sess_losses INT := 0;
            v_sess_streak INT := 0;
            v_hist RECORD;
        BEGIN
            SELECT
                COUNT(*) FILTER (WHERE did_win)::INT,
                COUNT(*) FILTER (WHERE NOT did_win AND NOT did_draw)::INT
            INTO v_sess_wins, v_sess_losses
            FROM public.player_match_stats
            WHERE session_id = v_match.session_id AND user_id = v_p.user_id;

            FOR v_hist IN
                SELECT did_win FROM public.player_match_stats
                WHERE session_id = v_match.session_id AND user_id = v_p.user_id
                ORDER BY played_at DESC, created_at DESC NULLS LAST
            LOOP
                EXIT WHEN NOT v_hist.did_win;
                v_sess_streak := v_sess_streak + 1;
            END LOOP;

            UPDATE public.open_play_attendance
            SET wins_count = v_sess_wins,
                losses_count = v_sess_losses,
                consecutive_wins = v_sess_streak,
                updated_at = now()
            WHERE session_id = v_match.session_id AND user_id = v_p.user_id;
        END;

        PERFORM public.recompute_player_sport_stats(v_p.user_id, v_session.sport_type);
    END LOOP;

    RETURN jsonb_build_object('success', true, 'match_id', v_match.id, 'winning_side', v_win_side);
END;
$$;

REVOKE ALL ON FUNCTION public.correct_open_play_match_score(UUID, INT, INT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.correct_open_play_match_score(UUID, INT, INT, TEXT) TO authenticated;

-- ==============================================================================
-- 7. Live Session Snapshot, Sanitized TV Display & Player Stats RPCs
-- ==============================================================================

CREATE OR REPLACE FUNCTION public.issue_open_play_tv_token(p_session_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
    v_session public.open_play_sessions%ROWTYPE;
    v_tok TEXT;
    v_hash TEXT;
BEGIN
    SELECT * INTO v_session FROM public.open_play_sessions WHERE id = p_session_id FOR UPDATE;
    IF NOT FOUND OR NOT public.is_facility_staff(v_session.facility_id) THEN
        RAISE EXCEPTION 'Unauthorized or session not found.';
    END IF;

    IF v_session.tv_display_token IS NOT NULL THEN
        RETURN jsonb_build_object('success', true, 'tv_token', v_session.tv_display_token);
    END IF;

    v_tok := 'LCTV_' || rtrim(replace(replace(encode(gen_random_bytes(24), 'base64'), '+', '-'), '/', '_'), '=');
    v_hash := encode(digest(v_tok, 'sha256'), 'hex');

    UPDATE public.open_play_sessions
    SET tv_display_token = v_tok,
        tv_display_token_hash = v_hash
    WHERE id = v_session.id;

    RETURN jsonb_build_object('success', true, 'tv_token', v_tok);
END;
$$;

REVOKE ALL ON FUNCTION public.issue_open_play_tv_token(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.issue_open_play_tv_token(UUID) TO authenticated;

CREATE OR REPLACE FUNCTION public.get_open_play_live_board(p_session_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_session public.open_play_sessions%ROWTYPE;
    v_fac_name TEXT;
    v_is_staff BOOLEAN := FALSE;
    v_is_participant BOOLEAN := FALSE;
BEGIN
    SELECT * INTO v_session FROM public.open_play_sessions WHERE id = p_session_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Open Play session not found.';
    END IF;

    v_is_staff := v_uid IS NOT NULL AND public.is_facility_staff(v_session.facility_id);
    v_is_participant := v_uid IS NOT NULL AND EXISTS (
        SELECT 1 FROM public.open_play_registrations r
        WHERE r.session_id = p_session_id AND r.user_id = v_uid AND r.status = 'confirmed'
    );

    IF NOT v_is_staff AND NOT v_is_participant THEN
        RAISE EXCEPTION 'Live session board is restricted to facility staff and confirmed participants.';
    END IF;

    SELECT name INTO v_fac_name FROM public.facilities WHERE id = v_session.facility_id;

    RETURN jsonb_build_object(
        'session', jsonb_build_object(
            'id', v_session.id,
            'facility_id', v_session.facility_id,
            'facility_name', v_fac_name,
            'title', v_session.title,
            'sport_type', v_session.sport_type,
            'status', v_session.status,
            'rotation_mode', v_session.rotation_mode,
            'winners_stay_consecutive_limit', v_session.winners_stay_consecutive_limit,
            'start_time', v_session.start_time,
            'end_time', v_session.end_time,
            'access_scope', v_session.access_scope,
            'club_id', v_session.club_id,
            'min_skill_level', v_session.min_skill_level,
            'max_skill_level', v_session.max_skill_level,
            'auto_matchmaking_enabled', v_session.auto_matchmaking_enabled
        ),
        'courts', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name) ORDER BY c.name ASC)
            FROM public.open_play_session_courts opsc
            JOIN public.courts c ON c.id = opsc.court_id
            WHERE opsc.session_id = v_session.id
        ), '[]'::jsonb),
        'participants', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'registration_id', a.registration_id,
                'user_id', a.user_id,
                'display_name', COALESCE(pp.display_name, 'Player ' || substr(r.confirmation_code, 4, 4)),
                'confirmation_code', CASE WHEN v_is_staff OR a.user_id = v_uid THEN r.confirmation_code ELSE '***' END,
                'attendance_status', a.attendance_status,
                'skill_level', ps.self_skill_level,
                'verified_rating', ps.verified_rating,
                'games_played', a.games_played,
                'wins_count', a.wins_count,
                'losses_count', a.losses_count,
                'consecutive_wins', a.consecutive_wins,
                'last_played_at', a.last_played_at,
                'queue_position', a.queue_position,
                'fixed_partner_user_id', a.fixed_partner_user_id,
                'checked_in_at', a.checked_in_at
            ) ORDER BY a.queue_position ASC, a.created_at ASC)
            FROM public.open_play_attendance a
            JOIN public.open_play_registrations r ON r.id = a.registration_id
            LEFT JOIN public.player_profiles pp ON pp.user_id = a.user_id
            LEFT JOIN public.player_sports ps ON ps.user_id = a.user_id AND lower(trim(ps.sport_type)) = lower(trim(v_session.sport_type))
            WHERE a.session_id = v_session.id
        ), '[]'::jsonb),
        'matches', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'id', m.id,
                'session_id', m.session_id,
                'court_id', m.court_id,
                'court_name', c.name,
                'round_number', m.round_number,
                'match_number', m.match_number,
                'rotation_mode', m.rotation_mode,
                'status', m.status,
                'team_a_score', m.team_a_score,
                'team_b_score', m.team_b_score,
                'winning_side', m.winning_side,
                'version', m.version,
                'started_at', m.started_at,
                'completed_at', m.completed_at,
                'corrected_at', m.corrected_at,
                'participants', COALESCE((
                    SELECT jsonb_agg(jsonb_build_object(
                        'user_id', p.user_id,
                        'display_name', COALESCE(pp.display_name, 'Player'),
                        'team_side', p.team_side,
                        'skill_level', ps.self_skill_level
                    ) ORDER BY p.team_side ASC)
                    FROM public.open_play_match_participants p
                    LEFT JOIN public.player_profiles pp ON pp.user_id = p.user_id
                    LEFT JOIN public.player_sports ps ON ps.user_id = p.user_id AND lower(trim(ps.sport_type)) = lower(trim(v_session.sport_type))
                    WHERE p.match_id = m.id
                ), '[]'::jsonb)
            ) ORDER BY m.match_number DESC)
            FROM public.open_play_matches m
            JOIN public.courts c ON c.id = m.court_id
            WHERE m.session_id = v_session.id
        ), '[]'::jsonb)
    );
END;
$$;

REVOKE ALL ON FUNCTION public.get_open_play_live_board(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_open_play_live_board(UUID) TO authenticated;

-- Strictly sanitized non-PII TV scoreboard RPC (authorized by opaque TV token or facility staff)
CREATE OR REPLACE FUNCTION public.get_sanitized_open_play_tv_display(
    p_session_id UUID,
    p_tv_token TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_session public.open_play_sessions%ROWTYPE;
    v_fac_name TEXT;
    v_hash TEXT := encode(digest(trim(COALESCE(p_tv_token, '')), 'sha256'), 'hex');
BEGIN
    SELECT * INTO v_session FROM public.open_play_sessions WHERE id = p_session_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Session not found.';
    END IF;

    IF NOT (
        (v_uid IS NOT NULL AND public.is_facility_staff(v_session.facility_id))
        OR (v_session.tv_display_token_hash IS NOT NULL AND v_session.tv_display_token_hash = v_hash)
    ) THEN
        RAISE EXCEPTION 'Valid TV display token or venue staff access required.';
    END IF;

    SELECT name INTO v_fac_name FROM public.facilities WHERE id = v_session.facility_id;

    RETURN jsonb_build_object(
        'title', v_session.title,
        'facility_name', v_fac_name,
        'sport_type', v_session.sport_type,
        'rotation_mode', v_session.rotation_mode,
        'status', v_session.status,
        'active_matches', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'court_name', c.name,
                'match_number', m.match_number,
                'round_number', m.round_number,
                'team_a_names', COALESCE((
                    SELECT array_agg(COALESCE(pp.display_name, 'Player'))
                    FROM public.open_play_match_participants p
                    LEFT JOIN public.player_profiles pp ON pp.user_id = p.user_id
                    WHERE p.match_id = m.id AND p.team_side = 'team_a'
                ), ARRAY[]::TEXT[]),
                'team_b_names', COALESCE((
                    SELECT array_agg(COALESCE(pp.display_name, 'Player'))
                    FROM public.open_play_match_participants p
                    LEFT JOIN public.player_profiles pp ON pp.user_id = p.user_id
                    WHERE p.match_id = m.id AND p.team_side = 'team_b'
                ), ARRAY[]::TEXT[])
            ) ORDER BY c.name ASC)
            FROM public.open_play_matches m
            JOIN public.courts c ON c.id = m.court_id
            WHERE m.session_id = v_session.id AND m.status = 'in_progress'
        ), '[]'::jsonb),
        'waiting_queue', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'display_name', COALESCE(pp.display_name, 'Player'),
                'games_played', a.games_played,
                'queue_position', a.queue_position
            ) ORDER BY a.games_played ASC, a.last_played_at ASC NULLS FIRST, a.queue_position ASC)
            FROM public.open_play_attendance a
            LEFT JOIN public.player_profiles pp ON pp.user_id = a.user_id
            WHERE a.session_id = v_session.id AND a.attendance_status IN ('checked_in', 'waiting')
        ), '[]'::jsonb),
        'recent_completed', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'match_number', m.match_number,
                'court_name', c.name,
                'team_a_score', m.team_a_score,
                'team_b_score', m.team_b_score,
                'winning_side', m.winning_side
            ) ORDER BY m.completed_at DESC)
            FROM (
                SELECT * FROM public.open_play_matches
                WHERE session_id = v_session.id AND status = 'completed'
                ORDER BY completed_at DESC LIMIT 6
            ) m
            JOIN public.courts c ON c.id = m.court_id
        ), '[]'::jsonb)
    );
END;
$$;

REVOKE ALL ON FUNCTION public.get_sanitized_open_play_tv_display(UUID, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_sanitized_open_play_tv_display(UUID, TEXT) TO anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.get_my_player_stats_and_history()
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_uid UUID := auth.uid();
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'Authentication required.';
    END IF;

    RETURN jsonb_build_object(
        'sport_stats', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'sport_type', s.sport_type,
                'matches_played', s.matches_played,
                'wins', s.wins,
                'losses', s.losses,
                'win_rate_percent', s.win_rate_percent,
                'points_for', s.points_for,
                'points_against', s.points_against,
                'current_win_streak', s.current_win_streak,
                'last_played_at', s.last_played_at
            ) ORDER BY s.matches_played DESC, s.sport_type ASC)
            FROM public.player_sport_stats s WHERE s.user_id = v_uid
        ), '[]'::jsonb),
        'match_history', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'match_id', ms.match_id,
                'session_id', ms.session_id,
                'session_title', ops.title,
                'facility_name', f.name,
                'court_name', c.name,
                'sport_type', ms.sport_type,
                'team_side', ms.team_side,
                'winning_side', m.winning_side,
                'team_a_score', m.team_a_score,
                'team_b_score', m.team_b_score,
                'did_win', ms.did_win,
                'partner_names', COALESCE((
                    SELECT array_agg(COALESCE(pp.display_name, 'Player'))
                    FROM public.open_play_match_participants opmp
                    LEFT JOIN public.player_profiles pp ON pp.user_id = opmp.user_id
                    WHERE opmp.match_id = ms.match_id AND opmp.team_side = ms.team_side AND opmp.user_id != v_uid
                ), ARRAY[]::TEXT[]),
                'opponent_names', COALESCE((
                    SELECT array_agg(COALESCE(pp.display_name, 'Player'))
                    FROM public.open_play_match_participants opmp
                    LEFT JOIN public.player_profiles pp ON pp.user_id = opmp.user_id
                    WHERE opmp.match_id = ms.match_id AND opmp.team_side != ms.team_side
                ), ARRAY[]::TEXT[]),
                'completed_at', ms.played_at
            ) ORDER BY ms.played_at DESC)
            FROM public.player_match_stats ms
            JOIN public.open_play_matches m ON m.id = ms.match_id
            JOIN public.open_play_sessions ops ON ops.id = ms.session_id
            JOIN public.facilities f ON f.id = m.facility_id
            JOIN public.courts c ON c.id = m.court_id
            WHERE ms.user_id = v_uid
        ), '[]'::jsonb)
    );
END;
$$;

REVOKE ALL ON FUNCTION public.get_my_player_stats_and_history() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_player_stats_and_history() TO authenticated;

COMMIT;
