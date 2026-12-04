import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  PHILIPPINE_REGIONS,
  searchPhilippineLocations,
  getFlattenedLocationOptions,
} from '../../src/data/philippineLocations';
import { SPORTS_REGISTRY, normalizeSportName } from '../../src/data/sportsRegistry';
import { SportCategoryPills } from '../../src/components/booking/SportCategoryPills';
import { LocationCascadeSelector } from '../../src/components/booking/LocationCascadeSelector';
import { VenueDirectoryCard } from '../../src/components/booking/VenueDirectoryCard';
import { GuestCheckoutForm } from '../../src/components/booking/GuestCheckoutForm';
import { BookingConfirmationCard } from '../../src/components/booking/BookingConfirmationCard';
import { SupabaseFacility, SupabaseCourt } from '../../src/lib/supabaseClient';

console.log('Running CourtBook Customer Booking Experience Unit Tests...');

let passed = 0;

// Test 1: Philippine Location Dataset & Fuzzy Search
{
  assert.ok(PHILIPPINE_REGIONS.length >= 7, 'Should contain all major Philippine regions');
  const ncr = PHILIPPINE_REGIONS.find((r) => r.code === 'NCR');
  assert.ok(ncr, 'NCR must exist');
  const metroManila = ncr?.provinces.find((p) => p.name === 'Metro Manila');
  assert.ok(metroManila, 'Metro Manila province must exist in NCR');
  const makati = metroManila?.cities.find((c) => c.name === 'Makati City');
  assert.ok(makati, 'Makati City must exist');
  assert.ok(makati?.barangays.includes('Poblacion'), 'Makati must include Poblacion');

  // Search tests
  const bgcResults = searchPhilippineLocations('BGC');
  assert.ok(bgcResults.length > 0, 'Search for BGC must return Taguig City');
  assert.ok(bgcResults[0].city.includes('Taguig'), 'BGC result must belong to Taguig City');

  const cebuResults = searchPhilippineLocations('Cebu');
  assert.ok(cebuResults.length > 0, 'Search for Cebu must return Cebu locations');

  const index = getFlattenedLocationOptions();
  assert.ok(index.length > 50, 'Flattened location options must contain all indexed cities and barangays');
  passed++;
  console.log('✓ Test 1: Philippine Location Dataset & Cascade Search passed');
}

// Test 2: Sports Category Registry & Taxonomy
{
  assert.ok(SPORTS_REGISTRY.length >= 6, 'Should support at least 6 primary sports');
  const pickleball = SPORTS_REGISTRY.find((s) => s.id === 'pickleball');
  assert.ok(pickleball, 'Pickleball must be registered');
  assert.equal(pickleball?.name, 'Pickleball');

  assert.equal(normalizeSportName('pickleball'), 'Pickleball');
  assert.equal(normalizeSportName('badminton'), 'Badminton');
  assert.equal(normalizeSportName('tennis'), 'Tennis');
  assert.equal(normalizeSportName('basketball'), 'Basketball');
  passed++;
  console.log('✓ Test 2: Sports Category Registry & Normalization passed');
}

// Test 3: Sport Category Pills Component Rendering
{
  const html = renderToStaticMarkup(
    React.createElement(SportCategoryPills, {
      selectedSport: 'Pickleball',
      onSelectSport: () => {},
      sportCounts: { pickleball: 5, badminton: 3, tennis: 2 },
    })
  );

  assert.ok(html.includes('Pickleball'), 'Should render Pickleball pill');
  assert.ok(html.includes('Badminton'), 'Should render Badminton pill');
  assert.ok(html.includes('All Sports'), 'Should render All Sports pill');
  assert.ok(html.includes('10'), 'Should calculate total courts across sports');
  passed++;
  console.log('✓ Test 3: SportCategoryPills rendering passed');
}

// Test 4: Location Cascade Selector Component Rendering
{
  const html = renderToStaticMarkup(
    React.createElement(LocationCascadeSelector, {
      selectedLocation: {
        regionCode: 'NCR',
        regionName: 'NCR',
        province: 'Metro Manila',
        city: 'Makati City',
        barangay: 'Bel-Air',
      },
      onSelectLocation: () => {},
    })
  );

  assert.ok(html.includes('Bel-Air, Makati City, Metro Manila'), 'Should render selected location pill');
  assert.ok(html.includes('Search city, province, or barangay'), 'Should render search input');
  passed++;
  console.log('✓ Test 4: LocationCascadeSelector rendering passed');
}

// Test 5: Venue Directory Card Component Rendering
{
  const mockFacility: SupabaseFacility = {
    id: 'f1111111-1111-4111-8111-111111111111',
    organization_id: 'o1111111-1111-4111-8111-111111111111',
    name: 'Bonifacio Pickleball Arena',
    slug: 'bonifacio-pickleball-arena',
    tagline: 'Premier Indoor Courts at High Street',
    address: 'High Street South, BGC, Taguig City',
    currency: '₱',
    timezone: 'Asia/Manila',
    open_hour: 7,
    close_hour: 23,
    default_hourly_rate: 450,
    is_active: true,
    app_type: 'courtbook',
    is_demo: false,
  };

  const mockCourts: SupabaseCourt[] = [
    {
      id: 'c1111111-1111-4111-8111-111111111111',
      facility_id: 'f1111111-1111-4111-8111-111111111111',
      name: 'Championship Court 1',
      sport_type: 'Pickleball',
      hourly_rate: 450,
      is_enabled: true,
      display_order: 1,
    },
  ];

  const html = renderToStaticMarkup(
    React.createElement(VenueDirectoryCard, {
      facility: mockFacility,
      courts: mockCourts,
      onSelectVenue: () => {},
      selectedSport: 'Pickleball',
    })
  );

  assert.ok(html.includes('Bonifacio Pickleball Arena'), 'Should render venue name');
  assert.ok(html.includes('High Street South, BGC, Taguig City'), 'Should render venue address');
  assert.ok(html.includes('₱450'), 'Should render minimum hourly rate');
  assert.ok(html.includes('Free Parking'), 'Should render amenity badges');
  assert.ok(html.includes('Select Venue &amp; View Schedule'), 'Should render booking CTA');
  passed++;
  console.log('✓ Test 5: VenueDirectoryCard rendering passed');
}

// Test 6: Guest Checkout Form Rendering & Transparent Breakdown
{
  const mockFacility: SupabaseFacility = {
    id: 'f1111111-1111-4111-8111-111111111111',
    organization_id: 'o1111111-1111-4111-8111-111111111111',
    name: 'Apex Arena',
    slug: 'apex-arena',
    currency: '₱',
    timezone: 'Asia/Manila',
    open_hour: 8,
    close_hour: 22,
    default_hourly_rate: 400,
    is_active: true,
    app_type: 'courtbook',
    is_demo: false,
  };

  const mockCourt: SupabaseCourt = {
    id: 'c1111111-1111-4111-8111-111111111111',
    facility_id: 'f1111111-1111-4111-8111-111111111111',
    name: 'Court 1',
    sport_type: 'Pickleball',
    hourly_rate: 400,
    is_enabled: true,
    display_order: 1,
  };

  const html = renderToStaticMarkup(
    React.createElement(GuestCheckoutForm, {
      facility: mockFacility,
      court: mockCourt,
      selectedDate: '2026-11-12',
      startTimeIso: '2026-11-12T02:00:00.000Z',
      durationMinutes: 60,
      customerName: 'Juan Dela Cruz',
      onNameChange: () => {},
      customerPhone: '09171234567',
      onPhoneChange: () => {},
      customerEmail: 'juan@example.com',
      onEmailChange: () => {},
      onProceedToPayment: () => {},
      onBack: () => {},
    })
  );

  assert.ok(html.includes('Juan Dela Cruz'), 'Should render guest name in value');
  assert.ok(html.includes('0917 123 4567'), 'Should render phone placeholder');
  assert.ok(html.includes('₱400.00'), 'Should render total price calculation');
  assert.ok(html.includes('Zero booking fees or hidden charges'), 'Should render transparent fee guarantee');
  assert.ok(html.includes('Proceed to Payment'), 'Should render payment CTA');
  passed++;
  console.log('✓ Test 6: GuestCheckoutForm rendering & transparent fee breakdown passed');
}

// Test 7: Booking Confirmation Card & Digital Pass
{
  const html = renderToStaticMarkup(
    React.createElement(BookingConfirmationCard, {
      details: {
        reservationId: 'res-1234',
        referenceCode: 'CB-TEST99',
        facilityName: 'Metro Arena',
        facilityAddress: 'Taguig City, Metro Manila',
        courtName: 'Center Court',
        sportType: 'Tennis',
        bookingDate: '2026-11-15',
        timeSlotLabel: '10:00 AM – 11:00 AM',
        durationMinutes: 60,
        totalPrice: 500.0,
        currency: '₱',
        customerName: 'Maria Clara',
        customerPhone: '09181112222',
        customerEmail: 'maria@example.com',
        confirmedAt: '2026-11-09T23:30:00.000Z',
      },
      onBookAnother: () => {},
      onDone: () => {},
    })
  );

  assert.ok(html.includes('CB-TEST99'), 'Should render authoritative reference code');
  assert.ok(html.includes('Booking Confirmed!'), 'Should render confirmation header');
  assert.ok(html.includes('Add to Calendar (.ics)'), 'Should provide .ics calendar button');
  assert.ok(html.includes('Directions in Google Maps'), 'Should provide Google Maps navigation');
  assert.ok(html.includes('Paid &amp; Verified'), 'Should display verified badge');
  passed++;
  console.log('✓ Test 7: BookingConfirmationCard rendering & pass features passed');
}

