// ==============================================================================
// LockACourt — Rebook Service (Transfers & External P2P Resale RPC Wrappers)
// Strictly decoupled from HitPay / checkout / financial ledger flows.
// ==============================================================================

import { supabase } from './supabaseClient';
import type { PlayerBookingSummary } from '../types/ecosystem';
import type {
  FacilityRebookAuditSnapshot,
  FacilityRebookPolicy,
  MyRebookActivitySnapshot,
  PublicRebookListing,
  RebookBookingState,
  RebookListingStatus,
  RebookTransferStatus,
} from '../types/rebook';

export const REBOOK_EXTERNAL_PAYMENT_NOTICE =
  'Payments for Rebook resales and paid transfers happen directly between players outside LockACourt (e.g., GCash, Maya, bank transfer, or cash). LockACourt does not hold, escrow, or process resale funds. Your booking entitlement and a brand-new QR pass are issued automatically once the seller confirms receipt.';

export const TRANSFER_TOKEN_REGEX = /^LCRB1_[A-Za-z0-9_-]{32,128}$/;

export function isValidTransferTokenFormat(token: string | null | undefined): boolean {
  if (!token) return false;
  return TRANSFER_TOKEN_REGEX.test(token.trim());
}

export function computeMaxResalePrice(
  originalPrice: number,
  maxMarkupPercent: number
): number {
  const safeOrig = Number.isFinite(originalPrice) && originalPrice > 0 ? originalPrice : 0;
  const safeMarkup =
    Number.isFinite(maxMarkupPercent) && maxMarkupPercent >= 0
      ? Math.min(maxMarkupPercent, 100)
      : 0;
  return Math.round(safeOrig * (1 + safeMarkup / 100) * 100) / 100;
}

export function buildRebookTransferLink(token: string, origin?: string): string {
  const clean = token.trim();
  const base =
    origin ||
    (typeof window !== 'undefined' && window.location?.origin
      ? window.location.origin
      : 'https://lockacourt.com');
  return `${base.replace(/\/$/, '')}/rebook?token=${encodeURIComponent(clean)}`;
}

export function isBookingEligibleForRebookClient(
  booking: PlayerBookingSummary,
  state?: RebookBookingState | null,
  nowMs: number = Date.now()
): { eligible: boolean; reason: string | null } {
  if (state && !state.is_current_holder) {
    return { eligible: false, reason: 'Already transferred out.' };
  }
  if (state && !state.rebook_enabled) {
    return { eligible: false, reason: 'Disabled by venue.' };
  }
  if (state && (state.active_listing_id || state.active_transfer_id)) {
    return { eligible: false, reason: 'Already has an active listing or transfer.' };
  }
  if (
    state &&
    !state.allow_retransfer &&
    state.is_transferred_in
  ) {
    return { eligible: false, reason: 'Venue does not allow re-transferring.' };
  }
  if (booking.status !== 'confirmed') {
    return { eligible: false, reason: 'Only confirmed bookings qualify.' };
  }
  if (booking.checked_in_at) {
    return { eligible: false, reason: 'Already checked in.' };
  }
  if (booking.pass_status === 'revoked' || booking.pass_status === 'checked_in') {
    return { eligible: false, reason: 'QR pass is no longer active.' };
  }
  const startMs = new Date(booking.start_time).getTime();
  const cutoffMins = state?.cutoff_minutes_before_start ?? 120;
  if (!Number.isFinite(startMs) || nowMs >= startMs - cutoffMins * 60_000) {
    return {
      eligible: false,
      reason: `Past the ${cutoffMins}-minute cutoff before start.`,
    };
  }
  return { eligible: true, reason: null };
}

export function formatRebookStatusLabel(
  status: RebookListingStatus | RebookTransferStatus
): string {
  switch (status) {
    case 'active':
      return 'Listed & Open';
    case 'pending':
      return 'Awaiting Recipient';
    case 'claimed_awaiting_payment':
    case 'awaiting_payment':
      return 'Awaiting External Payment';
    case 'payment_marked_sent':
      return 'Payment Marked Sent';
    case 'completed':
      return 'Transferred & QR Rotated';
    case 'cancelled':
      return 'Cancelled';
    case 'expired':
      return 'Expired';
    case 'blocked_by_venue':
      return 'Removed by Venue';
    default:
      return status;
  }
}

