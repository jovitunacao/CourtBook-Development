import {
  Court,
  FacilityFinancialSnapshot,
  FacilityPaymentRecord,
  FacilitySettings,
  Reservation,
  formatHour12,
} from '../types/booking';
import { addDaysToDateString, getTodayStringInTimezone } from './supabaseClient';

export type DashboardDatePreset = 'today' | 'last7' | 'month' | 'all' | 'custom';

export interface DateRangeBounds {
  preset: DashboardDatePreset;
  startDate: string | null; // YYYY-MM-DD inclusive
  endDate: string | null;   // YYYY-MM-DD inclusive
  dayCount: number;
  label: string;
}

export interface ReservationTimeSpan {
  startHour: number;
  durationHours: number;
}

export interface FinancialBreakdownMetrics {
  isFinancialAuthorized: boolean;
  scheduledBookingValue: number;
  confirmedBookingValue: number;
  pendingHoldValue: number;
  verifiedPaidRevenue: number;
  actualPlatformCommission: number;
  refundAdjustments: number;
  ownerEntitlement: number;
  unsettledClearing: number;
  pendingSettlement: number;
  availablePayoutBalance: number;
  completedPayouts: number;
  restrictedReserve: number;
  negativeRecovery: number;
  capturedPaymentsCount: number;
  pendingPaymentsCount: number;
  refundedPaymentsCount: number;
  orgLedgerGrossSettled: number | null;
  orgLedgerCommissionPaid: number | null;
  orgLedgerEntitlement: number | null;
  isReconciled: boolean | null;
}

export interface StatusBreakdownItem {
  status: Reservation['status'];
  label: string;
  count: number;
  value: number;
}

export interface CourtPerformanceMetric {
  courtId: string;
  courtName: string;
  sportType: string;
  hourlyRate: number;
  isEnabled: boolean;
  totalBookings: number;
  activeBookings: number;
  pendingBookings: number;
  cancelledOrReleased: number;
  bookedHours: number;
  occupancyPercent: number;
  confirmedBookingValue: number;
  verifiedPaidRevenue: number | null;
}

export interface HourlyDemandMetric {
  hour: number;
  label: string;
  shortLabel: string;
  bookedCount: number;
  capacityCount: number;
  utilizationPercent: number;
}

export interface CourtOccupancyAnalytics {
  overallOccupancyPercent: number;
  totalBookedHours: number;
  totalCapacityHours: number;
  courtMetrics: CourtPerformanceMetric[];
  hourlyDemand: HourlyDemandMetric[];
}

export interface DashboardNotificationItem {
  id: string;
  source?: 'db' | 'local';
  category:
    | 'action_required'
    | 'booking'
    | 'cancellation'
    | 'finance'
    | 'system'
    | 'club_membership_request'
    | 'club_membership_joined';
  severity: 'high' | 'medium' | 'info';
  title: string;
  message: string;
  timestamp: string;
  reservationId?: string;
  actionLabel?: string | null;
  targetPath?: string | null;
  targetTab?: 'overview' | 'calendar' | 'analytics' | 'reservations' | 'financials';
  isRead?: boolean;
}

function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

export function resolveDateRangeBounds(
  preset: DashboardDatePreset,
  customDate: string,
  timeZone: string = 'Asia/Manila',
  customEndDate?: string
): DateRangeBounds {
  const today = getTodayStringInTimezone(timeZone);

  if (preset === 'today') {
    return {
      preset,
      startDate: today,
      endDate: today,
      dayCount: 1,
      label: `Today (${today})`,
    };
  }

  if (preset === 'last7') {
    const start = addDaysToDateString(today, -6);
    return {
      preset,
      startDate: start,
      endDate: today,
      dayCount: 7,
      label: 'Last 7 Days',
    };
  }

  if (preset === 'month') {
    const monthStart = `${today.slice(0, 7)}-01`;
    const [y, m] = today.split('-').map((n) => parseInt(n, 10));
    const daysInMonth = y && m ? new Date(Date.UTC(y, m, 0)).getUTCDate() : 30;
    const monthEnd = `${today.slice(0, 7)}-${String(daysInMonth).padStart(2, '0')}`;
    return {
      preset,
      startDate: monthStart,
      endDate: monthEnd,
      dayCount: daysInMonth,
      label: 'This Month',
    };
  }

  if (preset === 'custom') {
    const start = customDate || today;
    const end = customEndDate && customEndDate >= start ? customEndDate : start;
    const startMs = Date.parse(`${start}T00:00:00Z`);
    const endMs = Date.parse(`${end}T00:00:00Z`);
    const dayCount =
      !isNaN(startMs) && !isNaN(endMs)
        ? Math.max(1, Math.round((endMs - startMs) / 86400000) + 1)
        : 1;
    return {
      preset,
      startDate: start,
      endDate: end,
      dayCount,
      label: start === end ? start : `${start} – ${end}`,
    };
  }

  return {
    preset: 'all',
    startDate: null,
    endDate: null,
    dayCount: 7,
    label: 'All Dates',
  };
}

