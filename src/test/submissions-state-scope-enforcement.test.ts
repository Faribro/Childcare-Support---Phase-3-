import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { NextRequest } from 'next/server';
import * as authorisation from '@/lib/server/authorisation';
import { POST as createSubmission, GET as listSubmissionsHandler } from '@/app/api/submissions/route';
import { GET as getSummaryHandler } from '@/app/api/submissions/summary/route';
import { FirestoreSubmissionAdapter } from '@/lib/server/firestoreSubmissionAdapter';
import { MockSheetStore } from '@/lib/server/mockSheetStore';
import { canonicalSubmissionAdapter } from '@/lib/server/canonicalSubmissionAdapter';
import { createSessionToken, verifySessionToken } from '@/lib/server/sessionService';

describe('State Scope Enforcement (Bug 1 Option A) & Retry Queue Merge Safety', () => {
  const originalFetch = global.fetch;

  const basePayload = {
    uuid: 'b1111111-1111-4111-8111-111111111111',
    clientSubmissionId: 'b1111111-1111-4111-8111-111111111111',
    interviewerName: 'Maharashtra Field Worker',
    demographics: {
      artNumber: 'DL-SOU-071231-01',
      childName: 'Rohan Sharma',
      dob: '2018-04-12',
      gender: 'Male',
      caregiverName: 'Meena Sharma',
      caregiverRelationship: 'Mother',
      contactNumber: '9822055667',
      caregiverPhone: '9822055667',
      state: 'Delhi',
      district: 'South Delhi',
    },
    household: {
      orphanStatus: 'Both parents alive',
      monthlyHouseholdIncome: 5000,
      numberOfSiblings: 1,
    },
    nutrition: {
      heightCm: 105,
      weightKg: 15,
    },
    declaration: {
      consentAcknowledged: true,
      caseworkerName: 'Maharashtra Field Worker',
      declarationDate: '2026-12-07',
    },
  };

  beforeEach(() => {
    MockSheetStore.reset();
    MockSheetStore.seedDefaultRecords();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('1. Blocks with 403 FORBIDDEN_SCOPE when a Maharashtra FIELD_USER submits Delhi', async () => {
    vi.spyOn(authorisation, 'resolveUserAccessScope').mockResolvedValue({
      isVerified: true,
      userId: 'fld_mh_01',
      name: 'Maharashtra Worker',
      role: 'FIELD_USER',
      allowedStates: ['Maharashtra'],
      allowedDistricts: ['Pune'],
      allowedProgrammes: ['*'],
      reason: 'field_user_session',
    });

    const req = new NextRequest('http://localhost:3000/api/submissions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': 'idem-mh-worker-delhi-403',
      },
      body: JSON.stringify(basePayload),
    });

    const res = await createSubmission(req);
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.code).toBe('FORBIDDEN_SCOPE');
    expect(body.submittedState).toBe('Delhi');
    expect(body.allowedStates).toEqual(['Maharashtra']);
  });

  it('2. Allows Maharashtra FIELD_USER submitting Maharashtra (and canonical alias MH)', async () => {
    vi.spyOn(authorisation, 'resolveUserAccessScope').mockResolvedValue({
      isVerified: true,
      userId: 'fld_mh_01',
      name: 'Maharashtra Worker',
      role: 'FIELD_USER',
      allowedStates: ['Maharashtra'],
      allowedDistricts: ['Pune'],
      allowedProgrammes: ['*'],
      reason: 'field_user_session',
    });

    const mhPayload = {
      ...basePayload,
      uuid: 'b2222222-2222-4222-8222-222222222222',
      clientSubmissionId: 'b2222222-2222-4222-8222-222222222222',
      demographics: {
        ...basePayload.demographics,
        artNumber: 'MH-PUN-071231-01',
        state: 'MH',
        district: 'Pune',
      },
    };

    const req = new NextRequest('http://localhost:3000/api/submissions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': 'idem-mh-worker-mh-201',
      },
      body: JSON.stringify(mhPayload),
    });

    const res = await createSubmission(req);
    expect([200, 201]).toContain(res.status);
  });

  it('3. Allows ADMIN (wildcard scope) to submit Delhi', async () => {
    vi.spyOn(authorisation, 'resolveUserAccessScope').mockResolvedValue({
      isVerified: true,
      userId: 'admin_01',
      name: 'Admin User',
      role: 'ADMIN',
      allowedStates: ['*'],
      allowedDistricts: ['*'],
      allowedProgrammes: ['*'],
      reason: 'verified_admin_session',
    });

    const adminPayload = {
      ...basePayload,
      uuid: 'b3333333-3333-4333-8333-333333333333',
      clientSubmissionId: 'b3333333-3333-4333-8333-333333333333',
    };

    const req = new NextRequest('http://localhost:3000/api/submissions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': 'idem-admin-delhi-201',
      },
      body: JSON.stringify(adminPayload),
    });

    const res = await createSubmission(req);
    expect([200, 201]).toContain(res.status);
  });

  it('4. replaySheetsMirrorRetryQueue uses .set(..., { merge: true }) instead of .update() so absent retry docs do not throw 5 NOT_FOUND', async () => {
    const adapter = new FirestoreSubmissionAdapter({
      appEnv: 'development',
      databaseId: '(default)',
    });

    const setCalls: Array<{ docId: string; data: any; options: any }> = [];
    const updateCalls: string[] = [];

    const mockRetryDocRef = (docId: string) => ({
      update: vi.fn(async () => {
        updateCalls.push(docId);
        throw new Error('5 NOT_FOUND: no entity to update');
      }),
      set: vi.fn(async (data: any, options: any) => {
        setCalls.push({ docId, data, options });
      }),
    });

    const mockSubmissionDocRef = () => ({
      get: vi.fn(async () => ({
        exists: true,
        id: 'inline-sub-01',
        data: () => ({ clientSubmissionId: 'inline-sub-01', demographics: { childName: 'Test Child' } }),
      })),
      set: vi.fn(async () => {}),
      update: vi.fn(async () => {}),
    });

    const inlineSubDoc = {
      id: 'inline-sub-01',
      data: () => ({
        id: 'inline-sub-01',
        clientSubmissionId: 'inline-sub-01',
        mirrorStatus: 'PENDING_SHEET_SYNC',
        updatedAt: '2026-12-07T07:06:25.000Z',
        payload: {
          clientSubmissionId: 'inline-sub-01',
          uniqueId: 'MH-PUN-071231-02',
          demographics: { childName: 'Test Child', state: 'Maharashtra', district: 'Pune' },
        },
      }),
    };

    const makeChainQuery = (docs: any[]) => {
      const snap = { empty: docs.length === 0, docs };
      const q: any = {
        where: () => q,
        limit: () => q,
        orderBy: () => q,
        get: async () => snap,
      };
      return q;
    };

    const mockDb = {
      collection: (name: string) => {
        if (name === 'sheets_mirror_retry_queue') {
          return {
            ...makeChainQuery([]),
            doc: (docId: string) => mockRetryDocRef(docId),
          };
        }
        if (name === 'submissions') {
          return {
            ...makeChainQuery([inlineSubDoc]),
            doc: () => mockSubmissionDocRef(),
          };
        }
        return {
          ...makeChainQuery([]),
          doc: () => ({ set: vi.fn(async () => {}) }),
        };
      },
    };

    vi.spyOn(adapter, 'getDb').mockResolvedValue(mockDb as any);
    (adapter as any).gatewayClient = {
      callGateway: vi.fn(async () => ({
        status: 'success',
        statusCode: 200,
        resolvedRow: 42,
      })),
    };

    const result = await adapter.replaySheetsMirrorRetryQueue(10);

    expect(result.processed).toBe(1);
    expect(result.succeeded).toBe(1);
    expect(result.failed).toBe(0);
    expect(updateCalls).toHaveLength(0);
    expect(setCalls).toHaveLength(1);
    expect(setCalls[0].docId).toBe('retry_inline-sub-01');
    expect(setCalls[0].data.status).toBe('SYNCED');
    expect(setCalls[0].options).toEqual({ merge: true });
  });

  it('5. Maharashtra/Beed FIELD_USER keeps JWT allowedDistricts=[Beed] for prefill, sees own Maharashtra/Pune survey, and never sees another worker or Delhi survey', async () => {
    const token = createSessionToken({
      userId: 'fld_mh_beed_01',
      username: 'worker@example.com',
      name: 'Maharashtra Beed Worker',
      role: 'FIELD_USER',
      allowedStates: ['Maharashtra'],
      allowedDistricts: ['Beed'],
    });
    const decoded = verifySessionToken(token);
    expect(decoded?.allowedStates).toEqual(['Maharashtra']);
    expect(decoded?.allowedDistricts).toEqual(['Beed']);

    const mockRecords = [
      {
        id: 'own-mh-pune',
        uniqueId: 'MH-PUN-071231-01',
        authorId: 'fld_mh_beed_01',
        state: 'Maharashtra',
        district: 'Pune',
        childName: 'Own Pune Child',
      },
      {
        id: 'other-mh-beed',
        uniqueId: 'MH-BEE-071231-02',
        authorId: 'fld_mh_other_02',
        state: 'Maharashtra',
        district: 'Beed',
        childName: 'Other Worker Beed Child',
      },
      {
        id: 'other-mh-pune',
        uniqueId: 'MH-PUN-071231-03',
        authorId: 'fld_mh_other_02',
        state: 'Maharashtra',
        district: 'Pune',
        childName: 'Other Worker Pune Child',
      },
      {
        id: 'own-delhi-south',
        uniqueId: 'DL-SOU-071231-01',
        authorId: 'fld_mh_beed_01',
        state: 'Delhi',
        district: 'South Delhi',
        childName: 'Delhi Child',
      },
    ];

    const listSpy = vi.spyOn(canonicalSubmissionAdapter, 'listSubmissions').mockImplementation(async (params) => {
      const filtered = mockRecords.filter((rec) => {
        if (params.state && params.state !== '*' && rec.state.toLowerCase() !== params.state.toLowerCase()) {
          return false;
        }
        if (params.district && params.district !== '*' && rec.district.toLowerCase() !== params.district.toLowerCase()) {
          return false;
        }
        return true;
      });
      return {
        status: 'success',
        statusCode: 200,
        data: {
          records: filtered,
          total: filtered.length,
          nextCursor: null,
        },
        pagination: { totalCount: filtered.length, nextCursor: null, hasMore: false },
      };
    });

    const listReq = new NextRequest('http://localhost:3000/api/submissions?limit=100', {
      headers: { cookie: `evaluation_session_token=${token}` },
    });
    const listRes = await listSubmissionsHandler(listReq);
    expect(listRes.status).toBe(200);
    const listJson = await listRes.json();
    expect(listJson.data.records.map((r: any) => r.uniqueId)).toEqual(['MH-PUN-071231-01']);
    expect(listJson.data.total).toBe(1);
    expect(listSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        state: 'Maharashtra',
        district: undefined,
      })
    );

    const summaryReq = new NextRequest('http://localhost:3000/api/submissions/summary', {
      headers: { cookie: `evaluation_session_token=${token}` },
    });
    const summaryRes = await getSummaryHandler(summaryReq);
    expect(summaryRes.status).toBe(200);
    const summaryJson = await summaryRes.json();
    expect(summaryJson.data.serverConfirmed).toBe(1);
    expect(summaryJson.data.scope.allowedDistricts).toEqual(['Beed']);

    const scope: authorisation.UserAccessScope = {
      userId: 'fld_mh_beed_01',
      name: 'Maharashtra Beed Worker',
      role: 'FIELD_USER',
      allowedStates: ['Maharashtra'],
      allowedDistricts: ['Beed'],
      allowedProgrammes: ['*'],
      isVerified: true,
      reason: 'verified_session_token',
    };

    expect(authorisation.filterRecordsByScope(scope, mockRecords).map((r) => r.uniqueId)).toEqual(['MH-PUN-071231-01']);
    expect(authorisation.evaluateRecordAccess(scope, mockRecords[0]).allowed).toBe(true);
    expect(authorisation.evaluateRecordAccess(scope, mockRecords[1])).toMatchObject({
      allowed: false,
      statusCode: 403,
      code: 'FORBIDDEN_AUTHOR_MISMATCH',
    });
    expect(authorisation.evaluateRecordAccess(scope, mockRecords[3])).toMatchObject({
      allowed: false,
      statusCode: 403,
      code: 'FORBIDDEN_SCOPE',
    });
  });
});
