// ==============================================================================
// LockaCourt — Open Play Staff Workflow Regression & Integration Test Suite
// File: tests/frontend/open-play-staff.test.ts
//
// Validates:
//   1. VITE_OPEN_PLAY_ENABLED feature flag defaults OFF & fails closed in live build
//   2. Asia/Manila timezone conversion, formatting, and draft input validation
//   3. Same-facility, enabled, sport-compatible court selection filtering
//   4. Real PGlite (migrations 001..007b) service adapter integration:
//      - Facility-disabled enforcement (open_play_settings.is_enabled = false)
//      - Unauthorized access rejection (anon, staff, cross-tenant ownerB)
//      - Owner & Admin draft creation + editing + multi-court selection
//      - Publishing blocked by private reservation, maintenance block, AND another
//        Open Play session — with draft preserved & zero leaked allocations
//      - Successful publishing + duplicate publish rejection
//   5. Modal duplicate-submission guards and zero HitPay/live-flag regression
// ==============================================================================

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { uuid_ossp } from '@electric-sql/pglite/contrib/uuid_ossp';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { btree_gist } from '@electric-sql/pglite/contrib/btree_gist';

import { isOpenPlayBuildFlagEnabled } from '../../src/types/openPlay';
import type { Court } from '../../src/types/booking';
import {
  buildManilaDateTimeIso,
  buildManilaIsoTimestamp,
  createOpenPlayDraftViaRpc,
  fetchFacilityOpenPlaySnapshot,
  getEligibleCourtsForOpenPlay,
  isoToManilaParts,
  publishOpenPlaySessionViaRpc,
  updateOpenPlayDraftViaRpc,
  validateOpenPlayDraftInput,
  type OpenPlaySupabaseClientLike,
} from '../../src/lib/openPlayService';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '../..');

const MIGRATIONS_THROUGH_007B = [
  '001_initial_schema.sql',
  '002_secure_reservation_operations.sql',
  '003_booking_confirmation.sql',
  '004_abuse_prevention_and_idempotency.sql',
  '005_financial_core_and_constraints.sql',
  '005a1_financial_journal_engine.sql',
  '005a2_financial_ledger_hardening.sql',
  '005b_payments_payouts_infrastructure.sql',
  '005b1_existing_infrastructure_hardening.sql',
  '005c_booking_payment_integration.sql',
  '005d_financial_reconciliation_audit.sql',
  '005e_hitpay_sandbox_support.sql',
  '005f_hitpay_security_hardening.sql',
  '005g_hitpay_refund_linkage_hardening.sql',
  '006a_equipment_catalog_and_storage.sql',
  '006b_guest_rental_checkout.sql',
  '007a_open_play_core_and_court_allocations.sql',
  '007b_open_play_audit_corrections.sql',
];

const IDS = {
  ownerA: '11111111-1111-4111-8111-111111111101',
  adminA: '11111111-1111-4111-8111-111111111102',
  staffA: '11111111-1111-4111-8111-111111111103',
  ownerB: '22222222-2222-4222-8222-222222222201',
  orgA: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa01',
  orgB: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb02',
  facA: 'f1111111-1111-4111-8111-111111111101',
  facB: 'f2222222-2222-4222-8222-222222222202',
  courtA1: 'c1111111-1111-4111-8111-111111111101',
  courtA2: 'c1111111-1111-4111-8111-111111111102',
  courtADisabled: 'c1111111-1111-4111-8111-111111111103',
  courtABadminton: 'c1111111-1111-4111-8111-111111111104',
  courtB1: 'c2222222-2222-4222-8222-222222222201',
};

async function runAsRole<T>(
  db: PGlite,
  role: 'anon' | 'authenticated' | 'service_role',
  userId: string | null,
  fn: () => Promise<T>
): Promise<T> {
  await db.exec('BEGIN');
  try {
    await db.exec(`SET LOCAL ROLE ${role}`);
    await db.query(`SELECT set_config('request.jwt.claim.role', $1, true)`, [role]);
    await db.query(`SELECT set_config('request.jwt.claim.sub', $1, true)`, [userId || '']);
    const res = await fn();
    await db.exec('COMMIT');
    return res;
  } catch (err) {
    await db.exec('ROLLBACK');
    throw err;
  }
}

/**
 * Thin Supabase-compatible client adapter executing real SQL RPCs and RLS-enforced
 * SELECT queries inside PGlite under the specified PostgreSQL role & auth.uid().
 */