export function formatRebookCurrency(amount: number, currency: string = '₱'): string {
  const safe = Number.isFinite(amount) ? amount : 0;
  return `${currency}${safe.toLocaleString('en-PH', {
    minimumFractionDigits: safe % 1 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  })}`;
}

export async function browseRebookListings(filters?: {
  sportType?: string | null;
  search?: string | null;
  facilityId?: string | null;
}): Promise<{ listings: PublicRebookListing[]; error: string | null }> {
  if (!supabase) return { listings: [], error: 'Database client unavailable.' };
  const { data, error } = await supabase.rpc('browse_rebook_listings', {
    p_sport_type: filters?.sportType?.trim() || null,
    p_search: filters?.search?.trim() || null,
    p_facility_id: filters?.facilityId || null,
  });
  if (error) return { listings: [], error: error.message };
  return {
    listings: Array.isArray(data)
      ? data.map((row: Record<string, unknown>) => ({
          ...(row as unknown as PublicRebookListing),
          original_price: Number(row.original_price || 0),
          asking_price: Number(row.asking_price || 0),
        }))
      : [],
    error: null,
  };
}

export async function fetchMyRebookBookingStates(): Promise<{
  statesByReservation: Record<string, RebookBookingState>;
  error: string | null;
}> {
  if (!supabase) return { statesByReservation: {}, error: null };
  const { data, error } = await supabase.rpc('get_my_rebook_booking_states');
  if (error) return { statesByReservation: {}, error: error.message };
  const map: Record<string, RebookBookingState> = {};
  if (Array.isArray(data)) {
    for (const row of data as Array<Record<string, unknown>>) {
      const id = String(row.reservation_id || '');
      if (id) {
        map[id] = {
          ...(row as unknown as RebookBookingState),
          max_resale_markup_percent: Number(row.max_resale_markup_percent || 0),
        };
      }
    }
  }
  return { statesByReservation: map, error: null };
}

export async function fetchMyRebookActivity(): Promise<{
  activity: MyRebookActivitySnapshot;
  error: string | null;
}> {
  if (!supabase) {
    return { activity: { listings: [], transfers: [] }, error: null };
  }
  const { data, error } = await supabase.rpc('get_my_rebook_activity');
  if (error || !data) {
    return {
      activity: { listings: [], transfers: [] },
      error: error?.message || null,
    };
  }
  const payload = data as Partial<MyRebookActivitySnapshot>;
  return {
    activity: {
      listings: Array.isArray(payload.listings) ? payload.listings : [],
      transfers: Array.isArray(payload.transfers) ? payload.transfers : [],
    },
    error: null,
  };
}

export async function createRebookListing(params: {
  reservationId: string;
  askingPrice: number;
  paymentMethodHint: string;
  externalPaymentNote?: string;
  sellerNotes?: string;
}): Promise<{ listingId: string | null; error: string | null }> {
  if (!supabase) return { listingId: null, error: 'Database client unavailable.' };
  const { data, error } = await supabase.rpc('create_rebook_listing', {
    p_reservation_id: params.reservationId,
    p_asking_price: params.askingPrice,
    p_payment_method_hint: params.paymentMethodHint.trim() || 'GCash / Bank Transfer',
    p_external_payment_note: params.externalPaymentNote?.trim() || null,
    p_seller_notes: params.sellerNotes?.trim() || null,
  });
  if (error) return { listingId: null, error: error.message };
  return { listingId: (data as { listing_id?: string })?.listing_id ?? null, error: null };
}

