import { NextRequest, NextResponse } from 'next/server';
import { verifyStateTeamOtp } from '@/lib/server/stateTeamAuthChallenge';
import { validateMutationOrigin } from '@/lib/server/authorisation';
import { setSessionCookie } from '@/lib/server/sessionService';
import { resolveEnforcedStateFromRequest } from '@/lib/server/staffAccessGateService';
import { canonicalizeStateName } from '@/lib/constants/stateNormalization';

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
  const code = body?.code || body?.otp;

  if (!workEmail || !code) {
    return NextResponse.json(
      { status: 'error', error: 'Work email and verification code are required.' },
      { status: 400 }
    );
  }

  const result = await verifyStateTeamOtp({ workEmail, code });

  if (!result.success) {
    return NextResponse.json(
      { status: 'error', error: result.error },
      { status: result.statusCode }
    );
  }

  if (gateCheck.enforcedState && result.registration) {
    const recordState = canonicalizeStateName(
      result.registration.assignedState || result.registration.requestedState
    );
    if (recordState && recordState !== gateCheck.enforcedState) {
      return NextResponse.json(
        {
          status: 'error',
          code: 'STATE_SCOPE_MISMATCH',
          error: `Account state scope (${recordState}) does not match unlocked State Gate (${gateCheck.enforcedState}).`,
        },
        { status: 403 }
      );
    }
  }

  if (result.status === 'APPROVED' && result.sessionToken) {
    const safeSession = result.session
      ? {
          userId: result.session.userId,
          name: result.session.name,
          role: result.session.role,
          allowedStates: result.session.allowedStates,
          allowedDistricts: result.session.allowedDistricts,
          canEdit: result.session.canEdit,
        }
      : null;

    const response = NextResponse.json(
      {
        status: 'success',
        registrationStatus: 'APPROVED',
        sessionActive: true,
        message: 'Authentication successful. State Team workspace unlocked.',
        registration: result.registration,
        data: {
          session: safeSession,
          registration: result.registration,
        },
      },
      { status: 200 }
    );

    setSessionCookie(response, result.sessionToken, req);

    return response;
  }

  return NextResponse.json(
    {
      status: 'success',
      registrationStatus: 'PENDING_APPROVAL',
      sessionActive: false,
      message:
        'Email verified successfully. Your access request has been submitted for Administration review. No portal session is active until approved.',
      registration: result.registration,
      data: {
        registration: result.registration,
        session: null,
      },
    },
    { status: 200 }
  );
}
