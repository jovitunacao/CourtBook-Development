-- ==============================================================================
-- LockaCourt — Database Schema Migration
-- Migration: 007b_open_play_audit_corrections.sql
-- Stage: Open Play Integration — Stage 2.1 (Independent Audit Corrections)
--
-- SAFETY & MIGRATION HISTORY POLICY:
--   - Historical migrations 001 through 007a remain 100% untouched.
--   - Additive/corrective function, trigger, and invariant updates only on top of 007a.
--   - Does NOT alter financial ledger architecture, payment provider settings, or
--     guest booking availability response contracts.
--
-- AUDIT CORRECTIONS IMPLEMENTED:
--   1. Prevent Premature Court Allocation Release:
--      - complete_open_play_session() and enforce_open_play_session_invariants()
--        strictly reject marking a session 'completed' while end_time > now(),
--        preserving court_allocations until scheduled end_time passes or explicit cancel.
--   2. Concurrent Court Assignment, Publishing & Feature Disablement Safety:
--      - All 6 Open Play session mutation RPCs preserve deterministic court-first
--        locking (courts ORDER BY id FOR UPDATE -> open_play_sessions FOR UPDATE),
--        then revalidate open_play_session_courts AFTER acquiring the session lock.
--      - If assigned courts changed during lock acquisition, RPCs abort safely with
--        SQLSTATE 40001 (retryable concurrency error) without out-of-order locking.
--      - create_open_play_session() and publish_open_play_session() acquire FOR SHARE
--        locks on facilities -> open_play_settings to serialize cleanly with
--        concurrent upsert_open_play_settings() feature disablement.
--   3. Expired Hold Availability Alignment:
--      - Adds private internal helper expire_court_stale_reservations(UUID[]) reusing the
--        exact authoritative predicate from 003 (status = 'pending' AND
--        hold_expires_at IS NOT NULL AND hold_expires_at <= now()).
--      - Invoked while holding court-first FOR UPDATE locks in publish_open_play_session,
--        update_open_play_session, set_open_play_session_courts, and
--        validate_block_against_reservations, keeping court_allocations aligned with
--        get_court_busy_slots without touching unexpired/confirmed holds or cancelling
--        payments needed by late verified webhook liability processing.
--   4. Direct Privileged Mutation Invariant Hardening:
--      - enforce_open_play_session_invariants() blocks direct INSERT into 'published' or
--        'in_progress', blocks publishing with 0 courts / disabled courts / disabled
--        settings / inactive facility, and freezes terminal 'completed'/'cancelled' rows.
--      - Deferred constraint trigger ensure_active_op_session_has_courts() guarantees
--        published/in_progress sessions cannot lose their last assigned court.
--   5. Migration Lock Safety:
--      - Uses explicit lock_timeout (5s) and statement_timeout (60s) and avoids
--        ACCESS EXCLUSIVE DDL on core tables.
-- ==============================================================================

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

-- ==============================================================================
-- 1. Preflight Verification That 007a Foundation Is Present & Reconcile Stale Holds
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
        ('court_allocations'),
        ('open_play_audit_events')
    ) AS t(tbl)
    WHERE NOT EXISTS (
        SELECT 1
        FROM information_schema.tables it
        WHERE it.table_schema = 'public'
          AND it.table_name = t.tbl
    );

    IF v_missing IS NOT NULL THEN
        RAISE EXCEPTION 'Migration 007B aborted: prerequisite 007A table(s) missing: %. Apply 007a first.', v_missing;
    END IF;
END $$;

-- Authoritatively transition any already-expired pending holds so court_allocations
-- begins Stage 2.1 in 1:1 parity with active holds & reservations.
SELECT public.expire_stale_reservations();

-- ==============================================================================
-- 2. Internal Court-Locked Stale Hold Expiration Helper
-- ==============================================================================
-- Reuses the exact authoritative reservation expiration rule from 003
-- (status = 'pending' AND hold_expires_at IS NOT NULL AND hold_expires_at <= now()).
-- Never touches unexpired holds, confirmed reservations, or payment rows (so late
-- verified webhooks can still settle into Account 2030 Customer Refund Liability).
-- Callers MUST already hold FOR UPDATE locks on p_court_ids in ascending UUID order.

CREATE OR REPLACE FUNCTION public.expire_court_stale_reservations(
    p_court_ids UUID[]
)
RETURNS INT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_expired_ids UUID[];
    v_count INT := 0;
BEGIN
    IF p_court_ids IS NULL OR cardinality(p_court_ids) = 0 THEN
        RETURN 0;
    END IF;

    SELECT COALESCE(ARRAY(
        SELECT id
        FROM public.reservations
        WHERE court_id = ANY(p_court_ids)
          AND status = 'pending'
          AND hold_expires_at IS NOT NULL
          AND hold_expires_at <= now()
        ORDER BY id
        FOR UPDATE
    ), ARRAY[]::UUID[]) INTO v_expired_ids;

    IF cardinality(v_expired_ids) = 0 THEN
        RETURN 0;
    END IF;

    UPDATE public.reservations
    SET status = 'expired',
        updated_at = now()
    WHERE id = ANY(v_expired_ids)
      AND status = 'pending'
      AND hold_expires_at IS NOT NULL
      AND hold_expires_at <= now();

    GET DIAGNOSTICS v_count = ROW_COUNT;
    RETURN v_count;
END;
$$;

REVOKE ALL ON FUNCTION public.expire_court_stale_reservations(UUID[]) FROM PUBLIC, anon, authenticated, service_role;

-- ==============================================================================
-- 3. Harden Session & Session-Court Invariant Triggers (Blocks Premature Complete
--    & Direct Privileged Invalid State Mutations)
-- ==============================================================================

CREATE OR REPLACE FUNCTION public.enforce_open_play_session_invariants()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_fac RECORD;
    v_local_start TIMESTAMP;
    v_local_end TIMESTAMP;
    v_local_open TIMESTAMP;
    v_local_close TIMESTAMP;
    v_has_active_registrations BOOLEAN := FALSE;
    v_is_op_enabled BOOLEAN := FALSE;
