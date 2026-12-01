-- ==============================================================================
-- LockaCourt — Database Schema Migration
-- Migration: 007a_open_play_core_and_court_allocations.sql
-- Stage: Open Play Integration — Stage 2 (Core Database, Security & Unified Conflict Engine)
--
-- SCOPE:
--   1. Preflight integrity checks, composite relational constraints, and expired hold cleanup
--   2. Open Play configuration, session, court assignment, and immutable audit tables:
--      - public.open_play_settings (disabled by default for all existing & future facilities)
--      - public.open_play_sessions (strict PHP currency, capacities, rotation modes, lifecycle)
--      - public.open_play_session_courts (tenant-consistent court mappings & sport checks)
--      - public.court_allocations (unified GiST exclusion engine across reservations, blocks, Open Play)
--      - public.open_play_audit_events (append-only, immutable audit trail)
--   3. Transaction-safe backfill of active reservations and court maintenance blocks
--      into court_allocations + post-backfill verification inside the migration transaction
--   4. Lifecycle synchronization triggers keeping court_allocations strictly 1:1 with:
--      - reservations (status IN ('pending', 'confirmed'))
--      - court_blocked_times (all rows)
--      - open_play_sessions + open_play_session_courts (status IN ('published', 'in_progress'))
--   5. Backward-compatible get_court_busy_slots(UUID, DATE) reflecting reservations,
--      unexpired pending holds, maintenance blocks, and active Open Play allocations
--   6. Hardened SECURITY DEFINER RPCs enforcing owner/admin RBAC, deterministic
--      court-first locking order (courts ORDER BY id -> session -> allocations),
--      operating hours, timezone validity, sport compatibility, and demo isolation.
--
-- LOCKING / DEPLOYMENT NOTE:
--   During migration execution inside a single transaction, this migration acquires
--   SHARE ROW EXCLUSIVE locks on public.reservations and public.court_blocked_times
--   to guarantee zero concurrent mutations between preflight checks, backfill, and
--   trigger activation.
-- ==============================================================================

BEGIN;

-- ==============================================================================
-- 1. Acquire Table Locks & Ensure Composite Parent Constraints
-- ==============================================================================

LOCK TABLE public.reservations, public.court_blocked_times IN SHARE ROW EXCLUSIVE MODE;

DO $$
BEGIN
    -- Facilities: (id, organization_id) — added in 005, verify idempotently
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint c
        JOIN pg_class t ON t.oid = c.conrelid
        JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = 'public'
          AND t.relname = 'facilities'
          AND c.contype IN ('u', 'p')
          AND pg_get_constraintdef(c.oid) ~ 'UNIQUE \(id, organization_id\)'
    ) THEN
        ALTER TABLE public.facilities
            ADD CONSTRAINT uq_facility_org UNIQUE (id, organization_id);
    END IF;

    -- Courts: (id, facility_id) — added in 001, verify idempotently
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint c
        JOIN pg_class t ON t.oid = c.conrelid
        JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = 'public'
          AND t.relname = 'courts'
          AND c.contype IN ('u', 'p')
          AND pg_get_constraintdef(c.oid) ~ 'UNIQUE \(id, facility_id\)'
    ) THEN
        ALTER TABLE public.courts
            ADD CONSTRAINT uq_court_id_facility_id UNIQUE (id, facility_id);
    END IF;

END $$;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint c
        JOIN pg_class t ON t.oid = c.conrelid
        JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = 'public'
          AND t.relname = 'reservations'
          AND c.conname = 'uq_reservation_id_facility_court'
    ) THEN
        ALTER TABLE public.reservations
            ADD CONSTRAINT uq_reservation_id_facility_court UNIQUE (id, facility_id, court_id);
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint c
        JOIN pg_class t ON t.oid = c.conrelid
        JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = 'public'
          AND t.relname = 'court_blocked_times'
          AND c.conname = 'uq_blocked_id_facility_court'
    ) THEN
        ALTER TABLE public.court_blocked_times
            ADD CONSTRAINT uq_blocked_id_facility_court UNIQUE (id, facility_id, court_id);
    END IF;
END $$;

-- ==============================================================================
-- 2. Preflight Data Integrity Checks & Lifecycle Hold Cleanup
-- ==============================================================================

DO $$
DECLARE
    v_invalid_tz TEXT;
    v_conflict_summary TEXT;
BEGIN
    -- 2a. Verify all facilities use valid IANA timezone names
    SELECT string_agg(id::text || ' (' || COALESCE(timezone, 'NULL') || ')', ', ')
    INTO v_invalid_tz
    FROM public.facilities f
    WHERE f.timezone IS NULL
       OR trim(f.timezone) = ''
       OR NOT EXISTS (
           SELECT 1 FROM pg_timezone_names tz WHERE tz.name = f.timezone
       );

    IF v_invalid_tz IS NOT NULL THEN
        RAISE EXCEPTION 'Migration 007A aborted: Invalid facility timezone(s) detected: %', v_invalid_tz;
    END IF;

    -- 2b. Expire stale pending holds strictly according to existing lifecycle rules
    UPDATE public.reservations
    SET status = 'expired',
        updated_at = now()
    WHERE status = 'pending'
      AND hold_expires_at IS NOT NULL
      AND hold_expires_at <= now();

    -- 2c. Detect overlapping active reservations on the same court (abort without silent deletion)
    SELECT string_agg(
        format('[res %s (%s) <-> res %s (%s) on court %s]',
            r1.id, r1.reference_code, r2.id, r2.reference_code, r1.court_id),
        '; '
    )
    INTO v_conflict_summary
    FROM public.reservations r1
    JOIN public.reservations r2
      ON r1.court_id = r2.court_id
     AND r1.id < r2.id
     AND tstzrange(r1.start_time, r1.end_time, '[)') && tstzrange(r2.start_time, r2.end_time, '[)')
    WHERE r1.status IN ('confirmed', 'pending')
      AND r2.status IN ('confirmed', 'pending');

    IF v_conflict_summary IS NOT NULL THEN
        RAISE EXCEPTION 'Migration 007A aborted: Overlapping active reservations exist: %', v_conflict_summary;
    END IF;

    -- 2d. Detect overlapping maintenance blocks on the same court
    SELECT string_agg(
        format('[block %s <-> block %s on court %s]', b1.id, b2.id, b1.court_id),
        '; '
    )
    INTO v_conflict_summary
    FROM public.court_blocked_times b1
    JOIN public.court_blocked_times b2
      ON b1.court_id = b2.court_id
     AND b1.id < b2.id
     AND tstzrange(b1.start_time, b1.end_time, '[)') && tstzrange(b2.start_time, b2.end_time, '[)');

    IF v_conflict_summary IS NOT NULL THEN
        RAISE EXCEPTION 'Migration 007A aborted: Overlapping court maintenance blocks exist: %', v_conflict_summary;
    END IF;

    -- 2e. Detect overlaps between active reservations and court maintenance blocks
    SELECT string_agg(
        format('[res %s (%s, %s) <-> block %s on court %s]',
            r.id, r.reference_code, r.status, b.id, r.court_id),
        '; '
    )
    INTO v_conflict_summary
    FROM public.reservations r
    JOIN public.court_blocked_times b
      ON b.court_id = r.court_id
     AND tstzrange(r.start_time, r.end_time, '[)') && tstzrange(b.start_time, b.end_time, '[)')
    WHERE r.status IN ('confirmed', 'pending');

    IF v_conflict_summary IS NOT NULL THEN
        RAISE EXCEPTION 'Migration 007A aborted: Active/pending reservations overlap maintenance blocks: %', v_conflict_summary;
    END IF;
