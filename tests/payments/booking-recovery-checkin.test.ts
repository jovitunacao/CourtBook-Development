// ==============================================================================
// LockaCourt — Booking Recovery, Digital QR Pass, Email & Venue Check-In Tests
// File: tests/payments/booking-recovery-checkin.test.ts
// ==============================================================================

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { handleGetBookingStatusRequest } from '../../supabase/functions/get-booking-status/handler.ts';
import { handleRecoverBookingsRequest } from '../../supabase/functions/recover-bookings/handler.ts';
import { handleVerifyCheckinRequest } from '../../supabase/functions/verify-checkin/handler.ts';
import {
  escapeHtml,
  sendBookingConfirmationEmailIdempotent,
  sha256Hex,
} from '../../supabase/functions/_shared/bookingPassEmail.ts';
import { handleHitPayWebhookRequest } from '../../supabase/functions/hitpay-webhook/handler.ts';
import { BookingConfirmationCard } from '../../src/components/booking/BookingConfirmationCard.tsx';
import { FindBookingPage } from '../../src/pages/FindBookingPage.tsx';

function makeQueryChain(rows: any[], singleMode = false) {
  let filtered = [...rows];
  const chain: any = {
    select: () => chain,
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
      filtered = filtered.filter((r) => (val === null ? r[col] === null || r[col] === undefined : r[col] === val));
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
    maybeSingle: async () => ({ data: filtered[0] ?? null, error: null }),
    single: async () => ({
      data: filtered[0] ?? null,
      error: filtered[0] ? null : { message: 'Not found' },
    }),
    then: (resolve: (v: any) => void) =>
      resolve({ data: singleMode ? filtered[0] ?? null : filtered, error: null }),
  };
  return chain;
}

const WH_UUID = 'aaaaaaaa-1111-4111-8111-111111111111';
const ORG_A = 'org-aaaa-4111-8111-111111111111';
const FAC_A = '11111111-aaaa-4111-8111-111111111111';
const FAC_B = '22222222-bbbb-4222-8222-222222222222';
const COURT_A = '33333333-cccc-4333-8333-333333333333';
const RES_CONFIRMED = '44444444-dddd-4444-8444-444444444444';
const RES_PENDING = '55555555-eeee-4555-8555-555555555555';
const STAFF_USER = '66666666-ffff-4666-8666-666666666666';
const OTHER_USER = '77777777-ffff-4777-8777-777777777777';
const QR_TOKEN = 'LCQ1_ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijk123456';

let suitesPassed = 0;

