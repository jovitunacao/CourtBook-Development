// ==============================================================================
// LockaCourt — Migration 009A Validation Gate
// Booking Recovery, Opaque Digital QR Passes & Atomic Venue Check-In
// File: tests/supabase/run-009a-validation-gate.ts
// ==============================================================================

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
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
  '006b_guest_rental_checkout.sql',
  '007a_open_play_core_and_court_allocations.sql',
  '007b_open_play_audit_corrections.sql',
  '008a_financial_infrastructure_recovery.sql',
  '008b_service_role_payment_status_permissions.sql',
  '009a_booking_recovery_qr_pass_and_checkin.sql',
];

const IDS = {
  ownerA: '11111111-1111-4111-8111-111111111111',
  staffA: '22222222-2222-4222-8222-222222222222',
  ownerB: '33333333-3333-4333-8333-333333333333',
  orgA: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1',
  orgB: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2',
  facA: 'f1111111-1111-4111-8111-111111111111',
  facB: 'f2222222-2222-4222-8222-222222222222',
  courtA: 'c1111111-1111-4111-8111-111111111111',
  courtB: 'c2222222-2222-4222-8222-222222222222',
};

async function asRole<T>(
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

async function expectError(fn: () => Promise<unknown>, pattern: RegExp, label: string): Promise<void> {
  let caught: any;
  try {
    await fn();
  } catch (e) {
    caught = e;
  }
  assert.ok(caught, `${label}: expected error, but succeeded`);
  assert.match(String(caught.message || caught), pattern, `${label}: unexpected error`);
}

function manilaTs(dateStr: string, hour: number): string {
  return `${dateStr}T${String(hour).padStart(2, '0')}:00:00+08:00`;
}

function shiftDay(days: number): string {
  return new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
}

async function createAndSettleBooking(
  db: PGlite,
  opts: {
    key: string;
    facilityId: string;
    courtId: string;
    day: string;
    hour: number;
    email: string;
    phone: string;
    name: string;
  }
) {
  const co = await asRole(db, 'service_role', null, async () => {
    const r = await db.query<{
      res: { reservation_id: string; payment_id: string; reference_code: string };
    }>(
      `SELECT public.create_booking_checkout_session($1, $2, $3, $4, $5, $6, $7::date, $8::timestamptz, 60, 'hitpay') AS res`,
      [
        `idemp_009a_gate_${opts.key}`,
        opts.facilityId,
        opts.courtId,
        opts.name,
        opts.phone,
        opts.email,
        opts.day,
        manilaTs(opts.day, opts.hour),
      ]
    );
    const d = r.rows[0].res;
    await db.query(
      `SELECT public.bind_provider_checkout_session($1, $2, 'hitpay', $3, $4, $5)`,
      [
        d.payment_id,
        d.reservation_id,
        `hp_req_009a_${opts.key}`,
        `https://sandbox.hit-pay.com/pay/${opts.key}`,
        `idemp_bind_009a_${opts.key}`,
      ]
    );
    return d;
  });

  const payload = JSON.stringify({
    event_type: 'payment_request.completed',
    data: {
      id: `hp_req_009a_${opts.key}`,
      payment_id: `chg_${opts.key}`,
      amount: '1050.00',
      currency: 'PHP',
      status: 'completed',
      reference_number: co.reference_code,
    },
  });

  await asRole(db, 'service_role', null, async () => {
    const wh = await db.query<{ id: string }>(
      `INSERT INTO public.provider_webhook_events (
         provider_name, provider_event_id, event_type,
         signature_verification_status, signature_header, payload_hash,
         processing_state, payload
       ) VALUES ('hitpay', $1, 'payment_request.completed', 'verified', 'sig', $2, 'pending', $3::jsonb)
       RETURNING id`,
      [
        `evt_009a_${opts.key}`,
        crypto.createHash('sha256').update(payload).digest('hex'),
        payload,
      ]
    );

    const proc = await db.query<{ res: { outcome: string } }>(
      `SELECT public.process_verified_payment_event(
         $1, 'hitpay', $2, $3, $4, 1050.00, 'PHP', $5,
         jsonb_build_object(
           'gateway_reverified', true,
           'hitpay_request_status', 'completed',
           'hitpay_verified_amount', 1050.00,
           'hitpay_verified_payment_id', $7::text,
           'reference_number', $6::text
         )
       ) AS res`,
      [
        wh.rows[0].id,
        `evt_009a_${opts.key}`,
        `chg_${opts.key}`,
        `hp_req_009a_${opts.key}`,
        `wh_proc_009a_gate_${opts.key}`,
        co.reference_code,
        `chg_${opts.key}`,
      ]
    );
    assert.equal(proc.rows[0].res.outcome, 'confirmed_and_settled');
  });

  return co;
}

async function main() {
  console.log('================================================================================');
  console.log('LockaCourt — Migration 009A Validation Gate');
  console.log('================================================================================');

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

    for (const file of MIGRATIONS) {
      const sql = fs.readFileSync(path.join(ROOT_DIR, 'supabase/migrations', file), 'utf8');
      await db.exec(sql);
    }

    // Re-apply 009a to prove idempotency
    const sql009a = fs.readFileSync(
      path.join(ROOT_DIR, 'supabase/migrations/009a_booking_recovery_qr_pass_and_checkin.sql'),
      'utf8'
    );
    await db.exec(sql009a);
    console.log('✓ Step 1: 001..009a + double idempotent 009a apply succeeded');

    // Seed two isolated organizations / facilities
    await db.query(
      `INSERT INTO auth.users (id, email) VALUES
         ($1, 'ownera@lockacourt.ph'),
         ($2, 'staffa@lockacourt.ph'),
         ($3, 'ownerb@lockacourt.ph')`,
      [IDS.ownerA, IDS.staffA, IDS.ownerB]
    );
    await db.query(
      `INSERT INTO public.organizations (id, name, slug) VALUES
         ($1, 'Org A', 'org-a'),
         ($2, 'Org B', 'org-b')`,
      [IDS.orgA, IDS.orgB]
    );
    await db.query(
      `INSERT INTO public.organization_members (organization_id, user_id, role) VALUES
         ($1, $2, 'owner'),
         ($1, $3, 'staff'),
         ($4, $5, 'owner')`,
      [IDS.orgA, IDS.ownerA, IDS.staffA, IDS.orgB, IDS.ownerB]
    );
    await db.query(
      `INSERT INTO public.facilities (id, organization_id, name, slug, currency, timezone, open_hour, close_hour, default_hourly_rate, is_active, is_demo) VALUES
         ($1, $2, 'Arena Alpha', 'arena-alpha', '₱', 'Asia/Manila', 6, 23, 1050.00, true, false),
         ($3, $4, 'Arena Beta', 'arena-beta', '₱', 'Asia/Manila', 6, 23, 1050.00, true, false)`,
      [IDS.facA, IDS.orgA, IDS.facB, IDS.orgB]
    );
    await db.query(
      `INSERT INTO public.courts (id, facility_id, name, sport_type, hourly_rate, is_enabled) VALUES
         ($1, $2, 'Court A1', 'Pickleball', 1050.00, true),
         ($3, $4, 'Court B1', 'Pickleball', 1050.00, true)`,
      [IDS.courtA, IDS.facA, IDS.courtB, IDS.facB]
    );

    const day = shiftDay(2);

    // Step 2: Pending booking CANNOT generate a QR pass
    const pendingCo = await asRole(db, 'service_role', null, async () => {
      const r = await db.query<{
        res: { reservation_id: string; payment_id: string; reference_code: string };
      }>(
        `SELECT public.create_booking_checkout_session('idemp_pending_009a', $1, $2, 'Pending Player', '09170001111', 'pending@lockacourt.ph', $3::date, $4::timestamptz, 60, 'hitpay') AS res`,
        [IDS.facA, IDS.courtA, day, manilaTs(day, 8)]
      );
      return r.rows[0].res;
    });

    const pendingPass = await asRole(db, 'service_role', null, async () => {
      const r = await db.query<{ res: { success: boolean; code: string; pass_token?: string } }>(
        `SELECT public.issue_booking_pass_for_reservation($1) AS res`,
        [pendingCo.reservation_id]
      );
      return r.rows[0].res;
    });
    assert.equal(pendingPass.success, false, 'Pending booking must NOT get a QR pass');
    assert.equal(pendingPass.pass_token, undefined);

    // Failed booking also cannot generate a QR pass
    await db.query(`UPDATE public.payments SET status = 'failed' WHERE id = $1`, [pendingCo.payment_id]);
    const failedPass = await asRole(db, 'service_role', null, async () => {
      const r = await db.query<{ res: { success: boolean } }>(
        `SELECT public.issue_booking_pass_for_reservation($1) AS res`,
        [pendingCo.reservation_id]
      );
      return r.rows[0].res;
    });
    assert.equal(failedPass.success, false, 'Failed booking must NOT get a QR pass');
    console.log('✓ Step 2: Pending and failed bookings blocked from QR pass generation');

    // Step 3: Confirmed paid sandbox booking generates unique opaque LCQ1_ credential with zero PII
    const paid1 = await createAndSettleBooking(db, {
      key: 'paid1',
      facilityId: IDS.facA,
      courtId: IDS.courtA,
      day,
      hour: 10,
      email: 'juan.delacruz@example.com',
      phone: '09171234567',
      name: 'Juan Dela Cruz',
    });

    const pass1 = await asRole(db, 'service_role', null, async () => {
      const r = await db.query<{
        res: { success: boolean; pass_token: string; status: string };
      }>(`SELECT public.issue_booking_pass_for_reservation($1) AS res`, [paid1.reservation_id]);
      return r.rows[0].res;
    });
    assert.equal(pass1.success, true);
    assert.match(pass1.pass_token, /^LCQ1_[A-Za-z0-9_-]{32,128}$/);
    assert.equal(pass1.status, 'active');
    assert.ok(!pass1.pass_token.toLowerCase().includes('juan'), 'QR token must not contain name');
    assert.ok(!pass1.pass_token.includes('09171234567'), 'QR token must not contain phone');
    assert.ok(!pass1.pass_token.includes(paid1.reference_code), 'QR token must not contain reference code');
    assert.ok(!pass1.pass_token.includes('chg_paid1'), 'QR token must not contain payment ID');

    // Idempotent re-call returns exact same token
    const pass1Again = await asRole(db, 'service_role', null, async () => {
      const r = await db.query<{ res: { success: boolean; pass_token: string } }>(
        `SELECT public.issue_booking_pass_for_reservation($1) AS res`,
        [paid1.reservation_id]
      );
      return r.rows[0].res;
    });
    assert.equal(pass1Again.pass_token, pass1.pass_token, 'Pass issuance must be idempotent');

    // Verify SHA-256 token_hash stored matches raw token
    const storedHash = await db.query<{ token_hash: string }>(
      `SELECT token_hash FROM public.booking_passes WHERE reservation_id = $1`,
      [paid1.reservation_id]
    );
    const expectedHash = crypto.createHash('sha256').update(pass1.pass_token).digest('hex');
    assert.equal(storedHash.rows[0].token_hash, expectedHash);
    console.log('✓ Step 3: Confirmed booking issues opaque idempotent LCQ1_ QR pass with zero PII');

    // Step 4: Cross-facility / unauthorized staff check-in rejected & audited
    const wrongFac = await asRole(db, 'service_role', null, async () => {
      const r = await db.query<{ res: { success: boolean; code: string } }>(
        `SELECT public.confirm_booking_checkin($1, $2, $3, NULL) AS res`,
        [IDS.facB, IDS.ownerB, pass1.pass_token]
      );
      return r.rows[0].res;
    });
    assert.equal(wrongFac.success, false);
    assert.equal(wrongFac.code, 'wrong_facility');

    const unauthStaff = await asRole(db, 'service_role', null, async () => {
      const r = await db.query<{ res: { success: boolean; code: string } }>(
        `SELECT public.confirm_booking_checkin($1, $2, $3, NULL) AS res`,
        [IDS.facA, IDS.ownerB, pass1.pass_token]
      );
      return r.rows[0].res;
    });
    assert.equal(unauthStaff.success, false);
    assert.equal(unauthStaff.code, 'unauthorized');
    console.log('✓ Step 4: Cross-facility and unauthorized staff check-in rejected');

    // Step 5: Authorized staff check-in succeeds atomically; duplicate rejected
    const checkinOk = await asRole(db, 'service_role', null, async () => {
      const r = await db.query<{
        res: { success: boolean; checked_in_at: string; checked_in_by: string; reference_code: string };
      }>(
        `SELECT public.confirm_booking_checkin($1, $2, $3, NULL) AS res`,
        [IDS.facA, IDS.staffA, pass1.pass_token]
      );
      return r.rows[0].res;
    });
    assert.equal(checkinOk.success, true);
    assert.equal(checkinOk.reference_code, paid1.reference_code);
    assert.equal(checkinOk.checked_in_by, IDS.staffA);
    assert.ok(checkinOk.checked_in_at);

    const dupCheckin = await asRole(db, 'service_role', null, async () => {
      const r = await db.query<{ res: { success: boolean; code: string } }>(
        `SELECT public.confirm_booking_checkin($1, $2, $3, NULL) AS res`,
        [IDS.facA, IDS.ownerA, pass1.pass_token]
      );
      return r.rows[0].res;
    });
    assert.equal(dupCheckin.success, false);
    assert.equal(dupCheckin.code, 'already_checked_in');
    console.log('✓ Step 5: Atomic staff check-in succeeded and duplicate check-in rejected');

    // Step 6: Cancelled and refunded bookings automatically revoke QR passes via triggers
    const paidCancel = await createAndSettleBooking(db, {
      key: 'cancel1',
      facilityId: IDS.facA,
      courtId: IDS.courtA,
      day,
      hour: 12,
      email: 'cancel@example.com',
      phone: '09172223333',
      name: 'Cancel Player',
    });
    const cancelPass = await asRole(db, 'service_role', null, async () => {
      const r = await db.query<{ res: { pass_token: string } }>(
        `SELECT public.issue_booking_pass_for_reservation($1) AS res`,
        [paidCancel.reservation_id]
      );
      return r.rows[0].res;
    });
    assert.notEqual(cancelPass.pass_token, pass1.pass_token, 'Each booking must receive a unique QR token');

    await db.query(`UPDATE public.reservations SET status = 'cancelled' WHERE id = $1`, [
      paidCancel.reservation_id,
    ]);
    const revokedCancelRow = await db.query<{ status: string; revoked_reason: string }>(
      `SELECT status, revoked_reason FROM public.booking_passes WHERE reservation_id = $1`,
      [paidCancel.reservation_id]
    );
    assert.equal(revokedCancelRow.rows[0].status, 'revoked');

    const cancelCheckin = await asRole(db, 'service_role', null, async () => {
      const r = await db.query<{ res: { success: boolean; code: string } }>(
        `SELECT public.confirm_booking_checkin($1, $2, $3, NULL) AS res`,
        [IDS.facA, IDS.ownerA, cancelPass.pass_token]
      );
      return r.rows[0].res;
    });
    assert.equal(cancelCheckin.success, false);

    const paidRefund = await createAndSettleBooking(db, {
      key: 'refund1',
      facilityId: IDS.facA,
      courtId: IDS.courtA,
      day,
      hour: 14,
      email: 'refund@example.com',
      phone: '09174445555',
      name: 'Refund Player',
    });
    const refundPass = await asRole(db, 'service_role', null, async () => {
      const r = await db.query<{ res: { pass_token: string } }>(
        `SELECT public.issue_booking_pass_for_reservation($1) AS res`,
        [paidRefund.reservation_id]
      );
      return r.rows[0].res;
    });

    await db.query(`UPDATE public.payments SET status = 'refunded' WHERE id = $1`, [
      paidRefund.payment_id,
    ]);
    const revokedRefundRow = await db.query<{ status: string }>(
      `SELECT status FROM public.booking_passes WHERE reservation_id = $1`,
      [paidRefund.reservation_id]
    );
    assert.equal(revokedRefundRow.rows[0].status, 'revoked');

    const refundCheckin = await asRole(db, 'service_role', null, async () => {
      const r = await db.query<{ res: { success: boolean } }>(
        `SELECT public.confirm_booking_checkin($1, $2, $3, NULL) AS res`,
        [IDS.facA, IDS.ownerA, refundPass.pass_token]
      );
      return r.rows[0].res;
    });
    assert.equal(refundCheckin.success, false);
    console.log('✓ Step 6: Cancelled and refunded reservations auto-revoke QR passes and block check-in');

    // Step 7: Audit event log immutability trigger blocks UPDATE and DELETE
    const auditCount = await db.query<{ cnt: string }>(
      `SELECT count(*)::text AS cnt FROM public.booking_checkin_audit_events`
    );
    assert.ok(Number(auditCount.rows[0].cnt) >= 4, 'Expected audit events recorded for check-in attempts');

    await expectError(
      () => db.query(`UPDATE public.booking_checkin_audit_events SET outcome_code = 'tampered'`),
      /immutable|append-only|cannot/i,
      'UPDATE on booking_checkin_audit_events'
    );
    await expectError(
      () => db.query(`DELETE FROM public.booking_checkin_audit_events`),
      /immutable|append-only|cannot/i,
      'DELETE on booking_checkin_audit_events'
    );
    console.log('✓ Step 7: Check-in audit log immutability enforced against UPDATE and DELETE');

    // Step 8: Zero-Trust ACLs & RLS tenant isolation
    const privs = await db.query<{ tbl: string; anon_sel: boolean; auth_sel: boolean }>(
      `SELECT t AS tbl,
              has_table_privilege('anon', 'public.' || t, 'SELECT') AS anon_sel,
              has_table_privilege('authenticated', 'public.' || t, 'SELECT') AS auth_sel
       FROM unnest(ARRAY['booking_passes', 'booking_recovery_otps', 'booking_email_deliveries']) AS t`
    );
    for (const p of privs.rows) {
      assert.equal(p.anon_sel, false, `anon must NOT have SELECT on ${p.tbl}`);
      assert.equal(p.auth_sel, false, `authenticated must NOT have SELECT on ${p.tbl}`);
    }

    // Staff B can read only Facility B audit events (never Facility A's)
    const facBAudit = await asRole(db, 'authenticated', IDS.ownerB, async () => {
      const r = await db.query<{ facility_id: string }>(
        `SELECT facility_id FROM public.booking_checkin_audit_events`
      );
      return r.rows;
    });
    for (const row of facBAudit) {
      assert.equal(row.facility_id, IDS.facB, 'Cross-tenant audit event leaked to Org B!');
    }
    console.log('✓ Step 8: Zero-Trust ACLs and RLS audit isolation verified');

    console.log('================================================================================');
    console.log('ALL 009A VALIDATION GATE CHECKS PASSED!');
    console.log('================================================================================');
  } finally {
    await db.close();
  }
}

main().catch((err) => {
  console.error('❌ 009A Validation Gate FAILED:', err);
  process.exit(1);
});
