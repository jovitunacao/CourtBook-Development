import React, { useState, useEffect } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  Search,
  Mail,
  KeyRound,
  Copy,
  Check,
  AlertCircle,
  Loader2,
  ShieldCheck,
  Clock,
  XCircle,
  Calendar,
  MapPin,
  ArrowLeft,
  QrCode,
  RefreshCw,
} from 'lucide-react';
import {
  verifyPublicBookingPaymentStatus,
  requestBookingRecoveryOtp,
  verifyBookingRecoveryOtp,
  type VerifyBookingPaymentStatusResult,
  type RecoveredBookingItem,
} from '../lib/supabaseClient';
import { BookingConfirmationCard } from '../components/booking/BookingConfirmationCard';
import type { CustomerConfirmationDetails } from '../types/customerBooking';

type RecoveryTab = 'reference' | 'otp';

function statusBadgeStyle(status: string): { label: string; className: string } {
  const s = status.toLowerCase();
  if (s === 'confirmed' || s === 'captured') {
    return {
      label: 'Confirmed',
      className: 'bg-emerald-50 text-emerald-700 border-emerald-200',
    };
  }
  if (s === 'processing') {
    return {
      label: 'Verifying Payment',
      className: 'bg-blue-50 text-blue-700 border-blue-200',
    };
  }
  if (s === 'pending') {
    return {
      label: 'Pending Payment',
      className: 'bg-amber-50 text-amber-700 border-amber-200',
    };
  }
  if (s === 'cancelled' || s === 'refunded') {
    return {
      label: s === 'refunded' ? 'Refunded' : 'Cancelled',
      className: 'bg-slate-100 text-slate-700 border-slate-200',
    };
  }
  if (s === 'expired') {
    return {
      label: 'Expired',
      className: 'bg-slate-100 text-slate-600 border-slate-200',
    };
  }
  return {
    label: 'Payment Failed',
    className: 'bg-red-50 text-red-700 border-red-200',
  };
}

function toConfirmationDetails(
  item: VerifyBookingPaymentStatusResult | RecoveredBookingItem,
  contactFallback: string
): CustomerConfirmationDetails {
  const isEmail = contactFallback.includes('@');
  return {
    reservationId: item.reservation_id || '',
    referenceCode: item.reference_code || '',
    facilityName: item.facility_name || 'Sports Facility',
    facilityAddress: item.facility_address || '',
    courtName: item.court_name || 'Court',
    sportType: item.sport_type || 'Court Sport',
    bookingDate: item.booking_date || '',
    timeSlotLabel: item.time_slot_label || '',
    durationMinutes: Number(item.duration_minutes || 60),
    totalPrice: Number(item.total_price || 0),
    courtTotal: item.court_total !== undefined ? Number(item.court_total) : undefined,
    rentalTotal: item.rental_total !== undefined ? Number(item.rental_total) : undefined,
    rentalItems: item.rental_items,
    currency: item.currency || '₱',
    customerName: item.customer_name || 'Guest Player',
    customerEmail: isEmail ? contactFallback : undefined,
    customerPhone: !isEmail ? contactFallback : undefined,
    confirmedAt: item.confirmed_at || '',
    qrPassToken: item.qr_pass_token || null,
    passStatus: item.pass_status || null,
    checkedInAt: item.checked_in_at || null,
    reservationStatus: item.reservation_status || item.status,
    paymentStatus: item.payment_status,
    isDemo: false,
  };
}

