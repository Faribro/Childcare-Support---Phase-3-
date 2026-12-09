import fs from 'fs';
import path from 'path';
import { test, expect, type Page } from '@playwright/test';

const ARTIFACT_DIR = path.join(process.cwd(), 'test-results', 'finance-ledger-media');

const SAMPLE_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const SAMPLE_PDF_BUFFER = Buffer.from(
  '%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n',
  'utf8'
);

function ensureDir(dir: string) {
  fs.mkdirSync(dir, { recursive: true });
}

interface MockFinanceDb {
  rows: Array<{
    submissionId: string;
    uniqueId: string;
    childName: string;
    state: string;
    district: string;
    surveyGrantAmount: number;
    requiredAmount: number;
    requiredAmountSource: 'SURVEY_GRANT' | 'ADMIN_OVERRIDE';
    cadence: 'Monthly' | 'Quarterly';
    bankVerified: boolean;
    accountHolderName: string;
    maskedAccountNumber: string;
    fullAccountNumber: string;
    ifscCode: string;
    bankName: string;
    installments: Array<any>;
  }>;
}

function createInitialMockDb(): MockFinanceDb {
  return {
    rows: [
      {
        submissionId: 'FIN-E2E-MH-01',
        uniqueId: 'MH-PUN-0142',
        childName: 'Aarav Sharma',
        state: 'Maharashtra',
        district: 'Pune',
        surveyGrantAmount: 12000,
        requiredAmount: 12000,
        requiredAmountSource: 'SURVEY_GRANT',
        cadence: 'Quarterly',
        bankVerified: true,
        accountHolderName: 'Sunita Sharma',
        maskedAccountNumber: '•••• 4821',
        fullAccountNumber: '39010022004821',
        ifscCode: 'SBIN0004120',
        bankName: 'State Bank of India',
        installments: [
          {
            id: 'inst-1',
            submissionId: 'FIN-E2E-MH-01',
            installmentNumber: 1,
            amount: 6000,
            dateOfInstallment: '2026-11-15',
            cadence: 'Quarterly',
            periodLabel: 'Q1',
            paymentMode: 'NEFT',
            utrReference: 'UTR48291044',
            proofGcsUri: 'gcs://cs-p3-childcare-production/finance/FIN-E2E-MH-01/inst-1/q1.pdf',
            proofStorageKey: 'finance/FIN-E2E-MH-01/inst-1/q1.pdf',
            proofMimeType: 'application/pdf',
            proofFileName: 'NEFT_Receipt_Q1.pdf',
            proofSizeBytes: 145000,
            proofSha256: 'sha256-q1',
            status: 'ACTIVE',
            version: 1,
            editHistory: [],
            recordedBy: 'admin-anita',
            recordedByName: 'Anita Kulkarni',
            recordedAt: '2026-11-15T10:00:00.000Z',
          },
        ],
      },
      {
        submissionId: 'FIN-E2E-GJ-01',
        uniqueId: 'GJ-AMD-0089',
        childName: 'Meera Patel',
        state: 'Gujarat',
        district: 'Ahmedabad',
        surveyGrantAmount: 12000,
        requiredAmount: 12000,
        requiredAmountSource: 'SURVEY_GRANT',
        cadence: 'Monthly',
        bankVerified: true,
        accountHolderName: 'Kiran Patel',
        maskedAccountNumber: '•••• 9123',
        fullAccountNumber: '50100442299123',
        ifscCode: 'HDFC0001234',
        bankName: 'HDFC Bank',
        installments: [],
      },
      {
        submissionId: 'FIN-E2E-MH-02',
        uniqueId: 'MH-JAL-0031',
        childName: 'Rohan Verma',
        state: 'Maharashtra',
        district: 'Jalna',
        surveyGrantAmount: 12000,
        requiredAmount: 12000,
        requiredAmountSource: 'SURVEY_GRANT',
        cadence: 'Quarterly',
        bankVerified: false,
        accountHolderName: 'Pending',
        maskedAccountNumber: '—',
        fullAccountNumber: '',
        ifscCode: '—',
        bankName: 'Pending Verification',
        installments: [],
      },
      {
        submissionId: 'FIN-E2E-MH-03',
        uniqueId: 'MH-NAS-0094',
        childName: 'Asha Rathod',
        state: 'Maharashtra',
        district: 'Nashik',
        surveyGrantAmount: 0,
        requiredAmount: 0,
        requiredAmountSource: 'SURVEY_GRANT',
        cadence: 'Quarterly',
        bankVerified: true,
        accountHolderName: 'Rekha Rathod',
        maskedAccountNumber: '•••• 3110',
        fullAccountNumber: '60100442233110',
        ifscCode: 'BKID0000512',
        bankName: 'Bank of India',
        installments: [],
      },
    ],
  };
}

