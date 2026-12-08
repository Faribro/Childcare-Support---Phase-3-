'use client';

export const ADMIN_GATE_STORAGE_KEY = 'csc_admin_gate_token';
export const HEART_GATE_UNLOCKED_EVENT = 'child_nutrition:heart_gate_unlocked';

/**
 * Returns true when the current browser tab holds a verified Heart gate token.
 */
export function hasHeartGateUnlocked(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const token = window.sessionStorage.getItem(ADMIN_GATE_STORAGE_KEY);
    return Boolean(token && token.trim().length > 0);
  } catch {
    return false;
  }
}

/**
 * Persists the Heart gate token in tab sessionStorage and notifies navigation controls.
 */
export function recordHeartGateUnlocked(token: string): void {
  if (typeof window === 'undefined' || !token) return;
  try {
    window.sessionStorage.setItem(ADMIN_GATE_STORAGE_KEY, token);
  } catch {
    // Non-fatal in private browsing contexts where sessionStorage is restricted
  }
  try {
    window.dispatchEvent(new CustomEvent(HEART_GATE_UNLOCKED_EVENT));
  } catch {
    // Non-fatal in restricted event environments
  }
}

/**
 * Clears the Heart gate token and notifies listeners that Staff Access is locked again.
 */
export function clearHeartGateUnlocked(): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.removeItem(ADMIN_GATE_STORAGE_KEY);
  } catch {}
  try {
    window.dispatchEvent(new CustomEvent(HEART_GATE_UNLOCKED_EVENT));
  } catch {}
}
