import { NextRequest, NextResponse } from 'next/server';
import { logSecurityEvent, validateMutationOrigin } from '@/lib/server/authorisation';
import { resolveCanonicalStateEntry } from '@/lib/constants/stateCatalog';
import {
  verifyStaffAccessGateCode,
  verifyStateGateRequest,
  setAdminGateCookie,
  setStateGateCookie,
} from '@/lib/server/staffAccessGateService';

export const dynamic = 'force-dynamic';

const NO_STORE_HEADERS = {
  'Cache-Control': 'private, no-store, no-cache, max-age=0, must-revalidate',
  Pragma: 'no-cache',
};

/**
 * Verifies an existing State Gate token (cookie or X-State-Gate header) for the requested state
 * so heart-unlocked navigation to `/staff/state/<iso>?gate=1` resumes cleanly without re-typing the PIN.
 */
export async function GET(req: NextRequest) {
  const expectedRaw = req.nextUrl.searchParams.get('expectedState')?.trim() || '';
  const expectedEntry = expectedRaw ? resolveCanonicalStateEntry(expectedRaw) : null;
  if (expectedRaw && !expectedEntry) {
    return NextResponse.json(
      { status: 'error', code: 'INVALID_EXPECTED_STATE', error: 'Unrecognized State scope.' },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  const check = verifyStateGateRequest(req);
  if (!check.valid || !check.gate) {
    return NextResponse.json(
      { status: 'error', code: 'STATE_GATE_REQUIRED', error: 'State gate verification required.' },
      { status: 401, headers: NO_STORE_HEADERS }
    );
  }

  if (expectedEntry && check.gate.state !== expectedEntry.canonicalName) {
    return NextResponse.json(
      {
        status: 'error',
        code: 'STATE_GATE_MISMATCH',
        error: `State gate token is scoped to ${check.gate.state}, not ${expectedEntry.canonicalName}.`,
      },
      { status: 403, headers: NO_STORE_HEADERS }
    );
  }

  return NextResponse.json(
    {
      status: 'success',
      mode: 'state_team',
      data: {
        state: check.gate.state,
        stateGateCode: check.gate.stateGateCode,
        lgdNumericCode: check.gate.lgdNumericCode,
        isoCode: check.gate.isoCode,
      },
    },
    { status: 200, headers: NO_STORE_HEADERS }
  );
}

function resolveClientIp(req: NextRequest): string {
  return (
    req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    req.headers.get('x-real-ip') ||
    'unknown'
  );
}

/**
 * Staff Access Gate Endpoint:
 * - Accepts a 3-digit State Gate PIN (001-038) -> returns state-scoped UI routing hint (mode: 'state_team').
 * - Accepts the server-only confidential Administration access code -> sets HMAC-signed HttpOnly
 *   csc_admin_gate cookie and returns redirect target + { id, name, email } admin contacts (no title).
 */
export async function POST(req: NextRequest) {
  const originCheck = validateMutationOrigin(req);
  if (!originCheck.valid) {
    return NextResponse.json(
      { status: 'error', code: 'FORBIDDEN_ORIGIN', error: originCheck.reason || 'Cross-site request rejected' },
      { status: 403, headers: NO_STORE_HEADERS }
    );
  }

  let body: any = null;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { status: 'error', code: 'MALFORMED_JSON', error: 'Invalid JSON request body.' },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  const clientIp = resolveClientIp(req);
  const result = await verifyStaffAccessGateCode({
    rawCode: body?.code,
    clientIp,
    expectedState: typeof body?.expectedState === 'string' ? body.expectedState : undefined,
    channel: body?.channel === 'heart' ? 'heart' : 'modal',
  });

  if (!result.ok) {
    logSecurityEvent({
      actor: 'staff_access_gate',
      actorRole: 'UNKNOWN',
      eventType: 'AUTH_FAILURE',
      outcome: 'DENY',
      ip: clientIp,
      details: `Staff Access gate rejected code (${result.code})`,
    });
    return NextResponse.json(
      {
        status: 'error',
        code: result.code,
        error: result.error,
        ...(result.retryAfterSeconds ? { retryAfterSeconds: result.retryAfterSeconds } : {}),
      },
      {
        status: result.statusCode,
        headers: {
          ...NO_STORE_HEADERS,
          ...(result.retryAfterSeconds ? { 'Retry-After': String(result.retryAfterSeconds) } : {}),
        },
      }
    );
  }

  if (result.mode === 'state_team') {
    logSecurityEvent({
      actor: 'staff_access_gate',
      actorRole: 'GATE_USER',
      eventType: 'AUTH_SUCCESS',
      scope: `state_gate=${result.state}`,
      outcome: 'ALLOW',
      ip: clientIp,
      details: `State Team gate unlocked for ${result.state}`,
    });
    const res = NextResponse.json(
      {
        status: 'success',
        mode: 'state_team',
        stateGateToken: result.stateGateToken,
        data: {
          state: result.state,
          stateGateCode: result.stateGateCode,
          lgdNumericCode: result.lgdNumericCode,
          isoCode: result.isoCode,
          redirectUrl: result.redirectUrl,
          stateGateToken: result.stateGateToken,
        },
      },
      { status: 200, headers: NO_STORE_HEADERS }
    );
    setStateGateCookie(res, result.stateGateToken, req);
    return res;
  }

  logSecurityEvent({
    actor: 'staff_access_gate',
    actorRole: 'GATE_USER',
    eventType: 'AUTH_SUCCESS',
    scope: 'administration_gate',
    outcome: 'ALLOW',
    ip: clientIp,
    details: 'Administration Staff Access gate unlocked via confidential server code',
  });

  const res = NextResponse.json(
    {
      status: 'success',
      mode: 'administration',
      gateToken: result.gateToken,
      data: {
        redirectUrl: result.redirectUrl,
        gateToken: result.gateToken,
        leaders: result.leaders,
      },
    },
    { status: 200, headers: NO_STORE_HEADERS }
  );
  setAdminGateCookie(res, result.gateToken, req);
  return res;
}
