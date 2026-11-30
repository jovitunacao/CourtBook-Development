// ==============================================================================
// LockaCourt (AratReserve) — Migration 006A SQL Validation Gate (PGlite)
// File: tests/supabase/run-006a-validation-gate.ts
//
// Validates Stage 4.2 Equipment Catalog Foundation:
//   1. Sequential execution of historical migrations 001–005g + 006a
//   2. 006a applies cleanly both without storage schema and with storage schema
//   3. Equipment catalog creation, editing, and canonical PHP currency
//   4. Invalid pricing, pricing mode, and negative stock rejection
//   5. Cross-organization and cross-facility isolation & eligibility rejection
//   6. Staff read-only enforcement (blocks staff price/catalog/stock mutations)
//   7. Anonymous mutation rejection & direct table write revocation (even for owner)
//   8. Column-level privacy (anon blocked from internal stock & audit tables)
//   9. Inventory audit immutability & physical conservation checks
//  10. Catalog deactivation behavior (hidden from public, audit preserved)
//  11. Storage bucket & tenant-scoped object RLS policy validation
//  12. SECURITY DEFINER search_path & function privilege boundary verification
// ==============================================================================

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { uuid_ossp } from '@electric-sql/pglite/contrib/uuid_ossp';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { btree_gist } from '@electric-sql/pglite/contrib/btree_gist';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '../..');

const MIGRATIONS = [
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
];

