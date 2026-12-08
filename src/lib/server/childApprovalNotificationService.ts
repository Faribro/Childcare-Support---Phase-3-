/**
 * Child Approval Banking Follow-Up Notification Service
 *
 * Business Rule:
 * Whenever an authorized Programme Administrator (`ADMIN` / `LEADERSHIP`) transitions
 * a child submission to `Approved`:
 * 1. Email all active APPROVED State Team coordinator(s) assigned to the child's state.
 * 2. Email the original Field Worker (`FIELD_USER`) who collected the child submission.
 *
 * Security & Privacy Invariants:
 * - Never embeds confidential bank details (account number, IFSC, linked mobile, passbook URL/image)
 *   or sensitive child clinical/health PII inside email subjects, bodies, or logs.
 * - Uses individual per-recipient transactional dispatch via `getEmailProvider()` (`@42` Apps Script gateway).
 * - Tolerant to missing collector emails or partial gateway failures: never aborts approval persistence.
 */

import { resolveCanonicalStateEntry } from '@/lib/constants/stateCatalog';
import { extractBankFields } from '@/lib/shared/submissionStages';
import { getEmailProvider } from './emailProvider';
import { getOnboardingStore } from './onboardingStore';
import { logSecurityEvent } from './authorisation';
import { buildChildApprovalBankingFollowupEmail } from './welcomeEmailTemplates';

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const PLACEHOLDER_EMAILS = new Set([
  'fieldworker@allianceindia.org',
  'noreply@example.com',
  'unknown@example.com',
  'anonymous@example.com',
]);

export interface ApprovalNotificationDeliveryOutcome {
  recipientRole: 'STATE_TEAM' | 'FIELD_USER';
  recipientEmail: string;
  recipientName: string;
  status: 'SENT' | 'FAILED' | 'SKIPPED_DUPLICATE';
  messageId?: string;
  error?: string;
}

export interface ApprovalNotificationDispatchResult {
  triggered: boolean;
  childReference: string;
  stateName: string;
  attemptedCount: number;
  sentCount: number;
  failedCount: number;
  skippedReasons: string[];
  outcomes: ApprovalNotificationDeliveryOutcome[];
}

function normalizeCandidateEmail(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed || !EMAIL_REGEX.test(trimmed)) return null;
  if (PLACEHOLDER_EMAILS.has(trimmed)) return null;
  return trimmed;
}

function firstNonEmptyString(source: Record<string, any>, keys: string[]): string {
  for (const key of keys) {
    const val = source[key];
    if (typeof val === 'string' && val.trim().length > 0) {
      return val.trim();
    }
  }
  return '';
}

function buildMergedRecordFields(record: Record<string, any>): Record<string, any> {
  const nestedData = record?.data && typeof record.data === 'object' ? record.data : {};
  const nestedFormData = record?.formData && typeof record.formData === 'object' ? record.formData : {};
  return {
    ...nestedFormData,
    ...nestedData,
    ...record,
  };
}

function statesMatchScope(candidateState: string | undefined, targetCanonicalState: string): boolean {
  if (!candidateState || !targetCanonicalState) return false;
  const candEntry = resolveCanonicalStateEntry(candidateState);
  const targetEntry = resolveCanonicalStateEntry(targetCanonicalState);
  if (candEntry && targetEntry) {
    return candEntry.canonicalName.toLowerCase() === targetEntry.canonicalName.toLowerCase();
  }
  return candidateState.trim().toLowerCase() === targetCanonicalState.trim().toLowerCase();
}

