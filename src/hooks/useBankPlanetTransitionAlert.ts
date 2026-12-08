'use client';

import { useEffect, useRef, useState } from 'react';

export const BANK_PLANET_BLINK_INTERVAL_MS = 2000;
export const BANK_PLANET_BLINK_COUNT = 3;
export const BANK_PLANET_TOTAL_BLINK_MS =
  BANK_PLANET_BLINK_INTERVAL_MS * BANK_PLANET_BLINK_COUNT;

const SESSION_BASELINE_PREFIX = 'kobo_bank_planet_last_count_v1:';

export type BankPlanetVisualState = 'idle' | 'blinking' | 'active';

export interface BankPlanetTransitionResult {
  /** 'idle' when 0, 'blinking' during the 3x2s transition alert, 'active' once settled */
  visualState: BankPlanetVisualState;
  isBlinking3x: boolean;
  /** 1..3 during the 3 blinks (each lasting 2000ms), 0 otherwise */
  blinkCycle: number;
  haloClassName: string;
  planetBlinkClassName: string;
}

function readStoredCount(storageKey: string): number | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.sessionStorage.getItem(storageKey);
    if (raw === null) return null;
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function writeStoredCount(storageKey: string, value: number): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.setItem(storageKey, String(value));
  } catch {
    // Ignore private mode / storage failures
  }
}

/**
 * Tracks transitions from 0 -> >= 1 on `approvedBankPendingCount` and drives
 * a deterministic 3-blink alert at 2-second intervals (6000ms total) before
 * settling cleanly into the existing `.kobo-halo-active` state.
 */
export function useBankPlanetTransitionAlert({
  count,
  scopeKey = 'default',
  idleHaloClass = 'opacity-60',
}: {
  count: number;
  scopeKey?: string;
  idleHaloClass?: string;
}): BankPlanetTransitionResult {
  const safeCount = Number.isFinite(count) && count > 0 ? Math.floor(count) : 0;
  const storageKey = `${SESSION_BASELINE_PREFIX}${scopeKey}`;

  const [isBlinking3x, setIsBlinking3x] = useState(false);
  const [blinkCycle, setBlinkCycle] = useState(0);

  const prevCountRef = useRef<number | null>(null);
  const isBlinkingRef = useRef(false);
  const timersRef = useRef<ReturnType<typeof setTimeout>[]>([]);

  const clearSequenceTimers = () => {
    for (const timer of timersRef.current) {
      clearTimeout(timer);
    }
    timersRef.current = [];
  };

  useEffect(() => {
    // On first effect run after mount, compare against sessionStorage baseline so
    // users returning to the dashboard right after an approval also see the 0 -> 1 blink.
    const previousKnown =
      prevCountRef.current !== null ? prevCountRef.current : readStoredCount(storageKey);

    if (safeCount === 0) {
      clearSequenceTimers();
      isBlinkingRef.current = false;
      setIsBlinking3x(false);
      setBlinkCycle(0);
      prevCountRef.current = 0;
      writeStoredCount(storageKey, 0);
      return;
    }

    const transitionedFromZero = previousKnown === 0 && safeCount >= 1;
    prevCountRef.current = safeCount;
    writeStoredCount(storageKey, safeCount);

    if (transitionedFromZero && !isBlinkingRef.current) {
      clearSequenceTimers();
      isBlinkingRef.current = true;
      setIsBlinking3x(true);
      setBlinkCycle(1);

      // Cycle 2 starts at 2000ms, Cycle 3 starts at 4000ms, settles at 6000ms.
      for (let cycle = 2; cycle <= BANK_PLANET_BLINK_COUNT; cycle++) {
        const stepTimer = setTimeout(() => {
          setBlinkCycle(cycle);
        }, (cycle - 1) * BANK_PLANET_BLINK_INTERVAL_MS);
        timersRef.current.push(stepTimer);
      }

      const settleTimer = setTimeout(() => {
        isBlinkingRef.current = false;
        setIsBlinking3x(false);
        setBlinkCycle(0);
        timersRef.current = [];
      }, BANK_PLANET_TOTAL_BLINK_MS);
      timersRef.current.push(settleTimer);
    }
  }, [safeCount, storageKey]);

  useEffect(() => {
    return () => {
      clearSequenceTimers();
      isBlinkingRef.current = false;
    };
  }, []);

  const visualState: BankPlanetVisualState =
    safeCount === 0 ? 'idle' : isBlinking3x ? 'blinking' : 'active';

  const haloClassName =
    visualState === 'blinking'
      ? 'kobo-bank-halo-blink-3x'
      : visualState === 'active'
        ? 'kobo-halo-active'
        : idleHaloClass;

  const planetBlinkClassName =
    visualState === 'blinking' ? 'kobo-bank-planet-blink-3x' : '';

  return {
    visualState,
    isBlinking3x,
    blinkCycle,
    haloClassName,
    planetBlinkClassName,
  };
}
