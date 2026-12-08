/**
 * Launch Welcome Email Service (Preview, Individualized Send, Duplicate Guard & Delivery Log)
 *
 * Centralizes server-side orchestration for:
 * - Administration Launch Welcome Email (list, preview, confirm-and-send, retry)
 * - State Team Launch Welcome Email (list scoped recipients, preview, confirm-and-send, retry)
 * - State Code Invitation Email preview helper
 *
 * Security & Quality Guarantees:
 * - Zero cross-state recipient leakage or approval bypass
 * - One individual email per recipient (no batch To/CC/BCC recipient exposure)
 * - Accidental duplicate delivery protection (24h window) with explicit retry/resend tracking
 * - Zero raw Gate Codes, Login OTPs, ALN invite codes, or bridge secrets persisted or returned in JSON logs
 */

import crypto from 'crypto';
import { resolveCanonicalStateEntry } from '@/lib/constants/stateCatalog';
import { getEmailProvider } from './emailProvider';
import { getOnboardingStore } from './onboardingStore';
import { getLeaderAuthStore } from './leaderAuthStore';
import { issueStateTeamAccessInvitationRecord } from './stateTeamInvitationService';
import { provisionApprovedCoordinatorCredentialsAndInvite } from './stateTeamAuthChallenge';
import {
  findLeaderByEmail,
  getActiveLeaderIdentities,
  type LeaderIdentity,
} from './leaderIdentityStore';
import {
  getConfiguredAdminAccessCode,
  resolveActiveLeaderContacts,
} from './staffAccessGateService';
import { logSecurityEvent } from './authorisation';
import {
  buildAdministrationWelcomeEmail,
  buildStateTeamWelcomeEmail,
} from './welcomeEmailTemplates';
import {
  getWelcomeDeliveryStore,
  type WelcomeDeliveryStatus,
  type WelcomeEmailDeliveryRecord,
} from './welcomeDeliveryStore';

export interface PreviewRecipientSummary {
  id: string;
  name: string;
  email: string;
  stateScope: string;
  sourceStatus?: 'APPROVED' | 'INVITED' | 'PENDING_APPROVAL' | 'ALLOWLISTED' | 'DIRECT_WELCOME';
  hasRecentDuplicate: boolean;
  recentlySentAt: number | null;
}

export interface StateWelcomeRecipientCandidate {
  id: string;
  name: string;
  email: string;
  assignedState: string;
  sourceStatus: 'APPROVED' | 'INVITED' | 'PENDING_APPROVAL' | 'DIRECT_WELCOME';
  eligibleForWelcome: boolean;
  lastDelivery?: WelcomeEmailDeliveryRecord | null;
}

export interface PerRecipientSendOutcome {
  recipientEmail: string;
  recipientName: string;
  stateScope: string;
  status: WelcomeDeliveryStatus;
  deliveryId: string;
  attemptNumber: number;
  messageId?: string;
  error?: string;
  duplicateOfSentAt?: number;
  remainingDailyQuota?: number | null;
}

export async function listAdministrationRecipientsWithDelivery(): Promise<
  Array<{
    id: string;
    name: string;
    email: string;
    lastDelivery: WelcomeEmailDeliveryRecord | null;
  }>
> {
  const [leaders, deliveries] = await Promise.all([
    resolveActiveLeaderContacts().catch(() => []),
    getWelcomeDeliveryStore().listDeliveries({ kind: 'admin_welcome', limit: 150 }).catch(() => []),
  ]);

  const effectiveLeaders =
    leaders.length > 0
      ? leaders
      : getActiveLeaderIdentities().map((l) => ({
          id: l.id,
          name: l.name,
          email: l.email,
        }));

  const latestByEmail = new Map<string, WelcomeEmailDeliveryRecord>();
  for (const d of deliveries) {
    const norm = d.recipientEmail.toLowerCase();
    if (!latestByEmail.has(norm)) {
      latestByEmail.set(norm, d);
    }
  }

  return effectiveLeaders.map((l) => ({
    id: l.id,
    name: l.name,
    email: l.email,
    lastDelivery: latestByEmail.get(l.email.toLowerCase()) || null,
  }));
}

export async function listStateWelcomeRecipients(
  rawState: string
): Promise<
  | {
      ok: true;
      stateName: string;
      stateIsoCode: string;
      stateGateCode: string;
      recipients: StateWelcomeRecipientCandidate[];
    }
  | {
      ok: false;
      statusCode: number;
      code: string;
      error: string;
    }