export async function dispatchChildApprovalBankNotifications({
  submissionId,
  updatedRecord,
  actorId,
  actorName,
  baseUrlOverride,
}: {
  submissionId: string;
  updatedRecord: Record<string, any>;
  actorId: string;
  actorName?: string;
  baseUrlOverride?: string | null;
}): Promise<ApprovalNotificationDispatchResult> {
  const merged = buildMergedRecordFields(updatedRecord || {});
  const childReference =
    firstNonEmptyString(merged, ['uniqueId', 'childUniqueId', 'referenceId', 'id']) || submissionId;

  const rawState = firstNonEmptyString(merged, [
    'state',
    'stateName',
    'childState',
    'assignedState',
    '7\nState',
    '7. State',
  ]);
  const stateEntry = resolveCanonicalStateEntry(rawState);
  const stateName = stateEntry ? stateEntry.canonicalName : rawState || 'Assigned State';

  const districtName = firstNonEmptyString(merged, [
    'district',
    'districtName',
    'childDistrict',
    'assignedDistrict',
    '8\nDistrict',
    '8. District',
  ]);

  const onboardingStore = getOnboardingStore();
  const provider = getEmailProvider();
  const skippedReasons: string[] = [];

  // Check whether minimal bank details already exist (informational status label only — NO values are included in email)
  const bankInfo = extractBankFields(merged);
  const bankDetailsAlreadyPresent = Boolean(
    bankInfo.accountHolderName && bankInfo.accountNumber && bankInfo.ifscCode
  );

  // 1. Resolve original Field Worker (author profile first, then non-placeholder record emails)
  const authorId = firstNonEmptyString(merged, [
    'authorId',
    'submittedByWorkerId',
    'authorIdentifier',
    'workerId',
    'userId',
  ]);

  let collectorProfile =
    authorId && !['anonymous', 'unknown', 'system'].includes(authorId.toLowerCase())
      ? (await onboardingStore.getFieldUserProfileById(authorId).catch(() => null)) ||
        (await onboardingStore.getFieldUserProfileByGoogleSub(authorId).catch(() => null))
      : null;

  let collectorEmail: string | null = null;
  if (collectorProfile) {
    if (collectorProfile.status && collectorProfile.status !== 'ACTIVE') {
      skippedReasons.push(`field_worker_inactive:${collectorProfile.status}`);
    } else {
      collectorEmail = normalizeCandidateEmail(collectorProfile.googleEmail);
    }
  }

  if (!collectorEmail) {
    const emailCandidates = [
      merged.authorEmail,
      merged.organizationEmail,
      merged.submittedByEmail,
      merged.workerEmail,
      merged.collectorEmail,
      merged.formSubmittedByEmail,
      merged.email,
      merged.formSubmittedBy,
      authorId,
    ];
    for (const candidate of emailCandidates) {
      const normalized = normalizeCandidateEmail(candidate);
      if (normalized) {
        collectorEmail = normalized;
        if (!collectorProfile) {
          collectorProfile = await onboardingStore.getFieldUserProfileByEmail(normalized).catch(() => null);
        }
        break;
      }
    }
  }

  const collectedByLabel = collectorProfile
    ? `${collectorProfile.firstName || ''} ${collectorProfile.lastName || ''}`.trim() ||
      collectorEmail ||
      'Assigned Field Worker'
    : firstNonEmptyString(merged, [
        'formSubmittedBy',
        'authorName',
        'workerName',
        'submittedByName',
      ]) ||
      collectorEmail ||
      'Assigned Field Worker';

  if (!collectorEmail) {
    skippedReasons.push('no_valid_field_worker_email');
  }

  // 2. Resolve active APPROVED State Team coordinators for the child's state
  const stateRegs = await onboardingStore.listStateTeamRegistrations().catch(() => []);
  const coordinatorTargets: Array<{ email: string; name: string }> = [];
  const seenCoordinatorEmails = new Set<string>();

  for (const reg of stateRegs) {
    if (reg.status !== 'APPROVED') continue;
    const regState = reg.assignedState || reg.requestedState;
    if (!statesMatchScope(regState, stateName)) continue;
    const email = normalizeCandidateEmail(reg.workEmail);
    if (!email || seenCoordinatorEmails.has(email)) continue;
    seenCoordinatorEmails.add(email);
    const fullName = `${reg.firstName || ''} ${reg.lastName || ''}`.trim() || `${stateName} State Team`;
    coordinatorTargets.push({ email, name: fullName });
  }

  if (coordinatorTargets.length === 0) {
    skippedReasons.push(`no_approved_state_team_for_${stateName}`);
  }

  // 3. Build deduplicated individual recipient plan (State Team coordinators + Originating Field Worker)
  const sendQueue: Array<{
    recipientRole: 'STATE_TEAM' | 'FIELD_USER';
    email: string;
    name: string;
  }> = [];
  const queuedEmails = new Set<string>();

  for (const coord of coordinatorTargets) {
    queuedEmails.add(coord.email);
    sendQueue.push({
      recipientRole: 'STATE_TEAM',
      email: coord.email,
      name: coord.name,
    });
  }

  if (collectorEmail) {
    if (queuedEmails.has(collectorEmail)) {
      skippedReasons.push('collector_deduplicated_with_state_coordinator');
    } else {
      queuedEmails.add(collectorEmail);
      sendQueue.push({
        recipientRole: 'FIELD_USER',
        email: collectorEmail,
        name: collectedByLabel,
      });
    }
  }

  // 4. Dispatch individually without letting one failure block others
  const settled = await Promise.allSettled(
    sendQueue.map(async (target): Promise<ApprovalNotificationDeliveryOutcome> => {
      const built = buildChildApprovalBankingFollowupEmail({
        recipientRole: target.recipientRole,
        recipientName: target.name,
        recipientEmail: target.email,
        childReference,
        stateName,
        districtName: districtName || undefined,
        approvedByLabel: actorName || 'Programme Administration',
        collectedByLabel,
        bankDetailsAlreadyPresent,
        baseUrlOverride,
      });

      const res = await provider.sendEmail({
        to: target.email,
        subject: built.subject,
        html: built.html,
        text: built.text,
        otp: `child-approved-${childReference}`,
        action: 'send_transactional_email',
        idempotencyKey: `child-approved-${childReference}-${target.recipientRole}-${target.email.toLowerCase()}`,
      });

      return {
        recipientRole: target.recipientRole,
        recipientEmail: target.email,
        recipientName: target.name,
        status: res.success ? 'SENT' : 'FAILED',
        messageId: res.messageId,
        error: res.success ? undefined : res.error || 'Email gateway delivery failed.',
      };
    })
  );

  const outcomes: ApprovalNotificationDeliveryOutcome[] = settled.map((item, idx) => {
    if (item.status === 'fulfilled') return item.value;
    const target = sendQueue[idx];
    return {
      recipientRole: target.recipientRole,
      recipientEmail: target.email,
      recipientName: target.name,
      status: 'FAILED',
      error: item.reason instanceof Error ? item.reason.message : 'Unexpected email dispatch error',
    };
  });

  const sentCount = outcomes.filter((o) => o.status === 'SENT').length;
  const failedCount = outcomes.filter((o) => o.status === 'FAILED').length;

  try {
    logSecurityEvent({
      actor: actorId,
      actorRole: 'ADMIN',
      eventType: 'APPROVAL_CHANGED',
      outcome: 'ALLOW',
      targetResource: childReference,
      scope: stateName,
      details: `Approval banking notification dispatch: sent=${sentCount}, failed=${failedCount}, attempted=${outcomes.length}`,
    });
  } catch {
    // Audit helper must never block workflow
  }

  return {
    triggered: true,
    childReference,
    stateName,
    attemptedCount: outcomes.length,
    sentCount,
    failedCount,
    skippedReasons,
    outcomes,
  };
}
