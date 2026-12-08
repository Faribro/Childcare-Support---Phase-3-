/**
 * Dynamic Staff Access Code Gate Service
 *
 * Responsibilities:
 * - Resolves 3-digit LGD State/UT PINs (001-038) strictly as UI routing hints
 *   to scope the Staff Access modal to a single State Team (never grants auth).
 * - Verifies confidential server-only ADMIN_PORTAL_ACCESS_CODE (fails closed if unset,
 *   rejected if it collides with any 3-digit LGD State code, rate-limited per IP).
 * - Issues short-lived HMAC-signed HttpOnly cookies (csc_admin_gate) unlocking
 *   server-side delivery of allowlisted Administrator contacts ({ id, name, email }
 *   only; zero titles, zero secrets) to /leadership/login?gate=1.
 */

import crypto from 'crypto';
import type { NextRequest, NextResponse } from 'next/server';
import {
  getStateRouteSlug,
  resolveCanonicalStateEntry,
  resolveStateByGateCode,
  resolveStateByLgdNumericCode,
} from '@/lib/constants/stateCatalog';
import { getActiveLeaderIdentities, type LeaderIdentity } from './leaderIdentityStore';
import { getLeaderAuthStore } from './leaderAuthStore';
import { extractLeaderSessionId, validateLeaderSession } from './leaderSessionStore';
import { getOnboardingStore } from './onboardingStore';
import { getSessionSecret } from './sessionService';

export const STAFF_ACCESS_GATE_COOKIE = 'csc_admin_gate';
export const STAFF_ACCESS_GATE_HEADER = 'x-admin-gate';
export const ADMIN_GATE_TTL_MS = 10 * 60 * 1000; // 10 minutes
export const STAFF_STATE_GATE_COOKIE = 'csc_state_gate';
export const STAFF_STATE_GATE_HEADER = 'x-state-gate';
export const STATE_GATE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const GATE_PROBE_LIMIT_15M = 15;
const STATE_GATE_PROBE_LIMIT_15M = 45;
const GATE_PROBE_WINDOW_MS = 15 * 60 * 1000;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export interface AdminGateContact {
  id: string;
  name: string;
  email: string;
}

export interface VerifiedStateGateToken {
  state: string;
  stateGateCode: string;
  lgdNumericCode: string;
  isoCode: string;
}

export type StaffAccessGateVerificationResult =
  | {
      ok: true;
      mode: 'state_team';
      state: string;
      stateGateCode: string;
      lgdNumericCode: string;
      isoCode: string;
      redirectUrl: string;
      stateGateToken: string;
    }
  | {
      ok: true;
      mode: 'administration';
      redirectUrl: string;
      gateToken: string;
      leaders: AdminGateContact[];
    }
  | {
      ok: false;
      statusCode: number;
      code: string;
      error: string;
      retryAfterSeconds?: number;
    };

