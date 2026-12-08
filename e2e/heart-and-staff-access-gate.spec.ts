import fs from 'fs';
import path from 'path';
import { test, expect, type Page } from '@playwright/test';

const ARTIFACT_DIR =
  process.env.PLAYWRIGHT_ARTIFACT_DIR ||
  path.join(process.cwd(), 'test-results', 'heart-and-staff-access-media');

async function stubAnonymousAppApis(page: Page) {
  await page.route('**/api/auth/session', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ status: 'success', data: null }),
    });
  });

  await page.route('**/api/submissions/summary', async (route) => {
    await route.fulfill({
      status: 401,
      contentType: 'application/json',
      body: JSON.stringify({ status: 'error', code: 'UNAUTHORIZED' }),
    });
  });
}

test.describe('Heart Gate Enforcement & Heart Badge Layout Verification', () => {
  test.beforeAll(() => {
    fs.mkdirSync(ARTIFACT_DIR, { recursive: true });
  });

  test('Desktop: Staff Access nav is locked until Heart unlock, badge shows 0·-·- idle, and pill sits strictly below Heart SVG', async ({
    browser,
  }) => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    await stubAnonymousAppApis(page);

    await page.goto('http://localhost:3000/app', { waitUntil: 'domcontentloaded' });

    const staffAccessBtn = page.getByRole('button', { name: /Staff Access Locked/i });
    await expect(staffAccessBtn).toBeVisible({ timeout: 10000 });
    await expect(staffAccessBtn).toBeDisabled();
    await expect(staffAccessBtn).toHaveAttribute('title', /Tap your Administration or State cadence on the Heart first/i);

    // Even attempting click on disabled nav item must never open the generic PIN modal
    await staffAccessBtn.click({ force: true });
    await expect(page.getByText(/Enter State Code or Administration Code/i)).toHaveCount(0);

    const heartTrigger = page.locator('[data-testid="numbered-heart-trigger"]:visible').first();
    const heartVisual = page.locator('[data-testid="animated-heart-visual"]:visible').first();
    const heartBadge = page.locator('[data-testid="heart-sequence-badge"]:visible').first();

    await expect(heartTrigger).toBeVisible();
    await expect(heartTrigger).toHaveAttribute('aria-label', 'Portal Access Heart');
    await expect(heartVisual).toBeVisible();
    await expect(heartBadge).toBeVisible();
    await expect(heartBadge).toHaveText('0·-·-');

    const idleVisualBox = await heartVisual.boundingBox();
    const idleBadgeBox = await heartBadge.boundingBox();
    expect(idleVisualBox).not.toBeNull();
    expect(idleBadgeBox).not.toBeNull();
    // Strictly below heart SVG (zero overlap in Y axis)
    expect(idleBadgeBox!.y).toBeGreaterThanOrEqual(idleVisualBox!.y + idleVisualBox!.height);

    await page.screenshot({ path: path.join(ARTIFACT_DIR, 'desktop_heart_idle_and_locked_nav.png') });

    // Single tap: slot 1 changes to 1·-·- while still positioned cleanly below the heart
    await heartTrigger.click();
    await expect(heartBadge).toHaveText('1·-·-');

    const tapVisualBox = await heartVisual.boundingBox();
    const tapBadgeBox = await heartBadge.boundingBox();
    expect(tapVisualBox).not.toBeNull();
    expect(tapBadgeBox).not.toBeNull();
    expect(tapBadgeBox!.y).toBeGreaterThanOrEqual(tapVisualBox!.y + tapVisualBox!.height);

    await page.screenshot({ path: path.join(ARTIFACT_DIR, 'desktop_heart_tap1_below_svg.png') });
    await context.close();
  });

  test('Mobile 390px: Heart badge renders 0·-·- idle and 1·-·- below heart SVG with zero overlap', async ({
    browser,
  }) => {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const page = await context.newPage();
    await stubAnonymousAppApis(page);

    await page.goto('http://localhost:3000/app', { waitUntil: 'domcontentloaded' });

    const heartTrigger = page.locator('[data-testid="numbered-heart-trigger"]:visible').first();
    const heartVisual = page.locator('[data-testid="animated-heart-visual"]:visible').first();
    const heartBadge = page.locator('[data-testid="heart-sequence-badge"]:visible').first();

    await expect(heartTrigger).toBeVisible({ timeout: 10000 });
    await expect(heartTrigger).toHaveAttribute('aria-label', 'Portal Access Heart');
    await expect(heartBadge).toHaveText('0·-·-');

    // Mobile ProfileMenu must hide Administration Login before Heart unlock
    const mobileMenuBtn = page.locator('button[aria-label*="user menu" i]:visible').first();
    await expect(mobileMenuBtn).toBeVisible();
    await mobileMenuBtn.click();
    await expect(page.getByText(/Supervisor \/ Administration Login/i)).toHaveCount(0);
    await mobileMenuBtn.click();

    const visualBox = await heartVisual.boundingBox();
    const badgeBox = await heartBadge.boundingBox();
    expect(visualBox).not.toBeNull();
    expect(badgeBox).not.toBeNull();
    expect(badgeBox!.y).toBeGreaterThanOrEqual(visualBox!.y + visualBox!.height);

    await page.screenshot({ path: path.join(ARTIFACT_DIR, 'mobile_heart_idle_below_svg.png') });

    await heartTrigger.click();
    await expect(heartBadge).toHaveText('1·-·-');
    const tapVisualBox = await heartVisual.boundingBox();
    const tapBadgeBox = await heartBadge.boundingBox();
    expect(tapBadgeBox!.y).toBeGreaterThanOrEqual(tapVisualBox!.y + tapVisualBox!.height);

    await page.screenshot({ path: path.join(ARTIFACT_DIR, 'mobile_heart_tap1_below_svg.png') });
    await context.close();
  });

  test('Desktop Zero-Free Heart: 1→3→2 opens /leadership/login, 1→4→7 opens /staff/state/mh?gate=1, and legacy 027 fails', async ({
    browser,
  }) => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    await stubAnonymousAppApis(page);

    const postedHeartCodes: string[] = [];
    await page.route('**/api/auth/staff-access/gate**', async (route) => {
      if (route.request().method() === 'GET') {
        const expected = new URL(route.request().url()).searchParams.get('expectedState');
        if (expected === 'Maharashtra') {
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              status: 'success',
              mode: 'state_team',
              data: { state: 'Maharashtra', stateGateCode: '147', lgdNumericCode: '027', isoCode: 'MH' },
            }),
          });
          return;
        }
        await route.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ status: 'error' }) });
        return;
      }

      const payload = route.request().postDataJSON() as { code?: string; channel?: string };
      postedHeartCodes.push(`${payload.channel}:${payload.code}`);
      if (payload.channel === 'heart' && payload.code === '132') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            status: 'success',
            mode: 'administration',
            gateToken: 'e2e-admin-gate-token',
            data: {
              redirectUrl: '/leadership/login?gate=1',
              gateToken: 'e2e-admin-gate-token',
              leaders: [{ id: 'lead-1', name: 'Farid Sayyed', email: 'faridsayyed1010@gmail.com' }],
            },
          }),
        });
        return;
      }
      if (payload.channel === 'heart' && payload.code === '147') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            status: 'success',
            mode: 'state_team',
            stateGateToken: 'e2e-mh-state-gate-token',
            data: {
              state: 'Maharashtra',
              stateGateCode: '147',
              lgdNumericCode: '027',
              isoCode: 'MH',
              redirectUrl: '/staff/state/mh?gate=1',
              stateGateToken: 'e2e-mh-state-gate-token',
            },
          }),
        });
        return;
      }
      await route.fulfill({
        status: 401,
        contentType: 'application/json',
        body: JSON.stringify({
          status: 'error',
          code: 'INVALID_ACCESS_CODE',
          error: 'Invalid access code.',
        }),
      });
    });

    await page.route('**/api/auth/leader/status', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          status: 'success',
          data: { emailAuthEnabled: true, authMode: 'email_only' },
        }),
      });
    });

    await page.route('**/api/auth/leader/gate', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          status: 'success',
          data: {
            leaders: [{ id: 'lead-1', name: 'Farid Sayyed', email: 'faridsayyed1010@gmail.com' }],
          },
        }),
      });
    });

    await page.goto('http://localhost:3000/app', { waitUntil: 'domcontentloaded' });
    const heartTrigger = page.locator('[data-testid="numbered-heart-trigger"]:visible').first();
    const heartBadge = page.locator('[data-testid="heart-sequence-badge"]:visible').first();

    // Verify legacy zero code 027 is strictly rejected via channel='heart'
    const legacyHeartStatus = await page.evaluate(async () => {
      const res = await fetch('/api/auth/staff-access/gate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: '027', channel: 'heart' }),
      });
      return res.status;
    });
    expect(legacyHeartStatus).toBe(401);
    expect(postedHeartCodes).toContain('heart:027');

    // First send an invalid/arbitrary 3-digit tap cadence (2-2-2) -> rejected with 401 and stays on /app
    for (const taps of [2, 2, 2]) {
      for (let i = 0; i < taps; i++) {
        await heartTrigger.click();
      }
      await page.waitForTimeout(950);
    }
    await expect(page).toHaveURL(/\/app/);
    expect(postedHeartCodes).toContain('heart:222');

    await page.waitForTimeout(1000);
    await expect(heartBadge).toHaveText('0·-·-');

    // Tap zero-free Maharashtra State cadence 1 -> 4 -> 7 -> routes directly to /staff/state/mh?gate=1 and unlocks without Admin token
    await heartTrigger.click();
    await page.waitForTimeout(950);
    for (let i = 0; i < 4; i++) {
      await heartTrigger.click();
    }
    await page.waitForTimeout(950);
    for (let i = 0; i < 7; i++) {
      await heartTrigger.click();
    }

    await expect(page).toHaveURL(/\/staff\/state\/mh\?gate=1/, { timeout: 10000 });
    expect(postedHeartCodes).toContain('heart:147');
    await expect(page.getByText(/Maharashtra Gate Verified/i)).toBeVisible({ timeout: 10000 });
    await expect(page.getByRole('tab', { name: /Sign Up \/ Request access/i })).toHaveAttribute(
      'aria-selected',
      'true'
    );
    const adminTokenOnState = await page.evaluate(() =>
      Boolean(window.sessionStorage.getItem('csc_admin_gate_token'))
    );
    expect(adminTokenOnState).toBe(false);

    // Return to /app, tap Administration cadence 1 -> 3 -> 2 -> navigates to /leadership/login?gate=1
    await page.goto('http://localhost:3000/app', { waitUntil: 'domcontentloaded' });
    await expect(heartBadge).toHaveText('0·-·-');
    await heartTrigger.click();
    await page.waitForTimeout(950);
    for (let i = 0; i < 3; i++) {
      await heartTrigger.click();
    }
    await page.waitForTimeout(950);
    for (let i = 0; i < 2; i++) {
      await heartTrigger.click();
    }

    await expect(page).toHaveURL(/\/leadership\/login\?gate=1/, { timeout: 10000 });
    expect(postedHeartCodes).toContain('heart:132');
    await expect(
      page.getByRole('combobox').or(page.getByText(/faridsayyed1010@gmail\.com|Farid Sayyed/i)).first()
    ).toBeVisible({ timeout: 10000 });
    await expect(page).not.toHaveURL(/\/supervisor/);
    await context.close();
  });

  test('Desktop & Mobile: /staff/state/mh opens without Admin unlock, rejects 111 and legacy 027, unlocks on 147, and requires OTP', async ({
    browser,
  }) => {
    for (const viewport of [
      { label: 'desktop', width: 1280, height: 800 },
      { label: 'mobile', width: 390, height: 844 },
    ]) {
      const context = await browser.newContext({
        viewport: { width: viewport.width, height: viewport.height },
      });
      const page = await context.newPage();

      await page.route('**/api/auth/staff-access/gate**', async (route) => {
        if (route.request().method() === 'GET') {
          await route.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ status: 'error' }) });
          return;
        }
        const body = route.request().postDataJSON() as {
          code?: string;
          expectedState?: string;
          channel?: string;
        };
        if (body.expectedState === 'Maharashtra' && body.code === '111') {
          await route.fulfill({
            status: 403,
            contentType: 'application/json',
            body: JSON.stringify({
              status: 'error',
              code: 'STATE_GATE_MISMATCH',
              error: 'Entered gate code is not valid for Maharashtra.',
            }),
          });
          return;
        }
        if (body.expectedState === 'Maharashtra' && body.code === '147') {
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              status: 'success',
              mode: 'state_team',
              stateGateToken: 'e2e-mh-state-gate-token',
              data: {
                state: 'Maharashtra',
                stateGateCode: '147',
                lgdNumericCode: '027',
                isoCode: 'MH',
                stateGateToken: 'e2e-mh-state-gate-token',
              },
            }),
          });
          return;
        }
        await route.fulfill({
          status: 401,
          contentType: 'application/json',
          body: JSON.stringify({ status: 'error', code: 'INVALID_ACCESS_CODE', error: 'Invalid code' }),
        });
      });

      await page.goto('http://localhost:3000/staff/state/mh', { waitUntil: 'domcontentloaded' });

      // Must NOT require Administration heart unlock or csc_admin_gate_token
      const adminTokenPresent = await page.evaluate(() =>
        Boolean(window.sessionStorage.getItem('csc_admin_gate_token'))
      );
      expect(adminTokenPresent).toBe(false);

      await expect(page.getByText(/Step 1 of 2 · Enter Maharashtra State Gate Code/i)).toBeVisible({
        timeout: 10000,
      });

      const pinInput = page.locator('#state-route-gate-code');
      await pinInput.fill('027');
      await page.getByRole('button', { name: /Unlock Maharashtra Sign-In/i }).click();
      await expect(page.locator('[role="alert"]:not(#__next-route-announcer__)')).toContainText(/Invalid code/i);

      await pinInput.fill('111');
      await page.getByRole('button', { name: /Unlock Maharashtra Sign-In/i }).click();
      await expect(page.locator('[role="alert"]:not(#__next-route-announcer__)')).toContainText(
        /not valid for Maharashtra/i
      );

      await pinInput.fill('147');
      await page.getByRole('button', { name: /Unlock Maharashtra Sign-In/i }).click();

      await expect(page.getByText(/Maharashtra Gate Verified/i)).toBeVisible({ timeout: 10000 });
      await expect(page.getByRole('tab', { name: /Sign in with email OTP/i })).toHaveAttribute('aria-selected', 'true');
      await expect(page.getByRole('tab', { name: /Request access/i })).toBeVisible();
      await expect(page).toHaveURL(/\/staff\/state\/mh/);

      if (viewport.label === 'mobile') {
        await page.screenshot({ path: path.join(ARTIFACT_DIR, 'mobile_state_mh_unlocked_147.png') });
      }
      await context.close();
    }
  });

  test('Mobile 360x640 (6s stability + scroll lock + Items 1,3,4): <=1px heart drift after 6s, lock on tap, 1-4-7 State unlock, 1-3-2 Admin, pan-y signature, bank deferred & clean Back nav', async ({
    browser,
  }) => {
    const context = await browser.newContext({
      viewport: { width: 360, height: 640 },
      hasTouch: true,
      isMobile: true,
    });
    const page = await context.newPage();
    await stubAnonymousAppApis(page);

    const postedHeartCodes: string[] = [];
    await page.route('**/api/auth/staff-access/gate**', async (route) => {
      if (route.request().method() === 'GET') {
        const expected = new URL(route.request().url()).searchParams.get('expectedState');
        if (expected === 'Maharashtra') {
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              status: 'success',
              mode: 'state_team',
              data: { state: 'Maharashtra', stateGateCode: '147', lgdNumericCode: '027', isoCode: 'MH' },
            }),
          });
          return;
        }
        await route.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ status: 'error' }) });
        return;
      }
      const body = route.request().postDataJSON() as { code?: string; channel?: string };
      const code = String(body.code || '');
      postedHeartCodes.push(`${body.channel || 'modal'}:${code}`);
      if (body.channel === 'heart' && code === '132') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            status: 'success',
            mode: 'administration',
            gateToken: 'e2e-admin-gate-token',
            data: { redirectUrl: '/leadership/login?gate=1', gateToken: 'e2e-admin-gate-token' },
          }),
        });
        return;
      }
      if (body.channel === 'heart' && code === '147') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            status: 'success',
            mode: 'state_team',
            state: 'Maharashtra',
            stateGateCode: '147',
            lgdNumericCode: '027',
            isoCode: 'MH',
            redirectUrl: '/staff/state/mh?gate=1',
            stateGateToken: 'e2e-mh-state-gate-token',
            data: {
              state: 'Maharashtra',
              stateGateCode: '147',
              lgdNumericCode: '027',
              isoCode: 'MH',
              redirectUrl: '/staff/state/mh?gate=1',
              stateGateToken: 'e2e-mh-state-gate-token',
            },
          }),
        });
        return;
      }
      await route.fulfill({
        status: 401,
        contentType: 'application/json',
        body: JSON.stringify({ status: 'error', code: 'INVALID_ACCESS_CODE', error: 'Invalid access code.' }),
      });
    });

    await page.route('**/api/auth/leader/status', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ status: 'success', data: { emailAuthEnabled: true, authMode: 'email_only' } }),
      });
    });

    await page.route('**/api/auth/leader/gate', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          status: 'success',
          data: { leaders: [{ id: 'lead-1', name: 'Farid Sayyed', email: 'faridsayyed1010@gmail.com' }] },
        }),
      });
    });

    await page.goto('http://localhost:3000/app', { waitUntil: 'domcontentloaded' });
    const heartTrigger = page.locator('[data-testid="numbered-heart-trigger"]:visible').first();
    const heartBadge = page.locator('[data-testid="heart-sequence-badge"]:visible').first();

    await expect(heartTrigger).toBeVisible({ timeout: 10000 });
    await expect(heartBadge).toHaveText('0·-·-');

    const initialBox = await heartTrigger.boundingBox();
    expect(initialBox).not.toBeNull();

    // BUG B: Wait 6.2s on Home (/app) -> CompactMasthead spacer must NOT collapse & heart drift <= 1px
    await page.waitForTimeout(6200);
    const after6sBox = await heartTrigger.boundingBox();
    expect(after6sBox).not.toBeNull();
    expect(Math.abs(after6sBox!.x - initialBox!.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(after6sBox!.y - initialBox!.y)).toBeLessThanOrEqual(1);

    await page.screenshot({ path: path.join(ARTIFACT_DIR, 'mobile_360x640_home_after_6s.png') });

    // Start Heart cadence (1 -> lock scroll -> mid-entry scroll/resize/visualViewport must not reset)
    await heartTrigger.click();
    await expect(heartBadge).toHaveText('1·-·-');

    const lockStyles = await page.evaluate(() => ({
      htmlOverflow: document.documentElement.style.overflow,
      bodyOverflow: document.body.style.overflow,
    }));
    expect(lockStyles.htmlOverflow).toBe('hidden');
    expect(lockStyles.bodyOverflow).toBe('hidden');

    await page.evaluate(() => {
      window.scrollTo(0, 120);
      window.dispatchEvent(new Event('scroll'));
      window.dispatchEvent(new Event('resize'));
      if (window.visualViewport) {
        window.visualViewport.dispatchEvent(new Event('resize'));
      }
    });
    await page.waitForTimeout(150);
    await expect(heartBadge).toHaveText('1·-·-');
    const midBox = await heartTrigger.boundingBox();
    expect(midBox).not.toBeNull();
    expect(Math.abs(midBox!.y - after6sBox!.y)).toBeLessThanOrEqual(1);
    await page.screenshot({ path: path.join(ARTIFACT_DIR, 'mobile_360x640_heart_tapping_scroll_locked.png') });

    // Complete 1 -> 4 -> 7 Maharashtra State gate unlock
    await page.waitForTimeout(950);
    for (let i = 0; i < 4; i++) {
      await heartTrigger.click();
    }
    await page.waitForTimeout(950);
    for (let i = 0; i < 7; i++) {
      await heartTrigger.click();
    }
    await expect(page).toHaveURL(/\/staff\/state\/mh\?gate=1/, { timeout: 10000 });
    expect(postedHeartCodes).toContain('heart:147');
    await expect(page.getByText(/Maharashtra Gate Verified/i)).toBeVisible({ timeout: 10000 });

    const unlockedStyles = await page.evaluate(() => ({
      htmlOverflow: document.documentElement.style.overflow,
      bodyOverflow: document.body.style.overflow,
    }));
    expect(unlockedStyles.htmlOverflow).toBe('');
    expect(unlockedStyles.bodyOverflow).toBe('');
    await page.screenshot({ path: path.join(ARTIFACT_DIR, 'mobile_360x640_state_mh_unlocked.png') });

    // Confirm Administration cadence 1 -> 3 -> 2 still routes to /leadership/login?gate=1
    await page.goto('http://localhost:3000/app', { waitUntil: 'domcontentloaded' });
    await expect(heartBadge).toHaveText('0·-·-', { timeout: 10000 });
    await heartTrigger.click();
    await page.waitForTimeout(950);
    for (let i = 0; i < 3; i++) {
      await heartTrigger.click();
    }
    await page.waitForTimeout(950);
    for (let i = 0; i < 2; i++) {
      await heartTrigger.click();
    }
    await expect(page).toHaveURL(/\/leadership\/login\?gate=1/, { timeout: 10000 });
    expect(postedHeartCodes).toContain('heart:132');

    // Items 1, 3, 4 on 360x640 mobile form + clean back navigation
    await page.addInitScript(() => {
      window.localStorage.setItem(
        'field_user_profile',
        JSON.stringify({
          id: 'mobile-e2e-worker',
          name: 'Mobile Worker',
          email: 'worker@example.org',
          assignedState: 'Maharashtra',
        })
      );
    });
    await page.goto('http://localhost:3000/app', { waitUntil: 'domcontentloaded' });
    await page.goto('http://localhost:3000/assessment/new', { waitUntil: 'domcontentloaded' });

    // Blank /assessment/new must pop back to /app in 1 hardware Back (zero duplicate history trap)
    await page.waitForTimeout(300);
    await page.goBack();
    await expect(page).toHaveURL(/\/app/, { timeout: 10000 });

    // Navigate forward to /assessment/new and capture scroll-safe signature + deferred bank Section 3
    await page.goto('http://localhost:3000/assessment/new', { waitUntil: 'domcontentloaded' });
    const allCatsLabel = page.locator('label[for="cat-all"]');
    await expect(allCatsLabel).toBeVisible({ timeout: 10000 });
    await allCatsLabel.click();
    await page.getByRole('button', { name: /^Continue$/i }).click();

    const yesConsent = page.locator('input[name="agreeToParticipate"]').first();
    await expect(yesConsent).toBeVisible({ timeout: 10000 });
    await yesConsent.click({ force: true });
    const sigCanvas = page.locator('main canvas').first();
    await expect(sigCanvas).toBeVisible();
    expect(await sigCanvas.evaluate((el) => window.getComputedStyle(el).touchAction)).toBe('pan-y');
    await sigCanvas.scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(ARTIFACT_DIR, 'mobile_360x640_signature_scroll_safe.png') });

    const deferredBanner = page.getByTestId('bank-deferred-notice');
    await expect(deferredBanner).toBeVisible();
    await expect(deferredBanner).toContainText('Bank details will be collected after approval.');
    await expect(page.locator('#banking-passbookPhotoUrl')).toHaveCount(0);
    await expect(page.locator('#dropzone-wrap-banking-aadhaarCardPhotoUrl')).toBeVisible();
    await expect(page.locator('#dropzone-wrap-banking-childPhotoUrl')).toBeVisible();
    await deferredBanner.scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(ARTIFACT_DIR, 'mobile_360x640_section3_bank_deferred.png') });

    await context.close();
  });

  test('Signed-in Admin arrival via approval returnUrl auto-replaces without flashing Gate/OTP or burning OTP quota', async ({
    browser,
  }) => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();

    let requestCodeCalls = 0;
    let sessionMode: 'loading-then-leader' | 'unauthenticated' = 'loading-then-leader';

    await page.route('**/api/auth/leader/status**', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          status: 'success',
          data: { emailAuthEnabled: true, authMode: 'hybrid' },
        }),
      });
    });

    await page.route('**/api/auth/leader/gate**', async (route) => {
      await route.fulfill({
        status: 401,
        contentType: 'application/json',
        body: JSON.stringify({ status: 'error', code: 'AUTH_REQUIRED' }),
      });
    });

    await page.route('**/api/auth/leader/request-code**', async (route) => {
      requestCodeCalls += 1;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ status: 'success' }),
      });
    });

    await page.route('**/api/auth/session**', async (route) => {
      await page.waitForTimeout(180);
      if (sessionMode === 'unauthenticated') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ status: 'success', data: { isVerified: false, role: 'FIELD_USER' } }),
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          status: 'success',
          data: {
            isVerified: true,
            userId: 'lead-farid',
            name: 'Farid Sayyed',
            role: 'LEADERSHIP',
            allowedStates: ['*'],
            allowedDistricts: ['*'],
          },
        }),
      });
    });

    await page.route('**/api/admin/registrations**', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          status: 'success',
          data: {
            registrations: [
              {
                id: 'reg-e2e-99',
                firstName: 'Asha',
                lastName: 'Nair',
                workEmail: 'asha.nair@partner.org',
                requestedState: 'Maharashtra',
                organization: 'Partner Org',
                status: 'PENDING_APPROVAL',
                emailVerified: true,
                createdAt: 1700000000000,
                updatedAt: 1700000000000,
              },
            ],
          },
        }),
      });
    });

    await page.route('**/api/admin/state-team-invitations**', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ status: 'success', invitations: [] }),
      });
    });

    await page.route('**/api/submissions**', async (route) => {
      if (sessionMode === 'unauthenticated') {
        await route.fulfill({
          status: 401,
          contentType: 'application/json',
          body: JSON.stringify({ status: 'error', code: 'UNAUTHORIZED' }),
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ status: 'success', data: { records: [], total: 0 } }),
      });
    });

    // Establish prior history entry on /app so router.replace can be verified via Back button
    await page.goto('http://localhost:3000/app', { waitUntil: 'domcontentloaded' });
    await page.goto(
      'http://localhost:3000/leadership/login?returnUrl=%2Fsupervisor%2Fregistrations%3Fid%3Dreg-e2e-99',
      { waitUntil: 'domcontentloaded' }
    );

    // Must never render Administration Gate Required or ask for OTP while active session resolves & redirects
    await expect(page.getByText('Administration Gate Required')).toHaveCount(0);
    await expect(page).toHaveURL(/\/supervisor\/registrations\?id=reg-e2e-99/, { timeout: 10000 });
    await expect(page.getByText('asha.nair@partner.org')).toBeVisible({ timeout: 10000 });
    expect(requestCodeCalls).toBe(0);

    // Hardware Back must go to /app rather than looping back to /leadership/login
    await page.goBack();
    await expect(page).toHaveURL(/\/app/, { timeout: 10000 });

    // Unauthenticated arrival on /supervisor/registrations?id=reg-e2e-99 shows loading state first (no flash)
    sessionMode = 'unauthenticated';
    await page.goto('http://localhost:3000/supervisor/registrations?id=reg-e2e-99', {
      waitUntil: 'domcontentloaded',
    });
    await expect(page.getByRole('heading', { name: /Loading Administrator Review/i })).toBeVisible();
    await expect(page.getByRole('button', { name: /Open Staff Access/i })).toBeVisible({ timeout: 10000 });

    // Open Staff Access defaults to Administration tab and preserves tab-switching + returnUrl
    await page.getByRole('button', { name: /Open Staff Access/i }).click();
    await expect(page.getByRole('tab', { name: /Administration/i })).toHaveAttribute('aria-selected', 'true');
    await page.getByRole('tab', { name: /State Team/i }).click();
    await expect(page.getByRole('tab', { name: /State Team/i })).toHaveAttribute('aria-selected', 'true');
    await page.getByRole('button', { name: /Close dialog/i }).click();

    await expect(page.getByRole('link', { name: /Sign in with email OTP/i })).toHaveAttribute(
      'href',
      '/leadership/login?returnUrl=%2Fsupervisor%2Fregistrations%3Fid%3Dreg-e2e-99'
    );
    expect(requestCodeCalls).toBe(0);

    await context.close();
  });
});
