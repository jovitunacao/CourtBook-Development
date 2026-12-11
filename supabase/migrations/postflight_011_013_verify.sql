-- ==============================================================================
-- LockaCourt — Postflight Verification for Migrations 011..013
-- ==============================================================================
SELECT 'all_011_013_tables_present' AS check_name,
       COUNT(*) = 24 AS ok
FROM information_schema.tables
WHERE table_schema = 'public'
  AND table_name IN (
    'player_profiles', 'player_sports', 'player_connections', 'player_blocks',
    'player_activity_listings', 'player_activity_reports',
    'clubs', 'club_facilities', 'club_officers', 'club_audit_events',
    'club_membership_tiers', 'club_membership_benefits', 'club_benefit_redemptions',
    'club_membership_requests', 'club_memberships', 'club_invitations',
    'club_announcements', 'club_events',
    'open_play_attendance', 'open_play_matches', 'open_play_match_participants',
    'open_play_match_audit_events', 'player_match_stats', 'player_sport_stats'
  );

SELECT 'rls_enabled_on_new_tables' AS check_name,
       BOOL_AND(c.relrowsecurity) AS ok
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND c.relname IN (
    'player_profiles', 'player_sports', 'player_connections', 'player_blocks',
    'clubs', 'club_facilities', 'club_membership_tiers', 'club_membership_benefits',
    'club_membership_requests', 'club_memberships', 'club_audit_events',
    'open_play_attendance', 'open_play_matches', 'open_play_match_participants',
    'player_match_stats', 'player_sport_stats'
  );

SELECT 'no_direct_client_stats_mutations' AS check_name,
       NOT EXISTS (
         SELECT 1 FROM information_schema.role_table_grants
         WHERE table_schema = 'public'
           AND table_name IN ('player_match_stats', 'player_sport_stats')
           AND grantee IN ('anon', 'authenticated')
           AND privilege_type IN ('INSERT', 'UPDATE', 'DELETE')
       ) AS ok;
