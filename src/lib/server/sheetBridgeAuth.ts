/**
 * Shared Authentication & Validation Helper for Sheet Bridge API Routes
 *
 * Ensures consistent verification of:
 * - Dedicated SHEET_INVITATION_BRIDGE_SECRET header
 * - Valid JSON payload
 * - Allowlisted active Administrator actorEmail
 * - Cache-Control no-store security headers
 */

import { NextRequest, NextResponse } from 'next/server';
import { logSecurityEvent } from './authorisation';
import {
  verifySheetInvitationBridgeSecret,
  verifyAuthorisedAdministratorEmail,
} from './stateTeamInvitationService';
import type { LeaderIdentity } from './leaderIdentityStore';

export const BRIDGE_NO_STORE_HEADERS = {
  'Cache-Control': 'private, no-store, no-cache, max-age=0, must-revalidate',
  Pragma: 'no-cache',
};

export type SheetBridgeAuthResult =
  | {
      authorized: true;
      body: Record<string, any>;
      leader: LeaderIdentity;
    }
  | {
      authorized: false;
      response: NextResponse;
    };

export async function authorizeSheetBridgeRequest(
  req: NextRequest,
  options: {
    logActor: string;
    secretFailurePrefix: string;
    forbiddenMessage: string;
  }
): Promise<SheetBridgeAuthResult> {
  const secretCheck = verifySheetInvitationBridgeSecret(req);
  if (!secretCheck.authorized) {
    logSecurityEvent({
      actor: options.logActor,
      actorRole: 'UNKNOWN',
      eventType: 'ACCESS_DENIED',
      outcome: 'DENY',
      details: `${options.secretFailurePrefix} rejected request (${secretCheck.code || 'UNAUTHORIZED'})`,
    });
    return {
      authorized: false,
      response: NextResponse.json(
        {
          status: 'error',
          code: secretCheck.code || 'UNAUTHORIZED',
          error: secretCheck.error || 'Unauthorized request.',
        },
        { status: secretCheck.statusCode, headers: BRIDGE_NO_STORE_HEADERS }
      ),
    };
  }

  let body: any = null;
  try {
    body = await req.json();
  } catch {
    return {
      authorized: false,
      response: NextResponse.json(
        { status: 'error', code: 'MALFORMED_JSON', error: 'Invalid JSON request body.' },
        { status: 400, headers: BRIDGE_NO_STORE_HEADERS }
      ),
    };
  }

  const actorEmail = typeof body?.actorEmail === 'string' ? body.actorEmail.trim().toLowerCase() : '';
  const authCheck = await verifyAuthorisedAdministratorEmail(actorEmail);
  if (!authCheck.authorised || !authCheck.leader) {
    const maskedActor = actorEmail ? `${actorEmail.slice(0, 3)}***` : 'empty';
    logSecurityEvent({
      actor: maskedActor,
      actorRole: 'UNAUTHORISED_SHEET_USER',
      eventType: 'ACCESS_DENIED',
      outcome: 'DENY',
      details: `Non-allowlisted or inactive sender rejected by ${options.logActor}`,
    });
    return {
      authorized: false,
      response: NextResponse.json(
        {
          status: 'error',
          code: 'FORBIDDEN_SENDER',
          error: options.forbiddenMessage,
        },
        { status: 403, headers: BRIDGE_NO_STORE_HEADERS }
      ),
    };
  }

  return {
    authorized: true,
    body: body || {},
    leader: authCheck.leader,
  };
}