END $$;

-- ==============================================================================
-- 3. Open Play Settings Table (Per-Facility Feature Toggle & Defaults)
-- ==============================================================================

CREATE TABLE IF NOT EXISTS public.open_play_settings (
    facility_id UUID PRIMARY KEY,
    organization_id UUID NOT NULL,
    is_enabled BOOLEAN NOT NULL DEFAULT FALSE,
    default_rotation_mode TEXT NOT NULL DEFAULT 'four_in_four_out'
        CHECK (default_rotation_mode IN (
            'four_in_four_out',
            'winners_stay',
            'paddle_rack',
            'manual',
            'skill_matched',
            'king_of_the_court',
            'round_robin'
        )),
    default_hold_minutes INT NOT NULL DEFAULT 15
        CHECK (default_hold_minutes BETWEEN 5 AND 60),
    winners_stay_consecutive_limit INT NOT NULL DEFAULT 2
        CHECK (winners_stay_consecutive_limit BETWEEN 1 AND 10),
    updated_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT fk_open_play_settings_facility_org
        FOREIGN KEY (facility_id, organization_id)
        REFERENCES public.facilities(id, organization_id) ON DELETE CASCADE
);

COMMENT ON TABLE public.open_play_settings IS 'Per-facility Open Play enablement and rotation defaults. Strictly disabled by default.';

CREATE INDEX IF NOT EXISTS idx_open_play_settings_org
    ON public.open_play_settings (organization_id, is_enabled);

-- Prevent changing facility_id / organization_id on open_play_settings
CREATE OR REPLACE FUNCTION public.prevent_open_play_settings_relocation()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
    IF NEW.facility_id != OLD.facility_id OR NEW.organization_id != OLD.organization_id THEN
        RAISE EXCEPTION 'Moving Open Play settings between facilities or organizations is prohibited.';
    END IF;
    RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.prevent_open_play_settings_relocation() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS tr_prevent_open_play_settings_relocation ON public.open_play_settings;
CREATE TRIGGER tr_prevent_open_play_settings_relocation
    BEFORE UPDATE ON public.open_play_settings
    FOR EACH ROW EXECUTE FUNCTION public.prevent_open_play_settings_relocation();

DROP TRIGGER IF EXISTS tr_open_play_settings_updated_at ON public.open_play_settings;
CREATE TRIGGER tr_open_play_settings_updated_at
    BEFORE UPDATE ON public.open_play_settings
    FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

-- Backfill disabled settings row for every existing facility
INSERT INTO public.open_play_settings (facility_id, organization_id, is_enabled)
SELECT f.id, f.organization_id, FALSE
FROM public.facilities f
ON CONFLICT (facility_id) DO NOTHING;

-- Automatically initialize disabled Open Play settings for newly created facilities
CREATE OR REPLACE FUNCTION public.init_facility_open_play_settings()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
    INSERT INTO public.open_play_settings (facility_id, organization_id, is_enabled)
    VALUES (NEW.id, NEW.organization_id, FALSE)
    ON CONFLICT (facility_id) DO NOTHING;
    RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.init_facility_open_play_settings() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS tr_init_facility_open_play_settings ON public.facilities;
CREATE TRIGGER tr_init_facility_open_play_settings
    AFTER INSERT ON public.facilities
    FOR EACH ROW EXECUTE FUNCTION public.init_facility_open_play_settings();

-- ==============================================================================
-- 4. Open Play Sessions Table
-- ==============================================================================

CREATE TABLE IF NOT EXISTS public.open_play_sessions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL,
    facility_id UUID NOT NULL,
    title TEXT NOT NULL CHECK (char_length(trim(title)) BETWEEN 2 AND 120),
    description TEXT CHECK (description IS NULL OR char_length(description) <= 1000),
    sport_type TEXT NOT NULL CHECK (char_length(trim(sport_type)) BETWEEN 2 AND 50),
    skill_level TEXT NOT NULL DEFAULT 'all_levels'
        CHECK (skill_level IN ('all_levels', 'beginner', 'intermediate', 'advanced', 'competitive')),
    rotation_mode TEXT NOT NULL DEFAULT 'four_in_four_out'
        CHECK (rotation_mode IN (
            'four_in_four_out',
            'winners_stay',
            'paddle_rack',
            'manual',
            'skill_matched',
            'king_of_the_court',
            'round_robin'
        )),
    winners_stay_consecutive_limit INT NULL
        CHECK (winners_stay_consecutive_limit IS NULL OR winners_stay_consecutive_limit BETWEEN 1 AND 10),
    session_date DATE NOT NULL,
    start_time TIMESTAMPTZ NOT NULL,
    end_time TIMESTAMPTZ NOT NULL,
    registration_opens_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    registration_closes_at TIMESTAMPTZ NOT NULL,
    price_per_participant NUMERIC(10, 2) NOT NULL DEFAULT 0.00
        CHECK (price_per_participant >= 0),
    currency TEXT NOT NULL DEFAULT 'PHP'
        CHECK (currency = 'PHP'),
    min_participants INT NOT NULL DEFAULT 2
        CHECK (min_participants >= 1),
    max_participants INT NOT NULL DEFAULT 16
        CHECK (max_participants >= min_participants AND max_participants <= 200),
    confirmed_participants_count INT NOT NULL DEFAULT 0
        CHECK (confirmed_participants_count >= 0),
    held_participants_count INT NOT NULL DEFAULT 0
        CHECK (held_participants_count >= 0),
    status TEXT NOT NULL DEFAULT 'draft'
        CHECK (status IN ('draft', 'published', 'in_progress', 'completed', 'cancelled')),
    is_demo BOOLEAN NOT NULL DEFAULT FALSE,
    series_id UUID NULL,
    published_at TIMESTAMPTZ,
    published_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    cancelled_at TIMESTAMPTZ,
    cancelled_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    cancellation_reason TEXT CHECK (cancellation_reason IS NULL OR char_length(cancellation_reason) <= 500),
    completed_at TIMESTAMPTZ,
    completed_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT chk_open_play_session_time_order CHECK (end_time > start_time),
    CONSTRAINT chk_open_play_registration_window CHECK (
        registration_closes_at >= registration_opens_at AND registration_closes_at <= end_time
    ),
    CONSTRAINT chk_open_play_capacity_in_bounds CHECK (
        confirmed_participants_count + held_participants_count <= max_participants
    ),
    CONSTRAINT uq_open_play_session_id_fac_org UNIQUE (id, facility_id, organization_id),
    CONSTRAINT fk_open_play_session_facility_org
        FOREIGN KEY (facility_id, organization_id)
        REFERENCES public.facilities(id, organization_id) ON DELETE RESTRICT
);