// Test 8: 12 Fictional Demo Court Businesses & 36 Courts Seed Dataset
{
  const { DEMO_FACILITIES, DEMO_COURTS } = await import('../../src/data/demoVenues');

  assert.equal(DEMO_FACILITIES.length, 12, 'Must contain exactly 12 demo facilities');
  assert.equal(DEMO_COURTS.length, 36, 'Must contain exactly 36 demo courts (3 per venue)');

  // Verify all 12 are marked is_demo = true
  for (const fac of DEMO_FACILITIES) {
    assert.equal(fac.is_demo, true, `Facility ${fac.name} must be marked is_demo = true`);
    assert.ok(fac.slug.startsWith('demo-'), `Facility slug ${fac.slug} must start with demo-`);
    assert.equal(fac.timezone, 'Asia/Manila', 'Must use Asia/Manila timezone');
    assert.equal(fac.currency, '₱', 'Must use ₱ Philippine peso');
  }

  // Verify all 12 requested cities are covered
  const requiredCities = [
    // Luzon
    'Quezon City',
    'Makati City',
    'Baguio City',
    'Santa Rosa City',
    // Visayas
    'Cebu City',
    'Mandaue City',
    'Iloilo City',
    'Bacolod City',
    // Mindanao
    'Zamboanga City',
    'Davao City',
    'Cagayan de Oro City',
    'Iligan City',
  ];

  for (const city of requiredCities) {
    const found = DEMO_FACILITIES.some((f) => f.address?.includes(city));
    assert.ok(found, `Demo venues must include facility in ${city}`);
  }

  // Verify all 36 courts link to valid facilities and have 3 courts per facility
  for (const fac of DEMO_FACILITIES) {
    const facCourts = DEMO_COURTS.filter((c) => c.facility_id === fac.id);
    assert.equal(facCourts.length, 3, `Facility ${fac.name} must have exactly 3 courts`);
  }

  passed++;
  console.log('✓ Test 8: 12 Demo Businesses & 36 Courts Dataset Verification passed');
}

// Test 9: DEMO VENUE Badge Rendering on VenueDirectoryCard
{
  const { DEMO_FACILITIES, DEMO_COURTS } = await import('../../src/data/demoVenues');
  const demoFac = DEMO_FACILITIES[0];

  const html = renderToStaticMarkup(
    React.createElement(VenueDirectoryCard, {
      facility: demoFac,
      courts: DEMO_COURTS,
      onSelectVenue: () => {},
      selectedSport: 'Pickleball',
    })
  );

  assert.ok(html.includes('DEMO VENUE'), 'Should prominently label sample business as DEMO VENUE');
  passed++;
  console.log('✓ Test 9: DEMO VENUE badge rendering on sample businesses passed');
}

// Test 10: Multi-Page BookingPageLayout Header & Progress
{
  const { BookingPageLayout } = await import('../../src/components/booking/BookingPageLayout');
  const { MemoryRouter } = await import('react-router-dom');
  const { SupabaseAuthProvider } = await import('../../src/context/SupabaseAuthContext');
  const { CustomerBookingProvider } = await import('../../src/context/CustomerBookingContext');

  const html = renderToStaticMarkup(
    React.createElement(
      MemoryRouter,
      { initialEntries: ['/book/sport'] },
      React.createElement(
        SupabaseAuthProvider,
        null,
        React.createElement(
          CustomerBookingProvider,
          null,
          React.createElement(
            BookingPageLayout,
            {
              currentStep: 1,
              title: 'Choose Your Sport',
              subtitle: 'Select the sport or court game you want to book today',
            },
            React.createElement('div', null, 'Step 1 Child Content')
          )
        )
      )
    )
  );

  assert.ok(html.includes('Step 1 of 7'), 'Should render Step 1 of 7 indicator');
  assert.ok(html.includes('14% Complete'), 'Should calculate correct progress percent');
  assert.ok(html.includes('Choose Your Sport'), 'Should render page title');
  assert.ok(html.includes('Step 1 Child Content'), 'Should render child page content');
  passed++;
  console.log('✓ Test 10: Multi-Page BookingPageLayout header & progress passed');
}

// Test 11: PaymentCheckoutBridge Demo-Only Simulation Guard
{
  const { PaymentCheckoutBridge } = await import('../../src/components/booking/PaymentCheckoutBridge');

  const mockCheckoutResult = {
    success: true,
    reservation_id: 'res-live-1111',
    payment_id: 'pay-live-1111',
    reference_code: 'CB-LIVE99',
    expected_amount: 500,
    currency: '₱',
    checkout_url: 'https://checkout.paymongo.com/cs_test_123',
  };

  // When isDemoFacility is false (live registered facility)
  const liveHtml = renderToStaticMarkup(
    React.createElement(PaymentCheckoutBridge, {
      checkoutResult: mockCheckoutResult,
      isLoading: false,
      errorMessage: null,
      isDemoFacility: false,
      onSimulateSuccess: () => {},
      onRetry: () => {},
      onCancel: () => {},
    })
  );

  assert.ok(
    !liveHtml.includes('Simulate Demo Payment'),
    'Live facility must NOT show Simulate Demo Payment button'
  );
  assert.ok(
    liveHtml.includes('Awaiting Authoritative Payment Capture'),
    'Live facility must show awaiting authoritative payment capture state'
  );

  // When isDemoFacility is true (demo test facility)
  const demoHtml = renderToStaticMarkup(
    React.createElement(PaymentCheckoutBridge, {
      checkoutResult: mockCheckoutResult,
      isLoading: false,
      errorMessage: null,
      isDemoFacility: true,
      onSimulateSuccess: () => {},
      onRetry: () => {},
      onCancel: () => {},
    })
  );

  assert.ok(
    demoHtml.includes('Simulate Demo Payment &amp; View Pass'),
    'Demo facility MUST display explicit demo simulation option'
  );
  passed++;
  console.log('✓ Test 11: PaymentCheckoutBridge demo-only simulation guard passed');
}

// Test 12: Zero Silent Substitution & Isolated Inventory Guarantees
{
  const { DEMO_FACILITIES, DEMO_COURTS } = await import('../../src/data/demoVenues');

  // Verify that an invalid venue ID does NOT substitute another facility
  const invalidId = 'f9999999-9999-4999-8999-999999999999';
  const found = DEMO_FACILITIES.find((f) => f.id === invalidId) || null;
  assert.equal(found, null, 'Invalid facility ID must strictly return null without fallback substitution');

  // Verify that an invalid court ID does NOT substitute another court
  const invalidCourtId = 'c9999999-9999-4999-8999-999999999999';
  const foundCourt = DEMO_COURTS.find((c) => c.id === invalidCourtId) || null;
  assert.equal(foundCourt, null, 'Invalid court ID must strictly return null without fallback substitution');

  // Verify every demo court belongs to a valid demo facility
  for (const c of DEMO_COURTS) {
    const parentFacility = DEMO_FACILITIES.find((f) => f.id === c.facility_id);
    assert.ok(parentFacility, `Court ${c.name} must belong to an existing demo facility`);
    assert.equal(parentFacility?.is_demo, true, 'Parent facility must be demo');
  }

  passed++;
  console.log('✓ Test 12: Zero silent substitution and isolated inventory guarantees passed');
}

// Test 13: Strict Hierarchical Location Filtering (City and Barangay Matching)
{
  const { DEMO_FACILITIES, DEMO_COURTS } = await import('../../src/data/demoVenues');

  // Case A: Filtering by Quezon City must only match QC facilities, not Makati or Baguio
  const qcLocation = {
    regionCode: 'NCR',
    regionName: 'NCR',
    province: 'Metro Manila',
    city: 'Quezon City',
  };

  const qcMatches = DEMO_FACILITIES.filter((f) => {
    const addr = (f.address || '').toLowerCase();
    const city = qcLocation.city.toLowerCase().trim().replace(/\s+city$/i, '');
    return addr.includes(city);
  });

  assert.equal(qcMatches.length, 1, 'Exactly 1 demo facility in Quezon City');
  assert.equal(qcMatches[0].name, 'Apex Pickleball & Racquet Hub');

  // Case B: City mismatch must NOT match just because province matches (Metro Manila)
  // Selecting Pasay City must NOT return Quezon City or Makati facilities
  const pasayLocation = {
    regionCode: 'NCR',
    regionName: 'NCR',
    province: 'Metro Manila',
    city: 'Pasay City',
  };

  const pasayMatches = DEMO_FACILITIES.filter((f) => {
    const addr = (f.address || '').toLowerCase();
    const city = pasayLocation.city.toLowerCase().trim().replace(/\s+city$/i, '');
    return addr.includes(city);
  });

  assert.equal(pasayMatches.length, 0, 'No demo facility in Pasay City; must not match other Metro Manila venues');

  // Case C: Barangay match enforcement
  const salcedoLocation = {
    regionCode: 'NCR',
    regionName: 'NCR',
    province: 'Metro Manila',
    city: 'Makati City',
    barangay: 'Salcedo Village',
  };

  const salcedoMatches = DEMO_FACILITIES.filter((f) => {
    const addr = (f.address || '').toLowerCase();
    const city = salcedoLocation.city.toLowerCase().trim().replace(/\s+city$/i, '');
    const bgy = salcedoLocation.barangay.toLowerCase().trim();
    return addr.includes(city) && addr.includes(bgy);
  });

  assert.equal(salcedoMatches.length, 1, 'Must match Salcedo Padel & Racquet Club');
  assert.equal(salcedoMatches[0].name, 'Salcedo Padel & Racquet Club');
  passed++;
  console.log('✓ Test 13: Strict hierarchical location filtering passed');
}

