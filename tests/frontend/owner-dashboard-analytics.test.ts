import assert from 'node:assert/strict';
import {
  buildDashboardNotifications,
  buildReservationsCsv,
  computeBookingStatusBreakdown,
  computeCourtPerformanceAndOccupancy,
  computeFinancialBreakdown,
  resolveDateRangeBounds,
  sanitizeCsvCell,
} from '../../src/lib/dashboardAnalytics';
import {
  DEFAULT_FACILITY_SETTINGS,
  FacilityFinancialSnapshot,
  Reservation,
} from '../../src/types/booking';

console.log('Running Stage 4.2.5 Owner Dashboard Analytics & Financial Separation Unit Tests...');

let passed = 0;

const sampleReservations: Reservation[] = [
  {
    id: 'res-1',
    referenceCode: 'LC-1001',
    courtId: 'court-1',
    courtName: 'Court 1',
    date: '2026-11-28',
    timeSlotId: '09:00-11:00',
    timeSlotLabel: '09:00 AM – 11:00 AM',
    durationMinutes: 120,
    customerName: 'Sofia Chen',
    customerPhone: '+639171234567',
    price: 700,
    status: 'confirmed',
    createdAt: '2026-11-28T01:00:00Z',
  },
  {
    id: 'res-2',
    referenceCode: 'LC-1002',
    courtId: 'court-2',
    courtName: 'Court 2',
    date: '2026-11-28',
    timeSlotId: '18:00-19:00',
    timeSlotLabel: '06:00 PM – 07:00 PM',
    durationMinutes: 60,
    customerName: 'Marco Reyes',
    price: 350,
    status: 'pending',
    holdExpiresAt: '2026-11-28T09:00:00Z',
    createdAt: '2026-11-28T02:00:00Z',
  },
  {
    id: 'res-3',
    referenceCode: 'LC-1003',
    courtId: 'court-3',
    courtName: 'Court 3',
    date: '2026-11-28',
    timeSlotId: '14:00-15:00',
    timeSlotLabel: '02:00 PM – 03:00 PM',
    durationMinutes: 60,
    customerName: 'Bea Santos',
    price: 350,
    status: 'cancelled',
    createdAt: '2026-11-28T00:30:00Z',
  },
];

// Test 1: Unpaid confirmed bookings MUST NOT inflate verified paid revenue or 5% commission
{
  const unpaidSnapshot: FacilityFinancialSnapshot = {
    isAuthorized: true,
    role: 'owner',
    source: 'supabase_ledger',
    balances: {
      organization_id: 'org-1',
      currency: 'PHP',
      total_gross_settled: 0,
      total_commission_paid: 0,
      total_withdrawn: 0,
      pending_payout_amount: 0,
      unsettled_clearing_amount: 0,
      restricted_reserve_amount: 0,
      available_withdrawable_balance: 0,
      negative_recovery_balance: 0,
    },
    reconciliation: {
      organization_id: 'org-1',
      currency: 'PHP',
      owner_gross_revenue_entitlement: 0,
      decomposition_drift: 0,
      is_reconciled: true,
    },
    payments: [],
    transactions: [],
    error: null,
    fetchedAt: '2026-11-28T04:00:00Z',
  };

  const metrics = computeFinancialBreakdown(sampleReservations, unpaidSnapshot, 'owner');
  assert.equal(metrics.isFinancialAuthorized, true);
  assert.equal(metrics.scheduledBookingValue, 1050, 'Scheduled = confirmed (700) + pending (350)');
  assert.equal(metrics.confirmedBookingValue, 700, 'Confirmed = 700 face value');
  assert.equal(metrics.pendingHoldValue, 350, 'Pending hold = 350');
  assert.equal(metrics.verifiedPaidRevenue, 0, 'Unpaid confirmed booking MUST yield 0 verified paid revenue');
  assert.equal(metrics.actualPlatformCommission, 0, 'Unpaid confirmed booking MUST yield 0 platform commission');
  assert.equal(metrics.ownerEntitlement, 0, 'Unpaid confirmed booking MUST yield 0 owner entitlement');
  assert.equal(metrics.availablePayoutBalance, 0);
  passed++;
}

