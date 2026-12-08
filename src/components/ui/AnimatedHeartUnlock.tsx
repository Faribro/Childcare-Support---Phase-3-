'use client';

import React, { useState, useEffect, useRef, useCallback, useContext, useId } from 'react';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { useEvaluationAccess } from '@/lib/auth/evaluationAccess';
import { recordHeartGateUnlocked } from '@/lib/auth/heartGate';
import { platformRegistry } from '@/lib/platform/platformRegistry';

interface AnimatedHeartUnlockProps {
  className?: string;
  size?: 'xs' | 'sm' | 'md' | 'lg';
  onNavigate?: (url: string) => void;
}

const DIGIT_COMMIT_PAUSE_MS = 850;
const SEQUENCE_IDLE_RESET_MS = 6000;
const MAX_DIGIT_TAPS = 9;

type HeartStatus = 'idle' | 'tapping' | 'locked-slot' | 'verifying' | 'opened' | 'wrong';

const STATE_GATE_STORAGE_KEY = 'csc_state_gate_token';

function recordStateGateToken(token?: string | null): void {
  if (typeof window === 'undefined' || typeof token !== 'string' || !token.trim()) return;
  try {
    window.sessionStorage.setItem(STATE_GATE_STORAGE_KEY, token.trim());
  } catch {
    // Ignore storage access errors in private/restricted browsers
  }
}