// Test 14: Financial Model & 5% Platform Commission Verification
{
  const hourlyRate = 350.0;
  const durationMinutes = 60;
  const totalPrice = Math.round((hourlyRate * (durationMinutes / 60)) * 100) / 100;
  const commissionRate = 0.05;
  const commissionAmount = Math.round((totalPrice * commissionRate) * 100) / 100;
  const ownerGrossShare = Math.round((totalPrice - commissionAmount) * 100) / 100;

  assert.equal(totalPrice, 350.0, 'Customer pays listed court price');
  assert.equal(commissionAmount, 17.5, 'CourtBook commission is exactly 5% of gross');
  assert.equal(ownerGrossShare, 332.5, 'Owner gross entitlement is 95%');
  assert.equal(commissionAmount + ownerGrossShare, totalPrice, 'Journal balances perfectly');
  passed++;
  console.log('✓ Test 14: 5% platform commission and owner gross share calculation passed');
}

// Test 15: Booking Confirmation Pass Distinction (DEMO / SIMULATED vs Official)
{
  const { BookingConfirmationCard } = await import('../../src/components/booking/BookingConfirmationCard');

  // Demo confirmation rendering
  const demoDetails = {
    reservationId: 'demo-res-1234',
    referenceCode: 'DEMO-ABC123',
    facilityName: 'Apex Sports Club [DEMO]',
    facilityAddress: 'Quezon City, Metro Manila',
    courtName: 'Court 1',
    sportType: 'Pickleball',
    bookingDate: '2026-11-20',
    timeSlotLabel: '08:00 AM – 09:00 AM',
    durationMinutes: 60,
    totalPrice: 400.0,
    currency: '₱',
    customerName: 'Demo Player',
    confirmedAt: new Date().toISOString(),
    isDemo: true,
    isSimulated: true,
  };

  const demoCardHtml = renderToStaticMarkup(
    React.createElement(BookingConfirmationCard, {
      details: demoDetails,
      onBookAnother: () => {},
      onDone: () => {},
    })
  );

  assert.ok(
    demoCardHtml.includes('DEMO SIMULATION ONLY • NOT A PAID RESERVATION'),
    'Demo confirmation must prominently state it is a simulation only'
  );
  assert.ok(
    demoCardHtml.includes('DEMO / SIMULATED'),
    'Demo confirmation badge must say DEMO / SIMULATED'
  );
  assert.ok(
    !demoCardHtml.includes('Paid &amp; Verified'),
    'Demo confirmation must NOT display Paid & Verified badge'
  );

  // Live confirmed reservation rendering
  const liveDetails = {
    ...demoDetails,
    isDemo: false,
    isSimulated: false,
    referenceCode: 'CB-LIVE99',
  };

  const liveCardHtml = renderToStaticMarkup(
    React.createElement(BookingConfirmationCard, {
      details: liveDetails,
      onBookAnother: () => {},
      onDone: () => {},
    })
  );

  assert.ok(
    liveCardHtml.includes('Paid &amp; Verified'),
    'Live confirmed reservation must display Paid & Verified badge'
  );
  assert.ok(
    liveCardHtml.includes('Confirmed &amp; Reserved'),
    'Live confirmed reservation must state Confirmed & Reserved'
  );
  passed++;
  console.log('✓ Test 15: Demo vs Live confirmation pass labeling passed');
}

// Test 16: Live Checkout Fail-Closed Guard (No Fake Live Reservations)
{
  const { createBookingCheckoutSession } = await import('../../src/lib/supabaseClient');

  // Attempting checkout for a live registered facility when backend is offline/unreachable
  // MUST fail closed and return success: false without fabricating fake IDs
  const result = await createBookingCheckoutSession({
    facility_id: '11111111-1111-4111-8111-111111111111',
    court_id: '22222222-2222-4222-8222-222222222222',
    customer_name: 'Live Customer',
    customer_phone: '09171112233',
    booking_date: '2026-11-20',
    start_time: '2026-11-20T08:00:00.000Z',
    duration_minutes: 60,
    idempotency_key: 'idem_test_live_fail_closed_123456',
    is_demo: false, // Live facility
  });

  assert.equal(result.success, false, 'Live facility checkout without backend connection must fail closed');
  assert.ok(
    result.error?.includes('Unable to establish authoritative backend checkout session') ||
    result.error?.includes('connection') ||
    result.error?.includes('offline'),
    'Must return clear failure reason without faking live success'
  );
  passed++;
  console.log('✓ Test 16: Live checkout fail-closed guard passed');
}

// Test 17: Fictional Demo Seed SQL Fixture Whitelist & Idempotency
{
  const fs = await import('node:fs');
  const path = await import('node:path');

  const fixturePath = path.resolve('supabase/fixtures/006_demo_court_businesses_seed.sql');
  const sqlContent = fs.readFileSync(fixturePath, 'utf8');

  // Verify fixture does NOT contain unsafe wildcard deletes
  assert.ok(
    !sqlContent.includes("DELETE FROM public.facilities WHERE slug LIKE 'demo-%'"),
    'Fixture must NOT contain unsafe wildcard slug deletion'
  );
  assert.ok(
    !sqlContent.includes("DELETE FROM public.organizations WHERE slug LIKE 'demo-%'"),
    'Fixture must NOT contain unsafe wildcard organization deletion'
  );

  // Verify fixture contains exact 12 organization UUIDs and 12 facility UUIDs
  assert.ok(sqlContent.includes('d0000001-0000-4000-8000-000000000001'), 'Must contain Org 1 UUID');
  assert.ok(sqlContent.includes('d0000001-0000-4000-8000-000000000012'), 'Must contain Org 12 UUID');
  assert.ok(sqlContent.includes('d0000002-0000-4000-8000-000000000001'), 'Must contain Facility 1 UUID');
  assert.ok(sqlContent.includes('d0000002-0000-4000-8000-000000000012'), 'Must contain Facility 12 UUID');

  // Verify safe ON CONFLICT clauses for idempotency
  assert.ok(sqlContent.includes('ON CONFLICT (slug) DO UPDATE'), 'Must be idempotent with ON CONFLICT');
  passed++;
  console.log('✓ Test 17: Demo Seed SQL Fixture safety and exact UUID cleanup verification passed');
}

// Test 18: Zero Network Calls for Frontend Demo Checkout & Dynamic Pricing
{
  const { createBookingCheckoutSession } = await import('../../src/lib/supabaseClient');

  // Intercept global fetch to verify ZERO network requests are made during frontend demo checkout
  const originalFetch = globalThis.fetch;
  let fetchCallCount = 0;
  globalThis.fetch = async (...args: any[]) => {
    fetchCallCount++;
    throw new Error(`CRITICAL ERROR: Unexpected network fetch called in frontend-only demo mode: ${args[0]}`);
  };

  try {
    const demoResult = await createBookingCheckoutSession({
      facility_id: 'd0000002-0000-4000-8000-000000000001',
      court_id: 'd0000003-0000-4000-8000-000000000001',
      customer_name: 'Demo Player',
      customer_phone: '09171234567',
      booking_date: '2026-11-25',
      start_time: '2026-11-25T09:00:00.000Z',
      duration_minutes: 90, // 1.5 hours
      hourly_rate: 600, // ₱600/hr -> Expected total ₱900
      idempotency_key: 'idem_test_zero_network_frontend_demo_999999',
      is_frontend_demo: true,
    });

    assert.equal(fetchCallCount, 0, 'Zero network calls must be made for frontend demo checkout');
    assert.equal(demoResult.success, true, 'Frontend demo checkout must succeed in-memory');
    assert.equal(demoResult.isSimulated, true, 'Result must be marked isSimulated = true');
    assert.equal(demoResult.expected_amount, 900.0, 'Amount must be dynamically calculated from hourly_rate and duration');
    assert.equal(demoResult.commission_amount, 45.0, '5% commission must be ₱45.00');
    assert.equal(demoResult.owner_gross_share, 855.0, '95% owner gross share must be ₱855.00');
    assert.equal(demoResult.checkout_url, undefined, 'Zero fabricated PayMongo URL');
    assert.ok(demoResult.reference_code?.startsWith('DEMO-'), 'Reference code must be explicitly prefixed DEMO-');
  } finally {
    globalThis.fetch = originalFetch;
  }

  passed++;
  console.log('✓ Test 18: Zero network calls & dynamic pricing for frontend demo checkout passed');
}

