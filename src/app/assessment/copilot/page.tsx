'use client';

import React from 'react';
import { AppShell } from '@/components/layout/AppShell';
import { OfflineAssessmentCopilotWorkspace } from '@/components/assessment/OfflineAssessmentCopilotWorkspace';

export default function OfflineAssessmentCopilotPage() {
  return (
    <AppShell>
      <OfflineAssessmentCopilotWorkspace />
    </AppShell>
  );
}