export function AnimatedHeartUnlock({
  className = '',
  size = 'md',
  onNavigate,
}: AnimatedHeartUnlockProps) {
  const rawInstanceId = useId();
  const safeInstanceId = rawInstanceId.replace(/[^a-zA-Z0-9_-]/g, '');
  const heartClipId = `heart-clip-${safeInstanceId}`;
  const wavePathId = `heart-wave-${safeInstanceId}`;
  const router = useContext(AppRouterContext);
  const { isUnlocked } = useEvaluationAccess();

  const dims =
    size === 'xs'
      ? { width: 22, height: 20, curve: 6, maxTank: 20 }
      : size === 'sm'
      ? { width: 26, height: 23, curve: 7, maxTank: 23 }
      : size === 'lg'
      ? { width: 34, height: 30, curve: 9, maxTank: 30 }
      : { width: 30, height: 26, curve: 8, maxTank: 26 };

  const [slots, setSlots] = useState<(number | null)[]>([null, null, null]);
  const [activeSlot, setActiveSlot] = useState<number>(0);
  const [currentTaps, setCurrentTaps] = useState<number>(0);
  const [isPumping, setIsPumping] = useState<boolean>(false);
  const [status, setStatus] = useState<HeartStatus>('idle');
  const [announcement, setAnnouncement] = useState<string>('');

  const slotsRef = useRef<(number | null)[]>([null, null, null]);
  const activeSlotRef = useRef<number>(0);
  const currentTapsRef = useRef<number>(0);
  const statusRef = useRef<HeartStatus>('idle');
  const commitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const idleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pumpTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const feedbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mountedRef = useRef<boolean>(true);
  const scrollLockRef = useRef<{
    locked: boolean;
    scrollY: number;
    htmlOverflow: string;
    htmlOverscrollY: string;
    bodyOverflow: string;
    bodyOverscrollY: string;
    bodyPaddingRight: string;
    bodyPosition: string;
    bodyTop: string;
    bodyLeft: string;
    bodyRight: string;
    bodyWidth: string;
  } | null>(null);

  const releaseBackgroundScrollLock = useCallback(() => {
    if (typeof document === 'undefined' || !scrollLockRef.current?.locked) return;
    const saved = scrollLockRef.current;
    document.documentElement.style.overflow = saved.htmlOverflow;
    document.documentElement.style.overscrollBehaviorY = saved.htmlOverscrollY;
    document.body.style.overflow = saved.bodyOverflow;
    document.body.style.overscrollBehaviorY = saved.bodyOverscrollY;
    document.body.style.paddingRight = saved.bodyPaddingRight;
    document.body.style.position = saved.bodyPosition;
    document.body.style.top = saved.bodyTop;
    document.body.style.left = saved.bodyLeft;
    document.body.style.right = saved.bodyRight;
    document.body.style.width = saved.bodyWidth;
    scrollLockRef.current = null;
    if (saved.scrollY > 0 && typeof window !== 'undefined' && typeof window.scrollTo === 'function') {
      window.scrollTo(0, saved.scrollY);
    }
  }, []);

  const acquireBackgroundScrollLock = useCallback(() => {
    if (typeof document === 'undefined' || typeof window === 'undefined') return;
    if (scrollLockRef.current?.locked) return;
    const scrollY = window.scrollY || document.documentElement.scrollTop || 0;
    const scrollbarGap = Math.max(0, window.innerWidth - document.documentElement.clientWidth);
    const saved = {
      locked: true,
      scrollY,
      htmlOverflow: document.documentElement.style.overflow,
      htmlOverscrollY: document.documentElement.style.overscrollBehaviorY,
      bodyOverflow: document.body.style.overflow,
      bodyOverscrollY: document.body.style.overscrollBehaviorY,
      bodyPaddingRight: document.body.style.paddingRight,
      bodyPosition: document.body.style.position,
      bodyTop: document.body.style.top,
      bodyLeft: document.body.style.left,
      bodyRight: document.body.style.right,
      bodyWidth: document.body.style.width,
    };
    scrollLockRef.current = saved;
    document.documentElement.style.overflow = 'hidden';
    document.documentElement.style.overscrollBehaviorY = 'contain';
    document.body.style.overflow = 'hidden';
    document.body.style.overscrollBehaviorY = 'contain';
    document.body.style.position = 'fixed';
    document.body.style.top = `-${scrollY}px`;
    document.body.style.left = '0';
    document.body.style.right = '0';
    document.body.style.width = '100%';
    if (scrollbarGap > 0) {
      const currentPad = parseFloat(window.getComputedStyle(document.body).paddingRight || '0') || 0;
      document.body.style.paddingRight = `${currentPad + scrollbarGap}px`;
    }
  }, []);

  const updateStatus = useCallback(
    (next: HeartStatus) => {
      statusRef.current = next;
      setStatus(next);
      if (next === 'tapping' || next === 'locked-slot' || next === 'verifying') {
        acquireBackgroundScrollLock();
      } else {
        releaseBackgroundScrollLock();
      }
    },
    [acquireBackgroundScrollLock, releaseBackgroundScrollLock]
  );

  const clearSequenceTimers = useCallback(() => {
    if (commitTimerRef.current) {
      clearTimeout(commitTimerRef.current);
      commitTimerRef.current = null;
    }
    if (idleTimerRef.current) {
      clearTimeout(idleTimerRef.current);
      idleTimerRef.current = null;
    }
    if (feedbackTimerRef.current) {
      clearTimeout(feedbackTimerRef.current);
      feedbackTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    const handleWindowBlur = () => {
      releaseBackgroundScrollLock();
    };
    // Ensure background scroll lock releases cleanly if window loses focus without resetting tap sequence on scroll/resize
    window.addEventListener('blur', handleWindowBlur);
    return () => {
      mountedRef.current = false;
      window.removeEventListener('blur', handleWindowBlur);
      releaseBackgroundScrollLock();
      clearSequenceTimers();
      if (pumpTimerRef.current) {
        clearTimeout(pumpTimerRef.current);
        pumpTimerRef.current = null;
      }
    };
  }, [clearSequenceTimers, releaseBackgroundScrollLock]);

  const resetSequence = useCallback(
    (msg = '') => {
      clearSequenceTimers();
      slotsRef.current = [null, null, null];
      activeSlotRef.current = 0;
      currentTapsRef.current = 0;
      setSlots([null, null, null]);
      setActiveSlot(0);
      setCurrentTaps(0);
      setAnnouncement(msg);
      updateStatus('idle');
    },
    [clearSequenceTimers, updateStatus]
  );

  const triggerErrorReset = useCallback(
    (msg: string) => {
      clearSequenceTimers();
      currentTapsRef.current = 0;
      setCurrentTaps(0);
      setAnnouncement(msg);
      updateStatus('wrong');
      feedbackTimerRef.current = setTimeout(() => {
        if (!mountedRef.current) return;
        resetSequence('');
      }, 900);
    },
    [clearSequenceTimers, resetSequence, updateStatus]
  );

  const submitSequence = useCallback(
    async (enteredSequence: string) => {
      clearSequenceTimers();
      updateStatus('verifying');
      setAnnouncement('Verifying access sequence');

      try {
        const res = await fetch(platformRegistry.resolveUrl('/api/auth/staff-access/gate'), {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ code: enteredSequence, channel: 'heart' }),
        });
        const json = await res.json().catch(() => null);
        if (!mountedRef.current) return;

        const navigateToTarget = (rawRoute: string, fallbackRoute: string) => {
          const safeTarget =
            typeof rawRoute === 'string' &&
            (rawRoute.startsWith('/leadership/') || rawRoute.startsWith('/staff/state/'))
              ? rawRoute
              : fallbackRoute;
          if (onNavigate) {
            onNavigate(safeTarget);
          } else if (router) {
            router.push(safeTarget);
          } else if (typeof window !== 'undefined') {
            window.location.assign(safeTarget);
          }
        };

        if (res.ok && json?.status === 'success' && json?.mode === 'administration') {
          const returnedGateToken = json.data?.gateToken ?? json.gateToken;
          if (typeof returnedGateToken === 'string' && returnedGateToken) {
            recordHeartGateUnlocked(returnedGateToken);
          }
          updateStatus('opened');
          setAnnouncement('Administration access sequence accepted');
          navigateToTarget(json.data?.redirectUrl || '', '/leadership/login?gate=1');
          feedbackTimerRef.current = setTimeout(() => {
            if (mountedRef.current) resetSequence('');
          }, 1200);
          return;
        }

        if (res.ok && json?.status === 'success' && json?.mode === 'state_team' && json?.data?.isoCode) {
          const returnedStateToken = json.data?.stateGateToken ?? json.stateGateToken;
          recordStateGateToken(returnedStateToken);
          updateStatus('opened');
          const isoSlug = String(json.data.isoCode).toLowerCase();
          setAnnouncement(`${json.data?.state || 'State'} access sequence accepted`);
          navigateToTarget(json.data?.redirectUrl || '', `/staff/state/${isoSlug}?gate=1`);
          feedbackTimerRef.current = setTimeout(() => {
            if (mountedRef.current) resetSequence('');
          }, 1200);
          return;
        }

        triggerErrorReset('Invalid sequence');
      } catch {
        if (mountedRef.current) {
          triggerErrorReset('Verification unavailable');
        }
      }
    },
    [clearSequenceTimers, onNavigate, resetSequence, router, triggerErrorReset, updateStatus]
  );

  const triggerPumpPulse = useCallback(() => {
    if (pumpTimerRef.current) clearTimeout(pumpTimerRef.current);
    setIsPumping(true);
    pumpTimerRef.current = setTimeout(() => {
      if (mountedRef.current) setIsPumping(false);
    }, 180);
  }, []);

  const commitActiveDigit = useCallback(() => {
    if (statusRef.current === 'verifying' || statusRef.current === 'wrong') return;
    const burstCount = currentTapsRef.current;
    const slotIdx = activeSlotRef.current;
    if (burstCount <= 0) return;

    const nextSlots = [...slotsRef.current];
    nextSlots[slotIdx] = burstCount;
    slotsRef.current = nextSlots;
    currentTapsRef.current = 0;
    setSlots(nextSlots);
    setCurrentTaps(0);

    if (slotIdx < 2) {
      const nextSlotIdx = slotIdx + 1;
      activeSlotRef.current = nextSlotIdx;
      setActiveSlot(nextSlotIdx);
      updateStatus('locked-slot');
      setAnnouncement(`Digit ${slotIdx + 1} recorded as ${burstCount}`);

      if (idleTimerRef.current) clearTimeout(idleTimerRef.current);
      idleTimerRef.current = setTimeout(() => {
        if (mountedRef.current) resetSequence('Sequence timed out and reset');
      }, SEQUENCE_IDLE_RESET_MS);
      return;
    }

    const enteredSequence = nextSlots.map((n) => (n == null ? '' : String(n))).join('');
    void submitSequence(enteredSequence);
  }, [resetSequence, submitSequence, updateStatus]);

  const registerPhysicalTap = useCallback(() => {
    if (statusRef.current === 'verifying' || statusRef.current === 'opened') return;
    if (statusRef.current === 'wrong') {
      resetSequence('');
    }

    triggerPumpPulse();

    if (commitTimerRef.current) clearTimeout(commitTimerRef.current);
    if (idleTimerRef.current) clearTimeout(idleTimerRef.current);

    const nextTap = currentTapsRef.current + 1;
    if (nextTap > MAX_DIGIT_TAPS) {
      triggerErrorReset('Too many taps for one digit');
      return;
    }

    currentTapsRef.current = nextTap;
    setCurrentTaps(nextTap);
    updateStatus('tapping');

    commitTimerRef.current = setTimeout(() => {
      commitActiveDigit();
    }, DIGIT_COMMIT_PAUSE_MS);

    idleTimerRef.current = setTimeout(() => {
      if (mountedRef.current) resetSequence('Sequence timed out and reset');
    }, SEQUENCE_IDLE_RESET_MS);
  }, [commitActiveDigit, resetSequence, triggerErrorReset, triggerPumpPulse, updateStatus]);

  const handleHeartClick = (e?: React.MouseEvent<HTMLButtonElement>) => {
    if (e && typeof e.button === 'number' && e.button !== 0) {
      return;
    }
    registerPhysicalTap();
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      if (e.repeat) return;
      registerPhysicalTap();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      resetSequence('Sequence cleared');
    }
  };

  const hasProgress =
    activeSlot > 0 || slots[0] !== null || currentTaps > 0 || status === 'verifying';

  const completedCount = slots.filter((n) => n !== null).length;
  const fillFraction =
    isUnlocked || status === 'opened'
      ? 1
      : Math.min(1, (completedCount + (currentTaps > 0 ? 0.35 : 0)) / 3);
  const currentTankHeight = Math.round(dims.maxTank * fillFraction);
  const currentCurveBottom = currentTankHeight === 0 ? -dims.curve : currentTankHeight - 3;

  const renderBadgeContent = () => {
    if (status === 'opened' || (isUnlocked && !hasProgress && status === 'idle')) {
      return <span>✓</span>;
    }
    if (status === 'wrong') {
      return <span>✕</span>;
    }
    if (status === 'verifying') {
      return <span>…</span>;
    }
    if (!hasProgress) {
      return (
        <span className="flex items-center gap-0.5 tracking-tight font-mono text-[9px]">
          <span className="text-slate-100">0</span>
          <span className="text-slate-300 opacity-70">·</span>
          <span className="text-slate-200">-</span>
          <span className="text-slate-300 opacity-70">·</span>
          <span className="text-slate-200">-</span>
        </span>
      );
    }
    return (
      <span className="flex items-center gap-0.5 tracking-tight font-mono text-[9px]">
        {[0, 1, 2].map((idx) => {
          const val = idx === activeSlot && currentTaps > 0 ? currentTaps : slots[idx];
          const isCurrent = idx === activeSlot;
          return (
            <React.Fragment key={idx}>
              {idx > 0 && <span className="text-slate-300 opacity-70">·</span>}
              <span className={isCurrent ? 'text-amber-300 font-black' : 'text-white'}>
                {val ?? '-'}
              </span>
            </React.Fragment>
          );
        })}
      </span>
    );
  };

  let badgeBg = 'bg-[#506079] text-white';
  if (status === 'tapping' || status === 'locked-slot' || status === 'verifying') {
    badgeBg = 'bg-purple-700 text-white shadow-sm ring-1 ring-purple-300';
  } else if (status === 'wrong') {
    badgeBg = 'bg-rose-600 text-white shadow-sm';
  } else if (status === 'opened' || isUnlocked) {
    badgeBg = 'bg-emerald-600 text-white shadow-sm';
  }

  return (
    <div className={`relative inline-flex items-center justify-center shrink-0 select-none ${className}`}>
      {/* SVG ClipPath Definition (instance-scoped so hidden responsive mounts never shadow visible hearts) */}
      <svg width="0" height="0" className="absolute pointer-events-none opacity-0" aria-hidden="true">
        <defs>
          <clipPath id={heartClipId} clipPathUnits="objectBoundingBox">
            <path d="M0.498,1 s0.243,-0.102,0.394,-0.323 S1,0.14,0.864,0.033 S0.498,0.141,0.498,0.141 S0.291,-0.08,0.124,0.031 s-0.159,0.434,-0.021,0.646 S0.498,1,0.498,1" />
          </clipPath>
        </defs>
      </svg>

      {/* Fixed vertical stack button: heart SVG on top, cadence pill strictly below with zero silhouette overlap */}
      <button
        type="button"
        data-testid="numbered-heart-trigger"
        onClick={handleHeartClick}
        onKeyDown={handleKeyDown}
        onBlur={releaseBackgroundScrollLock}
        aria-label={isUnlocked ? 'Administration Portal Active' : 'Portal Access Heart'}
        title={isUnlocked ? 'Administration Portal Active' : 'Portal Access Heart'}
        className="heart-wrap group relative w-14 min-w-[56px] min-h-[56px] py-1 flex flex-col items-center justify-center gap-1 rounded-xl cursor-pointer touch-manipulation focus:outline-none focus-visible:ring-2 focus-visible:ring-white/90"
      >
        {/* Non-interactive Heart Visual Layer (no transform that moves hit bounds) */}
        <span
          aria-hidden="true"
          data-testid="animated-heart-visual"
          className={`pointer-events-none relative flex items-center justify-center shrink-0 ${
            status === 'wrong' ? 'animate-heart-shake' : ''
          }`}
        >
          <span
            className={`heart block relative transition-colors duration-200 ${
              isUnlocked || status === 'opened' ? 'heart-unlocked-glow ring-1 ring-purple-400/60' : ''
            } ${isPumping ? 'brightness-110' : ''}`}
            style={{
              width: `${dims.width}px`,
              height: `${dims.height}px`,
              clipPath: `url(#${heartClipId})`,
              WebkitClipPath: `url(#${heartClipId})`,
              backgroundImage: 'radial-gradient(#c9d8f5 60%, #afc4ee)',
            }}
          >
            <span
              className="tank block"
              style={{
                position: 'absolute',
                bottom: 0,
                left: 0,
                width: `${dims.width}px`,
                height: `${currentTankHeight}px`,
                backgroundColor: isUnlocked || status === 'opened' ? 'rgb(147, 51, 234)' : 'rgb(103, 130, 191)',
                zIndex: 5,
                transition: 'height 0.25s ease, background-color 0.25s ease',
              }}
            />
            <svg
              className="curve"
              viewBox="0 24 150 28"
              preserveAspectRatio="none"
              shapeRendering="auto"
              style={{
                position: 'absolute',
                bottom: `${currentCurveBottom}px`,
                left: 0,
                width: `${dims.width}px`,
                height: `${dims.curve}px`,
                zIndex: 6,
                transition: 'bottom 0.25s ease',
              }}
            >
              <defs>
                <path
                  id={wavePathId}
                  d="M-160 44c30 0 58-18 88-18s 58 18 88 18 58-18 88-18 58 18 88 18 v44h-352z"
                />
              </defs>
              <g>
                <use
                  href={`#${wavePathId}`}
                  xlinkHref={`#${wavePathId}`}
                  x="48"
                  y="0"
                  fill={isUnlocked || status === 'opened' ? 'rgba(168, 85, 247, 0.5)' : 'rgba(103, 130, 191, 0.5)'}
                />
                <use
                  href={`#${wavePathId}`}
                  xlinkHref={`#${wavePathId}`}
                  x="48"
                  y="1"
                  fill={isUnlocked || status === 'opened' ? 'rgba(168, 85, 247, 0.3)' : 'rgba(103, 130, 191, 0.3)'}
                />
                <use
                  href={`#${wavePathId}`}
                  xlinkHref={`#${wavePathId}`}
                  x="48"
                  y="2"
                  fill={isUnlocked || status === 'opened' ? 'rgba(147, 51, 234, 1)' : 'rgba(103, 130, 191, 1)'}
                />
              </g>
            </svg>
          </span>
        </span>

        {/* Counter / Slot Pill anchored strictly BELOW heart SVG with zero overlap */}
        <span
          data-testid="heart-sequence-badge"
          className={`pointer-events-none shrink-0 flex items-center justify-center px-1.5 min-w-[44px] h-[18px] rounded-full text-[10px] font-bold border-2 border-white shadow-sm transition-colors duration-150 ${badgeBg}`}
        >
          {renderBadgeContent()}
        </span>
      </button>

      <span className="sr-only" aria-live="polite">
        {announcement}
      </span>
    </div>
  );
}
