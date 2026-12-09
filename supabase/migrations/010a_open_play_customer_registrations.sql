-- ==============================================================================
-- LockaCourt — Database Schema Migration
-- Migration: 010a_open_play_customer_registrations.sql
-- Stage: Open Play Integration — Stage 3A (Customer Browsing & Free Registration)
--
-- SCOPE:
--   1. Forward-only, idempotent table `public.open_play_registrations` for
--      authenticated customer participation in FREE Open Play sessions
--      (`amount_due = 0.00`, `currency = 'PHP'`). Paid registrations & HitPay
--      checkout remain outside this migration.
--   2. Strict RLS & least-privilege ACLs:
--      - Zero direct INSERT/UPDATE/DELETE privileges for anon or authenticated.
--      - Authenticated customers may SELECT only their own rows (`user_id = auth.uid()`).
--      - Facility staff may SELECT rows strictly for their own facility.
--   3. Partial unique index `uq_open_play_reg_one_active_per_user` guaranteeing
--      at most ONE active ('confirmed') registration per customer per session,
--      while allowing clean re-registration after cancellation.
--   4. Hardened SECURITY DEFINER RPCs (`SET search_path = public, pg_temp`):
--      - `get_public_open_play_sessions(p_sport_type, p_facility_id)` (anon/auth)
--        exposing strictly public non-PII session details for upcoming,
--        published, non-demo sessions at active, Open-Play-enabled facilities.
--      - `get_my_open_play_registrations()` (authenticated only)
--      - `join_free_open_play_session(p_session_id)` (authenticated only;
--        locks `open_play_sessions FOR UPDATE` to serialize final-spot races)
--      - `cancel_my_open_play_registration(p_session_id, p_reason)` (authenticated only;
--        locks `open_play_sessions FOR UPDATE` and atomically releases the spot)
--
-- SAFETY:
--   - Does NOT modify historical migrations 001..009b.
--   - Does NOT alter private booking, court_allocations, payment, or HitPay tables.
--   - Preserves all existing Open Play staff RBAC & facility default-disabled toggles.
-- ==============================================================================

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

-- ==============================================================================
-- 1. Preflight Check: Ensure Stage 2 Open Play Foundation Exists
-- ==============================================================================

DO $$
DECLARE
    v_missing TEXT;
BEGIN
    SELECT string_agg(t.tbl, ', ')
    INTO v_missing
    FROM (VALUES
        ('open_play_settings'),
        ('open_play_sessions'),
        ('open_play_session_courts'),
        ('court_allocations')
    ) AS t(tbl)
    WHERE NOT EXISTS (
        SELECT 1
        FROM information_schema.tables it
        WHERE it.table_schema = 'public'
          AND it.table_name = t.tbl
    );

    IF v_missing IS NOT NULL THEN
        RAISE EXCEPTION 'Migration 010A aborted: prerequisite Open Play table(s) missing: %. Apply 007a/007b first.', v_missing;
    END IF;
END $$;

-- ==============================================================================
-- 2. Participant Registrations Table (Free Sessions)
-- ==============================================================================

CREATE TABLE IF NOT EXISTS public.open_play_registrations (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    session_id UUID NOT NULL,
    organization_id UUID NOT NULL,
    facility_id UUID NOT NULL,
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    status TEXT NOT NULL DEFAULT 'confirmed'
        CHECK (status IN ('confirmed', 'cancelled')),
    amount_due NUMERIC(10, 2) NOT NULL DEFAULT 0.00
        CHECK (amount_due = 0.00),
    currency TEXT NOT NULL DEFAULT 'PHP'
        CHECK (currency = 'PHP'),
    confirmation_code TEXT NOT NULL
        CHECK (char_length(trim(confirmation_code)) BETWEEN 6 AND 24),
    joined_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    cancelled_at TIMESTAMPTZ NULL,
    cancellation_reason TEXT NULL
        CHECK (cancellation_reason IS NULL OR char_length(cancellation_reason) <= 300),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT chk_open_play_reg_cancel_timestamp CHECK (
        (status = 'confirmed' AND cancelled_at IS NULL) OR
        (status = 'cancelled' AND cancelled_at IS NOT NULL)
    ),
    CONSTRAINT fk_open_play_reg_session_tenant
        FOREIGN KEY (session_id, facility_id, organization_id)
        REFERENCES public.open_play_sessions(id, facility_id, organization_id)
        ON DELETE RESTRICT
);

COMMENT ON TABLE public.open_play_registrations IS
    'Authenticated customer registrations for Open Play sessions (Stage 3A: free sessions only). Managed exclusively via SECURITY DEFINER RPCs.';

