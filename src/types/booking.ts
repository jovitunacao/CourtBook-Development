export interface Court {
  id: string;
  facilityId?: string;
  name: string;
  sportType: string;
  tag: string;
  type?: string;
  description: string;
  hourlyRate: number;
  isEnabled: boolean;
}

export interface FacilitySettings {
  id?: string;
  slug?: string;
  name: string;
  tagline: string;
  address: string;
  currency: string;
  timezone?: string;
  bookingConfirmationMode?: 'instant' | 'manual_approval';
  holdDurationMinutes?: number;
  openHour: number; // 24-hour format e.g. 8 for 8 AM
  closeHour: number; // 24-hour format e.g. 22 for 10 PM
  defaultHourlyRate: number;
  courts: Court[];
}

export interface TimeSlot {
  id: string;
  label: string;
  hour: number;
}

export interface Reservation {
  id: string;
  referenceCode: string;
  courtId: string;
  courtName: string;
  date: string; // YYYY-MM-DD
  timeSlotId: string;
  timeSlotLabel: string;
  startTime?: string; // ISO 8601 timestamp
  endTime?: string; // ISO 8601 timestamp
  durationMinutes?: number;
  customerName: string;
  customerPhone?: string;
  customerEmail?: string;
  price: number;
  status: 'confirmed' | 'cancelled' | 'pending' | 'declined' | 'expired' | 'completed' | 'no_show';
  holdExpiresAt?: string | null;
  reviewedAt?: string | null;
  reviewedBy?: string | null;
  reviewNotes?: string | null;
  isDemo?: boolean;
  createdAt: string;
}

export interface FacilityPaymentRecord {
  id: string;
  organization_id: string;
  facility_id: string;
  reservation_id: string;
  provider_name: string;
  provider_payment_id?: string | null;
  status:
    | 'pending'
    | 'requires_action'
    | 'processing'
    | 'captured'
    | 'failed'
    | 'cancelled'
    | 'refunded'
    | 'partially_refunded'
    | 'disputed';
  currency: string;
  expected_amount: number;
  captured_amount: number;
  refunded_amount: number;
  commission_rate: number;
  commission_amount: number;
  owner_gross_share: number;
  provider_fee_amount: number;
  fee_allocation_status: 'undecided' | 'absorbed_by_platform' | 'deducted_from_owner';
  captured_at?: string | null;
  created_at: string;
}

export interface OrganizationBalanceRecord {
  organization_id: string;
  currency: string;
  total_gross_settled: number;
  total_commission_paid: number;
  total_withdrawn: number;
  pending_payout_amount: number;
  unsettled_clearing_amount: number;
  restricted_reserve_amount: number;
  available_withdrawable_balance: number;
  negative_recovery_balance?: number;
  updated_at?: string;
}

export interface FinancialTransactionRecord {
  id: string;
  transaction_number?: number;
  organization_id: string;
  facility_id?: string | null;
  transaction_type: string;
  reference_id: string;
  description: string;
  created_at: string;
}

export interface ReconciliationOverviewRecord {
  organization_id: string;
  currency: string;
  owner_gross_revenue_entitlement: number;
  decomposition_drift?: number;
  is_reconciled?: boolean;
}

export interface FacilityFinancialSnapshot {
  isAuthorized: boolean;
  role: 'owner' | 'admin' | 'staff';
  source: 'supabase_ledger' | 'preview' | 'restricted';
  balances: OrganizationBalanceRecord | null;
  reconciliation: ReconciliationOverviewRecord | null;
  payments: FacilityPaymentRecord[];
  transactions: FinancialTransactionRecord[];
  error: string | null;
  fetchedAt: string | null;
}

export const DEFAULT_FACILITY_SETTINGS: FacilitySettings = {
  name: 'Apex Pickleball Arena',
  tagline: 'Premier Indoor Courts & Community Hub',
  address: '128 Sports Boulevard, Metro District',
  currency: '₱',
  timezone: 'Asia/Manila',
  openHour: 8,
  closeHour: 22,
  defaultHourlyRate: 350,
  courts: [
    {
      id: 'court-1',
      name: 'Court 1',
      sportType: 'Pickleball',
      tag: 'Championship Court',
      type: 'Indoor Cushioned Pro Surface',
      description: 'Tournament-grade court with professional LED broadcast lighting and spectator seating.',
      hourlyRate: 350,
      isEnabled: true,
    },
    {
      id: 'court-2',
      name: 'Court 2',
      sportType: 'Pickleball',
      tag: 'Tournament Court',
      type: 'Indoor Non-Slip Acrylic',
      description: 'High-traction competition court with premium regulation net and perimeter safety margins.',
      hourlyRate: 350,
      isEnabled: true,
    },
    {
      id: 'court-3',
      name: 'Court 3',
      sportType: 'Pickleball',
      tag: 'Club Standard Court',
      type: 'Multi-Sport Cushioned Surface',
      description: 'Ideal for social games, open doubles play, drills, and high-energy recreational matches.',
      hourlyRate: 350,
      isEnabled: true,
    },
  ],
};

// Formats a 24-hour integer into a 12-hour formatted string e.g. 8 -> "08:00 AM", 13 -> "01:00 PM"
export function formatHour12(hour24: number): string {
  const period = hour24 >= 12 && hour24 < 24 ? 'PM' : 'AM';
  let hour12 = hour24 % 12;
  if (hour12 === 0) hour12 = 12;
  return `${String(hour12).padStart(2, '0')}:00 ${period}`;
}

// Generate time slots dynamically based on facility open and close hours
export function generateTimeSlots(openHour: number, closeHour: number): TimeSlot[] {
  const slots: TimeSlot[] = [];
  const start = Math.max(0, Math.min(openHour, 23));
  const end = Math.max(start + 1, Math.min(closeHour, 24));

  for (let h = start; h < end; h++) {
    const slotId = `${String(h).padStart(2, '0')}:00-${String(h + 1).padStart(2, '0')}:00`;
    const label = `${formatHour12(h)} – ${formatHour12(h + 1)}`;
    slots.push({
      id: slotId,
      label,
      hour: h,
    });
  }
  return slots;
}

// Pre-generated default slots for fallback
export const TIME_SLOTS: TimeSlot[] = generateTimeSlots(
  DEFAULT_FACILITY_SETTINGS.openHour,
  DEFAULT_FACILITY_SETTINGS.closeHour
);

export const AVAILABLE_SPORT_TYPES = [
  'Pickleball',
  'Tennis',
  'Badminton',
  'Padel',
  'Basketball',
  'Volleyball',
  'Squash',
  'Multi-Sport',
];
