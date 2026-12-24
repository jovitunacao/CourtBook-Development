import { useEffect } from 'react';
import { CANONICAL_APP_BASE_URL } from './appUrl';
import { getVenueLandingUrl, parseVenueSlugFromHostname } from './venueSubdomain';

export interface RouteSeoConfig {
  title: string;
  description: string;
  canonicalPath?: string;
  robots?: string;
}

const DEFAULT_SEO: RouteSeoConfig = {
  title: 'LockACourt - Sports Court Reservation Platform',
  description:
    'Discover sports venues, check real-time court availability, and reserve courts in seconds on LockACourt, operated by AratReserve.',
  canonicalPath: '/',
};

export function resolveSeoForPath(pathname: string): RouteSeoConfig {
  if (pathname === '/partners') {
    return {
      title: 'LockACourt for Business - Sports Facility & Court Management',
      description:
        'Manage reservations, courts, operating hours, and multi-venue schedules on LockACourt for Business, operated by AratReserve.',
      canonicalPath: '/partners',
    };
  }
  if (pathname === '/find-booking') {
    return {
      title: 'Find My Booking - LockACourt Digital Pass & Recovery',
      description:
        'Look up your LockACourt reservation, verify payment status, recover forgotten references by email code, and access your digital QR pass.',
      canonicalPath: '/find-booking',
    };
  }
  if (pathname === '/open-play') {
    return {
      title: 'Open Play Sessions - LockACourt',
      description:
        'Browse upcoming published Open Play sessions at participating sports venues and join free drop-in spots on LockACourt.',
      canonicalPath: '/open-play',
    };
  }
  if (pathname.startsWith('/book')) {
    return {
      title: 'Book a Court - LockACourt Online Reservations',
      description:
        'Choose your sport, pick a location, inspect real-time court availability, and reserve your next match without creating an account.',
      canonicalPath: pathname,
    };
  }
  if (pathname.startsWith('/courts/')) {
    return {
      title: 'Court Venue Showcase & Direct Booking - LockACourt',
      description:
        'View live court availability, hourly rates, venue amenities, and reserve courts directly on LockACourt.',
      canonicalPath: pathname,
    };
  }
  if (pathname === '/directory') {
    return {
      title: 'Court Venue Directory - LockACourt',
      description:
        'Browse verified sports facilities and active pickleball, badminton, tennis, and multi-sport venues on LockACourt.',
      canonicalPath: '/directory',
    };
  }
  if (pathname.startsWith('/admin') || pathname.startsWith('/settings')) {
    const portalTitles: Array<[string, string]> = [
      ['/admin/reservations', 'Reservations - LockACourt Partner Portal'],
      ['/admin/scan', 'Scan Booking QR - LockACourt Partner Portal'],
      ['/admin/schedule', 'Court Schedule - LockACourt Partner Portal'],
      ['/admin/open-play', 'Open Play - LockACourt Partner Portal'],
      ['/admin/notifications', 'Notifications - LockACourt Partner Portal'],
      ['/admin/landing-page', 'Landing Page - LockACourt Partner Portal'],
      ['/admin/facilities', 'Facilities & Courts - LockACourt Partner Portal'],
      ['/admin/equipment', 'Equipment & Rentals - LockACourt Partner Portal'],
      ['/admin/customers', 'Customers - LockACourt Partner Portal'],
      ['/admin/staff', 'Staff Management - LockACourt Partner Portal'],
      ['/admin/financials', 'Financial Reports - LockACourt Partner Portal'],
      ['/admin/analytics', 'Business Analytics - LockACourt Partner Portal'],
      ['/admin/payouts', 'Payouts - LockACourt Partner Portal'],
      ['/admin/support', 'Help & Support - LockACourt Partner Portal'],
      ['/admin/settings', 'Settings - LockACourt Partner Portal'],
      ['/settings', 'Settings - LockACourt Partner Portal'],
    ];
    const matched = portalTitles.find(([prefix]) => pathname.startsWith(prefix));
    return {
      title: matched ? matched[1] : 'Overview - LockACourt Partner Portal',
      description:
        'Manage venue reservations, court schedules, equipment catalogs, analytics, and settings in your LockACourt Partner Portal.',
      canonicalPath: pathname,
      robots: 'noindex,nofollow',
    };
  }
  if (pathname === '/reset-password') {
    return {
      title: 'Reset Password - LockACourt Partner Portal',
      description: 'Update your LockACourt partner account password securely.',
      canonicalPath: '/reset-password',
      robots: 'noindex,nofollow',
    };
  }
  return DEFAULT_SEO;
}

function setMetaTag(selector: string, attrName: string, attrValue: string, content: string) {
  if (typeof document === 'undefined') return;
  let el = document.querySelector<HTMLMetaElement>(selector);
  if (!el) {
    el = document.createElement('meta');
    el.setAttribute(attrName, attrValue);
    document.head.appendChild(el);
  }
  el.setAttribute('content', content);
}

export function usePageSeo(pathname: string) {
  useEffect(() => {
    if (typeof document === 'undefined') return;
    const seo = resolveSeoForPath(pathname);
    const hostVenueSlug =
      typeof window !== 'undefined' && window.location?.hostname
        ? parseVenueSlugFromHostname(window.location.hostname)
        : null;
    const normalizedPath = seo.canonicalPath?.startsWith('/')
      ? seo.canonicalPath
      : `/${seo.canonicalPath || ''}`;
    const canonicalUrl =
      hostVenueSlug && pathname === '/'
        ? getVenueLandingUrl(hostVenueSlug)
        : `${CANONICAL_APP_BASE_URL}${normalizedPath}`;

    document.title = seo.title;
    setMetaTag('meta[name="description"]', 'name', 'description', seo.description);
    setMetaTag('meta[property="og:title"]', 'property', 'og:title', seo.title);
    setMetaTag('meta[property="og:description"]', 'property', 'og:description', seo.description);
    setMetaTag('meta[property="og:url"]', 'property', 'og:url', canonicalUrl);
    setMetaTag('meta[name="twitter:title"]', 'name', 'twitter:title', seo.title);
    setMetaTag('meta[name="twitter:description"]', 'name', 'twitter:description', seo.description);

    if (seo.robots) {
      setMetaTag('meta[name="robots"]', 'name', 'robots', seo.robots);
    } else {
      const existingRobots = document.querySelector('meta[name="robots"]');
      if (existingRobots) existingRobots.remove();
    }

    let canonicalLink = document.querySelector<HTMLLinkElement>('link[rel="canonical"]');
    if (!canonicalLink) {
      canonicalLink = document.createElement('link');
      canonicalLink.setAttribute('rel', 'canonical');
      document.head.appendChild(canonicalLink);
    }
    canonicalLink.setAttribute('href', canonicalUrl);
  }, [pathname]);
}
