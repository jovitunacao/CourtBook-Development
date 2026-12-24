import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import {
  areLandingDraftsEqual,
  canManageFacilityLanding,
  canPublishFacilityLanding,
  filterPublicLandingCourts,
  formatOperatingHoursLabel,
  getCourtLandingPath,
  getCourtLandingPublicUrl,
  isFacilityEligibleForLanding,
  isLandingVisibleToPublic,
  isValidEmailAddress,
  isValidLandingMediaPath,
  isValidSafeHttpUrl,
  normalizeFacilitySlug,
  resolveDirectoryLandingPath,
  resolveDirectoryLandingUrl,
  validateLandingDraftInput,
} from '../../src/lib/courtLandingService';
import { computeDirectBookingDraftPatch } from '../../src/context/CustomerBookingContext';
import { resolvePortalModuleFromPath } from '../../src/components/ManagementPortalShell';
import { resolveSeoForPath } from '../../src/lib/seo';
import { PublicCourtLandingPage } from '../../src/pages/PublicCourtLandingPage';
import { FacilityLandingPreviewCard } from '../../src/components/admin/FacilityLandingPreviewCard';
import { VenueDirectoryCard } from '../../src/components/booking/VenueDirectoryCard';
import { SupabaseAuthProvider } from '../../src/context/SupabaseAuthContext';
import { CustomerBookingProvider } from '../../src/context/CustomerBookingContext';
import type { SupabaseCourt, SupabaseFacility } from '../../src/lib/supabaseClient';

console.log('Running LockACourt Facility Landing Page Unit Tests...');

let passed = 0;

// Test 1: Slug normalization & public URL / path generation
{
  assert.equal(normalizeFacilitySlug('  BGC-Pickleball-Club '), 'bgc-pickleball-club');
  assert.equal(normalizeFacilitySlug('Bad Slug!'), '');
  assert.equal(normalizeFacilitySlug('a'), '');
  assert.equal(getCourtLandingPath('bgc-pickleball-club'), '/courts/bgc-pickleball-club');
  assert.equal(
    getCourtLandingPublicUrl('bgc-pickleball-club', 'https://lockacourt.com/'),
    'https://bgc-pickleball-club.lockacourt.com'
  );
  assert.equal(
    getCourtLandingPublicUrl('bgc-pickleball-club', 'https://www.lockacourt.com'),
    'https://bgc-pickleball-club.lockacourt.com'
  );
  assert.equal(
    getCourtLandingPublicUrl('bgc-pickleball-club', 'http://localhost:3000'),
    'http://localhost:3000/courts/bgc-pickleball-club'
  );
  passed++;
  console.log('✓ Test 1: Slug normalization and public URL generation passed');
}

// Test 2: Safe URL, email, and media path validation
{
  assert.equal(isValidSafeHttpUrl(''), true);
  assert.equal(isValidSafeHttpUrl('https://facebook.com/apexarena'), true);
  assert.equal(isValidSafeHttpUrl('http://maps.google.com/?q=bgc'), true);
  assert.equal(isValidSafeHttpUrl('javascript:alert(1)'), false);
  assert.equal(isValidSafeHttpUrl('data:text/html,<script>alert(1)</script>'), false);
  assert.equal(isValidSafeHttpUrl('https://evil.com/<script>'), false);

  assert.equal(isValidEmailAddress(''), true);
  assert.equal(isValidEmailAddress('desk@apexarena.ph'), true);
  assert.equal(isValidEmailAddress('not-an-email'), false);

  const facId = '11111111-1111-4111-8111-111111111111';
  const otherFacId = '22222222-2222-4222-8222-222222222222';
  assert.equal(isValidLandingMediaPath(`facilities/${facId}/cover-123.jpg`, facId), true);
  assert.equal(isValidLandingMediaPath(`facilities/${otherFacId}/cover-123.jpg`, facId), false);
  assert.equal(isValidLandingMediaPath(`facilities/${facId}/../secret.jpg`, facId), false);
  assert.equal(isValidLandingMediaPath(`clubs/${facId}/cover.jpg`, facId), false);
  passed++;
  console.log('✓ Test 2: URL, email, and facility-scoped media path validation passed');
}

