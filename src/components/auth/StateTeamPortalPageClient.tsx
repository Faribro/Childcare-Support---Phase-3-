'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { AlertTriangle, KeyRound, Lock, CheckCircle2 } from 'lucide-react';
import { platformRegistry } from '@/lib/platform/platformRegistry';
import { StateTeamAuthFlow } from '@/components/auth/StateTeamAuthFlow';

const STATE_GATE_STORAGE_KEY = 'csc_state_gate_token';

interface StateTeamPortalPageClientProps {
  canonicalStateName: string;
  stateIsoCode: string;
}

export function StateTeamPortalPageClient({
  canonicalStateName,
  stateIsoCode: _stateIsoCode,
}: StateTeamPortalPageClientProps) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const gateQueryFlag = searchParams?.get('gate') === '1';
  const requestedMode = searchParams?.get('mode');
  const initialSubTab =
    requestedMode === 'register' || (gateQueryFlag && requestedMode !== 'signin')
      ? 'register'
      : 'signin';

  const [gateCodeInput, setGateCodeInput] = useState('');
  const [isVerifyingGate, setIsVerifyingGate] = useState(false);
  const [isAutoVerifyingGate, setIsAutoVerifyingGate] = useState(gateQueryFlag);
  const [gateError, setGateError] = useState<string | null>(null);
  const [gateUnlocked, setGateUnlocked] = useState(false);
  const [verifiedStateCode, setVerifiedStateCode] = useState<string | undefined>(undefined);
  const [stateGateToken, setStateGateToken] = useState<string | null>(null);

  useEffect(() => {
    setGateCodeInput('');
    setGateUnlocked(false);
    setVerifiedStateCode(undefined);
    setStateGateToken(null);
    setGateError(null);

    const storedToken =
      typeof window !== 'undefined'
        ? (() => {
            try {
              return window.sessionStorage.getItem(STATE_GATE_STORAGE_KEY)?.trim() || null;
            } catch {
              return null;
            }
          })()
        : null;

    if (!gateQueryFlag && !storedToken) {
      setIsAutoVerifyingGate(false);
      return;
    }

    setIsAutoVerifyingGate(true);
    let cancelled = false;
    (async () => {
      try {
        const headers: Record<string, string> = {};
        if (storedToken) headers['X-State-Gate'] = storedToken;
        const res = await fetch(
          platformRegistry.resolveUrl(
            `/api/auth/staff-access/gate?expectedState=${encodeURIComponent(canonicalStateName)}`
          ),
          {
            method: 'GET',
            credentials: 'same-origin',
            headers,
          }
        );
        const json = await res.json().catch(() => null);
        if (cancelled) return;
        if (
          res.ok &&
          json?.status === 'success' &&
          json?.mode === 'state_team' &&
          json?.data?.state === canonicalStateName
        ) {
          setStateGateToken(storedToken);
          setVerifiedStateCode(
            typeof json.data.stateGateCode === 'string'
              ? json.data.stateGateCode
              : typeof json.data.lgdNumericCode === 'string'
                ? json.data.lgdNumericCode
                : undefined
          );
          setGateUnlocked(true);
        } else if (storedToken && typeof window !== 'undefined') {
          try {
            window.sessionStorage.removeItem(STATE_GATE_STORAGE_KEY);
          } catch {}
        }
      } catch {
        // Ignore transient failure and let manual code input proceed
      } finally {
        if (!cancelled) {
          setIsAutoVerifyingGate(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [canonicalStateName, gateQueryFlag]);

  const handleVerifyStateGate = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = gateCodeInput.trim();
    if (!/^\d{3}$/.test(trimmed)) {
      setGateError(`Enter the 3-digit State Gate Code assigned to ${canonicalStateName}.`);
      return;
    }

    setIsVerifyingGate(true);
    setGateError(null);

    try {
      const res = await fetch(platformRegistry.resolveUrl('/api/auth/staff-access/gate'), {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code: trimmed,
          expectedState: canonicalStateName,
          channel: 'modal',
        }),
      });
      const data = await res.json();

      if (!res.ok || data?.status !== 'success') {
        setGateError(
          data?.error ||
            data?.message ||
            `Invalid State Gate Code for ${canonicalStateName}. Please check your state welcome email.`
        );
        return;
      }

      const returnedData = data.data || {};
      if (
        data?.mode !== 'state_team' ||
        returnedData.state !== canonicalStateName
      ) {
        setGateError(`This link is scoped strictly to ${canonicalStateName} State Team.`);
        return;
      }

      const token =
        typeof data?.stateGateToken === 'string' && data.stateGateToken.trim()
          ? data.stateGateToken.trim()
          : typeof returnedData.stateGateToken === 'string' && returnedData.stateGateToken.trim()
          ? returnedData.stateGateToken.trim()
          : null;

      if (token && typeof window !== 'undefined') {
        try {
          window.sessionStorage.setItem(STATE_GATE_STORAGE_KEY, token);
        } catch {}
      }

      setStateGateToken(token);
      setVerifiedStateCode(
        typeof returnedData.stateGateCode === 'string'
          ? returnedData.stateGateCode
          : typeof returnedData.lgdNumericCode === 'string'
            ? returnedData.lgdNumericCode
            : undefined
      );
      setGateCodeInput('');
      setGateUnlocked(true);
    } catch {
      setGateError('Network error while checking State Gate Code. Please retry.');
    } finally {
      setIsVerifyingGate(false);
    }
  };

  const handleResetGate = () => {
    if (typeof window !== 'undefined') {
      try {
        window.sessionStorage.removeItem(STATE_GATE_STORAGE_KEY);
      } catch {}
    }
    setGateUnlocked(false);
    setStateGateToken(null);
    setVerifiedStateCode(undefined);
    setGateCodeInput('');
    setGateError(null);
  };

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col justify-center items-center p-4 sm:p-6 text-slate-900">
      <div className="w-full max-w-md bg-white text-slate-900 rounded-3xl shadow-xl border border-slate-200 overflow-hidden">
        <div className="p-6 sm:p-8 space-y-5">
          {!gateUnlocked && isAutoVerifyingGate ? (
            <div className="py-10 text-center space-y-3" role="status" aria-live="polite">
              <div className="w-8 h-8 mx-auto rounded-full border-2 border-teal-200 border-t-teal-700 animate-spin" />
              <p className="text-sm font-semibold text-slate-800">
                Verifying {canonicalStateName} Gate…
              </p>
              <p className="text-xs text-slate-500">
                Preparing scoped {canonicalStateName} Sign-In and First-Time Signup.
              </p>
            </div>
          ) : !gateUnlocked ? (
            <form onSubmit={handleVerifyStateGate} className="space-y-4">
              <div className="p-3.5 rounded-2xl bg-teal-50/90 border border-teal-200 text-xs text-teal-950 space-y-1.5 leading-relaxed">
                <p className="font-semibold text-teal-900">
                  Step 1 of 2 · Enter {canonicalStateName} State Gate Code
                </p>
                <p>
                  Enter the 3-digit <strong>State Gate Code</strong> from your {canonicalStateName}{' '}
                  welcome email to unlock sign-in or access request. This is separate from the{' '}
                  <strong>6-digit Login OTP</strong> sent later to your work email.
                </p>
              </div>

              {gateError && (
                <div
                  role="alert"
                  className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-800 flex items-start gap-2"
                >
                  <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                  <span>{gateError}</span>
                </div>
              )}

              <div>
                <label
                  htmlFor="state-route-gate-code"
                  className="block text-xs font-semibold text-slate-700 mb-1.5"
                >
                  {canonicalStateName} 3-Digit State Gate Code
                </label>
                <div className="relative">
                  <KeyRound className="w-4 h-4 text-slate-400 absolute left-3.5 top-3.5 pointer-events-none" />
                  <input
                    id="state-route-gate-code"
                    type="password"
                    inputMode="numeric"
                    autoComplete="off"
                    pattern="[0-9]{3}"
                    maxLength={3}
                    required
                    value={gateCodeInput}
                    onChange={(e) => {
                      setGateCodeInput(e.target.value.replace(/\D/g, '').slice(0, 3));
                      setGateError(null);
                    }}
                    placeholder="1XX"
                    className="w-full pl-10 pr-4 py-3 text-center tracking-[0.45em] font-mono text-lg bg-slate-50 border border-slate-300 rounded-xl focus:bg-white focus:outline-none focus:ring-2 focus:ring-teal-500 transition-all"
                  />
                </div>
              </div>

              <button
                type="submit"
                disabled={isVerifyingGate || gateCodeInput.length !== 3}
                className="w-full py-3 px-4 bg-teal-800 hover:bg-teal-900 disabled:opacity-50 text-white font-semibold text-sm rounded-xl transition-colors flex items-center justify-center gap-2 cursor-pointer"
              >
                <Lock className="w-4 h-4" />
                <span>
                  {isVerifyingGate
                    ? 'Verifying State Gate Code...'
                    : `Unlock ${canonicalStateName} Sign-In`}
                </span>
              </button>
            </form>
          ) : (
            <div className="space-y-4">
              <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 flex items-center justify-between gap-2 text-xs text-emerald-900">
                <div className="flex items-center gap-2 font-semibold">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                  <span>{canonicalStateName} Gate Verified</span>
                </div>
                <button
                  type="button"
                  onClick={handleResetGate}
                  className="text-[11px] font-semibold text-teal-800 hover:underline cursor-pointer"
                >
                  Re-enter code
                </button>
              </div>

              <StateTeamAuthFlow
                lockedState={canonicalStateName}
                lockedStateCode={verifiedStateCode}
                stateGateToken={stateGateToken}
                initialSubTab={initialSubTab}
                onSuccess={() => router.push('/supervisor')}
                onCancel={() => router.push('/app')}
              />
            </div>
          )}

          <div className="pt-4 border-t border-slate-200 text-center">
            <Link
              href="/app"
              className="text-xs text-slate-500 hover:text-slate-800 font-medium inline-flex items-center gap-1 transition-colors"
            >
              ← Return to Field Worker Workspace
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}
