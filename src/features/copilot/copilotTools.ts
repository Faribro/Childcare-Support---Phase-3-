import {
  filterBeneficiaryRows,
  INITIAL_COLUMN_FILTERS,
  normalizeFilterValue,
  type LinelistColumnFilters,
} from '@/components/supervisor/linelistFilterUtils';
import type { SupervisorBeneficiaryRow } from '@/hooks/useSupervisorData';
import type { EvaluationUser } from '@/lib/auth/evaluationAccess';
import {
  calculateBMI,
  classifyBMICategory,
  classifyHbCategory,
} from '@/lib/clinical/nutritionCalculations';
import { classifyVLCategoryPolicy } from '@/lib/clinical/viralLoadPolicy';
import { isCurrentRegimenApplicable } from '@/lib/clinical/artStatusLogic';
import { deriveSubmissionStages } from '@/lib/shared/submissionStages';
import {
  computeEducationTotal,
  IFSC_REGEX,
  isValidAadhaarVerhoeff,
} from '@/lib/schemas/assessment83';
import { INDIAN_STATES_AND_UTS } from '@/lib/constants/indianStates';
import { maskLastFour, sanitizeCopilotText } from '@/lib/security/piiRedactor';
import type {
  CopilotFilterPatch,
  CopilotFollowUpTask,
  CopilotKpiMetric,
  CopilotProposedFieldDiff,
  CopilotRefChip,
  CopilotTableBlock,
  CopilotValidationIssue,
  CopilotWorklistTab,
} from './copilotTypes';

export interface CohortAlertCounts {
  totalAlerts: number;
  clinicalCritical: number;
  docsPending: number;
  pendingReview: number;
  bankPending: number;
}

export function applyGrantRangeToRows(
  rows: SupervisorBeneficiaryRow[],
  minInr?: number | null,
  maxInr?: number | null
): SupervisorBeneficiaryRow[] {
  return rows.filter((r) => {
    const grant = Number(r.grantAmount || 0);
    if (typeof minInr === 'number' && !Number.isNaN(minInr) && grant < minInr) return false;
    if (typeof maxInr === 'number' && !Number.isNaN(maxInr) && grant > maxInr) return false;
    return true;
  });
}

export function countCohortCriticalAlerts(rows: SupervisorBeneficiaryRow[]): CohortAlertCounts {
  let clinicalCritical = 0;
  let docsPending = 0;
  let pendingReview = 0;
  let bankPending = 0;

  for (const r of rows) {
    const stages = r.stages || deriveSubmissionStages(r.rawRecord || r);
    if (!r.isApproved) pendingReview += 1;
    if (r.isApproved && stages.bankWorkflow === 'pending') bankPending += 1;
    if (!r.documentStatus.isComplete) docsPending += 1;

    const age = r.age ?? 8;
    const raw = r.rawRecord || {};
    const hb = parseFloat(String(r.hemoglobin || raw.hemoglobin || ''));
    const hbCat = !Number.isNaN(hb) && hb > 0 ? classifyHbCategory(hb, age) : r.hbCategory;
    const vlRes = classifyVLCategoryPolicy({
      viralLoad: r.viralLoad || raw.viralLoad || '',
      vlStatus: raw.vlStatus || raw.health?.vlStatus || 'Tested in last 6 months',
    });
    const isCriticalBmi = r.bmiCategory === 'Severe Underweight';
    const isCriticalHb = hbCat === 'Severe Anemia';
    const isCriticalVl = vlRes.isUnsuppressed || String(r.vlCategory).toLowerCase().includes('unsuppressed');
    if (isCriticalBmi || isCriticalHb || isCriticalVl) {
      clinicalCritical += 1;
    }
  }

  return {
    totalAlerts: clinicalCritical + docsPending + bankPending,
    clinicalCritical,
    docsPending,
    pendingReview,
    bankPending,
  };
}

export function toRefChips(rows: SupervisorBeneficiaryRow[], limit: number = 8): CopilotRefChip[] {
  return rows.slice(0, limit).map((r) => ({
    id: r.id,
    artNumber: r.artNumber || r.id.slice(0, 10),
    childName: r.childName,
    district: r.district || '—',
    state: r.state || '—',
    statusBadge: r.isApproved
      ? r.documentStatus.isComplete
        ? 'Approved'
        : 'Bank/Docs Pending'
      : 'Pending Review',
  }));
}

