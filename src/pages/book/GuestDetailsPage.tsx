// ==============================================================================
// LockaCourt (AratReserve) — Step 5: Guest Details Page
// File: src/pages/book/GuestDetailsPage.tsx
// Route: /book/details
// ==============================================================================

import React from 'react';
import { useNavigate } from 'react-router-dom';
import { UserCheck, AlertCircle, ArrowLeft } from 'lucide-react';
import { BookingPageLayout } from '../../components/booking/BookingPageLayout';
import { useCustomerBooking } from '../../context/CustomerBookingContext';
import { GuestEquipmentSelector, rentalLinePrice, type GuestRental } from '../../components/booking/GuestEquipmentSelector';
import { GuestCheckoutForm } from '../../components/booking/GuestCheckoutForm';

export const GuestDetailsPage: React.FC = () => {
  const navigate = useNavigate();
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

  const [catalog, setCatalog] = React.useState<GuestRental[]>([]);
  const [isCatalogLoading, setIsCatalogLoading] = React.useState<boolean>(false);
  const showRentals =
    String(import.meta.env.VITE_GUEST_RENTALS_ENABLED ?? '').trim().toLowerCase() === 'true' &&
    inventorySource === 'live';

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
  const handleProceedToPayment = () => {
    if (isCatalogLoading || hasUnverifiedRentals) return;
    if (!showRentals && Object.keys(rentalQuantities).length) setRentalQuantities({});
    navigate('/book/payment');
  };

  return (
    <BookingPageLayout
      currentStep={5}
      title="Guest Information"
      subtitle="Pure guest checkout with zero mandatory password or account registration"
      backUrl="/book/schedule"
    >
      <div className="bg-white rounded-3xl border border-slate-200/90 p-5 sm:p-8 shadow-xs">
        <GuestCheckoutForm
          rentalSubtotal={showRentals ? catalog.reduce((sum, item) =>
            sum + rentalLinePrice(item, rentalQuantities[item.id] ?? 0, durationMinutes), 0) : 0}
          canProceed={!isCatalogLoading && !hasUnverifiedRentals}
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
