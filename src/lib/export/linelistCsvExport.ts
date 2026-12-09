import { sanitizeCsvCell } from '@/components/supervisor/linelistFilterUtils';
import type { SupervisorBeneficiaryRow } from '@/lib/read-model/supervisorReadModel';
import { extractEducationStatusString } from '@/lib/read-model/beneficiaryReadiness';
import { deriveSubmissionStages } from '@/lib/shared/submissionStages';
import type { FinanceLedgerRow } from '@/lib/finance/financeTypes';
import { formatCurrentClassDisplay } from '@/lib/constants/educationClasses';
import { sanitizeCopilotText } from '@/lib/security/piiRedactor';

export interface BuildLinelistCsvOptions {
  includeFinanceSummary?: boolean;
  financeRowsBySubmissionId?: Record<string, FinanceLedgerRow | undefined>;
}

const BASE_CSV_HEADERS = [
  // Identity & Tracking
  'Ref ID',
  'Submission Date (IST)',
  'Field Worker Name',
  'Support Categories',
  // Child & Caregiver Demographics
  'Child Name',
  'Date of Birth (YYYY-MM-DD)',
  'Age (Years)',
  'Gender',
  'Caregiver Name',
  'Caregiver Relation',
  'Orphan Status',
  // Location
  'State',
  'District',
  'Block / Taluka',
  'PIN Code',
  // Education
  'Education Status',
  'School Type',
  'School Name',
  'Class / Grade',
  'Annual Grant Requested (INR)',
  // Clinical & Nutrition
  'ART Status',
  'Height (cm)',
  'Weight (kg)',
  'BMI',
  'BMI Category',
  'Viral Load',
  'VL Status',
  'Haemoglobin (g/dL)',
  'Hb Category',
  'CD4 Count',
  // Documents & Approval Workflow
  'Document Status',
  'Missing Documents',
  'Approval Status',
  'Approved By',
  'Approval Date (IST)',
  'Bank Workflow Status',
] as const;

const FINANCE_CSV_HEADERS = [
  'Sanctioned Amount (INR)',
  'Total Disbursed (INR)',
  'Remaining Balance (INR)',
  'Disbursement Status',
] as const;

export const LINELIST_CSV_HEADERS_WITH_FINANCE = [
  ...BASE_CSV_HEADERS,
  ...FINANCE_CSV_HEADERS,
] as const;

export const LINELIST_CSV_HEADERS_BASE = [...BASE_CSV_HEADERS] as const;

function cleanDashAndBlank(raw: unknown): string {
  if (raw === null || raw === undefined) return '';
  const str = String(raw).trim();
  if (!str) return '';
  if (
    str === '—' ||
    str === '–' ||
    str === '-' ||
    /^n\/?a$/i.test(str) ||
    /^not\s+recorded$/i.test(str) ||
    /^unknown(\s*\/\s*pending)?$/i.test(str)
  ) {
    return '';
  }
  // Replace interior em/en dashes with ASCII hyphen and scrub accidental unmasked Aadhaar/phone PII
  return sanitizeCopilotText(str.replace(/[—–]/g, '-')).trim();
}

function cleanTextCell(raw: unknown): string {
  return cleanDashAndBlank(raw);
}

function formatIdentifierCell(raw: unknown): string {
  const cleaned = cleanDashAndBlank(raw);
  if (!cleaned) return '""';
  // Protect formula triggers via sanitizeCsvCell
  if (/^[=+\-@\t\r]/.test(cleaned)) {
    return sanitizeCsvCell(cleaned);
  }
  // Prevent Excel scientific notation or dropped leading zeroes on purely numeric codes/IDs
  if (/^0\d+$/.test(cleaned) || /^\d{10,}$/.test(cleaned)) {
    return `"=""${cleaned}"""`;
  }
  return sanitizeCsvCell(cleaned);
}

function parsePositiveNumber(raw: unknown): number | null {
  const cleaned = cleanDashAndBlank(raw);
  if (!cleaned) return null;
  const num = Number(cleaned);
  if (!Number.isFinite(num) || num <= 0) return null;
  return num;
}

