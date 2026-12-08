import { NextRequest, NextResponse } from 'next/server';
import { requestStateTeamLoginOtp } from '@/lib/server/stateTeamAuthChallenge';
import { validateMutationOrigin } from '@/lib/server/authorisation';
import { resolveEnforcedStateFromRequest } from '@/lib/server/staffAccessGateService';

export const dynamic = 'force-dynamic';

/**
 * Initiates individual Email OTP sign-in for an already-approved, active State Team coordinator.
 */
export async function POST(req: NextRequest) {
  const originCheck = validateMutationOrigin(req);
  if (!originCheck.valid) {
    return NextResponse.json(
      { status: 'error', error: originCheck.reason || 'Cross-site request rejected' },
      { status: 403 }
    );
  }

  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ status: 'error', error: 'Malformed JSON payload' }, { status: 400 });
  }

  const gateCheck = resolveEnforcedStateFromRequest(req, body?.expectedState);
  if (!gateCheck.allowed) {
    return NextResponse.json(
      { status: 'error', code: gateCheck.code, error: gateCheck.error },
      { status: gateCheck.statusCode }
    );
  }

  const workEmail = body?.workEmail || body?.email;
  const reqId = typeof body?.requestId === 'string'
    ? body.requestId
    : typeof body?.idempotencyKey === 'string'
      ? body.idempotencyKey
      : undefined;
  try {
    const result = await requestStateTeamLoginOtp({
      workEmail,
      enforcedState: gateCheck.enforcedState,
      requestId: reqId,
    });
    if (!result.success) {
      return NextResponse.json(
        {
          status: 'error',
          error: result.error,
          ...(typeof result.retryAfterSeconds === 'number' ? { retryAfterSeconds: result.retryAfterSeconds } : {}),
        },
        { status: result.statusCode }
      );
    }

    return NextResponse.json(
      {
        status: 'success',
        message: result.message,
      },
      { status: 200 }
    );
  } catch (err: any) {
    console.error('[State Team Login OTP:DB_ERROR]', err?.message);
    return NextResponse.json(
      { status: 'error', error: 'Authentication service is temporarily unavailable. Please retry in a moment.' },
      { status: 503 }
    );
  }
}