export function runLinelistQueryEngine(
  rows: SupervisorBeneficiaryRow[],
  options?: {
    scopeLabel?: string;
    includeDistrictBreakdown?: boolean;
    includeQuestion26Matrix?: boolean;
  }
): {
  kpis: CopilotKpiMetric[];
  tables: CopilotTableBlock[];
  refChips: CopilotRefChip[];
  narrative: string;
} {
  const totalChildren = rows.length;
  const approvedCount = rows.filter((r) => r.isApproved).length;
  const pendingReviewCount = totalChildren - approvedCount;
  const docsPendingCount = rows.filter((r) => !r.documentStatus.isComplete).length;
  const docsCompleteCount = totalChildren - docsPendingCount;
  const bankPendingCount = rows.filter((r) => {
    const stages = r.stages || deriveSubmissionStages(r.rawRecord || r);
    return r.isApproved && stages.bankWorkflow === 'pending';
  }).length;
  const totalGrantInr = rows.reduce((sum, r) => sum + Number(r.grantAmount || 0), 0);

  const singleOrphans = rows.filter((r) => /single/i.test(r.orphanStatus)).length;
  const doubleOrphans = rows.filter((r) => /double/i.test(r.orphanStatus)).length;
  const govSchoolCount = rows.filter((r) => /gov/i.test(r.schoolType)).length;
  const enrolledCount = rows.filter((r) => r.schoolEnrolled).length;

  const kpis: CopilotKpiMetric[] = [
    {
      id: 'total',
      label: 'Beneficiaries in Scope',
      value: String(totalChildren),
      sublabel: `${approvedCount} Approved · ${pendingReviewCount} Pending Review`,
      tone: 'indigo',
    },
    {
      id: 'docs',
      label: 'Docs Pending',
      value: String(docsPendingCount),
      sublabel: `${docsCompleteCount} Complete (${bankPendingCount} Bank Pending)`,
      tone: docsPendingCount > 0 ? 'amber' : 'emerald',
    },
    {
      id: 'grant',
      label: 'Total Education Grant',
      value: `₹${totalGrantInr.toLocaleString('en-IN')}`,
      sublabel: `${enrolledCount} Enrolled · ${govSchoolCount} Gov School`,
      tone: 'default',
    },
    {
      id: 'orphan',
      label: 'Orphan Vulnerability',
      value: String(singleOrphans + doubleOrphans),
      sublabel: `${singleOrphans} Single · ${doubleOrphans} Double`,
      tone: 'rose',
    },
  ];

  // District rollup table
  const byDistrict = new Map<
    string,
    {
      district: string;
      state: string;
      children: number;
      approved: number;
      pendingReview: number;
      docsPending: number;
      grantInr: number;
    }
  >();

  for (const r of rows) {
    const dist = r.district || '(Unknown)';
    const st = r.state || '—';
    const key = `${st}::${dist}`;
    const entry = byDistrict.get(key) || {
      district: dist,
      state: st,
      children: 0,
      approved: 0,
      pendingReview: 0,
      docsPending: 0,
      grantInr: 0,
    };
    entry.children += 1;
    if (r.isApproved) entry.approved += 1;
    else entry.pendingReview += 1;
    if (!r.documentStatus.isComplete) entry.docsPending += 1;
    entry.grantInr += Number(r.grantAmount || 0);
    byDistrict.set(key, entry);
  }

  const districtTable: CopilotTableBlock = {
    id: 'district_breakdown',
    title: 'District & Grant Rollup Matrix',
    columns: [
      { key: 'district', label: 'District' },
      { key: 'state', label: 'State' },
      { key: 'children', label: 'Children', align: 'right' },
      { key: 'pendingReview', label: 'Pending Review', align: 'right' },
      { key: 'docsPending', label: 'Docs Pending', align: 'right' },
      { key: 'approved', label: 'Approved', align: 'right' },
      { key: 'grantInr', label: 'Grant (₹)', align: 'right' },
    ],
    rows: Array.from(byDistrict.values())
      .sort((a, b) => b.children - a.children || a.district.localeCompare(b.district))
      .map((d) => ({
        district: d.district,
        state: d.state,
        children: d.children,
        pendingReview: d.pendingReview,
        docsPending: d.docsPending,
        approved: d.approved,
        grantInr: d.grantInr,
      })),
  };

  const tables: CopilotTableBlock[] = [districtTable];

  if (options?.includeQuestion26Matrix) {
    const q26Rows = rows.slice(0, 100).map((r) => {
      const raw = r.rawRecord || {};
      const health = raw.health || raw.clinical || {};
      const edu = raw.educationStatus || raw.education || {};
      const demo = raw.demographics || {};
      const nut = raw.nutrition || {};
      return {
        refId: r.artNumber || r.id,
        childName: r.childName,
        state: r.state || '—',
        district: r.district || '—',
        srSsr: [r.srName || demo.srName || '—', r.ssrName || demo.ssrName || '—'].join(' / '),
        sexAge: `${r.gender || '—'} · ${r.age ?? '—'}y`,
        orphanStatus: r.orphanStatus || '—',
        schoolType: r.schoolType || '—',
        schemeBenefit:
          raw['82\nEducation Scheme Benefit'] ||
          raw.receivingEducationSchemeBenefit ||
          edu.receivingEducationSchemeBenefit ||
          '—',
        vlCategory: r.vlCategory || '—',
        hbCategory: r.hbCategory || '—',
        bmiCategory: r.bmiCategory || '—',
        malnutrition:
          raw['83\nSymptoms of Malnutrition'] ||
          nut.malnutritionSymptoms ||
          health.malnutritionSymptoms ||
          'None recorded',
        disability:
          raw['79\nIs Child With Disability'] || health.hasDisability || 'No',
        grantInr: Number(r.grantAmount || 0),
        docsStatus: r.documentStatus.isComplete ? 'Complete' : 'Pending',
        approval: r.isApproved ? 'Approved' : r.approvedStatus || 'Pending',
      };
    });

    tables.push({
      id: 'q26_leadership_matrix',
      title: '26-Question Leadership Cohorts (Mask-Safe)',
      columns: [
        { key: 'refId', label: 'Ref ID' },
        { key: 'childName', label: 'Child' },
        { key: 'district', label: 'District' },
        { key: 'state', label: 'State' },
        { key: 'sexAge', label: 'Sex / Age' },
        { key: 'orphanStatus', label: 'Orphan Status' },
        { key: 'schoolType', label: 'School Type' },
        { key: 'vlCategory', label: 'VL Status' },
        { key: 'grantInr', label: 'Grant (₹)', align: 'right' },
        { key: 'docsStatus', label: 'Docs' },
        { key: 'approval', label: 'Approval' },
      ],
      rows: q26Rows,
    });
  }

  const scopeLabel = options?.scopeLabel || 'current authorized view';
  const narrative =
    totalChildren === 0
      ? `No beneficiary records matched the ${scopeLabel}. Try clearing active filters or expanding your search criteria.`
      : `Analyzed **${totalChildren} beneficiary record${totalChildren === 1 ? '' : 's'}** in **${scopeLabel}**:\n` +
        `- **Approval Pipeline:** ${approvedCount} Approved · ${pendingReviewCount} Pending Review · ${bankPendingCount} Approved awaiting Bank Documents\n` +
        `- **Documentation Readiness:** ${docsCompleteCount} Complete · ${docsPendingCount} Docs Pending\n` +
        `- **Vulnerability & Schooling:** ${singleOrphans} Single Orphan · ${doubleOrphans} Double Orphan · ${govSchoolCount} Government School · Total Grant **₹${totalGrantInr.toLocaleString('en-IN')}**`;

  return {
    kpis,
    tables,
    refChips: toRefChips(rows),
    narrative,
  };
}

