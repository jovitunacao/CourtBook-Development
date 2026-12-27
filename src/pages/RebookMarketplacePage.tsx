import React, { useCallback, useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  ArrowLeftRight,
  Calendar,
  CheckCircle2,
  Clock,
  Info,
  Loader2,
  MapPin,
  RefreshCw,
  Search,
  ShieldCheck,
  Tag,
} from 'lucide-react';
import { useSupabaseAuth } from '../context/SupabaseAuthContext';
import type {
  MyRebookActivitySnapshot,
  PublicRebookListing,
} from '../types/rebook';
import {
  REBOOK_EXTERNAL_PAYMENT_NOTICE,
  acceptRebookTransfer,
  browseRebookListings,
  cancelRebookListing,
  cancelRebookTransfer,
  claimRebookListing,
  confirmRebookListingPayment,
  confirmRebookTransferPayment,
  fetchMyRebookActivity,
  formatRebookCurrency,
  formatRebookStatusLabel,
  isValidTransferTokenFormat,
  markRebookListingPaymentSent,
  markRebookTransferPaymentSent,
  rejectRebookListingClaim,
  releaseRebookListingClaim,
} from '../lib/rebookService';

interface RebookMarketplacePageProps {
  embedded?: boolean;
  onOpenAuthModal?: (mode?: 'signin' | 'register', type?: 'player' | 'partner') => void;
}

