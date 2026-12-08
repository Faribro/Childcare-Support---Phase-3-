import { z } from 'zod';
import {
  calculateBMI,
  classifyBMICategory,
  classifyHbCategory,
} from '@/lib/clinical/nutritionCalculations';
import { classifyVLCategoryPolicy } from '@/lib/clinical/viralLoadPolicy';
import { isCurrentRegimenApplicable } from '@/lib/clinical/artStatusLogic';

// Verhoeff Checksum Tables for 12-Digit Indian Aadhaar Validation
const VERHOEFF_D = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
  [1, 2, 3, 4, 0, 6, 7, 8, 9, 5],
  [2, 3, 4, 0, 1, 7, 8, 9, 5, 6],
  [3, 4, 0, 1, 2, 8, 9, 5, 6, 7],
  [4, 0, 1, 2, 3, 9, 5, 6, 7, 8],
  [5, 9, 8, 7, 6, 0, 4, 3, 2, 1],
  [6, 5, 9, 8, 7, 1, 0, 4, 3, 2],
  [7, 6, 5, 9, 8, 2, 1, 0, 4, 3],
  [8, 7, 6, 5, 9, 3, 2, 1, 0, 4],
  [9, 8, 7, 6, 5, 4, 3, 2, 1, 0],
];

const VERHOEFF_P = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
  [1, 5, 7, 6, 2, 8, 3, 0, 9, 4],
  [5, 8, 0, 3, 7, 9, 6, 1, 4, 2],
  [8, 9, 1, 6, 0, 4, 3, 5, 2, 7],
  [9, 4, 5, 3, 1, 2, 6, 8, 7, 0],
  [4, 2, 8, 6, 5, 7, 3, 9, 0, 1],
  [2, 7, 9, 3, 8, 0, 6, 4, 1, 5],
  [7, 0, 4, 6, 9, 1, 3, 2, 5, 8],
];

/**
 * Validates a 12-digit Indian Aadhaar number using UIDAI Verhoeff checksum.
 */
export function isValidAadhaarVerhoeff(raw: string): boolean {
  const digits = String(raw || '').replace(/[\s-]/g, '');
  if (!/^[2-9][0-9]{11}$/.test(digits)) return false;
  let c = 0;
  const reversed = digits.split('').reverse().map(Number);
  for (let i = 0; i < reversed.length; i++) {
    c = VERHOEFF_D[c][VERHOEFF_P[i % 8][reversed[i]]];
  }
  return c === 0;
}

export const IFSC_REGEX = /^[A-Z]{4}0[A-Z0-9]{6}$/;

const optionalNumber = z.preprocess(
  (v) => (v === '' || v === null || v === undefined ? null : Number(v)),
  z.number().finite().nullable()
);

/**
 * Canonical 83-field intake/assessment Zod schema aligned with Google Sheets / Firestore columns 1–83.
 */
