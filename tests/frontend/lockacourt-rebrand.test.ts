// ==============================================================================
// LockaCourt (AratReserve) — Stage 3 Rebranding & Domain Integration Tests
// File: tests/frontend/lockacourt-rebrand.test.ts
// ==============================================================================

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';

import { SupabaseAuthProvider } from '../../src/context/SupabaseAuthContext';
import { CustomerBookingProvider } from '../../src/context/CustomerBookingContext';
import { Navbar } from '../../src/components/Navbar';
import { Footer } from '../../src/components/Footer';
import { HomePage } from '../../src/components/HomePage';
import { VenueDirectory } from '../../src/components/VenueDirectory';
import { AuthModal } from '../../src/components/AuthModal';
import { SupabaseStatusBanner } from '../../src/components/SupabaseStatusBanner';
import { PartnersPage } from '../../src/pages/PartnersPage';
import { UtilizationCalculator } from '../../src/components/partners/UtilizationCalculator';
import { DEFAULT_FACILITY_SETTINGS } from '../../src/types/booking';
import {
  BRAND_NAME,
  PARENT_BUSINESS_NAME,
  PARENT_BUSINESS_URL,
  CANONICAL_APP_BASE_URL,
  normalizeAppOrigin,
  getAppBaseUrl,
  getAuthEmailRedirectUrl,
} from '../../src/lib/appUrl';

console.log('Running LockaCourt Stage 3 Rebranding & Domain Integration Tests...');

let passed = 0;

function renderWithProviders(element: React.ReactElement, initialPath = '/'): string {
  return renderToStaticMarkup(
    React.createElement(
      MemoryRouter,
      { initialEntries: [initialPath] },
      React.createElement(
        SupabaseAuthProvider,
        null,
        React.createElement(CustomerBookingProvider, null, element)
      )
    )
  );
}

// Test 1: index.html and metadata.json branding & meta tags
{
  const indexHtml = fs.readFileSync(path.resolve('index.html'), 'utf8');
  const metadataRaw = fs.readFileSync(path.resolve('metadata.json'), 'utf8');
  const metadata = JSON.parse(metadataRaw);

  assert.ok(indexHtml.includes('<title>LockACourt - Sports Court Reservation Platform</title>'));
  assert.ok(indexHtml.includes('AratReserve'));
  assert.ok(indexHtml.includes('https://lockacourt.com'));
  assert.ok(indexHtml.includes('og:site_name" content="LockACourt"'));
  assert.ok(!/courtbook|booksuite/i.test(indexHtml), 'index.html must not contain CourtBook or BookSuite');

  assert.equal(metadata.name, 'LockACourt - Sports Court Reservation Platform');
  assert.ok(metadata.description.includes('LockACourt') && metadata.description.includes('AratReserve'));
  assert.ok(!/courtbook|booksuite/i.test(metadataRaw), 'metadata.json must not contain CourtBook or BookSuite');
  assert.ok(
    Array.isArray(metadata.majorCapabilities) &&
      metadata.majorCapabilities.includes('MAJOR_CAPABILITY_SERVER_SIDE_GEMINI_API'),
    'metadata.json must preserve majorCapabilities'
  );

  passed++;
  console.log('✓ Test 1: index.html and metadata.json LockaCourt / AratReserve metadata verified');
}

// Test 2: Navbar & Footer SSR branding and AratReserve attribution
{
  const navbarHtml = renderWithProviders(
    React.createElement(Navbar, {
      activeReservationsCount: 2,
    })
  );

  assert.ok(navbarHtml.includes('LockACourt'), 'Navbar must render LockACourt');
  assert.ok(navbarHtml.includes('AratReserve'), 'Navbar must credit AratReserve');
  assert.ok(navbarHtml.includes('https://aratreserve.com'), 'Navbar must link to aratreserve.com');
  assert.ok(!/courtbook|booksuite|phase 1/i.test(navbarHtml), 'Navbar must not expose CourtBook, BookSuite, or Phase 1');

  const footerHtml = renderWithProviders(React.createElement(Footer));
  assert.ok(footerHtml.includes('LockACourt'), 'Footer must render LockACourt');
  assert.ok(footerHtml.includes('Operated by'), 'Footer must render Operated by AratReserve');
  assert.ok(footerHtml.includes('https://aratreserve.com'), 'Footer must link to aratreserve.com');
  assert.ok(footerHtml.includes('lockacourt.com'), 'Footer must display lockacourt.com');
  assert.ok(!/courtbook|booksuite|phase 1/i.test(footerHtml), 'Footer must not expose CourtBook, BookSuite, or Phase 1');

  passed++;
  console.log('✓ Test 2: Navbar & Footer LockaCourt / AratReserve rendering verified');
}

