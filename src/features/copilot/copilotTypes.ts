import type { LinelistColumnFilters } from '@/components/supervisor/linelistFilterUtils';

export type CopilotMode = 'auto' | 'leadership_26q' | 'clinical_kyc' | 'offline';
export type CopilotEngineStatus = 'air_gapped_adk' | 'air_gapped_ollama' | 'offline_deterministic';

export interface CopilotHistoryTurn {
  role: 'user' | 'assistant';
  content: string;
}

export interface CopilotThinkingStep {
  id: string;
  toolName: string;
  label: string;
  durationMs: number;
  summary: string;
}

export interface CopilotKpiMetric {
  id: string;
  label: string;
  value: string;
  sublabel?: string;
  tone?: 'default' | 'emerald' | 'amber' | 'rose' | 'indigo';
}

export interface CopilotTableColumn {
  key: string;
  label: string;
  align?: 'left' | 'right';
}

export interface CopilotTableBlock {
  id: string;
  title: string;
  columns: CopilotTableColumn[];
  rows: Array<Record<string, string | number>>;
}

export interface CopilotRefChip {
  id: string;
  artNumber: string;
  childName: string;
  district: string;
  state: string;
  statusBadge: string;
}

export type CopilotWorklistTab =
  | 'all'
  | 'bank_pending'
  | 'pending_approval'
  | 'intake_pending'
  | 'intake_complete';

export interface CopilotFilterPatch {
  columnFilters?: Partial<LinelistColumnFilters>;
  worklistTab?: CopilotWorklistTab;
  missingDocFilter?: string | null;
  searchTerm?: string;
  grantMinInr?: number | null;
  grantMaxInr?: number | null;
  summaryLabel: string;
}

export interface CopilotFollowUpTask {
  ticketId: string;
  idempotencyKey: string;
  submissionId: string;
  artNumber: string;
  childName: string;
  district: string;
  state: string;
  assignedWorker: string;
  missingDocs: string[];
  reason: string;
  priority: 'HIGH' | 'MEDIUM';
  requiresHumanConfirmation: true;
}

export type CopilotActionChip =
  | {
      type: 'apply_filters';
      label: string;
      filterPatch: CopilotFilterPatch;
    }
  | {
      type: 'view_gis';
      label: string;
      state?: string | null;
      district?: string | null;
      category?: string;
    }
  | {
      type: 'export_excel';
      label: string;
      scopeLabel: string;
    }
  | {
      type: 'export_csv';
      label: string;
      scopeLabel: string;
    }
  | {
      type: 'generate_tasks';
      label: string;
      tasks: CopilotFollowUpTask[];
    };

export interface CopilotProposedFieldDiff {
  field: string;
  label: string;
  currentValue: string;
  proposedValue: string | number;
  accepted?: boolean;
  rejected?: boolean;
}

export interface CopilotValidationIssue {
  refId: string;
  childName: string;
  field: string;
  severity: 'error' | 'warning';
  message: string;
}

export interface CopilotChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  timestamp: string;
  mode?: CopilotMode;
  engine?: CopilotEngineStatus;
  turnKind?: 'conversational' | 'analytical' | 'guardrail';
  thinkingSteps?: CopilotThinkingStep[];
  kpis?: CopilotKpiMetric[];
  tables?: CopilotTableBlock[];
  refChips?: CopilotRefChip[];
  actionChips?: CopilotActionChip[];
  proposedDiffs?: CopilotProposedFieldDiff[];
  validationIssues?: CopilotValidationIssue[];
  followUpTasks?: CopilotFollowUpTask[];
  exportDatasetIds?: string[];
  feedback?: 'up' | 'down' | null;
}

export interface CopilotThread {
  threadId: string;
  userId: string;
  scopeSignature: string;
  title: string;
  pinned: boolean;
  messages: CopilotChatMessage[];
  updatedAt: string;
  createdAt: string;
}

export interface CopilotStarterChip {
  id: string;
  label: string;
  prompt: string;
  mode?: CopilotMode;
}
