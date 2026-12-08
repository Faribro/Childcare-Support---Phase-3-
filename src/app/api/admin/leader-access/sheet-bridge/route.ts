import { NextRequest, NextResponse } from 'next/server';
import { logSecurityEvent } from '@/lib/server/authorisation';
import { getConfiguredAdminAccessCode } from '@/lib/server/staffAccessGateService';
import { getOnboardingStore } from '@/lib/server/onboardingStore';
import {
  authorizeSheetBridgeRequest,
  BRIDGE_NO_STORE_HEADERS,
} from '@/lib/server/sheetBridgeAuth';
import {
  listAdministrationRecipientsWithDelivery,
  previewAdminWelcomeBatch,
  dispatchAdminWelcomeBatch,
  provisionAndWelcomeAdministrator,
} from '@/lib/server/launchWelcomeEmailService';
import { resolveCanonicalPortalOrigin } from '@/lib/server/welcomeEmailTemplates';
import { getWelcomeDeliveryStore } from '@/lib/server/welcomeDeliveryStore';

export const dynamic = 'force-dynamic';

const ACTOR_WINDOW_MS = 15 * 60 * 1000;
const ACTOR_MAX_SENDS_15M = 10;
const TARGET_WINDOW_MS = 60 * 60 * 1000;
const TARGET_MAX_SENDS_60M = 5;

function parseAdminTargets(body: Record<string, any>): Array<{ email: string; id?: string }> {
  if (Array.isArray(body?.targets)) {
    return body.targets
      .filter((t: any) => t && (typeof t.email === 'string' || typeof t.targetEmail === 'string'))
      .map((t: any) => ({
        email: String(t.email || t.targetEmail || '').trim().toLowerCase(),
        ...(typeof t.id === 'string' && t.id.trim() ? { id: t.id.trim() } : {}),
      }));
  }

  const targetEmailRaw =
    typeof body?.targetEmail === 'string'
      ? body.targetEmail.trim().toLowerCase()
      : typeof body?.recipientEmail === 'string'
        ? body.recipientEmail.trim().toLowerCase()
        : '';
  const targetIdRaw = typeof body?.targetId === 'string' ? body.targetId.trim() : '';

  return targetEmailRaw || targetIdRaw
    ? [{ email: targetEmailRaw, ...(targetIdRaw ? { id: targetIdRaw } : {}) }]
    : [];
}

/**
 * Google Sheets Staff Access Administration Bridge:
 * - action: 'list'         -> allowlisted administrator `{ id, name, email, lastDelivery }` (no job titles)
 * - action: 'preview'      -> full Administration launch welcome email preview + duplicate warnings
 * - action: 'send'         -> individualized dispatch of server-only ADMIN_PORTAL_ACCESS_CODE
 *                             (never returns the gate code in HTTP JSON; prevents duplicates unless retry/override)
 * - action: 'delivery_log' -> non-secret Administration welcome delivery log
 */
