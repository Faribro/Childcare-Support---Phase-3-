import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';
import { GET as getRegistrationsRoute } from '@/app/api/admin/registrations/route';
import { POST as approveRegistrationRoute } from '@/app/api/admin/registrations/[id]/approve/route';
import { POST as rejectRegistrationRoute } from '@/app/api/admin/registrations/[id]/reject/route';
import { POST as revokeRegistrationRoute } from '@/app/api/admin/registrations/[id]/revoke/route';
import { DELETE as deleteRegistrationRoute } from '@/app/api/admin/registrations/[id]/route';
import { POST as notifyRegistrationRoute } from '@/app/api/admin/registrations/[id]/notify/route';
import { MemoryOnboardingStore, setOnboardingStoreForTesting } from '@/lib/server/onboardingStore';
import { requestStateTeamOtp, verifyStateTeamOtp } from '@/lib/server/stateTeamAuthChallenge';
import { createSessionToken } from '@/lib/server/sessionService';
import { MockEmailStore } from '@/lib/server/emailProvider';

describe('Administrator Review & Approval Workflow (End-to-End)', () => {
  let store: MemoryOnboardingStore;
  let adminSessionToken: string;
  let stateReviewerToken: string;

  beforeEach(async () => {
    process.env.SESSION_SECRET = 'a'.repeat(64);
    process.env.ADMIN_NOTIFICATION_EMAIL = 'fsayyed@allianceindia.org';

    store = new MemoryOnboardingStore();
    setOnboardingStoreForTesting(store);
    MockEmailStore.clear();

    const reviewerReg = await store.createStateTeamRegistration({
      firstName: 'Maharashtra',
      lastName: 'Coordinator',
      workEmail: 'coord.mh@partner.org',
      requestedState: 'Maharashtra',
      organization: 'Alliance Partner',
    });
    await store.verifyStateTeamEmail('coord.mh@partner.org');
    await store.approveStateTeamRegistration(reviewerReg.id, 'admin-01', 'Maharashtra');

    adminSessionToken = createSessionToken({
      userId: 'admin-01',
      username: 'admin',
      name: 'System Administrator',
      role: 'ADMIN',
      allowedStates: ['*'],
      allowedDistricts: ['*'],
    });

    stateReviewerToken = createSessionToken({
      userId: reviewerReg.id,
      username: 'coord.mh@partner.org',
      name: 'Maharashtra Coordinator',
      role: 'STATE_REVIEWER',
      allowedStates: ['Maharashtra'],
      allowedDistricts: ['*'],
      credentialVersion: 1,
    });
  });

  afterEach(() => {
    MockEmailStore.clear();
  });

  it('1. GET /api/admin/registrations requires authenticated ADMIN or LEADERSHIP session', async () => {
    // Unauthenticated
    const unauthReq = new NextRequest('http://localhost:3000/api/admin/registrations', {
      headers: {
        'x-test-unauthenticated': 'true',
      },
    });
    const unauthRes = await getRegistrationsRoute(unauthReq);
    expect(unauthRes.status).toBe(401);

    // State Reviewer (unauthorized)
    const reviewerReq = new NextRequest('http://localhost:3000/api/admin/registrations', {
      headers: {
        cookie: `evaluation_session_token=${stateReviewerToken}`,
      },
    });
    const reviewerRes = await getRegistrationsRoute(reviewerReq);
    expect(reviewerRes.status).toBe(403);

    // Admin (authorized)
    const adminReq = new NextRequest('http://localhost:3000/api/admin/registrations', {
      headers: {
        cookie: `evaluation_session_token=${adminSessionToken}`,
      },
    });
    const adminRes = await getRegistrationsRoute(adminReq);
    expect(adminRes.status).toBe(200);
    const body = await adminRes.json();
    expect(body.status).toBe('success');
    expect(Array.isArray(body.data.registrations)).toBe(true);
  });

  it('2. Enforces CSRF origin checks on approval and rejection mutations', async () => {
    const crossSiteReq = new NextRequest('http://localhost:3000/api/admin/registrations/reg-1/approve', {
      method: 'POST',
      headers: {
        cookie: `evaluation_session_token=${adminSessionToken}`,
        origin: 'https://malicious-site.com',
      },
    });
    const res = await approveRegistrationRoute(crossSiteReq, { params: { id: 'reg-1' } });
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.error).toMatch(/Origin mismatch|Cross-site/i);
  });

  it('3. Dispatches admin notification to fsayyed@allianceindia.org upon OTP verification of pending applicant', async () => {
    // Register external applicant
    const regRes = await requestStateTeamOtp({
      firstName: 'Farid',
      lastName: 'Sayyed',
      workEmail: 'faridsayyed1010@gmail.com',
      requestedState: 'Maharashtra',
      organization: 'Civil Society Partner',
    });
    expect(regRes.success).toBe(true);

    const otpCode = MockEmailStore.getLastFor('faridsayyed1010@gmail.com')?.otp!;
    MockEmailStore.clear(); // Clear signup emails to observe only verification emails

    // Verify OTP
    const verifyRes = await verifyStateTeamOtp({
      workEmail: 'faridsayyed1010@gmail.com',
      code: otpCode,
    });
    expect(verifyRes.success).toBe(true);
    expect(verifyRes.status).toBe('PENDING_APPROVAL');

    // Check dispatched email to admin
    const emails = MockEmailStore.getAll();
    const adminEmail = emails.find((e) => e.to === 'fsayyed@allianceindia.org');
    expect(adminEmail).toBeDefined();
    expect(adminEmail!.subject).toContain('Maharashtra');
    expect(adminEmail!.text).toContain('Farid Sayyed');
    expect(adminEmail!.text).toContain('faridsayyed1010@gmail.com');
    expect(adminEmail!.text).toContain('Civil Society Partner');
    expect(adminEmail!.text).toContain('/supervisor/registrations');

    // STRICT INVARIANT: Zero OTP or invitation codes in admin notification
    expect(adminEmail!.text).not.toContain(otpCode);
    expect(adminEmail!.text).not.toContain('ALN-');
    expect(adminEmail!.html).not.toContain('ALN-');
  });

  it('4. Deduplicates admin notification on OTP verification retries', async () => {
    // Register external applicant
    const regRes = await requestStateTeamOtp({
      firstName: 'Pooja',
      lastName: 'Sharma',
      workEmail: 'pooja.sharma@ngo-india.org',
      requestedState: 'Delhi',
      organization: 'Child Support Trust',
    });
    const otpCode = MockEmailStore.getLastFor('pooja.sharma@ngo-india.org')?.otp!;
    MockEmailStore.clear();

    // Verify OTP 1st time
    await verifyStateTeamOtp({
      workEmail: 'pooja.sharma@ngo-india.org',
      code: otpCode,
    });

    const adminEmailsFirst = MockEmailStore.getAll().filter((e) => e.to === 'fsayyed@allianceindia.org');
    expect(adminEmailsFirst.length).toBe(1);

    // Verify OTP 2nd time (idempotent / retry)
    await verifyStateTeamOtp({
      workEmail: 'pooja.sharma@ngo-india.org',
      code: otpCode,
    });

    const adminEmailsSecond = MockEmailStore.getAll().filter((e) => e.to === 'fsayyed@allianceindia.org');
    expect(adminEmailsSecond.length).toBe(1); // Still exactly 1, no duplicate notification dispatched!
  });

  it('5. Rejects approval if applicant has not completed email verification', async () => {
    const unverifiedReg = await store.createStateTeamRegistration({
      firstName: 'Dev',
      lastName: 'Kumar',
      workEmail: 'dev.kumar@gmail.com',
      requestedState: 'Karnataka',
      organization: 'Dev NGO',
      autoApprove: false,
    });

    const approveReq = new NextRequest(`http://localhost:3000/api/admin/registrations/${unverifiedReg.id}/approve`, {
      method: 'POST',
      headers: {
        cookie: `evaluation_session_token=${adminSessionToken}`,
        origin: 'http://localhost:3000',
      },
    });

    const res = await approveRegistrationRoute(approveReq, { params: { id: unverifiedReg.id } });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toContain('Email verification has not been completed');
  });

  it('6. Rejects approval for suspended or rejected registrations', async () => {
    const suspendedReg = await store.createStateTeamRegistration({
      firstName: 'Suresh',
      lastName: 'Patil',
      workEmail: 'suresh.patil@partner.org',
      requestedState: 'Gujarat',
      organization: 'Health Partner',
      autoApprove: false,
    });
    await store.verifyStateTeamEmail('suresh.patil@partner.org');
    suspendedReg.status = 'SUSPENDED';

    const approveReq = new NextRequest(`http://localhost:3000/api/admin/registrations/${suspendedReg.id}/approve`, {
      method: 'POST',
      headers: {
        cookie: `evaluation_session_token=${adminSessionToken}`,
        origin: 'http://localhost:3000',
      },
    });

    const res = await approveRegistrationRoute(approveReq, { params: { id: suspendedReg.id } });
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.error).toContain('Suspended registration cannot be approved');
  });

  it('7. Full Workflow: Pending applicant email verified -> Admin approves -> Invitation active -> Coordinator notified', async () => {
    // 1. Coordinator registers
    const regRes = await requestStateTeamOtp({
      firstName: 'Farid',
      lastName: 'Sayyed',
      workEmail: 'faridsayyed1010@gmail.com',
      requestedState: 'Maharashtra',
      organization: 'Alliance Partner',
    });
    const otpCode = MockEmailStore.getLastFor('faridsayyed1010@gmail.com')?.otp!;

    // 2. Coordinator verifies email OTP
    await verifyStateTeamOtp({
      workEmail: 'faridsayyed1010@gmail.com',
      code: otpCode,
    });

    // 3. Before approval, ZERO field-team invitations exist and ZERO credentials are granted
    const invBeforeApproval = await store.getActiveInvitationForCoordinator(regRes.registration.id);
    expect(invBeforeApproval).toBeNull();

    // 4. Admin approves registration
    MockEmailStore.clear();
    const approveReq = new NextRequest(`http://localhost:3000/api/admin/registrations/${regRes.registration.id}/approve`, {
      method: 'POST',
      headers: {
        cookie: `evaluation_session_token=${adminSessionToken}`,
        origin: 'http://localhost:3000',
      },
    });

    const approveRes = await approveRegistrationRoute(approveReq, { params: { id: regRes.registration.id } });
    expect(approveRes.status).toBe(200);

    // 5. Verification of approved record
    const updated = await store.getStateTeamRegistrationById(regRes.registration.id);
    expect(updated!.status).toBe('APPROVED');
    expect(updated!.approvedBy).toContain('System Administrator');
    expect(updated!.approvedAt).toBeDefined();

    // 6. Check that unified Launch Welcome & Approval email was sent with State PIN, All-Time Password, and Field Worker Code
    const emails = MockEmailStore.getAll();
    const coordEmail = emails.find((e) => e.to === 'faridsayyed1010@gmail.com');
    expect(coordEmail).toBeDefined();
    expect(coordEmail!.subject).toBe('State Team registration approved for Maharashtra');
    expect(coordEmail!.subject).toContain('approved');
    expect(coordEmail!.text).toContain('Farid Sayyed');
    expect(coordEmail!.text).toContain('Maharashtra');
    expect(coordEmail!.text).toContain('147');

    const pwdMatch = coordEmail!.text.match(/CSC-[2-9A-Z]{4}-[2-9A-Z]{4}/);
    expect(pwdMatch).not.toBeNull();
    const { authenticateUser } = await import('@/lib/server/sessionService');
    const loginRes = await authenticateUser('faridsayyed1010@gmail.com', pwdMatch![0], '127.0.0.1');
    expect(loginRes.success).toBe(true);
    if (loginRes.success) {
      expect(loginRes.user.allowedStates).toEqual(['Maharashtra']);
    }

    const fieldInviteMatch = coordEmail!.text.match(/ALN-MH-[A-Z0-9]{4}-[A-Z0-9]{4}/);
    expect(fieldInviteMatch).not.toBeNull();
    const initialFieldInvCheck = await store.findAndValidateInvitation(fieldInviteMatch![0], 'Maharashtra');
    expect(initialFieldInvCheck.valid).toBe(true);

    // 7. After approval, coordinator can issue a fresh field-team invitation
    const { issueStateTeamInvitation } = await import('@/lib/server/stateTeamAuthChallenge');
    const issued = await issueStateTeamInvitation({ stateTeamId: regRes.registration.id, state: 'Maharashtra' });
    const invAfterApproval = await store.getActiveInvitationForCoordinator(regRes.registration.id);
    expect(invAfterApproval!.id).toBe(issued.invitationId);
  });

  it('10. Routes admin review alert to active Administration allowlist instead of self-applicant fsayyed@allianceindia.org when ADMIN_NOTIFICATION_EMAIL is unset', async () => {
    const prevAdminEmail = process.env.ADMIN_NOTIFICATION_EMAIL;
    delete process.env.ADMIN_NOTIFICATION_EMAIL;
    try {
      const regRes = await requestStateTeamOtp({
        firstName: 'Farid',
        lastName: 'Sayyed',
        workEmail: 'fsayyed@allianceindia.org',
        requestedState: 'Maharashtra',
        organization: 'Alliance India MH',
      });
      expect(regRes.success).toBe(true);
      const otpCode = MockEmailStore.getLastFor('fsayyed@allianceindia.org')?.otp!;
      MockEmailStore.clear();

      const verifyRes = await verifyStateTeamOtp({
        workEmail: 'fsayyed@allianceindia.org',
        code: otpCode,
      });
      expect(verifyRes.success).toBe(true);
      expect(verifyRes.status).toBe('PENDING_APPROVAL');

      const emails = MockEmailStore.getAll();
      expect(emails.find((e) => e.to === 'faridsayyed1010@gmail.com')).toBeDefined();
      expect(emails.find((e) => e.to === 'fsayyed@allianceindia.org')).toBeUndefined();
    } finally {
      process.env.ADMIN_NOTIFICATION_EMAIL = prevAdminEmail;
    }
  });

  it('8. Rejects registration with reason and records in notes', async () => {
    const reg = await store.createStateTeamRegistration({
      firstName: 'Amit',
      lastName: 'Verma',
      workEmail: 'amit.verma@unknown.org',
      requestedState: 'Rajasthan',
      organization: 'Unknown Org',
      autoApprove: false,
    });
    await store.verifyStateTeamEmail('amit.verma@unknown.org');

    const rejectReq = new NextRequest(`http://localhost:3000/api/admin/registrations/${reg.id}/reject`, {
      method: 'POST',
      headers: {
        cookie: `evaluation_session_token=${adminSessionToken}`,
        origin: 'http://localhost:3000',
      },
      body: JSON.stringify({ reason: 'Unverified organizational affiliation' }),
    });

    const rejectRes = await rejectRegistrationRoute(rejectReq, { params: { id: reg.id } });
    expect(rejectRes.status).toBe(200);

    const updated = await store.getStateTeamRegistrationById(reg.id);
    expect(updated!.status).toBe('REJECTED');
    expect(updated!.notes).toContain('Unverified organizational affiliation');
  });

  it('9. Explicit POST /api/admin/registrations/[id]/notify dispatches approval-request email and links to exact id', async () => {
    const reg = await store.createStateTeamRegistration({
      firstName: 'Farid',
      lastName: 'Sayyed',
      workEmail: 'faridsayyed1010@gmail.com',
      requestedState: 'Maharashtra',
      organization: 'CSC Sagar',
      autoApprove: false,
    });
    await store.verifyStateTeamEmail('faridsayyed1010@gmail.com');

    MockEmailStore.clear();

    const notifyReq = new NextRequest(`http://localhost:3000/api/admin/registrations/${reg.id}/notify`, {
      method: 'POST',
      headers: {
        cookie: `evaluation_session_token=${adminSessionToken}`,
        origin: 'http://localhost:3000',
      },
    });

    const notifyRes = await notifyRegistrationRoute(notifyReq, { params: { id: reg.id } });
    expect(notifyRes.status).toBe(200);

    const resJson = await notifyRes.json();
    expect(resJson.status).toBe('success');
    expect(resJson.data.providerAccepted).toBe(true);
    expect(resJson.data.recipient).toBe('fsayyed@allianceindia.org');
    expect(resJson.data.reviewUrl).toBe(`https://childcare-support-phase-3.vercel.app/supervisor/registrations?id=${reg.id}`);

    const emails = MockEmailStore.getAll().filter((e) => e.to === 'fsayyed@allianceindia.org');
    expect(emails.length).toBe(1);
    expect(emails[0].html).toContain('Review application');
    expect(emails[0].html).toContain(`id=${reg.id}`);
    expect(emails[0].text).toContain(`id=${reg.id}`);
  });

  it('11. Admin reinstate (with reinstate:true) and DELETE cascade unlock revoked accounts & allow fresh signup', async () => {
    const reg = await store.createStateTeamRegistration({
      firstName: 'Reset',
      lastName: 'Coordinator',
      workEmail: 'reset.coord@allianceindia.org',
      requestedState: 'Maharashtra',
      organization: 'Alliance India MH',
      autoApprove: false,
    });
    await store.verifyStateTeamEmail('reset.coord@allianceindia.org');

    // Approve then revoke
    const approveRes = await approveRegistrationRoute(
      new NextRequest(`http://localhost:3000/api/admin/registrations/${reg.id}/approve`, {
        method: 'POST',
        headers: {
          cookie: `evaluation_session_token=${adminSessionToken}`,
          origin: 'http://localhost:3000',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ assignedState: 'Maharashtra' }),
      }),
      { params: { id: reg.id } }
    );
    expect(approveRes.status).toBe(200);

    const revokeRes = await revokeRegistrationRoute(
      new NextRequest(`http://localhost:3000/api/admin/registrations/${reg.id}/revoke`, {
        method: 'POST',
        headers: {
          cookie: `evaluation_session_token=${adminSessionToken}`,
          origin: 'http://localhost:3000',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ reason: 'Testing reinstate & reset flow' }),
      }),
      { params: { id: reg.id } }
    );
    expect(revokeRes.status).toBe(200);

    // Approve without explicit reinstate:true must fail closed (403)
    const blockedApproveRes = await approveRegistrationRoute(
      new NextRequest(`http://localhost:3000/api/admin/registrations/${reg.id}/approve`, {
        method: 'POST',
        headers: {
          cookie: `evaluation_session_token=${adminSessionToken}`,
          origin: 'http://localhost:3000',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ assignedState: 'Maharashtra' }),
      }),
      { params: { id: reg.id } }
    );
    expect(blockedApproveRes.status).toBe(403);

    // Explicit reinstate:true succeeds and issues fresh welcome email + password + field invite
    MockEmailStore.clear();
    const reinstateRes = await approveRegistrationRoute(
      new NextRequest(`http://localhost:3000/api/admin/registrations/${reg.id}/approve`, {
        method: 'POST',
        headers: {
          cookie: `evaluation_session_token=${adminSessionToken}`,
          origin: 'http://localhost:3000',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ assignedState: 'Maharashtra', reinstate: true }),
      }),
      { params: { id: reg.id } }
    );
    expect(reinstateRes.status).toBe(200);
    const reinstated = await store.getStateTeamRegistrationById(reg.id);
    expect(reinstated?.status).toBe('APPROVED');
    expect((reinstated?.authVersion || 0) >= 2).toBe(true);

    const welcomeMail = MockEmailStore.getLastFor('reset.coord@allianceindia.org');
    expect(welcomeMail).toBeDefined();
    expect(welcomeMail!.subject).toBe('State Team registration approved for Maharashtra');
    expect(welcomeMail!.subject).toContain('approved');
    expect(welcomeMail!.html).toContain('147');
    expect(welcomeMail!.html).toContain('CSC-');
    expect(welcomeMail!.html).toContain('ALN-MH-');

    // Non-admin cannot delete registration
    const unauthDelRes = await deleteRegistrationRoute(
      new NextRequest(`http://localhost:3000/api/admin/registrations/${reg.id}`, {
        method: 'DELETE',
        headers: {
          'x-test-unauthenticated': 'true',
          origin: 'http://localhost:3000',
        },
      }),
      { params: { id: reg.id } }
    );
    expect(unauthDelRes.status).toBe(403);

    // Admin DELETE clears record so fresh signup works
    const delRes = await deleteRegistrationRoute(
      new NextRequest(`http://localhost:3000/api/admin/registrations/${reg.id}`, {
        method: 'DELETE',
        headers: {
          cookie: `evaluation_session_token=${adminSessionToken}`,
          origin: 'http://localhost:3000',
        },
      }),
      { params: { id: reg.id } }
    );
    expect(delRes.status).toBe(200);
    expect(await store.getStateTeamRegistrationByEmail('reset.coord@allianceindia.org')).toBeNull();

    const reSignup = await requestStateTeamOtp({
      firstName: 'Reset',
      lastName: 'Coordinator',
      workEmail: 'reset.coord@allianceindia.org',
      requestedState: 'Maharashtra',
      organization: 'Alliance India Fresh',
    });
    expect(reSignup.success).toBe(true);
  });
});
