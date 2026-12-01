-- ==============================================================================
-- LockaCourt — Stage 2.1 Read-Only Production Preflight Verification Queries
-- File: supabase/verification/stage2_1_preflight_verification.sql
--
-- PURPOSE:
--   Execute manually in the Supabase SQL Editor BEFORE deploying 007A / 007B.
--   Strictly READ-ONLY (SELECT queries only; zero writes or locks).
--   Determines:
--     1. Whether migrations 005G, 006A, 006B, and 007A are already applied.
--     2. Whether any premature completed Open Play sessions exist (if 007A was applied).
--     3. Whether any expired pending reservation holds or legacy overlaps exist.
--     4. Whether active database sessions/locks are currently touching core tables.
-- ==============================================================================

-- 1. Determine current migration schema footprint (005E-007A)
SELECT
    obj.check_name,
    obj.present
FROM (
    SELECT '005e_005g_payments_hitpay_column_and_webhooks' AS check_name,
           EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'provider_webhook_events') AS present
    UNION ALL
    SELECT '006a_facility_equipment_items',
           EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'facility_equipment_items')
    UNION ALL
    SELECT '006b_reservation_equipment_items',
           EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'reservation_equipment_items')
    UNION ALL
    SELECT '007a_open_play_settings',
           EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'open_play_settings')
    UNION ALL
    SELECT '007a_open_play_sessions',
           EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'open_play_sessions')
    UNION ALL
    SELECT '007a_court_allocations',
           EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'court_allocations')
    UNION ALL
    SELECT '007b_expire_court_stale_reservations',
           EXISTS (
               SELECT 1 FROM pg_proc p
               JOIN pg_namespace n ON n.oid = p.pronamespace
               WHERE n.nspname = 'public' AND p.proname = 'expire_court_stale_reservations'
           )
) AS obj
ORDER BY obj.check_name;

-- 2. Inspect Supabase migration tracking table if present (safe across pg versions)
SELECT version, name
FROM supabase_migrations.schema_migrations
ORDER BY version DESC
LIMIT 20;

-- 3. Check active reservations, unexpired holds, and expired pending holds awaiting cleanup
SELECT
    COUNT(*) FILTER (WHERE status = 'confirmed') AS confirmed_reservations,
    COUNT(*) FILTER (WHERE status = 'pending' AND (hold_expires_at IS NULL OR hold_expires_at > now())) AS active_pending_holds,
    COUNT(*) FILTER (WHERE status = 'pending' AND hold_expires_at IS NOT NULL AND hold_expires_at <= now()) AS expired_pending_holds,
    MIN(hold_expires_at) FILTER (WHERE status = 'pending' AND hold_expires_at IS NOT NULL AND hold_expires_at <= now()) AS oldest_expired_hold
FROM public.reservations;

-- 4. Detect overlapping active/pending reservations or maintenance blocks (must return 0 rows)
SELECT
    'res_vs_res' AS conflict_kind,
    r1.id AS entity_1,
    r2.id AS entity_2,
    r1.court_id,
    r1.start_time,
    r1.end_time
FROM public.reservations r1
JOIN public.reservations r2
  ON r1.court_id = r2.court_id
 AND r1.id < r2.id
 AND tstzrange(r1.start_time, r1.end_time, '[)') && tstzrange(r2.start_time, r2.end_time, '[)')
WHERE r1.status IN ('confirmed', 'pending')
  AND r2.status IN ('confirmed', 'pending')
UNION ALL
SELECT
    'res_vs_block' AS conflict_kind,
    r.id AS entity_1,
    b.id AS entity_2,
    r.court_id,
    r.start_time,
    r.end_time
FROM public.reservations r
JOIN public.court_blocked_times b
  ON b.court_id = r.court_id
 AND tstzrange(r.start_time, r.end_time, '[)') && tstzrange(b.start_time, b.end_time, '[)')
WHERE r.status IN ('confirmed', 'pending');

-- 5. Verify all facilities have valid IANA timezones (must return 0 rows)
SELECT id, name, timezone
FROM public.facilities
WHERE timezone IS NULL
   OR trim(timezone) = ''
   OR NOT EXISTS (SELECT 1 FROM pg_timezone_names tz WHERE tz.name = timezone);

-- 6. Inspect currently open transactions holding locks on core tables before running migrations
SELECT
    a.pid,
    a.state,
    now() - a.xact_start AS xact_age,
    l.relation::regclass AS locked_table,
    l.mode,
    l.granted,
    left(a.query, 120) AS query_preview
FROM pg_locks l
JOIN pg_stat_activity a ON a.pid = l.pid
WHERE l.relation IN (
    'public.facilities'::regclass,
    'public.courts'::regclass,
    'public.reservations'::regclass,
    'public.court_blocked_times'::regclass
)
  AND a.pid <> pg_backend_pid()
ORDER BY a.xact_start NULLS LAST;

-- 7. (Run ONLY if 007A is already applied) Detect premature completed sessions or allocation drift
-- Uncomment if 007A is already present:
-- SELECT id, facility_id, title, status, start_time, end_time, completed_at
-- FROM public.open_play_sessions
-- WHERE status = 'completed' AND end_time > now();
