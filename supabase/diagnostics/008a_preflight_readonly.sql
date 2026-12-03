-- ==============================================================================
-- LockaCourt — Read-Only Production Preflight Verification SQL
-- File: supabase/diagnostics/008a_preflight_readonly.sql
-- Target Project: ouxlradqiuepqumkbdfj (Hosted Supabase — READ-ONLY INSPECTION)
--
-- SAFETY:
--   Contains ONLY read-only SELECT queries. Performs ZERO writes, DDL, or
--   privilege changes. Run before applying 008a_financial_infrastructure_recovery.sql.
-- ==============================================================================

-- 1. Core Financial, Booking & Open Play Table Presence
WITH expected_tables(table_name) AS (
    VALUES
        ('organizations'),
        ('organization_members'),
        ('organization_balances'),
        ('facilities'),
        ('courts'),
        ('court_blocked_times'),
        ('court_allocations'),
        ('reservations'),
        ('booking_idempotency_keys'),
        ('platform_billing_config'),
        ('platform_checkout_controls'),
        ('platform_fee_policy_controls'),
        ('financial_transactions'),
        ('ledger_entries'),
        ('payments'),
        ('provider_webhook_events'),
        ('settlement_batches'),
        ('settlement_items'),
        ('payout_methods'),
        ('payouts'),
        ('payout_lifecycle_logs'),
        ('facility_equipment_items'),
        ('reservation_equipment_items'),
        ('open_play_settings'),
        ('open_play_sessions')
)
SELECT
    e.table_name,
    (t.table_name IS NOT NULL) AS exists_in_public,
    COALESCE(c.relrowsecurity, false) AS rls_enabled
FROM expected_tables e
LEFT JOIN information_schema.tables t
    ON t.table_schema = 'public' AND t.table_name = e.table_name
LEFT JOIN pg_class c
    ON c.relname = e.table_name
   AND c.relnamespace = 'public'::regnamespace
ORDER BY e.table_name;


-- 2. Expected Financial & Checkout Function Status & Security Posture
WITH expected_functions(proname, expected_acl_tier) AS (
    VALUES
        -- Ledger Trigger Functions (005a2)
        ('enforce_financial_tx_canonical_hash', 'TRIGGER_INTERNAL'),
        ('enforce_positive_ledger_entry_amount', 'TRIGGER_INTERNAL'),
        -- Payout/Webhook Trigger Functions (005b1)
        ('fn_protect_payout_lifecycle_logs_immutability', 'TRIGGER_INTERNAL'),
        ('fn_protect_webhook_inbox_immutability', 'TRIGGER_INTERNAL'),
        ('fn_validate_payment_status_transition', 'TRIGGER_INTERNAL'),
        ('fn_validate_payout_status_transition', 'TRIGGER_INTERNAL'),
        ('fn_audit_payout_lifecycle', 'TRIGGER_INTERNAL'),
        -- Internal Ledger Procedures (005a1 / 005a2 — revoked from ALL roles)
        ('post_journal_entry_internal', 'INTERNAL_REVOKED_ALL'),
        ('post_booking_settlement_event', 'INTERNAL_REVOKED_ALL'),
        ('post_funds_cleared_event', 'INTERNAL_REVOKED_ALL'),
        ('post_refund_reversal_event', 'INTERNAL_REVOKED_ALL'),
        ('post_chargeback_adjustment_event', 'INTERNAL_REVOKED_ALL'),
        ('post_gateway_fee_assessment_event', 'INTERNAL_REVOKED_ALL'),
        ('post_payout_reserve_event', 'INTERNAL_REVOKED_ALL'),
        ('post_payout_disbursement_event', 'INTERNAL_REVOKED_ALL'),
        ('post_payout_failed_release_event', 'INTERNAL_REVOKED_ALL'),
        ('post_excess_or_late_payment_event', 'INTERNAL_REVOKED_ALL'),
        -- Edge-Only Payment & Booking Procedures (service_role ONLY)
        ('create_booking_checkout_session', 'SERVICE_ROLE_ONLY'),
        ('create_rental_checkout_session', 'SERVICE_ROLE_ONLY'),
        ('bind_provider_checkout_session', 'SERVICE_ROLE_ONLY'),
        ('process_verified_payment_event', 'SERVICE_ROLE_ONLY'),
        ('process_verified_refund_event', 'SERVICE_ROLE_ONLY'),
        ('process_settlement_clearing', 'SERVICE_ROLE_ONLY'),
        ('confirm_owner_payout_disbursement', 'SERVICE_ROLE_ONLY'),
        ('fail_owner_payout_release', 'SERVICE_ROLE_ONLY'),
        -- Authenticated Owner/Admin + Service Procedures
        ('request_owner_payout', 'AUTHENTICATED_AND_SERVICE'),
        ('reconcile_organization_finances', 'AUTHENTICATED_AND_SERVICE'),
        ('get_financial_reconciliation_summary', 'AUTHENTICATED_AND_SERVICE')
)
SELECT
    e.proname,
    e.expected_acl_tier,
    (p.oid IS NOT NULL) AS exists_in_db,
    p.oid::regprocedure::text AS signature,
    p.prosecdef AS is_security_definer,
    p.proconfig AS function_config,
    CASE WHEN p.oid IS NOT NULL THEN has_function_privilege('public', p.oid, 'EXECUTE') END AS public_exec,
    CASE WHEN p.oid IS NOT NULL THEN has_function_privilege('anon', p.oid, 'EXECUTE') END AS anon_exec,
    CASE WHEN p.oid IS NOT NULL THEN has_function_privilege('authenticated', p.oid, 'EXECUTE') END AS authenticated_exec,
    CASE WHEN p.oid IS NOT NULL THEN has_function_privilege('service_role', p.oid, 'EXECUTE') END AS service_role_exec
