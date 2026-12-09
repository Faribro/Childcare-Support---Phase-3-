import { test, expect, type Page } from '@playwright/test';
import { deriveSubmissionStages } from '../src/lib/shared/submissionStages';

const SAMPLE_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

function buildApprovedIncompleteChild(overrides: Record<string, any> = {}) {
  const id = overrides.id || 'a86edea8-022c-499b-a1a8-426cd1d45398';
  return {
    id,
    uniqueId: 'MH-JAL-071502-01',
    remoteSubmissionId: id,
    clientSubmissionId: id,
    childName: 'Asha Rathod',
    caregiverName: 'Sunita Rathod',
    dob: '2016-05-14',
    age: 9,
    gender: 'Female',
    educationStatus: 'Currently enrolled in school',
    state: 'Maharashtra',
    district: 'Jalna',
    authorId: 'worker-farid',
    submittedByWorkerId: 'worker-farid',
    formSubmittedBy: 'Farid Sayyed',
    interviewerName: 'Farid Sayyed',
    isApproved: true,
    approvedAllianceIndia: 'Approved',
    approvalStatus: 'Approved',
    version: 3,
    createdAt: '2026-12-01T10:00:00.000Z',
    updatedAt: '2026-12-06T09:00:00.000Z',
    // Intentionally missing childPhotoUrl & aadhaarCardPhotoUrl just like live records MH-JAL / MH-DHU
    childPhotoUrl: '',
    aadhaarCardPhotoUrl: '',
    feeReceiptPhotoUrl: 'gcs://csc-private/fee.jpg',
    marksheetPhotoUrl: 'gcs://csc-private/marksheet.jpg',
    signatureDataUrl: `data:image/png;base64,${SAMPLE_PNG_BASE64}`,
    ...overrides,
  };
}

async function stubWorkerSession(page: Page) {
  const profile = {
    id: 'worker-farid',
    name: 'Farid Sayyed',
    firstName: 'Farid',
    lastName: 'Sayyed',
    email: 'farid.sayyed@allianceindia.org',
    assignedState: 'Maharashtra',
    assignedDistrict: 'Jalna',
    role: 'FIELD_USER',
  };

  await page.route('**/api/auth/session', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        status: 'success',
        data: {
          userId: profile.id,
          name: profile.name,
          role: 'FIELD_USER',
          allowedStates: ['Maharashtra'],
          allowedDistricts: ['Jalna', 'Dhule'],
          isVerified: true,
          canEdit: true,
        },
      }),
    });
  });

  await page.addInitScript((p) => {
    try {
      window.localStorage.setItem('field_user_profile', JSON.stringify(p));
    } catch {}
  }, profile);
}