// Test 2: Verified captured payments + partial refund adjustments yield exact 5% commission and net entitlement
{
  const paidSnapshot: FacilityFinancialSnapshot = {
    isAuthorized: true,
    role: 'owner',
    source: 'supabase_ledger',
    balances: {
      organization_id: 'org-1',
      currency: 'PHP',
      total_gross_settled: 500,
      total_commission_paid: 25,
      total_withdrawn: 0,
      pending_payout_amount: 0,
      unsettled_clearing_amount: 475,
      restricted_reserve_amount: 0,
      available_withdrawable_balance: 0,
      negative_recovery_balance: 0,
    },
    reconciliation: {
      organization_id: 'org-1',
      currency: 'PHP',
      owner_gross_revenue_entitlement: 475,
      decomposition_drift: 0,
      is_reconciled: true,
    },
    payments: [
      {
        id: 'pay-1',
        organization_id: 'org-1',
        facility_id: 'fac-1',
        reservation_id: 'res-1',
        provider_name: 'hitpay',
        status: 'partially_refunded',
        currency: 'PHP',
        expected_amount: 700,
        captured_amount: 700,
        refunded_amount: 200,
        commission_rate: 0.05,
        commission_amount: 35,
        owner_gross_share: 665,
        provider_fee_amount: 0,
        fee_allocation_status: 'undecided',
        captured_at: '2026-11-28T01:05:00Z',
        created_at: '2026-11-28T01:00:00Z',
      },
    ],
    transactions: [],
    error: null,
    fetchedAt: '2026-11-28T04:00:00Z',
  };

  const metrics = computeFinancialBreakdown(sampleReservations, paidSnapshot, 'owner');
  assert.equal(metrics.verifiedPaidRevenue, 700);
  assert.equal(metrics.refundAdjustments, 200);
  assert.equal(metrics.actualPlatformCommission, 25, 'Net 500 * 5% = 25.00');
  assert.equal(metrics.ownerEntitlement, 475, '700 - 200 - 25 = 475.00');
  assert.equal(metrics.unsettledClearing, 475);
  assert.equal(metrics.availablePayoutBalance, 0);
  assert.equal(metrics.isReconciled, true);
  passed++;
}

// Test 3: Staff Financial Privacy guard masks all balances & removes financial CSV columns
{
  const staffMetrics = computeFinancialBreakdown(sampleReservations, null, 'staff');
  assert.equal(staffMetrics.isFinancialAuthorized, false);
  assert.equal(staffMetrics.scheduledBookingValue, 0);
  assert.equal(staffMetrics.confirmedBookingValue, 0);
  assert.equal(staffMetrics.verifiedPaidRevenue, 0);
  assert.equal(staffMetrics.actualPlatformCommission, 0);
  assert.equal(staffMetrics.ownerEntitlement, 0);

  const staffCsv = buildReservationsCsv(sampleReservations, [], false, '₱');
  assert.ok(!staffCsv.includes('Scheduled Rate'), 'Staff CSV must omit financial columns');
  assert.ok(!staffCsv.includes('Platform Commission'), 'Staff CSV must omit commission columns');

  const ownerCsv = buildReservationsCsv(sampleReservations, [], true, '₱');
  assert.ok(ownerCsv.includes('Verified Captured'), 'Owner CSV includes verified captured payment header');
  passed++;
}

// Test 4: Occupancy analytics, status breakdown, court performance, and CSV formula injection safety
{
  const bounds = resolveDateRangeBounds('custom', '2026-11-28', 'Asia/Manila');
  const perf = computeCourtPerformanceAndOccupancy(
    DEFAULT_FACILITY_SETTINGS,
    sampleReservations,
    bounds,
    [],
    true
  );
  // 3 courts * 14 hours/day (8..22) * 1 day = 42h capacity; res-1 is 2h booked -> 4.76%
  assert.equal(perf.totalCapacityHours, 42);
  assert.equal(perf.totalBookedHours, 2);
  assert.equal(perf.overallOccupancyPercent, 4.76);
  assert.equal(perf.courtMetrics[0].bookedHours, 2);
  assert.equal(perf.courtMetrics[0].verifiedPaidRevenue, 0);

  const statuses = computeBookingStatusBreakdown(sampleReservations);
  assert.equal(statuses.find((s) => s.status === 'confirmed')?.count, 1);
  assert.equal(statuses.find((s) => s.status === 'pending')?.count, 1);
  assert.equal(statuses.find((s) => s.status === 'cancelled')?.count, 1);

  assert.equal(sanitizeCsvCell('=CMD|"/C calc"!A0'), "'=CMD|\"/C calc\"!A0".includes('"') ? `"'=CMD|""/C calc""!A0"` : "'=CMD");
  assert.equal(sanitizeCsvCell('+1234'), "'+1234");
  assert.equal(sanitizeCsvCell('-500'), "'-500");
  assert.equal(sanitizeCsvCell('@SUM(A1)'), "'@SUM(A1)");

  const notifs = buildDashboardNotifications(
    sampleReservations,
    computeFinancialBreakdown(sampleReservations, null, 'owner'),
    'owner',
    'Apex Pickleball Arena'
  );
  assert.ok(notifs.some((n) => n.category === 'action_required'), 'Pending hold generates notification');
  assert.ok(notifs.some((n) => n.category === 'finance'), 'Merchant onboarding payout notice generated');
  passed++;
}

console.log(`ALL ${passed} STAGE 4.2.5 DASHBOARD ANALYTICS & FINANCIAL PRIVACY TESTS PASSED!`);
