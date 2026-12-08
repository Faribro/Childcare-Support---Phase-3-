/**
 * Survey PDF Data Mapper
 * Normalizes any record shape across all 9 canonical live sections in exact form order,
 * enforces RBAC PII masking, formats Indian units cleanly, pulls real bilingual consent
 * strings from translations.ts, and strips all internal tokens, storage URIs, and placeholders.
 */

import {
  ALL_SUPPORT_CATEGORIES,
  isSectionApplicable,
  type SupportCategory,
} from '@/lib/assessment/categoryApplicability';
import { TRANSLATIONS } from '@/lib/i18n/translations';
import type { ResolvedPdfAttachment } from './attachmentResolver';

export interface PdfFieldItem {
  label: string;
  value: string;
  highlight?: 'crimson' | 'amber' | 'neutral';
  fullWidth?: boolean;
}

export interface PdfCostLineItem {
  category: string;
  currentExpense: string;
  supportRequired: string;
}

export interface PdfCanonicalSection {
  key:
    | 'consent'
    | 'demographics'
    | 'banking'
    | 'household'
    | 'health'
    | 'nutrition'
    | 'education'
    | 'expenses'
    | 'review';
  numberLabel: string;
  title: string;
  subtitle: string;
  applicable: boolean;
  note?: string;
  fields: PdfFieldItem[];
  consentBlock?: {
    noticeTitleEn: string;
    noticeBodyEn: string;
    noticeTitleHi: string;
    noticeBodyHi: string;
    signatoryName: string;
    signatoryRelation: string;
    consentDecision: string;
  };
  expenseMatrix?: {
    rows: PdfCostLineItem[];
    totalCurrentExpense: string;
    totalSupportRequired: string;
  };
}

export interface PdfDocumentIndexRow {
  slot: string;
  documentType: string;
  status: string;
  statusTone: 'crimson' | 'amber' | 'terracotta' | 'neutral';
  uploadDate: string;
  pageRef: string;
}

export interface MappedSurveyPdfData {
  beneficiaryId: string;
  recordUuid: string;
  childName: string;
  state: string;
  district: string;
  approvalStatus: 'APPROVED' | 'PENDING' | 'NEEDS CORRECTION';
  approvalBadgeLabel: string;
  visitDate: string;
  submittedAt: string;
  exportTimestamp: string;
  fieldWorkerName: string;
  organizationName: string;
  caregiverName: string;
  caregiverRelation: string;
  ageGenderSummary: string;
  totalAnnualCost: string;
  totalRequiredSupport: string;
  selectedCategoryLabels: string[];
  sections: PdfCanonicalSection[];
  documentIndex: PdfDocumentIndexRow[];
}

export interface PdfMapOptions {
  maskContactPhone?: boolean;
  attachments?: ResolvedPdfAttachment[];
  exportTimestampIso?: string;
}

const KNOWN_BUCKET_NAMES = [
  'cs-p3-childcare-production',
  'cs-p3-childcare-staging',
  process.env.GCS_BUCKET_NAME,
  process.env.S3_BUCKET_NAME,
  process.env.TIGRIS_BUCKET,
]
  .filter((b): b is string => Boolean(b && b.trim().length > 0))
  .map((b) => b.trim());

/**
 * Scrubs raw storage URIs, bucket names, Sheet cell formulas, internal tokens ('caseworker', 'intake'),
 * 'DPDP', and broken placeholder labels before text ever enters Typst source.
 */