export function runApplyLinelistFilters(
  query: string,
  allAuthorizedRows: SupervisorBeneficiaryRow[],
  user?: EvaluationUser | null
): {
  isReset: boolean;
  filterPatch: CopilotFilterPatch;
  matchingRows: SupervisorBeneficiaryRow[];
  narrative: string;
} {
  const lower = query.toLowerCase();

  if (/\b(reset|clear)\b.*\b(filter|filters|ai|table|all)\b/i.test(lower)) {
    const filterPatch: CopilotFilterPatch = {
      columnFilters: { ...INITIAL_COLUMN_FILTERS },
      worklistTab: 'all',
      missingDocFilter: null,
      searchTerm: '',
      grantMinInr: null,
      grantMaxInr: null,
      summaryLabel: 'Cleared all filters',
    };
    return {
      isReset: true,
      filterPatch,
      matchingRows: allAuthorizedRows,
      narrative: `Prepared filter reset restoring all **${allAuthorizedRows.length}** authorized records in scope.`,
    };
  }

  const columnFilters: Partial<LinelistColumnFilters> = {};
  let worklistTab: CopilotWorklistTab | undefined;
  let missingDocFilter: string | null | undefined;
  let grantMinInr: number | null = null;
  let grantMaxInr: number | null = null;
  const labelParts: string[] = [];

  // 1. State filter (intersected cleanly with values present in rows)
  const availableStates = Array.from(new Set(allAuthorizedRows.map((r) => normalizeFilterValue(r.state))));
  const matchedStates = availableStates.filter(
    (s) => s !== '(Blank / Unknown)' && new RegExp(`\\b${escapeRegex(s.toLowerCase())}\\b`, 'i').test(lower)
  );
  if (matchedStates.length === 0) {
    for (const knownState of INDIAN_STATES_AND_UTS) {
      if (new RegExp(`\\b${escapeRegex(knownState.toLowerCase())}\\b`, 'i').test(lower)) {
        const hit = availableStates.find((s) => s.toLowerCase() === knownState.toLowerCase());
        if (hit) matchedStates.push(hit);
      }
    }
  }
  if (matchedStates.length > 0) {
    columnFilters.state = matchedStates;
    labelParts.push(`State: ${matchedStates.join(', ')}`);
  }

  // 2. District filter (from dataset values)
  const availableDistricts = Array.from(
    new Set(allAuthorizedRows.map((r) => normalizeFilterValue(r.district)))
  );
  const matchedDistricts = availableDistricts.filter(
    (d) => d !== '(Blank / Unknown)' && new RegExp(`\\b${escapeRegex(d.toLowerCase())}\\b`, 'i').test(lower)
  );
  if (matchedDistricts.length > 0) {
    columnFilters.district = matchedDistricts;
    labelParts.push(`District: ${matchedDistricts.join(', ')}`);
  }

  // 3. Gender filter
  const availableGenders = Array.from(
    new Set(allAuthorizedRows.map((r) => normalizeFilterValue(r.gender)))
  );
  if (/\b(female|girls?|girl child)\b/i.test(lower)) {
    const vals = availableGenders.filter((g) => /^f(emale)?$/i.test(g));
    columnFilters.gender = vals.length > 0 ? vals : ['Female'];
    labelParts.push('Gender: Female');
  } else if (/\b(male|boys?)\b/i.test(lower)) {
    const vals = availableGenders.filter((g) => /^m(ale)?$/i.test(g));
    columnFilters.gender = vals.length > 0 ? vals : ['Male'];
    labelParts.push('Gender: Male');
  } else if (/\b(transgender|tg)\b/i.test(lower)) {
    const vals = availableGenders.filter((g) => /trans|tg/i.test(g));
    columnFilters.gender = vals.length > 0 ? vals : ['TG', 'Transgender'];
    labelParts.push('Gender: Transgender');
  }

  // 4. Orphan status
  const availableOrphans = Array.from(
    new Set(allAuthorizedRows.map((r) => normalizeFilterValue(r.orphanStatus)))
  );
  if (/\bdouble[- ]?orphans?\b/i.test(lower)) {
    const vals = availableOrphans.filter((o) => /double/i.test(o));
    columnFilters.orphanStatus = vals.length > 0 ? vals : ['Double orphan'];
    labelParts.push('Orphan: Double');
  } else if (/\bsingle[- ]?orphans?\b/i.test(lower)) {
    const vals = availableOrphans.filter((o) => /single/i.test(o));
    columnFilters.orphanStatus = vals.length > 0 ? vals : ['Single orphan'];
    labelParts.push('Orphan: Single');
  } else if (/\borphans?\b/i.test(lower)) {
    const vals = availableOrphans.filter((o) => /orphan/i.test(o) && !/both/i.test(o));
    if (vals.length > 0) {
      columnFilters.orphanStatus = vals;
      labelParts.push(`Orphan: ${vals.join(', ')}`);
    }
  }

  // 5. School type
  const availableSchools = Array.from(
    new Set(allAuthorizedRows.map((r) => normalizeFilterValue(r.schoolType)))
  );
  if (/\bgov(ernment)?(\s+school)?\b/i.test(lower)) {
    const vals = availableSchools.filter((s) => /gov/i.test(s));
    if (vals.length > 0) {
      columnFilters.schoolType = vals;
      labelParts.push('School: Government');
    }
  } else if (/\bprivate(\s+school)?\b/i.test(lower)) {
    const vals = availableSchools.filter((s) => /priv/i.test(s));
    if (vals.length > 0) {
      columnFilters.schoolType = vals;
      labelParts.push('School: Private');
    }
  }

  // 6. Document & Approval status
  if (/\bbank\s+(?:documents?\s+)?pending\b/i.test(lower)) {
    worklistTab = 'bank_pending';
    labelParts.push('Worklist: Approved — Bank Pending');
  } else if (/\b(docs?\s*pending|pending\s*docs?|missing\s*docs?|incomplete\s*docs?)\b/i.test(lower)) {
    columnFilters.documentStatus = ['Pending'];
    worklistTab = 'intake_pending';
    labelParts.push('Docs: Pending');
  } else if (/\b(docs?\s*complete|complete\s*docs?)\b/i.test(lower)) {
    columnFilters.documentStatus = ['Complete'];
    worklistTab = 'intake_complete';
    labelParts.push('Docs: Complete');
  }

  if (/\bpending\s*review|awaiting\s*approval|unapproved\b/i.test(lower)) {
    columnFilters.approvalStatus = ['Pending'];
    worklistTab = worklistTab || 'pending_approval';
    labelParts.push('Approval: Pending Review');
  } else if (/\bapproved\b/i.test(lower) && worklistTab !== 'bank_pending') {
    columnFilters.approvalStatus = ['Approved'];
    labelParts.push('Approval: Approved');
  }

  if (/\bmissing\s+aadhaar\b/i.test(lower)) {
    missingDocFilter = 'aadhaar';
    labelParts.push('Missing: Aadhaar');
  } else if (/\bmissing\s+(?:passbook|bank)\b/i.test(lower)) {
    missingDocFilter = 'passbook';
    labelParts.push('Missing: Passbook');
  } else if (/\bmissing\s+(?:marksheet|fee\s*receipt|school)\b/i.test(lower)) {
    missingDocFilter = 'school';
    labelParts.push('Missing: School Doc');
  }

  // 7. Grant threshold
  const aboveMatch = lower.match(/(?:grant|cost|amount)[^0-9]{0,20}(?:above|over|more than|greater than|>=|>|at least)\s*(?:rs\.?|inr|₹)?\s*([\d,]+)/i);
  if (aboveMatch) {
    grantMinInr = Number(aboveMatch[1].replace(/,/g, ''));
    if (!Number.isNaN(grantMinInr)) {
      labelParts.push(`Grant ≥ ₹${grantMinInr.toLocaleString('en-IN')}`);
    }
  }
  const belowMatch = lower.match(/(?:grant|cost|amount)[^0-9]{0,20}(?:below|under|less than|<=|<|at most)\s*(?:rs\.?|inr|₹)?\s*([\d,]+)/i);
  if (belowMatch) {
    grantMaxInr = Number(belowMatch[1].replace(/,/g, ''));
    if (!Number.isNaN(grantMaxInr)) {
      labelParts.push(`Grant ≤ ₹${grantMaxInr.toLocaleString('en-IN')}`);
    }
  }

  const effectiveFilters: LinelistColumnFilters = {
    ...INITIAL_COLUMN_FILTERS,
    ...columnFilters,
  };
  let matched = filterBeneficiaryRows(allAuthorizedRows, effectiveFilters, '', user);
  if (worklistTab === 'bank_pending') {
    matched = matched.filter((r) => {
      const stages = r.stages || deriveSubmissionStages(r.rawRecord || r);
      return r.isApproved && stages.bankWorkflow === 'pending';
    });
  } else if (worklistTab === 'pending_approval') {
    matched = matched.filter((r) => !r.isApproved);
  }
  if (missingDocFilter) {
    matched = matched.filter((r) =>
      r.documentStatus.pendingDocs.some((d) => d.toLowerCase().includes(missingDocFilter!))
    );
  }
  matched = applyGrantRangeToRows(matched, grantMinInr, grantMaxInr);

  const summaryLabel = labelParts.length > 0 ? labelParts.join(' · ') : 'Custom AI Filter';
  return {
    isReset: false,
    filterPatch: {
      columnFilters,
      worklistTab,
      missingDocFilter,
      grantMinInr,
      grantMaxInr,
      summaryLabel,
    },
    matchingRows: matched,
    narrative:
      `Identified **${matched.length} matching beneficiary record${matched.length === 1 ? '' : 's'}** for filter criteria (${summaryLabel}).\n` +
      `Click **Apply Filters to Linelist** below to update the live table in real time.`,
  };
}

