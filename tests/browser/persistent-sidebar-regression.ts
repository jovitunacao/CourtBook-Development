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
  fs.mkdirSync(ARTIFACT_SCREENSHOT_DIR, { recursive: true });
  await page.waitForTimeout(240);
  await page.screenshot({ path: path.join(ARTIFACT_SCREENSHOT_DIR, filename), fullPage: false });
}

async function assertZeroOverflow(page: any, label: string) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > document.documentElement.clientWidth + 2
  );
  assert.equal(overflow, false, `Horizontal overflow detected on ${label}`);
}

function getManilaToday(): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Manila',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const y = parts.find((p) => p.type === 'year')!.value;
  const m = parts.find((p) => p.type === 'month')!.value;
  const d = parts.find((p) => p.type === 'day')!.value;
  return `${y}-${m}-${d}`;
}

async function startMockLiveSupabase(): Promise<{
  server: http.Server;
  url: string;
}> {
  const orgId = '11111111-1111-4111-8111-111111111111';
  const facId = '22222222-2222-4222-8222-222222222221';
  const courtId = '33333333-3333-4333-8333-333333333331';
  const ownerId = '99999999-9999-4999-8999-999999999999';
  const today = getManilaToday();

  const server = http.createServer(async (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    const urlPath = req.url || '/';

    if (urlPath.startsWith('/auth/v1/token')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          access_token: 'mock-jwt-owner',
          token_type: 'bearer',
          expires_in: 3600,
          refresh_token: 'mock-refresh-owner',
          user: { id: ownerId, email: 'owner@lockacourt.ph', role: 'authenticated' },
        })
      );
      return;
    }

    if (urlPath.startsWith('/auth/v1/user')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ id: ownerId, email: 'owner@lockacourt.ph', role: 'authenticated' }));
      return;
    }

    if (urlPath.startsWith('/rest/v1/organization_members')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify([{ id: 'mem-1', user_id: ownerId, organization_id: orgId, role: 'owner', created_at: '2026-11-01T00:00:00Z' }])
      );
      return;
    }

    if (urlPath.startsWith('/rest/v1/organizations')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify([{ id: orgId, name: 'BGC Athletic Club', slug: 'bgc-club', is_demo: false, created_at: '2026-11-01T00:00:00Z' }]));
      return;
    }

    if (urlPath.startsWith('/rest/v1/facilities')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify([
          {
            id: facId,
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
        ])
      );
      return;
    }

    if (urlPath.startsWith('/rest/v1/courts')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify([{ id: courtId, facility_id: facId, name: 'Court 1', sport_type: 'Pickleball', hourly_rate: 500, is_enabled: true, display_order: 1 }])
      );
      return;
    }

    if (urlPath.startsWith('/rest/v1/reservations')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify([
          {
            id: 'res-1',
            facility_id: facId,
            court_id: courtId,
            reference_code: 'LC-SIDEBAR-01',
            customer_name: 'Sofia Reyes',
            customer_phone: '+63 917 555 0101',
            booking_date: today,
            start_time: new Date().toISOString(),
            end_time: new Date().toISOString(),
            time_slot_label: '09:00 AM – 10:00 AM',
            duration_minutes: 60,
            price: 500,
            status: 'confirmed',
            created_at: new Date().toISOString(),
          },
        ])
      );
      return;
    }

    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end('[]');
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  return { server, url: `http://127.0.0.1:${port}` };
}

