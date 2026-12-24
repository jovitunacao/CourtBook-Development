// ==============================================================================
// LockACourt — Venue Subdomain & Cloudflare Worker Unit Tests
// File: tests/frontend/venue-subdomain.test.ts
// ==============================================================================

import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import {
  RESERVED_VENUE_SUBDOMAINS,
  getVenueLandingUrl,
  getVenueSubdomainHost,
  isReservedVenueSlug,
  isVenueSubdomainHost,
  parseVenueSlugFromHostname,
  resolveLandingSlugFromRouteOrHost,
  resolveRootViewForHostname,
} from '../../src/lib/venueSubdomain';
import worker, {
  RESERVED_VENUE_SUBDOMAINS as WORKER_RESERVED_SUBDOMAINS,
  isVenueSubdomainHostname,
} from '../../cloudflare/venue-subdomains/src/index';
import { PublicCourtLandingPage } from '../../src/pages/PublicCourtLandingPage';
import { SupabaseAuthProvider } from '../../src/context/SupabaseAuthContext';
import { CustomerBookingProvider } from '../../src/context/CustomerBookingContext';

let passed = 0;
let failed = 0;

async function test(name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    passed++;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    failed++;
    console.error(`  FAIL  ${name}`);
    console.error(err);
  }
}

console.log('\n=== LockACourt Venue Subdomain & Worker Tests ===\n');

await test('parseVenueSlugFromHostname accepts valid single-label venue hosts', () => {
  assert.equal(parseVenueSlugFromHostname('picklemyball.lockacourt.com'), 'picklemyball');
  assert.equal(parseVenueSlugFromHostname('BGC-Arena.LockACourt.com'), 'bgc-arena');
  assert.equal(parseVenueSlugFromHostname('  pickle-hub.lockacourt.com:443  '), 'pickle-hub');
  assert.equal(parseVenueSlugFromHostname('pickle-hub.lockacourt.com.'), 'pickle-hub');
  assert.equal(parseVenueSlugFromHostname('ab.lockacourt.com'), 'ab');
  assert.equal(parseVenueSlugFromHostname('court1.example.com', 'example.com'), 'court1');
});

await test('parseVenueSlugFromHostname rejects apex, www, nested, localhost, pages.dev, IP, and invalid hosts', () => {
  assert.equal(parseVenueSlugFromHostname('lockacourt.com'), null);
  assert.equal(parseVenueSlugFromHostname('www.lockacourt.com'), null);
  assert.equal(parseVenueSlugFromHostname('a.b.lockacourt.com'), null);
  assert.equal(parseVenueSlugFromHostname('picklemyball.staging.lockacourt.com'), null);
  assert.equal(parseVenueSlugFromHostname('localhost'), null);
  assert.equal(parseVenueSlugFromHostname('localhost:3000'), null);
  assert.equal(parseVenueSlugFromHostname('picklemyball.localhost:3000'), null);
  assert.equal(parseVenueSlugFromHostname('127.0.0.1'), null);
  assert.equal(parseVenueSlugFromHostname('127.0.0.1:3000'), null);
  assert.equal(parseVenueSlugFromHostname('192.168.1.10'), null);
  assert.equal(parseVenueSlugFromHostname('[::1]:3000'), null);
  assert.equal(parseVenueSlugFromHostname('lockacourt-dev.pages.dev'), null);
  assert.equal(parseVenueSlugFromHostname('a.lockacourt.com'), null);
  assert.equal(parseVenueSlugFromHostname('bad_slug.lockacourt.com'), null);
  assert.equal(parseVenueSlugFromHostname('bad--slug.lockacourt.com'), null);
  assert.equal(parseVenueSlugFromHostname('-lead.lockacourt.com'), null);
  assert.equal(parseVenueSlugFromHostname('trail-.lockacourt.com'), null);
  assert.equal(parseVenueSlugFromHostname(`${'a'.repeat(61)}.lockacourt.com`), null);
  assert.equal(parseVenueSlugFromHostname(null), null);
  assert.equal(parseVenueSlugFromHostname(undefined), null);
  assert.equal(parseVenueSlugFromHostname(''), null);
});

await test('all reserved labels are rejected and match Worker reserved list', () => {
  assert.deepEqual(
    [...RESERVED_VENUE_SUBDOMAINS].sort(),
    [...WORKER_RESERVED_SUBDOMAINS].sort(),
    'App and Cloudflare Worker reserved subdomain lists must stay identical'
  );
  for (const label of RESERVED_VENUE_SUBDOMAINS) {
    assert.equal(isReservedVenueSlug(label), true, `Expected ${label} to be reserved`);
    assert.equal(
      parseVenueSlugFromHostname(`${label}.lockacourt.com`),
      null,
      `Expected ${label}.lockacourt.com to be rejected`
    );
    assert.equal(
      isVenueSubdomainHostname(`${label}.lockacourt.com`),
      false,
      `Expected Worker to treat ${label}.lockacourt.com as non-venue`
    );
    assert.equal(
      getVenueSubdomainHost(label),
      null,
      `Expected getVenueSubdomainHost(${label}) to return null`
    );
  }
  assert.equal(parseVenueSlugFromHostname('ADMIN.lockacourt.com'), null);
  assert.equal(parseVenueSlugFromHostname('Open-Play.lockacourt.com'), null);
  assert.equal(parseVenueSlugFromHostname('HitPay.lockacourt.com'), null);
});