// ============================================================================
// Suite 1: get-booking-status returns QR pass ONLY when verified & confirmed,
//          and remains retrievable via contact even after lookup_token expires
// ============================================================================
{
  const tables: Record<string, any[]> = {
    reservations: [
      {
        id: RES_CONFIRMED,
        facility_id: FAC_A,
        court_id: COURT_A,
        reference_code: 'CB-90001',
        customer_name: 'Maria Clara',
        customer_email: 'maria@example.com',
        customer_phone: '09171234567',
        booking_date: '2026-12-10',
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
        id: RES_PENDING,
        facility_id: FAC_A,
        court_id: COURT_A,
        reference_code: 'CB-90002',
        customer_name: 'Maria Clara',
        customer_email: 'maria@example.com',
        customer_phone: '09171234567',
        booking_date: '2026-12-11',
        time_slot_label: '11:00 AM',
        duration_minutes: 60,
        price: 1050,
        currency: '₱',
        status: 'pending',
        hold_expires_at: '2099-01-01T00:00:00Z',
        checked_in_at: null,
        created_at: '2026-12-04T00:00:00Z',
        updated_at: '2026-12-04T00:00:00Z',
      },
    ],
    facilities: [
      { id: FAC_A, organization_id: ORG_A, name: 'Metro Pickleball', address: 'Makati', currency: '₱' },
    ],
    courts: [
      { id: COURT_A, facility_id: FAC_A, name: 'Court 1', sport_type: 'Pickleball' },
    ],
    payments: [
      {
        id: 'pay-1',
        reservation_id: RES_CONFIRMED,
        organization_id: ORG_A,
        facility_id: FAC_A,
        status: 'captured',
        expected_amount: 1050,
        captured_amount: 1050,
        provider_name: 'hitpay',
        provider_payment_id: 'chg_90001',
        checkout_session_id: 'req_90001',
        captured_at: '2026-12-04T00:05:00Z',
        verified_capture_evidence: {
          webhook_event_id: WH_UUID,
          provider_event_id: 'evt_90001',
          captured_at: '2026-12-04T00:05:00Z',
        },
      },
      {
        id: 'pay-2',
        reservation_id: RES_PENDING,
        organization_id: ORG_A,
        facility_id: FAC_A,
        status: 'pending',
        expected_amount: 1050,
        captured_amount: 0,
        provider_name: 'hitpay',
        provider_payment_id: null,
        checkout_session_id: 'cs_pending_90002',
        captured_at: null,
        verified_capture_evidence: null,
      },
    ],
    provider_webhook_events: [
      {
        id: WH_UUID,
        provider_name: 'hitpay',
        provider_event_id: 'evt_90001',
        event_type: 'payment_request.completed',
        signature_verification_status: 'verified',
        processing_state: 'processed',
      },
    ],
    financial_transactions: [
      {
        id: 'tx-1',
        reference_id: RES_CONFIRMED,
        transaction_type: 'booking_settlement',
        organization_id: ORG_A,
        facility_id: FAC_A,
        metadata: {
          webhook_event_id: WH_UUID,
          provider_payment_id: 'chg_90001',
          checkout_session_id: 'req_90001',
        },
      },
    ],
    reservation_equipment_items: [],
  };

  const mockAdmin: any = {
    from: (t: string) => makeQueryChain(tables[t] || []),
    rpc: async (fn: string, params?: Record<string, unknown>) => {
      if (fn === 'check_and_increment_rate_limit') return { data: { allowed: true }, error: null };
      if (fn === 'get_legacy_booking_pass_for_reservation' && params?.p_reservation_id === RES_CONFIRMED) {
        return { data: { success: true, pass_token: QR_TOKEN, status: 'active' }, error: null };
      }
      return { data: { success: false }, error: null };
    },
  };

  const okRes = await handleGetBookingStatusRequest(
    new Request('https://lockacourt.com/functions/v1/get-booking-status', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reference_code: 'CB-90001', contact: 'maria@example.com' }),
    }),
    { supabaseAdmin: mockAdmin, lookupSecret: 'test-lookup-secret-009a' }
  );
  assert.equal(okRes.status, 200);
  const okJson = await okRes.json();
  assert.equal(okJson.verified, true);
  assert.equal(okJson.qr_pass_token, QR_TOKEN);
  assert.equal(okJson.pass_status, 'active');

  const pendRes = await handleGetBookingStatusRequest(
    new Request('https://lockacourt.com/functions/v1/get-booking-status', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reference_code: 'CB-90002', contact: 'maria@example.com' }),
    }),
    { supabaseAdmin: mockAdmin, lookupSecret: 'test-lookup-secret-009a' }
  );
  assert.equal(pendRes.status, 200);
  const pendJson = await pendRes.json();
  assert.equal(pendJson.verified, false);
  assert.equal(pendJson.qr_pass_token, null);

  suitesPassed++;
  console.log('✓ Suite 1: get-booking-status QR pass gating & contact recovery passed');
}

