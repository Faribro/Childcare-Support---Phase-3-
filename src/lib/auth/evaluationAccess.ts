'use client';

import { useState, useEffect, useCallback } from 'react';
import { supervisorReadModel } from '@/lib/read-model/supervisorReadModel';
import { clearHeartGateUnlocked } from './heartGate';

const STORAGE_KEY = 'child_nutrition_evaluation_unlocked';
const EVENT_NAME = 'child_nutrition:evaluation_unlock_changed';
const SESSION_CACHE_KEY = 'child_nutrition:user_session_v1';

export interface EvaluationUser {
  userId: string;
  name: string;
  role: string;
  allowedStates: string[];
  allowedDistricts: string[];
  isVerified?: boolean;
  canEdit?: boolean;
  srName?: string;
  ssrName?: string;
}

/**
 * Check if the evaluation tab is unlocked (client-side only).
 * Requires both the unlock flag and a verified user session cache.
 */
export function isEvaluationUnlocked(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const isStoredUnlocked = localStorage.getItem(STORAGE_KEY) === 'true';
    if (!isStoredUnlocked) return false;
    const cachedUser = localStorage.getItem(SESSION_CACHE_KEY);
    if (!cachedUser) return false;
    const parsed = JSON.parse(cachedUser);
    if (!parsed || parsed.isVerified !== true) return false;
    // Field workers are FOREVER locked and excluded from Evaluation access
    if (parsed.role === 'FIELD_USER') return false;
    const allowedEvalRoles = ['STATE_REVIEWER', 'LEADERSHIP', 'ADMIN', 'AUDITOR'];
    return allowedEvalRoles.includes(parsed.role);
  } catch {
    return false;
  }
}

function buildUserScopeSignature(user?: Pick<EvaluationUser, 'userId' | 'role' | 'allowedStates' | 'allowedDistricts'> | null): string | null {
  if (!user || !user.userId) return null;
  const states = [...(user.allowedStates || [])].map((s) => s.trim().toLowerCase()).sort().join(',');
  const districts = [...(user.allowedDistricts || [])].map((d) => d.trim().toLowerCase()).sort().join(',');
  return `${user.userId.trim().toLowerCase()}|${user.role}|${states}|${districts}`;
}

/**
 * Update evaluation unlocked status, saving to localStorage and notifying listeners.
 */
export function setEvaluationUnlocked(unlocked: boolean, user?: EvaluationUser | null): void {
  if (typeof window === 'undefined') return;
  try {
    let prevSig: string | null = null;
    try {
      const prevRaw = localStorage.getItem(SESSION_CACHE_KEY);
      if (prevRaw) {
        prevSig = buildUserScopeSignature(JSON.parse(prevRaw));
      }
    } catch {
      prevSig = null;
    }

    const nextSig = unlocked && user?.isVerified && user.role !== 'FIELD_USER' ? buildUserScopeSignature(user) : null;
    if (prevSig && nextSig && prevSig !== nextSig) {
      supervisorReadModel.purgeSession();
    }

    const isFieldWorker = user?.role === 'FIELD_USER';
    if (unlocked && user?.isVerified && !isFieldWorker) {
      localStorage.setItem(STORAGE_KEY, 'true');
      localStorage.setItem(SESSION_CACHE_KEY, JSON.stringify(user));
    } else {
      localStorage.removeItem(STORAGE_KEY);
      if (user?.role === 'FIELD_USER') {
        localStorage.setItem(SESSION_CACHE_KEY, JSON.stringify(user));
      } else {
        localStorage.removeItem(SESSION_CACHE_KEY);
      }
    }
    window.dispatchEvent(
      new CustomEvent(EVENT_NAME, {
        detail: {
          unlocked: Boolean(unlocked && user?.isVerified && !isFieldWorker),
          user: user || null,
        },
      })
    );
  } catch (err) {
    console.error('Failed to set evaluation unlock status:', err);
  }
}

