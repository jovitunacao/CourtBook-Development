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

async function run() {
  console.log('Running Stage 4.2.1 Headless Browser Booking Schedule Regression Tests...');
  const pw = await loadPlaywright();
  const browser = await pw.chromium.launch({ headless: true });

  let demoVite: ChildProcess | null = null;
  let liveVite: ChildProcess | null = null;
  let mockSupabaseServer: http.Server | null = null;

  try {
    // =========================================================================
    // SUITE A: Demo Mode + Asia/Manila Timezone Boundary (Host TZ = America/Los_Angeles)
    // =========================================================================
    const demoPort = await getFreePort();
    demoVite = await startViteServer(demoPort, {
      VITE_SUPABASE_URL: '',
      VITE_SUPABASE_PUBLISHABLE_KEY: '',
      VITE_SUPABASE_ANON_KEY: '',
    });
    const demoBaseUrl = `http://127.0.0.1:${demoPort}`;

    // Desktop context pinned strictly to America/Los_Angeles (UTC-8) vs facility Asia/Manila (UTC+8)
    const desktopContext = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      timezoneId: 'America/Los_Angeles',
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

    await page.goto(`${demoBaseUrl}/book/venues`, { waitUntil: 'networkidle' });
    await page.getByRole('heading', { name: 'Hermosa Racquet Club' }).waitFor({ timeout: 10000 });

    // Select Hermosa Racquet Club (open 07:00 - 22:00, Manila TZ)
    const hermosaCard = page.locator('[data-testid^="venue-card-"]', { hasText: 'Hermosa Racquet Club' }).first();
    await hermosaCard.getByRole('button', { name: /Select Venue & View Schedule/i }).click();
    await page.waitForURL('**/book/schedule');

    const todayManila = getTodayInManila();
    const tomorrowManila = addDays(todayManila, 1);

    // 1. Verify Quick Strip anchors strictly to Asia/Manila Today (even though browser TZ is UTC-8!)
    const firstQuickBtn = page.locator('[data-date]').first();
    assert.equal(
      await firstQuickBtn.getAttribute('data-date'),
      todayManila,
      'Quick strip Today button must match Asia/Manila today even from UTC-8 browser'
    );

    // 2. Click Tomorrow -> must stay selected and enable Tomorrow time slots
    await page.locator(`[data-date="${tomorrowManila}"]`).click();
    const dateDisplayAfterTomorrow = await page.getByTestId('selected-date-display').textContent();
    assert.ok(
      dateDisplayAfterTomorrow?.includes(tomorrowManila),
      `Selected date must stay on Tomorrow (${tomorrowManila}), got: ${dateDisplayAfterTomorrow}`
    );

    const nineAmSlot = page.locator('button[data-slot-iso]', { hasText: '09:00 AM' }).first();
    assert.equal(await nineAmSlot.isDisabled(), false, '09:00 AM Tomorrow must be enabled and clickable');

    // 3. Select 09:00 AM, switch Duration to 2 Hours -> must preserve Tomorrow & update to ₱840.00 + 4 spanned slots
    await nineAmSlot.click();
    await page.getByRole('button', { name: '2 Hours' }).click();

    const summaryAfter2h = await page.getByTestId('schedule-selection-summary').textContent();
    assert.ok(
      summaryAfter2h?.includes('09:00 AM – 11:00 AM'),
      `Expected 09:00 AM – 11:00 AM summary, got: ${summaryAfter2h}`
    );
    assert.ok(
      (await page.textContent('body'))?.includes('840.00'),
      'Expected 2-hour price ₱840.00 for ₱420/hr court'
    );
    assert.ok(
      (await page.locator('button[data-slot-iso]', { hasText: '09:30 AM' }).first().textContent())?.includes(
        'Included'
      ),
      'Consecutive slot 09:30 AM must show Included during 2-hour booking'
    );

    // 4. Test operating closing hour boundary with 3 Hours vs 30 Mins
    await page.getByRole('button', { name: '3 Hours' }).click();
    assert.equal(
      await page.locator('button[data-slot-iso]', { hasText: '07:30 PM' }).count(),
      0,
      '07:30 PM must be hidden for 3 Hours when close_hour is 22:00'
    );
    assert.equal(
      await page.locator('button[data-slot-iso]', { hasText: '07:00 PM' }).count(),
      1,
      '07:00 PM must be visible for 3 Hours when close_hour is 22:00'
    );
    await page.getByRole('button', { name: '30 Mins' }).click();
    assert.equal(
      await page.locator('button[data-slot-iso]', { hasText: '09:30 PM' }).count(),
      1,
      '09:30 PM must be visible for 30 Mins when close_hour is 22:00'
    );

    // 5. Test Full Monthly Calendar + Month Navigation (> and <) + Past Date Disabling + Date > 7 Days
    if (tomorrowManila.slice(0, 7) !== todayManila.slice(0, 7)) {
      await page.getByRole('button', { name: 'Previous month' }).click();
    }
    const monthLabelBefore = await page.getByTestId('calendar-month-label').textContent();
    await page.getByRole('button', { name: 'Previous month' }).isDisabled().then((disabled: boolean) => {
      assert.equal(disabled, true, 'Previous month must be disabled on current month');
    });

    await page.getByRole('button', { name: 'Next month' }).click();
    const monthLabelNext = await page.getByTestId('calendar-month-label').textContent();
    assert.notEqual(monthLabelNext, monthLabelBefore, 'Next month button must advance visible calendar month');

    // Pick the 15th day of next month
    const nextMonthDay15 = page.locator('button[data-calendar-date$="-15"]').first();
    const pickedFutureDate = await nextMonthDay15.getAttribute('data-calendar-date');
    assert.ok(pickedFutureDate && pickedFutureDate > tomorrowManila, 'Future month date must be selectable');
    await nextMonthDay15.click();
    assert.ok(
      (await page.getByTestId('selected-date-display').textContent())?.includes(pickedFutureDate),
      'Clicking calendar date in future month must update selectedDate'
    );

    // Go back to current month and verify yesterday (in Manila) is disabled
    await page.getByRole('button', { name: 'Previous month' }).click();
    assert.equal(await page.getByTestId('calendar-month-label').textContent(), monthLabelBefore);
    const yesterdayManila = addDays(todayManila, -1);
    const yesterdayBtn = page.locator(`button[data-calendar-date="${yesterdayManila}"]`);
    if ((await yesterdayBtn.count()) > 0) {
      assert.equal(await yesterdayBtn.isDisabled(), true, 'Past date in current month must be disabled');
    }

    // Re-pick future month 15th + 2 Hours + 09:00 PM -> proceed to Guest Details -> return to Schedule
    await page.getByRole('button', { name: 'Next month' }).click();
    await page.locator(`button[data-calendar-date="${pickedFutureDate}"]`).click();
    await page.getByRole('button', { name: '2 Hours' }).click();
    await page.locator('button[data-slot-iso]', { hasText: '07:00 PM' }).first().click();

    await saveShot(page, 'stage421-desktop-schedule-selected.png');

    // Navigate to Guest Details and verify summary matches Asia/Manila 07:00 PM – 09:00 PM
    await page.getByRole('button', { name: /Continue to Guest Details/i }).click();
    await page.waitForURL('**/book/details');
    await page.getByText('Booking Review').waitFor({ timeout: 5000 });
    await saveShot(page, 'stage421-desktop-guest-summary.png');
    const guestBody = (await page.locator('main').textContent()) || '';
    assert.ok(guestBody.includes(pickedFutureDate), `Guest summary must show ${pickedFutureDate}, got: ${guestBody}`);
    assert.ok(
      guestBody.includes('07:00 PM – 09:00 PM (120 mins)'),
      `Guest summary must preserve Asia/Manila 07:00 PM – 09:00 PM even under America/Los_Angeles TZ, got: ${guestBody}`
    );

    // Return to schedule -> verify selections preserved!
    await page.getByRole('button', { name: /Back to Court Schedule/i }).click();
    await page.waitForURL('**/book/schedule');
    assert.ok(
      (await page.getByTestId('schedule-selection-summary').textContent())?.includes('07:00 PM – 09:00 PM'),
      'Returning to /book/schedule must preserve selected date, duration, and time slot'
    );

    // 6. Switch courts within Hermosa Racquet Club (Tetuan Badminton Court = ₱320/hr) -> clears slot cleanly
    await page.getByRole('button', { name: /Tetuan Badminton Court/i }).click();
    assert.ok((await page.textContent('body'))?.includes('640.00'), 'Court switch must recalculate rate (2h * ₱320 = ₱640.00)');
    assert.equal(
      await page.getByRole('button', { name: /Continue to Guest Details/i }).isDisabled(),
      true,
      'Switching court must clear prior court time slot before proceeding'
    );

    // 7. Switch venue via Change Venue -> clears prior venue court & loads new facility
    await page.getByRole('button', { name: /Change Venue/i }).click();
    await page.waitForURL('**/book/venues');
    const apexCard = page.locator('[data-testid^="venue-card-"]', { hasText: 'Apex Pickleball' }).first();
    await apexCard.getByRole('button', { name: /Select Venue & View Schedule/i }).click();
    await page.waitForURL('**/book/schedule');
    assert.ok((await page.textContent('body'))?.includes('Apex Pickleball'), 'New facility must be active');

    // Check zero horizontal overflow on desktop
    const desktopOverflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 2);
    assert.equal(desktopOverflow, false, 'Desktop /book/schedule must have no horizontal overflow');

    assert.equal(consoleErrors.length, 0, `Expected zero console errors on desktop, got: ${consoleErrors.join('; ')}`);
    assert.equal(pageErrors.length, 0, `Expected zero uncaught page errors on desktop, got: ${pageErrors.join('; ')}`);
    await desktopContext.close();
    console.log('  [PASS] Suite A1: Desktop Demo Schedule, Timezone (UTC-8 vs Asia/Manila), Calendar, Duration, Court/Venue Switch, Summary Roundtrip');

    // Mobile viewport check (390x844)
    const mobileContext = await browser.newContext({
      viewport: { width: 390, height: 844 },
      timezoneId: 'Asia/Manila',
    });
    const mPage = await mobileContext.newPage();
    const mConsoleErrors: string[] = [];
    mPage.on('console', (msg: any) => {
      if (msg.type() === 'error') mConsoleErrors.push(msg.text());
    });

    await mPage.goto(`${demoBaseUrl}/book/venues`, { waitUntil: 'networkidle' });
    await mPage.locator('[data-testid^="venue-card-"]', { hasText: 'Hermosa Racquet Club' }).first()
      .getByRole('button', { name: /Select Venue & View Schedule/i }).click();
    await mPage.waitForURL('**/book/schedule');
    await mPage.locator(`[data-date="${tomorrowManila}"]`).click();
    await mPage.getByRole('button', { name: '2 Hours' }).click();
    await mPage.locator('button[data-slot-iso]', { hasText: '10:00 AM' }).first().click();

    assert.ok(
      (await mPage.getByTestId('schedule-selection-summary').textContent())?.includes('10:00 AM – 12:00 PM'),
      'Mobile schedule summary must reflect Tomorrow 10:00 AM – 12:00 PM'
    );
    const mobileOverflow = await mPage.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 2);
    assert.equal(mobileOverflow, false, 'Mobile /book/schedule must have no horizontal overflow');
    await saveShot(mPage, 'stage421-mobile-schedule-selected.png');
    assert.equal(mConsoleErrors.length, 0, `Expected zero mobile console errors, got: ${mConsoleErrors.join('; ')}`);
    await mobileContext.close();
    console.log('  [PASS] Suite A2: Mobile (390x844) Schedule, Calendar & Multi-Slot Layout');

    await stopChild(demoVite);
    demoVite = null;

    // =========================================================================
    // SUITE B: Supabase-Backed Mode (Mocked PostgREST + get_court_busy_slots + Error Recovery)
    // =========================================================================
    const mockFacId = 'a1111111-1111-4111-8111-111111111111';
    const mockOrgId = 'b1111111-1111-4111-8111-111111111111';
    const mockCourtId = 'c1111111-1111-4111-8111-111111111111';
    let failNextBusyRpc = false;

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
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify([
            {
              id: mockFacId,
              organization_id: mockOrgId,
              app_type: 'lockacourt',
              name: 'Live Verified Makati Club',
              slug: 'live-makati-club',
              tagline: 'Live Supabase Test Club',
              address: 'Salcedo Village, Makati City, Metro Manila',
              timezone: 'Asia/Manila',
              currency: '₱',
              open_hour: 8,
              close_hour: 21,
              default_hourly_rate: 500,
              booking_confirmation_mode: 'instant',
              hold_duration_minutes: 15,
              is_active: true,
              is_demo: false,
            },
          ])
        );
        return;
      }

      if (urlPath.startsWith('/rest/v1/courts')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify([
            {
              id: mockCourtId,
              facility_id: mockFacId,
              name: 'Live Center Court',
              sport_type: 'Tennis',
              hourly_rate: 500,
              is_enabled: true,
              display_order: 1,
            },
          ])
        );
        return;
      }

      if (urlPath.startsWith('/rest/v1/rpc/get_court_busy_slots')) {
        let body = '';
        req.on('data', (c) => (body += c));
        req.on('end', () => {
          if (failNextBusyRpc) {
            res.writeHead(500, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ message: 'Simulated database availability outage' }));
            return;
          }
          const parsed = JSON.parse(body || '{}');
          const dateStr = parsed.p_date || tomorrowManila;
          // Manila 10:00 AM - 12:00 PM = 02:00 - 04:00 UTC
          // Manila 02:00 PM - 03:00 PM = 06:00 - 07:00 UTC
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify([
              {
                start_time: `${dateStr}T02:00:00.000Z`,
                end_time: `${dateStr}T04:00:00.000Z`,
                slot_type: 'reserved',
              },
              {
                start_time: `${dateStr}T06:00:00.000Z`,
                end_time: `${dateStr}T07:00:00.000Z`,
                slot_type: 'held',
              },
            ])
          );
        });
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
      VITE_SUPABASE_PUBLISHABLE_KEY: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.stage421_live_mock_publishable_key',
    });

    const liveContext = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const lPage = await liveContext.newPage();
    const liveConsole: string[] = [];
    lPage.on('console', (m: any) => liveConsole.push(`${m.type()}: ${m.text()}`));

    await lPage.goto(`http://127.0.0.1:${livePort}/book/venues`, { waitUntil: 'networkidle' });
    try {
      await lPage.getByRole('heading', { name: 'Live Verified Makati Club' }).waitFor({ timeout: 10000 });
    } catch (e) {
      const bodyTxt = await lPage.locator('main').textContent();
      throw new Error(`Live mock failed to render venue. Console=[${liveConsole.join(' | ')}] Main=[${bodyTxt}]`, { cause: e });
    }
    await lPage.getByRole('button', { name: /Select Venue & View Schedule/i }).click();
    await lPage.waitForURL('**/book/schedule');

    // Select Tomorrow -> check reserved & held slots are disabled
    await lPage.locator(`[data-date="${tomorrowManila}"]`).click();
    const booked10am = lPage.locator('button[data-slot-iso]', { hasText: '10:00 AM' }).first();
    await booked10am.waitFor({ timeout: 5000 });
    assert.equal(await booked10am.isDisabled(), true, 'Reserved 10:00 AM slot must be disabled');
    assert.ok((await booked10am.textContent())?.includes('Booked'), 'Reserved slot must label Booked');

    // 09:30 AM for 60 mins overlaps 10:00 AM reserved slot -> must ALSO be disabled!
    const overlap0930am = lPage.locator('button[data-slot-iso]', { hasText: '09:30 AM' }).first();
    assert.equal(await overlap0930am.isDisabled(), true, '09:30 AM (1-hour) overlapping 10:00 AM booked slot must be disabled');

    const held2pm = lPage.locator('button[data-slot-iso]', { hasText: '02:00 PM' }).first();
    assert.equal(await held2pm.isDisabled(), true, 'Held 02:00 PM slot must be disabled');
    assert.ok((await held2pm.textContent())?.includes('Held'), 'Held slot must label Held');

    const open12pm = lPage.locator('button[data-slot-iso]', { hasText: '12:00 PM' }).first();
    assert.equal(await open12pm.isDisabled(), false, 'Open 12:00 PM slot must be selectable');
    await open12pm.click();
    assert.equal(
      await lPage.getByRole('button', { name: /Continue to Guest Details/i }).isDisabled(),
      false
    );

    // Fail-closed RPC error check + retry recovery
    failNextBusyRpc = true;
    const dayAfterTomorrow = addDays(tomorrowManila, 1);
    await lPage.locator(`[data-date="${dayAfterTomorrow}"]`).click();
    await lPage.getByRole('alert').waitFor({ timeout: 5000 });
    assert.ok(
      (await lPage.getByRole('alert').textContent())?.includes('Simulated database availability outage'),
      'RPC failure must display explicit availability error and fail closed'
    );
    assert.equal(
      await lPage.getByRole('button', { name: /Continue to Guest Details/i }).isDisabled(),
      true,
      'Must fail closed and disable Continue CTA when availability fails'
    );

    // Recover when Retry Availability Check clicked
    failNextBusyRpc = false;
    await lPage.getByRole('button', { name: /Retry Availability Check/i }).click();
    await lPage.locator('button[data-slot-iso]', { hasText: '08:00 AM' }).first().waitFor({ timeout: 5000 });
    assert.equal(
      await lPage.locator('button[data-slot-iso]', { hasText: '08:00 AM' }).first().isDisabled(),
      false,
      'Retry must restore live schedule cleanly'
    );

    await liveContext.close();
    console.log('  [PASS] Suite B: Supabase-Backed Availability (Booked/Held Overlap + Fail-Closed RPC Error & Retry)');
    console.log('\nALL STAGE 4.2.1 BROWSER E2E REGRESSION TESTS PASSED!');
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
  console.error('\n[FAIL] Browser Regression Suite Failed:', err);
  process.exit(1);
});
