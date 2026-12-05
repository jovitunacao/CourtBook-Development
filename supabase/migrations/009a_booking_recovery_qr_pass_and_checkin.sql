-- ==============================================================================
-- Migration 009A: Booking Recovery (Email OTP), Opaque QR Digital Passes,
--                 Idempotent Confirmation Emails & Atomic Venue Check-In
-- LockaCourt
--
-- Additive, forward-only, and idempotent. Does NOT modify historical migrations,
-- existing reservations, payments, financial ledger immutability, 5% commission,
-- or Open Play tables.
-- ==============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- ------------------------------------------------------------------------------
-- 1. Additive Check-In Columns on public.reservations
-- ------------------------------------------------------------------------------
ALTER TABLE public.reservations
    ADD COLUMN IF NOT EXISTS checked_in_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS checked_in_by UUID REFERENCES auth.users(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_reservations_facility_checked_in
    ON public.reservations (facility_id, booking_date)
    WHERE checked_in_at IS NOT NULL;

-- ------------------------------------------------------------------------------
-- 2. Opaque Cryptographic QR Admission Passes (public.booking_passes)
--    Contains ZERO personal data, payment secrets, or guest lookup tokens.
--    Strictly restricted to service_role and SECURITY DEFINER RPCs.
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.booking_passes (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    reservation_id UUID NOT NULL UNIQUE REFERENCES public.reservations(id) ON DELETE CASCADE,
    organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
    facility_id UUID NOT NULL REFERENCES public.facilities(id) ON DELETE RESTRICT,
    token_hash VARCHAR(64) NOT NULL UNIQUE,
    pass_token TEXT NOT NULL UNIQUE,
    status VARCHAR(20) NOT NULL DEFAULT 'active'
        CHECK (status IN ('active', 'checked_in', 'revoked')),
    issued_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    checked_in_at TIMESTAMPTZ,
    checked_in_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    revoked_at TIMESTAMPTZ,
    revoked_reason TEXT,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT chk_booking_passes_token_format CHECK (pass_token ~ '^LCQ1_[A-Za-z0-9_-]{32,128}$'),
    CONSTRAINT chk_booking_passes_hash_format CHECK (token_hash ~ '^[0-9a-f]{64}$'),
    CONSTRAINT chk_booking_passes_checkin_consistency CHECK (
        (status != 'checked_in') OR (checked_in_at IS NOT NULL)
    ),
    CONSTRAINT chk_booking_passes_revoked_consistency CHECK (
        (status != 'revoked') OR (revoked_at IS NOT NULL)
    )
);

CREATE INDEX IF NOT EXISTS idx_booking_passes_facility_status
    ON public.booking_passes (facility_id, status);

ALTER TABLE public.booking_passes ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.booking_passes FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.booking_passes TO service_role;

-- ------------------------------------------------------------------------------
-- 3. Append-Only Check-In & Pass Audit Log (public.booking_checkin_audit_events)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.booking_checkin_audit_events (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID REFERENCES public.organizations(id) ON DELETE RESTRICT,
    facility_id UUID NOT NULL REFERENCES public.facilities(id) ON DELETE RESTRICT,
    reservation_id UUID REFERENCES public.reservations(id) ON DELETE SET NULL,
    booking_pass_id UUID REFERENCES public.booking_passes(id) ON DELETE SET NULL,
    reference_code VARCHAR(50),
    action VARCHAR(32) NOT NULL
        CHECK (action IN ('pass_issued', 'pass_revoked', 'scan_verified', 'checkin_confirmed', 'checkin_rejected')),
    lookup_method VARCHAR(20) NOT NULL DEFAULT 'system'
        CHECK (lookup_method IN ('qr', 'manual_ref', 'system')),
    outcome_code VARCHAR(64) NOT NULL,
    actor_user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_checkin_audit_facility_created
    ON public.booking_checkin_audit_events (facility_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_checkin_audit_reservation
    ON public.booking_checkin_audit_events (reservation_id, created_at DESC)
    WHERE reservation_id IS NOT NULL;

CREATE OR REPLACE FUNCTION public.fn_protect_booking_checkin_audit_immutability()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
    RAISE EXCEPTION 'booking_checkin_audit_events is append-only and cannot be modified or deleted.';
END;
$$;

DROP TRIGGER IF EXISTS trg_booking_checkin_audit_immutable ON public.booking_checkin_audit_events;
CREATE TRIGGER trg_booking_checkin_audit_immutable
    BEFORE UPDATE OR DELETE ON public.booking_checkin_audit_events
    FOR EACH ROW
    EXECUTE FUNCTION public.fn_protect_booking_checkin_audit_immutability();

ALTER TABLE public.booking_checkin_audit_events ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Facility staff can view own check-in audit events"
    ON public.booking_checkin_audit_events;
CREATE POLICY "Facility staff can view own check-in audit events"
    ON public.booking_checkin_audit_events
    FOR SELECT
    TO authenticated
    USING (public.is_facility_staff(facility_id));

REVOKE ALL ON TABLE public.booking_checkin_audit_events FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.booking_checkin_audit_events TO authenticated;
GRANT SELECT, INSERT ON TABLE public.booking_checkin_audit_events TO service_role;

-- ------------------------------------------------------------------------------
-- 4. Secure Email OTP Challenges for Forgotten Reference Recovery
--    Stores only SHA-256 hashes (salted OTP + normalized email hash).
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.booking_recovery_otps (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    email_hash VARCHAR(64) NOT NULL CHECK (email_hash ~ '^[0-9a-f]{64}$'),
    otp_salt VARCHAR(64) NOT NULL,
    otp_hash VARCHAR(64) NOT NULL CHECK (otp_hash ~ '^[0-9a-f]{64}$'),
    attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
    max_attempts INTEGER NOT NULL DEFAULT 5 CHECK (max_attempts >= 1),
    expires_at TIMESTAMPTZ NOT NULL,
    consumed_at TIMESTAMPTZ,
    requested_ip VARCHAR(64),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_booking_recovery_otps_email_created
    ON public.booking_recovery_otps (email_hash, created_at DESC);

ALTER TABLE public.booking_recovery_otps ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.booking_recovery_otps FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.booking_recovery_otps TO service_role;

-- ------------------------------------------------------------------------------
-- 5. Idempotent Transactional Confirmation Email Ledger
--    Unique constraint (reservation_id, email_type) prevents duplicate sends.
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.booking_email_deliveries (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    reservation_id UUID NOT NULL REFERENCES public.reservations(id) ON DELETE CASCADE,
    email_type VARCHAR(40) NOT NULL DEFAULT 'booking_confirmation'
        CHECK (email_type IN ('booking_confirmation')),
    recipient_hash VARCHAR(64) NOT NULL CHECK (recipient_hash ~ '^[0-9a-f]{64}$'),
    provider_name VARCHAR(40) NOT NULL DEFAULT 'resend',
    provider_message_id VARCHAR(255),
    status VARCHAR(32) NOT NULL DEFAULT 'sending'
        CHECK (status IN ('sending', 'sent', 'failed', 'skipped_unconfigured')),
    attempt_count INTEGER NOT NULL DEFAULT 1 CHECK (attempt_count >= 1),
    last_error TEXT,
    sent_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT uq_booking_email_deliveries_res_type UNIQUE (reservation_id, email_type)
);

CREATE INDEX IF NOT EXISTS idx_booking_email_deliveries_status
    ON public.booking_email_deliveries (status, updated_at DESC);

ALTER TABLE public.booking_email_deliveries ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.booking_email_deliveries FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.booking_email_deliveries TO service_role;

-- ------------------------------------------------------------------------------
-- 6. Automatic Pass Revocation Triggers on Reservation Cancel / Payment Refund
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_revoke_booking_pass_on_reservation_status()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_pass RECORD;
BEGIN
    IF NEW.status IN ('cancelled', 'declined', 'expired')
       AND OLD.status IS DISTINCT FROM NEW.status THEN
        UPDATE public.booking_passes
        SET status = 'revoked',
            revoked_at = COALESCE(revoked_at, now()),
            revoked_reason = 'reservation_' || NEW.status,
            updated_at = now()
        WHERE reservation_id = NEW.id
          AND status = 'active'
        RETURNING * INTO v_pass;

        IF FOUND THEN
            INSERT INTO public.booking_checkin_audit_events (
                organization_id,
                facility_id,
                reservation_id,
                booking_pass_id,
                reference_code,
                action,
                lookup_method,
                outcome_code,
                metadata
            ) VALUES (
                v_pass.organization_id,
                v_pass.facility_id,
                NEW.id,
                v_pass.id,
                NEW.reference_code,
                'pass_revoked',
                'system',
                'reservation_' || NEW.status,
                jsonb_build_object('previous_status', OLD.status, 'new_status', NEW.status)
            );
        END IF;
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_revoke_booking_pass_on_reservation_status ON public.reservations;
CREATE TRIGGER trg_revoke_booking_pass_on_reservation_status
    AFTER UPDATE OF status ON public.reservations
    FOR EACH ROW
    EXECUTE FUNCTION public.fn_revoke_booking_pass_on_reservation_status();

CREATE OR REPLACE FUNCTION public.fn_revoke_booking_pass_on_payment_status()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_pass RECORD;
    v_ref_code TEXT;
BEGIN
    IF NEW.status IN ('cancelled', 'refunded', 'partially_refunded', 'disputed', 'failed')
       AND OLD.status IS DISTINCT FROM NEW.status THEN
        UPDATE public.booking_passes
        SET status = 'revoked',
            revoked_at = COALESCE(revoked_at, now()),
            revoked_reason = 'payment_' || NEW.status,
            updated_at = now()
        WHERE reservation_id = NEW.reservation_id
          AND status = 'active'
        RETURNING * INTO v_pass;

        IF FOUND THEN
            SELECT reference_code INTO v_ref_code
            FROM public.reservations
            WHERE id = NEW.reservation_id;

            INSERT INTO public.booking_checkin_audit_events (
                organization_id,
                facility_id,
                reservation_id,
                booking_pass_id,
                reference_code,
                action,
                lookup_method,
                outcome_code,
                metadata
            ) VALUES (
                v_pass.organization_id,
                v_pass.facility_id,
                NEW.reservation_id,
                v_pass.id,
                v_ref_code,
                'pass_revoked',
                'system',
                'payment_' || NEW.status,
                jsonb_build_object('previous_payment_status', OLD.status, 'new_payment_status', NEW.status)
            );
        END IF;
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_revoke_booking_pass_on_payment_status ON public.payments;
CREATE TRIGGER trg_revoke_booking_pass_on_payment_status
    AFTER UPDATE OF status ON public.payments
    FOR EACH ROW
    EXECUTE FUNCTION public.fn_revoke_booking_pass_on_payment_status();

-- ------------------------------------------------------------------------------
-- 7. Helper: Authoritative Settlement Verification Predicate (Internal Only)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._is_reservation_authoritatively_confirmed(
    p_reservation_id UUID
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_res RECORD;
    v_fac RECORD;
    v_pay RECORD;
    v_wh_id TEXT;
    v_prov_evt_id TEXT;
    v_wh_ok BOOLEAN := false;
    v_tx_ok BOOLEAN := false;
BEGIN
    SELECT id, facility_id, court_id, price, status
    INTO v_res
    FROM public.reservations
    WHERE id = p_reservation_id;

    IF NOT FOUND OR v_res.status != 'confirmed' THEN
        RETURN false;
    END IF;

    SELECT id, organization_id
    INTO v_fac
    FROM public.facilities
    WHERE id = v_res.facility_id;

    IF NOT FOUND THEN
        RETURN false;
    END IF;

    SELECT *
    INTO v_pay
    FROM public.payments
    WHERE reservation_id = v_res.id
    ORDER BY created_at DESC
    LIMIT 1;

    IF NOT FOUND THEN
        RETURN false;
    END IF;

    IF v_pay.status != 'captured'
       OR v_pay.facility_id != v_res.facility_id
       OR v_pay.organization_id != v_fac.organization_id
       OR v_pay.captured_at IS NULL
       OR COALESCE(trim(v_pay.provider_payment_id), '') = ''
       OR COALESCE(trim(v_pay.checkout_session_id), '') = ''
       OR v_pay.checkout_session_id LIKE 'cs_pending_%'
       OR v_pay.captured_amount IS NULL
       OR v_pay.captured_amount <= 0
       OR abs(v_pay.captured_amount - v_pay.expected_amount) >= 0.001
       OR abs(v_pay.captured_amount - v_res.price) >= 0.001 THEN
        RETURN false;
    END IF;

    IF v_pay.verified_capture_evidence IS NULL
       OR jsonb_typeof(v_pay.verified_capture_evidence) != 'object'
       OR COALESCE(v_pay.verified_capture_evidence->>'amount_mismatch', 'false') = 'true'
       OR COALESCE(v_pay.verified_capture_evidence->>'late_payment', 'false') = 'true' THEN
        RETURN false;
    END IF;

    v_wh_id := trim(COALESCE(v_pay.verified_capture_evidence->>'webhook_event_id', ''));
    v_prov_evt_id := trim(COALESCE(v_pay.verified_capture_evidence->>'provider_event_id', ''));

    IF v_wh_id !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
       OR v_prov_evt_id = '' THEN
        RETURN false;
    END IF;

    SELECT EXISTS (
        SELECT 1
        FROM public.provider_webhook_events w
        WHERE w.id = v_wh_id::UUID
          AND w.provider_name = v_pay.provider_name
          AND w.provider_event_id = v_prov_evt_id
          AND w.signature_verification_status = 'verified'
          AND w.processing_state = 'processed'
          AND w.event_type IN (
              'payment.paid',
              'checkout_session.payment.paid',
              'payment.captured',
              'payment_request.completed',
              'charge.created'
          )
    ) INTO v_wh_ok;

    IF NOT v_wh_ok THEN
        RETURN false;
    END IF;

    SELECT EXISTS (
        SELECT 1
        FROM public.financial_transactions ft
        WHERE ft.reference_id = v_res.id
          AND ft.transaction_type = 'booking_settlement'
          AND ft.organization_id = v_fac.organization_id
          AND ft.facility_id = v_res.facility_id
          AND trim(COALESCE(ft.metadata->>'webhook_event_id', '')) = v_wh_id
          AND trim(COALESCE(ft.metadata->>'provider_payment_id', '')) = trim(v_pay.provider_payment_id)
          AND trim(COALESCE(ft.metadata->>'checkout_session_id', '')) = trim(v_pay.checkout_session_id)
    ) INTO v_tx_ok;

    RETURN v_tx_ok;
END;
$$;

REVOKE ALL ON FUNCTION public._is_reservation_authoritatively_confirmed(UUID)
    FROM PUBLIC, anon, authenticated, service_role;

-- ------------------------------------------------------------------------------
-- 8. RPC: issue_booking_pass_for_reservation (service_role only, idempotent)
--    Issues an opaque cryptographic QR credential ONLY after authoritative
--    backend payment & reservation confirmation.
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.issue_booking_pass_for_reservation(
    p_reservation_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
    v_res RECORD;
    v_fac RECORD;
    v_existing RECORD;
    v_raw_b64 TEXT;
    v_token TEXT;
    v_hash TEXT;
    v_created RECORD;
BEGIN
    IF p_reservation_id IS NULL THEN
        RETURN jsonb_build_object(
            'success', false,
            'issued', false,
            'code', 'invalid_reservation_id',
            'error', 'Reservation ID is required.'
        );
    END IF;

    SELECT id, facility_id, reference_code, status, checked_in_at, checked_in_by
    INTO v_res
    FROM public.reservations
    WHERE id = p_reservation_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object(
            'success', false,
            'issued', false,
            'code', 'not_found',
            'error', 'Reservation not found.'
        );
    END IF;

    IF NOT public._is_reservation_authoritatively_confirmed(p_reservation_id) THEN
        RETURN jsonb_build_object(
            'success', false,
            'issued', false,
            'code', 'payment_not_verified',
            'error', 'Digital QR pass can only be issued after authoritative payment and reservation confirmation.'
        );
    END IF;

    SELECT *
    INTO v_existing
    FROM public.booking_passes
    WHERE reservation_id = p_reservation_id
    FOR UPDATE;

    IF FOUND THEN
        IF v_existing.status = 'revoked' THEN
            RETURN jsonb_build_object(
                'success', false,
                'issued', false,
                'code', 'pass_revoked',
                'status', 'revoked',
                'revoked_at', v_existing.revoked_at,
                'error', 'Booking pass has been revoked.'
            );
        END IF;

        RETURN jsonb_build_object(
            'success', true,
            'issued', false,
            'idempotent_replayed', true,
            'pass_id', v_existing.id,
            'pass_token', v_existing.pass_token,
            'status', v_existing.status,
            'issued_at', v_existing.issued_at,
            'checked_in_at', v_existing.checked_in_at
        );
    END IF;

    SELECT id, organization_id
    INTO v_fac
    FROM public.facilities
    WHERE id = v_res.facility_id;

    -- 32 CSPRNG bytes encoded as URL-safe base64 without padding (43 chars)
    v_raw_b64 := encode(gen_random_bytes(32), 'base64');
    v_raw_b64 := replace(replace(replace(v_raw_b64, '+', '-'), '/', '_'), '=', '');
    v_raw_b64 := replace(v_raw_b64, E'\n', '');
    v_token := 'LCQ1_' || v_raw_b64;
    v_hash := encode(digest(convert_to(v_token, 'UTF8'), 'sha256'), 'hex');

    INSERT INTO public.booking_passes (
        reservation_id,
        organization_id,
        facility_id,
        token_hash,
        pass_token,
        status,
        checked_in_at,
        checked_in_by
    ) VALUES (
        v_res.id,
        v_fac.organization_id,
        v_fac.id,
        v_hash,
        v_token,
        CASE WHEN v_res.checked_in_at IS NOT NULL THEN 'checked_in' ELSE 'active' END,
        v_res.checked_in_at,
        v_res.checked_in_by
    )
    RETURNING * INTO v_created;

    INSERT INTO public.booking_checkin_audit_events (
        organization_id,
        facility_id,
        reservation_id,
        booking_pass_id,
        reference_code,
        action,
        lookup_method,
        outcome_code,
        metadata
    ) VALUES (
        v_fac.organization_id,
        v_fac.id,
        v_res.id,
        v_created.id,
        v_res.reference_code,
        'pass_issued',
        'system',
        'issued',
        jsonb_build_object('status', v_created.status)
    );

    RETURN jsonb_build_object(
        'success', true,
        'issued', true,
        'idempotent_replayed', false,
        'pass_id', v_created.id,
        'pass_token', v_created.pass_token,
        'status', v_created.status,
        'issued_at', v_created.issued_at,
        'checked_in_at', v_created.checked_in_at
    );
END;
$$;

REVOKE ALL ON FUNCTION public.issue_booking_pass_for_reservation(UUID)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_booking_pass_for_reservation(UUID)
    TO service_role;

-- ------------------------------------------------------------------------------
-- 9. RPC: confirm_booking_checkin (service_role only, atomic row-locked)
--    Verifies staff authorization for the target facility, enforces authoritative
--    payment/reservation validity, blocks duplicate check-ins atomically, and
--    appends an immutable audit event.
-- ------------------------------------------------------------------------------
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

    -- Verify caller is an authorized owner, admin, or staff of the target facility's org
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

        SELECT *
        INTO v_pass
        FROM public.booking_passes
        WHERE token_hash = v_token_hash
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

        SELECT *
        INTO v_res
        FROM public.reservations
        WHERE id = v_pass.reservation_id
        FOR UPDATE;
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

    -- Strict facility isolation: reject cross-facility QR / reference scans without leaking tenant data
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

    -- Load latest payment status for accurate rejection codes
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

    -- Atomic duplicate check-in prevention (rows locked FOR UPDATE above)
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

    -- Ensure a booking pass row exists for legacy confirmed bookings checked in by manual ref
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

-- Sequence grants safety check
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO service_role;