> {
  const entry = resolveCanonicalStateEntry(rawState);
  if (!entry) {
    return {
      ok: false,
      statusCode: 400,
      code: 'INVALID_STATE',
      error: 'Please select a canonical State or Union Territory.',
    };
  }

  const onboardingStore = getOnboardingStore();
  const deliveryStore = getWelcomeDeliveryStore();

  const [registrations, invitations, deliveries] = await Promise.all([
    onboardingStore.listStateTeamRegistrations(),
    onboardingStore.listStateTeamAccessInvitations(),
    deliveryStore.listDeliveries({ stateScope: entry.canonicalName, limit: 150 }),
  ]);

  const latestByEmail = new Map<string, WelcomeEmailDeliveryRecord>();
  for (const d of deliveries) {
    const key = d.recipientEmail.toLowerCase();
    if (!latestByEmail.has(key)) {
      latestByEmail.set(key, d);
    }
  }

  const byEmail = new Map<string, StateWelcomeRecipientCandidate>();
  const now = Date.now();

  for (const reg of registrations) {
    const regState = resolveCanonicalStateEntry(reg.assignedState || reg.requestedState)?.canonicalName || null;
    if (regState !== entry.canonicalName) continue;
    if (reg.status === 'REVOKED' || reg.status === 'REJECTED') continue;
    const email = reg.workEmail.trim().toLowerCase();
    const isApproved = reg.status === 'APPROVED';
    byEmail.set(email, {
      id: reg.id,
      name: `${reg.firstName || ''} ${reg.lastName || ''}`.trim() || email,
      email,
      assignedState: entry.canonicalName,
      sourceStatus: isApproved ? 'APPROVED' : 'PENDING_APPROVAL',
      eligibleForWelcome: isApproved,
      lastDelivery: latestByEmail.get(email) || null,
    });
  }

  for (const inv of invitations) {
    const invState = resolveCanonicalStateEntry(inv.assignedState)?.canonicalName || null;
    if (invState !== entry.canonicalName) continue;
    if (inv.status !== 'ACTIVE' || (inv.expiresAt && inv.expiresAt < now)) continue;
    const email = inv.invitedEmail.trim().toLowerCase();
    if (!byEmail.has(email)) {
      byEmail.set(email, {
        id: inv.id,
        name: email.split('@')[0] || 'Invited Coordinator',
        email,
        assignedState: entry.canonicalName,
        sourceStatus: 'INVITED',
        eligibleForWelcome: true,
        lastDelivery: latestByEmail.get(email) || null,
      });
    }
  }

  const recipients = Array.from(byEmail.values()).sort((a, b) => {
    if (a.eligibleForWelcome !== b.eligibleForWelcome) {
      return a.eligibleForWelcome ? -1 : 1;
    }
    return a.name.localeCompare(b.name);
  });

  return {
    ok: true,
    stateName: entry.canonicalName,
    stateIsoCode: entry.isoCode,
    stateGateCode: entry.stateGateCode,
    recipients,
  };
}

async function resolveAllowlistedAdminTargets(
  targets: Array<{ email: string; id?: string }>
): Promise<
  | { ok: true; leaders: LeaderIdentity[] }
  | { ok: false; statusCode: number; code: string; error: string }
> {
  const activeContacts = await resolveActiveLeaderContacts().catch(() => []);
  const resolved: LeaderIdentity[] = [];
  for (const t of targets) {
    const email = (t.email || '').trim().toLowerCase();
    if (!email) {
      return {
        ok: false,
        statusCode: 400,
        code: 'RECIPIENT_REQUIRED',
        error: 'Each selected recipient must include an email address.',
      };
    }
    const staticFound = findLeaderByEmail(email);
    const contactMatch = activeContacts.find((c) => c.email.toLowerCase() === email);
    const found: LeaderIdentity | null =
      staticFound && staticFound.isActive
        ? staticFound
        : contactMatch
          ? {
              id: contactMatch.id,
              email: contactMatch.email,
              name: contactMatch.name || email,
              title: 'Programme Administrator',
              role: 'LEADERSHIP',
              allowedStates: ['*'],
              allowedDistricts: ['*'],
              isActive: true,
              authVersion: 1,
            }
          : null;

    if (!found) {
      return {
        ok: false,
        statusCode: 403,
        code: 'TARGET_NOT_ALLOWLISTED',
        error: `Recipient (${email}) is not an active allowlisted Programme Administrator. Only allowlisted administrators can use the Administration Gate Code.`,
      };
    }
    if (t.id && found.id !== t.id.trim()) {
      return {
        ok: false,
        statusCode: 400,
        code: 'TARGET_MISMATCH',
        error: 'Selected administrator ID does not match the email address.',
      };
    }
    if (!resolved.some((x) => x.email.toLowerCase() === found.email.toLowerCase())) {
      resolved.push(found);
    }
  }

  if (resolved.length === 0) {
    return {
      ok: false,
      statusCode: 400,
      code: 'TARGET_REQUIRED',
      error: 'Please select or enter at least one authorised Programme Administrator.',
    };
  }

  return { ok: true, leaders: resolved };
}

async function resolveScopedStateRecipients(
  assignedState: string,
  targetEmails: string[],
  recipientNames?: Record<string, string>
): Promise<
  | {
      ok: true;
      stateName: string;
      stateIsoCode: string;
      stateGateCode: string;
      recipients: StateWelcomeRecipientCandidate[];
    }
  | {
      ok: false;
      statusCode: number;
      code: string;
      error: string;
    }
