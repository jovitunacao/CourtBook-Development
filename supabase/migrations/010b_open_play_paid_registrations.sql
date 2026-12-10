-- ==============================================================================
-- LockaCourt — Database Schema Migration
-- Migration: 010b_open_play_paid_registrations.sql
-- Stage: Open Play Integration — Stage 3B (Paid Registrations & HitPay Checkout)
--
-- SCOPE:
--   1. Forward-only hosted fix for pgcrypto (`extensions.gen_random_bytes` +
--      `public.gen_random_bytes`) via `generate_open_play_confirmation_code()`
--      without altering historical migration 010a or violating 010a search_path
--      contracts.
--   2. Evolve `public.open_play_registrations` to support paid lifecycles:
--      `'pending_payment'`, `'confirmed'`, `'cancelled'`, `'expired'` with
--      `hold_expires_at`, `paid_at`, `expired_at`, and single-active-registration
--      uniqueness covering `'pending_payment'` and `'confirmed'`.
--   3. Explicitly link `public.payments` and `public.payment_review_cases` to
--      either `reservation_id` OR `open_play_registration_id` (strict XOR check:
--      `num_nonnulls(reservation_id, open_play_registration_id) = 1`), preserving
--      private reservations and `fn_validate_payment_status_transition()`
--      immutability. Never creates private `reservations` or per-player
--      `court_allocations` for Open Play participants.
--   4. Authoritative Open Play double-entry financial settlement & refund
--      procedures (`post_open_play_settlement_event`,
--      `post_open_play_refund_reversal_event`) preserving the 5% commission split,
--      Account 2010/2030 routing, and read-only audit view/function parity.
--   5. Concurrency-safe RPCs (`service_role` only):
--      - `create_open_play_checkout_hold`: locks session `FOR UPDATE`, releases
--        stale unprotected holds, enforces capacity/window/1-per-user, reuses
--        unexpired pending checkout, and atomically holds 1 spot + 1 payment.
--      - `bind_open_play_checkout_session`: binds authoritative HitPay sandbox
--        payment request ID & URL.
--      - `expire_stale_open_play_holds`: releases expired unpaid holds (respecting
--        bounded HitPay grace + 30m max cap) and decrements `held_participants_count`.
--      - Updated `process_verified_payment_event` & `record_payment_reconciliation_outcome`
--        preserving claim fencing, exact centavos, on-time recovery, and Account 2030
--        refund-review handling when late payments arrive for full/reassigned sessions.
-- ==============================================================================

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

-- ==============================================================================
-- 1. Preflight Check: Verify Prerequisites (009b + 010a)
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
        ('open_play_registrations'),
        ('payments'),
        ('payment_review_cases'),
        ('provider_webhook_events')
    ) AS t(tbl)
    WHERE NOT EXISTS (
        SELECT 1
        FROM information_schema.tables it
        WHERE it.table_schema = 'public'
          AND it.table_name = t.tbl
    );

    IF v_missing IS NOT NULL THEN
        RAISE EXCEPTION 'Migration 010B aborted: prerequisite table(s) missing: %.', v_missing;
    END IF;
END $$;

-- ==============================================================================
-- 2. Forward-Only Hosted pgcrypto Compatibility (`public` + `extensions`)
-- ==============================================================================
-- Hosted Supabase installs pgcrypto in schema `extensions`, whereas local PGlite
-- installs it in `public`. Pinning `search_path = public, extensions, pg_temp` on
-- this dedicated generator ensures both environments resolve `gen_random_bytes`
-- cleanly while keeping `join_free_open_play_session` search_path compatible.

CREATE OR REPLACE FUNCTION public.generate_open_play_confirmation_code()
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
    v_code TEXT;
    v_attempts INT := 0;
BEGIN
    LOOP
        v_attempts := v_attempts + 1;
        v_code := 'OP-' || upper(encode(gen_random_bytes(4), 'hex'));
        EXIT WHEN NOT EXISTS (
            SELECT 1
            FROM public.open_play_registrations r
            WHERE r.confirmation_code = v_code
        );
        IF v_attempts >= 12 THEN
            RAISE EXCEPTION 'Unable to allocate unique Open Play confirmation code.';
        END IF;
    END LOOP;
    RETURN v_code;
END;
$$;

REVOKE ALL ON FUNCTION public.generate_open_play_confirmation_code()
    FROM PUBLIC, anon, authenticated, service_role;

-- Refresh `join_free_open_play_session` so it delegates code generation cleanly
-- to `generate_open_play_confirmation_code()` (compatible with `extensions` schema).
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

-- Protect paid registrations from unrefunded self-service cancellation while preserving free-session cancellation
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

    IF COALESCE(v_reg.amount_due, 0.00) > 0.00 THEN
        RAISE EXCEPTION 'Paid Open Play registrations cannot be self-cancelled online. Please contact the venue for refund assistance.';
    END IF;

    UPDATE public.open_play_registrations
    SET status = 'cancelled',
        cancelled_at = now(),
        cancellation_reason = v_clean_reason,
        updated_at = now()
    WHERE id = v_reg.id
    RETURNING * INTO v_reg;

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

-- ==============================================================================
-- 3. Schema Evolution: public.open_play_registrations (Paid Holds & Expiry)
-- ==============================================================================

ALTER TABLE public.open_play_registrations
    ADD COLUMN IF NOT EXISTS hold_expires_at TIMESTAMPTZ NULL,
    ADD COLUMN IF NOT EXISTS paid_at TIMESTAMPTZ NULL,
    ADD COLUMN IF NOT EXISTS expired_at TIMESTAMPTZ NULL,
    ADD COLUMN IF NOT EXISTS last_checkout_idempotency_key TEXT NULL;

DO $$
DECLARE
    v_con_name TEXT;
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'uq_open_play_reg_id_fac_org'
          AND conrelid = 'public.open_play_registrations'::regclass
    ) THEN
        ALTER TABLE public.open_play_registrations
            ADD CONSTRAINT uq_open_play_reg_id_fac_org UNIQUE (id, facility_id, organization_id);
    END IF;

    -- Drop 010a CHECK constraints restricting status & amount_due to free-only
    FOR v_con_name IN
        SELECT c.conname
        FROM pg_constraint c
        WHERE c.conrelid = 'public.open_play_registrations'::regclass
          AND c.contype = 'c'
          AND (
              c.conname IN (
                  'open_play_registrations_status_check',
                  'open_play_registrations_amount_due_check',
                  'chk_open_play_reg_cancel_timestamp',
                  'chk_open_play_reg_status',
                  'chk_open_play_reg_amount_due',
                  'chk_open_play_reg_expired_timestamp'
              )
              OR pg_get_constraintdef(c.oid) ~* '\mstatus\M'
              OR pg_get_constraintdef(c.oid) ~* '\mamount_due\M'
          )
    LOOP
        EXECUTE format('ALTER TABLE public.open_play_registrations DROP CONSTRAINT IF EXISTS %I', v_con_name);
    END LOOP;

    ALTER TABLE public.open_play_registrations
        ADD CONSTRAINT chk_open_play_reg_status
        CHECK (status IN ('pending_payment', 'confirmed', 'cancelled', 'expired'));

    ALTER TABLE public.open_play_registrations
        ADD CONSTRAINT chk_open_play_reg_amount_due
        CHECK (amount_due >= 0.00);

    ALTER TABLE public.open_play_registrations
        ADD CONSTRAINT chk_open_play_reg_cancel_timestamp CHECK (
            (status = 'cancelled' AND cancelled_at IS NOT NULL) OR
            (status IN ('pending_payment', 'confirmed', 'expired') AND cancelled_at IS NULL)
        );

    ALTER TABLE public.open_play_registrations
        ADD CONSTRAINT chk_open_play_reg_expired_timestamp CHECK (
            (status = 'expired' AND expired_at IS NOT NULL) OR
            (status != 'expired')
        );
END $$;

DROP INDEX IF EXISTS public.uq_open_play_reg_one_active_per_user;
CREATE UNIQUE INDEX uq_open_play_reg_one_active_per_user
    ON public.open_play_registrations (session_id, user_id)
    WHERE status IN ('pending_payment', 'confirmed');

CREATE INDEX IF NOT EXISTS idx_open_play_reg_pending_expiry
    ON public.open_play_registrations (hold_expires_at ASC)
    WHERE status = 'pending_payment';

-- Reinforce immutability of registration ownership, price snapshot & confirmation code
CREATE OR REPLACE FUNCTION public.prevent_open_play_reg_relocation()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
    IF NEW.session_id != OLD.session_id OR
       NEW.facility_id != OLD.facility_id OR
       NEW.organization_id != OLD.organization_id OR
       NEW.user_id != OLD.user_id OR
       NEW.amount_due != OLD.amount_due OR
       NEW.currency != OLD.currency OR
       NEW.confirmation_code != OLD.confirmation_code THEN
        RAISE EXCEPTION 'Modifying Open Play registration ownership, price snapshot, or confirmation code is prohibited.';
    END IF;
    RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.prevent_open_play_reg_relocation() FROM PUBLIC, anon, authenticated;

-- ==============================================================================
-- 4. Schema Evolution: public.payments (Strict XOR Target + Immutability)
-- ==============================================================================

ALTER TABLE public.payments
    ALTER COLUMN reservation_id DROP NOT NULL,
    ADD COLUMN IF NOT EXISTS open_play_registration_id UUID;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'fk_payments_op_reg_fac_org'
          AND conrelid = 'public.payments'::regclass
    ) THEN
        ALTER TABLE public.payments
            ADD CONSTRAINT fk_payments_op_reg_fac_org
            FOREIGN KEY (open_play_registration_id, facility_id, organization_id)
            REFERENCES public.open_play_registrations(id, facility_id, organization_id)
            ON DELETE RESTRICT;
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'chk_payments_single_booking_target'
          AND conrelid = 'public.payments'::regclass
    ) THEN
        ALTER TABLE public.payments
            ADD CONSTRAINT chk_payments_single_booking_target
            CHECK (num_nonnulls(reservation_id, open_play_registration_id) = 1);
    END IF;
END $$;

DROP INDEX IF EXISTS public.uq_captured_payment_lifecycle_per_reservation;
CREATE UNIQUE INDEX uq_captured_payment_lifecycle_per_reservation
    ON public.payments (reservation_id)
    WHERE reservation_id IS NOT NULL
      AND status IN ('captured', 'partially_refunded', 'refunded', 'disputed');

CREATE UNIQUE INDEX IF NOT EXISTS uq_captured_payment_lifecycle_per_open_play_reg
    ON public.payments (open_play_registration_id)
    WHERE open_play_registration_id IS NOT NULL
      AND status IN ('captured', 'partially_refunded', 'refunded', 'disputed');

CREATE INDEX IF NOT EXISTS idx_payments_open_play_reg
    ON public.payments (open_play_registration_id)
    WHERE open_play_registration_id IS NOT NULL;

CREATE OR REPLACE FUNCTION public.fn_validate_payment_status_transition()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_config_comm_rate NUMERIC(5, 4);
    v_expected_comm NUMERIC(10, 2);
    v_expected_owner NUMERIC(10, 2);
BEGIN
    IF num_nonnulls(NEW.reservation_id, NEW.open_play_registration_id) != 1 THEN
        RAISE EXCEPTION 'Each payment record must link to strictly one booking target (reservation_id XOR open_play_registration_id).';
    END IF;

    IF TG_OP = 'INSERT' THEN
        IF NEW.status NOT IN ('pending', 'requires_action') THEN
            RAISE EXCEPTION 'Invalid initial payment status: payment records cannot be inserted directly into "%". Must be initialized as "pending".', NEW.status;
        END IF;

        IF NEW.captured_amount IS DISTINCT FROM 0.00 THEN
            RAISE EXCEPTION 'Initial payment record cannot have positive captured_amount (attempted ₱%). Capture requires an authorized state transition.', NEW.captured_amount;
        END IF;

        IF NEW.refunded_amount IS DISTINCT FROM 0.00 THEN
            RAISE EXCEPTION 'Initial payment record cannot have positive refunded_amount (attempted ₱%). Refund requires an authorized state transition.', NEW.refunded_amount;
        END IF;

        IF NEW.captured_at IS NOT NULL THEN
            RAISE EXCEPTION 'captured_at timestamp cannot be set at payment creation time.';
        END IF;

        SELECT default_commission_rate INTO v_config_comm_rate
        FROM public.platform_billing_config
        WHERE id = 1;

        IF NOT FOUND OR v_config_comm_rate IS NULL THEN
            RAISE EXCEPTION 'Authoritative platform billing configuration (id = 1) is missing or unconfigured. Cannot initialize payments.';
        END IF;

        IF NEW.commission_rate IS DISTINCT FROM v_config_comm_rate THEN
            RAISE EXCEPTION 'Commission rate tampering rejected: Supplied rate % does not match configured platform commission rate %.',
                NEW.commission_rate, v_config_comm_rate;
        END IF;

        v_expected_comm := round(NEW.expected_amount * NEW.commission_rate, 2);
        v_expected_owner := NEW.expected_amount - v_expected_comm;

        IF NEW.commission_amount IS DISTINCT FROM v_expected_comm THEN
            RAISE EXCEPTION 'Commission amount mismatch: Supplied ₱% does not match calculated commission ₱% (rate % on ₱%).',
                NEW.commission_amount, v_expected_comm, NEW.commission_rate, NEW.expected_amount;
        END IF;

        IF NEW.owner_gross_share IS DISTINCT FROM v_expected_owner THEN
            RAISE EXCEPTION 'Owner gross share mismatch: Supplied ₱% does not match calculated owner share ₱%.',
                NEW.owner_gross_share, v_expected_owner;
        END IF;

        RETURN NEW;
    END IF;

    IF OLD.status IN ('failed', 'cancelled', 'refunded') THEN
        RAISE EXCEPTION 'Invalid payment mutation: payment % is in terminal status "%" and cannot be modified.',
            OLD.id, OLD.status;
    END IF;

    IF OLD.organization_id IS DISTINCT FROM NEW.organization_id OR
       OLD.facility_id IS DISTINCT FROM NEW.facility_id OR
       OLD.reservation_id IS DISTINCT FROM NEW.reservation_id OR
       OLD.open_play_registration_id IS DISTINCT FROM NEW.open_play_registration_id OR
       OLD.expected_amount IS DISTINCT FROM NEW.expected_amount OR
       OLD.commission_rate IS DISTINCT FROM NEW.commission_rate OR
       OLD.commission_amount IS DISTINCT FROM NEW.commission_amount OR
       OLD.owner_gross_share IS DISTINCT FROM NEW.owner_gross_share OR
       OLD.currency IS DISTINCT FROM NEW.currency OR
       OLD.provider_name IS DISTINCT FROM NEW.provider_name OR
       OLD.created_at IS DISTINCT FROM NEW.created_at OR
       (OLD.provider_payment_id IS NOT NULL AND OLD.provider_payment_id IS DISTINCT FROM NEW.provider_payment_id) OR
       (OLD.provider_payment_intent_id IS NOT NULL AND OLD.provider_payment_intent_id IS DISTINCT FROM NEW.provider_payment_intent_id) OR
       (OLD.checkout_session_id IS NOT NULL AND OLD.checkout_session_id IS DISTINCT FROM NEW.checkout_session_id) OR
       (OLD.capture_idempotency_key IS NOT NULL AND OLD.capture_idempotency_key IS DISTINCT FROM NEW.capture_idempotency_key) OR
       (OLD.captured_at IS NOT NULL AND OLD.captured_at IS DISTINCT FROM NEW.captured_at) THEN
        RAISE EXCEPTION 'Financial snapshot, ownership, and established provider identity fields in payments table are strictly immutable.';
    END IF;

    IF OLD.verified_capture_evidence IS NOT NULL AND OLD.verified_capture_evidence != '{}'::jsonb THEN
        IF NOT (NEW.verified_capture_evidence @> OLD.verified_capture_evidence) THEN
            RAISE EXCEPTION 'Evidence tampering rejected: verified_capture_evidence cannot have existing keys removed or altered.';
        END IF;
    END IF;

    IF NEW.refunded_amount < OLD.refunded_amount THEN
        RAISE EXCEPTION 'Refunded amount cannot decrease (attempted reduction from ₱% to ₱%).', OLD.refunded_amount, NEW.refunded_amount;
    END IF;

    IF NEW.refunded_amount > NEW.captured_amount THEN
        RAISE EXCEPTION 'Refunded amount (₱%) cannot exceed captured amount (₱%).', NEW.refunded_amount, NEW.captured_amount;
    END IF;

    IF OLD.status = NEW.status THEN
        IF OLD.status IN ('pending', 'requires_action', 'processing') THEN
            IF NEW.captured_amount IS DISTINCT FROM 0.00 THEN
                RAISE EXCEPTION 'Payment in status "%" cannot acquire captured funds without a valid capture transition (attempted ₱%).',
                    OLD.status, NEW.captured_amount;
            END IF;
            IF NEW.captured_at IS NOT NULL THEN
                RAISE EXCEPTION 'Payment in status "%" cannot set captured_at timestamp.', OLD.status;
            END IF;
            IF NEW.refunded_amount IS DISTINCT FROM 0.00 THEN
                RAISE EXCEPTION 'Payment in status "%" cannot acquire refunded funds.', OLD.status;
            END IF;
        END IF;

        IF (OLD.status IN ('captured', 'partially_refunded', 'disputed') OR OLD.captured_amount > 0.00) THEN
            IF NEW.captured_amount IS DISTINCT FROM OLD.captured_amount THEN
                RAISE EXCEPTION 'Captured amount (₱%) is strictly immutable once captured.', OLD.captured_amount;
            END IF;
            IF NEW.captured_at IS DISTINCT FROM OLD.captured_at THEN
                RAISE EXCEPTION 'captured_at timestamp is strictly immutable once captured.';
            END IF;
        END IF;

        IF NEW.refunded_amount IS DISTINCT FROM OLD.refunded_amount THEN
            IF OLD.status != 'partially_refunded' THEN
                RAISE EXCEPTION 'Refunded amount can only be modified when transitioning to partially_refunded or refunded status.';
            END IF;
            IF NEW.refunded_amount >= NEW.captured_amount THEN
                RAISE EXCEPTION 'Partial refund amount (₱%) cannot reach or exceed captured amount (₱%). Full refund requires status "refunded".',
                    NEW.refunded_amount, NEW.captured_amount;
            END IF;
        END IF;

        NEW.updated_at = now();
        RETURN NEW;
    END IF;

    IF OLD.status = 'pending' THEN
        IF NEW.status NOT IN ('requires_action', 'processing', 'captured', 'failed', 'cancelled') THEN
            RAISE EXCEPTION 'Invalid payment transition: cannot move from pending to %.', NEW.status;
        END IF;
    ELSIF OLD.status = 'requires_action' THEN
        IF NEW.status NOT IN ('processing', 'captured', 'failed', 'cancelled') THEN
            RAISE EXCEPTION 'Invalid payment transition: cannot move from requires_action to %.', NEW.status;
        END IF;
    ELSIF OLD.status = 'processing' THEN
        IF NEW.status NOT IN ('captured', 'failed', 'cancelled') THEN
            RAISE EXCEPTION 'Invalid payment transition: cannot move from processing to %.', NEW.status;
        END IF;
    ELSIF OLD.status = 'captured' THEN
        IF NEW.status NOT IN ('refunded', 'partially_refunded', 'disputed') THEN
            RAISE EXCEPTION 'Invalid payment transition: captured payment cannot transition to %.', NEW.status;
        END IF;
    ELSIF OLD.status = 'partially_refunded' THEN
        IF NEW.status NOT IN ('refunded', 'disputed') THEN
            RAISE EXCEPTION 'Invalid payment transition: partially_refunded payment cannot transition to %.', NEW.status;
        END IF;
    ELSIF OLD.status = 'disputed' THEN
        IF NEW.status NOT IN ('captured', 'refunded') THEN
            RAISE EXCEPTION 'Invalid payment transition: disputed payment cannot transition to %.', NEW.status;
        END IF;
    END IF;

    IF NEW.status IN ('failed', 'cancelled') THEN
        IF NEW.captured_amount IS DISTINCT FROM 0.00 THEN
            RAISE EXCEPTION 'Payment transitioning to "%" cannot have captured amount (attempted ₱%).',
                NEW.status, NEW.captured_amount;
        END IF;
        IF NEW.captured_at IS NOT NULL THEN
            RAISE EXCEPTION 'Payment transitioning to "%" cannot have captured_at timestamp.', NEW.status;
        END IF;
        IF NEW.refunded_amount IS DISTINCT FROM 0.00 THEN
            RAISE EXCEPTION 'Payment transitioning to "%" cannot have refunded amount.', NEW.status;
        END IF;
    ELSIF NEW.status = 'captured' THEN
        IF NEW.captured_amount IS NULL OR NEW.captured_amount <= 0.00 THEN
            RAISE EXCEPTION 'Explicit verified captured_amount is required when marking payment captured.';
        END IF;
        IF NEW.captured_amount != NEW.expected_amount THEN
            RAISE EXCEPTION 'Captured amount (₱%) must match expected payment amount (₱%). Partial captures are not permitted.',
                NEW.captured_amount, NEW.expected_amount;
        END IF;
        IF NEW.provider_payment_id IS NULL OR trim(NEW.provider_payment_id) = '' THEN
            RAISE EXCEPTION 'Payment cannot be marked captured without verified provider_payment_id.';
        END IF;
        IF NEW.captured_at IS NULL THEN
            NEW.captured_at := now();
        END IF;
    ELSIF NEW.status = 'refunded' THEN
        IF NEW.refunded_amount IS NULL OR NEW.refunded_amount <= 0.00 THEN
            NEW.refunded_amount := NEW.captured_amount;
        END IF;
        IF NEW.refunded_amount != NEW.captured_amount THEN
            RAISE EXCEPTION 'Full refund requires refunded_amount (₱%) to equal captured_amount (₱%).',
                NEW.refunded_amount, NEW.captured_amount;
        END IF;
    ELSIF NEW.status = 'partially_refunded' THEN
        IF NEW.refunded_amount IS NULL OR NEW.refunded_amount <= 0.00 THEN
            RAISE EXCEPTION 'Partial refund requires positive refunded_amount.';
        END IF;
        IF NEW.refunded_amount >= NEW.captured_amount THEN
            RAISE EXCEPTION 'Partial refund amount (₱%) must be strictly less than captured_amount (₱%). For full refund, status must be "refunded".',
                NEW.refunded_amount, NEW.captured_amount;
        END IF;
    ELSIF NEW.status NOT IN ('partially_refunded', 'refunded') THEN
        IF NEW.refunded_amount IS DISTINCT FROM OLD.refunded_amount THEN
            RAISE EXCEPTION 'Refunded amount can only change when transitioning to partially_refunded or refunded status.';
        END IF;
    END IF;

    NEW.updated_at = now();
    RETURN NEW;
END;
$$;

-- ==============================================================================
-- 5. Schema Evolution: payment_review_cases & v_unresolved_hitpay_cases
-- ==============================================================================

ALTER TABLE public.payment_review_cases
    ALTER COLUMN reservation_id DROP NOT NULL,
    ADD COLUMN IF NOT EXISTS open_play_registration_id UUID
        REFERENCES public.open_play_registrations(id) ON DELETE RESTRICT;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'chk_payment_review_cases_single_target'
          AND conrelid = 'public.payment_review_cases'::regclass
    ) THEN
        ALTER TABLE public.payment_review_cases
            ADD CONSTRAINT chk_payment_review_cases_single_target
            CHECK (num_nonnulls(reservation_id, open_play_registration_id) = 1);
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_payment_review_cases_open_play_reg
    ON public.payment_review_cases (open_play_registration_id)
    WHERE open_play_registration_id IS NOT NULL;

DROP VIEW IF EXISTS public.v_unresolved_hitpay_cases;
CREATE VIEW public.v_unresolved_hitpay_cases
WITH (security_invoker = true)
AS
SELECT
    prc.id AS case_id,
    prc.organization_id,
    prc.facility_id,
    prc.reservation_id,
    COALESCE(r.reference_code::text, opr.confirmation_code) AS reference_code,
    COALESCE(r.status::text, opr.status) AS reservation_status,
    COALESCE(r.hold_expires_at, opr.hold_expires_at) AS hold_expires_at,
    prc.payment_id,
    p.status AS payment_status,
    p.reconciliation_status,
    p.reconciliation_attempts,
    prc.provider_name,
    prc.checkout_session_id,
    prc.provider_payment_id,
    prc.case_type,
    prc.status AS case_status,
    prc.amount_centavos,
    prc.expected_amount_centavos,
    prc.currency,
    prc.summary,
    prc.created_at,
    prc.updated_at,
    prc.open_play_registration_id,
    opr.session_id AS open_play_session_id,
    CASE WHEN prc.open_play_registration_id IS NOT NULL THEN 'open_play' ELSE 'reservation' END AS target_type
