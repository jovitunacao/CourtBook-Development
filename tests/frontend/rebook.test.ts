// ==============================================================================
// LockACourt — Rebook Frontend Unit & SSR Smoke Tests
// ==============================================================================

import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { isRebookEnabled } from '../../src/lib/featureFlags';
import {
  REBOOK_EXTERNAL_PAYMENT_NOTICE,
  buildRebookTransferLink,
  computeMaxResalePrice,
  formatRebookCurrency,
  formatRebookStatusLabel,
  isBookingEligibleForRebookClient,
  isValidTransferTokenFormat,
} from '../../src/lib/rebookService';
import type { PlayerBookingSummary } from '../../src/types/ecosystem';
import { RebookActionModal } from '../../src/components/rebook/RebookActionModal';

function makeBooking(overrides: Partial<PlayerBookingSummary> = {}): PlayerBookingSummary {
  return {
    reservation_id: 'res-1',
    reference_code: 'LAC-TEST-001',
    facility_id: 'fac-1',
    facility_name: 'Alpha Court Club',
    facility_address: 'Makati City',
    court_id: 'court-1',
    court_name: 'Court 1',
    sport_type: 'Pickleball',
    booking_date: '2027-01-10',
    start_time: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
    end_time: new Date(Date.now() + 25 * 60 * 60 * 1000).toISOString(),
    time_slot_label: '10:00 AM - 11:00 AM',
    duration_minutes: 60,
    price: 1000,
    currency: '₱',
    status: 'confirmed',
    checked_in_at: null,
    qr_pass_token: 'LCQ1_abcdefghijklmnopqrstuvwxyz0123456789ABCDEF',
    pass_status: 'active',
    ...overrides,
  };
}

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed++;
  console.log(`  PASS ${passed}: ${name}`);
}

console.log('Running LockACourt Rebook Frontend Tests...');

test('VITE_REBOOK_ENABLED defaults to false and toggles cleanly', () => {
  assert.equal(isRebookEnabled({}), false);
  assert.equal(isRebookEnabled({ VITE_REBOOK_ENABLED: 'false' }), false);
  assert.equal(isRebookEnabled({ VITE_REBOOK_ENABLED: 'true' }), true);
});

test('computeMaxResalePrice caps correctly at face value and markup percentages', () => {
  assert.equal(computeMaxResalePrice(1000, 0), 1000);
  assert.equal(computeMaxResalePrice(1000, 10), 1100);
  assert.equal(computeMaxResalePrice(1050, 5), 1102.5);
  assert.equal(computeMaxResalePrice(1000, 500), 2000); // clamped to 100%
  assert.equal(computeMaxResalePrice(-50, 10), 0);
});

test('isValidTransferTokenFormat enforces LCRB1_ CSPRNG format', () => {
  assert.equal(
    isValidTransferTokenFormat('LCRB1_abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG'),
    true
  );
  assert.equal(isValidTransferTokenFormat('LCQ1_abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG'), false);
  assert.equal(isValidTransferTokenFormat('LCRB1_short'), false);
  assert.equal(isValidTransferTokenFormat(''), false);
  assert.equal(isValidTransferTokenFormat(null), false);
});

test('buildRebookTransferLink URL-encodes token safely', () => {
  const link = buildRebookTransferLink('LCRB1_abc123', 'https://lockacourt.com/');
  assert.equal(link, 'https://lockacourt.com/rebook?token=LCRB1_abc123');
});

test('isBookingEligibleForRebookClient enforces cutoff, status, check-in, and pass rules', () => {
  assert.equal(isBookingEligibleForRebookClient(makeBooking()).eligible, true);
  assert.equal(isBookingEligibleForRebookClient(makeBooking({ status: 'cancelled' })).eligible, false);
  assert.equal(
    isBookingEligibleForRebookClient(makeBooking({ checked_in_at: new Date().toISOString() })).eligible,
    false
  );
  assert.equal(isBookingEligibleForRebookClient(makeBooking({ pass_status: 'revoked' })).eligible, false);
  assert.equal(
    isBookingEligibleForRebookClient(
      makeBooking({ start_time: new Date(Date.now() + 30 * 60_000).toISOString() })
    ).eligible,
    false
  );
});

test('format helpers produce clear labels and currency strings', () => {
  assert.equal(formatRebookCurrency(1000, '₱'), '₱1,000');
  assert.equal(formatRebookCurrency(1050.5, '₱'), '₱1,050.50');
  assert.equal(formatRebookStatusLabel('completed'), 'Transferred & QR Rotated');
  assert.equal(formatRebookStatusLabel('payment_marked_sent'), 'Payment Marked Sent');
  assert.match(REBOOK_EXTERNAL_PAYMENT_NOTICE, /does not hold, escrow, or process resale funds/i);
  assert.doesNotMatch(REBOOK_EXTERNAL_PAYMENT_NOTICE, /HitPay/i);
});

test('RebookActionModal SSR renders external payment disclosure and venue details', () => {
  const html = renderToStaticMarkup(
    React.createElement(
      MemoryRouter,
      null,
      React.createElement(RebookActionModal, {
        booking: makeBooking(),
        bookingState: null,
        initialMode: 'resale',
        onClose: () => {},
        onCompleted: () => {},
      })
    )
  );
  assert.match(html, /List Booking for Resale/);
  assert.match(html, /Alpha Court Club/);
  assert.match(html, /does not hold, escrow, or process resale funds/i);
  assert.match(html, /Private Payment Instructions/);
  assert.doesNotMatch(html, /HitPay/i);
});

console.log(`\nRebook frontend tests PASSED (${passed}/${passed} checks).`);