> {
  const catalogRes = await listStateWelcomeRecipients(assignedState);
  if (!catalogRes.ok) return catalogRes;

  const recipientMap = new Map(catalogRes.recipients.map((r) => [r.email.toLowerCase(), r]));
  const allRegs = await getOnboardingStore().listStateTeamRegistrations();
  const deliveries = await getWelcomeDeliveryStore().listDeliveries({
    stateScope: catalogRes.stateName,
    limit: 150,
  });
  const latestByEmail = new Map<string, WelcomeEmailDeliveryRecord>();
  for (const d of deliveries) {
    const key = d.recipientEmail.toLowerCase();
    if (!latestByEmail.has(key)) latestByEmail.set(key, d);
  }
  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  const resolved: StateWelcomeRecipientCandidate[] = [];

  for (const rawEmail of targetEmails) {
    const email = (rawEmail || '').trim().toLowerCase();
    if (!email) continue;
    if (!emailRegex.test(email)) {
      return {
        ok: false,
        statusCode: 400,
        code: 'INVALID_EMAIL',
        error: `Invalid coordinator email address: ${rawEmail}`,
      };
    }

    const regAcrossStates = allRegs.find((r) => r.workEmail.trim().toLowerCase() === email);
    if (regAcrossStates) {
      const regState =
        resolveCanonicalStateEntry(
          regAcrossStates.assignedState || regAcrossStates.requestedState
        )?.canonicalName || null;
      if (regState && regState !== catalogRes.stateName) {
        return {
          ok: false,
          statusCode: 403,
          code: 'CROSS_STATE_RECIPIENT_REJECTED',
          error: `Recipient (${email}) belongs to ${regState}, not ${catalogRes.stateName}. Cross-state dispatch blocked.`,
        };
      }
      if (regAcrossStates.status === 'REVOKED' || regAcrossStates.status === 'REJECTED') {
        return {
          ok: false,
          statusCode: 403,
          code: 'RECIPIENT_REVOKED_OR_REJECTED',
          error: `Recipient (${email}) access has been ${regAcrossStates.status.toLowerCase()} for ${catalogRes.stateName}.`,
        };
      }
    }

    const found = recipientMap.get(email);
    if (found) {
      if (!found.eligibleForWelcome) {
        return {
          ok: false,
          statusCode: 409,
          code: 'RECIPIENT_PENDING_APPROVAL',
          error: `Recipient (${email}) is awaiting Administration approval for ${catalogRes.stateName}. Approve their request or issue a single-use invitation code instead.`,
        };
      }
      if (!resolved.some((r) => r.email === found.email)) {
        resolved.push(found);
      }
      continue;
    }

    const providedName =
      recipientNames && typeof recipientNames[email] === 'string'
        ? recipientNames[email].trim()
        : '';
    if (!resolved.some((r) => r.email === email)) {
      resolved.push({
        id: `direct-${email}`,
        name: providedName || email.split('@')[0] || 'State Team Coordinator',
        email,
        assignedState: catalogRes.stateName,
        sourceStatus: 'DIRECT_WELCOME',
        eligibleForWelcome: true,
        lastDelivery: latestByEmail.get(email) || null,
      });
    }
  }

  if (resolved.length === 0) {
    return {
      ok: false,
      statusCode: 400,
      code: 'NO_ELIGIBLE_RECIPIENTS',
      error: `Select or enter at least one ${catalogRes.stateName} recipient email address.`,
    };
  }

  return {
    ok: true,
    stateName: catalogRes.stateName,
    stateIsoCode: catalogRes.stateIsoCode,
    stateGateCode: catalogRes.stateGateCode,
    recipients: resolved,
  };
}

export async function previewAdminWelcomeBatch({
  targets,
  baseUrlOverride,
}: {
  targets: Array<{ email: string; id?: string }>;
  baseUrlOverride?: string | null;
}): Promise<
  | {
      ok: true;
      gateCodeConfigured: boolean;
      roleLabel: string;
      subject: string;
      html: string;
      text: string;
      signInUrl: string;
      appHomeUrl: string;
      recipients: PreviewRecipientSummary[];
    }
  | {
      ok: false;
      statusCode: number;
      code: string;
      error: string;
    }
> {
  const adminAccessCode = getConfiguredAdminAccessCode();
  if (!adminAccessCode) {
    return {
      ok: false,
      statusCode: 503,
      code: 'ADMIN_GATE_NOT_CONFIGURED',
      error: 'ADMIN_PORTAL_ACCESS_CODE is not configured on the server.',
    };
  }

  const targetRes = await resolveAllowlistedAdminTargets(targets);
  if (!targetRes.ok) return targetRes;

  const deliveryStore = getWelcomeDeliveryStore();
  const recipients: PreviewRecipientSummary[] = [];
  for (const leader of targetRes.leaders) {
    const recent = await deliveryStore.findRecentSuccessfulDelivery({
      kind: 'admin_welcome',
      recipientEmail: leader.email,
      stateScope: 'ALL',
    });
    recipients.push({
      id: leader.id,
      name: leader.name,
      email: leader.email,
      stateScope: 'ALL',
      sourceStatus: 'ALLOWLISTED',
      hasRecentDuplicate: Boolean(recent),
      recentlySentAt: recent?.sentAt ?? null,
    });
  }

  const sample = targetRes.leaders[0];
  const built = buildAdministrationWelcomeEmail({
    recipientName: sample.name,
    recipientEmail: sample.email,
    accessCode: adminAccessCode,
    baseUrlOverride,
    previewMasked: true,
  });

  return {
    ok: true,
    gateCodeConfigured: true,
    roleLabel: built.roleLabel,
    subject: built.subject,
    html: built.html,
    text: built.text,
    signInUrl: built.signInUrl,
    appHomeUrl: built.appHomeUrl,
    recipients,
  };
}

