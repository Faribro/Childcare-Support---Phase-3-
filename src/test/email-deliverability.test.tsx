import React from 'react';
import fs from 'fs';
import path from 'path';
import vm from 'vm';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
    prefetch: vi.fn(),
  }),
  usePathname: () => '/',
  useSearchParams: () => new URLSearchParams(),
}));
import {
  AppsScriptEmailProvider,
  MockEmailStore,
  SPAM_FILTER_EMAIL_NOTE,
  DEFAULT_EMAIL_SENDER_NAME,
  sendLeadershipOtpEmail,
  sendStateTeamOtpEmail,
  sendFieldUserOtpEmail,
  sendStateTeamInvitationEmail,
  sendAdminPendingRegistrationEmail,
  sendAdminStateInvitationNotificationEmail,
  resolveReplyToEmail,
} from '@/lib/server/emailProvider';
import {
  buildAdministrationWelcomeEmail,
  buildStateTeamWelcomeEmail,
  buildChildApprovalBankingFollowupEmail,
  resolveCanonicalPortalOrigin,
} from '@/lib/server/welcomeEmailTemplates';
import { htmlToPlainText } from '@/lib/server/outlookEmailLayout';
import { StateTeamAuthFlow } from '@/components/auth/StateTeamAuthFlow';
import { WelcomeKiteOnboardingModal } from '@/components/auth/WelcomeKiteOnboardingModal';
import { LeadershipOtpFlow } from '@/components/auth/LeadershipOtpFlow';

function extractHrefUrls(html: string): string[] {
  const urls: string[] = [];
  const regex = /href\s*=\s*"([^"]+)"/gi;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(html)) !== null) {
    urls.push(match[1]);
  }
  return urls;
}

