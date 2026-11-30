import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { spawn, ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ARTIFACT_SCREENSHOT_DIR = path.resolve(
  process.cwd(),
  '.aistudio/artifacts/brain/14b764e0-b74b-41d6-a054-3591c160f963'
);
const SAVE_SCREENSHOTS = process.env.SAVE_SCREENSHOTS === '1';

async function loadPlaywright(): Promise<any> {
  const pwPath = '/usr/local/share/bun-global/node_modules/playwright/index.mjs';
  return await import(/* @vite-ignore */ pwPath);
}

async function getFreePort(): Promise<number> {
  return await new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address() as net.AddressInfo;
      const port = addr.port;
      srv.close(() => resolve(port));
    });
  });
}

async function waitForHttpReady(url: string, timeoutMs = 20000): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // Wait for server startup
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timed out waiting for server at ${url}`);
}

async function startViteServer(port: number, envOverrides: Record<string, string>): Promise<ChildProcess> {
  const viteBin = path.resolve(process.cwd(), 'node_modules/vite/bin/vite.js');
  const child = spawn(
    process.execPath,
    [viteBin, '--port', String(port), '--host', '127.0.0.1', '--strictPort'],
    {
      cwd: process.cwd(),
      env: {
        ...process.env,
        ...envOverrides,
      },
      stdio: 'pipe',
    }
  );

  await waitForHttpReady(`http://127.0.0.1:${port}/`);
  return child;
}

async function stopChild(child: ChildProcess | null): Promise<void> {
  if (!child || child.killed) return;
  child.kill('SIGTERM');
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {}
      resolve();
    }, 3000);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

