// ==============================================================================
// LockaCourt (AratReserve) — Step 5: Guest Details Page
// File: src/pages/book/GuestDetailsPage.tsx
// Route: /book/details
// ==============================================================================

import React, { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { UserCheck, AlertCircle, ArrowLeft, Gift } from 'lucide-react';
import { BookingPageLayout } from '../../components/booking/BookingPageLayout';
import { useCustomerBooking } from '../../context/CustomerBookingContext';
import { useSupabaseAuth } from '../../context/SupabaseAuthContext';
import { GuestEquipmentSelector, rentalLinePrice, type GuestRental } from '../../components/booking/GuestEquipmentSelector';
import { GuestCheckoutForm } from '../../components/booking/GuestCheckoutForm';
import { isMembershipBenefitsEnabled } from '../../lib/featureFlags';
import { previewBookingMembershipBenefit } from '../../lib/clubsService';
import { supabase, supabaseUrl } from '../../lib/supabaseClient';
import type { BookingBenefitPreviewResult } from '../../types/ecosystem';

export const GuestDetailsPage: React.FC = () => {
  const navigate = useNavigate();
  const bookingPriceChanged = useLocation().state?.bookingPriceChanged === true;
  const {
    inventorySource,
    rentalQuantities,
    setRentalQuantities,
    activeFacility,
    activeCourt,
    selectedDate,
    selectedStartTimeIso,
    durationMinutes,
    customerName,
    customerPhone,
    customerEmail,
    setGuestDetails,
  } = useCustomerBooking();

  const { user, isDemoSession } = useSupabaseAuth();
  const [catalog, setCatalog] = React.useState<GuestRental[]>([]);
  const [isCatalogLoading, setIsCatalogLoading] = React.useState<boolean>(false);
  const [benefitQuote, setBenefitQuote] = useState<{
    key: string;
    benefit: BookingBenefitPreviewResult | null;
  } | null>(null);

  const qaSettlementEnabled =
    import.meta.env.DEV && import.meta.env.VITE_LOCAL_QA_DISCOUNT_SETTLEMENT === 'true' &&
    ['localhost', '127.0.0.1', '[::1]'].includes(new URL(supabaseUrl || 'https://invalid.invalid').hostname);

  const showRentals =
    !qaSettlementEnabled &&
    String(import.meta.env.VITE_GUEST_RENTALS_ENABLED ?? '').trim().toLowerCase() === 'true' &&
    inventorySource === 'live';

  const benefitsPreviewEnabled =
    isMembershipBenefitsEnabled() && Boolean(user && !isDemoSession) && inventorySource === 'live';

  const hourlyCourtRate = activeCourt?.hourly_rate ?? 0;
  const baseCourtAmount = Math.round(hourlyCourtRate * (durationMinutes / 60) * 100) / 100;

  const quoteKey = benefitsPreviewEnabled && activeFacility?.id && activeCourt?.id && baseCourtAmount > 0
    ? JSON.stringify([user?.id, activeFacility.id, activeCourt.id, durationMinutes, baseCourtAmount, qaSettlementEnabled])
    : null;
  const benefitPreview = quoteKey && benefitQuote?.key === quoteKey ? benefitQuote.benefit : null;
  const quotePending = Boolean(quoteKey && benefitQuote?.key !== quoteKey);
  const quotedCourtAmountDue = benefitPreview?.live_deduction_enabled
    ? Number(benefitPreview.court_amount_due)
    : undefined;

  useEffect(() => {
    if (!quoteKey || !activeFacility?.id || !activeCourt?.id) return;
    const facilityId = activeFacility.id;
    const courtId = activeCourt.id;
    let active = true;
    const loadQuote = async () => {
      const result = await supabase?.rpc(
        qaSettlementEnabled ? 'qa_booking_discount_quote' : 'quote_booking_court_discount',
        { p_facility_id: facilityId, p_court_id: courtId, p_duration_minutes: durationMinutes }
      );
      if (result?.data && !result.error) return result.data as BookingBenefitPreviewResult;
      return previewBookingMembershipBenefit(facilityId, courtId, baseCourtAmount);
    };
    void loadQuote().then(
      (benefit) => { if (active) setBenefitQuote({ key: quoteKey, benefit }); },
      () => { if (active) setBenefitQuote({ key: quoteKey, benefit: null }); }
    );
    return () => { active = false; };
  }, [quoteKey, activeFacility?.id, activeCourt?.id, baseCourtAmount, durationMinutes, qaSettlementEnabled]);

  // If missing previous required scheduling state, redirect back to schedule
  if (!activeFacility || !activeCourt || !selectedStartTimeIso) {
    return (
      <BookingPageLayout
        currentStep={5}
        title="Guest Information"
        subtitle="Provide guest details for your court booking reservation voucher"
        backUrl="/book/schedule"
      >
        <div className="bg-white rounded-3xl border border-amber-200 p-8 text-center space-y-4 max-w-md mx-auto">
          <div className="w-12 h-12 rounded-2xl bg-amber-50 text-amber-600 flex items-center justify-center mx-auto">
            <AlertCircle className="w-6 h-6" />
          </div>
          <div className="space-y-1">
            <h3 className="text-base font-bold text-slate-900">Court Slot Required</h3>
            <p className="text-xs text-slate-500">
              Please select a court and time slot before entering guest contact details.
            </p>
          </div>
          <button
            type="button"
            onClick={() => navigate('/book/schedule')}
            className="px-5 py-2.5 rounded-xl bg-blue-600 text-white text-xs font-bold hover:bg-blue-700"
          >
            Go to Schedule Selection
          </button>
        </div>
      </BookingPageLayout>
    );
  }

  const hasUnverifiedRentals =
    showRentals &&
    !isCatalogLoading &&
    Object.entries(rentalQuantities).some(([id, quantity]) =>
      quantity > 0 && !catalog.some(item => item.id === id && item.max_per_booking >= quantity)
    );
  const rentalSubtotal = showRentals ? catalog.reduce((sum, item) =>
    sum + rentalLinePrice(item, rentalQuantities[item.id] ?? 0, durationMinutes), 0) : 0;
  const handleProceedToPayment = () => {
    if (qaSettlementEnabled || quotePending || isCatalogLoading || hasUnverifiedRentals) return;
    if (!showRentals && Object.keys(rentalQuantities).length) setRentalQuantities({});
    navigate('/book/payment', {
      state: quotedCourtAmountDue === undefined ? null : {
        acceptedBookingAmount: Math.round((quotedCourtAmountDue + rentalSubtotal) * 100) / 100,
      },
    });
  };

  return (
    <BookingPageLayout
      currentStep={5}
      title="Guest Information"
      subtitle="Pure guest checkout with zero mandatory password or account registration"
      backUrl="/book/schedule"
    >
      <div className="bg-white rounded-3xl border border-slate-200/90 p-5 sm:p-8 shadow-xs space-y-6">
        {bookingPriceChanged && (
          <p role="status" className="text-sm text-amber-800">
            The booking price changed. Review the current total before continuing.
          </p>
        )}
        {benefitPreview?.eligible && !benefitPreview.live_deduction_enabled && (
          <div
            data-testid="membership-benefit-preview-card"
            className="rounded-2xl border border-blue-200 bg-blue-50/70 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs"
          >
            <div className="flex items-start gap-2.5">
              <Gift className="w-4 h-4 text-[#155DFB] shrink-0 mt-0.5" />
              <div className="space-y-0.5">
                <p className="font-extrabold text-[#051332]">
                  Club Member Benefit Preview · {benefitPreview.club_name}
                  {benefitPreview.tier_name ? ` (${benefitPreview.tier_name})` : ''}
                </p>
                <p className="text-slate-600">
                  Best eligible single benefit: <strong>{benefitPreview.benefit_title}</strong> (−₱
                  {Number(benefitPreview.discount_amount).toFixed(2)} non-stackable preview). Standard venue checkout total remains active until live benefit settlement is enabled.
                </p>
              </div>
            </div>
            <div className="text-right shrink-0 tabular-nums">
              <p className="text-[11px] text-slate-500 line-through">
                ₱{Number(benefitPreview.base_amount).toFixed(2)}
              </p>
              <p className="text-sm font-black text-[#155DFB]">
                Preview ₱{Number(benefitPreview.preview_final_amount).toFixed(2)}
              </p>
            </div>
          </div>
        )}
        {qaSettlementEnabled && (
          <p role="status" className="text-xs text-slate-600">Payment is disabled in local QA.</p>
        )}
        <GuestCheckoutForm
          quotedCourtAmountDue={quotedCourtAmountDue}
          rentalSubtotal={rentalSubtotal}
          canProceed={!qaSettlementEnabled && !quotePending && !isCatalogLoading && !hasUnverifiedRentals}
          equipmentSelector={showRentals && (
            <>
            <GuestEquipmentSelector
              key={activeCourt.id}
              facilityId={activeFacility.id}
              court={activeCourt}
              currency={activeFacility.currency || '₱'}
              durationMinutes={durationMinutes}
              quantities={rentalQuantities}
              onChange={setRentalQuantities}
              onCatalog={setCatalog}
              onLoadingChange={setIsCatalogLoading}
            />
            {hasUnverifiedRentals && (
              <div role="status" className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900">
                Some previously selected equipment is unavailable for this booking.
                <button type="button" className="ml-2 font-bold underline" onClick={() => setRentalQuantities({})}>
                  Clear equipment selection
                </button>
              </div>
            )}
            </>
          )}
          facility={activeFacility}
          court={activeCourt}
          selectedDate={selectedDate}
          startTimeIso={selectedStartTimeIso}
          durationMinutes={durationMinutes}
          customerName={customerName}
          onNameChange={(name) => setGuestDetails(name, customerPhone, customerEmail)}
          customerPhone={customerPhone}
          onPhoneChange={(phone) => setGuestDetails(customerName, phone, customerEmail)}
          customerEmail={customerEmail}
          onEmailChange={(email) => setGuestDetails(customerName, customerPhone, email)}
          onProceedToPayment={handleProceedToPayment}
          onBack={() => navigate('/book/schedule')}
        />
      </div>
    </BookingPageLayout>
  );
};