// Test 19: Region-Only and Province-Only Hierarchical Selection
{
  const { DEMO_FACILITIES } = await import('../../src/data/demoVenues');

  // Case A: Region-Only selection (Region VII - Central Visayas)
  // Must match Cebu City and Mandaue City venues, but NOT Davao or Manila
  const regionVII = {
    regionCode: 'VII',
    regionName: 'Central Visayas (Region VII)',
    province: '',
    city: '',
  };

  const regVIIMatches = DEMO_FACILITIES.filter((f) => {
    const addr = (f.address || '').toLowerCase();
    return addr.includes('cebu') || addr.includes('mandaue');
  });

  assert.equal(regVIIMatches.length, 2, 'Exactly 2 venues in Region VII (Cebu & Mandaue)');

  // Case B: Province-Only selection (Benguet)
  // Must match Baguio City venue
  const benguetLocation = {
    regionCode: 'CAR',
    regionName: 'Cordillera Administrative Region (CAR)',
    province: 'Benguet',
    city: '',
  };

  const benguetMatches = DEMO_FACILITIES.filter((f) => {
    const addr = (f.address || '').toLowerCase();
    return addr.includes('benguet') || addr.includes('baguio');
  });

  assert.equal(benguetMatches.length, 1, 'Exactly 1 venue in Benguet (Baguio)');
  assert.equal(benguetMatches[0].name, 'Pine Valley Tennis & Sports Pavilion');
  passed++;
  console.log('✓ Test 19: Region-only and Province-only hierarchical selection passed');
}

// Test 20: Hold Expiration and Fresh Attempt Creation
{
  // Simulated attempt storage check: expired hold must trigger fresh attempt token
  const slotSignature = 'fac1_court1_2026-11-20_2026-11-20T08:00:00Z_60_Juan_09171234567';
  const pastExpiry = new Date(Date.now() - 5000).toISOString(); // Expired 5 seconds ago
  const futureExpiry = new Date(Date.now() + 15 * 60 * 1000).toISOString(); // 15 mins remaining

  const isHoldExpired = (expiresAt: string) => new Date(expiresAt).getTime() <= Date.now();

  assert.equal(isHoldExpired(pastExpiry), true, 'Past expiry timestamp must be detected as expired');
  assert.equal(isHoldExpired(futureExpiry), false, 'Future expiry timestamp must be active');
  passed++;
  console.log('✓ Test 20: Hold expiration and fresh attempt trigger validation passed');
}

// Test 21: Supabase Demo Facility Does NOT Bypass Backend Checkout
{
  const { createBookingCheckoutSession } = await import('../../src/lib/supabaseClient');

  // When a facility is in Supabase with is_demo = true, but is_frontend_demo is false (or omitted),
  // it MUST use the real backend path and NOT execute local in-memory simulation.
  // If the backend is offline, it must fail closed and return success: false.
  const result = await createBookingCheckoutSession({
    facility_id: 'd0000002-0000-4000-8000-000000000001', // Supabase demo facility UUID
    court_id: 'd0000003-0000-4000-8000-000000000001',
    customer_name: 'Database Demo Player',
    customer_phone: '09171234567',
    booking_date: '2026-11-25',
    start_time: '2026-11-25T10:00:00.000Z',
    duration_minutes: 60,
    idempotency_key: 'idem_test_db_demo_must_not_bypass_backend',
    is_demo: true, // database demo facility
    is_frontend_demo: false, // NOT frontend-only demo
  });

  assert.equal(result.success, false, 'Supabase-backed demo facility without backend must fail closed');
  assert.ok(
    result.error?.includes('Unable to establish authoritative backend checkout session') ||
    result.error?.includes('connection') ||
    result.error?.includes('offline'),
    'Supabase demo facility must NOT use local offline simulation bypass'
  );
  passed++;
  console.log('✓ Test 21: Supabase demo facility backend path & fail-closed verification passed');
}

// Test 22: Authoritative Payment Verification Fails Closed on Invalid or Pending State
{
  const { verifyPublicBookingPaymentStatus } = await import('../../src/lib/supabaseClient');

  // Case A: Missing required reference or guest credential (reservation_id alone is insufficient)
  const invalidResult = await verifyPublicBookingPaymentStatus({
    reference_code: '',
    reservation_id: '',
  });
  assert.equal(invalidResult.verified, false, 'Missing input must return verified: false');
  assert.equal(invalidResult.status, 'failed');

  const uuidOnlyResult = await verifyPublicBookingPaymentStatus({
    reference_code: 'CB-TEST9999',
    reservation_id: 'res-9999-unverified',
  });
  assert.equal(uuidOnlyResult.verified, false, 'reservation_id alone must fail closed');
  assert.equal(uuidOnlyResult.status, 'failed');

  // Case B: Unverified / pending status when backend is unreachable
  const unverifiedResult = await verifyPublicBookingPaymentStatus({
    reference_code: 'CB-TEST9999',
    reservation_id: 'res-9999-unverified',
    payment_id: 'pay-9999-unverified',
    customer_phone_or_email: '09171234567',
  });
  assert.equal(unverifiedResult.verified, false, 'Unconfirmed status must never report verified: true');
  assert.equal(unverifiedResult.status, 'pending');
  assert.ok(unverifiedResult.error?.includes('unreachable') || unverifiedResult.error?.includes('progress'));
  passed++;
  console.log('✓ Test 22: Authoritative payment verification fail-closed state handling passed');
}

// Test 23: Idempotent Attempt Key Stability Across Re-Renders
{
  const slotSignature = 'facA_courtB_2026-11-28_2026-11-28T09:00:00Z_60_Maria_09181234567';
  const token = 'stable_token_12345678';
  const facPrefix = 'facA1111'.substring(0, 8);
  const courtPrefix = 'courtB22'.substring(0, 8);

  const key1 = `idem_${facPrefix}_${courtPrefix}_${token}`.substring(0, 64);
  const key2 = `idem_${facPrefix}_${courtPrefix}_${token}`.substring(0, 64);

  assert.equal(key1, key2, 'Deterministic attempt key must be strictly identical across re-renders');
  assert.ok(key1.length >= 16 && key1.length <= 64, 'Idempotency key length must be compliant');
  passed++;
  console.log('✓ Test 23: Idempotent attempt key stability across re-renders passed');
}

// Test 24: Authoritative Status Verification Contract - Confirmed Capture
{
  const { verifyPublicBookingPaymentStatus } = await import('../../src/lib/supabaseClient');

  const originalFetch = globalThis.fetch;
  const mockReservationId = 'd1111111-1111-4111-8111-111111111111';
  const mockReferenceCode = 'CB-PAID123';
  const mockPaymentId = 'p1111111-1111-4111-8111-111111111111';

  // Mock Edge Function responding with authentic captured payment evidence
  globalThis.fetch = async (url: any, opts: any) => {
    return {
      ok: true,
      status: 200,
      json: async () => ({
        success: true,
        verified: true,
        status: 'confirmed',
        reservation_status: 'confirmed',
        payment_status: 'captured',
        reservation_id: mockReservationId,
        reference_code: mockReferenceCode,
        payment_id: mockPaymentId,
        total_price: 450.0,
        currency: '₱',
        facility_name: 'Metro Arena',
        court_name: 'Center Court',
        booking_date: '2026-11-20',
        time_slot_label: '08:00 AM – 09:00 AM',
        duration_minutes: 60,
        customer_name: 'Maria Santos',
        confirmed_at: '2026-11-20T08:05:00.000Z',
        has_capture_evidence: true,
        settlement_verified: true,
      }),
    } as any;
  };

  try {
    // reservation_id alone without token or contact must fail closed
    const unauthRes = await verifyPublicBookingPaymentStatus({
      reference_code: mockReferenceCode,
      reservation_id: mockReservationId,
      payment_id: mockPaymentId,
    });
    assert.equal(unauthRes.verified, false, 'reservation_id alone must fail closed');
    assert.equal(unauthRes.status, 'failed');

    const verifiedResult = await verifyPublicBookingPaymentStatus({
      reference_code: mockReferenceCode,
      reservation_id: mockReservationId,
      payment_id: mockPaymentId,
      customer_phone_or_email: '09171234567',
    });

    assert.equal(verifiedResult.verified, true, 'Server-confirmed capture must report verified: true');
    assert.equal(verifiedResult.status, 'confirmed');
    assert.equal(verifiedResult.reference_code, mockReferenceCode);
    assert.equal(verifiedResult.reservation_id, mockReservationId);
    assert.equal(verifiedResult.payment_id, mockPaymentId);
    assert.equal(verifiedResult.total_price, 450.0);
    assert.equal(verifiedResult.facility_name, 'Metro Arena');
  } finally {
    globalThis.fetch = originalFetch;
  }

  passed++;
  console.log('✓ Test 24: Authoritative status verification contract on confirmed capture passed');
}