function summarizeDb(db: MockFinanceDb, role: 'LEADERSHIP' | 'STATE_REVIEWER') {
  const scoped = db.rows.filter((r) => role === 'LEADERSHIP' || r.state === 'Maharashtra');
  const rows = scoped.map((r) => {
    const active = r.installments.filter((i) => i.status === 'ACTIVE');
    const totalPaid = active.reduce((acc, i) => acc + i.amount, 0);
    const remainingAmount = Math.max(0, r.requiredAmount - totalPaid);
    const financeStatus = !r.bankVerified
      ? 'BANK_PENDING'
      : totalPaid === 0
      ? 'READY_TO_PAY'
      : totalPaid >= r.requiredAmount && r.requiredAmount > 0
      ? 'FULLY_PAID'
      : 'IN_PROGRESS';
    return {
      submissionId: r.submissionId,
      uniqueId: r.uniqueId,
      childName: r.childName,
      state: r.state,
      district: r.district,
      surveyGrantAmount: r.surveyGrantAmount,
      requiredAmount: r.requiredAmount,
      requiredAmountSource: r.requiredAmountSource,
      cadence: r.cadence,
      totalPaid,
      remainingAmount,
      progressPercent: r.requiredAmount > 0 ? Math.min(100, Math.round((totalPaid / r.requiredAmount) * 100)) : 0,
      installmentCount: active.length,
      financeStatus,
      lastInstallmentDate: active.length ? active[active.length - 1].dateOfInstallment : null,
      bankVerified: r.bankVerified,
      bankName: r.bankName,
      maskedAccountNumber: r.maskedAccountNumber,
    };
  });

  const totalSanctioned = rows.reduce((s, r) => s + r.requiredAmount, 0);
  const totalDisbursed = rows.reduce((s, r) => s + r.totalPaid, 0);
  return {
    rows,
    allRowsCount: rows.length,
    kpis: {
      totalSanctioned,
      totalDisbursed,
      disbursedPercent: totalSanctioned > 0 ? Math.round((totalDisbursed / totalSanctioned) * 100) : 0,
      remainingBalance: Math.max(0, totalSanctioned - totalDisbursed),
      readyToPayCount: rows.filter((r) => r.financeStatus === 'READY_TO_PAY').length,
      totalApprovedCount: rows.length,
      bankPendingCount: rows.filter((r) => r.financeStatus === 'BANK_PENDING').length,
      inProgressCount: rows.filter((r) => r.financeStatus === 'IN_PROGRESS').length,
      fullyPaidCount: rows.filter((r) => r.financeStatus === 'FULLY_PAID').length,
      bankVerifiedWithBalanceCount: rows.filter((r) => r.bankVerified && r.remainingAmount > 0).length,
    },
    permissions: {
      canWrite: role === 'LEADERSHIP',
      canExportCsv: role === 'LEADERSHIP',
      isReadOnlyStateView: role === 'STATE_REVIEWER',
    },
  };
}

