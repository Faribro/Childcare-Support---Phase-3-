import React from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { NextRequest } from 'next/server';
import fs from 'fs';
import path from 'path';

const { mockPush, mockReplace, mockRefresh, mockBack } = vi.hoisted(() => ({
  mockPush: vi.fn(),
  mockReplace: vi.fn(),
  mockRefresh: vi.fn(),
  mockBack: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    push: mockPush,
    replace: mockReplace,
    refresh: mockRefresh,
    back: mockBack,
    prefetch: vi.fn(),
  }),
  usePathname: () => '/app',
  useSearchParams: () => new URLSearchParams(),
}));

import { POST as completeOnboardingHandler } from '@/app/api/auth/field-user/complete-onboarding/route';
import { buildGoogleAuthUrl, verifyOAuthState } from '@/lib/server/googleAuth';
import {
  MemoryOnboardingStore,
  setOnboardingStoreForTesting,
} from '@/lib/server/onboardingStore';
import { issueStateTeamInvitation } from '@/lib/server/stateTeamAuthChallenge';
import { createEmailTicket } from '@/lib/server/fieldEmailOtpChallenge';
import { WelcomeKiteOnboardingModal } from '@/components/auth/WelcomeKiteOnboardingModal';
import { StateTeamAuthFlow } from '@/components/auth/StateTeamAuthFlow';
import { cosmicSound } from '@/lib/audio/cosmicSoundEngine';
import {
  triggerServerConfirmedCelebration,
  resetCelebrationDedupForTests,
  SERVER_CONFIRMATION_EVENT,
} from '@/lib/audio/confirmationCue';
import { SubmissionConfirmationOverlay } from '@/components/feedback/SubmissionConfirmationOverlay';
import { deriveSubmissionStages } from '@/lib/shared/submissionStages';
import { normalizeSubmissionData } from '@/lib/server/canonicalSubmissionAdapter';
import {
  isAllowlistedPortalHost,
  resolveCanonicalPortalOrigin,
} from '@/lib/server/welcomeEmailTemplates';
import { resolveRequestNotificationOrigin } from '@/lib/server/appUrl';
import * as emailProviderModule from '@/lib/server/emailProvider';
import { dispatchChildApprovalBankNotifications } from '@/lib/server/childApprovalNotificationService';

