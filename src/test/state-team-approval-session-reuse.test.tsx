import React from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { NextRequest } from 'next/server';

const mockRouterPush = vi.fn();
const mockRouterReplace = vi.fn();
let mockPathname = '/supervisor/registrations';
let mockSearchParams = new URLSearchParams('id=reg-123');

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
    submittedCount: 0,
    localPendingSyncCount: 0,
    isLocalOnlyCount: false,
    refresh: vi.fn(),
  }),
}));

vi.mock('@/lib/db/syncQueueRepository', () => ({
  getWaitingQueueCount: () => Promise.resolve(0),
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

import { sanitizeReturnUrl } from '@/lib/auth/returnUrl';
import { LeadershipOtpFlow } from '@/components/auth/LeadershipOtpFlow';
import { EvaluationLoginModal } from '@/components/auth/EvaluationLoginModal';
import LeadershipLoginPage from '@/app/leadership/login/page';
import PendingRegistrationsPage from '@/app/supervisor/registrations/page';
import { MemoryOnboardingStore, setOnboardingStoreForTesting } from '@/lib/server/onboardingStore';
import { requestStateTeamOtp, verifyStateTeamOtp } from '@/lib/server/stateTeamAuthChallenge';
import { MockEmailStore } from '@/lib/server/emailProvider';
import { POST as notifyRegistrationRoute } from '@/app/api/admin/registrations/[id]/notify/route';
import { createSessionToken } from '@/lib/server/sessionService';

describe('State Team Approval Email Link, Session Reuse & OTP Quota Protection', () => {
  const originalEnv = { ...process.env };
  const originalFetch = global.fetch;

  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    sessionStorage.clear();
    delete (globalThis as any).__TEST_ENABLE_SESSION_FETCH__;
    mockPathname = '/supervisor/registrations';
    mockSearchParams = new URLSearchParams('id=reg-123');
    window.history.replaceState({}, '', '/supervisor/registrations?id=reg-123');
    process.env = { ...originalEnv };
    process.env.SESSION_SECRET = 'test_session_secret_at_least_32_characters_long_for_jwt!';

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
  });

  afterEach(() => {
    delete (globalThis as any).__TEST_ENABLE_SESSION_FETCH__;
    global.fetch = originalFetch;
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
  });

  it('1. sanitizeReturnUrl allows relative paths with query strings and blocks external/open-redirect URLs', () => {
    expect(sanitizeReturnUrl('/supervisor/registrations?id=reg-123')).toBe(
      '/supervisor/registrations?id=reg-123'
    );
    expect(sanitizeReturnUrl('https://evil.com/phish')).toBe('/supervisor');
    expect(sanitizeReturnUrl('//evil.com/phish')).toBe('/supervisor');
    expect(sanitizeReturnUrl('/\\evil.com/phish')).toBe('/supervisor');
    expect(sanitizeReturnUrl('/foo\\bar')).toBe('/supervisor');
    expect(sanitizeReturnUrl('javascript:alert(1)')).toBe('/supervisor');
    expect(sanitizeReturnUrl('/supervisor\nLocation: https://evil.com')).toBe('/supervisor');
  });

  it('2. LeadershipOtpFlow waits for session check before rendering Gate PIN or OTP form and auto-redirects active LEADERSHIP session with zero OTP calls', async () => {
    (globalThis as any).__TEST_ENABLE_SESSION_FETCH__ = true;

    let resolveSessionFetch!: (res: Response) => void;
    const sessionPromise = new Promise<Response>((resolve) => {
      resolveSessionFetch = resolve;
    });
    let requestCodeCalls = 0;

    global.fetch = vi.fn((url: RequestInfo | URL) => {
      const urlStr = String(url);
      if (urlStr.includes('/api/auth/leader/status')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({ status: 'success', data: { emailAuthEnabled: true, authMode: 'hybrid' } }),
        } as Response);
      }
      if (urlStr.includes('/api/auth/leader/gate')) {
        return Promise.resolve({
          ok: false,
          status: 401,
          json: async () => ({ status: 'error', code: 'AUTH_REQUIRED' }),
        } as Response);
      }
      if (urlStr.includes('/api/auth/session')) {
        return sessionPromise;
      }
      if (urlStr.includes('/api/auth/leader/request-code')) {
        requestCodeCalls += 1;
        return Promise.resolve({ ok: true, status: 200, json: async () => ({ status: 'success' }) } as Response);
      }
      return Promise.resolve({ ok: false, status: 404, json: async () => ({}) } as Response);
    }) as typeof fetch;

    const onAutoRedirect = vi.fn();
    const onSuccess = vi.fn();

    render(
      <LeadershipOtpFlow
        isModal={false}
        gateUnlocked={false}
        requireAccessGate={true}
        autoRedirectOnExistingSession={true}
        onAutoRedirect={onAutoRedirect}
        onSuccess={onSuccess}
      />
    );

    // Status + Gate settled immediately while /api/auth/session is still pending:
    // Must stay on spinner and NEVER flash Gate PIN or OTP request UI
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(screen.getByText(/Checking authentication services/i)).toBeDefined();
    expect(screen.queryByText(/Administration Gate Required/i)).toBeNull();
    expect(screen.queryByLabelText(/Administration Work Email/i)).toBeNull();
    expect(requestCodeCalls).toBe(0);

    // Resolve /api/auth/session with active LEADERSHIP session
    await act(async () => {
      resolveSessionFetch({
        ok: true,
        status: 200,
        json: async () => ({
          status: 'success',
          data: {
            isVerified: true,
            userId: 'lead-farid',
            name: 'Farid Sayyed',
            role: 'LEADERSHIP',
            allowedStates: ['*'],
            allowedDistricts: ['*'],
          },
        }),
      } as Response);
    });

    await waitFor(() => {
      expect(onAutoRedirect).toHaveBeenCalledTimes(1);
    });
    expect(onSuccess).not.toHaveBeenCalled();
    expect(screen.queryByText(/Administration Gate Required/i)).toBeNull();
    expect(requestCodeCalls).toBe(0);
  });

  it('3. LeadershipOtpFlow refuses auto-redirect for non-admin roles (prevents redirect loops into admin-only routes)', async () => {
    (globalThis as any).__TEST_ENABLE_SESSION_FETCH__ = true;

    global.fetch = vi.fn(async (url: RequestInfo | URL) => {
      const urlStr = String(url);
      if (urlStr.includes('/api/auth/leader/status')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ status: 'success', data: { emailAuthEnabled: true, authMode: 'hybrid' } }),
        } as Response;
      }
      if (urlStr.includes('/api/auth/session')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            status: 'success',
            data: {
              isVerified: true,
              userId: 'legacy-sup',
              name: 'State Reviewer Legacy',
              role: 'supervisor',
              allowedStates: ['Maharashtra'],
              allowedDistricts: ['*'],
            },
          }),
        } as Response;
      }
      return { ok: false, status: 404, json: async () => ({}) } as Response;
    }) as typeof fetch;

    const onAutoRedirect = vi.fn();
    render(
      <LeadershipOtpFlow
        isModal={false}
        autoRedirectOnExistingSession={true}
        onAutoRedirect={onAutoRedirect}
      />
    );

    await waitFor(() => {
      expect(screen.getByText(/Active Session Verified/i)).toBeDefined();
    });
    expect(onAutoRedirect).not.toHaveBeenCalled();
  });

  it('4. LeadershipLoginPage auto-replaces via router.replace to returnUrl/next/redirect for active admin session with zero OTP quota used', async () => {
    (globalThis as any).__TEST_ENABLE_SESSION_FETCH__ = true;
    mockSearchParams = new URLSearchParams('next=%2Fsupervisor%2Fregistrations%3Fid%3Dreg-777');

    let requestCodeCalls = 0;
    global.fetch = vi.fn(async (url: RequestInfo | URL) => {
      const urlStr = String(url);
      if (urlStr.includes('/api/auth/leader/status')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ status: 'success', data: { emailAuthEnabled: true, authMode: 'hybrid' } }),
        } as Response;
      }
      if (urlStr.includes('/api/auth/session')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            status: 'success',
            data: {
              isVerified: true,
              userId: 'lead-farid',
              name: 'Farid Sayyed',
              role: 'ADMIN',
              allowedStates: ['*'],
              allowedDistricts: ['*'],
            },
          }),
        } as Response;
      }
      if (urlStr.includes('/api/auth/leader/request-code')) {
        requestCodeCalls += 1;
      }
      return { ok: false, status: 401, json: async () => ({ status: 'error' }) } as Response;
    }) as typeof fetch;

    render(<LeadershipLoginPage />);

    await waitFor(() => {
      expect(mockRouterReplace).toHaveBeenCalledWith('/supervisor/registrations?id=reg-777');
    });
    expect(mockRouterPush).not.toHaveBeenCalled();
    expect(requestCodeCalls).toBe(0);
  });

  it('5. EvaluationLoginModal opens on initialTab="leadership", allows switching tabs freely without snapping back, and preserves returnUrl', async () => {
    global.fetch = vi.fn(async (url: RequestInfo | URL) => {
      const urlStr = String(url);
      if (urlStr.includes('/api/auth/leader/status')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ status: 'success', data: { emailAuthEnabled: true, authMode: 'hybrid' } }),
        } as Response;
      }
      return { ok: false, status: 401, json: async () => ({ status: 'error' }) } as Response;
    }) as typeof fetch;

    const { rerender } = render(
      <EvaluationLoginModal
        isOpen={true}
        onClose={vi.fn()}
        initialTab="leadership"
        returnUrl="/supervisor/registrations?id=reg-123"
      />
    );

    const adminTab = screen.getByRole('tab', { name: /Administration/i });
    const stateTab = screen.getByRole('tab', { name: /State Team/i });
    expect(adminTab.getAttribute('aria-selected')).toBe('true');
    expect(stateTab.getAttribute('aria-selected')).toBe('false');

    // User switches to State Team while modal stays open — must stay on State Team (Adjustment 1)
    fireEvent.click(stateTab);
    await waitFor(() => {
      expect(stateTab.getAttribute('aria-selected')).toBe('true');
      expect(adminTab.getAttribute('aria-selected')).toBe('false');
    });

    // Closing and reopening re-initializes activeTab to initialTab
    rerender(
      <EvaluationLoginModal
        isOpen={false}
        onClose={vi.fn()}
        initialTab="leadership"
        returnUrl="/supervisor/registrations?id=reg-123"
      />
    );
    rerender(
      <EvaluationLoginModal
        isOpen={true}
        onClose={vi.fn()}
        initialTab="leadership"
        returnUrl="/supervisor/registrations?id=reg-123"
      />
    );
    expect(screen.getByRole('tab', { name: /Administration/i }).getAttribute('aria-selected')).toBe('true');
  });

  it('6. EvaluationLoginModal preserves returnUrl on Admin Gate unlock and Active Session continue', async () => {
    window.sessionStorage.setItem('csc_admin_gate_token', 'signed.heart.gate.tok');
    global.fetch = vi.fn(async (url: RequestInfo | URL) => {
      if (String(url).includes('/api/auth/staff-access/gate')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            status: 'success',
            mode: 'administration',
            data: { gateToken: 'signed.gate.tok', redirectUrl: '/leadership/login?gate=1' },
          }),
        } as Response;
      }
      return { ok: false, status: 404, json: async () => ({}) } as Response;
    }) as typeof fetch;

    const { unmount } = render(
      <EvaluationLoginModal
        isOpen={true}
        onClose={vi.fn()}
        requireAccessCodeGate={true}
        initialTab="leadership"
        returnUrl="/supervisor/registrations?id=reg-123"
      />
    );

    const gateInput = screen.getByLabelText(/State PIN or Administration Access Code/i);
    fireEvent.change(gateInput, { target: { value: '132' } });
    fireEvent.click(screen.getByRole('button', { name: /Unlock Staff Access/i }));

    await waitFor(() => {
      expect(mockRouterPush).toHaveBeenCalledWith(
        '/leadership/login?gate=1&returnUrl=%2Fsupervisor%2Fregistrations%3Fid%3Dreg-123'
      );
    });
    unmount();

    // Active session card inside modal navigates to returnUrl instead of hardcoded /supervisor
    mockRouterPush.mockClear();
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
    render(
      <EvaluationLoginModal
        isOpen={true}
        onClose={vi.fn()}
        initialTab="leadership"
        returnUrl="/supervisor/registrations?id=reg-123"
      />
    );
    fireEvent.click(screen.getByRole('button', { name: /Continue to Registrations Review/i }));
    await waitFor(() => {
      expect(mockRouterPush).toHaveBeenCalledWith('/supervisor/registrations?id=reg-123');
    });
  });

  it('7. /supervisor/registrations shows loading state while isLoaded=false (never flashes login buttons) and passes returnUrl once loaded', () => {
    mockUseEvaluationAccess.mockReturnValue({
      isUnlocked: false,
      isAuthenticated: false,
      isLoading: true,
      isLoaded: false,
      user: null,
      login: vi.fn(),
      logout: vi.fn(),
      unlock: vi.fn(),
      lock: vi.fn(),
      toggle: vi.fn(),
    });

    const { rerender } = render(<PendingRegistrationsPage />);
    expect(screen.getByText(/Loading Administrator Review/i)).toBeDefined();
    expect(screen.queryByRole('button', { name: /Open Staff Access/i })).toBeNull();
    expect(screen.queryByRole('link', { name: /Sign in with email OTP/i })).toBeNull();

    // Once session check completes and confirms unauthenticated, sign-in prompt renders with preserved returnUrl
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
    rerender(<PendingRegistrationsPage />);

    const otpLink = screen.getByRole('link', { name: /Sign in with email OTP/i });
    expect(otpLink.getAttribute('href')).toBe(
      '/leadership/login?returnUrl=%2Fsupervisor%2Fregistrations%3Fid%3Dreg-123'
    );

    // Clicking Open Staff Access opens EvaluationLoginModal on Administration tab directly
    global.fetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ status: 'success', data: { emailAuthEnabled: true, authMode: 'hybrid' } }),
    }) as Response) as typeof fetch;

    fireEvent.click(screen.getByRole('button', { name: /Open Staff Access/i }));
    expect(screen.getByRole('tab', { name: /Administration/i }).getAttribute('aria-selected')).toBe('true');
  });

  it('8. verifyStateTeamOtp and notify endpoint send single canonical approval email without duplicate quota burn', async () => {
    process.env.ADMIN_NOTIFICATION_EMAIL = 'faridsayyed1010@gmail.com';
    delete process.env.APP_BASE_URL;
    delete process.env.NEXT_PUBLIC_APP_URL;

    const store = new MemoryOnboardingStore();
    setOnboardingStoreForTesting(store);
    MockEmailStore.clear();

    const otpReq = await requestStateTeamOtp({
      firstName: 'Asha',
      lastName: 'Nair',
      workEmail: 'asha.nair@partner.org',
      requestedState: 'Maharashtra',
      organization: 'Partner Org',
    });
    expect(otpReq.success).toBe(true);
    const otpMail = MockEmailStore.getLastFor('asha.nair@partner.org');
    const code = otpMail!.text.match(/\b\d{6}\b/)![0];

    MockEmailStore.clear();
    const verifyRes = await verifyStateTeamOtp({
      workEmail: 'asha.nair@partner.org',
      code,
    });
    expect(verifyRes.success).toBe(true);

    const adminEmailsAfterVerify = MockEmailStore.getAll().filter(
      (e) => e.to === 'faridsayyed1010@gmail.com'
    );
    expect(adminEmailsAfterVerify).toHaveLength(1);
    expect(adminEmailsAfterVerify[0].html).toContain(
      `https://childcare.allianceindia.org/supervisor/registrations?id=${verifyRes.registration.id}`
    );

    // Calling notify route without env overrides still emits canonical childcare.allianceindia.org URL
    const adminToken = createSessionToken({
      userId: 'admin-1',
      username: 'admin',
      name: 'Admin',
      role: 'ADMIN',
      allowedStates: ['*'],
      allowedDistricts: ['*'],
    });
    const notifyRes = await notifyRegistrationRoute(
      new NextRequest(`http://localhost:3000/api/admin/registrations/${verifyRes.registration.id}/notify`, {
        method: 'POST',
        headers: {
          cookie: `evaluation_session_token=${adminToken}`,
          origin: 'http://localhost:3000',
        },
      }),
      { params: { id: verifyRes.registration.id } }
    );
    const notifyJson = await notifyRes.json();
    expect(notifyRes.status).toBe(200);
    expect(notifyJson.data.reviewUrl).toBe(
      `https://childcare.allianceindia.org/supervisor/registrations?id=${verifyRes.registration.id}`
    );
  });
});