// Test 3: Public visibility & publish eligibility (draft, inactive, demo rules)
{
  const liveActive: Pick<SupabaseFacility, 'is_active' | 'is_demo'> = {
    is_active: true,
    is_demo: false,
  };
  const liveInactive: Pick<SupabaseFacility, 'is_active' | 'is_demo'> = {
    is_active: false,
    is_demo: false,
  };
  const demoFacility: Pick<SupabaseFacility, 'is_active' | 'is_demo'> = {
    is_active: true,
    is_demo: true,
  };

  assert.equal(isFacilityEligibleForLanding(liveActive), true);
  assert.equal(isFacilityEligibleForLanding(liveInactive), false);
  assert.equal(isFacilityEligibleForLanding(demoFacility), false);

  assert.equal(isLandingVisibleToPublic(liveActive, { is_published: true }), true);
  assert.equal(isLandingVisibleToPublic(liveActive, { is_published: false }), false);
  assert.equal(isLandingVisibleToPublic(liveActive, null), false);
  assert.equal(isLandingVisibleToPublic(liveInactive, { is_published: true }), false);
  assert.equal(isLandingVisibleToPublic(demoFacility, { is_published: true }), false);
  passed++;
  console.log('✓ Test 3: Public visibility, draft hiding, and demo/inactive exclusion passed');
}

// Test 4: Owner/Admin vs Staff & Demo-session permission rules
{
  const liveActive: Pick<SupabaseFacility, 'is_active' | 'is_demo'> = {
    is_active: true,
    is_demo: false,
  };
  const liveInactive: Pick<SupabaseFacility, 'is_active' | 'is_demo'> = {
    is_active: false,
    is_demo: false,
  };
  const demoFacility: Pick<SupabaseFacility, 'is_active' | 'is_demo'> = {
    is_active: true,
    is_demo: true,
  };

  assert.equal(canManageFacilityLanding('owner', liveActive, false), true);
  assert.equal(canManageFacilityLanding('admin', liveActive, false), true);
  assert.equal(canManageFacilityLanding('staff', liveActive, false), false);
  assert.equal(canManageFacilityLanding(null, liveActive, false), false);
  assert.equal(canManageFacilityLanding('owner', liveActive, true), false);
  assert.equal(canManageFacilityLanding('owner', demoFacility, false), false);

  assert.equal(canPublishFacilityLanding('owner', liveActive, false), true);
  assert.equal(canPublishFacilityLanding('owner', liveInactive, false), false);
  assert.equal(canPublishFacilityLanding('staff', liveActive, false), false);
  passed++;
  console.log('✓ Test 4: Owner/admin permission enforcement passed');
}

// Test 5: Draft validation & sanitization
{
  const facId = '11111111-1111-4111-8111-111111111111';
  const validRes = validateLandingDraftInput(
    {
      is_published: true,
      headline: '  Indoor Pickleball Courts  ',
      about: 'Four climate-controlled courts.',
      amenities: ['Free Parking', ' free parking ', 'Locker Rooms'],
      logo_path: `facilities/${facId}/logo-1.png`,
      cover_path: null,
      gallery_paths: [`facilities/${facId}/gallery-1.jpg`, `facilities/${facId}/gallery-1.jpg`],
      contact_phone: '0917 555 1234',
      contact_email: 'desk@venue.ph',
      facebook_url: 'https://facebook.com/venue',
      instagram_url: '',
      google_maps_url: 'https://maps.google.com/?q=manila',
    },
    facId
  );

  assert.equal(validRes.valid, true);
  assert.equal(validRes.sanitized.headline, 'Indoor Pickleball Courts');
  assert.deepEqual(validRes.sanitized.amenities, ['Free Parking', 'Locker Rooms']);
  assert.equal(validRes.sanitized.gallery_paths.length, 1);

  const badRes = validateLandingDraftInput(
    {
      is_published: false,
      headline: '<script>alert(1)</script>',
      about: '',
      amenities: [],
      logo_path: null,
      cover_path: null,
      gallery_paths: [],
      contact_phone: '',
      contact_email: 'invalid-email',
      facebook_url: 'javascript:alert(1)',
      instagram_url: '',
      google_maps_url: '',
    },
    facId
  );
  assert.equal(badRes.valid, false);
  assert.ok(badRes.errors.length >= 3);
  passed++;
  console.log('✓ Test 5: Draft validation, deduplication, and XSS/URL guards passed');
}