export async function previewStateWelcomeBatch({
  assignedState,
  targetEmails,
  recipientNames,
  baseUrlOverride,
}: {
  assignedState: string;
  targetEmails: string[];
  recipientNames?: Record<string, string>;
  baseUrlOverride?: string | null;
}): Promise<
  | {
      ok: true;
      stateName: string;
      stateIsoCode: string;
      stateGateCode: string;
      roleLabel: string;
      subject: string;
      html: string;
      text: string;
      signInUrl: string;
      appHomeUrl: string;
      recipients: PreviewRecipientSummary[];
    }
  | {
      ok: false;
      statusCode: number;
      code: string;
      error: string;
    }
> {
  const scoped = await resolveScopedStateRecipients(assignedState, targetEmails, recipientNames);
  if (!scoped.ok) return scoped;

  const deliveryStore = getWelcomeDeliveryStore();
  const recipients: PreviewRecipientSummary[] = [];
  for (const rec of scoped.recipients) {
    const recent = await deliveryStore.findRecentSuccessfulDelivery({
      kind: 'state_welcome',
      recipientEmail: rec.email,
      stateScope: scoped.stateName,
    });
    recipients.push({
      id: rec.id,
      name: rec.name,
      email: rec.email,
      stateScope: scoped.stateName,
      sourceStatus: rec.sourceStatus,
      hasRecentDuplicate: Boolean(recent),
      recentlySentAt: recent?.sentAt ?? null,
    });
  }

  const sample = scoped.recipients[0];
  const built = buildStateTeamWelcomeEmail({
    recipientName: sample.name,
    recipientEmail: sample.email,
    assignedState: scoped.stateName,
    baseUrlOverride,
    mode: 'welcome',
  });

  return {
    ok: true,
    stateName: built.stateName,
    stateIsoCode: built.stateIsoCode,
    stateGateCode: built.stateGateCode,
    roleLabel: built.roleLabel,
    subject: built.subject,
    html: built.html,
    text: built.text,
    signInUrl: built.signInUrl,
    appHomeUrl: built.appHomeUrl,
    recipients,
  };
}

export function previewStateInvitationEmail({
  assignedState,
  recipientName,
  recipientEmail,
  organization,
  baseUrlOverride,
}: {
  assignedState: string;
  recipientName: string;
  recipientEmail: string;
  organization?: string;
  baseUrlOverride?: string | null;
}) {
  return buildStateTeamWelcomeEmail({
    recipientName: recipientName || recipientEmail,
    recipientEmail,
    assignedState,
    ...(organization ? { organization } : {}),
    baseUrlOverride,
    mode: 'invitation',
    expiresAtIso: '72 hours after confirmed dispatch',
    previewMasked: true,
  });
}

async function resolveRetryAttemptNumber(retryDeliveryId?: string): Promise<number> {
  if (!retryDeliveryId || !retryDeliveryId.trim()) return 1;
  const prev = await getWelcomeDeliveryStore().getDeliveryById(retryDeliveryId.trim());
  return prev ? (prev.attemptNumber || 1) + 1 : 2;
}

export async function dispatchAdminWelcomeBatch({
  actor,
  targets,
  baseUrlOverride,
  allowDuplicateResend = false,
  retryDeliveryId,
}: {
  actor: LeaderIdentity;
  targets: Array<{ email: string; id?: string }>;
  baseUrlOverride?: string | null;
  allowDuplicateResend?: boolean;
  retryDeliveryId?: string;
}): Promise<
  | {
      ok: true;
      outcomes: PerRecipientSendOutcome[];
      sentCount: number;
      failedCount: number;
      skippedDuplicateCount: number;
    }
  | {
      ok: false;
      statusCode: number;
      code: string;
      error: string;
    }
