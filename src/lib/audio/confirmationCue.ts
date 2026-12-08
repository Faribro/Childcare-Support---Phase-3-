'use client';

import { cosmicSound } from './cosmicSoundEngine';

export type ConfirmationCueKind = 'signin' | 'otp' | 'submit' | 'revision' | 'sync';

export interface ServerConfirmedCelebrationPayload {
  kind: ConfirmationCueKind;
  /** Must strictly be true from an HTTP 200/201 server response (never local_saved/offline) */
  serverConfirmed: boolean;
  /** Authoritative server record ID (required for submit/revision/sync) */
  remoteSubmissionId?: string;
  /** Optional human-readable Survey ID badge (e.g. MH-JAL-071502-01) */
  displayRef?: string;
  /** Server version/revision for deduplication across retries */
  version?: number;
  /** Optional custom subtitle override */
  subtitleEn?: string;
  subtitleHi?: string;
}

export const SERVER_CONFIRMATION_EVENT = 'csc:server_confirmation';
const DEDUP_STORAGE_KEY = 'csc:celebrated_confirmations_v1';
const memoryShownKeys = new Set<string>();

function readShownKeys(): Set<string> {
  const merged = new Set(memoryShownKeys);
  if (typeof window === 'undefined') return merged;
  try {
    const raw = window.sessionStorage.getItem(DEDUP_STORAGE_KEY);
    if (raw) {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr)) {
        arr.forEach((k) => {
          if (typeof k === 'string') merged.add(k);
        });
      }
    }
  } catch {
    // Ignore private/restricted WebView storage failures
  }
  return merged;
}

function recordShownKey(dedupKey: string): void {
  memoryShownKeys.add(dedupKey);
  if (typeof window === 'undefined') return;
  try {
    const merged = Array.from(readShownKeys()).slice(-50);
    window.sessionStorage.setItem(DEDUP_STORAGE_KEY, JSON.stringify(merged));
  } catch {
    // Ignore storage failures
  }
}

export function resetCelebrationDedupForTests(): void {
  memoryShownKeys.clear();
  if (typeof window !== 'undefined') {
    try {
      window.sessionStorage.removeItem(DEDUP_STORAGE_KEY);
    } catch {}
  }
}

export function triggerConfirmationHaptic(kind: ConfirmationCueKind): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  if (document.visibilityState !== 'visible') return;
  try {
    const reduced =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduced) return;
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(kind === 'otp' || kind === 'signin' ? [12] : [14, 38, 18]);
    }
  } catch {
    // Haptic unavailable on iOS Safari / desktop
  }
}

/**
 * Triggers the garden checkmark animation + Web Audio chime + haptic pulse
 * strictly after server HTTP 200/201 confirmation while the tab is visible.
 *
 * Offline / queued (`local_saved`, `saved_queued`, `offline`) callers MUST NOT
 * pass `serverConfirmed: true` and are strictly ignored here.
 */
export function triggerServerConfirmedCelebration(
  payload: ServerConfirmedCelebrationPayload
): boolean {
  if (!payload.serverConfirmed) {
    return false;
  }

  const isSurveyKind =
    payload.kind === 'submit' || payload.kind === 'revision' || payload.kind === 'sync';
  if (isSurveyKind && (!payload.remoteSubmissionId || !payload.remoteSubmissionId.trim())) {
    return false;
  }

  if (typeof document !== 'undefined' && document.visibilityState !== 'visible') {
    return false;
  }

  const dedupKey = isSurveyKind
    ? `${payload.kind}:${payload.remoteSubmissionId}:${payload.version || 1}`
    : `${payload.kind}:${payload.displayRef || 'session'}:${Math.floor(Date.now() / 5000)}`;

  if (isSurveyKind) {
    const shown = readShownKeys();
    if (shown.has(dedupKey)) {
      return false;
    }
    recordShownKey(dedupKey);
  }

  cosmicSound.playConfirmationChime(payload.kind);
  triggerConfirmationHaptic(payload.kind);

  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent<ServerConfirmedCelebrationPayload>(SERVER_CONFIRMATION_EVENT, {
        detail: payload,
      })
    );
  }

  return true;
}