async function run() {
  console.log('Running Persistent Owner Portal Sidebar Multi-Viewport Regression (375–1920px)...');
  const pw = await loadPlaywright();
  const browser = await pw.chromium.launch({ headless: true });

  const mock = await startMockLiveSupabase();
  let vite: ChildProcess | null = null;

  try {
    const port = await getFreePort();
    vite = await startViteServer(port, {
      VITE_SUPABASE_URL: mock.url,
      VITE_SUPABASE_PUBLISHABLE_KEY: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.sidebar_mock_key',
    });
    const baseUrl = `http://127.0.0.1:${port}`;

    // =========================================================================
    // PART 1: Persistent Desktop & Laptop Viewports (900, 1024, 1280, 1440, 1920)
    // =========================================================================
    const desktopWidths = [900, 1024, 1280, 1440, 1920];
    for (const width of desktopWidths) {
      const ctx = await browser.newContext({
        viewport: { width, height: 900 },
        timezoneId: 'Asia/Manila',
      });
      const page = await ctx.newPage();

      // Clear localStorage to verify expanded default
      await page.goto(`${baseUrl}/admin`, { waitUntil: 'networkidle' });
      await page.evaluate(() => window.localStorage.clear());

      // Authenticate into Owner Portal
      await page.getByTestId('protected-management-gate').getByRole('button', { name: 'Owner & Staff Login' }).click();
      await page.locator('#auth-email-input').fill('owner@lockacourt.ph');
      await page.locator('#auth-password-input').fill('StrongPass123!');
      await page.locator('form button[type="submit"]').click();
      await page.getByTestId('management-portal-nav').waitFor({ timeout: 5000 });
      await page.getByTestId('portal-overview-page').waitFor({ timeout: 5000 });
      await page.waitForTimeout(250);

      // 1. Expanded by default (250–270px), two-column side-by-side, NO backdrop/overlay, NO hamburger
      const sidebar = page.getByTestId('management-portal-nav');
      const mainEl = page.locator('[data-testid="management-portal-nav"] ~ div main').first();
      const mainShellEl = page.locator('[data-testid="management-portal-nav"] ~ div').last();
      const initialSidebarRect = await sidebar.evaluate((el: Element) => {
        const r = el.getBoundingClientRect();
        return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height };
      });
      const initialMainShellRect = await mainShellEl.evaluate((el: Element) => {
        const r = el.getBoundingClientRect();
        return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height };
      });
      const initialMainRect = await mainEl.evaluate((el: Element) => {
        const r = el.getBoundingClientRect();
        return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height };
      });
      const sidebarPosition = await sidebar.evaluate((el: Element) => window.getComputedStyle(el).position);
      const sidebarBg = await sidebar.evaluate((el: Element) => window.getComputedStyle(el).backgroundColor);

      assert.equal(sidebarPosition, 'sticky', `Sidebar at ${width}px must be sticky two-column, not overlay`);
      assert.equal(sidebarBg, 'rgb(5, 19, 50)', `Sidebar must preserve Midnight Navy #051332 at ${width}px`);
      assert.ok(initialSidebarRect.left >= -1 && initialSidebarRect.width >= 250 && initialSidebarRect.width <= 270, `Expanded width (${initialSidebarRect.width}px) outside 250-270px at ${width}px`);
      assert.ok(initialMainRect.left >= initialSidebarRect.right - 2, `Main content must sit beside sidebar at ${width}px`);
      assert.equal(await page.getByTestId('mobile-portal-backdrop').count(), 0, `No dim overlay backdrop allowed at ${width}px`);
      assert.equal(await page.getByTestId('mobile-sidebar-toggle').isVisible(), false, `Hamburger toggle must stay hidden at ${width}px`);
      await assertZeroOverflow(page, `Desktop/Laptop ${width}px expanded`);

      if (width === 1440) await saveShot(page, 'sidebar-desktop-1440-expanded.png');
      if (width === 900) await saveShot(page, 'sidebar-laptop-900-expanded.png');

      // 2. Clicking outside sidebar MUST NOT close or collapse it
      await page.locator('[role="dialog"]').waitFor({ state: 'detached', timeout: 5000 }).catch(() => {});
      await page.getByTestId('portal-overview-page').locator('h1, h2').first().click();
      await page.waitForTimeout(150);
      const afterOutsideClickRect = await sidebar.evaluate((el: Element) => el.getBoundingClientRect());
      assert.ok(afterOutsideClickRect.width >= 250, `Clicking outside sidebar must keep it expanded at ${width}px`);

      // 3. Navigating between modules keeps sidebar permanently visible & expanded
      await page.getByTestId('nav-equipment').click();
      await page.waitForURL('**/admin/equipment', { timeout: 5000 });
      await page.getByTestId('equipment-catalog-page').waitFor({ timeout: 5000 });
      const afterNavRect = await sidebar.evaluate((el: Element) => el.getBoundingClientRect());
      assert.ok(afterNavRect.width >= 250 && afterNavRect.left >= -1, `Selecting module must preserve sidebar at ${width}px`);
      await assertZeroOverflow(page, `Desktop/Laptop ${width}px equipment`);

      await page.getByTestId('nav-reservations').click();
      await page.waitForURL('**/admin/reservations', { timeout: 5000 });
      await assertZeroOverflow(page, `Desktop/Laptop ${width}px reservations`);

      await page.getByTestId('nav-overview').click();
      await page.waitForURL('**/admin', { timeout: 5000 });

      // 4. Collapse button -> reduces to 64–72px icon rail, expands main content automatically, shows emblem & tooltips
      await page.getByTestId('sidebar-collapse-btn').click();
      await page.waitForTimeout(260);
      const collapsedRect = await sidebar.evaluate((el: Element) => el.getBoundingClientRect());
      const mainShellCollapsedRect = await mainShellEl.evaluate((el: Element) => el.getBoundingClientRect());
      const mainCollapsedRect = await mainEl.evaluate((el: Element) => el.getBoundingClientRect());

      assert.ok(collapsedRect.width >= 64 && collapsedRect.width <= 72, `Collapsed width (${collapsedRect.width}px) must be 64–72px at ${width}px`);
      assert.ok(mainShellCollapsedRect.width > initialMainShellRect.width + 150, `Main content shell width must expand when sidebar collapses at ${width}px (${initialMainShellRect.width} -> ${mainShellCollapsedRect.width})`);
      assert.ok(mainCollapsedRect.width >= initialMainRect.width, `Inner main content width must expand or preserve max-w-7xl at ${width}px (${initialMainRect.width} -> ${mainCollapsedRect.width})`);

      // Verify standalone emblem image renders in collapsed rail
      const emblemSrc = await sidebar.locator('img:visible').first().getAttribute('src');
      assert.ok(emblemSrc?.includes('lockacourt-emblem-dark.png'), `Collapsed mode must display standalone brand emblem at ${width}px`);

      // Verify hover tooltip appears cleanly in collapsed mode
      await page.getByTestId('nav-equipment').hover();
      await page.getByTestId('collapsed-sidebar-tooltip').waitFor({ timeout: 3000 });
      assert.equal((await page.getByTestId('collapsed-sidebar-tooltip').textContent())?.trim(), 'Equipment & Rentals');
      await assertZeroOverflow(page, `Desktop/Laptop ${width}px collapsed + tooltip`);

      if (width === 1440) {
        await saveShot(page, 'sidebar-desktop-1440-collapsed-tooltip.png');
      }

      // 5. Verify localStorage persistence across full page refresh
      const storedCollapsed = await page.evaluate(() => window.localStorage.getItem('lockacourt_portal_sidebar_collapsed'));
      assert.equal(storedCollapsed, 'true');
      await page.reload({ waitUntil: 'networkidle' });
      await page.getByTestId('management-portal-nav').waitFor({ timeout: 5000 });
      const reloadedCollapsedRect = await page.getByTestId('management-portal-nav').evaluate((el: Element) => el.getBoundingClientRect());
      assert.ok(reloadedCollapsedRect.width >= 64 && reloadedCollapsedRect.width <= 72, `Collapsed state must persist after page reload at ${width}px`);

      // Expand back -> reload -> stays expanded
      await page.getByTestId('sidebar-collapse-btn').click();
      await page.waitForTimeout(260);
      await page.reload({ waitUntil: 'networkidle' });
      await page.getByTestId('management-portal-nav').waitFor({ timeout: 5000 });
      await page.waitForTimeout(200);
      const reloadedExpandedRect = await page.getByTestId('management-portal-nav').evaluate((el: Element) => el.getBoundingClientRect());
      assert.ok(reloadedExpandedRect.width >= 250 && reloadedExpandedRect.width <= 270, `Expanded state must persist after page reload at ${width}px`);

      await ctx.close();
      console.log(`  [PASS] Viewport ${width}px: Persistent Two-Column Sidebar, 260px<->68px Resize, Tooltips & Refresh Persistence`);
    }

    // =========================================================================
    // PART 2: Narrow Mobile & Tablet Overlay Drawer Viewports (375px & 768px)
    // =========================================================================
    for (const width of [375, 768]) {
      const ctx = await browser.newContext({
        viewport: { width, height: 844 },
        timezoneId: 'Asia/Manila',
      });
      const page = await ctx.newPage();

      await page.goto(`${baseUrl}/admin`, { waitUntil: 'networkidle' });
      await page.getByTestId('protected-management-gate').getByRole('button', { name: 'Owner & Staff Login' }).click();
      await page.locator('#auth-email-input').fill('owner@lockacourt.ph');
      await page.locator('#auth-password-input').fill('StrongPass123!');
      await page.locator('form button[type="submit"]').click();
      await page.getByTestId('portal-overview-page').waitFor({ timeout: 5000 });

      const sidebar = page.getByTestId('management-portal-nav');
      const toggle = page.getByTestId('mobile-sidebar-toggle');
      assert.equal(await toggle.isVisible(), true, `Hamburger toggle must be visible at ${width}px`);

      // Closed initially (off-screen left)
      const closedRect = await sidebar.evaluate((el: Element) => el.getBoundingClientRect());
      assert.ok(closedRect.right <= 2, `Drawer must start closed off-screen at ${width}px`);
      await assertZeroOverflow(page, `${width}px initial`);

      if (width === 375) await saveShot(page, 'sidebar-mobile-375-overview.png');

      // Open drawer via hamburger -> visible + backdrop
      await toggle.click();
      await page.waitForTimeout(260);
      const openRect = await sidebar.evaluate((el: Element) => el.getBoundingClientRect());
      assert.ok(openRect.left >= -1 && openRect.width >= 250, `Drawer must open visibly at ${width}px`);
      await page.getByTestId('mobile-portal-backdrop').waitFor({ timeout: 3000 });

      if (width === 768) await saveShot(page, 'sidebar-tablet-768-drawer.png');

      // Selecting module on mobile/tablet navigates & auto-closes drawer
      await page.getByTestId('nav-equipment').click();
      await page.waitForURL('**/admin/equipment', { timeout: 5000 });
      await page.waitForTimeout(260);
      const afterSelectRect = await sidebar.evaluate((el: Element) => el.getBoundingClientRect());
      assert.ok(afterSelectRect.right <= 2, `Drawer must auto-close after module selection at ${width}px`);
      await assertZeroOverflow(page, `${width}px equipment`);

      // Open again and dismiss via backdrop click
      await toggle.click();
      await page.waitForTimeout(240);
      await page.getByTestId('mobile-portal-backdrop').click({ position: { x: width - 10, y: 200 } });
      await page.waitForTimeout(240);
      const afterBackdropRect = await sidebar.evaluate((el: Element) => el.getBoundingClientRect());
      assert.ok(afterBackdropRect.right <= 2, `Clicking backdrop must dismiss drawer at ${width}px`);

      await ctx.close();
      console.log(`  [PASS] Viewport ${width}px: Hamburger Toggle & Dismissible Overlay Drawer Verified`);
    }

    console.log('\nALL PERSISTENT OWNER SIDEBAR MULTI-VIEWPORT REGRESSION TESTS PASSED!');
  } finally {
    await browser.close();
    await stopChild(vite);
    mock.server.closeAllConnections?.();
    await new Promise<void>((resolve) => mock.server.close(() => resolve()));
  }
}

run().catch((err) => {
  console.error('\n[FAIL] Persistent Owner Sidebar Regression Failed:', err);
  process.exit(1);
});
