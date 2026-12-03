-- ==============================================================================
-- LockaCourt — Read-Only Post-Deployment Verification SQL
-- File: supabase/diagnostics/008a_postflight_verify.sql
-- Target Project: ouxlradqiuepqumkbdfj (Hosted Supabase — READ-ONLY VERIFICATION)
--
-- SAFETY:
--   Contains ONLY read-only SELECT queries. Run immediately after applying
--   supabase/migrations/008a_financial_infrastructure_recovery.sql.
-- ==============================================================================

-- 1. All 13+ Recovered & Core Financial Functions Present + ACL Matrix Verified
WITH expected_functions(proname, expected_tier, req_pub, req_anon, req_auth, req_svc) AS (
    VALUES
        -- Trigger functions
        ('enforce_financial_tx_canonical_hash', 'TRIGGER_INTERNAL', true, true, true, true),
        ('enforce_positive_ledger_entry_amount', 'TRIGGER_INTERNAL', true, true, true, true),
        ('fn_protect_payout_lifecycle_logs_immutability', 'TRIGGER_INTERNAL', true, true, true, true),
        ('fn_protect_webhook_inbox_immutability', 'TRIGGER_INTERNAL', true, true, true, true),
        ('fn_validate_payment_status_transition', 'TRIGGER_INTERNAL', true, true, true, true),
        ('fn_validate_payout_status_transition', 'TRIGGER_INTERNAL', true, true, true, true),
        ('fn_audit_payout_lifecycle', 'TRIGGER_INTERNAL', true, true, true, true),
        -- Internal double-entry journal engine & wrappers (Zero-Trust: FALSE for all API roles)
        ('post_journal_entry_internal', 'INTERNAL_REVOKED_ALL', false, false, false, false),
        ('post_booking_settlement_event', 'INTERNAL_REVOKED_ALL', false, false, false, false),
        ('post_funds_cleared_event', 'INTERNAL_REVOKED_ALL', false, false, false, false),
        ('post_refund_reversal_event', 'INTERNAL_REVOKED_ALL', false, false, false, false),
        ('post_chargeback_adjustment_event', 'INTERNAL_REVOKED_ALL', false, false, false, false),
        ('post_gateway_fee_assessment_event', 'INTERNAL_REVOKED_ALL', false, false, false, false),
        ('post_payout_reserve_event', 'INTERNAL_REVOKED_ALL', false, false, false, false),
        ('post_payout_disbursement_event', 'INTERNAL_REVOKED_ALL', false, false, false, false),
        ('post_payout_failed_release_event', 'INTERNAL_REVOKED_ALL', false, false, false, false),
        ('post_excess_or_late_payment_event', 'INTERNAL_REVOKED_ALL', false, false, false, false),
        -- Edge-only checkout & settlement RPCs (service_role ONLY)
        ('create_booking_checkout_session', 'SERVICE_ROLE_ONLY', false, false, false, true),
        ('create_rental_checkout_session', 'SERVICE_ROLE_ONLY', false, false, false, true),
        ('bind_provider_checkout_session', 'SERVICE_ROLE_ONLY', false, false, false, true),
        ('process_verified_payment_event', 'SERVICE_ROLE_ONLY', false, false, false, true),
        ('process_verified_refund_event', 'SERVICE_ROLE_ONLY', false, false, false, true),
        ('process_settlement_clearing', 'SERVICE_ROLE_ONLY', false, false, false, true),
        ('confirm_owner_payout_disbursement', 'SERVICE_ROLE_ONLY', false, false, false, true),
        ('fail_owner_payout_release', 'SERVICE_ROLE_ONLY', false, false, false, true),
        -- Authenticated owner/admin + service_role RPCs
        ('request_owner_payout', 'AUTHENTICATED_AND_SERVICE', false, false, true, true),
        ('reconcile_organization_finances', 'AUTHENTICATED_AND_SERVICE', false, false, true, true),
        ('get_financial_reconciliation_summary', 'AUTHENTICATED_AND_SERVICE', false, false, true, true)
)
SELECT
    e.proname,
    e.expected_tier,
    p.oid::regprocedure::text AS signature,
    p.prosecdef AS is_security_definer,
    p.proconfig AS proconfig,
    CASE
        WHEN p.oid IS NULL THEN 'FAIL: MISSING'
        WHEN e.expected_tier != 'TRIGGER_INTERNAL' AND NOT (
            has_function_privilege('public', p.oid, 'EXECUTE') = e.req_pub
            AND has_function_privilege('anon', p.oid, 'EXECUTE') = e.req_anon
            AND has_function_privilege('authenticated', p.oid, 'EXECUTE') = e.req_auth
            AND has_function_privilege('service_role', p.oid, 'EXECUTE') = e.req_svc
        ) THEN 'FAIL: ACL_MISMATCH'
        WHEN e.expected_tier IN ('INTERNAL_REVOKED_ALL', 'SERVICE_ROLE_ONLY', 'AUTHENTICATED_AND_SERVICE')
             AND (NOT p.prosecdef OR p.proconfig IS NULL OR NOT ('search_path=public, pg_temp' = ANY(p.proconfig)))
        THEN 'FAIL: SECURITY_DEFINER_OR_SEARCH_PATH'
        ELSE 'PASS'
    END AS verification_status
