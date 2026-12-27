// ==============================================================================
// LockACourt — Rebook Legacy Booking Lookup & Check-In Guard Tests
// Verifies former holders cannot retrieve rotated QR passes via legacy
// get-booking-status or recover-bookings endpoints, and cannot bypass rotated
// QR passes using manual reference codes in verify-checkin.
// ==============================================================================

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { handleGetBookingStatusRequest } from '../../supabase/functions/get-booking-status/handler.ts';
import { handleRecoverBookingsRequest } from '../../supabase/functions/recover-bookings/handler.ts';
import { handleVerifyCheckinRequest } from '../../supabase/functions/verify-checkin/handler.ts';

function makeQueryChain(rows: any[], singleMode = false) {
  let filtered = [...rows];
  let pendingUpdate: Record<string, any> | null = null;
  const applyUpdate = () => {
    if (pendingUpdate) {
      for (const r of filtered) {
        Object.assign(r, pendingUpdate);
      }
      pendingUpdate = null;
    }
  };
  const chain: any = {
    select: () => chain,
    insert: (payload: any) => {
      const items = Array.isArray(payload) ? payload : [payload];
      for (const item of items) {
        rows.push({ id: `row-${rows.length + 1}`, ...item });
      }
      filtered = rows.slice(-items.length);
      return chain;
    },
    update: (patch: Record<string, any>) => {
      pendingUpdate = patch;
      return chain;
    },
    eq: (col: string, val: any) => {
      filtered = filtered.filter((r) => r[col] === val);
      return chain;
    },
    ilike: (col: string, val: any) => {
      const needle = String(val || '').toLowerCase();
      filtered = filtered.filter((r) => String(r[col] || '').toLowerCase() === needle);
      return chain;
    },
    is: (col: string, val: any) => {
      filtered = filtered.filter((r) =>
        val === null ? r[col] === null || r[col] === undefined : r[col] === val
      );
      return chain;
    },
    gt: (col: string, val: any) => {
      filtered = filtered.filter((r) => String(r[col] || '') > String(val || ''));
      return chain;
    },
    order: () => chain,
    limit: (n: number) => {
      filtered = filtered.slice(0, n);
      return chain;
    },
    maybeSingle: async () => {
      applyUpdate();
      return { data: filtered[0] ?? null, error: null };
    },
    single: async () => {
      applyUpdate();
      return {
        data: filtered[0] ?? null,
        error: filtered[0] ? null : { message: 'Not found' },
      };
    },
    then: (resolve: (v: any) => void) => {
      applyUpdate();
      resolve({ data: singleMode ? filtered[0] ?? null : filtered, error: null });
    },
  };
  return chain;
}

const WH_UUID = 'aaaaaaaa-1111-4111-8111-111111111111';
const ORG_A = 'org-aaaa-4111-8111-111111111111';
const FAC_A = '11111111-aaaa-4111-8111-111111111111';
const COURT_A = '33333333-cccc-4333-8333-333333333333';
const RES_XFER = '44444444-dddd-4444-8444-444444444444';
const RES_ROUNDTRIP = '44444444-dddd-4444-8444-555555555555';
const SELLER = '88888888-1111-4111-8111-111111111111';
const BUYER = '99999999-2222-4222-8222-222222222222';
const STAFF = '66666666-ffff-4666-8666-666666666666';
const ROTATED_QR = 'LCQ1_ROTATEDTOKEN_SHOULD_NEVER_LEAK_1234567890';

