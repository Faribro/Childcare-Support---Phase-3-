import React from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { NextRequest } from 'next/server';

import * as authorisation from '@/lib/server/authorisation';
import { canonicalSubmissionAdapter } from '@/lib/server/canonicalSubmissionAdapter';
import { resetFinanceMockStateForTesting } from '@/lib/server/financeLedgerService';
import { validateFinanceProofInput } from '@/lib/server/financeProofValidation';

import { GET as getFinanceLedger } from '@/app/api/finance/ledger/route';
import { GET as getChildFinanceDetail } from '@/app/api/submissions/[submissionId]/finance/route';
import { PATCH as patchFinancePlan } from '@/app/api/submissions/[submissionId]/finance/plan/route';
import { POST as postInstallment } from '@/app/api/submissions/[submissionId]/finance/installments/route';
import { PATCH as patchInstallment } from '@/app/api/submissions/[submissionId]/finance/installments/[installmentId]/route';
import { GET as getInstallmentProof } from '@/app/api/submissions/[submissionId]/finance/installments/[installmentId]/proof/route';
import { GET as listSubmissionsHandler } from '@/app/api/submissions/route';

import { ProgramFinanceLedger } from '@/components/evaluation/ProgramFinanceLedger';
import { ChildFinancialDrawer } from '@/components/evaluation/ChildFinancialDrawer';
import { sanitizeCsvCell } from '@/components/supervisor/linelistFilterUtils';
import type {
  FinanceLedgerKpis,
  FinanceLedgerRow,
  FinanceSubmissionDetailDTO,
} from '@/lib/finance/financeTypes';

// Valid minimal magic-byte payloads for PDF, PNG, and JPEG
const VALID_PDF_BYTES = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n', 'utf8');
const VALID_PDF_BYTES_V2 = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Pages /Count 2 >>\nendobj\n%%EOF\n', 'utf8');
const VALID_PDF_DATA_URI = `data:application/pdf;base64,${VALID_PDF_BYTES.toString('base64')}`;
const VALID_PDF_V2_DATA_URI = `data:application/pdf;base64,${VALID_PDF_BYTES_V2.toString('base64')}`;
const VALID_PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
);
const VALID_PNG_DATA_URI = `data:image/png;base64,${VALID_PNG_BYTES.toString('base64')}`;

const ADMIN_SCOPE: authorisation.UserAccessScope = {
  isVerified: true,
  userId: 'admin-anita',
  name: 'Anita Kulkarni (Leadership)',
  role: 'LEADERSHIP',
  allowedStates: ['*'],
  allowedDistricts: ['*'],
  allowedProgrammes: ['*'],
  reason: 'leader_session',
};

const MH_STATE_REVIEWER_SCOPE: authorisation.UserAccessScope = {
  isVerified: true,
  userId: 'rev-mh-01',
  name: 'Kavita Pawar (MH Team)',
  role: 'STATE_REVIEWER',
  allowedStates: ['Maharashtra'],
  allowedDistricts: ['*'],
  allowedProgrammes: ['*'],
  reason: 'state_team_session',
};

const MH_FIELD_WORKER_SCOPE: authorisation.UserAccessScope = {
  isVerified: true,
  userId: 'worker-farid',
  name: 'Farid Sayyed',
  role: 'FIELD_USER',
  allowedStates: ['Maharashtra'],
  allowedDistricts: ['Pune', 'Jalna'],
  allowedProgrammes: ['*'],
  reason: 'field_user_session',
};

const UNAUTHENTICATED_SCOPE: authorisation.UserAccessScope = {
  isVerified: false,
  userId: 'anonymous',
  name: 'Anonymous',
  role: 'FIELD_USER',
  allowedStates: [],
  allowedDistricts: [],
  allowedProgrammes: [],
  reason: 'no_session',
};