FROM expected_functions e
LEFT JOIN pg_proc p
    ON p.proname = e.proname
   AND p.pronamespace = 'public'::regnamespace
ORDER BY verification_status DESC, e.expected_tier, e.proname;


-- 2. All Triggers Verification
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
        ('payout_lifecycle_logs', 'trg_protect_payout_lifecycle_logs_immutability')
)
SELECT
    e.table_name,
    e.trigger_name,
    CASE
        WHEN t.oid IS NOT NULL AND t.tgenabled = 'O' THEN 'PASS'
        ELSE 'FAIL'
    END AS verification_status
FROM expected_triggers e
LEFT JOIN pg_class c
    ON c.relname = e.table_name
   AND c.relnamespace = 'public'::regnamespace
LEFT JOIN pg_trigger t
    ON t.tgrelid = c.oid
   AND t.tgname = e.trigger_name
   AND NOT t.tgisinternal
ORDER BY e.table_name, e.trigger_name;


-- 3. All 4 Audit Views + Masked View Security Invoker & Privileges Verification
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
    c.reloptions,
    has_table_privilege('public', c.oid, 'SELECT') AS public_select,
    has_table_privilege('anon', c.oid, 'SELECT') AS anon_select,
    has_table_privilege('authenticated', c.oid, 'SELECT') AS authenticated_select,
    has_table_privilege('service_role', c.oid, 'SELECT') AS service_role_select,
    CASE
        WHEN c.oid IS NOT NULL
         AND 'security_invoker=true' = ANY(COALESCE(c.reloptions, ARRAY[]::text[]))
         AND NOT has_table_privilege('public', c.oid, 'SELECT')
         AND NOT has_table_privilege('anon', c.oid, 'SELECT')
         AND has_table_privilege('authenticated', c.oid, 'SELECT')
        THEN 'PASS'
        ELSE 'FAIL'
    END AS verification_status
FROM expected_views e
LEFT JOIN pg_class c
    ON c.relname = e.view_name
   AND c.relnamespace = 'public'::regnamespace
   AND c.relkind = 'v'
ORDER BY e.view_name;


-- 4. Schema Constraints & Columns Verification
WITH expected_constraints(table_name, constraint_name) AS (
    VALUES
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
    CASE WHEN con.oid IS NOT NULL THEN 'PASS' ELSE 'FAIL' END AS verification_status,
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
    CASE
        WHEN EXISTS (
            SELECT 1 FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = 'financial_transactions'
              AND column_name = 'canonical_payload_hash' AND is_nullable = 'NO'
        ) THEN 'PASS'
        ELSE 'FAIL'
    END AS canonical_payload_hash_not_null_status,
    CASE
        WHEN EXISTS (
            SELECT 1 FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = 'provider_webhook_events'
              AND column_name = 'updated_at' AND is_nullable = 'NO'
        ) THEN 'PASS'
        ELSE 'FAIL'
    END AS webhook_updated_at_status,
    CASE
        WHEN EXISTS (
            SELECT 1 FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = 'provider_webhook_events'
              AND column_name = 'created_at' AND is_nullable = 'NO'
        ) THEN 'PASS'
        ELSE 'FAIL'
    END AS webhook_created_at_status;


-- 5. Preserved Configuration, Booking & Open Play Parity Verification
SELECT
    default_commission_rate,
    CASE WHEN default_commission_rate = 0.0500 THEN 'PASS' ELSE 'FAIL' END AS commission_rate_status
FROM public.platform_billing_config
WHERE id = 1;

SELECT
    count(*) AS facilities_with_open_play_settings,
    count(*) FILTER (WHERE is_enabled = true) AS enabled_count,
    CASE WHEN count(*) FILTER (WHERE is_enabled = true) = 0 THEN 'PASS' ELSE 'FAIL' END AS open_play_disabled_status
FROM public.open_play_settings;

SELECT
    (SELECT count(*) FROM public.reservations WHERE status IN ('confirmed', 'pending')) AS active_reservations,
    (SELECT count(*) FROM public.court_allocations WHERE allocation_type = 'reservation') AS reservation_allocations;

SELECT public.get_financial_reconciliation_summary(NULL) AS financial_reconciliation_summary;