export function isDateWithinBounds(dateStr: string, bounds: DateRangeBounds): boolean {
  if (!bounds.startDate || !bounds.endDate) return true;
  return dateStr >= bounds.startDate && dateStr <= bounds.endDate;
}

export function parseReservationTimeSpan(
  reservation: Reservation,
  timeZone: string = 'Asia/Manila'
): ReservationTimeSpan {
  const durationHours =
    reservation.durationMinutes && reservation.durationMinutes > 0
      ? Math.max(0.5, reservation.durationMinutes / 60)
      : 1;

  // 1. Prefer exact ISO timestamp in facility timezone
  if (reservation.startTime) {
    const dt = new Date(reservation.startTime);
    if (!isNaN(dt.getTime())) {
      try {
        const parts = new Intl.DateTimeFormat('en-US', {
          timeZone: timeZone || 'Asia/Manila',
          hour: 'numeric',
          hour12: false,
        }).formatToParts(dt);
        const hStr = parts.find((p) => p.type === 'hour')?.value;
        const h = hStr ? parseInt(hStr, 10) : NaN;
        if (!isNaN(h)) {
          const normalizedHour = h === 24 ? 0 : h;
          if (reservation.endTime) {
            const endDt = new Date(reservation.endTime);
            if (!isNaN(endDt.getTime()) && endDt.getTime() > dt.getTime()) {
              const computedHours = (endDt.getTime() - dt.getTime()) / 3600000;
              return { startHour: normalizedHour, durationHours: round2(computedHours) };
            }
          }
          return { startHour: normalizedHour, durationHours };
        }
      } catch {
        // Fallback to label parsing below
      }
    }
  }

  // 2. Fallback: "HH:00-HH:00" timeSlotId
  const slotIdMatch = reservation.timeSlotId.match(/^(\d{1,2}):\d{2}\s*-\s*(\d{1,2}):\d{2}$/);
  if (slotIdMatch) {
    const sH = parseInt(slotIdMatch[1], 10);
    const eH = parseInt(slotIdMatch[2], 10);
    return {
      startHour: sH,
      durationHours: eH > sH ? eH - sH : durationHours,
    };
  }

  // 3. Fallback: "09:00 AM – 10:00 AM" label
  const amPmMatch = reservation.timeSlotLabel.match(/(\d{1,2}):(\d{2})\s*(AM|PM)/i);
  if (amPmMatch) {
    let h = parseInt(amPmMatch[1], 10);
    const period = amPmMatch[3].toUpperCase();
    if (period === 'PM' && h < 12) h += 12;
    if (period === 'AM' && h === 12) h = 0;
    return { startHour: h, durationHours };
  }

  return { startHour: 9, durationHours };
}

