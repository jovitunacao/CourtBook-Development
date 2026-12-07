-- ==============================================================================
-- LockaCourt (AratReserve) — Forward-Only HitPay Payment Reliability Migration
-- Migration: 009b_hitpay_payment_reliability_and_reconciliation.sql
--
-- Purpose:
--   1. Add durable bounded retry metadata on `provider_webhook_events` without
--      weakening immutable evidence triggers.
--   2. Add reconciliation tracking & bounded outage grace window on `payments`.
--   3. Create `payment_review_cases` with UNIQUE (payment_id, case_type) so
--      late payments, slot conflicts, amount mismatches, exhausted webhooks,
--      and unresolved reconciliations open at most ONE operator review/refund
--      case per payment/type.
--   4. Create read-only operator view `v_unresolved_hitpay_cases` (security_invoker).
--   5. Harden `process_verified_payment_event` with:
--        - court-first FOR UPDATE locking order
--        - exact integer centavo comparisons (ROUND(amount * 100)::BIGINT)
--        - `target_type = 'payment_request'` extraction for charge webhooks
--        - atomic on-time recovery (via transaction-local GUC) ONLY when the
--          original slot can still be allocated without displacing any booking
--        - Account 2030 liability posting + single refund/review case on late
--          payment, slot conflict, exclusion violation (23P01), or amount mismatch
--   6. Protect bound HitPay checkouts inside a bounded grace window across all
--      three expiry RPCs (`expire_stale_reservations`,
--      `expire_facility_stale_reservations`, `expire_court_stale_reservations`).
--   7. Add `record_payment_reconciliation_outcome` (`service_role` only).
--
-- Strictly forward-only & idempotent. Does not modify historical migrations.
-- ==============================================================================

-- ==============================================================================
-- 1. Durable Webhook Retry Metadata on provider_webhook_events
-- ==============================================================================

ALTER TABLE public.provider_webhook_events
    ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    ADD COLUMN IF NOT EXISTS retry_count INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS checkout_session_id VARCHAR(255),
    ADD COLUMN IF NOT EXISTS failure_classification VARCHAR(32),
    ADD COLUMN IF NOT EXISTS next_retry_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS max_retries INTEGER NOT NULL DEFAULT 5,
    ADD COLUMN IF NOT EXISTS last_attempt_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS processing_claim_id UUID,
    ADD COLUMN IF NOT EXISTS processing_claim_expires_at TIMESTAMPTZ;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'chk_webhook_events_failure_classification'
          AND conrelid = 'public.provider_webhook_events'::regclass
    ) THEN
        ALTER TABLE public.provider_webhook_events
            ADD CONSTRAINT chk_webhook_events_failure_classification
            CHECK (
                failure_classification IS NULL
                OR failure_classification IN ('transient', 'permanent', 'exhausted')
            );
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'chk_webhook_events_max_retries'
          AND conrelid = 'public.provider_webhook_events'::regclass
    ) THEN
        ALTER TABLE public.provider_webhook_events
            ADD CONSTRAINT chk_webhook_events_max_retries
            CHECK (max_retries >= 1 AND max_retries <= 20);
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_webhook_events_hitpay_due_retries
    ON public.provider_webhook_events (next_retry_at ASC)
    WHERE provider_name = 'hitpay'
      AND signature_verification_status = 'verified'
      AND processing_state = 'failed'
      AND failure_classification = 'transient'
      AND next_retry_at IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_webhook_events_hitpay_active_session
    ON public.provider_webhook_events (checkout_session_id)
    WHERE provider_name = 'hitpay'
      AND signature_verification_status = 'verified'
      AND checkout_session_id IS NOT NULL
      AND (
          processing_state IN ('pending', 'processing')
          OR (
              processing_state = 'failed'
              AND failure_classification = 'transient'
              AND next_retry_at IS NOT NULL
          )
      );

CREATE INDEX IF NOT EXISTS idx_webhook_events_hitpay_stale_claims
    ON public.provider_webhook_events (processing_claim_expires_at ASC, updated_at ASC)
    WHERE provider_name = 'hitpay'
      AND signature_verification_status = 'verified'
      AND processing_state IN ('pending', 'processing');

