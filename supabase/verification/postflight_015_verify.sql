-- ==============================================================================
-- LockaCourt — Postflight Verification for Migration 015
-- ==============================================================================

SELECT 'notifications_and_consents_tables_present' AS check_name,
       COUNT(*) = 2 AS ok
FROM information_schema.tables
WHERE table_schema = 'public'
  AND table_name IN ('notifications', 'club_membership_consents');

SELECT 'rls_enabled_on_015_tables' AS check_name,
       COUNT(*) = 2 AS ok
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND c.relname IN ('notifications', 'club_membership_consents')
  AND c.relrowsecurity = TRUE;

SELECT 'consent_columns_present_on_club_membership_requests' AS check_name,
       COUNT(*) = 5 AS ok
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name = 'club_membership_requests'
  AND column_name IN (
    'consent_recorded',
    'consent_version',
    'consent_timestamp',
    'data_sharing_scope',
    'is_legacy_without_consent'
  );

SELECT 'consent_immutability_trigger_present' AS check_name,
       EXISTS (
         SELECT 1 FROM pg_trigger t
         JOIN pg_class c ON c.oid = t.tgrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = 'public'
           AND c.relname = 'club_membership_consents'
           AND t.tgname = 'tr_prevent_club_membership_consent_mutation'
           AND NOT t.tgisinternal
       ) AS ok;

SELECT 'single_submit_club_membership_request_signature_only' AS check_name,
       COUNT(*) = 1 AS ok
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND p.proname = 'submit_club_membership_request';

SELECT 'all_015_functions_present_and_search_path_pinned' AS check_name,
       (
         SELECT COUNT(DISTINCT p.proname)
         FROM pg_proc p
         JOIN pg_namespace n ON n.oid = p.pronamespace
         WHERE n.nspname = 'public'
           AND p.proname IN (
             'prevent_club_membership_consent_mutation',
             'submit_club_membership_request',
             'review_club_membership_request',
             'withdraw_club_membership_request',
             'get_my_club_memberships_and_requests',
             'get_org_clubs_snapshot',
             'get_club_membership_application_detail',
             'get_my_notifications',
             'mark_notification_read',
             'mark_all_notifications_read'
           )
       ) = 10
       AND NOT EXISTS (
         SELECT 1
         FROM pg_proc p
         JOIN pg_namespace n ON n.oid = p.pronamespace
         WHERE n.nspname = 'public'
           AND p.proname IN (
             'prevent_club_membership_consent_mutation',
             'submit_club_membership_request',
             'review_club_membership_request',
             'withdraw_club_membership_request',
             'get_my_club_memberships_and_requests',
             'get_org_clubs_snapshot',
             'get_club_membership_application_detail',
             'get_my_notifications',
             'mark_notification_read',
             'mark_all_notifications_read'
           )
           AND NOT EXISTS (
             SELECT 1 FROM unnest(COALESCE(p.proconfig, ARRAY[]::text[])) cfg
             WHERE cfg LIKE 'search_path=%'
           )
       ) AS ok;

SELECT 'no_anon_execute_on_015_rpcs' AS check_name,
       NOT EXISTS (
         SELECT 1
         FROM pg_proc p
         JOIN pg_namespace n ON n.oid = p.pronamespace
         WHERE n.nspname = 'public'
           AND p.proname IN (
             'prevent_club_membership_consent_mutation',
             'submit_club_membership_request',
             'review_club_membership_request',
             'withdraw_club_membership_request',
             'get_my_club_memberships_and_requests',
             'get_org_clubs_snapshot',
             'get_club_membership_application_detail',
             'get_my_notifications',
             'mark_notification_read',
             'mark_all_notifications_read'
           )
           AND has_function_privilege('anon', p.oid, 'EXECUTE')
       ) AS ok;
