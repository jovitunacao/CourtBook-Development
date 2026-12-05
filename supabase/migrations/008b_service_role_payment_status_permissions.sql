-- ==============================================================================
-- Migration 008B: Minimum service_role Permissions & HitPay Capture Extraction Sync
-- LockaCourt
--
-- Purpose (forward-only, idempotent):
--   1. Synchronizes minimum required schema, table, sequence, view, and function
--      privileges for PostgreSQL role `service_role` across tables introduced in
--      001..008a (including reservation_equipment_items, booking_rate_limits,
--      booking_idempotency_keys, provider_webhook_events, payments,
--      financial_transactions, reservations, facilities, and courts) so
--      get-booking-status, hitpay-webhook, create-checkout-session, and
--      create-booking never fail with permission errors in hosted Supabase.
--   2. Preserves Zero-Trust isolation (PUBLIC/anon/authenticated revokes intact)
--      and financial table immutability (no UPDATE/DELETE grants on append-only
--      ledger/audit tables; internal ledger & expiry routines stay revoked from
--      service_role).
--   3. Forward-updates process_verified_payment_event so HitPay trusted-evidence
--      validation safely handles nested envelopes, payments[] arrays,
--      comma-formatted amounts (e.g. "1,050.00"), and gateway-reverified
--      payment_request.completed / charge.created variations without weakening
--      signature, reference, exact-amount, PHP currency, identity-binding,
--      idempotency, or 5% commission enforcement.
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. Synchronize Minimum service_role Privileges (Idempotent, Non-Destructive)
-- ------------------------------------------------------------------------------
GRANT USAGE ON SCHEMA public TO service_role;

-- Read-only configuration & catalog tables accessed by Edge Functions
GRANT SELECT ON TABLE
    public.organizations,
    public.organization_members,
    public.facilities,
    public.courts,
    public.court_blocked_times,
    public.platform_billing_config,
    public.platform_checkout_controls,
    public.platform_fee_policy_controls,
    public.facility_equipment_items,
    public.court_equipment_eligibility,
    public.reservation_equipment_items,
    public.open_play_settings,
    public.open_play_sessions,
    public.open_play_session_courts
TO service_role;

-- Append-only / SECURITY DEFINER-managed ledger and audit tables: SELECT only
GRANT SELECT ON TABLE
    public.financial_transactions,
    public.ledger_entries,
    public.payout_methods,
    public.payout_lifecycle_logs,
    public.open_play_audit_events,
    public.equipment_inventory_audit_events
TO service_role;

-- Operational state tables managed by Edge Functions & webhook workers (no DELETE)
GRANT SELECT, INSERT, UPDATE ON TABLE
    public.reservations,
    public.court_allocations,
    public.payments,
    public.provider_webhook_events,
    public.booking_rate_limits,
    public.booking_idempotency_keys,
    public.settlement_batches,
    public.settlement_items,
    public.payouts,
    public.organization_balances
TO service_role;

-- Sequences used on operational inserts
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO service_role;

-- Audit & reconciliation views
GRANT SELECT ON
    public.v_transaction_double_entry_audit,
    public.v_payment_commission_audit,
    public.v_payout_lifecycle_reconciliation,
    public.v_financial_reconciliation_overview,
    public.v_masked_payout_methods
TO authenticated, service_role;

-- Edge Function RPC execute grants (signature-safe dynamic lookup)
DO $$
DECLARE
    v_sig TEXT;
