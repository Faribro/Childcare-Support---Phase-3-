import { NextRequest, NextResponse } from 'next/server';
import { buildGoogleAuthUrl, attachOAuthStateCookie, isGoogleOAuthConfigured } from '@/lib/server/googleAuth';
import { resolveSafeRedirectUrl } from '@/lib/server/appUrl';
import { sanitizeReturnUrl } from '@/lib/auth/returnUrl';

export async function GET(req: NextRequest) {
  const rawReturnTo = req.nextUrl.searchParams.get('returnUrl') || req.nextUrl.searchParams.get('returnTo');
  const returnTo = sanitizeReturnUrl(rawReturnTo, '/app');

  if (!isGoogleOAuthConfigured()) {
    const redirectUrl = resolveSafeRedirectUrl(returnTo, req);
    redirectUrl.searchParams.set('onboarding', 'direct');
    redirectUrl.searchParams.set('notice', 'google_auth_not_configured');
    return NextResponse.redirect(redirectUrl);
  }

  const { authUrl, stateToken } = buildGoogleAuthUrl(req, returnTo);

  const response = NextResponse.redirect(authUrl);
  attachOAuthStateCookie(response, stateToken, req);

  return response;
}