function baseTables() {
  return {
    reservations: [
      {
        id: RES_XFER,
        facility_id: FAC_A,
        court_id: COURT_A,
        user_id: SELLER,
        entitlement_user_id: BUYER,
        reference_code: 'CB-XFER019',
        customer_name: 'Seller Name',
        customer_email: 'seller@example.com',
        customer_phone: '09171234567',
        booking_date: '2026-12-30',
        time_slot_label: '10:00 AM',
        duration_minutes: 60,
        price: 1050,
        currency: '₱',
        status: 'confirmed',
        hold_expires_at: null,
        checked_in_at: null,
        created_at: '2026-12-04T00:00:00Z',
        updated_at: '2026-12-04T00:05:00Z',
      },
      {
        id: RES_ROUNDTRIP,
        facility_id: FAC_A,
        court_id: COURT_A,
        user_id: SELLER,
        entitlement_user_id: SELLER,
        reference_code: 'CB-RT00019',
        customer_name: 'Seller Name',
        customer_email: 'seller@example.com',
        customer_phone: '09171234567',
        booking_date: '2026-12-31',
        time_slot_label: '11:00 AM',
        duration_minutes: 60,
        price: 1050,
        currency: '₱',
        status: 'confirmed',
        hold_expires_at: null,
        checked_in_at: null,
        created_at: '2026-12-04T00:00:00Z',
        updated_at: '2026-12-04T00:05:00Z',
      },
    ],
    facilities: [
      { id: FAC_A, organization_id: ORG_A, name: 'Alpha Court Club', address: 'Makati', currency: '₱' },
    ],
    courts: [
      { id: COURT_A, facility_id: FAC_A, name: 'Court 1', sport_type: 'Pickleball' },
    ],
    payments: [
      {
        id: 'pay-xfer',
        reservation_id: RES_XFER,
        organization_id: ORG_A,
        facility_id: FAC_A,
        status: 'captured',
        expected_amount: 1050,
        captured_amount: 1050,
        provider_name: 'hitpay',
        provider_payment_id: 'chg_xfer',
        checkout_session_id: 'req_xfer',
        captured_at: '2026-12-04T00:05:00Z',
        verified_capture_evidence: {
          webhook_event_id: WH_UUID,
          provider_event_id: 'evt_xfer',
          captured_at: '2026-12-04T00:05:00Z',
        },
      },
      {
        id: 'pay-rt',
        reservation_id: RES_ROUNDTRIP,
        organization_id: ORG_A,
        facility_id: FAC_A,
        status: 'captured',
        expected_amount: 1050,
        captured_amount: 1050,
        provider_name: 'hitpay',
        provider_payment_id: 'chg_rt',
        checkout_session_id: 'req_rt',
        captured_at: '2026-12-04T00:05:00Z',
        verified_capture_evidence: {
          webhook_event_id: WH_UUID,
          provider_event_id: 'evt_rt',
          captured_at: '2026-12-04T00:05:00Z',
        },
      },
    ],
    provider_webhook_events: [
      {
        id: WH_UUID,
        provider_name: 'hitpay',
        provider_event_id: 'evt_xfer',
        event_type: 'payment_request.completed',
        signature_verification_status: 'verified',
        processing_state: 'processed',
      },
    ],
    financial_transactions: [
      {
        id: 'tx-xfer',
        reference_id: RES_XFER,
        transaction_type: 'booking_settlement',
        organization_id: ORG_A,
        facility_id: FAC_A,
        metadata: {
          webhook_event_id: WH_UUID,
          provider_payment_id: 'chg_xfer',
          checkout_session_id: 'req_xfer',
        },
      },
      {
        id: 'tx-rt',
        reference_id: RES_ROUNDTRIP,
        transaction_type: 'booking_settlement',
        organization_id: ORG_A,
        facility_id: FAC_A,
        metadata: {
          webhook_event_id: WH_UUID,
          provider_payment_id: 'chg_rt',
          checkout_session_id: 'req_rt',
        },
      },
    ],
    reservation_equipment_items: [],
    rebook_audit_events: [
      {
        id: 'evt-rb-rt',
        reservation_id: RES_ROUNDTRIP,
        event_type: 'entitlement_transferred',
      },
    ],
    booking_passes: [
      {
        id: 'bp-xfer',
        reservation_id: RES_XFER,
        token_hash: crypto.createHash('sha256').update(ROTATED_QR).digest('hex'),
        status: 'active',
        issued_at: '2026-12-04T01:00:00Z',
        checked_in_at: null,
        checked_in_by: null,
      },
    ],
    organization_members: [
      { organization_id: ORG_A, user_id: STAFF, role: 'staff' },
    ],
  };
}

let passed = 0;

// 1. get-booking-status masks QR pass and never calls issue_booking_pass_for_reservation
{
  const tables = baseTables();
  let passRpcCalls = 0;
  const mockAdmin: any = {
    from: (t: string) => makeQueryChain((tables as Record<string, any[]>)[t] || []),
    rpc: async (fn: string) => {
      if (fn === 'check_and_increment_rate_limit') return { data: { allowed: true }, error: null };
      if (fn === 'issue_booking_pass_for_reservation') {
        passRpcCalls++;
        return { data: { success: true, pass_token: ROTATED_QR, status: 'active' }, error: null };
      }
      return { data: { success: false }, error: null };
    },
  };

  const res = await handleGetBookingStatusRequest(
    new Request('https://lockacourt.com/functions/v1/get-booking-status', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reference_code: 'CB-XFER019', contact: 'seller@example.com' }),
    }),
    { supabaseAdmin: mockAdmin, lookupSecret: 'test-secret-019' }
  );
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.verified, true);
  assert.equal(body.qr_pass_token, null);
  assert.equal(body.pass_status, 'transferred');
  assert.equal(passRpcCalls, 0);
  passed++;
  console.log(`  PASS ${passed}: get-booking-status suppresses rotated QR pass for transferred booking`);

  // Round-trip transfer (A -> B -> A) also caught via rebook_audit_events
  tables.provider_webhook_events = [
    {
      id: WH_UUID,
      provider_name: 'hitpay',
      provider_event_id: 'evt_rt',
      event_type: 'payment_request.completed',
      signature_verification_status: 'verified',
      processing_state: 'processed',
    },
  ];
  const resRt = await handleGetBookingStatusRequest(
    new Request('https://lockacourt.com/functions/v1/get-booking-status', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reference_code: 'CB-RT00019', contact: 'seller@example.com' }),
    }),
    { supabaseAdmin: mockAdmin, lookupSecret: 'test-secret-019' }
  );
  assert.equal(resRt.status, 200);
  const bodyRt = await resRt.json();
  assert.equal(bodyRt.qr_pass_token, null);
  assert.equal(bodyRt.pass_status, 'transferred');
  assert.equal(passRpcCalls, 0);
  passed++;
  console.log(`  PASS ${passed}: get-booking-status suppresses QR pass for round-trip transferred booking`);
}