function createPgliteSupabaseAdapter(
  db: PGlite,
  role: 'anon' | 'authenticated',
  userId: string | null
): OpenPlaySupabaseClientLike {
  const from = (table: string) => {
    let eqCol: string | null = null;
    let eqVal: unknown = null;
    let orderCol: string | null = null;
    let orderAsc = true;
    const builder: any = {
      select: () => builder,
      eq: (col: string, val: unknown) => {
        eqCol = col;
        eqVal = val;
        return builder;
      },
      order: (col: string, opts?: { ascending?: boolean }) => {
        orderCol = col;
        orderAsc = opts?.ascending !== false;
        return builder;
      },
      then: (resolve: (val: any) => any) => {
        const exec = async () => {
          try {
            const rows = await runAsRole(db, role, userId, async () => {
              const clauses = eqCol ? `WHERE ${eqCol} = $1` : '';
              const orderSql = orderCol ? `ORDER BY ${orderCol} ${orderAsc ? 'ASC' : 'DESC'}` : '';
              const params = eqCol ? [eqVal] : [];
              const r = await db.query(`SELECT * FROM public.${table} ${clauses} ${orderSql}`, params);
              return r.rows;
            });
            return { data: rows, error: null };
          } catch (err: any) {
            return { data: null, error: { code: err?.code, message: String(err?.message || err) } };
          }
        };
        return exec().then(resolve);
      },
    };
    return builder;
  };

  const rpc = async (fn: string, params: Record<string, unknown> = {}) => {
    try {
      const data = await runAsRole(db, role, userId, async () => {
        if (fn === 'get_facility_open_play_settings') {
          const r = await db.query<{ res: any }>(
            `SELECT public.get_facility_open_play_settings($1::uuid) AS res`,
            [params.p_facility_id]
          );
          return r.rows[0]?.res ?? null;
        }
        if (fn === 'create_open_play_session') {
          const r = await db.query<{ res: any }>(
            `SELECT public.create_open_play_session(
              $1::uuid, $2::text, $3::text, $4::date, $5::timestamptz, $6::timestamptz,
              $7::uuid[], $8::numeric, $9::text, $10::int, $11::int, $12::text,
              $13::text, $14::int, $15::timestamptz, $16::timestamptz, $17::text, $18::boolean
            ) AS res`,
            [
              params.p_facility_id,
              params.p_title,
              params.p_sport_type,
              params.p_session_date,
              params.p_start_time,
              params.p_end_time,
              params.p_court_ids,
              params.p_price_per_participant,
              params.p_currency,
              params.p_min_participants,
              params.p_max_participants,
              params.p_skill_level,
              params.p_rotation_mode,
              params.p_winners_stay_consecutive_limit,
              params.p_registration_opens_at,
              params.p_registration_closes_at,
              params.p_description,
              params.p_is_demo,
            ]
          );
          return r.rows[0]?.res ?? null;
        }
        if (fn === 'update_open_play_session') {
          const r = await db.query<{ res: any }>(
            `SELECT public.update_open_play_session(
              $1::uuid, $2::text, $3::text, $4::text, $5::text, $6::text,
              $7::int, $8::date, $9::timestamptz, $10::timestamptz, $11::numeric,
              $12::int, $13::int, $14::timestamptz, $15::timestamptz, $16::uuid[]
            ) AS res`,
            [
              params.p_session_id,
              params.p_title,
              params.p_description,
              params.p_sport_type,
              params.p_skill_level,
              params.p_rotation_mode,
              params.p_winners_stay_consecutive_limit,
              params.p_session_date,
              params.p_start_time,
              params.p_end_time,
              params.p_price_per_participant,
              params.p_min_participants,
              params.p_max_participants,
              params.p_registration_opens_at,
              params.p_registration_closes_at,
              params.p_court_ids,
            ]
          );
          return r.rows[0]?.res ?? null;
        }
        if (fn === 'publish_open_play_session') {
          const r = await db.query<{ res: any }>(
            `SELECT public.publish_open_play_session($1::uuid) AS res`,
            [params.p_session_id]
          );
          return r.rows[0]?.res ?? null;
        }
        throw new Error(`Unsupported RPC in adapter: ${fn}`);
      });
      return { data, error: null };
    } catch (err: any) {
      return { data: null, error: { code: err?.code, message: String(err?.message || err) } };
    }
  };

  return { from, rpc };
}