COMMENT ON TABLE public.open_play_sessions IS 'Open Play sessions hosted at a facility using shared court allocations.';

CREATE INDEX IF NOT EXISTS idx_open_play_sessions_facility_date
    ON public.open_play_sessions (facility_id, session_date, status);
CREATE INDEX IF NOT EXISTS idx_open_play_sessions_org_status
    ON public.open_play_sessions (organization_id, status, start_time);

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

    -- Demo / Production isolation
    IF NEW.is_demo IS DISTINCT FROM v_fac.is_demo THEN
        RAISE EXCEPTION 'Demo isolation violation: session is_demo (%) must match facility is_demo (%).',
            NEW.is_demo, v_fac.is_demo;
    END IF;

    -- Verify timezone & operating hours against facility configuration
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

    IF TG_OP = 'UPDATE' THEN
        IF NEW.facility_id != OLD.facility_id OR
           NEW.organization_id != OLD.organization_id OR
           NEW.is_demo != OLD.is_demo THEN
            RAISE EXCEPTION 'Transferring an Open Play session across facilities, organizations, or demo boundaries is prohibited.';
        END IF;

        -- Enforce strict status state machine
        IF OLD.status = 'completed' AND (
            NEW.status != 'completed' OR
            NEW.start_time != OLD.start_time OR
            NEW.end_time != OLD.end_time OR
            NEW.price_per_participant != OLD.price_per_participant
        ) THEN
            RAISE EXCEPTION 'Completed Open Play sessions are immutable.';
        END IF;

        IF OLD.status = 'cancelled' AND (
            NEW.status != 'cancelled' OR
            NEW.start_time != OLD.start_time OR
            NEW.end_time != OLD.end_time OR
            NEW.price_per_participant != OLD.price_per_participant
        ) THEN
            RAISE EXCEPTION 'Cancelled Open Play sessions cannot be reactivated or rescheduled.';
        END IF;

        IF OLD.status = 'draft' AND NEW.status NOT IN ('draft', 'published', 'cancelled') THEN
            RAISE EXCEPTION 'Invalid Open Play status transition from draft to %.', NEW.status;
        END IF;

        IF OLD.status = 'published' AND NEW.status NOT IN ('published', 'in_progress', 'completed', 'cancelled') THEN
            RAISE EXCEPTION 'Invalid Open Play status transition from published to %.', NEW.status;
        END IF;

        IF OLD.status = 'in_progress' AND NEW.status NOT IN ('in_progress', 'completed', 'cancelled') THEN
            RAISE EXCEPTION 'Invalid Open Play status transition from in_progress to %.', NEW.status;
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
    END IF;

    RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.enforce_open_play_session_invariants() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS tr_enforce_open_play_session_invariants ON public.open_play_sessions;
CREATE TRIGGER tr_enforce_open_play_session_invariants
    BEFORE INSERT OR UPDATE ON public.open_play_sessions
    FOR EACH ROW EXECUTE FUNCTION public.enforce_open_play_session_invariants();

DROP TRIGGER IF EXISTS tr_open_play_sessions_updated_at ON public.open_play_sessions;
CREATE TRIGGER tr_open_play_sessions_updated_at
    BEFORE UPDATE ON public.open_play_sessions
    FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

-- ==============================================================================
-- 5. Open Play Session Court Mappings
-- ==============================================================================

CREATE TABLE IF NOT EXISTS public.open_play_session_courts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    session_id UUID NOT NULL,
    organization_id UUID NOT NULL,
    facility_id UUID NOT NULL,
    court_id UUID NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT uq_open_play_session_court UNIQUE (session_id, court_id),
    CONSTRAINT uq_opsc_full UNIQUE (id, facility_id, organization_id, court_id),
    CONSTRAINT fk_opsc_session
        FOREIGN KEY (session_id, facility_id, organization_id)
        REFERENCES public.open_play_sessions(id, facility_id, organization_id) ON DELETE CASCADE,
    CONSTRAINT fk_opsc_court
        FOREIGN KEY (court_id, facility_id)
        REFERENCES public.courts(id, facility_id) ON DELETE RESTRICT
);

COMMENT ON TABLE public.open_play_session_courts IS 'Assigns one or more same-facility courts to an Open Play session.';

CREATE INDEX IF NOT EXISTS idx_open_play_session_courts_court
    ON public.open_play_session_courts (court_id, session_id);

CREATE OR REPLACE FUNCTION public.enforce_opsc_invariants()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_session RECORD;
    v_court RECORD;
BEGIN
    IF TG_OP = 'UPDATE' THEN
        RAISE EXCEPTION 'Direct UPDATE on open_play_session_courts is prohibited. Replace court assignments cleanly via DELETE and INSERT.';
    END IF;

    SELECT id, facility_id, organization_id, sport_type, status
    INTO v_session
    FROM public.open_play_sessions
    WHERE id = NEW.session_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Referenced Open Play session % does not exist.', NEW.session_id;
    END IF;

    IF v_session.status IN ('completed', 'cancelled') THEN
        RAISE EXCEPTION 'Cannot assign courts to a % Open Play session.', v_session.status;
    END IF;

    SELECT id, facility_id, sport_type, is_enabled, name
    INTO v_court
    FROM public.courts
    WHERE id = NEW.court_id AND facility_id = NEW.facility_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Court % does not belong to facility %.', NEW.court_id, NEW.facility_id;
    END IF;

    IF NOT v_court.is_enabled THEN
        RAISE EXCEPTION 'Court % is disabled and cannot be assigned to an Open Play session.', v_court.name;
    END IF;

    IF lower(trim(v_session.sport_type)) NOT IN ('all', 'all sports', 'mixed')
       AND lower(trim(v_court.sport_type)) != lower(trim(v_session.sport_type)) THEN
        RAISE EXCEPTION 'Court "%" sport type (%) is incompatible with Open Play session sport (%).',
            v_court.name, v_court.sport_type, v_session.sport_type;
    END IF;

    RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.enforce_opsc_invariants() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS tr_enforce_opsc_invariants ON public.open_play_session_courts;