export function runClinicalRiskScanner(rows: SupervisorBeneficiaryRow[]): {
  kpis: CopilotKpiMetric[];
  tables: CopilotTableBlock[];
  refChips: CopilotRefChip[];
  narrative: string;
} {
  const flaggedRows: Array<{
    row: SupervisorBeneficiaryRow;
    severity: 'CRITICAL' | 'WARNING' | 'NORMAL';
    bmiLabel: string;
    hbLabel: string;
    vlLabel: string;
    flags: string[];
  }> = [];

  let criticalCount = 0;
  let warningCount = 0;
  let anemiaCount = 0;
  let lowBmiCount = 0;
  let unsuppressedVlCount = 0;

  for (const r of rows) {
    const raw = r.rawRecord || {};
    const health = raw.health || raw.clinical || {};
    const nut = raw.nutrition || {};
    const age = r.age ?? 8;

    const weight = Number(raw.weightKg ?? raw.weight_kg ?? nut.weightKg ?? 0);
    const height = Number(raw.heightCm ?? raw.height_cm ?? nut.heightCm ?? 0);
    const computedBmi = r.bmi ?? (weight > 0 && height > 0 ? calculateBMI(weight, height) : null);
    const bmiCat = computedBmi ? classifyBMICategory(computedBmi, age) : r.bmiCategory;

    const hbNum = parseFloat(String(r.hemoglobin || raw.hemoglobin || health.hemoglobin || ''));
    const hbCat = !Number.isNaN(hbNum) && hbNum > 0 ? classifyHbCategory(hbNum, age) : r.hbCategory;

    const vlRes = classifyVLCategoryPolicy({
      viralLoad: r.viralLoad || raw.viralLoad || health.viralLoad || '',
      vlStatus: raw.vlStatus || health.vlStatus || 'Tested in last 6 months',
    });

    const flags: string[] = [];
    let severity: 'CRITICAL' | 'WARNING' | 'NORMAL' = 'NORMAL';

    if (bmiCat === 'Severe Underweight') {
      flags.push(`Severe Underweight (${computedBmi ?? '—'})`);
      lowBmiCount++;
      severity = 'CRITICAL';
    } else if (bmiCat === 'Underweight') {
      flags.push(`Underweight (${computedBmi ?? '—'})`);
      lowBmiCount++;
      if (severity === 'NORMAL') severity = 'WARNING';
    }

    if (hbCat === 'Severe Anemia') {
      flags.push(`Severe Anemia (${hbNum || '—'} g/dL)`);
      anemiaCount++;
      severity = 'CRITICAL';
    } else if (hbCat === 'Moderate Anemia') {
      flags.push(`Moderate Anemia (${hbNum || '—'} g/dL)`);
      anemiaCount++;
      if (severity === 'NORMAL') severity = 'WARNING';
    } else if (hbCat === 'Mild Anemia') {
      flags.push('Mild Anemia');
      anemiaCount++;
      if (severity === 'NORMAL') severity = 'WARNING';
    }

    if (vlRes.isUnsuppressed || String(r.vlCategory).toLowerCase().includes('unsuppressed')) {
      flags.push('Unsuppressed VL (≥1000 copies/mL)');
      unsuppressedVlCount++;
      severity = 'CRITICAL';
    }

    const sym = String(raw['83\nSymptoms of Malnutrition'] || nut.malnutritionSymptoms || '');
    if (/wasting|oedema|edema|pallor|marasmus|kwashiorkor/i.test(sym)) {
      flags.push(`Symptom: ${sanitizeCopilotText(sym).slice(0, 48)}`);
      if (severity === 'NORMAL') severity = 'WARNING';
    }

    if (severity === 'CRITICAL') criticalCount++;
    else if (severity === 'WARNING') warningCount++;

    flaggedRows.push({
      row: r,
      severity,
      bmiLabel: computedBmi ? `${computedBmi} (${bmiCat})` : String(bmiCat || '—'),
      hbLabel: !Number.isNaN(hbNum) && hbNum > 0 ? `${hbNum} g/dL (${hbCat})` : String(hbCat || '—'),
      vlLabel: vlRes.vlCategory !== 'Unknown / Pending' ? vlRes.vlCategory : String(r.vlCategory || 'Pending'),
      flags,
    });
  }

  flaggedRows.sort((a, b) => {
    const rank = { CRITICAL: 0, WARNING: 1, NORMAL: 2 };
    return rank[a.severity] - rank[b.severity];
  });

  const prioritized = flaggedRows.filter((f) => f.severity !== 'NORMAL');
  const displayRows = prioritized.length > 0 ? prioritized : flaggedRows;

  const kpis: CopilotKpiMetric[] = [
    { id: 'critical', label: 'Critical Clinical Alerts', value: String(criticalCount), tone: criticalCount > 0 ? 'rose' : 'emerald' },
    { id: 'anemia', label: 'Anemia Cases (All)', value: String(anemiaCount), tone: anemiaCount > 0 ? 'amber' : 'emerald' },
    { id: 'low_bmi', label: 'Underweight / SAM', value: String(lowBmiCount), tone: lowBmiCount > 0 ? 'amber' : 'emerald' },
    { id: 'vl_high', label: 'Unsuppressed VL', value: String(unsuppressedVlCount), tone: unsuppressedVlCount > 0 ? 'rose' : 'emerald' },
  ];

  const tables: CopilotTableBlock[] = [
    {
      id: 'clinical_risk_table',
      title: 'Deterministic Clinical & Nutrition Risk Assessment',
      columns: [
        { key: 'refId', label: 'Ref ID' },
        { key: 'childName', label: 'Child' },
        { key: 'district', label: 'District' },
        { key: 'severity', label: 'Priority' },
        { key: 'bmi', label: 'BMI Status' },
        { key: 'hb', label: 'Hemoglobin' },
        { key: 'vl', label: 'VL Suppression' },
        { key: 'alerts', label: 'Triggered Clinical Flags' },
      ],
      rows: displayRows.slice(0, 50).map((item) => ({
        refId: item.row.artNumber || item.row.id,
        childName: item.row.childName,
        district: item.row.district,
        severity: item.severity,
        bmi: item.bmiLabel,
        hb: item.hbLabel,
        vl: item.vlLabel,
        alerts: item.flags.length > 0 ? item.flags.join('; ') : 'Within normal parameters',
      })),
    },
  ];

  return {
    kpis,
    tables,
    refChips: toRefChips(displayRows.map((d) => d.row)),
    narrative:
      `Completed deterministic clinical & nutrition triage across **${rows.length}** records (using WHO pediatric BMI/Hb & NACO <1000 copies/mL cutoffs):\n` +
      `- **Critical Cases:** ${criticalCount} (${unsuppressedVlCount} Unsuppressed VL, Severe Anemia / Severe Underweight)\n` +
      `- **Nutritional & Anemia Watchlist:** ${warningCount} Warning cases · ${anemiaCount} Total Anemia · ${lowBmiCount} Low BMI`,
  };
}