export const Assessment83Schema = z.object({
  // Section 1: Metadata & Consent (1-8)
  uniqueId: z.string().min(1),
  revisionNumber: z.number().int().min(1).default(1),
  submissionTime: z.string().nullable().default(null),
  submittedBy: z.string().default(''),
  consentObtained: z.boolean().default(false),
  signatureThumbImpression: z.string().nullable().default(null),
  visitDate: z.string().default(''),
  interviewerName: z.string().default(''),

  // Section 2: Child & Caregiver Demographics (9-19)
  childName: z.string().default(''),
  dateOfBirth: z.string().nullable().default(null),
  age: optionalNumber.default(null),
  gender: z.enum(['Male', 'Female', 'Transgender', 'Other', 'M', 'F', 'TG', '']).default(''),
  orphanStatus: z.string().default(''),
  caregiverFullName: z.string().default(''),
  caregiverRelation: z.string().default(''),
  caregiverContact: z.string().default(''),
  address: z.string().default(''),
  state: z.string().default(''),
  district: z.string().default(''),

  // Section 3: Banking & Identity KYC (20-27)
  bankAccountHolderName: z.string().default(''),
  bankAccountNumber: z.string().default(''),
  bankIfscCode: z.string().default(''),
  bankLinkedMobileNumber: z.string().default(''),
  childAadhaarNumber: z.string().default(''),
  passbookFrontPageLink: z.string().nullable().default(null),
  aadhaarCardLink: z.string().nullable().default(null),
  passportSizePhotoLink: z.string().nullable().default(null),

  // Section 4: Household Socioeconomics (28-31)
  householdMembers: optionalNumber.default(null),
  noOfChildren: optionalNumber.default(null),
  monthlyIncome: optionalNumber.default(null),
  incomeSource: z.string().default(''),

  // Section 5: Clinical, Nutrition & HIV Care (32-48, 77-81, 83)
  currentWeightKg: optionalNumber.default(null),
  currentHeightCm: optionalNumber.default(null),
  bmi: optionalNumber.default(null),
  bmiCategory: z.string().default(''),
  hemoglobinGdL: optionalNumber.default(null),
  hbCategory: z.string().default(''),
  comorbidities: z.array(z.string()).default([]),
  comorbiditiesOther: z.string().default(''),
  artStatus: z
    .enum(['On ART', 'Pre-ART', 'Not on ART', 'Defaulted / Interrupted', 'Transferred In', 'HIV Negative', 'Unknown', ''])
    .default(''),
  artRegistrationDate: z.string().nullable().default(null),
  artIdNumber: z.string().default(''),
  vlStatus: z.string().default(''),
  vlDate: z.string().nullable().default(null),
  viralLoad: optionalNumber.default(null),
  vlCategory: z.string().default(''),
  appetite: z.enum(['Good', 'Moderate', 'Poor', '']).default(''),
  mealsPerDay: optionalNumber.default(null),
  typeOfArtMedicines: z.string().default(''),
  cd4CountLatest: optionalNumber.default(null),
  isChildWithDisability: z.boolean().default(false),
  typesOfDisability: z.array(z.string()).default([]),
  disabilityCertificate: z.string().nullable().default(null),
  symptomsOfMalnutrition: z.array(z.string()).default([]),

  // Section 6: Education & Expenses (49-65, 82)
  educationStatus: z
    .enum([
      'Enrolled',
      'Currently going to school',
      'Currently attending school',
      'Dropout',
      'Never Enrolled',
      'Not In School',
      'Too Young',
      'Other',
      '',
    ])
    .default(''),
  educationStatusOther: z.string().default(''),
  schoolName: z.string().default(''),
  schoolSessionStartDate: z.string().nullable().default(null),
  schoolType: z.string().default(''),
  currentClass: z.string().default(''),
  attendanceStatus: z.string().default(''),
  schoolFees: optionalNumber.default(0),
  privateTuitionFee: optionalNumber.default(0),
  schoolBooks: optionalNumber.default(0),
  schoolStationery: optionalNumber.default(0),
  schoolUniform: optionalNumber.default(0),
  schoolTransport: optionalNumber.default(0),
  schoolOtherExpenses: optionalNumber.default(0),
  totalAnnualEducationCost: optionalNumber.default(0),
  schoolFeeReceiptLink: z.string().nullable().default(null),
  marksheetPhotoLink: z.string().nullable().default(null),
  educationSchemeBenefit: z.string().default(''),

  // Governance & Sync (66-76)
  remarks: z.string().default(''),
  approvedAllianceIndia: z.enum(['Pending', 'Approved', 'Rejected', 'Needs Revision']).default('Pending'),
  reviewConfirmed: z.boolean().default(false),
  organizationName: z.string().default(''),
  formSubmittedBy: z.string().default(''),
  organizationEmail: z.string().default(''),
  syncNeeded: z.boolean().default(true),
  lastUpdated: z.string().default(() => new Date().toISOString()),
  srName: z.string().default(''),
  ssrName: z.string().default(''),
  statusOfGuardianParent: z.string().default(''),
});

export type Assessment83 = z.infer<typeof Assessment83Schema>;

/**
 * Deterministic sum of education expense fields 56–62 -> field 63 (Total Annual Education Cost).
 */
export function computeEducationTotal(record: Partial<Assessment83>): number {
  const fields = [
    record.schoolFees,
    record.privateTuitionFee,
    record.schoolBooks,
    record.schoolStationery,
    record.schoolUniform,
    record.schoolTransport,
    record.schoolOtherExpenses,
  ];
  return fields.reduce<number>(
    (sum, val) => sum + (typeof val === 'number' && !Number.isNaN(val) && val >= 0 ? val : 0),
    0
  );
}

