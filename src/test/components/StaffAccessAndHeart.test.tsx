import React from 'react';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { AnimatedHeartUnlock } from '@/components/ui/AnimatedHeartUnlock';
import { StateTeamAuthFlow } from '@/components/auth/StateTeamAuthFlow';

const mockPush = vi.fn();

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: mockPush, replace: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => '/app',
}));

describe('Numbered-Heart Cadence Entry & State Team Staff Access UI', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    mockPush.mockReset();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.useRealTimers();
    localStorage.clear();
    sessionStorage.clear();
  });

  it('requires 1->3->4 heart cadence to verify server-side and NEVER opens Staff Access modal or exposes secrets', async () => {
    vi.useFakeTimers();
    const openedEvents: Event[] = [];
    const listener = (e: Event) => openedEvents.push(e);
    window.addEventListener('child_nutrition:open_login_modal', listener);

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        status: 'success',
        mode: 'administration',
        data: {
          gateType: 'administration',
          redirectUrl: '/leadership/login?gate=1',
          gateToken: 'signed.heart.gate.token',
        },
      }),
    } as Response);

    const { container } = render(<AnimatedHeartUnlock onNavigate={mockPush} />);
    const heartBtn = screen.getByTestId('numbered-heart-trigger');

    expect(container.innerHTML).not.toContain('132');
    expect(container.innerHTML).not.toContain('134');

    // Digit 1 (1 tap + >850ms pause)
    fireEvent.click(heartBtn);
    await act(async () => {
      vi.advanceTimersByTime(900);
    });
    expect(fetchSpy).not.toHaveBeenCalled();

    // Digit 2 (3 taps + >850ms pause)
    fireEvent.click(heartBtn);
    fireEvent.click(heartBtn);
    fireEvent.click(heartBtn);
    await act(async () => {
      vi.advanceTimersByTime(900);
    });
    expect(fetchSpy).not.toHaveBeenCalled();

    // Digit 3 (4 taps + >850ms pause) -> submits sequence "134" to server
    fireEvent.click(heartBtn);
    fireEvent.click(heartBtn);
    fireEvent.click(heartBtn);
    fireEvent.click(heartBtn);
    await act(async () => {
      vi.advanceTimersByTime(900);
      await Promise.resolve();
    });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toContain('/api/auth/staff-access/gate');
    expect(JSON.parse(String(init.body))).toEqual({ code: '134', channel: 'heart' });
    expect(sessionStorage.getItem('csc_admin_gate_token')).toBe('signed.heart.gate.token');
    expect(mockPush).toHaveBeenCalledWith('/leadership/login?gate=1');

    // Never dispatches generic Staff Access modal or sets local auth state
    expect(openedEvents.length).toBe(0);
    expect(localStorage.getItem('child_nutrition_evaluation_unlocked')).toBeNull();
    expect(localStorage.getItem('child_nutrition:user_session_v1')).toBeNull();

    window.removeEventListener('child_nutrition:open_login_modal', listener);
  });

  it('supports keyboard Enter / Space cadence on heart trigger and ignores auto-repeat keys', async () => {
    vi.useFakeTimers();
    const openedEvents: Event[] = [];
    const listener = (e: Event) => openedEvents.push(e);
    window.addEventListener('child_nutrition:open_login_modal', listener);

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        status: 'success',
        mode: 'administration',
        data: {
          gateType: 'administration',
          redirectUrl: '/leadership/login?gate=1',
          gateToken: 'signed.kbd.token',
        },
      }),
    } as Response);

    render(<AnimatedHeartUnlock onNavigate={mockPush} />);
    const heartBtn = screen.getByTestId('numbered-heart-trigger');

    // Repeat Enter events must be ignored so holding key does not over-count
    fireEvent.keyDown(heartBtn, { key: 'Enter' });
    fireEvent.keyDown(heartBtn, { key: 'Enter', repeat: true });
    await act(async () => {
      vi.advanceTimersByTime(900);
    });

    // Escape resets active sequence cleanly back to 0·-·- with badge strictly below heart visual
    fireEvent.keyDown(heartBtn, { key: ' ' });
    fireEvent.keyDown(heartBtn, { key: 'Escape' });
    const badgeEl = screen.getByTestId('heart-sequence-badge');
    const visualEl = screen.getByTestId('animated-heart-visual');
    expect(badgeEl.textContent).toBe('0·-·-');
    expect(visualEl.compareDocumentPosition(badgeEl) & 4).toBeTruthy();
    expect(badgeEl.className).not.toContain('absolute');

    // Full 1 -> 3 -> 4 keyboard entry
    fireEvent.keyDown(heartBtn, { key: 'Enter' });
    await act(async () => {
      vi.advanceTimersByTime(900);
    });
    fireEvent.keyDown(heartBtn, { key: ' ' });
    fireEvent.keyDown(heartBtn, { key: 'Enter' });
    fireEvent.keyDown(heartBtn, { key: ' ' });
    await act(async () => {
      vi.advanceTimersByTime(900);
    });
    for (let i = 0; i < 4; i++) {
      fireEvent.keyDown(heartBtn, { key: 'Enter' });
    }
    await act(async () => {
      vi.advanceTimersByTime(900);
      await Promise.resolve();
    });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({ code: '134', channel: 'heart' });
    expect(mockPush).toHaveBeenCalledWith('/leadership/login?gate=1');
    expect(openedEvents.length).toBe(0);

    window.removeEventListener('child_nutrition:open_login_modal', listener);
  });

  it('keeps verified uninvited State Team applicant at Pending Approval without unlocking dashboard', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url: any) => {
      if (typeof url === 'string' && url.includes('/api/auth/state-team/register')) {
        return {
          ok: true,
          json: async () => ({
            status: 'success',
            message: 'Verification code sent.',
          }),
        } as Response;
      }
      if (typeof url === 'string' && url.includes('/api/auth/state-team/verify-otp')) {
        return {
          ok: true,
          json: async () => ({
            status: 'success',
            registrationStatus: 'PENDING_APPROVAL',
            sessionActive: false,
            data: {
              registration: { id: 'reg-1', status: 'PENDING_APPROVAL' },
              session: null,
            },
          }),
        } as Response;
      }
      return { ok: false } as Response;
    });

    render(<StateTeamAuthFlow />);

    fireEvent.click(screen.getByRole('tab', { name: /Request access/i }));
    fireEvent.change(screen.getByLabelText(/Email address/i), { target: { value: 'staff@allianceindia.org' } });
    fireEvent.change(screen.getByLabelText(/First Name/i), { target: { value: 'Rohan' } });
    fireEvent.change(screen.getByLabelText(/Organization/i), { target: { value: 'Partner' } });
    fireEvent.click(screen.getByRole('button', { name: /Request access/i }));

    await waitFor(() => {
      expect(screen.getByLabelText(/6-Digit Code/i)).toBeDefined();
    });

    fireEvent.change(screen.getByLabelText(/6-Digit Code/i), { target: { value: '123456' } });
    fireEvent.click(screen.getByRole('button', { name: /Verify & Unlock/i }));

    await waitFor(() => {
      expect(screen.getByText(/Request Submitted — Pending Administration Approval/i)).toBeDefined();
    });

    expect(localStorage.getItem('child_nutrition_evaluation_unlocked')).toBeNull();
    expect(screen.queryByText(/Continue to State Team Workspace/i)).toBeNull();
  });

  it('allows zero-free 1->4->7 heart cadence to store csc_state_gate_token and route to /staff/state/mh?gate=1 without unlocking Admin', async () => {
    vi.useFakeTimers();

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        status: 'success',
        mode: 'state_team',
        stateGateToken: 'mh.heart.gate.token',
        data: {
          state: 'Maharashtra',
          stateGateCode: '147',
          lgdNumericCode: '027',
          isoCode: 'MH',
          redirectUrl: '/staff/state/mh?gate=1',
          stateGateToken: 'mh.heart.gate.token',
        },
      }),
    } as Response);

    render(<AnimatedHeartUnlock onNavigate={mockPush} />);
    const heartBtn = screen.getByTestId('numbered-heart-trigger');

    // 1 -> 4 -> 7 cadence on Heart
    fireEvent.click(heartBtn);
    await act(async () => {
      vi.advanceTimersByTime(900);
    });
    for (let i = 0; i < 4; i++) fireEvent.click(heartBtn);
    await act(async () => {
      vi.advanceTimersByTime(900);
    });
    for (let i = 0; i < 7; i++) fireEvent.click(heartBtn);
    await act(async () => {
      vi.advanceTimersByTime(900);
      await Promise.resolve();
    });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({ code: '147', channel: 'heart' });
    expect(sessionStorage.getItem('csc_state_gate_token')).toBe('mh.heart.gate.token');
    expect(sessionStorage.getItem('csc_admin_gate_token')).toBeNull();
    expect(mockPush).toHaveBeenCalledWith('/staff/state/mh?gate=1');
  });
});
