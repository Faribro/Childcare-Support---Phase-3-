import React from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, act, fireEvent, waitFor } from '@testing-library/react';
import { NextRequest } from 'next/server';
import {
  MemoryOnboardingStore,
  setOnboardingStoreForTesting,
} from '@/lib/server/onboardingStore';
import { createSessionToken } from '@/lib/server/sessionService';
import { canonicalSubmissionAdapter } from '@/lib/server/canonicalSubmissionAdapter';
import * as emailProviderModule from '@/lib/server/emailProvider';
import {
  GET as getSubmissionDetailRoute,
  PATCH as patchSubmissionRoute,
} from '@/app/api/submissions/[submissionId]/route';
import {
  POST as postAssetRoute,
  PUT as putAssetRoute,
} from '@/app/api/submissions/[submissionId]/asset/route';
import { NeedsAttentionPanel } from '@/components/dashboard/NeedsAttentionPanel';
import { MobileKoboHomeScreen } from '@/components/mobile/MobileKoboHomeScreen';
import { BankDetailsEntryModal } from '@/components/sync/BankDetailsEntryModal';

describe('Approval-to-Banking Workflow End-to-End Verification', () => {
  let onboardingStore: MemoryOnboardingStore;
  let sentEmails: Array<{
    to: string;
    subject: string;
    html?: string;
    text?: string;
    action?: string;
  }>;

  beforeEach(async () => {
    process.env.SESSION_SECRET =
      'a_very_secure_test_session_secret_for_cryptographic_signing_32_chars_long!';
    (process.env as Record<string, string>).NODE_ENV = 'test';

    onboardingStore = new MemoryOnboardingStore();
    setOnboardingStoreForTesting(onboardingStore);

    sentEmails = [];
    vi.spyOn(emailProviderModule, 'getEmailProvider').mockReturnValue({
      sendEmail: vi.fn(async (input) => {
        sentEmails.push({
          to: input.to,
          subject: input.subject,
          html: input.html,
          text: input.text,
          action: input.action,
        });
        return {
          success: true,
          provider: 'APPS_SCRIPT_GATEWAY' as any,
          messageId: `msg-test-${sentEmails.length}`,
        };
      }),
    } as any);

    if (typeof window !== 'undefined' && window.sessionStorage) {
      window.sessionStorage.clear();
    }
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  describe('1. Child Approval Email Notifications (State Team + Original Field Worker)', () => {
    it('emails active State Team coordinator(s) for child state AND original Field Worker on transition to Approved, excluding bank secrets', async () => {
      // Seed approved MH coordinator
      const mhCoord = await onboardingStore.createStateTeamRegistration({
        firstName: 'Anjali',
        lastName: 'Deshmukh',
        workEmail: 'mh.state@allianceindia.org',
        requestedState: 'Maharashtra',
        organization: 'Alliance MH Office',
      });
      await onboardingStore.verifyStateTeamEmail(mhCoord.workEmail);
      await onboardingStore.approveStateTeamRegistration(mhCoord.id, 'lead-01', 'Maharashtra');

      // Seed unapproved MH coordinator (must NOT receive)
      const mhPending = await onboardingStore.createStateTeamRegistration({
        firstName: 'Pending',
        lastName: 'User',
        workEmail: 'pending.mh@allianceindia.org',
        requestedState: 'Maharashtra',
        organization: 'Pending Org',
      });
      expect(mhPending.status).toBe('PENDING_APPROVAL');

      // Seed approved out-of-state KA coordinator (must NOT receive)
      const kaCoord = await onboardingStore.createStateTeamRegistration({
        firstName: 'Kavitha',
        lastName: 'Rao',
        workEmail: 'ka.state@allianceindia.org',
        requestedState: 'Karnataka',
        organization: 'Alliance KA Office',
      });
      await onboardingStore.verifyStateTeamEmail(kaCoord.workEmail);
      await onboardingStore.approveStateTeamRegistration(kaCoord.id, 'lead-01', 'Karnataka');

      // Seed originating field worker profile linked by authorId
      const workerProfile = await onboardingStore.createFieldUserProfile({
        googleSub: 'sub-worker-01',
        googleEmail: 'ramesh.collector@allianceindia.org',
        firstName: 'Ramesh',
        lastName: 'Shinde',
        assignedState: 'Maharashtra',
        assignedDistrict: 'Pune',
        invitationId: 'inv-mh-01',
      });

      const pendingRecord = {
        id: 'SUB-MH-APPROVAL-01',
        uniqueId: 'MH-PUN-2026-0042',
        authorId: workerProfile.id,
        submittedByWorkerId: workerProfile.id,
        state: 'Maharashtra',
        district: 'Pune',
        approvedAllianceIndia: 'Pending',
        version: 2,
        // Even if existing confidential fields are present in DB, never leak in email!
        bankAccountNumber: '0009988776655',
        ifscCode: 'SBIN0009876',
        bankLinkedMobileNumber: '9876543210',
        passbookPhotoUrl: 'gs://csc-private-docs/secret-passbook.jpg',
      };

      vi.spyOn(canonicalSubmissionAdapter, 'getSubmission').mockResolvedValueOnce({
        statusCode: 200,
        status: 'success',
        data: pendingRecord,
        version: 2,
      });

      vi.spyOn(canonicalSubmissionAdapter, 'updateSubmission').mockResolvedValueOnce({
        status: 'success',
        statusCode: 200,
        remoteSubmissionId: 'SUB-MH-APPROVAL-01',
        uniqueId: 'MH-PUN-2026-0042',
        version: 3,
        syncStatus: 'SYNCED',
        sheetSyncCompleted: true,
        data: {
          ...pendingRecord,
          approvedAllianceIndia: 'Approved',
          version: 3,
        },
      });

      const leaderToken = await createSessionToken({
        userId: 'lead-01',
        role: 'LEADERSHIP',
        name: 'Dr. Programme Director',
        allowedStates: ['*'],
        allowedDistricts: ['*'],
      });

      const req = new NextRequest('http://localhost:3000/api/submissions/SUB-MH-APPROVAL-01', {
        method: 'PATCH',
        headers: {
          cookie: `evaluation_session_token=${leaderToken}`,
          'Content-Type': 'application/json',
          origin: 'http://localhost:3000',
        },
        body: JSON.stringify({
          expectedVersion: 2,
          approvedAllianceIndia: 'Approved',
        }),
      });

      const res = await patchSubmissionRoute(req, {
        params: { submissionId: 'SUB-MH-APPROVAL-01' },
      });
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.approvalNotifications).toMatchObject({
        triggered: true,
        attemptedCount: 2,
        sentCount: 2,
        failedCount: 0,
      });

      const recipients = sentEmails.map((m) => m.to).sort();
      expect(recipients).toEqual([
        'mh.state@allianceindia.org',
        'ramesh.collector@allianceindia.org',
      ]);

      const coordMail = sentEmails.find((m) => m.to === 'mh.state@allianceindia.org')!;
      const fieldMail = sentEmails.find((m) => m.to === 'ramesh.collector@allianceindia.org')!;

      expect(coordMail.action).toBe('send_transactional_email');
      expect(coordMail.subject).toContain('MH-PUN-2026-0042');
      expect(coordMail.subject).toBe('Bank details follow-up for record MH-PUN-2026-0042 (Maharashtra)');
      expect(coordMail.html).toContain('approved by');
      expect(coordMail.html).toContain('role="presentation"');
      expect(coordMail.html).toContain('/supervisor/assessments?worklist=bank_pending');
      expect(coordMail.html).toContain('Ramesh Shinde');

      expect(fieldMail.action).toBe('send_transactional_email');
      expect(fieldMail.subject).toContain('MH-PUN-2026-0042');
      expect(fieldMail.html).toContain('/assessment/sync?tab=bank');

      // Strictly exclude confidential bank details from every email payload
      for (const mail of sentEmails) {
        const combined = `${mail.subject}\n${mail.html || ''}\n${mail.text || ''}`;
        expect(combined).not.toContain('0009988776655');
        expect(combined).not.toContain('SBIN0009876');
        expect(combined).not.toContain('9876543210');
        expect(combined).not.toContain('secret-passbook');
        expect(combined).not.toContain('gs://');
      }
    });

    it('does not re-send notifications if the record was already Approved', async () => {
      vi.spyOn(canonicalSubmissionAdapter, 'getSubmission').mockResolvedValueOnce({
        statusCode: 200,
        status: 'success',
        data: {
          id: 'SUB-ALREADY-APR',
          uniqueId: 'MH-PUN-ALREADY-01',
          authorEmail: 'worker@allianceindia.org',
          state: 'Maharashtra',
          approvedAllianceIndia: 'Approved',
          version: 4,
        },
        version: 4,
      });

      vi.spyOn(canonicalSubmissionAdapter, 'updateSubmission').mockResolvedValueOnce({
        status: 'success',
        statusCode: 200,
        remoteSubmissionId: 'SUB-ALREADY-APR',
        version: 5,
        data: {
          id: 'SUB-ALREADY-APR',
          approvedAllianceIndia: 'Approved',
          version: 5,
        },
      });

      const adminToken = await createSessionToken({
        userId: 'admin-01',
        role: 'ADMIN',
        name: 'Central Admin',
        allowedStates: ['*'],
        allowedDistricts: ['*'],
      });

      const req = new NextRequest('http://localhost:3000/api/submissions/SUB-ALREADY-APR', {
        method: 'PATCH',
        headers: {
          cookie: `evaluation_session_token=${adminToken}`,
          'Content-Type': 'application/json',
          origin: 'http://localhost:3000',
        },
        body: JSON.stringify({
          expectedVersion: 4,
          approvedAllianceIndia: 'Approved',
          remarks: 'Reviewed again',
        }),
      });

      const res = await patchSubmissionRoute(req, {
        params: { submissionId: 'SUB-ALREADY-APR' },
      });
      expect(res.status).toBe(200);
      expect(sentEmails).toHaveLength(0);
    });
  });

  describe('2. Live Banking Planet 0 -> 1 Transition & 3 Blinks at 2-Second Intervals', () => {
    it('transitions desktop NeedsAttentionPanel bank planet 0 -> 1 with 3 blinks at 2s intervals (6s) before settling to active', () => {
      vi.useFakeTimers();

      const { rerender } = render(
        <NeedsAttentionPanel approvedBankPendingCount={0} serverScopeLabel="Maharashtra" />
      );

      const planet = screen.getByTestId('bank-details-planet');
      expect(planet.getAttribute('data-bank-planet-state')).toBe('idle');
      expect(planet.getAttribute('data-bank-blink-cycle')).toBe('0');

      // Live status changes 0 -> 1 without page reload
      rerender(
        <NeedsAttentionPanel approvedBankPendingCount={1} serverScopeLabel="Maharashtra" />
      );

      expect(planet.getAttribute('data-bank-pending-count')).toBe('1');
      expect(planet.getAttribute('data-bank-planet-state')).toBe('blinking');
      expect(planet.getAttribute('data-bank-blink-cycle')).toBe('1');
      expect(planet.className).toContain('kobo-bank-planet-blink-3x');

      // Blink 2 at +2000ms
      act(() => {
        vi.advanceTimersByTime(2000);
      });
      expect(planet.getAttribute('data-bank-planet-state')).toBe('blinking');
      expect(planet.getAttribute('data-bank-blink-cycle')).toBe('2');

      // Blink 3 at +4000ms
      act(() => {
        vi.advanceTimersByTime(2000);
      });
      expect(planet.getAttribute('data-bank-planet-state')).toBe('blinking');
      expect(planet.getAttribute('data-bank-blink-cycle')).toBe('3');

      // Settle at +6000ms into normal active state
      act(() => {
        vi.advanceTimersByTime(2000);
      });
      expect(planet.getAttribute('data-bank-planet-state')).toBe('active');
      expect(planet.getAttribute('data-bank-blink-cycle')).toBe('0');
      expect(planet.className).not.toContain('kobo-bank-planet-blink-3x');
    });

    it('transitions mobile MobileKoboHomeScreen bank planet 0 -> 1 with 3 blinks at 2s intervals and settles active', () => {
      vi.useFakeTimers();

      const { rerender } = render(
        <MobileKoboHomeScreen isAuthenticated={true} approvedBankPendingCount={0} submittedCount={1} />
      );

      const mobilePlanet = screen.getByTestId('bank-details-planet-mobile');
      expect(mobilePlanet.getAttribute('data-bank-planet-state')).toBe('idle');

      rerender(
        <MobileKoboHomeScreen isAuthenticated={true} approvedBankPendingCount={1} submittedCount={1} />
      );

      expect(mobilePlanet.getAttribute('data-bank-planet-state')).toBe('blinking');
      expect(mobilePlanet.getAttribute('data-bank-blink-cycle')).toBe('1');
      expect(mobilePlanet.className).toContain('kobo-bank-planet-blink-3x');

      act(() => {
        vi.advanceTimersByTime(2000);
      });
      expect(mobilePlanet.getAttribute('data-bank-blink-cycle')).toBe('2');

      act(() => {
        vi.advanceTimersByTime(2000);
      });
      expect(mobilePlanet.getAttribute('data-bank-blink-cycle')).toBe('3');

      act(() => {
        vi.advanceTimersByTime(2000);
      });
      expect(mobilePlanet.getAttribute('data-bank-planet-state')).toBe('active');
      expect(mobilePlanet.getAttribute('data-bank-blink-cycle')).toBe('0');
    });
  });

  describe('3. Post-Approval Bank Entry & GCS Passbook Upload RBAC (FIELD_USER + STATE_REVIEWER)', () => {
    const approvedRecord = {
      id: 'MH-PUN-APR-101',
      uniqueId: 'MH-PUN-APR-101',
      authorId: 'worker-ramesh',
      submittedByWorkerId: 'worker-ramesh',
      state: 'Maharashtra',
      district: 'Pune',
      isApproved: true,
      approvedAllianceIndia: 'APPROVED',
      version: 2,
    };

    it('allows originating FIELD_USER to GET canEnterBankDetails=true, PATCH bank fields with accountNumber/ifscCode, and upload passbook via POST/PUT asset while keeping intake locked', async () => {
      const fieldToken = await createSessionToken({
        userId: 'worker-ramesh',
        role: 'FIELD_USER',
        name: 'Ramesh Shinde',
        allowedStates: ['Maharashtra'],
        allowedDistricts: ['Pune'],
      });

      vi.spyOn(canonicalSubmissionAdapter, 'getSubmission').mockResolvedValue({
        statusCode: 200,
        status: 'success',
        data: approvedRecord,
        version: 2,
      });

      // 1. Capabilities check
      const getReq = new NextRequest('http://localhost:3000/api/submissions/MH-PUN-APR-101', {
        headers: { cookie: `evaluation_session_token=${fieldToken}` },
      });
      const getRes = await getSubmissionDetailRoute(getReq, {
        params: { submissionId: 'MH-PUN-APR-101' },
      });
      expect(getRes.status).toBe(200);
      const getBody = await getRes.json();
      expect(getBody.capabilities.canEdit).toBe(false);
      expect(getBody.capabilities.canEnterBankDetails).toBe(true);

      // 2. Bank PATCH allowed with leading zeros & linked mobile
      vi.spyOn(canonicalSubmissionAdapter, 'updateSubmission').mockResolvedValueOnce({
        status: 'success',
        statusCode: 200,
        remoteSubmissionId: 'MH-PUN-APR-101',
        version: 3,
        data: { ...approvedRecord, version: 3 },
      });

      const patchBankReq = new NextRequest('http://localhost:3000/api/submissions/MH-PUN-APR-101', {
        method: 'PATCH',
        headers: {
          cookie: `evaluation_session_token=${fieldToken}`,
          'Content-Type': 'application/json',
          origin: 'http://localhost:3000',
        },
        body: JSON.stringify({
          expectedVersion: 2,
          accountHolderName: 'Sunita Shinde',
          bankAccountHolderName: 'Sunita Shinde',
          accountNumber: '000456789012',
          bankAccountNumber: '000456789012',
          ifscCode: 'SBIN0004321',
          bankIfscCode: 'SBIN0004321',
          bankName: 'State Bank of India',
          branchName: 'Pune Main',
          bankLinkedMobileNumber: '9876543210',
        }),
      });
      const patchBankRes = await patchSubmissionRoute(patchBankReq, {
        params: { submissionId: 'MH-PUN-APR-101' },
      });
      expect(patchBankRes.status).toBe(200);

      // 3. Non-bank intake edit still locked (403 RECORD_LOCKED_APPROVED)
      const lockedPatchReq = new NextRequest('http://localhost:3000/api/submissions/MH-PUN-APR-101', {
        method: 'PATCH',
        headers: {
          cookie: `evaluation_session_token=${fieldToken}`,
          'Content-Type': 'application/json',
          origin: 'http://localhost:3000',
        },
        body: JSON.stringify({
          expectedVersion: 3,
          remarks: 'Trying to edit non-bank field after approval',
        }),
      });
      const lockedPatchRes = await patchSubmissionRoute(lockedPatchReq, {
        params: { submissionId: 'MH-PUN-APR-101' },
      });
      expect(lockedPatchRes.status).toBe(403);
      expect((await lockedPatchRes.json()).code).toBe('RECORD_LOCKED_APPROVED');

      // 4. Passbook upload allowed via PUT /asset GCS pipeline
      vi.spyOn(canonicalSubmissionAdapter, 'replaceAsset').mockResolvedValueOnce({
        status: 'success',
        statusCode: 200,
        acknowledged: true,
        remoteSubmissionId: 'MH-PUN-APR-101',
        docType: 'passbookPhoto',
        gcsUri: 'gs://csc-docs/MH-PUN-APR-101/passbook.png',
        version: 4,
        assetStatus: 'UPLOADED',
      } as any);

      const passbookPutReq = new NextRequest(
        'http://localhost:3000/api/submissions/MH-PUN-APR-101/asset',
        {
          method: 'PUT',
          headers: {
            cookie: `evaluation_session_token=${fieldToken}`,
            'Content-Type': 'application/json',
            origin: 'http://localhost:3000',
          },
          body: JSON.stringify({
            docType: 'passbookPhoto',
            fileData:
              'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
            expectedRevision: 3,
          }),
        }
      );
      const passbookPutRes = await putAssetRoute(passbookPutReq, {
        params: { submissionId: 'MH-PUN-APR-101' },
      });
      expect(passbookPutRes.status).toBe(200);
      const passbookPutJson = await passbookPutRes.json();
      expect(passbookPutJson.gcsUri).toBeUndefined();
      expect(passbookPutJson.cellFormula).toBeUndefined();
      expect(passbookPutJson.assetUrl).toBe('/api/submissions/MH-PUN-APR-101/asset?docType=passbookPhoto');
    });

    it('allows state-scoped STATE_REVIEWER with edit clearance to enter bank details and upload passbook via POST & PUT while preserving approval prohibition and read-only boundary', async () => {
      const mhReviewerToken = await createSessionToken({
        userId: 'rev-mh-01',
        role: 'STATE_REVIEWER',
        name: 'Maharashtra State Coordinator',
        allowedStates: ['Maharashtra'],
        allowedDistricts: ['*'],
        canEdit: true,
      });

      const readOnlyReviewerToken = await createSessionToken({
        userId: 'rev-mh-readonly',
        role: 'STATE_REVIEWER',
        name: 'Read-Only Reviewer',
        allowedStates: ['Maharashtra'],
        allowedDistricts: ['*'],
        canEdit: false,
      });

      vi.spyOn(canonicalSubmissionAdapter, 'getSubmission').mockResolvedValue({
        statusCode: 200,
        status: 'success',
        data: approvedRecord,
        version: 2,
      });

      // Read-only STATE_REVIEWER remains blocked (403)
      const roReq = new NextRequest('http://localhost:3000/api/submissions/MH-PUN-APR-101', {
        method: 'PATCH',
        headers: {
          cookie: `evaluation_session_token=${readOnlyReviewerToken}`,
          'Content-Type': 'application/json',
          origin: 'http://localhost:3000',
        },
        body: JSON.stringify({
          expectedVersion: 2,
          accountNumber: '009911223344',
        }),
      });
      const roRes = await patchSubmissionRoute(roReq, {
        params: { submissionId: 'MH-PUN-APR-101' },
      });
      expect(roRes.status).toBe(403);

      // State team can PATCH bank details for MH child
      vi.spyOn(canonicalSubmissionAdapter, 'updateSubmission').mockResolvedValueOnce({
        status: 'success',
        statusCode: 200,
        remoteSubmissionId: 'MH-PUN-APR-101',
        version: 3,
        data: { ...approvedRecord, version: 3 },
      });

      const patchReq = new NextRequest('http://localhost:3000/api/submissions/MH-PUN-APR-101', {
        method: 'PATCH',
        headers: {
          cookie: `evaluation_session_token=${mhReviewerToken}`,
          'Content-Type': 'application/json',
          origin: 'http://localhost:3000',
        },
        body: JSON.stringify({
          expectedVersion: 2,
          accountHolderName: 'Coordinator Verified Holder',
          accountNumber: '009911223344',
          ifscCode: 'HDFC0000123',
        }),
      });
      const patchRes = await patchSubmissionRoute(patchReq, {
        params: { submissionId: 'MH-PUN-APR-101' },
      });
      expect(patchRes.status).toBe(200);

      // State team can upload passbook via POST /asset (with valid hash & version)
      vi.spyOn(canonicalSubmissionAdapter, 'updateAsset').mockResolvedValueOnce({
        status: 'success',
        statusCode: 200,
        acknowledged: true,
        remoteSubmissionId: 'MH-PUN-APR-101',
        docType: 'passbookPhoto',
        gcsUri: 'gs://csc-docs/MH-PUN-APR-101/passbook-v2.png',
        version: 4,
      } as any);

      const postReq = new NextRequest(
        'http://localhost:3000/api/submissions/MH-PUN-APR-101/asset',
        {
          method: 'POST',
          headers: {
            cookie: `evaluation_session_token=${mhReviewerToken}`,
            'Content-Type': 'application/json',
            origin: 'http://localhost:3000',
          },
          body: JSON.stringify({
            docType: 'passbookPhoto',
            fileData:
              'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
            expectedVersion: 3,
            expectedCurrentCellStateHash: 'a'.repeat(64),
          }),
        }
      );
      const postRes = await postAssetRoute(postReq, {
        params: { submissionId: 'MH-PUN-APR-101' },
      });
      expect(postRes.status).toBe(200);

      // Approval change remains strictly forbidden for STATE_REVIEWER
      const approveAttemptReq = new NextRequest(
        'http://localhost:3000/api/submissions/MH-PUN-APR-101',
        {
          method: 'PATCH',
          headers: {
            cookie: `evaluation_session_token=${mhReviewerToken}`,
            'Content-Type': 'application/json',
            origin: 'http://localhost:3000',
          },
          body: JSON.stringify({
            expectedVersion: 3,
            approvedAllianceIndia: 'Pending',
          }),
        }
      );
      const approveAttemptRes = await patchSubmissionRoute(approveAttemptReq, {
        params: { submissionId: 'MH-PUN-APR-101' },
      });
      expect(approveAttemptRes.status).toBe(403);
    });
  });

  describe('4. BankDetailsEntryModal GCS Document Uploader UI', () => {
    it('replaces text URL input with file uploader control and dispatches PATCH + PUT /asset', async () => {
      const fetchCalls: Array<{ url: string; method: string; body?: any }> = [];

      const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = (init?.method || 'GET').toUpperCase();
        const parsedBody = init?.body ? JSON.parse(String(init.body)) : undefined;
        fetchCalls.push({ url, method, body: parsedBody });

        if (method === 'GET') {
          return new Response(
            JSON.stringify({
              status: 'success',
              version: 2,
              data: { id: 'REC-BANK-1', version: 2 },
            }),
            { status: 200 }
          );
        }
        if (method === 'PATCH') {
          return new Response(
            JSON.stringify({ status: 'success', version: 3, data: { version: 3 } }),
            { status: 200 }
          );
        }
        if (method === 'PUT' && url.includes('/asset')) {
          return new Response(
            JSON.stringify({
              status: 'success',
              acknowledged: true,
              newRevision: 4,
              gcsUri: 'gs://csc-docs/REC-BANK-1/passbook.png',
            }),
            { status: 200 }
          );
        }
        return new Response('{}', { status: 404 });
      });

      vi.stubGlobal('fetch', fetchMock);
      const onSuccess = vi.fn();
      const onClose = vi.fn();

      render(
        <BankDetailsEntryModal
          isOpen={true}
          onClose={onClose}
          onSuccess={onSuccess}
          submission={{
            id: 'REC-BANK-1',
            submissionId: 'REC-BANK-1',
            childName: 'Aarav Test',
            revisionNumber: 2,
            rawRecord: { version: 2 },
          }}
        />
      );

      // Plain text input '#bank-passbook' must no longer exist
      expect(document.getElementById('bank-passbook')).toBeNull();
      const triggerButton = document.getElementById('bank-passbook-upload');
      expect(triggerButton).not.toBeNull();
      const uploadInput = document.querySelector('input[type="file"]') as HTMLInputElement;
      expect(uploadInput).not.toBeNull();
      expect(uploadInput.type).toBe('file');

      fireEvent.change(document.getElementById('bank-acc-num')!, {
        target: { value: '000123456789' },
      });
      fireEvent.change(document.getElementById('bank-holder-name')!, {
        target: { value: 'Meera Devi' },
      });
      fireEvent.change(document.getElementById('bank-name')!, {
        target: { value: 'Bank of India' },
      });
      fireEvent.change(document.getElementById('bank-branch')!, {
        target: { value: 'Pune Shivajinagar' },
      });
      fireEvent.change(document.getElementById('bank-ifsc')!, {
        target: { value: 'bkid0000123' },
      });
      fireEvent.change(document.getElementById('bank-mobile')!, {
        target: { value: '9876543210' },
      });

      // Attach a valid PNG passbook file
      const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
      const passbookFile = new File([pngBytes], 'passbook-front.png', { type: 'image/png' });
      fireEvent.change(uploadInput, { target: { files: [passbookFile] } });

      // Wait for FileReader dataUrl to hydrate PhotoUpload
      await waitFor(() => {
        expect(screen.getByText(/Document Attached/i)).toBeDefined();
      });

      fireEvent.click(screen.getByRole('button', { name: /Save Bank Details & Passbook/i }));

      await waitFor(() => {
        const patchCall = fetchCalls.find((c) => c.method === 'PATCH');
        const assetCall = fetchCalls.find((c) => c.method === 'PUT' && c.url.includes('/asset'));
        expect(patchCall).toBeDefined();
        expect(patchCall?.body.accountNumber).toBe('000123456789');
        expect(patchCall?.body.ifscCode).toBe('BKID0000123');
        expect(patchCall?.body.passbookProof).toBeUndefined();
        expect(assetCall).toBeDefined();
        expect(assetCall?.body.docType).toBe('passbookPhoto');
        expect(String(assetCall?.body.fileData)).toMatch(/^data:image\//);
      });
    });
  });
});