await test('getVenueSubdomainHost and isVenueSubdomainHost behave correctly', () => {
  assert.equal(getVenueSubdomainHost('PickleMyBall'), 'picklemyball.lockacourt.com');
  assert.equal(getVenueSubdomainHost('bad slug'), null);
  assert.equal(getVenueSubdomainHost('apex-club', 'custom.ph'), 'apex-club.custom.ph');
  assert.equal(isVenueSubdomainHost('picklemyball.lockacourt.com'), true);
  assert.equal(isVenueSubdomainHost('www.lockacourt.com'), false);
  assert.equal(isVenueSubdomainHost('lockacourt.com'), false);
  assert.equal(isVenueSubdomainHost('localhost'), false);
});

await test('getVenueLandingUrl builds subdomain URLs in production and path URLs in dev/preview', () => {
  assert.equal(
    getVenueLandingUrl('picklemyball', 'https://lockacourt.com'),
    'https://picklemyball.lockacourt.com'
  );
  assert.equal(
    getVenueLandingUrl('picklemyball', 'https://lockacourt.com/'),
    'https://picklemyball.lockacourt.com'
  );
  assert.equal(
    getVenueLandingUrl('picklemyball', 'https://www.lockacourt.com'),
    'https://picklemyball.lockacourt.com'
  );
  assert.equal(
    getVenueLandingUrl('picklemyball', 'https://other-venue.lockacourt.com'),
    'https://picklemyball.lockacourt.com'
  );
  assert.equal(
    getVenueLandingUrl('picklemyball', 'http://lockacourt.com'),
    'https://picklemyball.lockacourt.com'
  );
  // Reserved slug on production falls back safely to apex path route
  assert.equal(
    getVenueLandingUrl('admin', 'https://lockacourt.com'),
    'https://lockacourt.com/courts/admin'
  );
  // Local dev and Cloudflare Pages preview deployments keep path form
  assert.equal(
    getVenueLandingUrl('picklemyball', 'http://localhost:3000'),
    'http://localhost:3000/courts/picklemyball'
  );
  assert.equal(
    getVenueLandingUrl('picklemyball', 'http://127.0.0.1:5173'),
    'http://127.0.0.1:5173/courts/picklemyball'
  );
  assert.equal(
    getVenueLandingUrl('picklemyball', 'https://feature-branch.lockacourt.pages.dev'),
    'https://feature-branch.lockacourt.pages.dev/courts/picklemyball'
  );
  assert.equal(getVenueLandingUrl('', 'https://lockacourt.com'), 'https://lockacourt.com');
});

await test('route and root-view resolution handle venue hosts vs apex and mismatches', () => {
  assert.equal(resolveRootViewForHostname('picklemyball.lockacourt.com'), 'venue-landing');
  assert.equal(resolveRootViewForHostname('lockacourt.com'), 'home');
  assert.equal(resolveRootViewForHostname('www.lockacourt.com'), 'home');
  assert.equal(resolveRootViewForHostname('localhost'), 'home');
  assert.equal(resolveRootViewForHostname('preview.pages.dev'), 'home');
  assert.equal(resolveRootViewForHostname('admin.lockacourt.com'), 'home');

  // Root path / on venue subdomain resolves host slug
  assert.deepEqual(
    resolveLandingSlugFromRouteOrHost(undefined, 'picklemyball.lockacourt.com'),
    { slug: 'picklemyball', mismatch: false }
  );
  // Root path / on apex resolves null
  assert.deepEqual(resolveLandingSlugFromRouteOrHost(undefined, 'lockacourt.com'), {
    slug: null,
    mismatch: false,
  });
  // Backward-compatible /courts/:slug on apex
  assert.deepEqual(resolveLandingSlugFromRouteOrHost('picklemyball', 'lockacourt.com'), {
    slug: 'picklemyball',
    mismatch: false,
  });
  // Matching /courts/:slug on same venue subdomain
  assert.deepEqual(
    resolveLandingSlugFromRouteOrHost('picklemyball', 'picklemyball.lockacourt.com'),
    { slug: 'picklemyball', mismatch: false }
  );
  // Mismatched /courts/:otherSlug on venue subdomain triggers clear not-found state
  assert.deepEqual(
    resolveLandingSlugFromRouteOrHost('other-venue', 'picklemyball.lockacourt.com'),
    { slug: null, mismatch: true }
  );
});

