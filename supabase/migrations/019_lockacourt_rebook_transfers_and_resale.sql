-- ==============================================================================
-- LockaCourt — Database Schema Migration
-- Migration: 019_lockacourt_rebook_transfers_and_resale.sql
-- Module: LockACourt Rebook (Direct Booking Transfers & P2P Resale Listings)
--
-- MIGRATION NUMBERING:
--   - 017 is reserved for booking discount settlement.
--   - 018 is reserved for the pending audit fix.
--   - 019 introduces LockACourt Rebook (strictly additive & disabled by default).
--
-- DESIGN & SECURITY INVARIANTS:
--   - Strictly forward-only, additive, and idempotent.
--   - Does NOT touch HitPay, payment capture/settlement RPCs, webhook events,
--     commission logic, or historical migrations 001..018.
--   - Server-side DEFAULT DISABLED: `facility_rebook_policies` defaults
--     `rebook_enabled`, `transfers_enabled`, and `resale_enabled` to FALSE.
--     No venue allows transfers or resales until an owner/admin opts in.
--   - External player-to-player payment model ONLY: LockACourt never holds,
--     escrows, or processes resale funds.
--   - Original payment records (`payments`, `financial_transactions`,
--     `reservations.user_id`, `reservations.price`) are NEVER mutated.
--   - Only `reservations.entitlement_user_id` moves to the verified buyer/recipient.
--   - Completion-time revalidation: venue active/non-demo status, policy flags
--     (`rebook_enabled`, `resale_enabled`/`transfers_enabled`, `allow_retransfer`),
--     cutoff window, resale price cap, and payment eligibility are ALL rechecked
--     under `FOR UPDATE` locks immediately before entitlement moves.
--   - QR Security & Legacy Lookup Defense: On atomic transfer completion, the old
--     `booking_passes` token is invalidated and rotated in-place (preserving
--     UNIQUE(reservation_id)) to a fresh CSPRNG `LCQ1_` opaque token + SHA-256 hash.
--     Former holders no longer receive `qr_pass_token` from
--     `get_my_player_bookings()`, legacy guest lookup/recovery endpoints mask
--     transferred bookings, and `confirm_booking_checkin()` rejects manual
--     reference check-in for transferred bookings so old credentials cannot be
--     reused.
-- ==============================================================================

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

-- ==============================================================================
-- 0. Prerequisite Checks
-- ==============================================================================

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'reservations') THEN
        RAISE EXCEPTION 'Migration 019 aborted: public.reservations is missing.';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'booking_passes') THEN
        RAISE EXCEPTION 'Migration 019 aborted: public.booking_passes is missing.';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'notifications') THEN
        RAISE EXCEPTION 'Migration 019 aborted: public.notifications is missing.';
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM pg_proc
        WHERE pronamespace = 'public'::regnamespace
          AND proname = '_is_reservation_authoritatively_confirmed'
    ) THEN
        RAISE EXCEPTION 'Migration 019 aborted: public._is_reservation_authoritatively_confirmed is missing.';
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM pg_proc
        WHERE pronamespace = 'public'::regnamespace
          AND proname = 'are_players_blocked'
    ) THEN
        RAISE EXCEPTION 'Migration 019 aborted: public.are_players_blocked is missing.';
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM pg_proc
        WHERE pronamespace = 'public'::regnamespace
          AND proname = 'is_facility_staff'
    ) THEN
        RAISE EXCEPTION 'Migration 019 aborted: public.is_facility_staff is missing.';
    END IF;
END $$;

-- ==============================================================================
-- 1. Safely Extend public.notifications Category CHECK Constraint for Rebook
-- ==============================================================================

DO $$
DECLARE
    v_conname TEXT;
BEGIN
    FOR v_conname IN
        SELECT c.conname
        FROM pg_constraint c
        JOIN pg_class t ON t.oid = c.conrelid
        JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = 'public'
          AND t.relname = 'notifications'
          AND c.contype = 'c'
          AND pg_get_constraintdef(c.oid) ILIKE '%category%'
    LOOP
        EXECUTE format('ALTER TABLE public.notifications DROP CONSTRAINT %I', v_conname);
    END LOOP;

    ALTER TABLE public.notifications
        ADD CONSTRAINT notifications_category_check
        CHECK (category IN (
            'club_membership_request',
            'club_membership_approved',
            'club_membership_declined',
            'club_membership_withdrawn',
            'club_membership_joined',
            'rebook_listing_claimed',
            'rebook_transfer_requested',
            'rebook_transfer_completed',
            'rebook_transfer_cancelled',
            'system'
        ));
END $$;

-- ==============================================================================
-- 2. Facility Rebook Policies (Server-Side DISABLED by Default)
-- ==============================================================================

CREATE TABLE IF NOT EXISTS public.facility_rebook_policies (
    facility_id UUID PRIMARY KEY REFERENCES public.facilities(id) ON DELETE CASCADE,
    organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
    rebook_enabled BOOLEAN NOT NULL DEFAULT FALSE,
    transfers_enabled BOOLEAN NOT NULL DEFAULT FALSE,
    resale_enabled BOOLEAN NOT NULL DEFAULT FALSE,
    cutoff_minutes_before_start INT NOT NULL DEFAULT 120
        CHECK (cutoff_minutes_before_start BETWEEN 15 AND 10080),
    max_resale_markup_percent NUMERIC(5, 2) NOT NULL DEFAULT 0.00
        CHECK (max_resale_markup_percent BETWEEN 0.00 AND 100.00),
    allow_retransfer BOOLEAN NOT NULL DEFAULT FALSE,
    require_verified_payment BOOLEAN NOT NULL DEFAULT TRUE
        CHECK (require_verified_payment = TRUE),
    updated_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Ensure pre-existing installations also enforce verified captured payment unconditionally.
UPDATE public.facility_rebook_policies
SET require_verified_payment = TRUE, updated_at = now()
WHERE require_verified_payment IS DISTINCT FROM TRUE;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'public.facility_rebook_policies'::regclass
          AND conname = 'chk_facility_rebook_policies_require_verified_payment'
    ) THEN
        ALTER TABLE public.facility_rebook_policies
            ADD CONSTRAINT chk_facility_rebook_policies_require_verified_payment
            CHECK (require_verified_payment = TRUE);
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_facility_rebook_policies_org
    ON public.facility_rebook_policies (organization_id);

ALTER TABLE public.facility_rebook_policies ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.facility_rebook_policies FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.facility_rebook_policies TO authenticated;
GRANT ALL ON TABLE public.facility_rebook_policies TO service_role;

DROP POLICY IF EXISTS facility_rebook_policies_staff_select ON public.facility_rebook_policies;
CREATE POLICY facility_rebook_policies_staff_select
    ON public.facility_rebook_policies
    FOR SELECT TO authenticated
    USING (public.is_facility_staff(facility_id));

-- ==============================================================================
-- 3. Resale Marketplace Listings (public.rebook_listings)
--    Strictly external player-to-player payment; zero HitPay interaction.
-- ==============================================================================

CREATE TABLE IF NOT EXISTS public.rebook_listings (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    reservation_id UUID NOT NULL REFERENCES public.reservations(id) ON DELETE CASCADE,
    organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
    facility_id UUID NOT NULL REFERENCES public.facilities(id) ON DELETE RESTRICT,
    seller_user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
    buyer_user_id UUID NULL REFERENCES auth.users(id) ON DELETE SET NULL,
    original_price NUMERIC(10, 2) NOT NULL CHECK (original_price >= 0),
    asking_price NUMERIC(10, 2) NOT NULL CHECK (asking_price > 0),
    currency TEXT NOT NULL DEFAULT '₱' CHECK (char_length(trim(currency)) BETWEEN 1 AND 5),
    payment_method_hint TEXT NOT NULL DEFAULT 'GCash / Bank Transfer'
        CHECK (char_length(trim(payment_method_hint)) BETWEEN 2 AND 80),
    external_payment_note TEXT NULL
        CHECK (external_payment_note IS NULL OR char_length(external_payment_note) <= 400),
    external_payment_ref TEXT NULL
        CHECK (external_payment_ref IS NULL OR char_length(external_payment_ref) <= 120),
    seller_notes TEXT NULL
        CHECK (seller_notes IS NULL OR char_length(seller_notes) <= 300),
    status TEXT NOT NULL DEFAULT 'active'
        CHECK (status IN (
            'active',
            'claimed_awaiting_payment',
            'payment_marked_sent',
            'completed',
            'cancelled',
            'expired',
            'blocked_by_venue'
        )),
    status_reason TEXT NULL CHECK (status_reason IS NULL OR char_length(status_reason) <= 250),
    claimed_at TIMESTAMPTZ NULL,
    payment_marked_at TIMESTAMPTZ NULL,
    completed_at TIMESTAMPTZ NULL,
    cancelled_at TIMESTAMPTZ NULL,
    expires_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT chk_rebook_listings_distinct_parties CHECK (
        buyer_user_id IS NULL OR buyer_user_id != seller_user_id
    )
);

-- At most one active/open resale listing per reservation.
CREATE UNIQUE INDEX IF NOT EXISTS uq_rebook_listings_open_reservation
    ON public.rebook_listings (reservation_id)
    WHERE status IN ('active', 'claimed_awaiting_payment', 'payment_marked_sent');

CREATE INDEX IF NOT EXISTS idx_rebook_listings_status_expires
    ON public.rebook_listings (status, expires_at);