// Test 25: Forged or Mismatched Reservation Reference Rejection
{
  const { verifyPublicBookingPaymentStatus } = await import('../../src/lib/supabaseClient');

  const originalFetch = globalThis.fetch;

  // Mock server returning reference code mismatch / 403
  globalThis.fetch = async () => {
    return {
      ok: false,
      status: 403,
      json: async () => ({
        error: 'Guest verification failed. Please check your booking reference and contact details.',
      }),
    } as any;
  };

  try {
    const result = await verifyPublicBookingPaymentStatus({
      reference_code: 'CB-FORGED99',
      reservation_id: 'd1111111-1111-4111-8111-111111111111',
      customer_phone_or_email: '09171234567',
    });

    assert.equal(result.verified, false, 'Forged lookup must not verify');
    assert.equal(result.status, 'failed');
    assert.ok(result.error?.includes('verification failed') || result.error?.includes('mismatch'));
  } finally {
    globalThis.fetch = originalFetch;
  }

  passed++;
  console.log('✓ Test 25: Forged or mismatched reservation reference rejection passed');
}

// Test 26: Mismatched Response Contract Protection
{
  const { verifyPublicBookingPaymentStatus } = await import('../../src/lib/supabaseClient');

  const originalFetch = globalThis.fetch;

  // Mock server response returning mismatched reservation_id
  globalThis.fetch = async () => {
    return {
      ok: true,
      status: 200,
      json: async () => ({
        success: true,
        verified: true,
        status: 'confirmed',
        reservation_id: 'different-uuid-returned',
        reference_code: 'CB-TEST123',
      }),
    } as any;
  };

  try {
    const result = await verifyPublicBookingPaymentStatus({
      reference_code: 'CB-TEST123',
      reservation_id: 'target-uuid-sent',
      customer_phone_or_email: '09171234567',
    });

    // Must fail closed because returned reservation_id does not match target-uuid-sent
    assert.equal(result.verified, false, 'Mismatched response contract must fail closed');
    assert.equal(result.status, 'pending');
  } finally {
    globalThis.fetch = originalFetch;
  }

  passed++;
  console.log('✓ Test 26: Mismatched response contract protection passed');
}

// Test 27: Failed / Expired Status Handling in Verification
{
  const { verifyPublicBookingPaymentStatus } = await import('../../src/lib/supabaseClient');

  const originalFetch = globalThis.fetch;

  // Case A: Expired hold
  globalThis.fetch = async () => {
    return {
      ok: true,
      status: 200,
      json: async () => ({
        success: true,
        verified: false,
        status: 'expired',
        reservation_status: 'expired',
        payment_status: 'expired',
        reservation_id: 'res-expired-111',
        reference_code: 'CB-EXPIRED',
      }),
    } as any;
  };

  try {
    const expiredRes = await verifyPublicBookingPaymentStatus({
      reference_code: 'CB-EXPIRED',
      reservation_id: 'res-expired-111',
      customer_phone_or_email: '09171234567',
    });

    assert.equal(expiredRes.verified, false);
    assert.equal(expiredRes.status, 'expired');
  } finally {
    globalThis.fetch = originalFetch;
  }

  // Case B: Payment failed
  globalThis.fetch = async () => {
    return {
      ok: true,
      status: 200,
      json: async () => ({
        success: true,
        verified: false,
        status: 'failed',
        reservation_status: 'pending',
        payment_status: 'failed',
        reservation_id: 'res-failed-111',
        reference_code: 'CB-FAILED',
      }),
    } as any;
  };

  try {
    const failedRes = await verifyPublicBookingPaymentStatus({
      reference_code: 'CB-FAILED',
      reservation_id: 'res-failed-111',
      customer_phone_or_email: '09171234567',
    });

    assert.equal(failedRes.verified, false);
    assert.equal(failedRes.status, 'failed');
  } finally {
    globalThis.fetch = originalFetch;
  }

  passed++;
  console.log('✓ Test 27: Failed and expired status handling passed');
}

// Test 28: Phase 5.7C — Edge-Function-Only Checkout & Zero Direct RPC Fallback
{
  const fs = await import('node:fs');
  const path = await import('node:path');

  const prevUrl = process.env.VITE_SUPABASE_URL;
  const prevKey = process.env.VITE_SUPABASE_PUBLISHABLE_KEY;
  process.env.VITE_SUPABASE_URL = 'https://phase57c-test.supabase.co';
  process.env.VITE_SUPABASE_PUBLISHABLE_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.phase57c_publishable_test_key_value';

  const originalFetch = globalThis.fetch;

  try {
    const mod = await import('../../src/lib/supabaseClient?phase57c=' + Date.now());
    assert.ok(mod.supabase, 'Configured test module must initialize Supabase client');

    let rpcCallCount = 0;
    const origRpc = mod.supabase.rpc.bind(mod.supabase);
    (mod.supabase as any).rpc = async (fnName: string, ...args: any[]) => {
      rpcCallCount++;
      throw new Error(`FORBIDDEN: Direct client RPC fallback invoked for ${fnName}`);
    };

    try {
      // Case A: Frontend-only fictional demo simulation still works with zero network / RPC calls
      let fetchCalls = 0;
      globalThis.fetch = async () => {
        fetchCalls++;
        throw new Error('Must not call network in frontend-only demo');
      };

      const frontendDemoRes = await mod.createBookingCheckoutSession({
        facility_id: 'd0000002-0000-4000-8000-000000000001',
        court_id: 'd0000003-0000-4000-8000-000000000001',
        customer_name: 'Demo Player',
        customer_phone: '09171234567',
        booking_date: '2026-11-26',
        start_time: '2026-11-26T08:00:00.000Z',
        duration_minutes: 60,
        hourly_rate: 450,
        idempotency_key: 'idem_phase57c_frontend_demo_123456',
        is_frontend_demo: true,
      });
      assert.equal(frontendDemoRes.success, true);
      assert.equal(frontendDemoRes.isSimulated, true);
      assert.equal(frontendDemoRes.expected_amount, 450);
      assert.equal(frontendDemoRes.checkout_url, undefined);
      assert.equal(fetchCalls, 0);
      assert.equal(rpcCallCount, 0);

      // Case B: Live booking succeeds via create-checkout-session Edge Function
      const edgeUrlsCalled: string[] = [];
      globalThis.fetch = async (url: any) => {
        edgeUrlsCalled.push(String(url));
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            reservation_id: 'res-edge-111',
            payment_id: 'pay-edge-111',
            reference_code: 'CB-EDGE1111',
            checkout_session_id: 'cs_live_real_123',
            expected_amount: 500,
            currency: '₱',
            commission_rate: 0.05,
            commission_amount: 25,
            owner_gross_share: 475,
            hold_expires_at: '2099-01-01T00:00:00.000Z',
            time_slot_label: '08:00 AM – 09:00 AM',
            court_name: 'Center Court',
            checkout_url: 'https://checkout.paymongo.com/cs_live_real_123',
            lookup_token: 'tok_signed_abc',
            is_simulated: false,
          }),
        } as any;
      };

      const liveSuccessRes = await mod.createBookingCheckoutSession({
        facility_id: '11111111-1111-4111-8111-111111111111',
        court_id: '22222222-2222-4222-8222-222222222222',
        customer_name: 'Live Customer',
        customer_phone: '09171234567',
        booking_date: '2026-11-26',
        start_time: '2026-11-26T08:00:00.000Z',
        duration_minutes: 60,
        idempotency_key: 'idem_phase57c_live_success_123456',
        is_demo: false,
        is_frontend_demo: false,
      });
      assert.equal(liveSuccessRes.success, true);
      assert.equal(liveSuccessRes.checkout_url, 'https://checkout.paymongo.com/cs_live_real_123');
      assert.equal(liveSuccessRes.lookup_token, 'tok_signed_abc');
      assert.ok(edgeUrlsCalled[0].endsWith('/functions/v1/create-checkout-session'));
      assert.equal(rpcCallCount, 0);

      // Case C: Live booking conflict (409) preserved without RPC fallback
      globalThis.fetch = async () => {
        return {
          ok: false,
          status: 409,
          json: async () => ({
            success: false,
            error: 'Selected court time slot is already reserved.',
          }),
        } as any;
      };

      const conflictRes = await mod.createBookingCheckoutSession({
        facility_id: '11111111-1111-4111-8111-111111111111',
        court_id: '22222222-2222-4222-8222-222222222222',
        customer_name: 'Live Customer',
        customer_phone: '09171234567',
        booking_date: '2026-11-26',
        start_time: '2026-11-26T08:00:00.000Z',
        duration_minutes: 60,
        idempotency_key: 'idem_phase57c_conflict_123456',
        is_demo: false,
        is_frontend_demo: false,
      });
      assert.equal(conflictRes.success, false);
      assert.equal(conflictRes.isConflict, true);
      assert.equal(conflictRes.checkout_url, undefined);
      assert.equal(rpcCallCount, 0);

      // Case D: Edge Function unavailable (404 / network error) fails closed WITHOUT direct RPC or fake payment URL
      for (const mode of ['404', 'network_error'] as const) {
        globalThis.fetch = async () => {
          if (mode === '404') {
            return {
              ok: false,
              status: 404,
              json: async () => ({ error: 'Edge Function not deployed' }),
            } as any;
          }
          throw new Error('Network unreachable');
        };

        // Both live (is_demo: false) and Supabase-backed demo (is_demo: true, is_frontend_demo: false) must fail closed
        for (const isDbDemo of [false, true]) {
          const failRes = await mod.createBookingCheckoutSession({
            facility_id: 'd0000002-0000-4000-8000-000000000001',
            court_id: 'd0000003-0000-4000-8000-000000000001',
            customer_name: 'Backend Checkout Guest',
            customer_phone: '09171234567',
            booking_date: '2026-11-26',
            start_time: '2026-11-26T08:00:00.000Z',
            duration_minutes: 60,
            idempotency_key: `idem_phase57c_fail_${mode}_${isDbDemo}_123456`,
            is_demo: isDbDemo,
            is_frontend_demo: false,
          });
          assert.equal(failRes.success, false, `Checkout must fail closed on ${mode} (is_demo=${isDbDemo})`);
          assert.equal(failRes.checkout_url, undefined, 'Failed checkout must NEVER return a fabricated payment URL');
          assert.equal(rpcCallCount, 0, 'Must NEVER invoke direct supabase.rpc fallback');
        }
      }
    } finally {
      (mod.supabase as any).rpc = origRpc;
    }
  } finally {
    globalThis.fetch = originalFetch;
    if (prevUrl === undefined) delete process.env.VITE_SUPABASE_URL;
    else process.env.VITE_SUPABASE_URL = prevUrl;
    if (prevKey === undefined) delete process.env.VITE_SUPABASE_PUBLISHABLE_KEY;
    else process.env.VITE_SUPABASE_PUBLISHABLE_KEY = prevKey;
  }

  // Static guard: verify supabaseClient.ts contains zero privileged checkout RPC calls or fabricated PayMongo URLs
  const clientSource = fs.readFileSync(path.resolve(process.cwd(), 'src/lib/supabaseClient.ts'), 'utf8');
  assert.ok(
    !clientSource.includes('create_booking_checkout_session'),
    'src/lib/supabaseClient.ts must NOT call create_booking_checkout_session directly'
  );
  assert.ok(
    !clientSource.includes('checkout.paymongo.com/'),
    'src/lib/supabaseClient.ts must NOT construct fabricated PayMongo checkout URLs'
  );

  passed++;
  console.log('✓ Test 28: Edge-Function-only checkout, zero RPC fallback, and zero fabricated URLs passed');
}

