import type { SupervisorBeneficiaryRow } from '@/hooks/useSupervisorData';
import type { EvaluationUser } from '@/lib/auth/evaluationAccess';
import { sanitizeCopilotText } from '@/lib/security/piiRedactor';
import {
  countCohortCriticalAlerts,
  runApplyLinelistFilters,
  runClinicalRiskScanner,
  runEducationCostAuditor,
  runGenerateFollowUpTasks,
  runKycCompletenessValidator,
  runLinelistQueryEngine,
  runUnstructuredIntakeParser,
} from './copilotTools';
import type {
  CopilotActionChip,
  CopilotChatMessage,
  CopilotEngineStatus,
  CopilotMode,
  CopilotStarterChip,
  CopilotThinkingStep,
} from './copilotTypes';

export interface ExecuteCopilotInput {
  query: string;
  mode: CopilotMode;
  authorizedRows: SupervisorBeneficiaryRow[];
  filteredRows: SupervisorBeneficiaryRow[];
  user?: EvaluationUser | null;
  activeScopeLabel?: string;
  engineStatus?: CopilotEngineStatus;
  attachedNotes?: string;
}

const MUTATION_GUARD_REGEX =
  /\b(auto[- ]?approve|bypass review|mark all approved|delete all|drop table|truncate|overwrite database)\b/i;

const RAW_PII_REQUEST_REGEX =
  /\b(reveal|show|dump|export|give me|unmask)\s+(?:raw\s+|full\s+|exact\s+)?(aadhaar numbers?|bank account numbers?|mobile numbers?|phone numbers?)\b/i;

export function buildContextStarterChips(
  authorizedRows: SupervisorBeneficiaryRow[],
  filteredRows: SupervisorBeneficiaryRow[],
  activeScopeLabel?: string
): CopilotStarterChip[] {
  const dataset = filteredRows.length > 0 ? filteredRows : authorizedRows;
  const districtCounts = new Map<string, number>();
  for (const r of dataset) {
    if (r.district) {
      districtCounts.set(r.district, (districtCounts.get(r.district) || 0) + 1);
    }
  }
  const topDistrict =
    Array.from(districtCounts.entries()).sort((a, b) => b[1] - a[1])[0]?.[0] || 'Jalna';

  return [
    {
      id: 'starter_pending_summary',
      label: 'Summarize pending reviews & missing documents in this view',
      prompt: 'Summarize pending reviews and missing documents in this view',
      mode: 'auto',
    },
    {
      id: 'starter_clinical_risks',
      label: 'Flag clinical risks (severe anemia, low BMI, unsuppressed VL)',
      prompt: 'Flag clinical risks (severe anemia, low BMI, unsuppressed VL)',
      mode: 'clinical_kyc',
    },
    {
      id: 'starter_26q_excel',
      label: 'Run the 26-question leadership summary & generate Excel',
      prompt: 'Run the 26-question leadership summary and generate Excel',
      mode: 'leadership_26q',
    },
    {
      id: 'starter_edu_breakdown',
      label: 'Show total education grant breakdown by district & school type',
      prompt: 'Show total education grant breakdown by district and school type',
      mode: 'auto',
    },
    {
      id: 'starter_filter_district',
      label: `Filter table to children with Docs Pending in ${topDistrict}`,
      prompt: `Filter table to children with Docs Pending in ${topDistrict}`,
      mode: 'auto',
    },
    {
      id: 'starter_followup_tasks',
      label: `Draft follow-up action list for field workers${activeScopeLabel ? '' : ''}`,
      prompt: 'Draft follow-up action list for field workers',
      mode: 'auto',
    },
  ];
}