describe('v53 Canary — 4-Bug Targeted Regression Suite', () => {
  const originalFetch = global.fetch;
  const originalEnv = { ...process.env };

  beforeEach(() => {
    vi.clearAllMocks();
    resetCelebrationDedupForTests();
    cosmicSound.setEnabled(true);
    if (typeof window !== 'undefined') {
      window.localStorage.clear();
      window.sessionStorage.clear();
    }
  });

  afterEach(() => {
    global.fetch = originalFetch;
    process.env = { ...originalEnv };
    delete (window as any).AudioContext;
    (cosmicSound as any).ctx = null;
    (cosmicSound as any).masterGain = null;
    (cosmicSound as any).confirmationGain = null;
    vi.restoreAllMocks();
  });

  // ───────────────────────────────────────────────────────────────────────────
  // BUG 1: Post-Signup / Sign-In Lands on Forms Home (/app)
  // ───────────────────────────────────────────────────────────────────────────
  describe('Bug 1: Post-signup and post-sign-in land on /app unless explicit safe returnUrl', () => {
    it('complete-onboarding defaults redirectUrl to /app, preserves explicit safe returnUrl, and rejects unsafe external returnUrl', async () => {
      const store = new MemoryOnboardingStore();
      setOnboardingStoreForTesting(store);

      const reg = await store.createStateTeamRegistration({
        firstName: 'Kavita',
        lastName: 'Pawar',
        workEmail: 'kavita@allianceindia.org',
        requestedState: 'Maharashtra',
        organization: 'Alliance India MH',
      });
      await store.verifyStateTeamEmail(reg.workEmail);
      await store.approveStateTeamRegistration(reg.id, 'admin-leader', 'Maharashtra');
      const inv = await issueStateTeamInvitation({ stateTeamId: reg.id });

      // Case A: default without returnUrl -> /app
      const reqDefault = new NextRequest('http://localhost:3000/api/auth/field-user/complete-onboarding', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          firstName: 'Suresh',
          lastName: 'More',
          state: 'Maharashtra',
          district: 'Dhule',
          invitationCode: inv.plainInvitationCode,
          emailTicket: createEmailTicket('suresh.more@allianceindia.org'),
        }),
      });
      const resDefault = await completeOnboardingHandler(reqDefault);
      const jsonDefault = await resDefault.json();
      expect(resDefault.status).toBe(200);
      expect(jsonDefault.redirectUrl).toBe('/app');

      // Case B: explicit safe returnUrl -> preserved
      const reqExplicit = new NextRequest('http://localhost:3000/api/auth/field-user/complete-onboarding', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          firstName: 'Meera',
          lastName: 'Kamble',
          state: 'Maharashtra',
          district: 'Jalna',
          invitationCode: inv.plainInvitationCode,
          emailTicket: createEmailTicket('meera.kamble@allianceindia.org'),
          returnUrl: '/assessment/sync?tab=bank',
        }),
      });
      const resExplicit = await completeOnboardingHandler(reqExplicit);
      const jsonExplicit = await resExplicit.json();
      expect(resExplicit.status).toBe(200);
      expect(jsonExplicit.redirectUrl).toBe('/assessment/sync?tab=bank');

      // Case C: unsafe external returnUrl -> falls back to /app
      const reqUnsafe = new NextRequest('http://localhost:3000/api/auth/field-user/complete-onboarding', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          firstName: 'Raju',
          lastName: 'Shinde',
          state: 'Maharashtra',
          district: 'Pune',
          invitationCode: inv.plainInvitationCode,
          emailTicket: createEmailTicket('raju.shinde@allianceindia.org'),
          returnUrl: 'https://evil.example.com/phish',
        }),
      });
      const resUnsafe = await completeOnboardingHandler(reqUnsafe);
      const jsonUnsafe = await resUnsafe.json();
      expect(resUnsafe.status).toBe(200);
      expect(jsonUnsafe.redirectUrl).toBe('/app');
    });

    it('buildGoogleAuthUrl defaults signed OAuth returnTo to /app', () => {
      (process.env as Record<string, string>).GOOGLE_CLIENT_ID = 'test-client-id';
      (process.env as Record<string, string>).GOOGLE_CLIENT_SECRET = 'test-client-secret';
      const req = new NextRequest('https://childcare.allianceindia.org/api/auth/google/login');
      const { stateToken } = buildGoogleAuthUrl(req);
      const verified = verifyOAuthState(stateToken);
      expect(verified?.returnTo).toBe('/app');
    });

    it('WelcomeKiteOnboardingModal routes returning Field Worker OTP sign-in to /app by default (never /assessment/new)', async () => {
      global.fetch = vi.fn(async (url: any) => {
        const target = String(url);
        if (target.includes('/api/auth/field-user/email-otp/request')) {
          return new Response(
            JSON.stringify({ status: 'success', message: 'Verification code sent to email.' }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (target.includes('/api/auth/field-user/email-otp/verify')) {
          return new Response(
            JSON.stringify({
              status: 'success',
              message: 'Signed in.',
              sessionToken: 'field-tok-1',
              profile: {
                id: 'fw-farid',
                name: 'Farid Sayyed',
                firstName: 'Farid',
                lastName: 'Sayyed',
                email: 'farid.sayyed@allianceindia.org',
                assignedState: 'Maharashtra',
                assignedDistrict: 'Jalna',
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response(JSON.stringify({ status: 'success', data: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }) as typeof fetch;

      render(
        <WelcomeKiteOnboardingModal
          isOpen={true}
          initialMode="signin"
          onClose={vi.fn()}
        />
      );

      fireEvent.change(screen.getByPlaceholderText('e.g. fieldworker@allianceindia.org'), {
        target: { value: 'farid.sayyed@allianceindia.org' },
      });
      fireEvent.click(screen.getByRole('button', { name: /Send Sign-in Code/i }));

      await waitFor(() => {
        expect(screen.getByPlaceholderText('••••••')).toBeDefined();
      });

      fireEvent.change(screen.getByPlaceholderText('••••••'), { target: { value: '123456' } });
      fireEvent.click(screen.getByRole('button', { name: /Verify & Restore Account/i }));

      await waitFor(() => {
        expect(mockReplace).toHaveBeenCalledWith('/app');
      });
      expect(mockReplace).not.toHaveBeenCalledWith('/assessment/new');
      expect(mockPush).not.toHaveBeenCalledWith('/assessment/new');
    });
  });

  // ───────────────────────────────────────────────────────────────────────────
  // BUG 2: Confirmation Chimes Always Audible & Mute Toggle Removed
  // ───────────────────────────────────────────────────────────────────────────
  describe('Bug 2: Confirmation audio decoupled from ambient toggle, gesture-primed, and no mute button', () => {
    it('playConfirmationChime still schedules oscillators even when ambient cosmic sound is disabled', () => {
      const createdOscillators: number[] = [];
      const mockGainNode = {
        gain: {
          value: 1,
          setValueAtTime: vi.fn(),
          linearRampToValueAtTime: vi.fn(),
          exponentialRampToValueAtTime: vi.fn(),
          cancelScheduledValues: vi.fn(),
          setTargetAtTime: vi.fn(),
        },
        connect: vi.fn(),
      };
      const mockFilter = {
        type: 'lowpass',
        frequency: { value: 3200, setValueAtTime: vi.fn() },
        Q: { value: 0.7 },
        connect: vi.fn(),
      };

      const MockAudioCtx = vi.fn().mockImplementation(function () {
        return {
          state: 'running',
          currentTime: 0,
          destination: {},
          resume: vi.fn().mockResolvedValue(undefined),
          createGain: vi.fn(() => ({ ...mockGainNode, gain: { ...mockGainNode.gain } })),
          createBiquadFilter: vi.fn(() => ({ ...mockFilter })),
          createOscillator: vi.fn(() => {
            createdOscillators.push(1);
            return {
              type: 'sine',
              frequency: { setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() },
              connect: vi.fn(),
              start: vi.fn(),
              stop: vi.fn(),
            };
          }),
        };
      });

      (window as any).AudioContext = MockAudioCtx;
      (cosmicSound as any).ctx = null;
      (cosmicSound as any).masterGain = null;
      (cosmicSound as any).confirmationGain = null;

      // Ambient sound explicitly turned OFF (must NOT mute confirmation chime!)
      cosmicSound.setEnabled(false);
      cosmicSound.primeFromGesture();
      cosmicSound.playConfirmationChime('submit');

      expect(createdOscillators.length).toBeGreaterThan(0);

      // Verify gesture priming exists in both BankDetailsEntryModal and Sync Centre
      const bankModalSrc = fs.readFileSync(
        path.resolve(process.cwd(), 'src/components/sync/BankDetailsEntryModal.tsx'),
        'utf-8'
      );
      const syncPageSrc = fs.readFileSync(
        path.resolve(process.cwd(), 'src/app/assessment/sync/page.tsx'),
        'utf-8'
      );
      expect(bankModalSrc).toContain('cosmicSound.primeFromGesture()');
      expect(syncPageSrc).toContain('cosmicSound.primeFromGesture()');
    });

    it('SubmissionConfirmationOverlay renders garden celebration without mute toggle and allows clean close', () => {
      const origVis = document.visibilityState;
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });

      render(<SubmissionConfirmationOverlay />);
      act(() => {
        triggerServerConfirmedCelebration({
          kind: 'revision',
          serverConfirmed: true,
          remoteSubmissionId: 'a86edea8-022c-499b-a1a8-426cd1d45398',
          displayRef: 'MH-JAL-071502-01',
          subtitleEn: 'Bank details and passbook saved on central server.',
        });
      });

      expect(screen.getByText('Revision submitted')).toBeDefined();
      expect(screen.getByText(/Bank details and passbook saved on central server/i)).toBeDefined();
      expect(screen.getByText(/MH-JAL-071502-01/)).toBeDefined();
      expect(screen.queryByRole('button', { name: /mute/i })).toBeNull();

      const closeBtn = screen.getByRole('button', { name: /Close confirmation/i });
      fireEvent.click(closeBtn);
      expect(screen.queryByText('Revision submitted')).toBeNull();

      Object.defineProperty(document, 'visibilityState', { configurable: true, value: origVis });
    });
  });

  // ───────────────────────────────────────────────────────────────────────────
  // BUG 3: Approved Records Enter Bank Pending Immediately Even With Missing Docs
  // ───────────────────────────────────────────────────────────────────────────
  describe('Bug 3: Approved records with incomplete intake docs enter Bank Pending queue', () => {
    it('normalizeSubmissionData + deriveSubmissionStages surface MH-JAL/MH-DHU approved incomplete records in bankPending and clear once bank details saved', () => {
      const liveIncompleteApprovedRaw = {
        '1\nUnique Identifier': 'MH-JAL-071502-01',
        '11\nName of the Child': 'Asha Rathod',
        '19\nState': 'Maharashtra',
        '20\nDistrict': 'Jalna',
        '67\nApproved Alliance India': 'Approved',
        hasChildPhoto: false,
        hasAadhaarCard: false,
        hasSignature: true,
        childPhotoUrl: '',
        aadhaarCardPhotoUrl: '',
      };

      const normalized = normalizeSubmissionData(
        liveIncompleteApprovedRaw,
        'a86edea8-022c-499b-a1a8-426cd1d45398',
        4
      );
      expect(normalized.approvedAllianceIndia).toBe('Approved');
      expect(normalized.approvalStatus).toBe('APPROVED');
      expect(normalized.isApproved).toBe(true);

      const pendingStages = deriveSubmissionStages(normalized);
      expect(pendingStages.approvalState).toBe('approved');
      expect(pendingStages.intakeCompleteness).toBe('incomplete');
      expect(pendingStages.bankWorkflow).toBe('pending');
      expect(pendingStages.missingBankFields).toContain('accountNumber');
      expect(pendingStages.missingBankFields).toContain('passbookProof');

      // Explicit Approved string must override default `isApproved: false` boolean
      expect(
        deriveSubmissionStages({
          ...normalized,
          isApproved: false,
          approvedAllianceIndia: 'Approved',
        }).bankWorkflow
      ).toBe('pending');

      // Once beneficiary bank details + passbook are uploaded, bankWorkflow flips to complete (decrementing pending count!)
      const completedStages = deriveSubmissionStages({
        ...normalized,
        accountHolderName: 'Ramesh Rathod',
        bankAccountNumber: '004411223344',
        ifscCode: 'SBIN0004321',
        bankName: 'State Bank of India',
        branchName: 'Jalna Main Branch',
        passbookPhotoUrl: 'gcs://csc-private/a86edea8/passbook.jpg',
        hasPassbook: true,
      });
      expect(completedStages.approvalState).toBe('approved');
      expect(completedStages.bankWorkflow).toBe('complete');
      expect(completedStages.missingBankFields).toHaveLength(0);
    });
  });

  // ───────────────────────────────────────────────────────────────────────────
  // BUG 4: Canary Origin Email CTAs & Worklist Deep-Link Preservation
  // ───────────────────────────────────────────────────────────────────────────
  describe('Bug 4: Tagged csc-production canary hosts preserved in emails and worklist returnUrl honored', () => {
    it('allowlists csc-production Cloud Run & production origins while rejecting preview-123 / shorteners / spoofed hosts', () => {
      (process.env as Record<string, string>).NODE_ENV = 'production';

      expect(isAllowlistedPortalHost('childcare.allianceindia.org')).toBe(true);
      expect(isAllowlistedPortalHost('v53-canary---csc-production-12345-el.a.run.app')).toBe(true);
      expect(isAllowlistedPortalHost('csc-production-abcdef-el.a.run.app')).toBe(true);

      expect(isAllowlistedPortalHost('preview-123.a.run.app')).toBe(false);
      expect(isAllowlistedPortalHost('evil-csc-production-1.a.run.app')).toBe(false);
      expect(isAllowlistedPortalHost('bit.ly')).toBe(false);
      expect(isAllowlistedPortalHost('childcare.allianceindia.org:8080')).toBe(false);
      expect(isAllowlistedPortalHost('0.0.0.0:8080')).toBe(false);

      expect(resolveCanonicalPortalOrigin('https://v53-canary---csc-production-12345-el.a.run.app')).toBe(
        'https://v53-canary---csc-production-12345-el.a.run.app'
      );
      expect(resolveCanonicalPortalOrigin('https://preview-123.a.run.app')).toBe(
        'https://childcare.allianceindia.org'
      );
    });

    it('resolveRequestNotificationOrigin preserves Firebase custom domain over Cloud Run host and preserves direct tagged canary origin', () => {
      const fhProdReq = new NextRequest('http://0.0.0.0:8080/api/submissions/sub-1', {
        headers: {
          'x-fh-requested-host': 'childcare.allianceindia.org',
          'x-forwarded-host': 'csc-production-xyz-el.a.run.app',
          host: 'csc-production-xyz-el.a.run.app',
        },
      });
      expect(resolveRequestNotificationOrigin(fhProdReq)).toBe('https://childcare.allianceindia.org');

      const directCanaryReq = new NextRequest('https://v53-canary---csc-production-xyz-el.a.run.app/api/submissions/sub-1', {
        headers: {
          'x-forwarded-host': 'v53-canary---csc-production-xyz-el.a.run.app',
          host: 'v53-canary---csc-production-xyz-el.a.run.app',
        },
      });
      expect(resolveRequestNotificationOrigin(directCanaryReq)).toBe(
        'https://v53-canary---csc-production-xyz-el.a.run.app'
      );

      const spoofedReq = new NextRequest('http://0.0.0.0:8080/api/submissions/sub-1', {
        headers: {
          'x-forwarded-host': 'evil.attacker.com',
          host: 'evil.attacker.com',
        },
      });
      expect(resolveRequestNotificationOrigin(spoofedReq)).toBe('https://childcare.allianceindia.org');
    });

    it('dispatchChildApprovalBankNotifications stamps canary origin into State Team & Field Worker deep links when triggered on canary', async () => {
      const store = new MemoryOnboardingStore();
      setOnboardingStoreForTesting(store);

      const mh = await store.createStateTeamRegistration({
        firstName: 'Vihaan',
        lastName: 'Alliance',
        workEmail: 'vihaan.mh@allianceindia.org',
        requestedState: 'Maharashtra',
        organization: 'Alliance India MH',
      });
      await store.verifyStateTeamEmail(mh.workEmail);
      await store.approveStateTeamRegistration(mh.id, 'admin-leader', 'Maharashtra');

      const sentPayloads: Array<{ to: string; html: string }> = [];
      vi.spyOn(emailProviderModule, 'getEmailProvider').mockReturnValue({
        sendEmail: async (args: any) => {
          sentPayloads.push({ to: args.to, html: args.html });
          return { sent: true, provider: 'apps_script' as any };
        },
      } as any);

      const canaryOrigin = 'https://v53-canary---csc-production-xyz-el.a.run.app';
      await dispatchChildApprovalBankNotifications({
        submissionId: 'a86edea8-022c-499b-a1a8-426cd1d45398',
        updatedRecord: {
          uniqueId: 'MH-JAL-071502-01',
          state: 'Maharashtra',
          district: 'Jalna',
          workerEmail: 'worker.mh@allianceindia.org',
          formSubmittedBy: 'Farid Worker',
        },
        actorId: 'admin-1',
        actorName: 'Farid Sayyed',
        baseUrlOverride: canaryOrigin,
      });

      expect(sentPayloads.length).toBe(2);
      const stateEmail = sentPayloads.find((p) => p.to === 'vihaan.mh@allianceindia.org');
      const workerEmail = sentPayloads.find((p) => p.to === 'worker.mh@allianceindia.org');
      expect(stateEmail?.html).toContain(`${canaryOrigin}/supervisor/assessments?worklist=bank_pending`);
      expect(workerEmail?.html).toContain(`${canaryOrigin}/assessment/sync?tab=bank`);
    });

    it('StateTeamAuthFlow respects explicit returnUrl when redirectOnSuccess=true and delegates when redirectOnSuccess=false', async () => {
      global.fetch = vi.fn(async (url: any) => {
        if (String(url).includes('/api/auth/login')) {
          return new Response(
            JSON.stringify({
              status: 'success',
              data: {
                user: {
                  userId: 'state-mh-1',
                  name: 'Vihaan MH',
                  role: 'STATE_REVIEWER',
                  allowedStates: ['Maharashtra'],
                  allowedDistricts: [],
                },
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response(JSON.stringify({ status: 'success', data: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }) as typeof fetch;

      // Case A: redirectOnSuccess=true with explicit worklist returnUrl
      const { unmount } = render(
        <StateTeamAuthFlow
          lockedState="Maharashtra"
          lockedStateCode="147"
          returnUrl="/supervisor/assessments?worklist=bank_pending"
          redirectOnSuccess={true}
        />
      );
      fireEvent.click(screen.getByRole('button', { name: /Password \(CSC-\.\.\.\)/i }));
      fireEvent.change(screen.getByPlaceholderText('coordinator@allianceindia.org'), {
        target: { value: 'vihaan.mh@allianceindia.org' },
      });
      fireEvent.change(screen.getByPlaceholderText('CSC-XXXX-XXXX'), {
        target: { value: 'CSC-TEST-1234' },
      });
      fireEvent.click(screen.getByRole('button', { name: /Sign In with Password/i }));

      await waitFor(
        () => {
          expect(mockPush).toHaveBeenCalledWith('/supervisor/assessments?worklist=bank_pending');
        },
        { timeout: 2500 }
      );
      expect(mockPush).not.toHaveBeenCalledWith('/supervisor');
      unmount();

      // Case B: redirectOnSuccess=false (inside EvaluationLoginModal)
      mockPush.mockClear();
      const modalOnSuccess = vi.fn();
      render(
        <StateTeamAuthFlow
          lockedState="Maharashtra"
          lockedStateCode="147"
          returnUrl="/supervisor/assessments?worklist=bank_pending"
          redirectOnSuccess={false}
          onSuccess={modalOnSuccess}
        />
      );
      fireEvent.click(screen.getByRole('button', { name: /Password \(CSC-\.\.\.\)/i }));
      fireEvent.change(screen.getByPlaceholderText('coordinator@allianceindia.org'), {
        target: { value: 'vihaan.mh@allianceindia.org' },
      });
      fireEvent.change(screen.getByPlaceholderText('CSC-XXXX-XXXX'), {
        target: { value: 'CSC-TEST-1234' },
      });
      fireEvent.click(screen.getByRole('button', { name: /Sign In with Password/i }));

      await waitFor(
        () => {
          expect(modalOnSuccess).toHaveBeenCalledTimes(1);
        },
        { timeout: 2500 }
      );
      expect(mockPush).not.toHaveBeenCalled();
    });
  });
});
