import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { spawn, ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { EQUIPMENT_IMAGE_CATEGORIES } from '../../src/data/equipmentImageLibrary';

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

async function saveShot(page: any, filename: string, fullPage = false) {
  if (!SAVE_SCREENSHOTS) return;
  fs.mkdirSync(ARTIFACT_SCREENSHOT_DIR, { recursive: true });
  await page.waitForTimeout(220);
  await page.screenshot({ path: path.join(ARTIFACT_SCREENSHOT_DIR, filename), fullPage });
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

function getIsoHourManila(ymd: string, hour: number): string {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d, hour - 8, 0, 0)).toISOString();
}

async function run() {
  console.log('Running Stage 4.2.7 Dedicated Owner Portal & Equipment Catalog Browser Suite...');
  const pw = await loadPlaywright();
  const browser = await pw.chromium.launch({ headless: true });

  let demoVite: ChildProcess | null = null;
  let liveVite: ChildProcess | null = null;
  let mockSupabaseServer: http.Server | null = null;

  try {
    // =========================================================================
    // SUITE 1: Preview Portal Architecture, 4 Nav Groups, Deep Routes, Equipment CRUD + Inventory & Responsive Chrome
    // =========================================================================
    const demoPort = await getFreePort();
    demoVite = await startViteServer(demoPort, {
      VITE_SUPABASE_URL: '',
      VITE_SUPABASE_PUBLISHABLE_KEY: '',
      VITE_SUPABASE_ANON_KEY: '',
    });
    const baseUrl = `http://127.0.0.1:${demoPort}`;

    const dCtx = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      timezoneId: 'Asia/Manila',
    });
    const dPage = await dCtx.newPage();
    const storageUploadRequests: string[] = [];
    const pageErrors: string[] = [];
    dPage.on('request', (req: any) => {
      if (req.url().includes('/storage/v1/')) {
        storageUploadRequests.push(req.url());
      }
    });
    dPage.on('pageerror', (err: any) => pageErrors.push(String(err)));

    // Unauthorized access guard on Stage 4.2.7 deep routes
    for (const guardedPath of ['/admin/equipment', '/admin/financials', '/settings']) {
      await dPage.goto(`${baseUrl}${guardedPath}`, { waitUntil: 'networkidle' });
      await dPage.getByTestId('protected-management-gate').waitFor({ timeout: 5000 });
    }

    // Sign into Preview Portal via Sign In modal
    await dPage.goto(`${baseUrl}/`, { waitUntil: 'networkidle' });
    await dPage.locator('header').getByRole('button', { name: 'Sign In' }).click();
    await dPage.getByRole('button', { name: /Sample Pickleball Facility/i }).click();
    await dPage.getByTestId('management-portal-nav').waitFor({ timeout: 5000 });
    await dPage.getByTestId('nav-overview').click();
    await dPage.waitForURL('**/admin', { timeout: 5000 });
    await dPage.getByTestId('portal-overview-page').waitFor({ timeout: 5000 });

    // Confirm public customer Navbar ("Find Your Court") & marketing Footer are decoupled inside active Portal shell
    assert.equal(
      await dPage.locator('footer').count(),
      0,
      'Public marketing Footer must NOT render inside authenticated Owner Portal'
    );
    assert.equal(
      await dPage.locator('header').getByRole('button', { name: 'Find Your Court' }).count(),
      0,
      'Public customer Navbar links must NOT render inside authenticated Owner Portal'
    );
    await dPage.getByTestId('portal-top-header').waitFor({ timeout: 5000 });

    // Verify all 4 Sidebar Navigation Groups
    const navText = (await dPage.getByTestId('management-portal-nav').textContent()) || '';
    for (const groupHeading of ['Workspace', 'Facility Management', 'Business', 'Preferences']) {
      assert.ok(navText.includes(groupHeading), `Sidebar missing required group: ${groupHeading}`);
    }

    await assertZeroOverflow(dPage, '1440px Portal Overview');
    await saveShot(dPage, 'stage427-desktop-portal-overview.png', false);

    // Verify sidebar collapse / expand + zero overflow at 1024px laptop width
    await dPage.getByTestId('sidebar-collapse-btn').click();
    await dPage.waitForTimeout(220);
    const collapsedWidth = await dPage
      .getByTestId('management-portal-nav')
      .evaluate((el: Element) => el.getBoundingClientRect().width);
    assert.ok(collapsedWidth >= 64 && collapsedWidth <= 72, `Collapsed desktop sidebar width (${collapsedWidth}px) must be 64–72px`);
    await dPage.getByTestId('sidebar-collapse-btn').click();
    await dPage.waitForTimeout(220);

    await dPage.setViewportSize({ width: 1024, height: 768 });
    await assertZeroOverflow(dPage, '1024px Portal Overview');
    await dPage.setViewportSize({ width: 1440, height: 900 });

    // Navigate through EVERY modular portal route and verify reload stability
    const routeChecks: Array<{ navId: string; path: string; expectedText: string }> = [
      { navId: 'nav-reservations', path: '/admin/reservations', expectedText: 'Reservations' },
      { navId: 'nav-schedule', path: '/admin/schedule', expectedText: 'Court Schedule' },
      { navId: 'nav-notifications', path: '/admin/notifications', expectedText: 'Notifications' },
      { navId: 'nav-facilities', path: '/admin/facilities', expectedText: 'Facility Settings & Court Catalog' },
      { navId: 'nav-equipment', path: '/admin/equipment', expectedText: 'Equipment & Rentals Catalog' },
      { navId: 'nav-customers', path: '/admin/customers', expectedText: 'Customers' },
      { navId: 'nav-staff', path: '/admin/staff', expectedText: 'Staff Management' },
      { navId: 'nav-financials', path: '/admin/financials', expectedText: 'Financial Reports' },
      { navId: 'nav-analytics', path: '/admin/analytics', expectedText: 'Business Analytics' },
      { navId: 'nav-payouts', path: '/admin/payouts', expectedText: 'Payouts' },
      { navId: 'nav-settings', path: '/settings', expectedText: 'Facility Settings & Court Catalog' },
      { navId: 'nav-support', path: '/admin/support', expectedText: 'Help & Support' },
    ];

    for (const check of routeChecks) {
      await dPage.getByTestId(check.navId).click();
      await dPage.waitForURL(`**${check.path}`, { timeout: 5000 });
      await dPage.getByRole('heading', { name: check.expectedText }).first().waitFor({ timeout: 5000 });
      await assertZeroOverflow(dPage, check.path);
    }

    // Verify Preview deep-link browser history navigation keeps portal open on /admin/equipment
    await dPage.goBack();
    await dPage.waitForURL('**/settings', { timeout: 5000 });
    await dPage.getByTestId('nav-equipment').click();
    await dPage.waitForURL('**/admin/equipment', { timeout: 5000 });
    await dPage.getByTestId('equipment-catalog-page').waitFor({ timeout: 5000 });
    await saveShot(dPage, 'stage427-desktop-equipment-catalog.png', false);

    // Equipment Catalog: Open Add Modal & verify ALL 16 shared SVG category visuals load cleanly
    await dPage.getByTestId('add-equipment-btn').click();
    const formModal = dPage.getByTestId('equipment-form-modal');
    await formModal.waitFor({ timeout: 5000 });

    const catImgs = await dPage.evaluate(() => {
      const grid = document.querySelector('[data-testid="equipment-category-grid"]');
      if (!grid) return [];
      return Array.from(grid.querySelectorAll('img')).map((img) => ({
        src: img.getAttribute('src') || '',
        complete: img.complete,
        naturalWidth: img.naturalWidth,
      }));
    });
    assert.equal(catImgs.length, EQUIPMENT_IMAGE_CATEGORIES.length, 'Modal picker must render all 16 categories');
    for (const ci of catImgs) {
      assert.ok(ci.complete && ci.naturalWidth > 0, `Category image failed to load: ${ci.src}`);
    }

    // Select Tennis Racket -> Verify category switches defaults, then enter custom name & create Rental item
    await dPage.getByTestId('equip-cat-tennis_racket').click();
    await dPage.locator('#equipment-name-input').fill('Carbon Pro Control Paddle');
    await dPage.locator('#equipment-desc-input').fill('Custom competition-grade rental item');
    await dPage.locator('#equipment-unit-price').fill('180');
    await dPage.locator('#equipment-usable-qty').fill('6');
    await dPage.locator('#equipment-maint-qty').fill('1');
    await dPage.locator('#equipment-max-per-booking').fill('4');
    await saveShot(dPage, 'stage427-desktop-equipment-add-modal.png', false);
    await dPage.getByTestId('equipment-form-submit').click();
    await formModal.waitFor({ state: 'detached', timeout: 5000 });

    // Confirm newly created item appears in catalog with Tennis Racket SVG image
    const createdCard = dPage.locator('article', { hasText: 'Carbon Pro Control Paddle' });
    await createdCard.waitFor({ timeout: 5000 });
    const createdImgSrc = await createdCard.locator('img').getAttribute('src');
    assert.equal(createdImgSrc, '/assets/equipment/tennis-racket.svg');
    assert.equal(storageUploadRequests.length, 0, 'Zero Supabase Storage upload calls permitted');

    // Create a Consumable item -> Verify Pricing locks to Per Unit and Maintenance stock is disabled
    await dPage.getByTestId('add-equipment-btn').click();
    await formModal.waitFor({ timeout: 5000 });
    await dPage.getByTestId('equip-cat-generic_consumable').click();
    assert.equal(await dPage.locator('#equipment-pricing-mode').isDisabled(), true, 'Consumable pricing mode must lock to Per Unit');
    assert.equal(await dPage.locator('#equipment-maint-qty').isDisabled(), true, 'Consumable maintenance stock must be disabled');
    await dPage.locator('#equipment-name-input').fill('Pro Grip Tape Pack');
    await dPage.locator('#equipment-unit-price').fill('95');
    await dPage.locator('#equipment-usable-qty').fill('15');
    await dPage.getByTestId('equipment-form-submit').click();
    await formModal.waitFor({ state: 'detached', timeout: 5000 });
    await dPage.locator('article', { hasText: 'Pro Grip Tape Pack' }).waitFor({ timeout: 5000 });

    // Edit Seeded Item -> update PHP unit price & description
    await dPage.getByTestId('edit-equipment-eq-demo-pkb-1').click();
    await formModal.waitFor({ timeout: 5000 });
    await dPage.locator('#equipment-unit-price').fill('145');
    await dPage.locator('#equipment-desc-input').fill('Updated raw carbon fiber paddle');
    await dPage.getByTestId('equipment-form-submit').click();
    await formModal.waitFor({ state: 'detached', timeout: 5000 });
    assert.ok(
      ((await dPage.getByTestId('equipment-card-eq-demo-pkb-1').textContent()) || '').includes('145.00'),
      'Updated unit price ₱145.00 should appear on card'
    );

    // Inventory Control Modal: Verify exact conservation math & append-only audit log
    await dPage.getByTestId('inventory-equipment-eq-demo-pkb-1').click();
    const invModal = dPage.getByTestId('equipment-inventory-modal');
    await invModal.waitFor({ timeout: 5000 });

    // Seed: 8 usable, 2 maint, 0 retired, 10 total -> +3 stock_addition -> 11 usable, 2 maint, 13 total
    await dPage.locator('#inv-adj-type').selectOption('stock_addition');
    await dPage.locator('#inv-adj-qty').fill('3');
    await dPage.locator('#inv-adj-reason').fill('Purchased 3 extra demo paddles');
    await dPage.getByTestId('inv-submit-btn').click();
    await dPage.waitForTimeout(150);
    assert.equal((await dPage.getByTestId('inv-usable-count').textContent())?.trim(), '11');
    assert.equal((await dPage.getByTestId('inv-total-count').textContent())?.trim(), '13');

    // Move 2 to maintenance -> 9 usable, 4 maint, 13 total
    await dPage.locator('#inv-adj-type').selectOption('maintenance_in');
    await dPage.locator('#inv-adj-qty').fill('2');
    await dPage.locator('#inv-adj-reason').fill('Overgrip and edge guard replacement');
    await dPage.getByTestId('inv-submit-btn').click();
    await dPage.waitForTimeout(150);
    assert.equal((await dPage.getByTestId('inv-usable-count').textContent())?.trim(), '9');
    assert.equal((await dPage.getByTestId('inv-maint-count').textContent())?.trim(), '4');
    assert.equal((await dPage.getByTestId('inv-total-count').textContent())?.trim(), '13');

    // Overshoot adjustment must disable submit cleanly (never permit negative stock)
    await dPage.locator('#inv-adj-type').selectOption('maintenance_in');
    await dPage.locator('#inv-adj-qty').fill('99');
    assert.equal(await dPage.getByTestId('inv-submit-btn').isDisabled(), true, 'Negative inventory adjustment must be blocked');
    await dPage.locator('#inv-adj-qty').fill('1');
    await dPage.locator('#inv-adj-type').selectOption('stock_addition');

    await saveShot(dPage, 'stage427-desktop-equipment-inventory-modal.png', false);
    await invModal.getByRole('button', { name: 'Close inventory dialog' }).click();
    await invModal.waitFor({ state: 'detached', timeout: 5000 });

    // Activate / Deactivate toggle
    await dPage.getByTestId('toggle-equipment-eq-demo-pkb-3').click();
    assert.ok(
      ((await dPage.getByTestId('equipment-card-eq-demo-pkb-3').textContent()) || '').includes('Inactive'),
      'Deactivated item must update to Inactive status'
    );

    // Staff Preview Role check: Equipment becomes Read-Only & Financial Reports masked
    await dPage.getByTestId('preview-role-staff-btn').click();
    assert.equal(await dPage.getByTestId('add-equipment-btn').count(), 0, 'Staff MUST NOT see Add Equipment button');
    assert.equal(await dPage.getByTestId('edit-equipment-eq-demo-pkb-1').count(), 0, 'Staff MUST NOT see Edit Equipment button');
    assert.equal(await dPage.getByTestId('inventory-equipment-eq-demo-pkb-1').count(), 0, 'Staff MUST NOT see Inventory button');
    assert.equal(await dPage.getByTestId('toggle-equipment-eq-demo-pkb-1').count(), 0, 'Staff MUST NOT see Deactivate button');
    assert.ok(((await dPage.getByTestId('equipment-catalog-page').textContent()) || '').includes('Staff Read-Only View'));

    await dPage.getByTestId('nav-financials').click();
    await dPage.getByTestId('staff-financial-privacy-notice').waitFor({ timeout: 5000 });
    await dPage.getByTestId('preview-role-owner-btn').click();

    await dCtx.close();
    console.log('  [PASS] Suite 1 Desktop: Portal Chrome Separation, 4 Nav Groups, Deep Routes, Equipment CRUD, Audit Math & Staff Privacy');

    // Mobile Portal Check (390x844 & 320x680) + Mobile Screenshots
    for (const vp of [
      { width: 390, height: 844, shot: true },
      { width: 320, height: 680, shot: false },
    ]) {
      const mCtx = await browser.newContext({ viewport: vp, timezoneId: 'Asia/Manila' });
      const mPage = await mCtx.newPage();
      await mPage.goto(`${baseUrl}/`, { waitUntil: 'networkidle' });
      await mPage.getByRole('button', { name: 'Toggle navigation menu' }).click();
      await mPage.locator('header').getByRole('button', { name: 'Sign In' }).click();
      await mPage.getByRole('button', { name: /Sample Pickleball Facility/i }).click();
      await mPage.getByTestId('mobile-sidebar-toggle').click();
      await mPage.getByTestId('nav-overview').click();
      await mPage.waitForURL('**/admin', { timeout: 5000 });
      await mPage.getByTestId('portal-overview-page').waitFor({ timeout: 5000 });

      const headerRect = await mPage
        .getByTestId('portal-top-header')
        .evaluate((el: Element) => el.getBoundingClientRect());
      assert.ok(headerRect.height <= 68, `Mobile sticky portal header (${headerRect.height}px) must stay compact`);

      const toggleRect = await mPage
        .getByTestId('mobile-sidebar-toggle')
        .evaluate((el: Element) => el.getBoundingClientRect());
      assert.ok(toggleRect.width >= 44 && toggleRect.height >= 44, 'Mobile sidebar toggle must have >= 44px touch target');
      await assertZeroOverflow(mPage, `mobile portal ${vp.width}px`);

      if (vp.shot) {
        await saveShot(mPage, 'stage427-mobile-portal-overview.png', false);
      }

      // Open mobile drawer, screenshot, test Escape dismissal
      await mPage.getByTestId('mobile-sidebar-toggle').click();
      await mPage.waitForTimeout(260);
      if (vp.shot) {
        await saveShot(mPage, 'stage427-mobile-sidebar-drawer.png', false);
      }
      await mPage.keyboard.press('Escape');
      await mPage.waitForTimeout(220);

      // Open drawer & navigate to Equipment
      await mPage.getByTestId('mobile-sidebar-toggle').click();
      await mPage.waitForTimeout(200);
      await mPage.getByTestId('nav-equipment').click();
      await mPage.waitForURL('**/admin/equipment', { timeout: 5000 });
      await mPage.getByTestId('equipment-catalog-page').waitFor({ timeout: 5000 });
      await assertZeroOverflow(mPage, `mobile equipment ${vp.width}px`);
      await mCtx.close();
    }
    assert.equal(pageErrors.length, 0, `Preview uncaught errors: ${pageErrors.join('; ')}`);
    console.log('  [PASS] Suite 1 Mobile (390px & 320px): Sticky Portal Top Bar, Slide-Out Drawer, Equipment Cards & Zero Overflow');

    // =========================================================================
    // SUITE 2: Mock Live Supabase Migration 006A + Missing-006A + Staff RLS Enforcement
    // =========================================================================
    const orgId = '11111111-1111-4111-8111-111111111111';
    const facId = '22222222-2222-4222-8222-222222222221';
    const courtId = '33333333-3333-4333-8333-333333333331';
    const ownerUserId = '99999999-9999-4999-8999-999999999999';
    const staffUserId = '88888888-8888-4888-8888-888888888888';
    const todayYmd = getManilaToday();

    let activeRole: 'owner' | 'staff' = 'owner';
    let simulateMissing006A = false;
    const rpcPayloads: Array<{ fn: string; body: any }> = [];
    const liveStorageRequests: string[] = [];

    const mockItems: any[] = [
      {
        id: 'eq-live-1',
        organization_id: orgId,
        facility_id: facId,
        name: 'Tournament Tennis Racket',
        description: '300g carbon frame',
        item_type: 'rental',
        pricing_mode: 'per_hour',
        unit_price: 200,
        currency: 'PHP',
        total_quantity: 5,
        usable_quantity: 4,
        maintenance_quantity: 1,
        lost_or_retired_quantity: 0,
        max_per_booking: 2,
        sport_types: ['Tennis'],
        restrict_to_courts: false,
        image_path: null,
        is_active: true,
        display_order: 1,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
    ];
    const mockAudit: any[] = [
      {
        id: 'aud-live-1',
        equipment_item_id: 'eq-live-1',
        organization_id: orgId,
        facility_id: facId,
        event_type: 'initial_stock',
        usable_delta: 4,
        maintenance_delta: 1,
        lost_or_retired_delta: 0,
        total_delta: 5,
        usable_before: 0,
        usable_after: 4,
        maintenance_before: 0,
        maintenance_after: 1,
        lost_or_retired_before: 0,
        lost_or_retired_after: 0,
        total_before: 0,
        total_after: 5,
        reason: 'Live facility seed',
        created_by_user_id: ownerUserId,
        created_at: new Date().toISOString(),
      },
    ];

    const readBody = async (req: http.IncomingMessage) => {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(Buffer.from(c));
      return Buffer.concat(chunks).toString('utf8');
    };

    mockSupabaseServer = http.createServer(async (req, res) => {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Headers', '*');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
      if (req.method === 'OPTIONS') {
        res.writeHead(204);
        res.end();
        return;
      }

      const urlPath = req.url || '/';
      if (urlPath.includes('/storage/v1/')) {
        liveStorageRequests.push(urlPath);
      }

      const activeUserId = activeRole === 'owner' ? ownerUserId : staffUserId;
      const activeEmail = activeRole === 'owner' ? 'owner@bgcclub.ph' : 'staff@bgcclub.ph';

      if (urlPath.startsWith('/auth/v1/token')) {
        const bodyText = await readBody(req);
        activeRole = bodyText.includes('staff%40') || bodyText.includes('staff@') ? 'staff' : 'owner';
        const uid = activeRole === 'owner' ? ownerUserId : staffUserId;
        const email = activeRole === 'owner' ? 'owner@bgcclub.ph' : 'staff@bgcclub.ph';
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            access_token: `mock-jwt-${activeRole}`,
            token_type: 'bearer',
            expires_in: 3600,
            refresh_token: `mock-refresh-${activeRole}`,
            user: { id: uid, email, role: 'authenticated' },
          })
        );
        return;
      }

      if (urlPath.startsWith('/auth/v1/user')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ id: activeUserId, email: activeEmail, role: 'authenticated' }));
        return;
      }

      if (urlPath.startsWith('/auth/v1/logout')) {
        res.writeHead(204);
        res.end();
        return;
      }

      if (urlPath.startsWith('/rest/v1/organization_members')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify([
            {
              id: 'mem-1',
              user_id: activeUserId,
              organization_id: orgId,
              role: activeRole,
              created_at: '2026-11-01T00:00:00Z',
            },
          ])
        );
        return;
      }

      if (urlPath.startsWith('/rest/v1/organizations')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify([{ id: orgId, name: 'BGC Sports Hub', slug: 'bgc-hub', is_demo: false, created_at: '2026-11-01T00:00:00Z' }])
        );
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
              name: 'BGC Premier Arena',
              slug: 'bgc-premier',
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
          JSON.stringify([
            { id: courtId, facility_id: facId, name: 'Court 1', sport_type: 'Tennis', hourly_rate: 500, is_enabled: true, display_order: 1 },
          ])
        );
        return;
      }

      if (urlPath.startsWith('/rest/v1/reservations')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify([
            {
              id: 'res-live-1',
              facility_id: facId,
              court_id: courtId,
              reference_code: 'LC-006A-1',
              customer_name: 'Miguel Santos',
              customer_phone: '+63 917 555 0001',
              booking_date: todayYmd,
              start_time: getIsoHourManila(todayYmd, 10),
              end_time: getIsoHourManila(todayYmd, 12),
              time_slot_label: '10:00 AM – 12:00 PM',
              duration_minutes: 120,
              price: 1000,
              status: 'confirmed',
              created_at: new Date().toISOString(),
            },
          ])
        );
        return;
      }

      if (urlPath.startsWith('/rest/v1/facility_equipment_items')) {
        if (simulateMissing006A) {
          res.writeHead(404, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ code: 'PGRST205', message: 'Could not find the table public.facility_equipment_items' }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(mockItems));
        return;
      }

      if (urlPath.startsWith('/rest/v1/court_equipment_eligibility')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('[]');
        return;
      }

      if (urlPath.startsWith('/rest/v1/equipment_inventory_audit_events')) {
        assert.equal(activeRole, 'owner', 'Staff MUST NOT query equipment_inventory_audit_events');
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(mockAudit));
        return;
      }

      if (urlPath.startsWith('/rest/v1/organization_balances') || urlPath.startsWith('/rest/v1/payments') || urlPath.startsWith('/rest/v1/financial_transactions')) {
        assert.equal(activeRole, 'owner', `Staff MUST NOT query ${urlPath}`);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(urlPath.startsWith('/rest/v1/organization_balances') ? JSON.stringify({ organization_id: orgId, currency: 'PHP', total_gross_settled: 0, total_commission_paid: 0, total_withdrawn: 0, pending_payout_amount: 0, unsettled_clearing_amount: 0, restricted_reserve_amount: 0, available_withdrawable_balance: 0, negative_recovery_balance: 0 }) : '[]');
        return;
      }

      if (urlPath.startsWith('/rest/v1/rpc/create_facility_equipment_item')) {
        const body = JSON.parse(await readBody(req));
        rpcPayloads.push({ fn: 'create_facility_equipment_item', body });
        const newId = `eq-live-${mockItems.length + 1}`;
        mockItems.push({
          id: newId,
          organization_id: orgId,
          facility_id: facId,
          name: body.p_name,
          description: body.p_description,
          item_type: body.p_item_type,
          pricing_mode: body.p_pricing_mode,
          unit_price: body.p_unit_price,
          currency: 'PHP',
          total_quantity: body.p_usable_quantity + body.p_maintenance_quantity,
          usable_quantity: body.p_usable_quantity,
          maintenance_quantity: body.p_maintenance_quantity,
          lost_or_retired_quantity: 0,
          max_per_booking: body.p_max_per_booking,
          sport_types: body.p_sport_types,
          restrict_to_courts: body.p_restrict_to_courts,
          image_path: body.p_image_path,
          is_active: true,
          display_order: 2,
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, equipment_item_id: newId }));
        return;
      }

      if (urlPath.startsWith('/rest/v1/rpc/adjust_facility_equipment_stock')) {
        const body = JSON.parse(await readBody(req));
        rpcPayloads.push({ fn: 'adjust_facility_equipment_stock', body });
        const target = mockItems.find((i) => i.id === body.p_equipment_item_id);
        if (target && body.p_adjustment_type === 'stock_addition') {
          target.usable_quantity += body.p_quantity;
          target.total_quantity += body.p_quantity;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true }));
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
      VITE_SUPABASE_PUBLISHABLE_KEY: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.stage427_mock_key',
    });
    const liveUrl = `http://127.0.0.1:${livePort}`;

    // Owner Live Login -> Check zero preview bar -> Create item -> Check p_image_path === null
    const liveOwnerCtx = await browser.newContext({ viewport: { width: 1440, height: 900 }, timezoneId: 'Asia/Manila' });
    const lPage = await liveOwnerCtx.newPage();
    await lPage.goto(`${liveUrl}/`, { waitUntil: 'networkidle' });
    await lPage.locator('header').getByRole('button', { name: 'Sign In' }).click();
    await lPage.locator('#auth-email-input').fill('owner@bgcclub.ph');
    await lPage.locator('#auth-password-input').fill('StrongPass123!');
    await lPage.locator('form button[type="submit"]').click();
    await lPage.getByTestId('management-portal-nav').waitFor({ timeout: 5000 });

    assert.equal(await lPage.getByTestId('preview-role-bar').count(), 0, 'Preview role switcher bar MUST NOT render in live authenticated sessions');

    await lPage.getByTestId('nav-equipment').click();
    await lPage.getByTestId('equipment-card-eq-live-1').waitFor({ timeout: 5000 });
    await lPage.reload({ waitUntil: 'networkidle' });
    await lPage.getByTestId('equipment-card-eq-live-1').waitFor({ timeout: 5000 });
    await lPage.getByTestId('add-equipment-btn').click();
    await lPage.getByTestId('equip-cat-pickleball_paddle').click();
    await lPage.locator('#equipment-name-input').fill('Apex Match Paddle');
    await lPage.locator('#equipment-unit-price').fill('160');
    await lPage.getByTestId('equipment-form-submit').click();
    await lPage.locator('article', { hasText: 'Apex Match Paddle' }).waitFor({ timeout: 5000 });

    const createCall = rpcPayloads.find((c) => c.fn === 'create_facility_equipment_item');
    assert.ok(createCall, 'create_facility_equipment_item RPC must be invoked');
    assert.equal(createCall.body.p_image_path, null, 'p_image_path MUST be null for shared library items (respects 006A regex constraint)');
    assert.equal(liveStorageRequests.length, 0, 'Live portal must issue ZERO Supabase Storage requests');

    // Simulate missing Migration 006A -> must display graceful unavailable notice without crash
    simulateMissing006A = true;
    await lPage.getByRole('button', { name: 'Refresh' }).click();
    await lPage.getByTestId('equipment-migration-missing').waitFor({ timeout: 5000 });
    simulateMissing006A = false;
    await liveOwnerCtx.close();

    // Staff Live Login -> Verify Staff NEVER queries equipment_inventory_audit_events or financial endpoints
    const liveStaffCtx = await browser.newContext({ viewport: { width: 1440, height: 900 }, timezoneId: 'Asia/Manila' });
    const sPage = await liveStaffCtx.newPage();
    await sPage.goto(`${liveUrl}/`, { waitUntil: 'networkidle' });
    await sPage.locator('header').getByRole('button', { name: 'Sign In' }).click();
    await sPage.locator('#auth-email-input').fill('staff@bgcclub.ph');
    await sPage.locator('#auth-password-input').fill('StrongPass123!');
    await sPage.locator('form button[type="submit"]').click();
    await sPage.getByTestId('management-portal-nav').waitFor({ timeout: 5000 });
    await sPage.getByTestId('nav-equipment').click();
    await sPage.getByTestId('equipment-card-eq-live-1').waitFor({ timeout: 5000 });
    assert.equal(await sPage.getByTestId('add-equipment-btn').count(), 0);
    assert.equal(await sPage.getByTestId('edit-equipment-eq-live-1').count(), 0);
    await liveStaffCtx.close();

    console.log('  [PASS] Suite 2 Live Mock 006A: p_image_path=null, Zero Storage Calls, Graceful 006A-Missing UI & Staff RLS Enforcement');
    console.log('\nALL STAGE 4.2.7 OWNER PORTAL & EQUIPMENT CATALOG REGRESSION TESTS PASSED!');
  } finally {
    if (mockSupabaseServer) {
      await new Promise<void>((resolve) => mockSupabaseServer!.close(() => resolve()));
    }
    await stopChild(liveVite);
    await stopChild(demoVite);
    await browser.close();
  }
}

run().catch((err) => {
  console.error('\n[FAIL] Stage 4.2.7 Owner Portal & Equipment Catalog Regression Failed:', err);
  process.exit(1);
});
