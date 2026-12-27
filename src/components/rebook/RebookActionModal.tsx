import React, { useMemo, useState } from 'react';
import {
  ArrowLeftRight,
  Check,
  Copy,
  Info,
  Loader2,
  ShieldCheck,
  Tag,
  X,
} from 'lucide-react';
import type { PlayerBookingSummary } from '../../types/ecosystem';
import type { RebookBookingState } from '../../types/rebook';
import {
  REBOOK_EXTERNAL_PAYMENT_NOTICE,
  buildRebookTransferLink,
  computeMaxResalePrice,
  createDirectRebookTransfer,
  createRebookListing,
  formatRebookCurrency,
} from '../../lib/rebookService';

export type RebookActionMode = 'resale' | 'transfer';

interface RebookActionModalProps {
  booking: PlayerBookingSummary;
  bookingState?: RebookBookingState | null;
  initialMode: RebookActionMode;
  onClose: () => void;
  onCompleted: (message: string) => void;
}

export const RebookActionModal: React.FC<RebookActionModalProps> = ({
  booking,
  bookingState,
  initialMode,
  onClose,
  onCompleted,
}) => {
  const [mode, setMode] = useState<RebookActionMode>(initialMode);
  const maxMarkup = bookingState?.max_resale_markup_percent ?? 0;
  const maxPrice = useMemo(
    () => computeMaxResalePrice(booking.price, maxMarkup),
    [booking.price, maxMarkup]
  );

  const [askingPrice, setAskingPrice] = useState<string>(
    initialMode === 'transfer' ? '0' : String(booking.price)
  );
  const [paymentMethodHint, setPaymentMethodHint] = useState<string>('GCash / Maya');
  const [externalPaymentNote, setExternalPaymentNote] = useState<string>('');
  const [notes, setNotes] = useState<string>('');
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [createdToken, setCreatedToken] = useState<string | null>(null);
  const [copied, setCopied] = useState<boolean>(false);

  const transfersAllowed = bookingState ? bookingState.transfers_enabled : true;
  const resaleAllowed = bookingState ? bookingState.resale_enabled : true;

  const transferLink = useMemo(
    () => (createdToken ? buildRebookTransferLink(createdToken) : ''),
    [createdToken]
  );

  const handleCopy = async () => {
    if (!transferLink) return;
    try {
      await navigator.clipboard.writeText(transferLink);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const numericPrice = Number(askingPrice);

    if (!Number.isFinite(numericPrice)) {
      setError('Enter a valid amount.');
      return;
    }
    if (mode === 'resale' && numericPrice <= 0) {
      setError('Resale asking price must be greater than zero.');
      return;
    }
    if (mode === 'transfer' && numericPrice < 0) {
      setError('Transfer amount cannot be negative.');
      return;
    }
    if (numericPrice > maxPrice) {
      setError(
        `Amount exceeds this venue's limit (${formatRebookCurrency(maxPrice, booking.currency)} max).`
      );
      return;
    }

    setSubmitting(true);
    try {
      if (mode === 'resale') {
        const res = await createRebookListing({
          reservationId: booking.reservation_id,
          askingPrice: numericPrice,
          paymentMethodHint,
          externalPaymentNote,
          sellerNotes: notes,
        });
        if (res.error) {
          setError(res.error);
          return;
        }
        onCompleted('Resale listing published on LockACourt Rebook.');
        onClose();
      } else {
        const res = await createDirectRebookTransfer({
          reservationId: booking.reservation_id,
          askingPrice: numericPrice,
          paymentMethodHint: numericPrice > 0 ? paymentMethodHint : undefined,
          externalPaymentNote: numericPrice > 0 ? externalPaymentNote : undefined,
          note: notes,
        });
        if (res.error) {
          setError(res.error);
          return;
        }
        if (res.transferToken) {
          setCreatedToken(res.transferToken);
        } else {
          onCompleted('Direct booking transfer created.');
          onClose();
        }
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-[#051332]/60 backdrop-blur-[2px] flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="rebook-modal-title"
      data-testid="rebook-action-modal"
    >
      <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl max-w-lg w-full overflow-hidden max-h-[92vh] flex flex-col">
        <div className="px-5 py-4 bg-[#051332] text-white flex items-center justify-between gap-3 shrink-0">
          <div>
            <p className="text-[11px] font-bold uppercase tracking-wider text-[#38BDF8]">
              LockACourt Rebook
            </p>
            <h2 id="rebook-modal-title" className="text-base font-extrabold">
              {createdToken
                ? 'One-Time Transfer Link Ready'
                : mode === 'resale'
                  ? 'List Booking for Resale'
                  : 'Create Direct Transfer'}
            </h2>
          </div>
          <button
            type="button"
            onClick={() => {
              if (createdToken) {
                onCompleted('Transfer link created. Share it privately with the recipient.');
              }
              onClose();
            }}
            aria-label="Close modal"
            className="p-2 rounded-xl text-slate-300 hover:text-white hover:bg-white/10 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 overflow-y-auto space-y-4">
          <div className="rounded-xl bg-[#F5F7FA] border border-slate-200 p-3.5 text-xs space-y-1">
            <p className="font-extrabold text-[#051332]">
              {booking.facility_name} — {booking.court_name}
            </p>
            <p className="text-slate-600">
              {booking.booking_date} · {booking.time_slot_label} ({booking.duration_minutes} mins) ·{' '}
              <strong className="tabular-nums">
                {formatRebookCurrency(booking.price, booking.currency)}
              </strong>{' '}
              paid
            </p>
            <p className="text-[11px] text-slate-500">
              Ref: <span className="font-mono font-bold">{booking.reference_code}</span>
            </p>
          </div>

          {createdToken ? (
            <div className="space-y-4" data-testid="rebook-transfer-token-panel">
              <div className="rounded-xl bg-emerald-50 border border-emerald-200 p-4 text-xs text-emerald-950 space-y-1.5">
                <div className="flex items-center gap-1.5 font-extrabold">
                  <ShieldCheck className="w-4 h-4 text-emerald-700" />
                  <span>Single-use encrypted link generated</span>
                </div>
                <p className="leading-relaxed">
                  For security, this link is shown <strong>only once</strong>. Only its cryptographic hash is stored in the database. When the recipient accepts (and external payment is confirmed, if any), your old QR pass will be revoked and they will receive a brand-new QR pass.
                </p>
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-bold text-[#051332]">Shareable Transfer Link</label>
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    readOnly
                    value={transferLink}
                    className="flex-1 min-w-0 px-3 py-2.5 rounded-xl border border-slate-300 bg-slate-50 font-mono text-[11px] text-[#051332]"
                  />
                  <button
                    type="button"
                    onClick={() => void handleCopy()}
                    className="px-3.5 py-2.5 rounded-xl bg-[#155DFB] hover:bg-[#104ad6] text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer shrink-0"
                  >
                    {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                    <span>{copied ? 'Copied' : 'Copy'}</span>
                  </button>
                </div>
              </div>

              <button
                type="button"
                onClick={() => {
                  onCompleted('Transfer link created. Share it privately with the recipient.');
                  onClose();
                }}
                className="w-full py-2.5 rounded-xl bg-[#051332] hover:bg-slate-800 text-white text-xs font-bold cursor-pointer"
              >
                Done
              </button>
            </div>
          ) : (
            <form onSubmit={handleSubmit} className="space-y-4">
              {transfersAllowed && resaleAllowed && (
                <div className="grid grid-cols-2 gap-2 p-1 rounded-xl bg-slate-100">
                  <button
                    type="button"
                    onClick={() => {
                      setMode('transfer');
                      setAskingPrice('0');
                      setError(null);
                    }}
                    className={`py-2 px-3 rounded-lg text-xs font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer ${
                      mode === 'transfer'
                        ? 'bg-white text-[#051332] shadow-sm'
                        : 'text-slate-600 hover:text-[#051332]'
                    }`}
                  >
                    <ArrowLeftRight className="w-3.5 h-3.5" />
                    <span>Direct Transfer</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMode('resale');
                      setAskingPrice(String(booking.price));
                      setError(null);
                    }}
                    className={`py-2 px-3 rounded-lg text-xs font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer ${
                      mode === 'resale'
                        ? 'bg-white text-[#051332] shadow-sm'
                        : 'text-slate-600 hover:text-[#051332]'
                    }`}
                  >
                    <Tag className="w-3.5 h-3.5" />
                    <span>Public Resale</span>
                  </button>
                </div>
              )}

              <div
                data-testid="rebook-external-payment-notice"
                className="rounded-xl bg-blue-50 border border-blue-200 p-3 text-[11px] text-blue-950 flex items-start gap-2 leading-relaxed"
              >
                <Info className="w-4 h-4 text-[#155DFB] shrink-0 mt-0.5" />
                <span>{REBOOK_EXTERNAL_PAYMENT_NOTICE}</span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label htmlFor="rebook-price" className="text-xs font-bold text-[#051332]">
                    {mode === 'transfer' ? 'Amount (0 for Free Gift)' : 'Asking Price'}
                  </label>
                  <input
                    id="rebook-price"
                    type="number"
                    min={mode === 'transfer' ? 0 : 1}
                    max={maxPrice}
                    step="0.01"
                    required
                    value={askingPrice}
                    onChange={(e) => setAskingPrice(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs font-bold tabular-nums focus:outline-none focus:ring-2 focus:ring-[#155DFB]"
                  />
                  <p className="text-[10px] text-slate-500">
                    Venue max: {formatRebookCurrency(maxPrice, booking.currency)}{' '}
                    {maxMarkup === 0 ? '(face value)' : `(+${maxMarkup}%)`}
                  </p>
                </div>

                {(mode === 'resale' || Number(askingPrice) > 0) && (
                  <div className="space-y-1">
                    <label htmlFor="rebook-method" className="text-xs font-bold text-[#051332]">
                      External Payment Method
                    </label>
                    <select
                      id="rebook-method"
                      value={paymentMethodHint}
                      onChange={(e) => setPaymentMethodHint(e.target.value)}
                      className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs font-semibold bg-white focus:outline-none focus:ring-2 focus:ring-[#155DFB]"
                    >
                      <option value="GCash / Maya">GCash / Maya</option>
                      <option value="GCash">GCash</option>
                      <option value="Maya">Maya</option>
                      <option value="Bank Transfer (InstaPay / PESONet)">
                        Bank Transfer (InstaPay / PESONet)
                      </option>
                      <option value="Cash in Person">Cash in Person</option>
                    </select>
                  </div>
                )}
              </div>

              {(mode === 'resale' || Number(askingPrice) > 0) && (
                <div className="space-y-1">
                  <label htmlFor="rebook-pay-note" className="text-xs font-bold text-[#051332]">
                    Private Payment Instructions (shared only after buyer claims)
                  </label>
                  <textarea
                    id="rebook-pay-note"
                    rows={2}
                    maxLength={400}
                    value={externalPaymentNote}
                    onChange={(e) => setExternalPaymentNote(e.target.value)}
                    placeholder="e.g., Send to GCash 09XX-XXX-XXXX (Name) and share the reference number."
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs focus:outline-none focus:ring-2 focus:ring-[#155DFB]"
                  />
                  <p className="text-[10px] text-slate-500">
                    Never shown publicly. Revealed only to the player who claims your booking.
                  </p>
                </div>
              )}

              <div className="space-y-1">
                <label htmlFor="rebook-note" className="text-xs font-bold text-[#051332]">
                  Public Slot Note (optional, no personal contact details)
                </label>
                <input
                  id="rebook-note"
                  type="text"
                  maxLength={300}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="e.g., Schedule conflict — covered court near entrance."
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs focus:outline-none focus:ring-2 focus:ring-[#155DFB]"
                />
              </div>

              {error && (
                <p className="rounded-xl bg-red-50 border border-red-200 px-3 py-2 text-xs font-semibold text-red-700">
                  {error}
                </p>
              )}

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={onClose}
                  className="px-4 py-2 rounded-xl border border-slate-200 bg-white text-xs font-bold text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-4 py-2 rounded-xl bg-[#155DFB] hover:bg-[#104ad6] text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
                >
                  {submitting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>
                    {mode === 'resale' ? 'Publish Listing' : 'Generate Transfer Link'}
                  </span>
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
};