export function computeFinancialBreakdown(
  filteredReservations: Reservation[],
  snapshot: FacilityFinancialSnapshot | null,
  role: 'owner' | 'admin' | 'staff',
  bounds?: DateRangeBounds
): FinancialBreakdownMetrics {
  const isAuthorized = role === 'owner' || role === 'admin';

  // Booking schedule values (always derived transparently from reservation prices, never presented as paid revenue)
  const scheduledBookingValue = round2(
    filteredReservations
      .filter((r) => r.status === 'confirmed' || r.status === 'pending' || r.status === 'completed')
      .reduce((sum, r) => sum + (Number(r.price) || 0), 0)
  );

  const confirmedBookingValue = round2(
    filteredReservations
      .filter((r) => r.status === 'confirmed' || r.status === 'completed')
      .reduce((sum, r) => sum + (Number(r.price) || 0), 0)
  );

  const pendingHoldValue = round2(
    filteredReservations
      .filter((r) => r.status === 'pending')
      .reduce((sum, r) => sum + (Number(r.price) || 0), 0)
  );

  if (!isAuthorized || snapshot?.isAuthorized === false) {
    return {
      isFinancialAuthorized: false,
      scheduledBookingValue: 0,
      confirmedBookingValue: 0,
      pendingHoldValue: 0,
      verifiedPaidRevenue: 0,
      actualPlatformCommission: 0,
      refundAdjustments: 0,
      ownerEntitlement: 0,
      unsettledClearing: 0,
      pendingSettlement: 0,
      availablePayoutBalance: 0,
      completedPayouts: 0,
      restrictedReserve: 0,
      negativeRecovery: 0,
      capturedPaymentsCount: 0,
      pendingPaymentsCount: 0,
      refundedPaymentsCount: 0,
      orgLedgerGrossSettled: null,
      orgLedgerCommissionPaid: null,
      orgLedgerEntitlement: null,
      isReconciled: null,
    };
  }

  // Build reservation date lookup to align facility payments with selected date filter
  const reservationDateById = new Map<string, string>();
  for (const r of filteredReservations) {
    reservationDateById.set(r.id, r.date);
  }

  const rawPayments: FacilityPaymentRecord[] = snapshot?.payments || [];
  const scopedPayments = rawPayments.filter((p) => {
    if (!bounds || (!bounds.startDate && !bounds.endDate)) return true;
    const resDate = reservationDateById.get(p.reservation_id);
    if (resDate) return isDateWithinBounds(resDate, bounds);
    // Fallback to captured_at/created_at YYYY-MM-DD in Asia/Manila
    const ts = p.captured_at || p.created_at;
    if (!ts) return true;
    const ymd = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Manila',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date(ts));
    return isDateWithinBounds(ymd, bounds);
  });

  let verifiedPaidRevenue = 0;
  let actualPlatformCommission = 0;
  let refundAdjustments = 0;
  let capturedPaymentsCount = 0;
  let pendingPaymentsCount = 0;
  let refundedPaymentsCount = 0;

  for (const p of scopedPayments) {
    if (p.status === 'pending' || p.status === 'requires_action' || p.status === 'processing') {
      pendingPaymentsCount += 1;
      continue;
    }

    const isSettledPayment =
      p.status === 'captured' ||
      p.status === 'partially_refunded' ||
      p.status === 'refunded';

    if (!isSettledPayment) continue;

    const captured = Number(p.captured_amount) || 0;
    const refunded = Number(p.refunded_amount) || 0;

    if (captured > 0) {
      capturedPaymentsCount += 1;
      verifiedPaidRevenue += captured;
    }
    if (refunded > 0) {
      refundedPaymentsCount += 1;
      refundAdjustments += refunded;
    }

    // Actual commission strictly from verified captured funds net of refunds (never from unpaid bookings)
    const netCaptured = Math.max(0, captured - refunded);
    if (refunded === 0 && captured > 0) {
      actualPlatformCommission += Number(p.commission_amount) || round2(captured * (Number(p.commission_rate) || 0.05));
    } else if (netCaptured > 0) {
      actualPlatformCommission += round2(netCaptured * (Number(p.commission_rate) || 0.05));
    }
  }

  verifiedPaidRevenue = round2(verifiedPaidRevenue);
  actualPlatformCommission = round2(actualPlatformCommission);
  refundAdjustments = round2(refundAdjustments);

  const ownerEntitlement = round2(
    Math.max(0, verifiedPaidRevenue - refundAdjustments - actualPlatformCommission)
  );

  const bal = snapshot?.balances || null;
  const orgLedgerGrossSettled = bal ? round2(bal.total_gross_settled) : null;
  const orgLedgerCommissionPaid = bal ? round2(bal.total_commission_paid) : null;
  const orgLedgerEntitlement = bal
    ? round2(Math.max(0, bal.total_gross_settled - bal.total_commission_paid))
    : null;

  return {
    isFinancialAuthorized: true,
    scheduledBookingValue,
    confirmedBookingValue,
    pendingHoldValue,
    verifiedPaidRevenue,
    actualPlatformCommission,
    refundAdjustments,
    ownerEntitlement,
    unsettledClearing: bal ? round2(bal.unsettled_clearing_amount) : 0,
    pendingSettlement: bal ? round2(bal.pending_payout_amount) : 0,
    availablePayoutBalance: bal ? round2(bal.available_withdrawable_balance) : 0,
    completedPayouts: bal ? round2(bal.total_withdrawn) : 0,
    restrictedReserve: bal ? round2(bal.restricted_reserve_amount) : 0,
    negativeRecovery: bal ? round2(bal.negative_recovery_balance || 0) : 0,
    capturedPaymentsCount,
    pendingPaymentsCount,
    refundedPaymentsCount,
    orgLedgerGrossSettled,
    orgLedgerCommissionPaid,
    orgLedgerEntitlement,
    isReconciled: snapshot?.reconciliation?.is_reconciled ?? null,
  };
}