export const RebookMarketplacePage: React.FC<RebookMarketplacePageProps> = ({
  embedded = false,
  onOpenAuthModal,
}) => {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { user, isDemoSession } = useSupabaseAuth();
  const isSignedInPlayer = Boolean(user && !isDemoSession);

  const incomingToken = searchParams.get('token') || '';
  const [activeTab, setActiveTab] = useState<'browse' | 'activity'>(
    incomingToken ? 'activity' : 'browse'
  );
  const [sportFilter, setSportFilter] = useState<string>('');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [listings, setListings] = useState<PublicRebookListing[]>([]);
  const [activity, setActivity] = useState<MyRebookActivitySnapshot>({
    listings: [],
    transfers: [],
  });
  const [loading, setLoading] = useState<boolean>(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [banner, setBanner] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [extRefById, setExtRefById] = useState<Record<string, string>>({});
  const [manualToken, setManualToken] = useState<string>(incomingToken);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const pubRes = await browseRebookListings({
        sportType: sportFilter || null,
        search: searchQuery || null,
      });
      setListings(pubRes.listings);
      if (pubRes.error && !isSignedInPlayer) {
        setBanner({ kind: 'err', text: pubRes.error });
      }
      if (isSignedInPlayer) {
        const actRes = await fetchMyRebookActivity();
        setActivity(actRes.activity);
      }
    } finally {
      setLoading(false);
    }
  }, [sportFilter, searchQuery, isSignedInPlayer]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleClaim = async (listingId: string) => {
    if (!isSignedInPlayer) {
      onOpenAuthModal?.('signin', 'player');
      return;
    }
    setBusyId(listingId);
    setBanner(null);
    try {
      const res = await claimRebookListing(listingId);
      if (res.error) {
        setBanner({ kind: 'err', text: res.error });
        return;
      }
      setBanner({
        kind: 'ok',
        text: 'Listing claimed! Review the seller’s external payment instructions under My Activity.',
      });
      setActiveTab('activity');
      await loadData();
    } finally {
      setBusyId(null);
    }
  };

  const handleAcceptToken = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isSignedInPlayer) {
      onOpenAuthModal?.('signin', 'player');
      return;
    }
    if (!isValidTransferTokenFormat(manualToken)) {
      setBanner({ kind: 'err', text: 'Invalid transfer link token format.' });
      return;
    }
    setBusyId('accept-token');
    setBanner(null);
    try {
      const res = await acceptRebookTransfer({ transferToken: manualToken });
      if (res.error) {
        setBanner({ kind: 'err', text: res.error });
        return;
      }
      setManualToken('');
      if (incomingToken) {
        searchParams.delete('token');
        setSearchParams(searchParams, { replace: true });
      }
      setBanner({
        kind: 'ok',
        text:
          res.status === 'completed'
            ? 'Transfer complete! The booking and a brand-new QR pass are now in My Bookings.'
            : 'Transfer accepted! Send external payment to the sender and mark it sent below.',
      });
      setActiveTab('activity');
      await loadData();
    } finally {
      setBusyId(null);
    }
  };

  const runAction = async (
    id: string,
    action: () => Promise<{ success?: boolean; status?: string | null; error: string | null }>,
    okText: string
  ) => {
    setBusyId(id);
    setBanner(null);
    try {
      const res = await action();
      if (res.error) {
        setBanner({ kind: 'err', text: res.error });
        return;
      }
      setBanner({ kind: 'ok', text: okText });
      await loadData();
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div
      className={embedded ? 'space-y-5' : 'max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-8 sm:py-10 space-y-6'}
      data-testid="rebook-marketplace-page"
    >
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div className="space-y-1.5">
          <p className="text-[11px] font-bold uppercase tracking-wider text-[#155DFB]">
            LockACourt Rebook
          </p>
          <h1 className={embedded ? 'text-xl font-extrabold text-[#051332]' : 'text-2xl sm:text-3xl font-extrabold text-[#051332] tracking-tight'}>
            Booking Transfers &amp; Resale Marketplace
          </h1>
          <p className="text-xs sm:text-sm text-slate-600 max-w-2xl">
            Claim unused court slots directly from other players or accept a private transfer invite. Every completed transfer revokes the old QR pass and issues a new one to the recipient.
          </p>
        </div>

        <button
          type="button"
          onClick={() => void loadData()}
          disabled={loading}
          className="px-3.5 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-bold text-[#051332] inline-flex items-center gap-1.5 cursor-pointer self-start"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>Refresh</span>
        </button>
      </div>

      {/* Mandatory External P2P Payment Disclosure */}
      <div
        data-testid="rebook-marketplace-disclosure"
        className="rounded-2xl bg-blue-50 border border-blue-200 p-4 flex items-start gap-3 text-xs text-blue-950"
      >
        <Info className="w-4 h-4 text-[#155DFB] shrink-0 mt-0.5" />
        <div className="space-y-1">
          <p className="font-extrabold">External Player-to-Player Payment</p>
          <p className="leading-relaxed">{REBOOK_EXTERNAL_PAYMENT_NOTICE}</p>
        </div>
      </div>

      {banner && (
        <div
          role="status"
          className={`rounded-xl px-4 py-3 text-xs font-semibold flex items-center justify-between gap-3 ${
            banner.kind === 'ok'
              ? 'bg-emerald-50 border border-emerald-200 text-emerald-900'
              : 'bg-red-50 border border-red-200 text-red-800'
          }`}
        >
          <span>{banner.text}</span>
          <button
            type="button"
            onClick={() => setBanner(null)}
            className="underline cursor-pointer shrink-0"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Redeem Transfer Token Card */}
      <form
        onSubmit={handleAcceptToken}
        className="bg-white rounded-2xl border border-slate-200 p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center gap-3"
      >
        <div className="flex items-center gap-2.5 shrink-0">
          <div className="w-9 h-9 rounded-xl bg-[#051332] text-[#38BDF8] flex items-center justify-center">
            <ArrowLeftRight className="w-4 h-4" />
          </div>
          <div>
            <p className="text-xs font-extrabold text-[#051332]">Have a transfer link or token?</p>
            <p className="text-[11px] text-slate-500">Accept a direct booking invite (`LCRB1_...`).</p>
          </div>
        </div>
        <div className="flex-1 flex flex-col sm:flex-row gap-2 sm:ml-4">
          <input
            type="text"
            value={manualToken}
            onChange={(e) => setManualToken(e.target.value)}
            placeholder="Paste LCRB1_ transfer token"
            className="flex-1 min-w-0 px-3 py-2 rounded-xl border border-slate-300 text-xs font-mono focus:outline-none focus:ring-2 focus:ring-[#155DFB]"
          />
          <button
            type="submit"
            disabled={!manualToken.trim() || busyId === 'accept-token'}
            className="px-4 py-2 rounded-xl bg-[#051332] hover:bg-slate-800 text-white text-xs font-bold cursor-pointer disabled:opacity-50 whitespace-nowrap"
          >
            {busyId === 'accept-token' ? 'Accepting...' : 'Accept Transfer'}
          </button>
        </div>
      </form>

      {/* Tabs */}
      <div className="flex items-center gap-2 border-b border-slate-200 pb-2">
        <button
          type="button"
          onClick={() => setActiveTab('browse')}
          className={`px-4 py-2 rounded-xl text-xs font-bold cursor-pointer ${
            activeTab === 'browse'
              ? 'bg-[#051332] text-white'
              : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
          }`}
        >
          Browse Resale Slots ({listings.length})
        </button>
        {isSignedInPlayer && (
          <button
            type="button"
            onClick={() => setActiveTab('activity')}
            className={`px-4 py-2 rounded-xl text-xs font-bold cursor-pointer ${
              activeTab === 'activity'
                ? 'bg-[#051332] text-white'
                : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
            }`}
          >
            My Transfers &amp; Listings ({activity.listings.length + activity.transfers.length})
          </button>
        )}
      </div>

      {/* Browse Tab */}
      {activeTab === 'browse' && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="relative sm:col-span-2">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search venue, court, or address..."
                className="w-full pl-9 pr-3 py-2.5 rounded-xl border border-slate-200 bg-white text-xs focus:outline-none focus:ring-2 focus:ring-[#155DFB]"
              />
            </div>
            <select
              value={sportFilter}
              onChange={(e) => setSportFilter(e.target.value)}
              className="w-full px-3 py-2.5 rounded-xl border border-slate-200 bg-white text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-[#155DFB]"
            >
              <option value="">All sports</option>
              <option value="Pickleball">Pickleball</option>
              <option value="Basketball">Basketball</option>
              <option value="Badminton">Badminton</option>
              <option value="Tennis">Tennis</option>
              <option value="Volleyball">Volleyball</option>
              <option value="Futsal">Futsal</option>
            </select>
          </div>

          {loading ? (
            <div className="bg-white rounded-2xl border border-slate-200 p-10 text-center text-xs text-slate-500">
              <Loader2 className="w-5 h-5 animate-spin mx-auto mb-2 text-[#155DFB]" />
              Loading available resale slots...
            </div>
          ) : listings.length === 0 ? (
            <div className="bg-white rounded-2xl border border-slate-200 p-10 text-center space-y-2">
              <Tag className="w-8 h-8 text-slate-300 mx-auto" />
              <p className="text-sm font-bold text-slate-800">No resale slots available right now</p>
              <p className="text-xs text-slate-500">
                Check back later or book directly from our verified venue directory.
              </p>
              <button
                type="button"
                onClick={() => navigate('/book/venues')}
                className="mt-2 px-4 py-2 rounded-xl bg-[#155DFB] text-white text-xs font-bold cursor-pointer"
              >
                Book a Court
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {listings.map((item) => (
                <article
                  key={item.listing_id}
                  data-testid="rebook-listing-card"
                  className="bg-white rounded-2xl border border-slate-200 p-5 flex flex-col justify-between gap-4 shadow-sm"
                >
                  <div className="space-y-2">
                    <div className="flex items-start justify-between gap-3">
                      <div>
                        <p className="text-[11px] font-bold uppercase tracking-wider text-[#155DFB]">
                          {item.sport_type}
                        </p>
                        <h3 className="text-base font-extrabold text-[#051332]">
                          {item.facility_name} — {item.court_name}
                        </h3>
                      </div>
                      <div className="text-right shrink-0">
                        <p className="text-lg font-extrabold text-[#051332] tabular-nums">
                          {formatRebookCurrency(item.asking_price, item.currency)}
                        </p>
                        {item.asking_price < item.original_price && (
                          <p className="text-[11px] text-slate-400 line-through tabular-nums">
                            {formatRebookCurrency(item.original_price, item.currency)}
                          </p>
                        )}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-600">
                      <span className="inline-flex items-center gap-1">
                        <Calendar className="w-3.5 h-3.5 text-slate-400" />
                        {item.booking_date}
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <Clock className="w-3.5 h-3.5 text-slate-400" />
                        {item.time_slot_label} ({item.duration_minutes}m)
                      </span>
                    </div>

                    {item.facility_address && (
                      <p className="text-xs text-slate-500 inline-flex items-center gap-1">
                        <MapPin className="w-3.5 h-3.5 shrink-0" />
                        <span className="truncate">{item.facility_address}</span>
                      </p>
                    )}

                    {item.seller_notes && (
                      <p className="text-xs text-slate-600 bg-slate-50 border border-slate-100 rounded-xl px-3 py-2">
                        {item.seller_notes}
                      </p>
                    )}

                    <p className="text-[11px] text-slate-500">
                      Listed by <strong>{item.seller_display_name}</strong> · External payment:{' '}
                      <strong>{item.payment_method_hint}</strong>
                    </p>
                  </div>

                  <div className="flex items-center justify-between gap-2 pt-3 border-t border-slate-100">
                    <span className="text-[11px] text-emerald-700 font-bold inline-flex items-center gap-1">
                      <ShieldCheck className="w-3.5 h-3.5" />
                      Fresh QR on transfer
                    </span>
                    <button
                      type="button"
                      disabled={busyId === item.listing_id}
                      onClick={() => void handleClaim(item.listing_id)}
                      className="px-4 py-2 rounded-xl bg-[#155DFB] hover:bg-[#104ad6] text-white text-xs font-bold cursor-pointer disabled:opacity-60"
                    >
                      {busyId === item.listing_id
                        ? 'Claiming...'
                        : isSignedInPlayer
                          ? 'Claim Slot'
                          : 'Sign In to Claim'}
                    </button>
                  </div>
                </article>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Activity Tab */}
      {activeTab === 'activity' && isSignedInPlayer && (
        <div className="space-y-6">
          <div className="space-y-3">
            <h2 className="text-sm font-extrabold text-[#051332]">Resale Listings</h2>
            {activity.listings.length === 0 ? (
              <p className="text-xs text-slate-500 bg-white border border-slate-200 rounded-2xl p-6">
                No resale listings yet. You can list an eligible booking from My Bookings.
              </p>
            ) : (
              activity.listings.map((item) => (
                <article
                  key={item.listing_id}
                  className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 space-y-3"
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="space-y-1">
                      <p className="text-[11px] font-bold uppercase tracking-wider text-[#155DFB]">
                        {item.role === 'seller' ? 'Selling' : 'Buying'} ·{' '}
                        {formatRebookStatusLabel(item.status)}
                      </p>
                      <h3 className="text-sm font-extrabold text-[#051332]">
                        {item.facility_name} — {item.court_name}
                      </h3>
                      <p className="text-xs text-slate-600">
                        {item.booking_date} · {item.time_slot_label} ·{' '}
                        <strong className="tabular-nums">
                          {formatRebookCurrency(item.asking_price, item.currency)}
                        </strong>{' '}
                        ({item.payment_method_hint})
                      </p>
                    </div>
                    {item.status === 'completed' && (
                      <span className="inline-flex items-center gap-1 text-xs font-bold text-emerald-700">
                        <CheckCircle2 className="w-4 h-4" />
                        Done
                      </span>
                    )}
                  </div>

                  {item.external_payment_note &&
                    (item.status === 'claimed_awaiting_payment' ||
                      item.status === 'payment_marked_sent') && (
                      <div className="rounded-xl bg-amber-50 border border-amber-200 p-3 text-xs text-amber-950 space-y-1">
                        <p className="font-bold">External Payment Instructions</p>
                        <p className="whitespace-pre-wrap">{item.external_payment_note}</p>
                      </div>
                    )}

                  {item.external_payment_ref && (
                    <p className="text-xs text-slate-600">
                      Buyer payment reference:{' '}
                      <span className="font-mono font-bold text-[#051332]">
                        {item.external_payment_ref}
                      </span>
                    </p>
                  )}

                  <div className="flex flex-wrap items-center gap-2">
                    {item.role === 'buyer' && item.status === 'claimed_awaiting_payment' && (
                      <>
                        <input
                          type="text"
                          placeholder="External payment ref (optional)"
                          value={extRefById[item.listing_id] || ''}
                          onChange={(e) =>
                            setExtRefById((prev) => ({
                              ...prev,
                              [item.listing_id]: e.target.value,
                            }))
                          }
                          className="px-3 py-1.5 rounded-xl border border-slate-300 text-xs"
                        />
                        <button
                          type="button"
                          disabled={busyId === item.listing_id}
                          onClick={() =>
                            void runAction(
                              item.listing_id,
                              () =>
                                markRebookListingPaymentSent(
                                  item.listing_id,
                                  extRefById[item.listing_id]
                                ),
                              'Marked external payment sent. Waiting for seller confirmation.'
                            )
                          }
                          className="px-3.5 py-2 rounded-xl bg-[#155DFB] text-white text-xs font-bold cursor-pointer"
                        >
                          I Sent Payment
                        </button>
                      </>
                    )}

                    {item.role === 'buyer' &&
                      (item.status === 'claimed_awaiting_payment' ||
                        item.status === 'payment_marked_sent') && (
                        <button
                          type="button"
                          disabled={busyId === item.listing_id}
                          onClick={() =>
                            void runAction(
                              item.listing_id,
                              () => releaseRebookListingClaim(item.listing_id),
                              'Claim released.'
                            )
                          }
                          className="px-3.5 py-2 rounded-xl border border-slate-200 text-xs font-bold text-slate-700 hover:bg-slate-50 cursor-pointer"
                        >
                          Release Claim
                        </button>
                      )}

                    {item.role === 'seller' &&
                      (item.status === 'claimed_awaiting_payment' ||
                        item.status === 'payment_marked_sent') && (
                        <>
                          <button
                            type="button"
                            disabled={busyId === item.listing_id}
                            onClick={() =>
                              void runAction(
                                item.listing_id,
                                () => confirmRebookListingPayment(item.listing_id),
                                'Payment confirmed! Entitlement transferred and QR pass rotated.'
                              )
                            }
                            className="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold cursor-pointer"
                          >
                            Confirm Payment Received &amp; Transfer
                          </button>
                          <button
                            type="button"
                            disabled={busyId === item.listing_id}
                            onClick={() =>
                              void runAction(
                                item.listing_id,
                                () => rejectRebookListingClaim(item.listing_id),
                                'Claim declined. Listing reopened if still before cutoff.'
                              )
                            }
                            className="px-3.5 py-2 rounded-xl border border-amber-300 text-amber-800 text-xs font-bold hover:bg-amber-50 cursor-pointer"
                          >
                            Decline Claim
                          </button>
                        </>
                      )}

                    {item.role === 'seller' &&
                      (item.status === 'active' ||
                        item.status === 'claimed_awaiting_payment' ||
                        item.status === 'payment_marked_sent') && (
                        <button
                          type="button"
                          disabled={busyId === item.listing_id}
                          onClick={() =>
                            void runAction(
                              item.listing_id,
                              () => cancelRebookListing(item.listing_id),
                              'Listing cancelled.'
                            )
                          }
                          className="px-3.5 py-2 rounded-xl border border-red-200 text-red-700 text-xs font-bold hover:bg-red-50 cursor-pointer"
                        >
                          Cancel Listing
                        </button>
                      )}
                  </div>
                </article>
              ))
            )}
          </div>

          <div className="space-y-3">
            <h2 className="text-sm font-extrabold text-[#051332]">Direct Transfers</h2>
            {activity.transfers.length === 0 ? (
              <p className="text-xs text-slate-500 bg-white border border-slate-200 rounded-2xl p-6">
                No direct transfers yet.
              </p>
            ) : (
              activity.transfers.map((item) => (
                <article
                  key={item.transfer_id}
                  className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 space-y-3"
                >
                  <div className="space-y-1">
                    <p className="text-[11px] font-bold uppercase tracking-wider text-[#155DFB]">
                      {item.role === 'sender' ? 'Sending' : 'Receiving'} ·{' '}
                      {formatRebookStatusLabel(item.status)}
                    </p>
                    <h3 className="text-sm font-extrabold text-[#051332]">
                      {item.facility_name} — {item.court_name}
                    </h3>
                    <p className="text-xs text-slate-600">
                      {item.booking_date} · {item.time_slot_label} ·{' '}
                      <strong>
                        {item.asking_price === 0
                          ? 'Free Gift Transfer'
                          : formatRebookCurrency(item.asking_price, item.currency)}
                      </strong>
                    </p>
                  </div>

                  {item.external_payment_note &&
                    (item.status === 'pending' ||
                      item.status === 'awaiting_payment' ||
                      item.status === 'payment_marked_sent') && (
                      <div className="rounded-xl bg-amber-50 border border-amber-200 p-3 text-xs text-amber-950">
                        {item.external_payment_note}
                      </div>
                    )}

                  <div className="flex flex-wrap items-center gap-2">
                    {item.role === 'recipient' && item.status === 'pending' && (
                      <button
                        type="button"
                        disabled={busyId === item.transfer_id}
                        onClick={() =>
                          void runAction(
                            item.transfer_id,
                            () => acceptRebookTransfer({ transferId: item.transfer_id }),
                            item.asking_price === 0
                              ? 'Transfer accepted! Check My Bookings for your new QR pass.'
                              : 'Transfer accepted. Send external payment and mark it sent.'
                          )
                        }
                        className="px-3.5 py-2 rounded-xl bg-[#155DFB] text-white text-xs font-bold cursor-pointer"
                      >
                        Accept Transfer
                      </button>
                    )}

                    {item.role === 'recipient' && item.status === 'awaiting_payment' && (
                      <>
                        <input
                          type="text"
                          placeholder="External payment ref (optional)"
                          value={extRefById[item.transfer_id] || ''}
                          onChange={(e) =>
                            setExtRefById((prev) => ({
                              ...prev,
                              [item.transfer_id]: e.target.value,
                            }))
                          }
                          className="px-3 py-1.5 rounded-xl border border-slate-300 text-xs"
                        />
                        <button
                          type="button"
                          disabled={busyId === item.transfer_id}
                          onClick={() =>
                            void runAction(
                              item.transfer_id,
                              () =>
                                markRebookTransferPaymentSent(
                                  item.transfer_id,
                                  extRefById[item.transfer_id]
                                ),
                              'Marked external payment sent.'
                            )
                          }
                          className="px-3.5 py-2 rounded-xl bg-[#155DFB] text-white text-xs font-bold cursor-pointer"
                        >
                          I Sent Payment
                        </button>
                      </>
                    )}

                    {item.role === 'sender' &&
                      (item.status === 'awaiting_payment' ||
                        item.status === 'payment_marked_sent') && (
                        <button
                          type="button"
                          disabled={busyId === item.transfer_id}
                          onClick={() =>
                            void runAction(
                              item.transfer_id,
                              () => confirmRebookTransferPayment(item.transfer_id),
                              'Payment confirmed! Entitlement transferred and QR pass rotated.'
                            )
                          }
                          className="px-3.5 py-2 rounded-xl bg-emerald-600 text-white text-xs font-bold cursor-pointer"
                        >
                          Confirm Receipt &amp; Transfer
                        </button>
                      )}

                    {(item.status === 'pending' ||
                      item.status === 'awaiting_payment' ||
                      item.status === 'payment_marked_sent') && (
                      <button
                        type="button"
                        disabled={busyId === item.transfer_id}
                        onClick={() =>
                          void runAction(
                            item.transfer_id,
                            () => cancelRebookTransfer(item.transfer_id),
                            'Transfer cancelled.'
                          )
                        }
                        className="px-3.5 py-2 rounded-xl border border-red-200 text-red-700 text-xs font-bold hover:bg-red-50 cursor-pointer"
                      >
                        Cancel Transfer
                      </button>
                    )}
                  </div>
                </article>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
};