BEGIN
    SELECT id, organization_id, is_active, is_demo, timezone, open_hour, close_hour
    INTO v_fac
    FROM public.facilities
    WHERE id = NEW.facility_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Referenced facility % does not exist.', NEW.facility_id;
    END IF;

    IF v_fac.organization_id != NEW.organization_id THEN
        RAISE EXCEPTION 'Tenant mismatch: session organization does not match facility organization.';
    END IF;

    IF NEW.is_demo IS DISTINCT FROM v_fac.is_demo THEN
        RAISE EXCEPTION 'Demo isolation violation: session is_demo (%) must match facility is_demo (%).',
            NEW.is_demo, v_fac.is_demo;
    END IF;

    IF v_fac.timezone IS NULL OR NOT EXISTS (SELECT 1 FROM pg_timezone_names WHERE name = v_fac.timezone) THEN
        RAISE EXCEPTION 'Facility has an invalid IANA timezone: %.', COALESCE(v_fac.timezone, 'NULL');
    END IF;

    v_local_start := NEW.start_time AT TIME ZONE v_fac.timezone;
    v_local_end   := NEW.end_time AT TIME ZONE v_fac.timezone;

    IF v_local_start::date != NEW.session_date THEN
        RAISE EXCEPTION 'Open Play session_date (%) must match facility local start date (%).',
            NEW.session_date, v_local_start::date;
    END IF;

    v_local_open  := date_trunc('day', v_local_start) + (v_fac.open_hour || ' hours')::INTERVAL;
    v_local_close := date_trunc('day', v_local_start) + (v_fac.close_hour || ' hours')::INTERVAL;

    IF v_local_start < v_local_open OR v_local_end > v_local_close THEN
        RAISE EXCEPTION 'Open Play session falls outside facility operating hours (%:00 – %:00 %)',
            v_fac.open_hour, v_fac.close_hour, v_fac.timezone;
    END IF;

    IF TG_OP = 'INSERT' THEN
        -- Active sessions must start as 'draft' so court assignment, feature toggle,
        -- and court_allocations synchronization are enforced atomically on publish.
        IF NEW.status IN ('published', 'in_progress') THEN
            RAISE EXCEPTION 'Open Play sessions cannot be inserted directly in % status. Create as draft, assign courts, and publish.', NEW.status;
        END IF;

        IF NEW.status = 'completed' AND NEW.end_time > now() THEN
            RAISE EXCEPTION 'Cannot mark Open Play session completed before its scheduled end_time (%). Cancel the session instead if it will not take place.',
                NEW.end_time;
        END IF;

        IF NEW.status = 'completed' AND NEW.completed_at IS NULL THEN
            NEW.completed_at := now();
        END IF;

        IF NEW.status = 'cancelled' AND NEW.cancelled_at IS NULL THEN
            NEW.cancelled_at := now();
        END IF;

        RETURN NEW;
    END IF;

    -- TG_OP = 'UPDATE'
    IF NEW.facility_id != OLD.facility_id OR
       NEW.organization_id != OLD.organization_id OR
       NEW.is_demo != OLD.is_demo THEN
        RAISE EXCEPTION 'Transferring an Open Play session across facilities, organizations, or demo boundaries is prohibited.';
    END IF;

    -- Terminal states ('completed', 'cancelled') are strictly immutable
    IF OLD.status = 'completed' AND (
        NEW.status IS DISTINCT FROM OLD.status OR
        NEW.title IS DISTINCT FROM OLD.title OR
        NEW.description IS DISTINCT FROM OLD.description OR
        NEW.sport_type IS DISTINCT FROM OLD.sport_type OR
        NEW.skill_level IS DISTINCT FROM OLD.skill_level OR
        NEW.rotation_mode IS DISTINCT FROM OLD.rotation_mode OR
        NEW.winners_stay_consecutive_limit IS DISTINCT FROM OLD.winners_stay_consecutive_limit OR
        NEW.session_date IS DISTINCT FROM OLD.session_date OR
        NEW.start_time IS DISTINCT FROM OLD.start_time OR
        NEW.end_time IS DISTINCT FROM OLD.end_time OR
        NEW.registration_opens_at IS DISTINCT FROM OLD.registration_opens_at OR
        NEW.registration_closes_at IS DISTINCT FROM OLD.registration_closes_at OR
        NEW.price_per_participant IS DISTINCT FROM OLD.price_per_participant OR
        NEW.currency IS DISTINCT FROM OLD.currency OR
        NEW.min_participants IS DISTINCT FROM OLD.min_participants OR
        NEW.max_participants IS DISTINCT FROM OLD.max_participants OR
        NEW.confirmed_participants_count IS DISTINCT FROM OLD.confirmed_participants_count OR
        NEW.held_participants_count IS DISTINCT FROM OLD.held_participants_count
    ) THEN
        RAISE EXCEPTION 'Completed Open Play sessions are immutable.';
    END IF;

    IF OLD.status = 'cancelled' AND (
        NEW.status IS DISTINCT FROM OLD.status OR
        NEW.title IS DISTINCT FROM OLD.title OR
        NEW.description IS DISTINCT FROM OLD.description OR
        NEW.sport_type IS DISTINCT FROM OLD.sport_type OR
        NEW.skill_level IS DISTINCT FROM OLD.skill_level OR
        NEW.rotation_mode IS DISTINCT FROM OLD.rotation_mode OR
        NEW.winners_stay_consecutive_limit IS DISTINCT FROM OLD.winners_stay_consecutive_limit OR
        NEW.session_date IS DISTINCT FROM OLD.session_date OR
        NEW.start_time IS DISTINCT FROM OLD.start_time OR
        NEW.end_time IS DISTINCT FROM OLD.end_time OR
        NEW.registration_opens_at IS DISTINCT FROM OLD.registration_opens_at OR
        NEW.registration_closes_at IS DISTINCT FROM OLD.registration_closes_at OR
        NEW.price_per_participant IS DISTINCT FROM OLD.price_per_participant OR
        NEW.currency IS DISTINCT FROM OLD.currency OR
        NEW.min_participants IS DISTINCT FROM OLD.min_participants OR
        NEW.max_participants IS DISTINCT FROM OLD.max_participants
    ) THEN
        RAISE EXCEPTION 'Cancelled Open Play sessions cannot be reactivated or rescheduled.';
    END IF;

    -- Strict state machine transitions
    IF OLD.status = 'draft' AND NEW.status NOT IN ('draft', 'published', 'cancelled') THEN
        RAISE EXCEPTION 'Invalid Open Play status transition from draft to %.', NEW.status;
    END IF;

    IF OLD.status = 'published' AND NEW.status NOT IN ('published', 'in_progress', 'completed', 'cancelled') THEN
        RAISE EXCEPTION 'Invalid Open Play status transition from published to %.', NEW.status;
    END IF;

    IF OLD.status = 'in_progress' AND NEW.status NOT IN ('in_progress', 'completed', 'cancelled') THEN
        RAISE EXCEPTION 'Invalid Open Play status transition from in_progress to %.', NEW.status;
    END IF;

    -- Requirement 1: Prevent premature completion even via direct privileged UPDATE
    IF NEW.status = 'completed' AND OLD.status != 'completed' THEN
        IF NEW.end_time > now() THEN
            RAISE EXCEPTION 'Cannot mark Open Play session completed before its scheduled end_time (%). Cancel the session instead if it will not take place.',
                NEW.end_time;
        END IF;
        IF NEW.completed_at IS NULL THEN
            NEW.completed_at := now();
        END IF;
    END IF;

    IF NEW.status = 'cancelled' AND OLD.status != 'cancelled' AND NEW.cancelled_at IS NULL THEN
        NEW.cancelled_at := now();
    END IF;

    -- Publishing invariants (enforced even against direct service_role mutations)
    IF OLD.status = 'draft' AND NEW.status = 'published' THEN
        IF NOT v_fac.is_active THEN
            RAISE EXCEPTION 'Cannot publish Open Play session: Facility is inactive.';
        END IF;

        SELECT s.is_enabled INTO v_is_op_enabled
        FROM public.open_play_settings s
        WHERE s.facility_id = NEW.facility_id;

        IF NOT FOUND OR NOT v_is_op_enabled THEN
            RAISE EXCEPTION 'Open Play is currently disabled for this facility.';
        END IF;

        IF NEW.published_at IS NULL THEN
            NEW.published_at := now();
        END IF;
    END IF;

    IF NEW.status IN ('published', 'in_progress') THEN
        IF NOT EXISTS (
            SELECT 1
            FROM public.open_play_session_courts opsc
            WHERE opsc.session_id = NEW.id
        ) THEN
            RAISE EXCEPTION 'Open Play session cannot be % without at least one assigned court.', NEW.status;
        END IF;

        IF EXISTS (
            SELECT 1
            FROM public.open_play_session_courts opsc
            JOIN public.courts c ON c.id = opsc.court_id
            WHERE opsc.session_id = NEW.id
              AND NOT c.is_enabled
        ) THEN
            RAISE EXCEPTION 'Open Play session cannot be % while an assigned court is disabled.', NEW.status;
        END IF;
    END IF;

    -- Lock financial & sport invariants once participants hold/confirm spots
    v_has_active_registrations := (OLD.confirmed_participants_count + OLD.held_participants_count) > 0;
    IF v_has_active_registrations THEN
        IF NEW.price_per_participant != OLD.price_per_participant OR
           NEW.currency != OLD.currency OR
           lower(trim(NEW.sport_type)) != lower(trim(OLD.sport_type)) THEN
            RAISE EXCEPTION 'Cannot change price, currency, or sport type on an Open Play session with active registrations or holds.';
        END IF;
    END IF;

    -- Validate existing assigned courts remain sport-compatible if sport_type changes
    IF lower(trim(NEW.sport_type)) != lower(trim(OLD.sport_type))
       AND lower(trim(NEW.sport_type)) NOT IN ('all', 'all sports', 'mixed') THEN
        IF EXISTS (
            SELECT 1
            FROM public.open_play_session_courts opsc
            JOIN public.courts c ON c.id = opsc.court_id
            WHERE opsc.session_id = NEW.id
              AND lower(trim(c.sport_type)) != lower(trim(NEW.sport_type))
        ) THEN
            RAISE EXCEPTION 'Cannot change session sport_type to %: one or more assigned courts have an incompatible sport_type.', NEW.sport_type;
        END IF;
    END IF;

    RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.enforce_open_play_session_invariants() FROM PUBLIC, anon, authenticated;