test.describe('v53 Canary — 4-Bug Mobile (360x640) Regression Suite', () => {
  test.use({ viewport: { width: 360, height: 640 }, hasTouch: true, isMobile: true });

  test('Bug 1 (360x640): Returning Field Worker OTP sign-in lands on Forms Home (/app) instead of /assessment/new', async ({
    page,
  }) => {
    let signedIn = false;

    await page.route('**/api/auth/session', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          status: 'success',
          data: signedIn
            ? {
                userId: 'worker-farid',
                name: 'Farid Sayyed',
                role: 'FIELD_USER',
                allowedStates: ['Maharashtra'],
                allowedDistricts: ['Jalna'],
                isVerified: true,
                canEdit: true,
              }
            : null,
        }),
      });
    });

    await page.route('**/api/submissions/summary', async (route) => {
      await route.fulfill({
        status: signedIn ? 200 : 401,
        contentType: 'application/json',
        body: JSON.stringify(
          signedIn
            ? { status: 'success', data: { serverConfirmed: 2, intakeIncomplete: 2, bankPending: 2 } }
            : { status: 'error', code: 'UNAUTHORIZED' }
        ),
      });
    });

    await page.route(/\/api\/submissions(?:\?.*)?$/, async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ status: 'success', data: { records: [], total: 0 } }),
      });
    });

    await page.route('**/api/auth/field-user/email-otp/request', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ status: 'success', message: 'Verification code sent.' }),
      });
    });

    await page.route('**/api/auth/field-user/email-otp/verify', async (route) => {
      signedIn = true;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          status: 'success',
          message: 'Verified.',
          sessionToken: 'field-sess-1',
          profile: {
            id: 'worker-farid',
            name: 'Farid Sayyed',
            firstName: 'Farid',
            lastName: 'Sayyed',
            email: 'farid.sayyed@allianceindia.org',
            assignedState: 'Maharashtra',
            assignedDistrict: 'Jalna',
          },
        }),
      });
    });

    await page.goto('/app?onboarding=open&mode=signin', { waitUntil: 'domcontentloaded' });
    await page.locator('#signin-email').fill('farid.sayyed@allianceindia.org');
    await page.getByRole('button', { name: /Send Sign-in Code/i }).click();
    await page.locator('#signin-otp').fill('123456');
    await page.getByRole('button', { name: /Verify & Restore Account/i }).click();

    await expect(page.getByRole('button', { name: /Start New Survey/i })).toBeVisible({ timeout: 10000 });
    expect(page.url()).toContain('/app');
    expect(page.url()).not.toContain('/assessment/new');
    await expect(page.getByText(/What support is this assessment for\?/i)).toHaveCount(0);
  });

  test('Bug 2 & Bug 3 (360x640): Approved records with missing intake docs show BANK DETAILS: 2 -> 1, and saving bank shows overlay without mute toggle', async ({
    page,
  }) => {
    await stubWorkerSession(page);

    // Pre-seed legacy muted flag to prove confirmation UI no longer exposes or honours mute toggle
    await page.addInitScript(() => {
      try {
        window.localStorage.setItem('cosmic_sound_muted', 'true');
      } catch {}
    });

    let records = [
      buildApprovedIncompleteChild({
        id: 'a86edea8-022c-499b-a1a8-426cd1d45398',
        uniqueId: 'MH-JAL-071502-01',
        childName: 'Asha Rathod',
        district: 'Jalna',
      }),
      buildApprovedIncompleteChild({
        id: '8bf60ad8-5342-4889-b2a1-112233445566',
        uniqueId: 'MH-DHU-081650-01',
        childName: 'Kiran Pawar',
        district: 'Dhule',
        aadhaarCardPhotoUrl: 'gcs://csc-private/aadhaar.jpg',
        childPhotoUrl: '',
      }),
      // Pending record (must NOT appear in Bank Details)
      buildApprovedIncompleteChild({
        id: 'pending-rec-3',
        uniqueId: 'MH-PUN-091200-01',
        childName: 'Pending Child',
        isApproved: false,
        approvedAllianceIndia: 'Pending',
        approvalStatus: 'Pending',
      }),
    ];

    await page.route('**/api/submissions/summary', async (route) => {
      let bankPending = 0;
      let intakeIncomplete = 0;
      for (const r of records) {
        const s = deriveSubmissionStages(r);
        if (s.bankWorkflow === 'pending') bankPending++;
        if (s.intakeCompleteness === 'incomplete') intakeIncomplete++;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          status: 'success',
          data: {
            serverConfirmed: records.length,
            intakeIncomplete,
            bankPending,
            scope: { allowedStates: ['Maharashtra'] },
          },
        }),
      });
    });

    await page.route(/\/api\/submissions(?:\?.*)?$/, async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          status: 'success',
          data: { records, total: records.length },
          pagination: { limit: 250, offset: 0, totalCount: records.length },
        }),
      });
    });

    await page.route('**/api/submissions/a86edea8-022c-499b-a1a8-426cd1d45398', async (route) => {
      const method = route.request().method();
      const target = records[0];
      if (method === 'GET') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            status: 'success',
            version: target.version,
            data: target,
            capabilities: { canEdit: false, canEnterBankDetails: true },
          }),
        });
        return;
      }
      if (method === 'PATCH') {
        const patch = route.request().postDataJSON();
        records = [
          {
            ...target,
            ...patch,
            passbookPhotoUrl: 'gcs://csc-private/a86edea8/passbook.png',
            hasPassbook: true,
            version: target.version + 1,
          },
          records[1],
          records[2],
        ];
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            status: 'success',
            version: records[0].version,
            data: records[0],
          }),
        });
        return;
      }
      await route.fallback();
    });

    await page.route('**/api/submissions/a86edea8-022c-499b-a1a8-426cd1d45398/asset', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          status: 'success',
          acknowledged: true,
          gcsUri: 'gcs://csc-private/a86edea8/passbook.png',
        }),
      });
    });

    // 1. Forms Home (/app) displays BANK DETAILS count of 2 even when both approved children lack intake photos
    await page.goto('/app', { waitUntil: 'domcontentloaded' });
    await expect(
      page.getByTestId('bank-details-planet-mobile').getByText(/2 Approved - Bank pending/i)
    ).toBeVisible({ timeout: 10000 });

    // 2. Sync Centre (?tab=bank) displays both approved children and count 2
    await page.goto('/assessment/sync?tab=bank', { waitUntil: 'domcontentloaded' });
    await expect(page.getByTestId('sync-bank-btn-a86edea8-022c-499b-a1a8-426cd1d45398')).toBeVisible({
      timeout: 10000,
    });
    await expect(page.getByTestId('sync-bank-btn-8bf60ad8-5342-4889-b2a1-112233445566')).toBeVisible();

    // 3. Submit Bank Details + Passbook for Asha Rathod -> overlay appears without Mute button -> bank count drops to 1
    await page.getByTestId('sync-bank-btn-a86edea8-022c-499b-a1a8-426cd1d45398').click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await dialog.locator('#bank-acc-num').fill('004411223344');
    await dialog.locator('#bank-holder-name').fill('Sunita Rathod');
    await dialog.locator('#bank-name').fill('State Bank of India');
    await dialog.locator('#bank-branch').fill('Jalna Branch');
    await dialog.locator('#bank-ifsc').fill('SBIN0004321');
    await dialog.locator('input[type="file"]').setInputFiles({
      name: 'passbook.png',
      mimeType: 'image/png',
      buffer: Buffer.from(SAMPLE_PNG_BASE64, 'base64'),
    });
    await dialog.getByRole('button', { name: /Save Bank Details & Passbook/i }).click();

    await expect(page.getByText(/Bank details and passbook saved on central server/i)).toBeVisible({ timeout: 10000 });
    await expect(page.getByRole('button', { name: /mute/i })).toHaveCount(0);
    await page.getByRole('button', { name: /Close confirmation/i }).click();

    // Asha is removed from Bank Pending, Kiran remains (count = 1)
    await expect(page.getByTestId('sync-bank-btn-a86edea8-022c-499b-a1a8-426cd1d45398')).toHaveCount(0, {
      timeout: 10000,
    });
    await expect(page.getByTestId('sync-bank-btn-8bf60ad8-5342-4889-b2a1-112233445566')).toBeVisible();

    // Navigating back to /app reflects live decremented count = 1
    await page.goto('/app', { waitUntil: 'domcontentloaded' });
    await expect(
      page.getByTestId('bank-details-planet-mobile').getByText(/1 Approved - Bank pending/i)
    ).toBeVisible({ timeout: 10000 });
  });

  test('Bug 4 (360x640): Logged-in State Team arrives at ?worklist=bank_pending with 0 OTP calls, and logged-out arrival preserves ?worklist=bank_pending across login', async ({
    browser,
    page,
  }) => {
    let stateOtpRequests = 0;

    const mhApprovedRow = buildApprovedIncompleteChild({
      id: 'a86edea8-022c-499b-a1a8-426cd1d45398',
      uniqueId: 'MH-JAL-071502-01',
      childName: 'Asha Rathod',
      state: 'Maharashtra',
    });

    await page.route('**/api/auth/state-team/login-otp/request', async (route) => {
      stateOtpRequests++;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ status: 'success' }),
      });
    });

    await page.route('**/api/auth/session', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          status: 'success',
          data: {
            userId: 'state-mh-1',
            name: 'Vihaan MH',
            role: 'STATE_REVIEWER',
            allowedStates: ['Maharashtra'],
            allowedDistricts: ['*'],
            isVerified: true,
            canEdit: true,
          },
        }),
      });
    });

    await page.route(/\/api\/submissions(?:\?.*)?$/, async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          status: 'success',
          data: {
            records: [mhApprovedRow],
            total: 1,
          },
          pagination: { limit: 100, offset: 0, totalCount: 1 },
        }),
      });
    });

    // Case A: Already signed-in State Reviewer clicks email CTA -> opens Bank Pending queue with ZERO OTP emails
    await page.goto('/supervisor/assessments?worklist=bank_pending', { waitUntil: 'domcontentloaded' });
    await expect(page.getByText(/Worklist: Approved/i)).toBeVisible({ timeout: 10000 });
    await expect(page.getByRole('heading', { name: 'Asha Rathod' })).toBeVisible({ timeout: 10000 });
    expect(stateOtpRequests).toBe(0);

    // Case B: Logged-out arrival on ?worklist=bank_pending in fresh context -> unlocks in modal -> stays on ?worklist=bank_pending
    const guestCtx = await browser.newContext({
      viewport: { width: 360, height: 640 },
      hasTouch: true,
      isMobile: true,
    });
    const guestPage = await guestCtx.newPage();
    let guestSignedIn = false;

    await guestPage.route('**/api/auth/session', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          status: 'success',
          data: guestSignedIn
            ? {
                userId: 'state-mh-1',
                name: 'Vihaan MH',
                role: 'STATE_REVIEWER',
                allowedStates: ['Maharashtra'],
                allowedDistricts: ['*'],
                isVerified: true,
                canEdit: true,
              }
            : {
                userId: null,
                role: 'PUBLIC',
                isVerified: false,
                allowedStates: [],
                allowedDistricts: [],
              },
        }),
      });
    });

    await guestPage.route(/\/api\/submissions(?:\?.*)?$/, async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          status: 'success',
          data: {
            records: guestSignedIn ? [mhApprovedRow] : [],
            total: guestSignedIn ? 1 : 0,
          },
          pagination: { limit: 100, offset: 0, totalCount: guestSignedIn ? 1 : 0 },
        }),
      });
    });

    await guestPage.route('**/api/auth/login', async (route) => {
      guestSignedIn = true;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          status: 'success',
          data: {
            user: {
              userId: 'state-mh-1',
              name: 'Vihaan MH',
              role: 'STATE_REVIEWER',
              allowedStates: ['Maharashtra'],
              allowedDistricts: ['*'],
            },
          },
        }),
      });
    });

    try {
      await guestPage.goto('/supervisor/assessments?worklist=bank_pending', { waitUntil: 'domcontentloaded' });
      await guestPage.getByRole('button', { name: /Sign In to Access/i }).click();
      await guestPage.getByRole('button', { name: /Password \(CSC-\.\.\.\)/i }).click();
      await guestPage.getByPlaceholder('coordinator@allianceindia.org').fill('vihaan.mh@allianceindia.org');
      await guestPage.getByPlaceholder('CSC-XXXX-XXXX').fill('CSC-MH-PASS-01');
      await guestPage.getByRole('button', { name: /Sign In with Password/i }).click();

      await expect(guestPage.getByText(/Worklist: Approved/i)).toBeVisible({ timeout: 10000 });
      await expect(guestPage.getByRole('heading', { name: 'Asha Rathod' })).toBeVisible({ timeout: 10000 });
      expect(guestPage.url()).toContain('/supervisor/assessments?worklist=bank_pending');
    } finally {
      await guestCtx.close();
    }
  });
});