// Test 6: Court filtering & hours formatting
{
  const facId = '11111111-1111-4111-8111-111111111111';
  const courts: SupabaseCourt[] = [
    {
      id: 'c2',
      facility_id: facId,
      name: 'Court B',
      sport_type: 'Pickleball',
      hourly_rate: 500,
      is_enabled: true,
      display_order: 2,
    },
    {
      id: 'c3',
      facility_id: facId,
      name: 'Disabled Court',
      sport_type: 'Tennis',
      hourly_rate: 800,
      is_enabled: false,
      display_order: 0,
    },
    {
      id: 'c1',
      facility_id: facId,
      name: 'Court A',
      sport_type: 'Pickleball',
      hourly_rate: 450,
      is_enabled: true,
      display_order: 1,
    },
    {
      id: 'c-other',
      facility_id: '99999999-9999-4999-8999-999999999999',
      name: 'Other Venue Court',
      sport_type: 'Badminton',
      hourly_rate: 300,
      is_enabled: true,
      display_order: 1,
    },
  ];

  const filtered = filterPublicLandingCourts(courts, facId);
  assert.deepEqual(
    filtered.map((c) => c.id),
    ['c1', 'c2'],
    'Should only include enabled courts belonging to target facility in display_order'
  );
  assert.equal(formatOperatingHoursLabel(7, 22), '7:00 AM – 10:00 PM');
  assert.equal(formatOperatingHoursLabel(0, 24), '12:00 AM – 12:00 AM');
  passed++;
  console.log('✓ Test 6: Enabled court filtering and operating hours formatting passed');
}

// Test 7: Direct booking draft patch switches to live & clears stale booking state
{
  const futureDate = '2099-05-15';
  const patch = computeDirectBookingDraftPatch(
    {
      facilityId: 'fac-live-1',
      courtId: 'court-live-2',
      date: futureDate,
      startTimeIso: '2099-05-15T02:00:00.000Z',
      durationMinutes: 90,
    },
    'Asia/Manila',
    true
  );

  assert.equal(patch.inventorySource, 'live');
  assert.equal(patch.selectedSport, null);
  assert.equal(patch.selectedLocation, null);
  assert.equal(patch.selectedFacilityId, 'fac-live-1');
  assert.equal(patch.selectedCourtId, 'court-live-2');
  assert.equal(patch.selectedDate, futureDate);
  assert.equal(patch.selectedStartTimeIso, '2099-05-15T02:00:00.000Z');
  assert.equal(patch.durationMinutes, 90);
  assert.equal(patch.customerName, '');
  assert.equal(patch.customerPhone, '');
  assert.equal(patch.customerEmail, '');
  assert.equal(patch.rentalDraft, null);
  assert.equal(patch.checkoutResult, null);
  assert.equal(patch.confirmedPassDetails, null);

  // Past/invalid date must clamp safely to today in facility timezone
  const pastPatch = computeDirectBookingDraftPatch(
    {
      facilityId: 'fac-live-1',
      courtId: 'court-live-2',
      date: '2020-01-01',
      startTimeIso: '2099-05-15T02:00:00.000Z',
      durationMinutes: 60,
    },
    'Asia/Manila',
    true
  );
  assert.ok(pastPatch.selectedDate >= '2026-01-01', 'Past date must clamp to current date');
  passed++;
  console.log('✓ Test 7: startDirectBooking draft patch state reset & date guard passed');
}