export function runEducationCostAuditor(rows: SupervisorBeneficiaryRow[]): {
  kpis: CopilotKpiMetric[];
  tables: CopilotTableBlock[];
  refChips: CopilotRefChip[];
  narrative: string;
} {
  let totalStatedGrant = 0;
  let anomaliesCount = 0;
  let bankBottleneckCount = 0;
  let missingFeeReceiptCount = 0;

  const auditTableRows: Array<Record<string, string | number>> = [];
  const anomalyRows: SupervisorBeneficiaryRow[] = [];

  for (const r of rows) {
    const raw = r.rawRecord || {};
    const exp = raw.educationExpenses || {};
    const stages = r.stages || deriveSubmissionStages(raw || r);

    const computedSum = computeEducationTotal({
      schoolFees: Number(exp.schoolFees ?? raw.school_fees ?? raw['56\nSchool Fees'] ?? 0),
      privateTuitionFee: Number(exp.tuitionFees ?? raw.tuition_fees ?? raw['57\nPrivate Tuition Fee'] ?? 0),
      schoolBooks: Number(exp.books ?? raw.books ?? raw['58\nSchool Books'] ?? 0),
      schoolStationery: Number(exp.stationery ?? raw.stationery ?? raw['59\nSchool Stationery'] ?? 0),
      schoolUniform: Number(exp.uniform ?? raw.uniform ?? raw['60\nSchool Uniform'] ?? 0),
      schoolTransport: Number(exp.transport ?? raw.transport ?? raw['61\nSchool Transport'] ?? 0),
      schoolOtherExpenses: Number(exp.otherExpenses ?? raw.other_expenses ?? raw['62\nSchool Other Expenses'] ?? 0),
    });

    const statedCost = Number(r.grantAmount || exp.totalAnnualCost || 0);
    totalStatedGrant += statedCost;
    const isBankBottleneck = r.isApproved && stages.bankWorkflow === 'pending';
    if (isBankBottleneck) bankBottleneckCount++;
    const hasFeeMissing = r.documentStatus.pendingDocs.some((d) => /fee/i.test(d));
    if (hasFeeMissing) missingFeeReceiptCount++;

    const diff = Math.abs(computedSum - statedCost);
    const hasLineItems = computedSum > 0;
    const isVariance = hasLineItems && diff > 1;
    const isZeroCostEnrolled = r.schoolEnrolled && statedCost === 0;

    let auditNote = 'Verified';
    if (isVariance) {
      auditNote = `Sum mismatch: components=₹${computedSum}, stated=₹${statedCost}`;
      anomaliesCount++;
      anomalyRows.push(r);
    } else if (isBankBottleneck) {
      auditNote = `Approved — Bank Pending (${stages.missingBankFields.join(', ')})`;
      anomalyRows.push(r);
    } else if (isZeroCostEnrolled) {
      auditNote = 'Enrolled in school with ₹0 education cost';
      anomaliesCount++;
      anomalyRows.push(r);
    }

    auditTableRows.push({
      refId: r.artNumber || r.id,
      childName: r.childName,
      district: r.district,
      schoolType: r.schoolType,
      componentSumInr: computedSum || statedCost,
      statedGrantInr: statedCost,
      disbursementState: isBankBottleneck ? 'Bank Pending' : r.isApproved ? 'Approved' : 'Pending Review',
      auditFinding: auditNote,
    });
  }

  const kpis: CopilotKpiMetric[] = [
    { id: 'total_grant', label: 'Total Grant Audited', value: `₹${totalStatedGrant.toLocaleString('en-IN')}`, tone: 'indigo' },
    { id: 'bank_bottleneck', label: 'Approved · Bank Pending', value: String(bankBottleneckCount), tone: bankBottleneckCount > 0 ? 'amber' : 'emerald' },
    { id: 'anomalies', label: 'Cost / ₹0 Anomalies', value: String(anomaliesCount), tone: anomaliesCount > 0 ? 'rose' : 'emerald' },
    { id: 'missing_fee', label: 'Missing Fee Receipt', value: String(missingFeeReceiptCount), tone: missingFeeReceiptCount > 0 ? 'amber' : 'emerald' },
  ];

  return {
    kpis,
    tables: [
      {
        id: 'education_cost_audit',
        title: 'Deterministic Education Cost & Disbursement Audit (Fields 56–63)',
        columns: [
          { key: 'refId', label: 'Ref ID' },
          { key: 'childName', label: 'Child' },
          { key: 'district', label: 'District' },
          { key: 'schoolType', label: 'School' },
          { key: 'statedGrantInr', label: 'Total Cost (₹)', align: 'right' },
          { key: 'disbursementState', label: 'Pipeline Stage' },
          { key: 'auditFinding', label: 'Audit Finding' },
        ],
        rows: auditTableRows.slice(0, 50),
      },
    ],
    refChips: toRefChips(anomalyRows.length > 0 ? anomalyRows : rows),
    narrative:
      `Audited **₹${totalStatedGrant.toLocaleString('en-IN')}** across **${rows.length}** education assessments:\n` +
      `- **Disbursement Bottlenecks:** ${bankBottleneckCount} record(s) are Approved but blocked on Bank / Passbook KYC details.\n` +
      `- **Expense Findings:** ${anomaliesCount} sum-mismatch or ₹0 enrolled anomaly flag(s); ${missingFeeReceiptCount} missing Fee Receipt(s).`,
  };
}