CREATE TRIGGER tr_enforce_opsc_invariants
    BEFORE INSERT OR UPDATE ON public.open_play_session_courts
    FOR EACH ROW EXECUTE FUNCTION public.enforce_opsc_invariants();

-- ==============================================================================
-- 6. Unified Court Conflict Engine: public.court_allocations
-- ==============================================================================

CREATE TABLE IF NOT EXISTS public.court_allocations (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL,
    facility_id UUID NOT NULL,
    court_id UUID NOT NULL,
    allocation_type TEXT NOT NULL
        CHECK (allocation_type IN ('reservation', 'open_play', 'blocked')),
    reservation_id UUID NULL UNIQUE,
    open_play_session_court_id UUID NULL UNIQUE,
    blocked_time_id UUID NULL UNIQUE,
    start_time TIMESTAMPTZ NOT NULL,
    end_time TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT chk_court_allocation_time_order CHECK (end_time > start_time),
    CONSTRAINT chk_court_allocation_single_source CHECK (
        (allocation_type = 'reservation' AND reservation_id IS NOT NULL AND open_play_session_court_id IS NULL AND blocked_time_id IS NULL) OR
        (allocation_type = 'open_play'   AND open_play_session_court_id IS NOT NULL AND reservation_id IS NULL AND blocked_time_id IS NULL) OR
        (allocation_type = 'blocked'     AND blocked_time_id IS NOT NULL AND reservation_id IS NULL AND open_play_session_court_id IS NULL)
    ),
    CONSTRAINT fk_ca_facility_org
        FOREIGN KEY (facility_id, organization_id)
        REFERENCES public.facilities(id, organization_id) ON DELETE CASCADE,
    CONSTRAINT fk_ca_court_facility
        FOREIGN KEY (court_id, facility_id)
        REFERENCES public.courts(id, facility_id) ON DELETE CASCADE,
    CONSTRAINT fk_ca_reservation
        FOREIGN KEY (reservation_id, facility_id, court_id)
        REFERENCES public.reservations(id, facility_id, court_id) ON DELETE CASCADE,
    CONSTRAINT fk_ca_opsc
        FOREIGN KEY (open_play_session_court_id, facility_id, organization_id, court_id)
        REFERENCES public.open_play_session_courts(id, facility_id, organization_id, court_id) ON DELETE CASCADE,
    CONSTRAINT fk_ca_blocked
        FOREIGN KEY (blocked_time_id, facility_id, court_id)
        REFERENCES public.court_blocked_times(id, facility_id, court_id) ON DELETE CASCADE
);

COMMENT ON TABLE public.court_allocations IS 'Unified physical court time-slot conflict engine across reservations, maintenance blocks, and Open Play.';

ALTER TABLE public.court_allocations
    DROP CONSTRAINT IF EXISTS prevent_overlapping_court_allocations;

ALTER TABLE public.court_allocations
    ADD CONSTRAINT prevent_overlapping_court_allocations
    EXCLUDE USING gist (
        court_id WITH =,
        tstzrange(start_time, end_time, '[)') WITH &&
    );

CREATE INDEX IF NOT EXISTS idx_court_allocations_facility_time
    ON public.court_allocations (facility_id, start_time, end_time);
CREATE INDEX IF NOT EXISTS idx_court_allocations_type
    ON public.court_allocations (allocation_type, facility_id);

DROP TRIGGER IF EXISTS tr_court_allocations_updated_at ON public.court_allocations;
CREATE TRIGGER tr_court_allocations_updated_at
    BEFORE UPDATE ON public.court_allocations
    FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

-- ==============================================================================
-- 7. Backfill Existing Reservations & Maintenance Blocks + Reconcile
-- ==============================================================================

INSERT INTO public.court_allocations (
    organization_id,
    facility_id,
    court_id,
    allocation_type,
    reservation_id,
    start_time,
    end_time
)
SELECT
    f.organization_id,
    r.facility_id,
    r.court_id,
    'reservation',
    r.id,
    r.start_time,
    r.end_time
FROM public.reservations r
JOIN public.facilities f ON f.id = r.facility_id
WHERE r.status IN ('confirmed', 'pending');

INSERT INTO public.court_allocations (
    organization_id,
    facility_id,
    court_id,
    allocation_type,
    blocked_time_id,
    start_time,
    end_time
)
SELECT
    f.organization_id,
    b.facility_id,
    b.court_id,
    'blocked',
    b.id,
    b.start_time,
    b.end_time
FROM public.court_blocked_times b
JOIN public.facilities f ON f.id = b.facility_id;

-- Post-backfill reconciliation verification (abort migration if any drift exists)
DO $$
DECLARE
    v_res_expected BIGINT;
    v_res_actual BIGINT;
    v_blk_expected BIGINT;
    v_blk_actual BIGINT;
    v_mismatch BIGINT;
BEGIN
    SELECT COUNT(*) INTO v_res_expected
    FROM public.reservations
    WHERE status IN ('confirmed', 'pending');

    SELECT COUNT(*) INTO v_res_actual
    FROM public.court_allocations
    WHERE allocation_type = 'reservation';

    SELECT COUNT(*) INTO v_blk_expected
    FROM public.court_blocked_times;

    SELECT COUNT(*) INTO v_blk_actual
    FROM public.court_allocations
    WHERE allocation_type = 'blocked';

    IF v_res_expected != v_res_actual OR v_blk_expected != v_blk_actual THEN
        RAISE EXCEPTION 'Migration 007A backfill count mismatch: res(% vs %), blocks(% vs %).',
            v_res_expected, v_res_actual, v_blk_expected, v_blk_actual;
    END IF;

    SELECT COUNT(*) INTO v_mismatch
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

    IF v_mismatch > 0 THEN
        RAISE EXCEPTION 'Migration 007A backfill reconciliation failed: % reservation allocation mismatch(es).', v_mismatch;
    END IF;
END $$;

-- ==============================================================================
-- 8. Guard Direct Writes & Attach Lifecycle Sync Triggers
-- ==============================================================================

-- Protect court_allocations against direct un-triggered INSERT/UPDATE/DELETE
-- (Uses kernel-maintained pg_trigger_depth() which cannot be spoofed via session GUCs.)
CREATE OR REPLACE FUNCTION public.guard_court_allocations_direct_writes()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
    v_parent_still_active BOOLEAN := FALSE;