// 2. recover-bookings masks QR pass and never calls issue_booking_pass_for_reservation
{
  const tables: Record<string, any[]> = {
    ...baseTables(),
    booking_recovery_otps: [],
  };
  let passRpcCalls = 0;
  let capturedOtp = '';
  const mockAdmin: any = {
    from: (t: string) => makeQueryChain(tables[t] || []),
    rpc: async (fn: string) => {
      if (fn === 'check_and_increment_rate_limit') return { data: { allowed: true }, error: null };
      if (fn === 'issue_booking_pass_for_reservation') {
        passRpcCalls++;
        return { data: { success: true, pass_token: ROTATED_QR, status: 'active' }, error: null };
      }
      return { data: { success: false }, error: null };
    },
  };

  const deps = {
    supabaseAdmin: mockAdmin,
    otpSecret: 'otp-secret-019',
    env: {
      RESEND_API_KEY: 're_test_019',
      EMAIL_FROM: 'noreply@lockacourt.com',
    },
    fetchFn: async (_url: string | URL | Request, init?: RequestInit) => {
      const payload = JSON.parse(String(init?.body || '{}'));
      const m = String(payload.text || payload.subject || payload.html || '').match(/(?<!#)\b(\d{6})\b/);
      if (m) capturedOtp = m[1];
      return new Response(JSON.stringify({ id: 'email-019' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    },
    nowMs: () => Date.parse('2026-12-04T12:00:00Z'),
  };

  const reqRes = await handleRecoverBookingsRequest(
    new Request('https://lockacourt.com/functions/v1/recover-bookings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'request_otp', email: 'seller@example.com' }),
    }),
    deps
  );
  assert.equal(reqRes.status, 200);
  assert.match(capturedOtp, /^\d{6}$/);

  const res = await handleRecoverBookingsRequest(
    new Request('https://lockacourt.com/functions/v1/recover-bookings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'verify_otp', email: 'seller@example.com', otp: capturedOtp }),
    }),
    deps
  );
  assert.equal(res.status, 200);
  const body = await res.json();
  const xfer = body.bookings.find((b: any) => b.reference_code === 'CB-XFER019');
  assert.ok(xfer);
  assert.equal(xfer.verified, true);
  assert.equal(xfer.qr_pass_token, null);
  assert.equal(xfer.pass_status, 'transferred');
  assert.equal(passRpcCalls, 0);
  passed++;
  console.log(`  PASS ${passed}: recover-bookings suppresses rotated QR pass for transferred booking`);
}

// 3. verify-checkin blocks manual_ref on transferred booking but allows current holder's rotated QR
{
  const tables = baseTables();
  const mockAdmin: any = {
    auth: {
      getUser: async () => ({ data: { user: { id: STAFF, email: 'staff@example.com' } }, error: null }),
    },
    from: (t: string) => {
      if (t === 'booking_checkin_audit_events') {
        return { insert: async () => ({ error: null }) };
      }
      return makeQueryChain((tables as Record<string, any[]>)[t] || []);
    },
    rpc: async () => ({ data: { allowed: true }, error: null }),
  };

  const manualRes = await handleVerifyCheckinRequest(
    new Request('https://lockacourt.com/functions/v1/verify-checkin', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer staff-jwt' },
      body: JSON.stringify({
        action: 'verify',
        facility_id: FAC_A,
        reference_code: 'CB-XFER019',
      }),
    }),
    { supabaseAdmin: mockAdmin, env: {} }
  );
  assert.equal(manualRes.status, 200);
  const manualBody = await manualRes.json();
  assert.equal(manualBody.valid_for_checkin, false);
  assert.equal(manualBody.code, 'rebook_qr_required');
  passed++;
  console.log(`  PASS ${passed}: verify-checkin blocks manual reference code on transferred booking`);

  const qrRes = await handleVerifyCheckinRequest(
    new Request('https://lockacourt.com/functions/v1/verify-checkin', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer staff-jwt' },
      body: JSON.stringify({
        action: 'verify',
        facility_id: FAC_A,
        qr_token: ROTATED_QR,
      }),
    }),
    { supabaseAdmin: mockAdmin, env: {} }
  );
  assert.equal(qrRes.status, 200);
  const qrBody = await qrRes.json();
  assert.equal(qrBody.valid_for_checkin, true);
  assert.equal(qrBody.code, 'ready_for_checkin');
  passed++;
  console.log(`  PASS ${passed}: verify-checkin accepts current holder rotated QR pass`);
}

console.log(`\nRebook legacy booking guard tests PASSED (${passed}/${passed} checks).`);
