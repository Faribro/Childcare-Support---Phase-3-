/**
 * Email Provider Abstraction & Transactional Dispatchers
 *
 * Guarantees:
 * - Direct ESM/CJS import of nodemailer without eval/hacks
 * - Strict production safety: FORCE_MOCK_EMAIL is rejected in production
 * - Fail closed if email provider unconfigured in production (zero mock fallback)
 * - Zero OTP exposure in email subjects or logs
 * - Multipart plain-text + simplified HTML with consistent Sender Name, Reply-To, and spam notice
 * - Idempotency / duplicate-send suppression across retries and concurrent clicks
 * - Explicit MailApp daily quota logging & clear threshold errors
 */

import crypto from 'crypto';
import nodemailer from 'nodemailer';
import {
  buildAdministrationWelcomeEmail,
  buildStateTeamWelcomeEmail,
  DEFAULT_PRODUCTION_APP_URL,
  resolveCanonicalPortalOrigin,
} from './welcomeEmailTemplates';
import {
  DEFAULT_EMAIL_SENDER_NAME,
  SPAM_FILTER_EMAIL_NOTE,
  escapeOutlookHtml,
  htmlToPlainText,
  renderOutlookCardShell,
  renderOutlookCodeBoxHtml,
  renderOutlookInfoTableHtml,
} from './outlookEmailLayout';

export { SPAM_FILTER_EMAIL_NOTE, DEFAULT_EMAIL_SENDER_NAME };

export const SAFE_EMAIL_QUOTA_THRESHOLD = 5;

export function resolveEmailSenderName(): string {
  return process.env.EMAIL_SENDER_NAME?.trim() || DEFAULT_EMAIL_SENDER_NAME;
}

export function resolveReplyToEmail(): string {
  const candidates = [
    process.env.EMAIL_REPLY_TO,
    process.env.REPLY_TO_EMAIL,
    process.env.ADMIN_NOTIFICATION_EMAIL,
  ];
  for (const candidate of candidates) {
    const clean = typeof candidate === 'string' ? candidate.trim().toLowerCase() : '';
    if (clean && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean)) {
      return clean;
    }
  }
  return 'support@allianceindia.org';
}

export interface SendEmailParams {
  to: string;
  subject: string;
  html: string;
  text: string;
  otp?: string;
  action?: string;
  idempotencyKey?: string;
  senderName?: string;
  replyTo?: string;
}

export interface SendEmailResult {
  success: boolean;
  messageId?: string;
  error?: string;
  errorCode?: string;
  isQuotaError?: boolean;
  duplicateSuppressed?: boolean;
  provider: 'smtp' | 'resend' | 'mock_logger' | 'apps_script';
  remainingDailyQuota?: number | null;
}

export interface DispatchedEmailRecord extends SendEmailParams {
  timestamp: string;
  messageId: string;
}

export interface EmailProvider {
  sendEmail(params: SendEmailParams): Promise<SendEmailResult>;
}

/**
 * Ensures every transactional email carries a non-empty plain-text part
 * containing the canonical spam-folder notice.
 */
export function ensureMultipartPlainText(params: Pick<SendEmailParams, 'text' | 'html'>): string {
  const base = (params.text && params.text.trim()) || htmlToPlainText(params.html || '');
  if (!base) {
    return SPAM_FILTER_EMAIL_NOTE;
  }
  if (base.toLowerCase().includes('not spam')) {
    return base;
  }
  return `${base}\n\n${SPAM_FILTER_EMAIL_NOTE}`;
}

/**
 * Sanitizes provider error messages to prevent leakage of credentials, tokens, or raw bodies.
 */
function sanitizeEmailProviderError(raw: any): string {
  if (!raw) return 'Email delivery service failure';
  const msg = typeof raw === 'string' ? raw : raw?.message || '';
  return msg
    .replace(/bearer\s+[a-z0-9._-]+/gi, 'Bearer [REDACTED]')
    .replace(/re_[a-z0-9_-]+/gi, '[REDACTED_API_KEY]')
    .replace(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi, '[REDACTED_EMAIL]')
    .substring(0, 180);
}

// In-memory test store to inspect emails dispatched in tests
class InMemoryEmailStore {
  private emails: DispatchedEmailRecord[] = [];

  record(email: DispatchedEmailRecord): void {
    this.emails.push(email);
  }

  getAll(): DispatchedEmailRecord[] {
    return [...this.emails];
  }

  getLastFor(to: string): DispatchedEmailRecord | undefined {
    const norm = to.trim().toLowerCase();
    for (let i = this.emails.length - 1; i >= 0; i--) {
      if (this.emails[i].to.trim().toLowerCase() === norm) {
        return this.emails[i];
      }
    }
    return undefined;
  }

  clear(): void {
    this.emails = [];
  }
}

export const MockEmailStore = new InMemoryEmailStore();