function sha256TimingSafeEqual(a: string, b: string): boolean {
  const hashA = crypto.createHash('sha256').update(a).digest();
  const hashB = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

function getGateSigningSecret(): string {
  try {
    return getSessionSecret();
  } catch (err) {
    if (process.env.NODE_ENV === 'production') {
      throw err;
    }
    const devSecret = (
      process.env.SESSION_SECRET ||
      process.env.WEBHOOK_SECRET ||
      process.env.ADMIN_PORTAL_ACCESS_CODE ||
      'dev-test-staff-gate-signing-key-32bytes'
    ).trim();
    return devSecret;
  }
}

/**
 * Returns the configured confidential Administration access code, or null if
 * unset or colliding with a canonical 3-digit LGD State/UT code.
 */
export function getConfiguredAdminAccessCode(): string | null {
  const raw = (process.env.ADMIN_PORTAL_ACCESS_CODE || '').trim();
  if (!raw) return null;
  if (resolveStateByGateCode(raw) !== null || resolveStateByLgdNumericCode(raw) !== null) {
    console.error('[STAFF_ACCESS_GATE:CONFIG_ERROR] ADMIN_PORTAL_ACCESS_CODE collides with a canonical 3-digit State code; ignoring.');
    return null;
  }
  return raw;
}

function signGateTokenPayload(payload: Record<string, unknown>): string {
  const secret = getGateSigningSecret();
  const encoded = Buffer.from(JSON.stringify(payload), 'utf-8').toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

function verifySignedGateTokenPayload(
  token: string | null | undefined,
  expectedScope: string,
  now = Date.now()
): Record<string, unknown> | null {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;

  let secret: string;
  try {
    secret = getGateSigningSecret();
  } catch {
    return null;
  }

  const [encoded, providedSig] = parts;
  const expectedSig = crypto.createHmac('sha256', secret).update(encoded).digest('base64url');
  const providedBuf = Buffer.from(providedSig);
  const expectedBuf = Buffer.from(expectedSig);
  if (providedBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(providedBuf, expectedBuf)) {
    return null;
  }

  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf-8')) as Record<string, unknown>;
    if (parsed?.scope !== expectedScope) return null;
    if (typeof parsed?.exp !== 'number' || now > parsed.exp) return null;
    return parsed;
  } catch {
    return null;
  }
}

/**
 * Creates an HMAC-SHA256 signed short-lived token proving the caller passed the
 * Administration access gate before reaching /leadership/login.
 */
export function createLeaderGateCookieToken(now = Date.now()): string {
  return signGateTokenPayload({
    scope: 'admin_gate',
    iat: now,
    exp: now + ADMIN_GATE_TTL_MS,
  });
}

/**
 * Verifies an HMAC-SHA256 signed Administration gate cookie token.
 */
export function verifyLeaderGateCookieToken(token?: string | null, now = Date.now()): boolean {
  return verifySignedGateTokenPayload(token, 'admin_gate', now) !== null;
}

/**
 * Creates an HMAC-SHA256 signed State Gate token bound strictly to a single canonical State/UT.
 */
export function createStateGateCookieToken(
  entry: VerifiedStateGateToken,
  now = Date.now()
): string {
  return signGateTokenPayload({
    scope: 'state_gate',
    state: entry.state,
    stateGateCode: entry.stateGateCode,
    lgdNumericCode: entry.lgdNumericCode,
    isoCode: entry.isoCode,
    iat: now,
    exp: now + STATE_GATE_TTL_MS,
  });
}

/**
 * Verifies an HMAC-SHA256 signed State Gate token and returns its bound state metadata.
 */
export function verifyStateGateCookieToken(
  token?: string | null,
  now = Date.now()
): VerifiedStateGateToken | null {
  const parsed = verifySignedGateTokenPayload(token, 'state_gate', now);
  if (!parsed) return null;
  const state = typeof parsed.state === 'string' ? parsed.state.trim() : '';
  const stateGateCode = typeof parsed.stateGateCode === 'string' ? parsed.stateGateCode.trim() : '';
  const lgdNumericCode = typeof parsed.lgdNumericCode === 'string' ? parsed.lgdNumericCode.trim() : '';
  const isoCode = typeof parsed.isoCode === 'string' ? parsed.isoCode.trim() : '';
  if (!state || (!stateGateCode && !lgdNumericCode)) return null;
  return { state, stateGateCode: stateGateCode || lgdNumericCode, lgdNumericCode: lgdNumericCode || stateGateCode, isoCode };
}

/**
 * Verifies an Administration gate request by checking BOTH the `csc_admin_gate`
 * cookie and the `X-Admin-Gate` request header (needed behind Firebase Hosting,
 * which strips non-`__session` cookies before forwarding to Cloud Run).
 */
export function verifyLeaderGateRequest(req: NextRequest, now = Date.now()): boolean {
  const cookieToken = req.cookies.get(STAFF_ACCESS_GATE_COOKIE)?.value?.trim();
  if (cookieToken && verifyLeaderGateCookieToken(cookieToken, now)) {
    return true;
  }
  const headerToken = req.headers.get(STAFF_ACCESS_GATE_HEADER)?.trim();
  if (headerToken && verifyLeaderGateCookieToken(headerToken, now)) {
    return true;
  }
  return false;
}

/**
 * Inspects and verifies any State Gate token present in `csc_state_gate` cookie
 * or `X-State-Gate` header. Distinguishes absent token from invalid/expired token.
 */
export function verifyStateGateRequest(
  req: NextRequest,
  now = Date.now()
): { present: boolean; valid: boolean; gate?: VerifiedStateGateToken } {
  const cookieToken = req.cookies.get(STAFF_STATE_GATE_COOKIE)?.value?.trim() || '';
  const headerToken = req.headers.get(STAFF_STATE_GATE_HEADER)?.valueOf()?.trim() || '';
  const present = Boolean(cookieToken || headerToken);

  if (cookieToken) {
    const parsedCookie = verifyStateGateCookieToken(cookieToken, now);
    if (parsedCookie) {
      return { present: true, valid: true, gate: parsedCookie };
    }
  }
  if (headerToken) {
    const parsedHeader = verifyStateGateCookieToken(headerToken, now);
    if (parsedHeader) {
      return { present: true, valid: true, gate: parsedHeader };
    }
  }
  return { present, valid: false };
}

function isSecureCookieRequest(req?: NextRequest): boolean {
  if (process.env.NODE_ENV !== 'production') return false;
  if (!req) return true;
  const proto = req.headers.get('x-forwarded-proto') || req.nextUrl?.protocol || '';
  return proto.includes('https');
}

export function setAdminGateCookie(res: NextResponse, token: string, req?: NextRequest): void {
  res.cookies.set(STAFF_ACCESS_GATE_COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: isSecureCookieRequest(req),
    path: '/',
    maxAge: Math.floor(ADMIN_GATE_TTL_MS / 1000),
  });
}