export function computeBookingStatusBreakdown(reservations: Reservation[]): StatusBreakdownItem[] {
  const orderedStatuses: Array<{ status: Reservation['status']; label: string }> = [
    { status: 'confirmed', label: 'Confirmed' },
    { status: 'pending', label: 'Pending Approval' },
    { status: 'completed', label: 'Completed' },
    { status: 'cancelled', label: 'Cancelled' },
    { status: 'declined', label: 'Declined' },
    { status: 'expired', label: 'Expired Hold' },
    { status: 'no_show', label: 'No-Show' },
  ];

  return orderedStatuses.map((s) => {
    const matches = reservations.filter((r) => r.status === s.status);
    return {
      status: s.status,
      label: s.label,
      count: matches.length,
      value: round2(matches.reduce((sum, r) => sum + (Number(r.price) || 0), 0)),
    };
  });
}

export function computeCourtPerformanceAndOccupancy(
  settings: FacilitySettings,
  filteredReservations: Reservation[],
  bounds: DateRangeBounds,
  payments: FacilityPaymentRecord[],
  isFinancialAuthorized: boolean
): {
  overallOccupancyPercent: number;
  totalBookedHours: number;
  totalCapacityHours: number;
  courtMetrics: CourtPerformanceMetric[];
  hourlyDemand: HourlyDemandMetric[];
} {
  const timeZone = settings.timezone || 'Asia/Manila';
  const openHour = Math.max(0, Math.min(23, settings.openHour || 8));
  const closeHour = Math.max(openHour + 1, Math.min(24, settings.closeHour || 22));
  const dailyOperatingHours = closeHour - openHour;

  // Determine effective day count for capacity denominator
  let effectiveDays = bounds.dayCount;
  if (bounds.preset === 'all') {
    const distinctDates = new Set(filteredReservations.map((r) => r.date));
    effectiveDays = Math.max(7, distinctDates.size);
  }

  const enabledCourts: Court[] = settings.courts.filter((c) => c.isEnabled);
  const activeCourtCapacityCount = Math.max(1, enabledCourts.length || settings.courts.length);
  const totalCapacityHours = dailyOperatingHours * activeCourtCapacityCount * effectiveDays;

  // Map verified captured net payment amounts per reservation ID
  const verifiedByReservationId = new Map<string, number>();
  if (isFinancialAuthorized) {
    for (const p of payments) {
      if (
        p.status === 'captured' ||
        p.status === 'partially_refunded' ||
        p.status === 'refunded'
      ) {
        const net = Math.max(0, (Number(p.captured_amount) || 0) - (Number(p.refunded_amount) || 0));
        verifiedByReservationId.set(
          p.reservation_id,
          round2((verifiedByReservationId.get(p.reservation_id) || 0) + net)
        );
      }
    }
  }

  let totalBookedHours = 0;
  const hourCounts = new Map<number, number>();
  for (let h = openHour; h < closeHour; h++) {
    hourCounts.set(h, 0);
  }

  const courtMetrics: CourtPerformanceMetric[] = settings.courts.map((court) => {
    const courtRes = filteredReservations.filter((r) => r.courtId === court.id);
    const active = courtRes.filter(
      (r) => r.status === 'confirmed' || r.status === 'completed'
    );
    const pending = courtRes.filter((r) => r.status === 'pending');
    const released = courtRes.filter(
      (r) => r.status === 'cancelled' || r.status === 'declined' || r.status === 'expired'
    );

    let courtHours = 0;
    for (const r of active) {
      const span = parseReservationTimeSpan(r, timeZone);
      courtHours += span.durationHours;
      const wholeHours = Math.max(1, Math.round(span.durationHours));
      for (let offset = 0; offset < wholeHours; offset++) {
        const h = span.startHour + offset;
        if (hourCounts.has(h)) {
          hourCounts.set(h, (hourCounts.get(h) || 0) + 1);
        }
      }
    }
    totalBookedHours += courtHours;

    const courtCapacityHours = Math.max(1, dailyOperatingHours * effectiveDays);
    const courtOccupancy = Math.min(100, round2((courtHours / courtCapacityHours) * 100));
    const confirmedValue = round2(
      active.reduce((sum, r) => sum + (Number(r.price) || 0), 0)
    );

    let verifiedPaid: number | null = isFinancialAuthorized ? 0 : null;
    if (isFinancialAuthorized) {
      let sumPaid = 0;
      for (const r of courtRes) {
        sumPaid += verifiedByReservationId.get(r.id) || 0;
      }
      verifiedPaid = round2(sumPaid);
    }

    return {
      courtId: court.id,
      courtName: court.name,
      sportType: court.sportType,
      hourlyRate: court.hourlyRate,
      isEnabled: court.isEnabled,
      totalBookings: courtRes.length,
      activeBookings: active.length,
      pendingBookings: pending.length,
      cancelledOrReleased: released.length,
      bookedHours: round2(courtHours),
      occupancyPercent: courtOccupancy,
      confirmedBookingValue: confirmedValue,
      verifiedPaidRevenue: verifiedPaid,
    };
  });

  const overallOccupancyPercent =
    totalCapacityHours > 0
      ? Math.min(100, round2((totalBookedHours / totalCapacityHours) * 100))
      : 0;

  const hourlyCapacity = Math.max(1, activeCourtCapacityCount * effectiveDays);
  const hourlyDemand: HourlyDemandMetric[] = [];
  for (let h = openHour; h < closeHour; h++) {
    const bookedCount = hourCounts.get(h) || 0;
    const hour12 = h % 12 === 0 ? 12 : h % 12;
    const suffix = h >= 12 ? 'p' : 'a';
    hourlyDemand.push({
      hour: h,
      label: formatHour12(h),
      shortLabel: `${hour12}${suffix}`,
      bookedCount,
      capacityCount: hourlyCapacity,
      utilizationPercent: Math.min(100, round2((bookedCount / hourlyCapacity) * 100)),
    });
  }

  return {
    overallOccupancyPercent,
    totalBookedHours: round2(totalBookedHours),
    totalCapacityHours,
    courtMetrics,
    hourlyDemand,
  };
}