export async function POST(req: NextRequest) {
  const auth = await authorizeSheetBridgeRequest(req, {
    logActor: 'admin_sheet_bridge',
    secretFailurePrefix: 'Admin access sheet bridge',
    forbiddenMessage: 'Only authorised programme administrators can access Administration code dispatch.',
  });
  if (!auth.authorized) {
    return auth.response;
  }

  const { body, leader } = auth;
  const action = typeof body?.action === 'string' ? body.action.trim().toLowerCase() : 'send';

  if (action === 'list') {
    const administrators = await listAdministrationRecipientsWithDelivery();
    return NextResponse.json(
      {
        status: 'success',
        administrators,
      },
      { status: 200, headers: BRIDGE_NO_STORE_HEADERS }
    );
  }

  if (action === 'delivery_log') {
    const records = await getWelcomeDeliveryStore().listDeliveries({
      kind: 'admin_welcome',
      limit: 100,
    });
    return NextResponse.json(
      { status: 'success', records },
      { status: 200, headers: BRIDGE_NO_STORE_HEADERS }
    );
  }

  const baseUrlOverride = resolveCanonicalPortalOrigin(
    process.env.APP_BASE_URL || process.env.NEXT_PUBLIC_APP_URL || req.nextUrl.origin
  );

  if (action === 'preview') {
    const administrators = await listAdministrationRecipientsWithDelivery();
    const rawTargets = parseAdminTargets(body);
    const resolvedTargets = rawTargets.map((t) => {
      if (t.email) return t;
      const byId = administrators.find((a) => a.id === t.id);
      return { email: byId?.email || '', id: t.id };
    });

    const preview = await previewAdminWelcomeBatch({
      targets: resolvedTargets,
      baseUrlOverride,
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
          roleLabel: preview.roleLabel,
          subject: preview.subject,
          html: preview.html,
          text: preview.text,
          signInUrl: preview.signInUrl,
          appHomeUrl: preview.appHomeUrl,
          gateCodeConfigured: preview.gateCodeConfigured,
          recipients: preview.recipients,
        },
      },
      { status: 200, headers: BRIDGE_NO_STORE_HEADERS }
    );
  }

  if (action === 'add_admin') {
    const provRes = await provisionAndWelcomeAdministrator({
      actor: leader,
      fullName: String(body?.fullName || body?.name || ''),
      email: String(body?.email || ''),
      title: typeof body?.title === 'string' ? body.title : undefined,
      sendWelcomeEmail: body?.sendWelcomeEmail !== false,
      baseUrlOverride,
    });
    if (!provRes.ok) {
      return NextResponse.json(
        { status: 'error', code: provRes.code, error: provRes.error },
        { status: provRes.statusCode, headers: BRIDGE_NO_STORE_HEADERS }
      );
    }
    return NextResponse.json(
      {
        status: 'success',
        administrator: provRes.administrator,
        administrators: provRes.administrators,
        emailOutcome: provRes.emailOutcome,
      },
      { status: 201, headers: BRIDGE_NO_STORE_HEADERS }
    );
  }

  if (action !== 'send') {
    return NextResponse.json(
      { status: 'error', code: 'UNSUPPORTED_ACTION', error: 'Unsupported sheet bridge action.' },
      { status: 400, headers: BRIDGE_NO_STORE_HEADERS }
    );
  }

  const configuredAdminCode = getConfiguredAdminAccessCode();
  if (!configuredAdminCode) {
    return NextResponse.json(
      {
        status: 'error',
        code: 'ADMIN_GATE_NOT_CONFIGURED',
        error: 'Server Administration access code (ADMIN_PORTAL_ACCESS_CODE) is not configured or collides with a State PIN.',
      },
      { status: 503, headers: BRIDGE_NO_STORE_HEADERS }
    );
  }

  const isBatchMode = Array.isArray(body?.targets);
  if (isBatchMode && body?.confirmedPreview !== true) {
    return NextResponse.json(
      {
        status: 'error',
        code: 'PREVIEW_CONFIRMATION_REQUIRED',
        error: 'Preview confirmation is required before sending individualized Administration emails.',
      },
      { status: 400, headers: BRIDGE_NO_STORE_HEADERS }
    );
  }

  const administrators = await listAdministrationRecipientsWithDelivery();
  const rawTargets = parseAdminTargets(body);
  const resolvedTargets = rawTargets
    .map((t) => {
      const match = administrators.find(
        (c) => (t.email && c.email.toLowerCase() === t.email) || (t.id && c.id === t.id)
      );
      return match ? { id: match.id, email: match.email } : t;
    })
    .filter((t) => Boolean(t.email || t.id));

  if (resolvedTargets.length === 0) {
    return NextResponse.json(
      {
        status: 'error',
        code: 'RECIPIENT_NOT_ALLOWLISTED',
        error: 'Selected recipient is not an active allowlisted Programme Administrator.',
      },
      { status: 404, headers: BRIDGE_NO_STORE_HEADERS }
    );
  }

  const now = Date.now();
  const store = getOnboardingStore();
  const actorRl = await store.checkRateLimit(
    `admin-code-actor:${leader.email.trim().toLowerCase()}`,
    now,
    ACTOR_MAX_SENDS_15M,
    ACTOR_WINDOW_MS
  );
  if (!actorRl.allowed) {
    return NextResponse.json(
      {
        status: 'error',
        code: 'RATE_LIMITED',
        error: `Too many requests sent recently. Retry in ${actorRl.retryAfterSeconds || 60} seconds.`,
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

  if (!isBatchMode && resolvedTargets.length === 1) {
    const targetRl = await store.checkRateLimit(
      `admin-code-target:${resolvedTargets[0].email}`,
      now,
      TARGET_MAX_SENDS_60M,
      TARGET_WINDOW_MS
    );
    if (!targetRl.allowed) {
      return NextResponse.json(
        {
          status: 'error',
          code: 'RECIPIENT_RATE_LIMITED',
          error: `Too many Admin access code emails dispatched to this recipient recently. Retry in ${targetRl.retryAfterSeconds || 60} seconds.`,
          retryAfterSeconds: targetRl.retryAfterSeconds,
        },
        {
          status: 429,
          headers: {
            ...BRIDGE_NO_STORE_HEADERS,
            ...(targetRl.retryAfterSeconds ? { 'Retry-After': String(targetRl.retryAfterSeconds) } : {}),
          },
        }
      );
    }
  }

  const dispatchRes = await dispatchAdminWelcomeBatch({
    actor: leader,
    targets: resolvedTargets,
    baseUrlOverride,
    allowDuplicateResend: Boolean(body?.allowDuplicateResend),
    retryDeliveryId: typeof body?.retryDeliveryId === 'string' ? body.retryDeliveryId : undefined,
  });

  if (!dispatchRes.ok) {
    const status =
      dispatchRes.code === 'TARGET_NOT_ALLOWLISTED' ? 404 : dispatchRes.statusCode;
    return NextResponse.json(
      { status: 'error', code: dispatchRes.code, error: dispatchRes.error },
      { status, headers: BRIDGE_NO_STORE_HEADERS }
    );
  }

  // Legacy single-target bridge callers inspect top-level deliveredTo / 502 error
  if (!isBatchMode && dispatchRes.outcomes.length === 1) {
    const single = dispatchRes.outcomes[0];
    if (single.status === 'FAILED') {
      logSecurityEvent({
        actor: leader.id,
        actorRole: 'LEADERSHIP',
        eventType: 'ACCESS_DENIED',
        outcome: 'DENY',
        targetResource: single.recipientEmail,
        details: `Admin access code dispatch failed (${single.error || 'email provider failure'})`,
      });
      return NextResponse.json(
        {
          status: 'error',
          code: 'EMAIL_DELIVERY_FAILED',
          error: single.error || 'Failed to deliver Administration access code email.',
          deliveryId: single.deliveryId,
        },
        { status: 502, headers: BRIDGE_NO_STORE_HEADERS }
      );
    }
    if (single.status === 'SKIPPED_DUPLICATE') {
      return NextResponse.json(
        {
          status: 'error',
          code: 'DUPLICATE_WELCOME_EMAIL',
          error: single.error || 'Welcome email was already sent to this administrator recently.',
          deliveryId: single.deliveryId,
        },
        { status: 409, headers: BRIDGE_NO_STORE_HEADERS }
      );
    }

    const matched = administrators.find(
      (a) => a.email.toLowerCase() === single.recipientEmail.toLowerCase()
    );
    return NextResponse.json(
      {
        status: 'success',
        recipientId: matched?.id || '',
        recipientName: single.recipientName,
        deliveredTo: single.recipientEmail,
        emailDispatched: true,
        deliveryId: single.deliveryId,
        remainingDailyQuota: single.remainingDailyQuota ?? null,
        outcomes: dispatchRes.outcomes,
      },
      { status: 200, headers: BRIDGE_NO_STORE_HEADERS }
    );
  }

  return NextResponse.json(
    {
      status: 'success',
      sentCount: dispatchRes.sentCount,
      failedCount: dispatchRes.failedCount,
      skippedDuplicateCount: dispatchRes.skippedDuplicateCount,
      outcomes: dispatchRes.outcomes,
    },
    { status: 200, headers: BRIDGE_NO_STORE_HEADERS }
  );
}
