-- ==============================================================================
-- LockaCourt — Stage 2 Read-Only Production Preflight Verification Queries
-- File: supabase/verification/stage2_preflight_verification.sql
--
-- PURPOSE:
--   Execute manually in the Supabase SQL Editor BEFORE deploying 007A.
--   Strictly READ-ONLY (SELECT queries only; modifies zero rows or objects).
--   Checks whether migrations 001–006B are present, validates existing
--   constraints/RPCs, and detects data anomalies that would abort 007A backfill.
-- ==============================================================================

-- 1. Check presence of core, financial, HitPay (005E-005G), and Equipment (006A-006B) tables
SELECT
    t.table_name,
    EXISTS (
        SELECT 1 FROM information_schema.tables it
        WHERE it.table_schema = 'public' AND it.table_name = t.table_name
    ) AS table_exists
FROM (VALUES
    ('organizations'),
    ('organization_members'),
    ('facilities'),
    ('courts'),
    ('court_blocked_times'),
    ('reservations'),
    ('booking_idempotency_keys'),
    ('payments'),
    ('provider_webhook_events'),
    ('refunds'),
    ('facility_equipment_items'),
    ('court_equipment_eligibility'),
    ('equipment_inventory_audit_events'),
    ('reservation_equipment_items')
) AS t(table_name)
ORDER BY t.table_name;

-- 2. Check critical prerequisite constraints (composite keys & GiST exclusions)
SELECT
    c.conname AS constraint_name,
    cls.relname AS table_name,
    c.contype AS constraint_type,
    pg_get_constraintdef(c.oid) AS definition
FROM pg_constraint c
JOIN pg_class cls ON cls.oid = c.conrelid
JOIN pg_namespace n ON n.oid = cls.relnamespace
WHERE n.nspname = 'public'
  AND c.conname IN (
      'uq_facility_org',
      'uq_court_id_facility_id',
      'uq_reservation_facility',
      'prevent_court_overlapping_active_reservations',
      'prevent_overlapping_court_blocks'
  )
ORDER BY cls.relname, c.conname;

-- 3. Check prerequisite RPC signatures (001 through 006B)
SELECT
    p.proname AS function_name,
    pg_get_function_identity_arguments(p.oid) AS arguments,
    p.prosecdef AS is_security_definer
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND p.proname IN (
      'is_org_member',
      'is_facility_staff',
      'get_court_busy_slots',
      'expire_stale_reservations',
      'expire_facility_stale_reservations',
      'create_public_reservation',
      'create_booking_checkout_session',
      'create_rental_checkout_session',
      'process_verified_payment_event',
      'process_verified_refund_event',
      'reschedule_reservation_as_staff',
      'approve_booking_request_as_staff',
      'decline_booking_request_as_staff',
      'validate_block_against_reservations'
  )
ORDER BY p.proname;

-- 4. Verify all facility timezones are valid IANA timezone names
SELECT
    f.id AS facility_id,
    f.name,
    f.timezone,
    f.open_hour,
    f.close_hour,
    EXISTS (SELECT 1 FROM pg_timezone_names tz WHERE tz.name = f.timezone) AS valid_timezone
FROM public.facilities f
WHERE f.timezone IS NULL
   OR trim(f.timezone) = ''
   OR NOT EXISTS (SELECT 1 FROM pg_timezone_names tz WHERE tz.name = f.timezone);

-- 5. Count stale expired pending reservation holds (007A will transition these to 'expired')
SELECT
    COUNT(*) AS expired_pending_holds_count,
    MIN(hold_expires_at) AS oldest_expired_hold,
    MAX(hold_expires_at) AS newest_expired_hold
FROM public.reservations
WHERE status = 'pending'
  AND hold_expires_at IS NOT NULL
  AND hold_expires_at <= now();

-- 6. Detect any overlapping active/pending reservations on the same court (must be 0 rows)
SELECT
    r1.id AS reservation_1_id,
    r1.reference_code AS ref_1,
    r1.status AS status_1,
    r2.id AS reservation_2_id,
    r2.reference_code AS ref_2,
    r2.status AS status_2,
    r1.court_id,
    r1.start_time AS r1_start,
    r1.end_time AS r1_end,
    r2.start_time AS r2_start,
    r2.end_time AS r2_end
FROM public.reservations r1
JOIN public.reservations r2
  ON r1.court_id = r2.court_id
 AND r1.id < r2.id
 AND tstzrange(r1.start_time, r1.end_time, '[)') && tstzrange(r2.start_time, r2.end_time, '[)')
WHERE r1.status IN ('confirmed', 'pending')
  AND r2.status IN ('confirmed', 'pending');

-- 7. Detect any overlapping maintenance blocks on the same court (must be 0 rows)
SELECT
    b1.id AS block_1_id,
    b2.id AS block_2_id,
    b1.court_id,
    b1.start_time AS b1_start,
    b1.end_time AS b1_end,
    b2.start_time AS b2_start,
    b2.end_time AS b2_end
FROM public.court_blocked_times b1
JOIN public.court_blocked_times b2
  ON b1.court_id = b2.court_id
 AND b1.id < b2.id
 AND tstzrange(b1.start_time, b1.end_time, '[)') && tstzrange(b2.start_time, b2.end_time, '[)');

-- 8. Detect any active/pending reservations overlapping court maintenance blocks (must be 0 rows)
SELECT
    r.id AS reservation_id,
    r.reference_code,
    r.status,
    r.hold_expires_at,
    b.id AS blocked_time_id,
    b.reason AS block_reason,
    r.court_id,
    r.start_time AS res_start,
    r.end_time AS res_end,
    b.start_time AS blk_start,
    b.end_time AS blk_end
FROM public.reservations r
JOIN public.court_blocked_times b
  ON b.court_id = r.court_id
 AND tstzrange(r.start_time, r.end_time, '[)') && tstzrange(b.start_time, b.end_time, '[)')
WHERE r.status IN ('confirmed', 'pending');

-- 9. Check summary counts ready for court_allocations backfill
SELECT
    (SELECT COUNT(*) FROM public.facilities) AS total_facilities,
    (SELECT COUNT(*) FROM public.reservations WHERE status IN ('confirmed', 'pending') AND (hold_expires_at IS NULL OR hold_expires_at > now())) AS active_unexpired_reservations,
    (SELECT COUNT(*) FROM public.court_blocked_times) AS total_blocked_times;

-- 10. Optional: Inspect pg_cron extension & jobs (run only if pg_cron schema exists in your Supabase project)
SELECT extname, extversion
FROM pg_extension
WHERE extname IN ('btree_gist', 'pgcrypto', 'uuid-ossp', 'pg_cron');