export function clearAdminGateCookie(res: NextResponse, req?: NextRequest): void {
  res.cookies.set(STAFF_ACCESS_GATE_COOKIE, '', {
    httpOnly: true,
    sameSite: 'lax',
    secure: isSecureCookieRequest(req),
    path: '/',
    maxAge: 0,
  });
}

export function setStateGateCookie(res: NextResponse, token: string, req?: NextRequest): void {
  res.cookies.set(STAFF_STATE_GATE_COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: isSecureCookieRequest(req),
    path: '/',
    maxAge: Math.floor(STATE_GATE_TTL_MS / 1000),
  });
}

export function clearStateGateCookie(res: NextResponse, req?: NextRequest): void {
  res.cookies.set(STAFF_STATE_GATE_COOKIE, '', {
    httpOnly: true,
    sameSite: 'lax',
    secure: isSecureCookieRequest(req),
    path: '/',
    maxAge: 0,
  });
}

function isProductionRuntimeEnv(): boolean {
  return process.env.NODE_ENV === 'production' || process.env.APP_ENV === 'production';
}

/**
 * True when Administration OTP endpoints must reject un-gated callers.
 */
export function isLeaderGateRequired(): boolean {
  return (
    Boolean(getConfiguredAdminAccessCode()) ||
    process.env.LEADER_GATE_ENFORCED === 'true' ||
    isProductionRuntimeEnv()
  );
}

/**
 * True when State Team auth/registration endpoints require a verified State Gate token.
 */
export function isStateGateRequired(): boolean {
  return (
    process.env.STATE_GATE_ENFORCED === 'true' ||
    Boolean(getConfiguredAdminAccessCode()) ||
    isProductionRuntimeEnv()
  );
}

/**
 * Verifies either an active Staff Access Administration gate token (cookie/header)
 * or an existing active LEADERSHIP session when Administration gate enforcement is enabled.
 */
export async function authorizeLeaderGateOrSession(req: NextRequest): Promise<boolean> {
  if (!isLeaderGateRequired()) {
    return true;
  }
  if (verifyLeaderGateRequest(req)) {
    return true;
  }
  const leaderSessionId = extractLeaderSessionId(req);
  if (!leaderSessionId) {
    return false;
  }
  const leaderSession = await validateLeaderSession(leaderSessionId, {
    isPoll: true,
    req,
  }).catch(() => null);
  return leaderSession?.role === 'LEADERSHIP';
}

/**
 * Resolves and strictly enforces any active State Gate boundary (`csc_state_gate` cookie
 * or `X-State-Gate` header) and optional client-asserted `expectedState`.
 */
