// ==============================================================================
// LockACourt — Cloudflare Worker for Wildcard Venue Subdomains
// File: cloudflare/venue-subdomains/src/index.ts
//
// Passes requests for *.lockacourt.com through to the LockACourt Cloudflare Pages
// origin without rewriting paths so the SPA can inspect window.location.hostname
// and render the matching published venue landing page at /.
// ==============================================================================

export interface VenueSubdomainEnv {
  UPSTREAM_ORIGIN?: string;
}

const DEFAULT_UPSTREAM_ORIGIN = 'https://lockacourt.com';
const BASE_DOMAIN = 'lockacourt.com';

// Kept in sync with src/lib/venueSubdomain.ts (verified by tests/frontend/venue-subdomain.test.ts).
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

const SAFE_FORWARD_REQUEST_HEADERS = [
  'accept',
  'accept-language',
  'accept-encoding',
  'if-none-match',
  'if-modified-since',
  'range',
  'user-agent',
  'referer',
  'cache-control',
  'pragma',
];

function cleanHost(raw: string): string {
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed || trimmed.startsWith('[')) return '';
  return trimmed.replace(/:\d+$/, '').replace(/\.+$/, '');
}

export function isVenueSubdomainHostname(hostname: string): boolean {
  const host = cleanHost(hostname);
  if (!host || host.includes(':') || /^\d{1,3}(\.\d{1,3}){3}$/.test(host)) {
    return false;
  }
  if (host === BASE_DOMAIN) return false;
  const suffix = `.${BASE_DOMAIN}`;
  if (!host.endsWith(suffix)) return false;

  const label = host.slice(0, -suffix.length);
  if (!label || label.includes('.')) return false;
  if (RESERVED_VENUE_SUBDOMAINS.has(label)) return false;
  if (label.length < 2 || label.length > 60) return false;
  return /^[a-z0-9]+(-[a-z0-9]+)*$/.test(label);
}

function resolveUpstreamOrigin(env?: VenueSubdomainEnv): string {
  const raw = (env?.UPSTREAM_ORIGIN || DEFAULT_UPSTREAM_ORIGIN).trim().replace(/\/+$/, '');
  return raw || DEFAULT_UPSTREAM_ORIGIN;
}

function buildSafeHeaders(source: Headers): Headers {
  const next = new Headers();
  for (const name of SAFE_FORWARD_REQUEST_HEADERS) {
    const value = source.get(name);
    if (value !== null) {
      next.set(name, value);
    }
  }
  return next;
}

export async function handleVenueSubdomainRequest(
  request: Request,
  env?: VenueSubdomainEnv
): Promise<Response> {
  const requestUrl = new URL(request.url);
  const originalHostname = cleanHost(requestUrl.hostname);
  const upstreamOrigin = resolveUpstreamOrigin(env);
  const upstreamUrl = `${upstreamOrigin}${requestUrl.pathname}${requestUrl.search}`;

  // Non-venue hosts (apex, www, nested subdomains, reserved labels) pass through unchanged.
  if (!isVenueSubdomainHostname(originalHostname)) {
    return fetch(new Request(upstreamUrl, request));
  }

  // All data mutations go directly from the browser to Supabase, never through this Worker.
  const method = request.method.toUpperCase();
  if (method !== 'GET' && method !== 'HEAD') {
    return new Response('Method Not Allowed', {
      status: 405,
      headers: {
        Allow: 'GET, HEAD',
        'Content-Type': 'text/plain; charset=utf-8',
        'X-Venue-Host': originalHostname,
      },
    });
  }

  const upstreamResponse = await fetch(upstreamUrl, {
    method,
    headers: buildSafeHeaders(request.headers),
    redirect: 'manual',
  });

  // Preserve upstream status, security headers, and body without caching in the Worker.
  const responseHeaders = new Headers(upstreamResponse.headers);
  responseHeaders.set('X-Venue-Host', originalHostname);

  return new Response(upstreamResponse.body, {
    status: upstreamResponse.status,
    statusText: upstreamResponse.statusText,
    headers: responseHeaders,
  });
}

export default {
  fetch(request: Request, env?: VenueSubdomainEnv): Promise<Response> {
    return handleVenueSubdomainRequest(request, env);
  },
};
