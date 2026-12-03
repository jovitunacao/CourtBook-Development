-- ==============================================================================
-- LockaCourt (AratReserve) — Database Migration 008A
-- File: supabase/migrations/008a_financial_infrastructure_recovery.sql
-- Description: Production Financial Infrastructure Recovery & Reconciliation Parity
--
-- PURPOSE & SCOPE:
--   Reconciles schema/function/trigger/view drift between local repository
--   migrations (005A–007B) and hosted Supabase (ouxlradqiuepqumkbdfj) in ONE
--   atomic, forward-only, non-destructive, idempotent transaction:
--     1. Repairs missing columns & constraints:
--        - financial_transactions.canonical_payload_hash NOT NULL + MD5 CHECK
--        - provider_webhook_events.created_at & updated_at NOT NULL DEFAULT now()
--        - payouts / payout_methods / payout_lifecycle_logs / payments /
--          settlement_items composite tenant & journal foreign keys + checks
--        - provider_name CHECK constraints supporting ('paymongo', 'hitpay', 'xendit', 'manual_test')
--     2. Restores ledger/webhook/payout triggers & hardened journal engine (005a2/005b1).
--     3. Restores all authoritative checkout, capture, refund, clearing, and
--        payout RPCs at latest hardened revisions (005c / 005e / 005f / 005g).
--     4. Restores all 4 security_invoker audit views & 2 reconciliation RPCs (005d).
--     5. Enforces strict Zero-Trust ACLs & verifies zero loss of existing data.
--
-- SAFETY GUARANTEES:
--   - Migrations 001 through 007B remain 100% untouched.
--   - Does NOT touch open_play_settings (remains disabled), reservations,
--     court_allocations, facilities, or platform_billing_config (5% preserved).
--   - Wrapped in BEGIN / COMMIT with lock_timeout = '5s' and preflight/postflight assertions.
-- ==============================================================================

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';


-- ==============================================================================
-- 1. Preflight Verification & Non-Destructive Baseline Snapshot
-- ==============================================================================
DO $$
DECLARE
    v_missing_table TEXT;
    v_invalid_count INT;
    v_commission_rate NUMERIC(5, 4);
BEGIN
    FOREACH v_missing_table IN ARRAY ARRAY[
        'organizations', 'organization_members', 'organization_balances',
        'facilities', 'courts', 'court_blocked_times', 'court_allocations',
        'reservations', 'booking_idempotency_keys', 'open_play_settings',
        'platform_billing_config', 'platform_checkout_controls',
        'platform_fee_policy_controls', 'financial_transactions', 'ledger_entries',
        'payments', 'provider_webhook_events', 'settlement_batches',
        'settlement_items', 'payout_methods', 'payouts', 'payout_lifecycle_logs'
    ] LOOP
        IF NOT EXISTS (
            SELECT 1 FROM information_schema.tables
            WHERE table_schema = 'public' AND table_name = v_missing_table
        ) THEN
            RAISE EXCEPTION '008A Preflight Failure: Required table public.% does not exist.', v_missing_table;
        END IF;
    END LOOP;

    SELECT default_commission_rate INTO v_commission_rate
    FROM public.platform_billing_config
    WHERE id = 1;

    IF NOT FOUND OR v_commission_rate IS NULL THEN
        RAISE EXCEPTION '008A Preflight Failure: public.platform_billing_config(id=1) is missing or unconfigured.';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'public.financial_transactions'::regclass
          AND (conname = 'uq_financial_tx_id_org' OR (
              contype = 'u' AND conkey = ARRAY[
                  (SELECT attnum FROM pg_attribute WHERE attrelid = 'public.financial_transactions'::regclass AND attname = 'id'),
                  (SELECT attnum FROM pg_attribute WHERE attrelid = 'public.financial_transactions'::regclass AND attname = 'organization_id')
              ]
          ))
    ) THEN
        RAISE EXCEPTION '008A Preflight Failure: public.financial_transactions lacks UNIQUE (id, organization_id).';
    END IF;

    IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'financial_transactions' AND column_name = 'canonical_payload_hash'
    ) THEN
        SELECT count(*) INTO v_invalid_count
        FROM public.financial_transactions
        WHERE canonical_payload_hash IS NULL OR canonical_payload_hash !~ '^[0-9a-f]{32}$';
        IF v_invalid_count > 0 THEN
            RAISE EXCEPTION '008A Preflight Failure: % row(s) in financial_transactions have NULL or invalid canonical_payload_hash.', v_invalid_count;
        END IF;
    ELSE
        SELECT count(*) INTO v_invalid_count FROM public.financial_transactions;
        IF v_invalid_count > 0 THEN
            RAISE EXCEPTION '008A Preflight Failure: canonical_payload_hash column missing while % financial_transactions row(s) exist.', v_invalid_count;
        END IF;
    END IF;

    SELECT count(*) INTO v_invalid_count FROM public.payments
    WHERE expected_amount IS DISTINCT FROM (commission_amount + owner_gross_share)
       OR refunded_amount > captured_amount
       OR (status IN ('pending', 'requires_action') AND (captured_amount > 0.00 OR captured_at IS NOT NULL));
    IF v_invalid_count > 0 THEN
        RAISE EXCEPTION '008A Preflight Failure: % existing payment(s) violate split/refund/capture invariants.', v_invalid_count;
    END IF;

    SELECT count(*) INTO v_invalid_count FROM (
        SELECT id, organization_id FROM public.payouts GROUP BY id, organization_id HAVING count(*) > 1
    ) sub;
    IF v_invalid_count > 0 THEN
        RAISE EXCEPTION '008A Preflight Failure: Duplicate (id, organization_id) in public.payouts.';
    END IF;

    SELECT count(*) INTO v_invalid_count FROM public.payouts p
    WHERE NOT EXISTS (SELECT 1 FROM public.payout_methods pm WHERE pm.id = p.payout_method_id AND pm.organization_id = p.organization_id)
       OR (p.journal_reserve_tx_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.financial_transactions ft WHERE ft.id = p.journal_reserve_tx_id AND ft.organization_id = p.organization_id))
       OR (p.journal_terminal_tx_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.financial_transactions ft WHERE ft.id = p.journal_terminal_tx_id AND ft.organization_id = p.organization_id));
    IF v_invalid_count > 0 THEN
        RAISE EXCEPTION '008A Preflight Failure: % payout(s) contain cross-tenant or invalid references.', v_invalid_count;
    END IF;

    SELECT count(*) INTO v_invalid_count FROM public.payout_lifecycle_logs l
    WHERE NOT EXISTS (SELECT 1 FROM public.payouts p WHERE p.id = l.payout_id AND p.organization_id = l.organization_id);
    IF v_invalid_count > 0 THEN
        RAISE EXCEPTION '008A Preflight Failure: % payout_lifecycle_logs row(s) have cross-tenant or orphaned payout references.', v_invalid_count;
    END IF;
END $$;

CREATE TEMP TABLE _recovery_008a_row_counts ON COMMIT DROP AS
SELECT 'organizations'::text AS entity, count(*)::bigint AS row_count FROM public.organizations
UNION ALL SELECT 'organization_balances', count(*) FROM public.organization_balances
UNION ALL SELECT 'facilities', count(*) FROM public.facilities
UNION ALL SELECT 'courts', count(*) FROM public.courts
UNION ALL SELECT 'reservations', count(*) FROM public.reservations
UNION ALL SELECT 'court_allocations', count(*) FROM public.court_allocations
UNION ALL SELECT 'open_play_settings', count(*) FROM public.open_play_settings
UNION ALL SELECT 'payments', count(*) FROM public.payments
UNION ALL SELECT 'payouts', count(*) FROM public.payouts
UNION ALL SELECT 'financial_transactions', count(*) FROM public.financial_transactions
UNION ALL SELECT 'ledger_entries', count(*) FROM public.ledger_entries
UNION ALL SELECT 'provider_webhook_events', count(*) FROM public.provider_webhook_events;

CREATE TEMP TABLE _recovery_008a_payment_baseline ON COMMIT DROP AS
SELECT
    id, organization_id, facility_id, reservation_id,
    expected_amount, commission_rate, commission_amount, owner_gross_share,
    captured_amount, refunded_amount, currency, status, provider_name,
    provider_payment_id, provider_payment_intent_id, checkout_session_id,
    capture_idempotency_key, verified_capture_evidence, created_at, captured_at, expires_at
FROM public.payments;

CREATE TEMP TABLE _recovery_008a_open_play_baseline ON COMMIT DROP AS
SELECT facility_id, is_enabled
FROM public.open_play_settings;


-- ==============================================================================
-- 2. Idempotent Schema & Constraint Repairs
-- ==============================================================================

-- 2.1 financial_transactions.canonical_payload_hash NOT NULL + MD5 CHECK
ALTER TABLE public.financial_transactions
    ADD COLUMN IF NOT EXISTS canonical_payload_hash TEXT;

ALTER TABLE public.financial_transactions
    ALTER COLUMN canonical_payload_hash SET NOT NULL;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'chk_financial_tx_canonical_hash_md5'
          AND conrelid = 'public.financial_transactions'::regclass
    ) THEN
        ALTER TABLE public.financial_transactions
            ADD CONSTRAINT chk_financial_tx_canonical_hash_md5
            CHECK (canonical_payload_hash ~ '^[0-9a-f]{32}$');
    END IF;
END $$;

-- 2.2 provider_webhook_events.created_at & updated_at (required by webhook Edge handlers)
ALTER TABLE public.provider_webhook_events
    ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT now();

ALTER TABLE public.provider_webhook_events
    ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();

ALTER TABLE public.provider_webhook_events
    ALTER COLUMN created_at SET DEFAULT now(),
    ALTER COLUMN created_at SET NOT NULL,
    ALTER COLUMN updated_at SET DEFAULT now(),
    ALTER COLUMN updated_at SET NOT NULL;

-- 2.3 Composite Uniqueness & Cross-Tenant Foreign Keys on Payouts, Methods, Logs, Payments & Settlements
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'uq_payout_methods_id_org' AND conrelid = 'public.payout_methods'::regclass
    ) THEN
        ALTER TABLE public.payout_methods ADD CONSTRAINT uq_payout_methods_id_org UNIQUE (id, organization_id);
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'uq_payouts_id_org' AND conrelid = 'public.payouts'::regclass
    ) THEN
        ALTER TABLE public.payouts ADD CONSTRAINT uq_payouts_id_org UNIQUE (id, organization_id);
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'fk_payouts_method_org' AND conrelid = 'public.payouts'::regclass
    ) THEN
        ALTER TABLE public.payouts
            ADD CONSTRAINT fk_payouts_method_org
            FOREIGN KEY (payout_method_id, organization_id)
            REFERENCES public.payout_methods(id, organization_id)
            ON DELETE RESTRICT;
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'fk_payouts_journal_reserve_org' AND conrelid = 'public.payouts'::regclass
    ) THEN
        ALTER TABLE public.payouts
            ADD CONSTRAINT fk_payouts_journal_reserve_org
            FOREIGN KEY (journal_reserve_tx_id, organization_id)
            REFERENCES public.financial_transactions(id, organization_id)
            ON DELETE RESTRICT;
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'fk_payouts_journal_terminal_org' AND conrelid = 'public.payouts'::regclass
    ) THEN
        ALTER TABLE public.payouts
            ADD CONSTRAINT fk_payouts_journal_terminal_org
            FOREIGN KEY (journal_terminal_tx_id, organization_id)
            REFERENCES public.financial_transactions(id, organization_id)
            ON DELETE RESTRICT;
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'fk_payout_lifecycle_logs_payout_org' AND conrelid = 'public.payout_lifecycle_logs'::regclass
    ) THEN
        ALTER TABLE public.payout_lifecycle_logs
            ADD CONSTRAINT fk_payout_lifecycle_logs_payout_org
            FOREIGN KEY (payout_id, organization_id)
            REFERENCES public.payouts(id, organization_id)
            ON DELETE CASCADE;
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'uq_payments_id_org_facility' AND conrelid = 'public.payments'::regclass
    ) THEN
        ALTER TABLE public.payments ADD CONSTRAINT uq_payments_id_org_facility UNIQUE (id, organization_id, facility_id);
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'chk_payments_refunded_le_captured' AND conrelid = 'public.payments'::regclass
    ) THEN
        ALTER TABLE public.payments ADD CONSTRAINT chk_payments_refunded_le_captured CHECK (refunded_amount <= captured_amount);
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'chk_payment_amount_split' AND conrelid = 'public.payments'::regclass
    ) THEN
        ALTER TABLE public.payments ADD CONSTRAINT chk_payment_amount_split CHECK (expected_amount = (commission_amount + owner_gross_share));
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'fk_settlement_items_payment_org_fac' AND conrelid = 'public.settlement_items'::regclass
    ) THEN
        ALTER TABLE public.settlement_items
            ADD CONSTRAINT fk_settlement_items_payment_org_fac
            FOREIGN KEY (payment_id, organization_id, facility_id)
            REFERENCES public.payments(id, organization_id, facility_id)
            ON DELETE RESTRICT;
    END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS uq_payouts_provider_payout_id
    ON public.payouts (provider_payout_id)
    WHERE provider_payout_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_payouts_org_status
    ON public.payouts (organization_id, status);
CREATE INDEX IF NOT EXISTS idx_payout_methods_org
    ON public.payout_methods (organization_id, is_active);
CREATE INDEX IF NOT EXISTS idx_payout_lifecycle_payout
    ON public.payout_lifecycle_logs (payout_id, created_at);
CREATE UNIQUE INDEX IF NOT EXISTS uq_payments_provider_payment_id
    ON public.payments (provider_name, provider_payment_id)
    WHERE provider_payment_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_payments_provider_intent_id
    ON public.payments (provider_name, provider_payment_intent_id)
    WHERE provider_payment_intent_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_captured_payment_lifecycle_per_reservation
    ON public.payments (reservation_id)
    WHERE status IN ('captured', 'partially_refunded', 'refunded', 'disputed');
CREATE INDEX IF NOT EXISTS idx_payments_org_status
    ON public.payments (organization_id, status);
CREATE INDEX IF NOT EXISTS idx_payments_checkout_session
    ON public.payments (checkout_session_id);

-- 2.4 Ensure provider_name CHECK constraints include 'hitpay' (005e parity)
DO $$
DECLARE
    v_table TEXT;
    v_con_name TEXT;
BEGIN
    FOREACH v_table IN ARRAY ARRAY['payments', 'provider_webhook_events', 'settlement_batches', 'payout_methods']
    LOOP
        IF NOT EXISTS (
            SELECT 1 FROM pg_constraint c
            JOIN pg_class t ON t.oid = c.conrelid
            JOIN pg_namespace n ON n.oid = t.relnamespace
            WHERE n.nspname = 'public' AND t.relname = v_table
              AND c.conname = ('chk_' || v_table || '_provider_name')
              AND pg_get_constraintdef(c.oid) ~ 'hitpay'
        ) THEN
            FOR v_con_name IN
                SELECT c.conname
                FROM pg_constraint c
                JOIN pg_class t ON t.oid = c.conrelid
                JOIN pg_namespace n ON n.oid = t.relnamespace
                WHERE n.nspname = 'public' AND t.relname = v_table
                  AND c.contype = 'c' AND pg_get_constraintdef(c.oid) ~ 'provider_name'
            LOOP
                EXECUTE format('ALTER TABLE public.%I DROP CONSTRAINT IF EXISTS %I', v_table, v_con_name);
            END LOOP;

            EXECUTE format(
                'ALTER TABLE public.%I ADD CONSTRAINT %I CHECK (provider_name IN (''paymongo'', ''hitpay'', ''xendit'', ''manual_test''))',
                v_table,
                'chk_' || v_table || '_provider_name'
            );
        END IF;
    END LOOP;
END $$;


-- ==============================================================================
-- 3. Trigger Guards & Hardened Double-Entry Engine (005a2 + 005b1)
-- ==============================================================================

CREATE OR REPLACE FUNCTION public.enforce_financial_tx_canonical_hash()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
    IF NEW.canonical_payload_hash IS NULL OR NEW.canonical_payload_hash !~ '^[0-9a-f]{32}$' THEN
        RAISE EXCEPTION 'Security violation: financial_transactions.canonical_payload_hash must be a valid 32-character MD5 hex digest.';
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_enforce_financial_tx_canonical_hash ON public.financial_transactions;
CREATE TRIGGER trg_enforce_financial_tx_canonical_hash
    BEFORE INSERT ON public.financial_transactions
    FOR EACH ROW
    EXECUTE FUNCTION public.enforce_financial_tx_canonical_hash();

CREATE OR REPLACE FUNCTION public.enforce_positive_ledger_entry_amount()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
    IF NEW.amount IS NULL OR NEW.amount <= 0.00 THEN
        RAISE EXCEPTION 'Ledger entry amount must be strictly positive. Got: %', NEW.amount;
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_enforce_positive_ledger_entry_amount ON public.ledger_entries;
CREATE TRIGGER trg_enforce_positive_ledger_entry_amount
    BEFORE INSERT ON public.ledger_entries
    FOR EACH ROW
    EXECUTE FUNCTION public.enforce_positive_ledger_entry_amount();