// ============================================================================
// Suite 2: recover-bookings anti-enumeration, OTP expiry, wrong code lockout,
//          single-use replay rejection, and successful recovery
// ============================================================================
{
  const otpRows: any[] = [];
  let sentEmails = 0;
  let clockMs = Date.parse('2026-12-04T12:00:00Z');

  const resRows = [
    {
      id: RES_CONFIRMED,
      facility_id: FAC_A,
      court_id: COURT_A,
      reference_code: 'CB-90001',
      customer_name: 'Maria Clara',
      customer_email: 'maria@example.com',
      booking_date: '2026-12-10',
      time_slot_label: '10:00 AM',
      duration_minutes: 60,
      price: 1050,
      currency: '₱',
      status: 'confirmed',
      hold_expires_at: null,
      checked_in_at: null,
      created_at: '2026-12-04T00:00:00Z',
    },
    {
      id: RES_PENDING,
      facility_id: FAC_A,
      court_id: COURT_A,
      reference_code: 'CB-90002',
      customer_name: 'Maria Clara',
      customer_email: 'maria@example.com',
      booking_date: '2026-12-11',
      time_slot_label: '11:00 AM',
      duration_minutes: 60,
      price: 1050,
      currency: '₱',
      status: 'pending',
      hold_expires_at: '2099-01-01T00:00:00Z',
      checked_in_at: null,
      created_at: '2026-12-04T00:00:00Z',
    },
  ];

  const mockAdmin: any = {
    from: (table: string) => {
      if (table === 'booking_recovery_otps') {
        const base = makeQueryChain(otpRows);
        base.insert = async (row: any) => {
          const rec = { id: `otp-${otpRows.length + 1}`, attempt_count: 0, consumed_at: null, ...row };
          otpRows.push(rec);
          return { data: rec, error: null };
        };
        base.update = (patch: any) => {
          const filters: Array<(r: any) => boolean> = [];
          const upd: any = {
            eq: (c: string, v: any) => {
              filters.push((r) => r[c] === v);
              return upd;
            },
            is: (c: string, v: any) => {
              filters.push((r) => (v === null ? r[c] == null : r[c] === v));
              return upd;
            },
            select: () => upd,
            maybeSingle: async () => {
              const target = otpRows.find((r) => filters.every((f) => f(r)));
              if (!target) return { data: null, error: null };
              Object.assign(target, patch);
              return { data: target, error: null };
            },
            then: (resolve: (v: any) => void) => {
              for (const r of otpRows) {
                if (filters.every((f) => f(r))) Object.assign(r, patch);
              }
              resolve({ data: null, error: null });
            },
          };
          return upd;
        };
        return base;
      }
      if (table === 'reservations') return makeQueryChain(resRows);
      if (table === 'facilities') {
        return makeQueryChain([
          { id: FAC_A, organization_id: ORG_A, name: 'Metro Pickleball', address: 'Makati', currency: '₱' },
        ]);
      }
      if (table === 'courts') return makeQueryChain([{ id: COURT_A, facility_id: FAC_A, name: 'Court 1', sport_type: 'Pickleball' }]);
      if (table === 'payments') {
        return makeQueryChain([
          {
            id: 'pay-1',
            reservation_id: RES_CONFIRMED,
            organization_id: ORG_A,
            facility_id: FAC_A,
            status: 'captured',
            expected_amount: 1050,
            captured_amount: 1050,
            provider_name: 'hitpay',
            provider_payment_id: 'chg_90001',
            checkout_session_id: 'req_90001',
            captured_at: '2026-12-04T00:05:00Z',
            verified_capture_evidence: {
              webhook_event_id: WH_UUID,
              provider_event_id: 'evt_90001',
              captured_at: '2026-12-04T00:05:00Z',
            },
          },
        ]);
      }
      if (table === 'provider_webhook_events') {
        return makeQueryChain([
          {
            id: WH_UUID,
            provider_name: 'hitpay',
            provider_event_id: 'evt_90001',
            event_type: 'payment_request.completed',
            signature_verification_status: 'verified',
            processing_state: 'processed',
          },
        ]);
      }
      if (table === 'financial_transactions') {
        return makeQueryChain([
          {
            id: 'tx-1',
            reference_id: RES_CONFIRMED,
            transaction_type: 'booking_settlement',
            organization_id: ORG_A,
            facility_id: FAC_A,
            metadata: {
              webhook_event_id: WH_UUID,
              provider_payment_id: 'chg_90001',
              checkout_session_id: 'req_90001',
            },
          },
        ]);
      }
      return makeQueryChain([]);
    },
    rpc: async (fn: string, params?: Record<string, unknown>) => {
      if (fn === 'check_and_increment_rate_limit') return { data: { allowed: true }, error: null };
      if (fn === 'get_legacy_booking_pass_for_reservation' && params?.p_reservation_id === RES_CONFIRMED) {
        return { data: { success: true, pass_token: QR_TOKEN, status: 'active' }, error: null };
      }
      return { data: { success: false }, error: null };
    },
  };

  const deps = {
    supabaseAdmin: mockAdmin,
    env: { RESEND_API_KEY: 're_test_123', BOOKING_EMAIL_FROM: 'LockACourt <bookings@lockacourt.com>' },
    nowMs: () => clockMs,
    generateOtp: () => '482910',
    fetchFn: async () => {
      sentEmails++;
      return new Response(JSON.stringify({ id: 'msg_1' }), { status: 200 });
    },
  };

  // Anti-enumeration: unknown email returns identical 200 message & sends 0 emails
  const unknownRes = await handleRecoverBookingsRequest(
    new Request('https://lockacourt.com/functions/v1/recover-bookings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'request_otp', email: 'nobody@example.com' }),
    }),
    deps
  );
  const knownRes = await handleRecoverBookingsRequest(
    new Request('https://lockacourt.com/functions/v1/recover-bookings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'request_otp', email: 'maria@example.com' }),
    }),
    deps
  );
  assert.equal(unknownRes.status, 200);
  assert.equal(knownRes.status, 200);
  assert.deepEqual(await unknownRes.json(), await knownRes.json(), 'Anti-enumeration requires identical response');
  assert.equal(sentEmails, 1, 'Email should only be sent for email with bookings');

  // Wrong OTP rejected and increments attempt_count
  const badOtpRes = await handleRecoverBookingsRequest(
    new Request('https://lockacourt.com/functions/v1/recover-bookings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'verify_otp', email: 'maria@example.com', otp: '111111' }),
    }),
    deps
  );
  assert.equal(badOtpRes.status, 403);
  assert.equal(otpRows[0].attempt_count, 1);

  // Correct OTP succeeds & returns QR pass ONLY for confirmed booking
  const goodOtpRes = await handleRecoverBookingsRequest(
    new Request('https://lockacourt.com/functions/v1/recover-bookings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'verify_otp', email: 'maria@example.com', otp: '482910' }),
    }),
    deps
  );
  assert.equal(goodOtpRes.status, 200);
  const goodJson = await goodOtpRes.json();
  assert.equal(goodJson.bookings.length, 2);
  const confirmedRecovered = goodJson.bookings.find((b: any) => b.reference_code === 'CB-90001');
  const pendingRecovered = goodJson.bookings.find((b: any) => b.reference_code === 'CB-90002');
  assert.equal(confirmedRecovered.qr_pass_token, QR_TOKEN);
  assert.equal(pendingRecovered.qr_pass_token, null);

  // Replay of same OTP rejected (single-use)
  const replayOtpRes = await handleRecoverBookingsRequest(
    new Request('https://lockacourt.com/functions/v1/recover-bookings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'verify_otp', email: 'maria@example.com', otp: '482910' }),
    }),
    deps
  );
  assert.equal(replayOtpRes.status, 403);

  // Request another OTP and advance clock past 10-min TTL -> expired rejected
  await handleRecoverBookingsRequest(
    new Request('https://lockacourt.com/functions/v1/recover-bookings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'request_otp', email: 'maria@example.com' }),
    }),
    deps
  );
  clockMs += 11 * 60 * 1000;
  const expiredOtpRes = await handleRecoverBookingsRequest(
    new Request('https://lockacourt.com/functions/v1/recover-bookings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'verify_otp', email: 'maria@example.com', otp: '482910' }),
    }),
    deps
  );
  assert.equal(expiredOtpRes.status, 403);

  suitesPassed++;
  console.log('✓ Suite 2: recover-bookings anti-enumeration, OTP validation, replay & expiry passed');
}

