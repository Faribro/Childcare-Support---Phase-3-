import { NextRequest, NextResponse } from 'next/server';
import { logSecurityEvent } from '@/lib/server/authorisation';
import { issueStateTeamAccessInvitationRecord } from '@/lib/server/stateTeamInvitationService';
import {
  authorizeSheetBridgeRequest,
  BRIDGE_NO_STORE_HEADERS,
} from '@/lib/server/sheetBridgeAuth';
import {
  listStateWelcomeRecipients,
  previewStateWelcomeBatch,
  dispatchStateWelcomeBatch,
  previewStateInvitationEmail,
  provisionStateTeamMemberFromSheet,
} from '@/lib/server/launchWelcomeEmailService';
import { resolveCanonicalPortalOrigin } from '@/lib/server/welcomeEmailTemplates';
import { getOnboardingStore } from '@/lib/server/onboardingStore';
import { getWelcomeDeliveryStore } from '@/lib/server/welcomeDeliveryStore';

export const dynamic = 'force-dynamic';

const ACTOR_WINDOW_MS = 15 * 60 * 1000;
const ACTOR_MAX_BATCH_SENDS_15M = 15;

function parseRecipientNames(body: Record<string, any>): Record<string, string> {
  const out: Record<string, string> = {};
  if (body?.recipientNames && typeof body.recipientNames === 'object' && !Array.isArray(body.recipientNames)) {
    for (const [rawEmail, rawName] of Object.entries(body.recipientNames)) {
      const normEmail = String(rawEmail || '').trim().toLowerCase();
      const normName = String(rawName || '').trim();
      if (normEmail && normName) {
        out[normEmail] = normName.slice(0, 120);
      }
    }
  }
  const singleEmail = typeof body?.recipientEmail === 'string' ? body.recipientEmail.trim().toLowerCase() : '';
  const singleName = typeof body?.recipientName === 'string' ? body.recipientName.trim() : '';
  if (singleEmail && singleName && !out[singleEmail]) {
    out[singleEmail] = singleName.slice(0, 120);
  }
  return out;
}

