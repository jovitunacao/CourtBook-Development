// ==============================================================================
// LockACourt — Rebook (Booking Transfers & External P2P Resale) Types
// ==============================================================================

export type RebookListingStatus =
  | 'active'
  | 'claimed_awaiting_payment'
  | 'payment_marked_sent'
  | 'completed'
  | 'cancelled'
  | 'expired'
  | 'blocked_by_venue';

export type RebookTransferStatus =
  | 'pending'
  | 'awaiting_payment'
  | 'payment_marked_sent'
  | 'completed'
  | 'cancelled'
  | 'expired';

export interface FacilityRebookPolicy {
  facility_id: string;
  organization_id: string;
  rebook_enabled: boolean;
  transfers_enabled: boolean;
  resale_enabled: boolean;
  cutoff_minutes_before_start: number;
  max_resale_markup_percent: number;
  allow_retransfer: boolean;
  require_verified_payment: boolean;
}

export interface RebookBookingState {
  reservation_id: string;
  is_current_holder: boolean;
  is_original_payer: boolean;
  is_transferred_out: boolean;
  is_transferred_in: boolean;
  rebook_enabled: boolean;
  transfers_enabled: boolean;
  resale_enabled: boolean;
  cutoff_minutes_before_start: number;
  max_resale_markup_percent: number;
  allow_retransfer: boolean;
  active_listing_id: string | null;
  active_listing_status: RebookListingStatus | null;
  active_transfer_id: string | null;
  active_transfer_status: RebookTransferStatus | null;
}

/** Public-safe marketplace projection — zero PII, reference codes, or private payment notes. */
export interface PublicRebookListing {
  listing_id: string;
  facility_id: string;
  facility_name: string;
  facility_address: string | null;
  court_name: string;
  sport_type: string;
  booking_date: string;
  start_time: string;
  end_time: string;
  time_slot_label: string;
  duration_minutes: number;
  original_price: number;
  asking_price: number;
  currency: string;
  payment_method_hint: string;
  seller_display_name: string;
  seller_notes: string | null;
  expires_at: string;
  created_at: string;
}

export interface MyRebookListingItem {
  listing_id: string;
  role: 'seller' | 'buyer';
  facility_id: string;
  facility_name: string;
  court_name: string;
  sport_type: string;
  booking_date: string;
  start_time: string;
  time_slot_label: string;
  duration_minutes: number;
  original_price: number;
  asking_price: number;
  currency: string;
  payment_method_hint: string;
  external_payment_note: string | null;
  external_payment_ref: string | null;
  seller_notes: string | null;
  counterparty_display_name: string | null;
  status: RebookListingStatus;
  status_reason: string | null;
  claimed_at: string | null;
  payment_marked_at: string | null;
  completed_at: string | null;
  expires_at: string;
  created_at: string;
}

export interface MyRebookTransferItem {
  transfer_id: string;
  role: 'sender' | 'recipient';
  facility_id: string;
  facility_name: string;
  court_name: string;
  sport_type: string;
  booking_date: string;
  start_time: string;
  time_slot_label: string;
  duration_minutes: number;
  asking_price: number;
  currency: string;
  payment_method_hint: string | null;
  external_payment_note: string | null;
  external_payment_ref: string | null;
  note: string | null;
  is_link_transfer: boolean;
  counterparty_display_name: string | null;
  status: RebookTransferStatus;
  status_reason: string | null;
  completed_at: string | null;
  expires_at: string;
  created_at: string;
}

export interface MyRebookActivitySnapshot {
  listings: MyRebookListingItem[];
  transfers: MyRebookTransferItem[];
}

export interface RebookAuditEventItem {
  id: string;
  event_type: string;
  reference_code: string | null;
  old_token_hash_prefix: string | null;
  new_token_hash_prefix: string | null;
  metadata: Record<string, unknown>;
  created_at: string;
}

export interface AdminRebookOpenListingItem {
  listing_id: string;
  reference_code: string;
  court_name: string;
  booking_date: string;
  time_slot_label: string;
  original_price: number;
  asking_price: number;
  currency: string;
  status: RebookListingStatus;
  created_at: string;
}

export interface FacilityRebookAuditSnapshot {
  events: RebookAuditEventItem[];
  open_listings: AdminRebookOpenListingItem[];
}
