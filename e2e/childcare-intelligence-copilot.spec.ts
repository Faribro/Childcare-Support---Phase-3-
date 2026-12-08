import { test, expect, type Page } from '@playwright/test';

const SAMPLE_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

function buildSubmissionsFixture() {
  return [
    {
      id: 'SUB-MH-E2E-01',
      uniqueId: 'SUB-MH-E2E-01',
      remoteSubmissionId: 'SUB-MH-E2E-01',
      clientSubmissionId: 'SUB-MH-E2E-01',
      artIdNumber: 'MH-JAL-E2E-01',
      childName: 'Ananya Deshmukh',
      caregiverName: 'Sunita Deshmukh',
      dob: '2014-05-10',
      age: 12,
      gender: 'Female',
      state: 'Maharashtra',
      district: 'Jalna',
      schoolType: 'Private school',
      educationStatus: 'Currently attending school',
      orphanStatus: 'Double Orphan',
      isApproved: false,
      approvedAllianceIndia: 'Pending Review',
      approvalStatus: 'Pending Review',
      version: 1,
      createdAt: '2026-12-01T10:00:00.000Z',
      updatedAt: '2026-12-01T10:00:00.000Z',
      totalRequiredSupport: 18500,
      '1\nUnique ID': 'SUB-MH-E2E-01',
      '42\nART ID Number': 'MH-JAL-E2E-01',
      '9\nChild Name': 'Ananya Deshmukh',
      '11\nAge': 12,
      '12\nGender': 'Female',
      '13\nOrphan Status': 'Double Orphan',
      '18\nState': 'Maharashtra',
      '19\nDistrict': 'Jalna',
      '32\nCurrent Weight (kg)': 22,
      '33\nCurrent Height (cm)': 130,
      '35\nHemoglobin (g/dL)': 6.5,
      '40\nART Status': 'On ART',
      '44\nViral Load (copies/mL)': 2400,
      '49\nEducation Status': 'Currently attending school',
      '50\nSchool Name': 'Z.P. High School',
      '52\nCurrent Class': '7th Std',
      '53\nSchool Type': 'Private school',
      '56\nSchool Fees': 8500,
      '58\nSchool Books': 5000,
      '60\nSchool Uniform': 5000,
      '63\nTotal Annual Education Cost': 18500,
      '26\nAadhaar Card Link': 'https://example.org/aadhaar.jpg',
      '27\nPassport Size Photo Link': 'https://example.org/photo.jpg',
      '6\nSignature /\nThumb Impression': `data:image/png;base64,${SAMPLE_PNG_BASE64}`,
    },
    {
      id: 'SUB-MH-E2E-02',
      uniqueId: 'SUB-MH-E2E-02',
      remoteSubmissionId: 'SUB-MH-E2E-02',
      clientSubmissionId: 'SUB-MH-E2E-02',
      artIdNumber: 'MH-PUN-E2E-02',
      childName: 'Rohan Kale',
      caregiverName: 'Meena Kale',
      dob: '2016-04-04',
      age: 10,
      gender: 'Male',
      state: 'Maharashtra',
      district: 'Pune',
      schoolType: 'Government school',
      educationStatus: 'Currently attending school',
      orphanStatus: 'Both parents alive',
      isApproved: true,
      approvedAllianceIndia: 'Approved',
      approvalStatus: 'Approved',
      version: 1,
      createdAt: '2026-12-01T11:00:00.000Z',
      updatedAt: '2026-12-01T11:00:00.000Z',
      totalRequiredSupport: 6000,
      '1\nUnique ID': 'SUB-MH-E2E-02',
      '42\nART ID Number': 'MH-PUN-E2E-02',
      '9\nChild Name': 'Rohan Kale',
      '11\nAge': 10,
      '12\nGender': 'Male',
      '13\nOrphan Status': 'Both parents alive',
      '18\nState': 'Maharashtra',
      '19\nDistrict': 'Pune',
      '32\nCurrent Weight (kg)': 32,
      '33\nCurrent Height (cm)': 138,
      '35\nHemoglobin (g/dL)': 12.2,
      '40\nART Status': 'On ART',
      '44\nViral Load (copies/mL)': 450,
      '49\nEducation Status': 'Currently attending school',
      '50\nSchool Name': 'Pune ZP School',
      '52\nCurrent Class': '5th Std',
      '53\nSchool Type': 'Government school',
      '56\nSchool Fees': 2000,
      '58\nSchool Books': 2000,
      '60\nSchool Uniform': 2000,
      '63\nTotal Annual Education Cost': 6000,
      '25\nPassbook Front Page Link': 'https://example.org/pass.jpg',
      '26\nAadhaar Card Link': 'https://example.org/aadhaar2.jpg',
      '27\nPassport Size Photo Link': 'https://example.org/photo2.jpg',
      '6\nSignature /\nThumb Impression': `data:image/png;base64,${SAMPLE_PNG_BASE64}`,
      '64\nSchool Fee Receipt Link': 'https://example.org/fee2.jpg',
      '65\nMarksheet Photo Link': 'https://example.org/mark2.jpg',
    },
  ];
}

