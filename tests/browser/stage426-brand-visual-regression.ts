import assert from 'node:assert/strict';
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

async function saveShot(page: any, filename: string, fullPage = true) {
  if (!SAVE_SCREENSHOTS) return;
  fs.mkdirSync(ARTIFACT_SCREENSHOT_DIR, { recursive: true });
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(180);
  await page.screenshot({ path: path.join(ARTIFACT_SCREENSHOT_DIR, filename), fullPage });
}

interface LogoInspection {
  src: string;
  complete: boolean;
  naturalWidth: number;
  naturalHeight: number;
  width: number;
  height: number;
  renderedAspect: number;
  naturalAspect: number;
  aspectDelta: number;
  hasBorderedWrapper: boolean;
  visible: boolean;
}

async function inspectVisibleBrandLogos(page: any, scopeSelector?: string): Promise<LogoInspection[]> {
  return await page.evaluate((scope: string | undefined) => {
    const root = scope ? document.querySelector(scope) : document;
    if (!root) return [];
    return Array.from(root.querySelectorAll('img'))
      .filter((img) => (img.getAttribute('src') || '').includes('/assets/brand/lockacourt-'))
      .map((img) => {
        const rect = img.getBoundingClientRect();
        const style = window.getComputedStyle(img);
        const parent = img.parentElement;
        const pStyle = parent ? window.getComputedStyle(parent) : null;
        const borderRadius = pStyle ? parseFloat(pStyle.borderRadius || '0') : 0;
        const borderWidth = pStyle ? parseFloat(pStyle.borderTopWidth || '0') : 0;
        const visible =
          style.display !== 'none' &&
          style.visibility !== 'hidden' &&
          rect.width > 0 &&
          rect.height > 0;
        const renderedAspect = rect.height > 0 ? rect.width / rect.height : 0;
        const naturalAspect = img.naturalHeight > 0 ? img.naturalWidth / img.naturalHeight : 0;
        return {
          src: img.getAttribute('src') || '',
          complete: img.complete,
          naturalWidth: img.naturalWidth,
          naturalHeight: img.naturalHeight,
          width: rect.width,
          height: rect.height,
          renderedAspect,
          naturalAspect,
          aspectDelta: Math.abs(renderedAspect - naturalAspect),
          hasBorderedWrapper: borderRadius > 0 || borderWidth > 0,
          visible,
        };
      })
      .filter((item) => item.visible);
  }, scopeSelector);
}

async function assertZeroOverflow(page: any, label: string) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > document.documentElement.clientWidth + 2
  );
  assert.equal(overflow, false, `Horizontal overflow detected on ${label}`);
}