export async function claimRebookListing(listingId: string): Promise<{
  externalPaymentNote: string | null;
  error: string | null;
}> {
  if (!supabase) return { externalPaymentNote: null, error: 'Database client unavailable.' };
  const { data, error } = await supabase.rpc('claim_rebook_listing', {
    p_listing_id: listingId,
  });
  if (error) return { externalPaymentNote: null, error: error.message };
  return {
    externalPaymentNote: (data as { external_payment_note?: string | null })?.external_payment_note ?? null,
    error: null,
  };
}

export async function markRebookListingPaymentSent(
  listingId: string,
  externalRef?: string
): Promise<{ success: boolean; error: string | null }> {
  if (!supabase) return { success: false, error: 'Database client unavailable.' };
  const { error } = await supabase.rpc('mark_rebook_listing_payment_sent', {
    p_listing_id: listingId,
    p_external_ref: externalRef?.trim() || null,
  });
  return { success: !error, error: error?.message || null };
}

export async function confirmRebookListingPayment(
  listingId: string
): Promise<{ success: boolean; error: string | null }> {
  if (!supabase) return { success: false, error: 'Database client unavailable.' };
  const { error } = await supabase.rpc('confirm_rebook_listing_payment', {
    p_listing_id: listingId,
  });
  return { success: !error, error: error?.message || null };
}

export async function releaseRebookListingClaim(
  listingId: string,
  reason?: string
): Promise<{ success: boolean; error: string | null }> {
  if (!supabase) return { success: false, error: 'Database client unavailable.' };
  const { error } = await supabase.rpc('release_rebook_listing_claim', {
    p_listing_id: listingId,
    p_reason: reason?.trim() || null,
  });
  return { success: !error, error: error?.message || null };
}

export async function rejectRebookListingClaim(
  listingId: string,
  reason?: string
): Promise<{ success: boolean; error: string | null }> {
  if (!supabase) return { success: false, error: 'Database client unavailable.' };
  const { error } = await supabase.rpc('reject_rebook_listing_claim', {
    p_listing_id: listingId,
    p_reason: reason?.trim() || null,
  });
  return { success: !error, error: error?.message || null };
}

export async function cancelRebookListing(
  listingId: string,
  reason?: string
): Promise<{ success: boolean; error: string | null }> {
  if (!supabase) return { success: false, error: 'Database client unavailable.' };
  const { error } = await supabase.rpc('cancel_rebook_listing', {
    p_listing_id: listingId,
    p_reason: reason?.trim() || null,
  });
  return { success: !error, error: error?.message || null };
}

export async function createDirectRebookTransfer(params: {
  reservationId: string;
  recipientUserId?: string | null;
  askingPrice: number;
  paymentMethodHint?: string;
  externalPaymentNote?: string;
  note?: string;
}): Promise<{
  transferId: string | null;
  transferToken: string | null;
  error: string | null;
}> {
  if (!supabase) {
    return { transferId: null, transferToken: null, error: 'Database client unavailable.' };
  }
  const { data, error } = await supabase.rpc('create_direct_rebook_transfer', {
    p_reservation_id: params.reservationId,
    p_recipient_user_id: params.recipientUserId || null,
    p_asking_price: params.askingPrice,
    p_payment_method_hint: params.paymentMethodHint?.trim() || null,
    p_external_payment_note: params.externalPaymentNote?.trim() || null,
    p_note: params.note?.trim() || null,
  });
  if (error) return { transferId: null, transferToken: null, error: error.message };
  const res = data as { transfer_id?: string; transfer_token?: string | null };
  return {
    transferId: res.transfer_id ?? null,
    transferToken: res.transfer_token ?? null,
    error: null,
  };
}

export async function acceptRebookTransfer(params: {
  transferId?: string | null;
  transferToken?: string | null;
}): Promise<{ status: string | null; error: string | null }> {
  if (!supabase) return { status: null, error: 'Database client unavailable.' };
  const { data, error } = await supabase.rpc('accept_rebook_transfer', {
    p_transfer_id: params.transferId || null,
    p_transfer_token: params.transferToken?.trim() || null,
  });
  if (error) return { status: null, error: error.message };
  return { status: (data as { status?: string })?.status ?? null, error: null };
}