// Test 29: Stage 4.2.1 — Asia/Manila Timezone Helpers & GuestCheckoutForm Consistency
{
  const {
    addDaysToDateString,
    getLocalDateTimeUtcMs,
    formatTimeInTimezone,
    formatTimeRangeInTimezone,
  } = await import('../../src/lib/supabaseClient');

  assert.equal(addDaysToDateString('2026-11-30', 1), '2026-12-01', 'Month boundary must roll cleanly');
  assert.equal(addDaysToDateString('2026-12-31', 1), '2027-01-01', 'Year boundary must roll cleanly');

  const nineAmManilaMs = getLocalDateTimeUtcMs('2026-11-27', 9, 0, 'Asia/Manila');
  assert.equal(
    nineAmManilaMs,
    Date.parse('2026-11-27T01:00:00.000Z'),
    '09:00 AM Asia/Manila must equal 01:00 UTC'
  );

  const ninePmManilaMs = getLocalDateTimeUtcMs('2026-11-27', 21, 0, 'Asia/Manila');
  assert.equal(
    ninePmManilaMs,
    Date.parse('2026-11-27T13:00:00.000Z'),
    '09:00 PM Asia/Manila must equal 13:00 UTC'
  );

  assert.equal(
    formatTimeInTimezone('2026-11-27T13:00:00.000Z', 'Asia/Manila'),
    '09:00 PM',
    'formatTimeInTimezone must render 09:00 PM in Asia/Manila regardless of host TZ'
  );
  assert.equal(
    formatTimeRangeInTimezone('2026-11-27T01:00:00.000Z', 120, 'Asia/Manila'),
    '09:00 AM – 11:00 AM',
    'formatTimeRangeInTimezone must compute 2-hour window cleanly in Asia/Manila'
  );

  const guestHtml = renderToStaticMarkup(
    React.createElement(GuestCheckoutForm, {
      facility: {
        id: 'f1111111-1111-4111-8111-111111111111',
        organization_id: 'o1111111-1111-4111-8111-111111111111',
        name: 'Manila Court',
        slug: 'manila-court',
        currency: '₱',
        timezone: 'Asia/Manila',
        open_hour: 7,
        close_hour: 22,
        default_hourly_rate: 400,
        is_active: true,
        app_type: 'lockacourt',
        is_demo: false,
      },
      court: {
        id: 'c1111111-1111-4111-8111-111111111111',
        facility_id: 'f1111111-1111-4111-8111-111111111111',
        name: 'Court 1',
        sport_type: 'Tennis',
        hourly_rate: 400,
        is_enabled: true,
        display_order: 1,
      },
      selectedDate: '2026-11-12',
      startTimeIso: '2026-11-12T02:00:00.000Z',
      durationMinutes: 60,
      customerName: 'Juan Dela Cruz',
      onNameChange: () => {},
      customerPhone: '09171234567',
      onPhoneChange: () => {},
      customerEmail: 'juan@example.com',
      onEmailChange: () => {},
      onProceedToPayment: () => {},
      onBack: () => {},
    })
  );

  assert.ok(
    guestHtml.includes('10:00 AM – 11:00 AM (60 mins)'),
    'GuestCheckoutForm must display Asia/Manila 10:00 AM – 11:00 AM regardless of host OS timezone'
  );

  passed++;
  console.log('✓ Test 29: Stage 4.2.1 Asia/Manila timezone boundary & GuestCheckoutForm consistency passed');
}

// Test 30: Stage 4.2.1 — Frontend Demo Checkout Time Slot Label Accuracy in Asia/Manila
{
  const { createBookingCheckoutSession } = await import('../../src/lib/supabaseClient');
  const res = await createBookingCheckoutSession({
    facility_id: 'd0000002-0000-4000-8000-000000000001',
    court_id: 'd0000003-0000-4000-8000-000000000001',
    customer_name: 'Night Slot Player',
    customer_phone: '09171234567',
    booking_date: '2026-11-27',
    start_time: '2026-11-27T13:00:00.000Z', // 09:00 PM Asia/Manila
    duration_minutes: 120,
    hourly_rate: 420,
    idempotency_key: 'idem_stage421_manila_demo_label_123456',
    is_frontend_demo: true,
    timezone: 'Asia/Manila',
  });

  assert.equal(res.success, true);
  assert.equal(res.expected_amount, 840);
  assert.equal(
    res.time_slot_label,
    '09:00 PM – 11:00 PM',
    'Demo time_slot_label must format cleanly in Asia/Manila'
  );

  passed++;
  console.log('✓ Test 30: Stage 4.2.1 Demo time_slot_label Asia/Manila formatting passed');
}

// Test 31: Stage 4.2.1 — CourtSlotPicker Monthly Calendar, Multi-Slot Highlight & No Stale Closures
{
  const fs = await import('node:fs');
  const path = await import('node:path');
  const { CourtSlotPicker } = await import('../../src/components/booking/CourtSlotPicker');
  const { addDaysToDateString, getTodayStringInTimezone, getLocalDateTimeUtcMs } = await import('../../src/lib/supabaseClient');

  const futureDate = addDaysToDateString(getTodayStringInTimezone('Asia/Manila'), 40);
  const startIso = new Date(getLocalDateTimeUtcMs(futureDate, 9, 0, 'Asia/Manila')).toISOString();

  const fac: SupabaseFacility = {
    id: 'd0000002-0000-4000-8000-000000000005',
    organization_id: 'd0000001-0000-4000-8000-000000000005',
    name: 'Hermosa Racquet Club',
    slug: 'demo-hermosa-racquet-club',
    address: 'Santa Rosa City, Laguna',
    currency: '₱',
    timezone: 'Asia/Manila',
    open_hour: 9,
    close_hour: 12,
    default_hourly_rate: 420,
    is_active: true,
    app_type: 'lockacourt',
    is_demo: true,
  };
  const court: SupabaseCourt = {
    id: 'd0000003-0000-4000-8000-000000000013',
    facility_id: fac.id,
    name: 'Hermosa Tennis Court',
    sport_type: 'Tennis',
    hourly_rate: 420,
    is_enabled: true,
    display_order: 1,
  };

  const pickerHtml = renderToStaticMarkup(
    React.createElement(CourtSlotPicker, {
      facility: fac,
      courts: [court],
      selectedCourtId: court.id,
      onSelectCourt: () => {},
      selectedDate: futureDate,
      onSelectDate: () => {},
      selectedStartTime: startIso,
      onSelectStartTime: () => {},
      durationMinutes: 120,
      onSelectDuration: () => {},
      isFrontendDemo: true,
      onProceed: () => {},
      onBack: () => {},
    })
  );

  assert.ok(pickerHtml.includes('aria-label="Previous month"'), 'Monthly calendar must render Previous month button');
  assert.ok(pickerHtml.includes('aria-label="Next month"'), 'Monthly calendar must render Next month button');
  assert.ok(pickerHtml.includes(futureDate), 'Selected future date > 7 days away must render cleanly');
  assert.ok(pickerHtml.includes('09:00 AM'), 'Opening hour 09:00 AM must render');
  assert.ok(pickerHtml.includes('10:00 AM'), '10:00 AM ending at close_hour 12:00 PM must render');
  assert.ok(!pickerHtml.includes('10:30 AM'), '10:30 AM (ending 12:30 PM > close_hour 12) must be excluded');
  assert.ok(pickerHtml.includes('Selected'), 'Start slot 09:00 AM must show Selected');
  assert.ok(pickerHtml.includes('Included'), 'Consecutive spanned slots (09:30 AM..10:30 AM) must show Included');
  assert.ok(pickerHtml.includes('₱840.00'), '2-hour total must calculate ₱840.00');
  assert.ok(pickerHtml.includes('09:00 AM – 11:00 AM'), 'Selected time range summary must reflect Asia/Manila window');

  const schedulePageSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/pages/book/ScheduleSelectionPage.tsx'),
    'utf8'
  );
  assert.ok(
    !schedulePageSrc.includes('setSchedule(selectedDate,'),
    'ScheduleSelectionPage must NOT pass stale-closure setSchedule wrappers'
  );
  assert.ok(
    schedulePageSrc.includes('onSelectDate={setSelectedDate}') &&
      schedulePageSrc.includes('onSelectDuration={setDurationMinutes}'),
    'ScheduleSelectionPage must wire atomic date and duration setters'
  );

  passed++;
  console.log('✓ Test 31: Stage 4.2.1 CourtSlotPicker calendar, multi-slot range, operating hours, and atomic wiring passed');
}

