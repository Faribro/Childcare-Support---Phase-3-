import React from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import * as fs from 'fs';
import * as path from 'path';
import { NextRequest } from 'next/server';
import { FirestoreSubmissionAdapter } from '@/lib/server/firestoreSubmissionAdapter';
import {
  canonicalSubmissionAdapter,
  filterAuthorisedRecord,
  normalizeSubmissionData,
} from '@/lib/server/canonicalSubmissionAdapter';
import { DELETE as deleteAssetRoute } from '@/app/api/submissions/[submissionId]/asset/route';
import { createSessionToken } from '@/lib/server/sessionService';
import { DocumentPreviewThumbnail, DocumentViewerModal } from '@/components/evaluation/DocumentPreviewThumbnail';

let mockQueueRows: any[] = [];
let mockDraftRows: any[] = [];
let mockNextQueueId = 1;
let mockNextDraftId = 1;

vi.mock('@/lib/db/dexieDb', () => ({
  db: {
    transaction: vi.fn(async (_mode: string, _tables: any[], cb: () => Promise<any>) => cb()),
    syncQueue: {
      add: vi.fn(async (item: any) => {
        const id = mockNextQueueId++;
        mockQueueRows.push({ ...item, id });
        return id;
      }),
      get: vi.fn(async (id: number) => {
        const found = mockQueueRows.find((r) => r.id === id);
        return found ? { ...found, payload: found.payload ? { ...found.payload } : undefined } : undefined;
      }),
      update: vi.fn(async (id: number, changes: any) => {
        const item = mockQueueRows.find((r) => r.id === id);
        if (item) {
          Object.assign(item, changes);
          if (changes.payload) item.payload = { ...changes.payload };
        }
      }),
      toArray: vi.fn(async () => mockQueueRows.map((r) => ({ ...r }))),
    },
    drafts: {
      add: vi.fn(async (item: any) => {
        const id = mockNextDraftId++;
        mockDraftRows.push({ ...item, id });
        return id;
      }),
      update: vi.fn(async (id: number, changes: any) => {
        const draft = mockDraftRows.find((d) => d.id === id);
        if (draft) Object.assign(draft, changes);
      }),
      where: vi.fn((field: string) => ({
        equals: (val: any) => ({
          first: async () => {
            const found = mockDraftRows.find((d) => d[field] === val);
            return found ? { ...found } : undefined;
          },
        }),
      })),
      toArray: vi.fn(async () => mockDraftRows.map((d) => ({ ...d }))),
    },
  },
}));

import {
  markSubmitted,
  syncRemoteRevisionLocally,
} from '@/features/submission/submissionQueueRepository';

const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const TINY_PNG_DATA_URL = `data:image/png;base64,${TINY_PNG_BASE64}`;