export function runKycCompletenessValidator(rows: SupervisorBeneficiaryRow[]): {
  kpis: CopilotKpiMetric[];
  issues: CopilotValidationIssue[];
  tables: CopilotTableBlock[];
  refChips: CopilotRefChip[];
  narrative: string;
} {
  const issues: CopilotValidationIssue[] = [];
  const tableRows: Array<Record<string, string | number>> = [];
  const stuckRows: SupervisorBeneficiaryRow[] = [];

  let validCount = 0;
  let kycErrorCount = 0;
  let missingDocCount = 0;

  for (const r of rows) {
    const raw = r.rawRecord || {};
    const bank = raw.bankingAndKyc || raw.bankDetails || {};
    const health = raw.health || raw.clinical || {};
    const demo = raw.demographics || {};
    const stages = r.stages || deriveSubmissionStages(raw || r);
    const refId = r.artNumber || r.id;

    const recordIssues: CopilotValidationIssue[] = [];

    const aadhaarRaw = String(
      demo.childAadhaarNumber || bank.childAadhaarNumber || raw['24\nChild Aadhaar Number'] || ''
    ).trim();
    if (aadhaarRaw && !/[x*]/i.test(aadhaarRaw) && !isValidAadhaarVerhoeff(aadhaarRaw)) {
      recordIssues.push({
        refId,
        childName: r.childName,
        field: 'Child Aadhaar',
        severity: 'error',
        message: `Aadhaar (${maskLastFour(aadhaarRaw, 'aadhaar')}) failed Verhoeff checksum.`,
      });
      kycErrorCount++;
    }

    const ifscRaw = String(
      bank.bankIfscCode || bank.ifscCode || raw.ifsc_code || raw['22\nBank IFSC Code'] || ''
    ).trim().toUpperCase();
    if (ifscRaw && !IFSC_REGEX.test(ifscRaw)) {
      recordIssues.push({
        refId,
        childName: r.childName,
        field: 'Bank IFSC',
        severity: 'error',
        message: 'Bank IFSC format invalid (must match ^[A-Z]{4}0[A-Z0-9]{6}$).',
      });
      kycErrorCount++;
    }

    const artStatus = String(health.artStatus || raw['40\nART Status'] || '');
    const artMed = String(health.artMedicineType || raw.artMedicineType || raw['77\nType of ART Medicines'] || '').trim();
    if (isCurrentRegimenApplicable(artStatus) && !artMed) {
      recordIssues.push({
        refId,
        childName: r.childName,
        field: 'ART Regimen',
        severity: 'error',
        message: `Child is '${artStatus}' without Type of ART Medicines recorded.`,
      });
    }

    const hasDisability = String(health.hasDisability || raw['79\nIs Child With Disability'] || '');
    if (hasDisability.toLowerCase() === 'yes') {
      const disType = String(health.disabilityType || raw['80\nTypes of Disability'] || '').trim();
      const disCert = String(health.disabilityCertificateStatus || raw['81\nDisability Certificate'] || '').trim();
      if (!disType || !disCert) {
        recordIssues.push({
          refId,
          childName: r.childName,
          field: 'Disability Block',
          severity: 'warning',
          message: 'Disability marked Yes but Types or Certificate status is incomplete.',
        });
      }
    }

    for (const doc of r.documentStatus.pendingDocs) {
      missingDocCount++;
      recordIssues.push({
        refId,
        childName: r.childName,
        field: 'Document Upload',
        severity: 'warning',
        message: `Missing required attachment: ${doc}`,
      });
    }

    if (r.isApproved && stages.missingBankFields.length > 0) {
      recordIssues.push({
        refId,
        childName: r.childName,
        field: 'Post-Approval Bank KYC',
        severity: 'error',
        message: `Approved record missing bank field(s): ${stages.missingBankFields.join(', ')}`,
      });
    }

    if (recordIssues.length === 0) {
      validCount++;
    } else {
      stuckRows.push(r);
      issues.push(...recordIssues);
      tableRows.push({
        refId,
        childName: r.childName,
        district: r.district,
        approval: r.isApproved ? 'Approved' : 'Pending Review',
        aadhaarMasked: aadhaarRaw ? maskLastFour(aadhaarRaw, 'aadhaar') : 'Missing/Masked',
        blockers: recordIssues.map((i) => i.message).slice(0, 3).join(' | '),
      });
    }
  }

  const kpis: CopilotKpiMetric[] = [
    { id: 'clean', label: 'Ready / Valid Records', value: String(validCount), tone: 'emerald' },
    { id: 'stuck', label: 'Records With Blockers', value: String(stuckRows.length), tone: stuckRows.length > 0 ? 'amber' : 'emerald' },
    { id: 'kyc_err', label: 'KYC Format Failures', value: String(kycErrorCount), tone: kycErrorCount > 0 ? 'rose' : 'emerald' },
    { id: 'missing_docs', label: 'Missing Doc Slots', value: String(missingDocCount), tone: missingDocCount > 0 ? 'amber' : 'emerald' },
  ];

  return {
    kpis,
    issues: issues.slice(0, 40),
    tables: [
      {
        id: 'kyc_completeness_table',
        title: 'Indian KYC & Conditional Completeness Audit',
        columns: [
          { key: 'refId', label: 'Ref ID' },
          { key: 'childName', label: 'Child' },
          { key: 'district', label: 'District' },
          { key: 'approval', label: 'Approval' },
          { key: 'aadhaarMasked', label: 'Aadhaar (Masked)' },
          { key: 'blockers', label: 'Exact Blockers Explaining Docs/Review Pending' },
        ],
        rows: tableRows.slice(0, 50),
      },
    ],
    refChips: toRefChips(stuckRows),
    narrative:
      stuckRows.length === 0
        ? `All **${rows.length}** inspected records pass UIDAI Verhoeff Aadhaar, IFSC format, conditional clinical rules, and attachment readiness checks.`
        : `Found **${stuckRows.length}** record(s) with **${issues.length}** actionable completeness or KYC blocker(s) (${kycErrorCount} Verhoeff/IFSC failures, ${missingDocCount} missing document slots).`,
  };
}