describe('Email Deliverability & Spam-Reduction Safeguards', () => {
  const originalEnv = { ...process.env };
  const originalFetch = global.fetch;

  beforeEach(() => {
    MockEmailStore.clear();
    process.env = { ...originalEnv };
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    global.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('1-4. All transactional emails use plain subjects, multipart text+html, <=2 production links, zero hidden text, and spam-check note', async () => {
    (process.env as Record<string, string>).NODE_ENV = 'test';
    delete process.env.EMAIL_PROVIDER;
    delete process.env.SMTP_HOST;
    delete process.env.RESEND_API_KEY;

    await sendLeadershipOtpEmail({ to: 'admin@allianceindia.org', name: 'Admin', code: '123456' });
    await sendStateTeamOtpEmail({ to: 'st@allianceindia.org', name: 'State Lead', state: 'Maharashtra', code: '654321', isLoginOtp: true });
    await sendFieldUserOtpEmail({ to: 'fw@allianceindia.org', name: 'Field Worker', code: '112233', purpose: 'registration' });
    await sendStateTeamInvitationEmail({ to: 'st@allianceindia.org', name: 'State Lead', state: 'Maharashtra', plainCode: 'ALN-MH-2345-6789', maxRedemptions: 50 });
    await sendAdminPendingRegistrationEmail({
      adminEmail: 'admin@allianceindia.org',
      applicantName: 'Asha Devi',
      applicantEmail: 'asha@example.org',
      organization: 'Partner NGO',
      requestedState: 'Maharashtra',
      verifiedAtIso: '2026-12-07T06:00:00Z',
      reviewUrl: 'https://childcare.allianceindia.org/supervisor/registrations?id=reg-1',
      registrationId: 'reg-1',
    });
    await sendAdminStateInvitationNotificationEmail({
      adminEmail: 'admin@allianceindia.org',
      senderEmail: 'admin@allianceindia.org',
      recipientName: 'State Lead',
      recipientEmail: 'st@allianceindia.org',
      assignedState: 'Maharashtra',
      invitationId: 'inv-1',
      expiresAtIso: '2026-12-10T00:00:00Z',
    });

    const dispatched = MockEmailStore.getAll();
    expect(dispatched).toHaveLength(6);

    const builderEmails = [
      buildAdministrationWelcomeEmail({
        recipientName: 'Admin',
        recipientEmail: 'admin@allianceindia.org',
        accessCode: '132',
        baseUrlOverride: 'https://childcare.allianceindia.org',
      }),
      buildStateTeamWelcomeEmail({
        recipientName: 'Coordinator',
        recipientEmail: 'st@allianceindia.org',
        assignedState: 'Maharashtra',
        mode: 'approval',
        personalPassword: 'CSC-AB23-CD45',
        fieldInvitationCode: 'ALN-MH-2345-6789',
        baseUrlOverride: 'https://childcare.allianceindia.org',
      }),
      buildStateTeamWelcomeEmail({
        recipientName: 'Coordinator',
        recipientEmail: 'st@allianceindia.org',
        assignedState: 'Maharashtra',
        mode: 'invitation',
        plainInviteCode: 'ALN-MH-9876-5432',
        baseUrlOverride: 'https://childcare.allianceindia.org',
      }),
      buildChildApprovalBankingFollowupEmail({
        recipientRole: 'STATE_TEAM',
        recipientName: 'Coordinator',
        recipientEmail: 'st@allianceindia.org',
        childReference: 'MH-PUN-001',
        stateName: 'Maharashtra',
        baseUrlOverride: 'https://childcare.allianceindia.org',
      }),
    ];

    for (const msg of [...dispatched, ...builderEmails]) {
      expect(msg.subject).not.toMatch(/ACTION REQUIRED|URGENT|CONFIDENTIAL|FREE|CLICK HERE|YOU ARE INVITED/i);
      expect(msg.text.trim().length).toBeGreaterThan(20);
      expect(msg.text).toContain(SPAM_FILTER_EMAIL_NOTE);
      expect(htmlToPlainText(msg.html)).toContain(SPAM_FILTER_EMAIL_NOTE);
      expect(msg.html).not.toMatch(/display:\s*none/i);
      expect(msg.html).not.toContain('&zwnj;');
      expect(msg.html).not.toContain('v:roundrect');

      const hrefs = extractHrefUrls(msg.html);
      expect(hrefs.length).toBeLessThanOrEqual(2);
      for (const href of hrefs) {
        expect(href).toMatch(/^https:\/\/childcare\.allianceindia\.org(\/|$)/);
      }
    }

    // URL shorteners and non-production hosts are rejected in production origin resolution
    (process.env as Record<string, string>).NODE_ENV = 'production';
    expect(resolveCanonicalPortalOrigin('https://bit.ly/short')).toBe('https://childcare.allianceindia.org');
    expect(resolveCanonicalPortalOrigin('https://preview-123.a.run.app')).toBe('https://childcare.allianceindia.org');
  });

  it('5. Renders spam check notice across OTP & registration screens and enforces 60s resend timer on StateTeamAuthFlow', async () => {
    const fetchMock = vi.fn(async (url: any) => {
      const target = String(url);
      if (target.includes('/api/auth/state-team/login-otp/request')) {
        return new Response(
          JSON.stringify({ status: 'success', message: 'One-time sign-in code sent.' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ status: 'success', data: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });
    global.fetch = fetchMock as typeof fetch;

    render(<StateTeamAuthFlow lockedState="Maharashtra" lockedStateCode="147" />);
    expect(screen.getAllByText(new RegExp("Can't find this email\\? Check your spam or junk folder", 'i')).length).toBeGreaterThan(0);

    fireEvent.change(screen.getByPlaceholderText('coordinator@allianceindia.org'), {
      target: { value: 'coord@allianceindia.org' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Sign in with email OTP/i, type: 'submit' } as any));

    await waitFor(() => {
      expect(screen.getByText(/Resend in \d+s/i)).toBeTruthy();
    });
    expect(screen.getByText(/Resend in 60s|Resend in 59s/i)).toBeTruthy();
    expect(screen.getByText(SPAM_FILTER_EMAIL_NOTE)).toBeTruthy();
  });

  it('5b. Field worker and leadership OTP screens display canonical spam folder guidance', async () => {
    global.fetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          status: 'success',
          data: {
            emailAuthEnabled: true,
            authMode: 'email_only',
            leaders: [{ id: 'l1', name: 'Admin One', email: 'admin1@allianceindia.org' }],
          },
        }),
        {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }
      )
    ) as typeof fetch;

    const { unmount } = render(<WelcomeKiteOnboardingModal isOpen={true} onClose={vi.fn()} />);
    expect(screen.getByText(new RegExp("Check your spam or junk folder and mark it Not spam", 'i'))).toBeTruthy();
    unmount();

    render(
      <LeadershipOtpFlow
        isModal={false}
        initialProfiles={[{ id: 'l1', name: 'Admin One', email: 'admin1@allianceindia.org' }]}
      />
    );
    await waitFor(() => {
      expect(screen.getByText(SPAM_FILTER_EMAIL_NOTE)).toBeTruthy();
    });
  });

  it('6-8. AppsScriptEmailProvider & GAS MailApp dispatcher set senderName, Reply-To, prevent duplicate sends, and surface quota threshold errors', async () => {
    process.env.ADMIN_NOTIFICATION_EMAIL = 'ops@allianceindia.org';
    expect(resolveReplyToEmail()).toBe('ops@allianceindia.org');

    let fetchCount = 0;
    global.fetch = vi.fn(async (_url: any, init?: RequestInit) => {
      fetchCount++;
      const payload = JSON.parse(String(init?.body || '{}'));
      expect(payload.senderName).toBe(DEFAULT_EMAIL_SENDER_NAME);
      expect(payload.replyTo).toBe('ops@allianceindia.org');
      expect(payload.text).toContain(SPAM_FILTER_EMAIL_NOTE);
      expect(payload.idempotencyKey).toBe('idem-fixed-key-001');

      return new Response(
        JSON.stringify({ success: true, messageId: 'gas-otp-999', remainingDailyQuota: 72 }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;

    const provider = new AppsScriptEmailProvider(
      'https://script.google.com/macros/s/mock-deploy/exec',
      'secret-32-chars-minimum-length-ok'
    );

    const r1 = await provider.sendEmail({
      to: 'worker@allianceindia.org',
      subject: 'Your Childcare Support verification code',
      html: '<p>Code: 445566</p>',
      text: 'Code: 445566',
      otp: '445566',
      action: 'send_transactional_email',
      idempotencyKey: 'idem-fixed-key-001',
    });
    const r2 = await provider.sendEmail({
      to: 'worker@allianceindia.org',
      subject: 'Your Childcare Support verification code',
      html: '<p>Code: 445566</p>',
      text: 'Code: 445566',
      otp: '445566',
      action: 'send_transactional_email',
      idempotencyKey: 'idem-fixed-key-001',
    });

    expect(fetchCount).toBe(1);
    expect(r1.success).toBe(true);
    expect(r2.duplicateSuppressed).toBe(true);
    expect(r1.remainingDailyQuota).toBe(72);

    // GAS sandbox simulation for MailApp replyTo, multipart, quota logging, and dedup
    const codeJs = fs.readFileSync(path.join(process.cwd(), 'gas', 'Code.js'), 'utf8');
    const sentMailCalls: any[] = [];
    const logs: string[] = [];
    const memCache = new Map<string, string>();
    let mockQuota = 25;

    const sandbox: Record<string, any> = {
      SpreadsheetApp: { getActiveSpreadsheet: () => null },
      PropertiesService: {
        getScriptProperties: () => ({
          getProperty: (k: string) =>
            k === 'EMAIL_DISPATCH_ENABLED'
              ? 'true'
              : k === 'DISPATCH_SECRET'
                ? 'secret-32-chars-ok-123456789012'
                : null,
        }),
      },
      CacheService: {
        getScriptCache: () => ({
          get: (k: string) => memCache.get(k) || null,
          put: (k: string, v: string) => memCache.set(k, v),
        }),
      },
      LockService: {
        getScriptLock: () => ({ tryLock: () => true, releaseLock: () => {} }),
      },
      MailApp: {
        getRemainingDailyQuota: () => mockQuota,
        sendEmail: (opts: any) => {
          sentMailCalls.push(opts);
          mockQuota = Math.max(0, mockQuota - 1);
        },
      },
      Logger: {
        log: (msg: string) => logs.push(String(msg)),
      },
      ContentService: {
        MimeType: { JSON: 'application/json' },
        createTextOutput: (txt: string) => ({ getContent: () => txt, setMimeType: () => ({ getContent: () => txt }) }),
      },
      Utilities: {
        getUuid: () => 'uuid-test',
        Charset: { UTF_8: 'UTF-8' },
        DigestAlgorithm: { SHA_256: 'SHA_256' },
        computeDigest: (_alg: any, input: string) =>
          Array.from(Buffer.from(input, 'utf8')).map((b) => (b > 127 ? b - 256 : b)),
      },
    };
    vm.createContext(sandbox);
    vm.runInContext(codeJs, sandbox);

    const payload = {
      action: 'send_transactional_email',
      secret: 'secret-32-chars-ok-123456789012',
      recipient: 'worker@example.org',
      otp: '778899',
      idempotencyKey: 'req-abc-123',
      subject: 'Your Childcare Support verification code',
      html: '<p>Code: 778899</p>',
    };

    const gasRes1 = JSON.parse(sandbox.doPost({ postData: { contents: JSON.stringify(payload) } }).getContent());
    const gasRes2 = JSON.parse(sandbox.doPost({ postData: { contents: JSON.stringify(payload) } }).getContent());

    expect(gasRes1.success).toBe(true);
    expect(gasRes1.remainingDailyQuota).toBe(24);
    expect(gasRes1.senderName).toBe('Alliance Childcare Support');
    expect(gasRes2.success).toBe(true);
    expect(gasRes2.isDuplicate).toBe(true);
    expect(sentMailCalls).toHaveLength(1);
    expect(sentMailCalls[0].name).toBe('Alliance Childcare Support');
    expect(sentMailCalls[0].replyTo).toBe('support@allianceindia.org');
    expect(sentMailCalls[0].body).toContain(SPAM_FILTER_EMAIL_NOTE);
    expect(sentMailCalls[0].htmlBody).toContain('778899');
    expect(logs.some((l) => l.includes('[EMAIL_QUOTA]') && l.includes('quotaAfter=24'))).toBe(true);

    // Below safe threshold (<5) fails clearly instead of silent send
    mockQuota = 3;
    const quotaFail = JSON.parse(
      sandbox
        .doPost({
          postData: {
            contents: JSON.stringify({ ...payload, idempotencyKey: 'req-low-quota', otp: '111222' }),
          },
        })
        .getContent()
    );
    expect(quotaFail.success).toBe(false);
    expect(quotaFail.error).toBe('AUTH_QUOTA_DEPLETED');
    expect(quotaFail.remainingDailyQuota).toBe(3);
    expect(quotaFail.message).toMatch(/safety reserve/i);
  });
});