export function buildDashboardNotifications(
  reservations: Reservation[],
  financialMetrics: FinancialBreakdownMetrics,
  role: 'owner' | 'admin' | 'staff',
  facilityName: string
): DashboardNotificationItem[] {
  const items: DashboardNotificationItem[] = [];
  const nowMs = Date.now();

  const pending = reservations
    .filter((r) => r.status === 'pending')
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

  for (const r of pending.slice(0, 6)) {
    const holdMs = r.holdExpiresAt ? new Date(r.holdExpiresAt).getTime() : null;
    const minsLeft = holdMs !== null ? Math.round((holdMs - nowMs) / 60000) : null;
    const urgent = minsLeft !== null && minsLeft <= 15;
    items.push({
      id: `notif-pending-${r.id}`,
      category: 'action_required',
      severity: urgent ? 'high' : 'medium',
      title:
        minsLeft !== null && minsLeft <= 0
          ? `Hold expired / review needed: ${r.referenceCode}`
          : `Approval needed: ${r.customerName} (${r.referenceCode})`,
      message: `${r.courtName} · ${r.date} · ${r.timeSlotLabel}${
        minsLeft !== null && minsLeft > 0 ? ` (${minsLeft}m hold remaining)` : ''
      }`,
      timestamp: r.createdAt,
      reservationId: r.id,
      targetTab: 'reservations',
    });
  }

  const recentConfirmed = reservations
    .filter((r) => r.status === 'confirmed')
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
    .slice(0, 4);

  for (const r of recentConfirmed) {
    items.push({
      id: `notif-confirmed-${r.id}`,
      category: 'booking',
      severity: 'info',
      title: `Confirmed reservation ${r.referenceCode}`,
      message: `${r.customerName} booked ${r.courtName} on ${r.date} (${r.timeSlotLabel}).`,
      timestamp: r.createdAt,
      reservationId: r.id,
      targetTab: 'calendar',
    });
  }

  const recentReleased = reservations
    .filter((r) => r.status === 'cancelled' || r.status === 'expired')
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
    .slice(0, 3);

  for (const r of recentReleased) {
    items.push({
      id: `notif-released-${r.id}`,
      category: 'cancellation',
      severity: 'info',
      title: `Slot released (${r.status}): ${r.referenceCode}`,
      message: `${r.courtName} on ${r.date} (${r.timeSlotLabel}) is open for rebooking.`,
      timestamp: r.createdAt,
      reservationId: r.id,
      targetTab: 'calendar',
    });
  }

  if (role === 'owner' || role === 'admin') {
    items.push({
      id: `notif-payout-status-${facilityName}`,
      category: 'finance',
      severity: 'info',
      title: 'Payouts paused pending merchant onboarding',
      message:
        financialMetrics.verifiedPaidRevenue > 0
          ? 'Verified captured payments are tracked in your ledger; payout disbursements activate once merchant verification is finalized.'
          : 'Online payment capture and automated payouts activate after merchant onboarding. Confirmed bookings reflect schedule value until paid.',
      timestamp: new Date().toISOString(),
      targetTab: 'financials',
    });
  } else {
    items.push({
      id: `notif-staff-scope-${facilityName}`,
      category: 'system',
      severity: 'info',
      title: 'Staff operational view active',
      message:
        'Owner financial balances, commission statements, and payout ledgers are hidden for staff accounts.',
      timestamp: new Date().toISOString(),
      targetTab: 'calendar',
    });
  }

  return items;
}