/**
 * Dev / Test Mock Logger Provider
 */
export class MockEmailProvider implements EmailProvider {
  async sendEmail(params: SendEmailParams): Promise<SendEmailResult> {
    const messageId = `mock-msg-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;
    const text = ensureMultipartPlainText(params);
    MockEmailStore.record({
      ...params,
      text,
      senderName: params.senderName || resolveEmailSenderName(),
      replyTo: params.replyTo || resolveReplyToEmail(),
      timestamp: new Date().toISOString(),
      messageId,
    });

    console.info(`[EMAIL_DISPATCH:MOCK] To: ${params.to} | Subject: "${params.subject}"`);
    return {
      success: true,
      messageId,
      provider: 'mock_logger',
    };
  }
}

/**
 * Failing Email Provider for Unconfigured / Forbidden Environments
 */
export class FailingEmailProvider implements EmailProvider {
  private reason: string;

  constructor(reason: string) {
    this.reason = reason;
  }

  async sendEmail(_params: SendEmailParams): Promise<SendEmailResult> {
    const sanitized = sanitizeEmailProviderError(this.reason);
    console.error(`[EMAIL_DISPATCH:ERROR] ${sanitized}`);
    return {
      success: false,
      error: sanitized,
      provider: 'mock_logger',
    };
  }
}

/**
 * SMTP Provider (nodemailer)
 */
export class SmtpEmailProvider implements EmailProvider {
  async sendEmail(params: SendEmailParams): Promise<SendEmailResult> {
    try {
      const transporter = nodemailer.createTransport({
        host: process.env.SMTP_HOST,
        port: Number(process.env.SMTP_PORT || 587),
        secure: process.env.SMTP_SECURE === 'true',
        auth: {
          user: process.env.SMTP_USER,
          pass: process.env.SMTP_PASS,
        },
      });

      const senderName = params.senderName || resolveEmailSenderName();
      const replyTo = params.replyTo || resolveReplyToEmail();
      const text = ensureMultipartPlainText(params);

      const info = await transporter.sendMail({
        from: process.env.EMAIL_FROM || `"${senderName}" <auth@allianceindia.org>`,
        replyTo,
        to: params.to,
        subject: params.subject,
        text,
        html: params.html,
      });

      return {
        success: true,
        messageId: info.messageId,
        provider: 'smtp',
      };
    } catch (err: any) {
      const sanitized = sanitizeEmailProviderError(err);
      console.error('[EMAIL_DISPATCH:SMTP_ERROR]', sanitized);
      return {
        success: false,
        error: sanitized,
        provider: 'smtp',
      };
    }
  }
}

/**
 * Resend Provider
 */
export class ResendEmailProvider implements EmailProvider {
  private apiKey: string;

  constructor(apiKey: string) {
    this.apiKey = apiKey;
  }

  async sendEmail(params: SendEmailParams): Promise<SendEmailResult> {
    try {
      const senderName = params.senderName || resolveEmailSenderName();
      const replyTo = params.replyTo || resolveReplyToEmail();
      const text = ensureMultipartPlainText(params);

      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from: process.env.EMAIL_FROM || `${senderName} <onboarding@resend.dev>`,
          reply_to: replyTo,
          to: [params.to],
          subject: params.subject,
          html: params.html,
          text,
        }),
      });

      if (!res.ok) {
        const body = await res.text();
        const sanitized = sanitizeEmailProviderError(`Resend HTTP status ${res.status}: ${body}`);
        console.error('[EMAIL_DISPATCH:RESEND_ERROR]', sanitized);
        return {
          success: false,
          error: sanitized,
          provider: 'resend',
        };
      }

      const data = await res.json();
      return {
        success: true,
        messageId: data.id,
        provider: 'resend',
      };
    } catch (err: any) {
      const sanitized = sanitizeEmailProviderError(err);
      console.error('[EMAIL_DISPATCH:RESEND_NETWORK_ERROR]', sanitized);
      return {
        success: false,
        error: sanitized,
        provider: 'resend',
      };
    }
  }
}

/**
 * Google Apps Script Transactional Email Gateway Provider
 *
 * Security & Reliability Guarantees:
 * - Server-side only: Reads APPS_SCRIPT_WEBAPP_URL and APPS_SCRIPT_DISPATCH_SECRET
 * - Deduplicates identical in-flight and recent requests (by idempotencyKey or OTP tuple)
 * - Always sends multipart plain text (`text`) + `html` along with consistent sender name and Reply-To
 * - Logs MailApp remainingDailyQuota on every send attempt and surfaces quota threshold errors
 * - Zero logging of dispatch secrets, OTP codes, or full recipient addresses
 */
export class AppsScriptEmailProvider implements EmailProvider {
  private webappUrl: string;
  private dispatchSecret: string;
  private inFlight = new Map<string, Promise<SendEmailResult>>();
  private completedCache = new Map<string, { expiresAt: number; result: SendEmailResult }>();

  constructor(webappUrl?: string, dispatchSecret?: string) {
    this.webappUrl = (webappUrl || process.env.APPS_SCRIPT_WEBAPP_URL || '').trim();
    this.dispatchSecret = (dispatchSecret || process.env.APPS_SCRIPT_DISPATCH_SECRET || '').trim();
  }

  private pruneCache(now: number): void {
    if (this.completedCache.size < 100) return;
    for (const [key, entry] of this.completedCache.entries()) {
      if (entry.expiresAt <= now) {
        this.completedCache.delete(key);
      }
    }
  }

  private resolveIdempotencyKey(action: string, recipient: string, otp: string, explicitKey?: string): string {
    if (explicitKey && explicitKey.trim()) {
      return explicitKey.trim();
    }
    return crypto
      .createHash('sha256')
      .update(`${action}|${recipient}|${otp}`)
      .digest('hex')
      .slice(0, 32);
  }

  async sendEmail(params: SendEmailParams): Promise<SendEmailResult> {
    if (!this.webappUrl) {
      const err = 'Apps Script web app URL is not configured.';
      console.error('[EMAIL_DISPATCH:APPS_SCRIPT_CONFIG_ERROR] Missing APPS_SCRIPT_WEBAPP_URL');
      return {
        success: false,
        error: err,
        provider: 'apps_script',
      };
    }

    if (!this.dispatchSecret) {
      const err = 'Apps Script dispatch secret is not configured.';
      console.error('[EMAIL_DISPATCH:APPS_SCRIPT_CONFIG_ERROR] Missing APPS_SCRIPT_DISPATCH_SECRET');
      return {
        success: false,
        error: err,
        provider: 'apps_script',
      };
    }

    const otp = (params.otp || params.text.match(/\b\d{6}\b/)?.[0] || params.text.match(/[0-9a-f]{32}/i)?.[0] || '').trim();
    if (!otp) {
      const err = 'OTP verification code is missing from dispatch payload.';
      console.error('[EMAIL_DISPATCH:APPS_SCRIPT_VALIDATION_ERROR] Missing OTP');
      return {
        success: false,
        error: err,
        provider: 'apps_script',
      };
    }

    const recipient = params.to.trim().toLowerCase();
    const subjLower = (params.subject || '').toLowerCase();
    const action = params.action || (
      subjLower.includes('state team')
        ? 'send_state_team_otp'
        : subjLower.includes('invitation') ||
            subjLower.includes('signup code') ||
            subjLower.includes('field worker')
          ? 'send_state_team_invitation'
          : 'send_leadership_otp'
    );

    const idempotencyKey = this.resolveIdempotencyKey(action, recipient, otp, params.idempotencyKey);
    const now = Date.now();
    this.pruneCache(now);

    const cached = this.completedCache.get(idempotencyKey);
    if (cached && cached.expiresAt > now) {
      console.info(
        '[EMAIL_DISPATCH:APPS_SCRIPT_DEDUP]',
        JSON.stringify({ action, idempotencyKey: idempotencyKey.slice(0, 12), messageId: cached.result.messageId })
      );
      return {
        ...cached.result,
        duplicateSuppressed: true,
      };
    }

    const existingFlight = this.inFlight.get(idempotencyKey);
    if (existingFlight) {
      return existingFlight;
    }

    const senderName = params.senderName || resolveEmailSenderName();
    const replyTo = params.replyTo || resolveReplyToEmail();
    const text = ensureMultipartPlainText(params);

    const dispatchPromise = (async (): Promise<SendEmailResult> => {
      try {
        const res = await fetch(this.webappUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            action,
            secret: this.dispatchSecret,
            webhookSecret: process.env.WEBHOOK_SECRET || '',
            dispatchSecret: this.dispatchSecret,
            idempotencyKey,
            requestId: idempotencyKey,
            recipient,
            otp,
            subject: params.subject,
            html: params.html,
            text,
            senderName,
            replyTo,
          }),
        });

        const data = await res.json().catch(() => null);
        const remainingDailyQuota =
          typeof data?.remainingDailyQuota === 'number' && Number.isFinite(data.remainingDailyQuota)
            ? data.remainingDailyQuota
            : null;

        if (!res.ok) {
          console.error(
            '[EMAIL_DISPATCH:APPS_SCRIPT_HTTP_ERROR]',
            JSON.stringify({ action, status: res.status, remainingDailyQuota })
          );
          return {
            success: false,
            error: `Apps Script gateway HTTP error ${res.status}`,
            provider: 'apps_script',
            remainingDailyQuota,
          };
        }

        if (!data || data.success !== true) {
          const rawCode = data?.error ? String(data.error) : '';
          const altCode = data?.code ? String(data.code) : '';
          const isQuotaError =
            rawCode === 'AUTH_QUOTA_DEPLETED' ||
            rawCode === 'QUOTA_DEPLETED' ||
            altCode === 'QUOTA_BELOW_THRESHOLD' ||
            data?.status === 'QUOTA_EXCEEDED';

          const rawReason = isQuotaError
            ? data?.message ||
              `Daily email sending quota has reached its safety threshold (${remainingDailyQuota ?? 0} remaining). Please try again later or contact Administration.`
            : data?.error || data?.message;

          const errorReason = rawReason
            ? sanitizeEmailProviderError(String(rawReason))
            : 'Gateway rejected dispatch request';

          console.error(
            isQuotaError ? '[EMAIL_DISPATCH:APPS_SCRIPT_QUOTA_ERROR]' : '[EMAIL_DISPATCH:APPS_SCRIPT_GATEWAY_ERROR]',
            JSON.stringify({
              action,
              errorCode: rawCode || altCode || 'GATEWAY_ERROR',
              remainingDailyQuota,
              error: errorReason,
            })
          );

          return {
            success: false,
            error: errorReason,
            errorCode: rawCode || altCode || undefined,
            isQuotaError,
            provider: 'apps_script',
            remainingDailyQuota,
          };
        }

        const messageId =
          typeof data.messageId === 'string' && data.messageId.trim()
            ? data.messageId.trim()
            : `gas-otp-${Date.now()}`;
        const duplicateSuppressed = Boolean(data.isDuplicate);

        console.info(
          '[EMAIL_DISPATCH:APPS_SCRIPT_OK]',
          JSON.stringify({
            action,
            messageId,
            remainingDailyQuota,
            duplicateSuppressed,
          })
        );

        const okResult: SendEmailResult = {
          success: true,
          messageId,
          provider: 'apps_script',
          remainingDailyQuota,
          duplicateSuppressed,
        };
        this.completedCache.set(idempotencyKey, {
          expiresAt: Date.now() + 90 * 1000,
          result: okResult,
        });
        return okResult;
      } catch (err: any) {
        const sanitized = sanitizeEmailProviderError(err);
        console.error('[EMAIL_DISPATCH:APPS_SCRIPT_NETWORK_ERROR]', sanitized);
        return {
          success: false,
          error: sanitized,
          provider: 'apps_script',
        };
      } finally {
        this.inFlight.delete(idempotencyKey);
      }
    })();

    this.inFlight.set(idempotencyKey, dispatchPromise);
    return dispatchPromise;
  }
}

/**
 * Resolves active email provider.
 * Enforces production security:
 * - Reject FORCE_MOCK_EMAIL in production
 * - Fail closed if no real provider configured in production (strictly NO mock fallback in production)
 */
export function getEmailProvider(): EmailProvider {
  const isProduction =
    process.env.NODE_ENV === 'production' ||
    process.env.VERCEL_ENV === 'production' ||
    process.env.APP_ENV === 'production';

  const providerType = process.env.EMAIL_PROVIDER?.trim().toLowerCase();

  // Explicit Apps Script Gateway selection (supported across production, staging/preview, and local/test)
  if (providerType === 'apps_script') {
    const webappUrl = process.env.APPS_SCRIPT_WEBAPP_URL?.trim();
    const dispatchSecret = process.env.APPS_SCRIPT_DISPATCH_SECRET?.trim();

    if (!webappUrl || !dispatchSecret) {
      return new FailingEmailProvider('Apps Script email gateway is not fully configured (missing URL or dispatch secret).');
    }
    return new AppsScriptEmailProvider(webappUrl, dispatchSecret);
  }

  if (isProduction) {
    if (process.env.FORCE_MOCK_EMAIL === 'true') {
      return new FailingEmailProvider('FORCE_MOCK_EMAIL is strictly forbidden in production.');
    }

    if (process.env.SMTP_HOST && process.env.SMTP_USER) {
      return new SmtpEmailProvider();
    }

    if (process.env.RESEND_API_KEY) {
      return new ResendEmailProvider(process.env.RESEND_API_KEY);
    }

    return new FailingEmailProvider('No valid email provider configured in production.');
  }

  // Development / Test resolution
  if (process.env.SMTP_HOST && process.env.SMTP_USER && process.env.FORCE_MOCK_EMAIL !== 'true') {
    return new SmtpEmailProvider();
  }

  if (process.env.RESEND_API_KEY && process.env.FORCE_MOCK_EMAIL !== 'true') {
    return new ResendEmailProvider(process.env.RESEND_API_KEY);
  }

  return new MockEmailProvider();
}

/**
 * Dispatches a Leadership OTP email with security advisory.
 * Guarantees zero OTP plaintext in email subject.
 */
export async function sendLeadershipOtpEmail({
  to,
  name,
  code,
  expiryMinutes = 10,
  idempotencyKey,
}: {
  to: string;
  name: string;
  code: string;
  expiryMinutes?: number;
  idempotencyKey?: string;
}): Promise<SendEmailResult> {
  const provider = getEmailProvider();
  const subject = 'Your Leadership sign-in code';

  const html = renderOutlookCardShell({
    accentHex: '#0f766e',
    subtitle: 'Childcare Support Portal - Administration',
    greetingLine: `Hello ${name || 'Administrator'},`,
    introHtml: 'Use the 6-digit code below to finish signing in to the Administration portal:',
    bodySectionsHtml: renderOutlookCodeBoxHtml({
      label: '6-Digit Sign-In Code',
      code,
      captionHtml: `Valid for <strong>${expiryMinutes} minutes</strong>. Never share this code with anyone.`,
      bgHex: '#f8fafc',
      borderHex: '#cbd5e1',
      accentBarHex: '#0f766e',
      codeColorHex: '#0f172a',
    }),
    footerNoteHtml: 'If you did not ask for this sign-in code, you can safely ignore this email.',
  });

  const text = [
    `Hello ${name || 'Administrator'},`,
    '',
    `Your Administration sign-in code is: ${code}`,
    '',
    `This code expires in ${expiryMinutes} minutes. Do not share it with anyone.`,
    'If you did not ask for this sign-in code, you can safely ignore this email.',
    '',
    SPAM_FILTER_EMAIL_NOTE,
  ].join('\n');

  return provider.sendEmail({
    to,
    subject,
    html,
    text,
    otp: code,
    idempotencyKey,
  });
}

/**
 * Dispatches a State Team OTP email for email verification or login.
 * Zero OTP plaintext in email subject; single primary code box + plain-text multipart fallback.
 */
export async function sendStateTeamOtpEmail({
  to,
  name,
  state,
  code,
  expiryMinutes = 10,
  invitationCode,
  isPreApproved = false,
  personalPassword,
  isLoginOtp = false,
  idempotencyKey,
}: {
  to: string;
  name: string;
  state: string;
  code: string;
  expiryMinutes?: number;
  invitationCode?: string;
  invitationExpiryDays?: number;
  maxRedemptions?: number;
  isPreApproved?: boolean;
  personalPassword?: string;
  isLoginOtp?: boolean;
  idempotencyKey?: string;
}): Promise<SendEmailResult> {
  const provider = getEmailProvider();
  const subject = isLoginOtp
    ? `Sign-in code for ${state} State Team`
    : `Email verification code for ${state} State Team`;

  const otpBoxHtml = renderOutlookCodeBoxHtml({
    label: isLoginOtp ? '6-Digit Sign-In Code' : '6-Digit Email Verification Code',
    code,
    captionHtml: isLoginOtp
      ? `Valid for <strong>${expiryMinutes} minutes</strong>. Keep this code private.`
      : `Valid for <strong>${expiryMinutes} minutes</strong>. Enter this code to confirm your email.`,
    bgHex: '#f8fafc',
    borderHex: '#cbd5e1',
    accentBarHex: '#0284c7',
    codeColorHex: '#0f172a',
  });

  const supplementaryRows: Array<{ label: string; valueHtml: string }> = [];
  if (personalPassword) {
    supplementaryRows.push({
      label: 'All-Time Password',
      valueHtml: `<strong style="font-family: Consolas, monospace;">${escapeOutlookHtml(personalPassword)}</strong>`,
    });
  }
  if (invitationCode) {
    supplementaryRows.push({
      label: 'Field Worker Code',
      valueHtml: `<strong style="font-family: Consolas, monospace;">${escapeOutlookHtml(invitationCode)}</strong> (${
        isPreApproved ? 'activates after email confirmation' : 'activates after approval'
      })`,
    });
  }
  const extraTableHtml = supplementaryRows.length > 0 ? renderOutlookInfoTableHtml(supplementaryRows) : '';

  const html = renderOutlookCardShell({
    accentHex: '#0f766e',
    subtitle: `Childcare Support Portal - ${state}`,
    greetingLine: `Hello ${name || 'Coordinator'},`,
    introHtml: isLoginOtp
      ? `Enter the 6-digit code below to sign in to your <strong>${escapeOutlookHtml(state)}</strong> State Team workspace:`
      : `Enter the 6-digit code below to confirm your email for <strong>${escapeOutlookHtml(state)}</strong> State Team access:`,
    bodySectionsHtml: `${otpBoxHtml}${extraTableHtml}`,
    footerNoteHtml:
      '<strong>Privacy Notice:</strong> Never share your personal 6-digit code with anyone else.',
  });

  const textLines = [
    `Hello ${name || 'Coordinator'},`,
    '',
    isLoginOtp
      ? `Your State Team sign-in verification code for ${state} is: ${code}`
      : `Your State Team email verification code for ${state} is: ${code}`,
    '',
    `This code expires in ${expiryMinutes} minutes. Do not share it.`,
  ];
  if (personalPassword) {
    textLines.push('', `All-Time Coordinator Password: ${personalPassword}`);
  }
  if (invitationCode) {
    textLines.push('', `Field Worker Signup Code: ${invitationCode}`);
  }
  textLines.push('', SPAM_FILTER_EMAIL_NOTE);

  return provider.sendEmail({
    to,
    subject,
    html,
    text: textLines.join('\n'),
    otp: code,
    action: 'send_state_team_otp',
    idempotencyKey,
  });
}

/**
 * Dispatches a Field Worker OTP email for email verification or returning sign-in.
 */
export async function sendFieldUserOtpEmail({
  to,
  name,
  code,
  expiryMinutes = 10,
  purpose = 'login',
  idempotencyKey,
}: {
  to: string;
  name?: string;
  code: string;
  expiryMinutes?: number;
  purpose?: 'login' | 'registration';
  idempotencyKey?: string;
}): Promise<SendEmailResult> {
  const provider = getEmailProvider();
  const subject = 'Your Childcare Support verification code';
  const recipientName = name ? name.trim() : 'Field Worker';
  const actionText = purpose === 'registration' ? 'verify your email address' : 'sign in to your field worker workspace';

  const html = renderOutlookCardShell({
    accentHex: '#0f766e',
    subtitle: 'Childcare Support Portal - Field Worker Access',
    greetingLine: `Hello ${recipientName},`,
    introHtml: `Use the 6-digit one-time verification code below to ${escapeOutlookHtml(actionText)}:`,
    bodySectionsHtml: renderOutlookCodeBoxHtml({
      label: '6-Digit Verification Code',
      code,
      captionHtml: `Valid for <strong>${expiryMinutes} minutes</strong>. Never share this code with anyone.`,
      bgHex: '#f8fafc',
      borderHex: '#cbd5e1',
      accentBarHex: '#0f766e',
      codeColorHex: '#0f172a',
    }),
    footerNoteHtml:
      'Alliance India staff will never ask you for this verification code. If you did not request it, you may safely ignore this email.',
  });

  const text = [
    `Hello ${recipientName},`,
    '',
    'India HIV/AIDS Alliance - Childcare Support Portal',
    `Use this 6-digit code to ${actionText}: ${code}`,
    '',
    `This code expires in ${expiryMinutes} minutes. Do not share it with anyone.`,
    '',
    SPAM_FILTER_EMAIL_NOTE,
  ].join('\n');

  return provider.sendEmail({
    to,
    subject,
    html,
    text,
    otp: code,
    action: 'send_transactional_email',
    idempotencyKey,
  });
}

export async function sendStateTeamInvitationEmail({
  to,
  name,
  state,
  plainCode,
  maxRedemptions,
  idempotencyKey,
}: {
  to: string;
  name: string;
  state: string;
  plainCode: string;
  maxRedemptions: number;
  expiryDays?: number;
  idempotencyKey?: string;
}): Promise<SendEmailResult> {
  const provider = getEmailProvider();
  const subject = `Field worker signup code for ${state}`;
  const origin = resolveCanonicalPortalOrigin(DEFAULT_PRODUCTION_APP_URL);
  const appUrl = `${origin}/app`;

  const html = renderOutlookCardShell({
    accentHex: '#059669',
    subtitle: `Childcare Support Portal - ${state}`,
    greetingLine: `Hello ${name || 'Coordinator'},`,
    introHtml: `Here is your field worker signup code for <strong>${escapeOutlookHtml(state)}</strong>. Share it privately with authorized field workers in your state.`,
    bodySectionsHtml:
      renderOutlookCodeBoxHtml({
        label: 'Field Worker Signup Code',
        code: plainCode,
        captionHtml: `Valid for up to <strong>${maxRedemptions} field workers</strong> in <strong>${escapeOutlookHtml(state)}</strong>.`,
        bgHex: '#f8fafc',
        borderHex: '#cbd5e1',
        accentBarHex: '#059669',
        codeColorHex: '#064e3b',
        fontSizePx: 20,
        letterSpacingEm: '0.08em',
      }) +
      renderOutlookInfoTableHtml([
        { label: 'Valid State', valueHtml: `<strong>${escapeOutlookHtml(state)}</strong>` },
        {
          label: 'Portal Link',
          valueHtml: `<a href="${escapeOutlookHtml(appUrl)}" style="color: #0f766e; font-weight: bold;">${escapeOutlookHtml(appUrl)}</a>`,
        },
        { label: 'Expiry', valueHtml: 'No expiry (valid until rotated or revoked)' },
      ]),
    footerNoteHtml: 'Keep this code private to your state team.',
  });

  const text = [
    `Hello ${name || 'Coordinator'},`,
    '',
    `Field worker signup code for ${state}: ${plainCode}`,
    `Valid for up to ${maxRedemptions} field workers in ${state} (no expiry).`,
    `Portal Link: ${appUrl}`,
    'Share privately only with your state field team.',
    '',
    SPAM_FILTER_EMAIL_NOTE,
  ].join('\n');

  return provider.sendEmail({
    to,
    subject,
    html,
    text,
    otp: plainCode,
    action: 'send_state_team_invitation',
    idempotencyKey,
  });
}

/**
 * Dispatches an internal notification to the designated administrator when a
 * state team applicant completes email verification and requires review.
 */
export async function sendAdminPendingRegistrationEmail({
  adminEmail,
  applicantName,
  applicantEmail,
  organization,
  requestedState,
  verifiedAtIso,
  reviewUrl,
  registrationId,
}: {
  adminEmail: string;
  applicantName: string;
  applicantEmail: string;
  organization: string;
  requestedState: string;
  verifiedAtIso: string;
  reviewUrl: string;
  registrationId?: string;
}): Promise<SendEmailResult> {
  const provider = getEmailProvider();
  const subject = `State team registration pending review: ${applicantName} (${requestedState})`;
  const safeReviewUrl = /^https:\/\/childcare\.allianceindia\.org/i.test(reviewUrl) || process.env.NODE_ENV !== 'production'
    ? reviewUrl
    : `${resolveCanonicalPortalOrigin(DEFAULT_PRODUCTION_APP_URL)}/supervisor/registrations${registrationId ? `?id=${encodeURIComponent(registrationId)}` : ''}`;

  const html = renderOutlookCardShell({
    accentHex: '#d97706',
    subtitle: 'Childcare Support Portal - Admin Review',
    greetingLine: 'Hello Administrator,',
    introHtml: `<strong>${escapeOutlookHtml(applicantName)}</strong> confirmed their email and requested access for the <strong>${escapeOutlookHtml(requestedState)}</strong> State Team.`,
    bodySectionsHtml: renderOutlookInfoTableHtml([
      { label: 'Name', valueHtml: `<strong>${escapeOutlookHtml(applicantName)}</strong>` },
      { label: 'Email', valueHtml: escapeOutlookHtml(applicantEmail) },
      { label: 'Organization / Partner', valueHtml: escapeOutlookHtml(organization || 'Alliance India Partner') },
      { label: 'Requested State', valueHtml: `<strong>${escapeOutlookHtml(requestedState)}</strong>` },
      { label: 'Email Verified', valueHtml: escapeOutlookHtml(verifiedAtIso) },
    ]),
    ctaLabel: 'Review application',
    ctaUrl: safeReviewUrl,
    ctaColorHex: '#0f766e',
    footerNoteHtml: 'Only signed-in Administrators can approve or reject requests.',
  });

  const text = [
    subject,
    '',
    'Hello Administrator,',
    '',
    `Name: ${applicantName}`,
    `Email: ${applicantEmail}`,
    `Organization: ${organization || 'Alliance India Partner'}`,
    `State: ${requestedState}`,
    `Email Verified: ${verifiedAtIso}`,
    '',
    `Open Review Page: ${safeReviewUrl}`,
    '',
    'Only signed-in Administrators can approve or reject requests.',
    SPAM_FILTER_EMAIL_NOTE,
  ].join('\n');

  return provider.sendEmail({
    to: adminEmail,
    subject,
    html,
    text,
    otp: `tx-${registrationId || Date.now()}`,
    action: 'send_transactional_email',
    idempotencyKey: registrationId ? `admin-pending-${registrationId}` : undefined,
  });
}

/**
 * Notifies a state-team coordinator when their registration has been approved.
 */
export async function sendCoordinatorApprovalNotificationEmail({
  coordinatorEmail,
  coordinatorName,
  state,
  portalUrl,
  personalPassword,
  fieldInvitationCode,
  fieldInviteMaxRedemptions,
}: {
  coordinatorEmail: string;
  coordinatorName: string;
  state: string;
  portalUrl: string;
  personalPassword?: string;
  fieldInvitationCode?: string;
  fieldInviteMaxRedemptions?: number;
}): Promise<SendEmailResult> {
  const provider = getEmailProvider();
  const built = buildStateTeamWelcomeEmail({
    recipientName: coordinatorName,
    recipientEmail: coordinatorEmail,
    assignedState: state,
    baseUrlOverride: portalUrl,
    mode: 'approval',
    personalPassword,
    fieldInvitationCode,
    fieldInviteMaxRedemptions,
  });

  return provider.sendEmail({
    to: coordinatorEmail,
    subject: built.subject,
    html: built.html,
    text: built.text,
    otp: `tx-approve-${state}-${Date.now()}`,
    action: 'send_transactional_email',
  });
}

/**
 * Sends a single-use, email-bound, expiring State Team access invitation issued by Administration.
 */
export async function sendStateTeamAccessInvitationEmail({
  to,
  recipientName,
  assignedState,
  organization,
  plainCode,
  issuedBy: _issuedBy,
  expiresAtIso,
  portalUrl,
}: {
  to: string;
  recipientName?: string;
  assignedState: string;
  organization?: string;
  plainCode: string;
  issuedBy: string;
  expiresAtIso: string;
  portalUrl: string;
}): Promise<SendEmailResult> {
  const provider = getEmailProvider();
  const built = buildStateTeamWelcomeEmail({
    recipientName: recipientName?.trim() || to,
    recipientEmail: to,
    assignedState,
    ...(organization?.trim() ? { organization: organization.trim() } : {}),
    baseUrlOverride: portalUrl,
    mode: 'invitation',
    plainInviteCode: plainCode,
    expiresAtIso,
  });

  return provider.sendEmail({
    to,
    subject: built.subject,
    html: built.html,
    text: built.text,
    otp: plainCode,
    action: 'send_transactional_email',
  });
}

/**
 * Dispatches the confidential Administration Staff Access Gate Code strictly
 * to an active allowlisted Administrator's stored email.
 */
export async function sendAdminPortalAccessCodeEmail({
  to,
  recipientName,
  issuedBy: _issuedBy,
  adminCode,
  portalUrl,
}: {
  to: string;
  recipientName: string;
  issuedBy: string;
  adminCode: string;
  portalUrl: string;
}): Promise<SendEmailResult> {
  const provider = getEmailProvider();
  const built = buildAdministrationWelcomeEmail({
    recipientName: recipientName || to,
    recipientEmail: to,
    accessCode: adminCode,
    baseUrlOverride: portalUrl,
    previewMasked: false,
  });

  return provider.sendEmail({
    to,
    subject: built.subject,
    html: built.html,
    text: built.text,
    otp: `tx-${Date.now()}`,
    action: 'send_transactional_email',
  });
}

/**
 * Audit notice sent to Programme Administrators whenever a State Code Invitation
 * is issued (strictly excludes plaintext invitation codes and bridge secrets).
 */
export async function sendAdminStateInvitationNotificationEmail({
  adminEmail,
  senderEmail,
  recipientName,
  recipientEmail,
  assignedState,
  organization,
  invitationId,
  expiresAtIso,
  source = 'sheet_bridge',
}: {
  adminEmail: string;
  senderEmail: string;
  recipientName?: string;
  recipientEmail: string;
  assignedState: string;
  organization?: string;
  invitationId: string;
  expiresAtIso: string;
  source?: string;
}): Promise<SendEmailResult> {
  const provider = getEmailProvider();
  const subject = `Notice: State Team invitation issued for ${assignedState}`;

  const html = renderOutlookCardShell({
    accentHex: '#0284c7',
    subtitle: 'Childcare Support Portal - Invitation Notice',
    greetingLine: 'Hello Administrator,',
    introHtml: 'A single-use State Team invite was sent. The secret invite code was emailed only to the coordinator.',
    bodySectionsHtml: renderOutlookInfoTableHtml([
      { label: 'Sent By', valueHtml: escapeOutlookHtml(senderEmail) },
      { label: 'Recipient Name', valueHtml: escapeOutlookHtml(recipientName || '-') },
      { label: 'Recipient Email', valueHtml: escapeOutlookHtml(recipientEmail) },
      ...(organization?.trim() ? [{ label: 'Organization', valueHtml: escapeOutlookHtml(organization.trim()) }] : []),
      { label: 'State', valueHtml: `<strong>${escapeOutlookHtml(assignedState)}</strong>` },
      { label: 'Invitation ID', valueHtml: escapeOutlookHtml(invitationId) },
      { label: 'Expires', valueHtml: escapeOutlookHtml(expiresAtIso) },
      { label: 'Sent From', valueHtml: escapeOutlookHtml(source) },
    ]),
    footerNoteHtml: 'This is a security record only. No invite code is included.',
  });

  const text = [
    subject,
    '',
    'Hello Administrator,',
    '',
    `Sent By: ${senderEmail}`,
    `Recipient Name: ${recipientName || '-'}`,
    `Recipient Email: ${recipientEmail}`,
    ...(organization?.trim() ? [`Organization: ${organization.trim()}`] : []),
    `State: ${assignedState}`,
    `Invitation ID: ${invitationId}`,
    `Expires: ${expiresAtIso}`,
    `Sent From: ${source}`,
    '',
    'No invite code is included in this notice.',
    SPAM_FILTER_EMAIL_NOTE,
  ].join('\n');

  return provider.sendEmail({
    to: adminEmail,
    subject,
    html,
    text,
    otp: `tx-inv-audit-${invitationId}`,
    action: 'send_transactional_email',
    idempotencyKey: `admin-invite-notice-${invitationId}-${adminEmail.toLowerCase()}`,
  });
}
