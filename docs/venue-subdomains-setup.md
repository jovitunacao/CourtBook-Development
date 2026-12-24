# LockACourt Venue Subdomains Setup Guide

This guide explains how to turn on automatic venue subdomains such as `https://picklemyball.lockacourt.com` using Cloudflare and Supabase. No per-venue setup is required once this is in place.

The old path URL (`https://lockacourt.com/courts/picklemyball`) keeps working for backward compatibility, while the subdomain becomes the main public URL.

## 1. Keep the existing Pages domains as they are

In your Cloudflare Dashboard under **Workers & Pages**, open the LockACourt Pages project and check **Custom domains**:

- Leave `lockacourt.com` attached as it is.
- Leave `www.lockacourt.com` attached as it is.
- Do **not** add a wildcard custom domain on Pages (Pages does not support wildcard custom domains).

## 2. Add a proxied wildcard DNS record

1. Open the `lockacourt.com` zone in Cloudflare and go to **DNS → Records**.
2. Click **Add record**:
   - **Type:** `CNAME` (or `AAAA` pointing to `100::` if your DNS policy prefers a placeholder originless record)
   - **Name:** `*`
   - **Target:** `lockacourt.com` (for `CNAME`) or `100::` (for `AAAA`)
   - **Proxy status:** **Proxied (orange cloud ON)**
3. Save the record.

> **Why orange cloud must be on:** Cloudflare only runs the Worker and serves SSL for `*.lockacourt.com` when the wildcard DNS record is proxied.

## 3. SSL coverage

Cloudflare's Universal SSL certificate covers the apex (`lockacourt.com`) and all **one-level** subdomains (`*.lockacourt.com`), such as `https://picklemyball.lockacourt.com`. Deeper nested subdomains like `a.b.lockacourt.com` are not used and are not routed as venues.

## 4. Deploy the Cloudflare Worker

From your local terminal (with Wrangler installed and signed in to your Cloudflare account):

```bash
cd cloudflare/venue-subdomains
npx wrangler deploy
```

After deploying, open **Workers & Pages → lockacourt-venue-subdomains → Settings → Domains & Routes** in Cloudflare and confirm:

- The route `*.lockacourt.com/*` is active on the `lockacourt.com` zone.
- The plain environment variable `UPSTREAM_ORIGIN` is set to `https://lockacourt.com`.
- No secrets, KV namespaces, or D1 databases are required.

What the Worker does:
- Passes requests for valid single-label venue subdomains (`<slug>.lockacourt.com`) through to `https://lockacourt.com` with the same path and query string so the app reads `window.location.hostname`.
- Allows only `GET` and `HEAD` on venue subdomains (other methods return `405 Method Not Allowed`). All booking and payment requests go directly from the browser to Supabase.
- Passes non-venue hosts (such as `www`, nested hosts, or reserved names like `admin` and `api`) through unchanged.
- Preserves all upstream security headers and adds `X-Venue-Host` for debugging. It does not cache responses or log cookies, tokens, or request bodies.

## 5. Allow subdomains in Supabase Auth

For sign-in, email verification, and password resets to work when a visitor or owner is on a venue subdomain:

1. Open your Supabase project dashboard.
2. Go to **Authentication → URL Configuration**.
3. Under **Redirect URLs**, add:
   - `https://*.lockacourt.com/**`
4. Keep your existing `https://lockacourt.com/**` entries in place and save.

## 6. Test the setup

Once DNS and the Worker are live, pick an active, non-demo facility that has a published landing page (replace `<slug>` with its slug, for example `picklemyball`):

1. Open `https://<slug>.lockacourt.com`.
   - Confirm the venue's landing page loads at `/` (not the LockACourt homepage).
   - Confirm the browser address bar stays on `https://<slug>.lockacourt.com` with a valid HTTPS padlock.
2. Check the canonical link and share/copy button on the page.
   - Confirm it copies `https://<slug>.lockacourt.com`.
3. Start a booking directly from the landing page.
   - Choose a court, date, and open time slot, then continue to guest details.
   - Confirm you stay on `https://<slug>.lockacourt.com/book/details` through the booking flow.
4. Check backward compatibility.
   - Open `https://lockacourt.com/courts/<slug>` and confirm the same venue landing page still loads.
5. Check reserved and unknown hosts.
   - Open `https://lockacourt.com` and confirm the normal LockACourt homepage loads.
   - Open `https://www.lockacourt.com` and confirm it still works normally.
   - Open a nonexistent slug like `https://no-such-venue-123.lockacourt.com` and confirm the "Court Page Not Available" screen appears.
6. Check the Partner Portal.
   - Open `/admin/landing-page` for the published venue and confirm the copy bar displays `https://<slug>.lockacourt.com`.
   - Confirm the venue directory cards at `/book/venues` and `/directory` link **View Venue Page** to `https://<slug>.lockacourt.com`.
