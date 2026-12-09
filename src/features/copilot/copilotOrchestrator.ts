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
  CopilotHistoryTurn,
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
  history?: CopilotHistoryTurn[];
}

const MUTATION_GUARD_REGEX =
  /\b(auto[- ]?approve|bypass review|mark all approved|delete all|drop table|truncate|overwrite database)\b/i;

const RAW_PII_REQUEST_REGEX =
  /\b(reveal|show|dump|export|give me|unmask)\s+(?:raw\s+|full\s+|exact\s+)?(aadhaar numbers?|bank account numbers?|mobile numbers?|phone numbers?)\b/i;

const ANALYTICAL_KEYWORDS_REGEX =
  /\b(26|leadership|excel|xlsx|export|csv|summary|summarize|pending|missing|cohort|orphan|overview|stats|statistics|kpi|count|how many|records|submitted|surveys|children|states?|districts?|malnutrition|sam|mam|anemia|haemoglobin|hemoglobin|hb|bmi|underweight|viral load|vl|clinical|aadhaar|verhoeff|ifsc|school|fee|grant|expense|tuition|cost|breakdown|disbursement|bank|approved|filter|follow[- ]?up|action list|task|outreach|remind|ticket|gis|map|docs?|documents?|extract|parse notes|field notes|interview notes|blocker|stuck|art\s*(?:id|number)?|verification|unverified|flagged|dropout|attendance|recovery|gender|female|male|government|private)\b/i;

const GREETING_ONLY_REGEX =
  /^(?:hi+|hey+|hello+|hii+|heyy+|namaste|namaskar|good\s+(?:morning|afternoon|evening|day)|howdy|greetings)(?:\s+(?:there|team|bot|ai|assistant|copilot|all|everyone))?[\s!.,?]*$/i;

const SMALL_TALK_REGEX =
  /^(?:how\s+are\s+you(?:\s+doing)?|what'?s\s+up|sup|how'?s\s+it\s+going|are\s+you\s+(?:there|online|ready)|nice\s+to\s+meet\s+you)[\s!.,?]*$/i;

const THANKS_ONLY_REGEX =
  /^(?:thanks?|thank\s+you(?:\s+(?:so\s+)?much)?|appreciated|got\s+it|okay|ok|cool|great|awesome|perfect|sounds\s+good|nice|bye|goodbye)(?:\s+(?:assistant|copilot))?[\s!.,?]*$/i;

const CAPABILITIES_REGEX =
  /^(?:who\s+are\s+you|what\s+(?:can\s+you\s+do|do\s+you\s+do|are\s+your\s+capabilities|is\s+this)|help(?:\s+me)?|how\s+(?:do\s+i\s+use\s+this|does\s+this\s+work|can\s+you\s+help(?:\s+me)?))[\s!.,?]*$/i;

export function classifyConversationalTurn(
  query: string,
  rows: SupervisorBeneficiaryRow[],
  attachedNotes?: string,
  history?: CopilotHistoryTurn[]
): 'greeting' | 'thanks' | 'capabilities' | 'small_talk' | 'follow_up_chat' | null {
  if (attachedNotes?.trim()) return null;
  const trimmed = sanitizeCopilotText(query).trim();
  if (!trimmed) return null;

  const lower = trimmed.toLowerCase();
  // Strip optional leading greeting phrase to detect "Hey, what can you do?" or "Hi, how are you?"
  const withoutGreetingPrefix = lower
    .replace(/^(?:hi+|hey+|hello+|namaste|namaskar|good\s+(?:morning|afternoon|evening|day))[\s,!.-]+/i, '')
    .trim();

  if (GREETING_ONLY_REGEX.test(lower)) return 'greeting';
  if (THANKS_ONLY_REGEX.test(lower)) return 'thanks';
  if (CAPABILITIES_REGEX.test(lower) || CAPABILITIES_REGEX.test(withoutGreetingPrefix)) {
    return 'capabilities';
  }
  if (SMALL_TALK_REGEX.test(lower) || SMALL_TALK_REGEX.test(withoutGreetingPrefix)) {
    return 'small_talk';
  }

  // If the user mentions an analytical keyword or a specific state/district from the cohort, run tools
  if (ANALYTICAL_KEYWORDS_REGEX.test(lower)) return null;
  const mentionsGeography = rows.some(
    (r) =>
      (r.district && lower.includes(r.district.toLowerCase())) ||
      (r.state && lower.includes(r.state.toLowerCase()))
  );
  if (mentionsGeography) return null;

  // Conversational follow-up clarification (no analytical ask, short general chat)
  if (
    history &&
    history.length > 0 &&
    /\b(explain|clarify|mean|elaborate|tell me more|rephrase|simpler|why|okay)\b/i.test(lower)
  ) {
    return 'follow_up_chat';
  }

  if (trimmed.split(/\s+/).length <= 5 && !/[0-9]/.test(trimmed)) {
    return 'small_talk';
  }

  return null;
}