export async function markRebookTransferPaymentSent(
  transferId: string,
  externalRef?: string
): Promise<{ success: boolean; error: string | null }> {
  if (!supabase) return { success: false, error: 'Database client unavailable.' };
  const { error } = await supabase.rpc('mark_rebook_transfer_payment_sent', {
    p_transfer_id: transferId,
    p_external_ref: externalRef?.trim() || null,
  });
  return { success: !error, error: error?.message || null };
}

export async function confirmRebookTransferPayment(
  transferId: string
): Promise<{ success: boolean; error: string | null }> {
  if (!supabase) return { success: false, error: 'Database client unavailable.' };
  const { error } = await supabase.rpc('confirm_rebook_transfer_payment', {
    p_transfer_id: transferId,
  });
  return { success: !error, error: error?.message || null };
}

export async function cancelRebookTransfer(
  transferId: string,
  reason?: string
): Promise<{ success: boolean; error: string | null }> {
  if (!supabase) return { success: false, error: 'Database client unavailable.' };
  const { error } = await supabase.rpc('cancel_rebook_transfer', {
    p_transfer_id: transferId,
    p_reason: reason?.trim() || null,
  });
  return { success: !error, error: error?.message || null };
}

export async function fetchFacilityRebookPolicy(facilityId: string): Promise<{
  policy: FacilityRebookPolicy | null;
  error: string | null;
}> {
  if (!supabase) return { policy: null, error: 'Database client unavailable.' };
  const { data, error } = await supabase.rpc('get_facility_rebook_policy', {
    p_facility_id: facilityId,
  });
  if (error || !data) return { policy: null, error: error?.message || null };
  return {
    policy: {
      ...(data as FacilityRebookPolicy),
      max_resale_markup_percent: Number(
        (data as FacilityRebookPolicy).max_resale_markup_percent || 0
      ),
    },
    error: null,
  };
}

export async function saveFacilityRebookPolicy(
  policy: Omit<FacilityRebookPolicy, 'organization_id'>
): Promise<{ policy: FacilityRebookPolicy | null; error: string | null }> {
  if (!supabase) return { policy: null, error: 'Database client unavailable.' };
  const { data, error } = await supabase.rpc('upsert_facility_rebook_policy', {
    p_facility_id: policy.facility_id,
    p_rebook_enabled: policy.rebook_enabled,
    p_transfers_enabled: policy.transfers_enabled,
    p_resale_enabled: policy.resale_enabled,
    p_cutoff_minutes_before_start: policy.cutoff_minutes_before_start,
    p_max_resale_markup_percent: policy.max_resale_markup_percent,
    p_allow_retransfer: policy.allow_retransfer,
    p_require_verified_payment: policy.require_verified_payment,
  });
  if (error || !data) return { policy: null, error: error?.message || null };
  return { policy: data as FacilityRebookPolicy, error: null };
}

export async function fetchFacilityRebookAudit(facilityId: string): Promise<{
  snapshot: FacilityRebookAuditSnapshot;
  error: string | null;
}> {
  if (!supabase) {
    return { snapshot: { events: [], open_listings: [] }, error: null };
  }
  const { data, error } = await supabase.rpc('get_facility_rebook_audit', {
    p_facility_id: facilityId,
  });
  if (error || !data) {
    return {
      snapshot: { events: [], open_listings: [] },
      error: error?.message || null,
    };
  }
  const payload = data as Partial<FacilityRebookAuditSnapshot>;
  return {
    snapshot: {
      events: Array.isArray(payload.events) ? payload.events : [],
      open_listings: Array.isArray(payload.open_listings) ? payload.open_listings : [],
    },
    error: null,
  };
}

export async function adminBlockRebookListing(
  listingId: string,
  reason: string
): Promise<{ success: boolean; error: string | null }> {
  if (!supabase) return { success: false, error: 'Database client unavailable.' };
  const { error } = await supabase.rpc('admin_block_rebook_listing', {
    p_listing_id: listingId,
    p_reason: reason.trim() || 'Blocked by venue management',
  });
  return { success: !error, error: error?.message || null };
}
