/**
 * Transactional Welcome, Approval, Invitation & Follow-Up Email Builders.
 *
 * Shared single source of truth used by both transactional email helpers (`emailProvider.ts`)
 * and Sheet-bridge preview/batch orchestrators (`launchWelcomeEmailService.ts`).
 *
 * Deliverability & Security Guarantees:
 * - Plain transactional subject lines with zero urgent, promotional, or all-caps wording.
 * - Zero hidden text (`display: none`), zero URL shorteners, and 1-2 links on the production domain only.
 * - One primary highlighted code or button per email, plus matching plain-text multipart fallback.
 * - Never embeds 3-digit PINs, gate codes, or OTPs inside URL query parameters.
 */

import {
  resolveCanonicalStateEntry,
  getStateRouteSlug,
} from '@/lib/constants/stateCatalog';
import {
  SPAM_FILTER_EMAIL_NOTE,
  renderOutlookCardShell,
  renderOutlookMetadataStripHtml,
  renderOutlookStepRowHtml,
  renderOutlookInfoTableHtml,
  renderOutlookCodeBoxHtml,
} from './outlookEmailLayout';

export const DEFAULT_PRODUCTION_APP_URL = 'https://childcare.allianceindia.org';

const BLOCKED_URL_SHORTENER_HOSTS = new Set([
  'bit.ly',
  'tinyurl.com',
  't.co',
  'goo.gl',
  'ow.ly',
  'is.gd',
  'buff.ly',
  'rb.gy',
  'shorturl.at',
  'rebrand.ly',
  'cutt.ly',
  'tiny.cc',
]);

// Allow only the canonical production custom domain and direct Cloud Run hosts (including tagged canaries)
// belonging strictly to the `csc-production` service (never arbitrary `*.a.run.app` preview/foreign services).
const ALLOWLISTED_CLOUD_RUN_HOST_RE =
  /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?---)?csc-production-[a-z0-9-]+(?:\.[a-z0-9-]+)+\.run\.app$/;

export function isAllowlistedPortalHost(rawHost?: string | null): boolean {
  if (!rawHost || typeof rawHost !== 'string') return false;
  const trimmed = rawHost.trim().toLowerCase();
  if (!trimmed || trimmed.includes('/') || trimmed.includes('@') || trimmed.includes('?') || trimmed.includes('#')) {
    return false;
  }
  const colonIdx = trimmed.indexOf(':');
  const hostname = colonIdx >= 0 ? trimmed.slice(0, colonIdx) : trimmed;
  const port = colonIdx >= 0 ? trimmed.slice(colonIdx + 1) : '';
  if (port && port !== '443') {
    return false;
  }
  if (hostname === 'childcare.allianceindia.org') {
    return true;
  }
  return ALLOWLISTED_CLOUD_RUN_HOST_RE.test(hostname);
}