FROM public.payment_review_cases prc
LEFT JOIN public.reservations r ON r.id = prc.reservation_id
LEFT JOIN public.open_play_registrations opr ON opr.id = prc.open_play_registration_id
JOIN public.payments p ON p.id = prc.payment_id
WHERE prc.status IN ('open', 'in_review');

REVOKE ALL ON public.v_unresolved_hitpay_cases FROM PUBLIC, anon;
GRANT SELECT ON public.v_unresolved_hitpay_cases TO authenticated, service_role;

-- ==============================================================================
-- 6. Open Play Financial Settlement & Refund Procedures (5% Commission)
-- ==============================================================================

DO $$
BEGIN
    ALTER TABLE public.financial_transactions
        DROP CONSTRAINT IF EXISTS financial_transactions_transaction_type_check;

    ALTER TABLE public.financial_transactions
        ADD CONSTRAINT financial_transactions_transaction_type_check
        CHECK (transaction_type IN (
            'booking_settlement',
            'funds_cleared_to_available',
            'refund_reversal',
            'chargeback_adjustment',
            'gateway_fee_assessment',
            'payout_reserve',
            'payout_disbursement',
            'payout_failed_release',
            'merchant_debt_recovery',
            'dispute_hold',
            'excess_payment_liability',
            'late_payment_liability',
            'late_payment_refund',
            'platform_adjustment'
        ));
END $$;