// Test 3: HomePage, VenueDirectory, AuthModal & SupabaseStatusBanner SSR branding
{
  const homeHtml = renderWithProviders(
    React.createElement(HomePage, {
      settings: DEFAULT_FACILITY_SETTINGS,
      onStartBooking: () => {},
      onOpenAdmin: () => {},
      activeReservationsCount: 1,
    })
  );
  assert.ok(homeHtml.includes('LockACourt'), 'HomePage must display LockACourt');
  assert.ok(homeHtml.includes('AratReserve'), 'HomePage must credit AratReserve');
  assert.ok(!/courtbook|booksuite/i.test(homeHtml), 'HomePage must not expose CourtBook or BookSuite');

  const dirHtml = renderWithProviders(
    React.createElement(VenueDirectory, {
      facilities: [],
      directoryCourts: [],
      isLoading: true,
      error: null,
      onSelectFacility: () => {},
      onRetry: () => {},
    })
  );
  assert.ok(dirHtml.includes('Fetching venues from LockACourt directory...'));
  assert.ok(!/courtbook|booksuite/i.test(dirHtml), 'VenueDirectory loading copy must not expose CourtBook/BookSuite');

  const authHtml = renderWithProviders(
    React.createElement(AuthModal, {
      isOpen: true,
      onClose: () => {},
    })
  );
  assert.ok(authHtml.includes('staff@lockacourt.com'), 'AuthModal must use LockaCourt email placeholder');
  assert.ok(authHtml.includes('Welcome Back'), 'AuthModal sign-in must render Welcome Back header');
  assert.ok(authHtml.includes('Forgot your password?'), 'AuthModal sign-in must render password reset link');
  assert.ok(!/courtbook|booksuite|supabase|multi-tenant rls|offline \/ demo mode/i.test(authHtml), 'AuthModal sign-in must not expose legacy names or technical jargon');

  const regAuthHtml = renderWithProviders(
    React.createElement(AuthModal, {
      isOpen: true,
      initialMode: 'register',
      onClose: () => {},
    })
  );
  assert.ok(regAuthHtml.includes('Become a LockACourt Partner'), 'Registration modal must display Become a LockACourt Partner');
  assert.ok(regAuthHtml.includes('Start growing your sports facility today.'), 'Registration modal must display approved subtitle');
  assert.ok(regAuthHtml.includes('owner@sportsclub.com'), 'Registration modal must use owner@sportsclub.com placeholder');
  assert.ok(regAuthHtml.includes('Create My Business Account'), 'Registration modal must display Create My Business Account CTA');
  assert.ok(regAuthHtml.includes('Already a LockACourt partner?'), 'Registration modal must include sign-in switch link');
  assert.ok(!/courtbook|booksuite|supabase|multi-tenant rls|offline \/ demo mode/i.test(regAuthHtml), 'Registration modal must not expose legacy names or technical jargon');

  const bannerHtml = renderWithProviders(React.createElement(SupabaseStatusBanner));
  assert.ok(!/courtbook|booksuite/i.test(bannerHtml), 'SupabaseStatusBanner must not expose CourtBook or BookSuite');

  passed++;
  console.log('✓ Test 3: HomePage, VenueDirectory, AuthModal & StatusBanner branding verified');
}

// Test 4: Canonical domain, www normalization, and auth redirect URL resolution
{
  assert.equal(BRAND_NAME, 'LockACourt');
  assert.equal(PARENT_BUSINESS_NAME, 'AratReserve');
  assert.equal(PARENT_BUSINESS_URL, 'https://aratreserve.com');
  assert.equal(CANONICAL_APP_BASE_URL, 'https://lockacourt.com');

  assert.equal(normalizeAppOrigin('https://www.lockacourt.com/'), 'https://lockacourt.com');
  assert.equal(normalizeAppOrigin('https://lockacourt.com///'), 'https://lockacourt.com');

  const prevEnv = process.env.VITE_APP_BASE_URL;
  try {
    delete process.env.VITE_APP_BASE_URL;
    assert.equal(getAppBaseUrl(), 'https://lockacourt.com');
    assert.equal(getAuthEmailRedirectUrl('/admin'), 'https://lockacourt.com/admin');

    process.env.VITE_APP_BASE_URL = 'https://www.lockacourt.com/';
    assert.equal(getAppBaseUrl(), 'https://lockacourt.com');
    assert.equal(getAuthEmailRedirectUrl('admin'), 'https://lockacourt.com/admin');
  } finally {
    if (prevEnv === undefined) delete process.env.VITE_APP_BASE_URL;
    else process.env.VITE_APP_BASE_URL = prevEnv;
  }

  passed++;
  console.log('✓ Test 4: Canonical domain & auth redirect resolution verified');
}

