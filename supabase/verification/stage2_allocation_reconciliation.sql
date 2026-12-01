-- ==============================================================================
-- LockaCourt — Stage 2 Read-Only Court Allocation Reconciliation Queries
-- File: supabase/verification/stage2_allocation_reconciliation.sql
--
-- PURPOSE:
--   Execute manually in the Supabase SQL Editor AFTER deploying 007A (or during
--   routine audits) to confirm zero drift between source tables and
--   public.court_allocations / public.open_play_settings.
--   Strictly READ-ONLY. Every discrepancy query below should return 0 rows.
-- ==============================================================================

-- 1. Summary parity check across all allocation types
SELECT
    'reservation' AS allocation_type,
    (SELECT COUNT(*) FROM public.reservations WHERE status IN ('confirmed', 'pending')) AS expected_count,
    (SELECT COUNT(*) FROM public.court_allocations WHERE allocation_type = 'reservation') AS actual_count
UNION ALL
SELECT
    'blocked' AS allocation_type,
    (SELECT COUNT(*) FROM public.court_blocked_times) AS expected_count,
    (SELECT COUNT(*) FROM public.court_allocations WHERE allocation_type = 'blocked') AS actual_count
UNION ALL
SELECT
    'open_play' AS allocation_type,
    (SELECT COUNT(*)
     FROM public.open_play_session_courts opsc
     JOIN public.open_play_sessions ops ON ops.id = opsc.session_id
     WHERE ops.status IN ('published', 'in_progress')) AS expected_count,
    (SELECT COUNT(*) FROM public.court_allocations WHERE allocation_type = 'open_play') AS actual_count;

-- 2. Active reservations missing or mismatched in court_allocations (must return 0 rows)
SELECT
    r.id AS reservation_id,
    r.reference_code,
    r.status,
    ca.id AS allocation_id,
    r.court_id AS expected_court_id,
    ca.court_id AS actual_court_id,
    r.start_time AS expected_start,
    ca.start_time AS actual_start,
    r.end_time AS expected_end,
    ca.end_time AS actual_end
FROM public.reservations r
LEFT JOIN public.court_allocations ca ON ca.reservation_id = r.id
WHERE (
        r.status IN ('confirmed', 'pending')
        AND (
            ca.id IS NULL
            OR ca.allocation_type != 'reservation'
            OR ca.court_id != r.court_id
            OR ca.facility_id != r.facility_id
            OR ca.start_time != r.start_time
            OR ca.end_time != r.end_time
        )
    )
   OR (
        r.status NOT IN ('confirmed', 'pending')
        AND ca.id IS NOT NULL
    );

-- 3. Maintenance blocks missing or mismatched in court_allocations (must return 0 rows)
SELECT
    b.id AS blocked_time_id,
    ca.id AS allocation_id
FROM public.court_blocked_times b
LEFT JOIN public.court_allocations ca ON ca.blocked_time_id = b.id
WHERE ca.id IS NULL
   OR ca.allocation_type != 'blocked'
   OR ca.court_id != b.court_id
   OR ca.facility_id != b.facility_id
   OR ca.start_time != b.start_time
   OR ca.end_time != b.end_time;

-- 4. Open Play session courts missing, orphaned, or mismatched in court_allocations (must return 0 rows)
SELECT
    opsc.id AS session_court_id,
    ops.id AS session_id,
    ops.status AS session_status,
    ca.id AS allocation_id
FROM public.open_play_session_courts opsc
JOIN public.open_play_sessions ops ON ops.id = opsc.session_id
LEFT JOIN public.court_allocations ca ON ca.open_play_session_court_id = opsc.id
WHERE (
        ops.status IN ('published', 'in_progress')
        AND (
            ca.id IS NULL
            OR ca.allocation_type != 'open_play'
            OR ca.court_id != opsc.court_id
            OR ca.facility_id != opsc.facility_id
            OR ca.organization_id != opsc.organization_id
            OR ca.start_time != ops.start_time
            OR ca.end_time != ops.end_time
        )
    )
   OR (
        ops.status NOT IN ('published', 'in_progress')
        AND ca.id IS NOT NULL
    );

-- 5. Facilities missing default open_play_settings row (must return 0 rows)
SELECT
    f.id AS facility_id,
    f.name,
    ops.is_enabled
FROM public.facilities f
LEFT JOIN public.open_play_settings ops ON ops.facility_id = f.id
WHERE ops.facility_id IS NULL;

-- 6. Verify Open Play remains disabled by default on rollout (audit enabled facilities)
SELECT
    f.id AS facility_id,
    f.name,
    ops.is_enabled,
    ops.updated_at
FROM public.open_play_settings ops
JOIN public.facilities f ON f.id = ops.facility_id
WHERE ops.is_enabled = true;