-- Deferred constraint trigger preventing direct DELETE on open_play_session_courts
-- from leaving a published or in_progress session with zero courts at COMMIT,
-- while allowing atomic DELETE + INSERT court swaps inside RPCs/transactions.
CREATE OR REPLACE FUNCTION public.ensure_active_op_session_has_courts()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_status TEXT;
BEGIN
    SELECT status INTO v_status
    FROM public.open_play_sessions
    WHERE id = OLD.session_id;

    IF FOUND AND v_status IN ('published', 'in_progress') THEN
        IF NOT EXISTS (
            SELECT 1
            FROM public.open_play_session_courts
            WHERE session_id = OLD.session_id
        ) THEN
            RAISE EXCEPTION 'Active (%) Open Play session % must retain at least one assigned court.',
                v_status, OLD.session_id;
        END IF;
    END IF;

    RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.ensure_active_op_session_has_courts() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS tr_ensure_active_op_session_has_courts ON public.open_play_session_courts;
CREATE CONSTRAINT TRIGGER tr_ensure_active_op_session_has_courts
    AFTER DELETE ON public.open_play_session_courts
    DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW EXECUTE FUNCTION public.ensure_active_op_session_has_courts();

-- ==============================================================================
-- 4. Update Maintenance Block Trigger to Clean Up Stale Holds Deterministically
-- ==============================================================================
-- Preserves court-first FOR UPDATE lock, expires stale pending holds using the
-- authoritative lifecycle predicate, then validates against active reservations &
-- Open Play allocations.

CREATE OR REPLACE FUNCTION public.validate_block_against_reservations()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
    PERFORM 1 FROM public.courts WHERE id = NEW.court_id FOR UPDATE;

    -- Clean up any expired pending holds on this locked court before checking overlaps
    PERFORM public.expire_court_stale_reservations(ARRAY[NEW.court_id]);

    IF EXISTS (
        SELECT 1
        FROM public.reservations
        WHERE court_id = NEW.court_id
          AND status IN ('confirmed', 'pending')
          AND tstzrange(start_time, end_time, '[)') && tstzrange(NEW.start_time, NEW.end_time, '[)')
    ) THEN
        RAISE EXCEPTION 'Cannot block court: An active or pending reservation already exists during this period.';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM public.court_allocations
        WHERE court_id = NEW.court_id
          AND allocation_type = 'open_play'
          AND (TG_OP = 'INSERT' OR blocked_time_id IS DISTINCT FROM NEW.id)
          AND tstzrange(start_time, end_time, '[)') && tstzrange(NEW.start_time, NEW.end_time, '[)')
    ) THEN
        RAISE EXCEPTION 'Cannot block court: A published Open Play session is already scheduled during this period.';
    END IF;

    RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.validate_block_against_reservations() FROM PUBLIC, anon, authenticated;

-- ==============================================================================
-- 5. Hardened Open Play RPCs (Court-First Lock + Post-Session-Lock Court
--    Revalidation + Feature-Disablement Share-Lock + Stale Hold Cleanup + End Gate)
-- ==============================================================================