function formatDateIstYmdOrDateTime(raw: unknown): string {
  const str = cleanDashAndBlank(raw);
  if (!str) return '';
  // If already clean YYYY-MM-DD, return as-is
  if (/^\d{4}-\d{2}-\d{2}$/.test(str)) {
    return str;
  }
  const dt = new Date(str);
  if (Number.isNaN(dt.getTime())) {
    return str;
  }
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Kolkata',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(dt);
    const get = (t: string) => parts.find((p) => p.type === t)?.value || '';
    const datePart = `${get('year')}-${get('month')}-${get('day')}`;
    const timePart = `${get('hour')}:${get('minute')}`;
    return timePart === '00:00' ? datePart : `${datePart} ${timePart} IST`;
  } catch {
    return str.slice(0, 10);
  }
}

function normalizeGenderLabel(raw: unknown): string {
  const val = cleanDashAndBlank(raw).toLowerCase();
  if (!val) return '';
  if (val === 'm' || val === 'male' || val === 'boy') return 'Male';
  if (val === 'f' || val === 'female' || val === 'girl') return 'Female';
  if (val === 'o' || val === 'other' || val === 'tg' || val === 't' || val.includes('transgender')) {
    return 'Other';
  }
  return cleanDashAndBlank(raw);
}

function normalizeBankWorkflowLabel(state: string): string {
  const lower = (state || '').trim().toLowerCase();
  if (lower === 'complete' || lower === 'bank_complete') return 'Bank Details Complete';
  if (lower === 'pending' || lower === 'bank_pending') return 'Bank Details Pending';
  if (lower === 'not_yet_due') return 'Not Yet Due';
  return cleanDashAndBlank(state) || 'Not Yet Due';
}

function normalizeDisbursementStatusLabel(status: string | undefined | null): string {
  const key = String(status || '').trim().toUpperCase();
  if (key === 'FULLY_PAID' || key === 'FULLY_DISBURSED') return 'Fully Disbursed';
  if (key === 'IN_PROGRESS') return 'In Progress';
  if (key === 'READY_TO_PAY') return 'Ready to Pay';
  if (key === 'BANK_PENDING') return 'Bank Details Pending';
  return '';
}

function formatSupportCategories(raw: Record<string, any>): string {
  const list = Array.isArray(raw?.supportCategories)
    ? raw.supportCategories
    : Array.isArray(raw?.categories)
      ? raw.categories
      : [];
  if (list.length === 0) return '';
  const labels = list.map((c: unknown) => {
    const key = String(c || '').trim().toLowerCase();
    if (key === 'education') return 'Education';
    if (key === 'nutrition') return 'Nutrition';
    if (key === 'hiv_support' || key === 'hiv') return 'HIV Support';
    return cleanDashAndBlank(c);
  });
  return labels.filter(Boolean).join('; ');
}

function deriveCleanBmiAndCategory(
  row: SupervisorBeneficiaryRow,
  raw: Record<string, any>
): { bmiValue: string; bmiCategory: string } {
  const numBmi =
    typeof row.bmi === 'number' && Number.isFinite(row.bmi) && row.bmi > 0
      ? row.bmi
      : parsePositiveNumber(raw['34\nBMI'] ?? raw.bmi ?? raw.nutrition?.bmi ?? raw.health?.bmi);

  if (numBmi === null) {
    return { bmiValue: '', bmiCategory: '' };
  }

  let cat = '';
  if (numBmi < 13.5) cat = 'Severe Underweight';
  else if (numBmi < 15.0) cat = 'Moderate Underweight';
  else if (numBmi <= 22.0) cat = 'Normal';
  else cat = 'Overweight / Obese';

  return {
    bmiValue: String(Number(numBmi.toFixed(1))),
    bmiCategory: cleanDashAndBlank(row.bmiCategory) || cat,
  };
}