function getTodayInManila(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Manila',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

function addDays(ymd: string, days: number): string {
  const [y, m, d] = ymd.split('-').map((n) => parseInt(n, 10));
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(
    dt.getUTCDate()
  ).padStart(2, '0')}`;
}

async function saveShot(page: any, filename: string) {
  if (!SAVE_SCREENSHOTS) return;
  if (!fs.existsSync(ARTIFACT_SCREENSHOT_DIR)) return;
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: path.join(ARTIFACT_SCREENSHOT_DIR, filename), fullPage: true });
}

async function verifyAllImagesLoaded(page: any, minCount = 1) {
  // Scroll down gradually so lazy-loaded images trigger cleanly before checking dimensions
  await page.evaluate(async () => {
    const step = 450;
    for (let y = 0; y <= document.body.scrollHeight; y += step) {
      window.scrollTo(0, y);
      await new Promise((r) => setTimeout(r, 40));
    }
    window.scrollTo(0, 0);
  });
  await page.waitForTimeout(300);

  const imageStates = await page.evaluate(() => {
    return Array.from(document.querySelectorAll('img')).map((img) => ({
      src: img.getAttribute('src'),
      complete: img.complete,
      naturalWidth: img.naturalWidth,
    }));
  });
  assert.ok(imageStates.length >= minCount, `Expected at least ${minCount} rendered marketing images on page, found ${imageStates.length}`);
  for (const img of imageStates) {
    assert.ok(img.complete && img.naturalWidth > 0, `Image failed to load: ${img.src}`);
  }
}

async function run() {
  console.log('Running Stage 4.2.4 Public Website, /partners & Navigation Headless Browser Tests...');
  const pw = await loadPlaywright();
  const browser = await pw.chromium.launch({ headless: true });

  let demoVite: ChildProcess | null = null;
  let liveVite: ChildProcess | null = null;
  let mockSupabaseServer: http.Server | null = null;

  try {
    // =========================================================================
    // SUITE 1: Desktop Public Homepage (/), /partners, Calculator, FAQ, Booking & Route Protection
    // =========================================================================
    const demoPort = await getFreePort();
    demoVite = await startViteServer(demoPort, {
      VITE_SUPABASE_URL: '',
      VITE_SUPABASE_PUBLISHABLE_KEY: '',
      VITE_SUPABASE_ANON_KEY: '',
    });
    const demoBaseUrl = `http://127.0.0.1:${demoPort}`;

    const desktopContext = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      timezoneId: 'Asia/Manila',
    });
    const page = await desktopContext.newPage();

    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    page.on('console', (msg: any) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err: any) => {
      pageErrors.push(String(err));
    });

    // 1. Opening root URL renders customer homepage, not venue directory
    await page.goto(`${demoBaseUrl}/`, { waitUntil: 'networkidle' });
    await page.getByRole('heading', { name: 'Your Next Game. Just a Few Taps Away.' }).waitFor({ timeout: 10000 });

    const homeText = (await page.locator('main').textContent()) || '';
    assert.ok(homeText.includes('Your Next Game. Just a Few Taps Away.'));
    assert.ok(
      homeText.includes('Discover sports venues, find your perfect schedule and spend more time doing what you love.')
    );
    assert.ok(homeText.includes('No account required to book.'));
    assert.ok(homeText.includes('Your Courts Deserve Smarter Management.'));
    assert.ok(!homeText.includes('Choose a Court Business'), 'Root URL must NOT display VenueDirectory');
    assert.ok(!/equipment rental|rent paddles|rent rackets/i.test(homeText), 'Customer homepage must NOT advertise unfinished equipment rentals');

    // Public nav & footer verification
    const headerText = (await page.locator('header').textContent()) || '';
    assert.ok(headerText.includes('Home'));
    assert.ok(headerText.includes('Book a Court'));
    assert.ok(headerText.includes('For Business'));
    assert.ok(headerText.includes('Sign In'));
    assert.ok(headerText.includes('Find Your Court'));
    assert.ok(!headerText.includes('Owner Admin'), 'Public header must NOT expose Owner Admin');
    assert.ok(!headerText.includes('Facility Settings'), 'Public header must NOT expose Facility Settings');

    const footerText = (await page.locator('footer').textContent()) || '';
    assert.ok(footerText.includes('LockACourt'));
    assert.ok(footerText.includes('AratReserve'));
    assert.ok(footerText.includes('For Business'));
    assert.ok(!footerText.includes('Owner Reservations Portal'), 'Public footer must NOT expose admin link');
    assert.ok(!footerText.includes('Facility Settings'), 'Public footer must NOT expose settings link');

    await verifyAllImagesLoaded(page);

    const desktopOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth + 2
    );
    assert.equal(desktopOverflow, false, 'Desktop homepage must have zero horizontal overflow');
    await saveShot(page, 'stage424-desktop-homepage.png');

    // 2. Refreshing homepage stays on homepage
    await page.reload({ waitUntil: 'networkidle' });
    assert.equal(new URL(page.url()).pathname, '/', 'Refreshing homepage must remain on /');
    await page.getByRole('heading', { name: 'Your Next Game. Just a Few Taps Away.' }).waitFor({ timeout: 5000 });

    // 3. Clicking "Find Your Court" opens Step 1 (/book/sport) & browser Back/Forward works
    await page.getByTestId('hero-get-started-cta').click();
    await page.waitForURL('**/book/sport');
    await page.getByRole('heading', { name: 'Choose Your Sport' }).waitFor({ timeout: 5000 });

    await page.goBack({ waitUntil: 'networkidle' });
    assert.equal(new URL(page.url()).pathname, '/');
    await page.goForward({ waitUntil: 'networkidle' });
    assert.equal(new URL(page.url()).pathname, '/book/sport');

    // 4. Selecting a sport card on homepage preselects sport & navigates to filtered venue selection
    await page.goto(`${demoBaseUrl}/`, { waitUntil: 'networkidle' });
    await page.getByTestId('homepage-sport-card-badminton').click();
    await page.waitForURL('**/book/venues');
    await page.getByRole('heading', { name: 'Browse Court Businesses' }).waitFor({ timeout: 5000 });
    const venueBody = (await page.locator('main').textContent()) || '';
    assert.ok(venueBody.includes('Badminton'), 'Venue page must show active Badminton filter');

    // Complete court + schedule selection cleanly
    const hermosaCard = page.locator('[data-testid^="venue-card-"]', { hasText: 'Hermosa Racquet Club' }).first();
    await hermosaCard.getByRole('button', { name: /Select Venue & View Schedule/i }).click();
    await page.waitForURL('**/book/schedule');

    const tomorrowManila = addDays(getTodayInManila(), 1);
    await page.locator(`[data-date="${tomorrowManila}"]`).click();
    await page.locator('button[data-slot-iso]', { hasText: '09:00 AM' }).first().click();
    assert.equal(
      await page.getByRole('button', { name: /Continue to Guest Details/i }).isDisabled(),
      false
    );

    // 5. Navigate to /partners ("LockaCourt for Business") via For Business / Hero button
    await page.goto(`${demoBaseUrl}/`, { waitUntil: 'networkidle' });
    await page.getByTestId('explore-business-cta').click();
    await page.waitForURL('**/partners');
    await page.getByRole('heading', { name: 'You Manage the Courts. We Simplify the Bookings.' }).waitFor({ timeout: 5000 });

    // Navbar primary CTA adapts to Become a Partner on /partners
    assert.ok(
      ((await page.getByTestId('navbar-primary-cta').textContent()) || '').includes('Become a Partner'),
      'Header primary CTA must adapt to Become a Partner on /partners'
    );

    const partnersText = (await page.locator('main').textContent()) || '';
    assert.ok(partnersText.includes('Run Your Courts. Not Your IT Department.'));
    assert.ok(partnersText.includes('Every Partner Gets the Full Experience.'));
    assert.ok(partnersText.includes('Building your own system vs. running on LockACourt'));
    assert.ok(partnersText.includes('No website development costs.'));
    assert.ok(!partnersText.includes('We Earn When You Earn'), '/partners must NOT show a prominent 5% pricing block');
    assert.ok(!/100%\s*free|free\s*platform|entirely\s*free/i.test(partnersText), '/partners must NOT claim the platform is free');

    // Verify ProductShowcase interactive tabs
    await page.getByRole('tab', { name: 'Financial View' }).click();
    assert.ok(((await page.locator('main').textContent()) || '').includes('Owner net proceeds'));
    await page.getByRole('tab', { name: 'Equipment Catalog' }).click();
    assert.ok(((await page.locator('main').textContent()) || '').includes('In Development'));
    await page.getByRole('tab', { name: 'Owner Dashboard' }).click();

    // Verify Court Utilization & Gross Revenue Potential Calculator interactivity
    assert.equal(await page.getByTestId('calc-courts-val').textContent(), '14 courts');
    const beforeProjected = await page.getByTestId('calc-projected-gross').textContent();
    await page.getByLabel('Number of courts numeric input').fill('10');
    const afterProjected = await page.getByTestId('calc-projected-gross').textContent();
    assert.notEqual(afterProjected, beforeProjected, 'Changing courts count must recalculate projected gross');
    await page.getByLabel('Number of courts numeric input').fill('14');

    // Verify FAQ expansion toggle
    const earnFaqBtn = page.getByRole('button', { name: 'How does LockACourt earn?' });
    assert.equal(await earnFaqBtn.getAttribute('aria-expanded'), 'false');
    await earnFaqBtn.click();
    assert.equal(await earnFaqBtn.getAttribute('aria-expanded'), 'true');
    assert.ok(
      ((await page.locator('main').textContent()) || '').includes('commission-based business model')
    );

    await verifyAllImagesLoaded(page, 1);
    const partnersOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth + 2
    );
    assert.equal(partnersOverflow, false, 'Desktop /partners must have zero horizontal overflow');
    await saveShot(page, 'stage424-desktop-partners.png');

    // Clicking Become a LockACourt Partner on /partners opens registration modal
    await page.getByTestId('partners-register-cta').click();
    await page.getByTestId('auth-modal-dialog').getByRole('heading', { name: 'Become a LockACourt Partner' }).waitFor({ timeout: 5000 });
    await page.getByRole('button', { name: 'Close modal' }).click();

    // 6. Unauthorized access to /admin and /settings MUST be blocked
    await page.goto(`${demoBaseUrl}/admin`, { waitUntil: 'networkidle' });
    await page.getByTestId('protected-management-gate').waitFor({ timeout: 5000 });
    assert.ok(
      !((await page.locator('main').textContent()) || '').includes('Export CSV'),
      'Unauthenticated visitor on /admin must NOT see reservation management UI'
    );

    await page.goto(`${demoBaseUrl}/settings`, { waitUntil: 'networkidle' });
    await page.getByTestId('protected-management-gate').waitFor({ timeout: 5000 });

    // 7. Signing in via Sign In modal unlocks Management Portal (/settings -> /admin navigation inside portal)
    await page.locator('header').getByRole('button', { name: 'Sign In' }).click();
    await page.getByRole('heading', { name: 'Welcome Back' }).waitFor({ timeout: 5000 });
    await page.getByRole('button', { name: /Sample Pickleball Facility/i }).click();
    await page.getByTestId('management-portal-nav').waitFor({ timeout: 5000 });
    await page.getByRole('heading', { name: /Facility Settings & Court Catalog/i }).waitFor({ timeout: 5000 });
    await page.getByTestId('nav-overview').click();
    await page.waitForURL('**/admin', { timeout: 5000 });
    await page.getByTestId('portal-overview-page').waitFor({ timeout: 5000 });
    await page.getByTestId('nav-financials').click();
    await page.waitForURL('**/admin/financials', { timeout: 5000 });
    await page.getByRole('heading', { name: /Financial Summary & Payout Breakdown/i }).waitFor({ timeout: 5000 });

    // Sign out revokes portal access
    await page.locator('header').getByRole('button', { name: 'Sign out' }).click();
    await page.getByTestId('protected-management-gate').waitFor({ timeout: 5000 });

    assert.equal(consoleErrors.length, 0, `Desktop console errors: ${consoleErrors.join('; ')}`);
    assert.equal(pageErrors.length, 0, `Desktop page errors: ${pageErrors.join('; ')}`);
    await desktopContext.close();
    console.log('  [PASS] Suite 1: Desktop Homepage (/), /partners, Calculator, FAQ, Booking & Protected Routes');

    // =========================================================================
    // SUITE 2: Mobile Homepage & /partners Layout + Drawer (390x844)
    // =========================================================================
    const mobileContext = await browser.newContext({
      viewport: { width: 390, height: 844 },
      timezoneId: 'Asia/Manila',
    });
    const mPage = await mobileContext.newPage();
    await mPage.goto(`${demoBaseUrl}/`, { waitUntil: 'networkidle' });
    await mPage.getByRole('heading', { name: 'Your Next Game. Just a Few Taps Away.' }).waitFor({ timeout: 5000 });

    const mobileHeaderHeight = await mPage.locator('header').evaluate((el: Element) => el.getBoundingClientRect().height);
    assert.ok(mobileHeaderHeight <= 126, `Mobile sticky header (${mobileHeaderHeight}px) must be <= 15% of 844px viewport`);

    const mobileOverflow = await mPage.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth + 2
    );
    assert.equal(mobileOverflow, false, 'Mobile homepage must have zero horizontal overflow');
    await saveShot(mPage, 'stage424-mobile-homepage.png');

    // Verify mobile drawer menu navigation items
    await mPage.getByRole('button', { name: 'Toggle navigation menu' }).click();
    const mobileDrawerText = (await mPage.locator('header').textContent()) || '';
    assert.ok(mobileDrawerText.includes('Home'));
    assert.ok(mobileDrawerText.includes('Book a Court'));
    assert.ok(mobileDrawerText.includes('For Business'));
    assert.ok(mobileDrawerText.includes('Sign In'));
    assert.ok(!mobileDrawerText.includes('Owner Admin'));
    assert.ok(!mobileDrawerText.includes('Facility Settings'));

    // Navigate to /partners via mobile drawer
    await mPage.locator('header').getByRole('button', { name: 'For Business' }).click();
    await mPage.waitForURL('**/partners');
    await mPage.getByRole('heading', { name: 'You Manage the Courts. We Simplify the Bookings.' }).waitFor({ timeout: 5000 });

    const mobilePartnersOverflow = await mPage.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth + 2
    );
    assert.equal(mobilePartnersOverflow, false, 'Mobile /partners must have zero horizontal overflow');
    await saveShot(mPage, 'stage424-mobile-partners.png');
    await mobileContext.close();
    console.log('  [PASS] Suite 2: Mobile (390x844) Homepage, /partners, Header Cap & Drawer Navigation');

    await stopChild(demoVite);
    demoVite = null;

    // =========================================================================
    // SUITE 3: Live Supabase Mode — Homepage on /, Filtered Active Sports, Visibility & Route Protection
    // =========================================================================
    const liveFacId = 'a2222222-2222-4222-8222-222222222222';
    const inactiveFacId = 'a3333333-3333-4333-8333-333333333333';
    const testOnlyFacId = 'a4444444-4444-4444-8444-444444444444';

    mockSupabaseServer = http.createServer((req, res) => {
      res.setHeader('Access-Control-Allow-Origin', '*');
      const reqHeaders = req.headers['access-control-request-headers'];
      res.setHeader(
        'Access-Control-Allow-Headers',
        typeof reqHeaders === 'string' && reqHeaders.length > 0 ? reqHeaders : '*'
      );
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
      if (req.method === 'OPTIONS') {
        res.writeHead(204);
        res.end();
        return;
      }

      const urlPath = req.url || '';
      if (urlPath.startsWith('/rest/v1/facilities')) {
        const onlyNonDemo = urlPath.includes('is_demo=eq.false');
        const rows = [
          {
            id: liveFacId,
            organization_id: 'b2222222-2222-4222-8222-222222222222',
            app_type: 'lockacourt',
            name: 'Manila Bay Pickleball Club',
            slug: 'manila-bay-pickleball',
            tagline: 'Public Live Active Club',
            address: 'Roxas Blvd, Pasay City, Metro Manila',
            timezone: 'Asia/Manila',
            currency: '₱',
            open_hour: 7,
            close_hour: 22,
            default_hourly_rate: 450,
            booking_confirmation_mode: 'instant',
            hold_duration_minutes: 15,
            is_active: true,
            is_demo: false,
          },
        ];
        if (!onlyNonDemo) {
          rows.push({
            id: testOnlyFacId,
            organization_id: 'b4444444-4444-4444-8444-444444444444',
            app_type: 'lockacourt',
            name: 'Hidden Test Facility',
            slug: 'hidden-test-facility',
            tagline: 'Internal Test Venue',
            address: 'Test City',
            timezone: 'Asia/Manila',
            currency: '₱',
            open_hour: 8,
            close_hour: 20,
            default_hourly_rate: 300,
            booking_confirmation_mode: 'instant',
            hold_duration_minutes: 15,
            is_active: true,
            is_demo: true,
          });
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(rows));
        return;
      }

      if (urlPath.startsWith('/rest/v1/courts')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify([
            {
              id: 'c2222222-2222-4222-8222-222222222221',
              facility_id: liveFacId,
              name: 'Bayfront Pickleball 1',
              sport_type: 'Pickleball',
              hourly_rate: 450,
              is_enabled: true,
              display_order: 1,
            },
            {
              id: 'c3333333-3333-4333-8333-333333333331',
              facility_id: inactiveFacId,
              name: 'Inactive Squash 1',
              sport_type: 'Squash',
              hourly_rate: 500,
              is_enabled: true,
              display_order: 1,
            },
            {
              id: 'c4444444-4444-4444-8444-444444444441',
              facility_id: testOnlyFacId,
              name: 'Test Tennis 1',
              sport_type: 'Tennis',
              hourly_rate: 500,
              is_enabled: true,
              display_order: 1,
            },
          ])
        );
        return;
      }

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('[]');
    });

    await new Promise<void>((resolve) => mockSupabaseServer!.listen(0, '127.0.0.1', resolve));
    const mockAddr = mockSupabaseServer.address() as { port: number };
    const mockSupabaseUrl = `http://127.0.0.1:${mockAddr.port}`;
    const livePort = await getFreePort();
    liveVite = await startViteServer(livePort, {
      VITE_SUPABASE_URL: mockSupabaseUrl,
      VITE_SUPABASE_PUBLISHABLE_KEY: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.stage424_live_mock_publishable_key',
    });

    const liveContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const lPage = await liveContext.newPage();

    // Opening / in live mode MUST show Homepage, NOT VenueDirectory
    await lPage.goto(`http://127.0.0.1:${livePort}/`, { waitUntil: 'networkidle' });
    await lPage.getByRole('heading', { name: 'Your Next Game. Just a Few Taps Away.' }).waitFor({ timeout: 10000 });
    await lPage.getByTestId('homepage-sport-card-pickleball').waitFor({ timeout: 5000 });

    const liveHomeText = (await lPage.locator('main').textContent()) || '';
    assert.ok(!liveHomeText.includes('Choose a Court Business'), 'Live / must display homepage, not directory');
    assert.equal(
      await lPage.getByTestId('homepage-sport-card-squash').count(),
      0,
      'Inactive facility sport (Squash) must NOT be advertised on homepage'
    );
    assert.equal(
      await lPage.getByTestId('homepage-sport-card-tennis').count(),
      0,
      'Test-only facility sport (Tennis) must NOT be advertised on homepage'
    );

    // Direct route /directory still preserves VenueDirectory cleanly
    await lPage.goto(`http://127.0.0.1:${livePort}/directory`, { waitUntil: 'networkidle' });
    await lPage.getByRole('heading', { name: 'Manila Bay Pickleball Club' }).waitFor({ timeout: 5000 });
    assert.ok(
      !((await lPage.locator('main').textContent()) || '').includes('Hidden Test Facility'),
      'Public directory must exclude test-only (is_demo=true) facilities'
    );

    // Unauthenticated /admin blocked even in live mode
    await lPage.goto(`http://127.0.0.1:${livePort}/admin`, { waitUntil: 'networkidle' });
    await lPage.getByTestId('protected-management-gate').waitFor({ timeout: 5000 });

    await liveContext.close();
    console.log('  [PASS] Suite 3: Live Supabase Homepage Root Route, Public Visibility Filtering & Route Protection');
    console.log('\nALL STAGE 4.2.4 PUBLIC WEBSITE & NAVIGATION BROWSER TESTS PASSED!');
  } finally {
    await stopChild(demoVite);
    await stopChild(liveVite);
    if (mockSupabaseServer) {
      await new Promise<void>((resolve) => mockSupabaseServer!.close(() => resolve()));
    }
    await browser.close();
  }
}

run().catch((err) => {
  console.error('\n[FAIL] Stage 4.2.4 Homepage Regression Suite Failed:', err);
  process.exit(1);
});