function futureManilaDate(daysAhead: number): string {
  return isoToManilaParts(new Date(Date.now() + daysAhead * 86_400_000).toISOString()).date;
}

async function run() {
  console.log('================================================================================');
  console.log('LockaCourt — Open Play Staff Workflow Regression & Integration Suite');
  console.log('================================================================================');

  // 1. Flag-off behavior & live build gating
  assert.equal(isOpenPlayBuildFlagEnabled({}), false, 'Flag must default to false');
  assert.equal(isOpenPlayBuildFlagEnabled({ VITE_OPEN_PLAY_ENABLED: 'false' }), false);
  assert.equal(isOpenPlayBuildFlagEnabled({ VITE_OPEN_PLAY_ENABLED: '0' }), false);
  assert.equal(isOpenPlayBuildFlagEnabled({ VITE_OPEN_PLAY_ENABLED: 'true' }), true);
  assert.equal(isOpenPlayBuildFlagEnabled({ VITE_OPEN_PLAY_ENABLED: ' TRUE ' }), true);

  const envExample = fs.readFileSync(path.join(ROOT_DIR, '.env.example'), 'utf8');
  assert.match(envExample, /VITE_OPEN_PLAY_ENABLED="false"/, '.env.example must keep Open Play flag off');
  assert.match(envExample, /HITPAY_ENV="sandbox"/, 'HitPay sandbox configuration must remain intact');

  const appSource = fs.readFileSync(path.join(ROOT_DIR, 'src/App.tsx'), 'utf8');
  assert.ok(
    appSource.includes('path="/admin/open-play"') &&
      appSource.includes('isOpenPlayBuildFlagEnabled()') &&
      appSource.includes('<Navigate to="/admin" replace />'),
    'App.tsx must gate /admin/open-play behind VITE_OPEN_PLAY_ENABLED and redirect when off'
  );

  const shellSource = fs.readFileSync(
    path.join(ROOT_DIR, 'src/components/ManagementPortalShell.tsx'),
    'utf8'
  );
  assert.ok(
    shellSource.includes("openPlayEnabled ? 'open-play' : 'overview'") &&
      shellSource.includes('...(isOpenPlayBuildFlagEnabled()'),
    'ManagementPortalShell must hide Open Play nav item and fallback route when flag is off'
  );

  const adminSource = fs.readFileSync(path.join(ROOT_DIR, 'src/components/AdminPage.tsx'), 'utf8');
  assert.ok(
    adminSource.includes("section === 'open-play' && isOpenPlayBuildFlagEnabled()"),
    'AdminPage must guard OpenPlayStaffPage render behind feature flag'
  );

  const modalSource = fs.readFileSync(
    path.join(ROOT_DIR, 'src/components/admin/OpenPlayModals.tsx'),
    'utf8'
  );
  assert.ok(
    modalSource.includes('submitLockRef.current') && modalSource.includes('publishLockRef.current'),
    'Modals must enforce synchronous duplicate-submission ref locks'
  );
  console.log('✓ 1. Feature flag defaults OFF, routes/nav fail closed, and duplicate-submit locks verified');

  // 2. Asia/Manila timezone conversion & formatting
  assert.equal(buildManilaIsoTimestamp('2026-12-20', '18:00'), '2026-12-20T18:00:00+08:00');
  assert.equal(buildManilaDateTimeIso('2026-12-20T17:30'), '2026-12-20T17:30:00+08:00');
  assert.equal(buildManilaIsoTimestamp('2026-12-20', '25:00'), null);
  const parts = isoToManilaParts('2026-12-20T10:00:00.000Z');
  assert.deepEqual(parts, {
    date: '2026-12-20',
    time: '18:00',
    dateTimeLocal: '2026-12-20T18:00',
  });
  console.log('✓ 2. Asia/Manila (+08:00) timestamp conversion & round-trip verified');

  // 3. Same-facility, enabled, sport-compatible court filtering + client validation
  const sampleCourts: Court[] = [
    { id: IDS.courtA1, facilityId: IDS.facA, name: 'Court A1', sportType: 'Pickleball', tag: 'Indoor', description: '', hourlyRate: 500, isEnabled: true },
    { id: IDS.courtA2, facilityId: IDS.facA, name: 'Court A2', sportType: 'Pickleball', tag: 'Indoor', description: '', hourlyRate: 500, isEnabled: true },
    { id: IDS.courtADisabled, facilityId: IDS.facA, name: 'Court A3', sportType: 'Pickleball', tag: 'Maint', description: '', hourlyRate: 500, isEnabled: false },
    { id: IDS.courtABadminton, facilityId: IDS.facA, name: 'Court A4', sportType: 'Badminton', tag: 'Indoor', description: '', hourlyRate: 400, isEnabled: true },
    { id: IDS.courtB1, facilityId: IDS.facB, name: 'Court B1', sportType: 'Pickleball', tag: 'Other', description: '', hourlyRate: 500, isEnabled: true },
  ];

  const pbEligible = getEligibleCourtsForOpenPlay(sampleCourts, IDS.facA, 'Pickleball');
  assert.deepEqual(
    pbEligible.map((c) => c.id),
    [IDS.courtA1, IDS.courtA2],
    'Only enabled same-facility Pickleball courts may be selected'
  );
  const mixedEligible = getEligibleCourtsForOpenPlay(sampleCourts, IDS.facA, 'Mixed');
  assert.deepEqual(
    mixedEligible.map((c) => c.id),
    [IDS.courtA1, IDS.courtA2, IDS.courtABadminton],
    'Mixed sport includes all enabled same-facility courts only'
  );

  const dayFuture = futureManilaDate(7);
  const nowParts = isoToManilaParts(new Date().toISOString());
  const badErrors = validateOpenPlayDraftInput(
    {
      title: 'A',
      description: '',
      sportType: 'Pickleball',
      skillLevel: 'all_levels',
      rotationMode: 'winners_stay',
      winnersStayConsecutiveLimit: 12,
      sessionDate: dayFuture,
      startTimeLocal: '21:00',
      endTimeLocal: '20:00',
      registrationOpensLocal: `${dayFuture}T20:00`,
      registrationClosesLocal: `${dayFuture}T19:00`,
      minParticipants: 10,
      maxParticipants: 4,
      pricePerParticipant: -10,
      courtIds: [IDS.courtB1],
    },
    { facilityId: IDS.facA, courts: sampleCourts, openHour: 6, closeHour: 22 }
  );
  const errFields = new Set(badErrors.map((e) => e.field));
  assert.ok(errFields.has('title'));
  assert.ok(errFields.has('winnersStayConsecutiveLimit'));
  assert.ok(errFields.has('endTimeLocal'));
  assert.ok(errFields.has('registrationClosesLocal'));
  assert.ok(errFields.has('maxParticipants'));
  assert.ok(errFields.has('pricePerParticipant'));
  assert.ok(errFields.has('courtIds'));
  console.log('✓ 3. Same-facility eligible court filtering & draft pre-flight validation verified');

  // 4. Real PGlite end-to-end integration against migrations 001..007b
  const db = new PGlite({ extensions: { uuid_ossp, pgcrypto, btree_gist } });
  try {
    await db.exec(`
      CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
      CREATE EXTENSION IF NOT EXISTS "pgcrypto";
      CREATE EXTENSION IF NOT EXISTS "btree_gist";

      DO $$
      BEGIN
        IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
        IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
        IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN BYPASSRLS; END IF;
      END $$;

      CREATE SCHEMA IF NOT EXISTS auth;
      CREATE TABLE IF NOT EXISTS auth.users (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        email TEXT,
        role TEXT DEFAULT 'authenticated',
        created_at TIMESTAMPTZ DEFAULT now()
      );
      CREATE OR REPLACE FUNCTION auth.uid() RETURNS UUID LANGUAGE sql STABLE AS $$
        SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::UUID;
      $$;

      GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;
      GRANT ALL ON TABLE auth.users TO anon, authenticated, service_role;
      GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA auth TO anon, authenticated, service_role;
    `);

    for (const file of MIGRATIONS_THROUGH_007B) {
      const sql = fs.readFileSync(path.join(ROOT_DIR, 'supabase/migrations', file), 'utf8');
      await db.exec(sql);
    }

    await db.exec(`
      INSERT INTO auth.users (id, email) VALUES
        ('${IDS.ownerA}', 'owner_a@example.test'),
        ('${IDS.adminA}', 'admin_a@example.test'),
        ('${IDS.staffA}', 'staff_a@example.test'),
        ('${IDS.ownerB}', 'owner_b@example.test');

      INSERT INTO public.organizations (id, name, slug) VALUES
        ('${IDS.orgA}', 'Org A Arena', 'org-a-op-ui'),
        ('${IDS.orgB}', 'Org B Arena', 'org-b-op-ui');

      INSERT INTO public.organization_members (organization_id, user_id, role) VALUES
        ('${IDS.orgA}', '${IDS.ownerA}', 'owner'),
        ('${IDS.orgA}', '${IDS.adminA}', 'admin'),
        ('${IDS.orgA}', '${IDS.staffA}', 'staff'),
        ('${IDS.orgB}', '${IDS.ownerB}', 'owner');

      INSERT INTO public.facilities (id, organization_id, name, slug, currency, timezone, open_hour, close_hour, default_hourly_rate, is_active, is_demo)
      VALUES
        ('${IDS.facA}', '${IDS.orgA}', 'Center A', 'center-a-op-ui', '₱', 'Asia/Manila', 6, 22, 500.00, true, false),
        ('${IDS.facB}', '${IDS.orgB}', 'Center B', 'center-b-op-ui', '₱', 'Asia/Manila', 6, 22, 500.00, true, false);

      INSERT INTO public.courts (id, facility_id, name, sport_type, hourly_rate, is_enabled) VALUES
        ('${IDS.courtA1}', '${IDS.facA}', 'Court A1', 'Pickleball', 500.00, true),
        ('${IDS.courtA2}', '${IDS.facA}', 'Court A2', 'Pickleball', 500.00, true),
        ('${IDS.courtADisabled}', '${IDS.facA}', 'Court A3', 'Pickleball', 500.00, false),
        ('${IDS.courtABadminton}', '${IDS.facA}', 'Court A4', 'Badminton', 400.00, true),
        ('${IDS.courtB1}', '${IDS.facB}', 'Court B1', 'Pickleball', 500.00, true);
    `);

    const ownerAClient = createPgliteSupabaseAdapter(db, 'authenticated', IDS.ownerA);
    const adminAClient = createPgliteSupabaseAdapter(db, 'authenticated', IDS.adminA);
    const staffAClient = createPgliteSupabaseAdapter(db, 'authenticated', IDS.staffA);
    const ownerBClient = createPgliteSupabaseAdapter(db, 'authenticated', IDS.ownerB);
    const anonClient = createPgliteSupabaseAdapter(db, 'anon', null);

    const baseDraft = {
      title: 'Friday Pickleball Social',
      description: 'Bring your own paddle',
      sportType: 'Pickleball',
      skillLevel: 'intermediate' as const,
      rotationMode: 'four_in_four_out' as const,
      winnersStayConsecutiveLimit: null,
      sessionDate: dayFuture,
      startTimeLocal: '18:00',
      endTimeLocal: '20:00',
      registrationOpensLocal: nowParts.dateTimeLocal,
      registrationClosesLocal: `${dayFuture}T18:00`,
      minParticipants: 4,
      maxParticipants: 16,
      pricePerParticipant: 250,
      courtIds: [IDS.courtA1, IDS.courtA2],
    };

    // 4a. Facility starts disabled by default in open_play_settings
    const disabledSnap = await fetchFacilityOpenPlaySnapshot(IDS.facA, ownerAClient);
    assert.equal(disabledSnap.settings?.is_enabled, false);
    const disabledCreate = await createOpenPlayDraftViaRpc(IDS.facA, baseDraft, {
      client: ownerAClient,
    });
    assert.equal(disabledCreate.success, false);
    assert.equal(disabledCreate.isFacilityDisabled, true);

    // Enable Open Play ONLY inside this isolated disposable PGlite DB
    await runAsRole(db, 'authenticated', IDS.ownerA, async () => {
      await db.query(`SELECT public.upsert_open_play_settings($1::uuid, true)`, [IDS.facA]);
    });

    // 4b. Unauthorized roles cannot create drafts (anon, staff, cross-tenant ownerB)
    for (const [label, client] of [
      ['anon', anonClient],
      ['staffA', staffAClient],
      ['ownerB', ownerBClient],
    ] as const) {
      const denied = await createOpenPlayDraftViaRpc(IDS.facA, baseDraft, { client });
      assert.equal(denied.success, false, `${label} must be blocked from creating drafts`);
      assert.equal(denied.isUnauthorized, true, `${label} must be classified as unauthorized`);
    }
    const crossTenantSnap = await fetchFacilityOpenPlaySnapshot(IDS.facA, ownerBClient);
    assert.ok(crossTenantSnap.error, 'Cross-tenant ownerB must not read Org A Open Play settings');
    console.log('✓ 4. Facility-disabled guard & unauthorized access enforcement (anon/staff/cross-tenant) verified');

    // 4c. Cross-facility & disabled court attempts rejected server-side
    const badCrossCourt = await createOpenPlayDraftViaRpc(
      IDS.facA,
      { ...baseDraft, courtIds: [IDS.courtA1, IDS.courtB1] },
      { client: ownerAClient }
    );
    assert.equal(badCrossCourt.success, false);
    const badDisabledCourt = await createOpenPlayDraftViaRpc(
      IDS.facA,
      { ...baseDraft, courtIds: [IDS.courtADisabled] },
      { client: ownerAClient }
    );
    assert.equal(badDisabledCourt.success, false);

    // 4d. Owner creates draft, Admin edits draft & staff can read sessions (but not edit/publish)
    const created = await createOpenPlayDraftViaRpc(IDS.facA, baseDraft, { client: ownerAClient });
    assert.equal(created.success, true);
    const sessionId = created.data!.session_id;
    assert.equal(created.data!.status, 'draft');
    assert.equal(created.data!.court_ids.length, 2);

    const staffEditDenied = await updateOpenPlayDraftViaRpc(
      sessionId,
      { ...baseDraft, title: 'Unauthorized Edit' },
      { client: staffAClient }
    );
    assert.equal(staffEditDenied.success, false);
    assert.equal(staffEditDenied.isUnauthorized, true);

    const edited = await updateOpenPlayDraftViaRpc(
      sessionId,
      {
        ...baseDraft,
        title: 'Friday Pickleball Social — Updated',
        rotationMode: 'winners_stay',
        winnersStayConsecutiveLimit: 3,
        pricePerParticipant: 300.5,
        courtIds: [IDS.courtA1, IDS.courtA2],
      },
      { client: adminAClient }
    );
    assert.equal(edited.success, true);

    const staffSnap = await fetchFacilityOpenPlaySnapshot(IDS.facA, staffAClient);
    assert.equal(staffSnap.sessions.length, 1);
    assert.equal(staffSnap.sessions[0].title, 'Friday Pickleball Social — Updated');
    assert.equal(staffSnap.sessions[0].rotation_mode, 'winners_stay');
    assert.equal(staffSnap.sessions[0].winners_stay_consecutive_limit, 3);
    assert.equal(staffSnap.sessions[0].price_per_participant, 300.5);
    assert.equal(staffSnap.sessions[0].status, 'draft');
    assert.equal(staffSnap.sessions[0].court_ids.length, 2);
    console.log('✓ 5. Owner draft creation, admin draft editing, multi-court mapping & read-only staff view verified');

    // 4e. Staff cannot publish
    const staffPubDenied = await publishOpenPlaySessionViaRpc(sessionId, { client: staffAClient });
    assert.equal(staffPubDenied.success, false);
    assert.equal(staffPubDenied.isUnauthorized, true);

    // 4f. Conflict #1: Confirmed private reservation on Court A2 at 18:00-19:00 PHT
    await db.query(
      `INSERT INTO public.reservations (
         facility_id, court_id, reference_code, customer_name, customer_phone,
         booking_date, start_time, end_time, time_slot_label, price, status
       ) VALUES (
         $1::uuid, $2::uuid, 'CB-OPCONF1', 'Private Player', '09171234567',
         $3::date, $4::timestamptz, $5::timestamptz, '6:00 PM - 7:00 PM', 500.00, 'confirmed'
       )`,
      [
        IDS.facA,
        IDS.courtA2,
        dayFuture,
        buildManilaIsoTimestamp(dayFuture, '18:00'),
        buildManilaIsoTimestamp(dayFuture, '19:00'),
      ]
    );
    const pubConfRes = await publishOpenPlaySessionViaRpc(sessionId, { client: ownerAClient });
    assert.equal(pubConfRes.success, false);
    assert.equal(pubConfRes.isConflict, true, 'Private reservation conflict must set isConflict');
    assert.match(pubConfRes.error || '', /private reservation/i);

    // Draft MUST be preserved with zero court_allocations
    const afterConf1 = await fetchFacilityOpenPlaySnapshot(IDS.facA, ownerAClient);
    assert.equal(afterConf1.sessions[0].status, 'draft', 'Draft must remain preserved after reservation conflict');
    const allocs1 = await db.query<{ cnt: string }>(
      `SELECT count(*)::text AS cnt FROM public.court_allocations WHERE allocation_type = 'open_play'`
    );
    assert.equal(allocs1.rows[0].cnt, '0');

    // 4g. Conflict #2: Maintenance block on Court A1 at 15:00-17:00 PHT
    await db.query(
      `INSERT INTO public.court_blocked_times (facility_id, court_id, start_time, end_time, reason)
       VALUES ($1::uuid, $2::uuid, $3::timestamptz, $4::timestamptz, 'Net repair')`,
      [
        IDS.facA,
        IDS.courtA1,
        buildManilaIsoTimestamp(dayFuture, '15:00'),
        buildManilaIsoTimestamp(dayFuture, '17:00'),
      ]
    );
    await updateOpenPlayDraftViaRpc(
      sessionId,
      {
        ...baseDraft,
        startTimeLocal: '15:00',
        endTimeLocal: '17:00',
        registrationClosesLocal: `${dayFuture}T15:00`,
        courtIds: [IDS.courtA1],
      },
      { client: ownerAClient }
    );
    const pubConfBlk = await publishOpenPlaySessionViaRpc(sessionId, { client: ownerAClient });
    assert.equal(pubConfBlk.success, false);
    assert.equal(pubConfBlk.isConflict, true, 'Maintenance block conflict must set isConflict');
    assert.match(pubConfBlk.error || '', /maintenance block/i);

    // 4h. Move draft to open slot 09:00-11:00 PHT on both Court A1 & Court A2 -> publish succeeds!
    await updateOpenPlayDraftViaRpc(
      sessionId,
      {
        ...baseDraft,
        title: 'Saturday Morning Pickleball Open Play',
        startTimeLocal: '09:00',
        endTimeLocal: '11:00',
        registrationClosesLocal: `${dayFuture}T09:00`,
        courtIds: [IDS.courtA1, IDS.courtA2],
      },
      { client: ownerAClient }
    );
    const pubOk = await publishOpenPlaySessionViaRpc(sessionId, { client: ownerAClient });
    assert.equal(pubOk.success, true);
    assert.equal(pubOk.data!.status, 'published');

    const allocsOk = await db.query<{ cnt: string }>(
      `SELECT count(*)::text AS cnt FROM public.court_allocations WHERE allocation_type = 'open_play'`
    );
    assert.equal(allocsOk.rows[0].cnt, '2', 'Both assigned courts must be allocated atomically');

    // Re-publishing an already-published session fails cleanly
    const pubDup = await publishOpenPlaySessionViaRpc(sessionId, { client: ownerAClient });
    assert.equal(pubDup.success, false);
    assert.match(pubDup.error || '', /no longer a draft/i);

    // 4i. Conflict #3: Second Open Play draft overlapping the published Open Play session
    const overlappingDraft = await createOpenPlayDraftViaRpc(
      IDS.facA,
      {
        ...baseDraft,
        title: 'Overlapping Open Play',
        startTimeLocal: '10:00',
        endTimeLocal: '12:00',
        registrationClosesLocal: `${dayFuture}T10:00`,
        courtIds: [IDS.courtA1],
      },
      { client: ownerAClient }
    );
    assert.equal(overlappingDraft.success, true);
    const pubConfOp = await publishOpenPlaySessionViaRpc(overlappingDraft.data!.session_id, {
      client: ownerAClient,
    });
    assert.equal(pubConfOp.success, false);
    assert.equal(pubConfOp.isConflict, true, 'Open Play overlap conflict must set isConflict');
    assert.match(pubConfOp.error || '', /open play session/i);

    const finalSnap = await fetchFacilityOpenPlaySnapshot(IDS.facA, ownerAClient);
    const secondRow = finalSnap.sessions.find((s) => s.id === overlappingDraft.data!.session_id);
    assert.equal(secondRow?.status, 'draft', 'Overlapping second draft must remain preserved');
    console.log('✓ 6. Publishing conflicts (reservation, block, Open Play) preserve drafts; clean slot publishes atomically');
  } finally {
    await db.close();
  }

  console.log('================================================================================');
  console.log('ALL OPEN PLAY STAFF WORKFLOW TESTS PASSED ✓');
  console.log('================================================================================');
}

run().catch((err) => {
  console.error('Open Play staff workflow test FAILED:', err);
  process.exit(1);
});