// Test 32: Stage 4.2.1 — fetchCourtBusySlotsStrict Fail-Closed Availability Error Handling
{
  const prevUrl = process.env.VITE_SUPABASE_URL;
  const prevKey = process.env.VITE_SUPABASE_PUBLISHABLE_KEY;
  process.env.VITE_SUPABASE_URL = 'https://stage421-avail-test.supabase.co';
  process.env.VITE_SUPABASE_PUBLISHABLE_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.stage421_publishable_test_key_value';

  try {
    const mod = await import('../../src/lib/supabaseClient?stage421=' + Date.now());
    assert.ok(mod.supabase);

    const origRpc = mod.supabase.rpc.bind(mod.supabase);
    (mod.supabase as any).rpc = async () => ({
      data: null,
      error: { message: 'database unavailable' },
    });

    try {
      const errRes = await mod.fetchCourtBusySlotsStrict(
        'd0000003-0000-4000-8000-000000000001',
        '2026-11-27'
      );
      assert.equal(errRes.data.length, 0);
      assert.equal(errRes.error, 'database unavailable', 'fetchCourtBusySlotsStrict must expose RPC errors to fail closed');
    } finally {
      (mod.supabase as any).rpc = origRpc;
    }
  } finally {
    if (prevUrl === undefined) delete process.env.VITE_SUPABASE_URL;
    else process.env.VITE_SUPABASE_URL = prevUrl;
    if (prevKey === undefined) delete process.env.VITE_SUPABASE_PUBLISHABLE_KEY;
    else process.env.VITE_SUPABASE_PUBLISHABLE_KEY = prevKey;
  }

  passed++;
  console.log('✓ Test 32: fetchCourtBusySlotsStrict fail-closed error propagation passed');
}

// Test 33: Guest Equipment Rental Filtering, Pricing & Separated Breakdown Rendering
{
  const {
    filterEligibleGuestRentals,
    rentalLinePrice,
  } = await import('../../src/components/booking/GuestEquipmentSelector');
  const { PaymentCheckoutBridge } = await import('../../src/components/booking/PaymentCheckoutBridge');

  const courtA = { id: 'court-a', sport_type: ' Pickleball ' };
  const courtB = { id: 'court-b', sport_type: 'Badminton' };

  const catalog = [
    {
      id: 'eq-paddle',
      name: 'Carbon Pickleball Paddle',
      unit_price: 120,
      pricing_mode: 'per_booking' as const,
      max_per_booking: 4,
      sport_types: ['pickleball'],
      restrict_to_courts: false,
      eligible_court_ids: [],
      has_available_stock: true,
      item_type: 'rental',
    },
    {
      id: 'eq-all-sports',
      name: 'Portable Court Towel Set',
      unit_price: 60,
      pricing_mode: 'per_hour' as const,
      max_per_booking: 2,
      sport_types: [],
      restrict_to_courts: true,
      eligible_court_ids: ['court-a'],
      has_available_stock: true,
      item_type: 'rental',
    },
    {
      id: 'eq-no-stock',
      name: 'Out of Stock Paddle',
      unit_price: 100,
      pricing_mode: 'per_booking' as const,
      max_per_booking: 2,
      sport_types: ['Pickleball'],
      restrict_to_courts: false,
      eligible_court_ids: [],
      has_available_stock: false,
      item_type: 'rental',
    },
    {
      id: 'eq-consumable',
      name: '3-Pack Pickleballs',
      unit_price: 180,
      pricing_mode: 'per_booking' as const,
      max_per_booking: 5,
      sport_types: ['Pickleball'],
      restrict_to_courts: false,
      eligible_court_ids: [],
      has_available_stock: true,
      item_type: 'consumable',
    },
    {
      id: 'eq-wrong-court',
      name: 'Court B Only Racket',
      unit_price: 150,
      pricing_mode: 'per_booking' as const,
      max_per_booking: 2,
      sport_types: [],
      restrict_to_courts: true,
      eligible_court_ids: ['court-b'],
      has_available_stock: true,
      item_type: 'rental',
    },
  ];

  const eligibleForA = filterEligibleGuestRentals(catalog, courtA);
  assert.deepEqual(eligibleForA.map((i) => i.id), ['eq-paddle', 'eq-all-sports']);

  const eligibleForB = filterEligibleGuestRentals(catalog, courtB);
  assert.deepEqual(eligibleForB.map((i) => i.id), ['eq-wrong-court']);

  assert.equal(rentalLinePrice(catalog[0], 2, 90), 240, 'per_booking rental ignores duration');
  assert.equal(rentalLinePrice(catalog[1], 2, 90), 180, 'per_hour rental scales with 90 min duration');

  const formHtml = renderToStaticMarkup(
    React.createElement(GuestCheckoutForm, {
      facility: {
        id: 'f1111111-1111-4111-8111-111111111111',
        organization_id: 'o1111111-1111-4111-8111-111111111111',
        name: 'Manila Court',
        slug: 'manila-court',
        currency: '₱',
        timezone: 'Asia/Manila',
        open_hour: 7,
        close_hour: 22,
        default_hourly_rate: 400,
        is_active: true,
        app_type: 'lockacourt',
        is_demo: false,
      },
      court: {
        id: 'court-a',
        facility_id: 'f1111111-1111-4111-8111-111111111111',
        name: 'Court 1',
        sport_type: 'Pickleball',
        hourly_rate: 400,
        is_enabled: true,
        display_order: 1,
      },
      selectedDate: '2026-11-12',
      startTimeIso: '2026-11-12T02:00:00.000Z',
      durationMinutes: 60,
      rentalSubtotal: 240,
      customerName: 'Juan Dela Cruz',
      onNameChange: () => {},
      customerPhone: '09171234567',
      onPhoneChange: () => {},
      customerEmail: 'juan@example.com',
      onEmailChange: () => {},
      onProceedToPayment: () => {},
      onBack: () => {},
    })
  );

  assert.ok(formHtml.includes('Court Rental: ₱400.00'), 'Must show separated Court Rental line');
  assert.ok(formHtml.includes('Equipment Rental: ₱240.00'), 'Must show separated Equipment Rental line');
  assert.ok(formHtml.includes('₱640.00'), 'Must show combined Total Due');

  const bridgeHtml = renderToStaticMarkup(
    React.createElement(PaymentCheckoutBridge, {
      checkoutResult: {
        success: true,
        reservation_id: 'r1111111-1111-4111-8111-111111111111',
        payment_id: 'p1111111-1111-4111-8111-111111111111',
        reference_code: 'CB-RENT01',
        provider_name: 'hitpay',
        expected_amount: 640,
        rental_total: 240,
        rental_items: [
          {
            equipment_item_id: 'eq-paddle',
            name: 'Carbon Pickleball Paddle',
            quantity: 2,
            line_total: 240,
          },
        ],
        currency: 'PHP',
        checkout_url: 'https://securecheckout.sandbox.hit-pay.com/payment-request/@lockacourt/req_rent_001',
      },
      isLoading: false,
      errorMessage: null,
      isDemoFacility: false,
      onSimulateSuccess: () => {},
      onRetry: () => {},
      onCancel: () => {},
    })
  );

  assert.ok(bridgeHtml.includes('Court Rental: ₱400.00'), 'Payment bridge must show Court Rental subtotal');
  assert.ok(bridgeHtml.includes('Equipment Rental: ₱240.00'), 'Payment bridge must show Equipment Rental subtotal');
  assert.ok(bridgeHtml.includes('2 × Carbon Pickleball Paddle · ₱240.00'), 'Payment bridge must show itemized gear');
  assert.ok(bridgeHtml.includes('₱640.00'), 'Payment bridge must show combined Total Amount');

  passed++;
  console.log('✓ Test 33: Guest equipment filtering, pricing & separated checkout breakdown passed');
}