-- ==============================================================================
-- 2. Reconciliation & Bounded Outage Grace Window Columns on payments
-- ==============================================================================

ALTER TABLE public.payments
    ADD COLUMN IF NOT EXISTS reconciliation_status VARCHAR(32) NOT NULL DEFAULT 'none',
    ADD COLUMN IF NOT EXISTS reconciliation_attempts INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS last_reconciliation_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS last_reconciliation_error TEXT,
    ADD COLUMN IF NOT EXISTS reconciliation_grace_until TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS reconciled_unpaid_at TIMESTAMPTZ;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'chk_payments_reconciliation_status'
          AND conrelid = 'public.payments'::regclass
    ) THEN
        ALTER TABLE public.payments
            ADD CONSTRAINT chk_payments_reconciliation_status
            CHECK (
                reconciliation_status IN (
                    'none',
                    'pending_check',
                    'transient_error',
                    'confirmed_unpaid',
                    'resolved',
                    'unresolved'
                )
            );
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'chk_payments_reconciliation_attempts'
          AND conrelid = 'public.payments'::regclass
    ) THEN
        ALTER TABLE public.payments
            ADD CONSTRAINT chk_payments_reconciliation_attempts
            CHECK (reconciliation_attempts >= 0);
    END IF;
END $$;

DROP INDEX IF EXISTS public.idx_payments_hitpay_unresolved;
CREATE INDEX IF NOT EXISTS idx_payments_hitpay_unresolved
    ON public.payments (created_at ASC)
    WHERE provider_name = 'hitpay'
      AND status IN ('pending', 'processing', 'requires_action')
      AND checkout_session_id NOT LIKE 'cs_pending_%'
      AND (
          reconciliation_status IS NULL
          OR reconciliation_status IN ('none', 'pending_check', 'transient_error')
          OR (reconciliation_status = 'unresolved' AND reconciliation_attempts < 6)
      );

-- ==============================================================================
-- 3. Deduplicated Operator Refund & Review Cases (payment_review_cases)
-- ==============================================================================

CREATE TABLE IF NOT EXISTS public.payment_review_cases (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
    facility_id UUID NOT NULL REFERENCES public.facilities(id) ON DELETE RESTRICT,
    reservation_id UUID NOT NULL REFERENCES public.reservations(id) ON DELETE RESTRICT,
    payment_id UUID NOT NULL REFERENCES public.payments(id) ON DELETE RESTRICT,
    provider_name VARCHAR(50) NOT NULL,
    checkout_session_id VARCHAR(255),
    provider_payment_id VARCHAR(255),
    webhook_event_id UUID REFERENCES public.provider_webhook_events(id) ON DELETE RESTRICT,
    case_type VARCHAR(48) NOT NULL CHECK (
        case_type IN (
            'late_payment_refund',
            'slot_conflict_refund',
            'amount_mismatch_refund',
            'unresolved_reconciliation',
            'webhook_retry_exhausted'
        )
    ),
    status VARCHAR(32) NOT NULL DEFAULT 'open' CHECK (
        status IN ('open', 'in_review', 'resolved', 'dismissed')
    ),
    amount_centavos BIGINT CHECK (amount_centavos IS NULL OR amount_centavos >= 0),
    expected_amount_centavos BIGINT CHECK (expected_amount_centavos IS NULL OR expected_amount_centavos >= 0),
    currency VARCHAR(10) NOT NULL DEFAULT 'PHP',
    summary TEXT NOT NULL,
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    resolved_at TIMESTAMPTZ,
    CONSTRAINT uq_payment_review_case_per_payment_type UNIQUE (payment_id, case_type)
);

CREATE INDEX IF NOT EXISTS idx_payment_review_cases_open_org
    ON public.payment_review_cases (organization_id, status, created_at DESC);

ALTER TABLE public.payment_review_cases ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.payment_review_cases FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.payment_review_cases TO authenticated;
GRANT SELECT, INSERT, UPDATE ON public.payment_review_cases TO service_role;