FROM expected_functions e
LEFT JOIN pg_proc p
    ON p.proname = e.proname
   AND p.pronamespace = 'public'::regnamespace
ORDER BY e.expected_acl_tier, e.proname;


-- 3. Expected Financial Triggers Presence
WITH expected_triggers(table_name, trigger_name) AS (
    VALUES
        ('financial_transactions', 'trg_enforce_financial_tx_canonical_hash'),
        ('financial_transactions', 'tr_prevent_financial_transactions_mutation'),
        ('ledger_entries', 'trg_enforce_positive_ledger_entry_amount'),
        ('ledger_entries', 'tr_prevent_ledger_entries_mutation'),
        ('payments', 'trg_validate_payment_status_transition'),
        ('provider_webhook_events', 'trg_protect_webhook_inbox_immutability'),
        ('payouts', 'trg_validate_payout_status_transition'),
        ('payouts', 'trg_audit_payout_lifecycle'),
        ('payout_lifecycle_logs', 'trg_protect_payout_lifecycle_logs_immutability'),
        ('organizations', 'tr_seed_organization_balance_on_create'),
        ('reservations', 'prevent_rental_reservation_reschedule')
)
SELECT
    e.table_name,
    e.trigger_name,
    (t.oid IS NOT NULL) AS exists_in_db,
    t.tgenabled AS trigger_enabled_mode
FROM expected_triggers e
LEFT JOIN pg_class c
    ON c.relname = e.table_name
   AND c.relnamespace = 'public'::regnamespace
LEFT JOIN pg_trigger t
    ON t.tgrelid = c.oid
   AND t.tgname = e.trigger_name
   AND NOT t.tgisinternal
ORDER BY e.table_name, e.trigger_name;


-- 4. Expected Financial Audit & Security Views Presence
WITH expected_views(view_name) AS (
    VALUES
        ('v_transaction_double_entry_audit'),
        ('v_payment_commission_audit'),
        ('v_payout_lifecycle_reconciliation'),
        ('v_financial_reconciliation_overview'),
        ('v_masked_payout_methods')
)
SELECT
    e.view_name,
    (v.table_name IS NOT NULL) AS exists_in_db,
    pg_class.reloptions AS view_options
FROM expected_views e
LEFT JOIN information_schema.views v
    ON v.table_schema = 'public' AND v.table_name = e.view_name
LEFT JOIN pg_class
    ON pg_class.relname = e.view_name
   AND pg_class.relnamespace = 'public'::regnamespace
ORDER BY e.view_name;


-- 5. Expected Constraints & Webhook Inbox Columns Check
WITH expected_constraints(table_name, constraint_name) AS (
    VALUES
        ('financial_transactions', 'uq_financial_tx_id_org'),
        ('financial_transactions', 'chk_financial_tx_canonical_hash_md5'),
        ('payments', 'uq_payments_id_org_facility'),
        ('payments', 'chk_payments_refunded_le_captured'),
        ('payments', 'chk_payment_amount_split'),
        ('payments', 'chk_payments_provider_name'),
        ('provider_webhook_events', 'chk_provider_webhook_events_provider_name'),
        ('settlement_batches', 'chk_settlement_batches_provider_name'),
        ('settlement_items', 'fk_settlement_items_payment_org_fac'),
        ('payout_methods', 'uq_payout_methods_id_org'),
        ('payout_methods', 'chk_payout_methods_provider_name'),
        ('payouts', 'uq_payouts_id_org'),
        ('payouts', 'fk_payouts_method_org'),
        ('payouts', 'fk_payouts_journal_reserve_org'),
        ('payouts', 'fk_payouts_journal_terminal_org'),
        ('payout_lifecycle_logs', 'fk_payout_lifecycle_logs_payout_org')
)
SELECT
    e.table_name,
    e.constraint_name,
    (con.oid IS NOT NULL) AS exists_in_db,
    pg_get_constraintdef(con.oid) AS definition