export function sanitizePdfText(raw: unknown): string {
  if (raw === null || raw === undefined) return '';
  let text = typeof raw === 'string' ? raw : String(raw);

  const trimmed = text.trim();
  if (
    !trimmed ||
    trimmed === 'undefined' ||
    trimmed === 'null' ||
    trimmed === 'NaN' ||
    trimmed === '[object Object]' ||
    trimmed === '[Consent statement text from app]' ||
    trimmed === 'ATTACHMENT - PLACEHOLDER' ||
    trimmed === 'LOGO'
  ) {
    return '';
  }

  // Strip full storage URIs & formulas
  text = text.replace(/=HYPERLINK\([^)]*\)/gi, '');
  text = text.replace(/(?:gcs|gs|asset|storage|s3|urn):\/\/[^\s"'<>]+/gi, '');
  text = text.replace(/https?:\/\/storage\.googleapis\.com\/[^\s"'<>]+/gi, '');
  text = text.replace(/submissions\/[a-zA-Z0-9._/-]+/gi, '');

  for (const bucket of KNOWN_BUCKET_NAMES) {
    const escaped = bucket.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    text = text.replace(new RegExp(escaped, 'gi'), '');
  }

  // Remove/replace internal tokens strictly prohibited in external/beneficiary documents
  text = text.replace(/\bCaseworkers?\b/g, 'Field Worker');
  text = text.replace(/\bcaseworkers?\b/g, 'field worker');
  text = text.replace(/\bIntake\b/g, 'Survey');
  text = text.replace(/\bintake\b/g, 'survey');
  text = text.replace(/\bDPDP\b/gi, '');
  text = text.replace(/\bLOGO\b/g, '');
  text = text.replace(/\[Consent statement text from app\]/gi, '');
  text = text.replace(/ATTACHMENT\s*-\s*PLACEHOLDER/gi, '');

  // Collapse excess horizontal spaces while preserving newlines
  text = text
    .split('\n')
    .map((line) => line.replace(/[ \t]{2,}/g, ' ').trim())
    .join('\n')
    .trim();

  return text;
}

function firstNonEmpty(record: Record<string, any>, ...paths: Array<string | Array<string>>): any {
  const scopes: any[] = [record];
  if (record.payload && typeof record.payload === 'object') scopes.push(record.payload);
  if (record.raw_payload && typeof record.raw_payload === 'object') scopes.push(record.raw_payload);

  for (const scope of scopes) {
    if (!scope || typeof scope !== 'object') continue;
    for (const p of paths) {
      let cur: any = scope;
      if (Array.isArray(p)) {
        for (const seg of p) {
          cur = cur && typeof cur === 'object' ? cur[seg] : undefined;
        }
      } else {
        cur = scope[p];
      }
      if (cur !== undefined && cur !== null) {
        if (typeof cur === 'string') {
          const clean = cur.trim();
          if (clean !== '' && clean !== 'undefined' && clean !== 'null' && clean !== 'NaN' && clean !== '[object Object]') {
            return cur;
          }
        } else if (typeof cur === 'number') {
          if (!Number.isNaN(cur)) return cur;
        } else if (typeof cur === 'boolean' || Array.isArray(cur)) {
          return cur;
        }
      }
    }
  }
  return undefined;
}

function formatText(val: unknown): string {
  if (val === undefined || val === null) return '—';
  if (Array.isArray(val)) {
    const items = val.map((item) => sanitizePdfText(item)).filter(Boolean);
    return items.length > 0 ? items.join(', ') : '—';
  }
  if (typeof val === 'boolean') return val ? 'Yes' : 'No';
  const cleaned = sanitizePdfText(val);
  if (!cleaned || cleaned === 'N/A' || cleaned === 'n/a' || cleaned === '-' || cleaned === '—') {
    return '—';
  }
  return cleaned;
}

function formatDateDisplay(val: unknown, includeTimeIst = false): string {
  const cleaned = formatText(val);
  if (cleaned === '—') return '—';

  // DD-MM-YYYY already
  if (/^\d{2}-\d{2}-\d{4}$/.test(cleaned)) return cleaned;

  // YYYY-MM-DD exact date
  const ymd = /^(\d{4})-(\d{2})-(\d{2})$/.exec(cleaned);
  if (ymd) {
    return `${ymd[3]}-${ymd[2]}-${ymd[1]}`;
  }

  const parsed = new Date(cleaned);
  if (Number.isNaN(parsed.getTime())) return cleaned;

  if (includeTimeIst) {
    try {
      const fmt = new Intl.DateTimeFormat('en-IN', {
        timeZone: 'Asia/Kolkata',
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      });
      return `${fmt.format(parsed).replace(/\//g, '-')} IST`;
    } catch {
      // Fallback UTC slice
    }
  }

  const dd = String(parsed.getDate()).padStart(2, '0');
  const mm = String(parsed.getMonth() + 1).padStart(2, '0');
  const yyyy = parsed.getFullYear();
  return `${dd}-${mm}-${yyyy}`;
}

function formatCurrencyInr(val: unknown, allowZero = false): string {
  if (val === undefined || val === null || val === '') return '—';
  const rawStr = typeof val === 'string' ? val.replace(/[₹,\sINR]/gi, '').trim() : val;
  const num = Number(rawStr);
  if (Number.isNaN(num)) return formatText(val);
  if (num === 0 && !allowZero) return '₹ 0';
  return `₹ ${num.toLocaleString('en-IN')}`;
}

function numericOrZero(val: unknown): number {
  if (val === undefined || val === null || val === '') return 0;
  const n = Number(typeof val === 'string' ? val.replace(/[₹,\sINR]/gi, '').trim() : val);
  return Number.isNaN(n) ? 0 : n;
}

function maskAadhaarAlways(val: unknown): string {
  const text = formatText(val);
  if (text === '—') return '—';
  const digits = text.replace(/\D/g, '');
  if (digits.length >= 4) {
    return `XXXX-XXXX-${digits.slice(-4)}`;
  }
  if (/X{4}/i.test(text)) return text;
  return 'XXXX-XXXX-XXXX';
}

function maskBankAlways(val: unknown): string {
  const text = formatText(val);
  if (text === '—') return '—';
  const compact = text.replace(/\s+/g, '');
  if (compact.length >= 4) {
    return `XXXX-XXXX-${compact.slice(-4)}`;
  }
  return 'XXXX-XXXX';
}

function formatPhoneWithRbac(val: unknown, maskPhone: boolean, noPhoneAvailable?: boolean): string {
  const text = formatText(val);
  if (text === '—') {
    return noPhoneAvailable ? 'No phone available' : '—';
  }
  if (maskPhone) {
    const digits = text.replace(/\D/g, '');
    if (digits.length >= 4) return `******${digits.slice(-4)}`;
    return '******';
  }
  return text;
}

function formatCd4Count(val: unknown): string {
  const text = formatText(val);
  if (text === '—') return '—';
  const normalized = text.replace(/cells\s*\/\s*mm3/gi, 'cells/mm³');
  if (/cells\s*\/\s*mm³/i.test(normalized)) return normalized;
  return `${normalized} cells/mm³`;
}

function formatViralLoad(val: unknown): string {
  const text = formatText(val);
  if (text === '—') return '—';
  if (/copies\s*\/\s*ml/i.test(text) || /tnd|undetected|suppressed/i.test(text)) {
    return text;
  }
  return `${text} copies/mL`;
}

function formatGender(val: unknown): string {
  const text = formatText(val);
  if (text === '—') return '—';
  if (text === 'M') return 'Male';
  if (text === 'F') return 'Female';
  if (text === 'TG') return 'Transgender (TG)';
  if (text.toLowerCase() === 'transgender') return 'Transgender (TG)';
  return text;
}

function extractSupportCategories(record: Record<string, any>): SupportCategory[] {
  const rawCats = firstNonEmpty(
    record,
    'selectedCategories',
    'supportCategories',
    'categories',
    ['finalReview', 'selectedCategories']
  );
  if (!Array.isArray(rawCats) || rawCats.length === 0) return [];
  return rawCats.filter((c): c is SupportCategory => ALL_SUPPORT_CATEGORIES.includes(c as SupportCategory));
}

function formatCategoryLabels(cats: SupportCategory[]): string[] {
  if (cats.length === 0) return ['All Support Categories (Full Assessment)'];
  const map: Record<SupportCategory, string> = {
    education: 'Education Support',
    nutrition: 'Nutrition Support',
    hiv_support: 'HIV-Related Support',
  };
  return cats.map((c) => map[c]);
}

function formatUploadStatusLabel(
  att: ResolvedPdfAttachment | undefined,
  notAvailable?: boolean,
  notAvailableReason?: string,
  sectionSkipped?: boolean
): { text: string; tone: PdfDocumentIndexRow['statusTone'] } {
  if (att?.kind === 'image' || att?.kind === 'pdf') {
    if (att.slot === 'caregiverSignature') {
      return { text: 'Embedded in Consent', tone: 'crimson' };
    }
    if (att.kind === 'pdf') {
      const count = att.pdfPageCount || 1;
      return { text: `Attached (${count} PDF page${count > 1 ? 's' : ''})`, tone: 'crimson' };
    }
    return { text: 'Attached', tone: 'crimson' };
  }
  if (att?.kind === 'error') {
    return { text: `Attachment Unavailable (${sanitizePdfText(att.errorReason) || 'Unreadable'})`, tone: 'terracotta' };
  }
  if (notAvailable) {
    const cleanReason = formatText(notAvailableReason);
    return {
      text: cleanReason !== '—' ? `Not Available (${cleanReason})` : 'Declared Not Available',
      tone: 'amber',
    };
  }
  if (sectionSkipped) {
    return { text: 'Not applicable', tone: 'neutral' };
  }
  return { text: 'Not Uploaded', tone: 'neutral' };
}

export function mapSubmissionToPdfData(
  record: Record<string, any>,
  options: PdfMapOptions = {}
): MappedSurveyPdfData {
  const maskContactPhone = options.maskContactPhone !== false;
  const exportTimestampIso = options.exportTimestampIso || new Date().toISOString();
  const categories = extractSupportCategories(record);
  const attMap = new Map<string, ResolvedPdfAttachment>();
  for (const att of options.attachments || []) {
    attMap.set(att.slot, att);
  }

  // Core Identifiers
  const recordUuid = formatText(
    firstNonEmpty(record, 'id', 'remoteSubmissionId', 'remote_submission_id', 'uniqueId', 'client_submission_id')
  );
  const beneficiaryId = formatText(
    firstNonEmpty(
      record,
      ['demographics', 'artNumber'],
      'artNumber',
      'uniqueId',
      '1\nUnique ID',
      '1\\nUnique ID',
      'id'
    )
  );
  const childName = formatText(
    firstNonEmpty(record, ['demographics', 'childName'], 'childName', '9\nChild Name', '9\\nChild Name')
  );
  const caregiverName = formatText(
    firstNonEmpty(
      record,
      ['demographics', 'caregiverName'],
      ['caregiverConsent', 'caregiverName'],
      ['consent', 'caregiverName'],
      'caregiverName',
      '14\nCaregiver Full Name',
      '14\\nCaregiver Full Name',
      '14\nCaregiver Name'
    )
  );
  const caregiverRelation = formatText(
    firstNonEmpty(
      record,
      ['demographics', 'caregiverRelationship'],
      ['caregiverConsent', 'caregiverRelationship'],
      ['consent', 'caregiverRelationship'],
      'caregiverRelationship',
      'caregiverRelation',
      '15\nCaregiver Relation'
    )
  );

  const state = formatText(firstNonEmpty(record, ['demographics', 'state'], 'state', '18\nState'));
  const district = formatText(firstNonEmpty(record, ['demographics', 'district'], 'district', '19\nDistrict'));
  const visitDate = formatDateDisplay(
    firstNonEmpty(record, ['demographics', 'dateOfFilling'], 'dateOfFilling', 'visitDate', '8\nDate of Visit')
  );
  const submittedAt = formatDateDisplay(
    firstNonEmpty(
      record,
      'submissionTime',
      'created_at',
      'createdAt',
      ['finalReview', 'submissionDate'],
      '2\nSubmission Time'
    ),
    true
  );

  // Field Worker & Organization (Strict non-blank fallback chain)
  const fieldWorkerName = formatText(
    firstNonEmpty(
      record,
      ['finalReview', 'formSubmittedBy'],
      'formSubmittedBy',
      'interviewerName',
      'submittedByName',
      'submittedBy',
      'createdByName',
      'createdBy',
      '71\nForm Submitted By',
      '7\nInterviewer Name'
    )
  );
  const rawOrgName = formatText(
    firstNonEmpty(record, ['finalReview', 'organizationName'], 'organizationName', '70\nOrganization Name')
  );
  const organizationName = rawOrgName === '—' ? 'India HIV/AIDS Alliance' : rawOrgName;
  const organizationEmail = formatText(
    firstNonEmpty(record, ['finalReview', 'organizationEmail'], 'organizationEmail', '73\nOrganization Email')
  );

  // Approval Status
  const rawApprovedVal = firstNonEmpty(
    record,
    ['finalReview', 'approvedAllianceIndia'],
    'approvedAllianceIndia',
    'approvalStatus',
    '67\nApproved Alliance India'
  );
  const isApprovedBool =
    record.isApproved === true ||
    rawApprovedVal === true ||
    String(rawApprovedVal || '').toUpperCase() === 'APPROVED' ||
    String(rawApprovedVal || '').toUpperCase() === 'YES';
  const isNeedsCorrection =
    String(rawApprovedVal || '').toUpperCase().includes('CORRECTION') ||
    String(rawApprovedVal || '').toUpperCase().includes('REJECT');

  const approvalStatus: MappedSurveyPdfData['approvalStatus'] = isApprovedBool
    ? 'APPROVED'
    : isNeedsCorrection
    ? 'NEEDS CORRECTION'
    : 'PENDING';
  const approvalBadgeLabel =
    approvalStatus === 'APPROVED'
      ? 'APPROVED BY ALLIANCE INDIA'
      : approvalStatus === 'NEEDS CORRECTION'
      ? 'NEEDS CORRECTION'
      : 'PENDING REVIEW';

  // Age & Gender summary
  const dob = formatDateDisplay(firstNonEmpty(record, ['demographics', 'dob'], 'dob', '10\nDate of Birth'));
  const ageYearsRaw = firstNonEmpty(
    record,
    ['demographics', 'calculatedAgeYears'],
    'calculatedAgeYears',
    'calculatedAge',
    'age',
    '11\nAge'
  );
  const ageMonthsRaw = firstNonEmpty(record, ['demographics', 'calculatedAgeMonths'], 'calculatedAgeMonths');
  const ageDisplay =
    ageYearsRaw !== undefined
      ? ageMonthsRaw !== undefined && Number(ageMonthsRaw) > 0
        ? `${ageYearsRaw} Years, ${ageMonthsRaw} Months`
        : `${ageYearsRaw} Years`
      : '—';
  const gender = formatGender(firstNonEmpty(record, ['demographics', 'gender'], 'gender', '12\nGender'));
  const ageGenderSummary =
    ageDisplay !== '—' && gender !== '—' ? `${ageDisplay} · ${gender}` : ageDisplay !== '—' ? ageDisplay : gender;

  // =========================================================================
  // SECTION 1: CONSENT
  // =========================================================================
  const consentBool = firstNonEmpty(
    record,
    ['caregiverConsent', 'consentProvided'],
    ['consent', 'agreeToParticipate'],
    'agreeToParticipate',
    'consentObtained',
    '4\nConsent Obtained'
  );
  const consentDecision =
    consentBool === true || String(consentBool || '').toLowerCase().startsWith('yes')
      ? 'Yes — Consent Granted'
      : consentBool === false || String(consentBool || '').toLowerCase().startsWith('no')
      ? 'No — Consent Refused'
      : '—';

  const caregiverPhoneRaw = firstNonEmpty(
    record,
    ['demographics', 'caregiverPhone'],
    ['demographics', 'contactNumber'],
    'caregiverPhone',
    'caregiver_phone',
    'contactNumber',
    '16\nCaregiver Contact'
  );
  const noPhoneAvailable = Boolean(firstNonEmpty(record, ['demographics', 'noPhoneAvailable'], 'noPhoneAvailable'));
  const caregiverContactFormatted = formatPhoneWithRbac(caregiverPhoneRaw, maskContactPhone, noPhoneAvailable);

  const consentCapturedAt = formatDateDisplay(
    firstNonEmpty(record, ['caregiverConsent', 'consentCapturedAt'], ['consent', 'consentCapturedAt'], 'consentCapturedAt'),
    true
  );
  const consentVersion = formatText(
    firstNonEmpty(record, ['caregiverConsent', 'consentVersion'], ['consent', 'consentVersion'], 'consentVersion')
  );
  const sigAtt = attMap.get('caregiverSignature');
  const sigPresenceLabel =
    sigAtt?.kind === 'image'
      ? 'Digitally Signed & Embedded Below'
      : sigAtt?.kind === 'pdf'
      ? `Uploaded PDF (${sigAtt.pdfPageCount || 1} page(s))`
      : sigAtt?.kind === 'error'
      ? `Signature Attached (Unavailable: ${sanitizePdfText(sigAtt.errorReason)})`
      : record.hasSignature
      ? 'Signature Recorded'
      : '—';

  const consentSection: PdfCanonicalSection = {
    key: 'consent',
    numberLabel: '01',
    title: 'Caregiver Consent & Signature',
    subtitle: 'Voluntary informed participation notice and verified digital authorization',
    applicable: true,
    consentBlock: {
      noticeTitleEn: TRANSLATIONS.en.consent_notice_title,
      noticeBodyEn: TRANSLATIONS.en.consent_audio_statement,
      noticeTitleHi: TRANSLATIONS.hi.consent_notice_title,
      noticeBodyHi: TRANSLATIONS.hi.consent_audio_statement,
      signatoryName: caregiverName,
      signatoryRelation: caregiverRelation,
      consentDecision,
    },
    fields: [
      { label: 'Informed Consent Status', value: consentDecision, highlight: 'crimson' },
      { label: 'Consent Version & Time', value: consentVersion !== '—' ? `${consentVersion} · ${consentCapturedAt}` : consentCapturedAt },
      { label: "Caregiver's Full Name", value: caregiverName },
      { label: 'Relationship to Child', value: caregiverRelation },
      {
        label: maskContactPhone ? 'Caregiver Contact Number (Masked)' : 'Caregiver Contact Number',
        value: caregiverContactFormatted,
      },
      { label: 'Digital Signature Status', value: sigPresenceLabel, highlight: sigAtt?.kind === 'image' ? 'crimson' : 'neutral' },
    ],
  };

  // =========================================================================
  // SECTION 2: DEMOGRAPHICS & RESIDENCE
  // =========================================================================
  const addressParts = [
    firstNonEmpty(record, ['demographics', 'doorAndColony'], 'doorAndColony'),
    firstNonEmpty(record, ['demographics', 'street'], 'street'),
    firstNonEmpty(record, ['demographics', 'villageCity'], 'villageCity'),
    firstNonEmpty(record, ['demographics', 'talukMandalBlock'], 'talukMandalBlock'),
    firstNonEmpty(record, ['demographics', 'landmark'], 'landmark'),
  ]
    .map((p) => formatText(p))
    .filter((p) => p !== '—');
  const fullAddressRaw = formatText(
    firstNonEmpty(record, ['demographics', 'fullAddress'], 'fullAddress', 'address', '17\nAddress')
  );
  const fullAddress = fullAddressRaw !== '—' ? fullAddressRaw : addressParts.length > 0 ? addressParts.join(', ') : '—';

  const demographicsSection: PdfCanonicalSection = {
    key: 'demographics',
    numberLabel: '02',
    title: 'Child Demographics & Residence',
    subtitle: 'Identity, orphan/guardian status, programme unit, and residential coordinates',
    applicable: true,
    fields: [
      { label: 'Beneficiary Unique / ART Ref ID', value: beneficiaryId, highlight: 'crimson' },
      { label: 'Record System UUID', value: recordUuid },
      { label: 'Child Full Name', value: childName, highlight: 'crimson' },
      { label: 'Date of Survey Visit', value: visitDate },
      { label: 'Date of Birth', value: dob },
      { label: 'Calculated Age & Gender', value: ageGenderSummary },
      { label: 'Orphan Status', value: formatText(firstNonEmpty(record, ['demographics', 'orphanStatus'], 'orphanStatus', '13\nOrphan Status')) },
      {
        label: 'Status of Guardian / Parent',
        value: formatText(firstNonEmpty(record, ['demographics', 'guardianStatus'], 'guardianStatus', '76\nStatus of Guardian/Parent')),
      },
      { label: 'Primary Caregiver Name', value: caregiverName },
      { label: 'Caregiver Relationship', value: caregiverRelation },
      {
        label: 'Child Aadhaar Number (Masked)',
        value: maskAadhaarAlways(
          firstNonEmpty(
            record,
            ['demographics', 'childAadhaarNumber'],
            ['demographics', 'maskedAadhaar'],
            ['bankingAndKyc', 'childAadhaarNumber'],
            'childAadhaarNumber',
            'maskedAadhaar',
            'masked_aadhaar',
            '24\nChild Aadhaar Number'
          )
        ),
      },
      {
        label: 'Alternate Contact Number',
        value: formatPhoneWithRbac(
          firstNonEmpty(record, ['demographics', 'alternateContactNumber'], 'alternateContactNumber'),
          maskContactPhone
        ),
      },
      { label: 'State Sub-Recipient (SR Name)', value: formatText(firstNonEmpty(record, ['demographics', 'srName'], 'srName', '74\nSR Name')) },
      { label: 'District Sub-Sub-Recipient (SSR)', value: formatText(firstNonEmpty(record, ['demographics', 'ssrName'], 'ssrName', '75\nSSR Name')) },
      { label: 'State / Union Territory', value: state },
      { label: 'District', value: district },
      {
        label: 'PIN Code',
        value: formatText(firstNonEmpty(record, ['demographics', 'pinCode'], 'pinCode', '20\nPin Code')),
      },
      {
        label: 'Residence Type',
        value: formatText(firstNonEmpty(record, ['demographics', 'residenceType'], 'residenceType')),
      },
      { label: 'Residential Address', value: fullAddress, fullWidth: true },
    ],
  };

  // =========================================================================
  // SECTION 3: BANKING & KYC
  // =========================================================================
  const bankingApplicable = isSectionApplicable('banking', categories);
  const passbookAtt = attMap.get('passbookPhoto');
  const aadhaarAtt = attMap.get('aadhaarCardPhoto');
  const childPhotoAtt = attMap.get('childPhoto');

  const bankingSection: PdfCanonicalSection = {
    key: 'banking',
    numberLabel: '03',
    title: 'Banking & KYC Details',
    subtitle: 'Direct Benefit Transfer (DBT) bank coordinates and KYC document availability',
    applicable: bankingApplicable,
    note: bankingApplicable ? undefined : 'Not applicable for the selected support category.',
    fields: bankingApplicable
      ? [
          {
            label: 'Bank Account Holder Name',
            value: formatText(
              firstNonEmpty(
                record,
                ['bankingAndKyc', 'bankAccountHolderName'],
                ['bankDetails', 'bankAccountHolderName'],
                'bankAccountHolderName',
                'accountHolderName',
                '21a\nAccount Holder Name'
              )
            ),
          },
          {
            label: 'Bank Account Number (Masked)',
            value: maskBankAlways(
              firstNonEmpty(
                record,
                ['bankingAndKyc', 'bankAccountNumber'],
                ['bankDetails', 'bankAccountNumber'],
                'bankAccountNumber',
                'bank_account_number',
                '21\nBank Account Number'
              )
            ),
          },
          {
            label: 'Bank Name',
            value: formatText(
              firstNonEmpty(record, ['bankingAndKyc', 'bankName'], ['bankDetails', 'bankName'], 'bankName')
            ),
          },
          {
            label: 'Branch Name',
            value: formatText(
              firstNonEmpty(record, ['bankingAndKyc', 'bankBranch'], ['bankDetails', 'bankBranch'], 'bankBranch')
            ),
          },
          {
            label: 'IFSC Code',
            value: formatText(
              firstNonEmpty(
                record,
                ['bankingAndKyc', 'bankIfscCode'],
                ['bankingAndKyc', 'ifscCode'],
                ['bankDetails', 'ifscCode'],
                'bankIfscCode',
                'bankIfsc',
                'ifscCode',
                '22\nIFSC Code'
              )
            ),
          },
          {
            label: maskContactPhone ? 'Bank-Linked Mobile (Masked)' : 'Bank-Linked Mobile Number',
            value: formatPhoneWithRbac(
              firstNonEmpty(
                record,
                ['bankingAndKyc', 'bankLinkedMobileNumber'],
                ['bankDetails', 'bankLinkedMobileNumber'],
                'bankLinkedMobileNumber',
                'bankMobile',
                '23\nBank Linked Mobile'
              ),
              maskContactPhone
            ),
          },
          {
            label: 'Passbook / Cheque Leaf Photo',
            value: formatUploadStatusLabel(
              passbookAtt,
              Boolean(firstNonEmpty(record, 'passbookNotAvailable')),
              formatText(firstNonEmpty(record, 'passbookNotAvailableReason'))
            ).text,
          },
          {
            label: 'Aadhaar Card Photo (KYC)',
            value: formatUploadStatusLabel(
              aadhaarAtt,
              Boolean(firstNonEmpty(record, 'aadhaarNotAvailable')),
              formatText(firstNonEmpty(record, 'aadhaarNotAvailableReason'))
            ).text,
          },
          {
            label: 'Child Passport Photo',
            value: formatUploadStatusLabel(
              childPhotoAtt,
              Boolean(firstNonEmpty(record, 'childPhotoNotAvailable')),
              formatText(firstNonEmpty(record, 'childPhotoNotAvailableReason'))
            ).text,
          },
        ]
      : [],
  };

  // =========================================================================
  // SECTION 4: HOUSEHOLD
  // =========================================================================
  const householdApplicable = isSectionApplicable('household', categories);
  const householdSection: PdfCanonicalSection = {
    key: 'household',
    numberLabel: '04',
    title: 'Household & Socio-Economic Profile',
    subtitle: 'Family composition, livelihood source, and household financial stability',
    applicable: householdApplicable,
    note: householdApplicable ? undefined : 'Not applicable for the selected support category.',
    fields: householdApplicable
      ? [
          {
            label: 'Total Family Members',
            value: formatText(
              firstNonEmpty(
                record,
                ['householdFinancial', 'totalFamilyMembers'],
                ['householdFinancial', 'familyMembersCount'],
                'totalFamilyMembers',
                'householdMembers',
                '28\nTotal Family Members'
              )
            ),
          },
          {
            label: 'Children Under 18 Years',
            value: formatText(
              firstNonEmpty(
                record,
                ['householdFinancial', 'numberOfChildrenUnder18'],
                'numberOfChildrenUnder18',
                'noOfChildren',
                '29\nChildren Under 18'
              )
            ),
          },
          {
            label: 'Monthly Household Income',
            value: formatCurrencyInr(
              firstNonEmpty(
                record,
                ['householdFinancial', 'monthlyIncomeRs'],
                ['householdFinancial', 'monthlyHouseholdIncome'],
                'monthlyIncomeRs',
                'monthlyHouseholdIncome',
                'monthlyIncome',
                '30\nMonthly Household Income'
              )
            ),
          },
          {
            label: 'Main Source of Income',
            value: formatText(
              firstNonEmpty(
                record,
                ['householdFinancial', 'mainSourceOfIncome'],
                ['householdFinancial', 'primaryCaregiverOccupation'],
                'mainSourceOfIncome',
                'primaryCaregiverOccupation',
                'incomeSource',
                '31\nMain Income Source'
              )
            ),
          },
          {
            label: 'Ration Card / BPL Details',
            value: (() => {
              const ration = formatText(firstNonEmpty(record, ['householdFinancial', 'rationCardType'], 'rationCardType'));
              const bpl = formatText(firstNonEmpty(record, ['householdFinancial', 'bplCardNumber'], 'bplCardNumber'));
              if (ration !== '—' && bpl !== '—') return `${ration} (${bpl})`;
              return ration !== '—' ? ration : bpl;
            })(),
          },
        ]
      : [],
  };

  // =========================================================================
  // SECTION 5: CLINICAL & HEALTH
  // =========================================================================
  const healthApplicable = isSectionApplicable('health', categories);
  const weightVal = formatText(firstNonEmpty(record, ['clinical', 'weightKg'], ['health', 'weightKg'], 'weightKg', '32\nWeight (kg)'));
  const heightVal = formatText(firstNonEmpty(record, ['clinical', 'heightCm'], ['health', 'heightCm'], 'heightCm', '33\nHeight (cm)'));
  const bmiRaw = formatText(firstNonEmpty(record, ['clinical', 'bmi'], ['health', 'bmi'], 'bmi', '34\nBMI'));
  const bmiCat = formatText(firstNonEmpty(record, ['clinical', 'bmiCategory'], ['health', 'bmiCategory'], 'bmiCategory', '35\nBMI Category'));
  const hbRaw = formatText(
    firstNonEmpty(
      record,
      ['clinical', 'haemoglobinGdl'],
      ['clinical', 'hemoglobinLevel'],
      ['health', 'haemoglobinGdl'],
      'haemoglobinGdl',
      '36\nHemoglobin (g/dL)'
    )
  );
  const hbCat = formatText(firstNonEmpty(record, ['clinical', 'hbCategory'], ['health', 'hbCategory'], 'hbCategory', '37\nHb Category'));
  const comorbiditiesRaw = formatText(
    firstNonEmpty(record, ['clinical', 'otherHealthConditions'], ['health', 'otherHealthConditions'], 'otherHealthConditions', 'comorbidities', '38\nComorbidities')
  );
  const comorbiditiesSpecify = formatText(
    firstNonEmpty(record, ['clinical', 'otherHealthConditionSpecify'], ['health', 'otherHealthConditionSpecify'], 'otherHealthConditionSpecify', '39\nComorbidities Other')
  );
  const combinedComorbidities =
    comorbiditiesRaw !== '—' && comorbiditiesSpecify !== '—'
      ? `${comorbiditiesRaw} — ${comorbiditiesSpecify}`
      : comorbiditiesRaw !== '—'
      ? comorbiditiesRaw
      : comorbiditiesSpecify;

  const healthFields: PdfFieldItem[] = [
    { label: 'Current Weight', value: weightVal !== '—' ? `${weightVal} kg` : '—' },
    { label: 'Current Height', value: heightVal !== '—' ? `${heightVal} cm` : '—' },
    { label: 'Body Mass Index (BMI)', value: bmiRaw !== '—' ? (bmiCat !== '—' ? `${bmiRaw} (${bmiCat})` : bmiRaw) : '—' },
    { label: 'Haemoglobin (g/dL)', value: hbRaw !== '—' ? (hbCat !== '—' ? `${hbRaw} g/dL (${hbCat})` : `${hbRaw} g/dL`) : '—' },
    { label: 'Active Co-Morbidities', value: combinedComorbidities, fullWidth: true },
    {
      label: 'Current ART Status',
      value: formatText(firstNonEmpty(record, ['clinical', 'artStatus'], ['health', 'artStatus'], 'artStatus', '40\nART Status')),
    },
    {
      label: 'Currently on ART Medication',
      value: formatText(firstNonEmpty(record, ['clinical', 'currentlyOnArt'], ['health', 'currentlyOnArt'], 'currentlyOnArt')),
    },
    {
      label: 'ART Initiation / Registration Date',
      value: formatDateDisplay(
        firstNonEmpty(
          record,
          ['clinical', 'artInitiationDate'],
          ['health', 'artInitiationDate'],
          'artInitiationDate',
          ['clinical', 'artRegistrationDate'],
          ['health', 'artRegistrationDate'],
          'artRegistrationDate',
          '41\nART Registration Date'
        )
      ),
    },
    {
      label: 'NACO ART ID Number',
      value: formatText(firstNonEmpty(record, ['clinical', 'artIdNumber'], ['health', 'artIdNumber'], 'artIdNumber', '42\nART ID Number')),
    },
    {
      label: 'Type of ART Medicines / Regimen',
      value: formatText(
        firstNonEmpty(record, ['clinical', 'artMedicineType'], ['health', 'artMedicineType'], 'artMedicineType', '77\nType of ART Medicines')
      ),
    },
    {
      label: 'Latest CD4 Count',
      value: formatCd4Count(firstNonEmpty(record, ['clinical', 'cd4Count'], ['health', 'cd4Count'], 'cd4Count', '78\nCD4 Count (Latest)')),
    },
    {
      label: 'Viral Load Testing Status',
      value: formatText(firstNonEmpty(record, ['clinical', 'vlStatus'], ['health', 'vlStatus'], 'vlStatus', '43\nVL Status')),
    },
    {
      label: 'Viral Load Test Date',
      value: formatDateDisplay(firstNonEmpty(record, ['clinical', 'vlDate'], ['health', 'vlDate'], 'vlDate', '44\nVL Date')),
    },
    {
      label: 'Viral Load (Latest)',
      value: (() => {
        const vl = formatViralLoad(
          firstNonEmpty(record, ['clinical', 'viralLoad'], ['clinical', 'viralLoadCopies'], ['health', 'viralLoad'], 'viralLoad', '45\nViral Load')
        );
        const vlCat = formatText(firstNonEmpty(record, ['clinical', 'vlCategory'], ['health', 'vlCategory'], 'vlCategory', '46\nVL Category'));
        if (vl !== '—' && vlCat !== '—') return `${vl} (${vlCat})`;
        return vl;
      })(),
    },
    {
      label: 'Child Living With Disability',
      value: formatText(firstNonEmpty(record, ['clinical', 'hasDisability'], ['health', 'hasDisability'], 'hasDisability', '79\nIs Child With Disability')),
    },
    {
      label: 'Type of Disability',
      value: formatText(firstNonEmpty(record, ['clinical', 'disabilityType'], ['health', 'disabilityType'], 'disabilityType', '80\nTypes of Disability')),
    },
    {
      label: 'Disability Certificate Status',
      value: formatText(
        firstNonEmpty(
          record,
          ['clinical', 'disabilityCertificateStatus'],
          ['health', 'disabilityCertificateStatus'],
          'disabilityCertificateStatus',
          '81\nDisability Certificate'
        )
      ),
    },
  ];

  const healthSection: PdfCanonicalSection = {
    key: 'health',
    numberLabel: '05',
    title: 'Clinical Health, ART & Viral Load',
    subtitle: 'Anthropometry, HIV treatment monitoring, and disability screening',
    applicable: healthApplicable,
    note: healthApplicable ? undefined : 'Not applicable for the selected support category.',
    fields: healthApplicable ? healthFields : [],
  };

  // =========================================================================
  // SECTION 6: NUTRITION
  // =========================================================================
  const nutritionApplicable = isSectionApplicable('nutrition', categories);
  const muacVal = formatText(firstNonEmpty(record, ['clinical', 'muacMm'], ['health', 'muacMm'], 'muacMm'));
  const oedemaRaw = firstNonEmpty(record, ['clinical', 'bilateralPittingOedema'], ['health', 'bilateralPittingOedema'], 'bilateralPittingOedema');

  const nutritionSection: PdfCanonicalSection = {
    key: 'nutrition',
    numberLabel: '06',
    title: 'Appetite & Nutrition Habits',
    subtitle: 'Dietary patterns and observed signs of malnutrition',
    applicable: nutritionApplicable,
    note: nutritionApplicable ? undefined : 'Not applicable for the selected support category.',
    fields: nutritionApplicable
      ? [
          {
            label: "Child's Appetite",
            value: formatText(firstNonEmpty(record, ['nutrition', 'appetite'], 'appetite', '47\nAppetite')),
          },
          {
            label: 'Meals Per Day',
            value: formatText(firstNonEmpty(record, ['nutrition', 'mealsPerDay'], 'mealsPerDay', '48\nMeals per Day')),
          },
          {
            label: 'Symptoms of Malnutrition',
            value: formatText(
              firstNonEmpty(
                record,
                ['nutrition', 'malnutritionSymptoms'],
                'malnutritionSymptoms',
                '83\nSymptoms of Malnutrition'
              )
            ),
            fullWidth: true,
          },
          ...(muacVal !== '—' ? [{ label: 'Mid-Upper Arm Circumference (MUAC)', value: `${muacVal} mm` }] : []),
          ...(oedemaRaw !== undefined ? [{ label: 'Bilateral Pitting Oedema', value: oedemaRaw ? 'Yes' : 'No' }] : []),
        ]
      : [],
  };

  // =========================================================================
  // SECTION 7: EDUCATION STATUS
  // =========================================================================
  const educationApplicable = isSectionApplicable('education', categories);
  const eduStatusVal = formatText(
    firstNonEmpty(record, ['education', 'educationStatus'], ['educationStatus', 'educationStatus'], 'educationStatus', '49\nEducation Status')
  );
  const eduStatusSpec = formatText(
    firstNonEmpty(record, ['education', 'educationStatusSpecify'], ['educationStatus', 'educationStatusSpecify'], 'educationStatusSpecify')
  );
  const classVal = formatText(
    firstNonEmpty(record, ['education', 'currentClass'], ['educationStatus', 'currentClass'], 'currentClass', '54\nCurrent Class')
  );
  const classSpec = formatText(
    firstNonEmpty(record, ['education', 'currentClassSpecify'], ['educationStatus', 'currentClassSpecify'], 'currentClassSpecify')
  );
  const schemeReceiving = formatText(
    firstNonEmpty(
      record,
      ['education', 'receivingEducationSchemeBenefit'],
      ['educationStatus', 'receivingEducationSchemeBenefit'],
      'receivingEducationSchemeBenefit',
      '82\nEducation Scheme Benefit'
    )
  );
  const schemeName = formatText(
    firstNonEmpty(record, ['education', 'educationSchemeName'], ['educationStatus', 'educationSchemeName'], 'educationSchemeName')
  );
  const schemeSpec = formatText(
    firstNonEmpty(record, ['education', 'educationSchemeNameSpecify'], ['educationStatus', 'educationSchemeNameSpecify'], 'educationSchemeNameSpecify')
  );

  const educationSection: PdfCanonicalSection = {
    key: 'education',
    numberLabel: '07',
    title: 'Education Status & Schooling',
    subtitle: 'School enrolment, institution category, attendance, and government scheme benefits',
    applicable: educationApplicable,
    note: educationApplicable ? undefined : 'Not applicable for the selected support category.',
    fields: educationApplicable
      ? [
          {
            label: 'Education Status',
            value: eduStatusSpec !== '—' && eduStatusVal !== '—' ? `${eduStatusVal} (${eduStatusSpec})` : eduStatusVal,
          },
          {
            label: 'School Name',
            value: formatText(firstNonEmpty(record, ['education', 'schoolName'], ['educationStatus', 'schoolName'], 'schoolName', '51\nSchool Name')),
          },
          {
            label: 'School Type',
            value: formatText(firstNonEmpty(record, ['education', 'schoolType'], ['educationStatus', 'schoolType'], 'schoolType', '53\nSchool Type')),
          },
          {
            label: 'School Session Start Date',
            value: formatDateDisplay(
              firstNonEmpty(record, ['education', 'schoolSessionStartDate'], ['educationStatus', 'schoolSessionStartDate'], 'schoolSessionStartDate')
            ),
          },
          {
            label: 'Current Class / Grade',
            value: classSpec !== '—' && classVal !== '—' ? `${classVal} (${classSpec})` : classVal,
          },
          {
            label: 'Attendance Status',
            value: formatText(firstNonEmpty(record, ['education', 'attendance'], ['educationStatus', 'attendance'], 'attendance', 'attendanceStatus', '55\nAttendance')),
          },
          {
            label: 'Receiving Education Scheme Benefit',
            value:
              schemeName !== '—' && schemeReceiving !== '—'
                ? `${schemeReceiving} — ${schemeSpec !== '—' ? `${schemeName} (${schemeSpec})` : schemeName}`
                : schemeReceiving,
            fullWidth: true,
          },
        ]
      : [],
  };

  // =========================================================================
  // SECTION 8: EXPENSES & SUPPORT REQUIRED
  // =========================================================================
  const expensesApplicable = isSectionApplicable('expenses', categories);
  const feeReceiptAtt = attMap.get('feeReceiptPhoto');
  const marksheetAtt = attMap.get('marksheetPhoto');

  const eSchoolFees = numericOrZero(firstNonEmpty(record, ['educationExpenses', 'schoolFees'], ['grantCalculation', 'schoolFees'], 'schoolFees', '56\nSchool Fees'));
  const eTuition = numericOrZero(firstNonEmpty(record, ['educationExpenses', 'tuitionFees'], ['grantCalculation', 'tuitionFees'], 'tuitionFees', '57\nTuition Fees'));
  const eBooks = numericOrZero(firstNonEmpty(record, ['educationExpenses', 'books'], ['grantCalculation', 'books'], 'books', '58\nBooks Cost'));
  const eStationery = numericOrZero(firstNonEmpty(record, ['educationExpenses', 'stationery'], ['grantCalculation', 'stationery'], 'stationery', '59\nStationery Cost'));
  const eUniform = numericOrZero(firstNonEmpty(record, ['educationExpenses', 'uniform'], ['grantCalculation', 'uniform'], 'uniform', '60\nUniform Cost'));
  const eTransport = numericOrZero(firstNonEmpty(record, ['educationExpenses', 'transport'], ['grantCalculation', 'transport'], 'transport', '61\nTransport Cost'));
  const eOther = numericOrZero(firstNonEmpty(record, ['educationExpenses', 'otherExpenses'], ['grantCalculation', 'otherExpenses'], 'otherExpenses', '62\nOther Expenses'));
  const explicitAnnualTotal = firstNonEmpty(
    record,
    ['educationExpenses', 'totalAnnualCost'],
    ['grantCalculation', 'totalAnnualCost'],
    'totalAnnualEducationCost',
    'totalAnnualCost',
    '63\nTotal Annual Education Cost'
  );
  const computedAnnualTotal =
    explicitAnnualTotal !== undefined
      ? numericOrZero(explicitAnnualTotal)
      : eSchoolFees + eTuition + eBooks + eStationery + eUniform + eTransport + eOther;

  const rSchoolFees = numericOrZero(firstNonEmpty(record, ['educationSupportRequired', 'requiredSchoolFees'], 'requiredSchoolFees'));
  const rTuition = numericOrZero(firstNonEmpty(record, ['educationSupportRequired', 'requiredTuitionFees'], 'requiredTuitionFees'));
  const rBooks = numericOrZero(firstNonEmpty(record, ['educationSupportRequired', 'requiredBooks'], 'requiredBooks'));
  const rStationery = numericOrZero(firstNonEmpty(record, ['educationSupportRequired', 'requiredStationery'], 'requiredStationery'));
  const rUniform = numericOrZero(firstNonEmpty(record, ['educationSupportRequired', 'requiredUniform'], 'requiredUniform'));
  const rTransport = numericOrZero(firstNonEmpty(record, ['educationSupportRequired', 'requiredTransport'], 'requiredTransport'));
  const rOther = numericOrZero(firstNonEmpty(record, ['educationSupportRequired', 'requiredOtherSupport'], 'requiredOtherSupport'));
  const explicitRequiredTotal = firstNonEmpty(
    record,
    ['educationSupportRequired', 'totalRequiredSupport'],
    ['grantCalculation', 'totalGrantAmount'],
    'totalRequiredSupport',
    'recommendedGrantAmount',
    'grantAmount'
  );
  const computedRequiredTotal =
    explicitRequiredTotal !== undefined
      ? numericOrZero(explicitRequiredTotal)
      : rSchoolFees + rTuition + rBooks + rStationery + rUniform + rTransport + rOther;

  const totalAnnualCost = formatCurrencyInr(computedAnnualTotal, true);
  const totalRequiredSupport = formatCurrencyInr(computedRequiredTotal, true);

  const expensesSection: PdfCanonicalSection = {
    key: 'expenses',
    numberLabel: '08',
    title: 'Education Expenses & Support Required',
    subtitle: 'Annual itemized educational costs alongside requested programme support',
    applicable: expensesApplicable,
    note: expensesApplicable ? undefined : 'Not applicable for the selected support category.',
    fields: expensesApplicable
      ? [
          {
            label: 'School Fee Receipt Status',
            value: formatUploadStatusLabel(
              feeReceiptAtt,
              Boolean(firstNonEmpty(record, 'feeReceiptNotAvailable')),
              formatText(firstNonEmpty(record, 'feeReceiptNotAvailableReason'))
            ).text,
          },
          {
            label: 'Academic Marksheet Status',
            value: formatUploadStatusLabel(
              marksheetAtt,
              Boolean(firstNonEmpty(record, 'marksheetNotAvailable')),
              formatText(firstNonEmpty(record, 'marksheetNotAvailableReason'))
            ).text,
          },
          {
            label: 'Field Remarks & Context',
            value: formatText(
              firstNonEmpty(record, ['educationExpenses', 'remarks'], ['grantCalculation', 'remarks'], 'remarks', '66\nRemarks (If Any)')
            ),
            fullWidth: true,
          },
        ]
      : [],
    expenseMatrix: expensesApplicable
      ? {
          rows: [
            { category: 'School Fees', currentExpense: formatCurrencyInr(eSchoolFees, true), supportRequired: formatCurrencyInr(rSchoolFees, true) },
            { category: 'Tuition Fees', currentExpense: formatCurrencyInr(eTuition, true), supportRequired: formatCurrencyInr(rTuition, true) },
            { category: 'Books', currentExpense: formatCurrencyInr(eBooks, true), supportRequired: formatCurrencyInr(rBooks, true) },
            { category: 'Stationery', currentExpense: formatCurrencyInr(eStationery, true), supportRequired: formatCurrencyInr(rStationery, true) },
            { category: 'Uniform', currentExpense: formatCurrencyInr(eUniform, true), supportRequired: formatCurrencyInr(rUniform, true) },
            { category: 'Transport', currentExpense: formatCurrencyInr(eTransport, true), supportRequired: formatCurrencyInr(rTransport, true) },
            { category: 'Other Expenses', currentExpense: formatCurrencyInr(eOther, true), supportRequired: formatCurrencyInr(rOther, true) },
          ],
          totalCurrentExpense: totalAnnualCost,
          totalSupportRequired: totalRequiredSupport,
        }
      : undefined,
  };

  // =========================================================================
  // SECTION 9: FINAL REVIEW & ATTESTATION
  // =========================================================================
  const reviewConfirmedRaw = firstNonEmpty(
    record,
    ['finalReview', 'allInfoCorrect'],
    ['finalReview', 'reviewConfirmed'],
    'allInfoCorrect',
    'reviewConfirmed',
    '69\nReview Confirmed'
  );
  const reviewConfirmedText =
    reviewConfirmedRaw === true || String(reviewConfirmedRaw || '').toLowerCase().startsWith('yes')
      ? 'Yes — All Information Verified'
      : reviewConfirmedRaw === false || String(reviewConfirmedRaw || '').toLowerCase().startsWith('no')
      ? 'No — Needs Correction'
      : formatText(reviewConfirmedRaw);

  const approvedBy = formatText(firstNonEmpty(record, 'approvedBy', 'reviewedBy'));
  const approvedAt = formatDateDisplay(firstNonEmpty(record, 'approvedAt', 'reviewedAt'), true);
  const lastUpdated = formatDateDisplay(firstNonEmpty(record, 'updated_at', 'lastUpdated'), true);

  const reviewSection: PdfCanonicalSection = {
    key: 'review',
    numberLabel: '09',
    title: 'Final Review & Field Attestation',
    subtitle: 'Programme approval state, submitting worker accountability, and audit timestamps',
    applicable: true,
    fields: [
      { label: 'Alliance Programme Approval Status', value: approvalBadgeLabel, highlight: approvalStatus === 'APPROVED' ? 'crimson' : 'amber' },
      { label: 'Review Confirmation', value: reviewConfirmedText },
      { label: 'Submitting Field Worker', value: fieldWorkerName, highlight: 'crimson' },
      { label: 'Organization Name', value: organizationName },
      { label: 'Organization Email ID', value: organizationEmail },
      { label: 'Submission Timestamp', value: submittedAt },
      { label: 'Last Record Update', value: lastUpdated },
      ...(approvedBy !== '—' ? [{ label: 'Approved / Reviewed By', value: `${approvedBy} (${approvedAt})` }] : []),
    ],
  };

  // =========================================================================
  // UPLOADED DOCUMENTS INDEX TABLE
  // =========================================================================
  const notAvailableFlags: Record<string, { flag: boolean; reason?: string; skipped?: boolean }> = {
    caregiverSignature: { flag: false },
    passbookPhoto: {
      flag: Boolean(firstNonEmpty(record, 'passbookNotAvailable')),
      reason: formatText(firstNonEmpty(record, 'passbookNotAvailableReason')),
      skipped: !bankingApplicable,
    },
    aadhaarCardPhoto: {
      flag: Boolean(firstNonEmpty(record, 'aadhaarNotAvailable')),
      reason: formatText(firstNonEmpty(record, 'aadhaarNotAvailableReason')),
      skipped: !bankingApplicable,
    },
    childPhoto: {
      flag: Boolean(firstNonEmpty(record, 'childPhotoNotAvailable')),
      reason: formatText(firstNonEmpty(record, 'childPhotoNotAvailableReason')),
      skipped: !bankingApplicable,
    },
    feeReceiptPhoto: {
      flag: Boolean(firstNonEmpty(record, 'feeReceiptNotAvailable')),
      reason: formatText(firstNonEmpty(record, 'feeReceiptNotAvailableReason')),
      skipped: !expensesApplicable,
    },
    marksheetPhoto: {
      flag: Boolean(firstNonEmpty(record, 'marksheetNotAvailable')),
      reason: formatText(firstNonEmpty(record, 'marksheetNotAvailableReason')),
      skipped: !expensesApplicable,
    },
  };

  const slotDefaults: Array<{ slot: string; label: string }> = [
    { slot: 'caregiverSignature', label: 'Caregiver Signature / Thumb Impression' },
    { slot: 'passbookPhoto', label: 'Bank Passbook Front Page' },
    { slot: 'aadhaarCardPhoto', label: 'Aadhaar Card (KYC)' },
    { slot: 'childPhoto', label: 'Passport Size Photo of Child' },
    { slot: 'feeReceiptPhoto', label: 'School Fee Receipt' },
    { slot: 'marksheetPhoto', label: 'Academic Marksheet / Certificate' },
  ];

  const documentIndex: PdfDocumentIndexRow[] = slotDefaults.map(({ slot, label }) => {
    const att = attMap.get(slot);
    const metaFlag = notAvailableFlags[slot] || { flag: false };
    const status = formatUploadStatusLabel(att, metaFlag.flag, metaFlag.reason, metaFlag.skipped);
    const uploadDate = att?.uploadedAt ? formatDateDisplay(att.uploadedAt, true) : '—';
    const pageRef = att?.pageLabel ? att.pageLabel : '—';

    return {
      slot,
      documentType: att?.label || label,
      status: status.text,
      statusTone: status.tone,
      uploadDate,
      pageRef,
    };
  });

  return {
    beneficiaryId,
    recordUuid,
    childName,
    state,
    district,
    approvalStatus,
    approvalBadgeLabel,
    visitDate,
    submittedAt,
    exportTimestamp: formatDateDisplay(exportTimestampIso, true),
    fieldWorkerName,
    organizationName,
    caregiverName,
    caregiverRelation,
    ageGenderSummary,
    totalAnnualCost,
    totalRequiredSupport,
    selectedCategoryLabels: formatCategoryLabels(categories),
    sections: [
      consentSection,
      demographicsSection,
      bankingSection,
      householdSection,
      healthSection,
      nutritionSection,
      educationSection,
      expensesSection,
      reviewSection,
    ],
    documentIndex,
  };
}