export interface DeterministicClinicalResult {
  proposedFields: {
    bmi?: number;
    bmiCategory?: string;
    hbCategory?: string;
    vlCategory?: string;
  };
  clinicalFlags: Array<{
    severity: 'CRITICAL' | 'WARNING';
    metric: 'BMI' | 'HB' | 'VL' | 'MALNUTRITION';
    message: string;
  }>;
}

/**
 * Deterministically computes BMI, BMI Category, Hb Category, and VL Category
 * using the canonical repo clinical utilities (`nutritionCalculations` & `viralLoadPolicy`).
 */
export function computeClinicalMetricsDeterministic(input: {
  weightKg?: number | null;
  heightCm?: number | null;
  hemoglobinGdL?: number | null;
  ageYears?: number | null;
  viralLoad?: string | number | null;
  vlStatus?: string | null;
  malnutritionSymptoms?: string | string[] | null;
}): DeterministicClinicalResult {
  const proposedFields: DeterministicClinicalResult['proposedFields'] = {};
  const clinicalFlags: DeterministicClinicalResult['clinicalFlags'] = [];
  const ageYears = typeof input.ageYears === 'number' && input.ageYears >= 0 ? input.ageYears : 8;

  if (
    typeof input.weightKg === 'number' &&
    typeof input.heightCm === 'number' &&
    input.weightKg > 0 &&
    input.heightCm > 0
  ) {
    const bmi = calculateBMI(input.weightKg, input.heightCm);
    const bmiCat = classifyBMICategory(bmi, ageYears);
    proposedFields.bmi = bmi;
    proposedFields.bmiCategory = bmiCat;
    if (bmiCat === 'Severe Underweight') {
      clinicalFlags.push({
        severity: 'CRITICAL',
        metric: 'BMI',
        message: `CRITICAL: Severe Underweight (BMI ${bmi}) — prioritize immediate nutritional support.`,
      });
    } else if (bmiCat === 'Underweight') {
      clinicalFlags.push({
        severity: 'WARNING',
        metric: 'BMI',
        message: `WARNING: Underweight (BMI ${bmi}) — monitor growth trajectory and ration intake.`,
      });
    }
  }

  if (typeof input.hemoglobinGdL === 'number' && input.hemoglobinGdL > 0) {
    const hbCat = classifyHbCategory(input.hemoglobinGdL, ageYears);
    proposedFields.hbCategory = hbCat;
    if (hbCat === 'Severe Anemia') {
      clinicalFlags.push({
        severity: 'CRITICAL',
        metric: 'HB',
        message: `CRITICAL: Severe Anemia (Hb ${input.hemoglobinGdL} g/dL < 7.0) — urgent clinical referral required.`,
      });
    } else if (hbCat === 'Moderate Anemia') {
      clinicalFlags.push({
        severity: 'WARNING',
        metric: 'HB',
        message: `WARNING: Moderate Anemia (Hb ${input.hemoglobinGdL} g/dL) — initiate IFA supplementation follow-up.`,
      });
    }
  }

  if (
    (input.viralLoad !== undefined && input.viralLoad !== null && String(input.viralLoad).trim() !== '') ||
    (input.vlStatus !== undefined && input.vlStatus !== null && String(input.vlStatus).trim() !== '')
  ) {
    const vlRes = classifyVLCategoryPolicy({
      viralLoad: input.viralLoad,
      vlStatus: input.vlStatus || 'Tested in last 6 months',
    });
    proposedFields.vlCategory = vlRes.vlCategory;
    if (vlRes.isUnsuppressed) {
      clinicalFlags.push({
        severity: 'CRITICAL',
        metric: 'VL',
        message: `CRITICAL: ${vlRes.vlCategory} — escalate to ART center clinician for adherence & switch review.`,
      });
    }
  }

  const malStr = Array.isArray(input.malnutritionSymptoms)
    ? input.malnutritionSymptoms.join(', ')
    : String(input.malnutritionSymptoms || '');
  if (/wasting|oedema|edema|marasmus|kwashiorkor|pallor|severe/i.test(malStr)) {
    clinicalFlags.push({
      severity: /oedema|edema|severe|marasmus|kwashiorkor/i.test(malStr) ? 'CRITICAL' : 'WARNING',
      metric: 'MALNUTRITION',
      message: `Nutrition symptom flag: ${malStr.trim()}`,
    });
  }

  return { proposedFields, clinicalFlags };
}