await test('PublicCourtLandingPage SSR renders cleanly on / for venue host and mismatch', () => {
  const prevWindow = (globalThis as { window?: unknown }).window;
  try {
    (globalThis as { window?: unknown }).window = {
      location: { hostname: 'picklemyball.lockacourt.com', origin: 'https://picklemyball.lockacourt.com' },
    };

    const rootHtml = renderToStaticMarkup(
      React.createElement(
        MemoryRouter,
        { initialEntries: ['/'] },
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
                path: '/',
                element: React.createElement(PublicCourtLandingPage),
              })
            )
          )
        )
      )
    );
    assert.ok(rootHtml.length > 0);

    const mismatchHtml = renderToStaticMarkup(
      React.createElement(
        MemoryRouter,
        { initialEntries: ['/courts/different-venue'] },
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
    assert.ok(mismatchHtml.length > 0);
  } finally {
    if (prevWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = prevWindow;
    }
  }
});

await test('Cloudflare Worker forwards valid venue GET/HEAD, preserves security headers, omits cookies, sets X-Venue-Host', async () => {
  const originalFetch = globalThis.fetch;
  const calls: Array<{ url: string; method: string; headers: Headers }> = [];

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = input instanceof Request ? input : new Request(String(input), init);
    calls.push({ url: req.url, method: req.method, headers: new Headers(req.headers) });
    return new Response('<html>venue-spa</html>', {
      status: 200,
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'strict-transport-security': 'max-age=31536000',
        'x-frame-options': 'DENY',
        'content-security-policy': "default-src 'self'",
      },
    });
  }) as typeof fetch;

  try {
    const getRes = await worker.fetch(
      new Request('https://picklemyball.lockacourt.com/book/details?court=1', {
        method: 'GET',
        headers: {
          accept: 'text/html',
          'user-agent': 'LockACourtTest/1.0',
          cookie: 'sb-secret=should-not-forward',
          authorization: 'Bearer secret-token',
        },
      })
    );

    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'https://lockacourt.com/book/details?court=1');
    assert.equal(calls[0].method, 'GET');
    assert.equal(calls[0].headers.get('accept'), 'text/html');
    assert.equal(calls[0].headers.get('user-agent'), 'LockACourtTest/1.0');
    assert.equal(calls[0].headers.get('cookie'), null);
    assert.equal(calls[0].headers.get('authorization'), null);

    assert.equal(getRes.status, 200);
    assert.equal(getRes.headers.get('X-Venue-Host'), 'picklemyball.lockacourt.com');
    assert.equal(getRes.headers.get('strict-transport-security'), 'max-age=31536000');
    assert.equal(getRes.headers.get('x-frame-options'), 'DENY');
    assert.equal(getRes.headers.get('content-security-policy'), "default-src 'self'");
    assert.equal(await getRes.text(), '<html>venue-spa</html>');

    const headRes = await worker.fetch(
      new Request('https://picklemyball.lockacourt.com/', { method: 'HEAD' }),
      { UPSTREAM_ORIGIN: 'https://lockacourt.com/' }
    );
    assert.equal(calls.length, 2);
    assert.equal(calls[1].url, 'https://lockacourt.com/');
    assert.equal(calls[1].method, 'HEAD');
    assert.equal(headRes.headers.get('X-Venue-Host'), 'picklemyball.lockacourt.com');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

await test('Cloudflare Worker returns 405 for non-GET/HEAD on venue subdomains without hitting upstream', async () => {
  const originalFetch = globalThis.fetch;
  let fetchCalled = false;
  globalThis.fetch = (async () => {
    fetchCalled = true;
    return new Response('unexpected');
  }) as typeof fetch;

  try {
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
      const res = await worker.fetch(
        new Request('https://picklemyball.lockacourt.com/api/test', { method })
      );
      assert.equal(res.status, 405, `Expected 405 for ${method}`);
      assert.equal(res.headers.get('Allow'), 'GET, HEAD');
      assert.equal(res.headers.get('X-Venue-Host'), 'picklemyball.lockacourt.com');
      assert.ok((res.headers.get('Content-Type') || '').includes('text/plain'));
      assert.equal(await res.text(), 'Method Not Allowed');
    }
    assert.equal(fetchCalled, false, 'Upstream fetch must not be called on 405');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

await test('Cloudflare Worker passes non-venue hosts through to UPSTREAM_ORIGIN unchanged', async () => {
  const originalFetch = globalThis.fetch;
  const calls: Array<{ url: string; method: string }> = [];

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const req = input instanceof Request ? input : new Request(String(input));
    calls.push({ url: req.url, method: req.method });
    return new Response('passthrough', { status: 200 });
  }) as typeof fetch;

  try {
    for (const host of [
      'lockacourt.com',
      'www.lockacourt.com',
      'a.b.lockacourt.com',
      'admin.lockacourt.com',
    ]) {
      const res = await worker.fetch(
        new Request(`https://${host}/some/path?x=1`, { method: 'POST', body: 'ok' }),
        { UPSTREAM_ORIGIN: 'https://lockacourt.com' }
      );
      assert.equal(res.status, 200);
      assert.equal(res.headers.get('X-Venue-Host'), null);
    }
    assert.equal(calls.length, 4);
    for (const call of calls) {
      assert.equal(call.url, 'https://lockacourt.com/some/path?x=1');
      assert.equal(call.method, 'POST');
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

console.log(`\n=== Results: ${passed} passed, ${failed} failed ===\n`);

if (failed > 0) {
  process.exit(1);
}