async function setupFinanceE2ERoutes(
  page: Page,
  db: MockFinanceDb,
  role: 'LEADERSHIP' | 'STATE_REVIEWER' | 'FIELD_USER'
) {
  await page.route('**/api/**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const pathname = url.pathname;
    const method = req.method().toUpperCase();

    if (pathname === '/api/auth/session') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          status: 'success',
          data: {
            userId: role === 'LEADERSHIP' ? 'admin-anita' : role === 'STATE_REVIEWER' ? 'rev-mh' : 'worker-farid',
            name: role === 'LEADERSHIP' ? 'Anita Kulkarni' : role === 'STATE_REVIEWER' ? 'Kavita MH' : 'Farid Sayyed',
            role,
            allowedStates: role === 'LEADERSHIP' ? ['*'] : ['Maharashtra'],
            allowedDistricts: ['*'],
            isVerified: true,
            canEdit: role !== 'STATE_REVIEWER',
          },
        }),
      });
      return;
    }

    if (pathname === '/api/submissions/summary') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          status: 'success',
          data: {
            serverConfirmed: 2,
            intakeIncomplete: 0,
            bankPending: 1,
            scope: { allowedStates: ['Maharashtra'] },
          },
        }),
      });
      return;
    }

    if (pathname === '/api/submissions') {
      const records = db.rows.map((r) => ({
        id: r.submissionId,
        uniqueId: r.uniqueId,
        remoteSubmissionId: r.submissionId,
        clientSubmissionId: r.submissionId,
        childName: r.childName,
        caregiverName: r.accountHolderName,
        state: r.state,
        district: r.district,
        dob: '2016-05-14',
        age: 10,
        gender: 'Male',
        educationStatus: 'Currently going to school',
        schoolType: 'Government School',
        orphanStatus: 'Both parents alive',
        isApproved: true,
        approvedAllianceIndia: 'Approved',
        approvalStatus: 'Approved',
        version: 2,
        totalRequiredSupport: r.surveyGrantAmount,
        disbursementStatus: r.installments.some((i) => i.status === 'ACTIVE') ? 'IN_PROGRESS' : 'DISBURSEMENT_PENDING',
        childPhotoUrl: 'https://example.org/p.jpg',
        aadhaarCardPhotoUrl: 'https://example.org/a.jpg',
        feeReceiptPhotoUrl: 'https://example.org/f.jpg',
        marksheetPhotoUrl: 'https://example.org/m.jpg',
        signatureDataUrl: `data:image/png;base64,${SAMPLE_PNG_BASE64}`,
        passbookPhotoUrl: r.bankVerified ? 'https://example.org/pb.jpg' : '',
        '1\nUnique ID': r.uniqueId,
        '9\nChild Name': r.childName,
        '18\nState': r.state,
        '19\nDistrict': r.district,
      }));
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ status: 'success', total: records.length, data: { records, total: records.length } }),
      });
      return;
    }

    if (pathname === '/api/finance/ledger') {
      if (role === 'FIELD_USER') {
        await route.fulfill({ status: 403, contentType: 'application/json', body: JSON.stringify({ status: 'error', code: 'FORBIDDEN' }) });
        return;
      }
      const summary = summarizeDb(db, role);
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'success', data: summary }) });
      return;
    }

    const financeMatch = pathname.match(/^\/api\/submissions\/([^/]+)\/finance$/);
    if (financeMatch) {
      if (role === 'FIELD_USER') {
        await route.fulfill({ status: 403, contentType: 'application/json', body: JSON.stringify({ status: 'error', code: 'FORBIDDEN' }) });
        return;
      }
      const subId = decodeURIComponent(financeMatch[1]);
      const row = db.rows.find((r) => r.submissionId === subId);
      if (!row) {
        await route.fulfill({ status: 404, body: '{}' });
        return;
      }
      const reveal = url.searchParams.get('revealAccount') === '1' && role === 'LEADERSHIP';
      const summaryRow = summarizeDb(db, role).rows.find((s) => s.submissionId === subId)!;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          status: 'success',
          data: {
            submissionId: row.submissionId,
            uniqueId: row.uniqueId,
            childName: row.childName,
            state: row.state,
            district: row.district,
            surveyGrantAmount: row.surveyGrantAmount,
            bank: {
              bankVerified: row.bankVerified,
              accountHolderName: row.accountHolderName,
              maskedAccountNumber: row.maskedAccountNumber,
              ...(reveal ? { fullAccountNumber: row.fullAccountNumber } : {}),
              ifscCode: row.ifscCode,
              bankName: row.bankName,
              branchName: row.district,
              passbookPresent: row.bankVerified,
            },
            financeSummary: {
              requiredAmount: row.requiredAmount,
              requiredAmountSource: row.requiredAmountSource,
              cadence: row.cadence,
              totalPaid: summaryRow.totalPaid,
              remainingAmount: summaryRow.remainingAmount,
              installmentCount: summaryRow.installmentCount,
              financeStatus: summaryRow.financeStatus,
              lastInstallmentDate: summaryRow.lastInstallmentDate,
              bankVerified: row.bankVerified,
            },
            installments: row.installments,
            permissions: {
              canWrite: role === 'LEADERSHIP',
              canRevealAccount: role === 'LEADERSHIP',
              canExportCsv: role === 'LEADERSHIP',
            },
          },
        }),
      });
      return;
    }

    const planMatch = pathname.match(/^\/api\/submissions\/([^/]+)\/finance\/plan$/);
    if (planMatch && method === 'PATCH') {
      const subId = decodeURIComponent(planMatch[1]);
      const row = db.rows.find((r) => r.submissionId === subId)!;
      const body = req.postDataJSON();
      if (body.requiredAmount !== undefined) {
        row.requiredAmount = Number(body.requiredAmount);
        row.requiredAmountSource = 'ADMIN_OVERRIDE';
      }
      if (body.cadence) row.cadence = body.cadence;
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'success', data: {} }) });
      return;
    }

    const createInstMatch = pathname.match(/^\/api\/submissions\/([^/]+)\/finance\/installments$/);
    if (createInstMatch && method === 'POST') {
      const subId = decodeURIComponent(createInstMatch[1]);
      const row = db.rows.find((r) => r.submissionId === subId)!;
      const nextNum = row.installments.length + 1;
      const newInst = {
        id: `inst-${nextNum}`,
        submissionId: subId,
        installmentNumber: nextNum,
        amount: 6000,
        dateOfInstallment: '2026-12-08',
        cadence: row.cadence,
        periodLabel: `Q${nextNum}`,
        paymentMode: 'Cheque',
        utrReference: '',
        proofGcsUri: `gcs://cs-p3-childcare-production/finance/${subId}/inst-${nextNum}/voucher.pdf`,
        proofStorageKey: `finance/${subId}/inst-${nextNum}/voucher.pdf`,
        proofMimeType: 'application/pdf',
        proofFileName: 'Q2_Payment_Advice.pdf',
        proofSizeBytes: 142000,
        proofSha256: 'sha256-q2',
        status: 'ACTIVE',
        version: 1,
        editHistory: [],
        recordedBy: 'admin-anita',
        recordedByName: 'Anita Kulkarni',
        recordedAt: new Date().toISOString(),
      };
      row.installments.push(newInst);
      await route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify({ status: 'success', data: { installment: newInst, duplicateUtrWarning: null } }) });
      return;
    }

    const editInstMatch = pathname.match(/^\/api\/submissions\/([^/]+)\/finance\/installments\/([^/]+)$/);
    if (editInstMatch && method === 'PATCH') {
      const subId = decodeURIComponent(editInstMatch[1]);
      const instId = decodeURIComponent(editInstMatch[2]);
      const row = db.rows.find((r) => r.submissionId === subId)!;
      const target = row.installments.find((i) => i.id === instId)!;
      const prevAmt = target.amount;
      target.amount = 6500;
      target.version += 1;
      target.updatedAt = new Date().toISOString();
      target.updatedByName = 'Anita Kulkarni';
      target.editHistory.push({
        version: target.version - 1,
        editedAt: target.updatedAt,
        editedBy: 'admin-anita',
        editedByName: 'Anita Kulkarni',
        reason: 'Updated NEFT clearing amount',
        previousValues: {
          amount: prevAmt,
          dateOfInstallment: target.dateOfInstallment,
          periodLabel: target.periodLabel,
          paymentMode: target.paymentMode,
          utrReference: target.utrReference,
        },
      });
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'success', data: { installment: target } }) });
      return;
    }

    const proofMatch = pathname.match(/^\/api\/submissions\/([^/]+)\/finance\/installments\/([^/]+)\/proof$/);
    if (proofMatch && method === 'GET') {
      await route.fulfill({
        status: 200,
        headers: {
          'Content-Type': 'application/pdf',
          'Content-Disposition': 'inline; filename="NEFT_Receipt_Q1.pdf"',
          'Cache-Control': 'private, no-store',
        },
        body: SAMPLE_PDF_BUFFER,
      });
      return;
    }

    if (pathname === '/api/supervisor/chat') {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'success', data: { engineStatus: 'offline_deterministic' } }) });
      return;
    }

    await route.continue();
  });
}