BEGIN
    -- Inside a trigger on court_allocations:
    --   depth = 1 => direct SQL on court_allocations
    --   depth >= 2 => triggered by parent table sync trigger
    IF pg_trigger_depth() > 1 THEN
        IF TG_OP = 'DELETE' THEN
            RETURN OLD;
        END IF;
        RETURN NEW;
    END IF;

    IF TG_OP IN ('INSERT', 'UPDATE') THEN
        RAISE EXCEPTION 'Direct % on public.court_allocations is prohibited. Allocations are managed exclusively via source lifecycle triggers.', TG_OP;
    END IF;

    -- For DELETE at trigger depth 1 (direct delete vs ON DELETE CASCADE): allow ONLY if parent row is already gone
    IF OLD.reservation_id IS NOT NULL THEN
        SELECT EXISTS (
            SELECT 1 FROM public.reservations
            WHERE id = OLD.reservation_id AND status IN ('confirmed', 'pending')
        ) INTO v_parent_still_active;
    ELSIF OLD.blocked_time_id IS NOT NULL THEN
        SELECT EXISTS (
            SELECT 1 FROM public.court_blocked_times
            WHERE id = OLD.blocked_time_id
        ) INTO v_parent_still_active;
    ELSIF OLD.open_play_session_court_id IS NOT NULL THEN
        SELECT EXISTS (
            SELECT 1
            FROM public.open_play_session_courts opsc
            JOIN public.open_play_sessions ops ON ops.id = opsc.session_id
            WHERE opsc.id = OLD.open_play_session_court_id
              AND ops.status IN ('published', 'in_progress')
        ) INTO v_parent_still_active;
    END IF;

    IF v_parent_still_active THEN
        RAISE EXCEPTION 'Direct DELETE on active public.court_allocations rows is prohibited.';
    END IF;

    RETURN OLD;
END;
$$;

REVOKE ALL ON FUNCTION public.guard_court_allocations_direct_writes() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS tr_guard_court_allocations_direct_writes ON public.court_allocations;
CREATE TRIGGER tr_guard_court_allocations_direct_writes
    BEFORE INSERT OR UPDATE OR DELETE ON public.court_allocations
    FOR EACH ROW EXECUTE FUNCTION public.guard_court_allocations_direct_writes();

-- 8a. Reservation -> court_allocations synchronization trigger
CREATE OR REPLACE FUNCTION public.sync_reservation_court_allocation()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_org_id UUID;
BEGIN
    IF TG_OP = 'DELETE' THEN
        DELETE FROM public.court_allocations WHERE reservation_id = OLD.id;
        RETURN OLD;
    END IF;

    IF TG_OP = 'INSERT' THEN
        IF NEW.status IN ('confirmed', 'pending') THEN
            SELECT organization_id INTO v_org_id
            FROM public.facilities
            WHERE id = NEW.facility_id;

            INSERT INTO public.court_allocations (
                organization_id, facility_id, court_id, allocation_type, reservation_id, start_time, end_time
            ) VALUES (
                v_org_id, NEW.facility_id, NEW.court_id, 'reservation', NEW.id, NEW.start_time, NEW.end_time
            );
        END IF;
        RETURN NEW;
    END IF;

    -- TG_OP = 'UPDATE'
    IF NEW.status IN ('confirmed', 'pending') THEN
        IF OLD.status NOT IN ('confirmed', 'pending') THEN
            SELECT organization_id INTO v_org_id
            FROM public.facilities
            WHERE id = NEW.facility_id;

            INSERT INTO public.court_allocations (
                organization_id, facility_id, court_id, allocation_type, reservation_id, start_time, end_time
            ) VALUES (
                v_org_id, NEW.facility_id, NEW.court_id, 'reservation', NEW.id, NEW.start_time, NEW.end_time
            );
        ELSIF (NEW.facility_id, NEW.court_id, NEW.start_time, NEW.end_time)
              IS DISTINCT FROM
              (OLD.facility_id, OLD.court_id, OLD.start_time, OLD.end_time) THEN
            UPDATE public.court_allocations
            SET facility_id = NEW.facility_id,
                court_id = NEW.court_id,
                start_time = NEW.start_time,
                end_time = NEW.end_time,
                updated_at = now()
            WHERE reservation_id = NEW.id;

            IF NOT FOUND THEN
                SELECT organization_id INTO v_org_id
                FROM public.facilities
                WHERE id = NEW.facility_id;

                INSERT INTO public.court_allocations (
                    organization_id, facility_id, court_id, allocation_type, reservation_id, start_time, end_time
                ) VALUES (
                    v_org_id, NEW.facility_id, NEW.court_id, 'reservation', NEW.id, NEW.start_time, NEW.end_time
                );
            END IF;
        END IF;
    ELSE
        -- Transitioned to terminal/released status (cancelled, declined, expired, completed, no_show)
        DELETE FROM public.court_allocations WHERE reservation_id = NEW.id;
    END IF;

    RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.sync_reservation_court_allocation() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS tr_sync_reservation_court_allocation ON public.reservations;
CREATE TRIGGER tr_sync_reservation_court_allocation
    AFTER INSERT OR UPDATE OR DELETE ON public.reservations
    FOR EACH ROW EXECUTE FUNCTION public.sync_reservation_court_allocation();

-- 8b. Maintenance block -> court_allocations synchronization trigger
CREATE OR REPLACE FUNCTION public.sync_blocked_time_court_allocation()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_org_id UUID;
BEGIN
    IF TG_OP = 'DELETE' THEN
        DELETE FROM public.court_allocations WHERE blocked_time_id = OLD.id;
        RETURN OLD;
    END IF;

    IF TG_OP = 'INSERT' THEN
        SELECT organization_id INTO v_org_id
        FROM public.facilities
        WHERE id = NEW.facility_id;

        INSERT INTO public.court_allocations (
            organization_id, facility_id, court_id, allocation_type, blocked_time_id, start_time, end_time
        ) VALUES (
            v_org_id, NEW.facility_id, NEW.court_id, 'blocked', NEW.id, NEW.start_time, NEW.end_time
        );
        RETURN NEW;
    END IF;

    IF (NEW.facility_id, NEW.court_id, NEW.start_time, NEW.end_time)
       IS DISTINCT FROM
       (OLD.facility_id, OLD.court_id, OLD.start_time, OLD.end_time) THEN
        UPDATE public.court_allocations
        SET facility_id = NEW.facility_id,
            court_id = NEW.court_id,
            start_time = NEW.start_time,
            end_time = NEW.end_time,
            updated_at = now()
        WHERE blocked_time_id = NEW.id;
    END IF;

    RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.sync_blocked_time_court_allocation() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS tr_sync_blocked_time_court_allocation ON public.court_blocked_times;
CREATE TRIGGER tr_sync_blocked_time_court_allocation
    AFTER INSERT OR UPDATE OR DELETE ON public.court_blocked_times
    FOR EACH ROW EXECUTE FUNCTION public.sync_blocked_time_court_allocation();

-- Enhance maintenance block pre-check trigger to report clear error on Open Play overlap too
-- (retains courts FOR UPDATE lock-first hierarchy + GiST enforcement in court_allocations)
CREATE OR REPLACE FUNCTION public.validate_block_against_reservations()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
    PERFORM 1 FROM public.courts WHERE id = NEW.court_id FOR UPDATE;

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

