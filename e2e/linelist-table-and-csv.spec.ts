import { test, expect, type Page } from '@playwright/test';

const LINELIST_FIXTURES = [
  {
    id: 'SUB-LINELIST-1',
    remoteSubmissionId: 'SUB-LINELIST-1',
    version: 3,
    approvedAllianceIndia: 'Approved',
    '1\nUnique ID': 'SUB-LINELIST-1',
    '42\nART ID Number': 'MH-DHU-081650-01',
    '9\nChild Name': 'Child',
    '11\nAge': 0,
    '12\nGender': 'M',
    '13\nOrphan Status': 'Both parents alive',
    '14\nCaregiver Full Name': 'Farid Sayyed',
    '15\nCaregiver Relation': 'Father',
    '18\nState': 'Maharashtra',
    '19\nDistrict': 'Dhule',
    '49\nEducation Status': 'Currently attending school',
    '53\nSchool Type': 'Government school',
    '63\nTotal Annual Education Cost': 1,
    '67\nApproved Alliance India': 'Approved',
    '70\nForm Submitted By': 'Farid Sayyed',
    '26\nAadhaar Card Link': 'https://example.org/a1.jpg',
    '27\nPassport Size Photo Link': 'https://example.org/p1.jpg',
    '6\nSignature /\nThumb Impression': 'https://example.org/s1.png',
    '64\nSchool Fee Receipt Link': 'https://example.org/f1.pdf',
    '65\nMarksheet Photo Link': 'https://example.org/m1.pdf',
    '25\nPassbook Front Page Link': '',
  },
  {
    id: 'SUB-LINELIST-2',
    remoteSubmissionId: 'SUB-LINELIST-2',
    version: 2,
    approvedAllianceIndia: 'Approved',
    '1\nUnique ID': 'SUB-LINELIST-2',
    '42\nART ID Number': 'MH-JAL-071502-01',
    '9\nChild Name': 'Farid Sayyed',
    '11\nAge': 0,
    '12\nGender': 'Male',
    '13\nOrphan Status': 'Both parents alive',
    '18\nState': 'Maharashtra',
    '19\nDistrict': 'Jalna',
    '49\nEducation Status': 'Currently attending school',
    '53\nSchool Type': 'Government school',
    '63\nTotal Annual Education Cost': 1,
    '67\nApproved Alliance India': 'Approved',
    '70\nForm Submitted By': 'Farid Sayyed',
    '20\nBank Account Holder Name': 'Farid Sayyed',
    '21\nBank Account Number': '123456789012',
    '22\nBank IFSC Code': 'SBIN0004120',
    '23\nBank Name': 'SBI',
    bankName: 'SBI',
    branchName: 'Jalna Branch',
    '25\nPassbook Front Page Link': 'https://example.org/pb2.pdf',
    '26\nAadhaar Card Link': 'https://example.org/a2.jpg',
    '27\nPassport Size Photo Link': 'https://example.org/p2.jpg',
    '6\nSignature /\nThumb Impression': 'https://example.org/s2.png',
    '64\nSchool Fee Receipt Link': '',
    '65\nMarksheet Photo Link': 'https://example.org/m2.pdf',
  },
  {
    id: 'SUB-LINELIST-3',
    remoteSubmissionId: 'SUB-LINELIST-3',
    version: 1,
    '1\nUnique ID': 'SUB-LINELIST-3',
    '42\nART ID Number': 'DL-SOU-071231-01',
    '9\nChild Name': 'Farid',
    '11\nAge': 28,
    '12\nGender': 'M',
    '13\nOrphan Status': 'Both parents alive',
    '18\nState': 'Delhi',
    '19\nDistrict': 'South Delhi',
    '49\nEducation Status': 'Currently attending school',
    '53\nSchool Type': 'Government school',
    '63\nTotal Annual Education Cost': 3,
    '67\nApproved Alliance India': 'Pending',
    '70\nForm Submitted By': 'Farid Sayyed',
  },
];