> {
  const adminAccessCode = getConfiguredAdminAccessCode();
  if (!adminAccessCode) {
    return {
      ok: false,
      statusCode: 503,
      code: 'ADMIN_GATE_NOT_CONFIGURED',
      error: 'ADMIN_PORTAL_ACCESS_CODE is not configured on the server.',
    };
  }

  const targetRes = await resolveAllowlistedAdminTargets(targets);
  if (!targetRes.ok) return targetRes;

  const deliveryStore = getWelcomeDeliveryStore();
  const provider = getEmailProvider();
  const attemptNumber = await resolveRetryAttemptNumber(retryDeliveryId);

  const outcomes: PerRecipientSendOutcome[] = [];
  let sentCount = 0;
  let failedCount = 0;
  let skippedDuplicateCount = 0;

  for (const recipient of targetRes.leaders) {
    const built = buildAdministrationWelcomeEmail({
      recipientName: recipient.name,
      recipientEmail: recipient.email,
      accessCode: adminAccessCode,
      baseUrlOverride,
      previewMasked: false,
    });

    if (!allowDuplicateResend && !retryDeliveryId) {
      const recent = await deliveryStore.findRecentSuccessfulDelivery({
        kind: 'admin_welcome',
        recipientEmail: recipient.email,
        stateScope: 'ALL',
      });
      if (recent) {
        const skipped = await deliveryStore.recordDelivery({
          kind: 'admin_welcome',
          recipientEmail: recipient.email,
          recipientName: recipient.name,
          stateScope: 'ALL',
          actorEmail: actor.email,
          status: 'SKIPPED_DUPLICATE',
          subject: built.subject,
          errorMessage: 'Already sent within the last 24 hours (use controlled resend to override).',
          attemptNumber: 1,
        });
        skippedDuplicateCount++;
        outcomes.push({
          recipientEmail: recipient.email,
          recipientName: recipient.name,
          stateScope: 'ALL',
          status: 'SKIPPED_DUPLICATE',
          deliveryId: skipped.id,
          attemptNumber: skipped.attemptNumber,
          error: skipped.errorMessage,
          duplicateOfSentAt: recent.sentAt,
        });
        continue;
      }
    }

    const res = await provider.sendEmail({
      to: recipient.email,
      subject: built.subject,
      html: built.html,
      text: built.text,
      otp: `adm-gate-${recipient.id}`,
      action: 'send_transactional_email',
      idempotencyKey: retryDeliveryId
        ? `admin-welcome-retry-${retryDeliveryId}`
        : `admin-welcome-${recipient.id}-${recipient.email.toLowerCase()}`,
    });

    const record = await deliveryStore.recordDelivery({
      kind: 'admin_welcome',
      recipientEmail: recipient.email,
      recipientName: recipient.name,
      stateScope: 'ALL',
      actorEmail: actor.email,
      status: res.success ? 'SENT' : 'FAILED',
      subject: built.subject,
      messageId: res.messageId,
      errorMessage: res.success ? undefined : res.error || 'Email gateway delivery failed.',
      attemptNumber,
      retryOfId: retryDeliveryId || null,
    });

    if (res.success) {
      sentCount++;
      logSecurityEvent({
        actor: actor.id,
        actorRole: 'LEADERSHIP',
        eventType: 'AUTH_SUCCESS',
        outcome: 'ALLOW',
        targetResource: recipient.id,
        scope: 'admin_access_code_dispatched',
        details: 'Confidential Administration access code dispatched to allowlisted administrator via Sheet bridge',
      });
    } else {
      failedCount++;
    }

    outcomes.push({
      recipientEmail: recipient.email,
      recipientName: recipient.name,
      stateScope: 'ALL',
      status: record.status,
      deliveryId: record.id,
      attemptNumber: record.attemptNumber,
      messageId: res.messageId,
      error: record.errorMessage,
      remainingDailyQuota: res.remainingDailyQuota ?? null,
    });
  }

  return {
    ok: true,
    outcomes,
    sentCount,
    failedCount,
    skippedDuplicateCount,
  };
}

export async function dispatchStateWelcomeBatch({
  actor,
  assignedState,
  targetEmails,
  recipientNames,
  baseUrlOverride,
  allowDuplicateResend = false,
  retryDeliveryId,
}: {
  actor: LeaderIdentity;
  assignedState: string;
  targetEmails: string[];
  recipientNames?: Record<string, string>;
  baseUrlOverride?: string | null;
  allowDuplicateResend?: boolean;
  retryDeliveryId?: string;
}): Promise<
  | {
      ok: true;
      stateName: string;
      stateIsoCode: string;
      outcomes: PerRecipientSendOutcome[];
      sentCount: number;
      failedCount: number;
      skippedDuplicateCount: number;
    }
  | {
      ok: false;
      statusCode: number;
      code: string;
      error: string;
    }