-- 8c. Open Play session -> court_allocations synchronization trigger
CREATE OR REPLACE FUNCTION public.sync_open_play_session_court_allocation()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        DELETE FROM public.court_allocations ca
        USING public.open_play_session_courts opsc
        WHERE ca.open_play_session_court_id = opsc.id
          AND opsc.session_id = OLD.id;
        RETURN OLD;
    END IF;

    IF NEW.status IN ('published', 'in_progress') THEN
        IF OLD.status NOT IN ('published', 'in_progress') THEN
            INSERT INTO public.court_allocations (
                organization_id, facility_id, court_id, allocation_type,
                open_play_session_court_id, start_time, end_time
            )
            SELECT
                opsc.organization_id, opsc.facility_id, opsc.court_id, 'open_play',
                opsc.id, NEW.start_time, NEW.end_time
            FROM public.open_play_session_courts opsc
            WHERE opsc.session_id = NEW.id
            ORDER BY opsc.court_id
            ON CONFLICT (open_play_session_court_id) DO UPDATE
            SET start_time = EXCLUDED.start_time,
                end_time = EXCLUDED.end_time,
                updated_at = now();
        ELSIF (NEW.start_time, NEW.end_time) IS DISTINCT FROM (OLD.start_time, OLD.end_time) THEN
            UPDATE public.court_allocations ca
            SET start_time = NEW.start_time,
                end_time = NEW.end_time,
                updated_at = now()
            FROM public.open_play_session_courts opsc
            WHERE ca.open_play_session_court_id = opsc.id
              AND opsc.session_id = NEW.id;
        END IF;
    ELSE
        DELETE FROM public.court_allocations ca
        USING public.open_play_session_courts opsc
        WHERE ca.open_play_session_court_id = opsc.id
          AND opsc.session_id = NEW.id;
    END IF;

    RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.sync_open_play_session_court_allocation() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS tr_sync_open_play_session_court_allocation ON public.open_play_sessions;
CREATE TRIGGER tr_sync_open_play_session_court_allocation
    AFTER UPDATE OR DELETE ON public.open_play_sessions
    FOR EACH ROW EXECUTE FUNCTION public.sync_open_play_session_court_allocation();

-- 8d. Open Play session court mapping -> court_allocations synchronization trigger
CREATE OR REPLACE FUNCTION public.sync_opsc_court_allocation()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_session RECORD;
BEGIN
    IF TG_OP = 'DELETE' THEN
        DELETE FROM public.court_allocations
        WHERE open_play_session_court_id = OLD.id;
        RETURN OLD;
    END IF;

    SELECT status, start_time, end_time
    INTO v_session
    FROM public.open_play_sessions
    WHERE id = NEW.session_id;

    IF FOUND AND v_session.status IN ('published', 'in_progress') THEN
        INSERT INTO public.court_allocations (
            organization_id, facility_id, court_id, allocation_type,
            open_play_session_court_id, start_time, end_time
        ) VALUES (
            NEW.organization_id, NEW.facility_id, NEW.court_id, 'open_play',
            NEW.id, v_session.start_time, v_session.end_time
        );
    END IF;

    RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.sync_opsc_court_allocation() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS tr_sync_opsc_court_allocation ON public.open_play_session_courts;
CREATE TRIGGER tr_sync_opsc_court_allocation
    AFTER INSERT OR DELETE ON public.open_play_session_courts
    FOR EACH ROW EXECUTE FUNCTION public.sync_opsc_court_allocation();

-- ==============================================================================
-- 9. Open Play Immutable Audit Log Table
-- ==============================================================================

CREATE TABLE IF NOT EXISTS public.open_play_audit_events (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL,
    facility_id UUID NOT NULL,
    session_id UUID NULL REFERENCES public.open_play_sessions(id) ON DELETE SET NULL,
    actor_user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    event_type TEXT NOT NULL CHECK (event_type IN (
        'settings_updated',
        'session_created',
        'session_updated',
        'session_courts_updated',
        'session_published',
        'session_started',
        'session_completed',
        'session_cancelled'
    )),
    previous_state JSONB,
    new_state JSONB NOT NULL,
    reason TEXT CHECK (reason IS NULL OR char_length(reason) <= 500),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT fk_op_audit_facility_org
        FOREIGN KEY (facility_id, organization_id)
        REFERENCES public.facilities(id, organization_id) ON DELETE CASCADE
);

COMMENT ON TABLE public.open_play_audit_events IS 'Append-only, strictly immutable audit trail for Open Play settings and session lifecycle changes.';

CREATE INDEX IF NOT EXISTS idx_open_play_audit_facility_created
    ON public.open_play_audit_events (facility_id, created_at DESC);

CREATE OR REPLACE FUNCTION public.prevent_open_play_audit_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
    RAISE EXCEPTION 'Open Play audit events are append-only and strictly immutable. Direct UPDATE or DELETE is prohibited.';
END;
$$;

REVOKE ALL ON FUNCTION public.prevent_open_play_audit_mutation() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS tr_prevent_open_play_audit_mutation ON public.open_play_audit_events;
CREATE TRIGGER tr_prevent_open_play_audit_mutation
    BEFORE UPDATE OR DELETE ON public.open_play_audit_events
    FOR EACH ROW EXECUTE FUNCTION public.prevent_open_play_audit_mutation();

-- ==============================================================================
-- 10. Row Level Security (RLS) & Strict Client Privilege Boundaries
-- ==============================================================================

ALTER TABLE public.open_play_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.open_play_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.open_play_session_courts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.court_allocations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.open_play_audit_events ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.open_play_settings FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.open_play_sessions FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.open_play_session_courts FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.court_allocations FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.open_play_audit_events FROM PUBLIC, anon, authenticated;

-- Authenticated facility staff (owner/admin/staff) can read settings, sessions, courts, allocations
-- Owners & admins only can read open_play_audit_events
-- ZERO direct INSERT/UPDATE/DELETE privileges on any Stage 2 table for anon or authenticated!
GRANT SELECT ON public.open_play_settings TO authenticated;
GRANT SELECT ON public.open_play_sessions TO authenticated;
GRANT SELECT ON public.open_play_session_courts TO authenticated;
GRANT SELECT ON public.court_allocations TO authenticated;
GRANT SELECT ON public.open_play_audit_events TO authenticated;
GRANT ALL ON public.open_play_settings TO service_role;
GRANT ALL ON public.open_play_sessions TO service_role;
GRANT ALL ON public.open_play_session_courts TO service_role;
GRANT ALL ON public.court_allocations TO service_role;
GRANT ALL ON public.open_play_audit_events TO service_role;

DROP POLICY IF EXISTS staff_select_open_play_settings ON public.open_play_settings;
CREATE POLICY staff_select_open_play_settings
    ON public.open_play_settings
    FOR SELECT TO authenticated
    USING (public.is_facility_staff(facility_id));