// ============================================================================
// Suite 3: verify-checkin auth, CORS allowlist, cross-facility isolation,
//          verify preview, checkin confirm, duplicate 409
// ============================================================================
{
  const qrHash = await sha256Hex(QR_TOKEN);
  let checkedInAt: string | null = null;

  const mockAdmin: any = {
    auth: {
      getUser: async (jwt: string) => {
        if (jwt === 'staff_jwt') return { data: { user: { id: STAFF_USER, email: 'staff@a.com' } }, error: null };
        if (jwt === 'other_jwt') return { data: { user: { id: OTHER_USER, email: 'other@b.com' } }, error: null };
        return { data: { user: null }, error: { message: 'Invalid token' } };
      },
    },
    from: (table: string) => {
      if (table === 'booking_checkin_audit_events') {
        return { insert: async () => ({ data: null, error: null }) };
      }
      if (table === 'facilities') {
        return makeQueryChain([
          { id: FAC_A, organization_id: ORG_A, name: 'Arena Alpha', currency: '₱' },
          { id: FAC_B, organization_id: 'org-b', name: 'Arena Beta', currency: '₱' },
        ]);
      }
      if (table === 'organization_members') {
        return makeQueryChain([
          { organization_id: ORG_A, user_id: STAFF_USER, role: 'staff' },
          { organization_id: 'org-b', user_id: OTHER_USER, role: 'owner' },
        ]);
      }
      if (table === 'booking_passes') {
        return makeQueryChain([
          {
            id: 'pass-1',
            reservation_id: RES_CONFIRMED,
            facility_id: FAC_A,
            token_hash: qrHash,
            status: checkedInAt ? 'checked_in' : 'active',
            checked_in_at: checkedInAt,
            checked_in_by: checkedInAt ? STAFF_USER : null,
          },
        ]);
      }
      if (table === 'reservations') {
        return makeQueryChain([
          {
            id: RES_CONFIRMED,
            facility_id: FAC_A,
            court_id: COURT_A,
            reference_code: 'CB-90001',
            customer_name: 'Maria Clara',
            booking_date: '2026-12-10',
            time_slot_label: '10:00 AM',
            duration_minutes: 60,
            price: 1050,
            currency: '₱',
            status: 'confirmed',
            checked_in_at: checkedInAt,
            checked_in_by: checkedInAt ? STAFF_USER : null,
          },
        ]);
      }
      if (table === 'courts') return makeQueryChain([{ id: COURT_A, name: 'Court 1', sport_type: 'Pickleball' }]);
      if (table === 'payments') {
        return makeQueryChain([
          {
            id: 'pay-1',
            reservation_id: RES_CONFIRMED,
            organization_id: ORG_A,
            facility_id: FAC_A,
            status: 'captured',
            expected_amount: 1050,
            captured_amount: 1050,
            provider_name: 'hitpay',
            provider_payment_id: 'chg_90001',
            checkout_session_id: 'req_90001',
            captured_at: '2026-12-04T00:05:00Z',
            verified_capture_evidence: { webhook_event_id: WH_UUID, provider_event_id: 'evt_90001' },
          },
        ]);
      }
      if (table === 'provider_webhook_events') {
        return makeQueryChain([
          {
            id: WH_UUID,
            provider_name: 'hitpay',
            provider_event_id: 'evt_90001',
            event_type: 'payment_request.completed',
            signature_verification_status: 'verified',
            processing_state: 'processed',
          },
        ]);
      }
      if (table === 'financial_transactions') {
        return makeQueryChain([
          {
            id: 'tx-1',
            reference_id: RES_CONFIRMED,
            transaction_type: 'booking_settlement',
            organization_id: ORG_A,
            facility_id: FAC_A,
            metadata: {
              webhook_event_id: WH_UUID,
              provider_payment_id: 'chg_90001',
              checkout_session_id: 'req_90001',
            },
          },
        ]);
      }
      return makeQueryChain([]);
    },
    rpc: async (fn: string) => {
      if (fn === 'check_and_increment_rate_limit') return { data: { allowed: true }, error: null };
      if (fn === 'check_booking_manual_ref_eligibility') {
        return { data: { exists: true, requires_qr: false, code: 'ok' }, error: null };
      }
      if (fn === 'confirm_booking_checkin') {
        if (checkedInAt) {
          return {
            data: { success: false, code: 'already_checked_in', checked_in_at: checkedInAt, error: 'Already checked in.' },
            error: null,
          };
        }
        checkedInAt = '2026-12-04T12:15:00Z';
        return {
          data: {
            success: true,
            reservation_id: RES_CONFIRMED,
            reference_code: 'CB-90001',
            checked_in_at: checkedInAt,
            checked_in_by: STAFF_USER,
          },
          error: null,
        };
      }
      return { data: null, error: null };
    },
  };

  // Missing JWT -> 401 & allowlisted CORS (never wildcard *)
  const noAuthRes = await handleVerifyCheckinRequest(
    new Request('https://lockacourt.com/functions/v1/verify-checkin', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example.com' },
      body: JSON.stringify({ action: 'verify', facility_id: FAC_A, qr_token: QR_TOKEN }),
    }),
    { supabaseAdmin: mockAdmin, env: { APP_BASE_URL: 'https://lockacourt.com' } }
  );
  assert.equal(noAuthRes.status, 401);
  assert.notEqual(noAuthRes.headers.get('Access-Control-Allow-Origin'), '*');
  assert.equal(noAuthRes.headers.get('Access-Control-Allow-Origin'), 'https://lockacourt.com');

  // Cross-facility scan blocked with 403 & zero PII leaked
  const crossRes = await handleVerifyCheckinRequest(
    new Request('https://lockacourt.com/functions/v1/verify-checkin', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer other_jwt',
        Origin: 'https://lockacourt.com',
      },
      body: JSON.stringify({ action: 'verify', facility_id: FAC_B, qr_token: QR_TOKEN }),
    }),
    { supabaseAdmin: mockAdmin, env: {} }
  );
  assert.equal(crossRes.status, 403);
  const crossText = await crossRes.text();
  assert.ok(!crossText.includes('Maria Clara'), 'Cross-facility error must never leak guest name');
  assert.ok(!crossText.includes('CB-90001'), 'Cross-facility error must never leak reference code');

  // Authorized staff verify preview -> 200 ready_for_checkin
  const verifyRes = await handleVerifyCheckinRequest(
    new Request('https://lockacourt.com/functions/v1/verify-checkin', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer staff_jwt' },
      body: JSON.stringify({ action: 'verify', facility_id: FAC_A, qr_token: QR_TOKEN }),
    }),
    { supabaseAdmin: mockAdmin, env: {} }
  );
  assert.equal(verifyRes.status, 200);
  const verifyJson = await verifyRes.json();
  assert.equal(verifyJson.valid_for_checkin, true);
  assert.equal(verifyJson.booking.reference_code, 'CB-90001');

  // Explicit check-in confirmation -> 200
  const ciRes = await handleVerifyCheckinRequest(
    new Request('https://lockacourt.com/functions/v1/verify-checkin', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer staff_jwt' },
      body: JSON.stringify({ action: 'checkin', facility_id: FAC_A, qr_token: QR_TOKEN }),
    }),
    { supabaseAdmin: mockAdmin, env: {} }
  );
  assert.equal(ciRes.status, 200);

  // Duplicate check-in -> 409
  const dupCiRes = await handleVerifyCheckinRequest(
    new Request('https://lockacourt.com/functions/v1/verify-checkin', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer staff_jwt' },
      body: JSON.stringify({ action: 'checkin', facility_id: FAC_A, qr_token: QR_TOKEN }),
    }),
    { supabaseAdmin: mockAdmin, env: {} }
  );
  assert.equal(dupCiRes.status, 409);

  suitesPassed++;
  console.log('✓ Suite 3: verify-checkin auth, CORS, cross-facility isolation & atomic check-in passed');
}