> {
  const scoped = await resolveScopedStateRecipients(assignedState, targetEmails, recipientNames);
  if (!scoped.ok) return scoped;

  const deliveryStore = getWelcomeDeliveryStore();
  const provider = getEmailProvider();
  const attemptNumber = await resolveRetryAttemptNumber(retryDeliveryId);

  const outcomes: PerRecipientSendOutcome[] = [];
  let sentCount = 0;
  let failedCount = 0;
  let skippedDuplicateCount = 0;

  for (const recipient of scoped.recipients) {
    const built = buildStateTeamWelcomeEmail({
      recipientName: recipient.name,
      recipientEmail: recipient.email,
      assignedState: scoped.stateName,
      baseUrlOverride,
      mode: 'welcome',
    });

    if (!allowDuplicateResend && !retryDeliveryId) {
      const recent = await deliveryStore.findRecentSuccessfulDelivery({
        kind: 'state_welcome',
        recipientEmail: recipient.email,
        stateScope: scoped.stateName,
      });
      if (recent) {
        const skipped = await deliveryStore.recordDelivery({
          kind: 'state_welcome',
          recipientEmail: recipient.email,
          recipientName: recipient.name,
          stateScope: scoped.stateName,
          actorEmail: actor.email,
          status: 'SKIPPED_DUPLICATE',
          subject: built.subject,
          errorMessage: 'Already sent within the last 24 hours (use controlled resend to override).',
          attemptNumber: 1,
        });
        skippedDuplicateCount++;
        outcomes.push({
          recipientEmail: recipient.email,
          recipientName: recipient.name,
          stateScope: scoped.stateName,
          status: 'SKIPPED_DUPLICATE',
          deliveryId: skipped.id,
          attemptNumber: skipped.attemptNumber,
          error: skipped.errorMessage,
          duplicateOfSentAt: recent.sentAt,
        });
        continue;
      }
    }

    const res = await provider.sendEmail({
      to: recipient.email,
      subject: built.subject,
      html: built.html,
      text: built.text,
      otp: `st-welcome-${scoped.stateIsoCode}`,
      action: 'send_transactional_email',
      idempotencyKey: retryDeliveryId
        ? `state-welcome-retry-${retryDeliveryId}`
        : `state-welcome-${scoped.stateIsoCode}-${recipient.email.toLowerCase()}`,
    });

    const record = await deliveryStore.recordDelivery({
      kind: 'state_welcome',
      recipientEmail: recipient.email,
      recipientName: recipient.name,
      stateScope: scoped.stateName,
      actorEmail: actor.email,
      status: res.success ? 'SENT' : 'FAILED',
      subject: built.subject,
      messageId: res.messageId,
      errorMessage: res.success ? undefined : res.error || 'Email gateway delivery failed.',
      attemptNumber,
      retryOfId: retryDeliveryId || null,
    });

    if (res.success) {
      sentCount++;
    } else {
      failedCount++;
    }

    outcomes.push({
      recipientEmail: recipient.email,
      recipientName: recipient.name,
      stateScope: scoped.stateName,
      status: record.status,
      deliveryId: record.id,
      attemptNumber: record.attemptNumber,
      messageId: res.messageId,
      error: record.errorMessage,
      remainingDailyQuota: res.remainingDailyQuota ?? null,
    });
  }

  return {
    ok: true,
    stateName: scoped.stateName,
    stateIsoCode: scoped.stateIsoCode,
    outcomes,
    sentCount,
    failedCount,
    skippedDuplicateCount,
  };
}

const SHEET_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export async function provisionAndWelcomeAdministrator({
  actor,
  fullName,
  email,
  title,
  sendWelcomeEmail = true,
  baseUrlOverride,
}: {
  actor: LeaderIdentity;
  fullName: string;
  email: string;
  title?: string;
  sendWelcomeEmail?: boolean;
  baseUrlOverride?: string | null;
}): Promise<
  | {
      ok: true;
      administrator: { id: string; name: string; email: string };
      emailOutcome: PerRecipientSendOutcome | null;
      administrators: Array<{
        id: string;
        name: string;
        email: string;
        lastDelivery: WelcomeEmailDeliveryRecord | null;
      }>;
    }
  | {
      ok: false;
      statusCode: number;
      code: string;
      error: string;
    }
