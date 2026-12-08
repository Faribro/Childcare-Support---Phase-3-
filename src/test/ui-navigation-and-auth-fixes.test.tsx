import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import React from 'react';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { NextRequest } from 'next/server';

const mockRouterPush = vi.fn();
const mockRouterReplace = vi.fn();
let mockPathname = '/supervisor/assessments';
let mockSearchParams = new URLSearchParams();

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    push: mockRouterPush,
    replace: mockRouterReplace,
    prefetch: vi.fn(),
  }),
  usePathname: () => mockPathname,
  useSearchParams: () => mockSearchParams,
}));

vi.mock('@/hooks/useSubmissionSummary', () => ({
  useSubmissionSummary: () => ({
    submittedCount: 3,
    localPendingSyncCount: 0,
    isLocalOnlyCount: false,
    refresh: vi.fn(),
  }),
}));

const mockUseEvaluationAccess = vi.fn();
vi.mock('@/lib/auth/evaluationAccess', async () => {
  const actual = await vi.importActual<typeof import('@/lib/auth/evaluationAccess')>(
    '@/lib/auth/evaluationAccess'
  );
  return {
    ...actual,
    useEvaluationAccess: () => mockUseEvaluationAccess(),
  };
});

import {
  sendStateTeamOtpEmail,
  sendStateTeamInvitationEmail,
  sendFieldUserOtpEmail,
} from '@/lib/server/emailProvider';
import {
  MemoryOnboardingStore,
  setOnboardingStoreForTesting,
} from '@/lib/server/onboardingStore';
import { provisionApprovedCoordinatorCredentialsAndInvite } from '@/lib/server/stateTeamAuthChallenge';
import { initializeTestFixtures, resetRateLimits } from '@/lib/server/credentialRegistry';
import { _resetRateLimitsForTest as resetEndpointRateLimits } from '@/lib/server/rateLimit';
import { POST as loginRoute } from '@/app/api/auth/login/route';
import { StateTeamAuthFlow } from '@/components/auth/StateTeamAuthFlow';
import { StateTeamPortalPageClient } from '@/components/auth/StateTeamPortalPageClient';
import { EvaluationLoginModal } from '@/components/auth/EvaluationLoginModal';
import { SupervisorTabNav } from '@/components/supervisor/SupervisorTabNav';
import { CompactMasthead } from '@/components/layout/CompactMasthead';
import PendingRegistrationsPage from '@/app/supervisor/registrations/page';