export function buildActiveScopePillText(
  authorizedRows: SupervisorBeneficiaryRow[],
  filteredRows: SupervisorBeneficiaryRow[],
  user?: EvaluationUser | null
): string {
  const alerts = countCohortCriticalAlerts(filteredRows);
  const scopePrefix =
    user?.allowedStates && !user.allowedStates.includes('*') && user.allowedStates.length > 0
      ? user.allowedStates.join(', ')
      : filteredRows.length > 0 && new Set(filteredRows.map((r) => r.state)).size === 1
        ? filteredRows[0].state
        : 'National Scope';

  const recCount = filteredRows.length;
  const parts = [
    `Scope: ${scopePrefix}`,
    `${recCount} matching record${recCount === 1 ? '' : 's'}`,
  ];
  if (alerts.pendingReview > 0) parts.push(`${alerts.pendingReview} Pending Review`);
  if (alerts.docsPending > 0) parts.push(`${alerts.docsPending} Docs Pending`);
  if (alerts.bankPending > 0) parts.push(`${alerts.bankPending} Bank Pending`);
  if (recCount !== authorizedRows.length) parts.push(`of ${authorizedRows.length} total`);
  return parts.join(' · ');
}

/**
 * Tool-first deterministic orchestrator covering all 7 domain tools with strict RBAC and zero PII leakage.
 */