export async function POST(req: NextRequest) {
  const auth = await authorizeSheetBridgeRequest(req, {
    logActor: 'sheet_bridge',
    secretFailurePrefix: 'Sheet invitation bridge',
    forbiddenMessage: 'Only authorised programme administrators can send State Code Invitations.',
  });
  if (!auth.authorized) {
    return auth.response;
  }

  const { body, leader } = auth;
  const action =
    typeof body?.action === 'string' && body.action.trim()
      ? body.action.trim().toLowerCase()
      : 'issue_invitation';

  const baseUrl = resolveCanonicalPortalOrigin(
    process.env.APP_BASE_URL || process.env.NEXT_PUBLIC_APP_URL || req.nextUrl.origin
  );

  const assignedState =
    typeof body?.assignedState === 'string'
      ? body.assignedState
      : typeof body?.state === 'string'
        ? body.state
        : '';

  if (action === 'list_recipients') {
    const res = await listStateWelcomeRecipients(assignedState);
    if (!res.ok) {
      return NextResponse.json(
        { status: 'error', code: res.code, error: res.error },
        { status: res.statusCode, headers: BRIDGE_NO_STORE_HEADERS }
      );
    }
    return NextResponse.json(
      {
        status: 'success',
        stateName: res.stateName,
        stateIsoCode: res.stateIsoCode,
        stateGateCode: res.stateGateCode,
        recipients: res.recipients,
      },
      { status: 200, headers: BRIDGE_NO_STORE_HEADERS }
    );
  }

  if (action === 'delivery_log') {
    const records = await getWelcomeDeliveryStore().listDeliveries({
      ...(assignedState ? { stateScope: assignedState } : {}),
      limit: 100,
    });
    return NextResponse.json(
      { status: 'success', records },
      { status: 200, headers: BRIDGE_NO_STORE_HEADERS }
    );
  }

  if (action === 'preview_welcome') {
    const targetEmails = Array.isArray(body?.targetEmails)
      ? body.targetEmails.map((e: any) => String(e || '').trim().toLowerCase()).filter(Boolean)
      : typeof body?.recipientEmail === 'string' && body.recipientEmail.trim()
        ? [body.recipientEmail.trim().toLowerCase()]
        : [];
    const recipientNames = parseRecipientNames(body);
    const preview = await previewStateWelcomeBatch({
      assignedState,
      targetEmails,
      recipientNames,
      baseUrlOverride: baseUrl,
    });
    if (!preview.ok) {
      return NextResponse.json(
        { status: 'error', code: preview.code, error: preview.error },
        { status: preview.statusCode, headers: BRIDGE_NO_STORE_HEADERS }
      );
    }
    return NextResponse.json(
      {
        status: 'success',
        preview: {
          stateName: preview.stateName,
          stateIsoCode: preview.stateIsoCode,
          stateGateCode: preview.stateGateCode,
          roleLabel: preview.roleLabel,
          subject: preview.subject,
          html: preview.html,
          text: preview.text,
          signInUrl: preview.signInUrl,
          appHomeUrl: preview.appHomeUrl,
          recipients: preview.recipients,
        },
      },
      { status: 200, headers: BRIDGE_NO_STORE_HEADERS }
    );
  }

  if (action === 'send_welcome') {
    if (body?.confirmedPreview !== true) {
      return NextResponse.json(
        {
          status: 'error',
          code: 'PREVIEW_CONFIRMATION_REQUIRED',
          error: 'Preview confirmation is required before sending individualized State Team welcome emails.',
        },
        { status: 400, headers: BRIDGE_NO_STORE_HEADERS }
      );
    }

    const actorRl = await getOnboardingStore().checkRateLimit(
      `state-welcome-actor:${leader.email}`,
      Date.now(),
      ACTOR_MAX_BATCH_SENDS_15M,
      ACTOR_WINDOW_MS
    );
    if (!actorRl.allowed) {
      return NextResponse.json(
        {
          status: 'error',
          code: 'RATE_LIMITED',
          error: `Too many State welcome requests sent recently. Retry in ${actorRl.retryAfterSeconds || 60} seconds.`,
          retryAfterSeconds: actorRl.retryAfterSeconds,
        },
        {
          status: 429,
          headers: {
            ...BRIDGE_NO_STORE_HEADERS,
            ...(actorRl.retryAfterSeconds ? { 'Retry-After': String(actorRl.retryAfterSeconds) } : {}),
          },
        }
      );
    }

    const targetEmails = Array.isArray(body?.targetEmails)
      ? body.targetEmails.map((e: any) => String(e || '').trim().toLowerCase()).filter(Boolean)
      : typeof body?.recipientEmail === 'string' && body.recipientEmail.trim()
        ? [body.recipientEmail.trim().toLowerCase()]
        : [];
    const recipientNames = parseRecipientNames(body);

    const dispatchRes = await dispatchStateWelcomeBatch({
      actor: leader,
      assignedState,
      targetEmails,
      recipientNames,
      baseUrlOverride: baseUrl,
      allowDuplicateResend: Boolean(body?.allowDuplicateResend),
      retryDeliveryId: typeof body?.retryDeliveryId === 'string' ? body.retryDeliveryId : undefined,
    });
    if (!dispatchRes.ok) {
      return NextResponse.json(
        { status: 'error', code: dispatchRes.code, error: dispatchRes.error },
        { status: dispatchRes.statusCode, headers: BRIDGE_NO_STORE_HEADERS }
      );
    }

    logSecurityEvent({
      actor: leader.id,
      actorRole: 'LEADERSHIP',
      eventType: 'AUTH_SUCCESS',
      outcome: 'ALLOW',
      scope: `state=${dispatchRes.stateName},source=sheet_bridge_welcome`,
      details: `Dispatched ${dispatchRes.sentCount} State Team launch welcome email(s) for ${dispatchRes.stateName}`,
    });

    return NextResponse.json(
      {
        status: 'success',
        stateName: dispatchRes.stateName,
        stateIsoCode: dispatchRes.stateIsoCode,
        sentCount: dispatchRes.sentCount,
        failedCount: dispatchRes.failedCount,
        skippedDuplicateCount: dispatchRes.skippedDuplicateCount,
        outcomes: dispatchRes.outcomes,
      },
      { status: 200, headers: BRIDGE_NO_STORE_HEADERS }
    );
  }

  if (action === 'add_member') {
    const dispatchMode =
      body?.dispatchMode === 'issue_invitation' ? 'issue_invitation' : 'approve_and_welcome';
    const addRes = await provisionStateTeamMemberFromSheet({
      actor: leader,
      firstName: String(body?.firstName || ''),
      lastName: typeof body?.lastName === 'string' ? body.lastName : '',
      workEmail: String(body?.workEmail || body?.recipientEmail || body?.email || ''),
      assignedState,
      organization: String(body?.organization || ''),
      dispatchMode,
      baseUrlOverride: baseUrl,
    });
    if (!addRes.ok) {
      return NextResponse.json(
        {
          status: 'error',
          code: addRes.code,
          error: addRes.error,
          ...(addRes.retryAfterSeconds ? { retryAfterSeconds: addRes.retryAfterSeconds } : {}),
        },
        {
          status: addRes.statusCode,
          headers: {
            ...BRIDGE_NO_STORE_HEADERS,
            ...(addRes.retryAfterSeconds ? { 'Retry-After': String(addRes.retryAfterSeconds) } : {}),
          },
        }
      );
    }

    return NextResponse.json(
      {
        status: 'success',
        mode: addRes.mode,
        stateName: addRes.stateName,
        stateIsoCode: addRes.stateIsoCode,
        stateGateCode: addRes.stateGateCode,
        memberName: addRes.memberName,
        workEmail: addRes.workEmail,
        organization: addRes.organization,
        memberStatus: addRes.status,
        emailDispatched: addRes.emailDispatched,
        emailError: addRes.emailError,
        ...(addRes.invitationId ? { invitationId: addRes.invitationId } : {}),
      },
      { status: 201, headers: BRIDGE_NO_STORE_HEADERS }
    );
  }

  const recipientName = typeof body?.recipientName === 'string' ? body.recipientName : '';
  const recipientEmail =
    typeof body?.recipientEmail === 'string'
      ? body.recipientEmail
      : typeof body?.invitedEmail === 'string'
        ? body.invitedEmail
        : '';

  if (action === 'preview_invitation') {
    if (!recipientEmail.trim() || !assignedState.trim()) {
      return NextResponse.json(
        {
          status: 'error',
          code: 'INVALID_PREVIEW_INPUT',
          error: 'Recipient email and State/UT are required to preview an invitation email.',
        },
        { status: 400, headers: BRIDGE_NO_STORE_HEADERS }
      );
    }
    try {
      const built = previewStateInvitationEmail({
        assignedState,
        recipientName,
        recipientEmail: recipientEmail.trim().toLowerCase(),
        organization: typeof body?.organization === 'string' ? body.organization.trim().slice(0, 120) : undefined,
        baseUrlOverride: baseUrl,
      });
      return NextResponse.json(
        {
          status: 'success',
          preview: {
            stateName: built.stateName,
            stateIsoCode: built.stateIsoCode,
            stateGateCode: built.stateGateCode,
            roleLabel: built.roleLabel,
            subject: built.subject,
            html: built.html,
            text: built.text,
            signInUrl: built.signInUrl,
            appHomeUrl: built.appHomeUrl,
            recipients: [
              {
                id: 'invite-candidate',
                name: recipientName || recipientEmail,
                email: recipientEmail.trim().toLowerCase(),
                stateScope: built.stateName,
                sourceStatus: 'INVITED',
                hasRecentDuplicate: false,
                recentlySentAt: null,
              },
            ],
          },
        },
        { status: 200, headers: BRIDGE_NO_STORE_HEADERS }
      );
    } catch (err: any) {
      return NextResponse.json(
        { status: 'error', code: 'INVALID_STATE', error: err?.message || 'Invalid State/UT.' },
        { status: 400, headers: BRIDGE_NO_STORE_HEADERS }
      );
    }
  }

  const recipientOrganization =
    typeof body?.organization === 'string' ? body.organization.trim().slice(0, 120) : '';

  // Default action: single-use State Code Invitation issuance
  const portalUrl = `${baseUrl}/app`;
  const result = await issueStateTeamAccessInvitationRecord({
    source: 'sheet_bridge',
    recipientName,
    invitedEmail: recipientEmail,
    assignedState,
    ...(recipientOrganization ? { organization: recipientOrganization } : {}),
    issuedBy: leader.email,
    actorRateKey: leader.email,
    note: `Issued via Google Sheet Staff Access menu by ${leader.email}`,
    expiresInDays: typeof body?.expiresInDays === 'number' ? body.expiresInDays : 7,
    portalUrl,
    notifyAdministrators: true,
  });

  if (!result.success) {
    if (result.code === 'EMAIL_DISPATCH_FAILED') {
      await getWelcomeDeliveryStore().recordDelivery({
        kind: 'state_invitation',
        recipientEmail,
        recipientName: recipientName || recipientEmail,
        stateScope: assignedState || 'UNKNOWN',
        actorEmail: leader.email,
        status: 'FAILED',
        subject: `State Team Access Invitation — ${assignedState}`,
        errorMessage: result.error,
      });
    }
    logSecurityEvent({
      actor: leader.id,
      actorRole: 'LEADERSHIP',
      eventType: 'ACCESS_DENIED',
      outcome: 'DENY',
      details: `Sheet invitation bridge rejected issuance (${result.code})`,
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
          ...BRIDGE_NO_STORE_HEADERS,
          ...(result.retryAfterSeconds ? { 'Retry-After': String(result.retryAfterSeconds) } : {}),
        },
      }
    );
  }

  await getWelcomeDeliveryStore().recordDelivery({
    kind: 'state_invitation',
    recipientEmail: result.invitation.invitedEmail,
    recipientName: recipientName || result.invitation.invitedEmail,
    stateScope: result.invitation.assignedState,
    actorEmail: leader.email,
    status: 'SENT',
    subject: `State Team Access Invitation — ${result.invitation.assignedState}`,
  });

  logSecurityEvent({
    actor: leader.id,
    actorRole: 'LEADERSHIP',
    eventType: 'STATE_TEAM_INVITATION_ISSUED',
    outcome: 'ALLOW',
    targetResource: result.invitation.id,
    scope: `state=${result.invitation.assignedState},source=sheet_bridge`,
    details: `Sheet bridge issued single-use State Team access invitation (${result.invitation.assignedState})`,
  });

  return NextResponse.json(
    {
      status: 'success',
      invitation: result.invitation,
      emailDispatched: result.emailDispatched,
      remainingDailyQuota: result.remainingDailyQuota,
      adminNotifiedCount: result.adminNotifiedCount,
    },
    { status: 201, headers: BRIDGE_NO_STORE_HEADERS }
  );
}