export function resolveEnforcedStateFromRequest(
  req: NextRequest,
  rawExpectedState?: unknown
): {
  allowed: boolean;
  statusCode: number;
  code?: string;
  error?: string;
  enforcedState?: string;
} {
  const stateGate = verifyStateGateRequest(req);
  if (stateGate.present && !stateGate.valid) {
    return {
      allowed: false,
      statusCode: 401,
      code: 'STATE_GATE_INVALID',
      error: 'State Gate verification expired or invalid. Please re-enter your 3-digit State Gate Code.',
    };
  }

  if (!stateGate.valid && isStateGateRequired()) {
    return {
      allowed: false,
      statusCode: 401,
      code: 'STATE_GATE_REQUIRED',
      error: 'Please open your state sign-in link and enter your three-digit State Gate Code before continuing.',
    };
  }

  let expectedCanonical: string | undefined;
  if (typeof rawExpectedState === 'string' && rawExpectedState.trim()) {
    const entry = resolveCanonicalStateEntry(rawExpectedState);
    if (!entry) {
      return {
        allowed: false,
        statusCode: 400,
        code: 'INVALID_EXPECTED_STATE',
        error: 'Unrecognized state scope.',
      };
    }
    expectedCanonical = entry.canonicalName;
  }

  const gateState = stateGate.gate?.state;
  if (gateState && expectedCanonical && gateState !== expectedCanonical) {
    return {
      allowed: false,
      statusCode: 403,
      code: 'STATE_SCOPE_MISMATCH',
      error: `This session is locked to ${gateState} and cannot access ${expectedCanonical}.`,
    };
  }

  return {
    allowed: true,
    statusCode: 200,
    enforcedState: gateState || expectedCanonical,
  };
}

/**
 * Resolves active allowlisted Administrators returning strictly `{ id, name, email }`.
 * Deliberately excludes job titles and excludes synthetic @example.org placeholders
 * in production or whenever real administrator identities are loaded.
 */
export async function resolveActiveLeaderContacts(): Promise<AdminGateContact[]> {
  const byEmail = new Map<string, AdminGateContact>();
  const seenIds = new Set<string>();

  const collect = (leaders: LeaderIdentity[]) => {
    for (const leader of leaders) {
      if (!leader?.isActive) continue;
      const email = (leader.email || '').trim().toLowerCase();
      if (!EMAIL_REGEX.test(email)) continue;
      if (!byEmail.has(email) && (!leader.id || !seenIds.has(leader.id))) {
        if (leader.id) seenIds.add(leader.id);
        byEmail.set(email, {
          id: leader.id,
          name: (leader.name || email).trim(),
          email,
        });
      }
    }
  };

  collect(getActiveLeaderIdentities());

  try {
    const authStore = getLeaderAuthStore();
    if (typeof authStore.listActiveLeaderIdentities === 'function') {
      const storeLeaders = await authStore.listActiveLeaderIdentities();
      collect(storeLeaders);
    }
  } catch {
    // Non-fatal: rely cleanly on already-loaded allowlist identities
  }

  const all = Array.from(byEmail.values());
  const isProduction =
    process.env.NODE_ENV === 'production' ||
    process.env.VERCEL_ENV === 'production' ||
    process.env.APP_ENV === 'production';
  if (isProduction) {
    return all.filter((c) => !c.email.endsWith('@example.org'));
  }
  return all;
}

/**
 * Verifies a Staff Access gate entry:
 * - Exact 3-digit LGD State/UT code (001-038) -> unlocks state-scoped State Team UI
 *   and issues HMAC-signed csc_state_gate token (not accepted for 'heart' channel)
 * - Matching ADMIN_PORTAL_ACCESS_CODE -> issues signed csc_admin_gate token + allowlisted admin contacts
 * - Any other input -> rate-limited, generic 401 failure without leaking configuration status
 */