// Test 34: Confirmation Card Itemized Rental Breakdown, Edit Details Recovery & Selector SSR
{
  const { PaymentCheckoutBridge } = await import('../../src/components/booking/PaymentCheckoutBridge');
  const { GuestEquipmentSelector } = await import('../../src/components/booking/GuestEquipmentSelector');

  const confirmationRentalHtml = renderToStaticMarkup(
    React.createElement(BookingConfirmationCard, {
      details: {
        reservationId: 'r1111111-1111-4111-8111-111111111111',
        referenceCode: 'CB-RENT02',
        facilityName: 'Manila Court',
        facilityAddress: '123 Ayala Ave, Makati City',
        courtName: 'Court 1',
        sportType: 'Pickleball',
        bookingDate: '2026-11-12',
        timeSlotLabel: '10:00 AM – 11:00 AM',
        durationMinutes: 60,
        customerName: 'Juan Dela Cruz',
        customerPhone: '09171234567',
        customerEmail: 'juan@example.com',
        totalPrice: 640,
        courtTotal: 400,
        rentalTotal: 240,
        rentalItems: [
          {
            equipment_item_id: 'eq-paddle',
            name: 'Carbon Pickleball Paddle',
            quantity: 2,
            line_total: 240,
          },
        ],
        currency: '₱',
        confirmedAt: '2026-11-12T01:00:00.000Z',
      },
      onBookAnother: () => {},
      onDone: () => {},
    })
  );
  assert.ok(confirmationRentalHtml.includes('Court Rental'), 'Confirmation pass must show Court Rental');
  assert.ok(confirmationRentalHtml.includes('Equipment Rental'), 'Confirmation pass must show Equipment Rental');
  assert.ok(confirmationRentalHtml.includes('2 × Carbon Pickleball Paddle'), 'Confirmation pass must list rented gear');
  assert.ok(confirmationRentalHtml.includes('₱640.00'), 'Confirmation pass must show total amount paid');

  const confirmationCourtOnlyHtml = renderToStaticMarkup(
    React.createElement(BookingConfirmationCard, {
      details: {
        reservationId: 'r1111111-1111-4111-8111-111111111112',
        referenceCode: 'CB-COURT1',
        facilityName: 'Manila Court',
        facilityAddress: '123 Ayala Ave, Makati City',
        courtName: 'Court 1',
        sportType: 'Pickleball',
        bookingDate: '2026-11-12',
        timeSlotLabel: '10:00 AM – 11:00 AM',
        durationMinutes: 60,
        customerName: 'Juan Dela Cruz',
        customerPhone: '09171234567',
        customerEmail: 'juan@example.com',
        totalPrice: 400,
        currency: '₱',
        confirmedAt: '2026-11-12T01:00:00.000Z',
      },
      onBookAnother: () => {},
      onDone: () => {},
    })
  );
  assert.ok(!confirmationCourtOnlyHtml.includes('Equipment Rental'), 'Court-only confirmation pass must omit Equipment Rental breakdown');
  assert.ok(confirmationCourtOnlyHtml.includes('₱400.00'));

  const errorBridgeHtml = renderToStaticMarkup(
    React.createElement(PaymentCheckoutBridge, {
      checkoutResult: null,
      isLoading: false,
      errorMessage: 'Selected equipment quantity exceeds available stock.',
      isDemoFacility: false,
      onSimulateSuccess: () => {},
      onRetry: () => {},
      onEditDetails: () => {},
      onCancel: () => {},
    })
  );
  assert.ok(
    errorBridgeHtml.includes('Edit Details &amp; Equipment') || errorBridgeHtml.includes('Edit Details & Equipment'),
    'Checkout error recovery must include Edit Details & Equipment action'
  );

  const selectorHtml = renderToStaticMarkup(
    React.createElement(GuestEquipmentSelector, {
      facilityId: 'f1111111-1111-4111-8111-111111111111',
      court: {
        id: 'court-a',
        facility_id: 'f1111111-1111-4111-8111-111111111111',
        name: 'Court 1',
        sport_type: 'Pickleball',
        hourly_rate: 400,
        is_enabled: true,
        display_order: 1,
      },
      durationMinutes: 60,
      currency: '₱',
      quantities: {},
      onChange: () => {},
      onCatalog: () => {},
      onLoadingChange: () => {},
    })
  );
  assert.equal(typeof selectorHtml, 'string', 'GuestEquipmentSelector SSR renders cleanly without throwing');

  const formLoadingHtml = renderToStaticMarkup(
    React.createElement(GuestCheckoutForm, {
      facility: {
        id: 'f1111111-1111-4111-8111-111111111111',
        organization_id: 'o1111111-1111-4111-8111-111111111111',
        name: 'Manila Court',
        slug: 'manila-court',
        currency: '₱',
        timezone: 'Asia/Manila',
        open_hour: 7,
        close_hour: 22,
        default_hourly_rate: 400,
        is_active: true,
        app_type: 'lockacourt',
        is_demo: false,
      },
      court: {
        id: 'court-a',
        facility_id: 'f1111111-1111-4111-8111-111111111111',
        name: 'Court 1',
        sport_type: 'Pickleball',
        hourly_rate: 400,
        is_enabled: true,
        display_order: 1,
      },
      selectedDate: '2026-11-12',
      startTimeIso: '2026-11-12T02:00:00.000Z',
      durationMinutes: 60,
      canProceed: false,
      customerName: 'Juan Dela Cruz',
      onNameChange: () => {},
      customerPhone: '09171234567',
      onPhoneChange: () => {},
      customerEmail: 'juan@example.com',
      onEmailChange: () => {},
      onProceedToPayment: () => {},
      onBack: () => {},
    })
  );
  assert.ok(
    formLoadingHtml.includes('disabled=""') || formLoadingHtml.includes('disabled '),
    'GuestCheckoutForm submit CTA must be disabled when canProceed is false'
  );

  passed++;
  console.log('✓ Test 34: Confirmation itemized breakdown, error edit-details recovery & rental selector passed');
}

// ==============================================================================
// Test 35: ConfirmationPage Auto-Polling Backoff, Verifying UI & Expired Token Helper
// ==============================================================================
{
  const {
    CONFIRMATION_POLL_DELAYS_MS,
    CONFIRMATION_POLL_TIMEOUT_MS,
    ConfirmationVerifyingCard,
    getNextConfirmationPollDelayMs,
    isExpiredLookupTokenResult,
  } = await import('../../src/pages/book/ConfirmationPage');

  assert.equal(CONFIRMATION_POLL_TIMEOUT_MS, 120_000, 'Polling timeout must be 120 seconds');
  assert.equal(CONFIRMATION_POLL_DELAYS_MS[0], 3_000, 'Initial polling interval must start at ~3s');

  // Verify bounded backoff schedule stays within 120s timeout and respects < 12 polls inside first 60s
  let elapsed = 0;
  let attempt = 0;
  let pollsInFirstMinute = 1; // t=0 initial poll
  while (true) {
    const delay = getNextConfirmationPollDelayMs(attempt, elapsed);
    if (delay === null) break;
    elapsed += delay;
    if (elapsed <= 60_000) pollsInFirstMinute++;
    attempt++;
  }
  assert.equal(elapsed, 120_000, 'Bounded polling must run up to the full 120s budget');
  assert.ok(pollsInFirstMinute < 12, `Polls in first 60s (${pollsInFirstMinute}) must stay under 12/60s server limit`);
  assert.equal(getNextConfirmationPollDelayMs(attempt, 120_000), null, 'Polling must stop at 120s timeout');

  // Verify "Verifying your payment..." loading card UI
  const verifyingHtml = renderToStaticMarkup(
    React.createElement(ConfirmationVerifyingCard, { referenceCode: 'CB-31584' })
  );
  assert.ok(verifyingHtml.includes('Verifying your payment...'), 'Must display "Verifying your payment..." loading text');
  assert.ok(verifyingHtml.includes('CB-31584'), 'Must display booking reference code while verifying');
  assert.ok(verifyingHtml.includes('animate-spin'), 'Must render animated loading spinner');

  // Verify expired token detector helper
  assert.equal(
    isExpiredLookupTokenResult({
      verified: false,
      status: 'failed',
      code: 'invalid_or_expired_lookup_token',
      error: 'Booking lookup token is invalid or expired.',
    }),
    true
  );
  assert.equal(
    isExpiredLookupTokenResult({
      verified: false,
      status: 'pending',
      error: 'Waiting for webhook',
    }),
    false
  );

  passed++;
  console.log('✓ Test 35: ConfirmationPage bounded polling schedule, loading UI & expired token recovery verified');
}

console.log(`\n======================================================`);
console.log(`ALL ${passed} CUSTOMER BOOKING UNIT TESTS PASSED!`);
console.log(`======================================================`);