-- Enforce strictly ONE active ('confirmed') registration per customer per session
CREATE UNIQUE INDEX IF NOT EXISTS uq_open_play_reg_one_active_per_user
    ON public.open_play_registrations (session_id, user_id)
    WHERE status = 'confirmed';

CREATE UNIQUE INDEX IF NOT EXISTS uq_open_play_reg_confirmation_code
    ON public.open_play_registrations (confirmation_code);

CREATE INDEX IF NOT EXISTS idx_open_play_reg_user_status
    ON public.open_play_registrations (user_id, status, joined_at DESC);

CREATE INDEX IF NOT EXISTS idx_open_play_reg_facility_session
    ON public.open_play_registrations (facility_id, session_id, status);

-- Prevent relocating a registration across sessions, facilities, orgs, or users
CREATE OR REPLACE FUNCTION public.prevent_open_play_reg_relocation()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
    IF NEW.session_id != OLD.session_id OR
       NEW.facility_id != OLD.facility_id OR
       NEW.organization_id != OLD.organization_id OR
       NEW.user_id != OLD.user_id THEN
        RAISE EXCEPTION 'Reassigning an Open Play registration across sessions, facilities, or users is prohibited.';
    END IF;
    RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.prevent_open_play_reg_relocation() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS tr_prevent_open_play_reg_relocation ON public.open_play_registrations;
CREATE TRIGGER tr_prevent_open_play_reg_relocation
    BEFORE UPDATE ON public.open_play_registrations
    FOR EACH ROW EXECUTE FUNCTION public.prevent_open_play_reg_relocation();

DROP TRIGGER IF EXISTS tr_open_play_registrations_updated_at ON public.open_play_registrations;
CREATE TRIGGER tr_open_play_registrations_updated_at
    BEFORE UPDATE ON public.open_play_registrations
    FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

-- ==============================================================================
-- 3. Row Level Security (RLS) & Strict Least-Privilege ACLs
-- ==============================================================================

ALTER TABLE public.open_play_registrations ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.open_play_registrations FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.open_play_registrations TO authenticated;
GRANT ALL ON public.open_play_registrations TO service_role;

DROP POLICY IF EXISTS customer_select_own_open_play_registrations ON public.open_play_registrations;
CREATE POLICY customer_select_own_open_play_registrations
    ON public.open_play_registrations
    FOR SELECT TO authenticated
    USING (user_id = auth.uid());

DROP POLICY IF EXISTS staff_select_facility_open_play_registrations ON public.open_play_registrations;
CREATE POLICY staff_select_facility_open_play_registrations
    ON public.open_play_registrations
    FOR SELECT TO authenticated
    USING (public.is_facility_staff(facility_id));

-- ==============================================================================
-- 4. Public Open Play Browsing RPC (Strictly Public, Non-PII Session Details)
-- ==============================================================================