async function setupSupervisorMocks(page: Page) {
  const rows = buildSubmissionsFixture();

  await page.route('**/api/auth/session', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        status: 'success',
        data: {
          userId: 'rev-mh-e2e',
          name: 'Maharashtra State Reviewer',
          role: 'STATE_REVIEWER',
          allowedStates: ['Maharashtra'],
          allowedDistricts: ['*'],
          isVerified: true,
          canEdit: true,
        },
      }),
    });
  });

  await page.route('**/api/submissions**', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        status: 'success',
        total: rows.length,
        data: {
          records: rows,
          total: rows.length,
        },
      }),
    });
  });

  await page.route('**/api/supervisor/chat', async (route) => {
    if (route.request().method() === 'GET') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          status: 'success',
          data: { engineStatus: 'offline_deterministic' },
        }),
      });
      return;
    }
    await route.abort();
  });
}

test.describe('Childcare Intelligence Copilot — Beneficiary Linelist E2E', () => {
  test.setTimeout(90000);

  test('renders Ask AI left of Open GIS & Export CSV, applies filters, opens REF modal, exports CSV, and works offline', async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await setupSupervisorMocks(page);
    await page.goto('/supervisor/assessments', { waitUntil: 'networkidle' });

    // Wait for beneficiary rows to render
    await expect(page.getByText('Ananya Deshmukh').first()).toBeVisible({ timeout: 20000 });
    await expect(page.getByText('Rohan Kale').first()).toBeVisible();

    // Verify toolbar placement: Ask AI left of Open GIS & Export CSV
    const askAiBtn = page.getByTestId('ask-ai-trigger');
    const openGisBtn = page.getByRole('link', { name: /Open GIS/i });
    const exportCsvBtn = page.getByRole('button', { name: /Export CSV/i });

    await expect(askAiBtn).toBeVisible();
    await expect(openGisBtn).toBeVisible();
    await expect(exportCsvBtn).toBeVisible();

    const askBox = await askAiBtn.boundingBox();
    const gisBox = await openGisBtn.boundingBox();
    const csvBox = await exportCsvBtn.boundingBox();
    expect(askBox).not.toBeNull();
    expect(gisBox).not.toBeNull();
    expect(csvBox).not.toBeNull();
    if (askBox && gisBox && csvBox) {
      expect(askBox.x + askBox.width).toBeLessThanOrEqual(gisBox.x + 4);
      expect(gisBox.x + gisBox.width).toBeLessThanOrEqual(csvBox.x + 4);
    }

    // Open & close via Ctrl+K / Escape
    await page.keyboard.press('Control+k');
    await expect(page.getByTestId('copilot-drawer')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('copilot-drawer')).not.toBeVisible();

    // Open via clicking Ask AI
    await askAiBtn.click();
    await expect(page.getByTestId('copilot-drawer')).toBeVisible();
    await expect(page.getByTestId('copilot-scope-pill')).toContainText('Maharashtra');

    // Run Filter intent via composer
    const composer = page.getByTestId('copilot-composer-input');
    await composer.fill('Filter table to children with Docs Pending in Jalna');
    await page.getByTestId('copilot-send-button').click();

    const applyFilterBtn = page.getByRole('button', { name: /Apply Filters to Linelist/i });
    await expect(applyFilterBtn).toBeVisible({ timeout: 10000 });
    await applyFilterBtn.click();

    // Verify banner & Reset AI Filters
    await expect(page.getByTestId('ai-filter-banner')).toBeVisible();
    await page.getByRole('button', { name: /Reset AI Filters/i }).click();
    await expect(page.getByTestId('ai-filter-banner')).not.toBeVisible();

    // Click REF ID chip to open SubmissionViewModal
    const refChip = page.getByRole('button', { name: /MH-JAL-E2E-01/i });
    await expect(refChip).toBeVisible();
    await refChip.click();
    await expect(page.getByText(/OFFICIAL BENEFICIARY LINELIST RECORD/i)).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByText(/OFFICIAL BENEFICIARY LINELIST RECORD/i)).not.toBeVisible();

    // Run 26-Q leadership summary and test CSV export
    await composer.fill('Run the 26-question leadership summary');
    await page.getByTestId('copilot-send-button').click();
    const exportCsvAction = page.getByRole('button', { name: /Download CSV/i }).first();
    await expect(exportCsvAction).toBeVisible({ timeout: 10000 });
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      exportCsvAction.click(),
    ]);
    expect(download.suggestedFilename()).toContain('.csv');

    // Switch browser offline and verify zero-network deterministic clinical analysis works
    await page.context().setOffline(true);
    await composer.fill('Flag clinical risks (severe anemia, low BMI, unsuppressed VL)');
    await page.getByTestId('copilot-send-button').click();
    await expect(page.getByText(/Clinical Risk & NACO 2021 Triage/i)).toBeVisible({ timeout: 10000 });

    expect(pageErrors).toEqual([]);
  });
});
