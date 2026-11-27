import { useEffect } from 'react';
import { CANONICAL_APP_BASE_URL } from './appUrl';

export interface RouteSeoConfig {
  title: string;
  description: string;
  canonicalPath?: string;
  robots?: string;
}

const DEFAULT_SEO: RouteSeoConfig = {
  title: 'LockaCourt - Sports Court Reservation Platform',
  description:
    'Discover sports venues, check real-time court availability, and reserve courts in seconds on LockaCourt, operated by AratReserve.',
  canonicalPath: '/',
};

export function resolveSeoForPath(pathname: string): RouteSeoConfig {
  if (pathname === '/partners') {
    return {
      title: 'LockaCourt for Business - Sports Facility & Court Management',
      description:
        'Manage reservations, courts, operating hours, and multi-venue schedules on LockaCourt for Business, operated by AratReserve.',
      canonicalPath: '/partners',
    };
  }
  if (pathname.startsWith('/book')) {
    return {
      title: 'Book a Court - LockaCourt Online Reservations',
      description:
        'Choose your sport, pick a location, inspect real-time court availability, and reserve your next match without creating an account.',
      canonicalPath: pathname,
    };
  }
  if (pathname === '/directory') {
    return {
      title: 'Court Venue Directory - LockaCourt',
      description:
        'Browse verified sports facilities and active pickleball, badminton, tennis, and multi-sport venues on LockaCourt.',
      canonicalPath: '/directory',
    };
  }
  if (pathname.startsWith('/admin') || pathname.startsWith('/settings')) {
    return {
      title: 'Partner Management Portal - LockaCourt',
      description:
        'Manage venue reservations, court catalogs, and facility operating settings in your LockaCourt Partner Portal.',
      canonicalPath: pathname,
      robots: 'noindex,nofollow',
    };
  }
  if (pathname === '/reset-password') {
    return {
      title: 'Reset Password - LockaCourt Partner Portal',
      description: 'Update your LockaCourt partner account password securely.',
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
    const origin =
      typeof window !== 'undefined' &&
      window.location?.origin &&
      window.location.origin.includes('lockacourt.com')
        ? CANONICAL_APP_BASE_URL
        : CANONICAL_APP_BASE_URL;
    const normalizedPath = seo.canonicalPath?.startsWith('/')
      ? seo.canonicalPath
      : `/${seo.canonicalPath || ''}`;
    const canonicalUrl = `${origin}${normalizedPath}`;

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