DROP POLICY IF EXISTS staff_select_open_play_sessions ON public.open_play_sessions;
CREATE POLICY staff_select_open_play_sessions
    ON public.open_play_sessions
    FOR SELECT TO authenticated
    USING (public.is_facility_staff(facility_id));

DROP POLICY IF EXISTS staff_select_open_play_session_courts ON public.open_play_session_courts;
CREATE POLICY staff_select_open_play_session_courts
    ON public.open_play_session_courts
    FOR SELECT TO authenticated
    USING (public.is_facility_staff(facility_id));

DROP POLICY IF EXISTS staff_select_court_allocations ON public.court_allocations;
CREATE POLICY staff_select_court_allocations
    ON public.court_allocations
    FOR SELECT TO authenticated
    USING (public.is_facility_staff(facility_id));

DROP POLICY IF EXISTS owner_admin_select_open_play_audit_events ON public.open_play_audit_events;
CREATE POLICY owner_admin_select_open_play_audit_events
    ON public.open_play_audit_events
    FOR SELECT TO authenticated
    USING (public.is_facility_staff(facility_id, ARRAY['owner', 'admin']));

-- ==============================================================================
-- 11. Hardened SECURITY DEFINER Open Play Settings & Session Lifecycle RPCs
-- ==============================================================================

