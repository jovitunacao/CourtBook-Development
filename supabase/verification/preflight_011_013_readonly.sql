-- ==============================================================================
-- LockaCourt — Read-Only Preflight Check for Migrations 011..013
-- ==============================================================================
SELECT 'pgcrypto_installed' AS check_name,
       EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pgcrypto') AS ok;

SELECT 'prereq_tables_exist' AS check_name,
       COUNT(*) = 6 AS ok
FROM information_schema.tables
WHERE table_schema = 'public'
  AND table_name IN (
    'organizations',
    'facilities',
    'courts',
    'reservations',
    'open_play_sessions',
    'open_play_registrations'
  );

SELECT 'open_play_reg_counts_consistent' AS check_name,
       COUNT(*) = 0 AS ok
FROM public.open_play_sessions s
WHERE s.confirmed_participants_count < 0
   OR s.held_participants_count < 0
   OR (s.confirmed_participants_count + s.held_participants_count) > s.max_participants;