describe('Realtime Edit, Document Upload/Update/Delete Lifecycle & Sync Fixes', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    mockQueueRows = [];
    mockDraftRows = [];
    mockNextQueueId = 1;
    mockNextDraftId = 1;
  });

  afterEach(() => {
    cleanup();
  });

  describe('1. Dexie Queue Persistence of remoteSubmissionId & version on Ack', () => {
    it('markSubmitted writes remoteSubmissionId, acknowledged, expectedVersion, and strips stale changes onto db.syncQueue as well as db.drafts', async () => {
      const clientUuid = 'a86edea8-022c-499b-a1a8-426cd1d45398';
      const remoteUuid = 'a86edea8-022c-499b-a1a8-426cd1d45398';

      await dbAddQueueAndDraft(clientUuid);

      await markSubmitted(1, clientUuid, {
        remoteSubmissionId: remoteUuid,
        clientSubmissionId: clientUuid,
        version: 2,
        requestId: 'req-ack-2',
        submissionStatus: 'ACCEPTED',
        updatedAt: '2026-12-07T11:20:00Z',
      });

      expect(mockQueueRows[0].status).toBe('synced');
      expect(mockQueueRows[0].remoteSubmissionId).toBe(remoteUuid);
      expect(mockQueueRows[0].expectedVersion).toBe(2);
      expect(mockQueueRows[0].acknowledged).toBe(true);
      expect(mockQueueRows[0].payload.remoteSubmissionId).toBe(remoteUuid);
      expect(mockQueueRows[0].payload.version).toBe(2);
      expect(mockQueueRows[0].payload.revisionNumber).toBe(2);
      expect(mockQueueRows[0].payload.changes).toBeUndefined();

      expect(mockDraftRows[0].syncStatus).toBe('synced');
      expect(mockDraftRows[0].remoteSubmissionId).toBe(remoteUuid);
      expect(mockDraftRows[0].version).toBe(2);
    });

    it('syncRemoteRevisionLocally updates queue & draft version and clears removed document refs across ART & UUID matches', async () => {
      const clientUuid = '11111111-2222-4333-8444-555555555555';
      mockQueueRows.push({
        id: 1,
        submissionUuid: clientUuid,
        status: 'synced',
        expectedVersion: 1,
        payload: {
          uuid: clientUuid,
          demographics: { artNumber: 'MH-JAL-071502-01' },
          marksheetPhotoUrl: '/api/submissions/1111/asset?docType=marksheetPhoto',
        },
      });
      mockDraftRows.push({
        id: 1,
        uuid: clientUuid,
        version: 1,
        demographics: { artNumber: 'MH-JAL-071502-01' },
      });

      await syncRemoteRevisionLocally(['MH-JAL-071502-01'], clientUuid, 3, {
        marksheetPhotoUrl: '',
      });

      expect(mockQueueRows[0].remoteSubmissionId).toBe(clientUuid);
      expect(mockQueueRows[0].expectedVersion).toBe(3);
      expect(mockQueueRows[0].payload.marksheetPhotoUrl).toBe('');
      expect(mockDraftRows[0].version).toBe(3);
      expect(mockDraftRows[0].remoteSubmissionId).toBe(clientUuid);
    });
  });

  describe('2. FirestoreSubmissionAdapter PATCH Document Upload, Replacement & Non-Destructive Removal', () => {
    it('uploads new base64 doc on PATCH, preserves prior objects in assetHistory on clear, and updates hasMarksheet/attachments cleanly', async () => {
      let uploadCount = 0;
      const deleteAttachmentSpy = vi.fn().mockResolvedValue(undefined);
      const mockGcs: any = {
        buildSubmissionObjectKey: vi.fn((subId: string, docType: string, meta: any) => {
          uploadCount += 1;
          return `submissions/${subId}/${docType}/${uploadCount}-${meta.fileName}`;
        }),
        uploadAttachment: vi.fn(async (args: any) => ({
          status: 'STORED_PRIVATE',
          privateUri: `gcs://cs-p3-childcare-production/${args.storageKey}`,
          storageKey: args.storageKey,
          bucketName: 'cs-p3-childcare-production',
          byteSize: args.buffer.length,
          calculatedSha256: `sha-${uploadCount}`,
        })),
        deleteAttachment: deleteAttachmentSpy,
      };

      const adapter = new FirestoreSubmissionAdapter({
        appEnv: 'development',
        databaseId: '(default)',
        storageProvider: 'gcs',
        storageService: mockGcs,
      });

      const subId = 'a86edea8-022c-499b-a1a8-426cd1d45398';
      await adapter.createSubmission({
        payload: {
          uuid: subId,
          clientSubmissionId: subId,
          uniqueId: 'MH-JAL-071502-01',
          interviewerName: 'Worker MH',
          authorId: 'worker-mh@allianceindia.org',
          demographics: {
            artNumber: 'MH-JAL-071502-01',
            childName: 'Aarav',
            state: 'Maharashtra',
            district: 'Jalna',
          },
          educationExpenses: {
            schoolFees: 1000,
            feeReceiptPhotoUrl: TINY_PNG_DATA_URL,
          },
        } as any,
        idempotencyKey: `create-${subId}`,
        requestId: 'req-create-1',
      });

      const v1 = await adapter.getSubmission(subId);
      expect(v1.feeReceiptPhotoUrl).toMatch(/^gcs:\/\/cs-p3-childcare-production\//);
      expect(filterAuthorisedRecord(v1, 'supervisor').hasFeeReceipt).toBe(true);
      expect(filterAuthorisedRecord(v1, 'supervisor').hasMarksheet).toBe(false);

      // Edit 1 (PATCH): Upload a new marksheet in previously empty slot
      const patchAdd = await adapter.updateSubmission({
        submissionId: subId,
        expectedVersion: 1,
        actorId: 'worker-mh@allianceindia.org',
        actorRole: 'FIELD_USER',
        patch: {
          marksheetPhotoUrl: TINY_PNG_DATA_URL,
          schoolFees: 1500,
          editReason: 'Added Previous Marksheet',
        } as any,
        requestId: 'req-patch-add',
      });

      expect(patchAdd.status).toBe('success');
      expect(patchAdd.version).toBe(2);

      const v2 = await adapter.getSubmission(subId);
      expect(v2.hasFeeReceipt).toBe(true);
      expect(v2.hasMarksheet).toBe(true);
      expect(v2.marksheetPhotoUrl).toMatch(/^gcs:\/\/cs-p3-childcare-production\//);
      expect(v2.payload.educationExpenses.schoolFees).toBe(1500);
      expect(v2.payload.educationExpenses.marksheetPhotoUrl).toMatch(/^gcs:\/\/cs-p3-childcare-production\//);
      expect(v2.attachments.some((a: any) => a.docType === 'marksheetPhoto')).toBe(true);

      const scrubbedV2 = filterAuthorisedRecord(v2, 'supervisor');
      expect(JSON.stringify(scrubbedV2)).not.toContain('gcs://');
      expect(scrubbedV2.hasMarksheet).toBe(true);
      expect(scrubbedV2.marksheetPhotoUrl).toBe(`/api/submissions/${encodeURIComponent(subId)}/asset?docType=marksheetPhoto`);

      // Edit 2 (PATCH): Clear/remove marksheet explicitly while preserving GCS object
      const patchRemove = await adapter.updateSubmission({
        submissionId: subId,
        expectedVersion: 2,
        actorId: 'worker-mh@allianceindia.org',
        actorRole: 'FIELD_USER',
        patch: {
          marksheetPhotoUrl: '',
        } as any,
        requestId: 'req-patch-remove',
      });

      expect(patchRemove.status).toBe('success');
      expect(patchRemove.version).toBe(3);
      expect(deleteAttachmentSpy).not.toHaveBeenCalled();

      const v3 = await adapter.getSubmission(subId);
      expect(v3.hasFeeReceipt).toBe(true);
      expect(v3.hasMarksheet).toBe(false);
      expect(v3.attachments.some((a: any) => a.docType === 'marksheetPhoto')).toBe(false);
      expect(v3.assetHistory.some((h: any) => h.docType === 'marksheetPhoto' && h.status === 'REMOVED' && h.previousAssetPreserved)).toBe(true);

      const scrubbedV3 = filterAuthorisedRecord(v3, 'supervisor');
      expect(scrubbedV3.hasMarksheet).toBe(false);
      expect(scrubbedV3.marksheetPhotoUrl).toBeUndefined();

      // Edit 3 (deleteAsset): Non-destructive feeReceipt removal
      const delFee = await adapter.deleteAsset({
        submissionId: subId,
        docType: 'feeReceiptPhoto',
        expectedRevision: 3,
        actorId: 'worker-mh@allianceindia.org',
        actorRole: 'FIELD_USER',
        requestId: 'req-del-fee',
      });
      expect(delFee.status).toBe('success');
      expect(delFee.version).toBe(4);
      expect(deleteAttachmentSpy).not.toHaveBeenCalled();

      const auditEvents = await adapter.getSubmissionAuditEvents(subId, 'MH-JAL-071502-01');
      expect(auditEvents.some((e) => e.eventType === 'DOCUMENT_REPLACED')).toBe(true);
      expect(auditEvents.some((e) => e.eventType === 'DOCUMENT_REMOVED')).toBe(true);
    });
  });

  describe('3. DELETE /api/submissions/[submissionId]/asset Authorization & Lock Rules', () => {
    it('enforces auth, state isolation, post-approval locks, and author pre-approval removal', async () => {
      vi.spyOn(canonicalSubmissionAdapter, 'getSubmission').mockResolvedValue({
        status: 'success',
        statusCode: 200,
        version: 2,
        data: {
          id: 'SUB-DEL-01',
          uniqueId: 'MH-JAL-DEL-01',
          state: 'Maharashtra',
          district: 'Jalna',
          authorId: 'worker-mh@allianceindia.org',
          isApproved: false,
          version: 2,
        },
      } as any);

      const delSpy = vi.spyOn(canonicalSubmissionAdapter, 'deleteAsset').mockResolvedValue({
        status: 'success',
        statusCode: 200,
        remoteSubmissionId: 'SUB-DEL-01',
        uniqueId: 'MH-JAL-DEL-01',
        docType: 'marksheetPhoto',
        version: 3,
        revisionNumber: 3,
        updatedAt: '2026-12-07T11:30:00Z',
      } as any);

      // Unauthenticated -> 401
      const unauthReq = new NextRequest('http://localhost:3000/api/submissions/SUB-DEL-01/asset?docType=marksheetPhoto', {
        method: 'DELETE',
        headers: { 'x-test-unauthenticated': 'true' },
      });
      expect((await deleteAssetRoute(unauthReq, { params: { submissionId: 'SUB-DEL-01' } })).status).toBe(401);

      // Cross-state reviewer -> 403
      const dlToken = createSessionToken({
        userId: 'rev-dl',
        name: 'DL Reviewer',
        role: 'STATE_REVIEWER',
        allowedStates: ['Delhi'],
        allowedDistricts: ['*'],
        canEdit: true,
      });
      const crossReq = new NextRequest('http://localhost:3000/api/submissions/SUB-DEL-01/asset?docType=marksheetPhoto', {
        method: 'DELETE',
        headers: { Cookie: `evaluation_session_token=${dlToken}` },
      });
      expect((await deleteAssetRoute(crossReq, { params: { submissionId: 'SUB-DEL-01' } })).status).toBe(403);

      // Matching author pre-approval -> 200
      const fwToken = createSessionToken({
        userId: 'worker-mh@allianceindia.org',
        name: 'Worker MH',
        role: 'FIELD_USER',
        allowedStates: ['Maharashtra'],
        allowedDistricts: ['Jalna'],
      });
      const fwReq = new NextRequest('http://localhost:3000/api/submissions/SUB-DEL-01/asset?docType=marksheetPhoto', {
        method: 'DELETE',
        headers: {
          'Content-Type': 'application/json',
          Cookie: `evaluation_session_token=${fwToken}`,
        },
        body: JSON.stringify({ docType: 'marksheetPhoto', expectedRevision: 2 }),
      });
      const okRes = await deleteAssetRoute(fwReq, { params: { submissionId: 'SUB-DEL-01' } });
      expect(okRes.status).toBe(200);
      expect(okRes.headers.get('Cache-Control')).toContain('no-store');
      expect(delSpy).toHaveBeenCalledWith(expect.objectContaining({
        submissionId: 'SUB-DEL-01',
        docType: 'marksheetPhoto',
        expectedRevision: 2,
      }));
    });
  });

  describe('4. DocumentViewerModal Remove Trigger & Realtime Config Contracts', () => {
    it('supports confirmed in-modal document removal via onDelete when canEdit is true', async () => {
      const onDelete = vi.fn().mockResolvedValue(undefined);
      const onClose = vi.fn();

      render(
        React.createElement(DocumentViewerModal, {
          isOpen: true,
          title: 'Academic Marksheet',
          url: TINY_PNG_DATA_URL,
          inlineUrl: TINY_PNG_DATA_URL,
          canEdit: true,
          onDelete,
          onClose,
        })
      );

      fireEvent.click(screen.getByRole('button', { name: /remove document/i }));
      expect(screen.getByText(/Remove this uploaded document from the record/i)).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: /confirm remove/i }));

      await waitFor(() => {
        expect(onDelete).toHaveBeenCalledTimes(1);
        expect(onClose).toHaveBeenCalledTimes(1);
      });
    });

    it('wires 5s realtime polling across State Evaluation, Record Detail, and Field Sync', () => {
      const readModelSrc = fs.readFileSync(
        path.resolve(process.cwd(), 'src/lib/read-model/supervisorReadModel.ts'),
        'utf8'
      );
      expect(readModelSrc).toContain('SUCCESS_POLL_INTERVAL_MS = 5000');
      expect(readModelSrc).toContain('child_nutrition:submission_deleted');
      expect(readModelSrc).toContain('child_nutrition:doc_uploaded');

      const detailPageSrc = fs.readFileSync(
        path.resolve(process.cwd(), 'src/app/assessment/record/[submissionId]/page.tsx'),
        'utf8'
      );
      expect(detailPageSrc).toContain('useSmartRealtimeRefresh');
      expect(detailPageSrc).toContain('intervalMs: 5000');
      expect(detailPageSrc).toContain("cache: 'no-store'");
      expect(detailPageSrc).toContain('setAuthBlocked(true)');

      const editPageSrc = fs.readFileSync(
        path.resolve(process.cwd(), 'src/app/assessment/record/[submissionId]/edit/page.tsx'),
        'utf8'
      );
      expect(editPageSrc).toContain('isLocallyMarkedSynced');
      expect(editPageSrc).toContain("broadcastRealtimeUpdate('child_nutrition:record_synced')");
      expect(editPageSrc).toContain('formData.marksheetPhotoUrl !== undefined');
      expect(editPageSrc).toContain('const secondaryBase = preferServer ? null : remoteRecord;');
      expect(editPageSrc).toContain('!preferServer ? localRecord?.educationExpenses?.marksheetPhotoUrl');

      expect(detailPageSrc).not.toContain('View Receipt');
      expect(detailPageSrc).not.toContain('/receipt');
      expect(detailPageSrc).toContain('refreshToken={`${version}:${docRefreshToken}`}');
    });

    it('keeps updated_at deterministic on camelCase Firestore records and prevents thumbnail loading flicker on refreshToken updates', async () => {
      const normalized = normalizeSubmissionData(
        {
          id: 'sub-stable-ts',
          art_number: 'MH-JAL-071502-01',
          updatedAt: '2026-12-07T09:30:00.000Z',
          submissionTime: '2026-12-07T08:00:00.000Z',
          hasFeeReceipt: true,
        },
        'sub-stable-ts'
      );
      const filtered = filterAuthorisedRecord(normalized, 'supervisor');
      expect(filtered.updated_at).toBe('2026-12-07T09:30:00.000Z');
      expect(filtered.created_at).toBe('2026-12-07T08:00:00.000Z');

      const blob = new Blob([Uint8Array.from([137, 80, 78, 71])], { type: 'image/png' });
      const origCreateObjUrl = URL.createObjectURL;
      const origRevokeObjUrl = URL.revokeObjectURL;
      let blobCounter = 0;
      URL.createObjectURL = vi.fn(() => `blob:test-preview-${++blobCounter}`);
      URL.revokeObjectURL = vi.fn();

      const fetchMock = vi.fn(async () => new Response(blob, {
        status: 200,
        headers: { 'Content-Type': 'image/png' },
      }));
      vi.stubGlobal('fetch', fetchMock);

      try {
        const { rerender } = render(
          React.createElement(DocumentPreviewThumbnail, {
            title: 'School Fee Receipt',
            assetUrl: '/api/submissions/sub-stable-ts/asset?docType=feeReceiptPhoto',
            refreshToken: '1:0',
            onPreview: vi.fn(),
          })
        );

        await waitFor(() => {
          expect(screen.getByRole('img', { name: 'School Fee Receipt' })).toBeTruthy();
        });
        expect(fetchMock).toHaveBeenCalledTimes(1);

        // Re-render with same refreshToken: must NOT re-fetch or show loading spinner
        rerender(
          React.createElement(DocumentPreviewThumbnail, {
            title: 'School Fee Receipt',
            assetUrl: '/api/submissions/sub-stable-ts/asset?docType=feeReceiptPhoto',
            refreshToken: '1:0',
            onPreview: vi.fn(),
          })
        );
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(screen.queryByText(/Loading preview/i)).toBeNull();

        // Bump refreshToken (simulating document replacement): must keep image visible without flashing Loading preview
        rerender(
          React.createElement(DocumentPreviewThumbnail, {
            title: 'School Fee Receipt',
            assetUrl: '/api/submissions/sub-stable-ts/asset?docType=feeReceiptPhoto',
            refreshToken: '2:1',
            onPreview: vi.fn(),
          })
        );
        expect(screen.queryByText(/Loading preview/i)).toBeNull();
        expect(screen.getByRole('img', { name: 'School Fee Receipt' })).toBeTruthy();

        await waitFor(() => {
          expect(fetchMock).toHaveBeenCalledTimes(2);
        });
        expect(screen.queryByText(/Loading preview/i)).toBeNull();
      } finally {
        vi.unstubAllGlobals();
        URL.createObjectURL = origCreateObjUrl;
        URL.revokeObjectURL = origRevokeObjUrl;
      }
    });
  });
});

async function dbAddQueueAndDraft(uuid: string) {
  mockQueueRows.push({
    id: mockNextQueueId++,
    submissionUuid: uuid,
    status: 'queued',
    expectedVersion: 1,
    payload: {
      uuid,
      clientSubmissionId: uuid,
      changes: { schoolFees: 1500 },
    },
  });
  mockDraftRows.push({
    id: mockNextDraftId++,
    uuid,
    clientSubmissionId: uuid,
    syncStatus: 'queued',
    version: 1,
  });
}
