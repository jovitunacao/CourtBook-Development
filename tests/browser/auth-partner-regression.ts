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
      // Wait for startup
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

async function saveShot(page: any, fileName: string): Promise<void> {
  if (!SAVE_SCREENSHOTS) return;
  fs.mkdirSync(ARTIFACT_SCREENSHOT_DIR, { recursive: true });
  await page.screenshot({ path: path.join(ARTIFACT_SCREENSHOT_DIR, fileName), fullPage: false });
}

function makeFakeJwt(sub: string, email: string): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(
    JSON.stringify({
      aud: 'authenticated',
      exp: Math.floor(Date.now() / 1000) + 3600,
      sub,
      email,
      role: 'authenticated',
    })
  ).toString('base64url');
  return `${header}.${payload}.mock_signature_token`;
}

async function run() {
  console.log('Starting Stage 4.2.4 Partner Registration, Commission Disclosure & Auth UX Browser Tests...');
  const { chromium } = await loadPlaywright();
  const browser = await chromium.launch({ headless: true });

  let previewVite: ChildProcess | null = null;
  let liveVite: ChildProcess | null = null;
  let mockAuthServer: http.Server | null = null;

  try {
    // =========================================================================
    // SUITE 1: Preview Mode (No Supabase Env Vars — matches AI Studio Preview)
    // =========================================================================
    const previewPort = await getFreePort();
    previewVite = await startViteServer(previewPort, {
      VITE_SUPABASE_URL: '',
      VITE_SUPABASE_PUBLISHABLE_KEY: '',
      VITE_SUPABASE_ANON_KEY: '',
    });
    const previewUrl = `http://127.0.0.1:${previewPort}`;

    const desktopCtx = await browser.newContext({
      viewport: { width: 1280, height: 860 },
      timezoneId: 'Asia/Manila',
    });
    const page = await desktopCtx.newPage();

    const pageErrors: string[] = [];
    page.on('pageerror', (err: Error) => pageErrors.push(err.message));

    await page.goto(`${previewUrl}/partners`, { waitUntil: 'networkidle' });
    await page.getByRole('heading', { name: 'You Manage the Courts. We Simplify the Bookings.' }).waitFor({ timeout: 5000 });

    // Open Partner Registration Modal from /partners
    await page.getByTestId('partners-register-cta').click();
    const dialog = page.getByTestId('auth-modal-dialog');
    await dialog.waitFor({ timeout: 5000 });

    const regText = (await dialog.textContent()) || '';
    assert.ok(regText.includes('Become a LockACourt Partner'), 'Must display Become a LockACourt Partner header');
    assert.ok(regText.includes('Start growing your sports facility today.'), 'Must display partner subtitle');
    assert.ok(regText.includes('Business Email Address'), 'Must label Business Email Address');
    assert.ok(regText.includes('Create My Business Account'), 'Must display Create My Business Account CTA');
    assert.ok(regText.includes('Already a LockACourt partner? Sign in.'), 'Must include Sign-In footer link');
    assert.ok(
      regText.includes("You're currently exploring a preview of LockACourt. Account registration is not available in this environment."),
      'Must display non-technical preview notice'
    );

    // Stage 4.2.4 Revised Commission Disclosure & Business Value Proposition checks
    assert.ok(regText.includes('One Platform. All Features. No Monthly Fees.'), 'Must display value proposition header in registration');
    assert.ok(regText.includes('We Earn When You Earn.'), 'Must display We Earn When You Earn. disclosure');
    assert.ok(regText.includes('5% per successful paid booking'), 'Must disclose 5% per successful paid booking');
    assert.ok(regText.includes('The commission is deducted from your booking revenue.'), 'Must display revenue deduction sentence');
    assert.ok(regText.includes('PHP 350.00'), 'Must display illustrative booking amount PHP 350.00');
    assert.ok(regText.includes('PHP 17.50'), 'Must display illustrative commission PHP 17.50');
    assert.ok(regText.includes('PHP 332.50'), 'Must display illustrative owner share PHP 332.50');
    assert.ok(
      regText.includes('Applicable third-party payment processing fees, payout fees and taxes are excluded from the example.'),
      'Must display third-party fee exclusion sentence'
    );
    assert.ok(
      regText.includes('I understand and agree to LockACourt\'s 5% platform commission on the total amount of each successful paid booking.'),
      'Must display exact commission acknowledgment label'
    );
    assert.ok(
      !/supabase|multi-tenant|rls|offline \/ demo mode|postgres|rpc|edge function/i.test(regText),
      `Preview registration modal leaked technical jargon: ${regText}`
    );

    // Checkbox MUST start unchecked and submit CTA disabled
    const commissionCheckbox = dialog.getByTestId('commission-acknowledgment-checkbox');
    assert.equal(await commissionCheckbox.isChecked(), false, 'Commission checkbox must start unchecked');
    assert.equal(
      await dialog.getByRole('button', { name: 'Create My Business Account' }).isDisabled(),
      true,
      'Registration submit button must be disabled in preview mode'
    );

    // Password visibility toggle and mismatch hint
    const pwdInput = dialog.locator('#auth-password-input');
    const confirmInput = dialog.locator('#auth-confirm-password-input');
    await pwdInput.fill('SecretPass123');
    await confirmInput.fill('DifferentPass');
    assert.equal(await pwdInput.getAttribute('type'), 'password');
    await dialog.getByRole('button', { name: 'Show password' }).click();
    assert.equal(await pwdInput.getAttribute('type'), 'text');
    assert.ok(((await dialog.textContent()) || '').includes('Passwords do not match yet.'));

    // Reset fields cleanly before screenshot
    await pwdInput.fill('');
    await confirmInput.fill('');
    await dialog.getByRole('button', { name: 'Hide password' }).click();
    await saveShot(page, 'stage424-desktop-partner-register.png');

    // Switch to Sign-In via footer link
    await dialog.getByRole('button', { name: /Already a LockACourt partner\? Sign in\./i }).click();
    const signInText = (await dialog.textContent()) || '';
    assert.ok(signInText.includes('Welcome Back'), 'Sign-In modal must display Welcome Back');
    assert.ok(signInText.includes('Sign in to manage your sports facility.'), 'Sign-In subtitle required');
    assert.ok(signInText.includes('Forgot your password?'), 'Must display Forgot your password link');
    assert.ok(signInText.includes('Preview Mode Staff Simulator'), 'Preview staff simulator must be labeled clearly');
    assert.ok(!/supabase|rls|offline \/ demo mode/i.test(signInText), 'Sign-In must not expose technical jargon');

    // Forgot Password view round-trip & Escape key dismissal
    await dialog.getByRole('button', { name: 'Forgot your password?' }).click();
    assert.ok(((await dialog.textContent()) || '').includes('Reset Your Password'));
    await dialog.getByRole('button', { name: 'Back to Sign In' }).click();
    assert.ok(((await dialog.textContent()) || '').includes('Welcome Back'));

    // Preview staff simulator signs into portal cleanly
    await dialog.getByRole('button', { name: /Sample Pickleball Facility/i }).click();
    await page.waitForURL('**/admin', { timeout: 5000 });
    await page.getByTestId('management-portal-nav').waitFor({ timeout: 5000 });
    await page.locator('header').getByRole('button', { name: 'Sign out' }).click();
    await page.getByTestId('protected-management-gate').waitFor({ timeout: 5000 });

    assert.equal(pageErrors.length, 0, `Preview desktop page errors: ${pageErrors.join('; ')}`);
    await desktopCtx.close();

    // Mobile 390x844 layout & scroll verification
    const mobileCtx = await browser.newContext({
      viewport: { width: 390, height: 844 },
      timezoneId: 'Asia/Manila',
    });
    const mPage = await mobileCtx.newPage();
    await mPage.goto(`${previewUrl}/partners`, { waitUntil: 'networkidle' });
    await mPage.getByTestId('partners-register-cta').click();
    const mDialog = mPage.getByTestId('auth-modal-dialog');
    await mDialog.waitFor({ timeout: 5000 });

    const mobileRegOverflow = await mPage.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth + 2
    );
    assert.equal(mobileRegOverflow, false, 'Mobile partner registration modal must have zero horizontal overflow');
    await saveShot(mPage, 'stage424-mobile-partner-register.png');

    await mDialog.getByRole('button', { name: /Already a LockACourt partner\? Sign in\./i }).click();
    await mDialog.getByRole('heading', { name: 'Welcome Back' }).waitFor({ timeout: 5000 });
    const mobileSignInOverflow = await mPage.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth + 2
    );
    assert.equal(mobileSignInOverflow, false, 'Mobile sign-in modal must have zero horizontal overflow');

    // Escape closes modal
    await mPage.keyboard.press('Escape');
    await mDialog.waitFor({ state: 'detached', timeout: 3000 });
    await mobileCtx.close();

    await stopChild(previewVite);
    previewVite = null;
    console.log('  [PASS] Suite 1: Preview Mode Register + Commission Disclosure, Sign-In, Reset, Accessibility & Mobile');

    // =========================================================================
    // SUITE 2: Configured Live Backend Mock (Checkbox Gate + Signup Metadata + Outage/Success UX)
    // =========================================================================
    let signupMode: 'verify' | 'outage' = 'verify';
    let tokenMode: 'outage' | 'success' = 'outage';
    let lastSignupBody: any = null;
    const testUserId = '11111111-1111-4111-8111-111111111111';
    const testUserEmail = 'partner@lockacourt-club.ph';

    mockAuthServer = http.createServer((req, res) => {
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
      res.setHeader('Content-Type', 'application/json');

      if (urlPath.startsWith('/auth/v1/signup')) {
        let raw = '';
        req.on('data', (c) => (raw += c));
        req.on('end', () => {
          try {
            lastSignupBody = JSON.parse(raw || '{}');
          } catch {
            lastSignupBody = null;
          }
          if (signupMode === 'outage') {
            res.writeHead(503);
            res.end(JSON.stringify({ error: 'service_unavailable', message: 'Upstream GoTrue connection refused' }));
            return;
          }
          res.writeHead(200);
          res.end(
            JSON.stringify({
              id: testUserId,
              email: testUserEmail,
              identities: [{ id: 'id-1', provider: 'email' }],
            })
          );
        });
        return;
      }

      if (urlPath.startsWith('/auth/v1/token')) {
        if (tokenMode === 'outage') {
          res.writeHead(503);
          res.end(JSON.stringify({ error: 'service_unavailable', error_description: 'Postgres role timeout' }));
          return;
        }
        const token = makeFakeJwt(testUserId, testUserEmail);
        res.writeHead(200);
        res.end(
          JSON.stringify({
            access_token: token,
            token_type: 'bearer',
            expires_in: 3600,
            refresh_token: 'mock_refresh_token_value',
            user: {
              id: testUserId,
              aud: 'authenticated',
              role: 'authenticated',
              email: testUserEmail,
            },
          })
        );
        return;
      }

      if (urlPath.startsWith('/auth/v1/recover')) {
        res.writeHead(200);
        res.end(JSON.stringify({}));
        return;
      }

      if (
        urlPath.startsWith('/rest/v1/organization_members') ||
        urlPath.startsWith('/rest/v1/facilities') ||
        urlPath.startsWith('/rest/v1/courts')
      ) {
        res.writeHead(200);
        res.end(JSON.stringify([]));
        return;
      }

      res.writeHead(200);
      res.end(JSON.stringify({}));
    });

    await new Promise<void>((resolve) => mockAuthServer!.listen(0, '127.0.0.1', resolve));
    const mockPort = (mockAuthServer.address() as any).port;
    const livePort = await getFreePort();

    liveVite = await startViteServer(livePort, {
      VITE_SUPABASE_URL: `http://127.0.0.1:${mockPort}`,
      VITE_SUPABASE_PUBLISHABLE_KEY: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.mock_live_publishable_key_value_for_testing',
    });
    const liveUrl = `http://127.0.0.1:${livePort}`;

    const liveCtx = await browser.newContext({
      viewport: { width: 1280, height: 860 },
      timezoneId: 'Asia/Manila',
    });
    const livePage = await liveCtx.newPage();

    await livePage.goto(`${liveUrl}/partners`, { waitUntil: 'networkidle' });
    await livePage.getByTestId('partners-register-cta').click();
    const liveDialog = livePage.getByTestId('auth-modal-dialog');
    await liveDialog.waitFor({ timeout: 5000 });

    // Confirm NO preview banner AND NO connection status banner when configured
    assert.equal(await liveDialog.getByTestId('preview-mode-notice').count(), 0, 'Preview notice must be hidden when live auth is configured');
    assert.equal(await liveDialog.getByTestId('preview-staff-simulator').count(), 0, 'Demo simulator must not render when configured');
    assert.ok(!((await liveDialog.textContent()) || '').includes('Live Connection'), 'Must NOT display connection status pill');

    const submitBtn = liveDialog.getByRole('button', { name: 'Create My Business Account' });
    const liveCheckbox = liveDialog.getByTestId('commission-acknowledgment-checkbox');

    // Must remain disabled until valid email + password + confirmPassword AND checkbox checked
    assert.equal(await submitBtn.isDisabled(), true, 'CTA must start disabled before valid form & commission acceptance');
    await liveDialog.locator('#auth-email-input').fill(testUserEmail);
    await liveDialog.locator('#auth-password-input').fill('StrongPartner#2026');
    await liveDialog.locator('#auth-confirm-password-input').fill('StrongPartner#2026');
    assert.equal(
      await submitBtn.isDisabled(),
      true,
      'CTA MUST stay disabled even with valid credentials until commission checkbox is checked'
    );

    await liveCheckbox.check();
    assert.equal(await liveCheckbox.isChecked(), true);
    assert.equal(
      await submitBtn.isDisabled(),
      false,
      'CTA must enable once credentials are valid and commission checkbox is checked'
    );

    // Case 2A: Registration succeeds -> shows friendly email confirmation banner & sends acceptance metadata
    await submitBtn.click();
    await liveDialog.getByTestId('verification-email-notice').waitFor({ timeout: 5000 });
    const verifyText = (await liveDialog.getByTestId('verification-email-notice').textContent()) || '';
    assert.ok(verifyText.includes('Check Your Email'));
    assert.ok(!/supabase|gotrue/i.test(verifyText));
    assert.equal(lastSignupBody?.data?.commission_agreement_version, '2026-11-v1');
    assert.ok(Boolean(lastSignupBody?.data?.commission_agreement_accepted_at), 'Must transmit commission acceptance timestamp');

    // Case 2B: Registration outage (503) -> shows friendly unavailable message + Retry button, zero raw error leaks
    signupMode = 'outage';
    await liveDialog.locator('#auth-password-input').fill('StrongPartner#2026');
    await liveDialog.locator('#auth-confirm-password-input').fill('StrongPartner#2026');
    // Checkbox stays checked or re-check if needed
    if (!(await liveCheckbox.isChecked())) {
      await liveCheckbox.check();
    }
    await submitBtn.click();
    const regErr = liveDialog.getByTestId('auth-error-banner');
    await regErr.waitFor({ timeout: 5000 });
    const regErrText = (await regErr.textContent()) || '';
    assert.ok(
      regErrText.includes('Account registration is temporarily unavailable. Please try again shortly.'),
      `Expected friendly registration error, got: ${regErrText}`
    );
    assert.ok(!regErrText.includes('GoTrue'), 'Must scrub raw backend details');
    assert.equal(await regErr.getByRole('button', { name: 'Retry' }).isVisible(), true);

    // Case 2C: Live Sign-In outage (503) -> shows friendly connection message, NO fallback to demo session
    await liveDialog.getByRole('button', { name: /Already a LockACourt partner\? Sign in\./i }).click();
    await liveDialog.locator('#auth-email-input').fill(testUserEmail);
    await liveDialog.locator('#auth-password-input').fill('StrongPartner#2026');
    await liveDialog.getByRole('button', { name: 'Sign In' }).click();
    const signInErr = liveDialog.getByTestId('auth-error-banner');
    await signInErr.waitFor({ timeout: 5000 });
    const signInErrText = (await signInErr.textContent()) || '';
    assert.ok(
      signInErrText.includes("We're having trouble connecting right now. Please try again in a moment."),
      `Expected friendly sign-in outage error, got: ${signInErrText}`
    );
    assert.ok(!signInErrText.includes('Postgres'), 'Must scrub raw Postgres errors');

    // Case 2D: Password Reset request succeeds cleanly
    await liveDialog.getByRole('button', { name: 'Forgot your password?' }).click();
    await liveDialog.locator('#auth-email-input').fill(testUserEmail);
    await liveDialog.getByRole('button', { name: 'Send Reset Instructions' }).click();
    await liveDialog.getByTestId('reset-email-notice').waitFor({ timeout: 5000 });

    // Case 2E: Valid live Sign-In succeeds -> opens welcoming OwnerOnboardingWizard
    tokenMode = 'success';
    await liveDialog.getByTestId('reset-email-notice').getByRole('button', { name: 'Back to Sign In' }).click();
    await liveDialog.locator('#auth-email-input').fill(testUserEmail);
    await liveDialog.locator('#auth-password-input').fill('StrongPartner#2026');
    await liveDialog.getByRole('button', { name: 'Sign In' }).click();

    await livePage.waitForURL('**/admin', { timeout: 6000 });
    await livePage.getByRole('heading', { name: 'Launch Your LockACourt Business' }).waitFor({ timeout: 6000 });
    const wizardText = (await livePage.locator('main').textContent()) || '';
    assert.ok(
      wizardText.includes("Welcome to LockACourt! Let's set up your sports facility."),
      'Onboarding wizard must greet new partner warmly'
    );

    await liveCtx.close();
    console.log('  [PASS] Suite 2: Configured Live Backend UX (Checkbox Gate, Acceptance Metadata, Friendly Errors, Onboarding)');
    console.log('\nALL STAGE 4.2.4 PARTNER REGISTRATION & COMMISSION DISCLOSURE BROWSER TESTS PASSED!');
  } finally {
    await stopChild(previewVite);
    await stopChild(liveVite);
    if (mockAuthServer) {
      await new Promise<void>((resolve) => mockAuthServer!.close(() => resolve()));
    }
    await browser.close();
  }
}

run().catch((err) => {
  console.error('Stage 4.2.4 auth browser test failed:', err);
  process.exit(1);
});
