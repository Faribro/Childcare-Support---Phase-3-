import { NextRequest, NextResponse } from 'next/server';
import { authenticateUser, setSessionCookie } from '@/lib/server/sessionService';
import { logSecurityEvent, validateCsrfOrigin } from '@/lib/server/authorisation';
import { isLeadershipSharedPasswordPermitted } from '@/lib/server/leadershipAuthPolicy';
import {
  isStateGateRequired,
  resolveEnforcedStateFromRequest,
  verifyLeaderGateRequest,
  verifyStateGateRequest,
} from '@/lib/server/staffAccessGateService';
import { canonicalizeStateName } from '@/lib/constants/stateNormalization';
import { buildRateLimitHeaders, checkRateLimit, getClientIp } from '@/lib/server/rateLimit';
import { logServerError } from '@/lib/server/errorLogger';

export const dynamic = 'force-dynamic';

const AUTH_LOGIN_SHARED_IP_LIMIT = 180; // Raised for simultaneous clinic/training Wi-Fi sign-ins
const AUTH_LOGIN_ACCOUNT_IP_LIMIT = 20; // Strict per-account+IP brute-force guard
const AUTH_LOGIN_WINDOW_MS = 60 * 1000;

export async function POST(req: NextRequest) {
  const clientIp = getClientIp(req);

  const rl = checkRateLimit('auth_login', clientIp, AUTH_LOGIN_SHARED_IP_LIMIT, AUTH_LOGIN_WINDOW_MS);
  if (!rl.allowed) {
    return NextResponse.json(
      {
        status: 'error',
        code: 'RATE_LIMIT_EXCEEDED',
        message: 'Too many sign-in attempts from this network. Please wait a minute and try again.',
      },
      { status: 429, headers: buildRateLimitHeaders(rl) }
    );
  }

  // Enforce CSRF Origin validation on login
  const csrf = validateCsrfOrigin(req);
  if (!csrf.isValid) {
    logSecurityEvent({
      actor: 'unknown',
      actorRole: 'UNKNOWN',
      eventType: 'AUTH_FAILURE',
      outcome: 'DENY',
      ip: clientIp,
      details: `CSRF Origin check failed: ${csrf.reason}`,
    });
    return NextResponse.json(
      { status: 'error', code: 'CSRF_VIOLATION', message: csrf.reason || 'Forbidden request origin.' },
      { status: 403 }
    );
  }

  try {
    const body = await req.json();
    const identifier = body.accessIdentifier || body.state || body.username || body.identifier;
    const { password } = body;

    if (!identifier || !password || typeof identifier !== 'string' || typeof password !== 'string') {
      return NextResponse.json(
        { status: 'error', code: 'INVALID_CREDENTIALS', message: 'Access identifier and password are required.' },
        { status: 400 }
      );
    }

    const normalizedIdentifier = identifier.trim().toLowerCase();
    const accountRl = checkRateLimit(
      'auth_login_account',
      `${clientIp}:${normalizedIdentifier}`,
      AUTH_LOGIN_ACCOUNT_IP_LIMIT,
      AUTH_LOGIN_WINDOW_MS
    );
    if (!accountRl.allowed) {
      return NextResponse.json(
        {
          status: 'error',
          code: 'RATE_LIMIT_EXCEEDED',
          message: 'Too many sign-in attempts for this account. Please wait a minute and try again.',
        },
        { status: 429, headers: buildRateLimitHeaders(accountRl) }
      );
    }

    // Cutover enforcement: When policy disallows shared password (email_only),
    // shared password login for Leadership is strictly blocked.
    if (!isLeadershipSharedPasswordPermitted()) {
      const upper = identifier.toUpperCase();
      if (
        upper === 'LEADERSHIP' ||
        upper === 'LEADERSHIP-ALL' ||
        upper === 'LEADERSHIP_INDIA' ||
        upper.includes('LEADERSHIP')
      ) {
        logSecurityEvent({
          actor: identifier,
          actorRole: 'LEADERSHIP',
          eventType: 'AUTH_FAILURE',
          outcome: 'DENY',
          ip: clientIp,
          details: 'Shared password login for Leadership is disabled under email_only cutover mode.',
        });
        return NextResponse.json(
          {
            status: 'error',
            code: 'AUTH_METHOD_DISABLED',
            message: 'Shared password login for Leadership is disabled. Please use individual allowlisted email sign-in.',
          },
          { status: 403 }
        );
      }
    }

    // Enforce State Gate / State Scope boundaries for email-based password logins (State Team CSC-...)
    // or whenever an active state gate / expectedState scope is attached to the request.
    let enforcedState: string | undefined;
    const hasStateGateContext = Boolean(body?.expectedState || verifyStateGateRequest(req).present);
    const shouldEnforceStateGate =
      hasStateGateContext || (isStateGateRequired() && normalizedIdentifier.includes('@') && !verifyLeaderGateRequest(req));

    if (shouldEnforceStateGate) {
      const scopeCheck = resolveEnforcedStateFromRequest(req, body?.expectedState);
      if (!scopeCheck.allowed) {
        logSecurityEvent({
          actor: normalizedIdentifier,
          actorRole: 'UNKNOWN',
          eventType: 'AUTH_FAILURE',
          outcome: 'DENY',
          ip: clientIp,
          details: `Password login rejected by State Gate (${scopeCheck.code || 'STATE_GATE_DENIED'})`,
        });
        return NextResponse.json(
          {
            status: 'error',
            code: scopeCheck.code || 'STATE_GATE_REQUIRED',
            message: scopeCheck.error || 'State Gate verification is required before signing in.',
          },
          { status: scopeCheck.statusCode }
        );
      }
      enforcedState = scopeCheck.enforcedState;
    }

    const authResult = await authenticateUser(
      identifier,
      password,
      clientIp,
      enforcedState ? { expectedState: enforcedState } : undefined
    );

    if (!authResult.success) {
      logSecurityEvent({
        actor: identifier,
        actorRole: 'UNKNOWN',
        eventType: 'AUTH_FAILURE',
        outcome: 'DENY',
        ip: clientIp,
        details: authResult.error,
      });

      return NextResponse.json(
        { status: 'error', code: 'AUTH_FAILED', message: authResult.error },
        { status: authResult.statusCode }
      );
    }

    // Defense-in-depth post-auth state scoping check for non-global coordinator accounts
    if (
      enforcedState &&
      authResult.user.role !== 'LEADERSHIP' &&
      authResult.user.role !== 'ADMIN'
    ) {
      const statePermitted = authResult.user.allowedStates.some(
        (s) => s === '*' || (canonicalizeStateName(s) || s) === enforcedState
      );
      if (!statePermitted) {
        logSecurityEvent({
          actor: authResult.user.username,
          actorRole: authResult.user.role,
          eventType: 'SCOPE_VIOLATION',
          outcome: 'DENY',
          ip: clientIp,
          scope: `attempted=${enforcedState}`,
          details: 'Coordinator password login denied due to state scope mismatch.',
        });
        return NextResponse.json(
          { status: 'error', code: 'AUTH_FAILED', message: 'Invalid username or password.' },
          { status: 401 }
        );
      }
    }

    // Post-authentication cutover check for role
    if (!isLeadershipSharedPasswordPermitted() && authResult.user.role === 'LEADERSHIP') {
      logSecurityEvent({
        actor: authResult.user.username,
        actorRole: 'LEADERSHIP',
        eventType: 'AUTH_FAILURE',
        outcome: 'DENY',
        ip: clientIp,
        details: 'Shared password login for Leadership role is disabled under email_only cutover mode.',
      });
      return NextResponse.json(
        {
          status: 'error',
          code: 'AUTH_METHOD_DISABLED',
          message: 'Shared password login for Leadership is disabled. Please use individual allowlisted email sign-in.',
        },
        { status: 403 }
      );
    }

    logSecurityEvent({
      actor: authResult.user.username,
      actorRole: authResult.user.role,
      eventType: 'AUTH_SUCCESS',
      outcome: 'ALLOW',
      ip: clientIp,
      scope: authResult.user.allowedStates.join(','),
    });

    const response = NextResponse.json({
      status: 'success',
      data: {
        user: authResult.user,
        token: authResult.token,
      },
    });

    setSessionCookie(response, authResult.token, req);
    return response;
  } catch (err: any) {
    logServerError('POST /api/auth/login', err);
    return NextResponse.json(
      { status: 'error', code: 'INTERNAL_ERROR', message: 'Internal server error during authentication.' },
      { status: 500 }
    );
  }
}
