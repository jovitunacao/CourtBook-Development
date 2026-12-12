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

SELECT 'rls_enabled_on_all_24_new_tables' AS check_name,
       COUNT(*) = 24 AND BOOL_AND(c.relrowsecurity) AS ok
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND c.relname IN (
    'player_profiles', 'player_sports', 'player_connections', 'player_blocks',
    'player_activity_listings', 'player_activity_reports',
    'clubs', 'club_facilities', 'club_officers', 'club_audit_events',
    'club_membership_tiers', 'club_membership_benefits', 'club_benefit_redemptions',
    'club_membership_requests', 'club_memberships', 'club_invitations',
    'club_announcements', 'club_events',
    'open_play_attendance', 'open_play_matches', 'open_play_match_participants',
    'open_play_match_audit_events', 'player_match_stats', 'player_sport_stats'
  );

SELECT 'no_anon_privileges_on_24_new_tables' AS check_name,
       NOT EXISTS (
         SELECT 1 FROM information_schema.role_table_grants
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
           )
           AND grantee = 'anon'
       ) AS ok;

SELECT 'no_direct_client_write_grants_on_24_new_tables' AS check_name,
       NOT EXISTS (
         SELECT 1 FROM information_schema.role_table_grants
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
           )
           AND grantee IN ('PUBLIC', 'anon', 'authenticated')
           AND privilege_type IN ('INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER')
       ) AS ok;

SELECT 'no_direct_client_stats_mutations' AS check_name,
       NOT EXISTS (
         SELECT 1 FROM information_schema.role_table_grants
         WHERE table_schema = 'public'
           AND table_name IN ('player_match_stats', 'player_sport_stats')
           AND grantee IN ('anon', 'authenticated')
           AND privilege_type IN ('INSERT', 'UPDATE', 'DELETE')
       ) AS ok;

SELECT 'all_011_013_security_definer_search_path_pinned' AS check_name,
       NOT EXISTS (
         SELECT 1 FROM pg_proc p
         JOIN pg_namespace n ON n.oid = p.pronamespace
         WHERE n.nspname = 'public'
           AND p.prosecdef = TRUE
           AND p.proname IN (
             'are_players_blocked', 'get_my_account_capabilities', 'issue_my_player_identity_qr',
             'get_my_player_profile', 'upsert_my_player_profile', 'upsert_my_player_sport',
             'remove_my_player_sport', 'get_my_player_bookings', 'discover_players',
             'send_player_connection_request', 'respond_player_connection_request', 'block_player',
             'create_player_activity_listing', 'get_active_activity_listings', 'report_activity_listing',
             'get_my_player_connections',
             'has_club_permission', 'create_club', 'assign_club_officer', 'create_club_tier',
             'create_club_benefit', 'redeem_club_benefit', 'submit_club_membership_request',
             'withdraw_club_membership_request', 'review_club_membership_request', 'update_club_membership_status',
             'create_club_announcement', 'create_club_event', 'get_public_clubs_directory',
             'get_public_club_detail', 'get_my_club_memberships_and_requests', 'get_org_clubs_snapshot',
             'get_my_clubs_feed', 'preview_booking_membership_benefit', 'verify_ecosystem_qr_pass',
             'generate_open_play_qr_token_parts', 'sync_op_reg_to_attendance', 'recompute_player_sport_stats',
             'verify_open_play_entry_eligibility', 'join_free_open_play_session', 'create_open_play_checkout_hold',
             'get_ecosystem_open_play_sessions', 'configure_open_play_session_access',
             'checkin_open_play_participant', 'update_open_play_attendance_status',
             'create_open_play_match', 'complete_open_play_match', 'correct_open_play_match_score',
             'issue_open_play_tv_token', 'get_open_play_live_board', 'get_sanitized_open_play_tv_display',
             'get_my_player_stats_and_history'
           )
           AND NOT EXISTS (
             SELECT 1 FROM unnest(COALESCE(p.proconfig, ARRAY[]::text[])) cfg
             WHERE cfg LIKE 'search_path=%'
           )
       ) AS ok;