CREATE OR REPLACE FUNCTION public.fn_protect_payout_lifecycle_logs_immutability()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
    RAISE EXCEPTION 'Payout lifecycle audit records are append-only and strictly immutable. UPDATE and DELETE operations are prohibited.';
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_payout_lifecycle_logs_immutability ON public.payout_lifecycle_logs;
CREATE TRIGGER trg_protect_payout_lifecycle_logs_immutability
    BEFORE UPDATE OR DELETE ON public.payout_lifecycle_logs
    FOR EACH ROW
    EXECUTE FUNCTION public.fn_protect_payout_lifecycle_logs_immutability();

CREATE OR REPLACE FUNCTION public.fn_protect_webhook_inbox_immutability()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'Webhook event inbox is append-only. DELETE operations are prohibited.';
    ELSIF TG_OP = 'UPDATE' THEN
        IF OLD.provider_name IS DISTINCT FROM NEW.provider_name OR
           OLD.provider_event_id IS DISTINCT FROM NEW.provider_event_id OR
           OLD.received_at IS DISTINCT FROM NEW.received_at OR
           OLD.created_at IS DISTINCT FROM NEW.created_at OR
           OLD.event_timestamp IS DISTINCT FROM NEW.event_timestamp OR
           OLD.signature_header IS DISTINCT FROM NEW.signature_header OR
           OLD.payload_hash IS DISTINCT FROM NEW.payload_hash OR
           OLD.payload IS DISTINCT FROM NEW.payload OR
           (OLD.signature_verification_status = 'verified' AND NEW.signature_verification_status IS DISTINCT FROM 'verified') THEN
            RAISE EXCEPTION 'Webhook event identity, payload, timestamp, and signature evidence are strictly immutable.';
        END IF;
        IF NEW.updated_at IS NOT DISTINCT FROM OLD.updated_at THEN
            NEW.updated_at := now();
        END IF;
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_webhook_inbox_immutability ON public.provider_webhook_events;
CREATE TRIGGER trg_protect_webhook_inbox_immutability
    BEFORE UPDATE OR DELETE ON public.provider_webhook_events
    FOR EACH ROW
    EXECUTE FUNCTION public.fn_protect_webhook_inbox_immutability();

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
            RAISE EXCEPTION 'Captured amount (₱%) must match expected reservation amount (₱%). Partial captures are not permitted.',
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

DROP TRIGGER IF EXISTS trg_validate_payment_status_transition ON public.payments;
CREATE TRIGGER trg_validate_payment_status_transition
    BEFORE INSERT OR UPDATE ON public.payments
    FOR EACH ROW
    EXECUTE FUNCTION public.fn_validate_payment_status_transition();

CREATE OR REPLACE FUNCTION public.fn_validate_payout_status_transition()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_journal_tx RECORD;
    v_reserve_exists BOOLEAN := false;
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW.status != 'pending_request' THEN
            RAISE EXCEPTION 'Invalid initial payout status: payout records must be initialized in "pending_request" status (attempted "%"). Direct creation in later lifecycle states is prohibited.', NEW.status;
        END IF;

        IF NEW.reserved_at IS NOT NULL OR NEW.submitted_at IS NOT NULL OR NEW.completed_at IS NOT NULL OR NEW.failed_at IS NOT NULL THEN
            RAISE EXCEPTION 'Lifecycle timestamps cannot be set at payout creation time.';
        END IF;

        IF NEW.journal_reserve_tx_id IS NOT NULL OR NEW.journal_terminal_tx_id IS NOT NULL THEN
            RAISE EXCEPTION 'Journal transaction references cannot be set at payout creation time.';
        END IF;

        RETURN NEW;
    END IF;

    IF OLD.status IN ('paid', 'failed', 'cancelled') THEN
        RAISE EXCEPTION 'Payout lifecycle violation: Payout % is in terminal status "%" and cannot be modified.',
            OLD.id, OLD.status;
    END IF;

    IF OLD.organization_id IS DISTINCT FROM NEW.organization_id OR
       OLD.payout_method_id IS DISTINCT FROM NEW.payout_method_id OR
       OLD.amount IS DISTINCT FROM NEW.amount OR
       OLD.currency IS DISTINCT FROM NEW.currency OR
       OLD.created_at IS DISTINCT FROM NEW.created_at OR
       (OLD.provider_payout_id IS NOT NULL AND OLD.provider_payout_id IS DISTINCT FROM NEW.provider_payout_id) OR
       (OLD.provider_reference IS NOT NULL AND OLD.provider_reference IS DISTINCT FROM NEW.provider_reference) OR
       (OLD.journal_reserve_tx_id IS NOT NULL AND OLD.journal_reserve_tx_id IS DISTINCT FROM NEW.journal_reserve_tx_id) THEN
        RAISE EXCEPTION 'Payout amount, currency, organization, destination method, and reserve journal link are strictly immutable once created.';
    END IF;

    IF OLD.status = NEW.status THEN
        IF OLD.status = 'pending_request' THEN
            IF NEW.journal_reserve_tx_id IS NOT NULL THEN
                RAISE EXCEPTION 'Payout in "pending_request" status cannot set journal_reserve_tx_id without transition to approved_reserved.';
            END IF;
            IF NEW.journal_terminal_tx_id IS NOT NULL THEN
                RAISE EXCEPTION 'Payout in "pending_request" status cannot set journal_terminal_tx_id.';
            END IF;
        ELSIF OLD.status IN ('approved_reserved', 'submitted_to_provider') THEN
            IF NEW.journal_terminal_tx_id IS NOT NULL THEN
                RAISE EXCEPTION 'Payout in "%" status cannot set journal_terminal_tx_id without terminal transition.', OLD.status;
            END IF;
        END IF;

        NEW.updated_at = now();
        RETURN NEW;
    END IF;

    IF OLD.status = 'pending_request' THEN
        IF NEW.status NOT IN ('approved_reserved', 'cancelled', 'failed') THEN
            RAISE EXCEPTION 'Invalid payout transition: cannot move from pending_request to %.', NEW.status;
        END IF;
    ELSIF OLD.status = 'approved_reserved' THEN
        IF NEW.status NOT IN ('submitted_to_provider', 'failed', 'cancelled') THEN
            RAISE EXCEPTION 'Invalid payout transition: cannot move from approved_reserved to %.', NEW.status;
        END IF;
    ELSIF OLD.status = 'submitted_to_provider' THEN
        IF NEW.status NOT IN ('paid', 'failed') THEN
            RAISE EXCEPTION 'Invalid payout transition: cannot move from submitted_to_provider to %.', NEW.status;
        END IF;
    END IF;

    IF NEW.status = 'approved_reserved' THEN
        IF NEW.journal_reserve_tx_id IS NULL THEN
            RAISE EXCEPTION 'Payout % cannot transition to "approved_reserved" without a valid payout_reserve journal transaction.',
                NEW.id;
        END IF;

        SELECT transaction_type INTO v_journal_tx
        FROM public.financial_transactions
        WHERE id = NEW.journal_reserve_tx_id AND organization_id = NEW.organization_id;

        IF NOT FOUND OR v_journal_tx.transaction_type != 'payout_reserve' THEN
            RAISE EXCEPTION 'Invalid journal reserve transaction: Must reference an existing financial_transaction of type "payout_reserve" for organization %.',
                NEW.organization_id;
        END IF;

        IF NEW.journal_terminal_tx_id IS NOT NULL THEN
            RAISE EXCEPTION 'Payout transitioning to "approved_reserved" cannot have journal_terminal_tx_id set.';
        END IF;
    END IF;

    IF NEW.status = 'submitted_to_provider' THEN
        IF NEW.journal_reserve_tx_id IS NULL THEN
            RAISE EXCEPTION 'Payout % in "submitted_to_provider" must have an active journal_reserve_tx_id.', NEW.id;
        END IF;
        IF NEW.journal_terminal_tx_id IS NOT NULL THEN
            RAISE EXCEPTION 'Payout in "submitted_to_provider" cannot have journal_terminal_tx_id set.';
        END IF;
    END IF;

    IF NEW.status = 'paid' THEN
        IF NEW.journal_reserve_tx_id IS NULL THEN
            RAISE EXCEPTION 'Payout % cannot transition to "paid" without existing journal_reserve_tx_id.', NEW.id;
        END IF;

        IF NEW.journal_terminal_tx_id IS NULL THEN
            RAISE EXCEPTION 'Payout % cannot transition to "paid" without a valid payout_disbursement journal transaction.',
                NEW.id;
        END IF;

        SELECT transaction_type INTO v_journal_tx
        FROM public.financial_transactions
        WHERE id = NEW.journal_terminal_tx_id AND organization_id = NEW.organization_id;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'Referenced terminal journal transaction % not found for organization %.',
                NEW.journal_terminal_tx_id, NEW.organization_id;
        END IF;

        IF v_journal_tx.transaction_type != 'payout_disbursement' THEN
            RAISE EXCEPTION 'Terminal journal mismatch: Successful paid payout must reference transaction type "payout_disbursement" (got "%").',
                v_journal_tx.transaction_type;
        END IF;
    END IF;

    IF NEW.status IN ('failed', 'cancelled') THEN
        v_reserve_exists := (OLD.status IN ('approved_reserved', 'submitted_to_provider') OR OLD.journal_reserve_tx_id IS NOT NULL);

        IF v_reserve_exists THEN
            IF NEW.journal_terminal_tx_id IS NULL THEN
                RAISE EXCEPTION 'Reserved payout % transitioning to "%" requires a valid payout_failed_release journal transaction to release reserved funds.',
                    NEW.id, NEW.status;
            END IF;

            SELECT transaction_type INTO v_journal_tx
            FROM public.financial_transactions
            WHERE id = NEW.journal_terminal_tx_id AND organization_id = NEW.organization_id;

            IF NOT FOUND THEN
                RAISE EXCEPTION 'Referenced terminal journal transaction % not found for organization %.',
                    NEW.journal_terminal_tx_id, NEW.organization_id;
            END IF;

            IF v_journal_tx.transaction_type != 'payout_failed_release' THEN
                RAISE EXCEPTION 'Terminal journal mismatch: Failed/cancelled payout with active reserve must reference transaction type "payout_failed_release" (got "%").',
                    v_journal_tx.transaction_type;
            END IF;
        ELSE
            IF NEW.journal_terminal_tx_id IS NOT NULL THEN
                RAISE EXCEPTION 'Unreserved payout % transitioning to "%" cannot specify a terminal release journal.',
                    NEW.id, NEW.status;
            END IF;
            IF NEW.journal_reserve_tx_id IS NOT NULL THEN
                RAISE EXCEPTION 'Unreserved payout % transitioning to "%" cannot specify a reserve journal.',
                    NEW.id, NEW.status;
            END IF;
        END IF;
    END IF;

    IF NEW.status = 'approved_reserved' AND NEW.reserved_at IS NULL THEN
        NEW.reserved_at := now();
    ELSIF NEW.status = 'submitted_to_provider' AND NEW.submitted_at IS NULL THEN
        NEW.submitted_at := now();
    ELSIF NEW.status = 'paid' AND NEW.completed_at IS NULL THEN
        NEW.completed_at := now();
    ELSIF NEW.status IN ('failed', 'cancelled') AND NEW.failed_at IS NULL THEN
        NEW.failed_at := now();
    END IF;

    NEW.updated_at = now();
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_validate_payout_status_transition ON public.payouts;
CREATE TRIGGER trg_validate_payout_status_transition
    BEFORE INSERT OR UPDATE ON public.payouts
    FOR EACH ROW
    EXECUTE FUNCTION public.fn_validate_payout_status_transition();

CREATE OR REPLACE FUNCTION public.fn_audit_payout_lifecycle()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        INSERT INTO public.payout_lifecycle_logs (
            payout_id, organization_id, from_status, to_status, trigger_source, metadata
        ) VALUES (
            NEW.id, NEW.organization_id, NULL, NEW.status, 'payout_create',
            jsonb_build_object('amount', NEW.amount, 'currency', NEW.currency)
        );
    ELSIF TG_OP = 'UPDATE' AND OLD.status != NEW.status THEN
        INSERT INTO public.payout_lifecycle_logs (
            payout_id, organization_id, from_status, to_status, trigger_source, metadata
        ) VALUES (
            NEW.id, NEW.organization_id, OLD.status, NEW.status, 'status_transition',
            jsonb_build_object('amount', NEW.amount, 'provider_payout_id', NEW.provider_payout_id)
        );
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_audit_payout_lifecycle ON public.payouts;
CREATE TRIGGER trg_audit_payout_lifecycle
    AFTER INSERT OR UPDATE ON public.payouts
    FOR EACH ROW
    EXECUTE FUNCTION public.fn_audit_payout_lifecycle();


-- ==============================================================================
-- 4. Authoritative Checkout, Capture, Refund, Clearing & Payout RPCs
--    (Latest hardened definitions from 005c / 005e / 005f / 005g)
-- ==============================================================================