function deriveCleanHbAndCategory(
  row: SupervisorBeneficiaryRow,
  raw: Record<string, any>
): { hbValue: string; hbCategory: string } {
  const rawHb =
    row.hemoglobin && cleanDashAndBlank(row.hemoglobin)
      ? row.hemoglobin
      : raw['36\nHemoglobin (g/dL)'] ??
        raw['35\nHemoglobin (g/dL)'] ??
        raw.health?.haemoglobinGdl ??
        raw.clinical?.haemoglobinGdl ??
        raw.clinical?.hemoglobin ??
        raw.hemoglobin;

  const numHb = parsePositiveNumber(rawHb);
  if (numHb === null) {
    return { hbValue: '', hbCategory: '' };
  }

  let cat = 'Normal';
  if (numHb < 7.0) cat = 'Severe Anemia';
  else if (numHb < 10.0) cat = 'Moderate Anemia';
  else if (numHb < 11.0) cat = 'Mild Anemia';

  return {
    hbValue: String(Number(numHb.toFixed(1))),
    hbCategory: cat,
  };
}

function deriveCleanVlAndStatus(
  row: SupervisorBeneficiaryRow,
  raw: Record<string, any>
): { vlValue: string; vlStatus: string } {
  const candidate =
    cleanDashAndBlank(row.viralLoad) ||
    cleanDashAndBlank(
      raw['45\nViral Load'] ??
        raw['44\nViral Load (copies/mL)'] ??
        raw.health?.viralLoad ??
        raw.clinical?.viralLoad ??
        raw.viralLoad ??
        raw.viral_load
    );

  if (!candidate) {
    return { vlValue: '', vlStatus: '' };
  }

  const lower = candidate.toLowerCase();
  if (lower.includes('undetect') || lower.includes('<50') || lower.includes('< 50')) {
    return {
      vlValue: candidate,
      vlStatus: 'Undetectable (<50 copies/mL)',
    };
  }

  const numeric = parseFloat(candidate.replace(/[^0-9.]/g, ''));
  if (!Number.isNaN(numeric)) {
    if (numeric < 50) {
      return { vlValue: candidate, vlStatus: 'Undetectable (<50 copies/mL)' };
    }
    if (numeric < 1000) {
      return { vlValue: candidate, vlStatus: 'Suppressed (<1000 copies/mL)' };
    }
    return { vlValue: candidate, vlStatus: 'Unsuppressed (>=1000 copies/mL)' };
  }

  return {
    vlValue: candidate,
    vlStatus: cleanDashAndBlank(row.vlCategory),
  };
}

/**
 * Generates a UTF-8 BOM-prefixed, formula-safe CSV export string for the Beneficiary Linelist.
 * Ensures clean enum labels, blank unrecorded clinical categories (never fake "Normal" defaults),
 * zero em/en-dash mojibake risks, and strict RBAC omission of sensitive PII.
 */