DROP POLICY IF EXISTS payment_review_cases_org_owner_admin_select ON public.payment_review_cases;
CREATE POLICY payment_review_cases_org_owner_admin_select
    ON public.payment_review_cases
    FOR SELECT
    TO authenticated
    USING (
        public.is_facility_staff(facility_id, ARRAY['owner', 'admin'])
    );

-- ==============================================================================
-- 4. Read-Only Operator View for Unresolved HitPay Cases
-- ==============================================================================

CREATE OR REPLACE VIEW public.v_unresolved_hitpay_cases
WITH (security_invoker = true)
AS
SELECT
    prc.id AS case_id,
    prc.organization_id,
    prc.facility_id,
    prc.reservation_id,
    r.reference_code,
    r.status AS reservation_status,
    r.hold_expires_at,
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
    prc.updated_at
FROM public.payment_review_cases prc
JOIN public.reservations r ON r.id = prc.reservation_id
JOIN public.payments p ON p.id = prc.payment_id
WHERE prc.status IN ('open', 'in_review');

REVOKE ALL ON public.v_unresolved_hitpay_cases FROM PUBLIC, anon;
GRANT SELECT ON public.v_unresolved_hitpay_cases TO authenticated, service_role;

-- ==============================================================================
-- 5. Scoped On-Time Recovery Gate in restrict_reservation_updates()
-- ==============================================================================
-- Preserves the prohibition against re-activating expired reservations for ALL
-- direct queries and staff actions. Permits `expired -> confirmed` ONLY inside
-- `process_verified_payment_event` when an independently verified ON-TIME
-- payment recovers a slot that is still completely free (checked under court
-- FOR UPDATE lock + court_allocations GIST exclusion constraint).

CREATE OR REPLACE FUNCTION public.restrict_reservation_updates()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
    -- Unconditionally reject modifications to immutable record identifiers and origin metadata
    IF NEW.id != OLD.id OR
       NEW.facility_id != OLD.facility_id OR
       NEW.reference_code != OLD.reference_code OR
       NEW.customer_name != OLD.customer_name OR
       NEW.customer_phone IS DISTINCT FROM OLD.customer_phone OR
       NEW.customer_email IS DISTINCT FROM OLD.customer_email OR
       NEW.currency != OLD.currency OR
       NEW.created_at != OLD.created_at OR
       NEW.is_demo != OLD.is_demo THEN
        RAISE EXCEPTION 'Modification of reservation identifiers, facility, customer ownership, or creation metadata is strictly prohibited.';
    END IF;

    -- Validated status transitions
    IF OLD.status = 'cancelled' AND NEW.status != 'cancelled' THEN
        RAISE EXCEPTION 'Cannot re-activate a cancelled reservation.';
    END IF;

    IF OLD.status = 'declined' AND NEW.status != 'declined' THEN
        RAISE EXCEPTION 'Cannot re-activate a declined reservation.';
    END IF;

    IF OLD.status = 'expired' AND NEW.status != 'expired' THEN
        IF NOT (
            NEW.status = 'confirmed'
            AND COALESCE(current_setting('lockacourt.verified_ontime_recovery', true), '') = 'true'
        ) THEN
            RAISE EXCEPTION 'Cannot re-activate an expired reservation.';
        END IF;
    END IF;

    IF OLD.status = 'completed' AND NEW.status != 'completed' THEN
        RAISE EXCEPTION 'Cannot alter the status of a completed reservation.';
    END IF;

    IF NEW.status NOT IN ('confirmed', 'cancelled', 'completed', 'no_show', 'pending', 'declined', 'expired') THEN
        RAISE EXCEPTION 'Invalid reservation status value: %', NEW.status;
    END IF;

    -- Auto-populate cancellation metadata when transitioning to cancelled
    IF NEW.status = 'cancelled' AND OLD.status != 'cancelled' THEN
        IF NEW.cancelled_at IS NULL THEN
            NEW.cancelled_at := now();
        END IF;
        IF NEW.cancelled_by IS NULL THEN
            NEW.cancelled_by := auth.uid();
        END IF;
    END IF;

    RETURN NEW;
END;
$$;

