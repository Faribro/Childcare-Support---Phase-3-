import React, { Suspense } from 'react';
import { notFound } from 'next/navigation';
import { resolveStateByRouteSlug } from '@/lib/constants/stateCatalog';
import { StateTeamPortalPageClient } from '@/components/auth/StateTeamPortalPageClient';

export default function StateTeamPortalPage({
  params,
}: {
  params: { stateSlug: string };
}) {
  const entry = resolveStateByRouteSlug(params?.stateSlug);
  if (!entry) {
    notFound();
  }

  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-slate-900 flex items-center justify-center text-teal-200 text-sm">
          Loading {entry.canonicalName} State Team Portal...
        </div>
      }
    >
      <StateTeamPortalPageClient
        canonicalStateName={entry.canonicalName}
        stateIsoCode={entry.isoCode}
      />
    </Suspense>
  );
}