FROM expected_constraints e
LEFT JOIN pg_class c
    ON c.relname = e.table_name
   AND c.relnamespace = 'public'::regnamespace
LEFT JOIN pg_constraint con
    ON con.conrelid = c.oid
   AND con.conname = e.constraint_name
ORDER BY e.table_name, e.constraint_name;

SELECT
    c.column_name,
    (col.column_name IS NOT NULL) AS exists_on_provider_webhook_events,
    col.data_type,
    col.is_nullable,
    col.column_default
FROM (VALUES ('id'), ('created_at'), ('updated_at'), ('received_at'), ('processing_state')) AS c(column_name)
LEFT JOIN information_schema.columns col
    ON col.table_schema = 'public'
   AND col.table_name = 'provider_webhook_events'
   AND col.column_name = c.column_name
ORDER BY c.column_name;

SELECT
    c.column_name,
    col.data_type,
    col.is_nullable
FROM (VALUES ('canonical_payload_hash')) AS c(column_name)
LEFT JOIN information_schema.columns col
    ON col.table_schema = 'public'
   AND col.table_name = 'financial_transactions'
   AND col.column_name = c.column_name;


-- 6. Data Integrity & Baseline Row Count Checks (Zero-Loss Verification)
SELECT 'organizations' AS entity, count(*) AS row_count FROM public.organizations
UNION ALL SELECT 'organization_balances', count(*) FROM public.organization_balances
UNION ALL SELECT 'facilities', count(*) FROM public.facilities
UNION ALL SELECT 'courts', count(*) FROM public.courts
UNION ALL SELECT 'reservations', count(*) FROM public.reservations
UNION ALL SELECT 'court_allocations', count(*) FROM public.court_allocations
UNION ALL SELECT 'open_play_settings', count(*) FROM public.open_play_settings
UNION ALL SELECT 'financial_transactions', count(*) FROM public.financial_transactions
UNION ALL SELECT 'ledger_entries', count(*) FROM public.ledger_entries
UNION ALL SELECT 'payments', count(*) FROM public.payments
UNION ALL SELECT 'provider_webhook_events', count(*) FROM public.provider_webhook_events
UNION ALL SELECT 'settlement_batches', count(*) FROM public.settlement_batches
UNION ALL SELECT 'settlement_items', count(*) FROM public.settlement_items
UNION ALL SELECT 'payout_methods', count(*) FROM public.payout_methods
UNION ALL SELECT 'payouts', count(*) FROM public.payouts
UNION ALL SELECT 'payout_lifecycle_logs', count(*) FROM public.payout_lifecycle_logs;

SELECT
    count(*) FILTER (WHERE canonical_payload_hash IS NULL OR canonical_payload_hash !~ '^[0-9a-f]{32}$') AS invalid_canonical_hash_rows
FROM public.financial_transactions;

SELECT
    count(*) FILTER (WHERE expected_amount IS DISTINCT FROM (commission_amount + owner_gross_share)) AS invalid_payment_split_rows,
    count(*) FILTER (WHERE refunded_amount > captured_amount) AS invalid_payment_refund_rows
FROM public.payments;

SELECT
    (SELECT count(*) FROM (SELECT 1 FROM public.payouts GROUP BY id, organization_id HAVING count(*) > 1) d) AS duplicate_payout_id_org_groups,
    (SELECT count(*) FROM public.payouts p WHERE NOT EXISTS (SELECT 1 FROM public.payout_methods pm WHERE pm.id = p.payout_method_id AND pm.organization_id = p.organization_id)) AS orphan_payout_method_rows,
    (SELECT count(*) FROM public.payout_lifecycle_logs l WHERE NOT EXISTS (SELECT 1 FROM public.payouts p WHERE p.id = l.payout_id AND p.organization_id = l.organization_id)) AS orphan_payout_log_rows;


-- 7. Billing Rate, Circuit Breaker & Open Play Baseline Status
SELECT id, default_commission_rate, min_payout_amount, max_payout_amount, is_provisional
FROM public.platform_billing_config;

SELECT id, new_checkouts_enabled, in_flight_completion_enabled, webhook_settlement_enabled, payout_requests_enabled
FROM public.platform_checkout_controls;

SELECT
    count(*) AS facilities_with_open_play_settings,
    count(*) FILTER (WHERE is_enabled = true) AS open_play_enabled_count
FROM public.open_play_settings;