async function seedApprovedFinanceTestSubmissions() {
  const adapter = await canonicalSubmissionAdapter.getFirestoreAdapter();
  const map = adapter.getMockSubmissionsMap();
  map.clear();

  // 1. MH child — Approved & Bank Verified (Grant ₹12,000)
  map.set('FIN-SUB-MH-01', {
    id: 'FIN-SUB-MH-01',
    uniqueId: 'MH-PUN-0142',
    remoteSubmissionId: 'FIN-SUB-MH-01',
    clientSubmissionId: 'FIN-SUB-MH-01',
    childName: 'Aarav Sharma',
    caregiverName: 'Sunita Sharma',
    state: 'Maharashtra',
    district: 'Pune',
    authorId: 'worker-farid',
    submittedByWorkerId: 'worker-farid',
    status: 'SUBMITTED',
    isApproved: true,
    approvalStatus: 'Approved',
    approvedAllianceIndia: 'Approved',
    totalRequiredSupport: 12000,
    childPhotoUrl: 'gcs://csc-private/FIN-SUB-MH-01/childPhoto.jpg',
    aadhaarCardPhotoUrl: 'gcs://csc-private/FIN-SUB-MH-01/aadhaar.jpg',
    signatureDataUrl: VALID_PNG_DATA_URI,
    passbookPhotoUrl: 'gcs://csc-private/FIN-SUB-MH-01/passbook.jpg',
    accountHolderName: 'Sunita Sharma',
    bankAccountNumber: '39010022004821',
    ifscCode: 'SBIN0004120',
    bankName: 'State Bank of India',
    branchName: 'Shivajinagar Pune',
    bankingAndKyc: {
      bankAccountHolder: 'Sunita Sharma',
      bankAccountNumber: '39010022004821',
      ifscCode: 'SBIN0004120',
      bankName: 'State Bank of India',
      branchName: 'Shivajinagar Pune',
      passbookPhotoUrl: 'gcs://csc-private/FIN-SUB-MH-01/passbook.jpg',
    },
    submissionTime: '2026-11-10T09:00:00.000Z',
  });

  // 2. MH child — Approved & Bank Pending + ₹0 Survey Grant (MUST appear in All Approved!)
  map.set('FIN-SUB-MH-02', {
    id: 'FIN-SUB-MH-02',
    uniqueId: 'MH-JAL-0031',
    remoteSubmissionId: 'FIN-SUB-MH-02',
    clientSubmissionId: 'FIN-SUB-MH-02',
    childName: 'Rohan Verma',
    caregiverName: 'Meena Verma',
    state: 'Maharashtra',
    district: 'Jalna',
    authorId: 'worker-farid',
    submittedByWorkerId: 'worker-farid',
    status: 'SUBMITTED',
    isApproved: true,
    approvalStatus: 'APPROVED_BANK_PENDING',
    approvedAllianceIndia: 'Approved',
    totalRequiredSupport: 0,
    childPhotoUrl: 'gcs://csc-private/FIN-SUB-MH-02/childPhoto.jpg',
    aadhaarCardPhotoUrl: 'gcs://csc-private/FIN-SUB-MH-02/aadhaar.jpg',
    signatureDataUrl: VALID_PNG_DATA_URI,
    submissionTime: '2026-11-12T10:00:00.000Z',
  });

  // 3. Gujarat child — Approved & Bank Verified (for cross-state isolation check)
  map.set('FIN-SUB-GJ-01', {
    id: 'FIN-SUB-GJ-01',
    uniqueId: 'GJ-AMD-0089',
    remoteSubmissionId: 'FIN-SUB-GJ-01',
    clientSubmissionId: 'FIN-SUB-GJ-01',
    childName: 'Meera Patel',
    caregiverName: 'Kiran Patel',
    state: 'Gujarat',
    district: 'Ahmedabad',
    authorId: 'worker-gj',
    submittedByWorkerId: 'worker-gj',
    status: 'SUBMITTED',
    isApproved: true,
    approvalStatus: 'Approved',
    approvedAllianceIndia: 'Approved',
    totalRequiredSupport: 15000,
    childPhotoUrl: 'gcs://csc-private/FIN-SUB-GJ-01/childPhoto.jpg',
    aadhaarCardPhotoUrl: 'gcs://csc-private/FIN-SUB-GJ-01/aadhaar.jpg',
    signatureDataUrl: VALID_PNG_DATA_URI,
    passbookPhotoUrl: 'gcs://csc-private/FIN-SUB-GJ-01/passbook.jpg',
    accountHolderName: 'Kiran Patel',
    bankAccountNumber: '50100442299123',
    ifscCode: 'HDFC0001234',
    bankName: 'HDFC Bank',
    branchName: 'Navrangpura Ahmedabad',
    submissionTime: '2026-11-15T11:00:00.000Z',
  });

  // 4. Unapproved Pending MH child — MUST NEVER appear in Finance ledger
  map.set('FIN-SUB-MH-PENDING', {
    id: 'FIN-SUB-MH-PENDING',
    uniqueId: 'MH-THN-9999',
    remoteSubmissionId: 'FIN-SUB-MH-PENDING',
    clientSubmissionId: 'FIN-SUB-MH-PENDING',
    childName: 'Pending Excluded Child',
    caregiverName: 'Excluded Caregiver',
    state: 'Maharashtra',
    district: 'Pune',
    authorId: 'worker-farid',
    submittedByWorkerId: 'worker-farid',
    status: 'SUBMITTED',
    isApproved: false,
    approvalStatus: 'Pending Review',
    approvedAllianceIndia: 'Pending Review',
    totalRequiredSupport: 9000,
    submissionTime: '2026-11-20T12:00:00.000Z',
  });
}

