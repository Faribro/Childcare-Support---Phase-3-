'use client';

const WORKSPACE_SEEN_KEY = 'csc_workspace_home_seen_v1';
const ENTERED_FROM_WORKSPACE_KEY = 'csc_entered_from_workspace_v1';

type RouterLike = {
  back?: () => void;
  push?: (href: string) => void;
  replace?: (href: string) => void;
};

/**
 * Stamps the current window session as having visited `/app` (the workspace home).
 * Used cleanly without relying on `document.referrer`.
 */
export function markWorkspaceHome(): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.setItem(WORKSPACE_SEEN_KEY, '1');
    window.sessionStorage.removeItem(ENTERED_FROM_WORKSPACE_KEY);
    if (window.history && typeof window.history.replaceState === 'function') {
      const currentState =
        window.history.state && typeof window.history.state === 'object'
          ? window.history.state
          : {};
      if (!currentState.__cscWorkspaceRoot) {
        window.history.replaceState(
          { ...currentState, __cscWorkspaceRoot: true },
          '',
          window.location.href
        );
      }
    }
  } catch {
    // Ignore storage or restricted history errors
  }
}

/**
 * Records that the user navigated intentionally from `/app` into a sub-route
 * (works across both Next.js SPA `router.push` and offline `window.location.assign`).
 */
export function markNavigatedFromWorkspace(): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.setItem(WORKSPACE_SEEN_KEY, '1');
    window.sessionStorage.setItem(ENTERED_FROM_WORKSPACE_KEY, String(Date.now()));
  } catch {
    // Ignore storage restrictions
  }
}

/**
 * Returns true if the current browser session has a real workspace `/app` entry
 * behind the current page in browser history so `history.back()` cleanly pops
 * to `/app` instead of closing the PWA or looping onto a stacked route.
 * Explicitly avoids `document.referrer`.
 */
export function canPopBackToWorkspace(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const hasHistoryDepth = (window.history?.length ?? 0) > 1;
    if (!hasHistoryDepth) return false;
    return (
      window.sessionStorage.getItem(ENTERED_FROM_WORKSPACE_KEY) !== null ||
      window.sessionStorage.getItem(WORKSPACE_SEEN_KEY) === '1'
    );
  } catch {
    return false;
  }
}

/**
 * Clears the active "entered from workspace" marker once back navigation runs.
 */
export function clearNavigatedFromWorkspace(): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.removeItem(ENTERED_FROM_WORKSPACE_KEY);
  } catch {
    // Ignore storage errors
  }
}

/**
 * Navigates cleanly back to `/app` without creating circular `/sync -> /app -> /sync`
 * history loops or dropping out of standalone PWAs.
 */
export function navigateBackToWorkspace(
  router?: RouterLike | null,
  fallbackHref = '/app'
): void {
  if (typeof window !== 'undefined' && canPopBackToWorkspace()) {
    clearNavigatedFromWorkspace();
    if (router && typeof router.back === 'function') {
      router.back();
      return;
    }
    if (window.history && typeof window.history.back === 'function') {
      window.history.back();
      return;
    }
  }

  clearNavigatedFromWorkspace();
  if (router && typeof router.replace === 'function') {
    router.replace(fallbackHref);
  } else if (router && typeof router.push === 'function') {
    router.push(fallbackHref);
  } else if (typeof window !== 'undefined') {
    window.location.assign(fallbackHref);
  }
}
