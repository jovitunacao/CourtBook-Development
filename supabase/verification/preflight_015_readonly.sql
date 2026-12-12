-- ==============================================================================
-- LockaCourt — Read-Only Preflight Verification for Migration 015
-- ==============================================================================

SELECT 'prerequisite_tables_present' AS check_name,
       COUNT(*) = 6 AS ok
FROM information_schema.tables
WHERE table_schema = 'public'
  AND table_name IN (
    'clubs',
    'club_officers',
    'club_membership_requests',
    'club_memberships',
    'club_audit_events',
    'player_profiles'
  );

SELECT 'prerequisite_014_functions_present' AS check_name,
       COUNT(DISTINCT p.proname) = 4 AS ok
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND p.proname IN (
    'has_club_permission',
    'submit_club_membership_request',
    'review_club_membership_request',
    'get_org_clubs_snapshot'
  );

SELECT 'existing_membership_requests_count' AS check_name,
       COUNT(*)::INT AS count
FROM public.club_membership_requests;