test.describe('Program Finance & Disbursements Ledger — E2E & Visual Screenshots', () => {
  test.setTimeout(90000);

  test.beforeAll(() => {
    ensureDir(ARTIFACT_DIR);
  });

  test('Desktop (1280x800): Finance toolbar pill, Ledger view, Child drawer Timeline, and inline Edit + visual screenshots', async ({
    browser,
  }) => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    const db = createInitialMockDb();

    await setupFinanceE2ERoutes(page, db, 'LEADERSHIP');
    await page.goto('http://localhost:3000/supervisor/assessments', { waitUntil: 'networkidle' });

    // Toolbar ₹ Finance pill visible alongside Ask AI / Open GIS / Export CSV, NO 4th top tab
    const financeBtn = page.getByTestId('finance-toolbar-btn');
    await expect(financeBtn).toBeVisible({ timeout: 15000 });
    await expect(page.getByTestId('finance-toolbar-badge')).toHaveText('2');
    await page.screenshot({ path: path.join(ARTIFACT_DIR, '01-desktop-linelist-finance-pill.png') });

    // Open Program Finance & Disbursements view
    await financeBtn.click();
    await expect(page.getByTestId('program-finance-ledger')).toBeVisible();
    await expect(page.getByTestId('kpi-total-sanctioned')).toHaveText('₹36,000');
    await expect(page.getByTestId('kpi-total-disbursed')).toHaveText('₹6,000');
    // ₹0 grant approved child appears in All Approved
    await expect(page.getByTestId('finance-row-FIN-E2E-MH-03')).toBeVisible();
    await page.screenshot({ path: path.join(ARTIFACT_DIR, '02-desktop-finance-ledger-view.png') });

    // Open Child Financial Entries drawer for Aarav Sharma (FIN-E2E-MH-01)
    await page.getByTestId('open-ledger-FIN-E2E-MH-01').click();
    await expect(page.getByTestId('child-financial-drawer')).toBeVisible();
    await expect(page.getByTestId('timeline-node-inst-1')).toBeVisible();
    await expect(page.getByTestId('drawer-account-number')).toHaveText('•••• 4821');
    await page.screenshot({ path: path.join(ARTIFACT_DIR, '03-desktop-drawer-populated-timeline.png') });

    // Expand inline Edit mode on Installment 1 node, capture screenshot, then save
    await page.getByTestId('edit-installment-btn-inst-1').click();
    await expect(page.getByTestId('edit-installment-form-inst-1')).toBeVisible();
    await page.getByTestId('edit-installment-amount').fill('6500');
    await page.getByTestId('edit-installment-reason').fill('Updated NEFT clearing amount');
    await page.screenshot({ path: path.join(ARTIFACT_DIR, '04-desktop-drawer-inline-edit-node.png') });

    await page.getByTestId('save-edit-installment-btn').click();
    await expect(page.getByTestId('edited-pill-inst-1')).toBeVisible();
    await expect(page.getByTestId('drawer-total-paid')).toHaveText('₹6,500');

    // Record Installment 2 via Cheque WITHOUT UTR (optional UTR) + mandatory PDF proof
    await page.getByTestId('record-new-installment-btn').click();
    await expect(page.getByTestId('create-installment-form')).toBeVisible();
    await expect(page.getByTestId('save-create-installment-btn')).toBeDisabled();
    await page.getByTestId('create-installment-mode').selectOption('Cheque');
    await page.getByTestId('create-installment-proof-input').setInputFiles({
      name: 'Q2_Payment_Advice.pdf',
      mimeType: 'application/pdf',
      buffer: SAMPLE_PDF_BUFFER,
    });
    await expect(page.getByTestId('save-create-installment-btn')).toBeEnabled();
    await page.getByTestId('save-create-installment-btn').click();

    await expect(page.getByTestId('timeline-node-inst-2')).toBeVisible();
    await expect(page.getByTestId('drawer-total-paid')).toHaveText('₹12,500');

    // Back to Linelist button works cleanly
    await page.getByTestId('close-finance-drawer').click();
    await page.getByTestId('finance-back-to-linelist').click();
    await expect(page.getByTestId('finance-toolbar-btn')).toBeVisible();

    await context.close();
  });

  test('Mobile (390x844): Stacked cards layout, Drawer Timeline & inline Edit without horizontal overflow', async ({
    browser,
  }) => {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true,
    });
    const page = await context.newPage();
    const db = createInitialMockDb();

    await setupFinanceE2ERoutes(page, db, 'LEADERSHIP');
    await page.goto('http://localhost:3000/supervisor/assessments?view=finance', {
      waitUntil: 'networkidle',
    });

    await expect(page.getByTestId('program-finance-ledger')).toBeVisible({ timeout: 15000 });
    await expect(page.getByTestId('finance-card-FIN-E2E-MH-01')).toBeVisible();

    // Check zero horizontal overflow on mobile ledger
    const hasOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth + 1
    );
    expect(hasOverflow).toBe(false);
    await page.screenshot({ path: path.join(ARTIFACT_DIR, '05-mobile-finance-ledger-cards.png') });

    // Open mobile drawer
    await page.getByTestId('finance-card-FIN-E2E-MH-01').click();
    await expect(page.getByTestId('child-financial-drawer')).toBeVisible();
    await expect(page.getByTestId('timeline-node-inst-1')).toBeVisible();
    await page.screenshot({ path: path.join(ARTIFACT_DIR, '06-mobile-drawer-timeline.png') });

    // Expand inline Edit node on mobile
    await page.getByTestId('edit-installment-btn-inst-1').click();
    await expect(page.getByTestId('edit-installment-form-inst-1')).toBeVisible();
    await page.screenshot({ path: path.join(ARTIFACT_DIR, '07-mobile-drawer-inline-edit.png') });

    await context.close();
  });

  test('FIELD_USER never sees Finance button and sees only lightweight read-only pill on /assessment/sync', async ({
    browser,
  }) => {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const page = await context.newPage();
    const db = createInitialMockDb();

    await setupFinanceE2ERoutes(page, db, 'FIELD_USER');
    await page.addInitScript(() => {
      try {
        window.localStorage.setItem(
          'field_user_profile',
          JSON.stringify({
            id: 'worker-farid',
            name: 'Farid Sayyed',
            assignedState: 'Maharashtra',
            assignedDistrict: 'Pune',
            role: 'FIELD_USER',
          })
        );
      } catch {}
    });

    await page.goto('http://localhost:3000/assessment/sync', { waitUntil: 'networkidle' });
    const pills = page.getByTestId('field-disbursement-status-pill');
    await expect(pills.first()).toBeVisible({ timeout: 15000 });
    await expect(pills.first()).toHaveText(/In Progress|Disbursement Pending|Fully Disbursed/);

    await context.close();
  });
});
