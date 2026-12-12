-- ==============================================================================
-- LockaCourt — Postflight Verification for Migration 014
-- ==============================================================================

SELECT 'clubs_lifecycle_columns_present' AS check_name,
       COUNT(*) = 4 AS ok
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name = 'clubs'
  AND column_name IN ('deleted_at', 'deleted_by', 'archived_reason', 'published_at');

SELECT 'clubs_slug_immutability_trigger_present' AS check_name,
       EXISTS (
         SELECT 1 FROM pg_trigger t
         JOIN pg_class c ON c.oid = t.tgrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = 'public'
           AND c.relname = 'clubs'
           AND t.tgname = 'tr_prevent_clubs_slug_and_org_mutation'
           AND NOT t.tgisinternal
       ) AS ok;

SELECT 'all_014_functions_present_and_search_path_pinned' AS check_name,
       (
         SELECT COUNT(DISTINCT p.proname)
         FROM pg_proc p
         JOIN pg_namespace n ON n.oid = p.pronamespace
         WHERE n.nspname = 'public'
           AND p.proname IN (
             'normalize_club_slug',
             'generate_unique_club_slug',
             'prevent_clubs_slug_and_org_mutation',
             'is_valid_club_media_path',
             'is_club_media_manageable',
             'is_club_media_readable',
             'create_club',
             'update_club_details',
             'set_club_published_status',
             'archive_club',
             'restore_club',
             'get_public_clubs_directory',
             'get_public_club_detail',
             'get_org_clubs_snapshot'
           )
       ) = 14
       AND NOT EXISTS (
         SELECT 1
         FROM pg_proc p
         JOIN pg_namespace n ON n.oid = p.pronamespace
         WHERE n.nspname = 'public'
           AND p.proname IN (
             'normalize_club_slug',
             'generate_unique_club_slug',
             'prevent_clubs_slug_and_org_mutation',
             'is_valid_club_media_path',
             'is_club_media_manageable',
             'is_club_media_readable',
             'create_club',
             'update_club_details',
             'set_club_published_status',
             'archive_club',
             'restore_club',
             'get_public_clubs_directory',
             'get_public_club_detail',
             'get_org_clubs_snapshot'
           )
           AND NOT EXISTS (
             SELECT 1 FROM unnest(COALESCE(p.proconfig, ARRAY[]::text[])) cfg
             WHERE cfg LIKE 'search_path=%'
           )
       ) AS ok;

SELECT 'no_anon_execute_on_014_admin_or_mutation_rpcs' AS check_name,
       NOT EXISTS (
         SELECT 1
         FROM pg_proc p
         JOIN pg_namespace n ON n.oid = p.pronamespace
         WHERE n.nspname = 'public'
           AND p.proname IN (
             'generate_unique_club_slug',
             'prevent_clubs_slug_and_org_mutation',
             'is_club_media_manageable',
             'create_club',
             'update_club_details',
             'set_club_published_status',
             'archive_club',
             'restore_club',
             'get_org_clubs_snapshot'
           )
           AND has_function_privilege('anon', p.oid, 'EXECUTE')
       ) AS ok;
