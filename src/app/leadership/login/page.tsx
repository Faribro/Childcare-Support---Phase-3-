'use client';

import React, { Suspense } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { LeadershipOtpFlow } from '@/components/auth/LeadershipOtpFlow';

/**
 * Validates and sanitizes returnUrl to prevent open redirect vulnerabilities.
 * Must begin with '/' and not start with '//' or '/\' or specify an absolute scheme.
 */
function sanitizeReturnUrl(rawUrl?: string | null): string {
  if (!rawUrl || typeof rawUrl !== 'string') return '/supervisor';
  const trimmed = rawUrl.trim();
  if (
    trimmed.startsWith('/') &&
    !trimmed.startsWith('//') &&
    !trimmed.startsWith('/\\') &&
    !trimmed.includes('://')
  ) {
    return trimmed;
  }
  return '/supervisor';
}

function LeadershipLoginCard() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const safeReturnUrl = sanitizeReturnUrl(searchParams?.get('returnUrl'));
  const gateUnlocked = searchParams?.get('gate') === '1';

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col justify-center items-center p-4 sm:p-6 text-slate-900">
      <div className="w-full max-w-md bg-white text-slate-900 rounded-3xl shadow-xl border border-slate-200 overflow-hidden animate-in fade-in duration-200 motion-reduce:animate-none">
        {/* Body with shared LeadershipOtpFlow */}
        <div className="p-6 sm:p-8 space-y-6">
          <LeadershipOtpFlow
            isModal={false}
            gateUnlocked={gateUnlocked}
            requireAccessGate={true}
            onSuccess={() => {
              router.push(safeReturnUrl);
            }}
            onCancel={() => {
              router.push('/app');
            }}
          />

          {/* Navigation link */}
          <div className="pt-4 border-t border-slate-200 text-center">
            <Link
              href="/app"
              className="text-xs text-slate-500 hover:text-slate-800 font-medium inline-flex items-center gap-1 transition-colors"
            >
              ← Return to Field Worker Workspace
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}

export default function LeadershipLoginPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-slate-50 flex items-center justify-center text-slate-600 text-sm">
          Loading Alliance India Administration Portal...
        </div>
      }
    >
      <LeadershipLoginCard />
    </Suspense>
  );
}