> {
  const cleanName = String(fullName || '').replace(/[\r\n\t]+/g, ' ').trim();
  const cleanEmail = String(email || '').trim().toLowerCase();
  const cleanTitle = String(title || 'Programme Administrator').replace(/[\r\n\t]+/g, ' ').trim() || 'Programme Administrator';

  if (cleanName.length < 2 || cleanName.length > 120) {
    return {
      ok: false,
      statusCode: 400,
      code: 'INVALID_ADMIN_NAME',
      error: 'Administrator full name must be between 2 and 120 characters.',
    };
  }
  if (!SHEET_EMAIL_RE.test(cleanEmail)) {
    return {
      ok: false,
      statusCode: 400,
      code: 'INVALID_ADMIN_EMAIL',
      error: 'Please enter a valid Administrator email address.',
    };
  }

  const authStore = getLeaderAuthStore();
  const existingStatic = findLeaderByEmail(cleanEmail);
  const existingStore = await authStore.getLeaderIdentityByEmail(cleanEmail).catch(() => null);
  const existing = existingStatic || existingStore;
  if (existing && existing.isActive) {
    return {
      ok: false,
      statusCode: 409,
      code: 'ADMIN_ALREADY_EXISTS',
      error: `Administrator (${cleanEmail}) is already active in the allowlist directory.`,
    };
  }

  if (typeof authStore.upsertLeaderIdentity !== 'function') {
    return {
      ok: false,
      statusCode: 503,
      code: 'ADMIN_PROVISIONING_UNAVAILABLE',
      error: 'Distributed administrator provisioning store is unavailable on this environment.',
    };
  }

  const slug = cleanEmail.replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 42) || 'admin';
  const suffix = crypto.createHash('sha256').update(cleanEmail).digest('hex').slice(0, 6);
  const newIdentity: LeaderIdentity = {
    id: existing?.id || `lead-${slug}-${suffix}`,
    email: cleanEmail,
    name: cleanName,
    title: cleanTitle.slice(0, 120),
    role: 'LEADERSHIP',
    allowedStates: ['*'],
    allowedDistricts: ['*'],
    isActive: true,
    authVersion: existing ? Math.max(1, existing.authVersion || 1) : 1,
  };

  await authStore.upsertLeaderIdentity(newIdentity);

  logSecurityEvent({
    actor: actor.id,
    actorRole: 'LEADERSHIP',
    eventType: 'AUTH_SUCCESS',
    outcome: 'ALLOW',
    targetResource: newIdentity.id,
    scope: 'admin_provisioned_from_sheet',
    details: `Provisioned Programme Administrator ${newIdentity.name} (${cleanEmail}) via Sheet bridge`,
  });

  let emailOutcome: PerRecipientSendOutcome | null = null;
  if (sendWelcomeEmail) {
    const dispatchRes = await dispatchAdminWelcomeBatch({
      actor,
      targets: [{ email: newIdentity.email, id: newIdentity.id }],
      baseUrlOverride,
      allowDuplicateResend: true,
    });
    if (dispatchRes.ok && dispatchRes.outcomes.length > 0) {
      emailOutcome = dispatchRes.outcomes[0];
    }
  }

  const administrators = await listAdministrationRecipientsWithDelivery();
  return {
    ok: true,
    administrator: { id: newIdentity.id, name: newIdentity.name, email: newIdentity.email },
    emailOutcome,
    administrators,
  };
}

export async function provisionStateTeamMemberFromSheet({
  actor,
  firstName,
  lastName = '',
  workEmail,
  assignedState,
  organization,
  dispatchMode = 'approve_and_welcome',
  baseUrlOverride,
}: {
  actor: LeaderIdentity;
  firstName: string;
  lastName?: string;
  workEmail: string;
  assignedState: string;
  organization: string;
  dispatchMode?: 'approve_and_welcome' | 'issue_invitation';
  baseUrlOverride?: string | null;
}): Promise<
  | {
      ok: true;
      mode: 'approve_and_welcome' | 'issue_invitation';
      stateName: string;
      stateIsoCode: string;
      stateGateCode: string;
      memberName: string;
      workEmail: string;
      organization: string;
      status: string;
      emailDispatched: boolean;
      emailError?: string;
      invitationId?: string;
    }
  | {
      ok: false;
      statusCode: number;
      code: string;
      error: string;
      retryAfterSeconds?: number;
    }