export function runUnstructuredIntakeParser(notesText: string): {
  scrubbedNotes: string;
  proposedDiffs: CopilotProposedFieldDiff[];
  clinicalFlags: string[];
  narrative: string;
} {
  const scrubbedNotes = sanitizeCopilotText(notesText);
  const lower = scrubbedNotes.toLowerCase();
  const diffs: CopilotProposedFieldDiff[] = [];

  // Extract age, weight, height, Hb, VL, school & education expenses
  const ageMatch = lower.match(/(?:age|yrs?|years?|उम्र|वय)\s*[:=\-]?\s*(\d+(?:\.\d+)?)/i) || lower.match(/(\d+)\s*(?:yo|y\/o|yrs?|years?\s*old|साल)/i);
  const weightMatch = lower.match(/(?:weight|wt|वजन)\s*[:=\-]?\s*(\d+(?:\.\d+)?)\s*(?:kg|किलो)?/i) || lower.match(/(\d+(?:\.\d+)?)\s*(?:kg|किलो)/i);
  const heightMatch = lower.match(/(?:height|ht|ऊंचाई|उंची)\s*[:=\-]?\s*(\d+(?:\.\d+)?)\s*(?:cm|सेमी)?/i) || lower.match(/(\d+(?:\.\d+)?)\s*(?:cm|सेमी)/i);
  const hbMatch = lower.match(/(?:hb|hemoglobin|haemoglobin|हीमोग्लोबिन)\s*[:=\-]?\s*(\d+(?:\.\d+)?)/i);
  const vlMatch = lower.match(/(?:viral load|vl|वायरल लोड)\s*[:=\-]?\s*(\d+|undetectable|tnd|not detected)/i);
  const feesMatch =
    lower.match(/(?:school\s*fees?|fees?|स्कूल\s*फीस|फीस)\s*[:=\-]?\s*(?:rs\.?|inr|₹)?\s*(\d+(?:\.\d+)?)/i) ||
    lower.match(/(?:rs\.?|inr|₹)\s*(\d+(?:\.\d+)?)\s*(?:for\s*)?(?:school\s*fees?|fees?|स्कूल\s*फीस)/i);
  const booksMatch =
    lower.match(/(?:books?|किताब(?:ें)?)\s*[:=\-]?\s*(?:rs\.?|inr|₹)?\s*(\d+(?:\.\d+)?)/i) ||
    lower.match(/(?:rs\.?|inr|₹)\s*(\d+(?:\.\d+)?)\s*(?:for\s*)?(?:books?|किताब(?:ें)?)/i);
  const uniformMatch =
    lower.match(/(?:uniform|वर्दी)\s*[:=\-]?\s*(?:rs\.?|inr|₹)?\s*(\d+(?:\.\d+)?)/i) ||
    lower.match(/(?:rs\.?|inr|₹)\s*(\d+(?:\.\d+)?)\s*(?:for\s*)?(?:uniform|वर्दी)/i);
  const transportMatch =
    lower.match(/(?:transport|यातायात|बस)\s*[:=\-]?\s*(?:rs\.?|inr|₹)?\s*(\d+(?:\.\d+)?)/i) ||
    lower.match(/(?:rs\.?|inr|₹)\s*(\d+(?:\.\d+)?)\s*(?:for\s*)?(?:transport|यातायात|बस)/i);
  const classMatch = scrubbedNotes.match(/(?:class|grade|std|कक्षा)\s*[:=\-]?\s*([0-9]+|KG|Nursery)/i);

  const age = ageMatch ? Number(ageMatch[1]) : undefined;
  const weightKg = weightMatch ? Number(weightMatch[1]) : undefined;
  const heightCm = heightMatch ? Number(heightMatch[1]) : undefined;
  const hb = hbMatch ? Number(hbMatch[1]) : undefined;
  const vlRaw = vlMatch ? vlMatch[1] : undefined;

  if (age !== undefined && !Number.isNaN(age)) {
    diffs.push({ field: 'age', label: 'Age (Years)', currentValue: '—', proposedValue: age });
  }
  if (weightKg !== undefined && !Number.isNaN(weightKg)) {
    diffs.push({ field: 'currentWeightKg', label: 'Current Weight (kg)', currentValue: '—', proposedValue: weightKg });
  }
  if (heightCm !== undefined && !Number.isNaN(heightCm)) {
    diffs.push({ field: 'currentHeightCm', label: 'Current Height (cm)', currentValue: '—', proposedValue: heightCm });
  }

  const clinicalFlags: string[] = [];
  if (weightKg && heightCm && weightKg > 0 && heightCm > 0) {
    const bmi = calculateBMI(weightKg, heightCm);
    const bmiCat = classifyBMICategory(bmi, age ?? 8);
    diffs.push({ field: 'bmi', label: 'Calculated BMI', currentValue: '—', proposedValue: bmi });
    diffs.push({ field: 'bmiCategory', label: 'BMI Category', currentValue: '—', proposedValue: bmiCat });
    if (bmiCat !== 'Normal') clinicalFlags.push(`Nutrition alert: ${bmiCat} (BMI ${bmi})`);
  }

  if (hb !== undefined && !Number.isNaN(hb)) {
    const hbCat = classifyHbCategory(hb, age ?? 8);
    diffs.push({ field: 'hemoglobinGdL', label: 'Hemoglobin (g/dL)', currentValue: '—', proposedValue: hb });
    diffs.push({ field: 'hbCategory', label: 'Hb Category', currentValue: '—', proposedValue: hbCat });
    if (hbCat !== 'Normal') clinicalFlags.push(`Hemoglobin alert: ${hbCat} (${hb} g/dL)`);
  }

  if (vlRaw) {
    const vlRes = classifyVLCategoryPolicy({ viralLoad: vlRaw, vlStatus: 'Tested in last 6 months' });
    diffs.push({ field: 'vlCategory', label: 'Viral Load Category', currentValue: '—', proposedValue: vlRes.vlCategory });
    if (vlRes.isUnsuppressed) clinicalFlags.push(`CRITICAL: ${vlRes.vlCategory}`);
  }

  if (/\bfemale|girl|लड़की|मुलगी\b/i.test(lower)) {
    diffs.push({ field: 'gender', label: 'Gender', currentValue: '—', proposedValue: 'Female' });
  } else if (/\bmale|boy|लड़का|मुलगा\b/i.test(lower)) {
    diffs.push({ field: 'gender', label: 'Gender', currentValue: '—', proposedValue: 'Male' });
  }

  if (/\bgovernment school|gov school|सरकारी स्कूल\b/i.test(lower)) {
    diffs.push({ field: 'schoolType', label: 'School Type', currentValue: '—', proposedValue: 'Government school' });
    diffs.push({ field: 'educationStatus', label: 'Education Status', currentValue: '—', proposedValue: 'Currently going to school' });
  } else if (/\bprivate school|निजी स्कूल\b/i.test(lower)) {
    diffs.push({ field: 'schoolType', label: 'School Type', currentValue: '—', proposedValue: 'Private school' });
    diffs.push({ field: 'educationStatus', label: 'Education Status', currentValue: '—', proposedValue: 'Currently going to school' });
  }

  if (classMatch) {
    diffs.push({ field: 'currentClass', label: 'Current Class', currentValue: '—', proposedValue: `Class ${classMatch[1]}` });
  }

  const fees = feesMatch ? Number(feesMatch[1]) : 0;
  const books = booksMatch ? Number(booksMatch[1]) : 0;
  const uniform = uniformMatch ? Number(uniformMatch[1]) : 0;
  const transport = transportMatch ? Number(transportMatch[1]) : 0;
  if (fees > 0) diffs.push({ field: 'schoolFees', label: 'School Fees (INR)', currentValue: '0', proposedValue: fees });
  if (books > 0) diffs.push({ field: 'schoolBooks', label: 'School Books (INR)', currentValue: '0', proposedValue: books });
  if (uniform > 0) diffs.push({ field: 'schoolUniform', label: 'School Uniform (INR)', currentValue: '0', proposedValue: uniform });
  if (transport > 0) diffs.push({ field: 'schoolTransport', label: 'School Transport (INR)', currentValue: '0', proposedValue: transport });

  const totalCost = computeEducationTotal({
    schoolFees: fees,
    schoolBooks: books,
    schoolUniform: uniform,
    schoolTransport: transport,
  });
  if (totalCost > 0) {
    diffs.push({
      field: 'totalAnnualEducationCost',
      label: 'Total Annual Education Cost (INR)',
      currentValue: '0',
      proposedValue: totalCost,
    });
  }

  const narrative =
    diffs.length === 0
      ? 'No structured metrics detected in the pasted notes. Try including weight/height, hemoglobin, school class, or annual fees.'
      : `Extracted **${diffs.length} proposed structured field${diffs.length === 1 ? '' : 's'}** (human **Review Confirmed** still required before committing any edit):`;

  return {
    scrubbedNotes,
    proposedDiffs: diffs,
    clinicalFlags,
    narrative,
  };
}