async function run() {
  console.log('Running Stage 4.2.6 Brand Identity, Logo Prominence & Multi-Viewport Browser Suite...');
  const pw = await loadPlaywright();
  const browser = await pw.chromium.launch({ headless: true });

  let demoVite: ChildProcess | null = null;

  try {
    const port = await getFreePort();
    demoVite = await startViteServer(port, {
      VITE_SUPABASE_URL: '',
      VITE_SUPABASE_PUBLISHABLE_KEY: '',
      VITE_SUPABASE_ANON_KEY: '',
    });
    const baseUrl = `http://127.0.0.1:${port}`;

    // =========================================================================
    // SUITE 1: Multi-Viewport Public Pages & Prominent Unboxed Header/Footer Logos
    // Viewports: 320, 375, 390, 768, 1024, 1440, 1920
    // =========================================================================
    const viewports = [
      { width: 320, height: 680, name: '320px-mobile-min' },
      { width: 375, height: 812, name: '375px-mobile-std' },
      { width: 390, height: 844, name: '390px-mobile-lg' },
      { width: 768, height: 1024, name: '768px-tablet' },
      { width: 1024, height: 768, name: '1024px-laptop' },
      { width: 1440, height: 900, name: '1440px-desktop' },
      { width: 1920, height: 1080, name: '1920px-wide' },
    ];

    for (const vp of viewports) {
      const ctx = await browser.newContext({
        viewport: { width: vp.width, height: vp.height },
        timezoneId: 'Asia/Manila',
      });
      const page = await ctx.newPage();
      const consoleErrors: string[] = [];
      const pageErrors: string[] = [];
      page.on('console', (msg: any) => {
        if (msg.type() === 'error') consoleErrors.push(msg.text());
      });
      page.on('pageerror', (err: any) => pageErrors.push(String(err)));

      // Homepage /
      await page.goto(`${baseUrl}/`, { waitUntil: 'networkidle' });
      await assertZeroOverflow(page, `/ (${vp.name})`);

      const headerLogos = await inspectVisibleBrandLogos(page, 'header');
      assert.equal(headerLogos.length, 1, `Expected 1 visible header logo at ${vp.name}`);
      const hLogo = headerLogos[0];
      assert.ok(hLogo.complete && hLogo.naturalWidth > 0, `Header logo broken at ${vp.name}`);
      assert.equal(hLogo.hasBorderedWrapper, false, `Header logo must NOT be wrapped in a badge/box at ${vp.name}`);
      assert.ok(hLogo.aspectDelta < 0.08, `Header logo aspect ratio distorted at ${vp.name}: ${hLogo.renderedAspect} vs ${hLogo.naturalAspect}`);

      if (vp.width >= 1024) {
        assert.ok(hLogo.width >= 260 && hLogo.width <= 320, `Desktop header logo width (${hLogo.width}px) outside 260-320px at ${vp.name}`);
      } else if (vp.width >= 768) {
        assert.ok(hLogo.width >= 240 && hLogo.width <= 320, `Tablet header logo width (${hLogo.width}px) unexpected at ${vp.name}`);
      } else if (vp.width >= 360) {
        assert.ok(hLogo.width >= 190 && hLogo.width <= 230, `Mobile header logo width (${hLogo.width}px) outside 190-230px at ${vp.name}`);
      } else {
        assert.ok(hLogo.width >= 180 && hLogo.width <= 210, `320px header logo width (${hLogo.width}px) unexpected`);
      }

      if (vp.width < 1024) {
        const headerHeight = await page.locator('header').evaluate((el: Element) => el.getBoundingClientRect().height);
        assert.ok(headerHeight <= 126, `Mobile/Tablet header height (${headerHeight}px) must stay <= 126px at ${vp.name}`);
      }

      const headerBg = await page.locator('header').evaluate((el: Element) => window.getComputedStyle(el).backgroundColor);
      assert.equal(headerBg, 'rgb(5, 19, 50)', `Header background must match midnight navy #051332 at ${vp.name}`);

      // Footer logo
      const footerLogos = await inspectVisibleBrandLogos(page, 'footer');
      assert.equal(footerLogos.length, 1, `Expected 1 visible footer logo at ${vp.name}`);
      assert.ok(footerLogos[0].complete && footerLogos[0].naturalWidth > 0);
      assert.equal(footerLogos[0].hasBorderedWrapper, false);
      assert.ok(footerLogos[0].aspectDelta < 0.08);

      // Save key screenshots
      if (vp.width === 1440) {
        await saveShot(page, 'stage426-desktop-homepage.png', true);
      } else if (vp.width === 390) {
        await saveShot(page, 'stage426-mobile-homepage.png', true);
      }

      // /partners
      await page.goto(`${baseUrl}/partners`, { waitUntil: 'networkidle' });
      await assertZeroOverflow(page, `/partners (${vp.name})`);
      if (vp.width === 1440) {
        await saveShot(page, 'stage426-desktop-partners.png', true);
      }

      // /book/sport
      await page.goto(`${baseUrl}/book/sport`, { waitUntil: 'networkidle' });
      await assertZeroOverflow(page, `/book/sport (${vp.name})`);

      // /admin (unauthenticated light gate)
      await page.goto(`${baseUrl}/admin`, { waitUntil: 'networkidle' });
      await page.getByTestId('protected-management-gate').waitFor({ timeout: 5000 });
      await assertZeroOverflow(page, `/admin gate (${vp.name})`);
      const gateLogos = await inspectVisibleBrandLogos(page, '[data-testid="protected-management-gate"]');
      assert.equal(gateLogos.length, 1);
      assert.ok(gateLogos[0].src.includes('lockacourt-logo-full-light.png'));
      assert.ok(gateLogos[0].complete && gateLogos[0].naturalWidth > 0);

      assert.equal(consoleErrors.length, 0, `Console errors at ${vp.name}: ${consoleErrors.join('; ')}`);
      assert.equal(pageErrors.length, 0, `Page errors at ${vp.name}: ${pageErrors.join('; ')}`);
      await ctx.close();
    }
    console.log('  [PASS] Suite 1: All 7 Viewports (320-1920px) Overflow-Free, Navy Alignment & Unboxed Logo Geometry');

    // =========================================================================
    // SUITE 2: Auth Modals (Dark Banner BrandLogo), Light Reset Gate, Navy Sidebar Shell
    // =========================================================================
    const dCtx = await browser.newContext({
      viewport: { width: 1280, height: 860 },
      timezoneId: 'Asia/Manila',
    });
    const dPage = await dCtx.newPage();

    // Sign-In Modal Brand Header & Screenshot
    await dPage.goto(`${baseUrl}/`, { waitUntil: 'networkidle' });
    await dPage.locator('header').getByRole('button', { name: 'Sign In' }).click();
    const authDialog = dPage.getByTestId('auth-modal-dialog');
    await authDialog.waitFor({ timeout: 5000 });
    const modalLogos = await inspectVisibleBrandLogos(dPage, '[data-testid="auth-modal-dialog"]');
    assert.equal(modalLogos.length, 1);
    assert.ok(modalLogos[0].src.includes('lockacourt-logo-full-dark.png'));
    assert.ok(modalLogos[0].width >= 190 && modalLogos[0].aspectDelta < 0.08);
    await saveShot(dPage, 'stage426-desktop-login.png', false);

    // Switch to Partner Register Modal & Screenshot
    await authDialog.getByRole('button', { name: /Become a LockACourt partner/i }).click();
    await authDialog.getByRole('heading', { name: 'Become a LockACourt Partner' }).waitFor({ timeout: 5000 });
    await saveShot(dPage, 'stage426-desktop-register.png', false);

    // Light-surface /reset-password check
    await dPage.goto(`${baseUrl}/reset-password`, { waitUntil: 'networkidle' });
    const resetLogos = await inspectVisibleBrandLogos(dPage, 'main');
    assert.equal(resetLogos.length, 1);
    assert.ok(resetLogos[0].src.includes('lockacourt-logo-full-light.png'));
    assert.ok(resetLogos[0].complete && resetLogos[0].naturalWidth > 0);
    await dCtx.close();

    // =========================================================================
    // SUITE 3: Owner Dashboard Navy Sidebar (Expanded <-> Collapsed) & Section Navigation at 1440px & 390px
    // =========================================================================
    const adminCtx = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      timezoneId: 'Asia/Manila',
    });
    const aPage = await adminCtx.newPage();
    await aPage.goto(`${baseUrl}/`, { waitUntil: 'networkidle' });
    await aPage.locator('header').getByRole('button', { name: 'Sign In' }).click();
    await aPage.getByRole('button', { name: /Sample Pickleball Facility/i }).click();
    await aPage.getByTestId('management-portal-nav').waitFor({ timeout: 5000 });
    await aPage.getByTestId('nav-overview').click();
    await aPage.waitForURL('**/admin', { timeout: 5000 });
    await aPage.getByTestId('portal-overview-page').waitFor({ timeout: 5000 });

    // Expanded sidebar checks
    const sidebarBg = await aPage.getByTestId('management-portal-nav').evaluate((el: Element) => window.getComputedStyle(el).backgroundColor);
    assert.equal(sidebarBg, 'rgb(5, 19, 50)', 'Sidebar background must be Midnight Navy #051332');
    const expandedSidebarLogos = await inspectVisibleBrandLogos(aPage, '[data-testid="management-portal-nav"]');
    assert.equal(expandedSidebarLogos.length, 1);
    assert.ok(expandedSidebarLogos[0].src.includes('lockacourt-logo-full-dark.png'));
    assert.ok(expandedSidebarLogos[0].width >= 180);
    await assertZeroOverflow(aPage, '/admin expanded sidebar 1440px');
    await saveShot(aPage, 'stage426-desktop-dashboard-expanded.png', false);

    // Click sidebar section link -> switches portal module route
    await aPage.getByTestId('nav-schedule').click();
    await aPage.getByTestId('court-schedule-calendar').waitFor({ timeout: 5000 });
    await aPage.getByTestId('nav-overview').click();
    await aPage.getByTestId('portal-overview-page').waitFor({ timeout: 5000 });

    // Collapse sidebar -> switches to standalone emblem cleanly
    await aPage.getByTestId('sidebar-collapse-btn').click();
    await aPage.waitForTimeout(220);
    const collapsedSidebarLogos = await inspectVisibleBrandLogos(aPage, '[data-testid="management-portal-nav"]');
    assert.equal(collapsedSidebarLogos.length, 1);
    assert.ok(collapsedSidebarLogos[0].src.includes('lockacourt-emblem-dark.png'));
    assert.ok(collapsedSidebarLogos[0].aspectDelta < 0.08);
    await assertZeroOverflow(aPage, '/admin collapsed sidebar 1440px');
    await saveShot(aPage, 'stage426-desktop-dashboard-collapsed.png', false);

    // Navigate to Settings from collapsed sidebar
    await aPage.getByTestId('nav-settings').click();
    await aPage.waitForURL('**/settings', { timeout: 5000 });
    await aPage.getByRole('heading', { name: /Facility Settings & Court Catalog/i }).waitFor({ timeout: 5000 });
    await assertZeroOverflow(aPage, '/settings 1440px');
    await adminCtx.close();

    // Mobile Portal (< lg) checks on 390px and 320px
    for (const mw of [390, 320]) {
      const mCtx = await browser.newContext({
        viewport: { width: mw, height: 844 },
        timezoneId: 'Asia/Manila',
      });
      const mPage = await mCtx.newPage();
      await mPage.goto(`${baseUrl}/`, { waitUntil: 'networkidle' });
      await mPage.getByRole('button', { name: 'Toggle navigation menu' }).click();
      await mPage.locator('header').getByRole('button', { name: 'Sign In' }).click();
      await mPage.getByRole('button', { name: /Sample Pickleball Facility/i }).click();
      await mPage.getByTestId('mobile-sidebar-toggle').click();
      await mPage.getByTestId('nav-overview').click();
      await mPage.waitForURL('**/admin', { timeout: 5000 });
      await mPage.getByTestId('portal-overview-page').waitFor({ timeout: 5000 });

      // Open mobile drawer and verify full dark brand logo renders inside Navy drawer cleanly
      await mPage.getByTestId('mobile-sidebar-toggle').click();
      await mPage.waitForTimeout(250);
      const mobilePortalLogos = await inspectVisibleBrandLogos(mPage, '[data-testid="management-portal-nav"]');
      assert.equal(mobilePortalLogos.length, 1);
      assert.ok(mobilePortalLogos[0].src.includes('lockacourt-logo-full-dark.png'));
      await mPage.getByTestId('mobile-drawer-close-btn').click();
      await assertZeroOverflow(mPage, `/admin mobile ${mw}px`);
      await mCtx.close();
    }

    console.log('  [PASS] Suite 2 & 3: Auth Modals, Reset Gate, Navy Sidebar Expand/Collapse & Mobile Portal Shell');
    console.log('\nALL STAGE 4.2.6 BRAND IDENTITY & VISUAL REFINEMENT TESTS PASSED!');
  } finally {
    await stopChild(demoVite);
    await browser.close();
  }
}

run().catch((err) => {
  console.error('\n[FAIL] Stage 4.2.6 Brand Visual Regression Suite Failed:', err);
  process.exit(1);
});