export function escapeEmailHtml(raw?: string | null): string {
  if (!raw || typeof raw !== 'string') return '';
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function resolveCanonicalPortalOrigin(rawOverride?: string | null): string {
  const candidates = [
    rawOverride,
    process.env.APP_BASE_URL,
    process.env.NEXT_PUBLIC_APP_URL,
    DEFAULT_PRODUCTION_APP_URL,
  ];
  for (const candidate of candidates) {
    if (!candidate || typeof candidate !== 'string') continue;
    const trimmed = candidate.trim();
    if (!trimmed) continue;
    try {
      const parsed = new URL(trimmed);
      const host = parsed.hostname.toLowerCase();
      if (BLOCKED_URL_SHORTENER_HOSTS.has(host)) {
        continue;
      }
      if (parsed.protocol === 'https:' && isAllowlistedPortalHost(parsed.host)) {
        return parsed.origin.replace(/\/+$/, '');
      }
      if (
        process.env.NODE_ENV !== 'production' &&
        ((parsed.protocol === 'http:' && (host === 'localhost' || host === '127.0.0.1')) ||
          parsed.protocol === 'https:')
      ) {
        return parsed.origin.replace(/\/+$/, '');
      }
    } catch {
      // Ignore malformed candidate and fall through
    }
  }
  return DEFAULT_PRODUCTION_APP_URL;
}

export function buildAdministrationSignInUrl(baseUrlOverride?: string | null): string {
  return `${resolveCanonicalPortalOrigin(baseUrlOverride)}/leadership/login`;
}

export function buildStateTeamPortalUrl(
  assignedState: string,
  baseUrlOverride?: string | null,
  mode: 'signin' | 'register' = 'signin'
): string {
  const origin = resolveCanonicalPortalOrigin(baseUrlOverride);
  const entry = resolveCanonicalStateEntry(assignedState);
  if (!entry) {
    return `${origin}/app`;
  }
  const slug = getStateRouteSlug(entry);
  return mode === 'register'
    ? `${origin}/staff/state/${slug}?mode=register`
    : `${origin}/staff/state/${slug}`;
}

export function buildAdministrationWelcomeEmail({
  recipientName,
  recipientEmail,
  accessCode,
  baseUrlOverride,
  previewMasked = false,
}: {
  recipientName: string;
  recipientEmail: string;
  accessCode: string;
  baseUrlOverride?: string | null;
  previewMasked?: boolean;
}): {
  subject: string;
  html: string;
  text: string;
  signInUrl: string;
  appHomeUrl: string;
  roleLabel: string;
} {
  const origin = resolveCanonicalPortalOrigin(baseUrlOverride);
  const signInUrl = buildAdministrationSignInUrl(origin);
  const appHomeUrl = `${origin}/app`;
  const subject = 'Alliance India Administration portal sign-in details';
  const roleLabel = 'Alliance India Administration';

  const displayGateCode = previewMasked
    ? '[HIDDEN IN PREVIEW - SENT DIRECTLY]'
    : accessCode;
  const safeRecipientEmail = escapeEmailHtml(recipientEmail);
  const safeDisplayCode = escapeEmailHtml(displayGateCode);

  const isThreeDigitNumeric = !previewMasked && /^\d{3}$/.test(accessCode);
  const heartCadenceNoteHtml = isThreeDigitNumeric
    ? `open <strong>${escapeEmailHtml(appHomeUrl.replace(/^https?:\/\//, ''))}</strong> and tap the <strong>numbered heart</strong> in order <strong>${escapeEmailHtml(accessCode[0])} &rarr; ${escapeEmailHtml(accessCode[1])} &rarr; ${escapeEmailHtml(accessCode[2])}</strong> (pause ~1s between taps) to open Administration sign-in.`
    : `open <strong>${escapeEmailHtml(appHomeUrl.replace(/^https?:\/\//, ''))}</strong> and tap the <strong>numbered heart</strong> using your 3-digit sequence (pause ~1s between taps) to open Administration sign-in.`;
  const heartCadenceNoteText = isThreeDigitNumeric
    ? `Tap the heart ${accessCode[0]} -> ${accessCode[1]} -> ${accessCode[2]} (pause ~1s between digits) to open Administration sign-in.`
    : `Tap the heart using your 3-digit sequence (pause ~1s between digits) to open Administration sign-in.`;

  const metadataStripHtml = renderOutlookMetadataStripHtml({
    roleLabel,
    recipientEmail,
    scopeBadgeText: 'All States (Admin)',
  });

  const highlightBoxHtml = renderOutlookCodeBoxHtml({
    label: '3-Digit Administration Code',
    code: displayGateCode,
    captionHtml:
      'Use this code only to open the Administration sign-in screen. You will still verify your email to log in.',
    bgHex: '#f8fafc',
    borderHex: '#cbd5e1',
    accentBarHex: '#0b3b52',
    codeColorHex: '#0b3b52',
    fontSizePx: previewMasked ? 13 : 28,
    letterSpacingEm: previewMasked ? '0.02em' : '0.2em',
  });

  const stepsBoxHtml = `
    <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" bgcolor="#f8fafc" style="width: 100%; background-color: #f8fafc; border: 1px solid #cbd5e1; margin-bottom: 16px;">
      <tr>
        <td style="padding: 14px 16px; font-family: Arial, Helvetica, sans-serif;">
          <p style="margin: 0 0 10px 0; font-size: 13.5px; font-weight: bold; color: #0b3b52; padding-bottom: 6px; border-bottom: 1px solid #e2e8f0;">
            How to sign in as Administration
          </p>
          <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%">
            ${renderOutlookStepRowHtml({
              stepNumber: 1,
              title: 'Option A - Tap the heart on the home page',
              bodyHtml: `${heartCadenceNoteHtml}`,
            })}
            ${renderOutlookStepRowHtml({
              stepNumber: 2,
              title: 'Option B - Open the portal sign-in page',
              bodyHtml: `Go to <a href="${escapeEmailHtml(signInUrl)}" style="color: #0369a1; font-weight: bold;">${escapeEmailHtml(signInUrl)}</a> and enter your 3-digit code (<strong>${safeDisplayCode}</strong>).`,
            })}
            ${renderOutlookStepRowHtml({
              stepNumber: 3,
              title: 'Confirm with your 6-digit email code',
              bodyHtml: `Pick your email (<strong>${safeRecipientEmail}</strong>), click <strong>Sign in with email OTP</strong>, and enter the 6-digit login code sent to your inbox.`,
              isLast: true,
            })}
          </table>
        </td>
      </tr>
    </table>
  `;

  const html = renderOutlookCardShell({
    accentHex: '#0891b2',
    subtitle: 'Childcare Support Portal - Administration Sign-In',
    greetingLine: `Hello ${recipientName},`,
    introHtml:
      'Here are your sign-in details for the Alliance India Childcare Support Administration portal.',
    metadataStripHtml,
    bodySectionsHtml: `${highlightBoxHtml}${stepsBoxHtml}`,
    footerNoteHtml:
      '<strong>Privacy Notice:</strong> Keep this code private. Opening the link never logs you in automatically; you always confirm with a 6-digit email code.',
  });

  const text = [
    subject,
    '',
    `Dear ${recipientName},`,
    '',
    'Here are your sign-in details for the Childcare Support Administration portal.',
    `Home Page: ${appHomeUrl}`,
    `Administration Sign-In: ${signInUrl}`,
    '',
    `3-Digit Administration Code: ${displayGateCode}`,
    '',
    'How to sign in:',
    `1. Option A (Heart on ${appHomeUrl}): ${heartCadenceNoteText}`,
    `2. Option B (Direct Link): Open ${signInUrl} and enter your 3-digit code when asked.`,
    `3. Select your email (${recipientEmail}) and enter the 6-digit login code sent to your inbox.`,
    '',
    SPAM_FILTER_EMAIL_NOTE,
  ].join('\n');

  return {
    subject,
    html,
    text,
    signInUrl,
    appHomeUrl,
    roleLabel,
  };
}

export function buildStateTeamWelcomeEmail({
  recipientName,
  recipientEmail,
  assignedState,
  organization,
  baseUrlOverride,
  mode,
  plainInviteCode,
  expiresAtIso,
  personalPassword,
  fieldInvitationCode,
  fieldInviteMaxRedemptions = 50,
  previewMasked = false,
}: {
  recipientName: string;
  recipientEmail: string;
  assignedState: string;
  organization?: string;
  baseUrlOverride?: string | null;
  mode: 'welcome' | 'approval' | 'invitation';
  plainInviteCode?: string;
  expiresAtIso?: string;
  personalPassword?: string;
  fieldInvitationCode?: string;
  fieldInviteMaxRedemptions?: number;
  previewMasked?: boolean;
}): {
  subject: string;
  html: string;
  text: string;
  signInUrl: string;
  appHomeUrl: string;
  stateName: string;
  stateIsoCode: string;
  stateGateCode: string;
  roleLabel: string;
} {
  const entry = resolveCanonicalStateEntry(assignedState);
  if (!entry) {
    throw new Error(`Invalid State/UT for State Team welcome email: ${assignedState}`);
  }
  const origin = resolveCanonicalPortalOrigin(baseUrlOverride);
  const appHomeUrl = `${origin}/app`;
  const signInUrl = buildStateTeamPortalUrl(
    entry.canonicalName,
    origin,
    mode === 'invitation' ? 'register' : 'signin'
  );
  const statePin = entry.stateGateCode;
  const safeState = escapeEmailHtml(entry.canonicalName);
  const safeEmail = escapeEmailHtml(recipientEmail);
  const safePin = escapeEmailHtml(statePin);
  const cleanOrg = organization?.trim() || '';
  const roleLabel = `${entry.canonicalName} (${entry.isoCode}) State Team`;

  let subject = `Portal access details for ${entry.canonicalName} State Team`;
  let subtitle = `Childcare Support Portal - ${entry.canonicalName}`;
  let introHtml = `Your ${safeState} State Team portal link and 3-digit gate code are below.`;

  if (mode === 'approval') {
    subject = `State Team registration approved for ${entry.canonicalName}`;
    subtitle = `Childcare Support Portal - ${entry.canonicalName} Account Approved`;
    introHtml = `Your <strong>${safeState}</strong> State Team account is now approved. Your login details and field worker signup code are listed below.`;
  } else if (mode === 'invitation') {
    subject = `Invitation to join ${entry.canonicalName} State Team`;
    subtitle = `Childcare Support Portal - ${entry.canonicalName} Invitation`;
    introHtml = `You have been invited to join the <strong>${safeState}</strong> State Team${cleanOrg ? ` (${escapeEmailHtml(cleanOrg)})` : ''}. Use the invite code and link below to complete registration.`;
  }

  const displayInviteCode =
    mode === 'invitation'
      ? previewMasked
        ? '[SINGLE-USE INVITE CODE - SENT DIRECTLY]'
        : plainInviteCode || ''
      : '';

  const metadataStripHtml = renderOutlookMetadataStripHtml({
    roleLabel,
    recipientEmail,
    scopeBadgeText: `${entry.canonicalName} (${entry.isoCode})`,
    ...(cleanOrg ? { organization: cleanOrg } : {}),
  });

  // One primary code box depending on mode; secondary details stay cleanly inside summary rows
  const primaryHighlightHtml =
    mode === 'invitation'
      ? renderOutlookCodeBoxHtml({
          label: `Single-Use Invite Code (${entry.canonicalName})`,
          code: displayInviteCode,
          captionHtml: `Valid once for <strong>${safeEmail}</strong> only. Expires: ${escapeEmailHtml(expiresAtIso || '72 hours')}.`,
          fontSizePx: previewMasked ? 13 : 20,
          letterSpacingEm: previewMasked ? '0.02em' : '0.08em',
        })
      : mode === 'approval' && personalPassword
        ? renderOutlookCodeBoxHtml({
            label: 'All-Time Login Password',
            code: personalPassword,
            captionHtml: `Sign in anytime with <strong>${safeEmail}</strong> using <strong>Email OTP</strong> or <strong>Password (CSC-...)</strong>.`,
            fontSizePx: 20,
            letterSpacingEm: '0.08em',
          })
        : renderOutlookCodeBoxHtml({
            label: `3-Digit ${entry.canonicalName} Gate Code (${entry.isoCode})`,
            code: statePin,
            captionHtml: `Unlocks only the <strong>${safeState}</strong> sign-in page.`,
            fontSizePx: 28,
            letterSpacingEm: '0.2em',
          });

  const detailRows: Array<{ label: string; valueHtml: string }> = [];
  if (mode !== 'welcome' || Boolean(personalPassword)) {
    detailRows.push({
      label: `3-Digit ${entry.canonicalName} Gate Code`,
      valueHtml: `<strong style="font-family: Consolas, monospace;">${safePin}</strong>`,
    });
  }
  if (mode !== 'approval' && personalPassword) {
    detailRows.push({
      label: 'All-Time Login Password',
      valueHtml: `<strong style="font-family: Consolas, monospace;">${escapeEmailHtml(personalPassword)}</strong>`,
    });
  }
  if (fieldInvitationCode) {
    detailRows.push({
      label: 'Field Worker Signup Code',
      valueHtml: `<strong style="font-family: Consolas, monospace;">${escapeEmailHtml(fieldInvitationCode)}</strong> (up to ${fieldInviteMaxRedemptions} field workers in ${safeState})`,
    });
  }

  const secondaryDetailsHtml =
    detailRows.length > 0 ? renderOutlookInfoTableHtml(detailRows) : '';

  const stepsBoxHtml = `
    <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" bgcolor="#f8fafc" style="width: 100%; background-color: #f8fafc; border: 1px solid #cbd5e1; margin-bottom: 16px;">
      <tr>
        <td style="padding: 14px 16px; font-family: Arial, Helvetica, sans-serif;">
          <p style="margin: 0 0 10px 0; font-size: 13.5px; font-weight: bold; color: #0b3b52; padding-bottom: 6px; border-bottom: 1px solid #e2e8f0;">
            How to open your ${safeState} portal
          </p>
          <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%">
            ${renderOutlookStepRowHtml({
              stepNumber: 1,
              title: `Open ${safeState} sign-in (${safePin})`,
              bodyHtml: `Open the portal link below and enter <strong>${safePin}</strong>, or on the home page tap the heart <strong>${escapeEmailHtml(statePin[0])} &rarr; ${escapeEmailHtml(statePin[1])} &rarr; ${escapeEmailHtml(statePin[2])}</strong> (pause ~1s between taps).`,
            })}
            ${renderOutlookStepRowHtml({
              stepNumber: 2,
              title: 'Sign in or register',
              bodyHtml: personalPassword
                ? `Use <strong>${safeEmail}</strong> with <strong>Email OTP</strong> or <strong>Password (CSC-...)</strong>.`
                : mode === 'invitation'
                  ? `Open <strong>Sign Up / Request access</strong>, enter <strong>${safeEmail}</strong> and your single-use invite code, then confirm the 6-digit email code.`
                  : `Choose <strong>Sign in with email OTP</strong> using <strong>${safeEmail}</strong> and enter the 6-digit verification code.`,
              isLast: true,
            })}
          </table>
        </td>
      </tr>
    </table>
  `;

  const greetingLine = `${mode === 'invitation' ? 'Hello' : 'Dear'} ${recipientName},`;

  // Use one primary CTA button for the single portal link; for modes showing a primary code box, include a plain single link row
  const singleLinkHtml = `
    <p style="margin: 8px 0 4px 0; font-family: Arial, Helvetica, sans-serif; font-size: 13px; color: #1e293b;">
      ${safeState} Portal Link: <a href="${escapeEmailHtml(signInUrl)}" style="color: #0f766e; font-weight: bold;">${escapeEmailHtml(signInUrl)}</a>
    </p>
  `;

  const html = renderOutlookCardShell({
    accentHex: '#0f766e',
    subtitle,
    greetingLine,
    introHtml,
    metadataStripHtml,
    bodySectionsHtml: `${primaryHighlightHtml}${secondaryDetailsHtml}${stepsBoxHtml}${singleLinkHtml}`,
    footerNoteHtml: `<strong>Privacy Notice:</strong> Never share your login codes or personal password. Share field worker signup codes privately only with approved ${safeState} field staff.`,
  });

  const text = [
    subject,
    '',
    greetingLine,
    '',
    `State Scope: ${entry.canonicalName} (${entry.isoCode})`,
    ...(cleanOrg ? [`Organization: ${cleanOrg}`] : []),
    `${entry.canonicalName} Portal Link: ${signInUrl}`,
    `App Home Page: ${appHomeUrl}`,
    '',
    `3-Digit State Gate Code (${entry.canonicalName}): ${statePin}`,
    ...(personalPassword
      ? [
          `Your All-Time Coordinator Login Password: ${personalPassword}`,
          `Sign in anytime with ${recipientEmail} using Email OTP or "Password (CSC-...)".`,
        ]
      : []),
    ...(fieldInvitationCode
      ? [
          `Field Worker Signup Code (${entry.canonicalName}): ${fieldInvitationCode}`,
          `Share privately with authorised field workers (up to ${fieldInviteMaxRedemptions} field workers): open ${appHomeUrl} -> Start New Survey -> complete profile -> enter ${fieldInvitationCode}.`,
        ]
      : []),
    ...(mode === 'invitation'
      ? [
          `Single-Use Onboarding Invitation Code: ${displayInviteCode}`,
          `Bound strictly to ${recipientEmail} | Expires: ${expiresAtIso || '72 hours'}`,
        ]
      : []),
    '',
    'How to sign in or request access:',
    `1. Option A (Numbered Heart on ${appHomeUrl}): Tap ${statePin[0]} -> ${statePin[1]} -> ${statePin[2]} (pause ~1s between digits) to open ${entry.canonicalName} sign-in.`,
    `   Option B (Direct State Link): Open ${signInUrl} and enter your three-digit State Gate Code (for ${entry.canonicalName}: ${statePin}).`,
    `2. Approved coordinators: choose "Sign in with email OTP" using ${recipientEmail}${personalPassword ? ` or "Password (CSC-...)" with ${personalPassword}` : ''}.`,
    `3. First-time signup: choose "Request access" with ${recipientEmail}${mode === 'invitation' ? ` and invitation code ${displayInviteCode}` : ''}; uninvited requests await Administration approval.`,
    '',
    SPAM_FILTER_EMAIL_NOTE,
  ].join('\n');

  return {
    subject,
    html,
    text,
    signInUrl,
    appHomeUrl,
    stateName: entry.canonicalName,
    stateIsoCode: entry.isoCode,
    stateGateCode: statePin,
    roleLabel,
  };
}

export interface ChildApprovalFollowupEmailInput {
  recipientRole: 'STATE_TEAM' | 'FIELD_USER';
  recipientName: string;
  recipientEmail: string;
  childReference: string;
  stateName: string;
  districtName?: string;
  approvedByLabel?: string;
  collectedByLabel?: string;
  bankDetailsAlreadyPresent?: boolean;
  baseUrlOverride?: string | null;
}

export interface ChildApprovalFollowupEmailOutput {
  subject: string;
  html: string;
  text: string;
  actionUrl: string;
  appHomeUrl: string;
  roleLabel: string;
}

/**
 * Builds the transactional notification sent when a child submission transitions to Approved.
 *
 * SECURITY INVARIANT: Never accepts or renders confidential banking fields
 * (account numbers, IFSC, linked mobile, passbook images/URLs) or sensitive health/ID PII.
 */
export function buildChildApprovalBankingFollowupEmail(
  input: ChildApprovalFollowupEmailInput
): ChildApprovalFollowupEmailOutput {
  const origin = resolveCanonicalPortalOrigin(input.baseUrlOverride);
  const appHomeUrl = `${origin}/app`;
  const canonicalState = resolveCanonicalStateEntry(input.stateName);
  const displayState = canonicalState ? canonicalState.canonicalName : (input.stateName || 'Assigned State');
  const safeState = escapeEmailHtml(displayState);
  const safeDistrict = escapeEmailHtml(input.districtName || 'Assigned District');
  const safeChildRef = escapeEmailHtml(input.childReference || 'Approved Child Record');
  const safeApprovedBy = escapeEmailHtml(input.approvedByLabel || 'Programme Administration');
  const safeCollectedBy = escapeEmailHtml(input.collectedByLabel || 'Assigned Field Worker');

  const isStateTeam = input.recipientRole === 'STATE_TEAM';
  const roleLabel = isStateTeam
    ? `${displayState} State Team Coordinator`
    : 'Field Worker (Original Data Collector)';

  const actionUrl = isStateTeam
    ? `${origin}/supervisor/assessments?worklist=bank_pending`
    : `${origin}/assessment/sync?tab=bank`;

  const ctaLabel = isStateTeam
    ? 'Open Bank Follow-Up Queue'
    : 'Enter Bank Details & Passbook';

  const statusLabel = input.bankDetailsAlreadyPresent
    ? 'Approved - Check Bank Details'
    : 'Approved - Bank Details Needed';

  const subject = isStateTeam
    ? `Bank details follow-up for record ${input.childReference} (${displayState})`
    : `Record ${input.childReference} approved: add bank details (${displayState})`;

  const introHtml = isStateTeam
    ? `Child record <strong>${safeChildRef}</strong> (${safeState}${input.districtName ? `, ${safeDistrict}` : ''}) was approved by ${safeApprovedBy}. Please follow up with <strong>${safeCollectedBy}</strong> to add the family&apos;s bank details and passbook photo, or enter them inside the portal.`
    : `Child record <strong>${safeChildRef}</strong> (${safeState}${input.districtName ? `, ${safeDistrict}` : ''}) was approved by ${safeApprovedBy}. Please add the family&apos;s bank account details and upload a clear passbook photo inside the portal.`;

  const metadataStripHtml = renderOutlookMetadataStripHtml({
    roleLabel,
    recipientEmail: input.recipientEmail,
    scopeBadgeText: `${displayState} - Approved`,
  });

  const summaryTableHtml = renderOutlookInfoTableHtml([
    { label: 'Child Reference', valueHtml: `<strong style="font-family: Consolas, 'Courier New', monospace;">${safeChildRef}</strong>` },
    { label: 'Status', valueHtml: `<strong style="color: #047857;">${escapeEmailHtml(statusLabel)}</strong>` },
    { label: 'Location', valueHtml: `${safeState}${input.districtName ? ` - ${safeDistrict}` : ''}` },
    ...(isStateTeam ? [{ label: 'Field Worker', valueHtml: safeCollectedBy }] : []),
  ]);

  const html = renderOutlookCardShell({
    accentHex: '#059669',
    subtitle: 'Childcare Support Portal - Bank Details Follow-Up',
    greetingLine: `Hello ${input.recipientName || (isStateTeam ? `${displayState} State Team` : 'Field Worker')},`,
    introHtml,
    metadataStripHtml,
    bodySectionsHtml: `${summaryTableHtml}`,
    ctaLabel,
    ctaUrl: actionUrl,
    ctaColorHex: '#059669',
    footerNoteHtml:
      '<strong>Privacy Notice:</strong> Never reply with bank account numbers, IFSC codes, Aadhaar numbers, or passbook photos in email.',
  });

  const text = [
    subject,
    '',
    `Hello ${input.recipientName || (isStateTeam ? `${displayState} State Team` : 'Field Worker')},`,
    '',
    `Child Reference: ${input.childReference}`,
    `Status: ${statusLabel}`,
    `Location: ${displayState}${input.districtName ? ` - ${input.districtName}` : ''}`,
    ...(isStateTeam ? [`Field Worker: ${input.collectedByLabel || 'Assigned Field Worker'}`] : []),
    '',
    isStateTeam
      ? `Child ${input.childReference} was approved by ${input.approvedByLabel || 'Administration'}. Please follow up with ${input.collectedByLabel || 'the field worker'} for bank details and passbook photo, or add them in the portal.`
      : `Child ${input.childReference} was approved by ${input.approvedByLabel || 'Administration'}. Please open your Bank Details queue, enter the bank details, and upload a passbook photo.`,
    '',
    `Open Portal Link: ${actionUrl}`,
    '',
    'Security Notice: Do not share bank account numbers, IFSC codes, or passbook images by email.',
    SPAM_FILTER_EMAIL_NOTE,
  ].join('\n');

  return {
    subject,
    html,
    text,
    actionUrl,
    appHomeUrl,
    roleLabel,
  };
}