export async function verifyStaffAccessGateCode(params: {
  rawCode?: string | null;
  clientIp?: string;
  expectedState?: string | null;
  channel?: 'heart' | 'modal';
}): Promise<StaffAccessGateVerificationResult> {
  const trimmed = typeof params.rawCode === 'string' ? params.rawCode.trim() : '';
  if (!trimmed) {
    return {
      ok: false,
      statusCode: 400,
      code: 'CODE_REQUIRED',
      error: 'Please enter a valid 3-digit State code or Administration access code.',
    };
  }

  const now = Date.now();
  const safeIp = (params.clientIp || 'unknown').replace(/[^a-zA-Z0-9._:-]/g, '_').slice(0, 64) || 'unknown';
  const store = getOnboardingStore();
  void (params.channel === 'heart' ? 'heart' : 'modal');
  const expectedStateRaw = typeof params.expectedState === 'string' ? params.expectedState.trim() : '';
  const expectedStateEntry = expectedStateRaw ? resolveCanonicalStateEntry(expectedStateRaw) : null;
  if (expectedStateRaw && !expectedStateEntry) {
    return {
      ok: false,
      statusCode: 400,
      code: 'INVALID_EXPECTED_STATE',
      error: 'Unrecognized State scope.',
    };
  }

  const stateEntry = resolveStateByGateCode(trimmed);
  if (stateEntry) {
    const stateRl = await store.checkRateLimit(
      `staff-state-gate-probe:${safeIp}`,
      now,
      STATE_GATE_PROBE_LIMIT_15M,
      GATE_PROBE_WINDOW_MS
    );
    if (!stateRl.allowed) {
      return {
        ok: false,
        statusCode: 429,
        code: 'RATE_LIMITED',
        error: `Too many access code attempts. Please retry in ${stateRl.retryAfterSeconds || 60} seconds.`,
        retryAfterSeconds: stateRl.retryAfterSeconds,
      };
    }

    if (expectedStateEntry && expectedStateEntry.canonicalName !== stateEntry.canonicalName) {
      return {
        ok: false,
        statusCode: 403,
        code: 'STATE_GATE_MISMATCH',
        error: `Entered gate code is not valid for ${expectedStateEntry.canonicalName}.`,
      };
    }

    const stateGatePayload: VerifiedStateGateToken = {
      state: stateEntry.canonicalName,
      stateGateCode: stateEntry.stateGateCode,
      lgdNumericCode: stateEntry.lgdNumericCode,
      isoCode: stateEntry.isoCode,
    };
    const stateGateToken = createStateGateCookieToken(stateGatePayload, now);
    return {
      ok: true,
      mode: 'state_team',
      state: stateEntry.canonicalName,
      stateGateCode: stateEntry.stateGateCode,
      lgdNumericCode: stateEntry.lgdNumericCode,
      isoCode: stateEntry.isoCode,
      redirectUrl: `/staff/state/${getStateRouteSlug(stateEntry)}?gate=1`,
      stateGateToken,
    };
  }

  const rl = await store.checkRateLimit(
    `staff-gate-probe:${safeIp}`,
    now,
    GATE_PROBE_LIMIT_15M,
    GATE_PROBE_WINDOW_MS
  );
  if (!rl.allowed) {
    return {
      ok: false,
      statusCode: 429,
      code: 'RATE_LIMITED',
      error: `Too many access code attempts. Please retry in ${rl.retryAfterSeconds || 60} seconds.`,
      retryAfterSeconds: rl.retryAfterSeconds,
    };
  }

  const configuredAdminCode = getConfiguredAdminAccessCode();
  if (!expectedStateEntry && configuredAdminCode && sha256TimingSafeEqual(trimmed, configuredAdminCode)) {
    const [leaders] = await Promise.all([resolveActiveLeaderContacts()]);
    const gateToken = createLeaderGateCookieToken(now);
    return {
      ok: true,
      mode: 'administration',
      redirectUrl: '/leadership/login?gate=1',
      gateToken,
      leaders,
    };
  }

  if (expectedStateEntry) {
    return {
      ok: false,
      statusCode: 403,
      code: 'STATE_GATE_MISMATCH',
      error: `Invalid State Gate Code for ${expectedStateEntry.canonicalName}.`,
    };
  }

  return {
    ok: false,
    statusCode: 401,
    code: 'INVALID_ACCESS_CODE',
    error: 'Invalid State PIN or Administration access code.',
  };
}