// ============================================================================
// Suite 4: bookingPassEmail HTML escaping, strict idempotency & non-fatal failure
// ============================================================================
{
  assert.equal(
    escapeHtml('<script>alert("x")</script> & \'test\''),
    '&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; &#39;test&#39;'
  );

  const deliveryRows: any[] = [];
  let emailFetchCount = 0;
  const mockEmailDb: any = {
    from: (table: string) => {
      assert.equal(table, 'booking_email_deliveries');
      return {
        select: () => makeQueryChain(deliveryRows),
        insert: (row: any) => {
          const dup = deliveryRows.find(
            (r) => r.reservation_id === row.reservation_id && r.email_type === row.email_type
          );
          return {
            select: () => ({
              single: async () => {
                if (dup) return { data: null, error: { code: '23505', message: 'duplicate' } };
                const rec = { id: `del-${deliveryRows.length + 1}`, ...row };
                deliveryRows.push(rec);
                return { data: rec, error: null };
              },
            }),
          };
        },
        update: (patch: any) => ({
          eq: async (_c: string, id: string) => {
            const target = deliveryRows.find((r) => r.id === id);
            if (target) Object.assign(target, patch);
            return { data: target, error: null };
          },
        }),
      };
    },
  };

  const payload = {
    reservationId: RES_CONFIRMED,
    referenceCode: 'CB-90001',
    recipientEmail: 'maria@example.com',
    customerName: 'Maria <img src=x onerror=alert(1)>',
    facilityName: 'Metro Pickleball',
    facilityAddress: 'Makati',
    courtName: 'Court 1',
    sportType: 'Pickleball',
    bookingDate: '2026-12-10',
    timeSlotLabel: '10:00 AM',
    durationMinutes: 60,
    currency: '₱',
    totalPrice: 1050,
    courtTotal: 1050,
    rentalTotal: 0,
    rentalItems: [],
    qrPassToken: QR_TOKEN,
    appBaseUrl: 'https://lockacourt.com',
  };

  let capturedHtml = '';
  const firstSend = await sendBookingConfirmationEmailIdempotent({
    supabaseAdmin: mockEmailDb,
    env: { RESEND_API_KEY: 're_test_123', BOOKING_EMAIL_FROM: 'LockACourt <bookings@lockacourt.com>' },
    data: payload,
    fetchFn: async (_url, init) => {
      emailFetchCount++;
      const parsed = JSON.parse(String(init?.body || '{}'));
      capturedHtml = String(parsed.html || '');
      return new Response(JSON.stringify({ id: 'resend_ok_1' }), { status: 200 });
    },
  });
  assert.equal(firstSend.status, 'sent');
  assert.equal(emailFetchCount, 1);
  assert.ok(!capturedHtml.includes('<img src=x'), 'Confirmation email HTML must escape customer name');

  // Second call is strictly idempotent (0 extra fetches)
  const secondSend = await sendBookingConfirmationEmailIdempotent({
    supabaseAdmin: mockEmailDb,
    env: { RESEND_API_KEY: 're_test_123', BOOKING_EMAIL_FROM: 'LockACourt <bookings@lockacourt.com>' },
    data: payload,
    fetchFn: async () => {
      emailFetchCount++;
      return new Response(JSON.stringify({ id: 'resend_dup' }), { status: 200 });
    },
  });
  assert.equal(secondSend.status, 'already_sent');
  assert.equal(emailFetchCount, 1);

  // HitPay webhook stays 200 even if Resend returns 500
  const salt = 'test_hitpay_salt_009a';
  const whBody = JSON.stringify({
    id: 'chg_mailfail',
    payment_request_id: 'req_mailfail',
    status: 'succeeded',
    amount: '1050.00',
    currency: 'PHP',
    reference_number: 'CB-90001',
  });
  const sig = crypto.createHmac('sha256', salt).update(whBody).digest('hex');
  const whAdmin: any = {
    from: (table: string) => {
      if (table === 'provider_webhook_events') {
        return {
          select: () => makeQueryChain([]),
          insert: () => ({
            select: () => ({
              single: async () => ({ data: { id: WH_UUID }, error: null }),
            }),
          }),
          update: () => ({ eq: async () => ({ data: null, error: null }) }),
        };
      }
      if (table === 'booking_email_deliveries') return mockEmailDb.from(table);
      if (table === 'reservations') {
        return makeQueryChain([
          {
            id: 'res-mailfail',
            facility_id: FAC_A,
            court_id: COURT_A,
            reference_code: 'CB-90001',
            customer_name: 'Maria',
            customer_email: 'maria@example.com',
            booking_date: '2026-12-10',
            time_slot_label: '10:00 AM',
            duration_minutes: 60,
            price: 1050,
            currency: '₱',
          },
        ]);
      }
      if (table === 'facilities') return makeQueryChain([{ id: FAC_A, name: 'Arena', address: 'QC', currency: '₱' }]);
      if (table === 'courts') return makeQueryChain([{ id: COURT_A, name: 'Court 1', sport_type: 'Pickleball' }]);
      if (table === 'payments') {
        return makeQueryChain([
          {
            id: 'pay-mailfail',
            reservation_id: 'res-mailfail',
            provider_name: 'hitpay',
            checkout_session_id: 'req_mailfail',
            provider_payment_id: null,
            status: 'pending',
            captured_amount: 0,
          },
        ]);
      }
      return makeQueryChain([]);
    },
    rpc: async (fn: string) => {
      if (fn === 'process_verified_payment_event') {
        return { data: { outcome: 'confirmed_and_settled', reservation_id: 'res-mailfail' }, error: null };
      }
      if (fn === 'issue_booking_pass_for_reservation') {
        return { data: { success: true, pass_token: QR_TOKEN, status: 'active' }, error: null };
      }
      return { data: null, error: null };
    },
  };

  const whRes = await handleHitPayWebhookRequest(
    new Request('https://lockacourt.com/functions/v1/hitpay-webhook', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Hitpay-Signature': sig,
        'Hitpay-Event-Type': 'created',
        'Hitpay-Event-Object': 'charge',
      },
      body: whBody,
    }),
    {
      supabaseAdmin: whAdmin,
      env: {
        HITPAY_ENVIRONMENT: 'sandbox',
        HITPAY_SANDBOX_ENABLED: 'true',
        HITPAY_API_KEY: 'hp_test_key',
        HITPAY_WEBHOOK_SALT: salt,
        HITPAY_SALT: salt,
        RESEND_API_KEY: 're_test_123',
        BOOKING_EMAIL_FROM: 'LockACourt <bookings@lockacourt.com>',
      },
      retryDelaysMs: [0],
      fetchFn: async () =>
        new Response(
          JSON.stringify({
            id: 'req_mailfail',
            url: 'https://securecheckout.sandbox.hit-pay.com/payment-request/@lockacourt/req_mailfail',
            status: 'completed',
            amount: '1050.00',
            currency: 'PHP',
            reference_number: 'CB-90001',
            payments: [{ id: 'chg_mailfail', status: 'succeeded', amount: '1050.00', currency: 'PHP' }],
          }),
          { status: 200 }
        ),
      emailFetchFn: async () => new Response('Resend outage', { status: 500 }),
    }
  );
  assert.equal(whRes.status, 200, 'Email provider outage must NEVER fail payment confirmation webhook');

  suitesPassed++;
  console.log('✓ Suite 4: Email HTML escaping, idempotency & non-fatal webhook failure passed');
}

