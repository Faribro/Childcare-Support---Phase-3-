/**
 * DynamicStaffAccessGate.test.tsx
 *
 * UI tests verifying:
 * 1. AnimatedHeartUnlock ignores double-clicks (2 taps + stale gap > 900ms) and always requires 3 consecutive taps even when isUnlocked=true
 * 2. EvaluationLoginModal with requireAccessCodeGate=true shows dynamic header & state-scoped auth on 3-digit LGD PIN
 * 3. EvaluationLoginModal redirects to /leadership/login?gate=1 when Administration access code succeeds
 * 4. LeadershipOtpFlow with gateUnlocked=true populates Administration dropdown via /api/auth/leader/gate with { id, name, email } and NO titles
 */

import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { AnimatedHeartUnlock } from '@/components/ui/AnimatedHeartUnlock';
import { EvaluationLoginModal } from '@/components/auth/EvaluationLoginModal';
import { CompactMasthead } from '@/components/layout/CompactMasthead';
import { LeadershipOtpFlow } from '@/components/auth/LeadershipOtpFlow';
import { StateTeamPortalPageClient } from '@/components/auth/StateTeamPortalPageClient';

const mockPush = vi.fn();

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    push: mockPush,
    replace: vi.fn(),
    prefetch: vi.fn(),
    back: vi.fn(),
  }),
  usePathname: () => '/app',
  useSearchParams: () => new URLSearchParams(),
}));