-- 11a. Read facility Open Play settings (facility staff only + service_role)
CREATE OR REPLACE FUNCTION public.get_facility_open_play_settings(
    p_facility_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_fac RECORD;
    v_settings RECORD;
BEGIN
    IF p_facility_id IS NULL THEN
        RAISE EXCEPTION 'Facility ID is required.';
    END IF;

    IF auth.uid() IS NOT NULL AND NOT public.is_facility_staff(p_facility_id, ARRAY['owner', 'admin', 'staff']) THEN
        RAISE EXCEPTION 'Access denied: You do not have permission to view Open Play settings for this facility.';
    END IF;

    SELECT id, organization_id INTO v_fac
    FROM public.facilities
    WHERE id = p_facility_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Facility not found.';
    END IF;

    SELECT * INTO v_settings
    FROM public.open_play_settings
    WHERE facility_id = p_facility_id;

    IF NOT FOUND THEN
        RETURN jsonb_build_object(
            'facility_id', v_fac.id,
            'organization_id', v_fac.organization_id,
            'is_enabled', false,
            'default_rotation_mode', 'four_in_four_out',
            'default_hold_minutes', 15,
            'winners_stay_consecutive_limit', 2
        );
    END IF;

    RETURN jsonb_build_object(
        'facility_id', v_settings.facility_id,
        'organization_id', v_settings.organization_id,
        'is_enabled', v_settings.is_enabled,
        'default_rotation_mode', v_settings.default_rotation_mode,
        'default_hold_minutes', v_settings.default_hold_minutes,
        'winners_stay_consecutive_limit', v_settings.winners_stay_consecutive_limit,
        'updated_at', v_settings.updated_at
    );
END;
$$;

REVOKE ALL ON FUNCTION public.get_facility_open_play_settings(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_facility_open_play_settings(UUID) TO authenticated, service_role;

-- 11b. Upsert facility Open Play settings (Owner/Admin ONLY)
CREATE OR REPLACE FUNCTION public.upsert_open_play_settings(
    p_facility_id UUID,
    p_is_enabled BOOLEAN,
    p_default_rotation_mode TEXT DEFAULT 'four_in_four_out',
    p_default_hold_minutes INT DEFAULT 15,
    p_winners_stay_consecutive_limit INT DEFAULT 2
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_caller_id UUID;
    v_fac RECORD;
    v_prev RECORD;
    v_row public.open_play_settings%ROWTYPE;
BEGIN
    IF p_facility_id IS NULL OR p_is_enabled IS NULL THEN
        RAISE EXCEPTION 'Facility ID and is_enabled are required.';
    END IF;

    v_caller_id := auth.uid();
    IF v_caller_id IS NULL THEN
        RAISE EXCEPTION 'Authentication required.';
    END IF;

    IF NOT public.is_facility_staff(p_facility_id, ARRAY['owner', 'admin']) THEN
        RAISE EXCEPTION 'Access denied: Only facility owners and admins can configure Open Play settings.';
    END IF;

    SELECT id, organization_id, is_active INTO v_fac
    FROM public.facilities
    WHERE id = p_facility_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Facility not found.';
    END IF;

    IF p_default_rotation_mode IS NULL OR p_default_rotation_mode NOT IN (
        'four_in_four_out', 'winners_stay', 'paddle_rack', 'manual', 'skill_matched', 'king_of_the_court', 'round_robin'
    ) THEN
        RAISE EXCEPTION 'Invalid default_rotation_mode: "%".', COALESCE(p_default_rotation_mode, 'NULL');
    END IF;

    IF p_default_hold_minutes IS NULL OR p_default_hold_minutes < 5 OR p_default_hold_minutes > 60 THEN
        RAISE EXCEPTION 'default_hold_minutes must be between 5 and 60 minutes.';
    END IF;

    IF p_winners_stay_consecutive_limit IS NULL OR p_winners_stay_consecutive_limit < 1 OR p_winners_stay_consecutive_limit > 10 THEN
        RAISE EXCEPTION 'winners_stay_consecutive_limit must be between 1 and 10.';
    END IF;

    SELECT * INTO v_prev
    FROM public.open_play_settings
    WHERE facility_id = p_facility_id;

    INSERT INTO public.open_play_settings (
        facility_id,
        organization_id,
        is_enabled,
        default_rotation_mode,
        default_hold_minutes,
        winners_stay_consecutive_limit,
        updated_by,
        created_at,
        updated_at
    ) VALUES (
        p_facility_id,
        v_fac.organization_id,
        p_is_enabled,
        p_default_rotation_mode,
        p_default_hold_minutes,
        p_winners_stay_consecutive_limit,
        v_caller_id,
        now(),
        now()
    )
    ON CONFLICT (facility_id) DO UPDATE
    SET is_enabled = EXCLUDED.is_enabled,
        default_rotation_mode = EXCLUDED.default_rotation_mode,
        default_hold_minutes = EXCLUDED.default_hold_minutes,
        winners_stay_consecutive_limit = EXCLUDED.winners_stay_consecutive_limit,
        updated_by = v_caller_id,
        updated_at = now()
    RETURNING * INTO v_row;

    INSERT INTO public.open_play_audit_events (
        organization_id, facility_id, session_id, actor_user_id, event_type, previous_state, new_state
    ) VALUES (
        v_fac.organization_id,
        p_facility_id,
        NULL,
        v_caller_id,
        'settings_updated',
        CASE WHEN v_prev.facility_id IS NOT NULL THEN to_jsonb(v_prev) ELSE NULL END,
        to_jsonb(v_row)
    );

    RETURN jsonb_build_object(
        'success', true,
        'facility_id', v_row.facility_id,
        'organization_id', v_row.organization_id,
        'is_enabled', v_row.is_enabled,
        'default_rotation_mode', v_row.default_rotation_mode,
        'default_hold_minutes', v_row.default_hold_minutes,
        'winners_stay_consecutive_limit', v_row.winners_stay_consecutive_limit,
        'updated_at', v_row.updated_at
    );
END;
$$;

REVOKE ALL ON FUNCTION public.upsert_open_play_settings(UUID, BOOLEAN, TEXT, INT, INT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.upsert_open_play_settings(UUID, BOOLEAN, TEXT, INT, INT) TO authenticated;

-- 11c. Create Open Play session (draft; locks courts FIRST in sorted order; requires settings enabled)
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

    SELECT * INTO v_fac
    FROM public.facilities
    WHERE id = p_facility_id AND is_active = true;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Facility is inactive or does not exist.';
    END IF;

    SELECT * INTO v_settings
    FROM public.open_play_settings
    WHERE facility_id = p_facility_id;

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

-- 11d. Set/replace courts assigned to an Open Play session (atomic multi-court allocation update)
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

    IF v_session.status IN ('completed', 'cancelled') THEN
        RAISE EXCEPTION 'Cannot modify courts on a % Open Play session.', v_session.status;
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

-- 11e. Update / reschedule Open Play session (optional new court_ids; atomic rollback on conflict)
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

    IF v_before.status IN ('completed', 'cancelled') THEN
        RAISE EXCEPTION 'Cannot update a % Open Play session.', v_before.status;
    END IF;

    v_new_start := COALESCE(p_start_time, v_before.start_time);
    v_new_end   := COALESCE(p_end_time, v_before.end_time);

    IF (p_start_time IS NOT NULL OR p_end_time IS NOT NULL) AND v_new_start <= now() THEN
        RAISE EXCEPTION 'Rescheduled Open Play session start_time must be in the future.';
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

-- 11f. Publish Open Play session (draft -> published; atomically inserts court_allocations for ALL assigned courts)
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

    IF v_before.status != 'draft' THEN
        RAISE EXCEPTION 'Only draft Open Play sessions can be published. Current status: %', v_before.status;
    END IF;

    IF v_before.start_time <= now() THEN
        RAISE EXCEPTION 'Cannot publish an Open Play session whose start_time is in the past.';
    END IF;

    SELECT * INTO v_fac
    FROM public.facilities
    WHERE id = v_before.facility_id AND is_active = true;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Cannot publish: Facility is inactive.';
    END IF;

    SELECT * INTO v_settings
    FROM public.open_play_settings
    WHERE facility_id = v_before.facility_id;

    IF NOT FOUND OR NOT v_settings.is_enabled THEN
        RAISE EXCEPTION 'Open Play is currently disabled for this facility.';
    END IF;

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

-- 11g. Start Open Play session (published -> in_progress)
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
    v_before public.open_play_sessions%ROWTYPE;
    v_after public.open_play_sessions%ROWTYPE;
BEGIN
    v_caller_id := auth.uid();
    IF v_caller_id IS NULL THEN
        RAISE EXCEPTION 'Authentication required.';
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
        PERFORM 1 FROM public.courts WHERE id = ANY(v_court_ids) ORDER BY id FOR UPDATE;
    END IF;

    SELECT * INTO v_before
    FROM public.open_play_sessions
    WHERE id = p_session_id
    FOR UPDATE;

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

-- 11h. Cancel Open Play session (allowed even if open_play_settings.is_enabled = FALSE; releases court_allocations)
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
        PERFORM 1 FROM public.courts WHERE id = ANY(v_court_ids) ORDER BY id FOR UPDATE;
    END IF;

    SELECT * INTO v_before
    FROM public.open_play_sessions
    WHERE id = p_session_id
    FOR UPDATE;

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

-- 11i. Complete Open Play session (retains historical session & audit records, releases active court_allocations)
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
        PERFORM 1 FROM public.courts WHERE id = ANY(v_court_ids) ORDER BY id FOR UPDATE;
    END IF;

    SELECT * INTO v_before
    FROM public.open_play_sessions
    WHERE id = p_session_id
    FOR UPDATE;

    IF v_before.status NOT IN ('published', 'in_progress') THEN
        RAISE EXCEPTION 'Only published or in_progress Open Play sessions can be completed. Current status: %', v_before.status;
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
-- 12. Update Public Busy Slots RPC to Include Active Open Play Allocations
-- ==============================================================================
-- Preserves exact signature (UUID, DATE) and return columns (start_time, end_time, slot_type)
-- so existing booking schedule UI stays 100% backward-compatible while preventing
-- private reservation selection on courts allocated to Open Play.

CREATE OR REPLACE FUNCTION public.get_court_busy_slots(
    p_court_id UUID,
    p_date DATE
)
RETURNS TABLE (
    start_time TIMESTAMPTZ,
    end_time TIMESTAMPTZ,
    slot_type TEXT
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_tz TEXT;
    v_day_start TIMESTAMPTZ;
    v_day_end TIMESTAMPTZ;
BEGIN
    SELECT f.timezone INTO v_tz
    FROM public.courts c
    JOIN public.facilities f ON f.id = c.facility_id
    WHERE c.id = p_court_id AND c.is_enabled = true AND f.is_active = true;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Court % is not available for booking (nonexistent, disabled, or inactive facility).', p_court_id;
    END IF;

    v_day_start := (p_date::TEXT || ' 00:00:00')::TIMESTAMP AT TIME ZONE v_tz;
    v_day_end   := ((p_date + 1)::TEXT || ' 00:00:00')::TIMESTAMP AT TIME ZONE v_tz;

    RETURN QUERY
    SELECT
        ca.start_time,
        ca.end_time,
        CASE
            WHEN ca.allocation_type = 'reservation' AND r.status = 'pending' THEN 'held'::TEXT
            WHEN ca.allocation_type = 'reservation' THEN 'reserved'::TEXT
            ELSE 'blocked'::TEXT
        END AS slot_type
    FROM public.court_allocations ca
    LEFT JOIN public.reservations r ON r.id = ca.reservation_id
    WHERE ca.court_id = p_court_id
      AND tstzrange(ca.start_time, ca.end_time, '[)') && tstzrange(v_day_start, v_day_end, '[)')
      AND (
          ca.allocation_type != 'reservation'
          OR r.status = 'confirmed'
          OR (r.status = 'pending' AND (r.hold_expires_at IS NULL OR r.hold_expires_at > now()))
      )
    ORDER BY ca.start_time ASC;
END;
$$;

REVOKE ALL ON FUNCTION public.get_court_busy_slots(UUID, DATE) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_court_busy_slots(UUID, DATE) TO anon, authenticated, service_role;

COMMIT;