// Test 8: Portal route resolver, SEO config & SSR render check
{
  assert.equal(resolvePortalModuleFromPath('/admin/landing-page'), 'landing-page');
  const adminSeo = resolveSeoForPath('/admin/landing-page');
  assert.ok(adminSeo.title.includes('Landing Page'));
  assert.equal(adminSeo.robots, 'noindex,nofollow');

  const publicSeo = resolveSeoForPath('/courts/bgc-arena');
  assert.ok(publicSeo.title.includes('Court Venue'));
  assert.equal(publicSeo.canonicalPath, '/courts/bgc-arena');

  const html = renderToStaticMarkup(
    React.createElement(
      MemoryRouter,
      { initialEntries: ['/courts/demo-invalid'] },
      React.createElement(
        SupabaseAuthProvider,
        null,
        React.createElement(
          CustomerBookingProvider,
          null,
          React.createElement(
            Routes,
            null,
            React.createElement(Route, {
              path: '/courts/:slug',
              element: React.createElement(PublicCourtLandingPage),
            })
          )
        )
      )
    )
  );
  assert.ok(html.length > 0, 'PublicCourtLandingPage should render cleanly on server');
  passed++;
  console.log('✓ Test 8: Portal navigation resolver, SEO rules, and SSR smoke check passed');
}

// Test 9: Directory landing path gating & VenueDirectoryCard conditional link
{
  const publishedSet = new Set(['fac-live-1', 'fac-demo-1', 'fac-inactive-1']);
  const liveFacility: SupabaseFacility = {
    id: 'fac-live-1',
    organization_id: 'org-live-1',
    name: 'Apex Arena',
    slug: 'apex-arena',
    tagline: 'Pro indoor courts',
    address: 'BGC, Taguig',
    currency: '₱',
    timezone: 'Asia/Manila',
    open_hour: 7,
    close_hour: 22,
    default_hourly_rate: 500,
    booking_confirmation_mode: 'instant',
    hold_duration_minutes: 30,
    is_active: true,
    app_type: 'courtbook',
    is_demo: false,
  };
  const draftFacility: SupabaseFacility = {
    ...liveFacility,
    id: 'fac-draft-1',
    slug: 'draft-club',
  };
  const demoFacility: SupabaseFacility = {
    ...liveFacility,
    id: 'fac-demo-1',
    slug: 'demo-club',
    is_demo: true,
  };
  const inactiveFacility: SupabaseFacility = {
    ...liveFacility,
    id: 'fac-inactive-1',
    slug: 'closed-club',
    is_active: false,
  };
  const badSlugFacility: SupabaseFacility = {
    ...liveFacility,
    id: 'fac-live-1',
    slug: 'Bad Slug!',
  };

  assert.equal(resolveDirectoryLandingPath(liveFacility, publishedSet), '/courts/apex-arena');
  assert.equal(
    resolveDirectoryLandingUrl(liveFacility, publishedSet, 'https://lockacourt.com'),
    'https://apex-arena.lockacourt.com'
  );
  assert.equal(
    resolveDirectoryLandingUrl(liveFacility, publishedSet, 'http://localhost:3000'),
    'http://localhost:3000/courts/apex-arena'
  );
  assert.equal(resolveDirectoryLandingPath(draftFacility, publishedSet), null);
  assert.equal(resolveDirectoryLandingPath(demoFacility, publishedSet), null);
  assert.equal(resolveDirectoryLandingPath(inactiveFacility, publishedSet), null);
  assert.equal(resolveDirectoryLandingPath(badSlugFacility, publishedSet), null);
  assert.equal(resolveDirectoryLandingUrl(draftFacility, publishedSet), null);
  assert.equal(resolveDirectoryLandingUrl(demoFacility, publishedSet), null);
  assert.equal(resolveDirectoryLandingUrl(inactiveFacility, publishedSet), null);
  assert.equal(resolveDirectoryLandingUrl(badSlugFacility, publishedSet), null);

  const sampleCourt: SupabaseCourt[] = [
    {
      id: 'c-1',
      facility_id: liveFacility.id,
      name: 'Court 1',
      sport_type: 'Pickleball',
      hourly_rate: 500,
      is_enabled: true,
      display_order: 1,
    },
  ];

  const cardWithLink = renderToStaticMarkup(
    React.createElement(VenueDirectoryCard, {
      facility: liveFacility,
      courts: sampleCourt,
      landingPagePath: 'https://apex-arena.lockacourt.com',
      onSelectVenue: () => {},
    })
  );
  assert.ok(cardWithLink.includes('href="https://apex-arena.lockacourt.com"'));
  assert.ok(cardWithLink.includes('View Venue Page'));

  const demoCardNoLink = renderToStaticMarkup(
    React.createElement(VenueDirectoryCard, {
      facility: demoFacility,
      courts: sampleCourt,
      landingPagePath: '/courts/demo-club',
      onSelectVenue: () => {},
    })
  );
  assert.ok(!demoCardNoLink.includes('View Venue Page'));

  const unpublishedCardNoLink = renderToStaticMarkup(
    React.createElement(VenueDirectoryCard, {
      facility: draftFacility,
      courts: sampleCourt,
      landingPagePath: null,
      onSelectVenue: () => {},
    })
  );
  assert.ok(!unpublishedCardNoLink.includes('View Venue Page'));

  passed++;
  console.log('✓ Test 9: Directory landing path gating and card link rendering passed');
}