-- 5a. Create Open Play session (locks courts FIRST, then facilities/open_play_settings FOR SHARE)
CREATE OR REPLACE FUNCTION public.create_open_play_session(
    p_facility_id UUID,
    p_title TEXT,
    p_sport_type TEXT,
    p_session_date DATE,
    p_start_time TIMESTAMPTZ,
    p_end_time TIMESTAMPTZ,
    p_court_ids UUID[],
    p_price_per_participant NUMERIC(10, 2) DEFAULT 0.00,
    p_currency TEXT DEFAULT 'PHP',
    p_min_participants INT DEFAULT 2,
    p_max_participants INT DEFAULT 16,
    p_skill_level TEXT DEFAULT 'all_levels',
    p_rotation_mode TEXT DEFAULT NULL,
    p_winners_stay_consecutive_limit INT DEFAULT NULL,
    p_registration_opens_at TIMESTAMPTZ DEFAULT NULL,
    p_registration_closes_at TIMESTAMPTZ DEFAULT NULL,
    p_description TEXT DEFAULT NULL,
    p_is_demo BOOLEAN DEFAULT FALSE
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_caller_id UUID;
    v_fac RECORD;
    v_settings RECORD;
    v_dedup_courts UUID[];
    v_locked_count INT;
    v_session public.open_play_sessions%ROWTYPE;
    v_reg_opens TIMESTAMPTZ;
    v_reg_closes TIMESTAMPTZ;
    v_rotation TEXT;
    v_clean_currency TEXT;
BEGIN
    v_caller_id := auth.uid();
    IF v_caller_id IS NULL THEN
        RAISE EXCEPTION 'Authentication required.';
    END IF;

    IF p_facility_id IS NULL OR p_title IS NULL OR p_sport_type IS NULL OR
       p_session_date IS NULL OR p_start_time IS NULL OR p_end_time IS NULL THEN
        RAISE EXCEPTION 'Required Open Play session fields cannot be NULL.';
    END IF;

    IF NOT public.is_facility_staff(p_facility_id, ARRAY['owner', 'admin']) THEN
        RAISE EXCEPTION 'Access denied: Only facility owners and admins can create Open Play sessions.';
    END IF;

    v_clean_currency := upper(trim(COALESCE(p_currency, 'PHP')));
    IF v_clean_currency != 'PHP' THEN
        RAISE EXCEPTION 'Invalid currency "%": Open Play sessions must use PHP.', v_clean_currency;
    END IF;

    IF p_price_per_participant IS NULL OR p_price_per_participant < 0 THEN
        RAISE EXCEPTION 'price_per_participant must be >= 0.';
    END IF;

    IF p_start_time <= now() THEN
        RAISE EXCEPTION 'Open Play session start_time must be in the future.';
    END IF;

    IF p_end_time <= p_start_time THEN
        RAISE EXCEPTION 'Open Play session end_time must be strictly after start_time.';
    END IF;

    IF p_court_ids IS NULL OR cardinality(p_court_ids) = 0 THEN
        RAISE EXCEPTION 'At least one court_id must be assigned to an Open Play session.';
    END IF;

    SELECT ARRAY(
        SELECT DISTINCT cid
        FROM unnest(p_court_ids) AS cid
        WHERE cid IS NOT NULL
        ORDER BY cid
    ) INTO v_dedup_courts;

    IF cardinality(v_dedup_courts) = 0 THEN
        RAISE EXCEPTION 'At least one valid non-NULL court_id is required.';
    END IF;

    -- Consistent locking hierarchy: lock courts in ascending UUID order FIRST
    SELECT COUNT(*) INTO v_locked_count
    FROM (
        SELECT id
        FROM public.courts
        WHERE id = ANY(v_dedup_courts)
          AND facility_id = p_facility_id
        ORDER BY id
        FOR UPDATE
    ) locked_courts;

    IF v_locked_count != cardinality(v_dedup_courts) THEN
        RAISE EXCEPTION 'One or more assigned courts do not exist in facility %.', p_facility_id;
    END IF;

    -- Serialize cleanly against concurrent upsert_open_play_settings() (which locks facilities FOR UPDATE -> open_play_settings)
    SELECT * INTO v_fac
    FROM public.facilities
    WHERE id = p_facility_id AND is_active = true
    FOR SHARE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Facility is inactive or does not exist.';
    END IF;

    SELECT * INTO v_settings
    FROM public.open_play_settings
    WHERE facility_id = p_facility_id
    FOR SHARE;

    IF NOT FOUND OR NOT v_settings.is_enabled THEN
        RAISE EXCEPTION 'Open Play is currently disabled for this facility.';
    END IF;

    v_rotation := COALESCE(NULLIF(trim(p_rotation_mode), ''), v_settings.default_rotation_mode);
    v_reg_opens := COALESCE(p_registration_opens_at, now());
    v_reg_closes := COALESCE(p_registration_closes_at, p_start_time);

    INSERT INTO public.open_play_sessions (
        organization_id,
        facility_id,
        title,
        description,
        sport_type,
        skill_level,
        rotation_mode,
        winners_stay_consecutive_limit,
        session_date,
        start_time,
        end_time,
        registration_opens_at,
        registration_closes_at,
        price_per_participant,
        currency,
        min_participants,
        max_participants,
        status,
        is_demo,
        created_by
    ) VALUES (
        v_fac.organization_id,
        p_facility_id,
        trim(p_title),
        NULLIF(trim(COALESCE(p_description, '')), ''),
        trim(p_sport_type),
        COALESCE(p_skill_level, 'all_levels'),
        v_rotation,
        p_winners_stay_consecutive_limit,
        p_session_date,
        p_start_time,
        p_end_time,
        v_reg_opens,
        v_reg_closes,
        ROUND(p_price_per_participant, 2),
        'PHP',
        p_min_participants,
        p_max_participants,
        'draft',
        COALESCE(p_is_demo, FALSE),
        v_caller_id
    )
    RETURNING * INTO v_session;

    INSERT INTO public.open_play_session_courts (
        session_id, organization_id, facility_id, court_id
    )
    SELECT v_session.id, v_fac.organization_id, p_facility_id, cid
    FROM unnest(v_dedup_courts) AS cid
    ORDER BY cid;

    INSERT INTO public.open_play_audit_events (
        organization_id, facility_id, session_id, actor_user_id, event_type, previous_state, new_state
    ) VALUES (
        v_fac.organization_id,
        p_facility_id,
        v_session.id,
        v_caller_id,
        'session_created',
        NULL,
        to_jsonb(v_session) || jsonb_build_object('court_ids', to_jsonb(v_dedup_courts))
    );

    RETURN jsonb_build_object(
        'success', true,
        'session_id', v_session.id,
        'facility_id', v_session.facility_id,
        'organization_id', v_session.organization_id,
        'status', v_session.status,
        'currency', v_session.currency,
        'court_ids', to_jsonb(v_dedup_courts),
        'start_time', v_session.start_time,
        'end_time', v_session.end_time
    );
END;
$$;

REVOKE ALL ON FUNCTION public.create_open_play_session(
    UUID, TEXT, TEXT, DATE, TIMESTAMPTZ, TIMESTAMPTZ, UUID[], NUMERIC, TEXT, INT, INT, TEXT, TEXT, INT, TIMESTAMPTZ, TIMESTAMPTZ, TEXT, BOOLEAN
) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_open_play_session(
    UUID, TEXT, TEXT, DATE, TIMESTAMPTZ, TIMESTAMPTZ, UUID[], NUMERIC, TEXT, INT, INT, TEXT, TEXT, INT, TIMESTAMPTZ, TIMESTAMPTZ, TEXT, BOOLEAN
) TO authenticated;

-- 5b. Set/replace courts assigned to an Open Play session
CREATE OR REPLACE FUNCTION public.set_open_play_session_courts(
    p_session_id UUID,
    p_court_ids UUID[]
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_caller_id UUID;
    v_meta RECORD;
    v_old_courts UUID[];
    v_current_courts UUID[];
    v_new_courts UUID[];
    v_all_courts UUID[];
    v_locked_count INT;
    v_session public.open_play_sessions%ROWTYPE;
BEGIN
    v_caller_id := auth.uid();
    IF v_caller_id IS NULL THEN
        RAISE EXCEPTION 'Authentication required.';
    END IF;

    IF p_session_id IS NULL THEN
        RAISE EXCEPTION 'Session ID is required.';
    END IF;

    IF p_court_ids IS NULL OR cardinality(p_court_ids) = 0 THEN
        RAISE EXCEPTION 'At least one court_id is required.';
    END IF;

    SELECT id, facility_id, organization_id, status
    INTO v_meta
    FROM public.open_play_sessions
    WHERE id = p_session_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Open Play session not found.';
    END IF;

    IF NOT public.is_facility_staff(v_meta.facility_id, ARRAY['owner', 'admin']) THEN
        RAISE EXCEPTION 'Access denied: Only facility owners and admins can modify Open Play court assignments.';
    END IF;

    SELECT ARRAY(
        SELECT DISTINCT cid
        FROM unnest(p_court_ids) AS cid
        WHERE cid IS NOT NULL
        ORDER BY cid
    ) INTO v_new_courts;

    IF cardinality(v_new_courts) = 0 THEN
        RAISE EXCEPTION 'At least one non-NULL court_id is required.';
    END IF;

    SELECT COALESCE(ARRAY(
        SELECT court_id FROM public.open_play_session_courts
        WHERE session_id = p_session_id
        ORDER BY court_id
    ), ARRAY[]::UUID[]) INTO v_old_courts;

    SELECT ARRAY(
        SELECT DISTINCT cid
        FROM unnest(v_old_courts || v_new_courts) AS cid
        ORDER BY cid
    ) INTO v_all_courts;

    -- Consistent locking hierarchy: Lock ALL old + new courts in ascending UUID order FIRST
    SELECT COUNT(*) INTO v_locked_count
    FROM (
        SELECT id
        FROM public.courts
        WHERE id = ANY(v_all_courts)
          AND facility_id = v_meta.facility_id
        ORDER BY id
        FOR UPDATE
    ) locked_courts;

    IF v_locked_count != cardinality(v_all_courts) THEN
        RAISE EXCEPTION 'One or more courts do not belong to facility %.', v_meta.facility_id;
    END IF;

    -- Lock session SECOND
    SELECT * INTO v_session
    FROM public.open_play_sessions
    WHERE id = p_session_id
    FOR UPDATE;

    -- Revalidate assigned courts AFTER acquiring session lock (no out-of-order court locks!)
    SELECT COALESCE(ARRAY(
        SELECT court_id FROM public.open_play_session_courts
        WHERE session_id = p_session_id
        ORDER BY court_id
    ), ARRAY[]::UUID[]) INTO v_current_courts;

    IF v_current_courts IS DISTINCT FROM v_old_courts THEN
        RAISE EXCEPTION 'Concurrent modification detected: assigned courts for session % changed during lock acquisition. Please retry.',
            p_session_id
            USING ERRCODE = '40001';
    END IF;

    IF v_session.status IN ('completed', 'cancelled') THEN
        RAISE EXCEPTION 'Cannot modify courts on a % Open Play session.', v_session.status;
    END IF;

    -- If active session, clean up stale expired pending holds on newly assigned locked courts
    IF v_session.status IN ('published', 'in_progress') THEN
        PERFORM public.expire_court_stale_reservations(v_new_courts);
    END IF;

    -- Remove courts no longer assigned
    DELETE FROM public.open_play_session_courts
    WHERE session_id = p_session_id
      AND NOT (court_id = ANY(v_new_courts));

    -- Insert newly added courts (triggers enforce sport compatibility & sync court_allocations if published)
    INSERT INTO public.open_play_session_courts (
        session_id, organization_id, facility_id, court_id
    )
    SELECT p_session_id, v_session.organization_id, v_session.facility_id, cid
    FROM unnest(v_new_courts) AS cid
    WHERE NOT EXISTS (
        SELECT 1 FROM public.open_play_session_courts existing
        WHERE existing.session_id = p_session_id AND existing.court_id = cid
    )
    ORDER BY cid;

    INSERT INTO public.open_play_audit_events (
        organization_id, facility_id, session_id, actor_user_id, event_type, previous_state, new_state
    ) VALUES (
        v_session.organization_id,
        v_session.facility_id,
        v_session.id,
        v_caller_id,
        'session_courts_updated',
        jsonb_build_object('court_ids', to_jsonb(v_old_courts)),
        jsonb_build_object('court_ids', to_jsonb(v_new_courts))
    );

    RETURN jsonb_build_object(
        'success', true,
        'session_id', v_session.id,
        'status', v_session.status,
        'court_ids', to_jsonb(v_new_courts)
    );
EXCEPTION
    WHEN exclusion_violation THEN
        RAISE EXCEPTION 'One or more selected courts conflict with an existing reservation, maintenance block, or Open Play session.';
END;
$$;

REVOKE ALL ON FUNCTION public.set_open_play_session_courts(UUID, UUID[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_open_play_session_courts(UUID, UUID[]) TO authenticated;

-- 5c. Update / reschedule Open Play session
CREATE OR REPLACE FUNCTION public.update_open_play_session(
    p_session_id UUID,
    p_title TEXT DEFAULT NULL,
    p_description TEXT DEFAULT NULL,
    p_sport_type TEXT DEFAULT NULL,
    p_skill_level TEXT DEFAULT NULL,
    p_rotation_mode TEXT DEFAULT NULL,
    p_winners_stay_consecutive_limit INT DEFAULT NULL,
    p_session_date DATE DEFAULT NULL,
    p_start_time TIMESTAMPTZ DEFAULT NULL,
    p_end_time TIMESTAMPTZ DEFAULT NULL,
    p_price_per_participant NUMERIC(10, 2) DEFAULT NULL,
    p_min_participants INT DEFAULT NULL,
    p_max_participants INT DEFAULT NULL,
    p_registration_opens_at TIMESTAMPTZ DEFAULT NULL,
    p_registration_closes_at TIMESTAMPTZ DEFAULT NULL,
    p_court_ids UUID[] DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_caller_id UUID;
    v_meta RECORD;
    v_old_courts UUID[];
    v_current_courts UUID[];
    v_target_courts UUID[];
    v_all_courts UUID[];
    v_locked_count INT;
    v_before public.open_play_sessions%ROWTYPE;
    v_after public.open_play_sessions%ROWTYPE;
    v_new_start TIMESTAMPTZ;
    v_new_end TIMESTAMPTZ;
BEGIN
    v_caller_id := auth.uid();
    IF v_caller_id IS NULL THEN
        RAISE EXCEPTION 'Authentication required.';
    END IF;

    IF p_session_id IS NULL THEN
        RAISE EXCEPTION 'Session ID is required.';
    END IF;

    SELECT id, facility_id, organization_id, status
    INTO v_meta
    FROM public.open_play_sessions
    WHERE id = p_session_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Open Play session not found.';
    END IF;

    IF NOT public.is_facility_staff(v_meta.facility_id, ARRAY['owner', 'admin']) THEN
        RAISE EXCEPTION 'Access denied: Only facility owners and admins can update Open Play sessions.';
    END IF;

    SELECT COALESCE(ARRAY(
        SELECT court_id FROM public.open_play_session_courts
        WHERE session_id = p_session_id
        ORDER BY court_id
    ), ARRAY[]::UUID[]) INTO v_old_courts;

    IF p_court_ids IS NOT NULL THEN
        IF cardinality(p_court_ids) = 0 THEN
            RAISE EXCEPTION 'At least one court_id is required when updating assigned courts.';
        END IF;

        SELECT ARRAY(
            SELECT DISTINCT cid FROM unnest(p_court_ids) AS cid WHERE cid IS NOT NULL ORDER BY cid
        ) INTO v_target_courts;

        IF cardinality(v_target_courts) = 0 THEN
            RAISE EXCEPTION 'At least one valid court_id is required.';
        END IF;
    ELSE
        v_target_courts := v_old_courts;
    END IF;

    SELECT ARRAY(
        SELECT DISTINCT cid FROM unnest(v_old_courts || v_target_courts) AS cid ORDER BY cid
    ) INTO v_all_courts;

    -- Lock ALL affected courts in deterministic ascending UUID order FIRST
    IF cardinality(v_all_courts) > 0 THEN
        SELECT COUNT(*) INTO v_locked_count
        FROM (
            SELECT id
            FROM public.courts
            WHERE id = ANY(v_all_courts)
              AND facility_id = v_meta.facility_id
            ORDER BY id
            FOR UPDATE
        ) lc;

        IF v_locked_count != cardinality(v_all_courts) THEN
            RAISE EXCEPTION 'One or more courts do not belong to facility %.', v_meta.facility_id;
        END IF;
    END IF;

    -- Lock session SECOND
    SELECT * INTO v_before
    FROM public.open_play_sessions
    WHERE id = p_session_id
    FOR UPDATE;

    -- Revalidate assigned courts AFTER acquiring session lock
    SELECT COALESCE(ARRAY(
        SELECT court_id FROM public.open_play_session_courts
        WHERE session_id = p_session_id
        ORDER BY court_id
    ), ARRAY[]::UUID[]) INTO v_current_courts;

    IF v_current_courts IS DISTINCT FROM v_old_courts THEN
        RAISE EXCEPTION 'Concurrent modification detected: assigned courts for session % changed during lock acquisition. Please retry.',
            p_session_id
            USING ERRCODE = '40001';
    END IF;

    IF v_before.status IN ('completed', 'cancelled') THEN
        RAISE EXCEPTION 'Cannot update a % Open Play session.', v_before.status;
    END IF;

    v_new_start := COALESCE(p_start_time, v_before.start_time);
    v_new_end   := COALESCE(p_end_time, v_before.end_time);

    IF (p_start_time IS NOT NULL OR p_end_time IS NOT NULL) AND v_new_start <= now() THEN
        RAISE EXCEPTION 'Rescheduled Open Play session start_time must be in the future.';
    END IF;

    -- If active session, expire any stale pending holds on the locked target courts
    IF v_before.status IN ('published', 'in_progress') AND cardinality(v_target_courts) > 0 THEN
        PERFORM public.expire_court_stale_reservations(v_target_courts);
    END IF;

    IF p_court_ids IS NOT NULL THEN
        DELETE FROM public.open_play_session_courts
        WHERE session_id = p_session_id
          AND NOT (court_id = ANY(v_target_courts));
    END IF;

    UPDATE public.open_play_sessions
    SET title = COALESCE(NULLIF(trim(p_title), ''), title),
        description = CASE WHEN p_description IS NOT NULL THEN NULLIF(trim(p_description), '') ELSE description END,
        sport_type = COALESCE(NULLIF(trim(p_sport_type), ''), sport_type),
        skill_level = COALESCE(NULLIF(trim(p_skill_level), ''), skill_level),
        rotation_mode = COALESCE(NULLIF(trim(p_rotation_mode), ''), rotation_mode),
        winners_stay_consecutive_limit = COALESCE(p_winners_stay_consecutive_limit, winners_stay_consecutive_limit),
        session_date = COALESCE(p_session_date, session_date),
        start_time = v_new_start,
        end_time = v_new_end,
        price_per_participant = COALESCE(ROUND(p_price_per_participant, 2), price_per_participant),
        min_participants = COALESCE(p_min_participants, min_participants),
        max_participants = COALESCE(p_max_participants, max_participants),
        registration_opens_at = COALESCE(p_registration_opens_at, registration_opens_at),
        registration_closes_at = COALESCE(p_registration_closes_at, registration_closes_at),
        updated_at = now()
    WHERE id = p_session_id
    RETURNING * INTO v_after;

    IF p_court_ids IS NOT NULL THEN
        INSERT INTO public.open_play_session_courts (
            session_id, organization_id, facility_id, court_id
        )
        SELECT p_session_id, v_after.organization_id, v_after.facility_id, cid
        FROM unnest(v_target_courts) AS cid
        WHERE NOT EXISTS (
            SELECT 1 FROM public.open_play_session_courts existing
            WHERE existing.session_id = p_session_id AND existing.court_id = cid
        )
        ORDER BY cid;
    END IF;

    INSERT INTO public.open_play_audit_events (
        organization_id, facility_id, session_id, actor_user_id, event_type, previous_state, new_state
    ) VALUES (
        v_after.organization_id,
        v_after.facility_id,
        v_after.id,
        v_caller_id,
        'session_updated',
        to_jsonb(v_before) || jsonb_build_object('court_ids', to_jsonb(v_old_courts)),
        to_jsonb(v_after) || jsonb_build_object('court_ids', to_jsonb(v_target_courts))
    );

    RETURN jsonb_build_object(
        'success', true,
        'session_id', v_after.id,
        'status', v_after.status,
        'start_time', v_after.start_time,
        'end_time', v_after.end_time,
        'court_ids', to_jsonb(v_target_courts)
    );
EXCEPTION
    WHEN exclusion_violation THEN
        RAISE EXCEPTION 'Updated schedule or court selection conflicts with an existing reservation, maintenance block, or Open Play session.';
END;
$$;

REVOKE ALL ON FUNCTION public.update_open_play_session(
    UUID, TEXT, TEXT, TEXT, TEXT, TEXT, INT, DATE, TIMESTAMPTZ, TIMESTAMPTZ, NUMERIC, INT, INT, TIMESTAMPTZ, TIMESTAMPTZ, UUID[]
) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_open_play_session(
    UUID, TEXT, TEXT, TEXT, TEXT, TEXT, INT, DATE, TIMESTAMPTZ, TIMESTAMPTZ, NUMERIC, INT, INT, TIMESTAMPTZ, TIMESTAMPTZ, UUID[]
) TO authenticated;

-- 5d. Publish Open Play session
CREATE OR REPLACE FUNCTION public.publish_open_play_session(
    p_session_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_caller_id UUID;
    v_meta RECORD;
    v_court_ids UUID[];
    v_current_courts UUID[];
    v_locked_enabled_count INT;
    v_settings RECORD;
    v_fac RECORD;
    v_before public.open_play_sessions%ROWTYPE;
    v_after public.open_play_sessions%ROWTYPE;
BEGIN
    v_caller_id := auth.uid();
    IF v_caller_id IS NULL THEN
        RAISE EXCEPTION 'Authentication required.';
    END IF;

    IF p_session_id IS NULL THEN
        RAISE EXCEPTION 'Session ID is required.';
    END IF;

    SELECT id, facility_id, organization_id, status
    INTO v_meta
    FROM public.open_play_sessions
    WHERE id = p_session_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Open Play session not found.';
    END IF;

    IF NOT public.is_facility_staff(v_meta.facility_id, ARRAY['owner', 'admin']) THEN
        RAISE EXCEPTION 'Access denied: Only facility owners and admins can publish Open Play sessions.';
    END IF;

    SELECT COALESCE(ARRAY(
        SELECT court_id FROM public.open_play_session_courts
        WHERE session_id = p_session_id
        ORDER BY court_id
    ), ARRAY[]::UUID[]) INTO v_court_ids;

    IF cardinality(v_court_ids) = 0 THEN
        RAISE EXCEPTION 'Cannot publish Open Play session without at least one assigned court.';
    END IF;

    -- Consistent locking hierarchy: Lock assigned Courts FIRST in ascending UUID order
    SELECT COUNT(*) INTO v_locked_enabled_count
    FROM (
        SELECT id
        FROM public.courts
        WHERE id = ANY(v_court_ids)
          AND facility_id = v_meta.facility_id
          AND is_enabled = true
        ORDER BY id
        FOR UPDATE
    ) lc;

    IF v_locked_enabled_count != cardinality(v_court_ids) THEN
        RAISE EXCEPTION 'Cannot publish: One or more assigned courts are missing or disabled.';
    END IF;

    -- Lock Session SECOND
    SELECT * INTO v_before
    FROM public.open_play_sessions
    WHERE id = p_session_id
    FOR UPDATE;

    -- Revalidate assigned courts AFTER acquiring session lock
    SELECT COALESCE(ARRAY(
        SELECT court_id FROM public.open_play_session_courts
        WHERE session_id = p_session_id
        ORDER BY court_id
    ), ARRAY[]::UUID[]) INTO v_current_courts;

    IF v_current_courts IS DISTINCT FROM v_court_ids THEN
        RAISE EXCEPTION 'Concurrent modification detected: assigned courts for session % changed during lock acquisition. Please retry.',
            p_session_id
            USING ERRCODE = '40001';
    END IF;

    IF v_before.status != 'draft' THEN
        RAISE EXCEPTION 'Only draft Open Play sessions can be published. Current status: %', v_before.status;
    END IF;

    IF v_before.start_time <= now() THEN
        RAISE EXCEPTION 'Cannot publish an Open Play session whose start_time is in the past.';
    END IF;

    -- Serialize cleanly against concurrent feature disablement (upsert_open_play_settings)
    SELECT * INTO v_fac
    FROM public.facilities
    WHERE id = v_before.facility_id AND is_active = true
    FOR SHARE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Cannot publish: Facility is inactive.';
    END IF;

    SELECT * INTO v_settings
    FROM public.open_play_settings
    WHERE facility_id = v_before.facility_id
    FOR SHARE;

    IF NOT FOUND OR NOT v_settings.is_enabled THEN
        RAISE EXCEPTION 'Open Play is currently disabled for this facility.';
    END IF;

    -- Clean up any expired pending holds on the locked courts before inserting allocations
    PERFORM public.expire_court_stale_reservations(v_court_ids);

    UPDATE public.open_play_sessions
    SET status = 'published',
        published_at = now(),
        published_by = v_caller_id,
        updated_at = now()
    WHERE id = p_session_id
    RETURNING * INTO v_after;

    INSERT INTO public.open_play_audit_events (
        organization_id, facility_id, session_id, actor_user_id, event_type, previous_state, new_state
    ) VALUES (
        v_after.organization_id,
        v_after.facility_id,
        v_after.id,
        v_caller_id,
        'session_published',
        to_jsonb(v_before),
        to_jsonb(v_after) || jsonb_build_object('court_ids', to_jsonb(v_court_ids))
    );

    RETURN jsonb_build_object(
        'success', true,
        'session_id', v_after.id,
        'status', v_after.status,
        'court_ids', to_jsonb(v_court_ids),
        'published_at', v_after.published_at
    );
EXCEPTION
    WHEN exclusion_violation THEN
        RAISE EXCEPTION 'Cannot publish Open Play session: One or more assigned courts overlap an existing reservation, maintenance block, or Open Play session.';
END;
$$;

REVOKE ALL ON FUNCTION public.publish_open_play_session(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.publish_open_play_session(UUID) TO authenticated;

-- 5e. Start Open Play session
CREATE OR REPLACE FUNCTION public.start_open_play_session(
    p_session_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_caller_id UUID;
    v_meta RECORD;
    v_court_ids UUID[];
    v_current_courts UUID[];
    v_locked_count INT;
    v_before public.open_play_sessions%ROWTYPE;
    v_after public.open_play_sessions%ROWTYPE;
BEGIN
    v_caller_id := auth.uid();
    IF v_caller_id IS NULL THEN
        RAISE EXCEPTION 'Authentication required.';
    END IF;

    IF p_session_id IS NULL THEN
        RAISE EXCEPTION 'Session ID is required.';
    END IF;

    SELECT id, facility_id INTO v_meta
    FROM public.open_play_sessions
    WHERE id = p_session_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Open Play session not found.';
    END IF;

    IF NOT public.is_facility_staff(v_meta.facility_id, ARRAY['owner', 'admin']) THEN
        RAISE EXCEPTION 'Access denied: Only facility owners and admins can start Open Play sessions.';
    END IF;

    SELECT COALESCE(ARRAY(
        SELECT court_id FROM public.open_play_session_courts
        WHERE session_id = p_session_id
        ORDER BY court_id
    ), ARRAY[]::UUID[]) INTO v_court_ids;

    IF cardinality(v_court_ids) > 0 THEN
        SELECT COUNT(*) INTO v_locked_count
        FROM (
            SELECT id
            FROM public.courts
            WHERE id = ANY(v_court_ids)
              AND facility_id = v_meta.facility_id
            ORDER BY id
            FOR UPDATE
        ) lc;
    END IF;

    SELECT * INTO v_before
    FROM public.open_play_sessions
    WHERE id = p_session_id
    FOR UPDATE;

    -- Revalidate assigned courts AFTER acquiring session lock
    SELECT COALESCE(ARRAY(
        SELECT court_id FROM public.open_play_session_courts
        WHERE session_id = p_session_id
        ORDER BY court_id
    ), ARRAY[]::UUID[]) INTO v_current_courts;

    IF v_current_courts IS DISTINCT FROM v_court_ids THEN
        RAISE EXCEPTION 'Concurrent modification detected: assigned courts for session % changed during lock acquisition. Please retry.',
            p_session_id
            USING ERRCODE = '40001';
    END IF;

    IF v_before.status != 'published' THEN
        RAISE EXCEPTION 'Only published Open Play sessions can transition to in_progress. Current status: %', v_before.status;
    END IF;

    UPDATE public.open_play_sessions
    SET status = 'in_progress',
        updated_at = now()
    WHERE id = p_session_id
    RETURNING * INTO v_after;

    INSERT INTO public.open_play_audit_events (
        organization_id, facility_id, session_id, actor_user_id, event_type, previous_state, new_state
    ) VALUES (
        v_after.organization_id, v_after.facility_id, v_after.id, v_caller_id, 'session_started',
        to_jsonb(v_before), to_jsonb(v_after)
    );

    RETURN jsonb_build_object(
        'success', true,
        'session_id', v_after.id,
        'status', v_after.status
    );
END;
$$;

REVOKE ALL ON FUNCTION public.start_open_play_session(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.start_open_play_session(UUID) TO authenticated;

-- 5f. Cancel Open Play session
CREATE OR REPLACE FUNCTION public.cancel_open_play_session(
    p_session_id UUID,
    p_reason TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_caller_id UUID;
    v_meta RECORD;
    v_court_ids UUID[];
    v_current_courts UUID[];
    v_locked_count INT;
    v_before public.open_play_sessions%ROWTYPE;
    v_after public.open_play_sessions%ROWTYPE;
BEGIN
    v_caller_id := auth.uid();
    IF v_caller_id IS NULL THEN
        RAISE EXCEPTION 'Authentication required.';
    END IF;

    IF p_session_id IS NULL THEN
        RAISE EXCEPTION 'Session ID is required.';
    END IF;

    SELECT id, facility_id INTO v_meta
    FROM public.open_play_sessions
    WHERE id = p_session_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Open Play session not found.';
    END IF;

    IF NOT public.is_facility_staff(v_meta.facility_id, ARRAY['owner', 'admin']) THEN
        RAISE EXCEPTION 'Access denied: Only facility owners and admins can cancel Open Play sessions.';
    END IF;

    SELECT COALESCE(ARRAY(
        SELECT court_id FROM public.open_play_session_courts
        WHERE session_id = p_session_id
        ORDER BY court_id
    ), ARRAY[]::UUID[]) INTO v_court_ids;

    IF cardinality(v_court_ids) > 0 THEN
        SELECT COUNT(*) INTO v_locked_count
        FROM (
            SELECT id
            FROM public.courts
            WHERE id = ANY(v_court_ids)
              AND facility_id = v_meta.facility_id
            ORDER BY id
            FOR UPDATE
        ) lc;
    END IF;

    SELECT * INTO v_before
    FROM public.open_play_sessions
    WHERE id = p_session_id
    FOR UPDATE;

    -- Revalidate assigned courts AFTER acquiring session lock
    SELECT COALESCE(ARRAY(
        SELECT court_id FROM public.open_play_session_courts
        WHERE session_id = p_session_id
        ORDER BY court_id
    ), ARRAY[]::UUID[]) INTO v_current_courts;

    IF v_current_courts IS DISTINCT FROM v_court_ids THEN
        RAISE EXCEPTION 'Concurrent modification detected: assigned courts for session % changed during lock acquisition. Please retry.',
            p_session_id
            USING ERRCODE = '40001';
    END IF;

    IF v_before.status IN ('cancelled', 'completed') THEN
        RAISE EXCEPTION 'Cannot cancel an Open Play session that is already %.', v_before.status;
    END IF;

    UPDATE public.open_play_sessions
    SET status = 'cancelled',
        cancelled_at = now(),
        cancelled_by = v_caller_id,
        cancellation_reason = NULLIF(trim(COALESCE(p_reason, '')), ''),
        updated_at = now()
    WHERE id = p_session_id
    RETURNING * INTO v_after;

    INSERT INTO public.open_play_audit_events (
        organization_id, facility_id, session_id, actor_user_id, event_type, previous_state, new_state, reason
    ) VALUES (
        v_after.organization_id,
        v_after.facility_id,
        v_after.id,
        v_caller_id,
        'session_cancelled',
        to_jsonb(v_before),
        to_jsonb(v_after),
        v_after.cancellation_reason
    );

    RETURN jsonb_build_object(
        'success', true,
        'session_id', v_after.id,
        'status', v_after.status,
        'cancelled_at', v_after.cancelled_at
    );
END;
$$;

REVOKE ALL ON FUNCTION public.cancel_open_play_session(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cancel_open_play_session(UUID, TEXT) TO authenticated;

-- 5g. Complete Open Play session (strictly after scheduled end_time; preserves allocations on reject)
CREATE OR REPLACE FUNCTION public.complete_open_play_session(
    p_session_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_caller_id UUID;
    v_meta RECORD;
    v_court_ids UUID[];
    v_current_courts UUID[];
    v_locked_count INT;
    v_before public.open_play_sessions%ROWTYPE;
    v_after public.open_play_sessions%ROWTYPE;
BEGIN
    v_caller_id := auth.uid();
    IF v_caller_id IS NULL THEN
        RAISE EXCEPTION 'Authentication required.';
    END IF;

    IF p_session_id IS NULL THEN
        RAISE EXCEPTION 'Session ID is required.';
    END IF;

    SELECT id, facility_id INTO v_meta
    FROM public.open_play_sessions
    WHERE id = p_session_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Open Play session not found.';
    END IF;

    IF NOT public.is_facility_staff(v_meta.facility_id, ARRAY['owner', 'admin']) THEN
        RAISE EXCEPTION 'Access denied: Only facility owners and admins can complete Open Play sessions.';
    END IF;

    SELECT COALESCE(ARRAY(
        SELECT court_id FROM public.open_play_session_courts
        WHERE session_id = p_session_id
        ORDER BY court_id
    ), ARRAY[]::UUID[]) INTO v_court_ids;

    IF cardinality(v_court_ids) > 0 THEN
        SELECT COUNT(*) INTO v_locked_count
        FROM (
            SELECT id
            FROM public.courts
            WHERE id = ANY(v_court_ids)
              AND facility_id = v_meta.facility_id
            ORDER BY id
            FOR UPDATE
        ) lc;
    END IF;

    SELECT * INTO v_before
    FROM public.open_play_sessions
    WHERE id = p_session_id
    FOR UPDATE;

    -- Revalidate assigned courts AFTER acquiring session lock
    SELECT COALESCE(ARRAY(
        SELECT court_id FROM public.open_play_session_courts
        WHERE session_id = p_session_id
        ORDER BY court_id
    ), ARRAY[]::UUID[]) INTO v_current_courts;

    IF v_current_courts IS DISTINCT FROM v_court_ids THEN
        RAISE EXCEPTION 'Concurrent modification detected: assigned courts for session % changed during lock acquisition. Please retry.',
            p_session_id
            USING ERRCODE = '40001';
    END IF;

    IF v_before.status NOT IN ('published', 'in_progress') THEN
        RAISE EXCEPTION 'Only published or in_progress Open Play sessions can be completed. Current status: %', v_before.status;
    END IF;

    IF v_before.end_time > now() THEN
        RAISE EXCEPTION 'Cannot complete Open Play session before its scheduled ending time (%). Cancel the session instead if it will not take place.',
            v_before.end_time;
    END IF;

    UPDATE public.open_play_sessions
    SET status = 'completed',
        completed_at = now(),
        completed_by = v_caller_id,
        updated_at = now()
    WHERE id = p_session_id
    RETURNING * INTO v_after;

    INSERT INTO public.open_play_audit_events (
        organization_id, facility_id, session_id, actor_user_id, event_type, previous_state, new_state
    ) VALUES (
        v_after.organization_id,
        v_after.facility_id,
        v_after.id,
        v_caller_id,
        'session_completed',
        to_jsonb(v_before),
        to_jsonb(v_after)
    );

    RETURN jsonb_build_object(
        'success', true,
        'session_id', v_after.id,
        'status', v_after.status,
        'completed_at', v_after.completed_at
    );
END;
$$;

REVOKE ALL ON FUNCTION public.complete_open_play_session(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.complete_open_play_session(UUID) TO authenticated;

-- ==============================================================================
-- 6. Post-Corrections Allocation Parity Verification
-- ==============================================================================

DO $$
DECLARE
    v_res_mismatch BIGINT;
    v_op_mismatch BIGINT;
    v_blk_mismatch BIGINT;
BEGIN
    SELECT COUNT(*) INTO v_res_mismatch
    FROM public.reservations r
    LEFT JOIN public.court_allocations ca ON ca.reservation_id = r.id
    WHERE (r.status IN ('confirmed', 'pending') AND (
            ca.id IS NULL OR
            ca.court_id != r.court_id OR
            ca.facility_id != r.facility_id OR
            ca.start_time != r.start_time OR
            ca.end_time != r.end_time
          ))
       OR (r.status NOT IN ('confirmed', 'pending') AND ca.id IS NOT NULL);

    IF v_res_mismatch > 0 THEN
        RAISE EXCEPTION 'Migration 007B verification failed: % reservation allocation mismatch(es).', v_res_mismatch;
    END IF;

    SELECT COUNT(*) INTO v_blk_mismatch
    FROM public.court_blocked_times b
    LEFT JOIN public.court_allocations ca ON ca.blocked_time_id = b.id
    WHERE ca.id IS NULL
       OR ca.court_id != b.court_id
       OR ca.facility_id != b.facility_id
       OR ca.start_time != b.start_time
       OR ca.end_time != b.end_time;

    IF v_blk_mismatch > 0 THEN
        RAISE EXCEPTION 'Migration 007B verification failed: % blocked-time allocation mismatch(es).', v_blk_mismatch;
    END IF;

    SELECT COUNT(*) INTO v_op_mismatch
    FROM public.open_play_session_courts opsc
    JOIN public.open_play_sessions ops ON ops.id = opsc.session_id
    LEFT JOIN public.court_allocations ca ON ca.open_play_session_court_id = opsc.id
    WHERE (ops.status IN ('published', 'in_progress') AND (
            ca.id IS NULL OR
            ca.court_id != opsc.court_id OR
            ca.facility_id != opsc.facility_id OR
            ca.start_time != ops.start_time OR
            ca.end_time != ops.end_time
          ))
       OR (ops.status NOT IN ('published', 'in_progress') AND ca.id IS NOT NULL);

    IF v_op_mismatch > 0 THEN
        RAISE EXCEPTION 'Migration 007B verification failed: % Open Play allocation mismatch(es).', v_op_mismatch;
    END IF;
END $$;

COMMIT;