CREATE OR REPLACE FUNCTION public.get_public_open_play_sessions(
    p_sport_type TEXT DEFAULT NULL,
    p_facility_id UUID DEFAULT NULL
)
RETURNS TABLE (
    id UUID,
    facility_id UUID,
    facility_name TEXT,
    facility_slug TEXT,
    facility_address TEXT,
    title TEXT,
    description TEXT,
    sport_type TEXT,
    skill_level TEXT,
    rotation_mode TEXT,
    winners_stay_consecutive_limit INT,
    session_date DATE,
    start_time TIMESTAMPTZ,
    end_time TIMESTAMPTZ,
    registration_opens_at TIMESTAMPTZ,
    registration_closes_at TIMESTAMPTZ,
    price_per_participant NUMERIC(10, 2),
    currency TEXT,
    min_participants INT,
    max_participants INT,
    confirmed_participants_count INT,
    held_participants_count INT,
    spots_remaining INT,
    court_names TEXT[],
    status TEXT
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    SELECT
        s.id,
        s.facility_id,
        f.name AS facility_name,
        f.slug AS facility_slug,
        f.address AS facility_address,
        s.title,
        s.description,
        s.sport_type,
        s.skill_level,
        s.rotation_mode,
        s.winners_stay_consecutive_limit,
        s.session_date,
        s.start_time,
        s.end_time,
        s.registration_opens_at,
        s.registration_closes_at,
        s.price_per_participant,
        s.currency,
        s.min_participants,
        s.max_participants,
        s.confirmed_participants_count,
        s.held_participants_count,
        GREATEST(0, s.max_participants - s.confirmed_participants_count - s.held_participants_count)::INT AS spots_remaining,
        COALESCE(
            ARRAY(
                SELECT c.name
                FROM public.open_play_session_courts opsc
                JOIN public.courts c ON c.id = opsc.court_id
                WHERE opsc.session_id = s.id
                ORDER BY c.name ASC
            ),
            ARRAY[]::TEXT[]
        ) AS court_names,
        s.status
    FROM public.open_play_sessions s
    JOIN public.facilities f ON f.id = s.facility_id
    JOIN public.open_play_settings ops ON ops.facility_id = s.facility_id
    WHERE s.status = 'published'
      AND s.is_demo = FALSE
      AND s.end_time > now()
      AND f.is_active = TRUE
      AND f.is_demo = FALSE
      AND ops.is_enabled = TRUE
      AND (
          p_sport_type IS NULL
          OR trim(p_sport_type) = ''
          OR lower(trim(s.sport_type)) = lower(trim(p_sport_type))
      )
      AND (p_facility_id IS NULL OR s.facility_id = p_facility_id)
    ORDER BY s.start_time ASC, s.id ASC;
$$;

REVOKE ALL ON FUNCTION public.get_public_open_play_sessions(TEXT, UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_public_open_play_sessions(TEXT, UUID) TO anon, authenticated, service_role;

-- ==============================================================================
-- 5. Signed-In Customer: List Own Registrations
-- ==============================================================================

CREATE OR REPLACE FUNCTION public.get_my_open_play_registrations()
RETURNS TABLE (
    registration_id UUID,
    session_id UUID,
    facility_id UUID,
    facility_name TEXT,
    facility_address TEXT,
    confirmation_code TEXT,
    registration_status TEXT,
    amount_due NUMERIC(10, 2),
    currency TEXT,
    joined_at TIMESTAMPTZ,
    cancelled_at TIMESTAMPTZ,
    cancellation_reason TEXT,
    session_title TEXT,
    sport_type TEXT,
    skill_level TEXT,
    rotation_mode TEXT,
    session_date DATE,
    start_time TIMESTAMPTZ,
    end_time TIMESTAMPTZ,
    session_status TEXT,
    price_per_participant NUMERIC(10, 2),
    spots_remaining INT,
    court_names TEXT[]
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_user_id UUID;
BEGIN
    v_user_id := auth.uid();
    IF v_user_id IS NULL THEN
        RAISE EXCEPTION 'Authentication required to view your Open Play registrations.';
    END IF;

    RETURN QUERY
    SELECT
        r.id AS registration_id,
        r.session_id,
        r.facility_id,
        f.name AS facility_name,
        f.address AS facility_address,
        r.confirmation_code,
        r.status AS registration_status,
        r.amount_due,
        r.currency,
        r.joined_at,
        r.cancelled_at,
        r.cancellation_reason,
        s.title AS session_title,
        s.sport_type,
        s.skill_level,
        s.rotation_mode,
        s.session_date,
        s.start_time,
        s.end_time,
        s.status AS session_status,
        s.price_per_participant,
        GREATEST(0, s.max_participants - s.confirmed_participants_count - s.held_participants_count)::INT AS spots_remaining,
        COALESCE(
            ARRAY(
                SELECT c.name
                FROM public.open_play_session_courts opsc
                JOIN public.courts c ON c.id = opsc.court_id
                WHERE opsc.session_id = s.id
                ORDER BY c.name ASC
            ),
            ARRAY[]::TEXT[]
        ) AS court_names
    FROM public.open_play_registrations r
    JOIN public.open_play_sessions s ON s.id = r.session_id
    JOIN public.facilities f ON f.id = r.facility_id
    WHERE r.user_id = v_user_id
    ORDER BY s.start_time ASC, r.joined_at DESC;
END;
$$;

REVOKE ALL ON FUNCTION public.get_my_open_play_registrations() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_open_play_registrations() TO authenticated;

-- ==============================================================================
-- 6. Atomic Free Session Join RPC (Row-Locked Serialization for Capacity Races)
-- ==============================================================================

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

    -- Lock the session row FIRST to serialize all concurrent join/cancel transactions
    -- competing for the final spot (and prevent lost updates on confirmed_participants_count).
    SELECT * INTO v_session
    FROM public.open_play_sessions
    WHERE id = p_session_id
    FOR UPDATE;

    IF NOT FOUND OR v_session.is_demo THEN
        RAISE EXCEPTION 'Open Play session not found.';
    END IF;

    -- Explicit status checks for clear customer messaging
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

    -- Verify facility is active, non-demo, and Open Play is enabled (FOR SHARE serializes with toggle)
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

    -- Free sessions only in this phase
    IF v_session.price_per_participant > 0 THEN
        RAISE EXCEPTION 'Paid Open Play registration is not yet available. Only free sessions can be joined right now.';
    END IF;

    -- Enforce registration window & upcoming check
    IF now() >= v_session.end_time THEN
        RAISE EXCEPTION 'This Open Play session has already ended.';
    END IF;
    IF now() < v_session.registration_opens_at THEN
        RAISE EXCEPTION 'Registration has not opened yet for this Open Play session.';
    END IF;
    IF now() > v_session.registration_closes_at THEN
        RAISE EXCEPTION 'Registration is closed for this Open Play session.';
    END IF;

    -- Enforce strictly one active registration per customer
    IF EXISTS (
        SELECT 1
        FROM public.open_play_registrations
        WHERE session_id = p_session_id
          AND user_id = v_user_id
          AND status = 'confirmed'
    ) THEN
        RAISE EXCEPTION 'You already have an active spot in this Open Play session.';
    END IF;

    -- Authoritative capacity check under FOR UPDATE lock
    SELECT COUNT(*)::INT INTO v_confirmed_count
    FROM public.open_play_registrations
    WHERE session_id = p_session_id
      AND status = 'confirmed';

    -- Include any pre-existing counter value defensively if higher than table count
    v_confirmed_count := GREATEST(v_confirmed_count, v_session.confirmed_participants_count);

    IF (v_confirmed_count + v_session.held_participants_count) >= v_session.max_participants THEN
        RAISE EXCEPTION 'This Open Play session is full. No spots remaining.';
    END IF;

    v_conf_code := 'OP-' || upper(encode(gen_random_bytes(4), 'hex'));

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

-- ==============================================================================
-- 7. Atomic Customer Registration Cancellation RPC
-- ==============================================================================

CREATE OR REPLACE FUNCTION public.cancel_my_open_play_registration(
    p_session_id UUID,
    p_reason TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_user_id UUID;
    v_session public.open_play_sessions%ROWTYPE;
    v_reg public.open_play_registrations%ROWTYPE;
    v_new_confirmed INT;
    v_clean_reason TEXT;
BEGIN
    v_user_id := auth.uid();
    IF v_user_id IS NULL THEN
        RAISE EXCEPTION 'Authentication required: Please sign in to cancel your registration.';
    END IF;

    IF p_session_id IS NULL THEN
        RAISE EXCEPTION 'Session ID is required.';
    END IF;

    v_clean_reason := NULLIF(trim(COALESCE(p_reason, '')), '');
    IF v_clean_reason IS NOT NULL AND char_length(v_clean_reason) > 300 THEN
        RAISE EXCEPTION 'Cancellation reason cannot exceed 300 characters.';
    END IF;

    -- Same lock order as join_free_open_play_session (open_play_sessions FOR UPDATE first)
    SELECT * INTO v_session
    FROM public.open_play_sessions
    WHERE id = p_session_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Open Play session not found.';
    END IF;

    IF v_session.status = 'completed' OR now() >= v_session.end_time THEN
        RAISE EXCEPTION 'Cannot cancel a registration after the Open Play session has ended.';
    END IF;

    SELECT * INTO v_reg
    FROM public.open_play_registrations
    WHERE session_id = p_session_id
      AND user_id = v_user_id
      AND status = 'confirmed'
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'No active Open Play registration found for your account in this session.';
    END IF;

    UPDATE public.open_play_registrations
    SET status = 'cancelled',
        cancelled_at = now(),
        cancellation_reason = v_clean_reason,
        updated_at = now()
    WHERE id = v_reg.id
    RETURNING * INTO v_reg;

    -- Only mutate open_play_sessions counter when session is not terminal 'cancelled'
    -- (007b freezes terminal cancelled session rows).
    IF v_session.status IN ('published', 'in_progress', 'draft') THEN
        SELECT COUNT(*)::INT INTO v_new_confirmed
        FROM public.open_play_registrations
        WHERE session_id = p_session_id
          AND status = 'confirmed';

        UPDATE public.open_play_sessions
        SET confirmed_participants_count = v_new_confirmed,
            updated_at = now()
        WHERE id = v_session.id;
    ELSE
        v_new_confirmed := v_session.confirmed_participants_count;
    END IF;

    RETURN jsonb_build_object(
        'success', true,
        'registration_id', v_reg.id,
        'session_id', v_session.id,
        'status', v_reg.status,
        'cancelled_at', v_reg.cancelled_at,
        'confirmed_participants_count', v_new_confirmed,
        'spots_remaining', GREATEST(0, v_session.max_participants - v_new_confirmed - v_session.held_participants_count)
    );
END;
$$;

REVOKE ALL ON FUNCTION public.cancel_my_open_play_registration(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cancel_my_open_play_registration(UUID, TEXT) TO authenticated;

COMMIT;