describe('Dynamic Staff Access Gate UI Flows', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    sessionStorage.clear();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    localStorage.clear();
    sessionStorage.clear();
  });

  it('AnimatedHeartUnlock rejects arbitrary rapid taps (3, 5, 10 taps), never opens Staff Access modal, and resets invalid sequences', async () => {
    vi.useFakeTimers();
    const events: CustomEvent[] = [];
    const listener = (e: Event) => events.push(e as CustomEvent);
    window.addEventListener('child_nutrition:open_login_modal', listener);

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: false,
      status: 403,
      json: async () => ({ status: 'error', message: 'Invalid sequence' }),
    } as Response);

    render(<AnimatedHeartUnlock />);
    const heart = screen.getByTestId('numbered-heart-trigger');

    // Arbitrary 3 rapid clicks must NOT open Staff Access modal or verify immediately
    fireEvent.click(heart, { button: 0 });
    fireEvent.click(heart, { button: 0 });
    fireEvent.click(heart, { button: 0 });
    expect(events).toHaveLength(0);
    expect(fetchSpy).not.toHaveBeenCalled();

    // Wait 900ms (locks slot 1 as 3), wait >6000ms idle timeout -> sequence resets cleanly
    await act(async () => {
      vi.advanceTimersByTime(900);
    });
    await act(async () => {
      vi.advanceTimersByTime(6100);
    });
    expect(screen.getByTestId('heart-sequence-badge').textContent).toBe('0·-·-');
    expect(events).toHaveLength(0);

    // 10 rapid taps in one slot resets as wrong without hitting server or opening modal
    for (let i = 0; i < 10; i++) {
      fireEvent.click(heart, { button: 0 });
    }
    expect(screen.getByTestId('heart-sequence-badge').textContent).toBe('✕');
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(events).toHaveLength(0);

    // Wait 900ms wrong-feedback reset -> back to 0·-·-
    await act(async () => {
      vi.advanceTimersByTime(950);
    });
    expect(screen.getByTestId('heart-sequence-badge').textContent).toBe('0·-·-');

    // Invalid 3-digit sequence (e.g., 2->2->2) submits to gate and rejects cleanly without navigation or modal
    for (let s = 0; s < 3; s++) {
      fireEvent.click(heart, { button: 0 });
      fireEvent.click(heart, { button: 0 });
      await act(async () => {
        vi.advanceTimersByTime(900);
      });
    }
    await act(async () => {
      await Promise.resolve();
    });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(mockPush).not.toHaveBeenCalled();
    expect(events).toHaveLength(0);

    window.removeEventListener('child_nutrition:open_login_modal', listener);
  });

  it('AnimatedHeartUnlock displays active indicator when session unlocked while never firing generic modal on taps', () => {
    localStorage.setItem('child_nutrition_evaluation_unlocked', 'true');
    localStorage.setItem(
      'child_nutrition:user_session_v1',
      JSON.stringify({
        userId: 'coord-1',
        name: 'Meera',
        role: 'STATE_REVIEWER',
        allowedStates: ['Maharashtra'],
        allowedDistricts: [],
        isVerified: true,
      })
    );

    const events: CustomEvent[] = [];
    const listener = (e: Event) => events.push(e as CustomEvent);
    window.addEventListener('child_nutrition:open_login_modal', listener);

    render(<AnimatedHeartUnlock />);
    const heart = screen.getByRole('button', { name: /Administration Portal Active/i });
    expect(screen.getByTestId('heart-sequence-badge').textContent).toBe('✓');

    fireEvent.click(heart, { button: 0 });
    fireEvent.click(heart, { button: 0 });
    fireEvent.click(heart, { button: 0 });
    expect(events).toHaveLength(0);

    window.removeEventListener('child_nutrition:open_login_modal', listener);
  });

  it('Enforces Heart Gate before any generic PIN modal: Staff Access button is disabled and requireAccessCodeGate is blocked until Heart unlocks', async () => {
    window.sessionStorage.clear();
    render(<CompactMasthead />);

    const lockedBtn = screen.getByRole('button', { name: /Staff Access Locked/i }) as HTMLButtonElement;
    expect(lockedBtn.disabled).toBe(true);
    fireEvent.click(lockedBtn);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByText(/Enter State Code or Administration Code/i)).toBeNull();

    // Even if EvaluationLoginModal is rendered directly with requireAccessCodeGate=true without heart unlock,
    // the generic PIN form never renders until csc_admin_gate_token is unlocked via Heart.
    render(<EvaluationLoginModal isOpen={true} onClose={vi.fn()} requireAccessCodeGate={true} />);
    expect(screen.getByTestId('heart-gate-locked-notice')).toBeDefined();
    expect(screen.queryByText(/Enter State Code or Administration Code/i)).toBeNull();
    expect(screen.queryByLabelText(/State PIN or Administration Access Code/i)).toBeNull();
  });

  it('EvaluationLoginModal with requireAccessCodeGate shows dynamic State header and locks State Team UI on PIN 147 once Heart gate unlocked', async () => {
    window.sessionStorage.setItem('csc_admin_gate_token', 'heart.unlocked.gate.token');
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url: any) => {
      if (typeof url === 'string' && url.includes('/api/auth/staff-access/gate')) {
        return {
          ok: true,
          json: async () => ({
            status: 'success',
            mode: 'state_team',
            data: {
              state: 'Maharashtra',
              stateGateCode: '147',
              lgdNumericCode: '027',
              isoCode: 'IN-MH',
            },
          }),
        } as Response;
      }
      return { ok: false, json: async () => ({ status: 'error' }) } as Response;
    });

    render(<EvaluationLoginModal isOpen={true} onClose={vi.fn()} requireAccessCodeGate={true} />);

    expect(screen.getByText('Staff Access')).toBeDefined();
    expect(screen.queryByText(/Enter State Code or Administration Code/i)).toBeNull();
    expect(screen.queryByRole('tab', { name: /Administration/i })).toBeNull();

    const codeInput = screen.getByLabelText(/State PIN or Administration Access Code/i);
    fireEvent.change(codeInput, { target: { value: '147' } });
    fireEvent.click(screen.getByRole('button', { name: /Unlock Staff Access/i }));

    await waitFor(() => {
      expect(screen.getByText('Staff Access — Maharashtra')).toBeDefined();
    });

    expect(screen.queryByText(/Maharashtra State Team • PIN 147/i)).toBeNull();
    expect(screen.queryByRole('tab', { name: /Administration/i })).toBeNull();
    expect(screen.getByRole('tab', { name: /Sign in with email OTP/i })).toBeDefined();

    // Switch to Request access and confirm state selector is locked to Maharashtra (no dropdown)
    fireEvent.click(screen.getByRole('tab', { name: /Request access/i }));
    expect(screen.getByText(/State Scope \(Locked by PIN\)/i)).toBeDefined();
    expect(screen.queryByRole('combobox')).toBeNull();
  });

  it('EvaluationLoginModal stores gateToken in sessionStorage and redirects to /leadership/login?gate=1 on Administration gate code once Heart gate unlocked', async () => {
    const onClose = vi.fn();
    window.sessionStorage.clear();
    window.sessionStorage.setItem('csc_admin_gate_token', 'heart.unlocked.gate.token');
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url: any) => {
      if (typeof url === 'string' && url.includes('/api/auth/staff-access/gate')) {
        return {
          ok: true,
          json: async () => ({
            status: 'success',
            mode: 'administration',
            gateToken: 'signed.gate.token.value',
            data: {
              redirectUrl: '/leadership/login?gate=1',
              gateToken: 'signed.gate.token.value',
              leaders: [
                { id: 'lead-1', name: 'Rajiv Menon', email: 'rajiv.menon@example.org' },
              ],
            },
          }),
        } as Response;
      }
      return { ok: false, json: async () => ({ status: 'error' }) } as Response;
    });

    render(<EvaluationLoginModal isOpen={true} onClose={onClose} requireAccessCodeGate={true} />);

    fireEvent.change(screen.getByLabelText(/State PIN or Administration Access Code/i), {
      target: { value: 'ADMIN-CODE-SECRET' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Unlock Staff Access/i }));

    await waitFor(() => {
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(mockPush).toHaveBeenCalledWith('/leadership/login?gate=1');
    });
    expect(window.sessionStorage.getItem('csc_admin_gate_token')).toBe('signed.gate.token.value');
  });

  it('LeadershipOtpFlow attaches X-Admin-Gate header from sessionStorage when fetching /api/auth/leader/gate and clears it on 401', async () => {
    window.sessionStorage.setItem('csc_admin_gate_token', 'header-fallback-token-123');
    let capturedHeaders: any = null;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url: any, init?: RequestInit) => {
      if (typeof url === 'string' && url.includes('/api/auth/leader/status')) {
        return {
          ok: true,
          json: async () => ({
            status: 'success',
            data: { emailAuthEnabled: true, authMode: 'email_only' },
          }),
        } as Response;
      }
      if (typeof url === 'string' && url.includes('/api/auth/leader/gate')) {
        capturedHeaders = init?.headers;
        return {
          ok: false,
          status: 401,
          json: async () => ({ status: 'error', code: 'AUTH_REQUIRED' }),
        } as Response;
      }
      return { ok: false } as Response;
    });

    render(<LeadershipOtpFlow isModal={false} gateUnlocked={true} />);

    await waitFor(() => {
      expect(capturedHeaders).not.toBeNull();
      expect(window.sessionStorage.getItem('csc_admin_gate_token')).toBeNull();
    });
    expect((capturedHeaders as Record<string, string>)['X-Admin-Gate']).toBe('header-fallback-token-123');
  });

  it('LeadershipOtpFlow with gateUnlocked=true populates Administration dropdown via /api/auth/leader/gate with name & email only (no titles)', async () => {
    window.sessionStorage.clear();
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url: any) => {
      if (typeof url === 'string' && url.includes('/api/auth/leader/status')) {
        return {
          ok: true,
          json: async () => ({
            status: 'success',
            data: { emailAuthEnabled: true, authMode: 'email_only' },
          }),
        } as Response;
      }
      if (typeof url === 'string' && url.includes('/api/auth/leader/gate')) {
        return {
          ok: true,
          json: async () => ({
            status: 'success',
            data: {
              leaders: [
                { id: 'lead-rajiv', name: 'Rajiv Menon', email: 'rajiv.menon@example.org' },
                { id: 'lead-ananya', name: 'Dr. Ananya Roy', email: 'ananya.roy@example.org' },
              ],
            },
          }),
        } as Response;
      }
      return { ok: false } as Response;
    });

    render(<LeadershipOtpFlow isModal={false} gateUnlocked={true} />);

    await waitFor(() => {
      expect(screen.getByRole('combobox')).toBeDefined();
    });

    fireEvent.click(screen.getByRole('combobox'));

    await waitFor(() => {
      expect(screen.getByText('rajiv.menon@example.org')).toBeDefined();
      expect(screen.getByText('ananya.roy@example.org')).toBeDefined();
    });
    expect(screen.queryByText(/Senior Technical Lead/i)).toBeNull();
    expect(screen.queryByText(/National Programme Director/i)).toBeNull();

    // Clicking an entry selects that admin's email cleanly
    fireEvent.click(screen.getByText('Rajiv Menon'));
    expect(screen.getByText('rajiv.menon@example.org')).toBeDefined();
  });

  it('LeadershipOtpFlow clears csc_admin_gate_token from sessionStorage once leadership login completes', async () => {
    window.sessionStorage.setItem('csc_admin_gate_token', 'header-fallback-token-complete');
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url: any) => {
      if (typeof url === 'string' && url.includes('/api/auth/leader/status')) {
        return {
          ok: true,
          json: async () => ({
            status: 'success',
            data: { emailAuthEnabled: true, authMode: 'email_only' },
          }),
        } as Response;
      }
      if (typeof url === 'string' && url.includes('/api/auth/leader/gate')) {
        return {
          ok: true,
          json: async () => ({
            status: 'success',
            data: {
              leaders: [
                { id: 'lead-rajiv', name: 'Rajiv Menon', email: 'rajiv.menon@example.org' },
              ],
            },
          }),
        } as Response;
      }
      if (typeof url === 'string' && url.includes('/api/auth/leader/request-code')) {
        return {
          ok: true,
          json: async () => ({ status: 'success', message: 'Code sent.' }),
        } as Response;
      }
      if (typeof url === 'string' && url.includes('/api/auth/leader/verify-code')) {
        return {
          ok: true,
          json: async () => ({
            status: 'success',
            data: {
              user: {
                id: 'lead-rajiv',
                name: 'Rajiv Menon',
                email: 'rajiv.menon@example.org',
                role: 'LEADERSHIP',
              },
            },
          }),
        } as Response;
      }
      if (typeof url === 'string' && url.includes('/api/auth/session')) {
        return {
          ok: true,
          json: async () => ({
            status: 'success',
            data: {
              isVerified: true,
              userId: 'lead-rajiv',
              name: 'Rajiv Menon',
              email: 'rajiv.menon@example.org',
              role: 'LEADERSHIP',
              allowedStates: ['*'],
              allowedDistricts: ['*'],
            },
          }),
        } as Response;
      }
      return { ok: false } as Response;
    });

    const onSuccess = vi.fn();
    render(<LeadershipOtpFlow isModal={false} gateUnlocked={true} onSuccess={onSuccess} />);

    await waitFor(() => {
      expect(screen.getByRole('combobox')).toBeDefined();
    });
    // Token still in sessionStorage while on step 1 after 200 gate fetch
    expect(window.sessionStorage.getItem('csc_admin_gate_token')).toBe('header-fallback-token-complete');

    fireEvent.click(screen.getByRole('combobox'));
    await waitFor(() => {
      expect(screen.getByText('Rajiv Menon')).toBeDefined();
    });
    fireEvent.click(screen.getByText('Rajiv Menon'));
    fireEvent.click(screen.getByRole('button', { name: /Sign in with email OTP/i }));

    await waitFor(() => {
      expect(screen.getByLabelText(/6-Digit Verification Code/i)).toBeDefined();
    });

    fireEvent.change(screen.getByLabelText(/6-Digit Verification Code/i), {
      target: { value: '123456' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Verify & Sign In/i }));

    await waitFor(() => {
      expect(window.sessionStorage.getItem('csc_admin_gate_token')).toBeNull();
    });
  });

  it('StateTeamPortalPageClient enforces dedicated State Gate Code before revealing Maharashtra OTP/Signup form and attaches X-State-Gate', async () => {
    const fetchCalls: Array<{ url: string; headers?: Record<string, string>; body?: any }> = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url: any, init?: RequestInit) => {
      const parsedBody = init?.body ? JSON.parse(String(init.body)) : undefined;
      fetchCalls.push({
        url: String(url),
        headers: init?.headers as Record<string, string>,
        body: parsedBody,
      });

      if (String(url).includes('/api/auth/staff-access/gate')) {
        if (parsedBody?.code === '147' && parsedBody?.expectedState === 'Maharashtra') {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              status: 'success',
              mode: 'state_team',
              stateGateToken: 'mh.signed.state.token',
              data: {
                state: 'Maharashtra',
                stateGateCode: '147',
                lgdNumericCode: '027',
                isoCode: 'MH',
                stateGateToken: 'mh.signed.state.token',
              },
            }),
          } as Response;
        }
        return {
          ok: false,
          status: 403,
          json: async () => ({
            status: 'error',
            message: 'That code belongs to a different state.',
          }),
        } as Response;
      }

      if (String(url).includes('/api/auth/state-team/login-otp/request')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ status: 'success', message: 'Verification code sent.' }),
        } as Response;
      }

      return { ok: false, status: 404, json: async () => ({}) } as Response;
    });

    const { container } = render(
      <StateTeamPortalPageClient canonicalStateName="Maharashtra" stateIsoCode="MH" />
    );

    // Must NOT contain state PIN or expose StateTeamAuthFlow before gate verification
    expect(container.innerHTML).not.toContain('147');
    expect(screen.queryByLabelText(/Official Email Address/i)).toBeNull();

    // Entering another state's PIN (111) fails and leaves flow locked
    const gateInput = screen.getByLabelText(/Maharashtra 3-Digit State Gate Code/i);
    fireEvent.change(gateInput, { target: { value: '111' } });
    fireEvent.click(screen.getByRole('button', { name: /Unlock Maharashtra Sign-In/i }));

    await waitFor(() => {
      expect(screen.getByText(/That code belongs to a different state/i)).toBeDefined();
    });
    expect(screen.queryByLabelText(/Official Email Address/i)).toBeNull();

    // Entering valid 147 stores csc_state_gate_token and unlocks locked Maharashtra StateTeamAuthFlow
    fireEvent.change(gateInput, { target: { value: '147' } });
    fireEvent.click(screen.getByRole('button', { name: /Unlock Maharashtra Sign-In/i }));

    await waitFor(() => {
      expect(screen.getByText(/Maharashtra Gate Verified/i)).toBeDefined();
    });
    expect(window.sessionStorage.getItem('csc_state_gate_token')).toBe('mh.signed.state.token');

    // Sending OTP attaches X-State-Gate header + expectedState='Maharashtra'
    const emailInput = screen.getByLabelText(/Official Email Address/i);
    fireEvent.change(emailInput, { target: { value: 'coord.mh@example.org' } });
    fireEvent.click(screen.getByRole('button', { name: /Sign in with email OTP/i }));

    await waitFor(() => {
      const otpCall = fetchCalls.find((c) => c.url.includes('/api/auth/state-team/login-otp/request'));
      expect(otpCall).toBeDefined();
      expect(otpCall!.headers?.['X-State-Gate']).toBe('mh.signed.state.token');
      expect(otpCall!.body).toEqual(
        expect.objectContaining({
          workEmail: 'coord.mh@example.org',
          expectedState: 'Maharashtra',
          requestId: expect.any(String),
        })
      );
    });
  });
});