/**
 * Neutralizes spreadsheet formula injection (=, +, -, @, tab, CR) and applies RFC-4180 CSV escaping.
 */
export function sanitizeCsvCell(value: unknown): string {
  let str = value === null || value === undefined ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function buildReservationsCsv(
  reservations: Reservation[],
  payments: FacilityPaymentRecord[],
  isFinancialAuthorized: boolean,
  currency: string = '₱'
): string {
  const paymentByRes = new Map<string, FacilityPaymentRecord>();
  if (isFinancialAuthorized) {
    for (const p of payments) {
      if (!paymentByRes.has(p.reservation_id)) {
        paymentByRes.set(p.reservation_id, p);
      }
    }
  }

  const headers = isFinancialAuthorized
    ? [
        'Reference Code',
        'Customer Name',
        'Customer Phone',
        'Court',
        'Date',
        'Time Slot',
        'Booking Status',
        `Scheduled Rate (${currency})`,
        'Payment Status',
        `Verified Captured (${currency})`,
        `Platform Commission 5% (${currency})`,
        `Refunded (${currency})`,
      ]
    : [
        'Reference Code',
        'Customer Name',
        'Customer Phone',
        'Court',
        'Date',
        'Time Slot',
        'Booking Status',
      ];

  const rows = reservations.map((r) => {
    const base = [
      r.referenceCode,
      r.customerName,
      r.customerPhone || '',
      r.courtName,
      r.date,
      r.timeSlotLabel,
      r.status,
    ];

    if (!isFinancialAuthorized) {
      return base.map(sanitizeCsvCell).join(',');
    }

    const payment = paymentByRes.get(r.id);
    const isSettled =
      payment &&
      (payment.status === 'captured' ||
        payment.status === 'partially_refunded' ||
        payment.status === 'refunded');
    const captured = isSettled ? Number(payment.captured_amount) : 0;
    const refunded = isSettled ? Number(payment.refunded_amount) : 0;
    const netCaptured = Math.max(0, captured - refunded);
    const commission = isSettled
      ? refunded === 0
        ? Number(payment.commission_amount)
        : round2(netCaptured * (Number(payment.commission_rate) || 0.05))
      : 0;

    return [
      ...base,
      Number(r.price).toFixed(2),
      payment ? payment.status : 'unpaid',
      captured.toFixed(2),
      commission.toFixed(2),
      refunded.toFixed(2),
    ]
      .map(sanitizeCsvCell)
      .join(',');
  });

  return [headers.map(sanitizeCsvCell).join(','), ...rows].join('\r\n');
}