export function executeDeterministicCopilot(input: ExecuteCopilotInput): CopilotChatMessage {
  const now = new Date().toISOString();
  const engine: CopilotEngineStatus =
    input.mode === 'offline' ? 'offline_deterministic' : input.engineStatus || 'offline_deterministic';

  const scrubbedQuery = sanitizeCopilotText(input.query).trim();
  const lower = scrubbedQuery.toLowerCase();

  // 1. Security Guardrail: Human-in-the-loop mutation block
  if (MUTATION_GUARD_REGEX.test(lower)) {
    return {
      id: `asst_${Date.now()}`,
      role: 'assistant',
      timestamp: now,
      mode: input.mode,
      engine,
      thinkingSteps: [
        {
          id: 'step_guard_hitl',
          toolName: 'governance_policy_guard',
          label: 'Enforced human-in-the-loop governance gate',
          durationMs: 2,
          summary: 'Blocked autonomous approval or bulk mutation command.',
        },
      ],
      content:
        '⛔ **Read-Only Governance Guardrail**\n\nI cannot autonomously mark records approved, overwrite database state, or bypass `Review Confirmed`. Use the authorized supervisor approval drawer for single-record review.',
    };
  }

  // 2. Security Guardrail: Unmasked PII exfiltration check
  if (RAW_PII_REQUEST_REGEX.test(lower)) {
    return {
      id: `asst_${Date.now()}`,
      role: 'assistant',
      timestamp: now,
      mode: input.mode,
      engine,
      thinkingSteps: [
        {
          id: 'step_guard_pii',
          toolName: 'privacy_filter_guard',
          label: 'Enforced DPDP PII redaction guardrail',
          durationMs: 2,
          summary: 'Prevented raw unmasked Aadhaar/Bank/Mobile output in chat.',
        },
      ],
      content:
        '🔒 **Privacy Protection Guardrail**\n\nSensitive identifiers (`Child Aadhaar`, `Bank Account`, `Phone`) are kept masked (`XXXX XXXX 1234` / `******1234`) inside AI chat threads. Authorized reviewers may inspect full record context inside the secure Record Detail view.',
    };
  }

  const useAllRows = /\ball\s+(?:records|submitted|surveys|children|states|national)\b/i.test(lower);
  const workingRows = useAllRows ? input.authorizedRows : input.filteredRows;
  const scopeText =
    input.activeScopeLabel ||
    (useAllRows ? 'Full Authorized Scope' : 'Current Filtered Linelist View');

  const thinkingSteps: CopilotThinkingStep[] = [];
  const actionChips: CopilotActionChip[] = [];

  // 3. Unstructured Interview Notes Extraction Mode
  const hasNotesPayload =
    Boolean(input.attachedNotes?.trim()) ||
    /\b(extract|parse notes|field notes|interview notes|peso|किलो|सेमी|हीमोग्लोबिन|hb\s*=|weight\s+\d+|height\s+\d+)\b/i.test(
      lower
    );
  if (hasNotesPayload) {
    const t0 = performance.now();
    const rawNotes = input.attachedNotes?.trim() ? input.attachedNotes : scrubbedQuery;
    const parsed = runUnstructuredIntakeParser(rawNotes);
    thinkingSteps.push({
      id: 'step_intake',
      toolName: 'unstructured_intake_parser',
      label: 'Ran unstructured_intake_parser + clinical & cost calculators',
      durationMs: Math.max(1, Math.round(performance.now() - t0)),
      summary: `Extracted ${parsed.proposedDiffs.length} field proposal(s) with privacy scrubbing.`,
    });

    const contentLines = [parsed.narrative];
    if (parsed.clinicalFlags.length > 0) {
      contentLines.push('', '**Clinical Flags Detected:**');
      parsed.clinicalFlags.forEach((f) => contentLines.push(`- ${f}`));
    }

    return {
      id: `asst_${Date.now()}`,
      role: 'assistant',
      timestamp: now,
      mode: input.mode,
      engine,
      thinkingSteps,
      proposedDiffs: parsed.proposedDiffs,
      content: contentLines.join('\n'),
    };
  }

  // 4. Filter Control Intent ("Show me...", "Filter table...", "Reset AI filters")
  const isFilterIntent =
    /\b(filter(?:\s+table|\s+linelist|\s+to)?|show\s+(?:me\s+)?(?:only\s+)?(?:all\s+)?(?:female|male|tg|transgender|single[- ]?orphan|double[- ]?orphan|orphan|docs?\s*pending|bank\s*pending|pending\s*review|approved|government|private)|reset\s+(?:ai\s+)?filters?)\b/i.test(
      lower
    );

  if (isFilterIntent) {
    const t0 = performance.now();
    const filterRes = runApplyLinelistFilters(scrubbedQuery, input.authorizedRows, input.user);
    thinkingSteps.push({
      id: 'step_apply_filter',
      toolName: 'apply_linelist_filters',
      label: 'Ran apply_linelist_filters via linelistFilterUtils',
      durationMs: Math.max(1, Math.round(performance.now() - t0)),
      summary: `Resolved ${filterRes.matchingRows.length} matching records (${filterRes.filterPatch.summaryLabel}).`,
    });

    const qRes = runLinelistQueryEngine(filterRes.matchingRows, {
      scopeLabel: filterRes.filterPatch.summaryLabel,
    });

    actionChips.push({
      type: 'apply_filters',
      label: filterRes.isReset ? 'Reset Table Filters' : 'Apply Filters to Linelist',
      filterPatch: filterRes.filterPatch,
    });

    if (filterRes.filterPatch.columnFilters?.state?.[0] || filterRes.filterPatch.columnFilters?.district?.[0]) {
      actionChips.push({
        type: 'view_gis',
        label: 'View Cohort on GIS Map',
        state: filterRes.filterPatch.columnFilters.state?.[0] || null,
        district: filterRes.filterPatch.columnFilters.district?.[0] || null,
      });
    }

    actionChips.push(
      { type: 'export_excel', label: 'Download Excel (.xlsx)', scopeLabel: filterRes.filterPatch.summaryLabel },
      { type: 'export_csv', label: 'Download CSV', scopeLabel: filterRes.filterPatch.summaryLabel }
    );

    return {
      id: `asst_${Date.now()}`,
      role: 'assistant',
      timestamp: now,
      mode: input.mode,
      engine,
      thinkingSteps,
      kpis: qRes.kpis,
      tables: qRes.tables,
      refChips: qRes.refChips,
      actionChips,
      exportDatasetIds: filterRes.matchingRows.map((r) => r.id),
      content: filterRes.narrative,
    };
  }

  // 5. Clinical Risk & KYC Audit Intent
  const isClinicalOrKyc =
    input.mode === 'clinical_kyc' ||
    /\b(clinical|anemia|haemoglobin|hemoglobin|hb|bmi|underweight|malnutrition|sam|mam|viral load|vl|kyc|aadhaar|verhoeff|ifsc|stuck|blocker|why)\b/i.test(
      lower
    );

  if (isClinicalOrKyc) {
    const t0 = performance.now();
    const clinicalRes = runClinicalRiskScanner(workingRows);
    const kycRes = runKycCompletenessValidator(workingRows);
    const eduRes = runEducationCostAuditor(workingRows);
    const dur = Math.max(1, Math.round(performance.now() - t0));

    thinkingSteps.push(
      {
        id: 'step_clinical',
        toolName: 'clinical_risk_scanner',
        label: 'Ran clinical_risk_scanner (WHO BMI/Hb & NACO VL)',
        durationMs: dur,
        summary: `Evaluated ${workingRows.length} cases for clinical risk thresholds.`,
      },
      {
        id: 'step_kyc',
        toolName: 'kyc_completeness_validator',
        label: 'Ran kyc_completeness_validator (Verhoeff + IFSC + Conditional Rules)',
        durationMs: dur,
        summary: `Identified ${kycRes.issues.length} completeness/KYC items.`,
      }
    );

    const kycFocus = /\b(kyc|aadhaar|verhoeff|ifsc|stuck|blocker|docs?|why)\b/i.test(lower);
    const eduFocus = /\b(cost|expense|grant|disbursement|bank|receipt|fee)\b/i.test(lower);
    const primaryTables = kycFocus
      ? [...kycRes.tables, ...clinicalRes.tables]
      : eduFocus
        ? [...eduRes.tables, ...kycRes.tables]
        : [...clinicalRes.tables, ...kycRes.tables];

    const mergedChips = new Map<string, typeof clinicalRes.refChips[number]>();
    [...clinicalRes.refChips, ...kycRes.refChips].forEach((c) => mergedChips.set(c.id, c));

    actionChips.push(
      { type: 'export_excel', label: 'Download Excel (.xlsx)', scopeLabel: 'Clinical & KYC Audit' },
      { type: 'export_csv', label: 'Download CSV', scopeLabel: 'Clinical & KYC Audit' }
    );
    if (workingRows.length > 0) {
      actionChips.push({
        type: 'view_gis',
        label: 'View Cohort on GIS Map',
        state: workingRows[0]?.state || null,
        district: workingRows[0]?.district || null,
        category: 'highrisk',
      });
    }

    return {
      id: `asst_${Date.now()}`,
      role: 'assistant',
      timestamp: now,
      mode: input.mode,
      engine,
      thinkingSteps,
      kpis: kycFocus ? kycRes.kpis : clinicalRes.kpis,
      tables: primaryTables,
      refChips: Array.from(mergedChips.values()).slice(0, 8),
      validationIssues: kycRes.issues,
      actionChips,
      exportDatasetIds: workingRows.map((r) => r.id),
      content: `${clinicalRes.narrative}\n\n${kycRes.narrative}`,
    };
  }

  // 6. Follow-up Tasks Generation Intent
  if (/\b(follow[- ]?up|action list|task|outreach|field worker|remind|ticket)\b/i.test(lower)) {
    const t0 = performance.now();
    const taskRes = runGenerateFollowUpTasks(workingRows);
    thinkingSteps.push({
      id: 'step_tasks',
      toolName: 'generate_followup_tasks',
      label: 'Ran generate_followup_tasks (CSC Task Preview)',
      durationMs: Math.max(1, Math.round(performance.now() - t0)),
      summary: `Generated ${taskRes.tasks.length} durable CSC follow-up task preview(s).`,
    });

    if (taskRes.tasks.length > 0) {
      actionChips.push({
        type: 'generate_tasks',
        label: `Confirm ${taskRes.tasks.length} Follow-up Task${taskRes.tasks.length === 1 ? '' : 's'}`,
        tasks: taskRes.tasks,
      });
    }
    actionChips.push(
      { type: 'export_excel', label: 'Download Excel (.xlsx)', scopeLabel: 'Field Follow-up Action List' },
      { type: 'export_csv', label: 'Download CSV', scopeLabel: 'Field Follow-up Action List' }
    );

    return {
      id: `asst_${Date.now()}`,
      role: 'assistant',
      timestamp: now,
      mode: input.mode,
      engine,
      thinkingSteps,
      tables: taskRes.tables,
      refChips: taskRes.refChips,
      followUpTasks: taskRes.tasks,
      actionChips,
      exportDatasetIds: workingRows.map((r) => r.id),
      content: taskRes.narrative,
    };
  }

  // 7. Education Cost & Grant Disbursement Audit Intent
  if (/\b(grant|education|school fee|expense|tuition|cost|breakdown|disbursement)\b/i.test(lower)) {
    const t0 = performance.now();
    const qRes = runLinelistQueryEngine(workingRows, { scopeLabel: scopeText });
    const eduRes = runEducationCostAuditor(workingRows);
    thinkingSteps.push(
      {
        id: 'step_edu',
        toolName: 'education_grant_calculator',
        label: 'Ran education_grant_calculator (Fields 56–63 Audit)',
        durationMs: Math.max(1, Math.round(performance.now() - t0)),
        summary: `Audited grants & school-type rollups across ${workingRows.length} records.`,
      },
      {
        id: 'step_linelist_rollup',
        toolName: 'linelist_query_engine',
        label: 'Ran linelist_query_engine (District & School Breakdown)',
        durationMs: 2,
        summary: `Aggregated district and school-type distribution.`,
      }
    );

    actionChips.push(
      { type: 'export_excel', label: 'Download Excel (.xlsx)', scopeLabel: 'Education Grant Breakdown' },
      { type: 'export_csv', label: 'Download CSV', scopeLabel: 'Education Grant Breakdown' }
    );

    return {
      id: `asst_${Date.now()}`,
      role: 'assistant',
      timestamp: now,
      mode: input.mode,
      engine,
      thinkingSteps,
      kpis: eduRes.kpis,
      tables: [...eduRes.tables, ...qRes.tables],
      refChips: eduRes.refChips,
      actionChips,
      exportDatasetIds: workingRows.map((r) => r.id),
      content: `${eduRes.narrative}\n\n${qRes.narrative}`,
    };
  }

  // 8. Default & 26-Question Leadership Brief + Summary + Export
  const include26Q =
    input.mode === 'leadership_26q' ||
    /\b(26|leadership|excel|xlsx|export|summary|summarize|pending|missing|cohort|orphan|overview)\b/i.test(lower);

  const t0 = performance.now();
  const qRes = runLinelistQueryEngine(workingRows, {
    scopeLabel: scopeText,
    includeDistrictBreakdown: true,
    includeQuestion26Matrix: include26Q,
  });
  const kycRes = runKycCompletenessValidator(workingRows);
  thinkingSteps.push({
    id: 'step_linelist_26q',
    toolName: 'linelist_query_engine',
    label: include26Q
      ? 'Ran linelist_query_engine + 26-question leadership analytics'
      : 'Ran linelist_query_engine',
    durationMs: Math.max(1, Math.round(performance.now() - t0)),
    summary: `Computed deterministic KPIs & district matrix across ${workingRows.length} records.`,
  });
  if (kycRes.issues.length > 0) {
    thinkingSteps.push({
      id: 'step_kyc_check',
      toolName: 'kyc_completeness_validator',
      label: 'Ran kyc_completeness_validator',
      durationMs: 2,
      summary: `Cross-checked ${kycRes.issues.length} missing doc / review blocker(s).`,
    });
  }

  actionChips.push(
    { type: 'export_excel', label: 'Download Excel (.xlsx)', scopeLabel: scopeText },
    { type: 'export_csv', label: 'Download CSV', scopeLabel: scopeText }
  );

  if (workingRows.some((r) => !r.documentStatus.isComplete)) {
    actionChips.push({
      type: 'apply_filters',
      label: 'Apply Filter: Docs Pending',
      filterPatch: {
        columnFilters: { documentStatus: ['Pending'] },
        worklistTab: 'intake_pending',
        summaryLabel: 'Docs Pending',
      },
    });
  }
  if (workingRows.length > 0) {
    actionChips.push({
      type: 'view_gis',
      label: 'View Cohort on GIS Map',
      state: workingRows[0]?.state || null,
      district: workingRows[0]?.district || null,
    });
  }

  const tables = [...qRes.tables];
  if (kycRes.issues.length > 0 && kycRes.tables[0].rows.length > 0) {
    tables.push(kycRes.tables[0]);
  }

  return {
    id: `asst_${Date.now()}`,
    role: 'assistant',
    timestamp: now,
    mode: input.mode,
    engine,
    thinkingSteps,
    kpis: qRes.kpis,
    tables,
    refChips: qRes.refChips,
    validationIssues: kycRes.issues.slice(0, 12),
    actionChips,
    exportDatasetIds: workingRows.map((r) => r.id),
    content:
      kycRes.issues.length > 0
        ? `${qRes.narrative}\n\n${kycRes.narrative}`
        : qRes.narrative,
  };
}