export function runGenerateFollowUpTasks(rows: SupervisorBeneficiaryRow[]): {
  tasks: CopilotFollowUpTask[];
  tables: CopilotTableBlock[];
  refChips: CopilotRefChip[];
  narrative: string;
} {
  const candidates = rows.filter((r) => {
    const stages = r.stages || deriveSubmissionStages(r.rawRecord || r);
    return !r.documentStatus.isComplete || (r.isApproved && stages.bankWorkflow === 'pending');
  });

  const tasks: CopilotFollowUpTask[] = candidates.slice(0, 25).map((r, idx) => {
    const stages = r.stages || deriveSubmissionStages(r.rawRecord || r);
    const missing = Array.from(
      new Set([
        ...(r.documentStatus.pendingDocs || []),
        ...stages.missingBankFields.map((f) => `Bank: ${f}`),
      ])
    );
    const worker = r.submittedBy || r.interviewerName || 'Assigned Field Worker';
    const isUrgentBank = r.isApproved && stages.bankWorkflow === 'pending';
    return {
      ticketId: `CSC-TKT-${(r.artNumber || r.id).replace(/[^A-Z0-9]/gi, '').slice(-8)}-${idx + 1}`,
      idempotencyKey: `followup:${r.id}:v${r.version || 1}`,
      submissionId: r.id,
      artNumber: r.artNumber || r.id,
      childName: r.childName,
      district: r.district || '—',
      state: r.state || '—',
      assignedWorker: worker,
      missingDocs: missing,
      reason: isUrgentBank
        ? 'Approved record awaiting bank KYC / passbook proof before DBT disbursement'
        : `Pending intake/KYC uploads (${missing.join(', ') || 'Verification pending'})`,
      priority: isUrgentBank ? 'HIGH' : 'MEDIUM',
      requiresHumanConfirmation: true,
    };
  });

  const tables: CopilotTableBlock[] = [
    {
      id: 'followup_tasks_table',
      title: 'Human-Confirmed CSC Field Worker Follow-up Preview',
      columns: [
        { key: 'ticketId', label: 'Task Ticket' },
        { key: 'artNumber', label: 'Ref ID' },
        { key: 'childName', label: 'Child' },
        { key: 'district', label: 'District' },
        { key: 'assignedWorker', label: 'Field Worker' },
        { key: 'priority', label: 'Priority' },
        { key: 'missing', label: 'Action Needed' },
      ],
      rows: tasks.map((t) => ({
        ticketId: t.ticketId,
        artNumber: t.artNumber,
        childName: t.childName,
        district: t.district,
        assignedWorker: t.assignedWorker,
        priority: t.priority,
        missing: t.missingDocs.join(', ') || t.reason,
      })),
    },
  ];

  return {
    tasks,
    tables,
    refChips: toRefChips(candidates),
    narrative:
      tasks.length === 0
        ? 'All beneficiary cases in this view have complete documents — zero follow-up tasks needed.'
        : `Drafted **${tasks.length} durable CSC follow-up task preview${tasks.length === 1 ? '' : 's'}** (compatible with \`005_durable_beneficiary_sessions_and_csc_tasks.sql\`). Dispatch requires explicit supervisor confirmation.`,
  };
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