CREATE INDEX IF NOT EXISTS idx_rebook_listings_facility_status
    ON public.rebook_listings (facility_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_rebook_listings_seller
    ON public.rebook_listings (seller_user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_rebook_listings_buyer
    ON public.rebook_listings (buyer_user_id, created_at DESC)
    WHERE buyer_user_id IS NOT NULL;

ALTER TABLE public.rebook_listings ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.rebook_listings FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.rebook_listings TO service_role;

-- ==============================================================================
-- 4. Direct Booking Transfers (public.rebook_transfers)
--    Single-use CSPRNG token (SHA-256 hash stored ONLY) or explicit recipient.
-- ==============================================================================

CREATE TABLE IF NOT EXISTS public.rebook_transfers (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    reservation_id UUID NOT NULL REFERENCES public.reservations(id) ON DELETE CASCADE,
    organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
    facility_id UUID NOT NULL REFERENCES public.facilities(id) ON DELETE RESTRICT,
    sender_user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
    recipient_user_id UUID NULL REFERENCES auth.users(id) ON DELETE SET NULL,
    transfer_token_hash VARCHAR(64) NULL UNIQUE
        CHECK (transfer_token_hash IS NULL OR transfer_token_hash ~ '^[0-9a-f]{64}$'),
    asking_price NUMERIC(10, 2) NOT NULL DEFAULT 0.00 CHECK (asking_price >= 0),
    currency TEXT NOT NULL DEFAULT '₱' CHECK (char_length(trim(currency)) BETWEEN 1 AND 5),
    payment_method_hint TEXT NULL
        CHECK (payment_method_hint IS NULL OR char_length(trim(payment_method_hint)) <= 80),
    external_payment_note TEXT NULL
        CHECK (external_payment_note IS NULL OR char_length(external_payment_note) <= 400),
    external_payment_ref TEXT NULL
        CHECK (external_payment_ref IS NULL OR char_length(external_payment_ref) <= 120),
    note TEXT NULL CHECK (note IS NULL OR char_length(note) <= 300),
    status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN (
            'pending',
            'awaiting_payment',
            'payment_marked_sent',
            'completed',
            'cancelled',
            'expired'
        )),
    status_reason TEXT NULL CHECK (status_reason IS NULL OR char_length(status_reason) <= 250),
    claimed_at TIMESTAMPTZ NULL,
    payment_marked_at TIMESTAMPTZ NULL,
    completed_at TIMESTAMPTZ NULL,
    cancelled_at TIMESTAMPTZ NULL,
    expires_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT chk_rebook_transfers_distinct_parties CHECK (
        recipient_user_id IS NULL OR recipient_user_id != sender_user_id
    ),
    CONSTRAINT chk_rebook_transfers_target_or_token CHECK (
        recipient_user_id IS NOT NULL OR transfer_token_hash IS NOT NULL OR status IN ('completed', 'cancelled', 'expired')
    )
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_rebook_transfers_open_reservation
    ON public.rebook_transfers (reservation_id)
    WHERE status IN ('pending', 'awaiting_payment', 'payment_marked_sent');

CREATE INDEX IF NOT EXISTS idx_rebook_transfers_facility_status
    ON public.rebook_transfers (facility_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_rebook_transfers_sender
    ON public.rebook_transfers (sender_user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_rebook_transfers_recipient
    ON public.rebook_transfers (recipient_user_id, created_at DESC)
    WHERE recipient_user_id IS NOT NULL;

ALTER TABLE public.rebook_transfers ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.rebook_transfers FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.rebook_transfers TO service_role;

-- ==============================================================================
-- 5. Append-Only Immutable Audit Ledger (public.rebook_audit_events)
--    Stores hash prefixes ONLY — NEVER raw QR tokens or transfer tokens.
-- ==============================================================================

CREATE TABLE IF NOT EXISTS public.rebook_audit_events (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
    facility_id UUID NOT NULL REFERENCES public.facilities(id) ON DELETE RESTRICT,
    reservation_id UUID NULL REFERENCES public.reservations(id) ON DELETE SET NULL,
    listing_id UUID NULL REFERENCES public.rebook_listings(id) ON DELETE SET NULL,
    transfer_id UUID NULL REFERENCES public.rebook_transfers(id) ON DELETE SET NULL,
    actor_user_id UUID NULL REFERENCES auth.users(id) ON DELETE SET NULL,
    event_type TEXT NOT NULL CHECK (event_type IN (
        'policy_updated',
        'listing_created',
        'listing_claimed',
        'listing_claim_released',
        'listing_claim_rejected',
        'listing_payment_marked_sent',
        'listing_completed',
        'listing_cancelled',
        'listing_expired',
        'listing_blocked_by_venue',
        'transfer_created',
        'transfer_accepted',
        'transfer_payment_marked_sent',
        'transfer_completed',
        'transfer_cancelled',
        'transfer_expired',
        'entitlement_transferred',
        'qr_rotated'
    )),
    old_holder_user_id UUID NULL REFERENCES auth.users(id) ON DELETE SET NULL,
    new_holder_user_id UUID NULL REFERENCES auth.users(id) ON DELETE SET NULL,
    old_token_hash_prefix VARCHAR(16) NULL,
    new_token_hash_prefix VARCHAR(16) NULL,
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_rebook_audit_facility_created
    ON public.rebook_audit_events (facility_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_rebook_audit_reservation
    ON public.rebook_audit_events (reservation_id, created_at DESC)
    WHERE reservation_id IS NOT NULL;

CREATE OR REPLACE FUNCTION public.fn_protect_rebook_audit_immutability()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
    v_actor_anonymized BOOLEAN := FALSE;
    v_old_holder_anonymized BOOLEAN := FALSE;
    v_new_holder_anonymized BOOLEAN := FALSE;
BEGIN
    IF TG_OP = 'UPDATE' AND pg_trigger_depth() > 1 THEN
        -- All non-user audit columns must remain strictly unchanged.
        IF NEW.id IS NOT DISTINCT FROM OLD.id
           AND NEW.organization_id IS NOT DISTINCT FROM OLD.organization_id
           AND NEW.facility_id IS NOT DISTINCT FROM OLD.facility_id
           AND NEW.reservation_id IS NOT DISTINCT FROM OLD.reservation_id
           AND NEW.listing_id IS NOT DISTINCT FROM OLD.listing_id
           AND NEW.transfer_id IS NOT DISTINCT FROM OLD.transfer_id
           AND NEW.event_type IS NOT DISTINCT FROM OLD.event_type
           AND NEW.old_token_hash_prefix IS NOT DISTINCT FROM OLD.old_token_hash_prefix
           AND NEW.new_token_hash_prefix IS NOT DISTINCT FROM OLD.new_token_hash_prefix
           AND NEW.metadata IS NOT DISTINCT FROM OLD.metadata
           AND NEW.created_at IS NOT DISTINCT FROM OLD.created_at THEN

            -- Only allow NULLing user FKs whose referenced auth.users row was deleted.
            v_actor_anonymized := (
                OLD.actor_user_id IS NOT NULL
                AND NEW.actor_user_id IS NULL
                AND NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = OLD.actor_user_id)
            );
            v_old_holder_anonymized := (
                OLD.old_holder_user_id IS NOT NULL
                AND NEW.old_holder_user_id IS NULL
                AND NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = OLD.old_holder_user_id)
            );
            v_new_holder_anonymized := (
                OLD.new_holder_user_id IS NOT NULL
                AND NEW.new_holder_user_id IS NULL
                AND NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = OLD.new_holder_user_id)
            );

            IF (v_actor_anonymized OR NEW.actor_user_id IS NOT DISTINCT FROM OLD.actor_user_id)
               AND (v_old_holder_anonymized OR NEW.old_holder_user_id IS NOT DISTINCT FROM OLD.old_holder_user_id)
               AND (v_new_holder_anonymized OR NEW.new_holder_user_id IS NOT DISTINCT FROM OLD.new_holder_user_id)
               AND (v_actor_anonymized OR v_old_holder_anonymized OR v_new_holder_anonymized) THEN
                RETURN NEW;
            END IF;
        END IF;
    END IF;

    RAISE EXCEPTION 'rebook_audit_events is append-only and cannot be modified or deleted.';
END;
$$;

DROP TRIGGER IF EXISTS trg_rebook_audit_immutable ON public.rebook_audit_events;
CREATE TRIGGER trg_rebook_audit_immutable
    BEFORE UPDATE OR DELETE ON public.rebook_audit_events
    FOR EACH ROW
    EXECUTE FUNCTION public.fn_protect_rebook_audit_immutability();

ALTER TABLE public.rebook_audit_events ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.rebook_audit_events FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.rebook_audit_events TO authenticated;
GRANT SELECT, INSERT ON TABLE public.rebook_audit_events TO service_role;

DROP POLICY IF EXISTS rebook_audit_events_staff_select ON public.rebook_audit_events;
CREATE POLICY rebook_audit_events_staff_select
    ON public.rebook_audit_events
    FOR SELECT TO authenticated
    USING (public.is_facility_staff(facility_id));

-- ==============================================================================
-- 6. Internal Helpers (Revoked from PUBLIC, anon, authenticated, service_role)
-- ==============================================================================

-- Defaults strictly to FALSE when no facility_rebook_policies row exists.
CREATE OR REPLACE FUNCTION public._rebook_get_effective_policy(p_facility_id UUID)
RETURNS TABLE (
    facility_id UUID,
    organization_id UUID,
    rebook_enabled BOOLEAN,
    transfers_enabled BOOLEAN,
    resale_enabled BOOLEAN,
    cutoff_minutes_before_start INT,
    max_resale_markup_percent NUMERIC(5, 2),
    allow_retransfer BOOLEAN,
    require_verified_payment BOOLEAN
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
    RETURN QUERY
    SELECT
        f.id AS facility_id,
        f.organization_id,
        COALESCE(p.rebook_enabled, FALSE) AS rebook_enabled,
        COALESCE(p.transfers_enabled, FALSE) AS transfers_enabled,
        COALESCE(p.resale_enabled, FALSE) AS resale_enabled,
        COALESCE(p.cutoff_minutes_before_start, 120) AS cutoff_minutes_before_start,
        COALESCE(p.max_resale_markup_percent, 0.00)::NUMERIC(5, 2) AS max_resale_markup_percent,
        COALESCE(p.allow_retransfer, FALSE) AS allow_retransfer,
        TRUE AS require_verified_payment
    FROM public.facilities f
    LEFT JOIN public.facility_rebook_policies p ON p.facility_id = f.id
    WHERE f.id = p_facility_id;
END;
$$;

REVOKE ALL ON FUNCTION public._rebook_get_effective_policy(UUID) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public._rebook_assert_payment_eligible(
    p_reservation_id UUID,
    p_require_verified BOOLEAN DEFAULT TRUE
)
RETURNS VOID
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_pay_status TEXT;
BEGIN
    SELECT status INTO v_pay_status
    FROM public.payments
    WHERE reservation_id = p_reservation_id
    ORDER BY created_at DESC
    LIMIT 1;

    IF v_pay_status IN ('cancelled', 'refunded', 'partially_refunded', 'disputed', 'failed') THEN
        RAISE EXCEPTION 'Payment status (%) is not eligible for booking transfer.', v_pay_status;
    END IF;

    -- Verified captured payment is mandatory for Rebook regardless of venue policy or caller flag.
    IF NOT public._is_reservation_authoritatively_confirmed(p_reservation_id) THEN
        RAISE EXCEPTION 'Only bookings with verified captured payment are eligible for Rebook.';
    END IF;
END;
$$;

REVOKE ALL ON FUNCTION public._rebook_assert_payment_eligible(UUID, BOOLEAN) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public._insert_rebook_notification(
    p_recipient_user_id UUID,
    p_category TEXT,
    p_title TEXT,
    p_message TEXT,
    p_action_label TEXT,
    p_target_path TEXT,
    p_organization_id UUID,
    p_facility_id UUID,
    p_actor_user_id UUID,
    p_dedupe_key TEXT,
    p_metadata JSONB DEFAULT '{}'::jsonb,
    p_severity TEXT DEFAULT 'info'
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
    IF p_recipient_user_id IS NULL THEN
        RETURN;
    END IF;

    INSERT INTO public.notifications (
        recipient_user_id,
        audience,
        category,
        severity,
        title,
        message,
        action_label,
        target_path,
        organization_id,
        facility_id,
        club_id,
        request_id,
        actor_user_id,
        dedupe_key,
        metadata
    ) VALUES (
        p_recipient_user_id,
        'player',
        p_category,
        CASE WHEN p_severity IN ('info', 'high') THEN p_severity ELSE 'info' END,
        left(trim(p_title), 160),
        left(trim(p_message), 500),
        NULLIF(left(trim(COALESCE(p_action_label, '')), 60), ''),
        NULLIF(left(trim(COALESCE(p_target_path, '')), 300), ''),
        p_organization_id,
        p_facility_id,
        NULL,
        NULL,
        p_actor_user_id,
        NULLIF(left(trim(COALESCE(p_dedupe_key, '')), 180), ''),
        COALESCE(p_metadata, '{}'::jsonb)
    )
    ON CONFLICT (recipient_user_id, dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING;
END;
$$;

REVOKE ALL ON FUNCTION public._insert_rebook_notification(UUID, TEXT, TEXT, TEXT, TEXT, TEXT, UUID, UUID, UUID, TEXT, JSONB, TEXT)
    FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public._rebook_validate_reservation_eligible(
    p_reservation_id UUID,
    p_actor_user_id UUID,
    p_mode TEXT -- 'transfer' or 'resale'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_res RECORD;
    v_fac RECORD;
    v_policy RECORD;
    v_pass RECORD;
    v_current_holder UUID;
    v_cutoff_at TIMESTAMPTZ;
BEGIN
    IF p_actor_user_id IS NULL THEN
        RAISE EXCEPTION 'Authentication required.';
    END IF;

    IF p_reservation_id IS NULL THEN
        RAISE EXCEPTION 'Reservation ID is required.';
    END IF;

    SELECT * INTO v_res
    FROM public.reservations
    WHERE id = p_reservation_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Reservation not found.';
    END IF;

    SELECT id, organization_id, name, currency, is_active, is_demo
    INTO v_fac
    FROM public.facilities
    WHERE id = v_res.facility_id;

    IF NOT FOUND OR v_fac.is_active IS NOT TRUE OR v_fac.is_demo IS TRUE THEN
        RAISE EXCEPTION 'Rebook is only available for active, non-demo venues.';
    END IF;

    SELECT * INTO v_policy
    FROM public._rebook_get_effective_policy(v_fac.id);

    IF v_policy.rebook_enabled IS NOT TRUE THEN
        RAISE EXCEPTION 'This venue has disabled LockACourt Rebook.';
    END IF;

    IF p_mode = 'resale' AND v_policy.resale_enabled IS NOT TRUE THEN
        RAISE EXCEPTION 'This venue has disabled booking resale listings.';
    END IF;

    IF p_mode = 'transfer' AND v_policy.transfers_enabled IS NOT TRUE THEN
        RAISE EXCEPTION 'This venue has disabled direct booking transfers.';
    END IF;

    v_current_holder := COALESCE(v_res.entitlement_user_id, v_res.user_id);

    IF v_current_holder IS NULL OR v_current_holder != p_actor_user_id THEN
        RAISE EXCEPTION 'Only the current booking holder can transfer or list this reservation.';
    END IF;

    IF v_policy.allow_retransfer IS NOT TRUE
       AND v_res.entitlement_user_id IS NOT NULL
       AND v_res.user_id IS NOT NULL
       AND v_res.entitlement_user_id != v_res.user_id THEN
        RAISE EXCEPTION 'This venue does not allow re-transferring a booking that was already transferred.';
    END IF;

    IF v_res.status != 'confirmed' THEN
        RAISE EXCEPTION 'Only confirmed reservations are eligible for Rebook.';
    END IF;

    IF v_res.checked_in_at IS NOT NULL THEN
        RAISE EXCEPTION 'Checked-in reservations cannot be transferred or resold.';
    END IF;

    v_cutoff_at := v_res.start_time - make_interval(mins => v_policy.cutoff_minutes_before_start);
    IF now() >= v_cutoff_at THEN
        RAISE EXCEPTION 'This booking is past the venue''s Rebook cutoff window (% minutes before start).',
            v_policy.cutoff_minutes_before_start;
    END IF;

    PERFORM public._rebook_assert_payment_eligible(v_res.id, TRUE);

    SELECT id, status INTO v_pass
    FROM public.booking_passes
    WHERE reservation_id = v_res.id
    FOR UPDATE;

    IF FOUND AND v_pass.status IN ('checked_in', 'revoked') THEN
        RAISE EXCEPTION 'This booking''s QR pass is already % and cannot be transferred.', v_pass.status;
    END IF;

    IF EXISTS (
        SELECT 1 FROM public.rebook_listings
        WHERE reservation_id = v_res.id
          AND status IN ('active', 'claimed_awaiting_payment', 'payment_marked_sent')
    ) THEN
        RAISE EXCEPTION 'This reservation already has an active resale listing.';
    END IF;

    IF EXISTS (
        SELECT 1 FROM public.rebook_transfers
        WHERE reservation_id = v_res.id
          AND status IN ('pending', 'awaiting_payment', 'payment_marked_sent')
    ) THEN
        RAISE EXCEPTION 'This reservation already has an active direct transfer.';
    END IF;

    RETURN jsonb_build_object(
        'reservation_id', v_res.id,
        'organization_id', v_fac.organization_id,
        'facility_id', v_fac.id,
        'facility_name', v_fac.name,
        'currency', v_fac.currency,
        'price', v_res.price,
        'start_time', v_res.start_time,
        'cutoff_at', v_cutoff_at,
        'max_resale_markup_percent', v_policy.max_resale_markup_percent
    );
END;
$$;

REVOKE ALL ON FUNCTION public._rebook_validate_reservation_eligible(UUID, UUID, TEXT)
    FROM PUBLIC, anon, authenticated, service_role;

-- Atomically revalidates venue policy, cutoff, price cap, payment eligibility,
-- and rotates the opaque LCQ1_ QR pass BEFORE committing entitlement transfer.
CREATE OR REPLACE FUNCTION public._rebook_execute_entitlement_transfer(
    p_reservation_id UUID,
    p_old_holder_user_id UUID,
    p_new_holder_user_id UUID,
    p_source_type TEXT, -- 'listing' or 'transfer'
    p_listing_id UUID,
    p_transfer_id UUID,
    p_actor_user_id UUID,
    p_asking_price NUMERIC DEFAULT 0
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
    v_res RECORD;
    v_fac RECORD;
    v_policy RECORD;
    v_pass RECORD;
    v_current_holder UUID;
    v_cutoff_at TIMESTAMPTZ;
    v_max_price NUMERIC(10, 2);
    v_raw_b64 TEXT;
    v_new_token TEXT;
    v_new_hash TEXT;
    v_old_hash_prefix VARCHAR(16);
    v_new_hash_prefix VARCHAR(16);
    v_pass_id UUID;
BEGIN
    IF p_old_holder_user_id IS NULL OR p_new_holder_user_id IS NULL THEN
        RAISE EXCEPTION 'Both sender and recipient accounts are required.';
    END IF;

    IF p_old_holder_user_id = p_new_holder_user_id THEN
        RAISE EXCEPTION 'Cannot transfer a booking to yourself.';
    END IF;

    IF public.are_players_blocked(p_old_holder_user_id, p_new_holder_user_id) THEN
        RAISE EXCEPTION 'Transfer blocked due to player safety restrictions.';
    END IF;

    SELECT * INTO v_res
    FROM public.reservations
    WHERE id = p_reservation_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Reservation not found.';
    END IF;

    SELECT id, organization_id, name, is_active, is_demo
    INTO v_fac
    FROM public.facilities
    WHERE id = v_res.facility_id;

    IF NOT FOUND OR v_fac.is_active IS NOT TRUE OR v_fac.is_demo IS TRUE THEN
        RAISE EXCEPTION 'Venue is no longer eligible for booking transfers.';
    END IF;

    -- Revalidate live venue policy at completion time!
    SELECT * INTO v_policy
    FROM public._rebook_get_effective_policy(v_fac.id);

    IF v_policy.rebook_enabled IS NOT TRUE THEN
        RAISE EXCEPTION 'This venue has disabled LockACourt Rebook; transfer cannot be completed.';
    END IF;

    IF p_source_type = 'listing' AND v_policy.resale_enabled IS NOT TRUE THEN
        RAISE EXCEPTION 'This venue has disabled booking resale listings; transfer cannot be completed.';
    END IF;

    IF p_source_type = 'transfer' AND v_policy.transfers_enabled IS NOT TRUE THEN
        RAISE EXCEPTION 'This venue has disabled direct booking transfers; transfer cannot be completed.';
    END IF;

    IF v_policy.allow_retransfer IS NOT TRUE
       AND v_res.entitlement_user_id IS NOT NULL
       AND v_res.user_id IS NOT NULL
       AND v_res.entitlement_user_id != v_res.user_id THEN
        RAISE EXCEPTION 'This venue does not allow re-transferring a booking that was already transferred.';
    END IF;

    v_current_holder := COALESCE(v_res.entitlement_user_id, v_res.user_id);
    IF v_current_holder IS NULL OR v_current_holder != p_old_holder_user_id THEN
        RAISE EXCEPTION 'Booking holder has changed; transfer aborted.';
    END IF;

    IF v_res.status != 'confirmed' OR v_res.checked_in_at IS NOT NULL THEN
        RAISE EXCEPTION 'Reservation is no longer confirmed and unchecked-in.';
    END IF;

    -- Revalidate live venue cutoff window at completion time!
    v_cutoff_at := v_res.start_time - make_interval(mins => v_policy.cutoff_minutes_before_start);
    IF now() >= v_cutoff_at THEN
        RAISE EXCEPTION 'This booking is past the venue''s Rebook cutoff window (% minutes before start).',
            v_policy.cutoff_minutes_before_start;
    END IF;

    -- Revalidate asking price against current venue markup cap!
    v_max_price := round(v_res.price * (1 + v_policy.max_resale_markup_percent / 100.0), 2);
    IF COALESCE(p_asking_price, 0) > v_max_price THEN
        RAISE EXCEPTION 'Transfer amount exceeds the current venue limit (%). Maximum allowed: %.',
            v_policy.max_resale_markup_percent || '% markup', v_max_price;
    END IF;

    -- Revalidate payment eligibility at completion time (verified captured payment is always mandatory).
    PERFORM public._rebook_assert_payment_eligible(v_res.id, TRUE);

    -- Move entitlement ONLY; original payer (user_id), price, payments, and ledger remain untouched.
    UPDATE public.reservations
    SET entitlement_user_id = p_new_holder_user_id,
        updated_at = now()
    WHERE id = v_res.id;

    -- Rotate opaque booking QR pass (preserving UNIQUE(reservation_id) on booking_passes).
    v_raw_b64 := replace(
        replace(
            replace(
                replace(encode(gen_random_bytes(32), 'base64'), '+', '-'),
                '/', '_'
            ),
            '=', ''
        ),
        E'\n', ''
    );
    v_new_token := 'LCQ1_' || v_raw_b64;
    v_new_hash := encode(digest(convert_to(v_new_token, 'UTF8'), 'sha256'), 'hex');
    v_new_hash_prefix := left(v_new_hash, 12);

    SELECT * INTO v_pass
    FROM public.booking_passes
    WHERE reservation_id = v_res.id
    FOR UPDATE;

    IF FOUND THEN
        IF v_pass.status IN ('checked_in', 'revoked') THEN
            RAISE EXCEPTION 'Existing QR pass is % and cannot be rotated.', v_pass.status;
        END IF;

        v_old_hash_prefix := left(v_pass.token_hash, 12);
        v_pass_id := v_pass.id;

        INSERT INTO public.booking_checkin_audit_events (
            organization_id,
            facility_id,
            reservation_id,
            booking_pass_id,
            reference_code,
            action,
            lookup_method,
            outcome_code,
            actor_user_id,
            metadata
        ) VALUES (
            v_fac.organization_id,
            v_fac.id,
            v_res.id,
            v_pass_id,
            v_res.reference_code,
            'pass_revoked',
            'system',
            'rebook_qr_rotated',
            p_actor_user_id,
            jsonb_build_object(
                'source_type', p_source_type,
                'listing_id', p_listing_id,
                'transfer_id', p_transfer_id,
                'old_token_hash_prefix', v_old_hash_prefix
            )
        );

        UPDATE public.booking_passes
        SET token_hash = v_new_hash,
            pass_token = v_new_token,
            status = 'active',
            issued_at = now(),
            checked_in_at = NULL,
            checked_in_by = NULL,
            revoked_at = NULL,
            revoked_reason = NULL,
            updated_at = now()
        WHERE id = v_pass_id;
    ELSE
        v_old_hash_prefix := NULL;

        INSERT INTO public.booking_passes (
            reservation_id,
            organization_id,
            facility_id,
            token_hash,
            pass_token,
            status,
            issued_at
        ) VALUES (
            v_res.id,
            v_fac.organization_id,
            v_fac.id,
            v_new_hash,
            v_new_token,
            'active',
            now()
        )
        RETURNING id INTO v_pass_id;
    END IF;

    INSERT INTO public.booking_checkin_audit_events (
        organization_id,
        facility_id,
        reservation_id,
        booking_pass_id,
        reference_code,
        action,
        lookup_method,
        outcome_code,
        actor_user_id,
        metadata
    ) VALUES (
        v_fac.organization_id,
        v_fac.id,
        v_res.id,
        v_pass_id,
        v_res.reference_code,
        'pass_issued',
        'system',
        'rebook_qr_reissued',
        p_actor_user_id,
        jsonb_build_object(
            'source_type', p_source_type,
            'listing_id', p_listing_id,
            'transfer_id', p_transfer_id,
            'new_token_hash_prefix', v_new_hash_prefix
        )
    );

    INSERT INTO public.rebook_audit_events (
        organization_id,
        facility_id,
        reservation_id,
        listing_id,
        transfer_id,
        actor_user_id,
        event_type,
        old_holder_user_id,
        new_holder_user_id,
        old_token_hash_prefix,
        new_token_hash_prefix,
        metadata
    ) VALUES (
        v_fac.organization_id,
        v_fac.id,
        v_res.id,
        p_listing_id,
        p_transfer_id,
        p_actor_user_id,
        'entitlement_transferred',
        p_old_holder_user_id,
        p_new_holder_user_id,
        v_old_hash_prefix,
        v_new_hash_prefix,
        jsonb_build_object('source_type', p_source_type)
    );

    INSERT INTO public.rebook_audit_events (
        organization_id,
        facility_id,
        reservation_id,
        listing_id,
        transfer_id,
        actor_user_id,
        event_type,
        old_holder_user_id,
        new_holder_user_id,
        old_token_hash_prefix,
        new_token_hash_prefix,
        metadata
    ) VALUES (
        v_fac.organization_id,
        v_fac.id,
        v_res.id,
        p_listing_id,
        p_transfer_id,
        p_actor_user_id,
        'qr_rotated',
        p_old_holder_user_id,
        p_new_holder_user_id,
        v_old_hash_prefix,
        v_new_hash_prefix,
        jsonb_build_object('source_type', p_source_type)
    );

    -- Cancel any other open listings/transfers on this reservation.
    UPDATE public.rebook_listings
    SET status = 'cancelled',
        status_reason = 'superseded_by_completed_transfer',
        cancelled_at = now(),
        updated_at = now()
    WHERE reservation_id = v_res.id
      AND status IN ('active', 'claimed_awaiting_payment', 'payment_marked_sent')
      AND (p_listing_id IS NULL OR id != p_listing_id);

    UPDATE public.rebook_transfers
    SET status = 'cancelled',
        transfer_token_hash = NULL,
        status_reason = 'superseded_by_completed_transfer',
        cancelled_at = now(),
        updated_at = now()
    WHERE reservation_id = v_res.id
      AND status IN ('pending', 'awaiting_payment', 'payment_marked_sent')
      AND (p_transfer_id IS NULL OR id != p_transfer_id);

    PERFORM public._insert_rebook_notification(
        p_old_holder_user_id,
        'rebook_transfer_completed',
        'Booking transfer completed',
        format('Your booking at %s (%s) has been transferred. Your previous QR pass and reference code can no longer be used for check-in.', v_fac.name, v_res.booking_date),
        'View Bookings',
        '/player/bookings',
        v_fac.organization_id,
        v_fac.id,
        p_actor_user_id,
        'rebook_done_old:' || p_source_type || ':' || COALESCE(p_listing_id::TEXT, p_transfer_id::TEXT),
        jsonb_build_object('reservation_id', v_res.id, 'role', 'sender')
    );

    PERFORM public._insert_rebook_notification(
        p_new_holder_user_id,
        'rebook_transfer_completed',
        'You received a booking!',
        format('A confirmed booking at %s (%s) is now in your account with a brand-new QR pass.', v_fac.name, v_res.booking_date),
        'Open QR Pass',
        '/player/bookings',
        v_fac.organization_id,
        v_fac.id,
        p_actor_user_id,
        'rebook_done_new:' || p_source_type || ':' || COALESCE(p_listing_id::TEXT, p_transfer_id::TEXT),
        jsonb_build_object('reservation_id', v_res.id, 'role', 'recipient')
    );

    RETURN jsonb_build_object(
        'reservation_id', v_res.id,
        'pass_id', v_pass_id,
        'qr_rotated', TRUE,
        'new_holder_user_id', p_new_holder_user_id
    );
END;
$$;

REVOKE ALL ON FUNCTION public._rebook_execute_entitlement_transfer(UUID, UUID, UUID, TEXT, UUID, UUID, UUID, NUMERIC)
    FROM PUBLIC, anon, authenticated, service_role;

-- ==============================================================================
-- 7. Harden confirm_booking_checkin() Against Old Reference Code Reuse
--    Transferred bookings MUST check in with the current holder's rotated QR pass.
-- ==============================================================================

CREATE OR REPLACE FUNCTION public.confirm_booking_checkin(
    p_facility_id UUID,
    p_actor_user_id UUID,
    p_qr_token TEXT DEFAULT NULL,
    p_reference_code TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
    v_clean_qr TEXT := NULLIF(trim(COALESCE(p_qr_token, '')), '');
    v_clean_ref TEXT := NULLIF(upper(trim(COALESCE(p_reference_code, ''))), '');
    v_lookup_method TEXT;
    v_token_hash TEXT;
    v_candidate_res_id UUID;
    v_target_fac RECORD;
    v_is_authorized BOOLEAN := false;
    v_pass RECORD;
    v_res RECORD;
    v_pay RECORD;
    v_issue_res JSONB;
    v_now TIMESTAMPTZ := now();
BEGIN
    IF p_facility_id IS NULL OR p_actor_user_id IS NULL THEN
        RETURN jsonb_build_object(
            'success', false,
            'code', 'unauthorized',
            'error', 'Facility ID and authenticated staff user are required.'
        );
    END IF;

    SELECT id, organization_id, name
    INTO v_target_fac
    FROM public.facilities
    WHERE id = p_facility_id;

    IF NOT FOUND THEN
        RETURN jsonb_build_object(
            'success', false,
            'code', 'facility_not_found',
            'error', 'Target facility not found.'
        );
    END IF;

    SELECT EXISTS (
        SELECT 1
        FROM public.organization_members om
        WHERE om.organization_id = v_target_fac.organization_id
          AND om.user_id = p_actor_user_id
          AND om.role = ANY (ARRAY['owner', 'admin', 'staff'])
    ) INTO v_is_authorized;

    IF NOT v_is_authorized THEN
        INSERT INTO public.booking_checkin_audit_events (
            organization_id, facility_id, action, lookup_method, outcome_code, actor_user_id, reference_code
        ) VALUES (
            v_target_fac.organization_id,
            v_target_fac.id,
            'checkin_rejected',
            CASE WHEN v_clean_qr IS NOT NULL THEN 'qr' ELSE 'manual_ref' END,
            'unauthorized_staff',
            p_actor_user_id,
            v_clean_ref
        );
        RETURN jsonb_build_object(
            'success', false,
            'code', 'unauthorized',
            'error', 'You are not authorized to check in guests for this facility.'
        );
    END IF;

    IF v_clean_qr IS NULL AND v_clean_ref IS NULL THEN
        RETURN jsonb_build_object(
            'success', false,
            'code', 'missing_credential',
            'error', 'A QR pass credential or booking reference code is required.'
        );
    END IF;

    IF v_clean_qr IS NOT NULL THEN
        v_lookup_method := 'qr';
        v_token_hash := encode(digest(convert_to(v_clean_qr, 'UTF8'), 'sha256'), 'hex');

        -- Step 1: Unlocked lookup to discover reservation_id so we ALWAYS lock
        -- reservations BEFORE booking_passes (matching Rebook transfer lock order).
        SELECT reservation_id
        INTO v_candidate_res_id
        FROM public.booking_passes
        WHERE token_hash = v_token_hash;

        IF v_candidate_res_id IS NULL THEN
            INSERT INTO public.booking_checkin_audit_events (
                organization_id, facility_id, action, lookup_method, outcome_code, actor_user_id
            ) VALUES (
                v_target_fac.organization_id,
                v_target_fac.id,
                'checkin_rejected',
                'qr',
                'invalid_qr_credential',
                p_actor_user_id
            );
            RETURN jsonb_build_object(
                'success', false,
                'code', 'invalid_qr_credential',
                'error', 'Invalid or unrecognized booking QR pass.'
            );
        END IF;

        -- Step 2: Lock reservation FIRST.
        SELECT *
        INTO v_res
        FROM public.reservations
        WHERE id = v_candidate_res_id
        FOR UPDATE;

        IF NOT FOUND THEN
            INSERT INTO public.booking_checkin_audit_events (
                organization_id, facility_id, action, lookup_method, outcome_code, actor_user_id
            ) VALUES (
                v_target_fac.organization_id,
                v_target_fac.id,
                'checkin_rejected',
                'qr',
                'invalid_qr_credential',
                p_actor_user_id
            );
            RETURN jsonb_build_object(
                'success', false,
                'code', 'invalid_qr_credential',
                'error', 'Invalid or unrecognized booking QR pass.'
            );
        END IF;

        -- Step 3: Lock booking_passes SECOND and RECHECK token_hash under lock
        -- in case a concurrent Rebook transfer rotated the QR credential.
        SELECT *
        INTO v_pass
        FROM public.booking_passes
        WHERE reservation_id = v_res.id
        FOR UPDATE;

        IF NOT FOUND OR v_pass.token_hash IS DISTINCT FROM v_token_hash THEN
            INSERT INTO public.booking_checkin_audit_events (
                organization_id, facility_id, action, lookup_method, outcome_code, actor_user_id
            ) VALUES (
                v_target_fac.organization_id,
                v_target_fac.id,
                'checkin_rejected',
                'qr',
                'invalid_qr_credential',
                p_actor_user_id
            );
            RETURN jsonb_build_object(
                'success', false,
                'code', 'invalid_qr_credential',
                'error', 'Invalid or unrecognized booking QR pass.'
            );
        END IF;
    ELSE
        v_lookup_method := 'manual_ref';
        SELECT *
        INTO v_res
        FROM public.reservations
        WHERE reference_code = v_clean_ref
        FOR UPDATE;

        IF FOUND THEN
            SELECT *
            INTO v_pass
            FROM public.booking_passes
            WHERE reservation_id = v_res.id
            FOR UPDATE;
        END IF;
    END IF;

    IF v_res.id IS NULL THEN
        INSERT INTO public.booking_checkin_audit_events (
            organization_id, facility_id, reference_code, action, lookup_method, outcome_code, actor_user_id
        ) VALUES (
            v_target_fac.organization_id,
            v_target_fac.id,
            v_clean_ref,
            'checkin_rejected',
            v_lookup_method,
            'not_found',
            p_actor_user_id
        );
        RETURN jsonb_build_object(
            'success', false,
            'code', 'not_found',
            'error', 'Booking not found.'
        );
    END IF;

    IF v_res.facility_id != v_target_fac.id THEN
        INSERT INTO public.booking_checkin_audit_events (
            organization_id, facility_id, action, lookup_method, outcome_code, actor_user_id, metadata
        ) VALUES (
            v_target_fac.organization_id,
            v_target_fac.id,
            'checkin_rejected',
            v_lookup_method,
            'wrong_facility',
            p_actor_user_id,
            jsonb_build_object('note', 'Cross-facility booking rejected')
        );
        RETURN jsonb_build_object(
            'success', false,
            'code', 'wrong_facility',
            'error', 'This booking belongs to a different facility and cannot be checked in here.'
        );
    END IF;

    -- Block manual reference-code check-in on transferred bookings so former holders
    -- cannot check in using the old reference code.
    IF v_lookup_method = 'manual_ref' AND (
        (v_res.entitlement_user_id IS NOT NULL AND v_res.entitlement_user_id IS DISTINCT FROM v_res.user_id)
        OR EXISTS (
            SELECT 1 FROM public.rebook_audit_events e
            WHERE e.reservation_id = v_res.id
              AND e.event_type = 'entitlement_transferred'
        )
    ) THEN
        INSERT INTO public.booking_checkin_audit_events (
            organization_id, facility_id, reservation_id, booking_pass_id, reference_code,
            action, lookup_method, outcome_code, actor_user_id, metadata
        ) VALUES (
            v_target_fac.organization_id, v_target_fac.id, v_res.id, v_pass.id, v_res.reference_code,
            'checkin_rejected', v_lookup_method, 'rebook_qr_required', p_actor_user_id,
            jsonb_build_object('note', 'Transferred booking requires rotated QR credential')
        );
        RETURN jsonb_build_object(
            'success', false,
            'code', 'rebook_qr_required',
            'reference_code', v_res.reference_code,
            'error', 'This booking was transferred via Rebook. Scan the current holder''s rotated QR pass to check in.'
        );
    END IF;

    SELECT *
    INTO v_pay
    FROM public.payments
    WHERE reservation_id = v_res.id
    ORDER BY created_at DESC
    LIMIT 1;

    IF v_res.status IN ('cancelled', 'declined') THEN
        INSERT INTO public.booking_checkin_audit_events (
            organization_id, facility_id, reservation_id, booking_pass_id, reference_code,
            action, lookup_method, outcome_code, actor_user_id
        ) VALUES (
            v_target_fac.organization_id, v_target_fac.id, v_res.id, v_pass.id, v_res.reference_code,
            'checkin_rejected', v_lookup_method, 'reservation_cancelled', p_actor_user_id
        );
        RETURN jsonb_build_object(
            'success', false,
            'code', 'reservation_cancelled',
            'reference_code', v_res.reference_code,
            'reservation_status', v_res.status,
            'error', 'This reservation has been cancelled and cannot be checked in.'
        );
    END IF;

    IF v_res.status = 'expired' THEN
        INSERT INTO public.booking_checkin_audit_events (
            organization_id, facility_id, reservation_id, booking_pass_id, reference_code,
            action, lookup_method, outcome_code, actor_user_id
        ) VALUES (
            v_target_fac.organization_id, v_target_fac.id, v_res.id, v_pass.id, v_res.reference_code,
            'checkin_rejected', v_lookup_method, 'reservation_expired', p_actor_user_id
        );
        RETURN jsonb_build_object(
            'success', false,
            'code', 'reservation_expired',
            'reference_code', v_res.reference_code,
            'reservation_status', v_res.status,
            'error', 'This reservation has expired and cannot be checked in.'
        );
    END IF;

    IF v_pay.id IS NOT NULL AND v_pay.status IN ('refunded', 'partially_refunded', 'disputed', 'cancelled') THEN
        INSERT INTO public.booking_checkin_audit_events (
            organization_id, facility_id, reservation_id, booking_pass_id, reference_code,
            action, lookup_method, outcome_code, actor_user_id
        ) VALUES (
            v_target_fac.organization_id, v_target_fac.id, v_res.id, v_pass.id, v_res.reference_code,
            'checkin_rejected', v_lookup_method, 'payment_' || v_pay.status, p_actor_user_id
        );
        RETURN jsonb_build_object(
            'success', false,
            'code', 'payment_refunded_or_cancelled',
            'reference_code', v_res.reference_code,
            'payment_status', v_pay.status,
            'error', 'Payment for this booking was refunded or cancelled. Check-in is not allowed.'
        );
    END IF;

    IF v_pass.id IS NOT NULL AND v_pass.status = 'revoked' THEN
        INSERT INTO public.booking_checkin_audit_events (
            organization_id, facility_id, reservation_id, booking_pass_id, reference_code,
            action, lookup_method, outcome_code, actor_user_id
        ) VALUES (
            v_target_fac.organization_id, v_target_fac.id, v_res.id, v_pass.id, v_res.reference_code,
            'checkin_rejected', v_lookup_method, 'pass_revoked', p_actor_user_id
        );
        RETURN jsonb_build_object(
            'success', false,
            'code', 'pass_revoked',
            'reference_code', v_res.reference_code,
            'error', 'This digital booking pass has been revoked.'
        );
    END IF;

    IF NOT public._is_reservation_authoritatively_confirmed(v_res.id) THEN
        INSERT INTO public.booking_checkin_audit_events (
            organization_id, facility_id, reservation_id, booking_pass_id, reference_code,
            action, lookup_method, outcome_code, actor_user_id
        ) VALUES (
            v_target_fac.organization_id, v_target_fac.id, v_res.id, v_pass.id, v_res.reference_code,
            'checkin_rejected', v_lookup_method, 'payment_not_verified', p_actor_user_id
        );
        RETURN jsonb_build_object(
            'success', false,
            'code', 'payment_not_verified',
            'reference_code', v_res.reference_code,
            'reservation_status', v_res.status,
            'payment_status', COALESCE(v_pay.status, 'pending'),
            'error', 'Payment is not authoritatively verified. Only confirmed, paid bookings can be checked in.'
        );
    END IF;

    IF v_res.checked_in_at IS NOT NULL OR (v_pass.id IS NOT NULL AND v_pass.status = 'checked_in') THEN
        INSERT INTO public.booking_checkin_audit_events (
            organization_id, facility_id, reservation_id, booking_pass_id, reference_code,
            action, lookup_method, outcome_code, actor_user_id, metadata
        ) VALUES (
            v_target_fac.organization_id,
            v_target_fac.id,
            v_res.id,
            v_pass.id,
            v_res.reference_code,
            'checkin_rejected',
            v_lookup_method,
            'already_checked_in',
            p_actor_user_id,
            jsonb_build_object('original_checked_in_at', COALESCE(v_res.checked_in_at, v_pass.checked_in_at))
        );
        RETURN jsonb_build_object(
            'success', false,
            'code', 'already_checked_in',
            'reference_code', v_res.reference_code,
            'reservation_id', v_res.id,
            'checked_in_at', COALESCE(v_res.checked_in_at, v_pass.checked_in_at),
            'checked_in_by', COALESCE(v_res.checked_in_by, v_pass.checked_in_by),
            'error', 'This booking has already been checked in.'
        );
    END IF;

    IF v_pass.id IS NULL THEN
        v_issue_res := public.issue_booking_pass_for_reservation(v_res.id);
        SELECT *
        INTO v_pass
        FROM public.booking_passes
        WHERE reservation_id = v_res.id
        FOR UPDATE;
    END IF;

    UPDATE public.reservations
    SET checked_in_at = v_now,
        checked_in_by = p_actor_user_id,
        updated_at = v_now
    WHERE id = v_res.id
      AND checked_in_at IS NULL;

    IF NOT FOUND THEN
        RETURN jsonb_build_object(
            'success', false,
            'code', 'already_checked_in',
            'reference_code', v_res.reference_code,
            'error', 'This booking was already checked in.'
        );
    END IF;

    IF v_pass.id IS NOT NULL THEN
        UPDATE public.booking_passes
        SET status = 'checked_in',
            checked_in_at = v_now,
            checked_in_by = p_actor_user_id,
            updated_at = v_now
        WHERE id = v_pass.id
          AND status = 'active';
    END IF;

    INSERT INTO public.booking_checkin_audit_events (
        organization_id,
        facility_id,
        reservation_id,
        booking_pass_id,
        reference_code,
        action,
        lookup_method,
        outcome_code,
        actor_user_id,
        metadata
    ) VALUES (
        v_target_fac.organization_id,
        v_target_fac.id,
        v_res.id,
        v_pass.id,
        v_res.reference_code,
        'checkin_confirmed',
        v_lookup_method,
        'checked_in',
        p_actor_user_id,
        jsonb_build_object('checked_in_at', v_now)
    );

    RETURN jsonb_build_object(
        'success', true,
        'code', 'checked_in',
        'reservation_id', v_res.id,
        'reference_code', v_res.reference_code,
        'pass_id', v_pass.id,
        'checked_in_at', v_now,
        'checked_in_by', p_actor_user_id
    );
END;
$$;

REVOKE ALL ON FUNCTION public.confirm_booking_checkin(UUID, UUID, TEXT, TEXT)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.confirm_booking_checkin(UUID, UUID, TEXT, TEXT)
    TO service_role;

-- ==============================================================================
-- 8. Update get_my_player_bookings() to Mask QR Pass for Transferred-Out Holders
--    Exact same RETURNS TABLE signature as migration 011.
-- ==============================================================================

CREATE OR REPLACE FUNCTION public.get_my_player_bookings()
RETURNS TABLE (
    reservation_id UUID,
    reference_code VARCHAR,
    facility_id UUID,
    facility_name TEXT,
    facility_address TEXT,
    court_id UUID,
    court_name TEXT,
    sport_type TEXT,
    booking_date DATE,
    start_time TIMESTAMPTZ,
    end_time TIMESTAMPTZ,
    time_slot_label TEXT,
    duration_minutes INT,
    price NUMERIC,
    currency TEXT,
    status TEXT,
    checked_in_at TIMESTAMPTZ,
    qr_pass_token TEXT,
    pass_status TEXT
)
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

    RETURN QUERY
    SELECT
        r.id AS reservation_id,
        r.reference_code::VARCHAR AS reference_code,
        r.facility_id,
        f.name AS facility_name,
        f.address AS facility_address,
        r.court_id,
        c.name AS court_name,
        c.sport_type,
        r.booking_date,
        r.start_time,
        r.end_time,
        r.time_slot_label,
        r.duration_minutes,
        r.price,
        f.currency,
        r.status,
        r.checked_in_at,
        CASE
            WHEN COALESCE(r.entitlement_user_id, r.user_id) = v_uid THEN bp.pass_token
            ELSE NULL
        END AS qr_pass_token,
        CASE
            WHEN COALESCE(r.entitlement_user_id, r.user_id) = v_uid THEN bp.status::TEXT
            ELSE 'transferred'
        END AS pass_status
    FROM public.reservations r
    JOIN public.facilities f ON f.id = r.facility_id
    JOIN public.courts c ON c.id = r.court_id
    LEFT JOIN public.booking_passes bp ON bp.reservation_id = r.id
    WHERE (r.user_id = v_uid OR r.entitlement_user_id = v_uid)
    ORDER BY r.start_time DESC;
END;
$$;

REVOKE ALL ON FUNCTION public.get_my_player_bookings() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_player_bookings() TO authenticated;

CREATE OR REPLACE FUNCTION public.get_my_rebook_booking_states()
RETURNS TABLE (
    reservation_id UUID,
    is_current_holder BOOLEAN,
    is_original_payer BOOLEAN,
    is_transferred_out BOOLEAN,
    is_transferred_in BOOLEAN,
    rebook_enabled BOOLEAN,
    transfers_enabled BOOLEAN,
    resale_enabled BOOLEAN,
    cutoff_minutes_before_start INT,
    max_resale_markup_percent NUMERIC,
    allow_retransfer BOOLEAN,
    active_listing_id UUID,
    active_listing_status TEXT,
    active_transfer_id UUID,
    active_transfer_status TEXT
)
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

    RETURN QUERY
    SELECT
        r.id AS reservation_id,
        (COALESCE(r.entitlement_user_id, r.user_id) = v_uid) AS is_current_holder,
        (r.user_id = v_uid) AS is_original_payer,
        (r.user_id = v_uid AND r.entitlement_user_id IS NOT NULL AND r.entitlement_user_id != v_uid) AS is_transferred_out,
        (r.entitlement_user_id = v_uid AND r.user_id IS DISTINCT FROM v_uid) AS is_transferred_in,
        COALESCE(p.rebook_enabled, FALSE) AS rebook_enabled,
        COALESCE(p.transfers_enabled, FALSE) AS transfers_enabled,
        COALESCE(p.resale_enabled, FALSE) AS resale_enabled,
        COALESCE(p.cutoff_minutes_before_start, 120) AS cutoff_minutes_before_start,
        COALESCE(p.max_resale_markup_percent, 0.00)::NUMERIC AS max_resale_markup_percent,
        COALESCE(p.allow_retransfer, FALSE) AS allow_retransfer,
        rl.id AS active_listing_id,
        rl.status AS active_listing_status,
        rt.id AS active_transfer_id,
        rt.status AS active_transfer_status
    FROM public.reservations r
    LEFT JOIN public.facility_rebook_policies p ON p.facility_id = r.facility_id
    LEFT JOIN LATERAL (
        SELECT l.id, l.status
        FROM public.rebook_listings l
        WHERE l.reservation_id = r.id
          AND l.status IN ('active', 'claimed_awaiting_payment', 'payment_marked_sent')
        LIMIT 1
    ) rl ON TRUE
    LEFT JOIN LATERAL (
        SELECT t.id, t.status
        FROM public.rebook_transfers t
        WHERE t.reservation_id = r.id
          AND t.status IN ('pending', 'awaiting_payment', 'payment_marked_sent')
        LIMIT 1
    ) rt ON TRUE
    WHERE (r.user_id = v_uid OR r.entitlement_user_id = v_uid);
END;
$$;

REVOKE ALL ON FUNCTION public.get_my_rebook_booking_states() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_rebook_booking_states() TO authenticated;

-- ==============================================================================
-- 9. Facility Policy RPCs (Owner/Admin Write, Staff Read)
-- ==============================================================================

CREATE OR REPLACE FUNCTION public.get_facility_rebook_policy(p_facility_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_policy RECORD;
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'Authentication required.';
    END IF;

    IF NOT public.is_facility_staff(p_facility_id) THEN
        RAISE EXCEPTION 'Not authorized to view this facility''s Rebook policy.';
    END IF;

    SELECT * INTO v_policy
    FROM public._rebook_get_effective_policy(p_facility_id);

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Facility not found.';
    END IF;

    RETURN jsonb_build_object(
        'facility_id', v_policy.facility_id,
        'organization_id', v_policy.organization_id,
        'rebook_enabled', v_policy.rebook_enabled,
        'transfers_enabled', v_policy.transfers_enabled,
        'resale_enabled', v_policy.resale_enabled,
        'cutoff_minutes_before_start', v_policy.cutoff_minutes_before_start,
        'max_resale_markup_percent', v_policy.max_resale_markup_percent,
        'allow_retransfer', v_policy.allow_retransfer,
        'require_verified_payment', v_policy.require_verified_payment
    );
END;
$$;

REVOKE ALL ON FUNCTION public.get_facility_rebook_policy(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_facility_rebook_policy(UUID) TO authenticated;

CREATE OR REPLACE FUNCTION public.upsert_facility_rebook_policy(
    p_facility_id UUID,
    p_rebook_enabled BOOLEAN,
    p_transfers_enabled BOOLEAN,
    p_resale_enabled BOOLEAN,
    p_cutoff_minutes_before_start INT,
    p_max_resale_markup_percent NUMERIC,
    p_allow_retransfer BOOLEAN,
    p_require_verified_payment BOOLEAN DEFAULT TRUE
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_fac RECORD;
    v_row RECORD;
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'Authentication required.';
    END IF;

    IF NOT public.is_facility_staff(p_facility_id, ARRAY['owner', 'admin']) THEN
        RAISE EXCEPTION 'Only facility owners or admins can update Rebook policies.';
    END IF;

    SELECT id, organization_id INTO v_fac
    FROM public.facilities
    WHERE id = p_facility_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Facility not found.';
    END IF;

    IF p_cutoff_minutes_before_start < 15 OR p_cutoff_minutes_before_start > 10080 THEN
        RAISE EXCEPTION 'Cutoff window must be between 15 minutes and 7 days (10080 minutes).';
    END IF;

    IF p_max_resale_markup_percent < 0 OR p_max_resale_markup_percent > 100 THEN
        RAISE EXCEPTION 'Maximum resale markup must be between 0%% and 100%%.';
    END IF;

    IF p_require_verified_payment IS FALSE THEN
        RAISE EXCEPTION 'Verified captured payment is mandatory for LockACourt Rebook and cannot be disabled.';
    END IF;

    INSERT INTO public.facility_rebook_policies (
        facility_id,
        organization_id,
        rebook_enabled,
        transfers_enabled,
        resale_enabled,
        cutoff_minutes_before_start,
        max_resale_markup_percent,
        allow_retransfer,
        require_verified_payment,
        updated_by,
        updated_at
    ) VALUES (
        v_fac.id,
        v_fac.organization_id,
        COALESCE(p_rebook_enabled, FALSE),
        COALESCE(p_transfers_enabled, FALSE),
        COALESCE(p_resale_enabled, FALSE),
        p_cutoff_minutes_before_start,
        round(p_max_resale_markup_percent, 2),
        COALESCE(p_allow_retransfer, FALSE),
        TRUE,
        v_uid,
        now()
    )
    ON CONFLICT (facility_id) DO UPDATE SET
        rebook_enabled = EXCLUDED.rebook_enabled,
        transfers_enabled = EXCLUDED.transfers_enabled,
        resale_enabled = EXCLUDED.resale_enabled,
        cutoff_minutes_before_start = EXCLUDED.cutoff_minutes_before_start,
        max_resale_markup_percent = EXCLUDED.max_resale_markup_percent,
        allow_retransfer = EXCLUDED.allow_retransfer,
        require_verified_payment = TRUE,
        updated_by = v_uid,
        updated_at = now()
    RETURNING * INTO v_row;

    INSERT INTO public.rebook_audit_events (
        organization_id,
        facility_id,
        actor_user_id,
        event_type,
        metadata
    ) VALUES (
        v_fac.organization_id,
        v_fac.id,
        v_uid,
        'policy_updated',
        jsonb_build_object(
            'rebook_enabled', v_row.rebook_enabled,
            'transfers_enabled', v_row.transfers_enabled,
            'resale_enabled', v_row.resale_enabled,
            'cutoff_minutes_before_start', v_row.cutoff_minutes_before_start,
            'max_resale_markup_percent', v_row.max_resale_markup_percent,
            'allow_retransfer', v_row.allow_retransfer,
            'require_verified_payment', v_row.require_verified_payment
        )
    );

    RETURN jsonb_build_object(
        'facility_id', v_row.facility_id,
        'organization_id', v_row.organization_id,
        'rebook_enabled', v_row.rebook_enabled,
        'transfers_enabled', v_row.transfers_enabled,
        'resale_enabled', v_row.resale_enabled,
        'cutoff_minutes_before_start', v_row.cutoff_minutes_before_start,
        'max_resale_markup_percent', v_row.max_resale_markup_percent,
        'allow_retransfer', v_row.allow_retransfer,
        'require_verified_payment', v_row.require_verified_payment
    );
END;
$$;

REVOKE ALL ON FUNCTION public.upsert_facility_rebook_policy(UUID, BOOLEAN, BOOLEAN, BOOLEAN, INT, NUMERIC, BOOLEAN, BOOLEAN)
    FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.upsert_facility_rebook_policy(UUID, BOOLEAN, BOOLEAN, BOOLEAN, INT, NUMERIC, BOOLEAN, BOOLEAN)
    TO authenticated;

-- ==============================================================================
-- 10. Public/Player Resale Listing RPCs (External P2P Payments ONLY)
-- ==============================================================================

CREATE OR REPLACE FUNCTION public.create_rebook_listing(
    p_reservation_id UUID,
    p_asking_price NUMERIC,
    p_payment_method_hint TEXT DEFAULT 'GCash / Bank Transfer',
    p_external_payment_note TEXT DEFAULT NULL,
    p_seller_notes TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_elig JSONB;
    v_orig_price NUMERIC(10, 2);
    v_max_markup NUMERIC(5, 2);
    v_max_price NUMERIC(10, 2);
    v_listing RECORD;
BEGIN
    v_elig := public._rebook_validate_reservation_eligible(p_reservation_id, v_uid, 'resale');
    v_orig_price := (v_elig->>'price')::NUMERIC(10, 2);
    v_max_markup := (v_elig->>'max_resale_markup_percent')::NUMERIC(5, 2);
    v_max_price := round(v_orig_price * (1 + v_max_markup / 100.0), 2);

    IF p_asking_price IS NULL OR p_asking_price <= 0 THEN
        RAISE EXCEPTION 'Asking price must be greater than zero.';
    END IF;

    IF p_asking_price > v_max_price THEN
        RAISE EXCEPTION 'Asking price exceeds the venue limit (%). Maximum allowed: %.',
            v_max_markup || '% markup', v_max_price;
    END IF;

    INSERT INTO public.rebook_listings (
        reservation_id,
        organization_id,
        facility_id,
        seller_user_id,
        original_price,
        asking_price,
        currency,
        payment_method_hint,
        external_payment_note,
        seller_notes,
        status,
        expires_at
    ) VALUES (
        p_reservation_id,
        (v_elig->>'organization_id')::UUID,
        (v_elig->>'facility_id')::UUID,
        v_uid,
        v_orig_price,
        round(p_asking_price, 2),
        v_elig->>'currency',
        COALESCE(NULLIF(trim(p_payment_method_hint), ''), 'GCash / Bank Transfer'),
        NULLIF(trim(COALESCE(p_external_payment_note, '')), ''),
        NULLIF(trim(COALESCE(p_seller_notes, '')), ''),
        'active',
        (v_elig->>'cutoff_at')::TIMESTAMPTZ
    )
    RETURNING * INTO v_listing;

    INSERT INTO public.rebook_audit_events (
        organization_id,
        facility_id,
        reservation_id,
        listing_id,
        actor_user_id,
        event_type,
        old_holder_user_id,
        metadata
    ) VALUES (
        v_listing.organization_id,
        v_listing.facility_id,
        v_listing.reservation_id,
        v_listing.id,
        v_uid,
        'listing_created',
        v_uid,
        jsonb_build_object(
            'original_price', v_listing.original_price,
            'asking_price', v_listing.asking_price,
            'payment_method_hint', v_listing.payment_method_hint
        )
    );

    RETURN jsonb_build_object(
        'listing_id', v_listing.id,
        'reservation_id', v_listing.reservation_id,
        'asking_price', v_listing.asking_price,
        'original_price', v_listing.original_price,
        'currency', v_listing.currency,
        'status', v_listing.status,
        'expires_at', v_listing.expires_at
    );
END;
$$;

REVOKE ALL ON FUNCTION public.create_rebook_listing(UUID, NUMERIC, TEXT, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_rebook_listing(UUID, NUMERIC, TEXT, TEXT, TEXT) TO authenticated;

CREATE OR REPLACE FUNCTION public.browse_rebook_listings(
    p_sport_type TEXT DEFAULT NULL,
    p_search TEXT DEFAULT NULL,
    p_facility_id UUID DEFAULT NULL
)
RETURNS TABLE (
    listing_id UUID,
    facility_id UUID,
    facility_name TEXT,
    facility_address TEXT,
    court_name TEXT,
    sport_type TEXT,
    booking_date DATE,
    start_time TIMESTAMPTZ,
    end_time TIMESTAMPTZ,
    time_slot_label TEXT,
    duration_minutes INT,
    original_price NUMERIC,
    asking_price NUMERIC,
    currency TEXT,
    payment_method_hint TEXT,
    seller_display_name TEXT,
    seller_notes TEXT,
    expires_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_pattern TEXT;
BEGIN
    IF p_search IS NOT NULL AND trim(p_search) != '' THEN
        v_pattern := '%' || replace(replace(replace(trim(p_search), '\', '\\'), '%', '\%'), '_', '\_') || '%';
    END IF;

    RETURN QUERY
    SELECT
        l.id AS listing_id,
        l.facility_id,
        f.name AS facility_name,
        f.address AS facility_address,
        c.name AS court_name,
        c.sport_type,
        r.booking_date,
        r.start_time,
        r.end_time,
        r.time_slot_label,
        r.duration_minutes,
        l.original_price,
        l.asking_price,
        l.currency,
        l.payment_method_hint,
        COALESCE(pp.display_name, 'LockACourt Player') AS seller_display_name,
        l.seller_notes,
        l.expires_at,
        l.created_at
    FROM public.rebook_listings l
    JOIN public.reservations r ON r.id = l.reservation_id
    JOIN public.facilities f ON f.id = l.facility_id
    JOIN public.courts c ON c.id = r.court_id
    LEFT JOIN public.player_profiles pp ON pp.user_id = l.seller_user_id
    LEFT JOIN public.facility_rebook_policies p ON p.facility_id = l.facility_id
    WHERE l.status = 'active'
      AND l.expires_at > now()
      AND r.status = 'confirmed'
      AND r.checked_in_at IS NULL
      AND r.start_time > now() + make_interval(mins => COALESCE(p.cutoff_minutes_before_start, 120))
      AND f.is_active = TRUE
      AND f.is_demo = FALSE
      AND COALESCE(p.rebook_enabled, FALSE) = TRUE
      AND COALESCE(p.resale_enabled, FALSE) = TRUE
      AND public._is_reservation_authoritatively_confirmed(r.id)
      AND (v_uid IS NULL OR NOT public.are_players_blocked(v_uid, l.seller_user_id))
      AND (p_facility_id IS NULL OR l.facility_id = p_facility_id)
      AND (p_sport_type IS NULL OR trim(p_sport_type) = '' OR lower(c.sport_type) = lower(trim(p_sport_type)))
      AND (
          v_pattern IS NULL
          OR f.name ILIKE v_pattern ESCAPE '\'
          OR COALESCE(f.address, '') ILIKE v_pattern ESCAPE '\'
          OR c.name ILIKE v_pattern ESCAPE '\'
      )
    ORDER BY r.start_time ASC, l.asking_price ASC
    LIMIT 100;
END;
$$;

REVOKE ALL ON FUNCTION public.browse_rebook_listings(TEXT, TEXT, UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.browse_rebook_listings(TEXT, TEXT, UUID) TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.claim_rebook_listing(p_listing_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_listing RECORD;
    v_res RECORD;
    v_fac RECORD;
    v_policy RECORD;
    v_cutoff_at TIMESTAMPTZ;
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'Please sign in to claim a resale listing.';
    END IF;

    SELECT * INTO v_listing
    FROM public.rebook_listings
    WHERE id = p_listing_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Resale listing not found.';
    END IF;

    IF v_listing.seller_user_id = v_uid THEN
        RAISE EXCEPTION 'You cannot claim your own resale listing.';
    END IF;

    IF v_listing.status != 'active' THEN
        RAISE EXCEPTION 'This listing is no longer available to claim.';
    END IF;

    IF public.are_players_blocked(v_listing.seller_user_id, v_uid) THEN
        RAISE EXCEPTION 'You cannot interact with this listing.';
    END IF;

    SELECT * INTO v_res
    FROM public.reservations
    WHERE id = v_listing.reservation_id
    FOR UPDATE;

    SELECT id, name, is_active, is_demo INTO v_fac
    FROM public.facilities
    WHERE id = v_listing.facility_id;

    IF NOT FOUND OR v_fac.is_active IS NOT TRUE OR v_fac.is_demo IS TRUE THEN
        RAISE EXCEPTION 'This venue is no longer eligible for resale listings.';
    END IF;

    SELECT * INTO v_policy
    FROM public._rebook_get_effective_policy(v_fac.id);

    IF v_policy.rebook_enabled IS NOT TRUE OR v_policy.resale_enabled IS NOT TRUE THEN
        RAISE EXCEPTION 'This venue has disabled booking resale listings.';
    END IF;

    v_cutoff_at := v_res.start_time - make_interval(mins => v_policy.cutoff_minutes_before_start);
    IF now() >= v_listing.expires_at OR now() >= v_cutoff_at THEN
        UPDATE public.rebook_listings
        SET status = 'expired',
            status_reason = 'past_cutoff_window',
            updated_at = now()
        WHERE id = v_listing.id;
        RAISE EXCEPTION 'This listing has passed the venue''s Rebook cutoff window.';
    END IF;

    IF NOT FOUND OR v_res.status != 'confirmed' OR v_res.checked_in_at IS NOT NULL THEN
        UPDATE public.rebook_listings
        SET status = 'cancelled',
            status_reason = 'reservation_no_longer_eligible',
            cancelled_at = now(),
            updated_at = now()
        WHERE id = v_listing.id;
        RAISE EXCEPTION 'The underlying reservation is no longer eligible.';
    END IF;

    PERFORM public._rebook_assert_payment_eligible(v_res.id, TRUE);

    UPDATE public.rebook_listings
    SET buyer_user_id = v_uid,
        status = 'claimed_awaiting_payment',
        claimed_at = now(),
        external_payment_ref = NULL,
        payment_marked_at = NULL,
        updated_at = now()
    WHERE id = v_listing.id
    RETURNING * INTO v_listing;

    INSERT INTO public.rebook_audit_events (
        organization_id,
        facility_id,
        reservation_id,
        listing_id,
        actor_user_id,
        event_type,
        old_holder_user_id,
        new_holder_user_id,
        metadata
    ) VALUES (
        v_listing.organization_id,
        v_listing.facility_id,
        v_listing.reservation_id,
        v_listing.id,
        v_uid,
        'listing_claimed',
        v_listing.seller_user_id,
        v_uid,
        jsonb_build_object('asking_price', v_listing.asking_price)
    );

    PERFORM public._insert_rebook_notification(
        v_listing.seller_user_id,
        'rebook_listing_claimed',
        'Your Rebook listing was claimed',
        format('A player claimed your booking at %s (%s). Wait for external payment before confirming transfer.', v_fac.name, v_res.booking_date),
        'Review Listing',
        '/player/rebook',
        v_listing.organization_id,
        v_listing.facility_id,
        v_uid,
        'rebook_claim:' || v_listing.id::TEXT || ':' || v_uid::TEXT || ':' || extract(epoch from now())::BIGINT::TEXT,
        jsonb_build_object('listing_id', v_listing.id),
        'high'
    );

    RETURN jsonb_build_object(
        'listing_id', v_listing.id,
        'status', v_listing.status,
        'asking_price', v_listing.asking_price,
        'currency', v_listing.currency,
        'payment_method_hint', v_listing.payment_method_hint,
        'external_payment_note', v_listing.external_payment_note
    );
END;
$$;

REVOKE ALL ON FUNCTION public.claim_rebook_listing(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.claim_rebook_listing(UUID) TO authenticated;

CREATE OR REPLACE FUNCTION public.mark_rebook_listing_payment_sent(
    p_listing_id UUID,
    p_external_ref TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_listing RECORD;
    v_fac_name TEXT;
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'Authentication required.';
    END IF;

    SELECT * INTO v_listing
    FROM public.rebook_listings
    WHERE id = p_listing_id
    FOR UPDATE;

    IF NOT FOUND OR v_listing.buyer_user_id != v_uid THEN
        RAISE EXCEPTION 'Only the claiming buyer can mark external payment as sent.';
    END IF;

    IF v_listing.status != 'claimed_awaiting_payment' THEN
        RAISE EXCEPTION 'This listing is not awaiting payment.';
    END IF;

    UPDATE public.rebook_listings
    SET status = 'payment_marked_sent',
        external_payment_ref = NULLIF(left(trim(COALESCE(p_external_ref, '')), 120), ''),
        payment_marked_at = now(),
        updated_at = now()
    WHERE id = v_listing.id
    RETURNING * INTO v_listing;

    SELECT name INTO v_fac_name FROM public.facilities WHERE id = v_listing.facility_id;

    INSERT INTO public.rebook_audit_events (
        organization_id,
        facility_id,
        reservation_id,
        listing_id,
        actor_user_id,
        event_type,
        old_holder_user_id,
        new_holder_user_id,
        metadata
    ) VALUES (
        v_listing.organization_id,
        v_listing.facility_id,
        v_listing.reservation_id,
        v_listing.id,
        v_uid,
        'listing_payment_marked_sent',
        v_listing.seller_user_id,
        v_uid,
        jsonb_build_object('has_external_ref', (v_listing.external_payment_ref IS NOT NULL))
    );

    PERFORM public._insert_rebook_notification(
        v_listing.seller_user_id,
        'rebook_listing_claimed',
        'Buyer marked external payment sent',
        format('Verify you received %s%s outside LockACourt for %s, then confirm to rotate the QR pass and complete transfer.', v_listing.currency, v_listing.asking_price, v_fac_name),
        'Confirm Receipt',
        '/player/rebook',
        v_listing.organization_id,
        v_listing.facility_id,
        v_uid,
        'rebook_paid:' || v_listing.id::TEXT || ':' || extract(epoch from now())::BIGINT::TEXT,
        jsonb_build_object('listing_id', v_listing.id),
        'high'
    );

    RETURN jsonb_build_object(
        'listing_id', v_listing.id,
        'status', v_listing.status,
        'payment_marked_at', v_listing.payment_marked_at
    );
END;
$$;

REVOKE ALL ON FUNCTION public.mark_rebook_listing_payment_sent(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mark_rebook_listing_payment_sent(UUID, TEXT) TO authenticated;

CREATE OR REPLACE FUNCTION public.confirm_rebook_listing_payment(p_listing_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_listing RECORD;
    v_xfer JSONB;
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'Authentication required.';
    END IF;

    SELECT * INTO v_listing
    FROM public.rebook_listings
    WHERE id = p_listing_id
    FOR UPDATE;

    IF NOT FOUND OR v_listing.seller_user_id != v_uid THEN
        RAISE EXCEPTION 'Only the seller can confirm external payment receipt.';
    END IF;

    IF v_listing.buyer_user_id IS NULL
       OR v_listing.status NOT IN ('claimed_awaiting_payment', 'payment_marked_sent') THEN
        RAISE EXCEPTION 'This listing has no active buyer claim to confirm.';
    END IF;

    v_xfer := public._rebook_execute_entitlement_transfer(
        v_listing.reservation_id,
        v_listing.seller_user_id,
        v_listing.buyer_user_id,
        'listing',
        v_listing.id,
        NULL,
        v_uid,
        v_listing.asking_price
    );

    UPDATE public.rebook_listings
    SET status = 'completed',
        completed_at = now(),
        updated_at = now()
    WHERE id = v_listing.id
    RETURNING * INTO v_listing;

    INSERT INTO public.rebook_audit_events (
        organization_id,
        facility_id,
        reservation_id,
        listing_id,
        actor_user_id,
        event_type,
        old_holder_user_id,
        new_holder_user_id,
        metadata
    ) VALUES (
        v_listing.organization_id,
        v_listing.facility_id,
        v_listing.reservation_id,
        v_listing.id,
        v_uid,
        'listing_completed',
        v_listing.seller_user_id,
        v_listing.buyer_user_id,
        jsonb_build_object(
            'asking_price', v_listing.asking_price,
            'payment_mode', 'external_p2p'
        )
    );

    RETURN jsonb_build_object(
        'listing_id', v_listing.id,
        'status', v_listing.status,
        'completed_at', v_listing.completed_at,
        'transfer', v_xfer
    );
END;
$$;

REVOKE ALL ON FUNCTION public.confirm_rebook_listing_payment(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.confirm_rebook_listing_payment(UUID) TO authenticated;

CREATE OR REPLACE FUNCTION public.release_rebook_listing_claim(
    p_listing_id UUID,
    p_reason TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_listing RECORD;
    v_new_status TEXT;
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'Authentication required.';
    END IF;

    SELECT * INTO v_listing
    FROM public.rebook_listings
    WHERE id = p_listing_id
    FOR UPDATE;

    IF NOT FOUND OR v_listing.buyer_user_id != v_uid THEN
        RAISE EXCEPTION 'Only the claiming buyer can release this claim.';
    END IF;

    IF v_listing.status NOT IN ('claimed_awaiting_payment', 'payment_marked_sent') THEN
        RAISE EXCEPTION 'This claim cannot be released in its current state.';
    END IF;

    v_new_status := CASE WHEN now() < v_listing.expires_at THEN 'active' ELSE 'expired' END;

    UPDATE public.rebook_listings
    SET buyer_user_id = NULL,
        status = v_new_status,
        status_reason = NULLIF(left(trim(COALESCE(p_reason, 'buyer_released')), 250), ''),
        claimed_at = NULL,
        payment_marked_at = NULL,
        external_payment_ref = NULL,
        updated_at = now()
    WHERE id = v_listing.id;

    INSERT INTO public.rebook_audit_events (
        organization_id,
        facility_id,
        reservation_id,
        listing_id,
        actor_user_id,
        event_type,
        old_holder_user_id,
        new_holder_user_id,
        metadata
    ) VALUES (
        v_listing.organization_id,
        v_listing.facility_id,
        v_listing.reservation_id,
        v_listing.id,
        v_uid,
        'listing_claim_released',
        v_listing.seller_user_id,
        v_uid,
        jsonb_build_object('reverted_to', v_new_status)
    );

    RETURN jsonb_build_object('listing_id', v_listing.id, 'status', v_new_status);
END;
$$;

REVOKE ALL ON FUNCTION public.release_rebook_listing_claim(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.release_rebook_listing_claim(UUID, TEXT) TO authenticated;

CREATE OR REPLACE FUNCTION public.reject_rebook_listing_claim(
    p_listing_id UUID,
    p_reason TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_listing RECORD;
    v_prev_buyer UUID;
    v_new_status TEXT;
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'Authentication required.';
    END IF;

    SELECT * INTO v_listing
    FROM public.rebook_listings
    WHERE id = p_listing_id
    FOR UPDATE;

    IF NOT FOUND OR v_listing.seller_user_id != v_uid THEN
        RAISE EXCEPTION 'Only the seller can reject a claim.';
    END IF;

    IF v_listing.status NOT IN ('claimed_awaiting_payment', 'payment_marked_sent') THEN
        RAISE EXCEPTION 'No active claim to reject.';
    END IF;

    v_prev_buyer := v_listing.buyer_user_id;
    v_new_status := CASE WHEN now() < v_listing.expires_at THEN 'active' ELSE 'expired' END;

    UPDATE public.rebook_listings
    SET buyer_user_id = NULL,
        status = v_new_status,
        status_reason = NULLIF(left(trim(COALESCE(p_reason, 'seller_rejected_claim')), 250), ''),
        claimed_at = NULL,
        payment_marked_at = NULL,
        external_payment_ref = NULL,
        updated_at = now()
    WHERE id = v_listing.id;

    INSERT INTO public.rebook_audit_events (
        organization_id,
        facility_id,
        reservation_id,
        listing_id,
        actor_user_id,
        event_type,
        old_holder_user_id,
        new_holder_user_id,
        metadata
    ) VALUES (
        v_listing.organization_id,
        v_listing.facility_id,
        v_listing.reservation_id,
        v_listing.id,
        v_uid,
        'listing_claim_rejected',
        v_listing.seller_user_id,
        v_prev_buyer,
        jsonb_build_object('reverted_to', v_new_status)
    );

    PERFORM public._insert_rebook_notification(
        v_prev_buyer,
        'rebook_transfer_cancelled',
        'Resale claim declined',
        'The seller declined your claim for this booking. No LockACourt funds were charged.',
        'Browse Rebook',
        '/rebook',
        v_listing.organization_id,
        v_listing.facility_id,
        v_uid,
        'rebook_reject:' || v_listing.id::TEXT || ':' || extract(epoch from now())::BIGINT::TEXT,
        jsonb_build_object('listing_id', v_listing.id)
    );

    RETURN jsonb_build_object('listing_id', v_listing.id, 'status', v_new_status);
END;
$$;

REVOKE ALL ON FUNCTION public.reject_rebook_listing_claim(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.reject_rebook_listing_claim(UUID, TEXT) TO authenticated;

CREATE OR REPLACE FUNCTION public.cancel_rebook_listing(
    p_listing_id UUID,
    p_reason TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_listing RECORD;
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'Authentication required.';
    END IF;

    SELECT * INTO v_listing
    FROM public.rebook_listings
    WHERE id = p_listing_id
    FOR UPDATE;

    IF NOT FOUND OR v_listing.seller_user_id != v_uid THEN
        RAISE EXCEPTION 'Only the seller can cancel this resale listing.';
    END IF;

    IF v_listing.status NOT IN ('active', 'claimed_awaiting_payment', 'payment_marked_sent') THEN
        RAISE EXCEPTION 'This listing cannot be cancelled.';
    END IF;

    UPDATE public.rebook_listings
    SET status = 'cancelled',
        status_reason = NULLIF(left(trim(COALESCE(p_reason, 'seller_cancelled')), 250), ''),
        cancelled_at = now(),
        updated_at = now()
    WHERE id = v_listing.id;

    INSERT INTO public.rebook_audit_events (
        organization_id,
        facility_id,
        reservation_id,
        listing_id,
        actor_user_id,
        event_type,
        old_holder_user_id,
        metadata
    ) VALUES (
        v_listing.organization_id,
        v_listing.facility_id,
        v_listing.reservation_id,
        v_listing.id,
        v_uid,
        'listing_cancelled',
        v_listing.seller_user_id,
        jsonb_build_object('had_buyer', (v_listing.buyer_user_id IS NOT NULL))
    );

    IF v_listing.buyer_user_id IS NOT NULL THEN
        PERFORM public._insert_rebook_notification(
            v_listing.buyer_user_id,
            'rebook_transfer_cancelled',
            'Resale listing cancelled',
            'The seller cancelled the resale listing you claimed. No LockACourt funds were charged.',
            'Browse Rebook',
            '/rebook',
            v_listing.organization_id,
            v_listing.facility_id,
            v_uid,
            'rebook_cancel_listing:' || v_listing.id::TEXT,
            jsonb_build_object('listing_id', v_listing.id)
        );
    END IF;

    RETURN jsonb_build_object('listing_id', v_listing.id, 'status', 'cancelled');
END;
$$;

REVOKE ALL ON FUNCTION public.cancel_rebook_listing(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cancel_rebook_listing(UUID, TEXT) TO authenticated;

-- ==============================================================================
-- 11. Direct Booking Transfer RPCs (Token Link OR Explicit Recipient Account)
-- ==============================================================================

CREATE OR REPLACE FUNCTION public.create_direct_rebook_transfer(
    p_reservation_id UUID,
    p_recipient_user_id UUID DEFAULT NULL,
    p_asking_price NUMERIC DEFAULT 0,
    p_payment_method_hint TEXT DEFAULT NULL,
    p_external_payment_note TEXT DEFAULT NULL,
    p_note TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_elig JSONB;
    v_orig_price NUMERIC(10, 2);
    v_max_markup NUMERIC(5, 2);
    v_max_price NUMERIC(10, 2);
    v_raw_b64 TEXT;
    v_plain_token TEXT := NULL;
    v_token_hash TEXT := NULL;
    v_transfer RECORD;
BEGIN
    v_elig := public._rebook_validate_reservation_eligible(p_reservation_id, v_uid, 'transfer');
    v_orig_price := (v_elig->>'price')::NUMERIC(10, 2);
    v_max_markup := (v_elig->>'max_resale_markup_percent')::NUMERIC(5, 2);
    v_max_price := round(v_orig_price * (1 + v_max_markup / 100.0), 2);

    IF p_asking_price IS NULL OR p_asking_price < 0 THEN
        RAISE EXCEPTION 'Transfer amount cannot be negative.';
    END IF;

    IF p_asking_price > v_max_price THEN
        RAISE EXCEPTION 'Transfer amount exceeds the venue limit (%). Maximum allowed: %.',
            v_max_markup || '% markup', v_max_price;
    END IF;

    IF p_recipient_user_id IS NOT NULL THEN
        IF p_recipient_user_id = v_uid THEN
            RAISE EXCEPTION 'Cannot transfer a booking to yourself.';
        END IF;
        IF NOT EXISTS (SELECT 1 FROM auth.users WHERE id = p_recipient_user_id) THEN
            RAISE EXCEPTION 'Recipient account not found.';
        END IF;
        IF public.are_players_blocked(v_uid, p_recipient_user_id) THEN
            RAISE EXCEPTION 'Transfer blocked due to player safety restrictions.';
        END IF;
    ELSE
        v_raw_b64 := replace(
            replace(
                replace(
                    replace(encode(gen_random_bytes(32), 'base64'), '+', '-'),
                    '/', '_'
                ),
                '=', ''
            ),
            E'\n', ''
        );
        v_plain_token := 'LCRB1_' || v_raw_b64;
        v_token_hash := encode(digest(convert_to(v_plain_token, 'UTF8'), 'sha256'), 'hex');
    END IF;

    INSERT INTO public.rebook_transfers (
        reservation_id,
        organization_id,
        facility_id,
        sender_user_id,
        recipient_user_id,
        transfer_token_hash,
        asking_price,
        currency,
        payment_method_hint,
        external_payment_note,
        note,
        status,
        expires_at
    ) VALUES (
        p_reservation_id,
        (v_elig->>'organization_id')::UUID,
        (v_elig->>'facility_id')::UUID,
        v_uid,
        p_recipient_user_id,
        v_token_hash,
        round(p_asking_price, 2),
        v_elig->>'currency',
        NULLIF(trim(COALESCE(p_payment_method_hint, '')), ''),
        NULLIF(trim(COALESCE(p_external_payment_note, '')), ''),
        NULLIF(trim(COALESCE(p_note, '')), ''),
        'pending',
        (v_elig->>'cutoff_at')::TIMESTAMPTZ
    )
    RETURNING * INTO v_transfer;

    INSERT INTO public.rebook_audit_events (
        organization_id,
        facility_id,
        reservation_id,
        transfer_id,
        actor_user_id,
        event_type,
        old_holder_user_id,
        new_holder_user_id,
        metadata
    ) VALUES (
        v_transfer.organization_id,
        v_transfer.facility_id,
        v_transfer.reservation_id,
        v_transfer.id,
        v_uid,
        'transfer_created',
        v_uid,
        p_recipient_user_id,
        jsonb_build_object(
            'mode', CASE WHEN p_recipient_user_id IS NOT NULL THEN 'direct_account' ELSE 'token_link' END,
            'asking_price', v_transfer.asking_price
        )
    );

    IF p_recipient_user_id IS NOT NULL THEN
        PERFORM public._insert_rebook_notification(
            p_recipient_user_id,
            'rebook_transfer_requested',
            'You received a booking transfer invite',
            format('A player wants to transfer a booking at %s to your account.', v_elig->>'facility_name'),
            'Review Transfer',
            '/player/rebook',
            v_transfer.organization_id,
            v_transfer.facility_id,
            v_uid,
            'rebook_transfer_invite:' || v_transfer.id::TEXT,
            jsonb_build_object('transfer_id', v_transfer.id),
            'high'
        );
    END IF;

    RETURN jsonb_build_object(
        'transfer_id', v_transfer.id,
        'reservation_id', v_transfer.reservation_id,
        'status', v_transfer.status,
        'asking_price', v_transfer.asking_price,
        'currency', v_transfer.currency,
        'expires_at', v_transfer.expires_at,
        'transfer_token', v_plain_token
    );
END;
$$;

REVOKE ALL ON FUNCTION public.create_direct_rebook_transfer(UUID, UUID, NUMERIC, TEXT, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_direct_rebook_transfer(UUID, UUID, NUMERIC, TEXT, TEXT, TEXT) TO authenticated;

CREATE OR REPLACE FUNCTION public.accept_rebook_transfer(
    p_transfer_id UUID DEFAULT NULL,
    p_transfer_token TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_token_hash TEXT;
    v_transfer RECORD;
    v_res RECORD;
    v_fac RECORD;
    v_policy RECORD;
    v_cutoff_at TIMESTAMPTZ;
    v_xfer JSONB;
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'Please sign in to accept a booking transfer.';
    END IF;

    IF p_transfer_token IS NOT NULL AND trim(p_transfer_token) != '' THEN
        IF trim(p_transfer_token) !~ '^LCRB1_[A-Za-z0-9_-]{32,128}$' THEN
            RAISE EXCEPTION 'Invalid transfer link token format.';
        END IF;
        v_token_hash := encode(digest(convert_to(trim(p_transfer_token), 'UTF8'), 'sha256'), 'hex');
        SELECT * INTO v_transfer
        FROM public.rebook_transfers
        WHERE transfer_token_hash = v_token_hash
        FOR UPDATE;
    ELSIF p_transfer_id IS NOT NULL THEN
        SELECT * INTO v_transfer
        FROM public.rebook_transfers
        WHERE id = p_transfer_id
        FOR UPDATE;
    ELSE
        RAISE EXCEPTION 'A transfer ID or transfer token is required.';
    END IF;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Transfer invite not found or invalid.';
    END IF;

    IF v_transfer.sender_user_id = v_uid THEN
        RAISE EXCEPTION 'You cannot accept your own transfer.';
    END IF;

    IF v_transfer.recipient_user_id IS NOT NULL AND v_transfer.recipient_user_id != v_uid THEN
        RAISE EXCEPTION 'This transfer invite is reserved for a different player account.';
    END IF;

    IF v_transfer.status != 'pending' THEN
        RAISE EXCEPTION 'This transfer invite is no longer pending.';
    END IF;

    IF public.are_players_blocked(v_transfer.sender_user_id, v_uid) THEN
        RAISE EXCEPTION 'Transfer blocked due to player safety restrictions.';
    END IF;

    -- Revalidate venue policy, cutoff, and payment eligibility on accept.
    SELECT * INTO v_res FROM public.reservations WHERE id = v_transfer.reservation_id FOR UPDATE;
    SELECT id, is_active, is_demo INTO v_fac FROM public.facilities WHERE id = v_transfer.facility_id;
    IF NOT FOUND OR v_fac.is_active IS NOT TRUE OR v_fac.is_demo IS TRUE THEN
        RAISE EXCEPTION 'This venue is no longer eligible for booking transfers.';
    END IF;

    SELECT * INTO v_policy FROM public._rebook_get_effective_policy(v_fac.id);
    IF v_policy.rebook_enabled IS NOT TRUE OR v_policy.transfers_enabled IS NOT TRUE THEN
        RAISE EXCEPTION 'This venue has disabled direct booking transfers.';
    END IF;

    v_cutoff_at := v_res.start_time - make_interval(mins => v_policy.cutoff_minutes_before_start);
    IF now() >= v_transfer.expires_at OR now() >= v_cutoff_at THEN
        UPDATE public.rebook_transfers
        SET status = 'expired',
            transfer_token_hash = NULL,
            status_reason = 'past_cutoff_window',
            updated_at = now()
        WHERE id = v_transfer.id;
        RAISE EXCEPTION 'This transfer invite has passed the venue''s Rebook cutoff window.';
    END IF;

    PERFORM public._rebook_assert_payment_eligible(v_res.id, TRUE);

    IF v_transfer.asking_price = 0 THEN
        v_xfer := public._rebook_execute_entitlement_transfer(
            v_transfer.reservation_id,
            v_transfer.sender_user_id,
            v_uid,
            'transfer',
            NULL,
            v_transfer.id,
            v_uid,
            0
        );

        UPDATE public.rebook_transfers
        SET recipient_user_id = v_uid,
            transfer_token_hash = NULL,
            status = 'completed',
            claimed_at = now(),
            completed_at = now(),
            updated_at = now()
        WHERE id = v_transfer.id
        RETURNING * INTO v_transfer;

        INSERT INTO public.rebook_audit_events (
            organization_id,
            facility_id,
            reservation_id,
            transfer_id,
            actor_user_id,
            event_type,
            old_holder_user_id,
            new_holder_user_id,
            metadata
        ) VALUES (
            v_transfer.organization_id,
            v_transfer.facility_id,
            v_transfer.reservation_id,
            v_transfer.id,
            v_uid,
            'transfer_completed',
            v_transfer.sender_user_id,
            v_uid,
            jsonb_build_object('asking_price', 0, 'payment_mode', 'free_gift')
        );

        RETURN jsonb_build_object(
            'transfer_id', v_transfer.id,
            'status', 'completed',
            'completed_at', v_transfer.completed_at,
            'transfer', v_xfer
        );
    END IF;

    UPDATE public.rebook_transfers
    SET recipient_user_id = v_uid,
        transfer_token_hash = NULL,
        status = 'awaiting_payment',
        claimed_at = now(),
        updated_at = now()
    WHERE id = v_transfer.id
    RETURNING * INTO v_transfer;

    INSERT INTO public.rebook_audit_events (
        organization_id,
        facility_id,
        reservation_id,
        transfer_id,
        actor_user_id,
        event_type,
        old_holder_user_id,
        new_holder_user_id,
        metadata
    ) VALUES (
        v_transfer.organization_id,
        v_transfer.facility_id,
        v_transfer.reservation_id,
        v_transfer.id,
        v_uid,
        'transfer_accepted',
        v_transfer.sender_user_id,
        v_uid,
        jsonb_build_object('asking_price', v_transfer.asking_price)
    );

    RETURN jsonb_build_object(
        'transfer_id', v_transfer.id,
        'status', v_transfer.status,
        'asking_price', v_transfer.asking_price,
        'currency', v_transfer.currency,
        'payment_method_hint', v_transfer.payment_method_hint,
        'external_payment_note', v_transfer.external_payment_note
    );
END;
$$;

REVOKE ALL ON FUNCTION public.accept_rebook_transfer(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accept_rebook_transfer(UUID, TEXT) TO authenticated;

CREATE OR REPLACE FUNCTION public.mark_rebook_transfer_payment_sent(
    p_transfer_id UUID,
    p_external_ref TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_transfer RECORD;
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'Authentication required.';
    END IF;

    SELECT * INTO v_transfer
    FROM public.rebook_transfers
    WHERE id = p_transfer_id
    FOR UPDATE;

    IF NOT FOUND OR v_transfer.recipient_user_id != v_uid THEN
        RAISE EXCEPTION 'Only the transfer recipient can mark external payment as sent.';
    END IF;

    IF v_transfer.status != 'awaiting_payment' THEN
        RAISE EXCEPTION 'This transfer is not awaiting external payment.';
    END IF;

    UPDATE public.rebook_transfers
    SET status = 'payment_marked_sent',
        external_payment_ref = NULLIF(left(trim(COALESCE(p_external_ref, '')), 120), ''),
        payment_marked_at = now(),
        updated_at = now()
    WHERE id = v_transfer.id
    RETURNING * INTO v_transfer;

    INSERT INTO public.rebook_audit_events (
        organization_id,
        facility_id,
        reservation_id,
        transfer_id,
        actor_user_id,
        event_type,
        old_holder_user_id,
        new_holder_user_id,
        metadata
    ) VALUES (
        v_transfer.organization_id,
        v_transfer.facility_id,
        v_transfer.reservation_id,
        v_transfer.id,
        v_uid,
        'transfer_payment_marked_sent',
        v_transfer.sender_user_id,
        v_uid,
        jsonb_build_object('has_external_ref', (v_transfer.external_payment_ref IS NOT NULL))
    );

    PERFORM public._insert_rebook_notification(
        v_transfer.sender_user_id,
        'rebook_transfer_requested',
        'Recipient marked external payment sent',
        format('Verify receipt of %s%s outside LockACourt, then confirm to complete the booking transfer.', v_transfer.currency, v_transfer.asking_price),
        'Confirm Receipt',
        '/player/rebook',
        v_transfer.organization_id,
        v_transfer.facility_id,
        v_uid,
        'rebook_xfer_paid:' || v_transfer.id::TEXT || ':' || extract(epoch from now())::BIGINT::TEXT,
        jsonb_build_object('transfer_id', v_transfer.id),
        'high'
    );

    RETURN jsonb_build_object('transfer_id', v_transfer.id, 'status', v_transfer.status);
END;
$$;

REVOKE ALL ON FUNCTION public.mark_rebook_transfer_payment_sent(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mark_rebook_transfer_payment_sent(UUID, TEXT) TO authenticated;

CREATE OR REPLACE FUNCTION public.confirm_rebook_transfer_payment(p_transfer_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_transfer RECORD;
    v_xfer JSONB;
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'Authentication required.';
    END IF;

    SELECT * INTO v_transfer
    FROM public.rebook_transfers
    WHERE id = p_transfer_id
    FOR UPDATE;

    IF NOT FOUND OR v_transfer.sender_user_id != v_uid THEN
        RAISE EXCEPTION 'Only the sender can confirm external payment receipt.';
    END IF;

    IF v_transfer.recipient_user_id IS NULL
       OR v_transfer.status NOT IN ('awaiting_payment', 'payment_marked_sent') THEN
        RAISE EXCEPTION 'This transfer is not awaiting payment confirmation.';
    END IF;

    v_xfer := public._rebook_execute_entitlement_transfer(
        v_transfer.reservation_id,
        v_transfer.sender_user_id,
        v_transfer.recipient_user_id,
        'transfer',
        NULL,
        v_transfer.id,
        v_uid,
        v_transfer.asking_price
    );

    UPDATE public.rebook_transfers
    SET status = 'completed',
        completed_at = now(),
        updated_at = now()
    WHERE id = v_transfer.id
    RETURNING * INTO v_transfer;

    INSERT INTO public.rebook_audit_events (
        organization_id,
        facility_id,
        reservation_id,
        transfer_id,
        actor_user_id,
        event_type,
        old_holder_user_id,
        new_holder_user_id,
        metadata
    ) VALUES (
        v_transfer.organization_id,
        v_transfer.facility_id,
        v_transfer.reservation_id,
        v_transfer.id,
        v_uid,
        'transfer_completed',
        v_transfer.sender_user_id,
        v_transfer.recipient_user_id,
        jsonb_build_object('asking_price', v_transfer.asking_price, 'payment_mode', 'external_p2p')
    );

    RETURN jsonb_build_object(
        'transfer_id', v_transfer.id,
        'status', 'completed',
        'completed_at', v_transfer.completed_at,
        'transfer', v_xfer
    );
END;
$$;

REVOKE ALL ON FUNCTION public.confirm_rebook_transfer_payment(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.confirm_rebook_transfer_payment(UUID) TO authenticated;

CREATE OR REPLACE FUNCTION public.cancel_rebook_transfer(
    p_transfer_id UUID,
    p_reason TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_transfer RECORD;
    v_other_user UUID;
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'Authentication required.';
    END IF;

    SELECT * INTO v_transfer
    FROM public.rebook_transfers
    WHERE id = p_transfer_id
    FOR UPDATE;

    IF NOT FOUND OR (v_transfer.sender_user_id != v_uid AND v_transfer.recipient_user_id IS DISTINCT FROM v_uid) THEN
        RAISE EXCEPTION 'Not authorized to cancel this transfer.';
    END IF;

    IF v_transfer.status NOT IN ('pending', 'awaiting_payment', 'payment_marked_sent') THEN
        RAISE EXCEPTION 'This transfer can no longer be cancelled.';
    END IF;

    UPDATE public.rebook_transfers
    SET status = 'cancelled',
        transfer_token_hash = NULL,
        status_reason = NULLIF(left(trim(COALESCE(p_reason, 'cancelled_by_party')), 250), ''),
        cancelled_at = now(),
        updated_at = now()
    WHERE id = v_transfer.id;

    INSERT INTO public.rebook_audit_events (
        organization_id,
        facility_id,
        reservation_id,
        transfer_id,
        actor_user_id,
        event_type,
        old_holder_user_id,
        new_holder_user_id,
        metadata
    ) VALUES (
        v_transfer.organization_id,
        v_transfer.facility_id,
        v_transfer.reservation_id,
        v_transfer.id,
        v_uid,
        'transfer_cancelled',
        v_transfer.sender_user_id,
        v_transfer.recipient_user_id,
        jsonb_build_object('cancelled_by', CASE WHEN v_uid = v_transfer.sender_user_id THEN 'sender' ELSE 'recipient' END)
    );

    v_other_user := CASE
        WHEN v_uid = v_transfer.sender_user_id THEN v_transfer.recipient_user_id
        ELSE v_transfer.sender_user_id
    END;

    IF v_other_user IS NOT NULL THEN
        PERFORM public._insert_rebook_notification(
            v_other_user,
            'rebook_transfer_cancelled',
            'Booking transfer cancelled',
            'A pending booking transfer was cancelled. No LockACourt funds were charged.',
            'View Rebook',
            '/player/rebook',
            v_transfer.organization_id,
            v_transfer.facility_id,
            v_uid,
            'rebook_cancel_xfer:' || v_transfer.id::TEXT,
            jsonb_build_object('transfer_id', v_transfer.id)
        );
    END IF;

    RETURN jsonb_build_object('transfer_id', v_transfer.id, 'status', 'cancelled');
END;
$$;

REVOKE ALL ON FUNCTION public.cancel_rebook_transfer(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cancel_rebook_transfer(UUID, TEXT) TO authenticated;

-- ==============================================================================
-- 12. Player Activity Snapshot & Facility Admin Audit / Moderation RPCs
-- ==============================================================================

CREATE OR REPLACE FUNCTION public.get_my_rebook_activity()
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_listings JSONB;
    v_transfers JSONB;
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'Authentication required.';
    END IF;

    SELECT COALESCE(jsonb_agg(item ORDER BY item->>'created_at' DESC), '[]'::jsonb)
    INTO v_listings
    FROM (
        SELECT jsonb_build_object(
            'listing_id', l.id,
            'role', CASE WHEN l.seller_user_id = v_uid THEN 'seller' ELSE 'buyer' END,
            'facility_id', l.facility_id,
            'facility_name', f.name,
            'court_name', c.name,
            'sport_type', c.sport_type,
            'booking_date', r.booking_date,
            'start_time', r.start_time,
            'time_slot_label', r.time_slot_label,
            'duration_minutes', r.duration_minutes,
            'original_price', l.original_price,
            'asking_price', l.asking_price,
            'currency', l.currency,
            'payment_method_hint', l.payment_method_hint,
            'external_payment_note', CASE
                WHEN l.seller_user_id = v_uid OR (l.buyer_user_id = v_uid AND l.status IN ('claimed_awaiting_payment', 'payment_marked_sent'))
                    THEN l.external_payment_note
                ELSE NULL
            END,
            'external_payment_ref', l.external_payment_ref,
            'seller_notes', l.seller_notes,
            'counterparty_display_name', CASE
                WHEN l.seller_user_id = v_uid THEN COALESCE(bp.display_name, NULL)
                ELSE COALESCE(sp.display_name, 'LockACourt Player')
            END,
            'status', l.status,
            'status_reason', l.status_reason,
            'claimed_at', l.claimed_at,
            'payment_marked_at', l.payment_marked_at,
            'completed_at', l.completed_at,
            'expires_at', l.expires_at,
            'created_at', l.created_at
        ) AS item
        FROM public.rebook_listings l
        JOIN public.reservations r ON r.id = l.reservation_id
        JOIN public.facilities f ON f.id = l.facility_id
        JOIN public.courts c ON c.id = r.court_id
        LEFT JOIN public.player_profiles sp ON sp.user_id = l.seller_user_id
        LEFT JOIN public.player_profiles bp ON bp.user_id = l.buyer_user_id
        WHERE l.seller_user_id = v_uid OR l.buyer_user_id = v_uid
    ) sub;

    SELECT COALESCE(jsonb_agg(item ORDER BY item->>'created_at' DESC), '[]'::jsonb)
    INTO v_transfers
    FROM (
        SELECT jsonb_build_object(
            'transfer_id', t.id,
            'role', CASE WHEN t.sender_user_id = v_uid THEN 'sender' ELSE 'recipient' END,
            'facility_id', t.facility_id,
            'facility_name', f.name,
            'court_name', c.name,
            'sport_type', c.sport_type,
            'booking_date', r.booking_date,
            'start_time', r.start_time,
            'time_slot_label', r.time_slot_label,
            'duration_minutes', r.duration_minutes,
            'asking_price', t.asking_price,
            'currency', t.currency,
            'payment_method_hint', t.payment_method_hint,
            'external_payment_note', CASE
                WHEN t.sender_user_id = v_uid OR (t.recipient_user_id = v_uid AND t.status IN ('pending', 'awaiting_payment', 'payment_marked_sent'))
                    THEN t.external_payment_note
                ELSE NULL
            END,
            'external_payment_ref', t.external_payment_ref,
            'note', t.note,
            'is_link_transfer', (t.transfer_token_hash IS NOT NULL),
            'counterparty_display_name', CASE
                WHEN t.sender_user_id = v_uid THEN COALESCE(rp.display_name, NULL)
                ELSE COALESCE(sp.display_name, 'LockACourt Player')
            END,
            'status', t.status,
            'status_reason', t.status_reason,
            'completed_at', t.completed_at,
            'expires_at', t.expires_at,
            'created_at', t.created_at
        ) AS item
        FROM public.rebook_transfers t
        JOIN public.reservations r ON r.id = t.reservation_id
        JOIN public.facilities f ON f.id = t.facility_id
        JOIN public.courts c ON c.id = r.court_id
        LEFT JOIN public.player_profiles sp ON sp.user_id = t.sender_user_id
        LEFT JOIN public.player_profiles rp ON rp.user_id = t.recipient_user_id
        WHERE t.sender_user_id = v_uid OR t.recipient_user_id = v_uid
    ) sub;

    RETURN jsonb_build_object(
        'listings', v_listings,
        'transfers', v_transfers
    );
END;
$$;

REVOKE ALL ON FUNCTION public.get_my_rebook_activity() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_rebook_activity() TO authenticated;

CREATE OR REPLACE FUNCTION public.get_facility_rebook_audit(p_facility_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_events JSONB;
    v_open_listings JSONB;
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'Authentication required.';
    END IF;

    IF NOT public.is_facility_staff(p_facility_id) THEN
        RAISE EXCEPTION 'Not authorized to view this facility''s Rebook audit log.';
    END IF;

    SELECT COALESCE(jsonb_agg(item ORDER BY item->>'created_at' DESC), '[]'::jsonb)
    INTO v_events
    FROM (
        SELECT jsonb_build_object(
            'id', e.id,
            'event_type', e.event_type,
            'reference_code', r.reference_code,
            'old_token_hash_prefix', e.old_token_hash_prefix,
            'new_token_hash_prefix', e.new_token_hash_prefix,
            'metadata', e.metadata,
            'created_at', e.created_at
        ) AS item
        FROM public.rebook_audit_events e
        LEFT JOIN public.reservations r ON r.id = e.reservation_id
        WHERE e.facility_id = p_facility_id
        ORDER BY e.created_at DESC
        LIMIT 100
    ) sub;

    SELECT COALESCE(jsonb_agg(item ORDER BY item->>'created_at' DESC), '[]'::jsonb)
    INTO v_open_listings
    FROM (
        SELECT jsonb_build_object(
            'listing_id', l.id,
            'reference_code', r.reference_code,
            'court_name', c.name,
            'booking_date', r.booking_date,
            'time_slot_label', r.time_slot_label,
            'original_price', l.original_price,
            'asking_price', l.asking_price,
            'currency', l.currency,
            'status', l.status,
            'created_at', l.created_at
        ) AS item
        FROM public.rebook_listings l
        JOIN public.reservations r ON r.id = l.reservation_id
        JOIN public.courts c ON c.id = r.court_id
        WHERE l.facility_id = p_facility_id
          AND l.status IN ('active', 'claimed_awaiting_payment', 'payment_marked_sent')
    ) sub;

    RETURN jsonb_build_object(
        'events', v_events,
        'open_listings', v_open_listings
    );
END;
$$;

REVOKE ALL ON FUNCTION public.get_facility_rebook_audit(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_facility_rebook_audit(UUID) TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_block_rebook_listing(
    p_listing_id UUID,
    p_reason TEXT DEFAULT 'Blocked by venue management'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_listing RECORD;
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'Authentication required.';
    END IF;

    SELECT * INTO v_listing
    FROM public.rebook_listings
    WHERE id = p_listing_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Listing not found.';
    END IF;

    IF NOT public.is_facility_staff(v_listing.facility_id, ARRAY['owner', 'admin']) THEN
        RAISE EXCEPTION 'Only facility owners or admins can block Rebook listings.';
    END IF;

    IF v_listing.status NOT IN ('active', 'claimed_awaiting_payment', 'payment_marked_sent') THEN
        RAISE EXCEPTION 'Listing is already closed.';
    END IF;

    UPDATE public.rebook_listings
    SET status = 'blocked_by_venue',
        status_reason = NULLIF(left(trim(COALESCE(p_reason, 'Blocked by venue management')), 250), ''),
        cancelled_at = now(),
        updated_at = now()
    WHERE id = v_listing.id;

    INSERT INTO public.rebook_audit_events (
        organization_id,
        facility_id,
        reservation_id,
        listing_id,
        actor_user_id,
        event_type,
        old_holder_user_id,
        new_holder_user_id,
        metadata
    ) VALUES (
        v_listing.organization_id,
        v_listing.facility_id,
        v_listing.reservation_id,
        v_listing.id,
        v_uid,
        'listing_blocked_by_venue',
        v_listing.seller_user_id,
        v_listing.buyer_user_id,
        jsonb_build_object('reason', left(trim(COALESCE(p_reason, 'Blocked by venue management')), 250))
    );

    PERFORM public._insert_rebook_notification(
        v_listing.seller_user_id,
        'rebook_transfer_cancelled',
        'Venue removed your Rebook listing',
        left('Reason: ' || COALESCE(NULLIF(trim(p_reason), ''), 'Blocked by venue management'), 450),
        'View Bookings',
        '/player/bookings',
        v_listing.organization_id,
        v_listing.facility_id,
        v_uid,
        'rebook_block:' || v_listing.id::TEXT,
        jsonb_build_object('listing_id', v_listing.id),
        'high'
    );

    RETURN jsonb_build_object('listing_id', v_listing.id, 'status', 'blocked_by_venue');
END;
$$;

REVOKE ALL ON FUNCTION public.admin_block_rebook_listing(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_block_rebook_listing(UUID, TEXT) TO authenticated;

-- ==============================================================================
-- 13. Automatic Cancel Triggers on Reservation Cancel / Payment Refund
-- ==============================================================================

CREATE OR REPLACE FUNCTION public.fn_cancel_rebook_on_reservation_status()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
    IF NEW.status IN ('cancelled', 'declined', 'expired')
       AND OLD.status IS DISTINCT FROM NEW.status THEN
        UPDATE public.rebook_listings
        SET status = 'cancelled',
            status_reason = 'reservation_' || NEW.status,
            cancelled_at = COALESCE(cancelled_at, now()),
            updated_at = now()
        WHERE reservation_id = NEW.id
          AND status IN ('active', 'claimed_awaiting_payment', 'payment_marked_sent');

        UPDATE public.rebook_transfers
        SET status = 'cancelled',
            transfer_token_hash = NULL,
            status_reason = 'reservation_' || NEW.status,
            cancelled_at = COALESCE(cancelled_at, now()),
            updated_at = now()
        WHERE reservation_id = NEW.id
          AND status IN ('pending', 'awaiting_payment', 'payment_marked_sent');
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_cancel_rebook_on_reservation_status ON public.reservations;
CREATE TRIGGER trg_cancel_rebook_on_reservation_status
    AFTER UPDATE OF status ON public.reservations
    FOR EACH ROW
    EXECUTE FUNCTION public.fn_cancel_rebook_on_reservation_status();

CREATE OR REPLACE FUNCTION public.fn_cancel_rebook_on_payment_status()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
    IF NEW.status IN ('cancelled', 'refunded', 'partially_refunded', 'disputed', 'failed')
       AND OLD.status IS DISTINCT FROM NEW.status THEN
        UPDATE public.rebook_listings
        SET status = 'cancelled',
            status_reason = 'payment_' || NEW.status,
            cancelled_at = COALESCE(cancelled_at, now()),
            updated_at = now()
        WHERE reservation_id = NEW.reservation_id
          AND status IN ('active', 'claimed_awaiting_payment', 'payment_marked_sent');

        UPDATE public.rebook_transfers
        SET status = 'cancelled',
            transfer_token_hash = NULL,
            status_reason = 'payment_' || NEW.status,
            cancelled_at = COALESCE(cancelled_at, now()),
            updated_at = now()
        WHERE reservation_id = NEW.reservation_id
          AND status IN ('pending', 'awaiting_payment', 'payment_marked_sent');
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_cancel_rebook_on_payment_status ON public.payments;
CREATE TRIGGER trg_cancel_rebook_on_payment_status
    AFTER UPDATE OF status ON public.payments
    FOR EACH ROW
    EXECUTE FUNCTION public.fn_cancel_rebook_on_payment_status();

-- ==============================================================================
-- 13. Atomic Legacy QR Retrieval & Manual-Ref Check-In Eligibility RPCs
--     Both acquire FOR UPDATE on public.reservations (matching transfer and
--     confirm_booking_checkin lock order) so concurrent transfers cannot leak
--     rotated QR passes or allow manual reference-code bypass.
-- ==============================================================================

CREATE OR REPLACE FUNCTION public.get_legacy_booking_pass_for_reservation(
    p_reservation_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
    v_res RECORD;
    v_is_transferred BOOLEAN := FALSE;
BEGIN
    IF p_reservation_id IS NULL THEN
        RETURN jsonb_build_object(
            'success', false,
            'issued', false,
            'transferred', false,
            'code', 'invalid_reservation_id',
            'pass_token', NULL,
            'error', 'Reservation ID is required.'
        );
    END IF;

    -- Lock reservation row before checking transfer state and reading/issuing pass.
    SELECT id, user_id, entitlement_user_id
    INTO v_res
    FROM public.reservations
    WHERE id = p_reservation_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object(
            'success', false,
            'issued', false,
            'transferred', false,
            'code', 'not_found',
            'pass_token', NULL,
            'error', 'Reservation not found.'
        );
    END IF;

    v_is_transferred := (
        (v_res.entitlement_user_id IS NOT NULL AND v_res.entitlement_user_id IS DISTINCT FROM v_res.user_id)
        OR EXISTS (
            SELECT 1
            FROM public.rebook_audit_events e
            WHERE e.reservation_id = v_res.id
              AND e.event_type = 'entitlement_transferred'
        )
    );

    IF v_is_transferred THEN
        RETURN jsonb_build_object(
            'success', false,
            'issued', false,
            'transferred', true,
            'code', 'transferred',
            'status', 'transferred',
            'pass_token', NULL,
            'error', 'This booking was transferred via Rebook. The current holder must use their account QR pass.'
        );
    END IF;

    RETURN public.issue_booking_pass_for_reservation(v_res.id);
END;
$$;

REVOKE ALL ON FUNCTION public.get_legacy_booking_pass_for_reservation(UUID)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_legacy_booking_pass_for_reservation(UUID)
    TO service_role;

CREATE OR REPLACE FUNCTION public.check_booking_manual_ref_eligibility(
    p_facility_id UUID,
    p_reference_code TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_clean_ref TEXT := NULLIF(upper(trim(COALESCE(p_reference_code, ''))), '');
    v_res RECORD;
    v_requires_qr BOOLEAN := FALSE;
BEGIN
    IF p_facility_id IS NULL OR v_clean_ref IS NULL THEN
        RETURN jsonb_build_object(
            'exists', false,
            'requires_qr', false,
            'code', 'not_found'
        );
    END IF;

    -- Lock matching reservation row strictly within the caller's facility boundary.
    SELECT id, user_id, entitlement_user_id
    INTO v_res
    FROM public.reservations
    WHERE facility_id = p_facility_id
      AND reference_code = v_clean_ref
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object(
            'exists', false,
            'requires_qr', false,
            'code', 'not_found'
        );
    END IF;

    v_requires_qr := (
        (v_res.entitlement_user_id IS NOT NULL AND v_res.entitlement_user_id IS DISTINCT FROM v_res.user_id)
        OR EXISTS (
            SELECT 1
            FROM public.rebook_audit_events e
            WHERE e.reservation_id = v_res.id
              AND e.event_type = 'entitlement_transferred'
        )
    );

    RETURN jsonb_build_object(
        'exists', true,
        'requires_qr', v_requires_qr,
        'code', CASE WHEN v_requires_qr THEN 'rebook_qr_required' ELSE 'ok' END
    );
END;
$$;

REVOKE ALL ON FUNCTION public.check_booking_manual_ref_eligibility(UUID, TEXT)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.check_booking_manual_ref_eligibility(UUID, TEXT)
    TO service_role;

COMMIT;