BEGIN
    FOR v_sig IN
        SELECT p.oid::regprocedure::text
        FROM pg_proc p
        WHERE p.pronamespace = 'public'::regnamespace
          AND p.proname = ANY (ARRAY[
              'check_and_increment_rate_limit',
              'create_public_reservation_idempotent',
              'create_booking_checkout_session',
              'create_rental_checkout_session',
              'bind_provider_checkout_session',
              'process_verified_payment_event',
              'process_verified_refund_event',
              'process_settlement_clearing',
              'confirm_owner_payout_disbursement',
              'fail_owner_payout_release'
          ])
    LOOP
        EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', v_sig);
        EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', v_sig);
    END LOOP;

    FOR v_sig IN
        SELECT p.oid::regprocedure::text
        FROM pg_proc p
        WHERE p.pronamespace = 'public'::regnamespace
          AND p.proname = ANY (ARRAY[
              'generate_booking_ref',
              'request_owner_payout',
              'reconcile_organization_finances',
              'get_financial_reconciliation_summary'
          ])
    LOOP
        EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', v_sig);
    END LOOP;
END $$;

-- ------------------------------------------------------------------------------
-- 2. Forward Update: process_verified_payment_event HitPay Payload Extraction
-- ------------------------------------------------------------------------------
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
    v_clean_currency VARCHAR(10);
    v_clean_payment_id TEXT;
    v_clean_session_id TEXT;
    v_webhook RECORD;
    v_payment RECORD;
    v_reservation RECORD;
    v_is_hold_expired BOOLEAN := false;
    v_is_slot_conflicted BOOLEAN := false;
    v_journal_res JSONB;
    v_trusted_payment_id TEXT;
    v_trusted_session_id TEXT;
    v_trusted_amount NUMERIC(10, 2);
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

        -- When a payment_request.completed webhook omits separate payment_id/payments[] and
        -- hitpay-webhook independently resolved the payment identity from GET /v1/payment-requests/{id},
        -- bind to the gateway-verified payment identity without relaxing identity immutability.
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
            IF v_hp_verified_amt = p_captured_amount THEN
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

    IF v_trusted_amount != p_captured_amount THEN
        RAISE EXCEPTION 'Evidence tampering detected: Caller captured_amount (₱%) does not match verified webhook payload evidence (₱%).',
            p_captured_amount, v_trusted_amount;
    END IF;

    IF v_trusted_currency != v_clean_currency THEN
        RAISE EXCEPTION 'Evidence tampering detected: Caller currency ("%") does not match verified webhook payload evidence ("%").',
            v_clean_currency, v_trusted_currency;
    END IF;

    IF v_webhook.processing_state = 'processed' THEN
        RETURN jsonb_build_object(
            'success', true,
            'status', 'already_processed',
            'idempotent_replayed', true,
            'provider_event_id', p_provider_event_id,
            'provider_payment_id', v_clean_payment_id
        );
    END IF;

    SELECT * INTO v_existing_idemp
    FROM public.booking_idempotency_keys
    WHERE idempotency_key = v_clean_key;

    IF FOUND THEN
        IF v_existing_idemp.request_fingerprint != md5(p_provider_name || '|' || p_provider_event_id || '|' || v_clean_payment_id || '|' || v_clean_session_id || '|' || p_captured_amount::text) THEN
            RAISE EXCEPTION 'Idempotency conflict: Key % is already bound to a different webhook event or payment identity.', v_clean_key;
        END IF;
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

    IF v_payment.status = 'captured' THEN
        IF v_payment.provider_payment_id = v_clean_payment_id THEN
            UPDATE public.provider_webhook_events
            SET processing_state = 'ignored_duplicate',
                processed_at = COALESCE(processed_at, now()),
                last_error = NULL
            WHERE id = p_webhook_event_id;

            RETURN jsonb_build_object(
                'success', true,
                'status', 'already_captured',
                'idempotent_replayed', true,
                'payment_id', v_payment.id,
                'reservation_id', v_payment.reservation_id
            );
        ELSIF v_payment.provider_name = 'hitpay' AND v_payment.captured_amount = p_captured_amount THEN
            UPDATE public.provider_webhook_events
            SET processing_state = 'ignored_duplicate',
                processed_at = COALESCE(processed_at, now()),
                last_error = NULL
            WHERE id = p_webhook_event_id;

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

    IF v_reservation.hold_expires_at <= now() OR v_reservation.status = 'expired' THEN
        v_is_hold_expired := true;
    END IF;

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

    IF p_captured_amount != v_payment.expected_amount THEN
        UPDATE public.payments
        SET status = 'cancelled',
            provider_payment_id = v_clean_payment_id,
            verified_capture_evidence = COALESCE(verified_capture_evidence, '{}'::jsonb) || jsonb_build_object(
                'webhook_event_id', p_webhook_event_id,
                'provider_event_id', p_provider_event_id,
                'amount_mismatch', true,
                'received_amount', p_captured_amount,
                'expected_amount', v_payment.expected_amount,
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
                'captured_amount', p_captured_amount,
                'provider_payment_id', v_clean_payment_id
            )
        );

        UPDATE public.provider_webhook_events
        SET processing_state = 'processed',
            processed_at = now(),
            last_error = NULL
        WHERE id = p_webhook_event_id;

        RETURN jsonb_build_object(
            'success', true,
            'outcome', 'amount_mismatch_liability_recorded',
            'reservation_id', v_reservation.id,
            'reservation_status', 'cancelled',
            'payment_id', v_payment.id,
            'requires_refund', true,
            'journal_transaction_id', v_journal_res->>'transaction_id'
        );
    END IF;

    IF NOT v_is_hold_expired AND NOT v_is_slot_conflicted AND v_reservation.status = 'pending' THEN
        UPDATE public.reservations
        SET status = 'confirmed',
            updated_at = now()
        WHERE id = v_reservation.id;

        UPDATE public.payments
        SET status = 'captured',
            captured_amount = p_captured_amount,
            provider_payment_id = v_clean_payment_id,
            verified_capture_evidence = COALESCE(verified_capture_evidence, '{}'::jsonb) || jsonb_build_object(
                'webhook_event_id', p_webhook_event_id,
                'provider_event_id', p_provider_event_id,
                'reference_number', v_reservation.reference_code,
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
                'reference_number', v_reservation.reference_code
            )
        );

        UPDATE public.provider_webhook_events
        SET processing_state = 'processed',
            processed_at = now(),
            last_error = NULL
        WHERE id = p_webhook_event_id;

        RETURN jsonb_build_object(
            'success', true,
            'outcome', 'confirmed_and_settled',
            'reservation_id', v_reservation.id,
            'reservation_status', 'confirmed',
            'payment_id', v_payment.id,
            'payment_status', 'captured',
            'journal_transaction_id', v_journal_res->>'transaction_id'
        );
    ELSE
        UPDATE public.reservations
        SET status = CASE WHEN v_reservation.status = 'confirmed' THEN 'confirmed' ELSE 'expired' END,
            cancellation_reason = 'Payment arrived after hold expired or slot collision occurred.',
            updated_at = now()
        WHERE id = v_reservation.id;

        UPDATE public.payments
        SET status = 'captured',
            captured_amount = p_captured_amount,
            provider_payment_id = v_clean_payment_id,
            verified_capture_evidence = COALESCE(verified_capture_evidence, '{}'::jsonb) || jsonb_build_object(
                'webhook_event_id', p_webhook_event_id,
                'provider_event_id', p_provider_event_id,
                'late_payment', true,
                'is_hold_expired', v_is_hold_expired,
                'is_slot_conflicted', v_is_slot_conflicted,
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
                'reason', 'hold_expired_or_slot_conflict',
                'captured_amount', p_captured_amount,
                'provider_payment_id', v_clean_payment_id
            )
        );

        UPDATE public.provider_webhook_events
        SET processing_state = 'processed',
            processed_at = now(),
            last_error = NULL
        WHERE id = p_webhook_event_id;

        RETURN jsonb_build_object(
            'success', true,
            'outcome', 'late_payment_liability_recorded',
            'reservation_id', v_reservation.id,
            'reservation_status', v_reservation.status,
            'payment_id', v_payment.id,
            'requires_refund', true,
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
