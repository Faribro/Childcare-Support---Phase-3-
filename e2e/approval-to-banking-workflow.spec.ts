import fs from 'fs';
import path from 'path';
import { test, expect, type Page } from '@playwright/test';
import { buildChildApprovalBankingFollowupEmail } from '../src/lib/server/welcomeEmailTemplates';

const ARTIFACT_DIR =
  process.env.PLAYWRIGHT_ARTIFACT_DIR ||
  path.join(process.cwd(), 'test-results', 'approval-to-banking-media');

const SAMPLE_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

function ensureArtifactDir(): void {
  fs.mkdirSync(ARTIFACT_DIR, { recursive: true });
}

function buildApprovedPendingBankRow(overrides: Record<string, any> = {}) {
  return {
    id: 'SUB-MH-2026-0042',
    uniqueId: 'SUB-MH-2026-0042',
    remoteSubmissionId: 'SUB-MH-2026-0042',
    clientSubmissionId: 'SUB-MH-2026-0042',
    childName: 'Aarav Shinde',
    caregiverName: 'Sunita Shinde',
    dob: '2016-05-14',
    age: 9,
    gender: 'Male',
    educationStatus: 'Currently going to school',
    state: 'Maharashtra',
    district: 'Pune',
    schoolType: 'Government School',
    orphanStatus: 'Single parent (Maternal orphan)',
    authorId: 'worker-ramesh',
    submittedByWorkerId: 'worker-ramesh',
    formSubmittedBy: 'Ramesh Shinde',
    interviewerName: 'Ramesh Shinde',
    isApproved: true,
    approvedAllianceIndia: 'Approved',
    approvalStatus: 'Approved',
    version: 2,
    createdAt: '2026-11-30T10:00:00.000Z',
    updatedAt: '2026-12-01T08:00:00.000Z',
    childPhotoUrl: 'https://example.org/child-photo.jpg',
    aadhaarCardPhotoUrl: 'https://example.org/aadhaar.jpg',
    feeReceiptPhotoUrl: 'https://example.org/fee.jpg',
    marksheetPhotoUrl: 'https://example.org/marksheet.jpg',
    signatureDataUrl: `data:image/png;base64,${SAMPLE_PNG_BASE64}`,
    totalRequiredSupport: 14500,
    ...overrides,
  };
}

async function stubSession(
  page: Page,
  user: {
    userId: string;
    name: string;
    role: 'FIELD_USER' | 'STATE_REVIEWER' | 'LEADERSHIP' | 'ADMIN';
    allowedStates: string[];
    allowedDistricts: string[];
    canEdit?: boolean;
  }
) {
  await page.route('**/api/auth/session', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        status: 'success',
        data: {
          ...user,
          isVerified: true,
          canEdit: user.canEdit ?? true,
        },
      }),
    });
  });

  await page.addInitScript((u) => {
    try {
      window.localStorage.setItem(
        'field_user_profile',
        JSON.stringify({
          id: u.userId,
          name: u.name,
          assignedState: u.allowedStates[0] || 'Maharashtra',
          assignedDistrict: u.allowedDistricts[0] || 'Pune',
          role: u.role,
        })
      );
    } catch {
      // Ignore storage failures
    }
  }, user);
}