-- ==============================================================================
-- 6. Bounded HitPay Grace Guard & Concurrency-Safe Expiry RPCs
-- ==============================================================================

CREATE OR REPLACE FUNCTION public.is_reservation_protected_by_hitpay_grace(
    p_reservation_id UUID,
    p_hold_expires_at TIMESTAMPTZ
)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    SELECT (p_hold_expires_at + interval '30 minutes') > now()
       AND EXISTS (
        SELECT 1
        FROM public.payments p
        WHERE p.reservation_id = p_reservation_id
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

REVOKE ALL ON FUNCTION public.is_reservation_protected_by_hitpay_grace(UUID, TIMESTAMPTZ)
    FROM PUBLIC, anon, authenticated, service_role;

-- 6a. Scheduled / global expiry (service_role only)
CREATE OR REPLACE FUNCTION public.expire_stale_reservations()
RETURNS INT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_expired_ids UUID[];
    v_count INT := 0;
BEGIN
    SELECT COALESCE(ARRAY(
        SELECT r.id
        FROM public.reservations r
        WHERE r.status = 'pending'
          AND r.hold_expires_at IS NOT NULL
          AND r.hold_expires_at <= now()
          AND NOT public.is_reservation_protected_by_hitpay_grace(r.id, r.hold_expires_at)
        ORDER BY r.id
        FOR UPDATE SKIP LOCKED
    ), ARRAY[]::UUID[]) INTO v_expired_ids;

    IF cardinality(v_expired_ids) = 0 THEN
        RETURN 0;
    END IF;

    UPDATE public.reservations r
    SET status = 'expired',
        updated_at = now()
    WHERE r.id = ANY(v_expired_ids)
      AND r.status = 'pending'
      AND r.hold_expires_at IS NOT NULL
      AND r.hold_expires_at <= now()
      AND NOT public.is_reservation_protected_by_hitpay_grace(r.id, r.hold_expires_at);

    GET DIAGNOSTICS v_count = ROW_COUNT;
    RETURN v_count;
END;
$$;

REVOKE ALL ON FUNCTION public.expire_stale_reservations() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.expire_stale_reservations() TO service_role;

-- 6b. Facility-scoped expiry (authenticated facility staff & service_role)
CREATE OR REPLACE FUNCTION public.expire_facility_stale_reservations(
    p_facility_id UUID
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
    IF p_facility_id IS NULL THEN
        RAISE EXCEPTION 'Facility ID is required and cannot be NULL.';
    END IF;

    IF auth.uid() IS NULL THEN
        RAISE EXCEPTION 'Authentication required.';
    END IF;

    IF NOT public.is_facility_staff(p_facility_id, ARRAY['owner', 'admin', 'staff']) THEN
        RAISE EXCEPTION 'Access denied: You do not have permissions to manage reservations for this facility.';
    END IF;

    SELECT COALESCE(ARRAY(
        SELECT r.id
        FROM public.reservations r
        WHERE r.facility_id = p_facility_id
          AND r.status = 'pending'
          AND r.hold_expires_at IS NOT NULL
          AND r.hold_expires_at <= now()
          AND NOT public.is_reservation_protected_by_hitpay_grace(r.id, r.hold_expires_at)
        ORDER BY r.id
        FOR UPDATE SKIP LOCKED
    ), ARRAY[]::UUID[]) INTO v_expired_ids;

    IF cardinality(v_expired_ids) = 0 THEN
        RETURN 0;
    END IF;

    UPDATE public.reservations r
    SET status = 'expired',
        updated_at = now()
    WHERE r.id = ANY(v_expired_ids)
      AND r.status = 'pending'
      AND r.hold_expires_at IS NOT NULL
      AND r.hold_expires_at <= now()
      AND NOT public.is_reservation_protected_by_hitpay_grace(r.id, r.hold_expires_at);

    GET DIAGNOSTICS v_count = ROW_COUNT;
    RETURN v_count;
END;
$$;

REVOKE ALL ON FUNCTION public.expire_facility_stale_reservations(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.expire_facility_stale_reservations(UUID) TO authenticated, service_role;

-- 6c. Court-scoped internal expiry (revoked from all; callers hold court FOR UPDATE locks)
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
        SELECT r.id
        FROM public.reservations r
        WHERE r.court_id = ANY(p_court_ids)
          AND r.status = 'pending'
          AND r.hold_expires_at IS NOT NULL
          AND r.hold_expires_at <= now()
          AND NOT public.is_reservation_protected_by_hitpay_grace(r.id, r.hold_expires_at)
        ORDER BY r.id
        FOR UPDATE
    ), ARRAY[]::UUID[]) INTO v_expired_ids;

    IF cardinality(v_expired_ids) = 0 THEN
        RETURN 0;
    END IF;

    UPDATE public.reservations r
    SET status = 'expired',
        updated_at = now()
    WHERE r.id = ANY(v_expired_ids)
      AND r.status = 'pending'
      AND r.hold_expires_at IS NOT NULL
      AND r.hold_expires_at <= now()
      AND NOT public.is_reservation_protected_by_hitpay_grace(r.id, r.hold_expires_at);

    GET DIAGNOSTICS v_count = ROW_COUNT;
    RETURN v_count;
END;
$$;

REVOKE ALL ON FUNCTION public.expire_court_stale_reservations(UUID[])
    FROM PUBLIC, anon, authenticated, service_role;

-- ==============================================================================
-- 7. Atomic Reconciliation Outcome Recorder (service_role only)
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

    SELECT id, hold_expires_at, reference_code, status INTO v_reservation
    FROM public.reservations
    WHERE id = v_payment.reservation_id;

    -- Do not downgrade an already captured/refunded payment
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
    IF COALESCE(p_extend_grace_minutes, 0) > 0 AND v_reservation.hold_expires_at IS NOT NULL THEN
        v_max_grace := v_reservation.hold_expires_at + interval '30 minutes';
        v_new_grace := LEAST(
            v_max_grace,
            GREATEST(
                COALESCE(v_payment.reconciliation_grace_until, v_reservation.hold_expires_at),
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
                'reference_code', v_reservation.reference_code,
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
-- 8. Hardened process_verified_payment_event (Exact 9-Arg Signature Preserved)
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
    v_court_id UUID;
    v_provider_paid_at TIMESTAMPTZ := NULL;
    v_paid_on_time BOOLEAN := false;
    v_is_hold_expired BOOLEAN := false;
    v_is_slot_conflicted BOOLEAN := false;
    v_confirmed_ok BOOLEAN := false;
    v_recovered_from_expired BOOLEAN := false;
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

    -- Fencing check: if the inbox row holds a claim ID or the caller supplied one,
    -- require an exact match and active 'processing' state so an expired worker
    -- cannot overwrite a replacement worker's claim or result.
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

    -- Acquire court lock FIRST (consistent lock ordering with booking & Open Play RPCs)
    SELECT r.court_id INTO v_court_id
    FROM public.payments p
    JOIN public.reservations r ON r.id = p.reservation_id
    WHERE p.checkout_session_id = v_clean_session_id
      AND p.provider_name = p_provider_name;

    IF v_court_id IS NOT NULL THEN
        PERFORM 1 FROM public.courts WHERE id = v_court_id FOR UPDATE;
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

    v_expected_centavos := ROUND(v_payment.expected_amount * 100)::BIGINT;

    -- Idempotent handling for duplicate/out-of-order events on an already-captured payment
    IF v_payment.status = 'captured' THEN
        IF v_payment.provider_payment_id = v_clean_payment_id THEN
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
                'payment_id', v_payment.id,
                'reservation_id', v_payment.reservation_id
            );
        ELSIF v_payment.provider_name = 'hitpay'
              AND ROUND(COALESCE(v_payment.captured_amount, 0) * 100)::BIGINT = v_captured_centavos THEN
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
                'payment_id', v_payment.id,
                'reservation_id', v_payment.reservation_id
            );
        ELSE
            RAISE EXCEPTION 'Payment % is already captured under provider payment ID "%", cannot overwrite with "%".',
                v_payment.id, v_payment.provider_payment_id, v_clean_payment_id;
        END IF;
    END IF;

    -- Exact integer centavo check against stored expected_amount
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
            organization_id,
            facility_id,
            reservation_id,
            payment_id,
            provider_name,
            checkout_session_id,
            provider_payment_id,
            webhook_event_id,
            case_type,
            status,
            amount_centavos,
            expected_amount_centavos,
            currency,
            summary,
            metadata
        ) VALUES (
            v_payment.organization_id,
            v_payment.facility_id,
            v_reservation.id,
            v_payment.id,
            v_payment.provider_name,
            v_clean_session_id,
            v_clean_payment_id,
            p_webhook_event_id,
            'amount_mismatch_refund',
            'open',
            v_captured_centavos,
            v_expected_centavos,
            v_clean_currency,
            'Captured amount (₱' || p_captured_amount || ') differs from expected amount (₱' || v_payment.expected_amount || ') for ' || v_reservation.reference_code,
            jsonb_build_object(
                'journal_transaction_id', v_journal_res->>'transaction_id',
                'reference_code', v_reservation.reference_code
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
            'outcome', 'amount_mismatch_liability_recorded',
            'reservation_id', v_reservation.id,
            'reservation_status', 'cancelled',
            'payment_id', v_payment.id,
            'requires_refund', true,
            'review_case_type', 'amount_mismatch_refund',
            'journal_transaction_id', v_journal_res->>'transaction_id'
        );
    END IF;

    -- Parse optional verified provider_paid_at timestamp safely
    IF NULLIF(trim(COALESCE(p_metadata->>'provider_paid_at', '')), '') IS NOT NULL THEN
        BEGIN
            v_provider_paid_at := (p_metadata->>'provider_paid_at')::TIMESTAMPTZ;
        EXCEPTION WHEN OTHERS THEN
            v_provider_paid_at := NULL;
        END;
    END IF;

    -- Payment is on-time if captured before hold_expires_at (either right now or per
    -- authenticated HitPay API provider_paid_at timestamp when webhook/reconciliation lagged)
    v_paid_on_time := (
        v_reservation.hold_expires_at IS NULL
        OR now() <= v_reservation.hold_expires_at
        OR (v_provider_paid_at IS NOT NULL AND v_provider_paid_at <= v_reservation.hold_expires_at)
    );
    v_is_hold_expired := NOT v_paid_on_time;

    -- Re-check slot availability under court FOR UPDATE lock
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

    -- On-time payment & free slot: atomically confirm (including safe recovery from
    -- premature expiry if original slot is still completely unallocated)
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
            'reservation_id', v_reservation.id,
            'reservation_status', 'confirmed',
            'payment_id', v_payment.id,
            'payment_status', 'captured',
            'recovered_from_expired', v_recovered_from_expired,
            'journal_transaction_id', v_journal_res->>'transaction_id'
        );
    ELSE
        -- Late payment, slot conflict, or already-cancelled reservation:
        -- NEVER displace another booking. Record verified funds in Account 2030
        -- Customer Refund Liability and open exactly ONE refund review case.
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
            organization_id,
            facility_id,
            reservation_id,
            payment_id,
            provider_name,
            checkout_session_id,
            provider_payment_id,
            webhook_event_id,
            case_type,
            status,
            amount_centavos,
            expected_amount_centavos,
            currency,
            summary,
            metadata
        ) VALUES (
            v_payment.organization_id,
            v_payment.facility_id,
            v_reservation.id,
            v_payment.id,
            v_payment.provider_name,
            v_clean_session_id,
            v_clean_payment_id,
            p_webhook_event_id,
            v_review_case_type,
            'open',
            v_captured_centavos,
            v_expected_centavos,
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
END;
$$;

REVOKE ALL ON FUNCTION public.process_verified_payment_event(
    UUID, VARCHAR, VARCHAR, VARCHAR, VARCHAR, NUMERIC, VARCHAR, TEXT, JSONB
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.process_verified_payment_event(
    UUID, VARCHAR, VARCHAR, VARCHAR, VARCHAR, NUMERIC, VARCHAR, TEXT, JSONB
) TO service_role;