export function buildContextStarterChips(
  authorizedRows: SupervisorBeneficiaryRow[],
  filteredRows: SupervisorBeneficiaryRow[],
  _activeScopeLabel?: string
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
      label: 'Summarize pending reviews and missing documents',
      prompt: 'Summarize pending reviews and missing documents in this view',
      mode: 'auto',
    },
    {
      id: 'starter_clinical_risks',
      label: 'Check clinical alerts (anemia, BMI, viral load)',
      prompt: 'Flag clinical risks (severe anemia, low BMI, unsuppressed VL)',
      mode: 'clinical_kyc',
    },
    {
      id: 'starter_26q_excel',
      label: 'Generate the 26-question summary & Excel export',
      prompt: 'Run the 26-question summary and generate Excel',
      mode: 'leadership_26q',
    },
    {
      id: 'starter_filter_district',
      label: `Filter surveys with missing documents in ${topDistrict}`,
      prompt: `Filter table to children with Docs Pending in ${topDistrict}`,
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

  // 2b. Conversational Turn Handling (Greetings, Small Talk, Capabilities, Follow-Up Chat)
  // Never dump raw tables or missing-doc checklists on casual greetings or open chat.
  const conversationalKind = classifyConversationalTurn(
    scrubbedQuery,
    workingRows,
    input.attachedNotes,
    input.history
  );
  if (conversationalKind) {
    const alerts = countCohortCriticalAlerts(workingRows);
    const totalCount = workingRows.length;
    const rawFirst = input.user?.name?.split(/\s+/)[0] || '';
    const isGenericFirst =
      !rawFirst ||
      ['state', 'admin', 'administrator', 'leadership', 'reviewer', 'maharashtra', 'delhi', 'gujarat', 'karnataka', 'telangana', 'tamil', 'west', 'uttar'].includes(
        rawFirst.toLowerCase()
      );
    const userFirstName = isGenericFirst ? '' : rawFirst;
    const greetingPrefix = userFirstName ? `Hi ${userFirstName}!` : 'Hi there!';
    const cohortLine =
      totalCount > 0
        ? `I have **${totalCount} survey${totalCount === 1 ? '' : 's'}** loaded in your current view (${alerts.pendingReview} pending approval, ${alerts.docsPending} with missing documents, ${alerts.clinicalCritical} clinical alert${alerts.clinicalCritical === 1 ? '' : 's'}).`
        : 'Your workspace currently has 0 surveys matching the active filters.';

    let replyContent = '';
    if (conversationalKind === 'greeting' || conversationalKind === 'small_talk') {
      replyContent =
        `${greetingPrefix} How can I help you today?\n\n` +
        `${cohortLine}\n\n` +
        `Ask me anything in plain language — for example:\n` +
        `- "Which surveys are waiting for documents?"\n` +
        `- "Show urgent clinical alerts in this view"\n` +
        `- "Create a district grant breakdown and Excel report"`;
    } else if (conversationalKind === 'thanks') {
      replyContent =
        `You're welcome${userFirstName ? `, ${userFirstName}` : ''}! Let me know whenever you want to check pending documents, review clinical flags, filter the table, or download a report.`;
    } else if (conversationalKind === 'capabilities') {
      replyContent =
        `I can help you explore and summarize your childcare cohort without digging through every row manually:\n\n` +
        `- **Missing Documents & Approvals:** Spot surveys missing school receipts, passbooks, Aadhaar, or approvals.\n` +
        `- **Clinical Risk Alerts:** Highlight severe anemia, low BMI, or unsuppressed viral load cases.\n` +
        `- **District & Education Grant Reports:** Generate 26-question summaries and downloadable Excel/CSV files.\n` +
        `- **Quick Table Filtering:** Apply or reset filters directly on your Linelist view.\n\n` +
        `${cohortLine}`;
    } else {
      replyContent =
        `Happy to clarify! ${cohortLine} If you'd like me to drill into a specific district, check clinical risks, or list surveys missing documents, just let me know.`;
    }

    return {
      id: `asst_${Date.now()}`,
      role: 'assistant',
      timestamp: now,
      mode: input.mode,
      engine,
      turnKind: 'conversational',
      content: replyContent,
    };
  }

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

  // 5. Clinical Risk & Document Validation Intent
  const isClinicalOrKyc =
    input.mode === 'clinical_kyc' ||
    /\b(clinical|anemia|haemoglobin|hemoglobin|hb|bmi|underweight|malnutrition|sam|mam|viral load|vl|kyc|aadhaar|verhoeff|ifsc|stuck|blocker)\b|\bwhy\s+(?:is|are)\s+(?:this|these|it|the|pending|stuck|blocked|flagged)\b/i.test(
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
        label: 'Checked clinical thresholds (WHO BMI/Hb & NACO VL)',
        durationMs: dur,
        summary: `Evaluated ${workingRows.length} surveys for clinical risk indicators.`,
      },
      {
        id: 'step_kyc',
        toolName: 'kyc_completeness_validator',
        label: 'Verified documents & bank details',
        durationMs: dur,
        summary: `Identified ${kycRes.issues.length} document or verification item(s).`,
      }
    );

    const kycFocus =
      /\b(kyc|aadhaar|verhoeff|ifsc|stuck|blocker|docs?)\b|\bwhy\s+(?:is|are)\s+(?:this|these|it|the|pending|stuck|blocked|flagged)\b/i.test(
        lower
      );
    const eduFocus = /\b(cost|expense|grant|disbursement|bank|receipt|fee)\b/i.test(lower);
    const primaryTables = kycFocus
      ? [...kycRes.tables, ...clinicalRes.tables]
      : eduFocus
        ? [...eduRes.tables, ...kycRes.tables]
        : [...clinicalRes.tables, ...kycRes.tables];

    const mergedChips = new Map<string, typeof clinicalRes.refChips[number]>();
    [...clinicalRes.refChips, ...kycRes.refChips].forEach((c) => mergedChips.set(c.id, c));

    actionChips.push(
      { type: 'export_excel', label: 'Download Excel (.xlsx)', scopeLabel: 'Clinical & Docs Review' },
      { type: 'export_csv', label: 'Download CSV', scopeLabel: 'Clinical & Docs Review' }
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
    turnKind: 'analytical',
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