describe('UI Navigation, Minimal Auth & Bridge Dispatch Verification', () => {
  const originalEnv = { ...process.env };
  const originalFetch = global.fetch;

  beforeEach(async () => {
    vi.clearAllMocks();
    mockPathname = '/supervisor/assessments';
    mockSearchParams = new URLSearchParams();
    process.env = { ...originalEnv };
    process.env.SESSION_SECRET = 'test_session_secret_at_least_32_characters_long_for_jwt!';
    resetEndpointRateLimits();

    mockUseEvaluationAccess.mockReturnValue({
      isUnlocked: true,
      isAuthenticated: true,
      isLoading: false,
      isLoaded: true,
      user: {
        userId: 'lead-1',
        name: 'Farid Sayyed',
        role: 'LEADERSHIP',
        allowedStates: ['*'],
        allowedDistricts: ['*'],
        isVerified: true,
      },
      login: vi.fn(),
      logout: vi.fn(),
      unlock: vi.fn(),
      lock: vi.fn(),
      toggle: vi.fn(),
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    process.env = originalEnv;
    global.fetch = originalFetch;
    setOnboardingStoreForTesting(null);
  });

  describe('1. Apps Script Email Bridge Action Routing & Field Worker OTP Template', () => {
    it('routes state-team OTP with invite code, invitation emails, and field worker OTPs via send_transactional_email', async () => {
      process.env.EMAIL_PROVIDER = 'apps_script';
      process.env.APPS_SCRIPT_WEBAPP_URL = 'https://script.google.com/macros/s/test-bridge/exec';
      process.env.APPS_SCRIPT_DISPATCH_SECRET = 'test-secret-123';

      const capturedPayloads: any[] = [];
      global.fetch = vi.fn(async (_url: any, init?: RequestInit) => {
        capturedPayloads.push(JSON.parse(String(init?.body || '{}')));
        return new Response(
          JSON.stringify({
            success: true,
            messageId: 'gas-msg-101',
            remainingDailyQuota: 95,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }) as typeof fetch;

      const otpRes = await sendStateTeamOtpEmail({
        to: 'coord@allianceindia.org',
        name: 'Coordinator One',
        state: 'Maharashtra',
        code: '654321',
        invitationCode: 'ALN-MH-1234-5678',
      });
      expect(otpRes.success).toBe(true);
      expect(otpRes.remainingDailyQuota).toBe(95);
      expect(capturedPayloads[0].action).toBe('send_state_team_otp');
      expect(capturedPayloads[0].subject).toBe('Email verification code for Maharashtra State Team');
      expect(capturedPayloads[0].html.toLowerCase()).not.toContain('caseworker');
      expect(capturedPayloads[0].text).toContain('Can\'t find this email? Check your spam or junk folder and mark it Not spam.');

      const inviteRes = await sendStateTeamInvitationEmail({
        to: 'coord@allianceindia.org',
        name: 'Coordinator One',
        state: 'Maharashtra',
        plainCode: 'ALN-MH-9999-8888',
        maxRedemptions: 50,
      });
      expect(inviteRes.success).toBe(true);
      expect(capturedPayloads[1].action).toBe('send_state_team_invitation');
      expect(capturedPayloads[1].html.toLowerCase()).not.toContain('caseworker');

      const fwRes = await sendFieldUserOtpEmail({
        to: 'worker@allianceindia.org',
        name: 'Anita',
        code: '112233',
        purpose: 'registration',
      });
      expect(fwRes.success).toBe(true);
      expect(capturedPayloads[2].action).toBe('send_transactional_email');
      expect(capturedPayloads[2].html).toContain('role="presentation"');
      expect(capturedPayloads[2].html.toLowerCase()).not.toContain('caseworker');
      expect(capturedPayloads[2].text).toContain('112233');
    });
  });

  describe('2. State Team All-Time Password (CSC-...) Sign-In API Scoping & Non-Enumeration', () => {
    it('authenticates approved coordinator CSC password within state scope and gives identical generic error otherwise', async () => {
      await initializeTestFixtures();
      resetRateLimits();
      (process.env as Record<string, string>).NODE_ENV = 'test';
      delete process.env.STATE_GATE_ENFORCED;
      delete process.env.ADMIN_PORTAL_ACCESS_CODE;

      const store = new MemoryOnboardingStore();
      setOnboardingStoreForTesting(store);

      const reg = await store.createStateTeamRegistration({
        firstName: 'Vihaan',
        lastName: 'Alliance',
        workEmail: 'vihaan.coord@allianceindia.org',
        requestedState: 'Maharashtra',
        organization: 'Vihaan',
      });
      await store.verifyStateTeamEmail(reg.workEmail);
      await store.approveStateTeamRegistration(reg.id, 'lead-farid', 'Maharashtra');

      const provisioned = await provisionApprovedCoordinatorCredentialsAndInvite({
        store,
        registrationId: reg.id,
        assignedState: 'Maharashtra',
      });
      expect(provisioned?.personalPassword).toMatch(/^CSC-/);

      // Valid sign-in within state scope
      const okReq = new NextRequest('http://localhost:3000/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', origin: 'http://localhost:3000' },
        body: JSON.stringify({
          username: 'vihaan.coord@allianceindia.org',
          password: provisioned!.personalPassword,
          expectedState: 'Maharashtra',
        }),
      });
      const okRes = await loginRoute(okReq);
      expect(okRes.status).toBe(200);
      const okJson = await okRes.json();
      expect(okJson.data.user.role).toBe('STATE_REVIEWER');
      expect(okJson.data.user.allowedStates).toEqual(['Maharashtra']);

      // Wrong password vs unknown email vs out-of-state scope must all return identical 401 message
      const badPwdReq = new NextRequest('http://localhost:3000/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', origin: 'http://localhost:3000' },
        body: JSON.stringify({
          username: 'vihaan.coord@allianceindia.org',
          password: 'CSC-WRONG-9999',
          expectedState: 'Maharashtra',
        }),
      });
      const badPwdRes = await loginRoute(badPwdReq);
      expect(badPwdRes.status).toBe(401);
      const badPwdJson = await badPwdRes.json();

      const unknownReq = new NextRequest('http://localhost:3000/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', origin: 'http://localhost:3000' },
        body: JSON.stringify({
          username: 'nonexistent.coord@allianceindia.org',
          password: provisioned!.personalPassword,
          expectedState: 'Maharashtra',
        }),
      });
      const unknownRes = await loginRoute(unknownReq);
      expect(unknownRes.status).toBe(401);
      const unknownJson = await unknownRes.json();

      const wrongStateReq = new NextRequest('http://localhost:3000/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', origin: 'http://localhost:3000' },
        body: JSON.stringify({
          username: 'vihaan.coord@allianceindia.org',
          password: provisioned!.personalPassword,
          expectedState: 'Delhi',
        }),
      });
      const wrongStateRes = await loginRoute(wrongStateReq);
      expect(wrongStateRes.status).toBe(401);
      const wrongStateJson = await wrongStateRes.json();

      expect(badPwdJson.message).toBe('Invalid username or password.');
      expect(unknownJson.message).toBe(badPwdJson.message);
      expect(wrongStateJson.message).toBe(badPwdJson.message);

      // Rate-limit kicks in after per-account+IP threshold (20 attempts)
      let rateLimitedStatus = 0;
      for (let i = 0; i < 22; i++) {
        const res = await loginRoute(
          new NextRequest('http://localhost:3000/api/auth/login', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              origin: 'http://localhost:3000',
              'x-forwarded-for': '203.0.113.55',
            },
            body: JSON.stringify({
              username: 'vihaan.coord@allianceindia.org',
              password: 'CSC-WRONG-9999',
              expectedState: 'Maharashtra',
            }),
          })
        );
        if (res.status === 429) {
          rateLimitedStatus = 429;
          break;
        }
      }
      expect(rateLimitedStatus).toBe(429);
    });
  });

  describe('3. State Team All-Time Password UI & Minimal Auth Headers', () => {
    it('offers Email OTP and Password (CSC-...) options cleanly with minimal headers', async () => {
      const fetchMock = vi.fn(async () =>
        new Response(
          JSON.stringify({
            status: 'success',
            user: { userId: 'st-1', name: 'Vihaan', role: 'STATE_REVIEWER', allowedStates: ['Maharashtra'] },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      );
      global.fetch = fetchMock as typeof fetch;

      render(
        <StateTeamAuthFlow
          lockedState="Maharashtra"
          lockedStateCode="147"
          stateGateToken="gate-tok-mh"
        />
      );

      expect(screen.getByRole('button', { name: /^Email OTP$/i })).toBeDefined();
      const pwdToggle = screen.getByRole('button', { name: /Password \(CSC-\.\.\.\)/i });
      fireEvent.click(pwdToggle);

      const emailInput = screen.getByLabelText(/Official Email Address/i);
      const pwdInput = screen.getByLabelText(/All-Time Login Password/i);
      fireEvent.change(emailInput, { target: { value: 'vihaan@allianceindia.org' } });
      fireEvent.change(pwdInput, { target: { value: 'CSC-AB12-CD34' } });

      fireEvent.click(screen.getByRole('button', { name: /Sign In with Password/i }));

      await waitFor(() => {
        expect(fetchMock).toHaveBeenCalledWith(
          '/api/auth/login',
          expect.objectContaining({
            method: 'POST',
            body: expect.stringContaining('CSC-AB12-CD34'),
          })
        );
      });
    });

    it('renders EvaluationLoginModal without heavy dark-green header boxes', () => {
      mockUseEvaluationAccess.mockReturnValue({
        isUnlocked: false,
        isAuthenticated: false,
        isLoading: false,
        isLoaded: true,
        user: null,
        login: vi.fn(),
        logout: vi.fn(),
        unlock: vi.fn(),
        lock: vi.fn(),
        toggle: vi.fn(),
      });

      const { container } = render(
        <EvaluationLoginModal isOpen={true} onClose={vi.fn()} />
      );
      expect(container.innerHTML).not.toContain('#0F4D3F');
      expect(container.innerHTML).not.toContain('#1B5E4A');
      expect(container.innerHTML.toLowerCase()).not.toContain('caseworker');

      const portalRender = render(
        <StateTeamPortalPageClient canonicalStateName="Maharashtra" stateIsoCode="MH" />
      );
      expect(portalRender.queryByText(/State Team Staff Portal/i)).toBeNull();
      expect(portalRender.queryByText(/Childcare Support Programme/i)).toBeNull();
      expect(portalRender.queryByText(/Scoped State Access/i)).toBeNull();
    });
  });

  describe('4. Navigation Cleanup, 5s Android Auto-Hide Header & Registrations View Team', () => {
    it('omits Field Workers, Refresh, and Live controls from SupervisorTabNav while preserving Registrations Review', () => {
      render(<SupervisorTabNav />);
      expect(screen.queryByRole('link', { name: /Field Workers/i })).toBeNull();
      expect(screen.queryByRole('button', { name: /Refresh/i })).toBeNull();
      expect(screen.getByRole('link', { name: /Registrations Review/i })).toBeDefined();
      expect(screen.queryByText('Live')).toBeNull();
    });

    it('auto-hides CompactMasthead 5s after login and reveals on top cursor hover', () => {
      vi.useFakeTimers();
      render(<CompactMasthead />);

      expect(screen.queryByRole('button', { name: /Refresh/i })).toBeNull();
      expect(screen.queryByRole('link', { name: /Field Workers/i })).toBeNull();

      const header = document.querySelector('header');
      expect(header).not.toBeNull();
      expect(header!.className).toContain('translate-y-0');

      act(() => {
        vi.advanceTimersByTime(5100);
      });
      expect(header!.className).toContain('-translate-y-full');

      act(() => {
        window.dispatchEvent(new MouseEvent('mousemove', { clientY: 6 }));
      });
      expect(header!.className).toContain('translate-y-0');
    });

    it('groups Registrations Review by side State category without header blurb and opens View Team modal', async () => {
      mockPathname = '/supervisor/registrations';
      global.fetch = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/api/admin/registrations')) {
          return new Response(
            JSON.stringify({
              status: 'success',
              data: {
                registrations: [
                  {
                    id: 'reg-1',
                    firstName: 'Farid',
                    lastName: 'Sayyed',
                    workEmail: 'farid.mh@allianceindia.org',
                    requestedState: 'Maharashtra',
                    assignedState: 'Maharashtra',
                    organization: 'Alliance India',
                    status: 'APPROVED',
                    emailVerified: true,
                    createdAt: 1700000000000,
                    updatedAt: 1700000000000,
                  },
                  {
                    id: 'reg-2',
                    firstName: 'Vihaan',
                    lastName: 'Alliance',
                    workEmail: 'vihaan@allianceindia.org',
                    requestedState: 'Maharashtra',
                    assignedState: 'Maharashtra',
                    organization: 'Vihaan',
                    status: 'APPROVED',
                    emailVerified: true,
                    createdAt: 1700000001000,
                    updatedAt: 1700000001000,
                  },
                ],
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (url.includes('/api/admin/state-team-invitations')) {
          return new Response(
            JSON.stringify({ status: 'success', invitations: [] }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (url.includes('/api/supervisor/field-workers?state=Maharashtra')) {
          return new Response(
            JSON.stringify({
              status: 'success',
              data: {
                stateScope: 'Maharashtra',
                fieldWorkers: [
                  {
                    id: 'fw-1',
                    googleSub: 'sub-1',
                    email: 'anita.pune@allianceindia.org',
                    name: 'Anita Shinde',
                    assignedState: 'Maharashtra',
                    assignedDistrict: 'Pune',
                    srName: 'SR Pune',
                    ssrName: 'SSR West',
                    status: 'ACTIVE',
                    onboardedAt: null,
                    totalSubmissions: 4,
                    lastSubmittedAt: null,
                  },
                ],
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response(JSON.stringify({ status: 'success', data: [] }), { status: 200 });
      }) as typeof fetch;

      render(<PendingRegistrationsPage />);

      await waitFor(() => {
        expect(screen.getByText('farid.mh@allianceindia.org')).toBeDefined();
        expect(screen.getByText('Vihaan Alliance')).toBeDefined();
      });

      expect(screen.queryByText('State Team Registrations Review')).toBeNull();
      expect(
        screen.queryByText(/Review and authorize external state coordinators before activating/i)
      ).toBeNull();

      const mhGroup = screen.getByRole('region', { name: 'Maharashtra coordinators' });
      expect(mhGroup).toBeDefined();

      const viewTeamButtons = screen.getAllByRole('button', { name: /View Team/i });
      fireEvent.click(viewTeamButtons[0]);

      const dialog = await screen.findByRole('dialog', { name: /Maharashtra Team/i });
      expect(dialog).toBeDefined();
      await waitFor(() => {
        expect(screen.getByText('Anita Shinde')).toBeDefined();
        expect(screen.getByText('4 surveys')).toBeDefined();
      });
      const dirLink = screen.getByRole('link', { name: /Open Field Workers Directory/i });
      expect(dirLink.getAttribute('href')).toBe('/supervisor/field-workers');
    });
  });
});