async function setupAdminLinelistMocks(page: Page) {
  await page.route('**/api/auth/session', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        status: 'success',
        data: {
          userId: 'admin-e2e',
          name: 'Admin Coordinator',
          role: 'ADMIN',
          allowedStates: ['*'],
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
        total: LINELIST_FIXTURES.length,
        data: {
          records: LINELIST_FIXTURES,
          total: LINELIST_FIXTURES.length,
        },
      }),
    });
  });

  await page.route('**/api/finance/ledger**', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        status: 'success',
        data: {
          rows: [],
          kpis: { totalSanctioned: 0, totalDisbursed: 0, remainingBalance: 0, disbursedPct: 0, readyToPayCount: 0, approvedCount: 2 },
          permissions: { canWrite: true, canExportCsv: true, isReadOnlyStateView: false },
        },
      }),
    });
  });
}

test.describe('Linelist Desktop Spacing & No Right-Edge Overflow', () => {
  test('fits all 8 columns inside card border at 1280x800 and 1366x768 with single-line REF IDs and APPROVAL inside border', async ({
    page,
  }) => {
    await setupAdminLinelistMocks(page);

    for (const vp of [
      { width: 1280, height: 800, label: '1280x800' },
      { width: 1366, height: 768, label: '1366x768' },
    ]) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.goto('/supervisor/assessments', { waitUntil: 'networkidle' });

      const tableCard = page.getByTestId('linelist-desktop-table-card');
      await expect(tableCard).toBeVisible({ timeout: 20000 });
      await expect(tableCard.getByText('MH-DHU-081650-01')).toBeVisible();

      // Verify zero horizontal clipping: table.scrollWidth <= tableContainer.clientWidth
      const metrics = await tableCard.evaluate((card) => {
        const table = card.querySelector('table');
        return {
          tableScrollWidth: table ? table.scrollWidth : 0,
          containerClientWidth: card.clientWidth,
        };
      });
      expect(metrics.tableScrollWidth).toBeGreaterThan(0);
      expect(metrics.tableScrollWidth).toBeLessThanOrEqual(metrics.containerClientWidth);

      const cardBox = await tableCard.boundingBox();
      expect(cardBox).not.toBeNull();

      // Verify every APPROVAL button (eye icon, Enter Bank, Update Bank, Approve) fits inside card right border - 12px
      if (cardBox) {
        const rightEdgeLimit = cardBox.x + cardBox.width - 12;

        const approvalButtons = [
          tableCard.getByRole('button', { name: 'View record for Child', exact: true }),
          tableCard.getByRole('button', { name: 'View record for Farid Sayyed', exact: true }),
          tableCard.getByRole('button', { name: 'View record for Farid', exact: true }),
          tableCard.getByTestId('linelist-bank-btn-SUB-LINELIST-1'),
          tableCard.getByTestId('linelist-bank-btn-SUB-LINELIST-2'),
          tableCard.getByRole('button', { name: 'Approve', exact: true }),
        ];

        for (const btn of approvalButtons) {
          await expect(btn).toBeVisible();
          const box = await btn.boundingBox();
          expect(box).not.toBeNull();
          if (box) {
            expect(box.x + box.width).toBeLessThanOrEqual(rightEdgeLimit);
          }
        }

        // Verify REF ID chip "MH-DHU-081650-01" is single-line (height < 34px)
        const refBtn = tableCard.getByRole('button', { name: 'MH-DHU-081650-01' });
        const refBox = await refBtn.boundingBox();
        expect(refBox).not.toBeNull();
        if (refBox) {
          expect(refBox.height).toBeLessThan(34);
        }
      }

      if (vp.label === '1280x800') {
        await page.screenshot({
          path: 'test-results/copilot-upgrade-media/05-desktop-linelist-fixed-columns.png',
        });
      }
    }

    // Verify Recent State Team Invitations section is completely removed from Registrations Review
    await page.route('**/api/admin/registrations**', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ status: 'success', data: { registrations: [] } }),
      });
    });
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/supervisor/registrations', { waitUntil: 'networkidle' });
    await expect(page.getByText(/Registrations Review|State Team Invitations/i).first()).toBeVisible({ timeout: 15000 });
    await expect(page.getByText(/Recent State Team Invitations/i)).toHaveCount(0);
    await page.screenshot({
      path: 'test-results/copilot-upgrade-media/06-desktop-registrations-no-recent-invites.png',
    });
  });
});