CREATE OR REPLACE FUNCTION public.post_journal_entry_internal(
    p_organization_id UUID,
    p_facility_id UUID,
    p_transaction_type VARCHAR(32),
    p_idempotency_key TEXT,
    p_reference_id UUID,
    p_description TEXT,
    p_metadata JSONB,
    p_entries JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_clean_key TEXT;
    v_clean_desc TEXT;
    v_clean_type VARCHAR(32);
    v_existing_tx RECORD;
    v_new_tx_id UUID;
    v_new_tx_number BIGINT;
    v_total_debits NUMERIC(10, 2) := 0.00;
    v_total_credits NUMERIC(10, 2) := 0.00;
    v_item JSONB;
    v_order SMALLINT := 1;
    v_org_balance RECORD;

    v_normalized_entries JSONB := '[]'::jsonb;
    v_canonical_payload JSONB;
    v_canonical_hash TEXT;

    v_entry_account VARCHAR(10);
    v_entry_direction VARCHAR(6);
    v_entry_amount NUMERIC(10, 2);

    v_running_1010 NUMERIC(10, 2) := NULL;
    v_running_1020 NUMERIC(10, 2) := NULL;
    v_running_1030 NUMERIC(10, 2) := NULL;
    v_running_2010 NUMERIC(10, 2) := NULL;
    v_running_2011 NUMERIC(10, 2) := NULL;
    v_running_2012 NUMERIC(10, 2) := NULL;
    v_running_2015 NUMERIC(10, 2) := NULL;
    v_running_2020 NUMERIC(10, 2) := NULL;
    v_running_2030 NUMERIC(10, 2) := NULL;
    v_running_4010 NUMERIC(10, 2) := NULL;
    v_running_5010 NUMERIC(10, 2) := NULL;
    v_current_entry_balance NUMERIC(10, 2);

    v_delta_gross_settled NUMERIC(10, 2) := 0.00;
    v_delta_commission_paid NUMERIC(10, 2) := 0.00;
    v_delta_unsettled_clearing NUMERIC(10, 2) := 0.00;
    v_delta_available_withdrawable NUMERIC(10, 2) := 0.00;
    v_delta_pending_payout NUMERIC(10, 2) := 0.00;
    v_delta_total_withdrawn NUMERIC(10, 2) := 0.00;
    v_delta_negative_recovery NUMERIC(10, 2) := 0.00;
    v_delta_restricted_reserve NUMERIC(10, 2) := 0.00;

    v_new_gross NUMERIC(10, 2);
    v_new_commission NUMERIC(10, 2);
    v_new_unsettled NUMERIC(10, 2);
    v_new_available NUMERIC(10, 2);
    v_new_pending NUMERIC(10, 2);
    v_new_withdrawn NUMERIC(10, 2);
    v_new_negative_recovery NUMERIC(10, 2);
    v_new_restricted_reserve NUMERIC(10, 2);
BEGIN
    IF p_organization_id IS NULL THEN
        RAISE EXCEPTION 'Organization ID is required.';
    END IF;

    v_clean_type := trim(COALESCE(p_transaction_type, ''));
    IF v_clean_type NOT IN (
        'booking_settlement',
        'funds_cleared_to_available',
        'refund_reversal',
        'chargeback_adjustment',
        'gateway_fee_assessment',
        'payout_reserve',
        'payout_disbursement',
        'payout_failed_release',
        'merchant_debt_recovery',
        'dispute_hold',
        'excess_payment_liability',
        'late_payment_liability',
        'late_payment_refund',
        'platform_adjustment'
    ) THEN
        RAISE EXCEPTION 'Invalid transaction type: "%".', v_clean_type;
    END IF;

    v_clean_key := trim(COALESCE(p_idempotency_key, ''));
    IF char_length(v_clean_key) < 8 OR char_length(v_clean_key) > 255 THEN
        RAISE EXCEPTION 'Idempotency key must be between 8 and 255 characters.';
    END IF;

    IF p_reference_id IS NULL THEN
        RAISE EXCEPTION 'Reference ID is required.';
    END IF;

    v_clean_desc := trim(COALESCE(p_description, ''));
    IF char_length(v_clean_desc) < 5 OR char_length(v_clean_desc) > 300 THEN
        RAISE EXCEPTION 'Transaction description must be between 5 and 300 characters.';
    END IF;

    IF p_entries IS NULL OR jsonb_typeof(p_entries) != 'array' OR jsonb_array_length(p_entries) < 2 THEN
        RAISE EXCEPTION 'Journal transaction must contain a JSON array with at least two entries.';
    END IF;

    SELECT * INTO v_org_balance
    FROM public.organization_balances
    WHERE organization_id = p_organization_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Organization balance record not found for organization: %', p_organization_id;
    END IF;

    FOR v_item IN SELECT * FROM jsonb_array_elements(p_entries)
    LOOP
        IF jsonb_typeof(v_item) != 'object' THEN
            RAISE EXCEPTION 'Malformed entry: Every item in entries array must be a JSON object.';
        END IF;

        IF NOT (v_item ? 'account_code' AND v_item ? 'entry_direction' AND v_item ? 'amount') THEN
            RAISE EXCEPTION 'Malformed entry: Missing required properties (account_code, entry_direction, amount).';
        END IF;

        v_entry_account := trim(COALESCE(v_item->>'account_code', ''));
        v_entry_direction := upper(trim(COALESCE(v_item->>'entry_direction', '')));

        IF v_entry_account NOT IN ('1010', '1020', '1030', '2010', '2011', '2012', '2015', '2020', '2030', '4010', '5010') THEN
            RAISE EXCEPTION 'Invalid account code: %. Supported: 1010, 1020, 1030, 2010, 2011, 2012, 2015, 2020, 2030, 4010, 5010.', v_entry_account;
        END IF;

        IF v_entry_direction NOT IN ('DEBIT', 'CREDIT') THEN
            RAISE EXCEPTION 'Invalid entry direction: %. Must be DEBIT or CREDIT.', v_entry_direction;
        END IF;

        BEGIN
            v_entry_amount := (v_item->>'amount')::NUMERIC(10, 2);
        EXCEPTION WHEN OTHERS THEN
            RAISE EXCEPTION 'Malformed amount value in entry: %', (v_item->>'amount');
        END;

        IF v_entry_amount <= 0.00 THEN
            RAISE EXCEPTION 'Entry amount must be strictly positive. Got: %', v_entry_amount;
        END IF;

        IF ((v_item->>'amount')::NUMERIC * 100.0) != round((v_item->>'amount')::NUMERIC * 100.0) THEN
            RAISE EXCEPTION 'Sub-centavo fractional precision rejected: %', (v_item->>'amount');
        END IF;

        IF v_entry_direction = 'DEBIT' THEN
            v_total_debits := v_total_debits + v_entry_amount;
        ELSE
            v_total_credits := v_total_credits + v_entry_amount;
        END IF;

        v_normalized_entries := v_normalized_entries || jsonb_build_object(
            'account_code', v_entry_account,
            'entry_direction', v_entry_direction,
            'amount', v_entry_amount
        );
    END LOOP;

    v_canonical_payload := jsonb_build_object(
        'version', 1,
        'organization_id', p_organization_id,
        'facility_id', p_facility_id,
        'transaction_type', v_clean_type,
        'reference_id', p_reference_id,
        'commission_rate', (p_metadata->>'commission_rate'),
        'provider_event_id', (p_metadata->>'provider_event_id'),
        'provider_payment_id', (p_metadata->>'provider_payment_id'),
        'settlement_reference', (p_metadata->>'settlement_reference'),
        'entries', v_normalized_entries
    );
    v_canonical_hash := md5(v_canonical_payload::text);

    SELECT id, organization_id, facility_id, transaction_type, reference_id, description, canonical_payload_hash
    INTO v_existing_tx
    FROM public.financial_transactions
    WHERE idempotency_key = v_clean_key;

    IF FOUND THEN
        IF v_existing_tx.organization_id != p_organization_id OR
           (v_existing_tx.facility_id IS DISTINCT FROM p_facility_id) OR
           v_existing_tx.transaction_type != v_clean_type OR
           v_existing_tx.reference_id != p_reference_id THEN
            RAISE EXCEPTION 'Idempotency conflict: Key "%" was previously used with different parameters (org: %, fac: %, type: %, ref: %).',
                v_clean_key, v_existing_tx.organization_id, v_existing_tx.facility_id, v_existing_tx.transaction_type, v_existing_tx.reference_id;
        END IF;

        IF v_existing_tx.canonical_payload_hash IS DISTINCT FROM v_canonical_hash THEN
            RAISE EXCEPTION 'Idempotency conflict: Key "%" was previously executed with different financial parameters, commission terms, or account allocations.',
                v_clean_key;
        END IF;

        RETURN jsonb_build_object(
            'success', true,
            'transaction_id', v_existing_tx.id,
            'idempotent_duplicate', true,
            'message', 'Transaction was previously posted with this idempotency key.'
        );
    END IF;

    IF v_total_debits <= 0.00 THEN
        RAISE EXCEPTION 'Transaction total debits and credits must be strictly positive. Got: ₱%', v_total_debits;
    END IF;

    IF v_total_debits != v_total_credits THEN
        RAISE EXCEPTION 'Unbalanced journal transaction: Total Debits (₱%) does not match Total Credits (₱%). Difference: ₱%',
            v_total_debits, v_total_credits, (v_total_debits - v_total_credits);
    END IF;

    FOR v_item IN SELECT * FROM jsonb_array_elements(p_entries)
    LOOP
        v_entry_account := trim(v_item->>'account_code');
        v_entry_direction := upper(trim(v_item->>'entry_direction'));
        v_entry_amount := (v_item->>'amount')::NUMERIC(10, 2);

        IF v_clean_type = 'booking_settlement' THEN
            IF v_entry_account NOT IN ('1010', '2010', '2020', '4010') THEN
                RAISE EXCEPTION 'Account % not permitted for booking_settlement.', v_entry_account;
            END IF;
            IF v_entry_direction = 'DEBIT' AND v_entry_account != '1010' THEN
                RAISE EXCEPTION 'booking_settlement DEBIT must target 1010 (Gateway Clearing), got %.', v_entry_account;
            END IF;
            IF v_entry_direction = 'CREDIT' AND v_entry_account NOT IN ('2010', '2020', '4010') THEN
                RAISE EXCEPTION 'booking_settlement CREDIT must target 2010, 2020, or 4010, got %.', v_entry_account;
            END IF;
            IF v_entry_direction = 'DEBIT' AND v_entry_account = '1010' THEN
                v_delta_gross_settled := v_delta_gross_settled + v_entry_amount;
            ELSIF v_entry_direction = 'CREDIT' AND v_entry_account = '4010' THEN
                v_delta_commission_paid := v_delta_commission_paid + v_entry_amount;
            ELSIF v_entry_direction = 'CREDIT' AND v_entry_account = '2010' THEN
                v_delta_unsettled_clearing := v_delta_unsettled_clearing + v_entry_amount;
            END IF;

        ELSIF v_clean_type = 'funds_cleared_to_available' THEN
            IF v_entry_account NOT IN ('1010', '1020', '1030', '2010', '2011') THEN
                RAISE EXCEPTION 'Account % not permitted for funds_cleared_to_available.', v_entry_account;
            END IF;
            IF v_entry_direction = 'DEBIT' AND v_entry_account NOT IN ('2010', '1020') THEN
                RAISE EXCEPTION 'funds_cleared_to_available DEBIT must target 2010 or 1020, got %.', v_entry_account;
            END IF;
            IF v_entry_direction = 'CREDIT' AND v_entry_account NOT IN ('2011', '1030', '1010') THEN
                RAISE EXCEPTION 'funds_cleared_to_available CREDIT must target 2011, 1030, or 1010, got %.', v_entry_account;
            END IF;
            IF v_entry_direction = 'DEBIT' AND v_entry_account = '2010' THEN
                v_delta_unsettled_clearing := v_delta_unsettled_clearing - v_entry_amount;
            ELSIF v_entry_direction = 'CREDIT' AND v_entry_account = '2011' THEN
                v_delta_available_withdrawable := v_delta_available_withdrawable + v_entry_amount;
            ELSIF v_entry_direction = 'CREDIT' AND v_entry_account = '1030' THEN
                v_delta_negative_recovery := v_delta_negative_recovery - v_entry_amount;
            END IF;

        ELSIF v_clean_type = 'merchant_debt_recovery' THEN
            IF v_entry_account NOT IN ('1030', '2010', '2011') THEN
                RAISE EXCEPTION 'Account % not permitted for merchant_debt_recovery.', v_entry_account;
            END IF;
            IF v_entry_direction = 'DEBIT' AND v_entry_account NOT IN ('2010', '2011') THEN
                RAISE EXCEPTION 'merchant_debt_recovery DEBIT must target 2010 or 2011, got %.', v_entry_account;
            END IF;
            IF v_entry_direction = 'CREDIT' AND v_entry_account != '1030' THEN
                RAISE EXCEPTION 'merchant_debt_recovery CREDIT must target 1030, got %.', v_entry_account;
            END IF;
            IF v_entry_direction = 'DEBIT' AND v_entry_account = '2011' THEN
                v_delta_available_withdrawable := v_delta_available_withdrawable - v_entry_amount;
            ELSIF v_entry_direction = 'DEBIT' AND v_entry_account = '2010' THEN
                v_delta_unsettled_clearing := v_delta_unsettled_clearing - v_entry_amount;
            ELSIF v_entry_direction = 'CREDIT' AND v_entry_account = '1030' THEN
                v_delta_negative_recovery := v_delta_negative_recovery - v_entry_amount;
            END IF;

        ELSIF v_clean_type = 'refund_reversal' THEN
            IF v_entry_account NOT IN ('1010', '1020', '1030', '2010', '2011', '2030', '4010') THEN
                RAISE EXCEPTION 'Account % not permitted for refund_reversal.', v_entry_account;
            END IF;
            IF v_entry_direction = 'CREDIT' AND v_entry_account NOT IN ('1010', '1020', '2030') THEN
                RAISE EXCEPTION 'refund_reversal CREDIT must target 1010, 1020, or 2030, got %.', v_entry_account;
            END IF;
            IF v_entry_direction = 'DEBIT' AND v_entry_account NOT IN ('2010', '2011', '1030', '4010') THEN
                RAISE EXCEPTION 'refund_reversal DEBIT must target 2010, 2011, 1030, or 4010, got %.', v_entry_account;
            END IF;
            IF v_entry_direction = 'CREDIT' AND v_entry_account IN ('1010', '1020') THEN
                v_delta_gross_settled := v_delta_gross_settled - v_entry_amount;
            ELSIF v_entry_direction = 'DEBIT' AND v_entry_account = '4010' THEN
                v_delta_commission_paid := v_delta_commission_paid - v_entry_amount;
            ELSIF v_entry_direction = 'DEBIT' AND v_entry_account = '2010' THEN
                v_delta_unsettled_clearing := v_delta_unsettled_clearing - v_entry_amount;
            ELSIF v_entry_direction = 'DEBIT' AND v_entry_account = '2011' THEN
                v_delta_available_withdrawable := v_delta_available_withdrawable - v_entry_amount;
            ELSIF v_entry_direction = 'DEBIT' AND v_entry_account = '1030' THEN
                v_delta_negative_recovery := v_delta_negative_recovery + v_entry_amount;
            END IF;

        ELSIF v_clean_type = 'chargeback_adjustment' THEN
            IF v_entry_account NOT IN ('1010', '1020', '1030', '2010', '2011', '2012', '4010', '5010') THEN
                RAISE EXCEPTION 'Account % not permitted for chargeback_adjustment.', v_entry_account;
            END IF;
            IF v_entry_direction = 'CREDIT' AND v_entry_account NOT IN ('1010', '1020') THEN
                RAISE EXCEPTION 'chargeback_adjustment CREDIT must target 1010 or 1020, got %.', v_entry_account;
            END IF;
            IF v_entry_direction = 'DEBIT' AND v_entry_account NOT IN ('2010', '2011', '1030', '2012', '4010', '5010') THEN
                RAISE EXCEPTION 'chargeback_adjustment DEBIT must target 2010, 2011, 1030, 2012, 4010, or 5010, got %.', v_entry_account;
            END IF;
            IF v_entry_direction = 'CREDIT' AND v_entry_account IN ('1010', '1020') THEN
                v_delta_gross_settled := v_delta_gross_settled - v_entry_amount;
            ELSIF v_entry_direction = 'DEBIT' AND v_entry_account = '4010' THEN
                v_delta_commission_paid := v_delta_commission_paid - v_entry_amount;
            ELSIF v_entry_direction = 'DEBIT' AND v_entry_account = '2010' THEN
                v_delta_unsettled_clearing := v_delta_unsettled_clearing - v_entry_amount;
            ELSIF v_entry_direction = 'DEBIT' AND v_entry_account = '2011' THEN
                v_delta_available_withdrawable := v_delta_available_withdrawable - v_entry_amount;
            ELSIF v_entry_direction = 'DEBIT' AND v_entry_account = '1030' THEN
                v_delta_negative_recovery := v_delta_negative_recovery + v_entry_amount;
            ELSIF v_entry_direction = 'DEBIT' AND v_entry_account = '2012' THEN
                v_delta_restricted_reserve := v_delta_restricted_reserve - v_entry_amount;
            END IF;

        ELSIF v_clean_type = 'payout_reserve' THEN
            IF v_entry_account NOT IN ('2011', '2015') THEN
                RAISE EXCEPTION 'Only 2011 (Available) and 2015 (Pending Payout) permitted for payout_reserve.';
            END IF;
            IF v_entry_direction = 'DEBIT' AND v_entry_account != '2011' THEN
                RAISE EXCEPTION 'payout_reserve DEBIT must target 2011 (Available), got %.', v_entry_account;
            END IF;
            IF v_entry_direction = 'CREDIT' AND v_entry_account != '2015' THEN
                RAISE EXCEPTION 'payout_reserve CREDIT must target 2015 (Pending Payout), got %.', v_entry_account;
            END IF;
            IF v_entry_direction = 'DEBIT' AND v_entry_account = '2011' THEN
                v_delta_available_withdrawable := v_delta_available_withdrawable - v_entry_amount;
            ELSIF v_entry_direction = 'CREDIT' AND v_entry_account = '2015' THEN
                v_delta_pending_payout := v_delta_pending_payout + v_entry_amount;
            END IF;

        ELSIF v_clean_type = 'payout_disbursement' THEN
            IF v_entry_account NOT IN ('1020', '2015') THEN
                RAISE EXCEPTION 'Only 2015 (Pending Payout) and 1020 (Platform Settled Cash) permitted for payout_disbursement.';
            END IF;
            IF v_entry_direction = 'DEBIT' AND v_entry_account != '2015' THEN
                RAISE EXCEPTION 'payout_disbursement DEBIT must target 2015 (Pending Payout), got %.', v_entry_account;
            END IF;
            IF v_entry_direction = 'CREDIT' AND v_entry_account != '1020' THEN
                RAISE EXCEPTION 'payout_disbursement CREDIT must target 1020 (Platform Settled Cash), got %.', v_entry_account;
            END IF;
            IF v_entry_direction = 'DEBIT' AND v_entry_account = '2015' THEN
                v_delta_pending_payout := v_delta_pending_payout - v_entry_amount;
                v_delta_total_withdrawn := v_delta_total_withdrawn + v_entry_amount;
            END IF;

        ELSIF v_clean_type = 'payout_failed_release' THEN
            IF v_entry_account NOT IN ('2011', '2015') THEN
                RAISE EXCEPTION 'Only 2011 (Available) and 2015 (Pending Payout) permitted for payout_failed_release.';
            END IF;
            IF v_entry_direction = 'DEBIT' AND v_entry_account != '2015' THEN
                RAISE EXCEPTION 'payout_failed_release DEBIT must target 2015 (Pending Payout), got %.', v_entry_account;
            END IF;
            IF v_entry_direction = 'CREDIT' AND v_entry_account != '2011' THEN
                RAISE EXCEPTION 'payout_failed_release CREDIT must target 2011 (Available), got %.', v_entry_account;
            END IF;
            IF v_entry_direction = 'DEBIT' AND v_entry_account = '2015' THEN
                v_delta_pending_payout := v_delta_pending_payout - v_entry_amount;
            ELSIF v_entry_direction = 'CREDIT' AND v_entry_account = '2011' THEN
                v_delta_available_withdrawable := v_delta_available_withdrawable + v_entry_amount;
            END IF;

        ELSIF v_clean_type = 'gateway_fee_assessment' THEN
            IF v_entry_account NOT IN ('1010', '1020', '2011', '2020', '5010') THEN
                RAISE EXCEPTION 'Account % not permitted for gateway_fee_assessment.', v_entry_account;
            END IF;
            IF v_entry_direction = 'DEBIT' AND v_entry_account NOT IN ('2011', '2020', '5010') THEN
                RAISE EXCEPTION 'gateway_fee_assessment DEBIT must target 2011, 2020, or 5010, got %.', v_entry_account;
            END IF;
            IF v_entry_direction = 'CREDIT' AND v_entry_account NOT IN ('1010', '1020') THEN
                RAISE EXCEPTION 'gateway_fee_assessment CREDIT must target 1010 or 1020, got %.', v_entry_account;
            END IF;
            IF v_entry_direction = 'DEBIT' AND v_entry_account = '2011' THEN
                v_delta_available_withdrawable := v_delta_available_withdrawable - v_entry_amount;
            END IF;

        ELSIF v_clean_type = 'dispute_hold' THEN
            IF v_entry_account NOT IN ('2010', '2011', '2012') THEN
                RAISE EXCEPTION 'Account % not permitted for dispute_hold.', v_entry_account;
            END IF;
            IF v_entry_direction = 'DEBIT' AND v_entry_account NOT IN ('2010', '2011') THEN
                RAISE EXCEPTION 'dispute_hold DEBIT must target 2010 or 2011, got %.', v_entry_account;
            END IF;
            IF v_entry_direction = 'CREDIT' AND v_entry_account != '2012' THEN
                RAISE EXCEPTION 'dispute_hold CREDIT must target 2012 (Restricted Reserve), got %.', v_entry_account;
            END IF;
            IF v_entry_direction = 'DEBIT' AND v_entry_account = '2010' THEN
                v_delta_unsettled_clearing := v_delta_unsettled_clearing - v_entry_amount;
            ELSIF v_entry_direction = 'DEBIT' AND v_entry_account = '2011' THEN
                v_delta_available_withdrawable := v_delta_available_withdrawable - v_entry_amount;
            END IF;
            IF v_entry_direction = 'CREDIT' AND v_entry_account = '2012' THEN
                v_delta_restricted_reserve := v_delta_restricted_reserve + v_entry_amount;
            END IF;

        ELSIF v_clean_type IN ('excess_payment_liability', 'late_payment_liability') THEN
            IF v_entry_account NOT IN ('1010', '1020', '2030') THEN
                RAISE EXCEPTION 'Account % not permitted for %.', v_entry_account, v_clean_type;
            END IF;
            IF v_entry_direction = 'DEBIT' AND v_entry_account NOT IN ('1010', '1020') THEN
                RAISE EXCEPTION '% DEBIT must target 1010 or 1020, got %.', v_clean_type, v_entry_account;
            END IF;
            IF v_entry_direction = 'CREDIT' AND v_entry_account != '2030' THEN
                RAISE EXCEPTION '% CREDIT must target 2030 (Customer Refund Liability), got %.', v_clean_type, v_entry_account;
            END IF;

        ELSIF v_clean_type = 'late_payment_refund' THEN
            IF v_entry_account NOT IN ('1010', '1020', '2030') THEN
                RAISE EXCEPTION 'Account % not permitted for late_payment_refund.', v_entry_account;
            END IF;
            IF v_entry_direction = 'DEBIT' AND v_entry_account != '2030' THEN
                RAISE EXCEPTION 'late_payment_refund DEBIT must target 2030 (Customer Refund Liability), got %.', v_entry_account;
            END IF;
            IF v_entry_direction = 'CREDIT' AND v_entry_account NOT IN ('1010', '1020') THEN
                RAISE EXCEPTION 'late_payment_refund CREDIT must target 1010 or 1020, got %.', v_entry_account;
            END IF;

        ELSIF v_clean_type = 'platform_adjustment' THEN
            IF v_entry_account NOT IN ('1010', '1020', '1030', '2010', '2011', '4010', '5010') THEN
                RAISE EXCEPTION 'Account % not permitted for platform_adjustment.', v_entry_account;
            END IF;
            IF v_entry_account = '2011' THEN
                IF v_entry_direction = 'CREDIT' THEN
                    v_delta_available_withdrawable := v_delta_available_withdrawable + v_entry_amount;
                ELSE
                    v_delta_available_withdrawable := v_delta_available_withdrawable - v_entry_amount;
                END IF;
            ELSIF v_entry_account = '2010' THEN
                IF v_entry_direction = 'CREDIT' THEN
                    v_delta_unsettled_clearing := v_delta_unsettled_clearing + v_entry_amount;
                ELSE
                    v_delta_unsettled_clearing := v_delta_unsettled_clearing - v_entry_amount;
                END IF;
            ELSIF v_entry_account = '1030' THEN
                IF v_entry_direction = 'DEBIT' THEN
                    v_delta_negative_recovery := v_delta_negative_recovery + v_entry_amount;
                ELSE
                    v_delta_negative_recovery := v_delta_negative_recovery - v_entry_amount;
                END IF;
            ELSIF v_entry_account = '4010' THEN
                IF v_entry_direction = 'CREDIT' THEN
                    v_delta_commission_paid := v_delta_commission_paid + v_entry_amount;
                ELSE
                    v_delta_commission_paid := v_delta_commission_paid - v_entry_amount;
                END IF;
            ELSIF v_entry_account IN ('1010', '1020') THEN
                IF v_entry_direction = 'DEBIT' THEN
                    v_delta_gross_settled := v_delta_gross_settled + v_entry_amount;
                ELSE
                    v_delta_gross_settled := v_delta_gross_settled - v_entry_amount;
                END IF;
            END IF;
        END IF;
    END LOOP;

    v_new_gross := v_org_balance.total_gross_settled + v_delta_gross_settled;
    v_new_commission := v_org_balance.total_commission_paid + v_delta_commission_paid;
    v_new_unsettled := v_org_balance.unsettled_clearing_amount + v_delta_unsettled_clearing;
    v_new_available := v_org_balance.available_withdrawable_balance + v_delta_available_withdrawable;
    v_new_pending := v_org_balance.pending_payout_amount + v_delta_pending_payout;
    v_new_withdrawn := v_org_balance.total_withdrawn + v_delta_total_withdrawn;
    v_new_negative_recovery := v_org_balance.negative_recovery_balance + v_delta_negative_recovery;
    v_new_restricted_reserve := v_org_balance.restricted_reserve_amount + v_delta_restricted_reserve;

    IF v_new_gross < 0.00 THEN
        RAISE EXCEPTION 'Balance invariant violation: total_gross_settled cannot be negative (would be ₱%).', v_new_gross;
    END IF;
    IF v_new_commission < 0.00 THEN
        RAISE EXCEPTION 'Balance invariant violation: total_commission_paid cannot be negative (would be ₱%).', v_new_commission;
    END IF;
    IF v_new_unsettled < 0.00 THEN
        RAISE EXCEPTION 'Balance invariant violation: unsettled_clearing_amount cannot be negative (would be ₱%).', v_new_unsettled;
    END IF;
    IF v_new_available < 0.00 THEN
        RAISE EXCEPTION 'Insufficient withdrawable balance: Available ₱%, required deduction ₱% (would result in ₱%).',
            v_org_balance.available_withdrawable_balance, abs(v_delta_available_withdrawable), v_new_available;
    END IF;
    IF v_new_pending < 0.00 THEN
        RAISE EXCEPTION 'Balance invariant violation: pending_payout_amount cannot be negative (would be ₱%).', v_new_pending;
    END IF;
    IF v_new_withdrawn < 0.00 THEN
        RAISE EXCEPTION 'Balance invariant violation: total_withdrawn cannot be negative (would be ₱%).', v_new_withdrawn;
    END IF;
    IF v_new_negative_recovery < 0.00 THEN
        RAISE EXCEPTION 'Balance invariant violation: negative_recovery_balance cannot be negative (would be ₱%).', v_new_negative_recovery;
    END IF;
    IF v_new_restricted_reserve < 0.00 THEN
        RAISE EXCEPTION 'Balance invariant violation: restricted_reserve_amount cannot be negative (would be ₱%).', v_new_restricted_reserve;
    END IF;

    INSERT INTO public.financial_transactions (
        organization_id,
        facility_id,
        transaction_type,
        idempotency_key,
        reference_id,
        description,
        canonical_payload_hash,
        metadata
    ) VALUES (
        p_organization_id,
        p_facility_id,
        v_clean_type,
        v_clean_key,
        p_reference_id,
        v_clean_desc,
        v_canonical_hash,
        p_metadata || jsonb_build_object(
            'total_debits', v_total_debits,
            'total_credits', v_total_credits,
            'entry_count', jsonb_array_length(p_entries),
            'canonical_payload', v_canonical_payload
        )
    ) RETURNING id, transaction_number INTO v_new_tx_id, v_new_tx_number;

    FOR v_item IN SELECT * FROM jsonb_array_elements(p_entries)
    LOOP
        v_entry_account := trim(v_item->>'account_code');
        v_entry_direction := upper(trim(v_item->>'entry_direction'));
        v_entry_amount := (v_item->>'amount')::NUMERIC(10, 2);

        IF v_entry_account = '1010' AND v_running_1010 IS NULL THEN
            SELECT le.running_balance INTO v_running_1010
            FROM public.ledger_entries le
            JOIN public.financial_transactions ft ON ft.id = le.transaction_id
            WHERE le.organization_id = p_organization_id AND le.account_code = '1010'
            ORDER BY ft.transaction_number DESC, le.entry_order DESC LIMIT 1;
            v_running_1010 := COALESCE(v_running_1010, 0.00);
        ELSIF v_entry_account = '1020' AND v_running_1020 IS NULL THEN
            SELECT le.running_balance INTO v_running_1020
            FROM public.ledger_entries le
            JOIN public.financial_transactions ft ON ft.id = le.transaction_id
            WHERE le.organization_id = p_organization_id AND le.account_code = '1020'
            ORDER BY ft.transaction_number DESC, le.entry_order DESC LIMIT 1;
            v_running_1020 := COALESCE(v_running_1020, 0.00);
        ELSIF v_entry_account = '1030' AND v_running_1030 IS NULL THEN
            SELECT le.running_balance INTO v_running_1030
            FROM public.ledger_entries le
            JOIN public.financial_transactions ft ON ft.id = le.transaction_id
            WHERE le.organization_id = p_organization_id AND le.account_code = '1030'
            ORDER BY ft.transaction_number DESC, le.entry_order DESC LIMIT 1;
            v_running_1030 := COALESCE(v_running_1030, 0.00);
        ELSIF v_entry_account = '2010' AND v_running_2010 IS NULL THEN
            SELECT le.running_balance INTO v_running_2010
            FROM public.ledger_entries le
            JOIN public.financial_transactions ft ON ft.id = le.transaction_id
            WHERE le.organization_id = p_organization_id AND le.account_code = '2010'
            ORDER BY ft.transaction_number DESC, le.entry_order DESC LIMIT 1;
            v_running_2010 := COALESCE(v_running_2010, 0.00);
        ELSIF v_entry_account = '2011' AND v_running_2011 IS NULL THEN
            SELECT le.running_balance INTO v_running_2011
            FROM public.ledger_entries le
            JOIN public.financial_transactions ft ON ft.id = le.transaction_id
            WHERE le.organization_id = p_organization_id AND le.account_code = '2011'
            ORDER BY ft.transaction_number DESC, le.entry_order DESC LIMIT 1;
            v_running_2011 := COALESCE(v_running_2011, 0.00);
        ELSIF v_entry_account = '2012' AND v_running_2012 IS NULL THEN
            SELECT le.running_balance INTO v_running_2012
            FROM public.ledger_entries le
            JOIN public.financial_transactions ft ON ft.id = le.transaction_id
            WHERE le.organization_id = p_organization_id AND le.account_code = '2012'
            ORDER BY ft.transaction_number DESC, le.entry_order DESC LIMIT 1;
            v_running_2012 := COALESCE(v_running_2012, 0.00);
        ELSIF v_entry_account = '2015' AND v_running_2015 IS NULL THEN
            SELECT le.running_balance INTO v_running_2015
            FROM public.ledger_entries le
            JOIN public.financial_transactions ft ON ft.id = le.transaction_id
            WHERE le.organization_id = p_organization_id AND le.account_code = '2015'
            ORDER BY ft.transaction_number DESC, le.entry_order DESC LIMIT 1;
            v_running_2015 := COALESCE(v_running_2015, 0.00);
        ELSIF v_entry_account = '2020' AND v_running_2020 IS NULL THEN
            SELECT le.running_balance INTO v_running_2020
            FROM public.ledger_entries le
            JOIN public.financial_transactions ft ON ft.id = le.transaction_id
            WHERE le.organization_id = p_organization_id AND le.account_code = '2020'
            ORDER BY ft.transaction_number DESC, le.entry_order DESC LIMIT 1;
            v_running_2020 := COALESCE(v_running_2020, 0.00);
        ELSIF v_entry_account = '2030' AND v_running_2030 IS NULL THEN
            SELECT le.running_balance INTO v_running_2030
            FROM public.ledger_entries le
            JOIN public.financial_transactions ft ON ft.id = le.transaction_id
            WHERE le.organization_id = p_organization_id AND le.account_code = '2030'
            ORDER BY ft.transaction_number DESC, le.entry_order DESC LIMIT 1;
            v_running_2030 := COALESCE(v_running_2030, 0.00);
        ELSIF v_entry_account = '4010' AND v_running_4010 IS NULL THEN
            SELECT le.running_balance INTO v_running_4010
            FROM public.ledger_entries le
            JOIN public.financial_transactions ft ON ft.id = le.transaction_id
            WHERE le.organization_id = p_organization_id AND le.account_code = '4010'
            ORDER BY ft.transaction_number DESC, le.entry_order DESC LIMIT 1;
            v_running_4010 := COALESCE(v_running_4010, 0.00);
        ELSIF v_entry_account = '5010' AND v_running_5010 IS NULL THEN
            SELECT le.running_balance INTO v_running_5010
            FROM public.ledger_entries le
            JOIN public.financial_transactions ft ON ft.id = le.transaction_id
            WHERE le.organization_id = p_organization_id AND le.account_code = '5010'
            ORDER BY ft.transaction_number DESC, le.entry_order DESC LIMIT 1;
            v_running_5010 := COALESCE(v_running_5010, 0.00);
        END IF;

        IF v_entry_account IN ('1010', '1020', '1030', '5010') THEN
            IF v_entry_direction = 'DEBIT' THEN
                v_current_entry_balance := CASE v_entry_account
                    WHEN '1010' THEN v_running_1010 + v_entry_amount
                    WHEN '1020' THEN v_running_1020 + v_entry_amount
                    WHEN '1030' THEN v_running_1030 + v_entry_amount
                    WHEN '5010' THEN v_running_5010 + v_entry_amount
                END;
            ELSE
                v_current_entry_balance := CASE v_entry_account
                    WHEN '1010' THEN v_running_1010 - v_entry_amount
                    WHEN '1020' THEN v_running_1020 - v_entry_amount
                    WHEN '1030' THEN v_running_1030 - v_entry_amount
                    WHEN '5010' THEN v_running_5010 - v_entry_amount
                END;
            END IF;
        ELSE
            IF v_entry_direction = 'CREDIT' THEN
                v_current_entry_balance := CASE v_entry_account
                    WHEN '2010' THEN v_running_2010 + v_entry_amount
                    WHEN '2011' THEN v_running_2011 + v_entry_amount
                    WHEN '2012' THEN v_running_2012 + v_entry_amount
                    WHEN '2015' THEN v_running_2015 + v_entry_amount
                    WHEN '2020' THEN v_running_2020 + v_entry_amount
                    WHEN '2030' THEN v_running_2030 + v_entry_amount
                    WHEN '4010' THEN v_running_4010 + v_entry_amount
                END;
            ELSE
                v_current_entry_balance := CASE v_entry_account
                    WHEN '2010' THEN v_running_2010 - v_entry_amount
                    WHEN '2011' THEN v_running_2011 - v_entry_amount
                    WHEN '2012' THEN v_running_2012 - v_entry_amount
                    WHEN '2015' THEN v_running_2015 - v_entry_amount
                    WHEN '2020' THEN v_running_2020 - v_entry_amount
                    WHEN '2030' THEN v_running_2030 - v_entry_amount
                    WHEN '4010' THEN v_running_4010 - v_entry_amount
                END;
            END IF;
        END IF;

        IF v_entry_account = '1010' THEN v_running_1010 := v_current_entry_balance;
        ELSIF v_entry_account = '1020' THEN v_running_1020 := v_current_entry_balance;
        ELSIF v_entry_account = '1030' THEN v_running_1030 := v_current_entry_balance;
        ELSIF v_entry_account = '2010' THEN v_running_2010 := v_current_entry_balance;
        ELSIF v_entry_account = '2011' THEN v_running_2011 := v_current_entry_balance;
        ELSIF v_entry_account = '2012' THEN v_running_2012 := v_current_entry_balance;
        ELSIF v_entry_account = '2015' THEN v_running_2015 := v_current_entry_balance;
        ELSIF v_entry_account = '2020' THEN v_running_2020 := v_current_entry_balance;
        ELSIF v_entry_account = '2030' THEN v_running_2030 := v_current_entry_balance;
        ELSIF v_entry_account = '4010' THEN v_running_4010 := v_current_entry_balance;
        ELSIF v_entry_account = '5010' THEN v_running_5010 := v_current_entry_balance;
        END IF;

        INSERT INTO public.ledger_entries (
            transaction_id,
            organization_id,
            account_code,
            entry_direction,
            amount,
            entry_order,
            running_balance
        ) VALUES (
            v_new_tx_id,
            p_organization_id,
            v_entry_account,
            v_entry_direction,
            v_entry_amount,
            v_order,
            v_current_entry_balance
        );

        v_order := v_order + 1;
    END LOOP;

    UPDATE public.organization_balances
    SET total_gross_settled = v_new_gross,
        total_commission_paid = v_new_commission,
        unsettled_clearing_amount = v_new_unsettled,
        available_withdrawable_balance = v_new_available,
        pending_payout_amount = v_new_pending,
        total_withdrawn = v_new_withdrawn,
        negative_recovery_balance = v_new_negative_recovery,
        restricted_reserve_amount = v_new_restricted_reserve,
        last_journal_transaction_id = v_new_tx_id,
        updated_at = now()
    WHERE organization_id = p_organization_id;

    RETURN jsonb_build_object(
        'success', true,
        'transaction_id', v_new_tx_id,
        'transaction_number', v_new_tx_number,
        'total_amount', v_total_debits,
        'organization_id', p_organization_id,
        'available_withdrawable_balance', v_new_available,
        'unsettled_clearing_amount', v_new_unsettled,
        'negative_recovery_balance', v_new_negative_recovery,
        'restricted_reserve_amount', v_new_restricted_reserve,
        'idempotent_duplicate', false
    );
END;
$$;

REVOKE ALL ON FUNCTION public.post_journal_entry_internal(UUID, UUID, VARCHAR, TEXT, UUID, TEXT, JSONB, JSONB)
    FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.post_open_play_settlement_event(
    p_organization_id UUID,
    p_facility_id UUID,
    p_registration_id UUID,
    p_gross_amount NUMERIC(10, 2),
    p_commission_rate NUMERIC(5, 4),
    p_idempotency_key TEXT,
    p_metadata JSONB DEFAULT '{}'::jsonb
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_reg_record RECORD;
    v_config_comm_rate NUMERIC(5, 4);
    v_commission NUMERIC(10, 2);
    v_owner_share NUMERIC(10, 2);
    v_entries JSONB;
BEGIN
    SELECT opr.id,
           opr.session_id,
           opr.facility_id,
           opr.organization_id,
           opr.amount_due,
           s.price_per_participant,
           f.organization_id AS fac_org_id
    INTO v_reg_record
    FROM public.open_play_registrations opr
    JOIN public.open_play_sessions s ON s.id = opr.session_id
    JOIN public.facilities f ON f.id = opr.facility_id
    WHERE opr.id = p_registration_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Open Play registration % does not exist.', p_registration_id;
    END IF;

    IF v_reg_record.organization_id != p_organization_id OR v_reg_record.fac_org_id != p_organization_id THEN
        RAISE EXCEPTION 'Tenant mismatch: Open Play registration % belongs to organization %, not caller organization %.',
            p_registration_id, v_reg_record.organization_id, p_organization_id;
    END IF;

    IF v_reg_record.facility_id != p_facility_id THEN
        RAISE EXCEPTION 'Facility mismatch: Open Play registration % belongs to facility %, not caller facility %.',
            p_registration_id, v_reg_record.facility_id, p_facility_id;
    END IF;

    IF p_gross_amount IS NULL OR p_gross_amount <= 0.00 OR p_gross_amount != v_reg_record.amount_due THEN
        RAISE EXCEPTION 'Price tampering rejected: Supplied gross amount ₱% does not match authoritative Open Play registration amount ₱%.',
            p_gross_amount, v_reg_record.amount_due;
    END IF;

    SELECT default_commission_rate INTO v_config_comm_rate
    FROM public.platform_billing_config
    WHERE id = 1;

    IF p_commission_rate != v_config_comm_rate THEN
        RAISE EXCEPTION 'Commission rate tampering rejected: Supplied rate % does not match configured platform commission rate %.',
            p_commission_rate, v_config_comm_rate;
    END IF;

    v_commission := round(p_gross_amount * p_commission_rate, 2);
    v_owner_share := p_gross_amount - v_commission;

    v_entries := jsonb_build_array(
        jsonb_build_object('account_code', '1010', 'entry_direction', 'DEBIT', 'amount', p_gross_amount),
        jsonb_build_object('account_code', '4010', 'entry_direction', 'CREDIT', 'amount', v_commission),
        jsonb_build_object('account_code', '2010', 'entry_direction', 'CREDIT', 'amount', v_owner_share)
    );

    RETURN public.post_journal_entry_internal(
        p_organization_id,
        p_facility_id,
        'booking_settlement',
        p_idempotency_key,
        p_registration_id,
        format('Open Play payment capture for registration %s (Gross: ₱%s, Commission: ₱%s, Owner: ₱%s)',
            p_registration_id, p_gross_amount, v_commission, v_owner_share),
        p_metadata || jsonb_build_object(
            'open_play_registration_id', p_registration_id,
            'open_play_session_id', v_reg_record.session_id,
            'gross_amount', p_gross_amount,
            'commission_rate', p_commission_rate,
            'commission_amount', v_commission,
            'owner_share', v_owner_share
        ),
        v_entries
    );
END;
$$;

REVOKE ALL ON FUNCTION public.post_open_play_settlement_event(UUID, UUID, UUID, NUMERIC, NUMERIC, TEXT, JSONB)
    FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.post_open_play_refund_reversal_event(
    p_organization_id UUID,
    p_facility_id UUID,
    p_registration_id UUID,
    p_refund_gross_amount NUMERIC(10, 2),
    p_commission_rate NUMERIC(5, 4),
    p_idempotency_key TEXT,
    p_metadata JSONB DEFAULT '{}'::jsonb
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_reg_record RECORD;
    v_commission_reversal NUMERIC(10, 2);
    v_owner_reversal NUMERIC(10, 2);
    v_org_bal RECORD;
    v_available NUMERIC(10, 2);
    v_unsettled NUMERIC(10, 2);
    v_from_available NUMERIC(10, 2) := 0.00;
    v_from_unsettled NUMERIC(10, 2) := 0.00;
    v_overdraft_deficit NUMERIC(10, 2) := 0.00;
    v_entries JSONB;
BEGIN
    SELECT opr.id, opr.facility_id, opr.amount_due, f.organization_id
    INTO v_reg_record
    FROM public.open_play_registrations opr
    JOIN public.facilities f ON f.id = opr.facility_id
    WHERE opr.id = p_registration_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Open Play registration % does not exist.', p_registration_id;
    END IF;

    IF v_reg_record.organization_id != p_organization_id THEN
        RAISE EXCEPTION 'Tenant mismatch: Open Play registration % does not belong to organization %.',
            p_registration_id, p_organization_id;
    END IF;

    IF p_refund_gross_amount <= 0.00 OR p_refund_gross_amount > v_reg_record.amount_due THEN
        RAISE EXCEPTION 'Invalid refund gross amount: ₱%. Must be > 0 and <= registration amount (₱%).',
            p_refund_gross_amount, v_reg_record.amount_due;
    END IF;

    v_commission_reversal := round(p_refund_gross_amount * p_commission_rate, 2);
    v_owner_reversal := p_refund_gross_amount - v_commission_reversal;

    SELECT * INTO v_org_bal
    FROM public.organization_balances
    WHERE organization_id = p_organization_id
    FOR UPDATE;

    v_available := v_org_bal.available_withdrawable_balance;
    v_unsettled := v_org_bal.unsettled_clearing_amount;

    IF v_available >= v_owner_reversal THEN
        v_from_available := v_owner_reversal;
    ELSE
        v_from_available := v_available;
        IF (v_unsettled >= (v_owner_reversal - v_from_available)) THEN
            v_from_unsettled := v_owner_reversal - v_from_available;
        ELSE
            v_from_unsettled := v_unsettled;
            v_overdraft_deficit := v_owner_reversal - v_from_available - v_from_unsettled;
        END IF;
    END IF;

    v_entries := jsonb_build_array(
        jsonb_build_object('account_code', '1020', 'entry_direction', 'CREDIT', 'amount', p_refund_gross_amount),
        jsonb_build_object('account_code', '4010', 'entry_direction', 'DEBIT', 'amount', v_commission_reversal)
    );

    IF v_from_available > 0.00 THEN
        v_entries := v_entries || jsonb_build_array(
            jsonb_build_object('account_code', '2011', 'entry_direction', 'DEBIT', 'amount', v_from_available)
        );
    END IF;

    IF v_from_unsettled > 0.00 THEN
        v_entries := v_entries || jsonb_build_array(
            jsonb_build_object('account_code', '2010', 'entry_direction', 'DEBIT', 'amount', v_from_unsettled)
        );
    END IF;

    IF v_overdraft_deficit > 0.00 THEN
        v_entries := v_entries || jsonb_build_array(
            jsonb_build_object('account_code', '1030', 'entry_direction', 'DEBIT', 'amount', v_overdraft_deficit)
        );
    END IF;

    RETURN public.post_journal_entry_internal(
        p_organization_id,
        p_facility_id,
        'refund_reversal',
        p_idempotency_key,
        p_registration_id,
        format('Refund reversal for Open Play registration %s (Gross: ₱%s, Comm: ₱%s, Owner: ₱%s, Overdraft: ₱%s)',
            p_registration_id, p_refund_gross_amount, v_commission_reversal, v_owner_reversal, v_overdraft_deficit),
        p_metadata || jsonb_build_object(
            'open_play_registration_id', p_registration_id,
            'refund_gross_amount', p_refund_gross_amount,
            'commission_reversal', v_commission_reversal,
            'owner_reversal', v_owner_reversal,
            'overdraft_deficit', v_overdraft_deficit
        ),
        v_entries
    );
END;
$$;

REVOKE ALL ON FUNCTION public.post_open_play_refund_reversal_event(UUID, UUID, UUID, NUMERIC, NUMERIC, TEXT, JSONB)
    FROM PUBLIC, anon, authenticated, service_role;

-- Update read-only financial audit CHECK 4 so Open Play settlement & late-payment
-- liability journals match payments cleanly via COALESCE(reservation_id, open_play_registration_id).
CREATE OR REPLACE FUNCTION public.reconcile_organization_finances(
    p_organization_id UUID DEFAULT NULL
)
RETURNS TABLE (
    organization_id UUID,
    category TEXT,
    severity TEXT,
    discrepancy_code TEXT,
    entity_type TEXT,
    entity_id UUID,
    expected_value NUMERIC(12, 2),
    actual_value NUMERIC(12, 2),
    discrepancy_amount NUMERIC(12, 2),
    description TEXT,
    details JSONB
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_session_user TEXT;
    v_active_role TEXT;
    v_jwt_role TEXT;
    v_caller_uid UUID;
    v_is_trusted_service BOOLEAN := false;
BEGIN
    v_session_user := session_user;
    v_active_role := NULLIF(current_setting('role', true), 'none');
    v_jwt_role := NULLIF(current_setting('request.jwt.claim.role', true), '');
    v_caller_uid := auth.uid();

    IF v_active_role = 'authenticated' AND v_jwt_role = 'service_role' THEN
        RAISE EXCEPTION 'Access denied: Authenticated role cannot claim service_role privileges.';
    END IF;

    IF v_active_role = 'anon' OR
       v_jwt_role = 'anon' OR
       v_session_user = 'anon' OR
       (v_active_role IS NULL AND v_jwt_role IS NULL AND v_caller_uid IS NULL AND v_session_user NOT IN ('postgres', 'supabase_admin')) THEN
        RAISE EXCEPTION 'Access denied: Anonymous clients cannot access financial reconciliation.';
    END IF;

    IF (v_session_user IN ('postgres', 'supabase_admin') AND
        v_active_role IS NULL AND
        v_jwt_role IS NULL AND
        v_caller_uid IS NULL) OR
       (v_active_role = 'service_role' AND
        v_jwt_role = 'service_role' AND
        v_session_user IN ('authenticator', 'postgres', 'supabase_admin')) THEN
        v_is_trusted_service := true;
    END IF;

    IF NOT v_is_trusted_service THEN
        v_caller_uid := auth.uid();
        IF v_caller_uid IS NULL THEN
            RAISE EXCEPTION 'Access denied: Unauthenticated clients cannot access financial reconciliation.';
        END IF;

        IF p_organization_id IS NULL THEN
            RAISE EXCEPTION 'Access denied: Authenticated clients must provide an explicit organization_id.';
        END IF;

        IF NOT EXISTS (
            SELECT 1 FROM public.organization_members om
            WHERE om.organization_id = p_organization_id
              AND om.user_id = v_caller_uid
              AND om.role IN ('owner', 'admin')
        ) THEN
            RAISE EXCEPTION 'Access denied: Only organization owners and admins can run financial reconciliation.';
        END IF;
    END IF;

    -- CHECK 1: Double-Entry Debit/Credit Balance
    RETURN QUERY
    SELECT
        ft.organization_id,
        'DOUBLE_ENTRY'::TEXT AS category,
        'CRITICAL'::TEXT AS severity,
        'LEDGER_UNBALANCED_TRANSACTION'::TEXT AS discrepancy_code,
        'transaction'::TEXT AS entity_type,
        ft.id AS entity_id,
        round(sum(CASE WHEN le.entry_direction = 'DEBIT' THEN le.amount ELSE 0.00 END), 2) AS expected_value,
        round(sum(CASE WHEN le.entry_direction = 'CREDIT' THEN le.amount ELSE 0.00 END), 2) AS actual_value,
        abs(round(sum(CASE WHEN le.entry_direction = 'DEBIT' THEN le.amount ELSE -le.amount END), 2)) AS discrepancy_amount,
        format('Financial transaction %s (#%s, %s) is unbalanced: Total Debits (₱%s) != Total Credits (₱%s).',
            ft.id, ft.transaction_number, ft.transaction_type,
            round(sum(CASE WHEN le.entry_direction = 'DEBIT' THEN le.amount ELSE 0.00 END), 2),
            round(sum(CASE WHEN le.entry_direction = 'CREDIT' THEN le.amount ELSE 0.00 END), 2)) AS description,
        jsonb_build_object(
            'transaction_number', ft.transaction_number,
            'transaction_type', ft.transaction_type,
            'idempotency_key', ft.idempotency_key,
            'debits', round(sum(CASE WHEN le.entry_direction = 'DEBIT' THEN le.amount ELSE 0.00 END), 2),
            'credits', round(sum(CASE WHEN le.entry_direction = 'CREDIT' THEN le.amount ELSE 0.00 END), 2)
        ) AS details
    FROM public.financial_transactions ft
    JOIN public.ledger_entries le ON le.transaction_id = ft.id
    WHERE (p_organization_id IS NULL OR ft.organization_id = p_organization_id)
    GROUP BY ft.id, ft.organization_id, ft.transaction_number, ft.transaction_type, ft.idempotency_key
    HAVING round(sum(CASE WHEN le.entry_direction = 'DEBIT' THEN le.amount ELSE -le.amount END), 2) != 0.00;

    -- CHECK 1B: Transactions with Missing Ledger Entries
    RETURN QUERY
    SELECT
        ft.organization_id,
        'DOUBLE_ENTRY'::TEXT AS category,
        'CRITICAL'::TEXT AS severity,
        'LEDGER_MISSING_ENTRIES'::TEXT AS discrepancy_code,
        'transaction'::TEXT AS entity_type,
        ft.id AS entity_id,
        2.00::NUMERIC(12, 2) AS expected_value,
        0.00::NUMERIC(12, 2) AS actual_value,
        0.00::NUMERIC(12, 2) AS discrepancy_amount,
        format('Financial transaction %s (#%s, %s) has 0 ledger entries recorded.',
            ft.id, ft.transaction_number, ft.transaction_type) AS description,
        jsonb_build_object(
            'transaction_number', ft.transaction_number,
            'transaction_type', ft.transaction_type,
            'idempotency_key', ft.idempotency_key
        ) AS details
    FROM public.financial_transactions ft
    LEFT JOIN public.ledger_entries le ON le.transaction_id = ft.id
    WHERE (p_organization_id IS NULL OR ft.organization_id = p_organization_id)
      AND le.id IS NULL;

    -- CHECK 2: Cross-Tenant Ledger Entry Leakage
    RETURN QUERY
    SELECT
        le.organization_id,
        'TENANT_ISOLATION'::TEXT AS category,
        'CRITICAL'::TEXT AS severity,
        'CROSS_TENANT_LEDGER_LEAKAGE'::TEXT AS discrepancy_code,
        'ledger_entry'::TEXT AS entity_type,
        le.id AS entity_id,
        NULL::NUMERIC(12, 2) AS expected_value,
        NULL::NUMERIC(12, 2) AS actual_value,
        le.amount AS discrepancy_amount,
        format('Ledger entry %s belongs to organization %s but references transaction %s belonging to organization %s.',
            le.id, le.organization_id, ft.id, ft.organization_id) AS description,
        jsonb_build_object(
            'entry_id', le.id,
            'entry_org_id', le.organization_id,
            'transaction_id', ft.id,
            'transaction_org_id', ft.organization_id
        ) AS details
    FROM public.ledger_entries le
    JOIN public.financial_transactions ft ON ft.id = le.transaction_id
    WHERE (p_organization_id IS NULL OR le.organization_id = p_organization_id OR ft.organization_id = p_organization_id)
      AND le.organization_id != ft.organization_id;

    -- CHECK 3: 5% Commission Policy and Payment Split Integrity
    RETURN QUERY
    SELECT
        p.organization_id,
        'COMMISSION_POLICY'::TEXT AS category,
        'ERROR'::TEXT AS severity,
        'COMMISSION_RATE_MISMATCH'::TEXT AS discrepancy_code,
        'payment'::TEXT AS entity_type,
        p.id AS entity_id,
        0.0500::NUMERIC(12, 2) AS expected_value,
        p.commission_rate::NUMERIC(12, 2) AS actual_value,
        abs(p.commission_rate - 0.0500) AS discrepancy_amount,
        format('Payment %s has non-standard commission rate %s (expected 0.0500).',
            p.id, p.commission_rate) AS description,
        jsonb_build_object('payment_id', p.id, 'commission_rate', p.commission_rate, 'expected_amount', p.expected_amount) AS details
    FROM public.payments p
    WHERE (p_organization_id IS NULL OR p.organization_id = p_organization_id)
      AND p.commission_rate != 0.0500;

    RETURN QUERY
    SELECT
        p.organization_id,
        'COMMISSION_POLICY'::TEXT AS category,
        'CRITICAL'::TEXT AS severity,
        'COMMISSION_SPLIT_MISMATCH'::TEXT AS discrepancy_code,
        'payment'::TEXT AS entity_type,
        p.id AS entity_id,
        p.expected_amount AS expected_value,
        round(p.commission_amount + p.owner_gross_share, 2) AS actual_value,
        abs(p.expected_amount - round(p.commission_amount + p.owner_gross_share, 2)) AS discrepancy_amount,
        format('Payment %s split mismatch: expected_amount (₱%s) != commission_amount (₱%s) + owner_gross_share (₱%s).',
            p.id, p.expected_amount, p.commission_amount, p.owner_gross_share) AS description,
        jsonb_build_object(
            'payment_id', p.id,
            'expected_amount', p.expected_amount,
            'commission_amount', p.commission_amount,
            'owner_gross_share', p.owner_gross_share
        ) AS details
    FROM public.payments p
    WHERE (p_organization_id IS NULL OR p.organization_id = p_organization_id)
      AND p.expected_amount != round(p.commission_amount + p.owner_gross_share, 2);

    RETURN QUERY
    SELECT
        p.organization_id,
        'COMMISSION_POLICY'::TEXT AS category,
        'ERROR'::TEXT AS severity,
        'COMMISSION_CALCULATION_DRIFT'::TEXT AS discrepancy_code,
        'payment'::TEXT AS entity_type,
        p.id AS entity_id,
        round(p.expected_amount * p.commission_rate, 2) AS expected_value,
        p.commission_amount AS actual_value,
        abs(round(p.expected_amount * p.commission_rate, 2) - p.commission_amount) AS discrepancy_amount,
        format('Payment %s commission calculation drift: expected ₱%s, got ₱%s.',
            p.id, round(p.expected_amount * p.commission_rate, 2), p.commission_amount) AS description,
        jsonb_build_object(
            'payment_id', p.id,
            'expected_commission', round(p.expected_amount * p.commission_rate, 2),
            'actual_commission', p.commission_amount
        ) AS details
    FROM public.payments p
    WHERE (p_organization_id IS NULL OR p.organization_id = p_organization_id)
      AND p.commission_amount != round(p.expected_amount * p.commission_rate, 2);

    -- CHECK 4: Payment Capture & Refund Invariants (Reservations & Open Play)
    RETURN QUERY
    SELECT
        p.organization_id,
        'PAYMENT_LIFECYCLE'::TEXT AS category,
        'CRITICAL'::TEXT AS severity,
        'PAYMENT_REFUND_OVERFLOW'::TEXT AS discrepancy_code,
        'payment'::TEXT AS entity_type,
        p.id AS entity_id,
        p.captured_amount AS expected_value,
        p.refunded_amount AS actual_value,
        round(p.refunded_amount - p.captured_amount, 2) AS discrepancy_amount,
        format('Payment %s refunded_amount (₱%s) exceeds captured_amount (₱%s).',
            p.id, p.refunded_amount, p.captured_amount) AS description,
        jsonb_build_object('payment_id', p.id, 'captured_amount', p.captured_amount, 'refunded_amount', p.refunded_amount) AS details
    FROM public.payments p
    WHERE (p_organization_id IS NULL OR p.organization_id = p_organization_id)
      AND p.refunded_amount > p.captured_amount;

    RETURN QUERY
    SELECT
        p.organization_id,
        'PAYMENT_LIFECYCLE'::TEXT AS category,
        'ERROR'::TEXT AS severity,
        'PAYMENT_MISSING_SETTLEMENT_JOURNAL'::TEXT AS discrepancy_code,
        'payment'::TEXT AS entity_type,
        p.id AS entity_id,
        p.captured_amount AS expected_value,
        0.00::NUMERIC(12, 2) AS actual_value,
        p.captured_amount AS discrepancy_amount,
        format('Captured payment %s has no corresponding settlement or refund-liability financial transaction.',
            p.id) AS description,
        jsonb_build_object(
            'payment_id', p.id,
            'reservation_id', p.reservation_id,
            'open_play_registration_id', p.open_play_registration_id,
            'captured_amount', p.captured_amount
        ) AS details
    FROM public.payments p
    WHERE (p_organization_id IS NULL OR p.organization_id = p_organization_id)
      AND p.status = 'captured'
      AND NOT EXISTS (
          SELECT 1 FROM public.financial_transactions ft
          WHERE ft.reference_id = COALESCE(p.reservation_id, p.open_play_registration_id)
            AND ft.organization_id = p.organization_id
            AND (
                ft.transaction_type = 'booking_settlement'
                OR ft.transaction_type IN ('late_payment_liability', 'excess_payment_liability')
            )
      );

    -- CHECK 5: Organization Balances vs General Ledger Reconciliation
    RETURN QUERY
    SELECT
        v.organization_id,
        'BALANCE_SHEET'::TEXT AS category,
        'CRITICAL'::TEXT AS severity,
        'BALANCE_UNSETTLED_CLEARING_MISMATCH'::TEXT AS discrepancy_code,
        'organization_balance'::TEXT AS entity_type,
        v.organization_id AS entity_id,
        v.calculated_unsettled_clearing AS expected_value,
        v.stored_unsettled_clearing AS actual_value,
        abs(v.unsettled_clearing_diff) AS discrepancy_amount,
        format('Organization %s unsettled_clearing_amount mismatch: Materialized balance (₱%s) != General Ledger Account 2010 (₱%s).',
            v.organization_name, v.stored_unsettled_clearing, v.calculated_unsettled_clearing) AS description,
        jsonb_build_object(
            'stored', v.stored_unsettled_clearing,
            'calculated_gl_2010', v.calculated_unsettled_clearing,
            'diff', v.unsettled_clearing_diff
        ) AS details
    FROM public.v_financial_reconciliation_overview v
    WHERE (p_organization_id IS NULL OR v.organization_id = p_organization_id)
      AND v.unsettled_clearing_diff != 0.00;

    RETURN QUERY
    SELECT
        v.organization_id,
        'BALANCE_SHEET'::TEXT AS category,
        'CRITICAL'::TEXT AS severity,
        'BALANCE_AVAILABLE_WITHDRAWABLE_MISMATCH'::TEXT AS discrepancy_code,
        'organization_balance'::TEXT AS entity_type,
        v.organization_id AS entity_id,
        v.calculated_available_balance AS expected_value,
        v.stored_available_balance AS actual_value,
        abs(v.available_balance_diff) AS discrepancy_amount,
        format('Organization %s available_withdrawable_balance mismatch: Materialized balance (₱%s) != General Ledger Account 2011 (₱%s).',
            v.organization_name, v.stored_available_balance, v.calculated_available_balance) AS description,
        jsonb_build_object(
            'stored', v.stored_available_balance,
            'calculated_gl_2011', v.calculated_available_balance,
            'diff', v.available_balance_diff
        ) AS details
    FROM public.v_financial_reconciliation_overview v
    WHERE (p_organization_id IS NULL OR v.organization_id = p_organization_id)
      AND v.available_balance_diff != 0.00;

    RETURN QUERY
    SELECT
        v.organization_id,
        'BALANCE_SHEET'::TEXT AS category,
        'CRITICAL'::TEXT AS severity,
        'BALANCE_PENDING_PAYOUT_MISMATCH'::TEXT AS discrepancy_code,
        'organization_balance'::TEXT AS entity_type,
        v.organization_id AS entity_id,
        v.calculated_pending_payout AS expected_value,
        v.stored_pending_payout AS actual_value,
        abs(v.pending_payout_diff) AS discrepancy_amount,
        format('Organization %s pending_payout_amount mismatch: Materialized balance (₱%s) != General Ledger Account 2015 (₱%s).',
            v.organization_name, v.stored_pending_payout, v.calculated_pending_payout) AS description,
        jsonb_build_object(
            'stored', v.stored_pending_payout,
            'calculated_gl_2015', v.calculated_pending_payout,
            'active_payouts_sum', v.active_payout_records_sum,
            'diff', v.pending_payout_diff
        ) AS details
    FROM public.v_financial_reconciliation_overview v
    WHERE (p_organization_id IS NULL OR v.organization_id = p_organization_id)
      AND v.pending_payout_diff != 0.00;

    RETURN QUERY
    SELECT
        v.organization_id,
        'BALANCE_SHEET'::TEXT AS category,
        'CRITICAL'::TEXT AS severity,
        'BALANCE_TOTAL_COMMISSION_MISMATCH'::TEXT AS discrepancy_code,
        'organization_balance'::TEXT AS entity_type,
        v.organization_id AS entity_id,
        v.calculated_total_commission AS expected_value,
        v.stored_total_commission AS actual_value,
        abs(v.commission_diff) AS discrepancy_amount,
        format('Organization %s total_commission_paid mismatch: Materialized metric (₱%s) != General Ledger Account 4010 (₱%s).',
            v.organization_name, v.stored_total_commission, v.calculated_total_commission) AS description,
        jsonb_build_object(
            'stored', v.stored_total_commission,
            'calculated_gl_4010', v.calculated_total_commission,
            'diff', v.commission_diff
        ) AS details
    FROM public.v_financial_reconciliation_overview v
    WHERE (p_organization_id IS NULL OR v.organization_id = p_organization_id)
      AND v.commission_diff != 0.00;

    RETURN QUERY
    SELECT
        v.organization_id,
        'BALANCE_SHEET'::TEXT AS category,
        'CRITICAL'::TEXT AS severity,
        'BALANCE_TOTAL_WITHDRAWN_MISMATCH'::TEXT AS discrepancy_code,
        'organization_balance'::TEXT AS entity_type,
        v.organization_id AS entity_id,
        v.calculated_total_withdrawn AS expected_value,
        v.stored_total_withdrawn AS actual_value,
        abs(v.withdrawn_diff) AS discrepancy_amount,
        format('Organization %s total_withdrawn mismatch: Materialized metric (₱%s) != Ledger Disbursements (₱%s).',
            v.organization_name, v.stored_total_withdrawn, v.calculated_total_withdrawn) AS description,
        jsonb_build_object(
            'stored', v.stored_total_withdrawn,
            'calculated_disbursements', v.calculated_total_withdrawn,
            'paid_payouts_sum', v.paid_payout_records_sum,
            'diff', v.withdrawn_diff
        ) AS details
    FROM public.v_financial_reconciliation_overview v
    WHERE (p_organization_id IS NULL OR v.organization_id = p_organization_id)
      AND v.withdrawn_diff != 0.00;

    RETURN QUERY
    SELECT
        v.organization_id,
        'BALANCE_SHEET'::TEXT AS category,
        'CRITICAL'::TEXT AS severity,
        'BALANCE_RESTRICTED_RESERVE_MISMATCH'::TEXT AS discrepancy_code,
        'organization_balance'::TEXT AS entity_type,
        v.organization_id AS entity_id,
        v.calculated_restricted_reserve AS expected_value,
        v.stored_restricted_reserve AS actual_value,
        abs(v.restricted_reserve_diff) AS discrepancy_amount,
        format('Organization %s restricted_reserve_amount mismatch: Materialized metric (₱%s) != General Ledger Account 2012 (₱%s).',
            v.organization_name, v.stored_restricted_reserve, v.calculated_restricted_reserve) AS description,
        jsonb_build_object(
            'stored', v.stored_restricted_reserve,
            'calculated_gl_2012', v.calculated_restricted_reserve,
            'diff', v.restricted_reserve_diff
        ) AS details
    FROM public.v_financial_reconciliation_overview v
    WHERE (p_organization_id IS NULL OR v.organization_id = p_organization_id)
      AND v.restricted_reserve_diff != 0.00;

    RETURN QUERY
    SELECT
        v.organization_id,
        'BALANCE_SHEET'::TEXT AS category,
        'CRITICAL'::TEXT AS severity,
        'BALANCE_NEGATIVE_RECOVERY_MISMATCH'::TEXT AS discrepancy_code,
        'organization_balance'::TEXT AS entity_type,
        v.organization_id AS entity_id,
        v.calculated_negative_recovery AS expected_value,
        v.stored_negative_recovery AS actual_value,
        abs(v.negative_recovery_diff) AS discrepancy_amount,
        format('Organization %s negative_recovery_balance mismatch: Materialized metric (₱%s) != General Ledger Account 1030 (₱%s).',
            v.organization_name, v.stored_negative_recovery, v.calculated_negative_recovery) AS description,
        jsonb_build_object(
            'stored', v.stored_negative_recovery,
            'calculated_gl_1030', v.calculated_negative_recovery,
            'diff', v.negative_recovery_diff
        ) AS details
    FROM public.v_financial_reconciliation_overview v
    WHERE (p_organization_id IS NULL OR v.organization_id = p_organization_id)
      AND v.negative_recovery_diff != 0.00;

    RETURN QUERY
    SELECT
        v.organization_id,
        'BALANCE_SHEET'::TEXT AS category,
        'CRITICAL'::TEXT AS severity,
        'BALANCE_DECOMPOSITION_INVARIANT_VIOLATION'::TEXT AS discrepancy_code,
        'organization_balance'::TEXT AS entity_type,
        v.organization_id AS entity_id,
        v.owner_gross_revenue_entitlement AS expected_value,
        v.owner_decomposed_revenue_sum AS actual_value,
        abs(v.decomposition_drift) AS discrepancy_amount,
        format('Organization %s revenue decomposition invariant breached: Entitlement (₱%s) != Decomposed sum (₱%s). Drift: ₱%s.',
            v.organization_name, v.owner_gross_revenue_entitlement, v.owner_decomposed_revenue_sum, v.decomposition_drift) AS description,
        jsonb_build_object(
            'owner_entitlement', v.owner_gross_revenue_entitlement,
            'decomposed_sum', v.owner_decomposed_revenue_sum,
            'unsettled', v.stored_unsettled_clearing,
            'available', v.stored_available_balance,
            'pending_payout', v.stored_pending_payout,
            'withdrawn', v.stored_total_withdrawn,
            'restricted_reserve', v.stored_restricted_reserve,
            'negative_recovery', v.stored_negative_recovery,
            'drift', v.decomposition_drift
        ) AS details
    FROM public.v_financial_reconciliation_overview v
    WHERE (p_organization_id IS NULL OR v.organization_id = p_organization_id)
      AND v.decomposition_drift != 0.00;

    -- CHECK 6: Payout Lifecycle vs Ledger Account 2015 Consistency
    RETURN QUERY
    SELECT
        v.organization_id,
        'PAYOUT_LIFECYCLE'::TEXT AS category,
        'CRITICAL'::TEXT AS severity,
        'PAYOUT_RESERVE_RECORD_MISMATCH'::TEXT AS discrepancy_code,
        'organization_balance'::TEXT AS entity_type,
        v.organization_id AS entity_id,
        v.stored_pending_payout AS expected_value,
        v.active_payout_records_sum AS actual_value,
        abs(round(v.stored_pending_payout - v.active_payout_records_sum, 2)) AS discrepancy_amount,
        format('Organization %s pending payout metric (₱%s) does not match sum of active reserved payout records (₱%s).',
            v.organization_name, v.stored_pending_payout, v.active_payout_records_sum) AS description,
        jsonb_build_object(
            'stored_pending_payout', v.stored_pending_payout,
            'active_payout_records_sum', v.active_payout_records_sum
        ) AS details
    FROM public.v_financial_reconciliation_overview v
    WHERE (p_organization_id IS NULL OR v.organization_id = p_organization_id)
      AND v.stored_pending_payout != v.active_payout_records_sum;

    RETURN QUERY
    SELECT
        v.organization_id,
        'PAYOUT_LIFECYCLE'::TEXT AS category,
        'CRITICAL'::TEXT AS severity,
        'PAYOUT_PAID_RECORD_MISMATCH'::TEXT AS discrepancy_code,
        'organization_balance'::TEXT AS entity_type,
        v.organization_id AS entity_id,
        v.stored_total_withdrawn AS expected_value,
        v.paid_payout_records_sum AS actual_value,
        abs(round(v.stored_total_withdrawn - v.paid_payout_records_sum, 2)) AS discrepancy_amount,
        format('Organization %s total_withdrawn metric (₱%s) does not match sum of completed paid payout records (₱%s).',
            v.organization_name, v.stored_total_withdrawn, v.paid_payout_records_sum) AS description,
        jsonb_build_object(
            'stored_total_withdrawn', v.stored_total_withdrawn,
            'paid_payout_records_sum', v.paid_payout_records_sum
        ) AS details
    FROM public.v_financial_reconciliation_overview v
    WHERE (p_organization_id IS NULL OR v.organization_id = p_organization_id)
      AND v.stored_total_withdrawn != v.paid_payout_records_sum;

    RETURN QUERY
    SELECT
        vp.organization_id,
        'PAYOUT_LIFECYCLE'::TEXT AS category,
        'CRITICAL'::TEXT AS severity,
        'PAYOUT_INVALID_JOURNAL_LINKAGE'::TEXT AS discrepancy_code,
        'payout'::TEXT AS entity_type,
        vp.payout_id AS entity_id,
        NULL::NUMERIC(12, 2) AS expected_value,
        NULL::NUMERIC(12, 2) AS actual_value,
        vp.payout_amount AS discrepancy_amount,
        format('Payout %s (status "%s") has invalid journal linkage: reserve_tx: %s (%s, org: %s), terminal_tx: %s (%s, org: %s).',
            vp.payout_id, vp.payout_status,
            COALESCE(vp.journal_reserve_tx_id::TEXT, 'NULL'), COALESCE(vp.reserve_tx_type, 'NULL'), COALESCE(vp.reserve_tx_org_id::TEXT, 'NULL'),
            COALESCE(vp.journal_terminal_tx_id::TEXT, 'NULL'), COALESCE(vp.terminal_tx_type, 'NULL'), COALESCE(vp.terminal_tx_org_id::TEXT, 'NULL')) AS description,
        jsonb_build_object(
            'payout_id', vp.payout_id,
            'status', vp.payout_status,
            'amount', vp.payout_amount,
            'journal_reserve_tx_id', vp.journal_reserve_tx_id,
            'reserve_tx_type', vp.reserve_tx_type,
            'journal_terminal_tx_id', vp.journal_terminal_tx_id,
            'terminal_tx_type', vp.terminal_tx_type
        ) AS details
    FROM public.v_payout_lifecycle_reconciliation vp
    WHERE (p_organization_id IS NULL OR vp.organization_id = p_organization_id)
      AND NOT vp.is_journal_linkage_valid;

    -- CHECK 7: Cross-Tenant Journal References in Payouts
    RETURN QUERY
    SELECT
        p.organization_id,
        'TENANT_ISOLATION'::TEXT AS category,
        'CRITICAL'::TEXT AS severity,
        'CROSS_TENANT_PAYOUT_JOURNAL'::TEXT AS discrepancy_code,
        'payout'::TEXT AS entity_type,
        p.id AS entity_id,
        NULL::NUMERIC(12, 2) AS expected_value,
        NULL::NUMERIC(12, 2) AS actual_value,
        p.amount AS discrepancy_amount,
        format('Payout %s belongs to organization %s but references journal transaction belonging to organization %s.',
            p.id, p.organization_id, COALESCE(res_ft.organization_id, term_ft.organization_id)) AS description,
        jsonb_build_object(
            'payout_id', p.id,
            'payout_org', p.organization_id,
            'reserve_tx_org', res_ft.organization_id,
            'terminal_tx_org', term_ft.organization_id
        ) AS details
    FROM public.payouts p
    LEFT JOIN public.financial_transactions res_ft ON res_ft.id = p.journal_reserve_tx_id
    LEFT JOIN public.financial_transactions term_ft ON term_ft.id = p.journal_terminal_tx_id
    WHERE (p_organization_id IS NULL OR p.organization_id = p_organization_id)
      AND (
          (res_ft.id IS NOT NULL AND res_ft.organization_id != p.organization_id) OR
          (term_ft.id IS NOT NULL AND term_ft.organization_id != p.organization_id)
      );

    -- CHECK 8: Duplicate Provider Identifiers Anomaly Detection
    RETURN QUERY
    SELECT
        p.organization_id,
        'ANOMALY_DETECTION'::TEXT AS category,
        'ERROR'::TEXT AS severity,
        'DUPLICATE_PROVIDER_PAYMENT_ID'::TEXT AS discrepancy_code,
        'payment'::TEXT AS entity_type,
        p.id AS entity_id,
        NULL::NUMERIC(12, 2) AS expected_value,
        NULL::NUMERIC(12, 2) AS actual_value,
        p.captured_amount AS discrepancy_amount,
        format('Provider payment ID "%s" is duplicated across multiple payment records.',
            p.provider_payment_id) AS description,
        jsonb_build_object('provider_payment_id', p.provider_payment_id, 'payment_id', p.id) AS details
    FROM public.payments p
    WHERE p.provider_payment_id IS NOT NULL
      AND (p_organization_id IS NULL OR p.organization_id = p_organization_id)
      AND p.provider_payment_id IN (
          SELECT sub.provider_payment_id FROM public.payments sub
          WHERE sub.provider_payment_id IS NOT NULL
          GROUP BY sub.provider_payment_id
          HAVING count(*) > 1
      );

    RETURN;
END;
$$;

REVOKE ALL ON FUNCTION public.reconcile_organization_finances(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.reconcile_organization_finances(UUID) TO authenticated, service_role;

-- ==============================================================================
-- 7. Bounded HitPay Grace Guard & Stale Open Play Hold Expiry
-- ==============================================================================

CREATE OR REPLACE FUNCTION public.is_open_play_reg_protected_by_hitpay_grace(
    p_registration_id UUID,
    p_hold_expires_at TIMESTAMPTZ
)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    SELECT p_hold_expires_at IS NOT NULL
       AND (p_hold_expires_at + interval '30 minutes') > now()
       AND EXISTS (
        SELECT 1
        FROM public.payments p
        WHERE p.open_play_registration_id = p_registration_id
          AND p.provider_name = 'hitpay'
          AND p.status IN ('pending', 'processing', 'requires_action')
          AND p.checkout_session_id IS NOT NULL
          AND p.checkout_session_id NOT LIKE 'cs_pending_%'
          AND COALESCE(p.reconciliation_status, 'none') != 'confirmed_unpaid'
          AND (
              COALESCE(p.reconciliation_grace_until, p_hold_expires_at + interval '10 minutes') > now()
              OR EXISTS (
                  SELECT 1
                  FROM public.provider_webhook_events w
                  WHERE w.provider_name = 'hitpay'
                    AND w.signature_verification_status = 'verified'
                    AND w.checkout_session_id = p.checkout_session_id
                    AND (
                        (
                            w.processing_state = 'processing'
                            AND (
                                w.processing_claim_expires_at IS NULL
                                OR w.processing_claim_expires_at > now()
                            )
                        )
                        OR w.processing_state = 'pending'
                        OR (
                            w.processing_state = 'failed'
                            AND w.failure_classification = 'transient'
                            AND w.next_retry_at IS NOT NULL
                        )
                    )
              )
          )
    );
$$;

REVOKE ALL ON FUNCTION public.is_open_play_reg_protected_by_hitpay_grace(UUID, TIMESTAMPTZ)
    FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.expire_stale_open_play_holds()
RETURNS INT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_sess RECORD;
    v_expired_ids UUID[];
    v_expired_cnt INT := 0;
    v_remaining_held INT := 0;
    v_total_expired INT := 0;
BEGIN
    FOR v_sess IN
        SELECT s.id, s.status
        FROM public.open_play_sessions s
        WHERE EXISTS (
            SELECT 1
            FROM public.open_play_registrations r
            WHERE r.session_id = s.id
              AND r.status = 'pending_payment'
              AND r.hold_expires_at IS NOT NULL
              AND r.hold_expires_at <= now()
              AND NOT public.is_open_play_reg_protected_by_hitpay_grace(r.id, r.hold_expires_at)
        )
        ORDER BY s.id
        FOR UPDATE OF s SKIP LOCKED
    LOOP
        SELECT COALESCE(ARRAY(
            SELECT r.id
            FROM public.open_play_registrations r
            WHERE r.session_id = v_sess.id
              AND r.status = 'pending_payment'
              AND r.hold_expires_at IS NOT NULL
              AND r.hold_expires_at <= now()
              AND NOT public.is_open_play_reg_protected_by_hitpay_grace(r.id, r.hold_expires_at)
            ORDER BY r.id
            FOR UPDATE
        ), ARRAY[]::UUID[]) INTO v_expired_ids;

        IF cardinality(v_expired_ids) = 0 THEN
            CONTINUE;
        END IF;

        UPDATE public.open_play_registrations r
        SET status = 'expired',
            expired_at = COALESCE(r.expired_at, now()),
            updated_at = now()
        WHERE r.id = ANY(v_expired_ids)
          AND r.status = 'pending_payment';

        GET DIAGNOSTICS v_expired_cnt = ROW_COUNT;
        v_total_expired := v_total_expired + v_expired_cnt;

        IF v_expired_cnt > 0 AND v_sess.status IN ('draft', 'published', 'in_progress', 'cancelled') THEN
            SELECT COUNT(*)::INT INTO v_remaining_held
            FROM public.open_play_registrations r
            WHERE r.session_id = v_sess.id
              AND r.status = 'pending_payment';

            UPDATE public.open_play_sessions s
            SET held_participants_count = v_remaining_held,
                updated_at = now()
            WHERE s.id = v_sess.id;
        END IF;
    END LOOP;

    RETURN v_total_expired;
END;
$$;

REVOKE ALL ON FUNCTION public.expire_stale_open_play_holds() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.expire_stale_open_play_holds() TO service_role;

-- ==============================================================================
-- 8. Atomic Paid Open Play Spot Hold & Checkout Session Binding (service_role)
-- ==============================================================================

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

    -- Release any stale unprotected pending holds on this locked session BEFORE checking capacity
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

    -- Check existing active registration for (session_id, user_id)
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

        -- Existing pending_payment hold: reuse the active hold & existing payable request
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

        -- Defensive fallback if previous pending_payment row has a terminal cancelled/failed payment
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

    -- Authoritative capacity check under session FOR UPDATE lock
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

CREATE OR REPLACE FUNCTION public.bind_open_play_checkout_session(
    p_payment_id UUID,
    p_open_play_registration_id UUID,
    p_provider_name VARCHAR(50),
    p_checkout_session_id VARCHAR(255),
    p_checkout_url TEXT,
    p_idempotency_key TEXT,
    p_metadata JSONB DEFAULT '{}'::jsonb
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_clean_key TEXT;
    v_clean_session_id TEXT;
    v_clean_provider VARCHAR(50);
    v_payment RECORD;
BEGIN
    v_clean_key := NULLIF(trim(COALESCE(p_idempotency_key, '')), '');
    IF v_clean_key IS NULL THEN
        RAISE EXCEPTION 'Idempotency key is required for Open Play checkout binding.';
    END IF;

    v_clean_provider := lower(trim(COALESCE(p_provider_name, '')));
    IF v_clean_provider != 'hitpay' THEN
        RAISE EXCEPTION 'Unsupported Open Play payment provider "%" for checkout binding.', p_provider_name;
    END IF;

    v_clean_session_id := NULLIF(trim(COALESCE(p_checkout_session_id, '')), '');
    IF v_clean_session_id IS NULL OR length(v_clean_session_id) < 8 THEN
        RAISE EXCEPTION 'Valid provider checkout_session_id is required for binding.';
    END IF;

    IF v_clean_session_id ~ '^cs_(pending|manual|sandbox|demo)_' OR v_clean_session_id ~ '\s' THEN
        RAISE EXCEPTION 'Invalid HitPay payment request ID format "%".', v_clean_session_id;
    END IF;

    IF p_checkout_url IS NOT NULL AND p_checkout_url !~* '^https://([a-z0-9-]+\.)*sandbox\.hit-pay\.com/' THEN
        RAISE EXCEPTION 'HitPay Stage 2 checkout URL must belong to sandbox.hit-pay.com.';
    END IF;

    SELECT * INTO v_payment
    FROM public.payments
    WHERE id = p_payment_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Payment record % not found for checkout binding.', p_payment_id;
    END IF;

    IF v_payment.open_play_registration_id IS DISTINCT FROM p_open_play_registration_id THEN
        RAISE EXCEPTION 'Mismatched Open Play registration: Payment % does not belong to registration %.',
            p_payment_id, p_open_play_registration_id;
    END IF;

    IF v_payment.provider_name IS DISTINCT FROM v_clean_provider THEN
        RAISE EXCEPTION 'Provider mismatch: Payment % is initialized for provider "%", cannot bind provider "%".',
            p_payment_id, v_payment.provider_name, v_clean_provider;
    END IF;

    IF v_payment.status != 'pending' THEN
        RAISE EXCEPTION 'Payment % is in status "%"; can only bind provider checkout sessions to pending payments.',
            p_payment_id, v_payment.status;
    END IF;

    IF v_payment.expires_at IS NOT NULL AND v_payment.expires_at <= now() THEN
        RAISE EXCEPTION 'Cannot bind checkout session: Open Play spot hold has already expired.';
    END IF;

    IF v_payment.checkout_session_id = v_clean_session_id THEN
        RETURN jsonb_build_object(
            'success', true,
            'payment_id', v_payment.id,
            'open_play_registration_id', p_open_play_registration_id,
            'provider_name', v_clean_provider,
            'checkout_session_id', v_clean_session_id,
            'checkout_url', COALESCE(NULLIF(trim(COALESCE(v_payment.verified_capture_evidence->>'checkout_url', '')), ''), p_checkout_url),
            'status', 'already_bound',
            'idempotent_replayed', true
        );
    END IF;

    IF v_payment.checkout_session_id IS NOT NULL THEN
        RAISE EXCEPTION 'Payment % is already bound to provider session "%". Rebinding is prohibited.',
            p_payment_id, v_payment.checkout_session_id;
    END IF;

    UPDATE public.payments
    SET checkout_session_id = v_clean_session_id,
        verified_capture_evidence = COALESCE(verified_capture_evidence, '{}'::jsonb) || jsonb_build_object(
            'checkout_url', p_checkout_url,
            'bound_at', now(),
            'binding_idempotency_key', v_clean_key,
            'binding_metadata', p_metadata
        ),
        updated_at = now()
    WHERE id = v_payment.id;

    RETURN jsonb_build_object(
        'success', true,
        'payment_id', v_payment.id,
        'open_play_registration_id', p_open_play_registration_id,
        'provider_name', v_clean_provider,
        'checkout_session_id', v_clean_session_id,
        'checkout_url', p_checkout_url,
        'status', 'bound'
    );
END;
$$;

REVOKE ALL ON FUNCTION public.bind_open_play_checkout_session(UUID, UUID, VARCHAR, VARCHAR, TEXT, TEXT, JSONB)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bind_open_play_checkout_session(UUID, UUID, VARCHAR, VARCHAR, TEXT, TEXT, JSONB)
    TO service_role;

-- ==============================================================================
-- 9. Dual-Target Reconciliation Outcome Recorder (service_role)
-- ==============================================================================

CREATE OR REPLACE FUNCTION public.record_payment_reconciliation_outcome(
    p_payment_id UUID,
    p_status VARCHAR(32),
    p_error TEXT DEFAULT NULL,
    p_extend_grace_minutes INT DEFAULT 0,
    p_open_review_case VARCHAR(48) DEFAULT NULL,
    p_case_summary TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_payment RECORD;
    v_reservation RECORD;
    v_op_reg RECORD;
    v_hold_expires_at TIMESTAMPTZ := NULL;
    v_ref_code TEXT := NULL;
    v_new_grace TIMESTAMPTZ;
    v_max_grace TIMESTAMPTZ;
    v_case_rows INT := 0;
    v_case_created BOOLEAN := false;
    v_expected_centavos BIGINT;
BEGIN
    IF p_payment_id IS NULL THEN
        RAISE EXCEPTION 'p_payment_id is required.';
    END IF;

    IF p_status NOT IN ('pending_check', 'transient_error', 'confirmed_unpaid', 'resolved', 'unresolved') THEN
        RAISE EXCEPTION 'Invalid reconciliation status "%".', p_status;
    END IF;

    SELECT * INTO v_payment
    FROM public.payments
    WHERE id = p_payment_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Payment % not found.', p_payment_id;
    END IF;

    IF v_payment.reservation_id IS NOT NULL THEN
        SELECT id, hold_expires_at, reference_code, status INTO v_reservation
        FROM public.reservations
        WHERE id = v_payment.reservation_id;
        v_hold_expires_at := v_reservation.hold_expires_at;
        v_ref_code := v_reservation.reference_code;
    ELSIF v_payment.open_play_registration_id IS NOT NULL THEN
        SELECT id, hold_expires_at, confirmation_code, status INTO v_op_reg
        FROM public.open_play_registrations
        WHERE id = v_payment.open_play_registration_id;
        v_hold_expires_at := v_op_reg.hold_expires_at;
        v_ref_code := v_op_reg.confirmation_code;
    END IF;

    IF v_payment.status IN ('captured', 'refunded', 'partially_refunded') THEN
        RETURN jsonb_build_object(
            'success', true,
            'skipped', true,
            'reason', 'payment_already_terminal',
            'payment_id', v_payment.id,
            'payment_status', v_payment.status
        );
    END IF;

    v_new_grace := v_payment.reconciliation_grace_until;
    IF COALESCE(p_extend_grace_minutes, 0) > 0 AND v_hold_expires_at IS NOT NULL THEN
        v_max_grace := v_hold_expires_at + interval '30 minutes';
        v_new_grace := LEAST(
            v_max_grace,
            GREATEST(
                COALESCE(v_payment.reconciliation_grace_until, v_hold_expires_at),
                now()
            ) + make_interval(mins => LEAST(p_extend_grace_minutes, 15))
        );
    END IF;

    UPDATE public.payments
    SET reconciliation_status = p_status,
        reconciliation_attempts = COALESCE(reconciliation_attempts, 0) + 1,
        last_reconciliation_at = now(),
        last_reconciliation_error = p_error,
        reconciliation_grace_until = CASE
            WHEN p_status = 'confirmed_unpaid' THEN now()
            ELSE v_new_grace
        END,
        reconciled_unpaid_at = CASE
            WHEN p_status = 'confirmed_unpaid' THEN COALESCE(reconciled_unpaid_at, now())
            ELSE reconciled_unpaid_at
        END,
        updated_at = now()
    WHERE id = v_payment.id;

    IF p_open_review_case IS NOT NULL THEN
        v_expected_centavos := ROUND(COALESCE(v_payment.expected_amount, 0) * 100)::BIGINT;
        INSERT INTO public.payment_review_cases (
            organization_id,
            facility_id,
            reservation_id,
            open_play_registration_id,
            payment_id,
            provider_name,
            checkout_session_id,
            provider_payment_id,
            case_type,
            status,
            expected_amount_centavos,
            currency,
            summary,
            metadata
        ) VALUES (
            v_payment.organization_id,
            v_payment.facility_id,
            v_payment.reservation_id,
            v_payment.open_play_registration_id,
            v_payment.id,
            v_payment.provider_name,
            v_payment.checkout_session_id,
            v_payment.provider_payment_id,
            p_open_review_case,
            'open',
            v_expected_centavos,
            COALESCE(v_payment.currency, 'PHP'),
            COALESCE(NULLIF(trim(COALESCE(p_case_summary, '')), ''), COALESCE(p_error, 'Unresolved HitPay reconciliation case')),
            jsonb_build_object(
                'reference_code', v_ref_code,
                'target_type', CASE WHEN v_payment.open_play_registration_id IS NOT NULL THEN 'open_play' ELSE 'reservation' END,
                'reconciliation_status', p_status,
                'attempts', COALESCE(v_payment.reconciliation_attempts, 0) + 1
            )
        )
        ON CONFLICT (payment_id, case_type) DO NOTHING;

        GET DIAGNOSTICS v_case_rows = ROW_COUNT;
        v_case_created := v_case_rows > 0;
    END IF;

    RETURN jsonb_build_object(
        'success', true,
        'payment_id', v_payment.id,
        'reconciliation_status', p_status,
        'reconciliation_attempts', COALESCE(v_payment.reconciliation_attempts, 0) + 1,
        'reconciliation_grace_until', v_new_grace,
        'review_case_created', v_case_created
    );
END;
$$;

REVOKE ALL ON FUNCTION public.record_payment_reconciliation_outcome(UUID, VARCHAR, TEXT, INT, VARCHAR, TEXT)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_payment_reconciliation_outcome(UUID, VARCHAR, TEXT, INT, VARCHAR, TEXT)
    TO service_role;

-- ==============================================================================
-- 10. Dual-Target Verified Payment & Refund Event Processors (service_role)
-- ==============================================================================

CREATE OR REPLACE FUNCTION public.process_verified_payment_event(
    p_webhook_event_id UUID,
    p_provider_name VARCHAR(50),
    p_provider_event_id VARCHAR(255),
    p_provider_payment_id VARCHAR(255),
    p_checkout_session_id VARCHAR(255),
    p_captured_amount NUMERIC(10, 2),
    p_currency VARCHAR(10),
    p_idempotency_key TEXT,
    p_metadata JSONB DEFAULT '{}'::jsonb
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_clean_key TEXT;
    v_clean_payment_id TEXT;
    v_clean_session_id TEXT;
    v_clean_currency VARCHAR(10);
    v_webhook RECORD;
    v_caller_claim_id UUID := NULL;
    v_payment RECORD;
    v_reservation RECORD;
    v_op_reg RECORD;
    v_op_sess RECORD;
    v_court_id UUID;
    v_op_session_id UUID;
    v_provider_paid_at TIMESTAMPTZ := NULL;
    v_paid_on_time BOOLEAN := false;
    v_is_hold_expired BOOLEAN := false;
    v_is_slot_conflicted BOOLEAN := false;
    v_has_other_active_reg BOOLEAN := false;
    v_confirmed_ok BOOLEAN := false;
    v_recovered_from_expired BOOLEAN := false;
    v_remaining_held INT := 0;
    v_journal_res JSONB;
    v_trusted_payment_id TEXT;
    v_trusted_session_id TEXT;
    v_trusted_amount NUMERIC(10, 2);
    v_trusted_centavos BIGINT;
    v_captured_centavos BIGINT;
    v_expected_centavos BIGINT;
    v_trusted_currency VARCHAR(10);
    v_trusted_status TEXT;
    v_trusted_ref_code TEXT;
    v_existing_idemp RECORD;
    v_hp_root JSONB;
    v_hp_req JSONB;
    v_hp_pay JSONB;
    v_hp_embedded_pay JSONB;
    v_hp_payments JSONB;
    v_hp_elem JSONB;
    v_hp_amount_text TEXT;
    v_hp_verified_amt NUMERIC(10, 2);
    v_hp_gateway_reverified BOOLEAN := false;
    v_review_case_type VARCHAR(48);
BEGIN
    IF p_webhook_event_id IS NULL THEN
        RAISE EXCEPTION 'Authoritative verified webhook_event_id is required. Unsigned or unauthenticated execution is blocked.';
    END IF;

    v_clean_key := NULLIF(trim(COALESCE(p_idempotency_key, '')), '');
    IF v_clean_key IS NULL THEN
        RAISE EXCEPTION 'Idempotency key is required for verified payment processing.';
    END IF;

    v_clean_payment_id := NULLIF(trim(COALESCE(p_provider_payment_id, '')), '');
    v_clean_session_id := NULLIF(trim(COALESCE(p_checkout_session_id, '')), '');

    IF v_clean_payment_id IS NULL THEN
        RAISE EXCEPTION 'Authoritative provider_payment_id is required.';
    END IF;

    IF v_clean_session_id IS NULL THEN
        RAISE EXCEPTION 'Authoritative checkout_session_id is required.';
    END IF;

    v_clean_currency := upper(trim(COALESCE(p_currency, 'PHP')));
    IF v_clean_currency NOT IN ('PHP', '₱') THEN
        RAISE EXCEPTION 'Unsupported payment currency: "%". Expected PHP.', p_currency;
    END IF;

    IF p_captured_amount IS NULL OR p_captured_amount <= 0.00 THEN
        RAISE EXCEPTION 'Captured payment amount must be strictly positive. Got: ₱%', p_captured_amount;
    END IF;

    v_captured_centavos := ROUND(p_captured_amount * 100)::BIGINT;
    IF v_captured_centavos <= 0 THEN
        RAISE EXCEPTION 'Captured payment amount must be strictly positive in centavos. Got: %', v_captured_centavos;
    END IF;

    SELECT * INTO v_webhook
    FROM public.provider_webhook_events
    WHERE id = p_webhook_event_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Referenced webhook event ID % does not exist in inbox.', p_webhook_event_id;
    END IF;

    IF v_webhook.signature_verification_status != 'verified' THEN
        RAISE EXCEPTION 'Security rejection: Webhook event % has unverified signature status ("%"). Only verified webhooks can be processed.',
            p_webhook_event_id, v_webhook.signature_verification_status;
    END IF;

    IF v_webhook.provider_name != p_provider_name THEN
        RAISE EXCEPTION 'Provider mismatch: Webhook belongs to provider "%", but caller specified "%".',
            v_webhook.provider_name, p_provider_name;
    END IF;

    IF v_webhook.provider_event_id != p_provider_event_id THEN
        RAISE EXCEPTION 'Provider event ID mismatch: Webhook contains "%", but caller specified "%".',
            v_webhook.provider_event_id, p_provider_event_id;
    END IF;

    IF v_webhook.event_type NOT IN (
        'payment.paid',
        'checkout_session.payment.paid',
        'payment.captured',
        'payment_request.completed',
        'charge.created'
    ) THEN
        RAISE EXCEPTION 'Unsupported webhook event type: "%". Only payment capture events are permitted.',
            v_webhook.event_type;
    END IF;

    IF v_webhook.provider_name = 'hitpay' THEN
        IF v_webhook.event_type NOT IN ('payment_request.completed', 'charge.created') THEN
            RAISE EXCEPTION 'Unsupported HitPay capture event type: "%".', v_webhook.event_type;
        END IF;

        v_hp_gateway_reverified := lower(COALESCE(p_metadata->>'gateway_reverified', '')) = 'true';

        v_hp_root := CASE
            WHEN jsonb_typeof(v_webhook.payload->'data'->'object') = 'object' THEN v_webhook.payload->'data'->'object'
            WHEN jsonb_typeof(v_webhook.payload->'data') = 'object' THEN v_webhook.payload->'data'
            ELSE v_webhook.payload
        END;

        v_hp_req := COALESCE(
            CASE WHEN jsonb_typeof(v_webhook.payload->'payment_request') = 'object' THEN v_webhook.payload->'payment_request' ELSE NULL END,
            CASE WHEN jsonb_typeof(v_hp_root->'payment_request') = 'object' THEN v_hp_root->'payment_request' ELSE NULL END
        );

        v_hp_pay := COALESCE(
            CASE WHEN jsonb_typeof(v_webhook.payload->'charge') = 'object' THEN v_webhook.payload->'charge' ELSE NULL END,
            CASE WHEN jsonb_typeof(v_webhook.payload->'payment') = 'object' THEN v_webhook.payload->'payment' ELSE NULL END,
            CASE WHEN jsonb_typeof(v_hp_root->'charge') = 'object' THEN v_hp_root->'charge' ELSE NULL END,
            CASE WHEN jsonb_typeof(v_hp_root->'payment') = 'object' THEN v_hp_root->'payment' ELSE NULL END
        );

        v_hp_payments := COALESCE(
            CASE WHEN jsonb_typeof(v_webhook.payload->'payments') = 'array' THEN v_webhook.payload->'payments' ELSE NULL END,
            CASE WHEN jsonb_typeof(v_hp_root->'payments') = 'array' THEN v_hp_root->'payments' ELSE NULL END,
            CASE WHEN jsonb_typeof(v_hp_req->'payments') = 'array' THEN v_hp_req->'payments' ELSE NULL END,
            '[]'::jsonb
        );

        v_hp_embedded_pay := NULL;
        FOR v_hp_elem IN SELECT * FROM jsonb_array_elements(v_hp_payments)
        LOOP
            IF jsonb_typeof(v_hp_elem) = 'object' THEN
                IF v_hp_embedded_pay IS NULL THEN
                    v_hp_embedded_pay := v_hp_elem;
                END IF;
                IF lower(COALESCE(v_hp_elem->>'status', '')) IN ('succeeded', 'completed', 'paid', 'captured') THEN
                    v_hp_embedded_pay := v_hp_elem;
                    EXIT;
                END IF;
            END IF;
        END LOOP;

        v_trusted_session_id := COALESCE(
            NULLIF(trim(COALESCE(v_webhook.payload->>'payment_request_id', '')), ''),
            NULLIF(trim(COALESCE(v_hp_root->>'payment_request_id', '')), ''),
            NULLIF(trim(COALESCE(v_hp_pay->>'payment_request_id', '')), ''),
            NULLIF(trim(COALESCE(v_hp_req->>'id', '')), ''),
            NULLIF(trim(COALESCE(v_hp_embedded_pay->>'payment_request_id', '')), ''),
            CASE
                WHEN lower(COALESCE(v_webhook.payload->>'target_type', '')) = 'payment_request'
                THEN NULLIF(trim(COALESCE(v_webhook.payload->>'target_id', '')), '')
                ELSE NULL
            END,
            CASE
                WHEN lower(COALESCE(v_hp_pay->>'target_type', '')) = 'payment_request'
                THEN NULLIF(trim(COALESCE(v_hp_pay->>'target_id', '')), '')
                ELSE NULL
            END,
            CASE
                WHEN v_webhook.event_type = 'payment_request.completed'
                THEN COALESCE(
                    NULLIF(trim(COALESCE(v_hp_root->>'id', '')), ''),
                    NULLIF(trim(COALESCE(v_webhook.payload->>'id', '')), '')
                )
                ELSE NULL
            END,
            NULLIF(trim(COALESCE(v_webhook.payload->>'checkout_session_id', '')), ''),
            NULLIF(trim(COALESCE(v_hp_root->>'checkout_session_id', '')), '')
        );

        v_trusted_payment_id := COALESCE(
            NULLIF(trim(COALESCE(v_webhook.payload->>'payment_id', '')), ''),
            NULLIF(trim(COALESCE(v_webhook.payload->>'charge_id', '')), ''),
            NULLIF(trim(COALESCE(v_webhook.payload->>'provider_payment_id', '')), ''),
            NULLIF(trim(COALESCE(v_hp_root->>'payment_id', '')), ''),
            NULLIF(trim(COALESCE(v_hp_root->>'charge_id', '')), ''),
            NULLIF(trim(COALESCE(v_hp_root->>'provider_payment_id', '')), ''),
            NULLIF(trim(COALESCE(v_hp_pay->>'id', '')), ''),
            NULLIF(trim(COALESCE(v_hp_pay->>'payment_id', '')), ''),
            NULLIF(trim(COALESCE(v_hp_embedded_pay->>'id', '')), ''),
            NULLIF(trim(COALESCE(v_hp_embedded_pay->>'payment_id', '')), ''),
            CASE
                WHEN COALESCE(NULLIF(trim(COALESCE(v_hp_root->>'id', '')), ''), NULLIF(trim(COALESCE(v_webhook.payload->>'id', '')), ''), '') IS DISTINCT FROM COALESCE(v_trusted_session_id, '')
                THEN COALESCE(NULLIF(trim(COALESCE(v_hp_root->>'id', '')), ''), NULLIF(trim(COALESCE(v_webhook.payload->>'id', '')), ''))
                ELSE NULL
            END
        );

        IF v_trusted_payment_id IS NULL
           AND v_hp_gateway_reverified
           AND v_trusted_session_id IS NOT NULL
           AND NULLIF(trim(COALESCE(p_metadata->>'hitpay_verified_payment_id', '')), '') = v_clean_payment_id THEN
            v_trusted_payment_id := v_clean_payment_id;
        END IF;

        IF v_trusted_payment_id IS NULL THEN
            v_trusted_payment_id := COALESCE(
                NULLIF(trim(COALESCE(v_hp_root->>'id', '')), ''),
                NULLIF(trim(COALESCE(v_webhook.payload->>'id', '')), '')
            );
        END IF;

        v_hp_amount_text := COALESCE(
            NULLIF(trim(replace(COALESCE(v_webhook.payload->>'captured_amount', ''), ',', '')), ''),
            NULLIF(trim(replace(COALESCE(v_webhook.payload->>'amount', ''), ',', '')), ''),
            NULLIF(trim(replace(COALESCE(v_hp_pay->>'captured_amount', ''), ',', '')), ''),
            NULLIF(trim(replace(COALESCE(v_hp_pay->>'amount', ''), ',', '')), ''),
            NULLIF(trim(replace(COALESCE(v_hp_root->>'captured_amount', ''), ',', '')), ''),
            NULLIF(trim(replace(COALESCE(v_hp_root->>'amount', ''), ',', '')), ''),
            NULLIF(trim(replace(COALESCE(v_hp_embedded_pay->>'amount', ''), ',', '')), ''),
            NULLIF(trim(replace(COALESCE(v_hp_req->>'amount', ''), ',', '')), '')
        );

        IF v_hp_amount_text IS NOT NULL THEN
            v_trusted_amount := ROUND(v_hp_amount_text::NUMERIC, 2);
        ELSIF v_hp_gateway_reverified
              AND NULLIF(trim(replace(COALESCE(p_metadata->>'hitpay_verified_amount', ''), ',', '')), '') IS NOT NULL THEN
            v_hp_verified_amt := ROUND(trim(replace(p_metadata->>'hitpay_verified_amount', ',', ''))::NUMERIC, 2);
            IF ROUND(v_hp_verified_amt * 100)::BIGINT = v_captured_centavos THEN
                v_trusted_amount := v_hp_verified_amt;
            END IF;
        END IF;

        v_trusted_currency := upper(COALESCE(
            NULLIF(trim(COALESCE(v_webhook.payload->>'currency', '')), ''),
            NULLIF(trim(COALESCE(v_hp_pay->>'currency', '')), ''),
            NULLIF(trim(COALESCE(v_hp_root->>'currency', '')), ''),
            NULLIF(trim(COALESCE(v_hp_embedded_pay->>'currency', '')), ''),
            NULLIF(trim(COALESCE(v_hp_req->>'currency', '')), ''),
            CASE WHEN v_hp_gateway_reverified THEN NULLIF(trim(COALESCE(v_clean_currency, '')), '') ELSE NULL END
        ));

        v_trusted_status := lower(COALESCE(
            NULLIF(trim(COALESCE(v_webhook.payload->>'status', '')), ''),
            NULLIF(trim(COALESCE(v_hp_pay->>'status', '')), ''),
            NULLIF(trim(COALESCE(v_hp_root->>'status', '')), ''),
            NULLIF(trim(COALESCE(v_hp_embedded_pay->>'status', '')), ''),
            NULLIF(trim(COALESCE(v_hp_req->>'status', '')), ''),
            CASE
                WHEN v_hp_gateway_reverified AND lower(COALESCE(p_metadata->>'hitpay_request_status', '')) = 'completed'
                THEN 'completed'
                ELSE NULL
            END
        ));

        v_trusted_ref_code := COALESCE(
            NULLIF(trim(COALESCE(p_metadata->>'reference_number', '')), ''),
            NULLIF(trim(COALESCE(v_webhook.payload->>'reference_number', '')), ''),
            NULLIF(trim(COALESCE(v_hp_root->>'reference_number', '')), ''),
            NULLIF(trim(COALESCE(v_hp_req->>'reference_number', '')), ''),
            NULLIF(trim(COALESCE(v_hp_pay->>'reference_number', '')), ''),
            NULLIF(trim(COALESCE(v_hp_embedded_pay->>'reference_number', '')), '')
        );
    ELSIF v_webhook.event_type = 'checkout_session.payment.paid' THEN
        DECLARE
            v_cs_resource JSONB;
            v_embedded_payment JSONB;
            v_embedded_pay_attrs JSONB;
        BEGIN
            v_cs_resource := COALESCE(
                v_webhook.payload->'data'->'attributes'->'data',
                v_webhook.payload->'data'->'data'
            );

            v_trusted_session_id := NULLIF(trim(COALESCE(
                v_cs_resource->>'id',
                v_webhook.payload->>'checkout_session_id',
                ''
            )), '');

            v_embedded_payment := COALESCE(
                v_cs_resource->'attributes'->'payments'->0,
                v_webhook.payload->'payments'->0
            );
            v_embedded_pay_attrs := COALESCE(
                v_embedded_payment->'attributes',
                v_embedded_payment
            );

            v_trusted_payment_id := NULLIF(trim(COALESCE(
                v_embedded_payment->>'id',
                ''
            )), '');

            IF v_embedded_pay_attrs ? 'amount' THEN
                v_trusted_amount := ((v_embedded_pay_attrs->>'amount')::NUMERIC / 100.00);
            END IF;

            v_trusted_currency := upper(NULLIF(trim(COALESCE(
                v_embedded_pay_attrs->>'currency',
                ''
            )), ''));

            v_trusted_status := lower(NULLIF(trim(COALESCE(
                v_embedded_pay_attrs->>'status',
                ''
            )), ''));
        END;
    ELSE
        v_trusted_payment_id := NULLIF(trim(COALESCE(
            v_webhook.payload->'data'->'attributes'->'data'->>'id',
            v_webhook.payload->'data'->>'id',
            v_webhook.payload->>'provider_payment_id',
            v_webhook.payload->>'payment_id',
            ''
        )), '');

        v_trusted_session_id := NULLIF(trim(COALESCE(
            v_webhook.payload->'data'->'attributes'->'data'->'attributes'->>'checkout_session_id',
            v_webhook.payload->'data'->'attributes'->'data'->'attributes'->'metadata'->>'checkout_session_id',
            v_webhook.payload->'data'->'attributes'->>'checkout_session_id',
            v_webhook.payload->'data'->'attributes'->'metadata'->>'checkout_session_id',
            v_webhook.payload->'data'->>'checkout_session_id',
            v_webhook.payload->>'checkout_session_id',
            ''
        )), '');

        IF v_webhook.payload->'data'->'attributes'->'data'->'attributes' ? 'amount' THEN
            v_trusted_amount := ((v_webhook.payload->'data'->'attributes'->'data'->'attributes'->>'amount')::NUMERIC / 100.00);
        ELSIF v_webhook.payload->'data'->'attributes' ? 'amount' THEN
            v_trusted_amount := ((v_webhook.payload->'data'->'attributes'->>'amount')::NUMERIC / 100.00);
        ELSIF v_webhook.payload ? 'captured_amount' THEN
            v_trusted_amount := (v_webhook.payload->>'captured_amount')::NUMERIC;
        ELSIF v_webhook.payload ? 'amount' THEN
            IF (v_webhook.payload->>'amount')::NUMERIC >= 10000 THEN
                v_trusted_amount := ((v_webhook.payload->>'amount')::NUMERIC / 100.00);
            ELSE
                v_trusted_amount := (v_webhook.payload->>'amount')::NUMERIC;
            END IF;
        END IF;

        v_trusted_currency := upper(NULLIF(trim(COALESCE(
            v_webhook.payload->'data'->'attributes'->'data'->'attributes'->>'currency',
            v_webhook.payload->'data'->'attributes'->>'currency',
            v_webhook.payload->>'currency',
            ''
        )), ''));

        v_trusted_status := lower(NULLIF(trim(COALESCE(
            v_webhook.payload->'data'->'attributes'->'data'->'attributes'->>'status',
            v_webhook.payload->'data'->'attributes'->>'status',
            v_webhook.payload->>'status',
            ''
        )), ''));
    END IF;

    IF v_trusted_payment_id IS NULL THEN
        RAISE EXCEPTION 'Missing trusted evidence: Webhook payload does not contain provider payment identity.';
    END IF;

    IF v_trusted_session_id IS NULL THEN
        RAISE EXCEPTION 'Missing trusted evidence: Webhook payload does not contain checkout session identity.';
    END IF;

    IF v_trusted_amount IS NULL OR v_trusted_amount <= 0.00 THEN
        RAISE EXCEPTION 'Missing trusted evidence: Webhook payload does not contain a valid positive amount.';
    END IF;

    v_trusted_centavos := ROUND(v_trusted_amount * 100)::BIGINT;

    IF v_trusted_currency IS NULL THEN
        RAISE EXCEPTION 'Missing trusted evidence: Webhook payload does not contain currency.';
    END IF;

    IF v_trusted_status IS NULL OR v_trusted_status NOT IN ('paid', 'succeeded', 'captured', 'completed') THEN
        RAISE EXCEPTION 'Invalid provider payment status: Webhook payload status "%" is not terminal paid/captured.',
            COALESCE(v_trusted_status, 'NULL');
    END IF;

    IF v_trusted_payment_id != v_clean_payment_id THEN
        RAISE EXCEPTION 'Evidence tampering detected: Caller provider_payment_id ("%") does not match verified webhook payload evidence ("%").',
            v_clean_payment_id, v_trusted_payment_id;
    END IF;

    IF v_trusted_session_id != v_clean_session_id THEN
        RAISE EXCEPTION 'Evidence tampering detected: Caller checkout_session_id ("%") does not match verified webhook payload evidence ("%").',
            v_clean_session_id, v_trusted_session_id;
    END IF;

    IF v_trusted_centavos != v_captured_centavos THEN
        RAISE EXCEPTION 'Evidence tampering detected: Caller captured_amount (₱%) does not match verified webhook payload evidence (₱%).',
            p_captured_amount, v_trusted_amount;
    END IF;

    IF v_trusted_currency != v_clean_currency THEN
        RAISE EXCEPTION 'Evidence tampering detected: Caller currency ("%") does not match verified webhook payload evidence ("%").',
            v_clean_currency, v_trusted_currency;
    END IF;

    IF NULLIF(trim(COALESCE(p_metadata->>'processing_claim_id', '')), '') IS NOT NULL THEN
        BEGIN
            v_caller_claim_id := (trim(p_metadata->>'processing_claim_id'))::UUID;
        EXCEPTION WHEN invalid_text_representation THEN
            RAISE EXCEPTION 'Invalid processing_claim_id UUID supplied in metadata.';
        END;
    END IF;

    IF v_webhook.processing_state IN ('processed', 'ignored_duplicate') THEN
        IF v_caller_claim_id IS NOT NULL THEN
            RETURN jsonb_build_object(
                'success', false,
                'status', 'stale_claim_rejected',
                'claim_lost', true,
                'already_processed', true,
                'provider_event_id', p_provider_event_id,
                'provider_payment_id', v_clean_payment_id
            );
        END IF;

        RETURN jsonb_build_object(
            'success', true,
            'status', 'already_processed',
            'idempotent_replayed', true,
            'provider_event_id', p_provider_event_id,
            'provider_payment_id', v_clean_payment_id
        );
    END IF;

    IF v_webhook.processing_claim_id IS NOT NULL OR v_caller_claim_id IS NOT NULL THEN
        IF v_caller_claim_id IS NULL
           OR v_webhook.processing_claim_id IS DISTINCT FROM v_caller_claim_id
           OR v_webhook.processing_state != 'processing' THEN
            RAISE EXCEPTION 'Stale webhook processing claim: event % is not owned by the supplied claim.',
                p_webhook_event_id;
        END IF;
    END IF;

    SELECT * INTO v_existing_idemp
    FROM public.booking_idempotency_keys
    WHERE idempotency_key = v_clean_key;

    IF FOUND THEN
        IF v_existing_idemp.request_fingerprint != md5(p_provider_name || '|' || p_provider_event_id || '|' || v_clean_payment_id || '|' || v_clean_session_id || '|' || p_captured_amount::text) THEN
            RAISE EXCEPTION 'Idempotency conflict: Key % is already bound to a different webhook event or payment identity.', v_clean_key;
        END IF;
    END IF;

    -- Acquire parent entity lock FIRST in consistent lock order:
    --   Private reservations: courts -> payments -> reservations
    --   Open Play registrations: open_play_sessions -> open_play_registrations -> payments
    SELECT r.court_id, opr.session_id
    INTO v_court_id, v_op_session_id
    FROM public.payments p
    LEFT JOIN public.reservations r ON r.id = p.reservation_id
    LEFT JOIN public.open_play_registrations opr ON opr.id = p.open_play_registration_id
    WHERE p.checkout_session_id = v_clean_session_id
      AND p.provider_name = p_provider_name;

    IF v_court_id IS NOT NULL THEN
        PERFORM 1 FROM public.courts WHERE id = v_court_id FOR UPDATE;
    ELSIF v_op_session_id IS NOT NULL THEN
        SELECT * INTO v_op_sess
        FROM public.open_play_sessions
        WHERE id = v_op_session_id
        FOR UPDATE;
    END IF;

    SELECT * INTO v_payment
    FROM public.payments
    WHERE checkout_session_id = v_clean_session_id
      AND provider_name = p_provider_name
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Payment record for provider "%" and checkout_session_id "%" not found.',
            p_provider_name, v_clean_session_id;
    END IF;

    IF v_payment.checkout_session_id LIKE 'cs_pending_%' THEN
        RAISE EXCEPTION 'Unbound payment: Payment record % was never bound to an authoritative provider checkout session.',
            v_payment.id;
    END IF;

    IF NULLIF(trim(COALESCE(p_metadata->>'provider_paid_at', '')), '') IS NOT NULL THEN
        BEGIN
            v_provider_paid_at := (p_metadata->>'provider_paid_at')::TIMESTAMPTZ;
        EXCEPTION WHEN OTHERS THEN
            v_provider_paid_at := NULL;
        END;
    END IF;

    v_expected_centavos := ROUND(v_payment.expected_amount * 100)::BIGINT;

    -- ==========================================================================
    -- BRANCH A: Private Court Reservation Payment (Preserved 009B Logic)
    -- ==========================================================================
    IF v_payment.reservation_id IS NOT NULL THEN
        SELECT * INTO v_reservation
        FROM public.reservations
        WHERE id = v_payment.reservation_id
        FOR UPDATE;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'Associated reservation % for payment % does not exist.',
                v_payment.reservation_id, v_payment.id;
        END IF;

        IF p_provider_name = 'hitpay' THEN
            IF v_trusted_ref_code IS NULL THEN
                RAISE EXCEPTION 'Missing trusted evidence: HitPay capture is missing authoritative booking reference_number.';
            END IF;
            IF v_trusted_ref_code != v_reservation.reference_code THEN
                RAISE EXCEPTION 'Evidence mismatch: HitPay reference_number ("%") does not match stored reservation reference_code ("%").',
                    v_trusted_ref_code, v_reservation.reference_code;
            END IF;
        END IF;

        IF v_payment.status = 'captured' THEN
            IF v_payment.provider_payment_id = v_clean_payment_id
               OR (v_payment.provider_name = 'hitpay' AND ROUND(COALESCE(v_payment.captured_amount, 0) * 100)::BIGINT = v_captured_centavos) THEN
                UPDATE public.provider_webhook_events
                SET processing_state = 'ignored_duplicate',
                    processed_at = COALESCE(processed_at, now()),
                    last_error = NULL,
                    failure_classification = NULL,
                    next_retry_at = NULL,
                    processing_claim_id = NULL,
                    processing_claim_expires_at = NULL,
                    updated_at = now()
                WHERE id = p_webhook_event_id
                  AND (v_caller_claim_id IS NULL OR processing_claim_id = v_caller_claim_id);

                RETURN jsonb_build_object(
                    'success', true,
                    'status', 'already_captured',
                    'idempotent_replayed', true,
                    'target_type', 'reservation',
                    'payment_id', v_payment.id,
                    'reservation_id', v_payment.reservation_id
                );
            ELSE
                RAISE EXCEPTION 'Payment % is already captured under provider payment ID "%", cannot overwrite with "%".',
                    v_payment.id, v_payment.provider_payment_id, v_clean_payment_id;
            END IF;
        END IF;

        IF v_captured_centavos != v_expected_centavos THEN
            UPDATE public.payments
            SET status = 'cancelled',
                provider_payment_id = v_clean_payment_id,
                reconciliation_status = 'resolved',
                last_reconciliation_at = now(),
                verified_capture_evidence = COALESCE(verified_capture_evidence, '{}'::jsonb) || jsonb_build_object(
                    'webhook_event_id', p_webhook_event_id,
                    'provider_event_id', p_provider_event_id,
                    'amount_mismatch', true,
                    'received_amount', p_captured_amount,
                    'received_amount_centavos', v_captured_centavos,
                    'expected_amount', v_payment.expected_amount,
                    'expected_amount_centavos', v_expected_centavos,
                    'cancelled_at', now()
                ),
                updated_at = now()
            WHERE id = v_payment.id;

            UPDATE public.reservations
            SET status = 'cancelled',
                cancellation_reason = 'Payment amount mismatch: Expected ₱' || v_payment.expected_amount || ', received ₱' || p_captured_amount,
                cancelled_at = now(),
                updated_at = now()
            WHERE id = v_reservation.id;

            v_journal_res := public.post_excess_or_late_payment_event(
                v_payment.organization_id,
                v_payment.facility_id,
                v_reservation.id,
                p_captured_amount,
                false,
                v_clean_key,
                p_metadata || jsonb_build_object(
                    'reason', 'amount_mismatch',
                    'expected_amount', v_payment.expected_amount,
                    'expected_amount_centavos', v_expected_centavos,
                    'captured_amount', p_captured_amount,
                    'captured_amount_centavos', v_captured_centavos,
                    'provider_payment_id', v_clean_payment_id
                )
            );

            INSERT INTO public.payment_review_cases (
                organization_id, facility_id, reservation_id, open_play_registration_id,
                payment_id, provider_name, checkout_session_id, provider_payment_id,
                webhook_event_id, case_type, status, amount_centavos, expected_amount_centavos,
                currency, summary, metadata
            ) VALUES (
                v_payment.organization_id, v_payment.facility_id, v_reservation.id, NULL,
                v_payment.id, v_payment.provider_name, v_clean_session_id, v_clean_payment_id,
                p_webhook_event_id, 'amount_mismatch_refund', 'open', v_captured_centavos, v_expected_centavos,
                v_clean_currency,
                'Captured amount (₱' || p_captured_amount || ') differs from expected amount (₱' || v_payment.expected_amount || ') for ' || v_reservation.reference_code,
                jsonb_build_object('journal_transaction_id', v_journal_res->>'transaction_id', 'reference_code', v_reservation.reference_code)
            )
            ON CONFLICT (payment_id, case_type) DO NOTHING;

            UPDATE public.provider_webhook_events
            SET processing_state = 'processed',
                processed_at = now(),
                last_error = NULL,
                failure_classification = NULL,
                next_retry_at = NULL,
                processing_claim_id = NULL,
                processing_claim_expires_at = NULL,
                updated_at = now()
            WHERE id = p_webhook_event_id
              AND (v_caller_claim_id IS NULL OR processing_claim_id = v_caller_claim_id);

            RETURN jsonb_build_object(
                'success', true,
                'outcome', 'amount_mismatch_liability_recorded',
                'target_type', 'reservation',
                'reservation_id', v_reservation.id,
                'reservation_status', 'cancelled',
                'payment_id', v_payment.id,
                'requires_refund', true,
                'review_case_type', 'amount_mismatch_refund',
                'journal_transaction_id', v_journal_res->>'transaction_id'
            );
        END IF;

        v_paid_on_time := (
            v_reservation.hold_expires_at IS NULL
            OR now() <= v_reservation.hold_expires_at
            OR (v_provider_paid_at IS NOT NULL AND v_provider_paid_at <= v_reservation.hold_expires_at)
        );
        v_is_hold_expired := NOT v_paid_on_time;

        IF EXISTS (
            SELECT 1
            FROM public.reservations
            WHERE court_id = v_reservation.court_id
              AND id != v_reservation.id
              AND status = 'confirmed'
              AND tstzrange(start_time, end_time, '[)') && tstzrange(v_reservation.start_time, v_reservation.end_time, '[)')
        ) OR EXISTS (
            SELECT 1
            FROM public.court_allocations
            WHERE court_id = v_reservation.court_id
              AND reservation_id IS DISTINCT FROM v_reservation.id
              AND tstzrange(start_time, end_time, '[)') && tstzrange(v_reservation.start_time, v_reservation.end_time, '[)')
        ) THEN
            v_is_slot_conflicted := true;
        END IF;

        IF v_paid_on_time
           AND NOT v_is_slot_conflicted
           AND v_reservation.status IN ('pending', 'expired') THEN
            BEGIN
                IF v_reservation.status = 'expired' THEN
                    PERFORM set_config('lockacourt.verified_ontime_recovery', 'true', true);
                    v_recovered_from_expired := true;
                END IF;

                UPDATE public.reservations
                SET status = 'confirmed',
                    cancellation_reason = CASE WHEN v_recovered_from_expired THEN NULL ELSE cancellation_reason END,
                    updated_at = now()
                WHERE id = v_reservation.id;

                IF v_recovered_from_expired THEN
                    PERFORM set_config('lockacourt.verified_ontime_recovery', 'false', true);
                END IF;

                v_confirmed_ok := true;
            EXCEPTION WHEN exclusion_violation THEN
                PERFORM set_config('lockacourt.verified_ontime_recovery', 'false', true);
                v_recovered_from_expired := false;
                v_is_slot_conflicted := true;
                v_confirmed_ok := false;
            END;
        END IF;

        IF v_confirmed_ok THEN
            UPDATE public.payments
            SET status = 'captured',
                captured_amount = p_captured_amount,
                provider_payment_id = v_clean_payment_id,
                reconciliation_status = 'resolved',
                last_reconciliation_at = now(),
                verified_capture_evidence = COALESCE(verified_capture_evidence, '{}'::jsonb) || jsonb_build_object(
                    'webhook_event_id', p_webhook_event_id,
                    'provider_event_id', p_provider_event_id,
                    'reference_number', v_reservation.reference_code,
                    'captured_amount_centavos', v_captured_centavos,
                    'recovered_from_expired', v_recovered_from_expired,
                    'provider_paid_at', v_provider_paid_at,
                    'captured_at', now()
                ),
                updated_at = now()
            WHERE id = v_payment.id;

            v_journal_res := public.post_booking_settlement_event(
                v_payment.organization_id,
                v_payment.facility_id,
                v_reservation.id,
                p_captured_amount,
                v_payment.commission_rate,
                v_clean_key,
                p_metadata || jsonb_build_object(
                    'webhook_event_id', p_webhook_event_id,
                    'provider_payment_id', v_clean_payment_id,
                    'checkout_session_id', v_clean_session_id,
                    'reference_number', v_reservation.reference_code,
                    'captured_amount_centavos', v_captured_centavos,
                    'recovered_from_expired', v_recovered_from_expired
                )
            );

            UPDATE public.provider_webhook_events
            SET processing_state = 'processed',
                processed_at = now(),
                last_error = NULL,
                failure_classification = NULL,
                next_retry_at = NULL,
                processing_claim_id = NULL,
                processing_claim_expires_at = NULL,
                updated_at = now()
            WHERE id = p_webhook_event_id
              AND (v_caller_claim_id IS NULL OR processing_claim_id = v_caller_claim_id);

            RETURN jsonb_build_object(
                'success', true,
                'outcome', 'confirmed_and_settled',
                'target_type', 'reservation',
                'reservation_id', v_reservation.id,
                'reservation_status', 'confirmed',
                'payment_id', v_payment.id,
                'payment_status', 'captured',
                'recovered_from_expired', v_recovered_from_expired,
                'journal_transaction_id', v_journal_res->>'transaction_id'
            );
        ELSE
            v_review_case_type := CASE
                WHEN v_is_slot_conflicted THEN 'slot_conflict_refund'
                ELSE 'late_payment_refund'
            END;

            UPDATE public.reservations
            SET status = CASE
                    WHEN v_reservation.status IN ('confirmed', 'cancelled', 'declined', 'completed') THEN v_reservation.status
                    ELSE 'expired'
                END,
                cancellation_reason = CASE
                    WHEN v_is_slot_conflicted THEN 'Verified payment arrived after slot was reassigned to another booking.'
                    ELSE 'Payment arrived after hold expired or slot collision occurred.'
                END,
                updated_at = now()
            WHERE id = v_reservation.id;

            UPDATE public.payments
            SET status = 'captured',
                captured_amount = p_captured_amount,
                provider_payment_id = v_clean_payment_id,
                reconciliation_status = 'resolved',
                last_reconciliation_at = now(),
                verified_capture_evidence = COALESCE(verified_capture_evidence, '{}'::jsonb) || jsonb_build_object(
                    'webhook_event_id', p_webhook_event_id,
                    'provider_event_id', p_provider_event_id,
                    'late_payment', v_is_hold_expired,
                    'slot_conflicted', v_is_slot_conflicted,
                    'is_hold_expired', v_is_hold_expired,
                    'is_slot_conflicted', v_is_slot_conflicted,
                    'captured_amount_centavos', v_captured_centavos,
                    'provider_paid_at', v_provider_paid_at,
                    'captured_at', now()
                ),
                updated_at = now()
            WHERE id = v_payment.id;

            v_journal_res := public.post_excess_or_late_payment_event(
                v_payment.organization_id,
                v_payment.facility_id,
                v_reservation.id,
                p_captured_amount,
                true,
                v_clean_key,
                p_metadata || jsonb_build_object(
                    'reason', CASE WHEN v_is_slot_conflicted THEN 'slot_conflict' ELSE 'hold_expired_or_slot_conflict' END,
                    'captured_amount', p_captured_amount,
                    'captured_amount_centavos', v_captured_centavos,
                    'provider_payment_id', v_clean_payment_id
                )
            );

            INSERT INTO public.payment_review_cases (
                organization_id, facility_id, reservation_id, open_play_registration_id,
                payment_id, provider_name, checkout_session_id, provider_payment_id,
                webhook_event_id, case_type, status, amount_centavos, expected_amount_centavos,
                currency, summary, metadata
            ) VALUES (
                v_payment.organization_id, v_payment.facility_id, v_reservation.id, NULL,
                v_payment.id, v_payment.provider_name, v_clean_session_id, v_clean_payment_id,
                p_webhook_event_id, v_review_case_type, 'open', v_captured_centavos, v_expected_centavos,
                v_clean_currency,
                CASE
                    WHEN v_is_slot_conflicted THEN 'Verified payment captured for ' || v_reservation.reference_code || ' but slot was already allocated. Refund review required.'
                    ELSE 'Late verified payment captured after hold deadline for ' || v_reservation.reference_code || '. Refund review required.'
                END,
                jsonb_build_object(
                    'journal_transaction_id', v_journal_res->>'transaction_id',
                    'reference_code', v_reservation.reference_code,
                    'is_hold_expired', v_is_hold_expired,
                    'is_slot_conflicted', v_is_slot_conflicted,
                    'provider_paid_at', v_provider_paid_at
                )
            )
            ON CONFLICT (payment_id, case_type) DO NOTHING;

            UPDATE public.provider_webhook_events
            SET processing_state = 'processed',
                processed_at = now(),
                last_error = NULL,
                failure_classification = NULL,
                next_retry_at = NULL,
                processing_claim_id = NULL,
                processing_claim_expires_at = NULL,
                updated_at = now()
            WHERE id = p_webhook_event_id
              AND (v_caller_claim_id IS NULL OR processing_claim_id = v_caller_claim_id);

            RETURN jsonb_build_object(
                'success', true,
                'outcome', 'late_payment_liability_recorded',
                'target_type', 'reservation',
                'reservation_id', v_reservation.id,
                'reservation_status', CASE
                    WHEN v_reservation.status IN ('confirmed', 'cancelled', 'declined', 'completed') THEN v_reservation.status
                    ELSE 'expired'
                END,
                'payment_id', v_payment.id,
                'requires_refund', true,
                'review_case_type', v_review_case_type,
                'is_slot_conflicted', v_is_slot_conflicted,
                'is_hold_expired', v_is_hold_expired,
                'journal_transaction_id', v_journal_res->>'transaction_id'
            );
        END IF;
    END IF;

    -- ==========================================================================
    -- BRANCH B: Open Play Registration Payment
    -- ==========================================================================
    IF v_payment.open_play_registration_id IS NULL THEN
        RAISE EXCEPTION 'Payment % has neither reservation_id nor open_play_registration_id.', v_payment.id;
    END IF;

    SELECT * INTO v_op_reg
    FROM public.open_play_registrations
    WHERE id = v_payment.open_play_registration_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Associated Open Play registration % for payment % does not exist.',
            v_payment.open_play_registration_id, v_payment.id;
    END IF;

    IF v_op_sess.id IS NULL THEN
        SELECT * INTO v_op_sess
        FROM public.open_play_sessions
        WHERE id = v_op_reg.session_id
        FOR UPDATE;
    END IF;

    IF p_provider_name = 'hitpay' THEN
        IF v_trusted_ref_code IS NULL THEN
            RAISE EXCEPTION 'Missing trusted evidence: HitPay capture is missing authoritative Open Play confirmation code.';
        END IF;
        IF v_trusted_ref_code != v_op_reg.confirmation_code THEN
            RAISE EXCEPTION 'Evidence mismatch: HitPay reference_number ("%") does not match stored Open Play confirmation_code ("%").',
                v_trusted_ref_code, v_op_reg.confirmation_code;
        END IF;
    END IF;

    -- Duplicate / out-of-order idempotency for already-captured Open Play payments
    IF v_payment.status = 'captured' THEN
        IF v_payment.provider_payment_id = v_clean_payment_id
           OR (v_payment.provider_name = 'hitpay' AND ROUND(COALESCE(v_payment.captured_amount, 0) * 100)::BIGINT = v_captured_centavos) THEN
            UPDATE public.provider_webhook_events
            SET processing_state = 'ignored_duplicate',
                processed_at = COALESCE(processed_at, now()),
                last_error = NULL,
                failure_classification = NULL,
                next_retry_at = NULL,
                processing_claim_id = NULL,
                processing_claim_expires_at = NULL,
                updated_at = now()
            WHERE id = p_webhook_event_id
              AND (v_caller_claim_id IS NULL OR processing_claim_id = v_caller_claim_id);

            RETURN jsonb_build_object(
                'success', true,
                'status', 'already_captured',
                'idempotent_replayed', true,
                'target_type', 'open_play',
                'payment_id', v_payment.id,
                'open_play_registration_id', v_op_reg.id,
                'open_play_session_id', v_op_reg.session_id
            );
        ELSE
            RAISE EXCEPTION 'Payment % is already captured under provider payment ID "%", cannot overwrite with "%".',
                v_payment.id, v_payment.provider_payment_id, v_clean_payment_id;
        END IF;
    END IF;

    -- Exact centavo mismatch check -> Account 2030 liability + 1 review case + release held spot
    IF v_captured_centavos != v_expected_centavos THEN
        UPDATE public.payments
        SET status = 'cancelled',
            provider_payment_id = v_clean_payment_id,
            reconciliation_status = 'resolved',
            last_reconciliation_at = now(),
            verified_capture_evidence = COALESCE(verified_capture_evidence, '{}'::jsonb) || jsonb_build_object(
                'webhook_event_id', p_webhook_event_id,
                'provider_event_id', p_provider_event_id,
                'amount_mismatch', true,
                'received_amount', p_captured_amount,
                'received_amount_centavos', v_captured_centavos,
                'expected_amount', v_payment.expected_amount,
                'expected_amount_centavos', v_expected_centavos,
                'cancelled_at', now()
            ),
            updated_at = now()
        WHERE id = v_payment.id;

        IF v_op_reg.status = 'pending_payment' THEN
            UPDATE public.open_play_registrations
            SET status = 'expired',
                expired_at = COALESCE(expired_at, now()),
                updated_at = now()
            WHERE id = v_op_reg.id;

            IF v_op_sess.status IN ('draft', 'published', 'in_progress', 'cancelled') THEN
                SELECT COUNT(*)::INT INTO v_remaining_held
                FROM public.open_play_registrations
                WHERE session_id = v_op_sess.id
                  AND status = 'pending_payment';

                UPDATE public.open_play_sessions
                SET held_participants_count = v_remaining_held,
                    updated_at = now()
                WHERE id = v_op_sess.id;
            END IF;
        END IF;

        v_journal_res := public.post_excess_or_late_payment_event(
            v_payment.organization_id,
            v_payment.facility_id,
            v_op_reg.id,
            p_captured_amount,
            false,
            v_clean_key,
            p_metadata || jsonb_build_object(
                'reason', 'amount_mismatch',
                'target_type', 'open_play',
                'expected_amount', v_payment.expected_amount,
                'expected_amount_centavos', v_expected_centavos,
                'captured_amount', p_captured_amount,
                'captured_amount_centavos', v_captured_centavos,
                'provider_payment_id', v_clean_payment_id
            )
        );

        INSERT INTO public.payment_review_cases (
            organization_id, facility_id, reservation_id, open_play_registration_id,
            payment_id, provider_name, checkout_session_id, provider_payment_id,
            webhook_event_id, case_type, status, amount_centavos, expected_amount_centavos,
            currency, summary, metadata
        ) VALUES (
            v_payment.organization_id, v_payment.facility_id, NULL, v_op_reg.id,
            v_payment.id, v_payment.provider_name, v_clean_session_id, v_clean_payment_id,
            p_webhook_event_id, 'amount_mismatch_refund', 'open', v_captured_centavos, v_expected_centavos,
            v_clean_currency,
            'Captured amount (₱' || p_captured_amount || ') differs from expected amount (₱' || v_payment.expected_amount || ') for Open Play ' || v_op_reg.confirmation_code,
            jsonb_build_object('journal_transaction_id', v_journal_res->>'transaction_id', 'confirmation_code', v_op_reg.confirmation_code)
        )
        ON CONFLICT (payment_id, case_type) DO NOTHING;

        UPDATE public.provider_webhook_events
        SET processing_state = 'processed',
            processed_at = now(),
            last_error = NULL,
            failure_classification = NULL,
            next_retry_at = NULL,
            processing_claim_id = NULL,
            processing_claim_expires_at = NULL,
            updated_at = now()
        WHERE id = p_webhook_event_id
          AND (v_caller_claim_id IS NULL OR processing_claim_id = v_caller_claim_id);

        RETURN jsonb_build_object(
            'success', true,
            'outcome', 'amount_mismatch_liability_recorded',
            'target_type', 'open_play',
            'open_play_registration_id', v_op_reg.id,
            'open_play_session_id', v_op_reg.session_id,
            'registration_status', 'expired',
            'payment_id', v_payment.id,
            'requires_refund', true,
            'review_case_type', 'amount_mismatch_refund',
            'journal_transaction_id', v_journal_res->>'transaction_id'
        );
    END IF;

    -- Determine on-time eligibility & remaining capacity
    v_paid_on_time := (
        v_op_reg.hold_expires_at IS NULL
        OR now() <= v_op_reg.hold_expires_at
        OR (v_provider_paid_at IS NOT NULL AND v_provider_paid_at <= v_op_reg.hold_expires_at)
    );
    v_is_hold_expired := NOT v_paid_on_time;

    SELECT EXISTS (
        SELECT 1
        FROM public.open_play_registrations other
        WHERE other.session_id = v_op_reg.session_id
          AND other.user_id = v_op_reg.user_id
          AND other.id != v_op_reg.id
          AND other.status IN ('pending_payment', 'confirmed')
    ) INTO v_has_other_active_reg;

    IF v_op_sess.status IN ('cancelled', 'completed') OR v_has_other_active_reg THEN
        v_is_slot_conflicted := true;
    ELSIF v_op_reg.status = 'pending_payment' THEN
        -- Spot is held; check confirmed_count < max_participants defensively
        v_is_slot_conflicted := (v_op_sess.confirmed_participants_count >= v_op_sess.max_participants);
    ELSIF v_op_reg.status = 'expired' THEN
        -- Spot already released; only recoverable if capacity remains free
        v_is_slot_conflicted := ((v_op_sess.confirmed_participants_count + v_op_sess.held_participants_count) >= v_op_sess.max_participants);
    ELSE
        v_is_slot_conflicted := true;
    END IF;

    -- Confirm spot ONLY if on-time, session open/active, capacity available, and no conflict
    IF v_paid_on_time
       AND NOT v_is_slot_conflicted
       AND v_op_reg.status IN ('pending_payment', 'expired') THEN
        v_recovered_from_expired := (v_op_reg.status = 'expired');

        UPDATE public.open_play_registrations
        SET status = 'confirmed',
            paid_at = COALESCE(paid_at, now()),
            joined_at = now(),
            expired_at = NULL,
            updated_at = now()
        WHERE id = v_op_reg.id;

        UPDATE public.open_play_sessions
        SET confirmed_participants_count = confirmed_participants_count + 1,
            held_participants_count = CASE
                WHEN v_recovered_from_expired THEN held_participants_count
                ELSE GREATEST(0, held_participants_count - 1)
            END,
            updated_at = now()
        WHERE id = v_op_sess.id;

        v_confirmed_ok := true;
    END IF;

    IF v_confirmed_ok THEN
        UPDATE public.payments
        SET status = 'captured',
            captured_amount = p_captured_amount,
            provider_payment_id = v_clean_payment_id,
            reconciliation_status = 'resolved',
            last_reconciliation_at = now(),
            verified_capture_evidence = COALESCE(verified_capture_evidence, '{}'::jsonb) || jsonb_build_object(
                'webhook_event_id', p_webhook_event_id,
                'provider_event_id', p_provider_event_id,
                'target_type', 'open_play',
                'reference_number', v_op_reg.confirmation_code,
                'captured_amount_centavos', v_captured_centavos,
                'recovered_from_expired', v_recovered_from_expired,
                'provider_paid_at', v_provider_paid_at,
                'captured_at', now()
            ),
            updated_at = now()
        WHERE id = v_payment.id;

        v_journal_res := public.post_open_play_settlement_event(
            v_payment.organization_id,
            v_payment.facility_id,
            v_op_reg.id,
            p_captured_amount,
            v_payment.commission_rate,
            v_clean_key,
            p_metadata || jsonb_build_object(
                'webhook_event_id', p_webhook_event_id,
                'provider_payment_id', v_clean_payment_id,
                'checkout_session_id', v_clean_session_id,
                'reference_number', v_op_reg.confirmation_code,
                'captured_amount_centavos', v_captured_centavos,
                'recovered_from_expired', v_recovered_from_expired
            )
        );

        UPDATE public.provider_webhook_events
        SET processing_state = 'processed',
            processed_at = now(),
            last_error = NULL,
            failure_classification = NULL,
            next_retry_at = NULL,
            processing_claim_id = NULL,
            processing_claim_expires_at = NULL,
            updated_at = now()
        WHERE id = p_webhook_event_id
          AND (v_caller_claim_id IS NULL OR processing_claim_id = v_caller_claim_id);

        RETURN jsonb_build_object(
            'success', true,
            'outcome', 'confirmed_and_settled',
            'target_type', 'open_play',
            'open_play_registration_id', v_op_reg.id,
            'open_play_session_id', v_op_reg.session_id,
            'registration_status', 'confirmed',
            'payment_id', v_payment.id,
            'payment_status', 'captured',
            'recovered_from_expired', v_recovered_from_expired,
            'journal_transaction_id', v_journal_res->>'transaction_id'
        );
    ELSE
        -- Late payment or full/reassigned session: NEVER exceed max_participants.
        -- Route 100% into Account 2030 Customer Refund Liability & open 1 review case.
        v_review_case_type := CASE
            WHEN v_is_slot_conflicted THEN 'slot_conflict_refund'
            ELSE 'late_payment_refund'
        END;

        IF v_op_reg.status = 'pending_payment' THEN
            UPDATE public.open_play_registrations
            SET status = 'expired',
                expired_at = COALESCE(expired_at, now()),
                updated_at = now()
            WHERE id = v_op_reg.id;

            IF v_op_sess.status IN ('draft', 'published', 'in_progress', 'cancelled') THEN
                SELECT COUNT(*)::INT INTO v_remaining_held
                FROM public.open_play_registrations
                WHERE session_id = v_op_sess.id
                  AND status = 'pending_payment';

                UPDATE public.open_play_sessions
                SET held_participants_count = v_remaining_held,
                    updated_at = now()
                WHERE id = v_op_sess.id;
            END IF;
        END IF;

        UPDATE public.payments
        SET status = 'captured',
            captured_amount = p_captured_amount,
            provider_payment_id = v_clean_payment_id,
            reconciliation_status = 'resolved',
            last_reconciliation_at = now(),
            verified_capture_evidence = COALESCE(verified_capture_evidence, '{}'::jsonb) || jsonb_build_object(
                'webhook_event_id', p_webhook_event_id,
                'provider_event_id', p_provider_event_id,
                'target_type', 'open_play',
                'late_payment', true,
                'slot_conflicted', v_is_slot_conflicted,
                'is_hold_expired', v_is_hold_expired,
                'is_slot_conflicted', v_is_slot_conflicted,
                'captured_amount_centavos', v_captured_centavos,
                'provider_paid_at', v_provider_paid_at,
                'captured_at', now()
            ),
            updated_at = now()
        WHERE id = v_payment.id;

        v_journal_res := public.post_excess_or_late_payment_event(
            v_payment.organization_id,
            v_payment.facility_id,
            v_op_reg.id,
            p_captured_amount,
            true,
            v_clean_key,
            p_metadata || jsonb_build_object(
                'target_type', 'open_play',
                'open_play_registration_id', v_op_reg.id,
                'open_play_session_id', v_op_reg.session_id,
                'reason', CASE WHEN v_is_slot_conflicted THEN 'open_play_slot_full_or_reassigned' ELSE 'open_play_hold_expired' END,
                'captured_amount', p_captured_amount,
                'captured_amount_centavos', v_captured_centavos,
                'provider_payment_id', v_clean_payment_id
            )
        );

        INSERT INTO public.payment_review_cases (
            organization_id, facility_id, reservation_id, open_play_registration_id,
            payment_id, provider_name, checkout_session_id, provider_payment_id,
            webhook_event_id, case_type, status, amount_centavos, expected_amount_centavos,
            currency, summary, metadata
        ) VALUES (
            v_payment.organization_id, v_payment.facility_id, NULL, v_op_reg.id,
            v_payment.id, v_payment.provider_name, v_clean_session_id, v_clean_payment_id,
            p_webhook_event_id, v_review_case_type, 'open', v_captured_centavos, v_expected_centavos,
            v_clean_currency,
            CASE
                WHEN v_is_slot_conflicted THEN 'Verified Open Play payment captured for ' || v_op_reg.confirmation_code || ' after the spot was reassigned or session closed. Refund review required.'
                ELSE 'Late verified Open Play payment captured after hold deadline for ' || v_op_reg.confirmation_code || '. Refund review required.'
            END,
            jsonb_build_object(
                'journal_transaction_id', v_journal_res->>'transaction_id',
                'confirmation_code', v_op_reg.confirmation_code,
                'open_play_session_id', v_op_reg.session_id,
                'is_hold_expired', v_is_hold_expired,
                'is_slot_conflicted', v_is_slot_conflicted,
                'provider_paid_at', v_provider_paid_at
            )
        )
        ON CONFLICT (payment_id, case_type) DO NOTHING;

        UPDATE public.provider_webhook_events
        SET processing_state = 'processed',
            processed_at = now(),
            last_error = NULL,
            failure_classification = NULL,
            next_retry_at = NULL,
            processing_claim_id = NULL,
            processing_claim_expires_at = NULL,
            updated_at = now()
        WHERE id = p_webhook_event_id
          AND (v_caller_claim_id IS NULL OR processing_claim_id = v_caller_claim_id);

        RETURN jsonb_build_object(
            'success', true,
            'outcome', 'late_payment_liability_recorded',
            'target_type', 'open_play',
            'open_play_registration_id', v_op_reg.id,
            'open_play_session_id', v_op_reg.session_id,
            'registration_status', CASE
                WHEN v_op_reg.status IN ('confirmed', 'cancelled', 'expired') THEN v_op_reg.status
                ELSE 'expired'
            END,
            'payment_id', v_payment.id,
            'requires_refund', true,
            'review_case_type', v_review_case_type,
            'is_slot_conflicted', v_is_slot_conflicted,
            'is_hold_expired', v_is_hold_expired,
            'journal_transaction_id', v_journal_res->>'transaction_id'
        );
    END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.process_verified_payment_event(
    UUID, VARCHAR, VARCHAR, VARCHAR, VARCHAR, NUMERIC, VARCHAR, TEXT, JSONB
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.process_verified_payment_event(
    UUID, VARCHAR, VARCHAR, VARCHAR, VARCHAR, NUMERIC, VARCHAR, TEXT, JSONB
) TO service_role;

-- Update `process_verified_refund_event` (005G signature) so both reservation and
-- Open Play payments reverse cleanly via ledger journals.
CREATE OR REPLACE FUNCTION public.process_verified_refund_event(
    p_payment_id UUID,
    p_refund_amount NUMERIC(10, 2),
    p_reason TEXT,
    p_provider_refund_id VARCHAR(255),
    p_refund_evidence JSONB,
    p_idempotency_key TEXT,
    p_is_partial BOOLEAN DEFAULT false,
    p_metadata JSONB DEFAULT '{}'::jsonb
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_clean_key TEXT;
    v_clean_refund_id TEXT;
    v_payment RECORD;
    v_new_refunded_total NUMERIC(10, 2);
    v_target_status VARCHAR(50);
    v_journal_res JSONB;
    v_evidence_status TEXT;
    v_webhook_event_id UUID;
    v_webhook RECORD;
    v_trusted_refund_id TEXT;
    v_trusted_amount NUMERIC(10, 2);
    v_val_refunded_amount NUMERIC(10, 2);
    v_val_amount_refunded NUMERIC(10, 2);
    v_has_explicit_refund_amount BOOLEAN := false;
    v_gateway_verified BOOLEAN := false;
    v_gateway_refund_amount NUMERIC(10, 2);
    v_gateway_refund_payment_id TEXT;
    v_gateway_refund_currency TEXT;
    v_op_reg RECORD;
    v_op_sess_status TEXT;
BEGIN
    v_clean_key := NULLIF(trim(COALESCE(p_idempotency_key, '')), '');
    IF v_clean_key IS NULL THEN
        RAISE EXCEPTION 'Idempotency key is required for verified refund processing.';
    END IF;

    v_clean_refund_id := NULLIF(trim(COALESCE(p_provider_refund_id, '')), '');
    IF v_clean_refund_id IS NULL OR length(v_clean_refund_id) < 5 THEN
        RAISE EXCEPTION 'Authoritative provider_refund_id is required.';
    END IF;

    IF p_refund_evidence IS NULL OR p_refund_evidence = '{}'::jsonb THEN
        RAISE EXCEPTION 'Authoritative provider refund confirmation evidence is required to execute refund reversal.';
    END IF;

    BEGIN
        v_webhook_event_id := NULLIF(trim(COALESCE(p_refund_evidence->>'webhook_event_id', '')), '')::UUID;
    EXCEPTION WHEN OTHERS THEN
        v_webhook_event_id := NULL;
    END;

    IF v_webhook_event_id IS NULL THEN
        RAISE EXCEPTION 'Authoritative verified webhook_event_id is required in refund evidence. Caller-supplied status JSON is not accepted.';
    END IF;

    SELECT * INTO v_webhook
    FROM public.provider_webhook_events
    WHERE id = v_webhook_event_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Referenced refund webhook event ID % does not exist in inbox.', v_webhook_event_id;
    END IF;

    IF v_webhook.signature_verification_status != 'verified' THEN
        RAISE EXCEPTION 'Security rejection: Refund webhook event % has unverified signature status ("%").',
            v_webhook_event_id, v_webhook.signature_verification_status;
    END IF;

    IF v_webhook.event_type NOT IN ('refund.succeeded', 'payment.refunded', 'charge.refunded', 'charge.updated') THEN
        RAISE EXCEPTION 'Unsupported refund webhook event type: "%".', v_webhook.event_type;
    END IF;

    IF v_webhook.event_type = 'charge.updated' AND v_webhook.provider_name != 'hitpay' THEN
        RAISE EXCEPTION 'Unsupported refund webhook event type: "%".', v_webhook.event_type;
    END IF;

    IF v_webhook.provider_name = 'hitpay' THEN
        v_trusted_refund_id := NULLIF(trim(COALESCE(
            v_webhook.payload->>'refund_id',
            v_webhook.payload->>'provider_refund_id',
            v_webhook.payload->'refund'->>'id',
            ''
        )), '');
    ELSE
        v_trusted_refund_id := NULLIF(trim(COALESCE(
            v_webhook.payload->'data'->>'id',
            v_webhook.payload->>'provider_refund_id',
            v_webhook.payload->>'refund_id',
            ''
        )), '');
    END IF;

    IF v_trusted_refund_id IS NULL OR v_trusted_refund_id != v_clean_refund_id THEN
        RAISE EXCEPTION 'Evidence mismatch: Webhook refund ID ("%") does not match parameter ("%").',
            COALESCE(v_trusted_refund_id, 'NULL'), v_clean_refund_id;
    END IF;

    v_evidence_status := lower(NULLIF(trim(COALESCE(
        v_webhook.payload->'data'->'attributes'->>'status',
        v_webhook.payload->>'status',
        v_webhook.payload->>'refund_status',
        ''
    )), ''));

    IF v_evidence_status IS NULL OR v_evidence_status NOT IN ('succeeded', 'completed', 'paid', 'refunded', 'partially_refunded') THEN
        RAISE EXCEPTION 'Unconfirmed refund evidence: Webhook refund status "%" is not terminal succeeded.',
            COALESCE(v_evidence_status, 'NULL');
    END IF;

    IF p_refund_amount IS NULL OR p_refund_amount <= 0.00 THEN
        RAISE EXCEPTION 'Refund amount must be strictly positive. Got: ₱%', p_refund_amount;
    END IF;

    SELECT * INTO v_payment
    FROM public.payments
    WHERE id = p_payment_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Payment record % not found for refund.', p_payment_id;
    END IF;

    IF v_webhook.provider_name != v_payment.provider_name THEN
        RAISE EXCEPTION 'Evidence mismatch: Webhook provider ("%") does not match payment provider ("%").',
            v_webhook.provider_name, v_payment.provider_name;
    END IF;

    IF NULLIF(trim(COALESCE(v_payment.provider_payment_id, '')), '') IS NULL THEN
        RAISE EXCEPTION 'Cannot refund payment %: original captured payment has no provider_payment_id.',
            p_payment_id;
    END IF;

    IF v_webhook.provider_name = 'hitpay' AND v_clean_refund_id = v_payment.provider_payment_id THEN
        RAISE EXCEPTION 'Ambiguous HitPay refund identity: refund ID "%" matches original charge ID.',
            v_clean_refund_id;
    END IF;

    DECLARE
        v_ev_payment_id TEXT;
        v_ev_session_id TEXT;
        v_ev_currency TEXT;
        v_ev_org_id TEXT;
    BEGIN
        IF v_webhook.provider_name = 'hitpay' THEN
            v_ev_payment_id := NULLIF(trim(COALESCE(
                v_webhook.payload->>'payment_id',
                v_webhook.payload->>'charge_id',
                v_webhook.payload->>'provider_payment_id',
                ''
            )), '');
            v_ev_session_id := NULLIF(trim(COALESCE(
                v_webhook.payload->>'payment_request_id',
                ''
            )), '');

            IF v_ev_payment_id IS NULL THEN
                RAISE EXCEPTION 'Missing payment linkage: HitPay refund webhook must include payment_id/charge_id matching captured payment "%".',
                    v_payment.provider_payment_id;
            END IF;

            IF v_ev_payment_id != v_payment.provider_payment_id THEN
                RAISE EXCEPTION 'Evidence mismatch: HitPay refund payment ID ("%") does not match original captured payment ("%").',
                    v_ev_payment_id, v_payment.provider_payment_id;
            END IF;

            IF v_ev_session_id IS NOT NULL AND v_payment.checkout_session_id IS NOT NULL AND v_ev_session_id != v_payment.checkout_session_id THEN
                RAISE EXCEPTION 'Evidence mismatch: HitPay payment_request_id ("%") does not match stored checkout_session_id ("%").',
                    v_ev_session_id, v_payment.checkout_session_id;
            END IF;

            IF COALESCE((p_refund_evidence->>'gateway_refund_verified')::BOOLEAN, false) THEN
                v_gateway_refund_payment_id := NULLIF(trim(COALESCE(p_refund_evidence->>'gateway_refund_payment_id', '')), '');
                IF v_gateway_refund_payment_id IS NULL OR v_gateway_refund_payment_id != v_payment.provider_payment_id THEN
                    RAISE EXCEPTION 'Evidence mismatch: Verified HitPay refund payment ID ("%") does not match original captured payment ("%").',
                        COALESCE(v_gateway_refund_payment_id, 'NULL'), v_payment.provider_payment_id;
                END IF;

                v_gateway_refund_currency := upper(NULLIF(trim(COALESCE(p_refund_evidence->>'gateway_refund_currency', '')), ''));
                IF v_gateway_refund_currency IS NULL OR v_gateway_refund_currency != 'PHP' THEN
                    RAISE EXCEPTION 'Evidence mismatch: Verified HitPay refund requires explicit PHP currency, got "%".',
                        COALESCE(v_gateway_refund_currency, 'NULL');
                END IF;
            END IF;
        ELSE
            v_ev_payment_id := NULLIF(trim(COALESCE(
                v_webhook.payload->'data'->'attributes'->>'payment_id',
                v_webhook.payload->>'payment_id',
                v_webhook.payload->>'charge_id',
                v_webhook.payload->>'provider_payment_id',
                ''
            )), '');

            IF v_ev_payment_id IS NULL OR v_ev_payment_id != v_payment.provider_payment_id THEN
                RAISE EXCEPTION 'Evidence mismatch: Missing or mismatched original payment ID ("%") for payment ("%").',
                    COALESCE(v_ev_payment_id, 'NULL'), v_payment.provider_payment_id;
            END IF;
        END IF;

        v_ev_currency := upper(NULLIF(trim(COALESCE(
            v_webhook.payload->'data'->'attributes'->>'currency',
            v_webhook.payload->>'currency',
            ''
        )), ''));
        IF v_ev_currency IS NULL OR v_ev_currency != 'PHP' OR v_ev_currency != v_payment.currency THEN
            RAISE EXCEPTION 'Evidence mismatch: Missing or non-PHP refund currency ("%") for payment currency ("%").',
                COALESCE(v_ev_currency, 'NULL'), v_payment.currency;
        END IF;

        v_ev_org_id := NULLIF(trim(COALESCE(
            v_webhook.payload->'data'->'attributes'->'metadata'->>'organization_id',
            v_webhook.payload->'metadata'->>'organization_id',
            v_webhook.payload->>'organization_id',
            ''
        )), '');
        IF v_ev_org_id IS NOT NULL AND v_ev_org_id::uuid != v_payment.organization_id THEN
            RAISE EXCEPTION 'Evidence mismatch: Webhook organization ("%") does not match payment organization ("%").',
                v_ev_org_id, v_payment.organization_id;
        END IF;
    END;

    IF v_payment.verified_capture_evidence ? ('refund_' || v_clean_refund_id) THEN
        IF COALESCE((v_payment.verified_capture_evidence->('refund_' || v_clean_refund_id)->>'amount')::NUMERIC, p_refund_amount) != p_refund_amount THEN
            RAISE EXCEPTION 'Refund amount mismatch on replay for refund ID "%": stored ₱%, requested ₱%.',
                v_clean_refund_id,
                (v_payment.verified_capture_evidence->('refund_' || v_clean_refund_id)->>'amount'),
                p_refund_amount;
        END IF;

        IF v_webhook.processing_state != 'processed' THEN
            UPDATE public.provider_webhook_events
            SET processing_state = 'ignored_duplicate',
                processed_at = COALESCE(processed_at, now()),
                last_error = NULL
            WHERE id = v_webhook_event_id;
        END IF;

        RETURN jsonb_build_object(
            'success', true,
            'payment_id', v_payment.id,
            'provider_refund_id', v_clean_refund_id,
            'refund_amount', p_refund_amount,
            'total_refunded', v_payment.refunded_amount,
            'status', v_payment.status,
            'idempotent_replayed', true
        );
    END IF;

    IF v_webhook.processing_state = 'processed' THEN
        RAISE EXCEPTION 'Security rejection: Refund webhook event % has already been processed and cannot be reused.',
            v_webhook_event_id;
    END IF;

    IF v_payment.status NOT IN ('captured', 'partially_refunded') THEN
        RAISE EXCEPTION 'Cannot refund payment %: Current status is "%". Only captured or partially refunded payments can be refunded.',
            p_payment_id, v_payment.status;
    END IF;

    IF v_webhook.provider_name = 'hitpay' THEN
        IF v_webhook.payload ? 'refunded_amount' THEN
            v_val_refunded_amount := ROUND((v_webhook.payload->>'refunded_amount')::NUMERIC, 2);
        END IF;
        IF v_webhook.payload ? 'amount_refunded' THEN
            v_val_amount_refunded := ROUND((v_webhook.payload->>'amount_refunded')::NUMERIC, 2);
        END IF;

        IF v_val_refunded_amount IS NOT NULL AND v_val_amount_refunded IS NOT NULL AND v_val_refunded_amount != v_val_amount_refunded THEN
            RAISE EXCEPTION 'Ambiguous HitPay refund payload: refunded_amount (₱%) disagrees with amount_refunded (₱%).',
                v_val_refunded_amount, v_val_amount_refunded;
        END IF;

        IF v_webhook.payload ? 'refund_amount' THEN
            v_has_explicit_refund_amount := true;
            v_trusted_amount := ROUND((v_webhook.payload->>'refund_amount')::NUMERIC, 2);
        ELSIF v_val_amount_refunded IS NOT NULL THEN
            v_trusted_amount := v_val_amount_refunded;
        ELSIF v_val_refunded_amount IS NOT NULL THEN
            v_trusted_amount := v_val_refunded_amount;
        ELSIF v_webhook.payload ? 'amount' THEN
            v_trusted_amount := ROUND((v_webhook.payload->>'amount')::NUMERIC, 2);
        END IF;

        v_gateway_verified := COALESCE((p_refund_evidence->>'gateway_refund_verified')::BOOLEAN, false);
        IF v_gateway_verified AND p_refund_evidence ? 'verified_refund_amount' THEN
            v_gateway_refund_amount := ROUND((p_refund_evidence->>'verified_refund_amount')::NUMERIC, 2);
        END IF;

        IF v_trusted_amount IS NULL THEN
            RAISE EXCEPTION 'Ambiguous HitPay refund payload: missing refund amount.';
        ELSIF v_trusted_amount = p_refund_amount THEN
            NULL;
        ELSIF NOT v_has_explicit_refund_amount
          AND v_gateway_verified
          AND v_gateway_refund_amount = p_refund_amount
          AND v_trusted_amount = ROUND(v_payment.refunded_amount + p_refund_amount, 2) THEN
            NULL;
        ELSE
            RAISE EXCEPTION 'Evidence mismatch or ambiguous HitPay refund amount: payload ₱%, cumulative expected ₱%, requested ₱%.',
                v_trusted_amount, ROUND(v_payment.refunded_amount + p_refund_amount, 2), p_refund_amount;
        END IF;
    ELSE
        IF v_webhook.payload->'data'->'attributes' ? 'amount' THEN
            v_trusted_amount := ((v_webhook.payload->'data'->'attributes'->>'amount')::NUMERIC / 100.00);
        ELSIF v_webhook.payload ? 'amount' THEN
            IF (v_webhook.payload->>'amount')::NUMERIC >= 10000 THEN
                v_trusted_amount := ((v_webhook.payload->>'amount')::NUMERIC / 100.00);
            ELSE
                v_trusted_amount := (v_webhook.payload->>'amount')::NUMERIC;
            END IF;
        END IF;

        IF v_trusted_amount IS NULL OR v_trusted_amount != p_refund_amount THEN
            RAISE EXCEPTION 'Evidence mismatch: Webhook refund amount (₱%) does not match requested refund amount (₱%).',
                v_trusted_amount, p_refund_amount;
        END IF;
    END IF;

    v_new_refunded_total := v_payment.refunded_amount + p_refund_amount;
    IF v_new_refunded_total > v_payment.captured_amount THEN
        RAISE EXCEPTION 'Refund amount violation: New total refund ₱% exceeds captured amount ₱%.',
            v_new_refunded_total, v_payment.captured_amount;
    END IF;

    IF v_new_refunded_total = v_payment.captured_amount THEN
        v_target_status := 'refunded';
    ELSE
        v_target_status := 'partially_refunded';
    END IF;

    UPDATE public.provider_webhook_events
    SET processing_state = 'processed',
        processed_at = now(),
        last_error = NULL
    WHERE id = v_webhook_event_id;

    UPDATE public.payments
    SET status = v_target_status,
        refunded_amount = v_new_refunded_total,
        verified_capture_evidence = verified_capture_evidence || jsonb_build_object(
            ('refund_' || v_clean_refund_id), jsonb_build_object(
                'provider_refund_id', v_clean_refund_id,
                'amount', p_refund_amount,
                'reason', p_reason,
                'evidence', p_refund_evidence,
                'refunded_at', now()
            )
        )
    WHERE id = v_payment.id;

    IF v_payment.reservation_id IS NOT NULL THEN
        IF v_target_status = 'refunded' THEN
            UPDATE public.reservations
            SET status = 'cancelled',
                cancelled_at = now(),
                cancellation_reason = 'Refunded: ' || COALESCE(p_reason, 'Customer refund requested'),
                updated_at = now()
            WHERE id = v_payment.reservation_id
              AND status = 'confirmed';
        END IF;

        v_journal_res := public.post_refund_reversal_event(
            v_payment.organization_id,
            v_payment.facility_id,
            v_payment.reservation_id,
            p_refund_amount,
            v_payment.commission_rate,
            v_clean_key,
            p_metadata || jsonb_build_object(
                'reason', p_reason,
                'provider_refund_id', v_clean_refund_id,
                'is_partial', (v_target_status = 'partially_refunded'),
                'payment_id', v_payment.id
            )
        );
    ELSE
        SELECT * INTO v_op_reg
        FROM public.open_play_registrations
        WHERE id = v_payment.open_play_registration_id
        FOR UPDATE;

        IF v_target_status = 'refunded' AND v_op_reg.status = 'confirmed' THEN
            SELECT status INTO v_op_sess_status
            FROM public.open_play_sessions
            WHERE id = v_op_reg.session_id
            FOR UPDATE;

            UPDATE public.open_play_registrations
            SET status = 'cancelled',
                cancelled_at = now(),
                cancellation_reason = 'Refunded: ' || COALESCE(p_reason, 'Customer refund processed'),
                updated_at = now()
            WHERE id = v_op_reg.id;

            IF v_op_sess_status IN ('published', 'in_progress', 'draft') THEN
                UPDATE public.open_play_sessions
                SET confirmed_participants_count = GREATEST(0, confirmed_participants_count - 1),
                    updated_at = now()
                WHERE id = v_op_reg.session_id;
            END IF;
        END IF;

        IF COALESCE((v_payment.verified_capture_evidence->>'late_payment')::boolean, false) THEN
            -- Late-payment liability refund reversal: DEBIT 2030 / CREDIT 1020 (zero owner balance touch)
            v_journal_res := public.post_journal_entry_internal(
                v_payment.organization_id,
                v_payment.facility_id,
                'late_payment_refund',
                v_clean_key,
                v_op_reg.id,
                format('Late Open Play liability refund for registration %s (₱%s)', v_op_reg.id, p_refund_amount),
                p_metadata || jsonb_build_object(
                    'open_play_registration_id', v_op_reg.id,
                    'provider_refund_id', v_clean_refund_id,
                    'payment_id', v_payment.id,
                    'late_payment_refund', true
                ),
                jsonb_build_array(
                    jsonb_build_object('account_code', '2030', 'entry_direction', 'DEBIT', 'amount', p_refund_amount),
                    jsonb_build_object('account_code', '1020', 'entry_direction', 'CREDIT', 'amount', p_refund_amount)
                )
            );
        ELSE
            v_journal_res := public.post_open_play_refund_reversal_event(
                v_payment.organization_id,
                v_payment.facility_id,
                v_op_reg.id,
                p_refund_amount,
                v_payment.commission_rate,
                v_clean_key,
                p_metadata || jsonb_build_object(
                    'reason', p_reason,
                    'provider_refund_id', v_clean_refund_id,
                    'is_partial', (v_target_status = 'partially_refunded'),
                    'payment_id', v_payment.id
                )
            );
        END IF;
    END IF;

    RETURN jsonb_build_object(
        'success', true,
        'payment_id', v_payment.id,
        'provider_refund_id', v_clean_refund_id,
        'refund_amount', p_refund_amount,
        'total_refunded', v_new_refunded_total,
        'status', v_target_status,
        'journal_transaction_id', v_journal_res->>'transaction_id'
    );
END;
$$;

REVOKE ALL ON FUNCTION public.process_verified_refund_event(
    UUID, NUMERIC, TEXT, VARCHAR, JSONB, TEXT, BOOLEAN, JSONB
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.process_verified_refund_event(
    UUID, NUMERIC, TEXT, VARCHAR, JSONB, TEXT, BOOLEAN, JSONB
) TO service_role;

-- ==============================================================================
-- 11. Enriched Customer Registration View RPC (`get_my_open_play_registrations`)
-- ==============================================================================

DROP FUNCTION IF EXISTS public.get_my_open_play_registrations();
CREATE FUNCTION public.get_my_open_play_registrations()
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
    court_names TEXT[],
    hold_expires_at TIMESTAMPTZ,
    paid_at TIMESTAMPTZ,
    expired_at TIMESTAMPTZ,
    payment_id UUID,
    payment_status TEXT,
    checkout_url TEXT,
    refund_review_status TEXT,
    refund_review_summary TEXT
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
        ) AS court_names,
        r.hold_expires_at,
        r.paid_at,
        r.expired_at,
        pay.id AS payment_id,
        pay.status::TEXT AS payment_status,
        NULLIF(trim(COALESCE(pay.verified_capture_evidence->>'checkout_url', '')), '') AS checkout_url,
        prc.status::TEXT AS refund_review_status,
        prc.summary AS refund_review_summary
    FROM public.open_play_registrations r
    JOIN public.open_play_sessions s ON s.id = r.session_id
    JOIN public.facilities f ON f.id = r.facility_id
    LEFT JOIN LATERAL (
        SELECT p.id, p.status, p.verified_capture_evidence
        FROM public.payments p
        WHERE p.open_play_registration_id = r.id
        ORDER BY p.created_at DESC
        LIMIT 1
    ) pay ON TRUE
    LEFT JOIN LATERAL (
        SELECT c.status, c.summary
        FROM public.payment_review_cases c
        WHERE c.open_play_registration_id = r.id
        ORDER BY c.created_at DESC
        LIMIT 1
    ) prc ON TRUE
    WHERE r.user_id = v_user_id
    ORDER BY s.start_time ASC, r.joined_at DESC;
END;
$$;

REVOKE ALL ON FUNCTION public.get_my_open_play_registrations() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_open_play_registrations() TO authenticated;

COMMIT;