// Test 5: Customer calendar export, Onboarding Wizard, and BookingPage branding check
{
  const cardSource = fs.readFileSync(
    path.resolve('src/components/booking/BookingConfirmationCard.tsx'),
    'utf8'
  );
  assert.ok(cardSource.includes('PRODID:-//LockACourt//Customer Booking//EN'));
  assert.ok(cardSource.includes('@lockacourt.com'));
  assert.ok(cardSource.includes('LockACourt-${details.referenceCode}.ics'));
  assert.ok(!/courtbook|booksuite/i.test(cardSource), 'BookingConfirmationCard must not contain CourtBook/BookSuite');

  const wizardSource = fs.readFileSync(
    path.resolve('src/components/OwnerOnboardingWizard.tsx'),
    'utf8'
  );
  assert.ok(wizardSource.includes('Launch Your LockACourt Business'));
  assert.ok(wizardSource.includes('lockacourt.com/org/'));
  assert.ok(wizardSource.includes('lockacourt.com/'));
  assert.ok(!/courtbook|booksuite/i.test(wizardSource), 'OwnerOnboardingWizard must not contain CourtBook/BookSuite');

  const bookingPageSource = fs.readFileSync(
    path.resolve('src/components/BookingPage.tsx'),
    'utf8'
  );
  assert.ok(bookingPageSource.includes('recorded in the LockACourt system'));
  assert.ok(bookingPageSource.includes('Official booking recorded in LockACourt.'));
  assert.ok(bookingPageSource.includes('recorded in the LockACourt database.'));

  passed++;
  console.log('✓ Test 5: Calendar export, Onboarding Wizard, and BookingPage copy verified');
}

// Test 6: Internal compatibility & financial/payment invariants preserved
{
  const clientSource = fs.readFileSync(path.resolve('src/lib/supabaseClient.ts'), 'utf8');
  assert.ok(
    clientSource.includes("storageKey: 'courtbook_supabase_auth_token'"),
    'Must preserve existing Supabase auth storageKey to keep live sessions intact'
  );
  assert.ok(
    !clientSource.includes("supabase.rpc('create_booking_checkout_session'"),
    'Must keep insecure direct checkout RPC fallback removed'
  );

  const onboardingSource = fs.readFileSync(path.resolve('src/lib/ownerOnboarding.ts'), 'utf8');
  assert.ok(
    onboardingSource.includes("app_type: 'courtbook'"),
    'Must preserve database schema app_type = courtbook compatibility identifier'
  );

  const tokenSource = fs.readFileSync(
    path.resolve('supabase/functions/_shared/guestLookupToken.ts'),
    'utf8'
  );
  assert.ok(
    tokenSource.includes("const TOKEN_DOMAIN = 'courtbook-guest-lookup-v1'"),
    'Must preserve guest lookup HMAC domain to keep in-flight tokens valid'
  );

  const authCtxSource = fs.readFileSync(
    path.resolve('src/context/SupabaseAuthContext.tsx'),
    'utf8'
  );
  assert.ok(
    authCtxSource.includes('emailRedirectTo: getAuthEmailRedirectUrl'),
    'Supabase Auth signup must specify canonical emailRedirectTo URL'
  );

  passed++;
  console.log('✓ Test 6: Internal DB/auth/token compatibility & checkout security preserved');
}