describe('Program Finance & Disbursements Ledger — Security, API & Interactive Timeline', () => {
  const originalFetch = global.fetch;

  beforeEach(async () => {
    vi.restoreAllMocks();
    resetFinanceMockStateForTesting();
    vi.spyOn(canonicalSubmissionAdapter, 'getDataEngine').mockReturnValue('firestore');
    await seedApprovedFinanceTestSubmissions();
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  // ───────────────────────────────────────────────────────────────────────────
  // 1. ZERO-TRUST RBAC + STATE SCOPING + FIELD WORKER STRIPPING
  // ───────────────────────────────────────────────────────────────────────────
  describe('Zero-Trust RBAC & Cross-State Isolation across all 6 endpoints', () => {
    it('blocks unauthenticated callers (401) and FIELD_USER (403) across all 6 endpoints', async () => {
      for (const scope of [UNAUTHENTICATED_SCOPE, MH_FIELD_WORKER_SCOPE]) {
        const expectedStatus = scope.isVerified ? 403 : 401;
        vi.spyOn(authorisation, 'resolveUserAccessScope').mockResolvedValue(scope);

        const r1 = await getFinanceLedger(new NextRequest('http://localhost:3000/api/finance/ledger'));
        expect(r1.status).toBe(expectedStatus);

        const r2 = await getChildFinanceDetail(
          new NextRequest('http://localhost:3000/api/submissions/FIN-SUB-MH-01/finance'),
          { params: { submissionId: 'FIN-SUB-MH-01' } }
        );
        expect(r2.status).toBe(expectedStatus);

        const r3 = await patchFinancePlan(
          new NextRequest('http://localhost:3000/api/submissions/FIN-SUB-MH-01/finance/plan', {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ requiredAmount: 20000 }),
          }),
          { params: { submissionId: 'FIN-SUB-MH-01' } }
        );
        expect(r3.status).toBe(expectedStatus);

        const r4 = await postInstallment(
          new NextRequest('http://localhost:3000/api/submissions/FIN-SUB-MH-01/finance/installments', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              amount: 3000,
              dateOfInstallment: '2026-12-01',
              periodLabel: 'Q1',
              paymentMode: 'NEFT',
              proofFileData: VALID_PDF_DATA_URI,
              proofFileName: 'q1.pdf',
            }),
          }),
          { params: { submissionId: 'FIN-SUB-MH-01' } }
        );
        expect(r4.status).toBe(expectedStatus);

        const r5 = await patchInstallment(
          new NextRequest(
            'http://localhost:3000/api/submissions/FIN-SUB-MH-01/finance/installments/inst-1',
            {
              method: 'PATCH',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ expectedVersion: 1, amount: 4000 }),
            }
          ),
          { params: { submissionId: 'FIN-SUB-MH-01', installmentId: 'inst-1' } }
        );
        expect(r5.status).toBe(expectedStatus);

        const r6 = await getInstallmentProof(
          new NextRequest(
            'http://localhost:3000/api/submissions/FIN-SUB-MH-01/finance/installments/inst-1/proof'
          ),
          { params: { submissionId: 'FIN-SUB-MH-01', installmentId: 'inst-1' } }
        );
        expect(r6.status).toBe(expectedStatus);
      }
    });

    it('rejects cross-site mutation origins with 403 CSRF_VIOLATION', async () => {
      vi.spyOn(authorisation, 'resolveUserAccessScope').mockResolvedValue(ADMIN_SCOPE);
      const req = new NextRequest('http://localhost:3000/api/submissions/FIN-SUB-MH-01/finance/plan', {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://evil-attacker.example',
          'Sec-Fetch-Site': 'cross-site',
        },
        body: JSON.stringify({ requiredAmount: 1 }),
      });
      const res = await patchFinancePlan(req, { params: { submissionId: 'FIN-SUB-MH-01' } });
      expect(res.status).toBe(403);
      const body = await res.json();
      expect(body.code).toBe('CSRF_VIOLATION');
    });

    it('gives STATE_REVIEWER strictly state-scoped read-only access (403 on cross-state & 403 on all writes, never reveals full A/C)', async () => {
      vi.spyOn(authorisation, 'resolveUserAccessScope').mockResolvedValue(MH_STATE_REVIEWER_SCOPE);

      // Ledger shows only Maharashtra approved rows (2), zero Gujarat, zero Pending
      const ledgerRes = await getFinanceLedger(new NextRequest('http://localhost:3000/api/finance/ledger'));
      expect(ledgerRes.status).toBe(200);
      const ledgerJson = await ledgerRes.json();
      expect(ledgerJson.data.rows.map((r: any) => r.submissionId).sort()).toEqual([
        'FIN-SUB-MH-01',
        'FIN-SUB-MH-02',
      ]);
      expect(ledgerJson.data.permissions.canWrite).toBe(false);
      expect(ledgerJson.data.permissions.canExportCsv).toBe(false);
      expect(ledgerJson.data.permissions.isReadOnlyStateView).toBe(true);

      // Own-state child allowed, even with ?revealAccount=1 full digits remain redacted!
      const mhDetailRes = await getChildFinanceDetail(
        new NextRequest('http://localhost:3000/api/submissions/FIN-SUB-MH-01/finance?revealAccount=1'),
        { params: { submissionId: 'FIN-SUB-MH-01' } }
      );
      expect(mhDetailRes.status).toBe(200);
      const mhDetailJson = await mhDetailRes.json();
      expect(mhDetailJson.data.bank.maskedAccountNumber).toBe('•••• 4821');
      expect(mhDetailJson.data.bank.fullAccountNumber).toBeUndefined();
      expect(mhDetailJson.data.permissions.canRevealAccount).toBe(false);
      expect(mhDetailJson.data.permissions.canWrite).toBe(false);

      // Cross-state child (Gujarat) denied with 403 FORBIDDEN_SCOPE
      const gjDetailRes = await getChildFinanceDetail(
        new NextRequest('http://localhost:3000/api/submissions/FIN-SUB-GJ-01/finance'),
        { params: { submissionId: 'FIN-SUB-GJ-01' } }
      );
      expect(gjDetailRes.status).toBe(403);

      // All write mutations return 403 FORBIDDEN for STATE_REVIEWER
      const planWriteRes = await patchFinancePlan(
        new NextRequest('http://localhost:3000/api/submissions/FIN-SUB-MH-01/finance/plan', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ requiredAmount: 25000 }),
        }),
        { params: { submissionId: 'FIN-SUB-MH-01' } }
      );
      expect(planWriteRes.status).toBe(403);

      const postWriteRes = await postInstallment(
        new NextRequest('http://localhost:3000/api/submissions/FIN-SUB-MH-01/finance/installments', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            amount: 3000,
            dateOfInstallment: '2026-12-01',
            periodLabel: 'Q1',
            paymentMode: 'NEFT',
            proofFileData: VALID_PDF_DATA_URI,
            proofFileName: 'q1.pdf',
          }),
        }),
        { params: { submissionId: 'FIN-SUB-MH-01' } }
      );
      expect(postWriteRes.status).toBe(403);
    });

    it('strips financeSummary/installments from FIELD_USER GET /api/submissions and emits only lightweight disbursementStatus enum on approved cards', async () => {
      // Seed paid finance summary on FIN-SUB-MH-01 via ADMIN first
      vi.spyOn(authorisation, 'resolveUserAccessScope').mockResolvedValue(ADMIN_SCOPE);
      await postInstallment(
        new NextRequest('http://localhost:3000/api/submissions/FIN-SUB-MH-01/finance/installments', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            amount: 6000,
            dateOfInstallment: '2026-12-01',
            periodLabel: 'Q1',
            paymentMode: 'NEFT',
            utrReference: 'UTR10001',
            proofFileData: VALID_PDF_DATA_URI,
            proofFileName: 'q1.pdf',
          }),
        }),
        { params: { submissionId: 'FIN-SUB-MH-01' } }
      );

      // Now query GET /api/submissions as FIELD_USER
      vi.spyOn(authorisation, 'resolveUserAccessScope').mockResolvedValue(MH_FIELD_WORKER_SCOPE);
      const res = await listSubmissionsHandler(new NextRequest('http://localhost:3000/api/submissions'));
      expect(res.status).toBe(200);
      const body = await res.json();
      const rows = body.data?.records || [];

      const mh01 = rows.find((r: any) => r.id === 'FIN-SUB-MH-01');
      const mh02 = rows.find((r: any) => r.id === 'FIN-SUB-MH-02');
      const mhPending = rows.find((r: any) => r.id === 'FIN-SUB-MH-PENDING');

      expect(mh01).toBeTruthy();
      expect(mh01.disbursementStatus).toBe('IN_PROGRESS');
      expect(mh01.financeSummary).toBeUndefined();
      expect(mh01.installments).toBeUndefined();

      expect(mh02).toBeTruthy();
      expect(mh02.disbursementStatus).toBe('DISBURSEMENT_PENDING');
      expect(mh02.financeSummary).toBeUndefined();

      // Unapproved child has no disbursement status pill
      expect(mhPending?.disbursementStatus).toBeUndefined();
    });
  });

  // ───────────────────────────────────────────────────────────────────────────
  // 2. OPTION A OVERRIDE, ₹0 GRANT INCLUSION, MANDATORY PROOF & STREAMING
  // ───────────────────────────────────────────────────────────────────────────
  describe('Proof Validation, Option A Override, ₹0 Grant Inclusion & Atomic Transactions', () => {
    beforeEach(() => {
      vi.spyOn(authorisation, 'resolveUserAccessScope').mockResolvedValue(ADMIN_SCOPE);
    });

    it('includes approved ₹0 grant children in All Approved and supports Option A GRANT seed + Admin override', async () => {
      const ledgerRes = await getFinanceLedger(new NextRequest('http://localhost:3000/api/finance/ledger'));
      expect(ledgerRes.status).toBe(200);
      const ledger = await ledgerRes.json();

      // Includes MH-01 (12000), MH-02 (₹0 grant), GJ-01 (15000); excludes FIN-SUB-MH-PENDING
      const ids = ledger.data.rows.map((r: FinanceLedgerRow) => r.submissionId);
      expect(ids).toContain('FIN-SUB-MH-01');
      expect(ids).toContain('FIN-SUB-MH-02');
      expect(ids).toContain('FIN-SUB-GJ-01');
      expect(ids).not.toContain('FIN-SUB-MH-PENDING');

      const zeroGrantRow = ledger.data.rows.find((r: FinanceLedgerRow) => r.submissionId === 'FIN-SUB-MH-02');
      expect(zeroGrantRow.requiredAmount).toBe(0);
      expect(zeroGrantRow.financeStatus).toBe('BANK_PENDING');

      // Admin overrides MH-02 Required Amount to ₹14,000 + Monthly cadence even while bank pending
      const planRes = await patchFinancePlan(
        new NextRequest('http://localhost:3000/api/submissions/FIN-SUB-MH-02/finance/plan', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            requiredAmount: 14000,
            cadence: 'Monthly',
            overrideReason: 'Approved ₹14,000 annual support',
          }),
        }),
        { params: { submissionId: 'FIN-SUB-MH-02' } }
      );
      expect(planRes.status).toBe(200);
      const planJson = await planRes.json();
      expect(planJson.data.financeSummary.requiredAmount).toBe(14000);
      expect(planJson.data.financeSummary.requiredAmountSource).toBe('ADMIN_OVERRIDE');
      expect(planJson.data.financeSummary.cadence).toBe('Monthly');
    });

    it('rejects missing proof (400 PROOF_REQUIRED), spoofed magic bytes (415), >10MB file (413), and bank pending (409)', async () => {
      // Missing proof -> 400 PROOF_REQUIRED
      const noProofRes = await postInstallment(
        new NextRequest('http://localhost:3000/api/submissions/FIN-SUB-MH-01/finance/installments', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            amount: 3000,
            dateOfInstallment: '2026-12-01',
            periodLabel: 'Q1',
            paymentMode: 'NEFT',
          }),
        }),
        { params: { submissionId: 'FIN-SUB-MH-01' } }
      );
      expect(noProofRes.status).toBe(400);
      expect((await noProofRes.json()).code).toBe('PROOF_REQUIRED');

      // Spoofed PNG bytes declared as application/pdf -> 415 UNSUPPORTED_MEDIA_TYPE
      const spoofedDataUri = `data:application/pdf;base64,${VALID_PNG_BYTES.toString('base64')}`;
      const spoofRes = await postInstallment(
        new NextRequest('http://localhost:3000/api/submissions/FIN-SUB-MH-01/finance/installments', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            amount: 3000,
            dateOfInstallment: '2026-12-01',
            periodLabel: 'Q1',
            paymentMode: 'NEFT',
            proofFileData: spoofedDataUri,
            proofFileName: 'spoof.pdf',
          }),
        }),
        { params: { submissionId: 'FIN-SUB-MH-01' } }
      );
      expect(spoofRes.status).toBe(415);

      // >10MB proof -> 413 ASSET_TOO_LARGE (tested via both raw buffer validator & HTTP API route)
      const hugeBuf = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(10 * 1024 * 1024 + 128, 65)]);
      const bufOutcome = validateFinanceProofInput({
        buffer: hugeBuf,
        mimeType: 'application/pdf',
        fileName: 'huge.pdf',
      });
      expect(bufOutcome.ok).toBe(false);
      if (!bufOutcome.ok) {
        expect(bufOutcome.statusCode).toBe(413);
        expect(bufOutcome.code).toBe('ASSET_TOO_LARGE');
      }

      const hugeDataUri = `data:application/pdf;base64,${hugeBuf.toString('base64')}`;
      const hugeRes = await postInstallment(
        new NextRequest('http://localhost:3000/api/submissions/FIN-SUB-MH-01/finance/installments', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            amount: 3000,
            dateOfInstallment: '2026-12-01',
            periodLabel: 'Q1',
            paymentMode: 'NEFT',
            proofFileData: hugeDataUri,
            proofFileName: 'huge.pdf',
          }),
        }),
        { params: { submissionId: 'FIN-SUB-MH-01' } }
      );
      const hugeJson = await hugeRes.json();
      expect(hugeJson.code).toBe('ASSET_TOO_LARGE');
      expect(hugeRes.status).toBe(413);

      // Bank pending child -> 409 BANK_DETAILS_PENDING
      const bankPendingRes = await postInstallment(
        new NextRequest('http://localhost:3000/api/submissions/FIN-SUB-MH-02/finance/installments', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            amount: 3000,
            dateOfInstallment: '2026-12-01',
            periodLabel: 'Month 1',
            paymentMode: 'NEFT',
            proofFileData: VALID_PDF_DATA_URI,
            proofFileName: 'receipt.pdf',
          }),
        }),
        { params: { submissionId: 'FIN-SUB-MH-02' } }
      );
      expect(bankPendingRes.status).toBe(409);
      expect((await bankPendingRes.json()).code).toBe('BANK_DETAILS_PENDING');
    });

    it('supports optional UTR for Cheque, duplicateUtrWarning, idempotencyKey, OCC edit + proof replacement + historical streaming, and void', async () => {
      const securityLogSpy = vi.spyOn(authorisation, 'logSecurityEvent');

      // 1. Create Installment 1 via Cheque WITHOUT UTR (must succeed!)
      const res1 = await postInstallment(
        new NextRequest('http://localhost:3000/api/submissions/FIN-SUB-MH-01/finance/installments', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            amount: 4000,
            dateOfInstallment: '2026-11-20',
            periodLabel: 'Q1',
            paymentMode: 'Cheque',
            utrReference: '',
            idempotencyKey: 'idem-cheque-001',
            proofFileData: VALID_PDF_DATA_URI,
            proofFileName: 'Cheque_Voucher_Q1.pdf',
          }),
        }),
        { params: { submissionId: 'FIN-SUB-MH-01' } }
      );
      expect(res1.status).toBe(201);
      const json1 = await res1.json();
      expect(json1.data.installment.utrReference).toBe('');
      expect(json1.data.installment.proofGcsUri).toMatch(/^gcs:\/\/.+\/finance\/FIN-SUB-MH-01\//);
      expect(json1.data.financeSummary.totalPaid).toBe(4000);
      expect(json1.data.financeSummary.remainingAmount).toBe(8000);
      expect(json1.data.duplicateUtrWarning).toBeNull();
      const inst1Id = json1.data.installment.id;

      // 2. Duplicate idempotencyKey replay does NOT create a second entry
      const replayRes = await postInstallment(
        new NextRequest('http://localhost:3000/api/submissions/FIN-SUB-MH-01/finance/installments', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            amount: 4000,
            dateOfInstallment: '2026-11-20',
            periodLabel: 'Q1',
            paymentMode: 'Cheque',
            idempotencyKey: 'idem-cheque-001',
            proofFileData: VALID_PDF_DATA_URI,
            proofFileName: 'Cheque_Voucher_Q1.pdf',
          }),
        }),
        { params: { submissionId: 'FIN-SUB-MH-01' } }
      );
      expect(replayRes.status).toBe(200);
      expect((await replayRes.json()).data.idempotentReplay).toBe(true);

      // 3. Create Installment 2 with NEFT + UTR
      const res2 = await postInstallment(
        new NextRequest('http://localhost:3000/api/submissions/FIN-SUB-MH-01/finance/installments', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            amount: 2000,
            dateOfInstallment: '2026-12-01',
            periodLabel: 'Q2',
            paymentMode: 'NEFT',
            utrReference: 'UTR55500011',
            idempotencyKey: 'idem-neft-002',
            proofFileData: VALID_PNG_DATA_URI,
            proofFileName: 'Q2_Advice.png',
          }),
        }),
        { params: { submissionId: 'FIN-SUB-MH-01' } }
      );
      expect(res2.status).toBe(201);
      const inst2Id = (await res2.json()).data.installment.id;

      // 4. Create Installment 3 reusing same non-empty UTR -> succeeds with non-blocking duplicateUtrWarning!
      const res3 = await postInstallment(
        new NextRequest('http://localhost:3000/api/submissions/FIN-SUB-MH-01/finance/installments', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            amount: 2000,
            dateOfInstallment: '2026-12-02',
            periodLabel: 'Q3',
            paymentMode: 'IMPS',
            utrReference: 'UTR55500011',
            idempotencyKey: 'idem-imps-003',
            proofFileData: VALID_PNG_DATA_URI,
            proofFileName: 'Q3_Advice.png',
          }),
        }),
        { params: { submissionId: 'FIN-SUB-MH-01' } }
      );
      expect(res3.status).toBe(201);
      const json3 = await res3.json();
      expect(json3.data.duplicateUtrWarning).toContain('UTR55500011');
      expect(json3.data.financeSummary.totalPaid).toBe(8000);
      expect(json3.data.financeSummary.remainingAmount).toBe(4000);

      // 5. Edit Installment 1 (4000 -> 5500) + replace proof (v1 -> v2) with OCC check
      const editRes = await patchInstallment(
        new NextRequest(
          `http://localhost:3000/api/submissions/FIN-SUB-MH-01/finance/installments/${inst1Id}`,
          {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              action: 'edit',
              expectedVersion: 1,
              amount: 5500,
              editReason: 'Corrected voucher amount after bank clearing',
              proofFileData: VALID_PDF_V2_DATA_URI,
              proofFileName: 'Cheque_Voucher_Q1_Corrected.pdf',
            }),
          }
        ),
        { params: { submissionId: 'FIN-SUB-MH-01', installmentId: inst1Id } }
      );
      expect(editRes.status).toBe(200);
      const editJson = await editRes.json();
      expect(editJson.data.installment.version).toBe(2);
      expect(editJson.data.installment.editHistory).toHaveLength(1);
      expect(editJson.data.installment.editHistory[0].previousValues.amount).toBe(4000);
      expect(editJson.data.financeSummary.totalPaid).toBe(9500);
      expect(editJson.data.financeSummary.remainingAmount).toBe(2500);

      // 6. Stale expectedVersion (1) fails with 409 VERSION_CONFLICT
      const staleRes = await patchInstallment(
        new NextRequest(
          `http://localhost:3000/api/submissions/FIN-SUB-MH-01/finance/installments/${inst1Id}`,
          {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              action: 'edit',
              expectedVersion: 1,
              amount: 6000,
            }),
          }
        ),
        { params: { submissionId: 'FIN-SUB-MH-01', installmentId: inst1Id } }
      );
      expect(staleRes.status).toBe(409);
      expect((await staleRes.json()).code).toBe('VERSION_CONFLICT');

      // 7. Stream BOTH current v2 proof and historical v1 proof from private GCS
      const currentProofRes = await getInstallmentProof(
        new NextRequest(
          `http://localhost:3000/api/submissions/FIN-SUB-MH-01/finance/installments/${inst1Id}/proof`
        ),
        { params: { submissionId: 'FIN-SUB-MH-01', installmentId: inst1Id } }
      );
      expect(currentProofRes.status).toBe(200);
      expect(currentProofRes.headers.get('cache-control')).toContain('no-store');
      expect(currentProofRes.headers.get('content-disposition')).toContain('inline');
      const currentProofBytes = Buffer.from(await currentProofRes.arrayBuffer());
      expect(currentProofBytes.equals(VALID_PDF_BYTES_V2)).toBe(true);

      const priorProofRes = await getInstallmentProof(
        new NextRequest(
          `http://localhost:3000/api/submissions/FIN-SUB-MH-01/finance/installments/${inst1Id}/proof?version=1`
        ),
        { params: { submissionId: 'FIN-SUB-MH-01', installmentId: inst1Id } }
      );
      expect(priorProofRes.status).toBe(200);
      const priorProofBytes = Buffer.from(await priorProofRes.arrayBuffer());
      expect(priorProofBytes.equals(VALID_PDF_BYTES)).toBe(true);

      // 8. Void Installment 2 without reason -> 400; with reason -> atomic subtraction & retained node
      const badVoidRes = await patchInstallment(
        new NextRequest(
          `http://localhost:3000/api/submissions/FIN-SUB-MH-01/finance/installments/${inst2Id}`,
          {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'void', expectedVersion: 1, voidReason: '' }),
          }
        ),
        { params: { submissionId: 'FIN-SUB-MH-01', installmentId: inst2Id } }
      );
      expect(badVoidRes.status).toBe(400);

      const goodVoidRes = await patchInstallment(
        new NextRequest(
          `http://localhost:3000/api/submissions/FIN-SUB-MH-01/finance/installments/${inst2Id}`,
          {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              action: 'void',
              expectedVersion: 1,
              voidReason: 'Duplicate upload reversed',
            }),
          }
        ),
        { params: { submissionId: 'FIN-SUB-MH-01', installmentId: inst2Id } }
      );
      expect(goodVoidRes.status).toBe(200);
      const voidJson = await goodVoidRes.json();
      expect(voidJson.data.installment.status).toBe('VOIDED');
      expect(voidJson.data.financeSummary.totalPaid).toBe(7500);
      expect(voidJson.data.financeSummary.remainingAmount).toBe(4500);

      // 9. Authorized ?revealAccount=1 returns full bank A/C & logs FINANCE_ACCOUNT_REVEALED audit event
      const revealRes = await getChildFinanceDetail(
        new NextRequest('http://localhost:3000/api/submissions/FIN-SUB-MH-01/finance?revealAccount=1'),
        { params: { submissionId: 'FIN-SUB-MH-01' } }
      );
      expect(revealRes.status).toBe(200);
      const revealJson = await revealRes.json();
      expect(revealJson.data.bank.fullAccountNumber).toBe('39010022004821');
      expect(securityLogSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          eventType: 'FINANCE_ACCOUNT_REVEALED',
          targetResource: 'FIN-SUB-MH-01',
        })
      );
    });
  });

  // ───────────────────────────────────────────────────────────────────────────
  // 3. INTERACTIVE TIMELINE & LEDGER UI COMPONENT TESTS
  // ───────────────────────────────────────────────────────────────────────────
  describe('ProgramFinanceLedger & ChildFinancialDrawer UI Interactions', () => {
    it('renders Ledger KPIs, formula-neutralized Finance CSV safety, and zero forbidden terminology', () => {
      const sampleRows: FinanceLedgerRow[] = [
        {
          submissionId: 'FIN-1',
          uniqueId: 'MH-PUN-0142',
          childName: '=HYPERLINK("http://evil")',
          state: 'Maharashtra',
          district: 'Pune',
          surveyGrantAmount: 12000,
          requiredAmount: 12000,
          requiredAmountSource: 'SURVEY_GRANT',
          cadence: 'Quarterly',
          totalPaid: 6000,
          remainingAmount: 6000,
          progressPercent: 50,
          installmentCount: 1,
          financeStatus: 'IN_PROGRESS',
          lastInstallmentDate: '2026-11-15',
          bankVerified: true,
          bankName: 'State Bank of India',
          maskedAccountNumber: '•••• 4821',
        },
        {
          submissionId: 'FIN-2',
          uniqueId: 'MH-JAL-0031',
          childName: 'Rohan Verma',
          state: 'Maharashtra',
          district: 'Jalna',
          surveyGrantAmount: 0,
          requiredAmount: 0,
          requiredAmountSource: 'SURVEY_GRANT',
          cadence: 'Quarterly',
          totalPaid: 0,
          remainingAmount: 0,
          progressPercent: 0,
          installmentCount: 0,
          financeStatus: 'BANK_PENDING',
          lastInstallmentDate: null,
          bankVerified: false,
          bankName: '—',
          maskedAccountNumber: '—',
        },
      ];
      const kpis: FinanceLedgerKpis = {
        totalSanctioned: 12000,
        totalDisbursed: 6000,
        disbursedPercent: 50,
        remainingBalance: 6000,
        readyToPayCount: 0,
        totalApprovedCount: 2,
        bankPendingCount: 1,
        inProgressCount: 1,
        fullyPaidCount: 0,
        bankVerifiedWithBalanceCount: 1,
      };

      const onSelectChild = vi.fn();
      const { container } = render(
        <ProgramFinanceLedger
          rows={sampleRows}
          kpis={kpis}
          permissions={{ canWrite: true, canExportCsv: true, isReadOnlyStateView: false }}
          isLoading={false}
          onRefresh={vi.fn()}
          onBackToLinelist={vi.fn()}
          onSelectChild={onSelectChild}
        />
      );

      expect(screen.getByTestId('kpi-total-sanctioned').textContent).toBe('₹12,000');
      expect(screen.getByTestId('kpi-total-disbursed').textContent).toBe('₹6,000');
      expect(screen.getByTestId('kpi-remaining-balance').textContent).toBe('₹6,000');
      expect(screen.getByTestId('export-finance-csv')).toBeInTheDocument();
      expect(screen.getAllByText('Awaiting Bank').length).toBeGreaterThan(0);

      // CSV neutralization check
      expect(sanitizeCsvCell('=HYPERLINK("http://evil")')).toMatch(/^"'=HYPERLINK/);

      // Terminology check: zero "caseworker" / "intake"
      expect(container.textContent || '').not.toMatch(/\b(caseworker|intake)\b/i);
    });

    it('supports expanding inline Edit, canceling without PATCH, saving Edit with Edited badge + history, Void with mandatory reason, and mandatory proof guard', async () => {
      let currentDetail: FinanceSubmissionDetailDTO = {
        submissionId: 'FIN-SUB-MH-01',
        uniqueId: 'MH-PUN-0142',
        childName: 'Aarav Sharma',
        state: 'Maharashtra',
        district: 'Pune',
        surveyGrantAmount: 12000,
        bank: {
          bankVerified: true,
          accountHolderName: 'Sunita Sharma',
          maskedAccountNumber: '•••• 4821',
          ifscCode: 'SBIN0004120',
          bankName: 'State Bank of India',
          branchName: 'Pune',
          passbookPresent: true,
        },
        financeSummary: {
          requiredAmount: 12000,
          requiredAmountSource: 'SURVEY_GRANT',
          cadence: 'Quarterly',
          totalPaid: 6000,
          remainingAmount: 6000,
          installmentCount: 1,
          financeStatus: 'IN_PROGRESS',
          lastInstallmentDate: '2026-11-15',
          bankVerified: true,
        },
        installments: [
          {
            id: 'inst-1',
            submissionId: 'FIN-SUB-MH-01',
            installmentNumber: 1,
            amount: 6000,
            dateOfInstallment: '2026-11-15',
            cadence: 'Quarterly',
            periodLabel: 'Q1',
            paymentMode: 'NEFT',
            utrReference: 'UTR48291044',
            proofGcsUri: 'gcs://cs-p3-childcare-production/finance/FIN-SUB-MH-01/inst-1/q1.pdf',
            proofStorageKey: 'finance/FIN-SUB-MH-01/inst-1/q1.pdf',
            proofMimeType: 'application/pdf',
            proofFileName: 'NEFT_Receipt_Q1.pdf',
            proofSizeBytes: 24500,
            proofSha256: 'abc',
            status: 'ACTIVE',
            version: 1,
            editHistory: [],
            recordedBy: 'admin-anita',
            recordedByName: 'Anita Kulkarni',
            recordedAt: '2026-11-15T10:00:00.000Z',
          },
        ],
        permissions: {
          canWrite: true,
          canRevealAccount: true,
          canExportCsv: true,
        },
      };

      const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = (init?.method || 'GET').toUpperCase();

        if (method === 'GET' && url.includes('/finance')) {
          return new Response(JSON.stringify({ status: 'success', data: currentDetail }), { status: 200 });
        }

        if (method === 'PATCH' && url.includes('/installments/inst-1')) {
          const fd = init?.body as FormData;
          if (fd && typeof (fd as any).get === 'function') {
            const nextAmount = Number(fd.get('amount') || 6000);
            const editReason = String(fd.get('editReason') || '');
            currentDetail = {
              ...currentDetail,
              financeSummary: {
                ...currentDetail.financeSummary,
                totalPaid: nextAmount,
                remainingAmount: 12000 - nextAmount,
              },
              installments: [
                {
                  ...currentDetail.installments[0],
                  amount: nextAmount,
                  version: 2,
                  updatedAt: '2026-12-08T12:00:00.000Z',
                  updatedBy: 'admin-anita',
                  updatedByName: 'Anita Kulkarni',
                  editHistory: [
                    {
                      version: 1,
                      editedAt: '2026-12-08T12:00:00.000Z',
                      editedBy: 'admin-anita',
                      editedByName: 'Anita Kulkarni',
                      reason: editReason,
                      previousValues: {
                        amount: 6000,
                        dateOfInstallment: '2026-11-15',
                        periodLabel: 'Q1',
                        paymentMode: 'NEFT',
                        utrReference: 'UTR48291044',
                      },
                    },
                  ],
                },
              ],
            };
          } else {
            const jsonBody = JSON.parse(String(init?.body || '{}'));
            if (jsonBody.action === 'void') {
              currentDetail = {
                ...currentDetail,
                financeSummary: {
                  ...currentDetail.financeSummary,
                  totalPaid: 0,
                  remainingAmount: 12000,
                  installmentCount: 0,
                  financeStatus: 'READY_TO_PAY',
                },
                installments: [
                  {
                    ...currentDetail.installments[0],
                    status: 'VOIDED',
                    version: 3,
                    voidReason: jsonBody.voidReason,
                    voidedAt: '2026-12-08T12:05:00.000Z',
                    voidedByName: 'Anita Kulkarni',
                  },
                ],
              };
            }
          }
          return new Response(JSON.stringify({ status: 'success', data: currentDetail }), { status: 200 });
        }

        return new Response(JSON.stringify({ status: 'error' }), { status: 404 });
      });

      global.fetch = fetchMock as any;

      const onMutated = vi.fn();
      const { container } = render(
        <ChildFinancialDrawer
          submissionId="FIN-SUB-MH-01"
          isOpen={true}
          onClose={vi.fn()}
          onMutated={onMutated}
        />
      );

      // Wait for timeline node load
      await waitFor(() => expect(screen.getByTestId('timeline-node-inst-1')).toBeInTheDocument());
      expect(container.textContent || '').not.toMatch(/\b(caseworker|intake)\b/i);

      // Click Record New Installment -> submit button MUST stay disabled until mandatory proof is selected
      fireEvent.click(screen.getByTestId('record-new-installment-btn'));
      const saveNewBtn = screen.getByTestId('save-create-installment-btn');
      expect(saveNewBtn).toBeDisabled();

      // Open Edit on Installment 1, then Cancel -> zero PATCH requests made
      fireEvent.click(screen.getByTestId('edit-installment-btn-inst-1'));
      expect(screen.getByTestId('edit-installment-form-inst-1')).toBeInTheDocument();
      fireEvent.click(screen.getByTestId('cancel-edit-installment-btn'));
      expect(screen.queryByTestId('edit-installment-form-inst-1')).not.toBeInTheDocument();
      expect(fetchMock.mock.calls.filter((c) => c[1]?.method === 'PATCH')).toHaveLength(0);

      // Re-open Edit on Installment 1, change amount 6000 -> 6500 & save -> renders Edited badge + history
      fireEvent.click(screen.getByTestId('edit-installment-btn-inst-1'));
      fireEvent.change(screen.getByTestId('edit-installment-amount'), { target: { value: '6500' } });
      fireEvent.change(screen.getByTestId('edit-installment-reason'), {
        target: { value: 'Updated bank clearing total' },
      });
      fireEvent.click(screen.getByTestId('save-edit-installment-btn'));

      await waitFor(() => expect(screen.getByTestId('edited-pill-inst-1')).toBeInTheDocument());
      expect(screen.getByTestId('drawer-total-paid').textContent).toBe('₹6,500');
      expect(onMutated).toHaveBeenCalled();

      // Click Edited badge to view edit history
      fireEvent.click(screen.getByTestId('edited-pill-inst-1'));
      expect(screen.getByTestId('edit-history-panel-inst-1')).toHaveTextContent('Updated bank clearing total');

      // Void Installment 1: Confirm disabled without reason, succeeds with reason
      fireEvent.click(screen.getByTestId('void-installment-btn-inst-1'));
      const confirmVoidBtn = screen.getByTestId('confirm-void-installment-btn');
      expect(confirmVoidBtn).toBeDisabled();
      fireEvent.change(screen.getByTestId('void-reason-input'), {
        target: { value: 'Duplicate entry voided' },
      });
      expect(confirmVoidBtn).not.toBeDisabled();
      fireEvent.click(confirmVoidBtn);

      await waitFor(() => expect(screen.getByTestId('drawer-total-paid').textContent).toBe('₹0'));
      expect(screen.getByText('Voided')).toBeInTheDocument();
    });
  });
});