async function bootstrapPglite(withStorageSchema: boolean): Promise<PGlite> {
  const db = new PGlite({
    extensions: { uuid_ossp, pgcrypto, btree_gist },
  });

  await db.exec(`
    CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
    CREATE EXTENSION IF NOT EXISTS "pgcrypto";
    CREATE EXTENSION IF NOT EXISTS "btree_gist";

    DO $$
    BEGIN
      IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
      IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
      IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN; END IF;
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

  if (withStorageSchema) {
    await db.exec(`
      CREATE SCHEMA IF NOT EXISTS storage;
      CREATE TABLE IF NOT EXISTS storage.buckets (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        public BOOLEAN DEFAULT false,
        file_size_limit BIGINT,
        allowed_mime_types TEXT[]
      );
      CREATE TABLE IF NOT EXISTS storage.objects (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        bucket_id TEXT NOT NULL REFERENCES storage.buckets(id),
        name TEXT NOT NULL,
        owner UUID,
        metadata JSONB DEFAULT '{}'::jsonb,
        created_at TIMESTAMPTZ DEFAULT now(),
        UNIQUE (bucket_id, name)
      );
      ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
      GRANT USAGE ON SCHEMA storage TO anon, authenticated, service_role;
      GRANT SELECT ON TABLE storage.buckets TO anon, authenticated, service_role;
      GRANT SELECT ON TABLE storage.objects TO anon, authenticated;
      GRANT INSERT, UPDATE, DELETE ON TABLE storage.objects TO authenticated;
      GRANT ALL ON ALL TABLES IN SCHEMA storage TO service_role;
    `);
  }

  for (const file of MIGRATIONS) {
    const sql = fs.readFileSync(path.join(ROOT_DIR, 'supabase/migrations', file), 'utf8');
    await db.exec(sql);
  }

  return db;
}

async function asRole<T>(
  db: PGlite,
  role: 'anon' | 'authenticated' | 'service_role',
  userId: string | null,
  fn: () => Promise<T>
): Promise<T> {
  await db.exec('BEGIN');
  try {
    await db.exec(`SET LOCAL ROLE ${role}`);
    if (userId) {
      await db.query(`SELECT set_config('request.jwt.claim.sub', $1, true)`, [userId]);
    } else {
      await db.exec(`SELECT set_config('request.jwt.claim.sub', '', true)`);
    }
    const result = await fn();
    await db.exec('COMMIT');
    return result;
  } catch (err) {
    try {
      await db.exec('ROLLBACK');
    } catch {}
    throw err;
  }
}

async function expectError(fn: () => Promise<unknown>, pattern: RegExp | string, label: string) {
  let failed = false;
  try {
    await fn();
  } catch (err: any) {
    failed = true;
    const msg = String(err?.message || err);
    if (typeof pattern === 'string') {
      assert.ok(msg.toLowerCase().includes(pattern.toLowerCase()), `${label}: expected "${pattern}", got "${msg}"`);
    } else {
      assert.match(msg, pattern, `${label}: unexpected error message "${msg}"`);
    }
  }
  assert.ok(failed, `${label}: expected error to be thrown`);
}

async function main() {
  console.log('================================================================================');
  console.log('LockaCourt — Migration 006A (Stage 4.2 Equipment Catalog Foundation) Gate');
  console.log('================================================================================');

  // Test 1: Migration compatibility WITHOUT storage schema (bare Postgres)
  const bareDb = await bootstrapPglite(false);
  try {
    const tblCheck = await bareDb.query<{ count: string }>(`
      SELECT COUNT(*)::text AS count
      FROM information_schema.tables
      WHERE table_schema = 'public'
        AND table_name IN ('facility_equipment_items', 'court_equipment_eligibility', 'equipment_inventory_audit_events')
    `);
    assert.equal(Number(tblCheck.rows[0].count), 3);
    console.log('  [PASS] 1. Full historical migration compatibility (001–005g + 006a) without storage schema');
  } finally {
    await bareDb.close();
  }

  // Test 2–15: Full test suite with storage schema enabled
  const db = await bootstrapPglite(true);
  try {
    console.log('  [PASS] 2. 006a applied cleanly with storage.buckets & storage.objects enabled');

    // Seed two isolated organizations, facilities, courts, and users (Owner A, Staff A, Owner B)
    const ownerA = '11111111-1111-4111-8111-111111111111';
    const staffA = '22222222-2222-4222-8222-222222222222';
    const ownerB = '33333333-3333-4333-8333-333333333333';

    const orgA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
    const orgB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2';

    const facA1 = 'f1111111-1111-4111-8111-111111111111';
    const facA2 = 'f2222222-2222-4222-8222-222222222222';
    const facB1 = 'f3333333-3333-4333-8333-333333333333';

    const courtA1a = 'c1111111-1111-4111-8111-111111111111';
    const courtA1b = 'c1111111-1111-4111-8111-111111111112';
    const courtA2a = 'c2222222-2222-4222-8222-222222222221';
    const courtB1a = 'c3333333-3333-4333-8333-333333333331';

    await db.query(
      `INSERT INTO auth.users (id, email) VALUES ($1, 'ownera@lockacourt.com'), ($2, 'staffa@lockacourt.com'), ($3, 'ownerb@lockacourt.com')`,
      [ownerA, staffA, ownerB]
    );
    await db.query(
      `INSERT INTO public.organizations (id, name, slug) VALUES ($1, 'Org Alpha', 'org-alpha'), ($2, 'Org Beta', 'org-beta')`,
      [orgA, orgB]
    );
    await db.query(
      `INSERT INTO public.organization_members (organization_id, user_id, role) VALUES
       ($1, $3, 'owner'),
       ($1, $4, 'staff'),
       ($2, $5, 'owner')`,
      [orgA, orgB, ownerA, staffA, ownerB]
    );
    await db.query(
      `INSERT INTO public.facilities (id, organization_id, name, slug) VALUES
       ($1, $4, 'Alpha Arena Main', 'alpha-arena-main'),
       ($2, $4, 'Alpha Annex', 'alpha-annex'),
       ($3, $5, 'Beta Sports', 'beta-sports')`,
      [facA1, facA2, facB1, orgA, orgB]
    );
    await db.query(
      `INSERT INTO public.courts (id, facility_id, name, sport_type, hourly_rate) VALUES
       ($1, $5, 'Court 1 Pickleball', 'Pickleball', 400.00),
       ($2, $5, 'Court 2 Badminton', 'Badminton', 350.00),
       ($3, $6, 'Annex Court 1', 'Pickleball', 300.00),
       ($4, $7, 'Beta Court 1', 'Tennis', 500.00)`,
      [courtA1a, courtA1b, courtA2a, courtB1a, facA1, facA2, facB1]
    );

    // Check 3: Owner A creates rental and consumable equipment items & edits details
    const rentalCreateRes = await asRole(db, 'authenticated', ownerA, async () => {
      const r = await db.query<{ res: any }>(
        `SELECT public.create_facility_equipment_item(
          $1, 'Carbon Pickleball Paddle', 'rental', 'per_booking', 120.00,
          8, 2, 4, ARRAY['Pickleball'], true, ARRAY[$2::uuid],
          'Competition grade carbon paddle',
          $3, 1, 'PHP', 'Initial paddle inventory'
        ) AS res`,
        [facA1, courtA1a, `${orgA}/${facA1}/paddles/carbon-paddle.jpg`]
      );
      return r.rows[0].res;
    });
    assert.equal(rentalCreateRes.success, true);
    assert.equal(rentalCreateRes.total_quantity, 10);
    assert.equal(rentalCreateRes.usable_quantity, 8);
    assert.equal(rentalCreateRes.maintenance_quantity, 2);
    assert.equal(rentalCreateRes.currency, 'PHP');
    const paddleId: string = rentalCreateRes.equipment_item_id;

    const consumableCreateRes = await asRole(db, 'authenticated', ownerA, async () => {
      const r = await db.query<{ res: any }>(
        `SELECT public.create_facility_equipment_item(
          $1, 'Feather Shuttlecock Tube (12s)', 'consumable', 'per_unit', 650.00,
          15, 0, 5, ARRAY['Badminton'], false, ARRAY[]::uuid[],
          'Tournament shuttlecocks', NULL, 2, 'PHP', 'Initial shuttlecock stock'
        ) AS res`,
        [facA1]
      );
      return r.rows[0].res;
    });
    assert.equal(consumableCreateRes.success, true);
    assert.equal(consumableCreateRes.usable_quantity, 15);
    const shuttleId: string = consumableCreateRes.equipment_item_id;

    // Edit price & description
    const editRes = await asRole(db, 'authenticated', ownerA, async () => {
      const r = await db.query<{ res: any }>(
        `SELECT public.update_facility_equipment_item(
          $1, 'Pro Carbon Pickleball Paddle', 'Updated pro grade paddle', 'per_hour', 150.00, 6
        ) AS res`,
        [paddleId]
      );
      return r.rows[0].res;
    });
    assert.equal(editRes.unit_price, 150);
    assert.equal(editRes.pricing_mode, 'per_hour');
    console.log('  [PASS] 3. Equipment creation (rental & consumable) and owner editing verified');

    // Check 4: Invalid pricing & non-PHP currency rejection
    await expectError(
      () =>
        asRole(db, 'authenticated', ownerA, () =>
          db.query(
            `SELECT public.create_facility_equipment_item($1, 'Free Gear', 'rental', 'per_booking', 0.00, 2)`,
            [facA1]
          )
        ),
      /strictly positive/i,
      'zero price'
    );
    await expectError(
      () =>
        asRole(db, 'authenticated', ownerA, () =>
          db.query(
            `SELECT public.create_facility_equipment_item($1, 'USD Gear', 'rental', 'per_booking', 100.00, 2, 0, 2, '{}', false, '{}', NULL, NULL, 0, 'USD')`,
            [facA1]
          )
        ),
      /canonical currency PHP/i,
      'non-PHP currency'
    );
    await expectError(
      () =>
        asRole(db, 'authenticated', ownerA, () =>
          db.query(`SELECT public.update_facility_equipment_item($1, NULL, NULL, NULL, -10.00)`, [paddleId])
        ),
      /strictly positive/i,
      'negative update price'
    );
    console.log('  [PASS] 4. Invalid pricing & non-PHP currency rejected');

    // Check 5: Invalid pricing-mode rejection
    await expectError(
      () =>
        asRole(db, 'authenticated', ownerA, () =>
          db.query(
            `SELECT public.create_facility_equipment_item($1, 'Bad Rental Mode', 'rental', 'per_unit', 50.00, 2)`,
            [facA1]
          )
        ),
      /Invalid pricing_mode/i,
      'rental with per_unit'
    );
    await expectError(
      () =>
        asRole(db, 'authenticated', ownerA, () =>
          db.query(
            `SELECT public.create_facility_equipment_item($1, 'Bad Consumable Mode', 'consumable', 'per_hour', 50.00, 2)`,
            [facA1]
          )
        ),
      /Consumables must use "per_unit"/i,
      'consumable with per_hour'
    );
    await expectError(
      () =>
        asRole(db, 'authenticated', ownerA, () =>
          db.query(`SELECT public.update_facility_equipment_item($1, NULL, NULL, 'per_unit')`, [paddleId])
        ),
      /Invalid pricing_mode/i,
      'update rental to per_unit'
    );
    console.log('  [PASS] 5. Invalid item_type / pricing_mode combinations rejected');

    // Check 6: Negative stock & invalid bucket transitions rejected
    await expectError(
      () =>
        asRole(db, 'authenticated', ownerA, () =>
          db.query(
            `SELECT public.create_facility_equipment_item($1, 'Negative Gear', 'rental', 'per_booking', 50.00, -1)`,
            [facA1]
          )
        ),
      /cannot be negative/i,
      'negative initial usable stock'
    );
    await expectError(
      () =>
        asRole(db, 'authenticated', ownerA, () =>
          db.query(
            `SELECT public.adjust_facility_equipment_stock($1, 'maintenance_in', 99, 'Send too many to repair')`,
            [paddleId]
          )
        ),
      /negative inventory/i,
      'excessive maintenance_in'
    );
    await expectError(
      () =>
        asRole(db, 'authenticated', ownerA, () =>
          db.query(
            `SELECT public.adjust_facility_equipment_stock($1, 'maintenance_in', 1, 'Consumable repair invalid')`,
            [shuttleId]
          )
        ),
      /do not support maintenance/i,
      'consumable maintenance_in'
    );
    console.log('  [PASS] 6. Negative stock and invalid maintenance transitions rejected');

    // Check 7: Cross-organization isolation
    const orgBReadA = await asRole(db, 'authenticated', ownerB, () =>
      db.query(`SELECT id FROM public.facility_equipment_items WHERE facility_id = $1`, [facA1])
    );
    assert.equal(orgBReadA.rows.length, 0);

    await expectError(
      () =>
        asRole(db, 'authenticated', ownerB, () =>
          db.query(
            `SELECT public.create_facility_equipment_item($1, 'Hijack Gear', 'rental', 'per_booking', 100.00, 1)`,
            [facA1]
          )
        ),
      /Access denied/i,
      'Org B create in Org A'
    );
    await expectError(
      () =>
        asRole(db, 'authenticated', ownerB, () =>
          db.query(`SELECT public.update_facility_equipment_item($1, 'Hacked Name')`, [paddleId])
        ),
      /Access denied/i,
      'Org B edit Org A item'
    );
    await expectError(
      () =>
        asRole(db, 'authenticated', ownerB, () =>
          db.query(`SELECT public.adjust_facility_equipment_stock($1, 'lost_writeoff', 1, 'Cross-tenant sabotage')`, [
            paddleId,
          ])
        ),
      /Access denied/i,
      'Org B adjust Org A stock'
    );
    console.log('  [PASS] 7. Cross-organization read/write isolation enforced');

    // Check 8: Cross-facility eligibility rejection (Facility A1 item -> Facility A2 court OR Org B court)
    await expectError(
      () =>
        asRole(db, 'authenticated', ownerA, () =>
          db.query(`SELECT public.set_equipment_court_eligibility($1, true, ARRAY[$2::uuid])`, [paddleId, courtA2a])
        ),
      /Cross-facility or invalid court assignment rejected/i,
      'Same-org cross-facility court assignment'
    );
    await expectError(
      () =>
        asRole(db, 'authenticated', ownerA, () =>
          db.query(`SELECT public.set_equipment_court_eligibility($1, true, ARRAY[$2::uuid])`, [paddleId, courtB1a])
        ),
      /Cross-facility or invalid court assignment rejected/i,
      'Cross-org court assignment'
    );
    // Also verify composite FK blocks direct cross-facility insert even under service_role
    await expectError(
      () =>
        db.query(
          `INSERT INTO public.court_equipment_eligibility (equipment_item_id, court_id, facility_id, organization_id)
           VALUES ($1, $2, $3, $4)`,
          [paddleId, courtA2a, facA1, orgA]
        ),
      /foreign key|violates/i,
      'Direct composite FK cross-facility guard'
    );
    console.log('  [PASS] 8. Cross-facility & cross-org court eligibility structurally blocked');

    // Check 9: Staff authorization boundary (staff can read catalog, CANNOT mutate prices/eligibility/stock)
    const staffRead = await asRole(db, 'authenticated', staffA, () =>
      db.query(`SELECT id, name, usable_quantity FROM public.facility_equipment_items WHERE facility_id = $1`, [facA1])
    );
    assert.equal(staffRead.rows.length, 2);

    await expectError(
      () =>
        asRole(db, 'authenticated', staffA, () =>
          db.query(`SELECT public.update_facility_equipment_item($1, NULL, NULL, NULL, 999.00)`, [paddleId])
        ),
      /Access denied/i,
      'staff price update'
    );
    await expectError(
      () =>
        asRole(db, 'authenticated', staffA, () =>
          db.query(`SELECT public.set_facility_equipment_active($1, false)`, [paddleId])
        ),
      /Access denied/i,
      'staff deactivate'
    );
    await expectError(
      () =>
        asRole(db, 'authenticated', staffA, () =>
          db.query(`SELECT public.adjust_facility_equipment_stock($1, 'stock_addition', 5, 'Unauthorized staff add')`, [
            paddleId,
          ])
        ),
      /Access denied/i,
      'staff stock adjustment'
    );
    // Staff cannot view internal audit events either
    const staffAuditRead = await asRole(db, 'authenticated', staffA, () =>
      db.query(`SELECT id FROM public.equipment_inventory_audit_events WHERE facility_id = $1`, [facA1])
    );
    assert.equal(staffAuditRead.rows.length, 0);
    console.log('  [PASS] 9. Staff read-only enforcement & unauthorized pricing/stock rejection verified');

    // Check 10: Anonymous mutation rejection, direct-write revocation, & column privacy
    await expectError(
      () =>
        asRole(db, 'anon', null, () =>
          db.query(`SELECT * FROM public.facility_equipment_items`)
        ),
      /permission denied/i,
      'anon direct select on facility_equipment_items'
    );
    await expectError(
      () =>
        asRole(db, 'anon', null, () =>
          db.query(`SELECT * FROM public.equipment_inventory_audit_events`)
        ),
      /permission denied/i,
      'anon direct select on audit events'
    );
    await expectError(
      () =>
        asRole(db, 'anon', null, () =>
          db.query(`SELECT public.create_facility_equipment_item($1, 'Anon Item', 'rental', 'per_booking', 50.00, 1)`, [
            facA1,
          ])
        ),
      /permission denied|Authentication required/i,
      'anon RPC create'
    );
    // Direct table UPDATE must fail even for Owner A (must go through RPCs)
    await expectError(
      () =>
        asRole(db, 'authenticated', ownerA, () =>
          db.query(`UPDATE public.facility_equipment_items SET usable_quantity = 999 WHERE id = $1`, [paddleId])
        ),
      /permission denied/i,
      'owner direct table UPDATE bypassing audit RPC'
    );
    // Anon CAN read column-restricted public view & RPC without sensitive fields
    const anonCatalog = await asRole(db, 'anon', null, () =>
      db.query<Record<string, unknown>>(`SELECT * FROM public.get_public_facility_equipment_catalog($1)`, [facA1])
    );
    assert.equal(anonCatalog.rows.length, 2);
    assert.equal('total_quantity' in anonCatalog.rows[0], false);
    assert.equal('maintenance_quantity' in anonCatalog.rows[0], false);
    assert.equal('lost_or_retired_quantity' in anonCatalog.rows[0], false);
    console.log('  [PASS] 10. Anonymous rejections, direct-write revocation, and column-level privacy verified');

    // Check 11 & 12: Audited stock adjustments + append-only audit immutability
    await expectError(
      () =>
        asRole(db, 'authenticated', ownerA, () =>
          db.query(`SELECT public.adjust_facility_equipment_stock($1, 'stock_addition', 2, 'ok')`, [paddleId])
        ),
      /descriptive reason/i,
      'reason too short'
    );
    const adj1 = await asRole(db, 'authenticated', ownerA, () =>
      db.query<{ res: any }>(
        `SELECT public.adjust_facility_equipment_stock($1, 'stock_addition', 4, 'Purchased 4 extra paddles') AS res`,
        [paddleId]
      )
    );
    assert.equal(adj1.rows[0].res.usable_quantity, 12);
    assert.equal(adj1.rows[0].res.total_quantity, 14);

    const adj2 = await asRole(db, 'authenticated', ownerA, () =>
      db.query<{ res: any }>(
        `SELECT public.adjust_facility_equipment_stock($1, 'maintenance_out', 1, 'Completed grip replacement') AS res`,
        [paddleId]
      )
    );
    assert.equal(adj2.rows[0].res.usable_quantity, 13);
    assert.equal(adj2.rows[0].res.maintenance_quantity, 1);

    const adj3 = await asRole(db, 'authenticated', ownerA, () =>
      db.query<{ res: any }>(
        `SELECT public.adjust_facility_equipment_stock($1, 'lost_writeoff', 1, 'Player lost paddle from maintenance bin', true) AS res`,
        [paddleId]
      )
    );
    assert.equal(adj3.rows[0].res.usable_quantity, 13);
    assert.equal(adj3.rows[0].res.maintenance_quantity, 0);
    assert.equal(adj3.rows[0].res.lost_or_retired_quantity, 1);
    assert.equal(adj3.rows[0].res.total_quantity, 14);

    // Owner A can view audit events; UPDATE/DELETE strictly forbidden even as superuser
    const auditRows = await asRole(db, 'authenticated', ownerA, () =>
      db.query<{ id: string }>(`SELECT id FROM public.equipment_inventory_audit_events WHERE equipment_item_id = $1`, [
        paddleId,
      ])
    );
    assert.equal(auditRows.rows.length, 4);

    await expectError(
      () => db.query(`UPDATE public.equipment_inventory_audit_events SET reason = 'tampered'`),
      /append-only and strictly immutable/i,
      'audit UPDATE blocked'
    );
    await expectError(
      () => db.query(`DELETE FROM public.equipment_inventory_audit_events`),
      /append-only and strictly immutable/i,
      'audit DELETE blocked'
    );
    console.log('  [PASS] 11–12. Audited stock conservation & append-only immutability verified');

    // Check 13: Catalog deactivation behavior
    await asRole(db, 'authenticated', ownerA, () =>
      db.query(`SELECT public.set_facility_equipment_active($1, false)`, [shuttleId])
    );
    const anonAfterDeactivate = await asRole(db, 'anon', null, () =>
      db.query<{ id: string }>(`SELECT id FROM public.public_facility_equipment_catalog WHERE facility_id = $1`, [facA1])
    );
    assert.equal(anonAfterDeactivate.rows.length, 1);
    assert.equal(anonAfterDeactivate.rows[0].id, paddleId);
    // Staff still sees inactive record for accounting/audit continuity
    const staffAfterDeactivate = await asRole(db, 'authenticated', staffA, () =>
      db.query<{ id: string; is_active: boolean }>(`SELECT id, is_active FROM public.facility_equipment_items WHERE id = $1`, [shuttleId])
    );
    assert.equal(staffAfterDeactivate.rows.length, 1);
    assert.equal(staffAfterDeactivate.rows[0].is_active, false);
    console.log('  [PASS] 13. Catalog deactivation hides item from public while preserving staff/audit history');

    // Check 14: Storage bucket & tenant-scoped RLS policy validation (private bucket + active item binding)
    const bucketCheck = await db.query<{ id: string; public: boolean; file_size_limit: string; allowed_mime_types: string[] }>(
      `SELECT id, public, file_size_limit::text, allowed_mime_types FROM storage.buckets WHERE id = 'equipment-images'`
    );
    assert.equal(bucketCheck.rows.length, 1);
    assert.equal(bucketCheck.rows[0].public, false, 'equipment-images bucket must be private (public = false)');
    assert.equal(Number(bucketCheck.rows[0].file_size_limit), 5242880);
    assert.deepEqual(bucketCheck.rows[0].allowed_mime_types, ['image/jpeg', 'image/png', 'image/webp']);

    const validImagePath = `${orgA}/${facA1}/${paddleId}/photo.webp`;

    // Owner A uploads valid tenant path
    await asRole(db, 'authenticated', ownerA, () =>
      db.query(`INSERT INTO storage.objects (bucket_id, name, owner) VALUES ('equipment-images', $1, $2)`, [
        validImagePath,
        ownerA,
      ])
    );
    // Attach image_path to active equipment item so public signed-URL eligibility evaluates to true
    await asRole(db, 'authenticated', ownerA, () =>
      db.query(`SELECT public.update_facility_equipment_item($1, NULL, NULL, NULL, NULL, NULL, NULL, $2)`, [
        paddleId,
        validImagePath,
      ])
    );
    // Staff A cannot upload
    await expectError(
      () =>
        asRole(db, 'authenticated', staffA, () =>
          db.query(`INSERT INTO storage.objects (bucket_id, name, owner) VALUES ('equipment-images', $1, $2)`, [
            `${orgA}/${facA1}/${paddleId}/staff.jpg`,
            staffA,
          ])
        ),
      /row-level security/i,
      'staff storage upload'
    );
    // Owner B cannot upload into Org A path
    await expectError(
      () =>
        asRole(db, 'authenticated', ownerB, () =>
          db.query(`INSERT INTO storage.objects (bucket_id, name, owner) VALUES ('equipment-images', $1, $2)`, [
            `${orgA}/${facA1}/${paddleId}/hijack.jpg`,
            ownerB,
          ])
        ),
      /row-level security/i,
      'cross-org storage upload'
    );
    // Owner A cannot upload path traversal, double-slash, leading slash, or disallowed extension
    for (const badPath of [
      `${orgA}/${facA1}/../evil.png`,
      `${orgA}/${facA1}//nested.png`,
      `/${orgA}/${facA1}/leading.png`,
      `${orgA}/${facA1}/${paddleId}/payload.svg`,
    ]) {
      await expectError(
        () =>
          asRole(db, 'authenticated', ownerA, () =>
            db.query(`INSERT INTO storage.objects (bucket_id, name, owner) VALUES ('equipment-images', $1, $2)`, [
              badPath,
              ownerA,
            ])
          ),
        /row-level security/i,
        `disallowed storage path: ${badPath}`
      );
    }

    // Anonymous direct SELECT sees 0 objects (private bucket)
    const anonImg = await asRole(db, 'anon', null, () =>
      db.query(`SELECT name FROM storage.objects WHERE bucket_id = 'equipment-images'`)
    );
    assert.equal(anonImg.rows.length, 0, 'Anon must NOT directly list or read private equipment-images');

    // Org A staff can read their own tenant's images; Org B owner cannot
    const staffImg = await asRole(db, 'authenticated', staffA, () =>
      db.query(`SELECT name FROM storage.objects WHERE bucket_id = 'equipment-images'`)
    );
    assert.equal(staffImg.rows.length, 1);

    const otherOrgImg = await asRole(db, 'authenticated', ownerB, () =>
      db.query(`SELECT name FROM storage.objects WHERE bucket_id = 'equipment-images'`)
    );
    assert.equal(otherOrgImg.rows.length, 0);

    // service_role signed-URL eligibility helper checks active item + exact image_path match
    const activePubCheck = await asRole(db, 'service_role', null, () =>
      db.query<{ ok: boolean }>(`SELECT public.is_public_equipment_image_path($1) AS ok`, [validImagePath])
    );
    assert.equal(activePubCheck.rows[0].ok, true);

    const orphanPubCheck = await asRole(db, 'service_role', null, () =>
      db.query<{ ok: boolean }>(`SELECT public.is_public_equipment_image_path($1) AS ok`, [
        `${orgA}/${facA1}/${paddleId}/orphan.webp`,
      ])
    );
    assert.equal(orphanPubCheck.rows[0].ok, false, 'Unattached orphan object must not pass public image check');

    // Deactivating item immediately revokes signed-URL eligibility
    await asRole(db, 'authenticated', ownerA, () =>
      db.query(`SELECT public.set_facility_equipment_active($1, false)`, [paddleId])
    );
    const deactivatedPubCheck = await asRole(db, 'service_role', null, () =>
      db.query<{ ok: boolean }>(`SELECT public.is_public_equipment_image_path($1) AS ok`, [validImagePath])
    );
    assert.equal(deactivatedPubCheck.rows[0].ok, false, 'Deactivated item image must be rejected');
    // Re-activate item cleanly
    await asRole(db, 'authenticated', ownerA, () =>
      db.query(`SELECT public.set_facility_equipment_active($1, true)`, [paddleId])
    );
    console.log('  [PASS] 14. Private storage bucket, tenant-scoped RLS, and active-item binding verified');

    // Check 15: SECURITY DEFINER search_path & function privilege boundaries
    const definerCheck = await db.query<{ proname: string; proconfig: string[] | null; anon_exec: boolean }>(
      `SELECT p.proname, p.proconfig, has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_exec
       FROM pg_proc p
       JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname = 'public'
         AND p.proname IN (
           'create_facility_equipment_item',
           'update_facility_equipment_item',
           'set_equipment_court_eligibility',
           'set_facility_equipment_active',
           'adjust_facility_equipment_stock',
           'get_public_facility_equipment_catalog',
           'is_equipment_image_path_authorized',
           'is_public_equipment_image_path'
         )`
    );
    assert.equal(definerCheck.rows.length, 8);
    for (const row of definerCheck.rows) {
      assert.ok(
        row.proconfig?.includes('search_path=public, pg_temp'),
        `${row.proname} must pin search_path = public, pg_temp`
      );
      if (row.proname !== 'get_public_facility_equipment_catalog') {
        assert.equal(row.anon_exec, false, `${row.proname} must NOT be executable by anon`);
      }
    }
    console.log('  [PASS] 15. SECURITY DEFINER search_path & privilege boundaries verified');

    // Check 16: Court-only checkout backward compatibility
    const futureStart = new Date(Date.now() + 48 * 60 * 60 * 1000);
    futureStart.setUTCHours(2, 0, 0, 0); // 10:00 AM Asia/Manila
    const bookingDate = futureStart.toISOString().slice(0, 10);
    const checkoutRes = await asRole(db, 'service_role', null, () =>
      db.query<{ res: any }>(
        `SELECT public.create_booking_checkout_session(
          'idem_006a_court_only_compat_check_123456',
          $1, $2, 'Juan Dela Cruz', '09171234567', 'juan@example.com',
          $3::date, $4::timestamptz, 60, 'hitpay'
        ) AS res`,
        [facA1, courtA1a, bookingDate, futureStart.toISOString()]
      )
    );
    assert.equal(checkoutRes.rows[0].res.success, true);
    assert.equal(Number(checkoutRes.rows[0].res.expected_amount), 400);
    console.log('  [PASS] 16. Existing court-only checkout compatibility preserved');

    await db.exec(fs.readFileSync(path.join(ROOT_DIR, 'supabase/migrations/006b_guest_rental_checkout.sql'), 'utf8'));
    const gear = await asRole(db, 'authenticated', ownerA, () =>
      db.query<{ res: { equipment_item_id: string } }>(`
        SELECT public.create_facility_equipment_item($1, 'Shared Racket', 'rental', 'per_hour', 72, 2, 0, 2) AS res
      `, [facA1])
    );
    const gearId = gear.rows[0].res.equipment_item_id;
    const rentalStart = new Date(futureStart.getTime() + 2 * 60 * 60 * 1000).toISOString();
    const checkoutRental = (court: string, key: string, selection: Record<string, number>) =>
      db.query<{ res: {
        expected_amount: number; reservation_id: string;
        rental_total: number; idempotent_replayed?: boolean;
      } }>(`
        SELECT public.create_rental_checkout_session(
          $1, $2, $3, 'Rental Guest', '09172222222', 'rentals@example.com',
          $4::date, $5::timestamptz, 90, 'manual_test', $6::jsonb
        ) AS res
      `, [key, facA1, court, bookingDate, rentalStart, JSON.stringify(selection)]);
    const rentalKey = 'idem_006b_guest_rental_check_123456';
    await expectError(() => asRole(db, 'anon', null, () =>
      checkoutRental(courtA1a, rentalKey, { [gearId]: 2 })), /permission denied/i, 'anonymous rental RPC');
    const firstRental = (await asRole(db, 'service_role', null, () =>
      checkoutRental(courtA1a, rentalKey, { [gearId]: 2 }))).rows[0].res;
    assert.equal(firstRental.expected_amount, 816);
    assert.equal(firstRental.rental_total, 216);
    const replay = (await asRole(db, 'service_role', null, () =>
      checkoutRental(courtA1a, rentalKey, { [gearId]: 2 }))).rows[0].res;
    assert.equal(replay.reservation_id, firstRental.reservation_id);
    assert.equal(replay.idempotent_replayed, true);
    await expectError(() => asRole(db, 'service_role', null, () =>
      checkoutRental(courtA1a, rentalKey, { [gearId]: 1 })), /idempotency conflict/i, 'changed rental selection');
    const secondKey = 'idem_006b_shared_stock_check_123456';
    await expectError(() => asRole(db, 'service_role', null, () =>
      checkoutRental(courtA1b, secondKey, { [gearId]: 1 })), /insufficient stock/i, 'shared stock across courts');
    await expectError(() => asRole(db, 'service_role', null, () =>
      checkoutRental(courtA1b, secondKey, { [paddleId]: 1 })), /equipment is unavailable/i, 'court eligibility');

    const readRental = () => db.query('SELECT name, quantity FROM public.reservation_equipment_items WHERE reservation_id = $1',
      [firstRental.reservation_id]);
    assert.equal((await asRole(db, 'authenticated', staffA, readRental)).rows.length, 1);
    assert.equal((await asRole(db, 'authenticated', ownerB, readRental)).rows.length, 0);
    await db.query('UPDATE public.reservations SET hold_expires_at = now() - interval \'1 minute\' WHERE id = $1',
      [firstRental.reservation_id]);
    await expectError(() => asRole(db, 'service_role', null, () =>
      checkoutRental(courtA1a, rentalKey, { [gearId]: 2 })), /hold is no longer active/i, 'expired attempt replay');
    const secondRental = (await asRole(db, 'service_role', null, () =>
      checkoutRental(courtA1b, secondKey, { [gearId]: 1 }))).rows[0].res;
    assert.equal(secondRental.expected_amount, 633);
    const preserved = await db.query<{ price: string }>('SELECT price FROM public.reservations WHERE id = $1',
      [checkoutRes.rows[0].res.reservation_id]);
    assert.equal(Number(preserved.rows[0].price), 400);
    console.log('  [PASS] 17. Guest rentals: server pricing, idempotency, shared stock, expiry, eligibility, staff scope, and preserved court-only booking');

    console.log('\nALL EQUIPMENT VALIDATION CHECKS PASSED.');
  } finally {
    await db.close();
  }
}

main().catch((err) => {
  console.error('\n[FAIL] 006A Validation Gate Failed:', err);
  process.exit(1);
});