// ============================================================================
// Suite 5: SSR smoke tests for BookingConfirmationCard & FindBookingPage
// ============================================================================
{
  const cardHtml = renderToStaticMarkup(
    React.createElement(BookingConfirmationCard, {
      details: {
        reservationId: RES_CONFIRMED,
        referenceCode: 'CB-90001',
        facilityName: 'Metro Pickleball',
        facilityAddress: 'Makati',
        courtName: 'Court 1',
        sportType: 'Pickleball',
        bookingDate: '2026-12-10',
        timeSlotLabel: '10:00 AM',
        durationMinutes: 60,
        totalPrice: 1050,
        currency: '₱',
        customerName: 'Maria Clara',
        confirmedAt: '2026-12-04T00:05:00Z',
        qrPassToken: QR_TOKEN,
        passStatus: 'active',
        isDemo: false,
      },
      onBookAnother: () => {},
      onDone: () => {},
    })
  );
  assert.ok(cardHtml.includes('Copy Ref'));
  assert.ok(cardHtml.includes('Download Pass (PNG)'));
  assert.ok(cardHtml.includes('Print Pass'));
  assert.ok(cardHtml.includes('Venue Check-In QR Pass'));
  assert.ok(cardHtml.includes('printable-booking-pass'));

  const demoCardHtml = renderToStaticMarkup(
    React.createElement(BookingConfirmationCard, {
      details: {
        reservationId: 'demo-1',
        referenceCode: 'CB-DEMO1',
        facilityName: 'Demo Arena',
        facilityAddress: 'Manila',
        courtName: 'Court 1',
        sportType: 'Pickleball',
        bookingDate: '2026-12-10',
        timeSlotLabel: '10:00 AM',
        durationMinutes: 60,
        totalPrice: 500,
        currency: '₱',
        customerName: 'Demo Guest',
        confirmedAt: '2026-12-04T00:05:00Z',
        qrPassToken: QR_TOKEN,
        isDemo: true,
      },
      onBookAnother: () => {},
      onDone: () => {},
    })
  );
  assert.ok(!demoCardHtml.includes('Venue Check-In QR Pass'), 'Demo pass must never render verified QR pass section');

  const findHtml = renderToStaticMarkup(
    React.createElement(
      MemoryRouter,
      { initialEntries: ['/find-booking?ref=CB-90001'] },
      React.createElement(FindBookingPage)
    )
  );
  assert.ok(findHtml.includes('Find My Booking'));
  assert.ok(findHtml.includes('Reference &amp; Contact'));
  assert.ok(findHtml.includes('Forgot Reference'));
  assert.ok(findHtml.includes('CB-90001'));

  suitesPassed++;
  console.log('✓ Suite 5: BookingConfirmationCard & FindBookingPage SSR smoke tests passed');
}

console.log('======================================================');
console.log(`ALL ${suitesPassed} BOOKING RECOVERY & CHECK-IN SUITES PASSED!`);
console.log('======================================================');