export interface SubmissionValidationIssue {
  field: string;
  message: string;
  severity: 'error' | 'warning';
}

/**
 * Deterministic submission & conditional rule validator covering KYC (Verhoeff Aadhaar, IFSC),
 * ART dependency rules, Disability dependency rules, School enrollment, and human review gates.
 */
export function validateAssessmentForSubmission(record: Partial<Assessment83>): {
  valid: boolean;
  errors: SubmissionValidationIssue[];
} {
  const errors: SubmissionValidationIssue[] = [];

  if (!record.consentObtained) {
    errors.push({
      field: 'consentObtained',
      message: 'Consent Obtained is mandatory before saving.',
      severity: 'error',
    });
  }
  if (!record.reviewConfirmed) {
    errors.push({
      field: 'reviewConfirmed',
      message: 'Explicit human Review Confirmed checkbox is required.',
      severity: 'error',
    });
  }

  const rawAadhaar = String(record.childAadhaarNumber || '').trim();
  if (rawAadhaar && !isValidAadhaarVerhoeff(rawAadhaar)) {
    errors.push({
      field: 'childAadhaarNumber',
      message: 'Child Aadhaar Number failed 12-digit / Verhoeff checksum validation.',
      severity: 'error',
    });
  }

  const rawIfsc = String(record.bankIfscCode || '').trim().toUpperCase();
  if (rawIfsc && !IFSC_REGEX.test(rawIfsc)) {
    errors.push({
      field: 'bankIfscCode',
      message: 'Bank IFSC Code must match ^[A-Z]{4}0[A-Z0-9]{6}$.',
      severity: 'error',
    });
  }

  if (isCurrentRegimenApplicable(record.artStatus)) {
    if (!String(record.artIdNumber || '').trim()) {
      errors.push({
        field: 'artIdNumber',
        message: 'ART ID Number is required when ART Status is On ART.',
        severity: 'error',
      });
    }
    if (!String(record.typeOfArtMedicines || '').trim()) {
      errors.push({
        field: 'typeOfArtMedicines',
        message: 'Type of ART Medicines is required when ART Status is On ART.',
        severity: 'error',
      });
    }
  }

  if (record.isChildWithDisability) {
    if (!record.typesOfDisability || record.typesOfDisability.length === 0) {
      errors.push({
        field: 'typesOfDisability',
        message: 'Specify at least one Disability Type.',
        severity: 'error',
      });
    }
    if (!record.disabilityCertificate) {
      errors.push({
        field: 'disabilityCertificate',
        message: 'Disability Certificate link/status is required.',
        severity: 'error',
      });
    }
  }

  const isEnrolled =
    record.educationStatus === 'Enrolled' ||
    record.educationStatus === 'Currently going to school' ||
    record.educationStatus === 'Currently attending school';
  if (
    isEnrolled &&
    (!String(record.schoolName || '').trim() || !String(record.currentClass || '').trim())
  ) {
    errors.push({
      field: 'schoolName',
      message: 'School Name and Current Class are required for enrolled children.',
      severity: 'error',
    });
  }

  if (record.educationStatus === 'Other' && !String(record.educationStatusOther || '').trim()) {
    errors.push({
      field: 'educationStatusOther',
      message: 'Specify Education Status Other.',
      severity: 'error',
    });
  }

  if (
    Array.isArray(record.comorbidities) &&
    record.comorbidities.includes('Other') &&
    !String(record.comorbiditiesOther || '').trim()
  ) {
    errors.push({
      field: 'comorbiditiesOther',
      message: 'Specify Comorbidities Other.',
      severity: 'error',
    });
  }

  return {
    valid: errors.filter((e) => e.severity === 'error').length === 0,
    errors,
  };
}