> {
  const cleanFirst = String(firstName || '').replace(/[\r\n\t]+/g, ' ').trim();
  const cleanLast = String(lastName || '').replace(/[\r\n\t]+/g, ' ').trim();
  const cleanEmail = String(workEmail || '').trim().toLowerCase();
  const cleanOrg = String(organization || '').replace(/[\r\n\t]+/g, ' ').trim();
  const entry = resolveCanonicalStateEntry(assignedState);

  if (cleanFirst.length < 2 || cleanFirst.length > 80) {
    return {
      ok: false,
      statusCode: 400,
      code: 'INVALID_FIRST_NAME',
      error: 'First name must be between 2 and 80 characters (matching app signup).',
    };
  }
  if (!SHEET_EMAIL_RE.test(cleanEmail)) {
    return {
      ok: false,
      statusCode: 400,
      code: 'INVALID_EMAIL',
      error: 'Please enter a valid coordinator email address.',
    };
  }
  if (!entry) {
    return {
      ok: false,
      statusCode: 400,
      code: 'INVALID_STATE',
      error: 'Please select a canonical State or Union Territory.',
    };
  }
  if (cleanOrg.length < 2 || cleanOrg.length > 120) {
    return {
      ok: false,
      statusCode: 400,
      code: 'INVALID_ORGANIZATION',
      error: 'Organization / Partner / SR must be between 2 and 120 characters.',
    };
  }

  const fullName = `${cleanFirst} ${cleanLast}`.trim();

  if (dispatchMode === 'issue_invitation') {
    const inviteRes = await issueStateTeamAccessInvitationRecord({
      source: 'sheet_bridge',
      recipientName: fullName,
      invitedEmail: cleanEmail,
      assignedState: entry.canonicalName,
      organization: cleanOrg,
      issuedBy: actor.email,
      actorRateKey: actor.email,
      note: `Organization: ${cleanOrg} | Issued via Google Sheet Staff Access menu by ${actor.email}`,
      expiresInDays: 7,
      portalUrl: `${baseUrlOverride || 'https://childcare.allianceindia.org'}/app`,
      notifyAdministrators: true,
    });
    if (!inviteRes.success) {
      return {
        ok: false,
        statusCode: inviteRes.statusCode,
        code: inviteRes.code,
        error: inviteRes.error,
        retryAfterSeconds: inviteRes.retryAfterSeconds,
      };
    }

    await getWelcomeDeliveryStore().recordDelivery({
      kind: 'state_invitation',
      recipientEmail: cleanEmail,
      recipientName: fullName,
      stateScope: entry.canonicalName,
      actorEmail: actor.email,
      status: 'SENT',
      subject: `Invitation to join ${entry.canonicalName} State Team`,
    });

    return {
      ok: true,
      mode: 'issue_invitation',
      stateName: entry.canonicalName,
      stateIsoCode: entry.isoCode,
      stateGateCode: entry.stateGateCode,
      memberName: fullName,
      workEmail: cleanEmail,
      organization: cleanOrg,
      status: 'INVITED',
      emailDispatched: inviteRes.emailDispatched,
      emailError: inviteRes.emailError,
      invitationId: inviteRes.invitation.id,
    };
  }

  const onboardingStore = getOnboardingStore();
  const existing = await onboardingStore.getStateTeamRegistrationByEmail(cleanEmail);
  if (existing) {
    const existingState =
      resolveCanonicalStateEntry(existing.assignedState || existing.requestedState)?.canonicalName || existing.requestedState;
    if (existing.status === 'APPROVED' && existingState === entry.canonicalName) {
      return {
        ok: false,
        statusCode: 409,
        code: 'DUPLICATE_OR_EXISTING_ACCOUNT',
        error: `Coordinator (${cleanEmail}) is already an approved State Team member for ${entry.canonicalName}. Use Welcome Email to resend their Gate Code.`,
      };
    }
    if (existing.status === 'APPROVED' && existingState !== entry.canonicalName) {
      return {
        ok: false,
        statusCode: 403,
        code: 'CROSS_STATE_RECIPIENT_REJECTED',
        error: `Coordinator (${cleanEmail}) is already assigned to ${existingState}, not ${entry.canonicalName}.`,
      };
    }
    if (existing.status === 'REVOKED' || existing.status === 'REJECTED') {
      return {
        ok: false,
        statusCode: 403,
        code: 'RECIPIENT_REVOKED_OR_REJECTED',
        error: `Coordinator (${cleanEmail}) access was previously ${existing.status.toLowerCase()}.`,
      };
    }
  }

  const created =
    existing ||
    (await onboardingStore.createStateTeamRegistration({
      firstName: cleanFirst,
      lastName: cleanLast,
      workEmail: cleanEmail,
      requestedState: entry.canonicalName,
      assignedState: entry.canonicalName,
      organization: cleanOrg,
      notes: `Added & approved via Google Sheet by ${actor.email} (${cleanOrg})`,
    }));

  await onboardingStore.verifyStateTeamEmail(cleanEmail);
  await onboardingStore.approveStateTeamRegistration(created.id, actor.email, entry.canonicalName);

  const provisioned = await provisionApprovedCoordinatorCredentialsAndInvite({
    store: onboardingStore,
    registrationId: created.id,
    assignedState: entry.canonicalName,
  }).catch(() => null);

  const built = buildStateTeamWelcomeEmail({
    recipientName: fullName,
    recipientEmail: cleanEmail,
    assignedState: entry.canonicalName,
    baseUrlOverride,
    mode: 'approval',
    personalPassword: provisioned?.personalPassword,
    fieldInvitationCode: provisioned?.fieldInvitationCode,
    fieldInviteMaxRedemptions: provisioned?.maxRedemptions,
  });

  const provider = getEmailProvider();
  const mailRes = await provider.sendEmail({
    to: cleanEmail,
    subject: built.subject,
    html: built.html,
    text: built.text,
    otp: `st-approve-${created.id}`,
    action: 'send_transactional_email',
    idempotencyKey: `state-approve-${created.id}-${cleanEmail}`,
  });

  await getWelcomeDeliveryStore().recordDelivery({
    kind: 'state_welcome',
    recipientEmail: cleanEmail,
    recipientName: fullName,
    stateScope: entry.canonicalName,
    actorEmail: actor.email,
    status: mailRes.success ? 'SENT' : 'FAILED',
    subject: built.subject,
    messageId: mailRes.messageId,
    errorMessage: mailRes.success ? undefined : mailRes.error || 'Email gateway delivery failed.',
  });

  logSecurityEvent({
    actor: actor.id,
    actorRole: 'LEADERSHIP',
    eventType: 'AUTH_SUCCESS',
    outcome: 'ALLOW',
    targetResource: created.id,
    scope: `state=${entry.canonicalName},source=sheet_add_member`,
    details: `Provisioned & approved State Team member ${fullName} (${cleanOrg}) for ${entry.canonicalName}`,
  });

  return {
    ok: true,
    mode: 'approve_and_welcome',
    stateName: entry.canonicalName,
    stateIsoCode: entry.isoCode,
    stateGateCode: entry.stateGateCode,
    memberName: fullName,
    workEmail: cleanEmail,
    organization: cleanOrg,
    status: 'APPROVED',
    emailDispatched: mailRes.success,
    emailError: mailRes.error,
  };
}