// Test 10: areLandingDraftsEqual & FacilityLandingPreviewCard live SSR render
{
  const baseDraft = {
    is_published: false,
    headline: 'Championship Indoor Courts',
    about: 'Four climate-controlled courts.',
    amenities: ['Free Parking', 'Locker Rooms'],
    logo_path: null,
    cover_path: null,
    gallery_paths: [],
    contact_phone: '+63 917 000 0000',
    contact_email: 'desk@apexarena.ph',
    facebook_url: 'https://facebook.com/apexarena',
    instagram_url: '',
    google_maps_url: '',
  };

  assert.equal(
    areLandingDraftsEqual(baseDraft, { ...baseDraft, headline: '  Championship Indoor Courts  ' }),
    true
  );
  assert.equal(
    areLandingDraftsEqual(baseDraft, { ...baseDraft, amenities: ['Free Parking', 'Pro Shop'] }),
    false
  );
  assert.equal(
    areLandingDraftsEqual(baseDraft, { ...baseDraft, is_published: true }),
    false
  );

  const facility: SupabaseFacility = {
    id: 'fac-live-1',
    organization_id: 'org-live-1',
    name: 'Apex Arena',
    slug: 'apex-arena',
    tagline: 'Fallback tagline',
    address: 'BGC, Taguig',
    currency: '₱',
    timezone: 'Asia/Manila',
    open_hour: 7,
    close_hour: 22,
    default_hourly_rate: 500,
    booking_confirmation_mode: 'instant',
    hold_duration_minutes: 30,
    is_active: true,
    app_type: 'courtbook',
    is_demo: false,
  };
  const courts: SupabaseCourt[] = [
    {
      id: 'c1',
      facility_id: 'fac-live-1',
      name: 'Show Court 1',
      sport_type: 'Pickleball',
      surface_type: 'Acrylic',
      hourly_rate: 650,
      is_enabled: true,
      display_order: 1,
    },
    {
      id: 'c-disabled',
      facility_id: 'fac-live-1',
      name: 'Hidden Maintenance Court',
      sport_type: 'Tennis',
      hourly_rate: 900,
      is_enabled: false,
      display_order: 2,
    },
  ];

  const previewHtml = renderToStaticMarkup(
    React.createElement(FacilityLandingPreviewCard, {
      facility,
      courts,
      draft: baseDraft,
      hasUnsavedChanges: true,
    })
  );
  assert.ok(previewHtml.includes('landing-live-preview'));
  assert.ok(previewHtml.includes('Unsaved changes'));
  assert.ok(previewHtml.includes('Championship Indoor Courts'));
  assert.ok(previewHtml.includes('Show Court 1'));
  assert.ok(!previewHtml.includes('Hidden Maintenance Court'));
  assert.ok(previewHtml.includes('Free Parking'));
  assert.ok(previewHtml.includes('Draft mode'));

  passed++;
  console.log('✓ Test 10: Draft equality check and live preview card SSR render passed');
}

console.log(`\nAll ${passed} LockACourt landing page tests passed.`);