/**
 * React hook for reactive evaluation access and attributable session identity.
 */
export function useEvaluationAccess() {
  const [unlocked, setUnlocked] = useState<boolean>(false);
  const [user, setUser] = useState<EvaluationUser | null>(null);
  const [isLoaded, setIsLoaded] = useState<boolean>(false);

  // Sync session on mount
  useEffect(() => {
    let active = true;

    // Check cached session
    try {
      const isUn = isEvaluationUnlocked();
      setUnlocked(isUn);
      const cached = localStorage.getItem(SESSION_CACHE_KEY);
      if (cached) {
        const parsed = JSON.parse(cached);
        if (parsed?.isVerified) {
          setUser(parsed);
        } else {
          setUser(null);
        }
      }
    } catch (_) {}

    // Verify session with server endpoint
    async function checkServerSession() {
      // Allow unit tests to bypass server network calls unless explicitly testing auth check
      if (process.env.NODE_ENV === 'test' && !(globalThis as any).__TEST_ENABLE_SESSION_FETCH__) {
        if (active) setIsLoaded(true);
        return;
      }
      try {
        const res = await fetch('/api/auth/session', {
          cache: 'no-store',
          credentials: 'same-origin',
        });
        if (res.ok) {
          const json = await res.json();
          if (json.data && json.data.isVerified && active) {
            let prevSig: string | null = null;
            try {
              const prevRaw = localStorage.getItem(SESSION_CACHE_KEY);
              if (prevRaw) prevSig = buildUserScopeSignature(JSON.parse(prevRaw));
            } catch {
              prevSig = null;
            }
            const authedUser: EvaluationUser = {
              userId: json.data.userId,
              name: json.data.name,
              role: json.data.role,
              allowedStates: json.data.allowedStates || [],
              allowedDistricts: json.data.allowedDistricts || [],
              isVerified: true,
              canEdit: json.data.canEdit ?? (json.data.role === 'STATE_REVIEWER' || json.data.role === 'ADMIN' || json.data.role === 'LEADERSHIP' || json.data.role === 'FIELD_USER'),
            };
            const nextSig = buildUserScopeSignature(authedUser);
            const scopeChanged = Boolean(nextSig && prevSig !== nextSig);
            setUser(authedUser);
            if (authedUser.role === 'FIELD_USER') {
              setUnlocked(false);
              setEvaluationUnlocked(false, authedUser);
            } else {
              setUnlocked(true);
              setEvaluationUnlocked(true, authedUser);
              if (scopeChanged) {
                supervisorReadModel.purgeSession();
                supervisorReadModel.initiateFetch(true).catch(() => {});
              }
            }
          } else if (active && json?.status === 'success' && (!json.data || json.data.isVerified === false)) {
            // Unauthenticated response (null or isVerified: false): clear cached credentials
            setUser(null);
            setUnlocked(false);
            setEvaluationUnlocked(false, null);
          }
        } else if (active && (res.status === 401 || res.status === 403)) {
          // Definitive auth rejection: clear credentials
          setUser(null);
          setUnlocked(false);
          setEvaluationUnlocked(false, null);
        }
      } catch (_) {
        // Non-fatal, offline fallback
      } finally {
        if (active) setIsLoaded(true);
      }
    }

    checkServerSession();

    const handleUnlockChange = (e: Event) => {
      const customEvent = e as CustomEvent<{ unlocked?: boolean; user?: EvaluationUser }>;
      if (customEvent.detail) {
        if (typeof customEvent.detail.unlocked === 'boolean') {
          setUnlocked(customEvent.detail.unlocked);
        }
        if (customEvent.detail.user !== undefined) {
          setUser(customEvent.detail.user);
        }
      } else {
        setUnlocked(isEvaluationUnlocked());
      }
    };

    const handleSessionUnauthorized = () => {
      setUser(null);
      setUnlocked(false);
      setEvaluationUnlocked(false, null);
    };

    const handleStorage = (e: StorageEvent) => {
      if (e.key === STORAGE_KEY || e.key === SESSION_CACHE_KEY) {
        const nextUnlocked = isEvaluationUnlocked();
        setUnlocked(nextUnlocked);
        try {
          const cached = localStorage.getItem(SESSION_CACHE_KEY);
          setUser(cached ? JSON.parse(cached) : null);
        } catch (_) {
          setUser(null);
        }
      }
    };

    window.addEventListener(EVENT_NAME, handleUnlockChange);
    window.addEventListener('child_nutrition:session_unauthorized', handleSessionUnauthorized);
    window.addEventListener('storage', handleStorage);

    return () => {
      active = false;
      window.removeEventListener(EVENT_NAME, handleUnlockChange);
      window.removeEventListener('child_nutrition:session_unauthorized', handleSessionUnauthorized);
      window.removeEventListener('storage', handleStorage);
    };
  }, []);

  const login = useCallback(
    async (identifierOrUsername: string, password: string): Promise<{ success: boolean; error?: string }> => {
      try {
        const res = await fetch('/api/auth/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            accessIdentifier: identifierOrUsername,
            username: identifierOrUsername,
            password,
          }),
        });

        const json = await res.json();
        if (res.ok && json.status === 'success' && json.data?.user) {
          // Purge any previously scoped session data before hydrating new credentials
          supervisorReadModel.purgeSession();
          try {
            const { invalidateAllPortalCaches } = await import('@/lib/portal/portalWarmCache');
            invalidateAllPortalCaches();
          } catch (_) {}

          const authedUser: EvaluationUser = {
            userId: json.data.user.userId,
            name: json.data.user.name,
            role: json.data.user.role,
            allowedStates: json.data.user.allowedStates || [],
            allowedDistricts: json.data.user.allowedDistricts || [],
            isVerified: true,
          };
          setUser(authedUser);
          setUnlocked(true);
          setEvaluationUnlocked(true, authedUser);
          return { success: true };
        }

        return { success: false, error: json.message || 'Authentication failed' };
      } catch (err: any) {
        return { success: false, error: err.message || 'Network error during login' };
      }
    },
    []
  );

  const logout = useCallback(async (): Promise<void> => {
    try {
      await fetch('/api/auth/logout', { method: 'POST' }).catch(() => {});
    } finally {
      try {
        clearHeartGateUnlocked();
        if (typeof window !== 'undefined') {
          window.sessionStorage.removeItem('csc_state_gate_token');
        }
      } catch (_) {}
      setUser(null);
      setUnlocked(false);
      setEvaluationUnlocked(false, null);
      supervisorReadModel.purgeSession();
      try {
        const { invalidateAllPortalCaches } = await import('@/lib/portal/portalWarmCache');
        invalidateAllPortalCaches();
      } catch (_) {}
    }
  }, []);

  const unlock = useCallback(() => {
    if (user && user.isVerified) {
      setEvaluationUnlocked(true, user);
    } else if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('child_nutrition:open_login_modal'));
    }
  }, [user]);

  const lock = useCallback(() => logout(), [logout]);

  const toggle = useCallback(() => {
    if (isEvaluationUnlocked()) {
      logout();
    } else {
      unlock();
    }
  }, [logout, unlock]);

  const isEvaluationRole = user?.role === 'STATE_REVIEWER' || user?.role === 'LEADERSHIP' || user?.role === 'ADMIN' || user?.role === 'AUDITOR';
  const effectiveUnlocked = Boolean(unlocked && user?.isVerified && isEvaluationRole && user?.role !== 'FIELD_USER');

  return {
    isUnlocked: effectiveUnlocked,
    isAuthenticated: effectiveUnlocked,
    user,
    isLoaded,
    isLoading: !isLoaded,
    login,
    logout,
    unlock,
    lock,
    toggle,
  };
}
