/**
 * Dynamic Staff Access Gate — Unit & Integration Tests
 *
 * Tests:
 *  1. resolveStateByLgdNumericCode: valid, invalid, boundary
 *  2. getConfiguredAdminAccessCode: unset, collision, valid
 *  3. verifyLeaderGateCookieToken: round-trip, expired, tampered, missing
 *  4. verifyStaffAccessGateCode: state_team path, administration path, invalid, rate-limit
 *  5. POST /api/auth/staff-access/gate: HTTP surface
 *  6. GET /api/auth/leader/gate: requires cookie, returns contacts
 *  7. POST /api/admin/leader-access/sheet-bridge: list action, unconfigured admin code 503
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// ─────────────────────────────────────────────────────────────────────────────
// 1. resolveStateByLgdNumericCode
// ─────────────────────────────────────────────────────────────────────────────
describe('resolveStateByLgdNumericCode', () => {
  it('returns entry for a valid 3-digit LGD code (027 = Maharashtra)', async () => {
    const { resolveStateByLgdNumericCode } = await import('@/lib/constants/stateCatalog');
    const entry = resolveStateByLgdNumericCode('027');
    expect(entry).not.toBeNull();
    expect(entry!.canonicalName).toMatch(/maharashtra/i);
    expect(entry!.lgdNumericCode).toBe('027');
  });

  it('returns entry for first valid code (001)', async () => {
    const { resolveStateByLgdNumericCode } = await import('@/lib/constants/stateCatalog');
    const entry = resolveStateByLgdNumericCode('001');
    expect(entry).not.toBeNull();
    expect(entry!.lgdNumericCode).toBe('001');
  });

  it('returns null for out-of-range code (999)', async () => {
    const { resolveStateByLgdNumericCode } = await import('@/lib/constants/stateCatalog');
    expect(resolveStateByLgdNumericCode('999')).toBeNull();
  });

  it('returns null for empty string', async () => {
    const { resolveStateByLgdNumericCode } = await import('@/lib/constants/stateCatalog');
    expect(resolveStateByLgdNumericCode('')).toBeNull();
  });

  it('returns null for null', async () => {
    const { resolveStateByLgdNumericCode } = await import('@/lib/constants/stateCatalog');
    expect(resolveStateByLgdNumericCode(null)).toBeNull();
  });

  it('returns null for a non-numeric string', async () => {
    const { resolveStateByLgdNumericCode } = await import('@/lib/constants/stateCatalog');
    expect(resolveStateByLgdNumericCode('ABC')).toBeNull();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 2. getConfiguredAdminAccessCode
// ─────────────────────────────────────────────────────────────────────────────
describe('getConfiguredAdminAccessCode', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    vi.resetModules();
    process.env = { ...originalEnv };
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  it('returns null when ADMIN_PORTAL_ACCESS_CODE is unset', async () => {
    delete process.env.ADMIN_PORTAL_ACCESS_CODE;
    const { getConfiguredAdminAccessCode } = await import('@/lib/server/staffAccessGateService');
    expect(getConfiguredAdminAccessCode()).toBeNull();
  });

  it('returns null when ADMIN_PORTAL_ACCESS_CODE collides with zero-free State PIN (147) or LGD code (027/001)', async () => {
    process.env.ADMIN_PORTAL_ACCESS_CODE = '147';
    const { getConfiguredAdminAccessCode } = await import('@/lib/server/staffAccessGateService');
    expect(getConfiguredAdminAccessCode()).toBeNull();
  });

  it('returns null when ADMIN_PORTAL_ACCESS_CODE collides with LGD code (027)', async () => {
    process.env.ADMIN_PORTAL_ACCESS_CODE = '027';
    const { getConfiguredAdminAccessCode } = await import('@/lib/server/staffAccessGateService');
    expect(getConfiguredAdminAccessCode()).toBeNull();
  });

  it('returns null when ADMIN_PORTAL_ACCESS_CODE collides with LGD code (001)', async () => {
    process.env.ADMIN_PORTAL_ACCESS_CODE = '001';
    const { getConfiguredAdminAccessCode } = await import('@/lib/server/staffAccessGateService');
    expect(getConfiguredAdminAccessCode()).toBeNull();
  });

  it('returns the code when it is a valid non-colliding value', async () => {
    process.env.ADMIN_PORTAL_ACCESS_CODE = 'ADMIN-SECURE-9x';
    const { getConfiguredAdminAccessCode } = await import('@/lib/server/staffAccessGateService');
    expect(getConfiguredAdminAccessCode()).toBe('ADMIN-SECURE-9x');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 3. verifyLeaderGateCookieToken round-trip
// ─────────────────────────────────────────────────────────────────────────────
describe('verifyLeaderGateCookieToken', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    vi.resetModules();
    process.env = { ...originalEnv, SESSION_SECRET: 'test-signing-secret-min-32-chars-long' };
  });

  afterEach(() => {
    process.env = originalEnv;
    vi.resetModules();
  });

  it('round-trips: creates and immediately verifies a fresh token', async () => {
    const { createLeaderGateCookieToken, verifyLeaderGateCookieToken } =
      await import('@/lib/server/staffAccessGateService');
    const token = createLeaderGateCookieToken();
    expect(verifyLeaderGateCookieToken(token)).toBe(true);
  });

  it('rejects an expired token', async () => {
    const { createLeaderGateCookieToken, verifyLeaderGateCookieToken, ADMIN_GATE_TTL_MS } =
      await import('@/lib/server/staffAccessGateService');
    const pastNow = Date.now() - ADMIN_GATE_TTL_MS - 1000;
    const token = createLeaderGateCookieToken(pastNow);
    // verify at real now — token should have expired
    expect(verifyLeaderGateCookieToken(token, Date.now())).toBe(false);
  });

  it('rejects a tampered token (modified payload)', async () => {
    const { createLeaderGateCookieToken, verifyLeaderGateCookieToken } =
      await import('@/lib/server/staffAccessGateService');
    const token = createLeaderGateCookieToken();
    // Corrupt the first character of the payload portion
    const tampered = 'X' + token.slice(1);
    expect(verifyLeaderGateCookieToken(tampered)).toBe(false);
  });

  it('rejects undefined/null', async () => {
    const { verifyLeaderGateCookieToken } = await import('@/lib/server/staffAccessGateService');
    expect(verifyLeaderGateCookieToken(undefined)).toBe(false);
    expect(verifyLeaderGateCookieToken(null)).toBe(false);
    expect(verifyLeaderGateCookieToken('')).toBe(false);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 4. verifyStaffAccessGateCode
// ─────────────────────────────────────────────────────────────────────────────
describe('verifyStaffAccessGateCode', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    vi.resetModules();
    process.env = {
      ...originalEnv,
      SESSION_SECRET: 'test-signing-secret-min-32-chars-long',
      ADMIN_PORTAL_ACCESS_CODE: 'ADMIN-TEST-CODE-999',
      NODE_ENV: 'test',
    };
  });

  afterEach(() => {
    process.env = originalEnv;
    vi.resetModules();
  });

  it('returns state_team for zero-free State Gate PIN (147 = Maharashtra) across modal and heart channels, and rejects old 027/001', async () => {
    const { verifyStaffAccessGateCode } = await import('@/lib/server/staffAccessGateService');
    const result = await verifyStaffAccessGateCode({ rawCode: '147', clientIp: '127.0.0.1', channel: 'heart' });
    expect(result.ok).toBe(true);
    if (result.ok && result.mode === 'state_team') {
      expect(result.mode).toBe('state_team');
      expect(result.state).toMatch(/maharashtra/i);
      expect(result.stateGateCode).toBe('147');
      expect(result.redirectUrl).toBe('/staff/state/mh?gate=1');
    }

    // Legacy zero-padded codes (027, 001) must fail closed now that zero-free codes are live
    const oldMh = await verifyStaffAccessGateCode({ rawCode: '027', clientIp: '127.0.0.19', channel: 'modal' });
    expect(oldMh.ok).toBe(false);
    if (!oldMh.ok) expect(oldMh.code).toBe('INVALID_ACCESS_CODE');
  });

  it('returns state_team for zero-free code 111 (Jammu and Kashmir)', async () => {
    const { verifyStaffAccessGateCode } = await import('@/lib/server/staffAccessGateService');
    const result = await verifyStaffAccessGateCode({ rawCode: '111', clientIp: '127.0.0.2', channel: 'heart' });
    expect(result.ok).toBe(true);
    if (result.ok && result.mode === 'state_team') {
      expect(result.mode).toBe('state_team');
      expect(result.state).toBe('Jammu and Kashmir');
      expect(result.stateGateCode).toBe('111');
      expect(result.redirectUrl).toBe('/staff/state/jk?gate=1');
    }
  });

  it('returns administration with gateToken and leaders for the matching admin code', async () => {
    const { verifyStaffAccessGateCode } = await import('@/lib/server/staffAccessGateService');
    const result = await verifyStaffAccessGateCode({ rawCode: 'ADMIN-TEST-CODE-999', clientIp: '127.0.0.3' });
    expect(result.ok).toBe(true);
    if (result.ok && result.mode === 'administration') {
      expect(result.mode).toBe('administration');
      expect(result.redirectUrl).toBe('/leadership/login?gate=1');
      expect(typeof result.gateToken).toBe('string');
      expect(result.gateToken.length).toBeGreaterThan(10);
      // leaders array may be empty in test env but should not contain 'title'
      expect(Array.isArray(result.leaders)).toBe(true);
      for (const leader of result.leaders) {
        expect(leader).toHaveProperty('id');
        expect(leader).toHaveProperty('name');
        expect(leader).toHaveProperty('email');
        expect(leader).not.toHaveProperty('title');
      }
    }
  });

  it('returns INVALID_ACCESS_CODE 401 for an unrecognized code', async () => {
    const { verifyStaffAccessGateCode } = await import('@/lib/server/staffAccessGateService');
    const result = await verifyStaffAccessGateCode({ rawCode: 'WRONG-CODE', clientIp: '127.0.0.4' });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.statusCode).toBe(401);
      expect(result.code).toBe('INVALID_ACCESS_CODE');
    }
  });

  it('returns CODE_REQUIRED 400 for empty input', async () => {
    const { verifyStaffAccessGateCode } = await import('@/lib/server/staffAccessGateService');
    const result = await verifyStaffAccessGateCode({ rawCode: '', clientIp: '127.0.0.5' });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.statusCode).toBe(400);
      expect(result.code).toBe('CODE_REQUIRED');
    }
  });

  it('returns CODE_REQUIRED 400 for null input', async () => {
    const { verifyStaffAccessGateCode } = await import('@/lib/server/staffAccessGateService');
    const result = await verifyStaffAccessGateCode({ rawCode: null, clientIp: '127.0.0.6' });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('CODE_REQUIRED');
  });

  it('fails closed (INVALID_ACCESS_CODE) when ADMIN_PORTAL_ACCESS_CODE is unset and code is not an LGD code', async () => {
    process.env.ADMIN_PORTAL_ACCESS_CODE = '';
    const { verifyStaffAccessGateCode } = await import('@/lib/server/staffAccessGateService');
    const result = await verifyStaffAccessGateCode({ rawCode: 'SOME-CODE', clientIp: '127.0.0.7' });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.statusCode).toBe(401);
  });

  it('fails closed when ADMIN_PORTAL_ACCESS_CODE collides with a State Gate PIN (147) and input is that code', async () => {
    process.env.ADMIN_PORTAL_ACCESS_CODE = '147'; // collision — getConfiguredAdminAccessCode returns null
    const { verifyStaffAccessGateCode } = await import('@/lib/server/staffAccessGateService');
    // '147' IS a valid State Gate PIN, so it returns state_team (not administration)
    const result = await verifyStaffAccessGateCode({ rawCode: '147', clientIp: '127.0.0.8' });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.mode).toBe('state_team');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 5. POST /api/auth/staff-access/gate HTTP surface
// ─────────────────────────────────────────────────────────────────────────────
describe('POST /api/auth/staff-access/gate', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    vi.resetModules();
    process.env = {
      ...originalEnv,
      SESSION_SECRET: 'test-signing-secret-min-32-chars-long',
      ADMIN_PORTAL_ACCESS_CODE: 'HTTP-ADMIN-CODE-X9',
      NODE_ENV: 'test',
    };
  });

  afterEach(() => {
    process.env = originalEnv;
    vi.resetModules();
  });

  function makeGateRequest(body: unknown, origin = 'https://test.local'): Request {
    return new Request('https://test.local/api/auth/staff-access/gate', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        origin,
      },
      body: JSON.stringify(body),
    });
  }

  it('returns { mode: "state_team" } for a zero-free State Gate PIN (147)', async () => {
    const { POST } = await import('@/app/api/auth/staff-access/gate/route');
    const { NextRequest } = await import('next/server');
    const req = new NextRequest(makeGateRequest({ code: '147' }));
    const res = await POST(req);
    const json = await res.json();
    expect(res.status).toBe(200);
    expect(json.status).toBe('success');
    expect(json.mode).toBe('state_team');
    expect(json.data.state).toMatch(/maharashtra/i);
    expect(json.data.stateGateCode).toBe('147');
    expect(json.data.redirectUrl).toBe('/staff/state/mh?gate=1');
  });

  it('returns { mode: "administration" }, includes signed gateToken in JSON, and sets csc_admin_gate cookie for admin code', async () => {
    const { POST } = await import('@/app/api/auth/staff-access/gate/route');
    const { verifyLeaderGateCookieToken } = await import('@/lib/server/staffAccessGateService');
    const { NextRequest } = await import('next/server');
    const req = new NextRequest(makeGateRequest({ code: 'HTTP-ADMIN-CODE-X9' }));
    const res = await POST(req);
    const json = await res.json();
    expect(res.status).toBe(200);
    expect(json.mode).toBe('administration');
    expect(typeof json.gateToken).toBe('string');
    expect(json.data.gateToken).toBe(json.gateToken);
    expect(verifyLeaderGateCookieToken(json.gateToken)).toBe(true);
    expect(Array.isArray(json.data.leaders)).toBe(true);
    // Cookie should be set
    const cookieHeader = res.headers.get('set-cookie') || '';
    expect(cookieHeader).toContain('csc_admin_gate');
    expect(cookieHeader).toContain('HttpOnly');
    // Leaders must not contain title
    for (const l of json.data.leaders ?? []) {
      expect(l).not.toHaveProperty('title');
    }
  });

  it('returns 401 for an invalid code', async () => {
    const { POST } = await import('@/app/api/auth/staff-access/gate/route');
    const { NextRequest } = await import('next/server');
    const req = new NextRequest(makeGateRequest({ code: 'DEFINITELY-WRONG' }));
    const res = await POST(req);
    expect(res.status).toBe(401);
    const json = await res.json();
    expect(json.code).toBe('INVALID_ACCESS_CODE');
  });

  it('returns 400 for missing code', async () => {
    const { POST } = await import('@/app/api/auth/staff-access/gate/route');
    const { NextRequest } = await import('next/server');
    const req = new NextRequest(makeGateRequest({ code: '' }));
    const res = await POST(req);
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.code).toBe('CODE_REQUIRED');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 6. GET /api/auth/leader/gate
// ─────────────────────────────────────────────────────────────────────────────
describe('GET /api/auth/leader/gate', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    vi.resetModules();
    process.env = {
      ...originalEnv,
      SESSION_SECRET: 'test-signing-secret-min-32-chars-long',
      NODE_ENV: 'test',
    };
  });

  afterEach(() => {
    process.env = originalEnv;
    vi.resetModules();
  });

  it('returns 401 without a gate cookie', async () => {
    const { GET } = await import('@/app/api/auth/leader/gate/route');
    const { NextRequest } = await import('next/server');
    const req = new NextRequest(new Request('https://test.local/api/auth/leader/gate'));
    const res = await GET(req);
    expect(res.status).toBe(401);
    const json = await res.json();
    expect(json.code).toBe('AUTH_REQUIRED');
  });

  it('returns { leaders: [...] } array with { id, name, email } when valid gate cookie is present', async () => {
    const { createLeaderGateCookieToken, STAFF_ACCESS_GATE_COOKIE } =
      await import('@/lib/server/staffAccessGateService');
    const { GET } = await import('@/app/api/auth/leader/gate/route');
    const { NextRequest } = await import('next/server');

    const token = createLeaderGateCookieToken();
    const req = new NextRequest(new Request('https://test.local/api/auth/leader/gate', {
      headers: { Cookie: `${STAFF_ACCESS_GATE_COOKIE}=${token}` },
    }));
    const res = await GET(req);
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.status).toBe('success');
    expect(Array.isArray(json.data.leaders)).toBe(true);
    // Contacts must not expose job title
    for (const leader of json.data.leaders) {
      expect(leader).toHaveProperty('id');
      expect(leader).toHaveProperty('name');
      expect(leader).toHaveProperty('email');
      expect(leader).not.toHaveProperty('title');
    }
  });

  it('returns 401 when gate cookie is expired', async () => {
    const { createLeaderGateCookieToken, STAFF_ACCESS_GATE_COOKIE, ADMIN_GATE_TTL_MS } =
      await import('@/lib/server/staffAccessGateService');
    const { GET } = await import('@/app/api/auth/leader/gate/route');
    const { NextRequest } = await import('next/server');

    // Create token signed at a past timestamp so it's already expired
    const expiredAt = Date.now() - ADMIN_GATE_TTL_MS - 5000;
    const token = createLeaderGateCookieToken(expiredAt);

    const req = new NextRequest(new Request('https://test.local/api/auth/leader/gate', {
      headers: { Cookie: `${STAFF_ACCESS_GATE_COOKIE}=${token}` },
    }));
    const res = await GET(req);
    expect(res.status).toBe(401);
  });

  it('succeeds via X-Admin-Gate header when NO cookies are sent (Firebase Hosting cookie-stripping fallback)', async () => {
    const { createLeaderGateCookieToken } =
      await import('@/lib/server/staffAccessGateService');
    const { GET } = await import('@/app/api/auth/leader/gate/route');
    const { NextRequest } = await import('next/server');

    const token = createLeaderGateCookieToken();
    const req = new NextRequest(new Request('https://test.local/api/auth/leader/gate', {
      headers: { 'X-Admin-Gate': token },
    }));
    const res = await GET(req);
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.status).toBe('success');
    expect(Array.isArray(json.data.leaders)).toBe(true);
    for (const leader of json.data.leaders) {
      expect(leader).toHaveProperty('id');
      expect(leader).toHaveProperty('name');
      expect(leader).toHaveProperty('email');
      expect(leader).not.toHaveProperty('title');
    }
  });

  it('succeeds via valid X-Admin-Gate header even when an expired csc_admin_gate cookie is present', async () => {
    const { createLeaderGateCookieToken, STAFF_ACCESS_GATE_COOKIE, ADMIN_GATE_TTL_MS } =
      await import('@/lib/server/staffAccessGateService');
    const { GET } = await import('@/app/api/auth/leader/gate/route');
    const { NextRequest } = await import('next/server');

    const expiredToken = createLeaderGateCookieToken(Date.now() - ADMIN_GATE_TTL_MS - 5000);
    const validToken = createLeaderGateCookieToken();
    const req = new NextRequest(new Request('https://test.local/api/auth/leader/gate', {
      headers: {
        Cookie: `${STAFF_ACCESS_GATE_COOKIE}=${expiredToken}`,
        'X-Admin-Gate': validToken,
      },
    }));
    const res = await GET(req);
    expect(res.status).toBe(200);
  });

  it('rejects tampered or expired X-Admin-Gate header tokens with 401 when no cookies are sent', async () => {
    const { createLeaderGateCookieToken, ADMIN_GATE_TTL_MS } =
      await import('@/lib/server/staffAccessGateService');
    const { GET } = await import('@/app/api/auth/leader/gate/route');
    const { NextRequest } = await import('next/server');

    const freshToken = createLeaderGateCookieToken();
    const tamperedToken = 'X' + freshToken.slice(1);
    const tamperedReq = new NextRequest(new Request('https://test.local/api/auth/leader/gate', {
      headers: { 'X-Admin-Gate': tamperedToken },
    }));
    expect((await GET(tamperedReq)).status).toBe(401);

    const expiredToken = createLeaderGateCookieToken(Date.now() - ADMIN_GATE_TTL_MS - 5000);
    const expiredReq = new NextRequest(new Request('https://test.local/api/auth/leader/gate', {
      headers: { 'X-Admin-Gate': expiredToken },
    }));
    expect((await GET(expiredReq)).status).toBe(401);
  });

  it('succeeds when only an active Leadership __session unified cookie is present (no csc_admin_gate)', async () => {
    process.env.COOKIE_STRATEGY = 'unified';
    const {
      MemoryLeaderAuthStore,
      setLeaderAuthStoreForTesting,
      getLeaderAuthStore,
    } = await import('@/lib/server/leaderAuthStore');
    const { getActiveLeaderIdentities } = await import('@/lib/server/leaderIdentityStore');
    const { signUnifiedSession, UNIFIED_SESSION_COOKIE_NAME } = await import('@/lib/server/unifiedSessionCookie');
    const { LEADER_ABSOLUTE_LIFETIME_MS } = await import('@/lib/server/leaderSessionStore');
    const { GET } = await import('@/app/api/auth/leader/gate/route');
    const { NextRequest } = await import('next/server');

    setLeaderAuthStoreForTesting(new MemoryLeaderAuthStore());
    try {
      const leader = getActiveLeaderIdentities()[0];
      expect(leader).toBeDefined();

      const store = getLeaderAuthStore();
      const now = Date.now();
      await store.createChallenge({
        challengeId: 'chg-unified-gate-test',
        leaderId: leader.id,
        email: leader.email,
        codeHash: 'hash-123',
        deviceBindingHash: 'dev-123',
        userAgentHash: 'ua-123',
        ip: '127.0.0.1',
        createdAt: now,
        expiresAt: now + 60_000,
        failedAttempts: 0,
        isUsed: false,
        isLocked: false,
      });
      const consumed = await store.consumeChallengeAndCreateSession({
        challengeId: 'chg-unified-gate-test',
        submittedCodeHash: 'hash-123',
        deviceBindingHash: 'dev-123',
        leader,
        now,
        absoluteLifetimeMs: LEADER_ABSOLUTE_LIFETIME_MS,
      });
      expect(consumed.success).toBe(true);

      const unified = signUnifiedSession({
        leaderSessionId: consumed.session!.sessionId,
        iat: now,
        exp: now + LEADER_ABSOLUTE_LIFETIME_MS,
      });

      const req = new NextRequest(new Request('https://test.local/api/auth/leader/gate', {
        headers: { Cookie: `${UNIFIED_SESSION_COOKIE_NAME}=${unified}` },
      }));
      const res = await GET(req);
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.status).toBe('success');
      expect(Array.isArray(json.data.leaders)).toBe(true);
    } finally {
      setLeaderAuthStoreForTesting(null);
    }
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 7. POST /api/admin/leader-access/sheet-bridge & Email PIN Content
// ─────────────────────────────────────────────────────────────────────────────
describe('POST /api/admin/leader-access/sheet-bridge', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    vi.resetModules();
    process.env = {
      ...originalEnv,
      NODE_ENV: 'test',
      SESSION_SECRET: 'test-signing-secret-min-32-chars-long',
    };
  });

  afterEach(() => {
    process.env = originalEnv;
    vi.resetModules();
  });

  it('returns 503 BRIDGE_NOT_CONFIGURED when SHEET_INVITATION_BRIDGE_SECRET is unset', async () => {
    delete process.env.SHEET_INVITATION_BRIDGE_SECRET;
    const { POST } = await import('@/app/api/admin/leader-access/sheet-bridge/route');
    const { NextRequest } = await import('next/server');
    const req = new NextRequest(new Request('https://test.local/api/admin/leader-access/sheet-bridge', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', origin: 'https://test.local' },
      body: JSON.stringify({ action: 'list' }),
    }));
    const res = await POST(req);
    expect(res.status).toBe(503);
    const json = await res.json();
    expect(json.code).toBe('BRIDGE_NOT_CONFIGURED');
  });

  it('action=list returns allowlisted administrator contacts { id, name, email } without titles', async () => {
    process.env.SHEET_INVITATION_BRIDGE_SECRET = 'test-bridge-secret-value-min-32ch';
    const { resetLeaderIdentitiesForTesting } = await import('@/lib/server/leaderIdentityStore');
    const { setLeaderAuthStoreForTesting, MemoryLeaderAuthStore } = await import('@/lib/server/leaderAuthStore');
    const { setOnboardingStoreForTesting, MemoryOnboardingStore } = await import('@/lib/server/onboardingStore');
    setLeaderAuthStoreForTesting(new MemoryLeaderAuthStore());
    setOnboardingStoreForTesting(new MemoryOnboardingStore());
    resetLeaderIdentitiesForTesting();

    const { POST } = await import('@/app/api/admin/leader-access/sheet-bridge/route');
    const { NextRequest } = await import('next/server');
    const req = new NextRequest(new Request('https://test.local/api/admin/leader-access/sheet-bridge', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        origin: 'https://test.local',
        'x-invitation-bridge-secret': 'test-bridge-secret-value-min-32ch',
      },
      body: JSON.stringify({ actorEmail: 'rajiv.menon@example.org', action: 'list' }),
    }));
    const res = await POST(req);
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.status).toBe('success');
    expect(json.administrators.length).toBeGreaterThanOrEqual(2);
    for (const contact of json.administrators) {
      expect(contact).toHaveProperty('id');
      expect(contact).toHaveProperty('name');
      expect(contact).toHaveProperty('email');
      expect(contact).not.toHaveProperty('title');
    }
  });

  it('returns 503 ADMIN_GATE_NOT_CONFIGURED when ADMIN_PORTAL_ACCESS_CODE is unset and action=send is attempted', async () => {
    process.env.SHEET_INVITATION_BRIDGE_SECRET = 'test-bridge-secret-value-min-32ch';
    process.env.ADMIN_PORTAL_ACCESS_CODE = '';
    const { resetLeaderIdentitiesForTesting } = await import('@/lib/server/leaderIdentityStore');
    const { setLeaderAuthStoreForTesting, MemoryLeaderAuthStore } = await import('@/lib/server/leaderAuthStore');
    const { setOnboardingStoreForTesting, MemoryOnboardingStore } = await import('@/lib/server/onboardingStore');
    setLeaderAuthStoreForTesting(new MemoryLeaderAuthStore());
    setOnboardingStoreForTesting(new MemoryOnboardingStore());
    resetLeaderIdentitiesForTesting();

    const { POST } = await import('@/app/api/admin/leader-access/sheet-bridge/route');
    const { NextRequest } = await import('next/server');
    const req = new NextRequest(new Request('https://test.local/api/admin/leader-access/sheet-bridge', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        origin: 'https://test.local',
        'x-invitation-bridge-secret': 'test-bridge-secret-value-min-32ch',
      },
      body: JSON.stringify({
        actorEmail: 'rajiv.menon@example.org',
        action: 'send',
        targetEmail: 'ananya.roy@example.org',
        targetId: 'lead-ananya-roy',
      }),
    }));
    const res = await POST(req);
    expect(res.status).toBe(503);
    const json = await res.json();
    expect(json.code).toBe('ADMIN_GATE_NOT_CONFIGURED');
  });

  it('action=send dispatches ADMIN_PORTAL_ACCESS_CODE email strictly to target administrator and never leaks code in JSON', async () => {
    process.env.SHEET_INVITATION_BRIDGE_SECRET = 'test-bridge-secret-value-min-32ch';
    process.env.ADMIN_PORTAL_ACCESS_CODE = 'ADMIN-SECRET-GATE-2026';
    const { resetLeaderIdentitiesForTesting } = await import('@/lib/server/leaderIdentityStore');
    const { setLeaderAuthStoreForTesting, MemoryLeaderAuthStore } = await import('@/lib/server/leaderAuthStore');
    const { setOnboardingStoreForTesting, MemoryOnboardingStore } = await import('@/lib/server/onboardingStore');
    const { MockEmailStore } = await import('@/lib/server/emailProvider');
    MockEmailStore.clear();
    setLeaderAuthStoreForTesting(new MemoryLeaderAuthStore());
    setOnboardingStoreForTesting(new MemoryOnboardingStore());
    resetLeaderIdentitiesForTesting();

    const { POST } = await import('@/app/api/admin/leader-access/sheet-bridge/route');
    const { NextRequest } = await import('next/server');
    const req = new NextRequest(new Request('https://test.local/api/admin/leader-access/sheet-bridge', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        origin: 'https://test.local',
        'x-invitation-bridge-secret': 'test-bridge-secret-value-min-32ch',
      },
      body: JSON.stringify({
        actorEmail: 'rajiv.menon@example.org',
        action: 'send',
        targetEmail: 'ananya.roy@example.org',
        targetId: 'lead-ananya-roy',
      }),
    }));
    const res = await POST(req);
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.status).toBe('success');
    expect(json.deliveredTo).toBe('ananya.roy@example.org');
    expect(JSON.stringify(json)).not.toContain('ADMIN-SECRET-GATE-2026');

    const sentMail = MockEmailStore.getLastFor('ananya.roy@example.org');
    expect(sentMail).toBeDefined();
    expect(sentMail!.html).toContain('ADMIN-SECRET-GATE-2026');
    expect(sentMail!.text).toContain('ADMIN-SECRET-GATE-2026');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 8. State Gate PIN in Welcome/Approval & Invitation Emails
// ─────────────────────────────────────────────────────────────────────────────
describe('State Gate PIN in Approval & Invitation Emails', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    vi.resetModules();
    process.env = {
      ...originalEnv,
      NODE_ENV: 'test',
      SESSION_SECRET: 'test-signing-secret-min-32-chars-long',
    };
  });

  afterEach(() => {
    process.env = originalEnv;
    vi.resetModules();
  });

  it('sendCoordinatorApprovalNotificationEmail includes the zero-free 3-digit State PIN (147 for Maharashtra)', async () => {
    const { sendCoordinatorApprovalNotificationEmail, MockEmailStore } = await import('@/lib/server/emailProvider');
    MockEmailStore.clear();

    const res = await sendCoordinatorApprovalNotificationEmail({
      coordinatorEmail: 'coord.mh@example.org',
      coordinatorName: 'Meera Joshi',
      state: 'Maharashtra',
      portalUrl: 'https://staging.example.org/app',
    });

    expect(res.success).toBe(true);
    const sent = MockEmailStore.getLastFor('coord.mh@example.org');
    expect(sent).toBeDefined();
    expect(sent!.html).toContain('147');
    expect(sent!.text).toContain('147');
    expect(sent!.html).toContain('Maharashtra');
  });

  it('sendStateTeamAccessInvitationEmail includes both zero-free 3-digit State PIN (146 for Gujarat) and single-use invitation code', async () => {
    const { sendStateTeamAccessInvitationEmail, MockEmailStore } = await import('@/lib/server/emailProvider');
    MockEmailStore.clear();

    const res = await sendStateTeamAccessInvitationEmail({
      to: 'new.coord@example.org',
      recipientName: 'Kiran Patel',
      assignedState: 'Gujarat',
      plainCode: 'ALN-GJ-9A8B-7C6D',
      issuedBy: 'rajiv.menon@example.org',
      expiresAtIso: '2026-12-03T12:00:00.000Z',
      portalUrl: 'https://staging.example.org/app',
    });

    expect(res.success).toBe(true);
    const sent = MockEmailStore.getLastFor('new.coord@example.org');
    expect(sent).toBeDefined();
    expect(sent!.html).toContain('146');
    expect(sent!.text).toContain('146');
    expect(sent!.html).toContain('ALN-GJ-9A8B-7C6D');
    expect(sent!.text).toContain('ALN-GJ-9A8B-7C6D');
  });

  it('verifyStateTeamOtp dispatches welcome approval email containing 3-digit State PIN after invite redemption', async () => {
    const { MemoryOnboardingStore, setOnboardingStoreForTesting } = await import('@/lib/server/onboardingStore');
    const { requestStateTeamOtp, verifyStateTeamOtp } = await import('@/lib/server/stateTeamAuthChallenge');
    const { generatePlaintextInvitationCode, createInvitationVerifierPair } = await import('@/lib/server/invitationCrypto');
    const { MockEmailStore } = await import('@/lib/server/emailProvider');

    MockEmailStore.clear();
    const memStore = new MemoryOnboardingStore();
    setOnboardingStoreForTesting(memStore);

    const inviteCode = generatePlaintextInvitationCode('Maharashtra');
    const { salt, verifier } = createInvitationVerifierPair(inviteCode);
    await memStore.createStateTeamAccessInvitation({
      invitedEmail: 'invite.redeem@example.org',
      assignedState: 'Maharashtra',
      codeSalt: salt,
      codeVerifier: verifier,
      issuedBy: 'rajiv.menon@example.org',
      expiresAt: Date.now() + 86400000,
    });

    await requestStateTeamOtp({
      firstName: 'Anita',
      lastName: 'Rao',
      workEmail: 'invite.redeem@example.org',
      requestedState: 'Maharashtra',
      organization: 'Alliance Partner',
      invitationCode: inviteCode,
    });

    const otpMail = MockEmailStore.getLastFor('invite.redeem@example.org')!;
    MockEmailStore.clear();

    const verifyRes = await verifyStateTeamOtp({
      workEmail: 'invite.redeem@example.org',
      code: otpMail.otp!,
    });

    expect(verifyRes.success).toBe(true);
    expect(verifyRes.status).toBe('APPROVED');

    const welcomeMail = MockEmailStore.getLastFor('invite.redeem@example.org');
    expect(welcomeMail).toBeDefined();
    expect(welcomeMail!.subject).toMatch(/approved/i);
    expect(welcomeMail!.html).toContain('147');
    expect(welcomeMail!.text).toContain('147');
  });
});

describe('Phase 2 Hardening: Leader Gate, State Route Slugs & Cross-State Isolation', () => {
  const ORIGINAL_ENV = { ...process.env };

  beforeEach(() => {
    process.env = { ...ORIGINAL_ENV };
    process.env.SESSION_SECRET = 'phase2-hardening-test-secret-32chars!';
    process.env.ADMIN_PORTAL_ACCESS_CODE = '134';
    process.env.STATE_GATE_ENFORCED = 'true';
    process.env.LEADERSHIP_EMAIL_AUTH_ENABLED = 'true';
  });

  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
  });

  it('resolveStateByRouteSlug resolves ISO/name slugs cleanly and blocks raw LGD numeric PINs', async () => {
    const { resolveStateByRouteSlug, getStateRouteSlug } = await import('@/lib/constants/stateCatalog');
    const mh = resolveStateByRouteSlug('mh');
    expect(mh?.canonicalName).toBe('Maharashtra');
    expect(mh?.lgdNumericCode).toBe('027');
    expect(getStateRouteSlug(mh!)).toBe('mh');

    expect(resolveStateByRouteSlug('maharashtra')?.canonicalName).toBe('Maharashtra');
    expect(resolveStateByRouteSlug('jammu-and-kashmir')?.canonicalName).toBe('Jammu and Kashmir');
    // Must NEVER allow numeric PINs as URL slugs
    expect(resolveStateByRouteSlug('027')).toBeNull();
    expect(resolveStateByRouteSlug('001')).toBeNull();
  });

  it('blocks /api/auth/leader/request-code and verify-code without Admin Gate when gate is active', async () => {
    const { MemoryLeaderAuthStore, setLeaderAuthStoreForTesting } = await import('@/lib/server/leaderAuthStore');
    const { POST: reqPost } = await import('@/app/api/auth/leader/request-code/route');
    const { POST: verPost } = await import('@/app/api/auth/leader/verify-code/route');
    const { POST: gatePost } = await import('@/app/api/auth/staff-access/gate/route');
    const { getActiveLeaderIdentities } = await import('@/lib/server/leaderIdentityStore');
    const { NextRequest } = await import('next/server');

    setLeaderAuthStoreForTesting(new MemoryLeaderAuthStore());
    const leader = getActiveLeaderIdentities()[0];

    const unGatedReq = new NextRequest(new Request('https://test.local/api/auth/leader/request-code', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: leader.email }),
    }));
    expect((await reqPost(unGatedReq)).status).toBe(401);

    const unGatedVerify = new NextRequest(new Request('https://test.local/api/auth/leader/verify-code', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: leader.email, code: '123456' }),
    }));
    expect((await verPost(unGatedVerify)).status).toBe(401);

    // Verify 134 via gate endpoint using heart channel
    const gateRes = await gatePost(new NextRequest(new Request('https://test.local/api/auth/staff-access/gate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '203.0.113.10' },
      body: JSON.stringify({ code: '134', channel: 'heart' }),
    })));
    expect(gateRes.status).toBe(200);
    const gateJson = await gateRes.json();
    expect(gateJson.mode).toBe('administration');
    expect(gateJson.data.gateToken).toBeTruthy();

    // Zero-free State Team codes (147, 111) ARE accepted on channel='heart' -> return state_team WITHOUT setting csc_admin_gate;
    // legacy zero codes (027, 001) MUST be rejected with 401
    for (const legacyPin of ['027', '001']) {
      const heartLegacyReject = await gatePost(
        new NextRequest(
          new Request('https://test.local/api/auth/staff-access/gate', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '203.0.113.99' },
            body: JSON.stringify({ code: legacyPin, channel: 'heart' }),
          })
        )
      );
      expect(heartLegacyReject.status).toBe(401);
      const rejectJson = await heartLegacyReject.json();
      expect(rejectJson.code).toBe('INVALID_ACCESS_CODE');
      expect(rejectJson.stateGateToken).toBeUndefined();
      expect(rejectJson.gateToken).toBeUndefined();
    }

    const heartMhRes = await gatePost(
      new NextRequest(
        new Request('https://test.local/api/auth/staff-access/gate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '203.0.113.98' },
          body: JSON.stringify({ code: '147', channel: 'heart' }),
        })
      )
    );
    expect(heartMhRes.status).toBe(200);
    const heartMhJson = await heartMhRes.json();
    expect(heartMhJson.mode).toBe('state_team');
    expect(heartMhJson.data.stateGateCode).toBe('147');
    expect(heartMhJson.data.redirectUrl).toBe('/staff/state/mh?gate=1');
    expect(heartMhJson.gateToken).toBeUndefined();
    expect(heartMhRes.headers.get('set-cookie') || '').toContain('csc_state_gate');
    expect(heartMhRes.headers.get('set-cookie') || '').not.toContain('csc_admin_gate');

    // Now /request-code succeeds when X-Admin-Gate header is provided
    const gatedReq = new NextRequest(new Request('https://test.local/api/auth/leader/request-code', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Admin-Gate': gateJson.data.gateToken,
      },
      body: JSON.stringify({ email: leader.email }),
    }));
    const gatedRes = await reqPost(gatedReq);
    expect(gatedRes.status).toBe(200);
  });

  it('enforces state gate token & rejects cross-state PIN or cross-state coordinator OTP requests', async () => {
    const { MemoryOnboardingStore, setOnboardingStoreForTesting } = await import('@/lib/server/onboardingStore');
    const { MockEmailStore } = await import('@/lib/server/emailProvider');
    const { POST: gatePost } = await import('@/app/api/auth/staff-access/gate/route');
    const { POST: loginOtpPost } = await import('@/app/api/auth/state-team/login-otp/request/route');
    const { NextRequest } = await import('next/server');

    MockEmailStore.clear();
    const memStore = new MemoryOnboardingStore();
    setOnboardingStoreForTesting(memStore);

    // Seed an approved Jammu & Kashmir coordinator
    const created = await memStore.createStateTeamRegistration({
      firstName: 'Amina',
      lastName: 'Mir',
      workEmail: 'amina.jk@example.org',
      requestedState: 'Jammu & Kashmir',
      organization: 'JK Partner',
    });
    await memStore.verifyStateTeamEmail('amina.jk@example.org');
    await memStore.approveStateTeamRegistration(created.id, 'admin@example.org', 'Jammu & Kashmir');

    // Dedicated Maharashtra gate rejects J&K zero-free code 111 with 403 state mismatch
    const mismatchGateRes = await gatePost(new NextRequest(new Request('https://test.local/api/auth/staff-access/gate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '203.0.113.11' },
      body: JSON.stringify({ code: '111', expectedState: 'Maharashtra', channel: 'modal' }),
    })));
    expect(mismatchGateRes.status).toBe(403);

    // Correct Maharashtra gate (147) issues stateGateToken scoped to Maharashtra
    const mhGateRes = await gatePost(new NextRequest(new Request('https://test.local/api/auth/staff-access/gate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '203.0.113.11' },
      body: JSON.stringify({ code: '147', expectedState: 'Maharashtra', channel: 'modal' }),
    })));
    expect(mhGateRes.status).toBe(200);
    const mhJson = await mhGateRes.json();
    expect(mhJson.mode).toBe('state_team');
    expect(mhJson.data.state).toBe('Maharashtra');
    expect(mhJson.data.stateGateCode).toBe('147');
    expect(mhJson.data.stateGateToken).toBeTruthy();

    // GET /api/auth/staff-access/gate verifies same-state token (200) and blocks mismatched state (403)
    const { GET: gateGet } = await import('@/app/api/auth/staff-access/gate/route');
    const getMhOk = await gateGet(new NextRequest(new Request('https://test.local/api/auth/staff-access/gate?expectedState=Maharashtra', {
      headers: { 'X-State-Gate': mhJson.data.stateGateToken },
    })));
    expect(getMhOk.status).toBe(200);
    const getJkMismatch = await gateGet(new NextRequest(new Request('https://test.local/api/auth/staff-access/gate?expectedState=Jammu%20and%20Kashmir', {
      headers: { 'X-State-Gate': mhJson.data.stateGateToken },
    })));
    expect(getJkMismatch.status).toBe(403);

    // Un-gated request to login-otp/request is blocked with 401
    const unGatedOtpRes = await loginOtpPost(new NextRequest(new Request('https://test.local/api/auth/state-team/login-otp/request', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workEmail: 'amina.jk@example.org' }),
    })));
    expect(unGatedOtpRes.status).toBe(401);

    // Using Maharashtra state gate token for a J&K coordinator is rejected with 403 and sends NO email
    const crossStateOtpRes = await loginOtpPost(new NextRequest(new Request('https://test.local/api/auth/state-team/login-otp/request', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-State-Gate': mhJson.data.stateGateToken,
      },
      body: JSON.stringify({ workEmail: 'amina.jk@example.org', expectedState: 'Maharashtra' }),
    })));
    expect(crossStateOtpRes.status).toBe(403);
    expect(MockEmailStore.getLastFor('amina.jk@example.org')).toBeUndefined();
  });
});
