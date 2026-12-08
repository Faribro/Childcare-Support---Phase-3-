import { NextRequest, NextResponse } from 'next/server';
import {
  resolveUserAccessScope,
  validateMutationOrigin,
  logSecurityEvent,
} from '@/lib/server/authorisation';
import { getOnboardingStore } from '@/lib/server/onboardingStore';
import { clearStateTeamChallengeCache } from '@/lib/server/stateTeamAuthChallenge';

export const dynamic = 'force-dynamic';

const NO_STORE_HEADERS = {
  'Cache-Control': 'private, no-store, no-cache, max-age=0, must-revalidate',
  Pragma: 'no-cache',
};

/**
 * Permanently removes a State Team registration (and any duplicate records / credentials /
 * active invites for that email) so an administrator can clear revoked/rejected or test entries
 * and allow fresh registration or Sheet invitation issuance.
 */
export async function DELETE(
  req: NextRequest,
  { params }: { params: { id: string } }
) {
  const clientIp = req.headers.get('x-forwarded-for')?.split(',')[0].trim() || 'unknown';

  const originCheck = validateMutationOrigin(req);
  if (!originCheck.valid) {
    return NextResponse.json(
      { status: 'error', error: 'Forbidden request origin.' },
      { status: 403, headers: NO_STORE_HEADERS }
    );
  }

  const scope = await resolveUserAccessScope(req);
  if (!scope.isVerified || (scope.role !== 'ADMIN' && scope.role !== 'LEADERSHIP')) {
    logSecurityEvent({
      actor: scope.userId || 'unknown',
      actorRole: scope.role || 'UNKNOWN',
      eventType: 'ACCESS_DENIED',
      outcome: 'DENY',
      ip: clientIp,
      details: 'Unauthorized attempt to remove/reset a State Team registration',
    });
    return NextResponse.json(
      { status: 'error', error: 'Forbidden: Administration or Admin privileges required.' },
      { status: 403, headers: NO_STORE_HEADERS }
    );
  }

  const registrationId = params.id;
  if (!registrationId) {
    return NextResponse.json(
      { status: 'error', error: 'Registration ID is required.' },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  const store = getOnboardingStore();
  const result = await store.deleteStateTeamRegistrationCascade(registrationId);

  if (!result.deleted) {
    return NextResponse.json(
      { status: 'error', error: 'Registration not found.' },
      { status: 404, headers: NO_STORE_HEADERS }
    );
  }

  if (result.workEmail) {
    clearStateTeamChallengeCache(result.workEmail);
  }

  logSecurityEvent({
    actor: scope.userId,
    actorRole: scope.role,
    eventType: 'STATE_TEAM_ACCESS_REVOKED',
    outcome: 'ALLOW',
    targetResource: registrationId,
    scope: result.workEmail ? `email=${result.workEmail}` : undefined,
    details: `Removed/reset State Team registration for ${result.workEmail || registrationId} (${result.deletedRegistrations} record(s) removed)`,
  });

  return NextResponse.json(
    {
      status: 'success',
      message: `Removed ${result.deletedRegistrations} registration record(s) and cleared access state for ${result.workEmail || registrationId}.`,
      data: result,
    },
    { status: 200, headers: NO_STORE_HEADERS }
  );
}
