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
      srv.close(() => resolve(addr.port));
    });
  });
}

async function waitForHttpReady(url: string, timeoutMs = 20000): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timed out waiting for server at ${url}`);
}

async function startViteServer(
  port: number,
  envOverrides: Record<string, string>
): Promise<ChildProcess> {
  const viteBin = path.resolve(process.cwd(), 'node_modules/vite/bin/vite.js');
  const child = spawn(
    process.execPath,
    [viteBin, '--port', String(port), '--host', '127.0.0.1', '--strictPort'],
    {
      cwd: process.cwd(),
      env: { ...process.env, ...envOverrides },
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

async function saveShot(page: any, filename: string) {
  if (!SAVE_SCREENSHOTS) return;
  if (!fs.existsSync(ARTIFACT_SCREENSHOT_DIR)) return;
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(150);
  await page.screenshot({ path: path.join(ARTIFACT_SCREENSHOT_DIR, filename), fullPage: true });
}

function getTodayInManila(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Manila',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

function getIsoHourManila(ymd: string, hour: number): string {
  // Asia/Manila is fixed UTC+08:00
  const [y, m, d] = ymd.split('-').map((n) => parseInt(n, 10));
  return new Date(Date.UTC(y, m - 1, d, hour - 8, 0, 0)).toISOString();
}

async function verifyLogoImagesLoaded(page: any) {
  const states = await page.evaluate(() =>
    Array.from(document.querySelectorAll('img'))
      .filter((img) => (img.getAttribute('src') || '').includes('/assets/brand/lockacourt-'))
      .map((img) => ({
        src: img.getAttribute('src'),
        complete: img.complete,
        naturalWidth: img.naturalWidth,
      }))
  );
  assert.ok(states.length >= 1, 'Expected LockACourt logo <img> on page');
  for (const s of states) {
    assert.ok(s.complete && s.naturalWidth > 0, `Logo image failed to load: ${s.src}`);
  }
}

async function run() {
  console.log('Running Stage 4.2.5 Logo Integration & Owner Dashboard Headless Browser Suite...');
  const pw = await loadPlaywright();
  const browser = await pw.chromium.launch({ headless: true });

  let demoVite: ChildProcess | null = null;
  let liveVite: ChildProcess | null = null;
  let mockSupabaseServer: http.Server | null = null;

  try {
    // =========================================================================
    // SUITE 1: Preview Mode — Logo + Full Interactive Owner Dashboard + Staff Privacy Preview + Mobile
    // =========================================================================
    const demoPort = await getFreePort();
    demoVite = await startViteServer(demoPort, {
      VITE_SUPABASE_URL: '',
      VITE_SUPABASE_PUBLISHABLE_KEY: '',
      VITE_SUPABASE_ANON_KEY: '',
    });
    const demoBase = `http://127.0.0.1:${demoPort}`;

    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      timezoneId: 'Asia/Manila',
    });
    const page = await context.newPage();

    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    page.on('console', (msg: any) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err: any) => pageErrors.push(String(err)));

    // 1. Check logo on public homepage (Header & Footer)
    await page.goto(`${demoBase}/`, { waitUntil: 'networkidle' });
    await verifyLogoImagesLoaded(page);
    await saveShot(page, 'stage425-desktop-homepage-logo.png');

    // 2. Open Sign In modal, check logo, and sign in to Sample Pickleball Facility
    await page.locator('header').getByRole('button', { name: 'Sign In' }).click();
    await page.getByTestId('auth-modal-dialog').waitFor({ timeout: 5000 });
    await verifyLogoImagesLoaded(page);
    await page.getByRole('button', { name: /Sample Pickleball Facility/i }).click();
    await page.getByTestId('management-portal-nav').waitFor({ timeout: 5000 });

    // Navigate to Overview then Financial Reports
    await page.getByTestId('nav-overview').click();
    await page.waitForURL('**/admin', { timeout: 5000 });
    await page.getByTestId('portal-overview-page').waitFor({ timeout: 5000 });
    await saveShot(page, 'stage425-desktop-owner-dashboard.png');

    await page.getByTestId('nav-financials').click();
    await page.waitForURL('**/admin/financials', { timeout: 5000 });
    await page.getByTestId('financial-intelligence-section').waitFor({ timeout: 5000 });

    // Verify financial separation: confirmed booking value > 0 while verified paid revenue == ₱0.00
    const confirmedValText = (await page.getByTestId('metric-confirmed-value').textContent()) || '';
    const verifiedPaidText = (await page.getByTestId('metric-verified-paid-revenue').textContent()) || '';
    const commissionText = (await page.getByTestId('metric-actual-commission').textContent()) || '';
    assert.ok(!confirmedValText.includes('₱0.00'), `Confirmed face value should reflect preview bookings, got ${confirmedValText}`);
    assert.ok(verifiedPaidText.includes('₱0.00'), `Verified paid must remain ₱0.00 without captured payments, got ${verifiedPaidText}`);
    assert.ok(commissionText.includes('₱0.00'), `Platform commission must remain ₱0.00 when paid revenue is ₱0.00, got ${commissionText}`);

    // Verify zero horizontal overflow
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 2),
      false,
      'Desktop dashboard overview must have zero horizontal overflow'
    );

    // 3. Test Notifications module + mark read
    await page.getByTestId('notification-center-trigger').click();
    await page.getByTestId('notifications-page').waitFor({ timeout: 5000 });
    const badgeBefore = Number((await page.getByTestId('notification-unread-badge').textContent()) || '0');
    assert.ok(badgeBefore >= 1, 'Notification Center must list unread alerts');
    await saveShot(page, 'stage425-desktop-notifications.png');
    await page.getByRole('button', { name: 'Mark all read' }).click();
    assert.equal(await page.getByTestId('notification-unread-badge').count(), 0);

    // 4. Test Interactive Schedule Calendar (Day Grid -> click pending booking -> Approve Hold -> Week Grid)
    await page.getByTestId('nav-schedule').click();
    await page.getByTestId('court-schedule-calendar').waitFor({ timeout: 5000 });
    await page.getByTestId('calendar-slot-PKB-DEMO-03').click();
    await page.getByTestId('calendar-reservation-inspector').waitFor({ timeout: 5000 });
    await saveShot(page, 'stage425-desktop-schedule-calendar.png');

    await page.getByRole('button', { name: /Approve Hold/i }).click();
    await page.waitForTimeout(200);
    const inspectorText = (await page.getByTestId('calendar-reservation-inspector').textContent()) || '';
    assert.ok(inspectorText.toLowerCase().includes('confirmed'), 'Approving hold must update calendar inspector status');
    await page.getByRole('button', { name: '7-Day Week' }).click();
    await page.getByRole('button', { name: 'Day Grid' }).click();

    // 5. Test Business Analytics module + Date filters
    await page.getByTestId('nav-analytics').click();
    await page.getByTestId('occupancy-analytics-card').waitFor({ timeout: 5000 });
    await page.getByTestId('court-performance-table').waitFor({ timeout: 5000 });
    await page.getByTestId('date-filter-today').click();
    await page.getByTestId('date-filter-all').click();

    // 6. Test Preview Staff Privacy switcher (must hide financials!)
    await page.getByTestId('preview-role-staff-btn').click();
    await page.getByTestId('nav-financials').click();
    await page.getByTestId('staff-financial-privacy-notice').waitFor({ timeout: 5000 });
    await saveShot(page, 'stage425-desktop-staff-privacy.png');

    // Switch back to Owner preview & verify Export CSV triggers download on Reservations page
    await page.getByTestId('preview-role-owner-btn').click();
    await page.getByTestId('nav-reservations').click();
    await page.getByTestId('reservations-management-view').waitFor({ timeout: 5000 });
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByTestId('export-csv-btn').click(),
    ]);
    assert.ok(download.suggestedFilename().endsWith('.csv'));

    // 7. Mobile Viewport (390x844) responsiveness check
    const mContext = await browser.newContext({
      viewport: { width: 390, height: 844 },
      timezoneId: 'Asia/Manila',
    });
    const mPage = await mContext.newPage();
    await mPage.goto(`${demoBase}/`, { waitUntil: 'networkidle' });
    const mobileHeaderHeight = await mPage.locator('header').evaluate((el: Element) => el.getBoundingClientRect().height);
    assert.ok(mobileHeaderHeight <= 126, `Mobile header (${mobileHeaderHeight}px) must stay <= 126px`);

    await mPage.getByRole('button', { name: 'Toggle navigation menu' }).click();
    await mPage.locator('header').getByRole('button', { name: 'Sign In' }).click();
    await mPage.getByRole('button', { name: /Sample Pickleball Facility/i }).click();
    await mPage.getByTestId('mobile-sidebar-toggle').click();
    await mPage.getByTestId('nav-financials').click();
    await mPage.waitForURL('**/admin/financials', { timeout: 5000 });
    await mPage.getByTestId('financial-intelligence-section').waitFor({ timeout: 5000 });
    const mobileDashOverflow = await mPage.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth + 2
    );
    assert.equal(mobileDashOverflow, false, 'Mobile dashboard must have zero horizontal overflow');
    await saveShot(mPage, 'stage425-mobile-dashboard.png');
    await mContext.close();

    assert.equal(consoleErrors.length, 0, `Preview console errors: ${consoleErrors.join('; ')}`);
    assert.equal(pageErrors.length, 0, `Preview page errors: ${pageErrors.join('; ')}`);
    await context.close();
    console.log('  [PASS] Suite 1: Logo Integration, Preview Owner Dashboard, Calendar, Notifications, CSV & Mobile');

    await stopChild(demoVite);
    demoVite = null;

    // =========================================================================
    // SUITE 2: Mock Live Supabase Mode — Multi-Facility + Ledger Payments + Staff RLS Privacy + Empty DB Isolation
    // =========================================================================
    const orgId = '11111111-1111-4111-8111-111111111111';
    const facPrimaryId = '22222222-2222-4222-8222-222222222221';
    const facEmptyId = '22222222-2222-4222-8222-222222222222';
    const court1Id = '33333333-3333-4333-8333-333333333331';
    const court2Id = '33333333-3333-4333-8333-333333333332';
    const todayYmd = getTodayInManila();
    let activeUserRole: 'owner' | 'staff' = 'owner';

    const makeFakeJwt = (sub: string, email: string) => {
      const h = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
      const p = Buffer.from(
        JSON.stringify({ sub, email, role: 'authenticated', exp: Math.floor(Date.now() / 1000) + 3600 })
      ).toString('base64url');
      return `${h}.${p}.mock_sig`;
    };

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
      const userObj =
        activeUserRole === 'owner'
          ? { id: 'aaaa1111-1111-4111-8111-111111111111', email: 'owner@manilaclub.com', aud: 'authenticated' }
          : { id: 'aaaa2222-2222-4222-8222-222222222222', email: 'staff@manilaclub.com', aud: 'authenticated' };

      if (urlPath.startsWith('/auth/v1/token')) {
        let body = '';
        req.on('data', (c) => (body += c));
        req.on('end', () => {
          const parsed = JSON.parse(body || '{}');
          activeUserRole = String(parsed.email || '').includes('staff') ? 'staff' : 'owner';
          const u =
            activeUserRole === 'owner'
              ? { id: 'aaaa1111-1111-4111-8111-111111111111', email: 'owner@manilaclub.com', aud: 'authenticated' }
              : { id: 'aaaa2222-2222-4222-8222-222222222222', email: 'staff@manilaclub.com', aud: 'authenticated' };
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              access_token: makeFakeJwt(u.id, u.email),
              token_type: 'bearer',
              expires_in: 3600,
              refresh_token: 'mock_refresh',
              user: u,
            })
          );
        });
        return;
      }

      if (urlPath.startsWith('/auth/v1/user')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(userObj));
        return;
      }

      if (urlPath.startsWith('/rest/v1/organization_members')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify([
            {
              id: 'mem-1',
              organization_id: orgId,
              user_id: userObj.id,
              role: activeUserRole,
              created_at: '2026-11-01T00:00:00Z',
            },
          ])
        );
        return;
      }

      if (urlPath.startsWith('/rest/v1/organizations')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify([
            { id: orgId, name: 'Manila Athletic Group', slug: 'manila-athletic', is_demo: false, created_at: '2026-11-01T00:00:00Z' },
          ])
        );
        return;
      }

      if (urlPath.startsWith('/rest/v1/facilities')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify([
            {
              id: facPrimaryId,
              organization_id: orgId,
              app_type: 'courtbook',
              name: 'BGC Flagship Courts',
              slug: 'bgc-flagship',
              timezone: 'Asia/Manila',
              currency: '₱',
              open_hour: 7,
              close_hour: 22,
              default_hourly_rate: 500,
              is_active: true,
              is_demo: false,
            },
            {
              id: facEmptyId,
              organization_id: orgId,
              app_type: 'courtbook',
              name: 'Makati Rooftop Annex',
              slug: 'makati-rooftop',
              timezone: 'Asia/Manila',
              currency: '₱',
              open_hour: 8,
              close_hour: 21,
              default_hourly_rate: 450,
              is_active: true,
              is_demo: false,
            },
          ])
        );
        return;
      }

      if (urlPath.startsWith('/rest/v1/courts')) {
        const isEmptyFac = urlPath.includes(facEmptyId);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify(
            isEmptyFac
              ? [
                  {
                    id: court2Id,
                    facility_id: facEmptyId,
                    name: 'Rooftop Court 1',
                    sport_type: 'Pickleball',
                    hourly_rate: 450,
                    is_enabled: true,
                    display_order: 1,
                  },
                ]
              : [
                  {
                    id: court1Id,
                    facility_id: facPrimaryId,
                    name: 'Flagship Court 1',
                    sport_type: 'Pickleball',
                    hourly_rate: 500,
                    is_enabled: true,
                    display_order: 1,
                  },
                ]
          )
        );
        return;
      }

      if (urlPath.startsWith('/rest/v1/reservations')) {
        const isEmptyFac = urlPath.includes(facEmptyId);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify(
            isEmptyFac
              ? []
              : [
                  {
                    id: '44444444-4444-4444-8444-444444444441',
                    facility_id: facPrimaryId,
                    court_id: court1Id,
                    reference_code: 'LC-LIVE-01',
                    customer_name: 'Elena Villanueva',
                    customer_phone: '+63 917 888 0101',
                    booking_date: todayYmd,
                    start_time: getIsoHourManila(todayYmd, 9),
                    end_time: getIsoHourManila(todayYmd, 11),
                    time_slot_label: '09:00 AM – 11:00 AM',
                    duration_minutes: 120,
                    price: 1000,
                    status: 'confirmed',
                    created_at: new Date().toISOString(),
                  },
                  {
                    id: '44444444-4444-4444-8444-444444444442',
                    facility_id: facPrimaryId,
                    court_id: court1Id,
                    reference_code: 'LC-LIVE-02',
                    customer_name: 'Carlos Mendoza',
                    customer_phone: '+63 918 777 0202',
                    booking_date: todayYmd,
                    start_time: getIsoHourManila(todayYmd, 18),
                    end_time: getIsoHourManila(todayYmd, 19),
                    time_slot_label: '06:00 PM – 07:00 PM',
                    duration_minutes: 60,
                    price: 500,
                    status: 'confirmed',
                    created_at: new Date().toISOString(),
                  },
                ]
          )
        );
        return;
      }

      if (urlPath.startsWith('/rest/v1/organization_balances')) {
        assert.equal(activeUserRole, 'owner', 'Staff MUST NOT query organization_balances');
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            organization_id: orgId,
            currency: 'PHP',
            total_gross_settled: 800,
            total_commission_paid: 40,
            total_withdrawn: 0,
            pending_payout_amount: 0,
            unsettled_clearing_amount: 760,
            restricted_reserve_amount: 0,
            available_withdrawable_balance: 0,
            negative_recovery_balance: 0,
          })
        );
        return;
      }

      if (urlPath.startsWith('/rest/v1/payments')) {
        assert.equal(activeUserRole, 'owner', 'Staff MUST NOT query payments ledger');
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify([
            {
              id: '55555555-5555-4555-8555-555555555551',
              organization_id: orgId,
              facility_id: facPrimaryId,
              reservation_id: '44444444-4444-4444-8444-444444444441',
              provider_name: 'hitpay',
              status: 'partially_refunded',
              currency: 'PHP',
              expected_amount: 1000,
              captured_amount: 1000,
              refunded_amount: 200,
              commission_rate: 0.05,
              commission_amount: 50,
              owner_gross_share: 950,
              provider_fee_amount: 0,
              fee_allocation_status: 'undecided',
              captured_at: getIsoHourManila(todayYmd, 9),
              created_at: getIsoHourManila(todayYmd, 9),
            },
          ])
        );
        return;
      }

      if (urlPath.startsWith('/rest/v1/financial_transactions')) {
        assert.equal(activeUserRole, 'owner', 'Staff MUST NOT query financial_transactions');
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify([
            {
              id: '66666666-6666-4666-8666-666666666661',
              transaction_number: 101,
              organization_id: orgId,
              facility_id: facPrimaryId,
              transaction_type: 'booking_settlement',
              reference_id: '44444444-4444-4444-8444-444444444441',
              description: 'Settled court booking LC-LIVE-01 via HitPay',
              created_at: new Date().toISOString(),
            },
          ])
        );
        return;
      }

      if (urlPath.startsWith('/rest/v1/v_financial_reconciliation_overview')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            organization_id: orgId,
            currency: 'PHP',
            owner_gross_revenue_entitlement: 760,
            decomposition_drift: 0,
          })
        );
        return;
      }

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('[]');
    });

    await new Promise<void>((resolve) => mockSupabaseServer!.listen(0, '127.0.0.1', resolve));
    const mockPort = (mockSupabaseServer.address() as { port: number }).port;
    const livePort = await getFreePort();
    liveVite = await startViteServer(livePort, {
      VITE_SUPABASE_URL: `http://127.0.0.1:${mockPort}`,
      VITE_SUPABASE_PUBLISHABLE_KEY: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.stage425_mock_key',
    });

    const liveUrl = `http://127.0.0.1:${livePort}`;
    const ownerCtx = await browser.newContext({ viewport: { width: 1440, height: 900 }, timezoneId: 'Asia/Manila' });
    const oPage = await ownerCtx.newPage();

    await oPage.goto(`${liveUrl}/`, { waitUntil: 'networkidle' });
    await oPage.locator('header').getByRole('button', { name: 'Sign In' }).click();
    await oPage.locator('#auth-email-input').fill('owner@manilaclub.com');
    await oPage.locator('#auth-password-input').fill('StrongPass123!');
    await oPage.locator('form button[type="submit"]').click();
    await oPage.getByTestId('management-portal-nav').waitFor({ timeout: 5000 });
    await oPage.getByTestId('nav-financials').click();
    await oPage.waitForURL('**/admin/financials', { timeout: 5000 });

    await oPage.getByTestId('financial-intelligence-section').waitFor({ timeout: 5000 });
    // Confirmed value = ₱1,500.00 (1000 + 500), Verified Paid = ₱1,000.00, Refund = ₱200.00, Commission = ₱40.00, Entitlement = ₱760.00
    assert.ok(((await oPage.getByTestId('metric-confirmed-value').textContent()) || '').includes('1,500.00'));
    assert.ok(((await oPage.getByTestId('metric-verified-paid-revenue').textContent()) || '').includes('1,000.00'));
    assert.ok(((await oPage.getByTestId('metric-refund-adjustments').textContent()) || '').includes('200.00'));
    assert.ok(((await oPage.getByTestId('metric-actual-commission').textContent()) || '').includes('40.00'));
    assert.ok(((await oPage.getByTestId('metric-owner-entitlement').textContent()) || '').includes('760.00'));
    await saveShot(oPage, 'stage425-desktop-financial-ledger.png');

    // Facility switcher to Makati Rooftop Annex MUST show 0 live rows (authentic empty isolation)
    await oPage.getByTestId('facility-switcher').selectOption(facEmptyId);
    await oPage.getByTestId('nav-reservations').click();
    await oPage.getByRole('heading', { name: 'No Live Reservations Found' }).waitFor({ timeout: 5000 });
    await ownerCtx.close();

    // Staff Login test — financial endpoints MUST NOT be fetched & financial privacy UI rendered
    const staffCtx = await browser.newContext({ viewport: { width: 1440, height: 900 }, timezoneId: 'Asia/Manila' });
    const sPage = await staffCtx.newPage();
    await sPage.goto(`${liveUrl}/`, { waitUntil: 'networkidle' });
    await sPage.locator('header').getByRole('button', { name: 'Sign In' }).click();
    await sPage.locator('#auth-email-input').fill('staff@manilaclub.com');
    await sPage.locator('#auth-password-input').fill('StaffPass123!');
    await sPage.locator('form button[type="submit"]').click();
    await sPage.getByTestId('management-portal-nav').waitFor({ timeout: 5000 });
    await sPage.getByTestId('nav-financials').click();
    await sPage.waitForURL('**/admin/financials', { timeout: 5000 });
    await sPage.getByTestId('staff-financial-privacy-notice').waitFor({ timeout: 5000 });
    assert.equal(await sPage.getByTestId('metric-verified-paid-revenue').count(), 0);
    await staffCtx.close();

    console.log('  [PASS] Suite 2: Live Ledger Financial Separation, Multi-Facility Isolation & Staff Privacy');
    console.log('\nALL STAGE 4.2.5 LOGO & OWNER DASHBOARD BROWSER TESTS PASSED!');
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
  console.error('\n[FAIL] Stage 4.2.5 Dashboard Browser Test Failed:', err);
  process.exit(1);
});
