import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { NextRequest } from 'next/server';
import {
  MemoryOnboardingStore,
  setOnboardingStoreForTesting,
} from '@/lib/server/onboardingStore';
import {
  MockEmailStore,
  AppsScriptEmailProvider,
} from '@/lib/server/emailProvider';
import {
  clearRegistry,
  createMockFirestore,
  setFirestoreDbForTesting,
  registerCredential,
} from '@/lib/server/credentialRegistry';
import {
  setLeaderAuthStoreForTesting,
  MemoryLeaderAuthStore,
} from '@/lib/server/leaderAuthStore';
import {
  resetLeaderIdentitiesForTesting,
  setLeaderActiveStatusForTesting,
} from '@/lib/server/leaderIdentityStore';
import { requestLeadershipAuthCode } from '@/lib/server/leaderAuthChallenge';
import { POST as sheetBridgePost } from '@/app/api/admin/state-team-invitations/sheet-bridge/route';
import { POST as registerRoute } from '@/app/api/auth/state-team/register/route';
import { POST as verifyOtpRoute } from '@/app/api/auth/state-team/verify-otp/route';
import { STATE_CATALOG } from '@/lib/constants/stateCatalog';

describe('Google Sheet State Code Invitation Bridge & Security Controls', () => {
  const originalEnv = { ...process.env };
  let store: MemoryOnboardingStore;
  let leaderAuthStore: MemoryLeaderAuthStore;

  const BRIDGE_SECRET = 'sheet-bridge-secret-only-min-32-chars!!';
  const OTHER_WEBHOOK_SECRET = 'different-webhook-secret-must-not-work!!';

  beforeEach(() => {
    process.env = { ...originalEnv };
    delete process.env.ADMIN_NOTIFICATION_EMAIL;
    delete process.env.LEADERSHIP_ALLOWLIST_JSON;
    clearRegistry();
    MockEmailStore.clear();
    store = new MemoryOnboardingStore();
    setOnboardingStoreForTesting(store);
    leaderAuthStore = new MemoryLeaderAuthStore();
    setLeaderAuthStoreForTesting(leaderAuthStore);
    setFirestoreDbForTesting(createMockFirestore());
    resetLeaderIdentitiesForTesting();

    process.env.SESSION_SECRET = 'sec-bridge-session-key-min-32-chars-ok';
    process.env.SHEET_INVITATION_BRIDGE_SECRET = BRIDGE_SECRET;
    process.env.WEBHOOK_SECRET = OTHER_WEBHOOK_SECRET;
    process.env.NEXT_PUBLIC_APP_URL = 'https://staging.example.org';
  });

  afterEach(() => {
    vi.restoreAllMocks();
    process.env = originalEnv;
    resetLeaderIdentitiesForTesting();
    setOnboardingStoreForTesting(null);
    setLeaderAuthStoreForTesting(null);
  });

  it('rejects calls without dedicated SHEET_INVITATION_BRIDGE_SECRET, rejects WEBHOOK_SECRET reuse, and fails closed if unset', async () => {
    const baseReq = (headers: Record<string, string>) =>
      new NextRequest('http://localhost:3000/api/admin/state-team-invitations/sheet-bridge', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify({
          actorEmail: 'rajiv.menon@example.org',
          recipientName: 'Asha Kale',
          recipientEmail: 'asha.kale@example.org',
          assignedState: 'Maharashtra',
        }),
      });

    // Missing header -> 401
    const resMissing = await sheetBridgePost(baseReq({}));
    expect(resMissing.status).toBe(401);

    // Reusing WEBHOOK_SECRET must fail -> 401
    const resReusedWebhook = await sheetBridgePost(
      baseReq({ 'x-invitation-bridge-secret': OTHER_WEBHOOK_SECRET })
    );
    expect(resReusedWebhook.status).toBe(401);

    // Unconfigured secret fails closed -> 503
    delete process.env.SHEET_INVITATION_BRIDGE_SECRET;
    const resUnset = await sheetBridgePost(
      baseReq({ 'x-invitation-bridge-secret': BRIDGE_SECRET })
    );
    expect(resUnset.status).toBe(503);
    expect(MockEmailStore.getAll()).toHaveLength(0);
  });

  it('rejects unauthorised or deactivated senders even when holding valid bridge secret', async () => {
    const resOutsider = await sheetBridgePost(
      new NextRequest('http://localhost:3000/api/admin/state-team-invitations/sheet-bridge', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-invitation-bridge-secret': BRIDGE_SECRET,
        },
        body: JSON.stringify({
          actorEmail: 'outsider@example.org',
          recipientName: 'Asha Kale',
          recipientEmail: 'asha.kale@example.org',
          assignedState: 'Maharashtra',
        }),
      })
    );
    expect(resOutsider.status).toBe(403);
    expect((await resOutsider.json()).code).toBe('FORBIDDEN_SENDER');
    expect(MockEmailStore.getAll()).toHaveLength(0);

    // Deactivated leader in allowlist also rejected (fatima.sheikh@example.org is inactive fixture)
    const resInactive = await sheetBridgePost(
      new NextRequest('http://localhost:3000/api/admin/state-team-invitations/sheet-bridge', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-invitation-bridge-secret': BRIDGE_SECRET,
        },
        body: JSON.stringify({
          actorEmail: 'fatima.sheikh@example.org',
          recipientName: 'Asha Kale',
          recipientEmail: 'asha.kale@example.org',
          assignedState: 'Maharashtra',
        }),
      })
    );
    expect(resInactive.status).toBe(403);
    expect(MockEmailStore.getAll()).toHaveLength(0);
  });

  it('validates recipient name, email format, and canonical 36-state catalog server-side', async () => {
    const callBridge = (payload: any) =>
      sheetBridgePost(
        new NextRequest('http://localhost:3000/api/admin/state-team-invitations/sheet-bridge', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-invitation-bridge-secret': BRIDGE_SECRET,
          },
          body: JSON.stringify({
            actorEmail: 'rajiv.menon@example.org',
            ...payload,
          }),
        })
      );

    expect(
      (
        await callBridge({
          recipientName: 'A',
          recipientEmail: 'valid@example.org',
          assignedState: 'Maharashtra',
        })
      ).status
    ).toBe(400);

    expect(
      (
        await callBridge({
          recipientName: 'Valid Name',
          recipientEmail: 'not-an-email',
          assignedState: 'Maharashtra',
        })
      ).status
    ).toBe(400);

    // Numeric LGD code or fabricated state is not an accepted state assignment unless resolved via canonical table
    expect(
      (
        await callBridge({
          recipientName: 'Valid Name',
          recipientEmail: 'valid@example.org',
          assignedState: 'Nonexistent State',
        })
      ).status
    ).toBe(400);

    expect(
      (
        await callBridge({
          recipientName: 'Valid Name',
          recipientEmail: 'valid@example.org',
          assignedState: '147',
        })
      ).status
    ).toBe(400);
    expect(MockEmailStore.getAll()).toHaveLength(0);
  });

  it('issues invite via app mechanism, alerts all active administrators, and NEVER returns plainCode to bridge caller', async () => {
    // Isolate active allowlist set cleanly for deterministic notification verification
    setLeaderActiveStatusForTesting('lead-sanjay-deshmukh', false);

    const res = await sheetBridgePost(
      new NextRequest('http://localhost:3000/api/admin/state-team-invitations/sheet-bridge', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-invitation-bridge-secret': BRIDGE_SECRET,
        },
        body: JSON.stringify({
          actorEmail: 'rajiv.menon@example.org',
          recipientName: 'Meera Joshi',
          recipientEmail: 'meera.joshi@example.org',
          assignedState: 'Lakshadweep',
        }),
      })
    );

    expect(res.status).toBe(201);
    const json = await res.json();
    const rawJsonStr = JSON.stringify(json);

    expect(json.status).toBe('success');
    expect(json.invitation.assignedState).toBe('Lakshadweep');
    expect(json.emailDispatched).toBe(true);
    expect(json.plainCode).toBeUndefined();
    expect(rawJsonStr).not.toMatch(/ALN-/);
    expect(json.adminNotifiedCount).toBeGreaterThanOrEqual(2);

    // Verify recipient received single-use email-bound code
    const recipientMail = MockEmailStore.getLastFor('meera.joshi@example.org');
    expect(recipientMail).toBeDefined();
    expect(recipientMail?.otp).toMatch(/^ALN-LD-/);
    expect(recipientMail?.text).toContain('Hello Meera Joshi');
    expect(rawJsonStr).not.toContain(recipientMail!.otp!);

    // Verify active administrators received alert without invite code or bridge secret
    const adminMail1 = MockEmailStore.getLastFor('rajiv.menon@example.org');
    const adminMail2 = MockEmailStore.getLastFor('ananya.roy@example.org');
    expect(adminMail1).toBeDefined();
    expect(adminMail2).toBeDefined();
    expect(adminMail1?.subject).toBe('Notice: State Team invitation issued for Lakshadweep');
    expect(adminMail1?.text).not.toContain(recipientMail!.otp!);
    expect(adminMail1?.text).not.toContain(BRIDGE_SECRET);
    expect(adminMail1?.text).toContain('meera.joshi@example.org');
    expect(adminMail1?.text).toContain('Lakshadweep');

    // Verify the emailed invite code actually works through standard registration + OTP signup
    const regRes = await registerRoute(
      new NextRequest('http://localhost:3000/api/auth/state-team/register', {
        method: 'POST',
        headers: { origin: 'http://localhost:3000', 'Content-Type': 'application/json' },
        body: JSON.stringify({
          firstName: 'Meera',
          lastName: 'Joshi',
          workEmail: 'meera.joshi@example.org',
          requestedState: 'Delhi', // Must be overridden by server invitation's assignedState (Lakshadweep)
          organization: 'Alliance Partner',
          invitationCode: recipientMail!.otp!,
        }),
      })
    );
    expect(regRes.status).toBe(200);
    const otpMail = MockEmailStore.getLastFor('meera.joshi@example.org');
    const verifyRes = await verifyOtpRoute(
      new NextRequest('http://localhost:3000/api/auth/state-team/verify-otp', {
        method: 'POST',
        headers: { origin: 'http://localhost:3000', 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workEmail: 'meera.joshi@example.org',
          code: otpMail!.otp!,
        }),
      })
    );
    expect(verifyRes.status).toBe(200);
    const verifyJson = await verifyRes.json();
    expect(verifyJson.registrationStatus).toBe('APPROVED');
    expect(verifyJson.data.session.allowedStates).toEqual(['Lakshadweep']);
  });

  it('rejects duplicate invitations, existing registrations, and active accounts with 409 without overwriting', async () => {
    // 1. Active duplicate invite
    const firstRes = await sheetBridgePost(
      new NextRequest('http://localhost:3000/api/admin/state-team-invitations/sheet-bridge', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-invitation-bridge-secret': BRIDGE_SECRET },
        body: JSON.stringify({
          actorEmail: 'rajiv.menon@example.org',
          recipientName: 'Dup One',
          recipientEmail: 'dup.invite@example.org',
          assignedState: 'Kerala',
        }),
      })
    );
    expect(firstRes.status).toBe(201);
    const firstJson = await firstRes.json();

    const secondRes = await sheetBridgePost(
      new NextRequest('http://localhost:3000/api/admin/state-team-invitations/sheet-bridge', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-invitation-bridge-secret': BRIDGE_SECRET },
        body: JSON.stringify({
          actorEmail: 'rajiv.menon@example.org',
          recipientName: 'Dup One Modified',
          recipientEmail: 'dup.invite@example.org',
          assignedState: 'Goa',
        }),
      })
    );
    expect(secondRes.status).toBe(409);
    const secondJson = await secondRes.json();
    expect(secondJson.code).toBe('DUPLICATE_OR_EXISTING_ACCOUNT');
    // Non-enumerating error must NOT expose prior assigned state 'Kerala'
    expect(secondJson.error).not.toMatch(/Kerala/i);
    const invites = await store.listStateTeamAccessInvitations();
    expect(invites.filter((i) => i.invitedEmail === 'dup.invite@example.org')).toHaveLength(1);
    expect(invites[0].id).toBe(firstJson.invitation.id);
    expect(invites[0].assignedState).toBe('Kerala');

    // 2. Existing registration without invite
    await store.createStateTeamRegistration({
      firstName: 'Existing',
      lastName: 'Reg',
      workEmail: 'existing.reg@example.org',
      requestedState: 'Odisha',
      organization: 'Partner',
      autoApprove: false,
    });
    const regDupRes = await sheetBridgePost(
      new NextRequest('http://localhost:3000/api/admin/state-team-invitations/sheet-bridge', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-invitation-bridge-secret': BRIDGE_SECRET },
        body: JSON.stringify({
          actorEmail: 'rajiv.menon@example.org',
          recipientName: 'Existing Reg',
          recipientEmail: 'existing.reg@example.org',
          assignedState: 'Assam',
        }),
      })
    );
    expect(regDupRes.status).toBe(409);
    expect((await store.getStateTeamRegistrationByEmail('existing.reg@example.org'))?.requestedState).toBe('Odisha');

    // 3. Existing active credential
    registerCredential({
      id: 'cred-active-1',
      accessIdentifier: 'active.staff@example.org',
      displayName: 'Active Staff',
      credentialKind: 'STATE_EVALUATION',
      stateCode: 'TN',
      programmeScope: ['alliance-childcare-phase3'],
      passwordHash: '$argon2id$v=19$m=65536,t=3,p=1$mock$mock',
      credentialVersion: 1,
      isActive: true,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    const activeCredRes = await sheetBridgePost(
      new NextRequest('http://localhost:3000/api/admin/state-team-invitations/sheet-bridge', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-invitation-bridge-secret': BRIDGE_SECRET },
        body: JSON.stringify({
          actorEmail: 'rajiv.menon@example.org',
          recipientName: 'Active Staff',
          recipientEmail: 'active.staff@example.org',
          assignedState: 'Bihar',
        }),
      })
    );
    expect(activeCredRes.status).toBe(409);
  });

  it('enforces per-actor and per-recipient sliding window rate limits (429)', async () => {
    for (let i = 0; i < 10; i++) {
      const res = await sheetBridgePost(
        new NextRequest('http://localhost:3000/api/admin/state-team-invitations/sheet-bridge', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-invitation-bridge-secret': BRIDGE_SECRET },
          body: JSON.stringify({
            actorEmail: 'rajiv.menon@example.org',
            recipientName: `Person ${i}`,
            recipientEmail: `person.${i}@example.org`,
            assignedState: STATE_CATALOG[i % STATE_CATALOG.length].canonicalName,
          }),
        })
      );
      expect(res.status).toBe(201);
    }

    const eleventhRes = await sheetBridgePost(
      new NextRequest('http://localhost:3000/api/admin/state-team-invitations/sheet-bridge', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-invitation-bridge-secret': BRIDGE_SECRET },
        body: JSON.stringify({
          actorEmail: 'rajiv.menon@example.org',
          recipientName: 'Person 11',
          recipientEmail: 'person.11@example.org',
          assignedState: 'Gujarat',
        }),
      })
    );
    expect(eleventhRes.status).toBe(429);
    expect(eleventhRes.headers.get('Retry-After')).toBeDefined();
  });

  it('propagates remainingDailyQuota from AppsScriptEmailProvider when Apps Script reports quota', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({ success: true, remainingDailyQuota: 1487 }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    const provider = new AppsScriptEmailProvider(
      'https://script.google.com/macros/s/MOCK_DEPLOY/exec',
      'mock-dispatch-secret-32-chars-ok'
    );
    const res = await provider.sendEmail({
      to: 'recipient@example.org',
      subject: 'Invite',
      html: '<p>Test</p>',
      text: 'Test',
      otp: 'ALN-MH-2345-6789',
      action: 'send_transactional_email',
    });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(res.success).toBe(true);
    expect(res.remainingDailyQuota).toBe(1487);
  });

  it('revokes orphaned invitation if email dispatch fails in sheet-bridge so retry is not blocked', async () => {
    process.env.EMAIL_PROVIDER = 'apps_script';
    process.env.APPS_SCRIPT_WEBAPP_URL = 'https://script.google.com/macros/s/MOCK_DEPLOY/exec';
    process.env.APPS_SCRIPT_DISPATCH_SECRET = 'mock-dispatch-secret-32-chars-ok';

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ success: false, error: 'AUTH_QUOTA_DEPLETED' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );

    const failRes = await sheetBridgePost(
      new NextRequest('http://localhost:3000/api/admin/state-team-invitations/sheet-bridge', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-invitation-bridge-secret': BRIDGE_SECRET },
        body: JSON.stringify({
          actorEmail: 'rajiv.menon@example.org',
          recipientName: 'Retry Candidate',
          recipientEmail: 'retry.candidate@example.org',
          assignedState: 'Assam',
        }),
      })
    );
    expect(failRes.status).toBe(502);
    expect((await failRes.json()).code).toBe('EMAIL_DISPATCH_FAILED');

    const storedAfterFail = await store.listStateTeamAccessInvitations();
    const failedInvite = storedAfterFail.find((i) => i.invitedEmail === 'retry.candidate@example.org');
    expect(failedInvite?.status).toBe('REVOKED');

    // Subsequent retry after email gateway recovery succeeds (not blocked by 409)
    delete process.env.EMAIL_PROVIDER;
    const retryRes = await sheetBridgePost(
      new NextRequest('http://localhost:3000/api/admin/state-team-invitations/sheet-bridge', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-invitation-bridge-secret': BRIDGE_SECRET },
        body: JSON.stringify({
          actorEmail: 'rajiv.menon@example.org',
          recipientName: 'Retry Candidate',
          recipientEmail: 'retry.candidate@example.org',
          assignedState: 'Assam',
        }),
      })
    );
    expect(retryRes.status).toBe(201);
  });

  it('equalises response floor on leadership OTP request when LEADER_OTP_TIMING_FLOOR_MS is configured', async () => {
    process.env.LEADERSHIP_EMAIL_AUTH_ENABLED = 'true';
    process.env.LEADER_OTP_TIMING_FLOOR_MS = '120';

    const t0 = Date.now();
    const resUnknown = await requestLeadershipAuthCode({
      email: 'unknown.person@example.org',
      deviceBindingSecret: 'device-binding-secret-123456',
      clientIp: '127.0.0.1',
    });
    const unknownElapsed = Date.now() - t0;

    const t1 = Date.now();
    const resKnown = await requestLeadershipAuthCode({
      email: 'rajiv.menon@example.org',
      deviceBindingSecret: 'device-binding-secret-123456',
      clientIp: '127.0.0.2',
    });
    const knownElapsed = Date.now() - t1;

    expect(resUnknown.statusCode).toBe(200);
    expect(resKnown.statusCode).toBe(200);
    expect(unknownElapsed).toBeGreaterThanOrEqual(105);
    expect(knownElapsed).toBeGreaterThanOrEqual(105);
  });

  it('supports Administration launch welcome preview, confirmed individualized dispatch, duplicate guard, and failure retry logging', async () => {
    const { POST: leaderBridgePost } = await import('@/app/api/admin/leader-access/sheet-bridge/route');
    const { MemoryWelcomeDeliveryStore, setWelcomeDeliveryStoreForTesting } = await import('@/lib/server/welcomeDeliveryStore');

    process.env.ADMIN_PORTAL_ACCESS_CODE = '864';
    process.env.APP_BASE_URL = 'https://childcare.allianceindia.org';
    const deliveryStore = new MemoryWelcomeDeliveryStore();
    setWelcomeDeliveryStoreForTesting(deliveryStore);

    try {
      // 1. Preview returns full Administration template with masked gate code, production link & recipient summary
      const previewRes = await leaderBridgePost(
        new NextRequest('http://localhost:3000/api/admin/leader-access/sheet-bridge', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-invitation-bridge-secret': BRIDGE_SECRET },
          body: JSON.stringify({
            actorEmail: 'rajiv.menon@example.org',
            action: 'preview',
            targets: [
              { email: 'rajiv.menon@example.org', id: 'lead-rajiv-menon' },
              { email: 'ananya.roy@example.org', id: 'lead-ananya-roy' },
            ],
          }),
        })
      );
      expect(previewRes.status).toBe(200);
      const previewJson = await previewRes.json();
      expect(previewJson.preview.signInUrl).toBe('https://childcare.allianceindia.org/leadership/login');
      expect(previewJson.preview.recipients).toHaveLength(2);
      expect(previewJson.preview.html).toContain('https://childcare.allianceindia.org/leadership/login');
      expect(previewJson.preview.html).toContain('How to sign in as Administration');
      expect(previewJson.preview.text).toContain('3-Digit Administration Code:');
      // Never leak raw Admin gate code in preview HTTP JSON
      expect(JSON.stringify(previewJson)).not.toContain('864');

      // 2. Batch send requires explicit preview confirmation
      const unconfirmedRes = await leaderBridgePost(
        new NextRequest('http://localhost:3000/api/admin/leader-access/sheet-bridge', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-invitation-bridge-secret': BRIDGE_SECRET },
          body: JSON.stringify({
            actorEmail: 'rajiv.menon@example.org',
            action: 'send',
            targets: [{ email: 'ananya.roy@example.org', id: 'lead-ananya-roy' }],
          }),
        })
      );
      expect(unconfirmedRes.status).toBe(400);

      // 3. Confirmed individualized dispatch sends one email per recipient with cadence 1->3->4 & Gate Code vs OTP guide
      const sendRes = await leaderBridgePost(
        new NextRequest('http://localhost:3000/api/admin/leader-access/sheet-bridge', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-invitation-bridge-secret': BRIDGE_SECRET },
          body: JSON.stringify({
            actorEmail: 'rajiv.menon@example.org',
            action: 'send',
            confirmedPreview: true,
            targets: [
              { email: 'rajiv.menon@example.org', id: 'lead-rajiv-menon' },
              { email: 'ananya.roy@example.org', id: 'lead-ananya-roy' },
            ],
          }),
        })
      );
      expect(sendRes.status).toBe(200);
      const sendJson = await sendRes.json();
      expect(sendJson.sentCount).toBe(2);
      expect(JSON.stringify(sendJson)).not.toContain('864');

      const mailRajiv = MockEmailStore.getLastFor('rajiv.menon@example.org');
      const mailAnanya = MockEmailStore.getLastFor('ananya.roy@example.org');
      expect(mailRajiv?.text).toContain('864');
      expect(mailRajiv?.text).toContain('https://childcare.allianceindia.org/leadership/login');
      expect(mailRajiv?.text).not.toContain('ananya.roy@example.org');
      expect(mailAnanya?.text).not.toContain('rajiv.menon@example.org');

      // 4. Duplicate send inside 24h window is skipped cleanly unless allowDuplicateResend=true
      const dupRes = await leaderBridgePost(
        new NextRequest('http://localhost:3000/api/admin/leader-access/sheet-bridge', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-invitation-bridge-secret': BRIDGE_SECRET },
          body: JSON.stringify({
            actorEmail: 'rajiv.menon@example.org',
            action: 'send',
            confirmedPreview: true,
            targets: [{ email: 'ananya.roy@example.org', id: 'lead-ananya-roy' }],
          }),
        })
      );
      const dupJson = await dupRes.json();
      expect(dupJson.sentCount).toBe(0);
      expect(dupJson.skippedDuplicateCount).toBe(1);

      // 5. Simulate provider failure + controlled retry logging increments attemptNumber without leaking secrets
      process.env.EMAIL_PROVIDER = 'apps_script';
      process.env.APPS_SCRIPT_WEBAPP_URL = 'https://script.google.com/macros/s/MOCK_DEPLOY/exec';
      process.env.APPS_SCRIPT_DISPATCH_SECRET = 'mock-dispatch-secret-32-chars-ok';
      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
        new Response(JSON.stringify({ success: false, error: 'SMTP_TEMP_ERROR' }), { status: 200 })
      );

      const failBatch = await leaderBridgePost(
        new NextRequest('http://localhost:3000/api/admin/leader-access/sheet-bridge', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-invitation-bridge-secret': BRIDGE_SECRET },
          body: JSON.stringify({
            actorEmail: 'rajiv.menon@example.org',
            action: 'send',
            confirmedPreview: true,
            allowDuplicateResend: true,
            targets: [{ email: 'ananya.roy@example.org', id: 'lead-ananya-roy' }],
          }),
        })
      );
      const failJson = await failBatch.json();
      expect(failJson.failedCount).toBe(1);
      const failedDeliveryId = failJson.outcomes[0].deliveryId;

      delete process.env.EMAIL_PROVIDER;
      const retryRes = await leaderBridgePost(
        new NextRequest('http://localhost:3000/api/admin/leader-access/sheet-bridge', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-invitation-bridge-secret': BRIDGE_SECRET },
          body: JSON.stringify({
            actorEmail: 'rajiv.menon@example.org',
            action: 'send',
            confirmedPreview: true,
            retryDeliveryId: failedDeliveryId,
            targets: [{ email: 'ananya.roy@example.org', id: 'lead-ananya-roy' }],
          }),
        })
      );
      const retryJson = await retryRes.json();
      expect(retryJson.sentCount).toBe(1);
      expect(retryJson.outcomes[0].attemptNumber).toBe(2);

      const logRes = await leaderBridgePost(
        new NextRequest('http://localhost:3000/api/admin/leader-access/sheet-bridge', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-invitation-bridge-secret': BRIDGE_SECRET },
          body: JSON.stringify({ actorEmail: 'rajiv.menon@example.org', action: 'delivery_log' }),
        })
      );
      const logJson = await logRes.json();
      expect(logJson.records.length).toBeGreaterThanOrEqual(4);
      expect(JSON.stringify(logJson)).not.toContain('864');
    } finally {
      setWelcomeDeliveryStoreForTesting(null);
    }
  });

  it('enforces State Team recipient association, blocks pending auto-approval & cross-state welcome sends, and uses /staff/state/<iso> links', async () => {
    const { MemoryWelcomeDeliveryStore, setWelcomeDeliveryStoreForTesting } = await import('@/lib/server/welcomeDeliveryStore');
    process.env.APP_BASE_URL = 'https://childcare.allianceindia.org';
    const deliveryStore = new MemoryWelcomeDeliveryStore();
    setWelcomeDeliveryStoreForTesting(deliveryStore);

    try {
      // Seed Approved MH coordinator, Pending MH applicant, and Approved JK coordinator
      const mhApproved = await store.createStateTeamRegistration({
        firstName: 'Kavita',
        lastName: 'Patil',
        workEmail: 'kavita.mh@example.org',
        requestedState: 'Maharashtra',
        organization: 'MH Partner',
      });
      await store.verifyStateTeamEmail('kavita.mh@example.org');
      await store.approveStateTeamRegistration(mhApproved.id, 'rajiv.menon@example.org', 'Maharashtra');

      await store.createStateTeamRegistration({
        firstName: 'Pending',
        lastName: 'User',
        workEmail: 'pending.mh@example.org',
        requestedState: 'Maharashtra',
        organization: 'MH Partner',
      });
      await store.verifyStateTeamEmail('pending.mh@example.org');

      const jkApproved = await store.createStateTeamRegistration({
        firstName: 'Farooq',
        lastName: 'Lone',
        workEmail: 'farooq.jk@example.org',
        requestedState: 'Jammu and Kashmir',
        organization: 'JK Partner',
      });
      await store.verifyStateTeamEmail('farooq.jk@example.org');
      await store.approveStateTeamRegistration(jkApproved.id, 'rajiv.menon@example.org', 'Jammu and Kashmir');

      // 1. list_recipients for Maharashtra excludes JK and marks pending ineligible
      const listRes = await sheetBridgePost(
        new NextRequest('http://localhost:3000/api/admin/state-team-invitations/sheet-bridge', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-invitation-bridge-secret': BRIDGE_SECRET },
          body: JSON.stringify({
            actorEmail: 'rajiv.menon@example.org',
            action: 'list_recipients',
            assignedState: 'Maharashtra',
          }),
        })
      );
      const listJson = await listRes.json();
      expect(listRes.status).toBe(200);
      expect(listJson.stateGateCode).toBe('147');
      expect(listJson.recipients.map((r: any) => r.email)).not.toContain('farooq.jk@example.org');
      const pendingEntry = listJson.recipients.find((r: any) => r.email === 'pending.mh@example.org');
      expect(pendingEntry.eligibleForWelcome).toBe(false);

      // 2. Cross-state send attempt (JK coordinator under Maharashtra welcome) MUST be rejected with 403
      const crossRes = await sheetBridgePost(
        new NextRequest('http://localhost:3000/api/admin/state-team-invitations/sheet-bridge', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-invitation-bridge-secret': BRIDGE_SECRET },
          body: JSON.stringify({
            actorEmail: 'rajiv.menon@example.org',
            action: 'send_welcome',
            assignedState: 'Maharashtra',
            targetEmails: ['farooq.jk@example.org'],
            confirmedPreview: true,
          }),
        })
      );
      expect(crossRes.status).toBe(403);
      expect(MockEmailStore.getLastFor('farooq.jk@example.org')).toBeUndefined();

      // 3. Pending applicant cannot be sent welcome email or auto-approved
      const pendingSendRes = await sheetBridgePost(
        new NextRequest('http://localhost:3000/api/admin/state-team-invitations/sheet-bridge', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-invitation-bridge-secret': BRIDGE_SECRET },
          body: JSON.stringify({
            actorEmail: 'rajiv.menon@example.org',
            action: 'send_welcome',
            assignedState: 'Maharashtra',
            targetEmails: ['pending.mh@example.org'],
            confirmedPreview: true,
          }),
        })
      );
      expect(pendingSendRes.status).toBe(409);
      const pendingAfter = await store.getStateTeamRegistrationByEmail('pending.mh@example.org');
      expect(pendingAfter?.status).toBe('PENDING_APPROVAL');

      // 4. Preview & Send approved Maharashtra coordinator welcome email
      const previewRes = await sheetBridgePost(
        new NextRequest('http://localhost:3000/api/admin/state-team-invitations/sheet-bridge', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-invitation-bridge-secret': BRIDGE_SECRET },
          body: JSON.stringify({
            actorEmail: 'rajiv.menon@example.org',
            action: 'preview_welcome',
            assignedState: 'Maharashtra',
            targetEmails: ['kavita.mh@example.org'],
          }),
        })
      );
      expect(previewRes.status).toBe(200);
      const previewJson = await previewRes.json();
      expect(previewJson.preview.signInUrl).toBe('https://childcare.allianceindia.org/staff/state/mh');
      expect(previewJson.preview.signInUrl).not.toContain('147');

      const sendRes = await sheetBridgePost(
        new NextRequest('http://localhost:3000/api/admin/state-team-invitations/sheet-bridge', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-invitation-bridge-secret': BRIDGE_SECRET },
          body: JSON.stringify({
            actorEmail: 'rajiv.menon@example.org',
            action: 'send_welcome',
            assignedState: 'Maharashtra',
            targetEmails: ['kavita.mh@example.org'],
            confirmedPreview: true,
          }),
        })
      );
      expect(sendRes.status).toBe(200);
      expect((await sendRes.json()).sentCount).toBe(1);
      const sentMail = MockEmailStore.getLastFor('kavita.mh@example.org');
      expect(sentMail?.html).toContain('147');
      expect(sentMail?.html).toContain('https://childcare.allianceindia.org/staff/state/mh');
      expect(sentMail?.text).toContain('3-Digit State Gate Code (Maharashtra): 147');
      // Verify simplified lightweight table email layout without VML clutter
      expect(sentMail?.html).toContain('role="presentation"');
      expect(sentMail?.html).toContain('How to open your Maharashtra portal');
      expect(sentMail?.html).not.toContain('v:roundrect');

      // 5. Direct email entered in State Team email input bar receives personalized warm welcome + Gate Code without auto-approval
      const directPreviewRes = await sheetBridgePost(
        new NextRequest('http://localhost:3000/api/admin/state-team-invitations/sheet-bridge', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-invitation-bridge-secret': BRIDGE_SECRET },
          body: JSON.stringify({
            actorEmail: 'rajiv.menon@example.org',
            action: 'preview_welcome',
            assignedState: 'Maharashtra',
            targetEmails: ['fresh.coordinator@allianceindia.org'],
            recipientNames: { 'fresh.coordinator@allianceindia.org': 'Dr. Meera Joshi' },
          }),
        })
      );
      expect(directPreviewRes.status).toBe(200);
      const directPreviewJson = await directPreviewRes.json();
      expect(directPreviewJson.preview.recipients[0].sourceStatus).toBe('DIRECT_WELCOME');
      expect(directPreviewJson.preview.html).toContain('Dr. Meera Joshi');
      expect(directPreviewJson.preview.html).toContain('147');

      const directSendRes = await sheetBridgePost(
        new NextRequest('http://localhost:3000/api/admin/state-team-invitations/sheet-bridge', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-invitation-bridge-secret': BRIDGE_SECRET },
          body: JSON.stringify({
            actorEmail: 'rajiv.menon@example.org',
            action: 'send_welcome',
            assignedState: 'Maharashtra',
            targetEmails: ['fresh.coordinator@allianceindia.org'],
            recipientNames: { 'fresh.coordinator@allianceindia.org': 'Dr. Meera Joshi' },
            confirmedPreview: true,
          }),
        })
      );
      expect(directSendRes.status).toBe(200);
      const freshMail = MockEmailStore.getLastFor('fresh.coordinator@allianceindia.org');
      expect(freshMail?.text).toContain('Dear Dr. Meera Joshi');
      expect(freshMail?.text).toContain('147');
      expect(freshMail?.text).toContain('https://childcare.allianceindia.org/staff/state/mh');
      // Must never auto-approve un-invited recipient
      const freshReg = await store.getStateTeamRegistrationByEmail('fresh.coordinator@allianceindia.org');
      expect(freshReg).toBeNull();
    } finally {
      setWelcomeDeliveryStoreForTesting(null);
    }
  });

  it('provisions new Programme Administrators (add_admin) & approves new State Team Members with exact App Signup fields (add_member)', async () => {
    const { POST: leaderBridgePost } = await import('@/app/api/admin/leader-access/sheet-bridge/route');
    const { MemoryWelcomeDeliveryStore, setWelcomeDeliveryStoreForTesting } = await import('@/lib/server/welcomeDeliveryStore');
    const { getLeaderAuthStore } = await import('@/lib/server/leaderAuthStore');

    process.env.ADMIN_PORTAL_ACCESS_CODE = '132';
    process.env.APP_BASE_URL = 'https://childcare.allianceindia.org';
    const deliveryStore = new MemoryWelcomeDeliveryStore();
    setWelcomeDeliveryStoreForTesting(deliveryStore);

    try {
      // 1. Add new Programme Administrator via Sheet bridge
      const addAdminRes = await leaderBridgePost(
        new NextRequest('http://localhost:3000/api/admin/leader-access/sheet-bridge', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-invitation-bridge-secret': BRIDGE_SECRET },
          body: JSON.stringify({
            actorEmail: 'rajiv.menon@example.org',
            action: 'add_admin',
            fullName: 'Dr. Kavita Rao',
            email: 'kavita.rao@allianceindia.org',
            title: 'National Surveillance Advisor',
            sendWelcomeEmail: true,
          }),
        })
      );
      expect(addAdminRes.status).toBe(201);
      const addAdminJson = await addAdminRes.json();
      expect(addAdminJson.administrator.email).toBe('kavita.rao@allianceindia.org');
      expect(JSON.stringify(addAdminJson)).not.toContain('132');

      const storedLeader = await getLeaderAuthStore().getLeaderIdentityByEmail('kavita.rao@allianceindia.org');
      expect(storedLeader?.isActive).toBe(true);
      expect(storedLeader?.name).toBe('Dr. Kavita Rao');

      const adminMail = MockEmailStore.getLastFor('kavita.rao@allianceindia.org');
      expect(adminMail?.text).toContain('132');
      expect(adminMail?.text).toContain('Dear Dr. Kavita Rao');

      // 2. Add new State Team Coordinator using exact App Signup details (email, firstName, lastName, state, organization)
      const addStateRes = await sheetBridgePost(
        new NextRequest('http://localhost:3000/api/admin/state-team-invitations/sheet-bridge', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-invitation-bridge-secret': BRIDGE_SECRET },
          body: JSON.stringify({
            actorEmail: 'rajiv.menon@example.org',
            action: 'add_member',
            workEmail: 'rohit.deshmukh@allianceindia.org',
            firstName: 'Rohit',
            lastName: 'Deshmukh',
            assignedState: 'Maharashtra',
            organization: 'Alliance India MH',
            dispatchMode: 'approve_and_welcome',
          }),
        })
      );
      expect(addStateRes.status).toBe(201);
      const addStateJson = await addStateRes.json();
      expect(addStateJson.memberStatus).toBe('APPROVED');
      expect(addStateJson.stateGateCode).toBe('147');
      expect(addStateJson.emailDispatched).toBe(true);

      const savedReg = await store.getStateTeamRegistrationByEmail('rohit.deshmukh@allianceindia.org');
      expect(savedReg?.status).toBe('APPROVED');
      expect(savedReg?.firstName).toBe('Rohit');
      expect(savedReg?.organization).toBe('Alliance India MH');
      expect(savedReg?.assignedState).toBe('Maharashtra');

      const stateMail = MockEmailStore.getLastFor('rohit.deshmukh@allianceindia.org');
      expect(stateMail?.html).toContain('147');
      expect(stateMail?.html).toContain('https://childcare.allianceindia.org/staff/state/mh');
    } finally {
      setWelcomeDeliveryStoreForTesting(null);
    }
  });

  it('extracts sanitized data.message when Apps Script gateway returns message without error field', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          status: 'error',
          success: false,
          code: 'UPSTREAM_UNAVAILABLE',
          message: 'Server concurrency lock busy. Please retry.',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    const provider = new AppsScriptEmailProvider(
      'https://script.google.com/macros/s/MOCK_DEPLOY/exec',
      'mock-dispatch-secret-32-chars-ok'
    );
    const res = await provider.sendEmail({
      to: 'recipient@example.org',
      subject: 'Invite',
      html: '<p>Test</p>',
      text: 'Test',
      otp: 'ALN-MH-2345-6789',
      action: 'send_transactional_email',
    });

    expect(res.success).toBe(false);
    expect(res.error).toBe('Server concurrency lock busy. Please retry.');
  });

  it('Zero-free State PIN copy: uses dynamic Administration heart cadence in Admin email and teaches Numbered Heart (1->4->7) + Direct Link (147) in State Team emails with zero Staff Access wording', async () => {
    const { buildAdministrationWelcomeEmail, buildStateTeamWelcomeEmail } = await import(
      '@/lib/server/welcomeEmailTemplates'
    );

    const adminEmail = buildAdministrationWelcomeEmail({
      recipientName: 'Farid Sayyed',
      recipientEmail: 'farid@allianceindia.org',
      accessCode: '132',
      baseUrlOverride: 'https://childcare.allianceindia.org',
    });
    expect(adminEmail.text).toContain('Tap the heart 1 -> 3 -> 2 (pause ~1s between digits) to open Administration sign-in.');
    expect(adminEmail.html).toContain('1 &rarr; 3 &rarr; 2');
    expect(adminEmail.html).not.toContain('without opening Staff Access');

    for (const mode of ['welcome', 'approval', 'invitation'] as const) {
      const stateEmail = buildStateTeamWelcomeEmail({
        recipientName: 'State Coordinator',
        recipientEmail: 'coord.mh@example.org',
        assignedState: 'Maharashtra',
        baseUrlOverride: 'https://childcare.allianceindia.org',
        mode,
        plainInviteCode: mode === 'invitation' ? 'ALN-MH-2026-XYZ9' : undefined,
        expiresAtIso: '2026-12-04T12:00:00Z',
      });

      expect(stateEmail.stateGateCode).toBe('147');
      expect(stateEmail.signInUrl).toContain('https://childcare.allianceindia.org/staff/state/mh');
      expect(stateEmail.text).toContain('Tap 1 -> 4 -> 7');
      expect(stateEmail.text).toContain('enter your three-digit State Gate Code (for Maharashtra: 147)');
      expect(stateEmail.html).toContain('1 &rarr; 4 &rarr; 7');
      expect(stateEmail.html).toContain('<strong>147</strong>');
      expect(stateEmail.html).not.toContain('027');
      expect(stateEmail.text).not.toContain('027');
      for (const forbidden of [
        'open Staff Access in the portal top bar',
        'click Staff Access in the top bar',
        'Staff Access',
      ]) {
        expect(stateEmail.html.toLowerCase()).not.toContain(forbidden.toLowerCase());
        expect(stateEmail.text.toLowerCase()).not.toContain(forbidden.toLowerCase());
      }
    }
  });
});