// Test 7: Stage 4.2.4 PartnersPage, Business Value Proposition, UtilizationCalculator & Commission Disclosure SSR
{
  const partnersHtml = renderWithProviders(
    React.createElement(PartnersPage, {
      onOpenPartnerRegister: () => {},
    }),
    '/partners'
  );
  assert.ok(partnersHtml.includes('You Manage the Courts. We Simplify the Bookings.'));
  assert.ok(partnersHtml.includes('Run Your Courts. Not Your IT Department.'));
  assert.ok(partnersHtml.includes('Every Partner Gets the Full Experience.'));
  assert.ok(partnersHtml.includes('Building your own system vs. running on LockACourt'));
  assert.ok(partnersHtml.includes('No website development costs.'));
  assert.ok(partnersHtml.includes('No monthly subscription fees.'));
  assert.ok(partnersHtml.includes('We take care of the technology so you can focus on growing your business.'));
  assert.ok(partnersHtml.includes('Coming Soon · Merchant Onboarding'));
  assert.ok(partnersHtml.includes('In Development'));
  assert.ok(partnersHtml.includes('Become a LockACourt Partner'));
  assert.ok(partnersHtml.includes('Model your court utilization potential'));
  assert.ok(!/100%\s*free|free\s*platform|free\s*to\s*use|entirely\s*free/i.test(partnersHtml), 'Must not claim LockACourt is free');
  assert.ok(
    !partnersHtml.includes('We Earn When You Earn'),
    'PartnersPage must not feature a prominent 5% commission pricing block per Revised Commission Presentation'
  );
  assert.ok(!/courtbook|booksuite/i.test(partnersHtml), 'PartnersPage must not expose legacy names');

  const calcHtml = renderWithProviders(React.createElement(UtilizationCalculator));
  assert.ok(calcHtml.includes('14 courts'), 'Calculator must default to 14 courts');
  assert.ok(calcHtml.includes('Current Est. Monthly Gross'));
  assert.ok(calcHtml.includes('Projected Monthly Gross Potential'));

  const regAuthHtml = renderWithProviders(
    React.createElement(AuthModal, {
      isOpen: true,
      initialMode: 'register',
      onClose: () => {},
    })
  );
  assert.ok(regAuthHtml.includes('One Platform. All Features. No Monthly Fees.'));
  assert.ok(regAuthHtml.includes('Enjoy access to all standard LockACourt features without setup fees, monthly subscriptions or additional software maintenance charges.'));
  assert.ok(regAuthHtml.includes('We Earn When You Earn.'));
  assert.ok(regAuthHtml.includes('5% per successful paid booking'));
  assert.ok(regAuthHtml.includes('The commission is deducted from your booking revenue.'));
  assert.ok(regAuthHtml.includes('PHP 350.00'));
  assert.ok(regAuthHtml.includes('PHP 17.50'));
  assert.ok(regAuthHtml.includes('PHP 332.50'));
  assert.ok(regAuthHtml.includes('Applicable third-party payment processing fees, payout fees and taxes are excluded from the example.'));
  assert.ok(regAuthHtml.includes('commission-acknowledgment-checkbox'));
  assert.ok(!regAuthHtml.includes('checked=""'), 'Commission acknowledgment checkbox must start unchecked');

  passed++;
  console.log('✓ Test 7: Stage 4.2.4 Business Value Proposition, PartnersPage, Calculator & Commission Disclosure verified');
}

// Test 8: SEO assets, square brand icons, robots.txt, sitemap.xml & Schema.org @graph JSON-LD
{
  const requiredAssets = [
    'public/logo.png',
    'public/favicon-192.png',
    'public/apple-touch-icon.png',
    'public/favicon-48.png',
    'public/favicon.ico',
    'public/robots.txt',
    'public/sitemap.xml',
  ];
  for (const relPath of requiredAssets) {
    const absPath = path.resolve(relPath);
    assert.ok(fs.existsSync(absPath), `Missing required asset: ${relPath}`);
    assert.ok(fs.statSync(absPath).size > 0, `Empty asset file: ${relPath}`);
  }

  const robots = fs.readFileSync(path.resolve('public/robots.txt'), 'utf8');
  assert.ok(robots.includes('Sitemap: https://lockacourt.com/sitemap.xml'));
  assert.ok(robots.includes('Disallow: /admin'));
  assert.ok(robots.includes('Disallow: /book/payment'));

  const sitemap = fs.readFileSync(path.resolve('public/sitemap.xml'), 'utf8');
  assert.ok(sitemap.includes('<loc>https://lockacourt.com/</loc>'));
  assert.ok(sitemap.includes('<loc>https://lockacourt.com/directory</loc>'));
  assert.ok(sitemap.includes('<loc>https://lockacourt.com/partners</loc>'));
  assert.ok(sitemap.includes('<loc>https://lockacourt.com/book</loc>'));
  assert.ok(!sitemap.includes('/admin') && !sitemap.includes('/book/payment'));

  const indexHtml = fs.readFileSync(path.resolve('index.html'), 'utf8');
  assert.ok(indexHtml.includes('href="/favicon.ico"'));
  assert.ok(indexHtml.includes('href="/favicon-48.png"'));
  assert.ok(indexHtml.includes('href="/favicon-192.png"'));
  assert.ok(indexHtml.includes('href="/apple-touch-icon.png"'));

  const ldMatch = indexHtml.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
  assert.ok(ldMatch, 'index.html must include JSON-LD block');
  const ldJson = JSON.parse(ldMatch[1]);
  assert.ok(Array.isArray(ldJson['@graph']), 'JSON-LD must use @graph array');
  const types = ldJson['@graph'].map((n: { '@type': string }) => n['@type']);
  assert.deepEqual(types, ['Organization', 'WebSite', 'WebApplication']);
  assert.equal(ldJson['@graph'][0].logo.url, 'https://lockacourt.com/logo.png');
  assert.ok(!/aggregateRating|ratingValue/i.test(ldMatch[1]), 'Must not include fabricated ratings');

  passed++;
  console.log('✓ Test 8: Brand icons, robots.txt, sitemap.xml & @graph JSON-LD verified');
}

console.log(`\n======================================================`);
console.log(`ALL ${passed} LOCKACOURT REBRAND & DOMAIN TESTS PASSED!`);
console.log(`======================================================`);