export function buildBeneficiaryLinelistCsv(
  rows: SupervisorBeneficiaryRow[],
  options: BuildLinelistCsvOptions = {}
): string {
  const includeFinance = options.includeFinanceSummary !== false;
  const headers = includeFinance
    ? LINELIST_CSV_HEADERS_WITH_FINANCE
    : LINELIST_CSV_HEADERS_BASE;

  const lines: string[] = [headers.map((h) => sanitizeCsvCell(h)).join(',')];

  for (const row of rows) {
    const raw: Record<string, any> = row.rawRecord || {};
    const d = raw.demographics || {};
    const h = raw.health || raw.clinical || {};
    const n = raw.nutrition || {};
    const e = raw.educationStatus || raw.education || {};
    const f = raw.finalReview || {};
    const stages = row.stages || deriveSubmissionStages(raw);

    // 1. Identity & Tracking
    const refId = cleanTextCell(row.artNumber || row.id);
    const submissionDateIst = formatDateIstYmdOrDateTime(
      raw.submissionTime ||
        raw.submittedAt ||
        raw['3\nSubmission Time'] ||
        row.createdAt ||
        raw.createdAt ||
        raw.created_at
    );
    const workerName = cleanTextCell(
      row.submittedBy ||
        row.interviewerName ||
        f.formSubmittedBy ||
        raw['70\nForm Submitted By'] ||
        d.interviewerName ||
        raw['5\nInterviewer Name']
    );
    const supportCategories = formatSupportCategories(raw);

    // 2. Child & Caregiver Demographics
    const childName = cleanTextCell(row.childName);
    const dob = cleanTextCell(d.dob || raw['10\nDate of Birth'] || raw.dob);
    const ageVal =
      row.age !== null && row.age !== undefined && Number.isFinite(row.age)
        ? String(row.age)
        : '';
    const gender = normalizeGenderLabel(row.gender);
    const caregiverName = cleanTextCell(
      d.caregiverName ||
        row.caregiverName ||
        raw['14\nCaregiver Full Name'] ||
        raw.caregiverName ||
        raw.caregiver_name
    );
    const caregiverRelation = cleanTextCell(
      d.caregiverRelationship ||
        d.caregiverRelation ||
        raw['15\nCaregiver Relation'] ||
        raw.caregiverRelationship ||
        raw.caregiver_relationship
    );
    const orphanStatus = cleanTextCell(row.orphanStatus);

    // 3. Location
    const state = cleanTextCell(row.state);
    const district = cleanTextCell(row.district);
    const blockTaluka = cleanTextCell(
      d.talukMandalBlock ||
        d.block ||
        d.taluka ||
        raw.talukMandalBlock ||
        raw.block ||
        raw.taluka ||
        raw['17b\nBlock / Taluka']
    );
    const pinCode = cleanTextCell(
      d.pinCode || d.pincode || raw.pinCode || raw.pincode || raw['17c\nPIN Code']
    );

    // 4. Education
    const educationStatus = cleanTextCell(
      extractEducationStatusString(raw) ||
        (row.schoolEnrolled ? 'Currently attending school' : '')
    );
    const schoolType = cleanTextCell(row.schoolType);
    const schoolName = cleanTextCell(
      e.schoolName || raw['51\nSchool Name'] || raw['50\nSchool Name'] || raw.schoolName
    );
    const rawClass = e.currentClass || raw['54\nCurrent Class'] || raw['52\nCurrent Class'] || raw.currentClass;
    const rawSpecify =
      e.currentClassSpecify ||
      raw['Current Class Specify'] ||
      raw['54\nCurrent Class Specify'] ||
      raw.currentClassSpecify;
    const classGrade = cleanTextCell(formatCurrentClassDisplay(rawClass, rawSpecify));
    const grantRequested = Number.isFinite(row.grantAmount) ? String(Math.round(row.grantAmount)) : '0';

    // 5. Clinical & Nutrition
    const artStatus = cleanTextCell(
      h.artStatus || raw['40\nART Status'] || raw.artStatus || raw.art_status
    );
    const heightNum = parsePositiveNumber(
      h.heightCm ?? n.heightCm ?? raw['33\nCurrent Height (cm)'] ?? raw.heightCm ?? raw.height_cm
    );
    const weightNum = parsePositiveNumber(
      h.weightKg ?? n.weightKg ?? raw['32\nCurrent Weight (kg)'] ?? raw.weightKg ?? raw.weight_kg
    );
    const { bmiValue, bmiCategory } = deriveCleanBmiAndCategory(row, raw);
    const { vlValue, vlStatus } = deriveCleanVlAndStatus(row, raw);
    const { hbValue, hbCategory } = deriveCleanHbAndCategory(row, raw);
    const cd4Num = parsePositiveNumber(
      h.cd4Count ?? h.cd4CountLatest ?? raw.cd4Count ?? raw.cd4CountLatest ?? raw['46b\nCD4 Count']
    );

    // 6. Documents & Approval Workflow
    const docStatusLabel = row.documentStatus.isComplete ? 'Complete' : 'Docs Pending';
    const missingDocsLabel = row.documentStatus.isComplete
      ? ''
      : row.documentStatus.pendingDocs.map(cleanTextCell).filter(Boolean).join(', ');
    const approvalStatusLabel = row.isApproved
      ? 'Approved'
      : String(row.approvedStatus || '').toLowerCase().includes('reject')
        ? 'Rejected'
        : 'Pending Review';
    const approvedBy = row.isApproved
      ? cleanTextCell(
          raw.approvedByName ||
            raw.approvedBy ||
            f.approvedByName ||
            f.approvedBy ||
            raw.approvalMetadata?.approvedByName ||
            raw.approvalMetadata?.approvedBy
        )
      : '';
    const approvalDateIst = row.isApproved
      ? formatDateIstYmdOrDateTime(
          raw.approvedAt || f.approvedAt || raw.approvalDate || raw.approvalMetadata?.approvedAt
        )
      : '';
    const bankWorkflowLabel = normalizeBankWorkflowLabel(stages.bankWorkflow);

    const cells: string[] = [
      formatIdentifierCell(refId),
      sanitizeCsvCell(submissionDateIst),
      sanitizeCsvCell(workerName),
      sanitizeCsvCell(supportCategories),

      sanitizeCsvCell(childName),
      sanitizeCsvCell(dob),
      sanitizeCsvCell(ageVal),
      sanitizeCsvCell(gender),
      sanitizeCsvCell(caregiverName),
      sanitizeCsvCell(caregiverRelation),
      sanitizeCsvCell(orphanStatus),

      sanitizeCsvCell(state),
      sanitizeCsvCell(district),
      sanitizeCsvCell(blockTaluka),
      formatIdentifierCell(pinCode),

      sanitizeCsvCell(educationStatus),
      sanitizeCsvCell(schoolType),
      sanitizeCsvCell(schoolName),
      sanitizeCsvCell(classGrade),
      sanitizeCsvCell(grantRequested),

      sanitizeCsvCell(artStatus),
      sanitizeCsvCell(heightNum !== null ? String(heightNum) : ''),
      sanitizeCsvCell(weightNum !== null ? String(weightNum) : ''),
      sanitizeCsvCell(bmiValue),
      sanitizeCsvCell(bmiCategory),
      sanitizeCsvCell(vlValue),
      sanitizeCsvCell(vlStatus),
      sanitizeCsvCell(hbValue),
      sanitizeCsvCell(hbCategory),
      sanitizeCsvCell(cd4Num !== null ? String(cd4Num) : ''),

      sanitizeCsvCell(docStatusLabel),
      sanitizeCsvCell(missingDocsLabel),
      sanitizeCsvCell(approvalStatusLabel),
      sanitizeCsvCell(approvedBy),
      sanitizeCsvCell(approvalDateIst),
      sanitizeCsvCell(bankWorkflowLabel),
    ];

    if (includeFinance) {
      const ledgerRow = options.financeRowsBySubmissionId?.[row.id];
      const fs = raw.financeSummary;
      if (row.isApproved && (ledgerRow || fs)) {
        const sanctioned = ledgerRow?.requiredAmount ?? fs?.requiredAmount ?? Math.round(row.grantAmount || 0);
        const totalPaid = ledgerRow?.totalPaid ?? fs?.totalPaid ?? 0;
        const remaining = ledgerRow?.remainingAmount ?? fs?.remainingAmount ?? Math.max(0, sanctioned - totalPaid);
        const statusStr = normalizeDisbursementStatusLabel(ledgerRow?.financeStatus || fs?.financeStatus);
        cells.push(
          sanitizeCsvCell(String(sanctioned)),
          sanitizeCsvCell(String(totalPaid)),
          sanitizeCsvCell(String(remaining)),
          sanitizeCsvCell(statusStr)
        );
      } else if (row.isApproved) {
        const sanctioned = Math.round(row.grantAmount || 0);
        const bankReady = stages.bankWorkflow === 'complete';
        cells.push(
          sanitizeCsvCell(String(sanctioned)),
          sanitizeCsvCell('0'),
          sanitizeCsvCell(String(sanctioned)),
          sanitizeCsvCell(bankReady ? 'Ready to Pay' : 'Bank Details Pending')
        );
      } else {
        cells.push('""', '""', '""', '""');
      }
    }

    lines.push(cells.join(','));
  }

  return `\uFEFF${lines.join('\r\n')}`;
}