test.describe('Approval-to-Banking Workflow Visual & E2E Media Verification', () => {
  test.setTimeout(90000);

  test.beforeAll(() => {
    ensureArtifactDir();
  });

  test('1. Live 0 -> 1 Banking Planet update without refresh, 3 blinks at 2s intervals, and settle to active (Desktop + Video)', async ({
    browser,
  }) => {
    const videoTmpDir = path.join(ARTIFACT_DIR, '_video_tmp');
    fs.mkdirSync(videoTmpDir, { recursive: true });

    const context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      recordVideo: {
        dir: videoTmpDir,
        size: { width: 1280, height: 800 },
      },
    });
    const page = await context.newPage();

    let liveBankPending = 0;
    await stubSession(page, {
      userId: 'worker-ramesh',
      name: 'Ramesh Shinde',
      role: 'FIELD_USER',
      allowedStates: ['Maharashtra'],
      allowedDistricts: ['Pune'],
    });

    await page.route('**/api/submissions/summary', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          status: 'success',
          data: {
            serverConfirmed: 1,
            intakeIncomplete: 0,
            bankPending: liveBankPending,
            scope: { allowedStates: ['Maharashtra'] },
          },
        }),
      });
    });

    await page.goto('http://localhost:3000/app', { waitUntil: 'domcontentloaded' });

    const planet = page.getByTestId('bank-details-planet');
    await expect(planet).toBeVisible({ timeout: 15000 });
    await expect(planet).toHaveAttribute('data-bank-pending-count', '0');
    await expect(planet).toHaveAttribute('data-bank-planet-state', 'idle');

    await page.screenshot({ path: path.join(ARTIFACT_DIR, 'desktop_planet_0_idle.png') });

    // Simulate remote approval changing server bankPending from 0 -> 1 (NO page reload)
    liveBankPending = 1;

    // Wait for automatic live background poll (<= 4s interval) to pick up count=1
    await expect(planet).toHaveAttribute('data-bank-pending-count', '1', { timeout: 10000 });
    await expect(planet).toHaveAttribute('data-bank-planet-state', 'blinking');
    await expect(planet).toHaveAttribute('data-bank-blink-cycle', '1');
    await page.waitForTimeout(450); // Capture near peak of blink 1
    await page.screenshot({ path: path.join(ARTIFACT_DIR, 'desktop_planet_1_blink_cycle1.png') });

    // Wait for blink cycle 2 (~2s mark)
    await expect(planet).toHaveAttribute('data-bank-blink-cycle', '2', { timeout: 4000 });
    await page.waitForTimeout(450); // Capture near peak of blink 2
    await page.screenshot({ path: path.join(ARTIFACT_DIR, 'desktop_planet_1_blink_cycle2.png') });

    // Wait for blink cycle 3 (~4s mark)
    await expect(planet).toHaveAttribute('data-bank-blink-cycle', '3', { timeout: 4000 });
    await page.waitForTimeout(450); // Capture near peak of blink 3
    await page.screenshot({ path: path.join(ARTIFACT_DIR, 'desktop_planet_1_blink_cycle3.png') });

    // Wait for settlement into existing active state after 3 blinks (6s mark)
    await expect(planet).toHaveAttribute('data-bank-planet-state', 'active', { timeout: 4000 });
    await expect(planet).toHaveAttribute('data-bank-blink-cycle', '0');
    await page.waitForTimeout(600);
    await page.screenshot({ path: path.join(ARTIFACT_DIR, 'desktop_planet_1_settled_active.png') });

    const videoObj = page.video();
    await context.close();
    if (videoObj) {
      const recordedPath = await videoObj.path();
      if (recordedPath && fs.existsSync(recordedPath)) {
        fs.copyFileSync(
          recordedPath,
          path.join(ARTIFACT_DIR, 'approval_planet_3blink_desktop.webm')
        );
      }
    }
    fs.rmSync(videoTmpDir, { recursive: true, force: true });
  });

  test('2. FIELD_USER post-approval bank entry & GCS passbook upload control (sync + locked edit fallback)', async ({
    browser,
  }) => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
    const page = await context.newPage();

    const approvedRow = buildApprovedPendingBankRow();
    let patchPayloadReceived: any = null;
    let assetPutPayloadReceived: any = null;

    await stubSession(page, {
      userId: 'worker-ramesh',
      name: 'Ramesh Shinde',
      role: 'FIELD_USER',
      allowedStates: ['Maharashtra'],
      allowedDistricts: ['Pune'],
    });

    await page.route('**/api/submissions/summary', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          status: 'success',
          data: {
            serverConfirmed: 1,
            intakeIncomplete: 0,
            bankPending: 1,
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
          data: {
            records: [approvedRow],
            total: 1,
          },
          pagination: { limit: 100, offset: 0, totalCount: 1 },
        }),
      });
    });

    await page.route('**/api/submissions/SUB-MH-2026-0042', async (route) => {
      const method = route.request().method();
      if (method === 'GET') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            status: 'success',
            version: 2,
            data: approvedRow,
            capabilities: {
              canEdit: false,
              canEditAssessment: false,
              canUploadOutstandingDocuments: true,
              canReplaceDocuments: false,
              canChangeApproval: false,
              canDelete: false,
              canEnterBankDetails: true,
              reason:
                'This assessment has been approved by Leadership and is locked against field-worker edits. Post-approval bank details and passbook documents may still be submitted.',
            },
          }),
        });
        return;
      }
      if (method === 'PATCH') {
        patchPayloadReceived = route.request().postDataJSON();
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            status: 'success',
            version: 3,
            data: { ...approvedRow, ...patchPayloadReceived, version: 3 },
          }),
        });
        return;
      }
      await route.fallback();
    });

    await page.route('**/api/submissions/SUB-MH-2026-0042/asset', async (route) => {
      assetPutPayloadReceived = route.request().postDataJSON();
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          status: 'success',
          acknowledged: true,
          gcsUri: 'gs://csc-private-bucket/SUB-MH-2026-0042/passbookPhoto.png',
          newRevision: 4,
          version: 4,
        }),
      });
    });

    // A) /assessment/sync?tab=bank
    await page.goto('http://localhost:3000/assessment/sync?tab=bank', {
      waitUntil: 'domcontentloaded',
    });

    await expect(
      page.getByText('Post-Approval Bank Details & Passbook Follow-Up')
    ).toBeVisible();
    const enterBankBtn = page.getByTestId('sync-bank-btn-SUB-MH-2026-0042');
    await expect(enterBankBtn).toBeVisible();
    await enterBankBtn.click();

    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    // Ensure old plain-text passbook URL input is completely removed
    await expect(dialog.locator('#bank-passbook')).toHaveCount(0);

    await dialog.locator('#bank-acc-num').fill('000123456789');
    await dialog.locator('#bank-holder-name').fill('Sunita Shinde');
    await dialog.locator('#bank-name').fill('State Bank of India');
    await dialog.locator('#bank-branch').fill('Pune Main Branch');
    await dialog.locator('#bank-ifsc').fill('SBIN0001234');
    await dialog.locator('#bank-mobile').fill('9876543210');

    const fileInput = dialog.locator('input[type="file"]');
    await fileInput.setInputFiles({
      name: 'passbook-front.png',
      mimeType: 'image/png',
      buffer: Buffer.from(SAMPLE_PNG_BASE64, 'base64'),
    });

    await expect(dialog.getByText('Document Attached')).toBeVisible({ timeout: 5000 });
    await page.screenshot({ path: path.join(ARTIFACT_DIR, 'field_worker_bank_modal_gcs.png') });

    await dialog.getByRole('button', { name: /Save Bank Details & Passbook/i }).click();
    await expect(
      page.getByText(/Bank details and passbook document saved and confirmed on server!/i)
    ).toBeVisible({ timeout: 5000 });

    expect(patchPayloadReceived).toBeTruthy();
    expect(patchPayloadReceived.accountNumber).toBe('000123456789');
    expect(patchPayloadReceived.ifscCode).toBe('SBIN0001234');
    expect(patchPayloadReceived.bankLinkedMobileNumber).toBe('9876543210');
    expect(patchPayloadReceived.passbookProof).toBeUndefined();

    expect(assetPutPayloadReceived).toBeTruthy();
    expect(assetPutPayloadReceived.docType).toBe('passbookPhoto');
    expect(String(assetPutPayloadReceived.fileData)).toMatch(/^data:image\//);

    // B) Locked edit route still exposes bank CTA cleanly while keeping intake fields locked
    await page.goto('http://localhost:3000/assessment/record/SUB-MH-2026-0042/edit', {
      waitUntil: 'domcontentloaded',
    });
    await expect(page.getByText('Edit Access Restricted')).toBeVisible({ timeout: 10000 });
    await expect(
      page.getByRole('button', { name: /Enter \/ Update Bank Details & Passbook/i })
    ).toBeVisible();
    await page.screenshot({
      path: path.join(ARTIFACT_DIR, 'field_worker_edit_lock_bank_cta.png'),
    });

    await context.close();
  });

  test('3. STATE_REVIEWER worklist=bank_pending queue & linelist bank modal trigger', async ({
    browser,
  }) => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
    const page = await context.newPage();

    const approvedRow = buildApprovedPendingBankRow();

    await stubSession(page, {
      userId: 'rev-mh-01',
      name: 'Anjali Deshmukh (MH State Team)',
      role: 'STATE_REVIEWER',
      allowedStates: ['Maharashtra'],
      allowedDistricts: ['*'],
      canEdit: true,
    });

    await page.route('**/api/submissions/summary', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          status: 'success',
          data: {
            serverConfirmed: 1,
            intakeIncomplete: 0,
            bankPending: 1,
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
          data: { records: [approvedRow], total: 1 },
          pagination: { limit: 100, offset: 0, totalCount: 1 },
        }),
      });
    });

    await page.route('**/api/submissions/SUB-MH-2026-0042', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          status: 'success',
          version: 2,
          data: approvedRow,
          capabilities: {
            canEdit: true,
            canChangeApproval: false,
            canEnterBankDetails: true,
          },
        }),
      });
    });

    await page.goto('http://localhost:3000/supervisor/assessments?worklist=bank_pending', {
      waitUntil: 'domcontentloaded',
    });

    const enterBankBtn = page.getByTestId('linelist-bank-btn-SUB-MH-2026-0042');
    await expect(enterBankBtn).toBeVisible({ timeout: 10000 });
    await page.screenshot({ path: path.join(ARTIFACT_DIR, 'state_team_bank_worklist.png') });

    await enterBankBtn.click();
    const stateDialog = page.getByRole('dialog');
    await expect(stateDialog).toBeVisible();
    await expect(
      stateDialog.getByRole('button', { name: /Click to capture or upload/i })
    ).toBeVisible();
    await page.screenshot({ path: path.join(ARTIFACT_DIR, 'state_team_bank_modal.png') });

    await context.close();
  });

  test('4. Render Outlook-friendly approval email previews for State Team & Field Worker', async ({
    browser,
  }) => {
    const context = await browser.newContext({ viewport: { width: 720, height: 1080 } });
    const page = await context.newPage();

    const stateEmail = buildChildApprovalBankingFollowupEmail({
      recipientRole: 'STATE_TEAM',
      recipientName: 'Anjali Deshmukh',
      recipientEmail: 'mh.state@allianceindia.org',
      childReference: 'MH-PUN-2026-0042',
      stateName: 'Maharashtra',
      districtName: 'Pune',
      approvedByLabel: 'Dr. Programme Director',
      collectedByLabel: 'Ramesh Shinde',
      bankDetailsAlreadyPresent: false,
    });

    await page.setContent(stateEmail.html, { waitUntil: 'load' });
    await page.screenshot({
      path: path.join(ARTIFACT_DIR, 'approval_email_state_team.png'),
      fullPage: true,
    });

    const fieldEmail = buildChildApprovalBankingFollowupEmail({
      recipientRole: 'FIELD_USER',
      recipientName: 'Ramesh Shinde',
      recipientEmail: 'ramesh.collector@allianceindia.org',
      childReference: 'MH-PUN-2026-0042',
      stateName: 'Maharashtra',
      districtName: 'Pune',
      approvedByLabel: 'Dr. Programme Director',
      collectedByLabel: 'Ramesh Shinde',
      bankDetailsAlreadyPresent: false,
    });

    await page.setContent(fieldEmail.html, { waitUntil: 'load' });
    await page.screenshot({
      path: path.join(ARTIFACT_DIR, 'approval_email_field_worker.png'),
      fullPage: true,
    });

    await context.close();
  });
});
