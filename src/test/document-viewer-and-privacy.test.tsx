import React from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { NextRequest } from 'next/server';
import {
  canonicalSubmissionAdapter,
  filterAuthorisedRecord,
} from '@/lib/server/canonicalSubmissionAdapter';
import { MockSheetStore } from '@/lib/server/mockSheetStore';
import { isAttachmentPresent } from '@/lib/read-model/beneficiaryReadiness';
import { GET as getSubmissionsRoute } from '@/app/api/submissions/route';
import { GET as getSubmissionDetailRoute } from '@/app/api/submissions/[submissionId]/route';
import {
  GET as getAssetRoute,
  PUT as putAssetRoute,
} from '@/app/api/submissions/[submissionId]/asset/route';
import { GET as getHistoryRoute } from '@/app/api/submissions/[submissionId]/history/route';
import { createSessionToken } from '@/lib/server/sessionService';
import {
  DocumentViewerModal,
} from '@/components/evaluation/DocumentPreviewThumbnail';
import { SubmissionViewModal } from '@/components/sync/SubmissionViewModal';

const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const TINY_PNG_DATA_URL = `data:image/png;base64,${TINY_PNG_BASE64}`;

describe('Document Viewer, Private Storage Sanitization & Approval Replacement Locks', () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    cleanup();
    global.fetch = originalFetch;
  });

  describe('1. Zero Leakage of gcs://, bucketName, storageKey, and cellFormula across APIs & Read Models', () => {
    const rawLeakingRecord = {
      id: 'SUB-LEAK-001',
      uniqueId: 'MH-PUN-091200-01',
      remoteSubmissionId: 'SUB-LEAK-001',
      state: 'Maharashtra',
      district: 'Pune',
      createdBy: 'worker-mh@allianceindia.org',
      feeReceiptPhotoUrl: 'gcs://cs-p3-childcare-production/submissions/SUB-LEAK-001/feeReceiptPhoto/receipt.jpg',
      passbookPhotoUrl: 'gs://cs-p3-childcare-production/submissions/SUB-LEAK-001/passbookPhoto/passbook.png',
      signatureDataUrl: 'asset://bucket/sig.png',
      '64\nSchool Fee Receipt Link': '=HYPERLINK("gcs://cs-p3-childcare-production/submissions/SUB-LEAK-001/feeReceiptPhoto/receipt.jpg", "View")',
      bucketName: 'cs-p3-childcare-production',
      storageKey: 'submissions/SUB-LEAK-001/feeReceiptPhoto/receipt.jpg',
      storagePath: 'submissions/SUB-LEAK-001/feeReceiptPhoto/receipt.jpg',
      gcsUri: 'gcs://cs-p3-childcare-production/submissions/SUB-LEAK-001/feeReceiptPhoto/receipt.jpg',
      cellFormula: '=HYPERLINK("gcs://cs-p3-childcare-production/file.jpg", "View")',
      driveCellFormula: '=HYPERLINK("gcs://cs-p3-childcare-production/file.jpg", "View")',
      bankingAndKyc: {
        passbookPhotoUrl: 'gcs://cs-p3-childcare-production/submissions/SUB-LEAK-001/passbookPhoto/passbook.png',
        bankAccountNumber: '123456789012',
      },
      educationExpenses: {
        feeReceiptPhotoUrl: 'gcs://cs-p3-childcare-production/submissions/SUB-LEAK-001/feeReceiptPhoto/receipt.jpg',
      },
      payload: {
        educationExpenses: {
          feeReceiptPhotoUrl: 'gcs://cs-p3-childcare-production/submissions/SUB-LEAK-001/feeReceiptPhoto/receipt.jpg',
        },
        bucketName: 'cs-p3-childcare-production',
      },
      raw_payload: {
        caregiverConsent: {
          signatureDataUrl: 'gcs://cs-p3-childcare-production/submissions/SUB-LEAK-001/caregiverSignature/sig.png',
        },
      },
      attachments: [
        {
          docType: 'feeReceiptPhoto',
          bucketName: 'cs-p3-childcare-production',
          storageKey: 'submissions/SUB-LEAK-001/feeReceiptPhoto/receipt.jpg',
          gcsUri: 'gcs://cs-p3-childcare-production/submissions/SUB-LEAK-001/feeReceiptPhoto/receipt.jpg',
          cellFormula: '=HYPERLINK("gcs://...", "View")',
          url: 'gcs://cs-p3-childcare-production/submissions/SUB-LEAK-001/feeReceiptPhoto/receipt.jpg',
        },
      ],
      assetHistory: [
        {
          docType: 'feeReceiptPhoto',
          bucketName: 'cs-p3-childcare-production',
          storageKey: 'submissions/SUB-LEAK-001/feeReceiptPhoto/v1.jpg',
          gcsUri: 'gcs://cs-p3-childcare-production/submissions/SUB-LEAK-001/feeReceiptPhoto/v1.jpg',
          previousGcsUri: 'gcs://cs-p3-childcare-production/submissions/SUB-LEAK-001/feeReceiptPhoto/v0.jpg',
          cellFormula: '=HYPERLINK("gcs://...", "Old")',
          status: 'SUPERSEDED',
        },
      ],
    };

    it('scrubs all gcs://, gs://, bucketName, storageKey, and cellFormula for BOTH caseworker and supervisor roles', () => {
      for (const role of ['caseworker', 'supervisor', 'auditor'] as const) {
        const sanitized = filterAuthorisedRecord(rawLeakingRecord, role);
        const serialized = JSON.stringify(sanitized);

        expect(serialized).not.toContain('gcs://');
        expect(serialized).not.toContain('gs://');
        expect(serialized).not.toContain('asset://');
        expect(serialized).not.toContain('cs-p3-childcare-production');
        expect(serialized).not.toContain('bucketName');
        expect(serialized).not.toContain('storageKey');
        expect(serialized).not.toContain('cellFormula');
        expect(serialized).not.toContain('=HYPERLINK');

        expect(sanitized.feeReceiptPhotoUrl).toBe('/api/submissions/SUB-LEAK-001/asset?docType=feeReceiptPhoto');
        expect(sanitized.educationExpenses?.feeReceiptPhotoUrl).toBe('/api/submissions/SUB-LEAK-001/asset?docType=feeReceiptPhoto');
        expect(sanitized.bankingAndKyc?.passbookPhotoUrl).toBe('/api/submissions/SUB-LEAK-001/asset?docType=passbookPhoto');
        expect(sanitized.hasFeeReceipt).toBe(true);
        expect(sanitized.hasPassbook).toBe(true);
        expect(sanitized.hasSignature).toBe(true);
      }
    });

    it('never honors client-supplied includeRawStorageRefs query params on GET /api/submissions or GET /api/submissions/[id]', async () => {
      vi.spyOn(canonicalSubmissionAdapter, 'listSubmissions').mockResolvedValueOnce({
        status: 'success',
        records: [rawLeakingRecord],
        total: 1,
        source: 'firestore',
      } as any);
      vi.spyOn(canonicalSubmissionAdapter, 'getSubmission').mockResolvedValueOnce({
        status: 'success',
        statusCode: 200,
        version: 1,
        data: filterAuthorisedRecord(rawLeakingRecord, 'supervisor'),
      } as any);

      const adminToken = createSessionToken({
        userId: 'admin-test',
        name: 'Admin',
        role: 'ADMIN',
        allowedStates: ['*'],
        allowedDistricts: ['*'],
      });

      const listReq = new NextRequest('http://localhost:3000/api/submissions?includeRawStorageRefs=true', {
        headers: { Cookie: `evaluation_session_token=${adminToken}` },
      });
      const listRes = await getSubmissionsRoute(listReq);
      expect(listRes.status).toBe(200);
      const listBody = await listRes.text();
      expect(listBody).not.toContain('gcs://');
      expect(listBody).not.toContain('cs-p3-childcare-production');

      const detailReq = new NextRequest('http://localhost:3000/api/submissions/SUB-LEAK-001?includeRawStorageRefs=1', {
        headers: { Cookie: `evaluation_session_token=${adminToken}` },
      });
      const detailRes = await getSubmissionDetailRoute(detailReq, { params: { submissionId: 'SUB-LEAK-001' } });
      expect(detailRes.status).toBe(200);
      const detailBody = await detailRes.text();
      expect(detailBody).not.toContain('gcs://');
      expect(detailBody).not.toContain('cs-p3-childcare-production');
    });

    it('isAttachmentPresent recognizes gcs://, gs://, and internal /api/submissions/ proxy paths', () => {
      expect(isAttachmentPresent('gcs://cs-p3-childcare-production/submissions/abc/feeReceiptPhoto/f.jpg')).toBe(true);
      expect(isAttachmentPresent('gs://bucket/file.png')).toBe(true);
      expect(isAttachmentPresent('/api/submissions/abc/asset?docType=feeReceiptPhoto')).toBe(true);
      expect(isAttachmentPresent('Restricted Document')).toBe(false);
      expect(isAttachmentPresent('Pending')).toBe(false);
      expect(isAttachmentPresent('')).toBe(false);
    });
  });

  describe('2. Asset Route RBAC, ?download=1 Headers, Approval Locks, and Non-Deletion Audit Trail', () => {
    const baseRecord = {
      id: 'SUB-ASSET-01',
      uniqueId: 'MH-PUN-091200-02',
      remoteSubmissionId: 'SUB-ASSET-01',
      version: 2,
      revisionNumber: 2,
      isApproved: false,
      state: 'Maharashtra',
      district: 'Pune',
      authorId: 'worker-mh@allianceindia.org',
      createdBy: 'worker-mh@allianceindia.org',
      demographics: {
        childName: 'Meera Patil',
        state: 'Maharashtra',
        district: 'Pune',
      },
      educationExpenses: {
        feeReceiptPhotoUrl: TINY_PNG_DATA_URL,
      },
      bankingAndKyc: {
        passbookPhotoUrl: TINY_PNG_DATA_URL,
      },
    };

    it('enforces auth (401), author FIELD_USER (200), matching STATE_REVIEWER (200), and cross-state STATE_REVIEWER (403) on GET /asset', async () => {
      const getSpy = vi.spyOn(canonicalSubmissionAdapter, 'getSubmission').mockResolvedValue({
        status: 'success',
        statusCode: 200,
        version: 2,
        data: baseRecord,
      } as any);

      // Unauthenticated -> 401
      const anonReq = new NextRequest('http://localhost:3000/api/submissions/SUB-ASSET-01/asset?docType=feeReceiptPhoto', {
        headers: { 'x-test-unauthenticated': 'true' },
      });
      const anonRes = await getAssetRoute(anonReq, { params: { submissionId: 'SUB-ASSET-01' } });
      expect(anonRes.status).toBe(401);

      // Author FIELD_USER -> 200 inline + SAMEORIGIN
      const authorToken = createSessionToken({
        userId: 'worker-mh@allianceindia.org',
        name: 'Worker MH',
        role: 'FIELD_USER',
        allowedStates: ['Maharashtra'],
        allowedDistricts: ['Pune'],
      });
      const authorReq = new NextRequest(
        'http://localhost:3000/api/submissions/SUB-ASSET-01/asset?docType=feeReceiptPhoto',
        { headers: { Cookie: `evaluation_session_token=${authorToken}` } }
      );
      const authorRes = await getAssetRoute(authorReq, { params: { submissionId: 'SUB-ASSET-01' } });
      expect(authorRes.status).toBe(200);
      expect(authorRes.headers.get('Content-Type')).toBe('image/png');
      expect(authorRes.headers.get('Content-Disposition')).toContain('inline;');
      expect(authorRes.headers.get('X-Frame-Options')).toBe('SAMEORIGIN');

      // Author download=1 -> Content-Disposition: attachment
      const dlReq = new NextRequest(
        'http://localhost:3000/api/submissions/SUB-ASSET-01/asset?docType=feeReceiptPhoto&download=1',
        { headers: { Cookie: `evaluation_session_token=${authorToken}` } }
      );
      const dlRes = await getAssetRoute(dlReq, { params: { submissionId: 'SUB-ASSET-01' } });
      expect(dlRes.status).toBe(200);
      expect(dlRes.headers.get('Content-Disposition')).toContain('attachment; filename="feeReceiptPhoto.png"');

      // Matching-state STATE_REVIEWER -> 200
      const mhReviewerToken = createSessionToken({
        userId: 'rev-mh',
        name: 'MH Reviewer',
        role: 'STATE_REVIEWER',
        allowedStates: ['Maharashtra'],
        allowedDistricts: ['*'],
      });
      const mhReq = new NextRequest(
        'http://localhost:3000/api/submissions/SUB-ASSET-01/asset?docType=feeReceiptPhoto',
        { headers: { Cookie: `evaluation_session_token=${mhReviewerToken}` } }
      );
      const mhRes = await getAssetRoute(mhReq, { params: { submissionId: 'SUB-ASSET-01' } });
      expect(mhRes.status).toBe(200);

      // Other-state STATE_REVIEWER -> 403
      const dlReviewerToken = createSessionToken({
        userId: 'rev-dl',
        name: 'DL Reviewer',
        role: 'STATE_REVIEWER',
        allowedStates: ['Delhi'],
        allowedDistricts: ['*'],
      });
      const crossReq = new NextRequest(
        'http://localhost:3000/api/submissions/SUB-ASSET-01/asset?docType=feeReceiptPhoto',
        { headers: { Cookie: `evaluation_session_token=${dlReviewerToken}` } }
      );
      const crossRes = await getAssetRoute(crossReq, { params: { submissionId: 'SUB-ASSET-01' } });
      expect(crossRes.status).toBe(403);

      // Server-internal lookup flag must have been used strictly inside route
      expect(getSpy).toHaveBeenCalledWith('SUB-ASSET-01', 'caseworker', { includeRawStorageRefs: true });
    });

    it('blocks approved feeReceipt replacement for STATE_REVIEWER and FIELD_USER, keeps passbook open for FIELD_USER, allows ADMIN/LEADERSHIP, and preserves assetHistory + audit log', async () => {
      const approvedRecord = {
        ...baseRecord,
        isApproved: true,
        approvedAllianceIndia: 'APPROVED',
        version: 3,
      };
      vi.spyOn(canonicalSubmissionAdapter, 'getSubmission').mockResolvedValue({
        status: 'success',
        statusCode: 200,
        version: 3,
        data: approvedRecord,
      } as any);
      const replaceSpy = vi.spyOn(canonicalSubmissionAdapter, 'replaceAsset').mockResolvedValue({
        status: 'success',
        statusCode: 200,
        newRevision: 4,
        previousFileId: 'prev-asset-ref',
        oldAssetStatus: 'SUPERSEDED',
        assetUrl: '/api/submissions/SUB-ASSET-01/asset?docType=feeReceiptPhoto',
        message: 'Document replaced successfully.',
      } as any);

      // STATE_REVIEWER (even with canEdit) blocked after approval
      const revToken = createSessionToken({
        userId: 'rev-mh',
        name: 'MH Reviewer',
        role: 'STATE_REVIEWER',
        allowedStates: ['Maharashtra'],
        allowedDistricts: ['*'],
        canEdit: true,
      });
      const revPutReq = new NextRequest('http://localhost:3000/api/submissions/SUB-ASSET-01/asset', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Cookie: `evaluation_session_token=${revToken}` },
        body: JSON.stringify({ docType: 'feeReceiptPhoto', fileData: TINY_PNG_DATA_URL, expectedRevision: 3 }),
      });
      const revPutRes = await putAssetRoute(revPutReq, { params: { submissionId: 'SUB-ASSET-01' } });
      expect(revPutRes.status).toBe(403);
      expect((await revPutRes.json()).code).toBe('RECORD_LOCKED_APPROVED');

      // FIELD_USER blocked on feeReceiptPhoto after approval
      const fwToken = createSessionToken({
        userId: 'worker-mh@allianceindia.org',
        name: 'Worker MH',
        role: 'FIELD_USER',
        allowedStates: ['Maharashtra'],
        allowedDistricts: ['Pune'],
      });
      const fwFeeReq = new NextRequest('http://localhost:3000/api/submissions/SUB-ASSET-01/asset', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Cookie: `evaluation_session_token=${fwToken}` },
        body: JSON.stringify({ docType: 'feeReceiptPhoto', fileData: TINY_PNG_DATA_URL, expectedRevision: 3 }),
      });
      const fwFeeRes = await putAssetRoute(fwFeeReq, { params: { submissionId: 'SUB-ASSET-01' } });
      expect(fwFeeRes.status).toBe(403);

      // FIELD_USER allowed on passbookPhoto even after approval
      const fwPassReq = new NextRequest('http://localhost:3000/api/submissions/SUB-ASSET-01/asset', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Cookie: `evaluation_session_token=${fwToken}` },
        body: JSON.stringify({ docType: 'passbookPhoto', fileData: TINY_PNG_DATA_URL, expectedRevision: 3 }),
      });
      const fwPassRes = await putAssetRoute(fwPassReq, { params: { submissionId: 'SUB-ASSET-01' } });
      expect(fwPassRes.status).toBe(200);
      const fwPassJson = await fwPassRes.json();
      expect(fwPassJson.gcsUri).toBeUndefined();
      expect(fwPassJson.cellFormula).toBeUndefined();
      expect(fwPassJson.assetUrl).toContain('/api/submissions/SUB-ASSET-01/asset');

      // LEADERSHIP allowed on child/education doc after approval
      const leadToken = createSessionToken({
        userId: 'lead-01',
        name: 'Leader',
        role: 'LEADERSHIP',
        allowedStates: ['*'],
        allowedDistricts: ['*'],
      });
      const leadReq = new NextRequest('http://localhost:3000/api/submissions/SUB-ASSET-01/asset', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Cookie: `evaluation_session_token=${leadToken}` },
        body: JSON.stringify({ docType: 'feeReceiptPhoto', fileData: TINY_PNG_DATA_URL, expectedRevision: 3 }),
      });
      const leadRes = await putAssetRoute(leadReq, { params: { submissionId: 'SUB-ASSET-01' } });
      expect(leadRes.status).toBe(200);
      expect(replaceSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          actorId: 'lead-01',
          actorRole: 'LEADERSHIP',
          docType: 'feeReceiptPhoto',
        })
      );

      // History endpoint never exposes gcs:// or bucketName
      vi.spyOn(canonicalSubmissionAdapter, 'getSubmissionAuditHistory').mockResolvedValueOnce([
        {
          eventType: 'DOCUMENT_REPLACED',
          docType: 'feeReceiptPhoto',
          status: 'SUPERSEDED',
          actorId: 'lead-01',
          timestamp: '2026-12-07T10:00:00Z',
        },
      ]);
      vi.spyOn(MockSheetStore, 'getHistory').mockReturnValueOnce([
        {
          docType: 'feeReceiptPhoto',
          status: 'SUPERSEDED',
          gcsUri: 'gcs://cs-p3-childcare-production/old.jpg',
          bucketName: 'cs-p3-childcare-production',
          storageKey: 'old.jpg',
        },
      ] as any);
      const histReq = new NextRequest('http://localhost:3000/api/submissions/SUB-ASSET-01/history', {
        headers: { Cookie: `evaluation_session_token=${leadToken}` },
      });
      const histRes = await getHistoryRoute(histReq, { params: { submissionId: 'SUB-ASSET-01' } });
      expect(histRes.status).toBe(200);
      const histText = await histRes.text();
      expect(histText).not.toContain('gcs://');
      expect(histText).not.toContain('cs-p3-childcare-production');
      expect(histText).not.toContain('storageKey');
    });
  });

  describe('3. Same-Window Viewer Modal (Download, Pencil, Esc, Retry) & Sync Modal', () => {
    it('supports Download, Pencil button, Escape dismissal, and Retry error recovery in DocumentViewerModal & DocumentPreviewThumbnail', async () => {
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ code: 'STORAGE_RETRIEVAL_FAILED', message: 'Temporary error' }), {
            status: 502,
            headers: { 'Content-Type': 'application/json' },
          })
        )
        .mockResolvedValueOnce(
          new Response(Uint8Array.from(Buffer.from(TINY_PNG_BASE64, 'base64')), {
            status: 200,
            headers: { 'Content-Type': 'image/png' },
          })
        )
        .mockResolvedValueOnce(
          new Response(Uint8Array.from(Buffer.from(TINY_PNG_BASE64, 'base64')), {
            status: 200,
            headers: { 'Content-Type': 'image/png' },
          })
        );
      global.fetch = fetchMock as any;

      const onClose = vi.fn();
      const onReplace = vi.fn(async () => {});

      render(
        React.createElement(DocumentViewerModal, {
          isOpen: true,
          title: 'School Fee Receipt',
          url: '/api/submissions/sub-99/asset?docType=feeReceiptPhoto',
          canEdit: true,
          onReplace,
          onClose,
        })
      );

      // Initial fetch fails -> Retry appears -> click Retry -> loads image!
      await waitFor(() => {
        expect(screen.getByRole('button', { name: /retry/i })).toBeDefined();
      });
      fireEvent.click(screen.getByRole('button', { name: /retry/i }));
      await waitFor(() => {
        expect(screen.getByRole('img', { name: /school fee receipt/i })).toBeDefined();
      });

      // Download & Pencil & Close touch targets have min-h-[44px]
      const downloadBtn = screen.getByRole('button', { name: /download document/i });
      const pencilBtn = screen.getByRole('button', { name: /edit or replace document/i });
      expect(downloadBtn.className).toContain('min-h-[44px]');
      expect(pencilBtn.className).toContain('min-h-[44px]');

      // Click Download -> calls ?download=1 endpoint
      if (!URL.createObjectURL) {
        Object.defineProperty(URL, 'createObjectURL', { value: vi.fn(() => 'blob:mock'), configurable: true });
      }
      if (!URL.revokeObjectURL) {
        Object.defineProperty(URL, 'revokeObjectURL', { value: vi.fn(), configurable: true });
      }
      fireEvent.click(downloadBtn);
      await waitFor(() => {
        expect(fetchMock).toHaveBeenCalledWith(
          '/api/submissions/sub-99/asset?docType=feeReceiptPhoto&download=1',
          expect.any(Object)
        );
      });

      // Escape dismisses modal
      fireEvent.keyDown(window, { key: 'Escape' });
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('renders same-window DocumentPreviewThumbnail in SubmissionViewModal with zero target="_blank" or gcs:// leaks', async () => {
      global.fetch = vi.fn().mockResolvedValue(
        new Response(Uint8Array.from(Buffer.from(TINY_PNG_BASE64, 'base64')), {
          status: 200,
          headers: { 'Content-Type': 'image/png' },
        })
      ) as any;

      const { container } = render(
        React.createElement(SubmissionViewModal, {
          item: {
            id: 'a86edea8-022c-499b-a1a8-426cd1d45398',
            childName: 'Rohan',
            feeReceiptPhotoUrl: 'gcs://cs-p3-childcare-production/submissions/a86/feeReceiptPhoto/r.jpg',
          },
          onClose: vi.fn(),
        })
      );

      expect(container.innerHTML).not.toContain('gcs://');
      expect(container.querySelector('a[target="_blank"]')).toBeNull();
      await waitFor(() => {
        expect(screen.getByRole('button', { name: /preview fee receipt proof/i })).toBeDefined();
      });
    });
  });
});
