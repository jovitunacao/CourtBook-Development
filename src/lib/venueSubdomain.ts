// ==============================================================================
// LockACourt (AratReserve) — Venue Subdomain Host & Canonical URL Helpers
// File: src/lib/venueSubdomain.ts
//
// Maps published venue slugs to single-label subdomains under lockacourt.com
// (e.g. https://picklemyball.lockacourt.com) while preserving /courts/:slug
// for local development, preview deployments, and backward compatibility.
// ==============================================================================

import { CANONICAL_APP_BASE_URL, getAppBaseUrl, normalizeAppOrigin } from './appUrl';

export const BASE_VENUE_DOMAIN = 'lockacourt.com';

export const RESERVED_VENUE_SUBDOMAINS: ReadonlySet<string> = new Set([
  'www',
  'app',
  'admin',
  'api',
  'auth',
  'login',
  'logout',
  'dashboard',
  'partner',
  'partners',
  'player',
  'players',
  'club',
  'clubs',
  'book',
  'booking',
  'bookings',
  'checkout',
  'pay',
  'payment',
  'payments',
  'webhook',
  'webhooks',
  'hitpay',
  'open-play',
  'courts',
  'venue',
  'venues',
  'preview',
  'staging',
  'dev',
  'test',
  'qa',
  'mail',
  'smtp',
  'status',
  'docs',
  'blog',
  'help',
  'support',
  'cdn',
  'assets',
  'static',
  'media',
  'storage',
  'lockacourt',
  'aratreserve',
  '_',
]);

export function normalizeFacilitySlug(slug: string | null | undefined): string {
  const clean = (slug || '').trim().toLowerCase();
  if (!clean) return '';
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(clean)) return '';
  if (clean.length < 2 || clean.length > 60) return '';
  return clean;
}

export function isReservedVenueSlug(slug: string | null | undefined): boolean {
  const clean = (slug || '').trim().toLowerCase();
  if (!clean) return true;
  return RESERVED_VENUE_SUBDOMAINS.has(clean);
}

function cleanHostInput(raw: string | null | undefined): string {
  const trimmed = (raw || '').trim().toLowerCase();
  if (!trimmed) return '';
  // Reject IPv6 bracketed literals and strip trailing :port on regular hostnames.
  if (trimmed.startsWith('[')) return '';
  const withoutPort = trimmed.replace(/:\d+$/, '');
  return withoutPort.replace(/\.+$/, '');
}

/**
 * Extracts a valid, non-reserved single-label venue slug from a hostname matching
 * `<slug>.<baseDomain>`. Returns null for apex, www, nested subdomains, reserved
 * labels, localhost, pages.dev, IP addresses, and invalid slug formats.
 */
export function parseVenueSlugFromHostname(
  hostname: string | null | undefined,
  baseDomain = BASE_VENUE_DOMAIN
): string | null {
  const host = cleanHostInput(hostname);
  const base = cleanHostInput(baseDomain);
  if (!host || !base) return null;

  // Reject bare IPv4/IPv6 literals or anything containing a colon.
  if (host.includes(':') || /^\d{1,3}(\.\d{1,3}){3}$/.test(host)) {
    return null;
  }

  if (host === base) return null;

  const suffix = `.${base}`;
  if (!host.endsWith(suffix)) return null;

  const label = host.slice(0, -suffix.length);
  if (!label || label.includes('.')) return null;

  if (RESERVED_VENUE_SUBDOMAINS.has(label)) return null;

  const slug = normalizeFacilitySlug(label);
  if (!slug || RESERVED_VENUE_SUBDOMAINS.has(slug)) return null;

  return slug;
}

/**
 * Returns `<slug>.<baseDomain>` when the slug is valid and not reserved.
 */
export function getVenueSubdomainHost(
  slug: string,
  baseDomain = BASE_VENUE_DOMAIN
): string | null {
  const clean = normalizeFacilitySlug(slug);
  if (!clean || RESERVED_VENUE_SUBDOMAINS.has(clean)) return null;
  const base = cleanHostInput(baseDomain);
  if (!base) return null;
  return `${clean}.${base}`;
}

/**
 * Returns the canonical public URL for a venue landing page:
 * - On lockacourt.com or any *.lockacourt.com base URL -> https://<slug>.lockacourt.com
 * - On localhost, 127.0.0.1, *.pages.dev, or other non-production hosts -> <base>/courts/<slug>
 */
export function getVenueLandingUrl(slug: string, baseUrl?: string): string {
  const clean = normalizeFacilitySlug(slug);
  const origin = normalizeAppOrigin(baseUrl || getAppBaseUrl());
  if (!clean) return origin;

  try {
    const parsed = new URL(origin);
    const host = cleanHostInput(parsed.hostname);
    const isProductionDomain =
      host === BASE_VENUE_DOMAIN || host.endsWith(`.${BASE_VENUE_DOMAIN}`);

    if (isProductionDomain) {
      const subdomainHost = getVenueSubdomainHost(clean, BASE_VENUE_DOMAIN);
      if (subdomainHost) {
        return `https://${subdomainHost}`;
      }
      // Reserved slugs cannot use a subdomain; fall back safely to the path route on apex.
      return `${CANONICAL_APP_BASE_URL}/courts/${encodeURIComponent(clean)}`;
    }
  } catch {
    // Fall back to path form if baseUrl is malformed.
  }

  return `${origin}/courts/${encodeURIComponent(clean)}`;
}

/**
 * True when the provided (or current browser) hostname is a valid venue subdomain.
 */
export function isVenueSubdomainHost(hostname?: string): boolean {
  const target =
    hostname !== undefined
      ? hostname
      : typeof window !== 'undefined' && window.location
        ? window.location.hostname
        : '';
  return parseVenueSlugFromHostname(target) !== null;
}

/**
 * Determines which page should render at `/` for a given hostname.
 */
export function resolveRootViewForHostname(
  hostname?: string
): 'venue-landing' | 'home' {
  return isVenueSubdomainHost(hostname) ? 'venue-landing' : 'home';
}

/**
 * Resolves the target facility slug for PublicCourtLandingPage from route params
 * first, then from the active venue subdomain hostname.
 *
 * When a visitor is on a venue subdomain and explicitly opens `/courts/:otherSlug`
 * for a different venue, returns `{ slug: null, mismatch: true }` so the page
 * shows a clear not-found state instead of mixing venue identities.
 */
export function resolveLandingSlugFromRouteOrHost(
  routeSlug: string | null | undefined,
  hostname?: string
): { slug: string | null; mismatch: boolean } {
  const targetHost =
    hostname !== undefined
      ? hostname
      : typeof window !== 'undefined' && window.location
        ? window.location.hostname
        : '';
  const hostSlug = parseVenueSlugFromHostname(targetHost);

  if (routeSlug !== undefined && routeSlug !== null && routeSlug !== '') {
    const cleanRouteSlug = normalizeFacilitySlug(routeSlug);
    if (hostSlug && cleanRouteSlug !== hostSlug) {
      return { slug: null, mismatch: true };
    }
    return { slug: cleanRouteSlug || null, mismatch: !cleanRouteSlug };
  }

  return { slug: hostSlug, mismatch: false };
}