export const FindBookingPage: React.FC = () => {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();

  const initialRef = (searchParams.get('ref') || '').trim().toUpperCase();
  const initialMode: RecoveryTab = searchParams.get('mode') === 'otp' ? 'otp' : 'reference';

  const [activeTab, setActiveTab] = useState<RecoveryTab>(initialMode);

  // Reference + Contact lookup state
  const [refCode, setRefCode] = useState(initialRef);
  const [contact, setContact] = useState('');
  const [lookupLoading, setLookupLoading] = useState(false);
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [lookupResult, setLookupResult] = useState<VerifyBookingPaymentStatusResult | null>(null);

  // Email OTP recovery state
  const [otpEmail, setOtpEmail] = useState('');
  const [otpCode, setOtpCode] = useState('');
  const [otpStep, setOtpStep] = useState<'email' | 'code' | 'results'>('email');
  const [otpNotice, setOtpNotice] = useState<string | null>(null);
  const [otpError, setOtpError] = useState<string | null>(null);
  const [otpLoading, setOtpLoading] = useState(false);
  const [recoveredBookings, setRecoveredBookings] = useState<RecoveredBookingItem[]>([]);
  const [selectedBookingRef, setSelectedBookingRef] = useState<string | null>(null);

  const [copiedCode, setCopiedCode] = useState<string | null>(null);

  useEffect(() => {
    const qpRef = (searchParams.get('ref') || '').trim().toUpperCase();
    if (qpRef && !refCode) setRefCode(qpRef);
  }, [searchParams, refCode]);

  const handleCopyCode = async (code: string) => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(code);
      }
      setCopiedCode(code);
      setTimeout(() => setCopiedCode((prev) => (prev === code ? null : prev)), 2000);
    } catch {
      // Clipboard unavailable
    }
  };

  const handleReferenceLookup = async (e: React.FormEvent) => {
    e.preventDefault();
    setLookupError(null);
    setLookupResult(null);

    const trimmedRef = refCode.trim().toUpperCase();
    const trimmedContact = contact.trim();

    if (!trimmedRef || !trimmedContact) {
      setLookupError('Enter both your booking reference code and the email or phone number used when booking.');
      return;
    }

    setLookupLoading(true);
    try {
      const result = await verifyPublicBookingPaymentStatus({
        reference_code: trimmedRef,
        customer_phone_or_email: trimmedContact,
      });

      if (!result.reference_code && result.error) {
        setLookupError(result.error);
        return;
      }

      setLookupResult(result);
    } finally {
      setLookupLoading(false);
    }
  };

  const handleRequestOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    setOtpError(null);
    setOtpNotice(null);

    const trimmedEmail = otpEmail.trim().toLowerCase();
    if (!trimmedEmail || !trimmedEmail.includes('@')) {
      setOtpError('Please enter a valid email address.');
      return;
    }

    setOtpLoading(true);
    try {
      const res = await requestBookingRecoveryOtp(trimmedEmail);
      if (!res.success) {
        setOtpError(res.error || 'Unable to send verification code right now.');
        return;
      }
      setOtpNotice(
        res.message ||
          'If bookings exist for that email address, a 6-digit verification code has been sent.'
      );
      setOtpStep('code');
    } finally {
      setOtpLoading(false);
    }
  };

  const handleVerifyOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    setOtpError(null);

    const cleanOtp = otpCode.replace(/\D/g, '').slice(0, 6);
    if (cleanOtp.length !== 6) {
      setOtpError('Enter the 6-digit verification code sent to your email.');
      return;
    }

    setOtpLoading(true);
    try {
      const res = await verifyBookingRecoveryOtp(otpEmail.trim().toLowerCase(), cleanOtp);
      if (!res.success) {
        setOtpError(res.error || 'Invalid or expired verification code.');
        return;
      }
      setRecoveredBookings(res.bookings);
      const firstConfirmed = res.bookings.find((b) => b.verified && b.status === 'confirmed');
      setSelectedBookingRef(firstConfirmed?.reference_code || res.bookings[0]?.reference_code || null);
      setOtpStep('results');
    } finally {
      setOtpLoading(false);
    }
  };

  const renderNonConfirmedSummary = (
    item: VerifyBookingPaymentStatusResult | RecoveredBookingItem
  ) => {
    const badge = statusBadgeStyle(item.status);
    const cur = item.currency === 'PHP' ? '₱' : item.currency || '₱';
    const rentals = item.rental_items || [];
    const rentalTotal =
      item.rental_total !== undefined
        ? Number(item.rental_total)
        : rentals.reduce((sum, r) => sum + Number(r.line_total || 0), 0);
    const totalPrice = Number(item.total_price || 0);
    const courtTotal =
      item.court_total !== undefined
        ? Number(item.court_total)
        : Math.max(0, Math.round((totalPrice - rentalTotal) * 100) / 100);

    return (
      <div className="bg-white border border-slate-200 rounded-3xl p-6 shadow-sm space-y-5 max-w-xl mx-auto">
        <div className="flex flex-wrap items-start justify-between gap-3 pb-4 border-b border-slate-100">
          <div>
            <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
              Booking Reference
            </p>
            <div className="flex items-center gap-2 mt-0.5">
              <span className="text-xl font-black font-mono text-[#051332]">
                {item.reference_code}
              </span>
              {item.reference_code && (
                <button
                  type="button"
                  onClick={() => handleCopyCode(item.reference_code!)}
                  className="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer"
                >
                  {copiedCode === item.reference_code ? (
                    <>
                      <Check className="w-3 h-3 text-emerald-600" />
                      <span>Copied</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3 h-3" />
                      <span>Copy</span>
                    </>
                  )}
                </button>
              )}
            </div>
          </div>
          <span className={`px-3 py-1 rounded-lg border text-xs font-bold ${badge.className}`}>
            {badge.label}
          </span>
        </div>

        <div className="flex items-start gap-3 p-3.5 rounded-2xl bg-slate-50 border border-slate-200/80 text-xs text-slate-600">
          {item.status === 'pending' || item.status === 'processing' ? (
            <Clock className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
          ) : (
            <XCircle className="w-4 h-4 text-slate-500 shrink-0 mt-0.5" />
          )}
          <div className="space-y-0.5">
            <p className="font-bold text-slate-800">
              Reservation Status: {(item.reservation_status || item.status).toUpperCase()} · Payment:{' '}
              {(item.payment_status || 'pending').toUpperCase()}
            </p>
            <p>
              Digital QR passes are only issued once payment is authoritatively verified and the reservation is confirmed.
            </p>
          </div>
        </div>

        <div className="space-y-2 text-xs">
          <p className="text-[10px] font-bold uppercase tracking-wider text-blue-600">
            {item.sport_type || 'Court Sport'}
          </p>
          <h3 className="text-base font-extrabold text-slate-900">
            {item.facility_name || 'Sports Facility'}
          </h3>
          <p className="text-slate-600 font-medium">{item.court_name}</p>
          <div className="flex flex-wrap gap-4 pt-1 text-slate-600">
            <span className="inline-flex items-center gap-1.5">
              <Calendar className="w-3.5 h-3.5 text-blue-600" />
              {item.booking_date} · {item.time_slot_label} ({item.duration_minutes || 60} mins)
            </span>
            {item.facility_address && (
              <span className="inline-flex items-center gap-1.5">
                <MapPin className="w-3.5 h-3.5 text-blue-600" />
                {item.facility_address}
              </span>
            )}
          </div>
        </div>

        <div className="pt-3 border-t border-slate-100 space-y-1.5 text-xs">
          {rentals.length > 0 && (
            <>
              <div className="flex items-center justify-between text-slate-600 font-semibold">
                <span>Court Rental</span>
                <span>{cur}{courtTotal.toLocaleString('en-PH', { minimumFractionDigits: 2 })}</span>
              </div>
              <div className="flex items-center justify-between text-slate-600 font-semibold">
                <span>Equipment Rental</span>
                <span>{cur}{rentalTotal.toLocaleString('en-PH', { minimumFractionDigits: 2 })}</span>
              </div>
              <div className="pl-2 border-l-2 border-slate-200 space-y-1">
                {rentals.map((r) => (
                  <div
                    key={r.equipment_item_id || r.name}
                    className="flex items-center justify-between text-[11px] text-slate-500"
                  >
                    <span>{r.quantity} × {r.name}</span>
                    <span>{cur}{Number(r.line_total).toLocaleString('en-PH', { minimumFractionDigits: 2 })}</span>
                  </div>
                ))}
              </div>
            </>
          )}
          <div className="flex items-center justify-between pt-2">
            <span className="font-bold text-slate-500">Total Amount</span>
            <span className="text-base font-black text-slate-900">
              {cur}{totalPrice.toLocaleString('en-PH', { minimumFractionDigits: 2 })}
            </span>
          </div>
        </div>

        {(item.status === 'pending' || item.status === 'processing') && activeTab === 'reference' && (
          <button
            type="button"
            onClick={(ev) => handleReferenceLookup(ev as unknown as React.FormEvent)}
            disabled={lookupLoading}
            className="w-full py-2.5 px-4 rounded-xl bg-[#155DFB] hover:bg-[#104ad6] text-white text-xs font-bold inline-flex items-center justify-center gap-2 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${lookupLoading ? 'animate-spin' : ''}`} />
            <span>Check Status Again</span>
          </button>
        )}
      </div>
    );
  };

  return (
    <div className="min-h-[calc(100vh-140px)] bg-[#F5F7FA] py-10 sm:py-14 px-4 sm:px-6 lg:px-8">
      <div className="max-w-3xl mx-auto space-y-8">
        {/* Header */}
        <div className="no-print text-center space-y-3">
          <p className="text-xs font-bold uppercase tracking-wider text-[#155DFB]">
            LockACourt Booking Recovery
          </p>
          <h1 className="text-2xl sm:text-4xl font-extrabold tracking-tight text-[#051332]">
            Find My Booking
          </h1>
          <p className="text-sm sm:text-base text-slate-600 max-w-xl mx-auto">
            Retrieve your reservation details, payment breakdown, and digital QR check-in pass using your reference number or email verification code.
          </p>
        </div>

        {/* Mode Switcher */}
        <div className="no-print max-w-xl mx-auto bg-white border border-slate-200 rounded-2xl p-1.5 grid grid-cols-2 gap-1.5 shadow-xs">
          <button
            type="button"
            data-testid="tab-reference-lookup"
            onClick={() => {
              setActiveTab('reference');
              setOtpError(null);
            }}
            className={`py-2.5 px-3 rounded-xl text-xs sm:text-sm font-bold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer ${
              activeTab === 'reference'
                ? 'bg-[#051332] text-white shadow-xs'
                : 'text-slate-600 hover:bg-slate-50'
            }`}
          >
            <Search className="w-4 h-4" />
            <span>Reference &amp; Contact</span>
          </button>
          <button
            type="button"
            data-testid="tab-email-otp"
            onClick={() => {
              setActiveTab('otp');
              setLookupError(null);
            }}
            className={`py-2.5 px-3 rounded-xl text-xs sm:text-sm font-bold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer ${
              activeTab === 'otp'
                ? 'bg-[#051332] text-white shadow-xs'
                : 'text-slate-600 hover:bg-slate-50'
            }`}
          >
            <Mail className="w-4 h-4" />
            <span>Forgot Reference</span>
          </button>
        </div>

        {/* TAB 1: Reference & Contact Lookup */}
        {activeTab === 'reference' && (
          <div className="space-y-6">
            <form
              onSubmit={handleReferenceLookup}
              className="no-print max-w-xl mx-auto bg-white border border-slate-200 rounded-3xl p-6 sm:p-7 shadow-sm space-y-4"
            >
              <div className="space-y-1.5">
                <label
                  htmlFor="find-booking-ref"
                  className="block text-xs font-bold text-slate-700"
                >
                  Booking Reference Number
                </label>
                <input
                  id="find-booking-ref"
                  type="text"
                  value={refCode}
                  onChange={(e) => setRefCode(e.target.value.toUpperCase())}
                  placeholder="e.g. CB-12345"
                  autoComplete="off"
                  className="w-full px-4 py-3 rounded-xl border border-slate-200 text-sm font-mono font-bold text-slate-900 placeholder:font-sans placeholder:font-normal placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#155DFB]/30 focus:border-[#155DFB]"
                />
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="find-booking-contact"
                  className="block text-xs font-bold text-slate-700"
                >
                  Booking Email or Phone Number
                </label>
                <input
                  id="find-booking-contact"
                  type="text"
                  value={contact}
                  onChange={(e) => setContact(e.target.value)}
                  placeholder="you@example.com or 0917 123 4567"
                  className="w-full px-4 py-3 rounded-xl border border-slate-200 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#155DFB]/30 focus:border-[#155DFB]"
                />
              </div>

              {lookupError && (
                <div className="p-3.5 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs font-medium flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{lookupError}</span>
                </div>
              )}

              <button
                type="submit"
                disabled={lookupLoading}
                data-testid="submit-reference-lookup"
                className="w-full py-3.5 px-5 rounded-xl bg-[#155DFB] hover:bg-[#104ad6] disabled:opacity-60 text-white text-sm font-bold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer"
              >
                {lookupLoading ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Verifying Booking...</span>
                  </>
                ) : (
                  <>
                    <ShieldCheck className="w-4 h-4" />
                    <span>Retrieve Booking &amp; QR Pass</span>
                  </>
                )}
              </button>

              <p className="text-[11px] text-slate-500 text-center">
                Works anytime — even after your checkout session or temporary link expires.
              </p>
            </form>

            {lookupResult &&
              (lookupResult.verified && lookupResult.status === 'confirmed' ? (
                <BookingConfirmationCard
                  details={toConfirmationDetails(lookupResult, contact.trim())}
                  onBookAnother={() => navigate('/book/sport')}
                  onDone={() => navigate('/book/venues')}
                />
              ) : (
                renderNonConfirmedSummary(lookupResult)
              ))}
          </div>
        )}

        {/* TAB 2: Email OTP Recovery */}
        {activeTab === 'otp' && (
          <div className="space-y-6">
            {otpStep === 'email' && (
              <form
                onSubmit={handleRequestOtp}
                className="no-print max-w-xl mx-auto bg-white border border-slate-200 rounded-3xl p-6 sm:p-7 shadow-sm space-y-4"
              >
                <div className="space-y-1">
                  <h2 className="text-base font-extrabold text-[#051332]">
                    Recover Bookings by Email
                  </h2>
                  <p className="text-xs text-slate-600">
                    Enter the email address used during checkout. We will send a single-use 6-digit verification code valid for 10 minutes.
                  </p>
                </div>

                <div className="space-y-1.5">
                  <label
                    htmlFor="otp-recovery-email"
                    className="block text-xs font-bold text-slate-700"
                  >
                    Booking Email Address
                  </label>
                  <input
                    id="otp-recovery-email"
                    type="email"
                    value={otpEmail}
                    onChange={(e) => setOtpEmail(e.target.value)}
                    placeholder="you@example.com"
                    className="w-full px-4 py-3 rounded-xl border border-slate-200 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#155DFB]/30 focus:border-[#155DFB]"
                  />
                </div>

                {otpError && (
                  <div className="p-3.5 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs font-medium flex items-start gap-2">
                    <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                    <span>{otpError}</span>
                  </div>
                )}

                <button
                  type="submit"
                  disabled={otpLoading}
                  data-testid="request-otp-btn"
                  className="w-full py-3.5 px-5 rounded-xl bg-[#155DFB] hover:bg-[#104ad6] disabled:opacity-60 text-white text-sm font-bold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer"
                >
                  {otpLoading ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>Sending Code...</span>
                    </>
                  ) : (
                    <>
                      <Mail className="w-4 h-4" />
                      <span>Send 6-Digit Recovery Code</span>
                    </>
                  )}
                </button>
              </form>
            )}

            {otpStep === 'code' && (
              <form
                onSubmit={handleVerifyOtp}
                className="no-print max-w-xl mx-auto bg-white border border-slate-200 rounded-3xl p-6 sm:p-7 shadow-sm space-y-4"
              >
                <div className="p-3.5 rounded-xl bg-blue-50 border border-blue-200 text-blue-800 text-xs leading-relaxed">
                  {otpNotice ||
                    'If bookings exist for that email address, a 6-digit verification code has been sent.'}
                </div>

                <div className="space-y-1.5">
                  <label
                    htmlFor="otp-recovery-code"
                    className="block text-xs font-bold text-slate-700"
                  >
                    6-Digit Verification Code
                  </label>
                  <input
                    id="otp-recovery-code"
                    type="text"
                    inputMode="numeric"
                    maxLength={6}
                    value={otpCode}
                    onChange={(e) => setOtpCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    placeholder="000000"
                    className="w-full px-4 py-3 rounded-xl border border-slate-200 text-center text-2xl font-mono font-black tracking-[0.4em] text-slate-900 placeholder:text-slate-300 focus:outline-none focus:ring-2 focus:ring-[#155DFB]/30 focus:border-[#155DFB]"
                  />
                </div>

                {otpError && (
                  <div className="p-3.5 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs font-medium flex items-start gap-2">
                    <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                    <span>{otpError}</span>
                  </div>
                )}

                <button
                  type="submit"
                  disabled={otpLoading}
                  data-testid="verify-otp-btn"
                  className="w-full py-3.5 px-5 rounded-xl bg-[#155DFB] hover:bg-[#104ad6] disabled:opacity-60 text-white text-sm font-bold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer"
                >
                  {otpLoading ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>Verifying Code...</span>
                    </>
                  ) : (
                    <>
                      <KeyRound className="w-4 h-4" />
                      <span>Verify &amp; View My Bookings</span>
                    </>
                  )}
                </button>

                <div className="flex items-center justify-between text-xs pt-1">
                  <button
                    type="button"
                    onClick={() => {
                      setOtpStep('email');
                      setOtpCode('');
                      setOtpError(null);
                    }}
                    className="text-slate-600 hover:text-slate-900 font-semibold inline-flex items-center gap-1 cursor-pointer"
                  >
                    <ArrowLeft className="w-3.5 h-3.5" />
                    <span>Use another email</span>
                  </button>
                  <button
                    type="button"
                    disabled={otpLoading}
                    onClick={(ev) => handleRequestOtp(ev as unknown as React.FormEvent)}
                    className="text-[#155DFB] hover:underline font-semibold cursor-pointer"
                  >
                    Resend code
                  </button>
                </div>
              </form>
            )}

            {otpStep === 'results' && (
              <div className="space-y-6">
                <div className="no-print max-w-xl mx-auto flex items-center justify-between gap-3">
                  <div>
                    <h2 className="text-base font-extrabold text-[#051332]">
                      Recovered Bookings ({recoveredBookings.length})
                    </h2>
                    <p className="text-xs text-slate-500">{otpEmail.trim().toLowerCase()}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setOtpStep('email');
                      setOtpCode('');
                      setRecoveredBookings([]);
                      setSelectedBookingRef(null);
                    }}
                    className="px-3 py-1.5 rounded-xl bg-white border border-slate-200 hover:bg-slate-50 text-xs font-bold text-slate-700 cursor-pointer"
                  >
                    New Search
                  </button>
                </div>

                {recoveredBookings.length === 0 ? (
                  <div className="max-w-xl mx-auto bg-white border border-slate-200 rounded-3xl p-8 text-center space-y-2 shadow-sm">
                    <p className="text-sm font-bold text-slate-800">No bookings found for this email.</p>
                    <p className="text-xs text-slate-500">
                      If you booked using a phone number only, switch to Reference &amp; Contact lookup.
                    </p>
                  </div>
                ) : (
                  <>
                    {recoveredBookings.length > 1 && (
                      <div className="no-print max-w-xl mx-auto space-y-2">
                        {recoveredBookings.map((b) => {
                          const badge = statusBadgeStyle(b.status);
                          const isSelected = selectedBookingRef === b.reference_code;
                          return (
                            <div
                              key={b.reservation_id || b.reference_code}
                              onClick={() => setSelectedBookingRef(b.reference_code)}
                              role="button"
                              tabIndex={0}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter' || e.key === ' ') {
                                  e.preventDefault();
                                  setSelectedBookingRef(b.reference_code);
                                }
                              }}
                              className={`w-full text-left p-4 rounded-2xl border transition-colors cursor-pointer flex items-center justify-between gap-3 ${
                                isSelected
                                  ? 'bg-white border-[#155DFB] ring-2 ring-[#155DFB]/15 shadow-xs'
                                  : 'bg-white border-slate-200 hover:border-slate-300'
                              }`}
                            >
                              <div className="min-w-0">
                                <div className="flex items-center gap-2">
                                  <span className="font-mono font-black text-sm text-[#051332]">
                                    {b.reference_code}
                                  </span>
                                  {b.qr_pass_token && (
                                    <QrCode className="w-3.5 h-3.5 text-[#155DFB]" />
                                  )}
                                </div>
                                <p className="text-xs font-semibold text-slate-700 truncate">
                                  {b.facility_name} · {b.court_name}
                                </p>
                                <p className="text-[11px] text-slate-500">
                                  {b.booking_date} · {b.time_slot_label}
                                </p>
                              </div>
                              <div className="flex items-center gap-2 shrink-0">
                                <span
                                  className={`px-2.5 py-1 rounded-lg border text-[11px] font-bold ${badge.className}`}
                                >
                                  {badge.label}
                                </span>
                                <button
                                  type="button"
                                  onClick={(ev) => {
                                    ev.stopPropagation();
                                    handleCopyCode(b.reference_code);
                                  }}
                                  className="p-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-600 cursor-pointer"
                                  aria-label={`Copy reference ${b.reference_code}`}
                                >
                                  {copiedCode === b.reference_code ? (
                                    <Check className="w-3.5 h-3.5 text-emerald-600" />
                                  ) : (
                                    <Copy className="w-3.5 h-3.5" />
                                  )}
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}

                    {(() => {
                      const activeItem =
                        recoveredBookings.find((b) => b.reference_code === selectedBookingRef) ||
                        recoveredBookings[0];
                      if (!activeItem) return null;
                      return activeItem.verified && activeItem.status === 'confirmed' ? (
                        <BookingConfirmationCard
                          details={toConfirmationDetails(activeItem, otpEmail.trim().toLowerCase())}
                          onBookAnother={() => navigate('/book/sport')}
                          onDone={() => navigate('/book/venues')}
                        />
                      ) : (
                        renderNonConfirmedSummary(activeItem)
                      );
                    })()}
                  </>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