CREATE OR REPLACE FUNCTION public.create_booking_checkout_session(
    p_idempotency_key TEXT,
    p_facility_id UUID,
    p_court_id UUID,
    p_customer_name TEXT,
    p_customer_phone TEXT,
    p_customer_email TEXT,
    p_booking_date DATE,
    p_start_time TIMESTAMPTZ,
    p_duration_minutes INT DEFAULT 60,
    p_provider_name TEXT DEFAULT 'paymongo'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_clean_key TEXT;
    v_facility RECORD;
    v_court RECORD;
    v_end_time TIMESTAMPTZ;
    v_local_start TIMESTAMP;
    v_local_end TIMESTAMP;
    v_local_open TIMESTAMP;
    v_local_close TIMESTAMP;
    v_total_price NUMERIC(10, 2);
    v_commission_rate NUMERIC(6, 4) := 0.0500;
    v_commission_amount NUMERIC(10, 2);
    v_owner_gross_share NUMERIC(10, 2);
    v_reference_code TEXT;
    v_reservation_id UUID;
    v_payment_id UUID;
    v_time_slot_label TEXT;
    v_hold_minutes INT;
    v_hold_expires_at TIMESTAMPTZ;
    v_existing_idemp RECORD;
    v_clean_provider VARCHAR(50);
    v_fingerprint TEXT;
    v_active_holds INT;
BEGIN
    v_clean_key := NULLIF(trim(COALESCE(p_idempotency_key, '')), '');
    IF v_clean_key IS NULL THEN
        RAISE EXCEPTION 'p_idempotency_key is required and cannot be NULL or empty.';
    END IF;

    IF length(v_clean_key) < 16 OR length(v_clean_key) > 128 THEN
        RAISE EXCEPTION 'Invalid idempotency_key length. Must be between 16 and 128 characters.';
    END IF;

    IF p_facility_id IS NULL OR
       p_court_id IS NULL OR
       p_customer_name IS NULL OR
       p_booking_date IS NULL OR
       p_start_time IS NULL OR
       p_duration_minutes IS NULL THEN
        RAISE EXCEPTION 'Required booking parameters (facility_id, court_id, customer_name, booking_date, start_time, duration_minutes) cannot be NULL.';
    END IF;

    IF char_length(trim(p_customer_name)) < 2 OR char_length(trim(p_customer_name)) > 100 THEN
        RAISE EXCEPTION 'Customer name must be between 2 and 100 characters.';
    END IF;

    IF trim(p_customer_name) ~* '[\r\n\t<>]' THEN
        RAISE EXCEPTION 'Customer name contains invalid characters.';
    END IF;

    IF (p_customer_phone IS NULL OR trim(p_customer_phone) = '') AND
       (p_customer_email IS NULL OR trim(p_customer_email) = '') THEN
        RAISE EXCEPTION 'At least one contact method (phone or email) is required.';
    END IF;

    IF p_customer_email IS NOT NULL AND trim(p_customer_email) != '' THEN
        IF p_customer_email !~* '^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$' OR char_length(p_customer_email) > 255 THEN
            RAISE EXCEPTION 'Invalid customer email address format.';
        END IF;
    END IF;

    IF p_duration_minutes < 30 OR p_duration_minutes > 480 OR (p_duration_minutes % 30 != 0) THEN
        RAISE EXCEPTION 'Booking duration must be between 30 minutes and 8 hours in 30-minute intervals.';
    END IF;

    IF p_start_time <= now() THEN
        RAISE EXCEPTION 'Cannot book reservations in the past.';
    END IF;

    v_clean_provider := lower(trim(COALESCE(p_provider_name, 'paymongo')));
    IF v_clean_provider NOT IN ('paymongo', 'hitpay', 'xendit', 'manual_test') THEN
        RAISE EXCEPTION 'Unsupported payment provider: "%". Must be paymongo, hitpay, xendit, or manual_test.', v_clean_provider;
    END IF;

    SELECT COUNT(*) INTO v_active_holds
    FROM public.reservations
    WHERE status = 'pending'
      AND hold_expires_at > now()
      AND (
          (p_customer_phone IS NOT NULL AND customer_phone = trim(p_customer_phone)) OR
          (p_customer_email IS NOT NULL AND lower(customer_email) = lower(trim(p_customer_email)))
      );

    IF v_active_holds >= 3 THEN
        RAISE EXCEPTION 'Anti-abuse limit exceeded: Too many active pending checkout holds for this contact. Please complete or wait for existing holds to expire.';
    END IF;

    v_fingerprint := md5(
        p_facility_id::text || '|' ||
        p_court_id::text || '|' ||
        p_booking_date::text || '|' ||
        p_start_time::text || '|' ||
        p_duration_minutes::text || '|' ||
        lower(trim(p_customer_name)) || '|' ||
        COALESCE(trim(p_customer_phone), '') || '|' ||
        COALESCE(lower(trim(p_customer_email)), '')
    );

    SELECT * INTO v_existing_idemp
    FROM public.booking_idempotency_keys
    WHERE idempotency_key = v_clean_key;

    IF FOUND THEN
        IF v_existing_idemp.request_fingerprint != v_fingerprint THEN
            RAISE EXCEPTION 'Idempotency conflict: Key % was previously used with different booking request parameters.', v_clean_key;
        END IF;

        IF v_existing_idemp.status = 'completed' AND v_existing_idemp.response_payload IS NOT NULL THEN
            IF v_existing_idemp.reservation_id IS NOT NULL THEN
                RETURN v_existing_idemp.response_payload || jsonb_build_object('idempotent_replayed', true);
            END IF;
        END IF;
    END IF;

    IF EXISTS (
        SELECT 1 FROM public.platform_checkout_controls
        WHERE id = 1 AND new_checkouts_enabled = false
    ) THEN
        RAISE EXCEPTION 'Checkout creation is currently paused by platform controls.';
    END IF;

    SELECT default_commission_rate INTO v_commission_rate
    FROM public.platform_billing_config
    WHERE id = 1;

    IF NOT FOUND OR v_commission_rate IS NULL THEN
        v_commission_rate := 0.0500;
    END IF;

    SELECT * INTO v_facility
    FROM public.facilities
    WHERE id = p_facility_id AND is_active = true;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Facility is not active or does not exist.';
    END IF;

    SELECT * INTO v_court
    FROM public.courts
    WHERE id = p_court_id AND facility_id = p_facility_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Court % not found in facility %.', p_court_id, p_facility_id;
    END IF;

    IF NOT v_court.is_enabled THEN
        RAISE EXCEPTION 'Court % is not currently active for bookings.', v_court.name;
    END IF;

    -- Lock court FIRST (deterministic order: courts -> reservations -> court_allocations)
    -- before expiring stale holds. Never cancel expired pending payment rows so late
    -- verified webhooks can still post to Account 2030 Customer Refund Liability.
    PERFORM public.expire_court_stale_reservations(ARRAY[p_court_id]);

    v_end_time := p_start_time + (p_duration_minutes || ' minutes')::INTERVAL;
    v_local_start := p_start_time AT TIME ZONE v_facility.timezone;
    v_local_end   := v_end_time AT TIME ZONE v_facility.timezone;

    IF v_local_start::date != p_booking_date THEN
        RAISE EXCEPTION 'Booking date (%) does not match the facility local start date (%).',
            p_booking_date, v_local_start::date;
    END IF;

    v_local_open  := date_trunc('day', v_local_start) + (v_facility.open_hour || ' hours')::INTERVAL;
    v_local_close := date_trunc('day', v_local_start) + (v_facility.close_hour || ' hours')::INTERVAL;

    IF v_local_start < v_local_open OR v_local_end > v_local_close THEN
        RAISE EXCEPTION 'Selected booking time falls outside facility operating hours (%:00 – %:00 %)',
            v_facility.open_hour, v_facility.close_hour, v_facility.timezone;
    END IF;

    IF EXISTS (
        SELECT 1
        FROM public.court_blocked_times
        WHERE court_id = p_court_id
          AND tstzrange(start_time, end_time, '[)') && tstzrange(p_start_time, v_end_time, '[)')
    ) THEN
        RAISE EXCEPTION 'Court is blocked for maintenance or private club event during this time slot.';
    END IF;

    v_total_price := ROUND((v_court.hourly_rate * (p_duration_minutes::NUMERIC / 60.0)), 2);
    v_commission_amount := ROUND((v_total_price * v_commission_rate), 2);
    v_owner_gross_share := v_total_price - v_commission_amount;

    v_hold_minutes := LEAST(GREATEST(COALESCE(v_facility.hold_duration_minutes, 15), 5), 30);
    v_hold_expires_at := now() + (v_hold_minutes || ' minutes')::INTERVAL;

    v_reference_code := public.generate_booking_ref();
    v_time_slot_label := to_char(v_local_start, 'HH12:MI AM') || ' – ' || to_char(v_local_end, 'HH12:MI AM');
    v_reservation_id := gen_random_uuid();
    v_payment_id := gen_random_uuid();

    INSERT INTO public.reservations (
        id, facility_id, court_id, reference_code, customer_name, customer_phone, customer_email,
        booking_date, start_time, end_time, time_slot_label, duration_minutes, price, currency,
        status, hold_expires_at, created_at, updated_at
    ) VALUES (
        v_reservation_id, p_facility_id, p_court_id, v_reference_code, trim(p_customer_name),
        NULLIF(trim(p_customer_phone), ''), NULLIF(trim(p_customer_email), ''), p_booking_date,
        p_start_time, v_end_time, v_time_slot_label, p_duration_minutes, v_total_price,
        v_facility.currency, 'pending', v_hold_expires_at, now(), now()
    );

    INSERT INTO public.payments (
        id, organization_id, facility_id, reservation_id, expected_amount, currency,
        commission_rate, commission_amount, owner_gross_share, status, provider_name,
        checkout_session_id, expires_at, verified_capture_evidence
    ) VALUES (
        v_payment_id, v_facility.organization_id, p_facility_id, v_reservation_id, v_total_price, 'PHP',
        v_commission_rate, v_commission_amount, v_owner_gross_share, 'pending', v_clean_provider,
        NULL, v_hold_expires_at,
        jsonb_build_object(
            'checkout_idempotency_key', v_clean_key,
            'hold_duration_minutes', v_hold_minutes,
            'reference_code', v_reference_code,
            'provider_name', v_clean_provider
        )
    );

    INSERT INTO public.booking_idempotency_keys (
        idempotency_key, request_fingerprint, status, facility_id, court_id, booking_date,
        start_time, reservation_id, response_payload, created_at, expires_at
    ) VALUES (
        v_clean_key, v_fingerprint, 'completed', p_facility_id, p_court_id, p_booking_date,
        p_start_time, v_reservation_id,
        jsonb_build_object(
            'success', true,
            'reservation_id', v_reservation_id,
            'payment_id', v_payment_id,
            'reference_code', v_reference_code,
            'provider_name', v_clean_provider,
            'checkout_session_id', 'cs_pending_' || replace(v_payment_id::text, '-', ''),
            'expected_amount', v_total_price,
            'currency', 'PHP',
            'commission_rate', v_commission_rate,
            'commission_amount', v_commission_amount,
            'owner_gross_share', v_owner_gross_share,
            'hold_expires_at', v_hold_expires_at,
            'time_slot_label', v_time_slot_label,
            'court_name', v_court.name
        ),
        now(), now() + INTERVAL '24 hours'
    )
    ON CONFLICT (idempotency_key) DO UPDATE
    SET response_payload = EXCLUDED.response_payload,
        reservation_id = EXCLUDED.reservation_id,
        status = 'completed';

    RETURN jsonb_build_object(
        'success', true,
        'reservation_id', v_reservation_id,
        'payment_id', v_payment_id,
        'reference_code', v_reference_code,
        'provider_name', v_clean_provider,
        'checkout_session_id', 'cs_pending_' || replace(v_payment_id::text, '-', ''),
        'expected_amount', v_total_price,
        'currency', 'PHP',
        'commission_rate', v_commission_rate,
        'commission_amount', v_commission_amount,
        'owner_gross_share', v_owner_gross_share,
        'hold_expires_at', v_hold_expires_at,
        'time_slot_label', v_time_slot_label,
        'court_name', v_court.name
    );
EXCEPTION
    WHEN exclusion_violation THEN
        RAISE EXCEPTION 'Target court slot is already reserved or held for checkout by another customer.';
END;
$$;

CREATE OR REPLACE FUNCTION public.create_rental_checkout_session(
    p_idempotency_key text,
    p_facility_id uuid,
    p_court_id uuid,
    p_customer_name text,
    p_customer_phone text,
    p_customer_email text,
    p_booking_date date,
    p_start_time timestamp with time zone,
    p_duration_minutes integer DEFAULT 60,
    p_provider_name text DEFAULT 'paymongo'::text,
    p_rentals jsonb DEFAULT '{}'::jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_clean_key TEXT;
    v_facility RECORD;
    v_court RECORD;
    v_end_time TIMESTAMPTZ;
    v_local_start TIMESTAMP;
    v_local_end TIMESTAMP;
    v_local_open TIMESTAMP;
    v_local_close TIMESTAMP;
    v_rental_total NUMERIC := 0;
    v_line_total NUMERIC := 0;
    v_lines JSONB := '[]'::jsonb;
    v_item public.facility_equipment_items%ROWTYPE;
    v_entry RECORD;
    v_peak INT := 0;
    v_total_price NUMERIC(10, 2);
    v_commission_rate NUMERIC(6, 4) := 0.0500;
    v_commission_amount NUMERIC(10, 2);
    v_owner_gross_share NUMERIC(10, 2);
    v_reference_code TEXT;
    v_reservation_id UUID;
    v_payment_id UUID;
    v_time_slot_label TEXT;
    v_hold_minutes INT;
    v_hold_expires_at TIMESTAMPTZ;
    v_existing_idemp RECORD;
    v_clean_provider VARCHAR(50);
    v_fingerprint TEXT;
    v_active_holds INT;
    v_response JSONB;
BEGIN
    v_clean_key := NULLIF(trim(COALESCE(p_idempotency_key, '')), '');
    IF v_clean_key IS NULL THEN
        RAISE EXCEPTION 'p_idempotency_key is required and cannot be NULL or empty.';
    END IF;

    IF length(v_clean_key) < 16 OR length(v_clean_key) > 128 THEN
        RAISE EXCEPTION 'Invalid idempotency_key length. Must be between 16 and 128 characters.';
    END IF;

    IF p_facility_id IS NULL OR
       p_court_id IS NULL OR
       p_customer_name IS NULL OR
       p_booking_date IS NULL OR
       p_start_time IS NULL OR
       p_duration_minutes IS NULL THEN
        RAISE EXCEPTION 'Required booking parameters (facility_id, court_id, customer_name, booking_date, start_time, duration_minutes) cannot be NULL.';
    END IF;

    IF char_length(trim(p_customer_name)) < 2 OR char_length(trim(p_customer_name)) > 100 THEN
        RAISE EXCEPTION 'Customer name must be between 2 and 100 characters.';
    END IF;

    IF trim(p_customer_name) ~* '[\r\n\t<>]' THEN
        RAISE EXCEPTION 'Customer name contains invalid characters.';
    END IF;

    IF (p_customer_phone IS NULL OR trim(p_customer_phone) = '') AND
       (p_customer_email IS NULL OR trim(p_customer_email) = '') THEN
        RAISE EXCEPTION 'At least one contact method (phone or email) is required.';
    END IF;

    IF p_customer_email IS NOT NULL AND trim(p_customer_email) != '' THEN
        IF p_customer_email !~* '^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$' OR char_length(p_customer_email) > 255 THEN
            RAISE EXCEPTION 'Invalid customer email address format.';
        END IF;
    END IF;

    IF p_duration_minutes < 30 OR p_duration_minutes > 480 OR (p_duration_minutes % 30 != 0) THEN
        RAISE EXCEPTION 'Booking duration must be between 30 minutes and 8 hours in 30-minute intervals.';
    END IF;

    IF p_start_time <= now() THEN
        RAISE EXCEPTION 'Cannot book reservations in the past.';
    END IF;

    v_clean_provider := lower(trim(COALESCE(p_provider_name, 'paymongo')));
    IF v_clean_provider NOT IN ('hitpay', 'manual_test') THEN
        RAISE EXCEPTION 'Rental checkout requires a sandbox provider; received "%".', v_clean_provider;
    END IF;

    IF jsonb_typeof(p_rentals) IS DISTINCT FROM 'object' OR p_rentals = '{}'::jsonb THEN
        RAISE EXCEPTION 'Invalid rental selection.' USING ERRCODE = 'P0601';
    END IF;
    IF (SELECT count(*) FROM jsonb_each(p_rentals)) > 16 OR EXISTS (
        SELECT FROM jsonb_each_text(p_rentals) entry
        WHERE entry.key !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
           OR entry.value !~ '^[1-9][0-9]{0,2}$'
           OR jsonb_typeof(p_rentals -> entry.key) <> 'number'
    ) THEN
        RAISE EXCEPTION 'Invalid rental selection.' USING ERRCODE = 'P0601';
    END IF;

    PERFORM pg_advisory_xact_lock(hashtextextended(v_clean_key, 0));

    v_fingerprint := md5(
        p_facility_id::text || '|' ||
        p_court_id::text || '|' ||
        p_booking_date::text || '|' ||
        p_start_time::text || '|' ||
        p_duration_minutes::text || '|' ||
        lower(trim(p_customer_name)) || '|' ||
        COALESCE(trim(p_customer_phone), '') || '|' ||
        COALESCE(lower(trim(p_customer_email)), '') || '|' ||
        v_clean_provider || '|' || p_rentals::text
    );

    SELECT * INTO v_existing_idemp
    FROM public.booking_idempotency_keys
    WHERE idempotency_key = v_clean_key;

    IF FOUND THEN
        IF v_existing_idemp.request_fingerprint != v_fingerprint THEN
            RAISE EXCEPTION 'Idempotency conflict: Key % was previously used with different booking request parameters.', v_clean_key;
        END IF;

        IF v_existing_idemp.status = 'completed' AND v_existing_idemp.response_payload IS NOT NULL THEN
            IF EXISTS (
                SELECT FROM public.reservations r
                WHERE r.id = v_existing_idemp.reservation_id
                  AND (r.status = 'confirmed' OR (r.status = 'pending' AND r.hold_expires_at > now()))
            ) THEN
                RETURN v_existing_idemp.response_payload || jsonb_build_object('idempotent_replayed', true);
            END IF;
            RAISE EXCEPTION 'Rental checkout hold is no longer active.' USING ERRCODE = 'P0602';
        END IF;
    END IF;

    IF EXISTS (
        SELECT 1 FROM public.platform_checkout_controls
        WHERE id = 1 AND new_checkouts_enabled = false
    ) THEN
        RAISE EXCEPTION 'Checkout creation is currently paused by platform controls.';
    END IF;

    SELECT COUNT(*) INTO v_active_holds
    FROM public.reservations
    WHERE status = 'pending'
      AND hold_expires_at > now()
      AND (
          (p_customer_phone IS NOT NULL AND customer_phone = trim(p_customer_phone)) OR
          (p_customer_email IS NOT NULL AND lower(customer_email) = lower(trim(p_customer_email)))
      );

    IF v_active_holds >= 3 THEN
        RAISE EXCEPTION 'Anti-abuse limit exceeded: Too many active pending checkout holds for this contact. Please complete or wait for existing holds to expire.';
    END IF;

    SELECT default_commission_rate INTO v_commission_rate
    FROM public.platform_billing_config
    WHERE id = 1;

    IF NOT FOUND OR v_commission_rate IS NULL THEN
        v_commission_rate := 0.0500;
    END IF;

    SELECT * INTO v_facility
    FROM public.facilities
    WHERE id = p_facility_id AND is_active = true;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Facility is not active or does not exist.';
    END IF;

    SELECT * INTO v_court
    FROM public.courts
    WHERE id = p_court_id AND facility_id = p_facility_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Court % not found in facility %.', p_court_id, p_facility_id;
    END IF;

    IF NOT v_court.is_enabled THEN
        RAISE EXCEPTION 'Court % is not currently active for bookings.', v_court.name;
    END IF;

    -- Lock court FIRST before expiring stale holds (deterministic 007B lock ordering).
    -- Preserve expired pending payment rows so late verified webhooks settle to Account 2030.
    PERFORM public.expire_court_stale_reservations(ARRAY[p_court_id]);

    v_end_time := p_start_time + (p_duration_minutes || ' minutes')::INTERVAL;
    v_local_start := p_start_time AT TIME ZONE v_facility.timezone;
    v_local_end   := v_end_time AT TIME ZONE v_facility.timezone;

    IF v_local_start::date != p_booking_date THEN
        RAISE EXCEPTION 'Booking date (%) does not match the facility local start date (%).',
            p_booking_date, v_local_start::date;
    END IF;

    v_local_open  := date_trunc('day', v_local_start) + (v_facility.open_hour || ' hours')::INTERVAL;
    v_local_close := date_trunc('day', v_local_start) + (v_facility.close_hour || ' hours')::INTERVAL;

    IF v_local_start < v_local_open OR v_local_end > v_local_close THEN
        RAISE EXCEPTION 'Selected booking time falls outside facility operating hours (%:00 – %:00 %)',
            v_facility.open_hour, v_facility.close_hour, v_facility.timezone;
    END IF;

    IF EXISTS (
        SELECT 1
        FROM public.court_blocked_times
        WHERE court_id = p_court_id
          AND tstzrange(start_time, end_time, '[)') && tstzrange(p_start_time, v_end_time, '[)')
    ) THEN
        RAISE EXCEPTION 'Court is blocked for maintenance or private club event during this time slot.';
    END IF;

    -- Inventory is shared across courts. Lock items in UUID order before checking
    -- peak concurrent use. Expired holds and cancelled reservations consume no stock.
    FOR v_entry IN SELECT key::uuid AS id, value::int AS quantity
                   FROM jsonb_each_text(p_rentals) ORDER BY key LOOP
        SELECT * INTO v_item FROM public.facility_equipment_items
        WHERE id = v_entry.id AND facility_id = p_facility_id AND is_active
        FOR UPDATE;
        IF NOT FOUND OR v_item.item_type <> 'rental'
           OR v_entry.quantity > v_item.max_per_booking
           OR (cardinality(v_item.sport_types) > 0 AND NOT EXISTS (
               SELECT FROM unnest(v_item.sport_types) AS sport
               WHERE lower(sport) = lower(v_court.sport_type)
           ))
           OR (v_item.restrict_to_courts AND NOT EXISTS (
               SELECT FROM public.court_equipment_eligibility e
               WHERE e.equipment_item_id = v_item.id AND e.court_id = p_court_id
           )) THEN
            RAISE EXCEPTION 'Selected equipment is unavailable.' USING ERRCODE = 'P0601';
        END IF;

        WITH overlapping_allocations AS (
            SELECT greatest(r.start_time, p_start_time) AS starts,
                   least(r.end_time, v_end_time) AS ends, line.quantity
            FROM public.reservation_equipment_items line
            JOIN public.reservations r ON r.id = line.reservation_id
            WHERE line.equipment_item_id = v_item.id
              AND r.start_time < v_end_time AND r.end_time > p_start_time
              AND (r.status IN ('confirmed', 'completed') OR (r.status = 'pending' AND r.hold_expires_at > now()))
        ), changes AS (
            SELECT starts AS instant, quantity AS delta FROM overlapping_allocations
            UNION ALL
            SELECT ends, -quantity FROM overlapping_allocations
        ), concurrent_use AS (
            SELECT sum(sum(delta)) OVER (ORDER BY instant) AS in_use
            FROM changes GROUP BY instant
        )
        SELECT coalesce(max(in_use), 0) INTO v_peak FROM concurrent_use;

        IF v_peak + v_entry.quantity > v_item.usable_quantity THEN
            RAISE EXCEPTION 'Selected equipment has insufficient stock.' USING ERRCODE = 'P0601';
        END IF;

        v_line_total := round(v_item.unit_price * v_entry.quantity *
            CASE WHEN v_item.pricing_mode = 'per_hour' THEN p_duration_minutes / 60.0 ELSE 1 END, 2);
        v_rental_total := v_rental_total + v_line_total;
        v_lines := v_lines || jsonb_build_object('equipment_item_id', v_item.id, 'name', v_item.name,
            'quantity', v_entry.quantity, 'pricing_mode', v_item.pricing_mode,
            'unit_price', v_item.unit_price, 'line_total', v_line_total);
    END LOOP;

    v_total_price := ROUND((v_court.hourly_rate * (p_duration_minutes::NUMERIC / 60.0)), 2) + v_rental_total;
    v_commission_amount := ROUND((v_total_price * v_commission_rate), 2);
    v_owner_gross_share := v_total_price - v_commission_amount;

    v_hold_minutes := LEAST(GREATEST(COALESCE(v_facility.hold_duration_minutes, 15), 5), 30);
    v_hold_expires_at := now() + (v_hold_minutes || ' minutes')::INTERVAL;

    v_reference_code := public.generate_booking_ref();
    v_time_slot_label := to_char(v_local_start, 'HH12:MI AM') || ' – ' || to_char(v_local_end, 'HH12:MI AM');
    v_reservation_id := gen_random_uuid();
    v_payment_id := gen_random_uuid();

    INSERT INTO public.reservations (
        id, facility_id, court_id, reference_code, customer_name, customer_phone, customer_email,
        booking_date, start_time, end_time, time_slot_label, duration_minutes, price, currency,
        status, hold_expires_at, created_at, updated_at
    ) VALUES (
        v_reservation_id, p_facility_id, p_court_id, v_reference_code, trim(p_customer_name),
        NULLIF(trim(p_customer_phone), ''), NULLIF(trim(p_customer_email), ''), p_booking_date,
        p_start_time, v_end_time, v_time_slot_label, p_duration_minutes, v_total_price,
        v_facility.currency, 'pending', v_hold_expires_at, now(), now()
    );

    INSERT INTO public.reservation_equipment_items (
        reservation_id, equipment_item_id, facility_id, name, quantity, pricing_mode, unit_price, line_total
    )
    SELECT v_reservation_id, x.equipment_item_id, p_facility_id, x.name, x.quantity,
           x.pricing_mode, x.unit_price, x.line_total
    FROM jsonb_to_recordset(v_lines) AS x(
        equipment_item_id uuid, name text, quantity int, pricing_mode text, unit_price numeric, line_total numeric
    );

    INSERT INTO public.payments (
        id, organization_id, facility_id, reservation_id, expected_amount, currency,
        commission_rate, commission_amount, owner_gross_share, status, provider_name,
        checkout_session_id, expires_at, verified_capture_evidence
    ) VALUES (
        v_payment_id, v_facility.organization_id, p_facility_id, v_reservation_id, v_total_price, 'PHP',
        v_commission_rate, v_commission_amount, v_owner_gross_share, 'pending', v_clean_provider,
        NULL, v_hold_expires_at,
        jsonb_build_object(
            'checkout_idempotency_key', v_clean_key,
            'hold_duration_minutes', v_hold_minutes,
            'reference_code', v_reference_code,
            'provider_name', v_clean_provider
        )
    );

    v_response := jsonb_build_object(
        'success', true,
        'reservation_id', v_reservation_id,
        'payment_id', v_payment_id,
        'reference_code', v_reference_code,
        'provider_name', v_clean_provider,
        'checkout_session_id', 'cs_pending_' || replace(v_payment_id::text, '-', ''),
        'expected_amount', v_total_price,
        'rental_total', v_rental_total,
        'rental_items', v_lines,
        'currency', 'PHP',
        'commission_rate', v_commission_rate,
        'commission_amount', v_commission_amount,
        'owner_gross_share', v_owner_gross_share,
        'hold_expires_at', v_hold_expires_at,
        'time_slot_label', v_time_slot_label,
        'court_name', v_court.name
    );

    INSERT INTO public.booking_idempotency_keys (
        idempotency_key, request_fingerprint, status, facility_id, court_id, booking_date,
        start_time, reservation_id, response_payload, created_at, expires_at
    ) VALUES (
        v_clean_key, v_fingerprint, 'completed', p_facility_id, p_court_id, p_booking_date,
        p_start_time, v_reservation_id, v_response, now(), now() + INTERVAL '24 hours'
    )
    ON CONFLICT (idempotency_key) DO UPDATE
    SET response_payload = EXCLUDED.response_payload,
        reservation_id = EXCLUDED.reservation_id,
        status = 'completed';

    RETURN v_response;
EXCEPTION
    WHEN exclusion_violation THEN
        RAISE EXCEPTION 'Target court slot is already reserved or held for checkout by another customer.';
END;
$$;

CREATE OR REPLACE FUNCTION public.bind_provider_checkout_session(
    p_payment_id UUID,
    p_reservation_id UUID,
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
        RAISE EXCEPTION 'Idempotency key is required for checkout session binding.';
    END IF;

    v_clean_provider := lower(trim(COALESCE(p_provider_name, '')));
    IF v_clean_provider NOT IN ('paymongo', 'hitpay', 'xendit', 'manual_test') THEN
        RAISE EXCEPTION 'Unsupported payment provider "%" for checkout binding.', p_provider_name;
    END IF;

    v_clean_session_id := NULLIF(trim(COALESCE(p_checkout_session_id, '')), '');
    IF v_clean_session_id IS NULL OR length(v_clean_session_id) < 8 THEN
        RAISE EXCEPTION 'Valid provider checkout_session_id is required for binding.';
    END IF;

    IF v_clean_session_id ~ '^cs_pending_' THEN
        RAISE EXCEPTION 'Pending placeholder checkout_session_id cannot be bound as an authoritative provider session.';
    END IF;

    IF v_clean_provider = 'paymongo' AND v_clean_session_id !~ '^cs_' THEN
        RAISE EXCEPTION 'Invalid PayMongo checkout session ID format. Must begin with "cs_".';
    END IF;

    IF v_clean_provider = 'hitpay' THEN
        IF v_clean_session_id ~ '^cs_(manual|sandbox|demo)_' OR v_clean_session_id ~ '\s' THEN
            RAISE EXCEPTION 'Invalid HitPay payment request ID format "%".', v_clean_session_id;
        END IF;
        IF p_checkout_url IS NOT NULL AND p_checkout_url !~* '^https://([a-z0-9-]+\.)*sandbox\.hit-pay\.com/' THEN
            RAISE EXCEPTION 'HitPay Stage 2 checkout URL must belong to sandbox.hit-pay.com.';
        END IF;
    END IF;

    SELECT * INTO v_payment
    FROM public.payments
    WHERE id = p_payment_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Payment record % not found for checkout binding.', p_payment_id;
    END IF;

    IF v_payment.reservation_id != p_reservation_id THEN
        RAISE EXCEPTION 'Mismatched reservation: Payment % does not belong to reservation %.', p_payment_id, p_reservation_id;
    END IF;

    IF v_payment.provider_name IS DISTINCT FROM v_clean_provider THEN
        RAISE EXCEPTION 'Provider mismatch: Payment % is initialized for provider "%", cannot bind provider "%".',
            p_payment_id, v_payment.provider_name, v_clean_provider;
    END IF;

    IF v_payment.status != 'pending' THEN
        RAISE EXCEPTION 'Payment % is in status "%"; can only bind provider checkout sessions to pending payments.',
            p_payment_id, v_payment.status;
    END IF;

    IF v_payment.expires_at <= now() THEN
        RAISE EXCEPTION 'Cannot bind checkout session: Booking hold has already expired.';
    END IF;

    IF v_payment.checkout_session_id = v_clean_session_id THEN
        RETURN jsonb_build_object(
            'success', true,
            'payment_id', v_payment.id,
            'reservation_id', p_reservation_id,
            'provider_name', v_clean_provider,
            'checkout_session_id', v_clean_session_id,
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
        verified_capture_evidence = verified_capture_evidence || jsonb_build_object(
            'checkout_url', p_checkout_url,
            'bound_at', now(),
            'binding_idempotency_key', v_clean_key,
            'binding_metadata', p_metadata
        ),
        updated_at = now()
    WHERE id = v_payment.id;

    UPDATE public.booking_idempotency_keys
    SET response_payload = response_payload || jsonb_build_object(
        'provider_name', v_clean_provider,
        'checkout_session_id', v_clean_session_id,
        'checkout_url', p_checkout_url
    )
    WHERE reservation_id = p_reservation_id;

    RETURN jsonb_build_object(
        'success', true,
        'payment_id', v_payment.id,
        'reservation_id', p_reservation_id,
        'provider_name', v_clean_provider,
        'checkout_session_id', v_clean_session_id,
        'checkout_url', p_checkout_url,
        'status', 'bound'
    );
END;
$$;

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

        v_trusted_session_id := NULLIF(trim(COALESCE(
            v_webhook.payload->>'payment_request_id',
            v_webhook.payload->'payment_request'->>'id',
            CASE WHEN v_webhook.event_type = 'payment_request.completed' THEN v_webhook.payload->>'id' ELSE NULL END,
            v_webhook.payload->>'checkout_session_id',
            ''
        )), '');

        v_trusted_payment_id := NULLIF(trim(COALESCE(
            v_webhook.payload->>'payment_id',
            v_webhook.payload->>'provider_payment_id',
            v_webhook.payload->'payments'->0->>'id',
            v_webhook.payload->>'id',
            ''
        )), '');

        IF v_webhook.payload ? 'captured_amount' THEN
            v_trusted_amount := ROUND((v_webhook.payload->>'captured_amount')::NUMERIC, 2);
        ELSIF v_webhook.payload ? 'amount' THEN
            v_trusted_amount := ROUND((v_webhook.payload->>'amount')::NUMERIC, 2);
        END IF;

        v_trusted_currency := upper(NULLIF(trim(COALESCE(
            v_webhook.payload->>'currency',
            ''
        )), ''));

        v_trusted_status := lower(NULLIF(trim(COALESCE(
            v_webhook.payload->>'status',
            ''
        )), ''));

        v_trusted_ref_code := NULLIF(trim(COALESCE(
            p_metadata->>'reference_number',
            v_webhook.payload->>'reference_number',
            v_webhook.payload->'payment_request'->>'reference_number',
            ''
        )), '');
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
            verified_capture_evidence = verified_capture_evidence || jsonb_build_object(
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
            verified_capture_evidence = verified_capture_evidence || jsonb_build_object(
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
            verified_capture_evidence = verified_capture_evidence || jsonb_build_object(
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

CREATE OR REPLACE FUNCTION public.process_settlement_clearing(
    p_batch_id UUID,
    p_organization_id UUID,
    p_facility_id UUID,
    p_net_amount NUMERIC(10, 2),
    p_provider_batch_id TEXT,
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
    v_clean_provider_batch_id TEXT;
    v_batch RECORD;
    v_journal_res JSONB;
    v_items_summary RECORD;
    v_cleared_amount NUMERIC(10, 2);
    v_existing_tx RECORD;
BEGIN
    IF p_batch_id IS NULL THEN
        RAISE EXCEPTION 'p_batch_id is strictly required for settlement clearing.';
    END IF;

    IF p_organization_id IS NULL OR p_facility_id IS NULL THEN
        RAISE EXCEPTION 'Both p_organization_id and p_facility_id are required.';
    END IF;

    v_clean_key := NULLIF(trim(COALESCE(p_idempotency_key, '')), '');
    IF v_clean_key IS NULL THEN
        RAISE EXCEPTION 'Idempotency key is required for settlement clearing.';
    END IF;

    v_clean_provider_batch_id := NULLIF(trim(COALESCE(p_provider_batch_id, '')), '');
    IF v_clean_provider_batch_id IS NULL THEN
        RAISE EXCEPTION 'p_provider_batch_id is required.';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM public.facilities
        WHERE id = p_facility_id AND organization_id = p_organization_id
    ) THEN
        RAISE EXCEPTION 'Facility % does not belong to organization %.', p_facility_id, p_organization_id;
    END IF;

    SELECT * INTO v_batch
    FROM public.settlement_batches
    WHERE id = p_batch_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Settlement batch ID % not found.', p_batch_id;
    END IF;

    IF v_batch.provider_batch_id != v_clean_provider_batch_id THEN
        RAISE EXCEPTION 'Provider batch ID mismatch: Batch contains "%", but caller passed "%".',
            v_batch.provider_batch_id, v_clean_provider_batch_id;
    END IF;

    IF v_batch.verified_at IS NULL THEN
        RAISE EXCEPTION 'Unverified settlement batch: Batch % lacks authoritative provider settlement confirmation (verified_at IS NULL).',
            p_batch_id;
    END IF;

    IF v_batch.status = 'reconciled' THEN
        SELECT id INTO v_existing_tx
        FROM public.financial_transactions
        WHERE idempotency_key = v_clean_key
          AND transaction_type IN ('funds_cleared_to_available', 'funds_cleared');

        IF FOUND THEN
            RETURN jsonb_build_object(
                'success', true,
                'batch_id', p_batch_id,
                'status', 'already_cleared',
                'idempotent_replayed', true
            );
        END IF;

        RAISE EXCEPTION 'Settlement batch % has already been completely reconciled and cleared.', p_batch_id;
    END IF;

    SELECT
        COUNT(*) as item_count,
        COALESCE(SUM(net_settled_amount), 0.00) as verified_net_amount,
        COALESCE(SUM(gross_amount), 0.00) as verified_gross_amount,
        COALESCE(SUM(provider_fee_amount), 0.00) as verified_fee_amount,
        COUNT(*) FILTER (WHERE settlement_status != 'matched') as invalid_status_count,
        COUNT(*) FILTER (WHERE journal_transaction_id IS NOT NULL) as already_cleared_count,
        COUNT(*) FILTER (WHERE organization_id != p_organization_id OR facility_id != p_facility_id) as wrong_tenant_count
    INTO v_items_summary
    FROM public.settlement_items
    WHERE batch_id = p_batch_id;

    IF v_items_summary.item_count = 0 THEN
        RAISE EXCEPTION 'Settlement batch % contains zero settlement items for organization % and facility %.',
            p_batch_id, p_organization_id, p_facility_id;
    END IF;

    IF v_items_summary.wrong_tenant_count > 0 THEN
        RAISE EXCEPTION 'Cross-tenant settlement violation: Batch % contains % items belonging to another organization or facility.',
            p_batch_id, v_items_summary.wrong_tenant_count;
    END IF;

    IF v_items_summary.invalid_status_count > 0 THEN
        RAISE EXCEPTION 'Settlement batch contains % items with unmatched, missing, or disputed status.',
            v_items_summary.invalid_status_count;
    END IF;

    IF v_items_summary.already_cleared_count > 0 THEN
        RAISE EXCEPTION 'Settlement batch contains % items that have already been cleared.',
            v_items_summary.already_cleared_count;
    END IF;

    IF (v_batch.total_gross_amount - v_batch.total_fee_amount) != v_batch.total_net_amount THEN
        RAISE EXCEPTION 'Settlement batch accounting invariant violation: gross (₱%) - fee (₱%) != net (₱%).',
            v_batch.total_gross_amount, v_batch.total_fee_amount, v_batch.total_net_amount;
    END IF;

    IF v_items_summary.verified_gross_amount != v_batch.total_gross_amount THEN
        RAISE EXCEPTION 'Settlement batch gross total mismatch: Batch header ₱% != items total ₱%.',
            v_batch.total_gross_amount, v_items_summary.verified_gross_amount;
    END IF;

    IF v_items_summary.verified_net_amount != v_batch.total_net_amount THEN
        RAISE EXCEPTION 'Settlement batch net total mismatch: Batch header ₱% != items total ₱%.',
            v_batch.total_net_amount, v_items_summary.verified_net_amount;
    END IF;

    IF v_items_summary.verified_fee_amount != v_batch.total_fee_amount THEN
        RAISE EXCEPTION 'Settlement batch fee total mismatch: Batch header ₱% != items total ₱%.',
            v_batch.total_fee_amount, v_items_summary.verified_fee_amount;
    END IF;

    IF EXISTS (
        SELECT 1
        FROM public.settlement_items si
        LEFT JOIN public.payments p ON p.id = si.payment_id
        WHERE si.batch_id = p_batch_id
          AND (
              p.id IS NULL
              OR p.status NOT IN ('captured', 'partially_refunded')
              OR p.organization_id != si.organization_id
              OR p.facility_id != si.facility_id
              OR p.provider_payment_id IS DISTINCT FROM si.provider_payment_id
              OR p.captured_amount != si.gross_amount
          )
    ) THEN
        RAISE EXCEPTION 'Settlement item reconciliation failed: One or more items do not match a captured payment for this tenant.';
    END IF;

    IF p_net_amount IS NOT NULL AND p_net_amount != v_items_summary.verified_net_amount THEN
        RAISE EXCEPTION 'Settlement amount mismatch: Caller requested ₱%, but verified matched batch items total ₱%.',
            p_net_amount, v_items_summary.verified_net_amount;
    END IF;

    v_cleared_amount := v_items_summary.verified_net_amount;

    v_journal_res := public.post_funds_cleared_event(
        p_organization_id,
        p_facility_id,
        v_cleared_amount,
        v_clean_provider_batch_id,
        v_clean_key,
        p_metadata || jsonb_build_object(
            'batch_id', p_batch_id,
            'item_count', v_items_summary.item_count,
            'verified_net_amount', v_cleared_amount
        )
    );

    UPDATE public.settlement_items
    SET journal_transaction_id = (v_journal_res->>'transaction_id')::UUID,
        reconciled_at = now()
    WHERE batch_id = p_batch_id
      AND organization_id = p_organization_id
      AND facility_id = p_facility_id;

    IF NOT EXISTS (
        SELECT 1 FROM public.settlement_items
        WHERE batch_id = p_batch_id AND journal_transaction_id IS NULL
    ) THEN
        UPDATE public.settlement_batches
        SET status = 'reconciled',
            reconciled_at = now(),
            updated_at = now()
        WHERE id = p_batch_id;
    END IF;

    RETURN jsonb_build_object(
        'success', true,
        'batch_id', p_batch_id,
        'organization_id', p_organization_id,
        'facility_id', p_facility_id,
        'net_amount', v_cleared_amount,
        'item_count', v_items_summary.item_count,
        'journal_transaction_id', v_journal_res->>'transaction_id'
    );
END;
$$;

CREATE OR REPLACE FUNCTION public.request_owner_payout(
    p_organization_id UUID,
    p_payout_method_id UUID,
    p_amount NUMERIC(10, 2),
    p_idempotency_key TEXT,
    p_metadata JSONB DEFAULT '{}'::jsonb
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_caller_id UUID;
    v_active_role TEXT;
    v_clean_key TEXT;
    v_method RECORD;
    v_payout_id UUID;
    v_journal_res JSONB;
BEGIN
    v_clean_key := NULLIF(trim(COALESCE(p_idempotency_key, '')), '');
    IF v_clean_key IS NULL THEN
        RAISE EXCEPTION 'Idempotency key is required for payout request.';
    END IF;

    IF p_amount IS NULL OR p_amount <= 0.00 THEN
        RAISE EXCEPTION 'Payout amount must be strictly positive. Got: ₱%', p_amount;
    END IF;

    v_active_role := NULLIF(current_setting('role', true), 'none');
    v_caller_id := auth.uid();

    IF v_active_role = 'anon' OR current_setting('request.jwt.claim.role', true) = 'anon' THEN
        RAISE EXCEPTION 'Access denied: Anonymous clients cannot request payouts.';
    END IF;

    IF v_caller_id IS NOT NULL THEN
        IF NOT EXISTS (
            SELECT 1 FROM public.organization_members
            WHERE organization_id = p_organization_id
              AND user_id = v_caller_id
              AND role IN ('owner', 'admin')
        ) THEN
            RAISE EXCEPTION 'Access denied: Only organization owners and admins can request payouts.';
        END IF;
    ELSIF COALESCE(v_active_role, '') = 'authenticated' THEN
        RAISE EXCEPTION 'Access denied: Authenticated session missing verified caller identity.';
    END IF;

    SELECT * INTO v_method
    FROM public.payout_methods
    WHERE id = p_payout_method_id
      AND organization_id = p_organization_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Payout method % not found for organization %.', p_payout_method_id, p_organization_id;
    END IF;

    IF NOT v_method.is_active THEN
        RAISE EXCEPTION 'Payout method % is disabled.', p_payout_method_id;
    END IF;

    IF v_method.verification_status != 'verified' THEN
        RAISE EXCEPTION 'Payout method % is not verified (status: %).', p_payout_method_id, v_method.verification_status;
    END IF;

    v_payout_id := gen_random_uuid();
    INSERT INTO public.payouts (
        id,
        organization_id,
        payout_method_id,
        amount,
        currency,
        status
    ) VALUES (
        v_payout_id,
        p_organization_id,
        p_payout_method_id,
        p_amount,
        'PHP',
        'pending_request'
    );

    v_journal_res := public.post_payout_reserve_event(
        p_organization_id,
        v_payout_id,
        p_amount,
        v_clean_key,
        p_metadata || jsonb_build_object(
            'payout_method_id', p_payout_method_id,
            'payout_id', v_payout_id
        )
    );

    UPDATE public.payouts
    SET status = 'approved_reserved',
        journal_reserve_tx_id = (v_journal_res->>'transaction_id')::UUID,
        reserved_at = now(),
        updated_at = now()
    WHERE id = v_payout_id;

    RETURN jsonb_build_object(
        'success', true,
        'payout_id', v_payout_id,
        'organization_id', p_organization_id,
        'amount', p_amount,
        'status', 'approved_reserved',
        'journal_transaction_id', v_journal_res->>'transaction_id'
    );
END;
$$;

COMMENT ON FUNCTION public.request_owner_payout IS 'Validates owner payout request, locks funds in Account 2015 reserve, and advances payout to approved_reserved.';


CREATE OR REPLACE FUNCTION public.confirm_owner_payout_disbursement(
    p_payout_id UUID,
    p_provider_reference TEXT,
    p_disbursement_evidence JSONB,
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
    v_clean_ref TEXT;
    v_payout RECORD;
    v_journal_res JSONB;
    v_evidence_status TEXT;
    v_webhook_event_id UUID;
    v_webhook RECORD;
    v_trusted_ref TEXT;
    v_trusted_amount NUMERIC(10, 2);
BEGIN
    v_clean_key := NULLIF(trim(COALESCE(p_idempotency_key, '')), '');
    IF v_clean_key IS NULL THEN
        RAISE EXCEPTION 'Idempotency key is required for payout disbursement confirmation.';
    END IF;

    v_clean_ref := NULLIF(trim(COALESCE(p_provider_reference, '')), '');
    IF v_clean_ref IS NULL OR length(v_clean_ref) < 8 THEN
        RAISE EXCEPTION 'Authoritative provider_reference (min 8 chars) is required.';
    END IF;

    IF p_disbursement_evidence IS NULL OR p_disbursement_evidence = '{}'::jsonb THEN
        RAISE EXCEPTION 'Authoritative provider disbursement confirmation evidence is required to disburse owner payout.';
    END IF;

    BEGIN
        v_webhook_event_id := NULLIF(trim(COALESCE(p_disbursement_evidence->>'webhook_event_id', '')), '')::UUID;
    EXCEPTION WHEN OTHERS THEN
        v_webhook_event_id := NULL;
    END;

    IF v_webhook_event_id IS NULL THEN
        RAISE EXCEPTION 'Authoritative verified webhook_event_id is required in disbursement evidence. Caller-supplied status JSON is not accepted.';
    END IF;

    SELECT * INTO v_webhook
    FROM public.provider_webhook_events
    WHERE id = v_webhook_event_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Referenced payout webhook event ID % does not exist in inbox.', v_webhook_event_id;
    END IF;

    IF v_webhook.signature_verification_status != 'verified' THEN
        RAISE EXCEPTION 'Security rejection: Payout webhook event % has unverified signature status ("%").',
            v_webhook_event_id, v_webhook.signature_verification_status;
    END IF;

    IF v_webhook.event_type NOT IN ('payout.paid', 'payout.succeeded', 'transfer.paid') THEN
        RAISE EXCEPTION 'Unsupported payout disbursement webhook event type: "%".', v_webhook.event_type;
    END IF;

    v_trusted_ref := NULLIF(trim(COALESCE(
        v_webhook.payload->'data'->>'id',
        v_webhook.payload->>'provider_reference',
        v_webhook.payload->>'provider_payout_id',
        ''
    )), '');

    IF v_trusted_ref IS NULL OR v_trusted_ref != v_clean_ref THEN
        RAISE EXCEPTION 'Evidence mismatch: Webhook provider_reference ("%") does not match parameter ("%").',
            COALESCE(v_trusted_ref, 'NULL'), v_clean_ref;
    END IF;

    v_evidence_status := lower(NULLIF(trim(COALESCE(
        v_webhook.payload->'data'->'attributes'->>'status',
        v_webhook.payload->>'disbursement_status',
        v_webhook.payload->>'status',
        ''
    )), ''));

    IF v_evidence_status IS NULL OR v_evidence_status NOT IN ('succeeded', 'paid', 'completed', 'sent') THEN
        RAISE EXCEPTION 'Unconfirmed disbursement evidence: Webhook status "%" is not terminal succeeded.',
            COALESCE(v_evidence_status, 'NULL');
    END IF;

    SELECT * INTO v_payout
    FROM public.payouts
    WHERE id = p_payout_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Payout ID % not found.', p_payout_id;
    END IF;

    IF v_payout.status = 'paid' AND v_payout.provider_payout_id = v_clean_ref THEN
        RETURN jsonb_build_object(
            'success', true,
            'payout_id', p_payout_id,
            'status', 'paid',
            'idempotent_replayed', true
        );
    END IF;

    IF v_webhook.processing_state = 'processed' THEN
        RAISE EXCEPTION 'Security rejection: Payout webhook event % has already been processed and cannot be reused.',
            v_webhook_event_id;
    END IF;

    DECLARE
        v_ev_org_id TEXT;
        v_ev_currency TEXT;
        v_ev_destination TEXT;
    BEGIN
        v_ev_org_id := NULLIF(trim(COALESCE(
            v_webhook.payload->'data'->'attributes'->'metadata'->>'organization_id',
            v_webhook.payload->'metadata'->>'organization_id',
            v_webhook.payload->>'organization_id',
            ''
        )), '');
        IF v_ev_org_id IS NULL OR v_ev_org_id::uuid != v_payout.organization_id THEN
            RAISE EXCEPTION 'Evidence mismatch: Missing or mismatched organization ("%") for payout ("%").',
                COALESCE(v_ev_org_id, 'NULL'), v_payout.organization_id;
        END IF;

        v_ev_currency := upper(NULLIF(trim(COALESCE(
            v_webhook.payload->'data'->'attributes'->>'currency',
            v_webhook.payload->>'currency',
            ''
        )), ''));
        IF v_ev_currency IS NULL OR v_ev_currency != v_payout.currency THEN
            RAISE EXCEPTION 'Evidence mismatch: Missing or mismatched currency ("%") for payout ("%").',
                COALESCE(v_ev_currency, 'NULL'), v_payout.currency;
        END IF;

        v_ev_destination := NULLIF(trim(COALESCE(
            v_webhook.payload->'data'->'attributes'->>'destination',
            v_webhook.payload->>'payout_method_id',
            v_webhook.payload->>'destination',
            ''
        )), '');
        IF v_ev_destination IS NULL OR v_ev_destination::uuid != v_payout.payout_method_id THEN
            RAISE EXCEPTION 'Evidence mismatch: Missing or mismatched payout destination ("%") for payout ("%").',
                COALESCE(v_ev_destination, 'NULL'), v_payout.payout_method_id;
        END IF;
    END;

    UPDATE public.provider_webhook_events
    SET processing_state = 'processed',
        processed_at = now()
    WHERE id = v_webhook_event_id;

    IF v_webhook.payload->'data'->'attributes' ? 'amount' THEN
        v_trusted_amount := ((v_webhook.payload->'data'->'attributes'->>'amount')::NUMERIC / 100.00);
    ELSIF v_webhook.payload ? 'amount' THEN
        IF (v_webhook.payload->>'amount')::NUMERIC >= 10000 THEN
            v_trusted_amount := ((v_webhook.payload->>'amount')::NUMERIC / 100.00);
        ELSE
            v_trusted_amount := (v_webhook.payload->>'amount')::NUMERIC;
        END IF;
    END IF;

    IF v_trusted_amount IS NULL OR v_trusted_amount != v_payout.amount THEN
        RAISE EXCEPTION 'Evidence mismatch: Webhook payout amount (₱%) does not match payout record amount (₱%).',
            v_trusted_amount, v_payout.amount;
    END IF;

    IF v_payout.status NOT IN ('approved_reserved', 'submitted_to_provider') THEN
        RAISE EXCEPTION 'Cannot disburse payout %: Current status is "%". Only reserved or submitted payouts can be disbursed.',
            p_payout_id, v_payout.status;
    END IF;

    IF v_payout.status = 'approved_reserved' THEN
        UPDATE public.payouts
        SET status = 'submitted_to_provider',
            provider_payout_id = v_clean_ref,
            submitted_at = now(),
            updated_at = now()
        WHERE id = p_payout_id;
    END IF;

    v_journal_res := public.post_payout_disbursement_event(
        v_payout.organization_id,
        p_payout_id,
        v_payout.amount,
        v_clean_key,
        p_metadata || jsonb_build_object(
            'provider_reference', v_clean_ref,
            'evidence', p_disbursement_evidence
        )
    );

    UPDATE public.payouts
    SET status = 'paid',
        provider_payout_id = v_clean_ref,
        journal_terminal_tx_id = (v_journal_res->>'transaction_id')::UUID,
        completed_at = now(),
        updated_at = now()
    WHERE id = p_payout_id;

    RETURN jsonb_build_object(
        'success', true,
        'payout_id', p_payout_id,
        'status', 'paid',
        'provider_payout_id', v_clean_ref,
        'journal_transaction_id', v_journal_res->>'transaction_id'
    );
END;
$$;

COMMENT ON FUNCTION public.confirm_owner_payout_disbursement IS 'Confirms provider disbursement with authoritative evidence and completes double-entry cash payout.';


CREATE OR REPLACE FUNCTION public.fail_owner_payout_release(
    p_payout_id UUID,
    p_failure_reason TEXT,
    p_failure_evidence JSONB,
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
    v_clean_reason TEXT;
    v_payout RECORD;
    v_journal_res JSONB;
    v_webhook_event_id UUID;
    v_webhook RECORD;
    v_failure_status TEXT;
BEGIN
    v_clean_key := NULLIF(trim(COALESCE(p_idempotency_key, '')), '');
    IF v_clean_key IS NULL THEN
        RAISE EXCEPTION 'Idempotency key is required for payout failure release.';
    END IF;

    v_clean_reason := NULLIF(trim(COALESCE(p_failure_reason, '')), '');
    IF v_clean_reason IS NULL OR length(v_clean_reason) < 5 THEN
        RAISE EXCEPTION 'A descriptive failure_reason (min 5 chars) is required.';
    END IF;

    IF p_failure_evidence IS NULL OR p_failure_evidence = '{}'::jsonb THEN
        RAISE EXCEPTION 'Authoritative provider failure evidence is required to release reserved payout funds.';
    END IF;

    BEGIN
        v_webhook_event_id := NULLIF(trim(COALESCE(p_failure_evidence->>'webhook_event_id', '')), '')::UUID;
    EXCEPTION WHEN OTHERS THEN
        v_webhook_event_id := NULL;
    END;

    IF v_webhook_event_id IS NULL THEN
        RAISE EXCEPTION 'Authoritative verified webhook_event_id is required in payout failure evidence. Caller-supplied status JSON is not accepted.';
    END IF;

    SELECT * INTO v_webhook
    FROM public.provider_webhook_events
    WHERE id = v_webhook_event_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Referenced payout failure webhook event ID % does not exist in inbox.', v_webhook_event_id;
    END IF;

    IF v_webhook.signature_verification_status != 'verified' THEN
        RAISE EXCEPTION 'Security rejection: Payout failure webhook event % has unverified signature status ("%").',
            v_webhook_event_id, v_webhook.signature_verification_status;
    END IF;

    IF v_webhook.processing_state = 'processed' THEN
        RAISE EXCEPTION 'Security rejection: Payout failure webhook event % has already been processed and cannot be reused.',
            v_webhook_event_id;
    END IF;

    IF v_webhook.event_type NOT IN ('payout.failed', 'transfer.failed') THEN
        RAISE EXCEPTION 'Unsupported payout failure webhook event type: "%".', v_webhook.event_type;
    END IF;

    v_failure_status := lower(NULLIF(trim(COALESCE(
        v_webhook.payload->'data'->'attributes'->>'status',
        v_webhook.payload->>'provider_status',
        v_webhook.payload->>'status',
        ''
    )), ''));

    IF v_failure_status != 'failed' AND NOT (v_webhook.payload ? 'failure_code' OR (v_webhook.payload->'data'->'attributes' ? 'failure_code')) THEN
        RAISE EXCEPTION 'Authoritative provider failure webhook must contain failed status or failure_code.';
    END IF;

    SELECT * INTO v_payout
    FROM public.payouts
    WHERE id = p_payout_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Payout ID % not found.', p_payout_id;
    END IF;

    IF v_payout.status = 'failed' THEN
        RETURN jsonb_build_object(
            'success', true,
            'payout_id', v_payout.id,
            'status', 'failed',
            'idempotent_replayed', true
        );
    END IF;

    DECLARE
        v_ev_payout_id TEXT;
        v_ev_org_id TEXT;
        v_ev_currency TEXT;
        v_ev_destination TEXT;
    BEGIN
        v_ev_payout_id := NULLIF(trim(COALESCE(
            v_webhook.payload->'data'->>'id',
            v_webhook.payload->>'provider_payout_id',
            v_webhook.payload->>'provider_reference',
            ''
        )), '');
        IF v_ev_payout_id IS NULL OR (v_payout.provider_payout_id IS NOT NULL AND v_ev_payout_id != v_payout.provider_payout_id) THEN
            RAISE EXCEPTION 'Evidence mismatch: Missing or mismatched provider payout ID ("%") for payout ("%").',
                COALESCE(v_ev_payout_id, 'NULL'), COALESCE(v_payout.provider_payout_id, 'NULL');
        END IF;

        v_ev_org_id := NULLIF(trim(COALESCE(
            v_webhook.payload->'data'->'attributes'->'metadata'->>'organization_id',
            v_webhook.payload->'metadata'->>'organization_id',
            v_webhook.payload->>'organization_id',
            ''
        )), '');
        IF v_ev_org_id IS NULL OR v_ev_org_id::uuid != v_payout.organization_id THEN
            RAISE EXCEPTION 'Evidence mismatch: Missing or mismatched organization ("%") for payout ("%").',
                COALESCE(v_ev_org_id, 'NULL'), v_payout.organization_id;
        END IF;

        v_ev_currency := upper(NULLIF(trim(COALESCE(
            v_webhook.payload->'data'->'attributes'->>'currency',
            v_webhook.payload->>'currency',
            ''
        )), ''));
        IF v_ev_currency IS NULL OR v_ev_currency != v_payout.currency THEN
            RAISE EXCEPTION 'Evidence mismatch: Missing or mismatched currency ("%") for payout ("%").',
                COALESCE(v_ev_currency, 'NULL'), v_payout.currency;
        END IF;

        v_ev_destination := NULLIF(trim(COALESCE(
            v_webhook.payload->'data'->'attributes'->>'destination',
            v_webhook.payload->>'payout_method_id',
            v_webhook.payload->>'destination',
            ''
        )), '');
        IF v_ev_destination IS NULL OR v_ev_destination::uuid != v_payout.payout_method_id THEN
            RAISE EXCEPTION 'Evidence mismatch: Missing or mismatched payout destination ("%") for payout ("%").',
                COALESCE(v_ev_destination, 'NULL'), v_payout.payout_method_id;
        END IF;
    END;

    UPDATE public.provider_webhook_events
    SET processing_state = 'processed',
        processed_at = now()
    WHERE id = v_webhook_event_id;

    IF v_payout.status NOT IN ('approved_reserved', 'submitted_to_provider') THEN
        RAISE EXCEPTION 'Cannot fail payout %: Current status is "%". Only reserved or submitted payouts can be failed.',
            p_payout_id, v_payout.status;
    END IF;

    v_journal_res := public.post_payout_failed_release_event(
        v_payout.organization_id,
        p_payout_id,
        v_payout.amount,
        v_clean_key,
        p_metadata || jsonb_build_object(
            'failure_reason', v_clean_reason,
            'evidence', p_failure_evidence
        )
    );

    UPDATE public.payouts
    SET status = 'failed',
        failure_reason = v_clean_reason,
        journal_terminal_tx_id = (v_journal_res->>'transaction_id')::UUID,
        failed_at = now(),
        updated_at = now()
    WHERE id = p_payout_id;

    RETURN jsonb_build_object(
        'success', true,
        'payout_id', p_payout_id,
        'status', 'failed',
        'failure_reason', v_clean_reason,
        'journal_transaction_id', v_journal_res->>'transaction_id'
    );
END;
$$;

COMMENT ON FUNCTION public.fail_owner_payout_release IS 'Releases reserved funds back to available balance upon verified provider payout failure.';


-- ==============================================================================
-- 5. Security Invoker Audit Views & Read-Only Reconciliation Engine (005d + 005b1)
-- ==============================================================================

CREATE OR REPLACE VIEW public.v_transaction_double_entry_audit
WITH (security_invoker = true)
AS
SELECT
    ft.id AS transaction_id,
    ft.transaction_number,
    ft.organization_id,
    ft.facility_id,
    ft.transaction_type,
    ft.reference_id,
    ft.idempotency_key,
    ft.created_at,
    COALESCE(count(le.id), 0)::INT AS entry_count,
    COALESCE(round(sum(CASE WHEN le.entry_direction = 'DEBIT' THEN le.amount ELSE 0.00 END), 2), 0.00) AS total_debits,
    COALESCE(round(sum(CASE WHEN le.entry_direction = 'CREDIT' THEN le.amount ELSE 0.00 END), 2), 0.00) AS total_credits,
    COALESCE(round(sum(CASE WHEN le.entry_direction = 'DEBIT' THEN le.amount ELSE -le.amount END), 2), 0.00) AS net_imbalance,
    CASE
        WHEN count(le.id) = 0 THEN false
        WHEN round(sum(CASE WHEN le.entry_direction = 'DEBIT' THEN le.amount ELSE 0.00 END), 2) <= 0.00 THEN false
        WHEN round(sum(CASE WHEN le.entry_direction = 'DEBIT' THEN le.amount ELSE -le.amount END), 2) = 0.00 THEN true
        ELSE false
    END AS is_balanced
FROM public.financial_transactions ft
LEFT JOIN public.ledger_entries le ON le.transaction_id = ft.id
WHERE (
    (
        session_user IN ('postgres', 'supabase_admin') AND
        COALESCE(NULLIF(current_setting('role', true), 'none'), '') = '' AND
        COALESCE(NULLIF(current_setting('request.jwt.claim.role', true), ''), '') = '' AND
        auth.uid() IS NULL
    ) OR
    (
        current_setting('role', true) = 'service_role' AND
        current_setting('request.jwt.claim.role', true) = 'service_role' AND
        session_user IN ('authenticator', 'postgres', 'supabase_admin')
    ) OR
    (
        auth.uid() IS NOT NULL AND
        EXISTS (
            SELECT 1 FROM public.organization_members om
            WHERE om.organization_id = ft.organization_id
              AND om.user_id = auth.uid()
              AND om.role IN ('owner', 'admin')
        )
    )
)
GROUP BY ft.id, ft.transaction_number, ft.organization_id, ft.facility_id,
         ft.transaction_type, ft.reference_id, ft.idempotency_key, ft.created_at;

COMMENT ON VIEW public.v_transaction_double_entry_audit IS 'Audit view calculating debit and credit totals and balance status for each financial transaction.';

CREATE OR REPLACE VIEW public.v_payment_commission_audit
WITH (security_invoker = true)
AS
SELECT
    p.id AS payment_id,
    p.organization_id,
    p.facility_id,
    p.reservation_id,
    p.status AS payment_status,
    p.provider_name,
    p.provider_payment_id,
    p.expected_amount,
    p.commission_rate,
    p.commission_amount,
    p.owner_gross_share,
    p.captured_amount,
    p.refunded_amount,
    round(p.expected_amount * p.commission_rate, 2) AS calculated_commission_amount,
    p.expected_amount - round(p.expected_amount * p.commission_rate, 2) AS calculated_owner_share,
    (p.commission_rate = 0.0500) AS is_standard_rate,
    (p.expected_amount = round(p.commission_amount + p.owner_gross_share, 2)) AS is_split_conserved,
    (p.commission_amount = round(p.expected_amount * p.commission_rate, 2)) AS is_commission_accurate,
    (p.owner_gross_share = round(p.expected_amount - (p.expected_amount * p.commission_rate), 2)) AS is_owner_share_accurate,
    (p.refunded_amount <= p.captured_amount) AS is_refund_within_bounds,
    p.created_at,
    p.captured_at
FROM public.payments p
WHERE (
    (
        session_user IN ('postgres', 'supabase_admin') AND
        COALESCE(NULLIF(current_setting('role', true), 'none'), '') = '' AND
        COALESCE(NULLIF(current_setting('request.jwt.claim.role', true), ''), '') = '' AND
        auth.uid() IS NULL
    ) OR
    (
        current_setting('role', true) = 'service_role' AND
        current_setting('request.jwt.claim.role', true) = 'service_role' AND
        session_user IN ('authenticator', 'postgres', 'supabase_admin')
    ) OR
    (
        auth.uid() IS NOT NULL AND
        EXISTS (
            SELECT 1 FROM public.organization_members om
            WHERE om.organization_id = p.organization_id
              AND om.user_id = auth.uid()
              AND om.role IN ('owner', 'admin')
        )
    )
);

COMMENT ON VIEW public.v_payment_commission_audit IS 'Audit view checking 5% commission calculation, owner share conservation, and refund bounds on payment records for authorized owners and admins.';

CREATE OR REPLACE VIEW public.v_payout_lifecycle_reconciliation
WITH (security_invoker = true)
AS
SELECT
    p.id AS payout_id,
    p.organization_id,
    p.payout_method_id,
    p.amount AS payout_amount,
    p.currency,
    p.status AS payout_status,
    p.provider_payout_id,
    p.journal_reserve_tx_id,
    res_ft.transaction_type AS reserve_tx_type,
    res_ft.organization_id AS reserve_tx_org_id,
    p.journal_terminal_tx_id,
    term_ft.transaction_type AS terminal_tx_type,
    term_ft.organization_id AS terminal_tx_org_id,
    CASE
        WHEN p.status = 'pending_request' THEN (p.journal_reserve_tx_id IS NULL AND p.journal_terminal_tx_id IS NULL)
        WHEN p.status IN ('approved_reserved', 'submitted_to_provider') THEN
            (p.journal_reserve_tx_id IS NOT NULL AND res_ft.transaction_type = 'payout_reserve' AND res_ft.organization_id = p.organization_id AND p.journal_terminal_tx_id IS NULL)
        WHEN p.status = 'paid' THEN
            (p.journal_reserve_tx_id IS NOT NULL AND res_ft.transaction_type = 'payout_reserve' AND res_ft.organization_id = p.organization_id
             AND p.journal_terminal_tx_id IS NOT NULL AND term_ft.transaction_type = 'payout_disbursement' AND term_ft.organization_id = p.organization_id)
        WHEN p.status IN ('failed', 'cancelled') THEN
            CASE
                WHEN p.journal_reserve_tx_id IS NOT NULL THEN
                    (res_ft.transaction_type = 'payout_reserve' AND res_ft.organization_id = p.organization_id
                     AND p.journal_terminal_tx_id IS NOT NULL AND term_ft.transaction_type = 'payout_failed_release' AND term_ft.organization_id = p.organization_id)
                ELSE
                    (p.journal_reserve_tx_id IS NULL AND p.journal_terminal_tx_id IS NULL)
            END
        ELSE false
    END AS is_journal_linkage_valid,
    p.created_at,
    p.reserved_at,
    p.completed_at,
    p.failed_at
FROM public.payouts p
LEFT JOIN public.financial_transactions res_ft ON res_ft.id = p.journal_reserve_tx_id
LEFT JOIN public.financial_transactions term_ft ON term_ft.id = p.journal_terminal_tx_id
WHERE (
    (
        session_user IN ('postgres', 'supabase_admin') AND
        COALESCE(NULLIF(current_setting('role', true), 'none'), '') = '' AND
        COALESCE(NULLIF(current_setting('request.jwt.claim.role', true), ''), '') = '' AND
        auth.uid() IS NULL
    ) OR
    (
        current_setting('role', true) = 'service_role' AND
        current_setting('request.jwt.claim.role', true) = 'service_role' AND
        session_user IN ('authenticator', 'postgres', 'supabase_admin')
    ) OR
    (
        auth.uid() IS NOT NULL AND
        EXISTS (
            SELECT 1 FROM public.organization_members om
            WHERE om.organization_id = p.organization_id
              AND om.user_id = auth.uid()
              AND om.role IN ('owner', 'admin')
        )
    )
);

COMMENT ON VIEW public.v_payout_lifecycle_reconciliation IS 'Audit view verifying mandatory journal linkage and lifecycle status invariants for owner payouts.';

CREATE OR REPLACE VIEW public.v_financial_reconciliation_overview
WITH (security_invoker = true)
AS
WITH ledger_summary AS (
    SELECT
        le.organization_id,
        COALESCE(round(sum(CASE
            WHEN le.account_code = '2010' AND le.entry_direction = 'CREDIT' THEN le.amount
            WHEN le.account_code = '2010' AND le.entry_direction = 'DEBIT' THEN -le.amount
            ELSE 0.00
        END), 2), 0.00) AS gl_unsettled_clearing,
        COALESCE(round(sum(CASE
            WHEN le.account_code = '2011' AND le.entry_direction = 'CREDIT' THEN le.amount
            WHEN le.account_code = '2011' AND le.entry_direction = 'DEBIT' THEN -le.amount
            ELSE 0.00
        END), 2), 0.00) AS gl_available_balance,
        COALESCE(round(sum(CASE
            WHEN le.account_code = '2012' AND le.entry_direction = 'CREDIT' THEN le.amount
            WHEN le.account_code = '2012' AND le.entry_direction = 'DEBIT' THEN -le.amount
            ELSE 0.00
        END), 2), 0.00) AS gl_restricted_reserve,
        COALESCE(round(sum(CASE
            WHEN le.account_code = '2015' AND le.entry_direction = 'CREDIT' THEN le.amount
            WHEN le.account_code = '2015' AND le.entry_direction = 'DEBIT' THEN -le.amount
            ELSE 0.00
        END), 2), 0.00) AS gl_pending_payout,
        COALESCE(round(sum(CASE
            WHEN le.account_code = '4010' AND le.entry_direction = 'CREDIT' THEN le.amount
            WHEN le.account_code = '4010' AND le.entry_direction = 'DEBIT' THEN -le.amount
            ELSE 0.00
        END), 2), 0.00) AS gl_commission_revenue,
        COALESCE(round(sum(CASE
            WHEN le.account_code = '1030' AND le.entry_direction = 'DEBIT' THEN le.amount
            WHEN le.account_code = '1030' AND le.entry_direction = 'CREDIT' THEN -le.amount
            ELSE 0.00
        END), 2), 0.00) AS gl_negative_recovery,
        COALESCE(round(sum(CASE
            WHEN le.account_code = '2030' AND le.entry_direction = 'CREDIT' THEN le.amount
            WHEN le.account_code = '2030' AND le.entry_direction = 'DEBIT' THEN -le.amount
            ELSE 0.00
        END), 2), 0.00) AS gl_customer_refund_liability,
        COALESCE(round(sum(CASE
            WHEN ft.transaction_type = 'payout_disbursement' AND le.account_code = '2015' AND le.entry_direction = 'DEBIT'
            THEN le.amount
            ELSE 0.00
        END), 2), 0.00) AS gl_total_withdrawn
    FROM public.ledger_entries le
    JOIN public.financial_transactions ft ON ft.id = le.transaction_id
    GROUP BY le.organization_id
),
payout_summary AS (
    SELECT
        p.organization_id,
        COALESCE(round(sum(CASE WHEN p.status IN ('approved_reserved', 'submitted_to_provider') THEN p.amount ELSE 0.00 END), 2), 0.00) AS active_reserved_payouts_sum,
        COALESCE(round(sum(CASE WHEN p.status = 'paid' THEN p.amount ELSE 0.00 END), 2), 0.00) AS paid_payouts_sum
    FROM public.payouts p
    GROUP BY p.organization_id
)
SELECT
    o.id AS organization_id,
    o.name AS organization_name,
    ob.currency,
    ob.unsettled_clearing_amount AS stored_unsettled_clearing,
    COALESCE(ls.gl_unsettled_clearing, 0.00) AS calculated_unsettled_clearing,
    round(ob.unsettled_clearing_amount - COALESCE(ls.gl_unsettled_clearing, 0.00), 2) AS unsettled_clearing_diff,
    ob.available_withdrawable_balance AS stored_available_balance,
    COALESCE(ls.gl_available_balance, 0.00) AS calculated_available_balance,
    round(ob.available_withdrawable_balance - COALESCE(ls.gl_available_balance, 0.00), 2) AS available_balance_diff,
    ob.pending_payout_amount AS stored_pending_payout,
    COALESCE(ls.gl_pending_payout, 0.00) AS calculated_pending_payout,
    COALESCE(ps.active_reserved_payouts_sum, 0.00) AS active_payout_records_sum,
    round(ob.pending_payout_amount - COALESCE(ls.gl_pending_payout, 0.00), 2) AS pending_payout_diff,
    ob.total_commission_paid AS stored_total_commission,
    COALESCE(ls.gl_commission_revenue, 0.00) AS calculated_total_commission,
    round(ob.total_commission_paid - COALESCE(ls.gl_commission_revenue, 0.00), 2) AS commission_diff,
    ob.total_withdrawn AS stored_total_withdrawn,
    COALESCE(ls.gl_total_withdrawn, 0.00) AS calculated_total_withdrawn,
    COALESCE(ps.paid_payouts_sum, 0.00) AS paid_payout_records_sum,
    round(ob.total_withdrawn - COALESCE(ls.gl_total_withdrawn, 0.00), 2) AS withdrawn_diff,
    ob.restricted_reserve_amount AS stored_restricted_reserve,
    COALESCE(ls.gl_restricted_reserve, 0.00) AS calculated_restricted_reserve,
    round(ob.restricted_reserve_amount - COALESCE(ls.gl_restricted_reserve, 0.00), 2) AS restricted_reserve_diff,
    ob.negative_recovery_balance AS stored_negative_recovery,
    COALESCE(ls.gl_negative_recovery, 0.00) AS calculated_negative_recovery,
    round(ob.negative_recovery_balance - COALESCE(ls.gl_negative_recovery, 0.00), 2) AS negative_recovery_diff,
    round(ob.total_gross_settled - ob.total_commission_paid, 2) AS owner_gross_revenue_entitlement,
    round(ob.unsettled_clearing_amount + ob.available_withdrawable_balance + ob.pending_payout_amount + ob.total_withdrawn + ob.restricted_reserve_amount - ob.negative_recovery_balance, 2) AS owner_decomposed_revenue_sum,
    round((ob.total_gross_settled - ob.total_commission_paid) - (ob.unsettled_clearing_amount + ob.available_withdrawable_balance + ob.pending_payout_amount + ob.total_withdrawn + ob.restricted_reserve_amount - ob.negative_recovery_balance), 2) AS decomposition_drift,
    (
        ob.unsettled_clearing_amount = COALESCE(ls.gl_unsettled_clearing, 0.00) AND
        ob.available_withdrawable_balance = COALESCE(ls.gl_available_balance, 0.00) AND
        ob.pending_payout_amount = COALESCE(ls.gl_pending_payout, 0.00) AND
        ob.pending_payout_amount = COALESCE(ps.active_reserved_payouts_sum, 0.00) AND
        ob.total_commission_paid = COALESCE(ls.gl_commission_revenue, 0.00) AND
        ob.total_withdrawn = COALESCE(ls.gl_total_withdrawn, 0.00) AND
        ob.total_withdrawn = COALESCE(ps.paid_payouts_sum, 0.00) AND
        ob.restricted_reserve_amount = COALESCE(ls.gl_restricted_reserve, 0.00) AND
        ob.negative_recovery_balance = COALESCE(ls.gl_negative_recovery, 0.00) AND
        round(ob.total_gross_settled - ob.total_commission_paid, 2) =
            round(ob.unsettled_clearing_amount + ob.available_withdrawable_balance + ob.pending_payout_amount + ob.total_withdrawn + ob.restricted_reserve_amount - ob.negative_recovery_balance, 2)
    ) AS is_reconciled
FROM public.organizations o
JOIN public.organization_balances ob ON ob.organization_id = o.id
LEFT JOIN ledger_summary ls ON ls.organization_id = o.id
LEFT JOIN payout_summary ps ON ps.organization_id = o.id
WHERE (
    (
        session_user IN ('postgres', 'supabase_admin') AND
        COALESCE(NULLIF(current_setting('role', true), 'none'), '') = '' AND
        COALESCE(NULLIF(current_setting('request.jwt.claim.role', true), ''), '') = '' AND
        auth.uid() IS NULL
    ) OR
    (
        current_setting('role', true) = 'service_role' AND
        current_setting('request.jwt.claim.role', true) = 'service_role' AND
        session_user IN ('authenticator', 'postgres', 'supabase_admin')
    ) OR
    (
        auth.uid() IS NOT NULL AND
        EXISTS (
            SELECT 1 FROM public.organization_members om
            WHERE om.organization_id = o.id
              AND om.user_id = auth.uid()
              AND om.role IN ('owner', 'admin')
        )
    )
);

COMMENT ON VIEW public.v_financial_reconciliation_overview IS 'Comprehensive view matching materialized balance metrics against general ledger accounts and operational payout sums for authorized owners and admins.';

CREATE OR REPLACE VIEW public.v_masked_payout_methods
WITH (security_invoker = true)
AS
SELECT
    id,
    organization_id,
    method_type,
    provider_name,
    account_holder_name,
    masked_account_number,
    bank_code,
    bank_name,
    is_active,
    is_default,
    verification_status,
    created_at,
    updated_at
FROM public.payout_methods;

COMMENT ON VIEW public.v_masked_payout_methods IS 'Safe projection of payout destinations omitting provider_recipient_token.';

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

    -- CHECK 4: Payment Capture & Refund Invariants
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
        format('Captured payment %s has no corresponding booking_settlement financial transaction.',
            p.id) AS description,
        jsonb_build_object('payment_id', p.id, 'reservation_id', p.reservation_id, 'captured_amount', p.captured_amount) AS details
    FROM public.payments p
    WHERE (p_organization_id IS NULL OR p.organization_id = p_organization_id)
      AND p.status = 'captured'
      AND NOT EXISTS (
          SELECT 1 FROM public.financial_transactions ft
          WHERE ft.reference_id = p.reservation_id
            AND ft.transaction_type = 'booking_settlement'
            AND ft.organization_id = p.organization_id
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

COMMENT ON FUNCTION public.reconcile_organization_finances IS 'Read-only financial audit function performing exhaustive double-entry, commission split, balance invariant, and tenant consistency checks.';


CREATE OR REPLACE FUNCTION public.get_financial_reconciliation_summary(
    p_organization_id UUID DEFAULT NULL
)
RETURNS JSONB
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
    v_total_discrepancies INT := 0;
    v_critical_count INT := 0;
    v_error_count INT := 0;
    v_warning_count INT := 0;
    v_audited_orgs INT := 0;
    v_audited_tx INT := 0;
    v_audited_entries INT := 0;
    v_audited_payments INT := 0;
    v_audited_payouts INT := 0;
    v_discrepancies JSONB := '[]'::jsonb;
    v_disc RECORD;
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

    SELECT count(DISTINCT id) INTO v_audited_orgs
    FROM public.organizations
    WHERE (p_organization_id IS NULL OR id = p_organization_id);

    SELECT count(*) INTO v_audited_tx
    FROM public.financial_transactions
    WHERE (p_organization_id IS NULL OR organization_id = p_organization_id);

    SELECT count(*) INTO v_audited_entries
    FROM public.ledger_entries
    WHERE (p_organization_id IS NULL OR organization_id = p_organization_id);

    SELECT count(*) INTO v_audited_payments
    FROM public.payments
    WHERE (p_organization_id IS NULL OR organization_id = p_organization_id);

    SELECT count(*) INTO v_audited_payouts
    FROM public.payouts
    WHERE (p_organization_id IS NULL OR organization_id = p_organization_id);

    FOR v_disc IN (
        SELECT * FROM public.reconcile_organization_finances(p_organization_id)
        ORDER BY
            CASE severity WHEN 'CRITICAL' THEN 1 WHEN 'ERROR' THEN 2 WHEN 'WARNING' THEN 3 ELSE 4 END,
            organization_id, discrepancy_code
    ) LOOP
        v_total_discrepancies := v_total_discrepancies + 1;
        IF v_disc.severity = 'CRITICAL' THEN
            v_critical_count := v_critical_count + 1;
        ELSIF v_disc.severity = 'ERROR' THEN
            v_error_count := v_error_count + 1;
        ELSIF v_disc.severity = 'WARNING' THEN
            v_warning_count := v_warning_count + 1;
        END IF;

        v_discrepancies := v_discrepancies || jsonb_build_object(
            'organization_id', v_disc.organization_id,
            'category', v_disc.category,
            'severity', v_disc.severity,
            'discrepancy_code', v_disc.discrepancy_code,
            'entity_type', v_disc.entity_type,
            'entity_id', v_disc.entity_id,
            'expected_value', v_disc.expected_value,
            'actual_value', v_disc.actual_value,
            'discrepancy_amount', v_disc.discrepancy_amount,
            'description', v_disc.description,
            'details', v_disc.details
        );
    END LOOP;

    RETURN jsonb_build_object(
        'is_healthy', (v_critical_count = 0 AND v_error_count = 0),
        'total_discrepancies', v_total_discrepancies,
        'critical_count', v_critical_count,
        'error_count', v_error_count,
        'warning_count', v_warning_count,
        'audited_scope', jsonb_build_object(
            'organizations_count', v_audited_orgs,
            'financial_transactions_count', v_audited_tx,
            'ledger_entries_count', v_audited_entries,
            'payments_count', v_audited_payments,
            'payouts_count', v_audited_payouts
        ),
        'double_entry_balanced', (v_critical_count = 0),
        'commission_policy_compliant', NOT EXISTS (
            SELECT 1 FROM jsonb_array_elements(v_discrepancies) d
            WHERE d->>'category' = 'COMMISSION_POLICY'
        ),
        'discrepancies', v_discrepancies,
        'audited_at', now()
    );
END;
$$;

COMMENT ON FUNCTION public.get_financial_reconciliation_summary IS 'High-level structured JSON audit summary assessing ledger double-entry balance, commission integrity, and balance sheet invariants.';


-- ==============================================================================
-- 6. Consolidated Zero-Trust ACL & RLS Hardening (005a2 / 005b1 / 005d / 005f / 006b)
-- ==============================================================================

-- 6.1 RLS & Table/Column Grants Parity (005b1)
ALTER TABLE public.platform_fee_policy_controls ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.provider_webhook_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.settlement_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.settlement_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payout_methods ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payouts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payout_lifecycle_logs ENABLE ROW LEVEL SECURITY;

REVOKE INSERT, UPDATE, DELETE ON public.platform_fee_policy_controls FROM anon, authenticated, PUBLIC;
REVOKE INSERT, UPDATE, DELETE ON public.payments FROM anon, authenticated, PUBLIC;
REVOKE INSERT, UPDATE, DELETE ON public.provider_webhook_events FROM anon, authenticated, PUBLIC;
REVOKE INSERT, UPDATE, DELETE ON public.settlement_batches FROM anon, authenticated, PUBLIC;
REVOKE INSERT, UPDATE, DELETE ON public.settlement_items FROM anon, authenticated, PUBLIC;
REVOKE INSERT, UPDATE, DELETE ON public.payout_methods FROM anon, authenticated, PUBLIC;
REVOKE INSERT, UPDATE, DELETE ON public.payouts FROM anon, authenticated, PUBLIC;
REVOKE INSERT, UPDATE, DELETE ON public.payout_lifecycle_logs FROM anon, authenticated, PUBLIC;

REVOKE SELECT ON public.provider_webhook_events FROM anon, authenticated, PUBLIC;
REVOKE SELECT ON public.settlement_batches FROM anon, authenticated, PUBLIC;
REVOKE SELECT ON public.settlement_items FROM anon, authenticated, PUBLIC;
REVOKE SELECT ON public.payout_methods FROM anon, authenticated, PUBLIC;

GRANT SELECT (
    id,
    organization_id,
    method_type,
    provider_name,
    account_holder_name,
    masked_account_number,
    bank_code,
    bank_name,
    is_active,
    is_default,
    verification_status,
    created_at,
    updated_at
) ON public.payout_methods TO authenticated;

GRANT SELECT ON public.platform_fee_policy_controls TO authenticated;
GRANT SELECT ON public.payments TO authenticated;
GRANT SELECT ON public.payouts TO authenticated;
GRANT SELECT ON public.payout_lifecycle_logs TO authenticated;

DROP POLICY IF EXISTS rls_fee_policy_select ON public.platform_fee_policy_controls;
CREATE POLICY rls_fee_policy_select ON public.platform_fee_policy_controls
    FOR SELECT TO authenticated USING (true);

DROP POLICY IF EXISTS rls_payments_select ON public.payments;
CREATE POLICY rls_payments_select ON public.payments
    FOR SELECT TO authenticated
    USING (
        organization_id IN (
            SELECT om.organization_id FROM public.organization_members om
            WHERE om.user_id = auth.uid()
        )
    );

DROP POLICY IF EXISTS rls_payout_methods_select ON public.payout_methods;
CREATE POLICY rls_payout_methods_select ON public.payout_methods
    FOR SELECT TO authenticated
    USING (
        organization_id IN (
            SELECT om.organization_id FROM public.organization_members om
            WHERE om.user_id = auth.uid() AND om.role IN ('owner', 'admin')
        )
    );

DROP POLICY IF EXISTS rls_payouts_select ON public.payouts;
CREATE POLICY rls_payouts_select ON public.payouts
    FOR SELECT TO authenticated
    USING (
        organization_id IN (
            SELECT om.organization_id FROM public.organization_members om
            WHERE om.user_id = auth.uid() AND om.role IN ('owner', 'admin')
        )
    );

DROP POLICY IF EXISTS rls_payout_lifecycle_select ON public.payout_lifecycle_logs;
CREATE POLICY rls_payout_lifecycle_select ON public.payout_lifecycle_logs
    FOR SELECT TO authenticated
    USING (
        organization_id IN (
            SELECT om.organization_id FROM public.organization_members om
            WHERE om.user_id = auth.uid() AND om.role IN ('owner', 'admin')
        )
    );

DROP POLICY IF EXISTS rls_webhooks_deny ON public.provider_webhook_events;
CREATE POLICY rls_webhooks_deny ON public.provider_webhook_events
    FOR ALL TO PUBLIC USING (false);

DROP POLICY IF EXISTS rls_settlement_batches_deny ON public.settlement_batches;
CREATE POLICY rls_settlement_batches_deny ON public.settlement_batches
    FOR ALL TO PUBLIC USING (false);

DROP POLICY IF EXISTS rls_settlement_items_deny ON public.settlement_items;
CREATE POLICY rls_settlement_items_deny ON public.settlement_items
    FOR ALL TO PUBLIC USING (false);

-- 6.2 Audit & Projection View Privileges
REVOKE ALL ON public.v_transaction_double_entry_audit FROM PUBLIC, anon;
REVOKE ALL ON public.v_payment_commission_audit FROM PUBLIC, anon;
REVOKE ALL ON public.v_payout_lifecycle_reconciliation FROM PUBLIC, anon;
REVOKE ALL ON public.v_financial_reconciliation_overview FROM PUBLIC, anon;
REVOKE ALL ON public.v_masked_payout_methods FROM PUBLIC, anon;

GRANT SELECT ON public.v_transaction_double_entry_audit TO authenticated, service_role;
GRANT SELECT ON public.v_payment_commission_audit TO authenticated, service_role;
GRANT SELECT ON public.v_payout_lifecycle_reconciliation TO authenticated, service_role;
GRANT SELECT ON public.v_financial_reconciliation_overview TO authenticated, service_role;
GRANT SELECT ON public.v_masked_payout_methods TO authenticated, service_role;

-- 6.3 Function EXECUTE ACL Matrix (Signature-Safe Dynamic Loop over public pg_proc)
DO $$
DECLARE
    v_sig TEXT;
BEGIN
    -- Tier 1: Internal Double-Entry Journal Routines (Revoked from ALL API roles)
    FOR v_sig IN
        SELECT p.oid::regprocedure::text
        FROM pg_proc p
        WHERE p.pronamespace = 'public'::regnamespace
          AND p.proname = ANY (ARRAY[
              'post_journal_entry_internal',
              'post_booking_settlement_event',
              'post_funds_cleared_event',
              'post_refund_reversal_event',
              'post_chargeback_adjustment_event',
              'post_gateway_fee_assessment_event',
              'post_payout_reserve_event',
              'post_payout_disbursement_event',
              'post_payout_failed_release_event',
              'post_excess_or_late_payment_event'
          ])
    LOOP
        EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role', v_sig);
    END LOOP;

    -- Tier 2: Edge-Only Payment & Booking RPCs (Restricted strictly to service_role)
    FOR v_sig IN
        SELECT p.oid::regprocedure::text
        FROM pg_proc p
        WHERE p.pronamespace = 'public'::regnamespace
          AND p.proname = ANY (ARRAY[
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

    -- Tier 3: Authenticated Owner/Admin + Service RPCs
    FOR v_sig IN
        SELECT p.oid::regprocedure::text
        FROM pg_proc p
        WHERE p.pronamespace = 'public'::regnamespace
          AND p.proname = ANY (ARRAY[
              'request_owner_payout',
              'reconcile_organization_finances',
              'get_financial_reconciliation_summary'
          ])
    LOOP
        EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon', v_sig);
        EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated, service_role', v_sig);
    END LOOP;
END $$;


-- ==============================================================================
-- 7. In-Transaction Postflight Assertions & Zero-Loss Integrity Verification
-- ==============================================================================
DO $$
DECLARE
    v_fn_name TEXT;
    v_fn_rec RECORD;
    v_trg RECORD;
    v_view_name TEXT;
    v_view_rel RECORD;
    v_con RECORD;
    v_col_missing TEXT;
    v_count_diff RECORD;
    v_payment_missing INT;
    v_payment_mismatch INT;
    v_open_play_drift INT;
    v_commission_rate NUMERIC(5, 4);
    v_recon_summary JSONB;
BEGIN
    -- 7.1 Verify all 13 recovered functions + core trigger/journal functions
    FOREACH v_fn_name IN ARRAY ARRAY[
        'enforce_financial_tx_canonical_hash',
        'enforce_positive_ledger_entry_amount',
        'fn_protect_payout_lifecycle_logs_immutability',
        'fn_protect_webhook_inbox_immutability',
        'fn_validate_payment_status_transition',
        'fn_validate_payout_status_transition',
        'fn_audit_payout_lifecycle',
        'post_journal_entry_internal',
        'create_booking_checkout_session',
        'create_rental_checkout_session',
        'bind_provider_checkout_session',
        'process_verified_payment_event',
        'process_verified_refund_event',
        'process_settlement_clearing',
        'request_owner_payout',
        'confirm_owner_payout_disbursement',
        'fail_owner_payout_release',
        'reconcile_organization_finances',
        'get_financial_reconciliation_summary'
    ] LOOP
        SELECT p.oid, p.prosecdef, p.proconfig
        INTO v_fn_rec
        FROM pg_proc p
        WHERE p.pronamespace = 'public'::regnamespace
          AND p.proname = v_fn_name
        LIMIT 1;

        IF NOT FOUND THEN
            RAISE EXCEPTION '008A Postflight Failure: Expected function public.%() was not created.', v_fn_name;
        END IF;

        IF NOT v_fn_rec.prosecdef OR v_fn_rec.proconfig IS NULL OR NOT ('search_path=public, pg_temp' = ANY(v_fn_rec.proconfig)) THEN
            RAISE EXCEPTION '008A Postflight Failure: Function public.%() lacks SECURITY DEFINER with search_path=public, pg_temp.', v_fn_name;
        END IF;
    END LOOP;

    -- Verify strict ACL posture per tier
    FOR v_fn_rec IN
        SELECT p.oid, p.proname
        FROM pg_proc p
        WHERE p.pronamespace = 'public'::regnamespace
          AND p.proname = ANY (ARRAY[
              'post_journal_entry_internal',
              'post_booking_settlement_event',
              'post_funds_cleared_event',
              'post_refund_reversal_event',
              'post_chargeback_adjustment_event',
              'post_gateway_fee_assessment_event',
              'post_payout_reserve_event',
              'post_payout_disbursement_event',
              'post_payout_failed_release_event',
              'post_excess_or_late_payment_event'
          ])
    LOOP
        IF has_function_privilege('public', v_fn_rec.oid, 'EXECUTE')
           OR has_function_privilege('anon', v_fn_rec.oid, 'EXECUTE')
           OR has_function_privilege('authenticated', v_fn_rec.oid, 'EXECUTE')
           OR has_function_privilege('service_role', v_fn_rec.oid, 'EXECUTE') THEN
            RAISE EXCEPTION '008A Postflight Failure: Internal journal function % must not be executable by API roles.', v_fn_rec.proname;
        END IF;
    END LOOP;

    FOR v_fn_rec IN
        SELECT p.oid, p.proname
        FROM pg_proc p
        WHERE p.pronamespace = 'public'::regnamespace
          AND p.proname = ANY (ARRAY[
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
        IF has_function_privilege('public', v_fn_rec.oid, 'EXECUTE')
           OR has_function_privilege('anon', v_fn_rec.oid, 'EXECUTE')
           OR has_function_privilege('authenticated', v_fn_rec.oid, 'EXECUTE')
           OR NOT has_function_privilege('service_role', v_fn_rec.oid, 'EXECUTE') THEN
            RAISE EXCEPTION '008A Postflight Failure: Edge-only function % must allow EXECUTE exclusively for service_role.', v_fn_rec.proname;
        END IF;
    END LOOP;

    FOR v_fn_rec IN
        SELECT p.oid, p.proname
        FROM pg_proc p
        WHERE p.pronamespace = 'public'::regnamespace
          AND p.proname = ANY (ARRAY[
              'request_owner_payout',
              'reconcile_organization_finances',
              'get_financial_reconciliation_summary'
          ])
    LOOP
        IF has_function_privilege('public', v_fn_rec.oid, 'EXECUTE')
           OR has_function_privilege('anon', v_fn_rec.oid, 'EXECUTE')
           OR NOT has_function_privilege('authenticated', v_fn_rec.oid, 'EXECUTE')
           OR NOT has_function_privilege('service_role', v_fn_rec.oid, 'EXECUTE') THEN
            RAISE EXCEPTION '008A Postflight Failure: Owner/Admin function % must revoke PUBLIC/anon and grant authenticated + service_role.', v_fn_rec.proname;
        END IF;
    END LOOP;

    -- 7.2 Verify all 3 recovered + 4 companion financial triggers exist & are active ('O')
    FOR v_trg IN
        SELECT * FROM (VALUES
            ('financial_transactions', 'trg_enforce_financial_tx_canonical_hash'),
            ('ledger_entries', 'trg_enforce_positive_ledger_entry_amount'),
            ('payout_lifecycle_logs', 'trg_protect_payout_lifecycle_logs_immutability'),
            ('provider_webhook_events', 'trg_protect_webhook_inbox_immutability'),
            ('payments', 'trg_validate_payment_status_transition'),
            ('payouts', 'trg_validate_payout_status_transition'),
            ('payouts', 'trg_audit_payout_lifecycle')
        ) AS t(tbl, trg)
    LOOP
        IF NOT EXISTS (
            SELECT 1
            FROM pg_trigger tg
            JOIN pg_class c ON c.oid = tg.tgrelid
            WHERE c.relnamespace = 'public'::regnamespace
              AND c.relname = v_trg.tbl
              AND tg.tgname = v_trg.trg
              AND NOT tg.tgisinternal
              AND tg.tgenabled = 'O'
        ) THEN
            RAISE EXCEPTION '008A Postflight Failure: Trigger % on public.% is missing or disabled.', v_trg.trg, v_trg.tbl;
        END IF;
    END LOOP;

    -- 7.3 Verify all 4 audit views + v_masked_payout_methods with security_invoker = true & safe ACLs
    FOREACH v_view_name IN ARRAY ARRAY[
        'v_transaction_double_entry_audit',
        'v_payment_commission_audit',
        'v_payout_lifecycle_reconciliation',
        'v_financial_reconciliation_overview',
        'v_masked_payout_methods'
    ] LOOP
        SELECT c.oid, c.reloptions
        INTO v_view_rel
        FROM pg_class c
        WHERE c.relnamespace = 'public'::regnamespace
          AND c.relname = v_view_name
          AND c.relkind = 'v';

        IF NOT FOUND THEN
            RAISE EXCEPTION '008A Postflight Failure: View public.% is missing.', v_view_name;
        END IF;

        IF NOT ('security_invoker=true' = ANY(COALESCE(v_view_rel.reloptions, ARRAY[]::text[]))) THEN
            RAISE EXCEPTION '008A Postflight Failure: View public.% must have security_invoker=true.', v_view_name;
        END IF;

        IF has_table_privilege('public', v_view_rel.oid, 'SELECT')
           OR has_table_privilege('anon', v_view_rel.oid, 'SELECT')
           OR NOT has_table_privilege('authenticated', v_view_rel.oid, 'SELECT') THEN
            RAISE EXCEPTION '008A Postflight Failure: View public.% has unsafe SELECT privileges.', v_view_name;
        END IF;
    END LOOP;

    -- 7.4 Verify repaired columns and constraints
    SELECT missing_col INTO v_col_missing
    FROM (VALUES
        ('financial_transactions', 'canonical_payload_hash'),
        ('provider_webhook_events', 'created_at'),
        ('provider_webhook_events', 'updated_at')
    ) AS req(tbl, missing_col)
    WHERE NOT EXISTS (
        SELECT 1 FROM information_schema.columns col
        WHERE col.table_schema = 'public'
          AND col.table_name = req.tbl
          AND col.column_name = req.missing_col
          AND col.is_nullable = 'NO'
    )
    LIMIT 1;

    IF v_col_missing IS NOT NULL THEN
        RAISE EXCEPTION '008A Postflight Failure: Required NOT NULL column % is missing or nullable.', v_col_missing;
    END IF;

    FOR v_con IN
        SELECT * FROM (VALUES
            ('financial_transactions', 'chk_financial_tx_canonical_hash_md5'),
            ('payout_methods', 'uq_payout_methods_id_org'),
            ('payouts', 'uq_payouts_id_org'),
            ('payouts', 'fk_payouts_method_org'),
            ('payouts', 'fk_payouts_journal_reserve_org'),
            ('payouts', 'fk_payouts_journal_terminal_org'),
            ('payout_lifecycle_logs', 'fk_payout_lifecycle_logs_payout_org'),
            ('payments', 'uq_payments_id_org_facility'),
            ('payments', 'chk_payments_refunded_le_captured'),
            ('payments', 'chk_payment_amount_split'),
            ('payments', 'chk_payments_provider_name'),
            ('provider_webhook_events', 'chk_provider_webhook_events_provider_name'),
            ('settlement_batches', 'chk_settlement_batches_provider_name'),
            ('payout_methods', 'chk_payout_methods_provider_name'),
            ('settlement_items', 'fk_settlement_items_payment_org_fac')
        ) AS c(tbl, conname)
    LOOP
        IF NOT EXISTS (
            SELECT 1 FROM pg_constraint con
            JOIN pg_class cl ON cl.oid = con.conrelid
            WHERE cl.relnamespace = 'public'::regnamespace
              AND cl.relname = v_con.tbl
              AND con.conname = v_con.conname
        ) THEN
            RAISE EXCEPTION '008A Postflight Failure: Constraint % missing on public.%.', v_con.conname, v_con.tbl;
        END IF;
    END LOOP;

    -- 7.5 Verify ZERO row count loss, payment 1:1 fidelity, 5% commission, and Open Play settings intact
    WITH current_counts AS (
        SELECT 'organizations'::text AS entity, count(*)::bigint AS row_count FROM public.organizations
        UNION ALL SELECT 'organization_balances', count(*) FROM public.organization_balances
        UNION ALL SELECT 'facilities', count(*) FROM public.facilities
        UNION ALL SELECT 'courts', count(*) FROM public.courts
        UNION ALL SELECT 'reservations', count(*) FROM public.reservations
        UNION ALL SELECT 'court_allocations', count(*) FROM public.court_allocations
        UNION ALL SELECT 'open_play_settings', count(*) FROM public.open_play_settings
        UNION ALL SELECT 'payments', count(*) FROM public.payments
        UNION ALL SELECT 'payouts', count(*) FROM public.payouts
        UNION ALL SELECT 'financial_transactions', count(*) FROM public.financial_transactions
        UNION ALL SELECT 'ledger_entries', count(*) FROM public.ledger_entries
        UNION ALL SELECT 'provider_webhook_events', count(*) FROM public.provider_webhook_events
    )
    SELECT b.entity, b.row_count AS baseline_count, c.row_count AS current_count
    INTO v_count_diff
    FROM _recovery_008a_row_counts b
    JOIN current_counts c ON c.entity = b.entity
    WHERE b.row_count IS DISTINCT FROM c.row_count
    LIMIT 1;

    IF FOUND THEN
        RAISE EXCEPTION '008A Postflight Failure: Row count changed on public.% (before: %, after: %).',
            v_count_diff.entity, v_count_diff.baseline_count, v_count_diff.current_count;
    END IF;

    SELECT count(*) INTO v_payment_missing
    FROM _recovery_008a_payment_baseline b
    WHERE NOT EXISTS (SELECT 1 FROM public.payments p WHERE p.id = b.id);

    IF v_payment_missing > 0 THEN
        RAISE EXCEPTION '008A Postflight Failure: % baseline payment row(s) vanished.', v_payment_missing;
    END IF;

    SELECT count(*) INTO v_payment_mismatch
    FROM _recovery_008a_payment_baseline b
    JOIN public.payments p ON p.id = b.id
    WHERE p.organization_id IS DISTINCT FROM b.organization_id
       OR p.facility_id IS DISTINCT FROM b.facility_id
       OR p.reservation_id IS DISTINCT FROM b.reservation_id
       OR p.expected_amount IS DISTINCT FROM b.expected_amount
       OR p.commission_rate IS DISTINCT FROM b.commission_rate
       OR p.commission_amount IS DISTINCT FROM b.commission_amount
       OR p.owner_gross_share IS DISTINCT FROM b.owner_gross_share
       OR p.captured_amount IS DISTINCT FROM b.captured_amount
       OR p.refunded_amount IS DISTINCT FROM b.refunded_amount
       OR p.currency IS DISTINCT FROM b.currency
       OR p.status IS DISTINCT FROM b.status
       OR p.provider_name IS DISTINCT FROM b.provider_name
       OR p.provider_payment_id IS DISTINCT FROM b.provider_payment_id
       OR p.provider_payment_intent_id IS DISTINCT FROM b.provider_payment_intent_id
       OR p.checkout_session_id IS DISTINCT FROM b.checkout_session_id
       OR p.capture_idempotency_key IS DISTINCT FROM b.capture_idempotency_key
       OR p.verified_capture_evidence IS DISTINCT FROM b.verified_capture_evidence
       OR p.created_at IS DISTINCT FROM b.created_at
       OR p.captured_at IS DISTINCT FROM b.captured_at
       OR p.expires_at IS DISTINCT FROM b.expires_at;

    IF v_payment_mismatch > 0 THEN
        RAISE EXCEPTION '008A Postflight Failure: % baseline payment row(s) were altered.', v_payment_mismatch;
    END IF;

    SELECT count(*) INTO v_open_play_drift
    FROM _recovery_008a_open_play_baseline b
    JOIN public.open_play_settings s ON s.facility_id = b.facility_id
    WHERE s.is_enabled IS DISTINCT FROM b.is_enabled;

    IF v_open_play_drift > 0 THEN
        RAISE EXCEPTION '008A Postflight Failure: open_play_settings.is_enabled changed unexpectedly.';
    END IF;

    SELECT default_commission_rate INTO v_commission_rate
    FROM public.platform_billing_config
    WHERE id = 1;

    IF v_commission_rate IS DISTINCT FROM 0.0500 THEN
        RAISE EXCEPTION '008A Postflight Failure: platform_billing_config.default_commission_rate expected 0.0500, got %.', v_commission_rate;
    END IF;

    -- 7.6 Smoke-test the restored reconciliation engine inside the recovery transaction
    -- Skip only when the deployment runner itself entered via SET ROLE instead of direct superuser session.
    IF session_user IN ('postgres', 'supabase_admin')
       AND NULLIF(current_setting('role', true), 'none') IS NULL
       AND NULLIF(current_setting('request.jwt.claim.role', true), '') IS NULL
       AND auth.uid() IS NULL THEN
        v_recon_summary := public.get_financial_reconciliation_summary(NULL);
        IF NOT COALESCE((v_recon_summary->>'is_healthy')::BOOLEAN, false) THEN
            RAISE EXCEPTION '008A Postflight Failure: Reconciliation summary reported unhealthy state: %', v_recon_summary;
        END IF;
    END IF;
END $$;

COMMIT;
