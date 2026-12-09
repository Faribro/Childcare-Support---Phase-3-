import { classifyVLCategory } from '../clinical/nutritionCalculations';
/**
 * Canonical Server-Side Submission Adapter
 * 
 * Provides a single, authoritative gateway for all submission lifecycle actions:
 * CREATE, UPDATE, GET, LIST, and DELETE.
 * 
 * Strict Data Safety Invariants:
 * 1. Fail-closed: Missing APPS_SCRIPT_URL or WEBHOOK_SECRET in production/staging
 *    triggers an immediate 503 CONFIGURATION_ERROR. Ephemeral in-memory fallback
 *    is strictly prohibited outside local test/dev environments.
 * 2. Secrets in payload/headers only: Credentials are NEVER passed via URL query parameters.
 * 3. Idempotency: All creations and updates require an idempotency key.
 * 4. Optimistic Concurrency Control (OCC): Updates require expectedVersion and fail with 409 on conflict.
 */

import { MockSheetStore } from './mockSheetStore';
import { canonicalizeStateName } from '@/lib/constants/stateNormalization';
import { toDateInputString } from '../utils/dateInput';
import type { CompleteSubmissionPayload, PatchSubmissionPayload } from '@/lib/validations/submissionSchema';
import { deriveFieldDisbursementStatus } from '@/lib/finance/financeTypes';

export interface CanonicalCreateInput {
  payload: CompleteSubmissionPayload;
  idempotencyKey: string;
  requestId: string;
}

export interface CanonicalUpdateInput {
  submissionId: string;
  patch: PatchSubmissionPayload;
  expectedVersion?: number;
  newRevision?: number;
  previousFileId?: string;
  newFileId?: string;
  oldAssetStatus?: string;
  idempotencyKey?: string;
  actorId?: string;
  actorRole?: string;
  requestId: string;
}

export interface CanonicalReplaceAssetInput {
  submissionId: string;
  docType: string;
  fileData: string;
  expectedRevision?: number;
  expectedVersion?: number;
  expectedCurrentCellStateHash?: string;
  requestId: string;
  simulatePointerMismatch?: boolean;
  actorId?: string;
  actorRole?: string;
}

export interface CanonicalDeleteAssetInput {
  submissionId: string;
  docType: string;
  expectedRevision?: number;
  expectedVersion?: number;
  actorId?: string;
  actorRole?: string;
  reason?: string;
  requestId: string;
}

export interface CanonicalGetSubmissionOptions {
  includeDeleted?: boolean;
  includeRawStorageRefs?: boolean;
}

export interface CanonicalListParams {
  cursor?: string;
  limit?: number;
  status?: string;
  updatedAfter?: string;
  state?: string;
  district?: string;
  role?: UserRole;
}

export interface CanonicalSubmissionResult {
  status: 'success' | 'conflict' | 'error';
  acknowledged?: boolean;
  statusCode: number;
  code?: string;
  message?: string;
  submissionStatus?: string;
  assetStatus?: 'NOT_REQUIRED' | 'PENDING' | 'UPLOADED' | 'FAILED_RETRYABLE';
  assetOperationSummary?: Record<string, string>;
  remoteSubmissionId?: string;
  uniqueId?: string;
  docType?: string;
  cellFormula?: string;
  gcsUri?: string;
  resolvedRow?: number;
  rowNumber?: number;
  columnNumber?: number;
  version?: number;
  revisionNumber?: number;
  rowVersion?: number;
  rowHash?: string;
  updatedAt?: string;
  isDuplicate?: boolean;
  requestId?: string;
  data?: any;
  currentVersion?: number;
  expectedVersion?: number;
  newRevision?: number;
  previousFileId?: string;
  newFileId?: string;
  oldAssetStatus?: string;
  pagination?: {
    nextCursor?: string | null;
    hasMore: boolean;
    totalCount: number;
  };
  syncStatus?: 'SYNCED' | 'PENDING_SHEET_SYNC' | 'FAILED_SHEET_SYNC';
  sheetSyncCompleted?: boolean;
}

export type UserRole = 'supervisor' | 'caseworker' | 'auditor';

export interface SupervisorListDTO {
  uniqueId: string;
  remoteSubmissionId: string;
  revisionNumber: number;
  version: number;
  submissionTime: string;
  submittedBy: string;
  consentObtained: string;
  hasSignature: boolean;
  visitDate: string;
  interviewerName: string;
  childName: string;
  dob: string;
  age: number;
  gender: string;
  orphanStatus: string;
  caregiverName: string;
  caregiverRelation: string;
  caregiverContact: string;
  address: string;
  state: string;
  district: string;
  accountHolderName: string;
  bankAccountNumberMasked: string;
  bankIfsc: string;
  bankMobile: string;
  maskedAadhaar: string;
  hasPassbook: boolean;
  hasAadhaar: boolean;
  hasChildPhoto: boolean;
  householdMembers: number;
  noOfChildren: number;
  monthlyIncome: number;
  incomeSource: string;
  weightKg: number;
  heightCm: number;
  bmi: number;
  bmiCategory: string;
  hb: number;
  hbCategory: string;
  comorbidities: string;
  artStatus: string;
  artRegistrationDate: string;
  artIdNumber: string;
  vlStatus: string;
  vlDate: string;
  vlCategory: string;
  educationStatus: string;
  schoolName: string;
  currentClass: string;
  currentClassSpecify?: string;
  attendanceStatus: string;
  totalAnnualEducationCost: number;
  hasFeeReceipt: boolean;
  hasMarksheet: boolean;
  remarks: string;
  approvedAllianceIndia: string;
  reviewConfirmed: string;
  lastUpdated: string;
  [key: string]: any;
}

export interface AuthorisedRecordDTO {
  uniqueId: string;
  remoteSubmissionId: string;
  version: number;
  revisionNumber: number;
  childName: string;
  dob: string;
  calculatedAge: number;
  gender: string;
  orphanStatus: string;
  caregiverName: string;
  caregiverRelationship: string;
  caregiverPhone: string;
  address: string;
  state: string;
  district: string;
  maskedAadhaar: string;
  accountHolderName: string;
  bankAccountNumber: string;
  ifscCode: string;
  monthlyHouseholdIncome: number;
  primaryCaregiverOccupation: string;
  weightKg: number;
  heightCm: number;
  bmi: number;
  nutritionStatus: string;
  clinicalNotes: string;
  artStatus: string;
  artIdNumber: string;
  vlStatus: string;
  schoolEnrolled: boolean;
  schoolType: string;
  schoolGrade: string;
  attendancePercentage: number;
  schoolFees: number;
  tuitionFees: number;
  books: number;
  stationery: number;
  uniform: number;
  transport: number;
  otherExpenses: number;
  recommendedGrantAmount: number;
  remarks: string;
  approvedAllianceIndia: string;
  reviewConfirmed: string;
  created_at: string;
  updated_at: string;
  interviewerName: string;
  hasPassbook: boolean;
  hasAadhaar: boolean;
  hasChildPhoto: boolean;
  hasFeeReceipt: boolean;
  hasMarksheet: boolean;
  hasSignature: boolean;
  [key: string]: any;
}

function maskAadhaar(raw?: string): string {
  if (!raw) return '';
  const digits = String(raw).replace(/\D/g, '');
  if (digits.length >= 4) {
    return `XXXX-XXXX-${digits.slice(-4)}`;
  }
  if (String(raw).includes('XXXX')) return String(raw);
  return 'XXXX-XXXX-XXXX';
}

function maskBankAccount(raw?: string): string {
  if (!raw) return '';
  const str = String(raw).trim();
  if (str.length >= 4) {
    return `XXXX-XXXX-${str.slice(-4)}`;
  }
  return 'XXXX-XXXX';
}

function maskPhone(raw?: string): string {
  if (!raw) return '';
  const digits = String(raw).replace(/\D/g, '');
  if (digits.length >= 4) {
    return `******${digits.slice(-4)}`;
  }
  return '******';
}

const DOC_ALIAS_TO_CANONICAL: Record<string, string> = {
  passbookphoto: 'passbookPhoto',
  passbook: 'passbookPhoto',
  passbookphotourl: 'passbookPhoto',
  aadhaarcardphoto: 'aadhaarCardPhoto',
  aadhaar: 'aadhaarCardPhoto',
  aadhaarcardphotourl: 'aadhaarCardPhoto',
  childphoto: 'childPhoto',
  photo: 'childPhoto',
  childphotourl: 'childPhoto',
  feereceiptphoto: 'feeReceiptPhoto',
  feereceipt: 'feeReceiptPhoto',
  fee_receipt: 'feeReceiptPhoto',
  feereceiptphotourl: 'feeReceiptPhoto',
  marksheetphoto: 'marksheetPhoto',
  marksheet: 'marksheetPhoto',
  marksheetphotourl: 'marksheetPhoto',
  previousyearmarksheet: 'marksheetPhoto',
  previousyearmarksheetphoto: 'marksheetPhoto',
  previousyearmarksheetphotourl: 'marksheetPhoto',
  previous_year_marksheet: 'marksheetPhoto',
  previous_year_marksheet_photo: 'marksheetPhoto',
  caregiversignature: 'caregiverSignature',
  signature: 'caregiverSignature',
  signaturedataurl: 'caregiverSignature',
  signatureurl: 'caregiverSignature',
};

function isPrivateOrRestrictedAssetRef(val: unknown): boolean {
  if (typeof val !== 'string') return false;
  const trimmed = val.trim();
  if (!trimmed) return false;
  const lower = trimmed.toLowerCase();
  return (
    lower.startsWith('gcs://') ||
    lower.startsWith('gs://') ||
    lower.startsWith('asset://') ||
    lower.startsWith('storage://') ||
    lower.startsWith('s3://') ||
    lower.startsWith('urn:asset:') ||
    lower.startsWith('=') ||
    lower.includes('storage.googleapis.com/')
  );
}

function isUsableNonPlaceholderRef(val: unknown): boolean {
  if (typeof val !== 'string') return false;
  const trimmed = val.trim();
  if (!trimmed) return false;
  const lower = trimmed.toLowerCase();
  if (
    trimmed === 'Restricted Document' ||
    lower.startsWith('restricted doc') ||
    lower === 'data_url_stored_pending_auth' ||
    lower === 'none' ||
    lower === 'null' ||
    lower === 'undefined' ||
    lower === 'n/a' ||
    lower === '—' ||
    lower === '-' ||
    lower === 'missing' ||
    lower === 'pending'
  ) {
    return false;
  }
  return true;
}

function scrubNestedStorageSecrets(obj: any): void {
  if (!obj || typeof obj !== 'object') return;
  delete obj.bucketName;
  delete obj.storageKey;
  delete obj.storagePath;
  delete obj.gcsUri;
  delete obj.driveCellFormula;
  delete obj.cellFormula;
}

function sanitizeAttachmentArray(rawAttachments: any, encodedId: string): any[] | undefined {
  if (!Array.isArray(rawAttachments)) return undefined;
  return rawAttachments.map((att: any) => {
    if (!att || typeof att !== 'object') return att;
    const rawType = String(att.canonicalDocType || att.docType || att.type || '').trim();
    const canonicalType = DOC_ALIAS_TO_CANONICAL[rawType.toLowerCase()] || rawType || 'document';
    const proxyUrl = encodedId
      ? `/api/submissions/${encodedId}/asset?docType=${encodeURIComponent(canonicalType)}`
      : undefined;
    const safeAtt: Record<string, any> = {
      docType: att.docType || canonicalType,
      canonicalDocType: canonicalType,
      ...(att.contentType ? { contentType: att.contentType } : {}),
      ...(att.mimeType ? { mimeType: att.mimeType } : {}),
      ...(att.byteSize !== undefined ? { byteSize: att.byteSize } : {}),
      ...(att.uploadedAt ? { uploadedAt: att.uploadedAt } : {}),
      ...(att.updatedAt ? { updatedAt: att.updatedAt } : {}),
      ...(att.status ? { status: att.status } : {}),
      ...(proxyUrl ? { url: proxyUrl } : {}),
    };
    return safeAtt;
  });
}

function sanitizeAssetHistoryArray(rawHistory: any): any[] | undefined {
  if (!Array.isArray(rawHistory)) return undefined;
  return rawHistory.map((item: any) => {
    if (!item || typeof item !== 'object') return item;
    const copy = { ...item };
    delete copy.bucketName;
    delete copy.storageKey;
    delete copy.storagePath;
    delete copy.gcsUri;
    delete copy.previousGcsUri;
    delete copy.newGcsUri;
    delete copy.previousStorageKey;
    delete copy.newStorageKey;
    delete copy.driveCellFormula;
    delete copy.cellFormula;
    return copy;
  });
}

export function filterAuthorisedRecord(
  record: any,
  role: UserRole = 'caseworker',
  options?: { includeRawStorageRefs?: boolean }
): AuthorisedRecordDTO {
  const safe = { ...record };
  // Never leak internal Sheet rowNumber
  delete safe.rowNumber;
  delete safe.sheetRow;

  // Mask sensitive PII per DPDP Act
  const maskedAadhaarVal = maskAadhaar(
    safe.masked_aadhaar ||
      safe.childAadhaarNumber ||
      safe['24\nChild Aadhaar Number'] ||
      safe.demographics?.childAadhaarNumber ||
      safe.bankingAndKyc?.childAadhaarNumber
  );
  const maskedBankVal = maskBankAccount(
    safe.bank_account_number ||
      safe.bankAccountNumber ||
      safe['21\nBank Account Number'] ||
      safe.bankingAndKyc?.bankAccountNumber
  );
  const maskedPhoneVal = maskPhone(
    safe.caregiver_phone ||
      safe.caregiverPhone ||
      safe['16\nCaregiver Contact'] ||
      safe.demographics?.contactNumber ||
      safe.demographics?.caregiverPhone
  );

  safe.masked_aadhaar = maskedAadhaarVal;
  safe.childAadhaarNumber = maskedAadhaarVal;
  safe['24\nChild Aadhaar Number'] = maskedAadhaarVal;

  safe.bank_account_number = maskedBankVal;
  safe.bankAccountNumber = maskedBankVal;
  safe['21\nBank Account Number'] = maskedBankVal;

  if (safe.bankingAndKyc && typeof safe.bankingAndKyc === 'object') {
    safe.bankingAndKyc = {
      ...safe.bankingAndKyc,
      bankAccountNumber: maskedBankVal || safe.bankingAndKyc.bankAccountNumber || '',
    };
    if (maskedAadhaarVal && safe.bankingAndKyc.childAadhaarNumber !== undefined) {
      safe.bankingAndKyc.childAadhaarNumber = maskedAadhaarVal;
    }
  }

  if (role === 'supervisor' || role === 'auditor') {
    safe.caregiver_phone = maskedPhoneVal;
    safe.caregiverPhone = maskedPhoneVal;
    safe['16\nCaregiver Contact'] = maskedPhoneVal;
    if (safe.demographics && typeof safe.demographics === 'object') {
      safe.demographics = {
        ...safe.demographics,
        ...(safe.demographics.contactNumber !== undefined ? { contactNumber: maskedPhoneVal } : {}),
        ...(safe.demographics.caregiverPhone !== undefined ? { caregiverPhone: maskedPhoneVal } : {}),
        ...(maskedAadhaarVal && safe.demographics.childAadhaarNumber !== undefined ? { childAadhaarNumber: maskedAadhaarVal } : {}),
      };
    }
  }

  // Server-internal callers (e.g. /asset or /export) may request raw storage refs strictly inside server process
  if (options?.includeRawStorageRefs) {
    return safe as AuthorisedRecordDTO;
  }

  const subId =
    safe.remoteSubmissionId ||
    safe.remote_submission_id ||
    safe.id ||
    safe._uuid ||
    safe.uniqueId ||
    safe.client_submission_id ||
    '';
  const encodedId = encodeURIComponent(String(subId));
  const rewriteAllSlots = role !== 'caseworker';

  const hasAttachmentOfType = (canonicalDocType: string): boolean => {
    const lists = [
      safe.attachments,
      safe.payload?.attachments,
      safe.assetHistory,
      safe.payload?.assetHistory,
    ];
    for (const list of lists) {
      if (!Array.isArray(list)) continue;
      for (const att of list) {
        if (!att || typeof att !== 'object') continue;
        const t = String(att.canonicalDocType || att.docType || att.type || att.slot || '')
          .trim()
          .toLowerCase();
        if (DOC_ALIAS_TO_CANONICAL[t] !== canonicalDocType) continue;
        const s = typeof att.status === 'string' ? att.status.trim().toUpperCase() : '';
        if (['DELETED', 'REMOVED', 'REJECTED', 'FAILED', 'MISSING'].includes(s)) continue;
        if (
          att.gcsUri ||
          att.gsUri ||
          att.url ||
          att.uri ||
          att.signedUrl ||
          att.storagePath ||
          att.storageKey ||
          att.assetId ||
          att.fileData ||
          att.dataUrl ||
          att.cellFormula
        ) {
          return true;
        }
      }
    }
    return false;
  };

  const passbookRaw =
    safe.passbook_photo_url ||
    safe.passbookPhotoUrl ||
    safe.bankingAndKyc?.passbookPhotoUrl ||
    safe.bankDetails?.passbookPhotoUrl ||
    safe['25\nPassbook Front Page Link'];
  const aadhaarRaw =
    safe.aadhaar_card_photo_url ||
    safe.aadhaarCardPhotoUrl ||
    safe.bankingAndKyc?.aadhaarCardPhotoUrl ||
    safe.bankDetails?.aadhaarCardPhotoUrl ||
    safe['26\nAadhaar Card Link'];
  const childPhotoRaw =
    safe.child_photo_url ||
    safe.childPhotoUrl ||
    safe.bankingAndKyc?.childPhotoUrl ||
    safe.bankDetails?.childPhotoUrl ||
    safe['27\nPassport Size Photo Link'];
  const feeReceiptRaw =
    safe.fee_receipt_photo_url ||
    safe.feeReceiptPhotoUrl ||
    safe.educationExpenses?.feeReceiptPhotoUrl ||
    safe.education?.feeReceiptPhotoUrl ||
    safe['64\nSchool Fee Receipt Link'];
  const marksheetRaw =
    safe.marksheet_photo_url ||
    safe.marksheetPhotoUrl ||
    safe.previousYearMarksheetPhotoUrl ||
    safe.previous_year_marksheet_photo_url ||
    safe.educationExpenses?.marksheetPhotoUrl ||
    safe.educationExpenses?.previousYearMarksheetPhotoUrl ||
    safe.education?.marksheetPhotoUrl ||
    safe['65\nMarksheet Photo Link'];
  const sigRaw =
    safe.signature_data_url ||
    safe.signatureDataUrl ||
    safe.signatureUrl ||
    safe.caregiverConsent?.signatureDataUrl ||
    safe.caregiverConsent?.signatureUrl ||
    safe.consent?.signatureDataUrl ||
    safe.consent?.caregiverSignature ||
    safe['72\nSignature Link'] ||
    safe['6\nSignature /\nThumb Impression'] ||
    safe['6\nSignature / Thumb Impression'];

  const hadPassbook = Boolean(safe.hasPassbook || isUsableNonPlaceholderRef(passbookRaw) || hasAttachmentOfType('passbookPhoto'));
  const hadAadhaar = Boolean(safe.hasAadhaar || isUsableNonPlaceholderRef(aadhaarRaw) || hasAttachmentOfType('aadhaarCardPhoto'));
  const hadChildPhoto = Boolean(safe.hasChildPhoto || isUsableNonPlaceholderRef(childPhotoRaw) || hasAttachmentOfType('childPhoto'));
  const hadFeeReceipt = Boolean(safe.hasFeeReceipt || isUsableNonPlaceholderRef(feeReceiptRaw) || hasAttachmentOfType('feeReceiptPhoto'));
  const hadMarksheet = Boolean(safe.hasMarksheet || isUsableNonPlaceholderRef(marksheetRaw) || hasAttachmentOfType('marksheetPhoto'));
  const hadSig = Boolean(safe.hasSignature || isUsableNonPlaceholderRef(sigRaw) || hasAttachmentOfType('caregiverSignature'));

  safe.hasPassbook = hadPassbook;
  safe.hasAadhaar = hadAadhaar;
  safe.hasChildPhoto = hadChildPhoto;
  safe.hasFeeReceipt = hadFeeReceipt;
  safe.hasMarksheet = hadMarksheet;
  safe.hasSignature = hadSig;

  const sanitizeDocField = (val: unknown, docTypeParam: string, present: boolean): string | undefined => {
    if (rewriteAllSlots) {
      return present && encodedId ? `/api/submissions/${encodedId}/asset?docType=${docTypeParam}` : undefined;
    }
    if (isPrivateOrRestrictedAssetRef(val) || (present && (!val || !isUsableNonPlaceholderRef(val)))) {
      return encodedId ? `/api/submissions/${encodedId}/asset?docType=${docTypeParam}` : undefined;
    }
    return isUsableNonPlaceholderRef(val) ? String(val).trim() : undefined;
  };

  const nextPassbook = sanitizeDocField(passbookRaw, 'passbookPhoto', hadPassbook);
  const nextAadhaar = sanitizeDocField(aadhaarRaw, 'aadhaarCardPhoto', hadAadhaar);
  const nextChildPhoto = sanitizeDocField(childPhotoRaw, 'childPhoto', hadChildPhoto);
  const nextFeeReceipt = sanitizeDocField(feeReceiptRaw, 'feeReceiptPhoto', hadFeeReceipt);
  const nextMarksheet = sanitizeDocField(marksheetRaw, 'marksheetPhoto', hadMarksheet);
  const nextSig = sanitizeDocField(sigRaw, 'caregiverSignature', hadSig);

  const assignOrDelete = (obj: any, keys: string[], nextVal: string | undefined) => {
    if (!obj || typeof obj !== 'object') return;
    for (const k of keys) {
      if (nextVal !== undefined) {
        if (k in obj || k === keys[0]) {
          obj[k] = nextVal;
        }
      } else {
        delete obj[k];
      }
    }
  };

  // Strip/rewrite top-level doc keys and Sheet hyperlink columns
  assignOrDelete(
    safe,
    ['passbookPhotoUrl', 'passbook_photo_url', '25\nPassbook Front Page Link', '25\\nPassbook Front Page Link', 'Passbook Front Page Link'],
    nextPassbook
  );
  assignOrDelete(
    safe,
    ['aadhaarCardPhotoUrl', 'aadhaar_card_photo_url', '26\nAadhaar Card Link', '26\\nAadhaar Card Link', 'Aadhaar Card Link'],
    nextAadhaar
  );
  assignOrDelete(
    safe,
    ['childPhotoUrl', 'child_photo_url', '27\nPassport Size Photo Link', '27\\nPassport Size Photo Link', 'Passport Size Photo Link'],
    nextChildPhoto
  );
  assignOrDelete(
    safe,
    ['feeReceiptPhotoUrl', 'fee_receipt_photo_url', '64\nSchool Fee Receipt Link', '64\\nSchool Fee Receipt Link', 'School Fee Receipt Link'],
    nextFeeReceipt
  );
  assignOrDelete(
    safe,
    ['marksheetPhotoUrl', 'marksheet_photo_url', 'previousYearMarksheetPhotoUrl', 'previous_year_marksheet_photo_url', '65\nMarksheet Photo Link', '65\\nMarksheet Photo Link', 'Marksheet Photo Link'],
    nextMarksheet
  );
  assignOrDelete(
    safe,
    [
      'signatureDataUrl',
      'signature_data_url',
      'signatureUrl',
      'signature_url',
      'consentSignatureUrl',
      'caregiverSignature',
      '72\nSignature Link',
      '72\\nSignature Link',
      'Signature Link',
      '6\nSignature /\nThumb Impression',
      '6\\nSignature /\\nThumb Impression',
      '6\nSignature / Thumb Impression',
      '6\\nSignature / Thumb Impression',
    ],
    nextSig
  );

  // Clone and sanitize nested containers so raw gcs:// or bucket refs never leak
  if (safe.bankingAndKyc && typeof safe.bankingAndKyc === 'object') {
    safe.bankingAndKyc = { ...safe.bankingAndKyc };
    assignOrDelete(safe.bankingAndKyc, ['passbookPhotoUrl', 'passbook_photo_url', 'passbookProof', 'passbookLink'], nextPassbook);
    assignOrDelete(safe.bankingAndKyc, ['aadhaarCardPhotoUrl', 'aadhaar_card_photo_url', 'aadhaarPhotoUrl', 'aadhaarLink'], nextAadhaar);
    assignOrDelete(safe.bankingAndKyc, ['childPhotoUrl', 'child_photo_url', 'childPhotoLink'], nextChildPhoto);
  }
  if (safe.bankDetails && typeof safe.bankDetails === 'object') {
    safe.bankDetails = { ...safe.bankDetails };
    assignOrDelete(safe.bankDetails, ['passbookPhotoUrl', 'passbook_photo_url'], nextPassbook);
    assignOrDelete(safe.bankDetails, ['aadhaarCardPhotoUrl', 'aadhaar_card_photo_url'], nextAadhaar);
    assignOrDelete(safe.bankDetails, ['childPhotoUrl', 'child_photo_url'], nextChildPhoto);
  }
  if (safe.educationExpenses && typeof safe.educationExpenses === 'object') {
    safe.educationExpenses = { ...safe.educationExpenses };
    assignOrDelete(safe.educationExpenses, ['feeReceiptPhotoUrl', 'fee_receipt_photo_url', 'feeReceiptUrl', 'feeReceiptLink'], nextFeeReceipt);
    assignOrDelete(safe.educationExpenses, ['marksheetPhotoUrl', 'marksheet_photo_url', 'marksheetPhotoLink', 'previousYearMarksheetPhotoUrl', 'previous_year_marksheet_photo_url'], nextMarksheet);
  }
  if (safe.education && typeof safe.education === 'object') {
    safe.education = { ...safe.education };
    assignOrDelete(safe.education, ['feeReceiptPhotoUrl', 'fee_receipt_photo_url'], nextFeeReceipt);
    assignOrDelete(safe.education, ['marksheetPhotoUrl', 'marksheet_photo_url'], nextMarksheet);
  }
  if (safe.caregiverConsent && typeof safe.caregiverConsent === 'object') {
    safe.caregiverConsent = { ...safe.caregiverConsent };
    assignOrDelete(safe.caregiverConsent, ['signatureDataUrl', 'signature_data_url', 'signatureUrl', 'signature_url'], nextSig);
    delete safe.caregiverConsent.signatureAssetId;
  }
  if (safe.consent && typeof safe.consent === 'object') {
    safe.consent = { ...safe.consent };
    assignOrDelete(safe.consent, ['signatureDataUrl', 'signature_data_url', 'signatureUrl', 'caregiverSignature'], nextSig);
  }

  // Strip/sanitize attachments[], assetHistory[], payload, raw_payload, and top-level storage keys
  if (safe.attachments !== undefined) {
    safe.attachments = sanitizeAttachmentArray(safe.attachments, encodedId);
  }
  if (safe.assetHistory !== undefined) {
    safe.assetHistory = sanitizeAssetHistoryArray(safe.assetHistory);
  }
  scrubNestedStorageSecrets(safe);

  for (const containerName of ['payload', 'raw_payload'] as const) {
    if (safe[containerName] && typeof safe[containerName] === 'object') {
      const cloned = { ...safe[containerName] };
      assignOrDelete(cloned, ['passbookPhotoUrl', 'passbook_photo_url'], nextPassbook);
      assignOrDelete(cloned, ['aadhaarCardPhotoUrl', 'aadhaar_card_photo_url'], nextAadhaar);
      assignOrDelete(cloned, ['childPhotoUrl', 'child_photo_url'], nextChildPhoto);
      assignOrDelete(cloned, ['feeReceiptPhotoUrl', 'fee_receipt_photo_url'], nextFeeReceipt);
      assignOrDelete(cloned, ['marksheetPhotoUrl', 'marksheet_photo_url'], nextMarksheet);
      assignOrDelete(cloned, ['signatureDataUrl', 'signature_data_url', 'signatureUrl'], nextSig);
      if (cloned.bankingAndKyc && typeof cloned.bankingAndKyc === 'object') {
        cloned.bankingAndKyc = {
          ...cloned.bankingAndKyc,
          bankAccountNumber: maskedBankVal || cloned.bankingAndKyc.bankAccountNumber || '',
        };
        if (maskedAadhaarVal && cloned.bankingAndKyc.childAadhaarNumber !== undefined) {
          cloned.bankingAndKyc.childAadhaarNumber = maskedAadhaarVal;
        }
        assignOrDelete(cloned.bankingAndKyc, ['passbookPhotoUrl', 'passbook_photo_url'], nextPassbook);
        assignOrDelete(cloned.bankingAndKyc, ['aadhaarCardPhotoUrl', 'aadhaar_card_photo_url'], nextAadhaar);
        assignOrDelete(cloned.bankingAndKyc, ['childPhotoUrl', 'child_photo_url'], nextChildPhoto);
      }
      if (cloned.demographics && typeof cloned.demographics === 'object') {
        cloned.demographics = {
          ...cloned.demographics,
          ...(maskedAadhaarVal && cloned.demographics.childAadhaarNumber !== undefined
            ? { childAadhaarNumber: maskedAadhaarVal }
            : {}),
          ...(role === 'supervisor' || role === 'auditor'
            ? {
                ...(cloned.demographics.contactNumber !== undefined ? { contactNumber: maskedPhoneVal } : {}),
                ...(cloned.demographics.caregiverPhone !== undefined ? { caregiverPhone: maskedPhoneVal } : {}),
              }
            : {}),
        };
      }
      if (maskedAadhaarVal && cloned.childAadhaarNumber !== undefined) {
        cloned.childAadhaarNumber = maskedAadhaarVal;
      }
      if (maskedBankVal && cloned.bankAccountNumber !== undefined) {
        cloned.bankAccountNumber = maskedBankVal;
      }
      if ((role === 'supervisor' || role === 'auditor') && maskedPhoneVal) {
        if (cloned.caregiverPhone !== undefined) cloned.caregiverPhone = maskedPhoneVal;
        if (cloned.caregiver_phone !== undefined) cloned.caregiver_phone = maskedPhoneVal;
        if (cloned.contactNumber !== undefined) cloned.contactNumber = maskedPhoneVal;
      }
      if (cloned.educationExpenses && typeof cloned.educationExpenses === 'object') {
        cloned.educationExpenses = { ...cloned.educationExpenses };
        assignOrDelete(cloned.educationExpenses, ['feeReceiptPhotoUrl', 'fee_receipt_photo_url'], nextFeeReceipt);
        assignOrDelete(cloned.educationExpenses, ['marksheetPhotoUrl', 'marksheet_photo_url'], nextMarksheet);
      }
      if (cloned.caregiverConsent && typeof cloned.caregiverConsent === 'object') {
        cloned.caregiverConsent = { ...cloned.caregiverConsent };
        assignOrDelete(cloned.caregiverConsent, ['signatureDataUrl', 'signature_data_url', 'signatureUrl'], nextSig);
        delete cloned.caregiverConsent.signatureAssetId;
      }
      if (cloned.consent && typeof cloned.consent === 'object') {
        cloned.consent = { ...cloned.consent };
        assignOrDelete(cloned.consent, ['signatureDataUrl', 'signature_data_url', 'signatureUrl', 'caregiverSignature'], nextSig);
      }
      if (cloned.attachments !== undefined) {
        cloned.attachments = sanitizeAttachmentArray(cloned.attachments, encodedId);
      }
      if (role === 'caseworker') {
        delete cloned.financeSummary;
        delete cloned.financePlan;
        delete cloned.installments;
      }
      scrubNestedStorageSecrets(cloned);
      safe[containerName] = cloned;
    }
  }

  if (role === 'caseworker') {
    const fieldDisbursementStatus = deriveFieldDisbursementStatus(safe);
    delete safe.financeSummary;
    delete safe.financePlan;
    delete safe.installments;
    if (fieldDisbursementStatus) {
      safe.disbursementStatus = fieldDisbursementStatus;
    } else {
      delete safe.disbursementStatus;
    }
  }

  return safe as AuthorisedRecordDTO;
}

function sanitizeValue(val: any): any {
  if (typeof val === 'string' && val.startsWith('=')) {
    const urlMatch = val.match(/=HYPERLINK\(\s*["']([^"']+)["']/i);
    if (urlMatch && urlMatch[1].trim()) {
      return urlMatch[1].trim();
    }
    const labelMatch = val.match(/=HYPERLINK\(["'][^"']*["'],\s*["']([^"']*)["']\)/i);
    return labelMatch ? labelMatch[1] : 'Restricted Document';
  }
  return val;
}

function isPlainObject(val: unknown): val is Record<string, any> {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
}

function pickNonEmptyString(...candidates: unknown[]): string {
  for (const val of candidates) {
    if (val === null || val === undefined) continue;
    if (typeof val === 'string') {
      if (val.trim() !== '') return val;
      continue;
    }
    if (typeof val === 'number' && Number.isFinite(val)) {
      return String(val);
    }
  }
  return '';
}

function pickDateString(...candidates: unknown[]): string {
  for (const val of candidates) {
    if (val === null || val === undefined || val === '') continue;
    const formatted = toDateInputString(val);
    if (formatted) return formatted;
    if (typeof val === 'string' && val.trim() !== '') return val;
  }
  return '';
}

function pickNumericField(primaryCandidates: unknown[], fallbackCandidates: unknown[] = [], defaultVal: number = 0): number {
  const scan = (list: unknown[]): { value?: number; sawZero: boolean } => {
    let sawZero = false;
    for (const val of list) {
      if (val === null || val === undefined || val === '') continue;
      if (typeof val === 'string' && val.trim() === '') continue;
      const num = typeof val === 'number' ? val : Number(val);
      if (!Number.isFinite(num)) continue;
      if (num !== 0) return { value: num, sawZero: true };
      sawZero = true;
    }
    return { sawZero };
  };

  const primary = scan(primaryCandidates);
  if (primary.value !== undefined) return primary.value;
  if (primary.sawZero) {
    return 0;
  }
  const fb = scan(fallbackCandidates);
  if (fb.value !== undefined) return fb.value;
  if (fb.sawZero) return 0;
  return defaultVal;
}

export function normalizeSubmissionData(raw: any, submissionId: string, fallbackVersion: number = 1): any {
  if (!raw) return null;

  const p = isPlainObject(raw.payload) ? raw.payload : {};
  const rp = isPlainObject(raw.raw_payload) ? raw.raw_payload : {};

  const pDemo = isPlainObject(p.demographics) ? p.demographics : {};
  const rawDemo = isPlainObject(raw.demographics) ? raw.demographics : {};
  const rpDemo = isPlainObject(rp.demographics) ? rp.demographics : {};

  const pBank = isPlainObject(p.bankingAndKyc) ? p.bankingAndKyc : (isPlainObject(p.bankDetails) ? p.bankDetails : {});
  const rawBank = isPlainObject(raw.bankingAndKyc) ? raw.bankingAndKyc : (isPlainObject(raw.bankDetails) ? raw.bankDetails : {});
  const rpBank = isPlainObject(rp.bankingAndKyc) ? rp.bankingAndKyc : (isPlainObject(rp.bankDetails) ? rp.bankDetails : {});

  const pHouse = isPlainObject(p.householdFinancial) ? p.householdFinancial : {};
  const rawHouse = isPlainObject(raw.householdFinancial) ? raw.householdFinancial : {};
  const rpHouse = isPlainObject(rp.householdFinancial) ? rp.householdFinancial : {};

  const pHealth = isPlainObject(p.health) ? p.health : {};
  const rawHealth = isPlainObject(raw.health) ? raw.health : {};
  const rpHealth = isPlainObject(rp.health) ? rp.health : {};

  const pNut = isPlainObject(p.nutrition) ? p.nutrition : {};
  const rawNut = isPlainObject(raw.nutrition) ? raw.nutrition : {};
  const rpNut = isPlainObject(rp.nutrition) ? rp.nutrition : {};

  const pEd = isPlainObject(p.educationStatus) ? p.educationStatus : (isPlainObject(p.education) ? p.education : {});
  const rawEd = isPlainObject(raw.educationStatus) ? raw.educationStatus : (isPlainObject(raw.education) ? raw.education : {});
  const rpEd = isPlainObject(rp.educationStatus) ? rp.educationStatus : (isPlainObject(rp.education) ? rp.education : {});

  const pExp = isPlainObject(p.educationExpenses) ? p.educationExpenses : {};
  const rawExp = isPlainObject(raw.educationExpenses) ? raw.educationExpenses : {};
  const rpExp = isPlainObject(rp.educationExpenses) ? rp.educationExpenses : {};

  const pReq = isPlainObject(p.educationSupportRequired) ? p.educationSupportRequired : {};
  const rawReq = isPlainObject(raw.educationSupportRequired) ? raw.educationSupportRequired : {};
  const rpReq = isPlainObject(rp.educationSupportRequired) ? rp.educationSupportRequired : {};

  const pFr = isPlainObject(p.finalReview) ? p.finalReview : {};
  const rawFr = isPlainObject(raw.finalReview) ? raw.finalReview : {};
  const rpFr = isPlainObject(rp.finalReview) ? rp.finalReview : {};

  const pConsent = isPlainObject(p.caregiverConsent) ? p.caregiverConsent : (isPlainObject(p.consent) ? p.consent : {});
  const rawConsent = isPlainObject(raw.caregiverConsent) ? raw.caregiverConsent : (isPlainObject(raw.consent) ? raw.consent : {});
  const rpConsent = isPlainObject(rp.caregiverConsent) ? rp.caregiverConsent : (isPlainObject(rp.consent) ? rp.consent : {});

  const id = pickNonEmptyString(
    raw['1\nUnique ID'],
    p.uniqueId,
    pDemo.artNumber,
    rawDemo.artNumber,
    raw.uniqueId,
    raw.client_submission_id,
    raw.remote_submission_id,
    submissionId
  );

  const passbookPhotoUrl = sanitizeValue(pickNonEmptyString(
    raw['25\nPassbook Front Page Link'],
    raw['25\\nPassbook Front Page Link'],
    raw['Passbook Front Page Link'],
    pBank.passbookPhotoUrl,
    rawBank.passbookPhotoUrl,
    p.passbookPhotoUrl,
    raw.passbook_photo_url,
    raw.passbookPhotoUrl,
    rpBank.passbookPhotoUrl,
    rp.passbookPhotoUrl
  ));
  const aadhaarCardPhotoUrl = sanitizeValue(pickNonEmptyString(
    raw['26\nAadhaar Card Link'],
    raw['26\\nAadhaar Card Link'],
    raw['Aadhaar Card Link'],
    pBank.aadhaarCardPhotoUrl,
    rawBank.aadhaarCardPhotoUrl,
    p.aadhaarCardPhotoUrl,
    raw.aadhaar_card_photo_url,
    raw.aadhaarCardPhotoUrl,
    rpBank.aadhaarCardPhotoUrl,
    rp.aadhaarCardPhotoUrl
  ));
  const childPhotoUrl = sanitizeValue(pickNonEmptyString(
    raw['27\nPassport Size Photo Link'],
    raw['27\\nPassport Size Photo Link'],
    raw['Passport Size Photo Link'],
    pBank.childPhotoUrl,
    rawBank.childPhotoUrl,
    p.childPhotoUrl,
    raw.child_photo_url,
    raw.childPhotoUrl,
    rpBank.childPhotoUrl,
    rp.childPhotoUrl
  ));
  const feeReceiptPhotoUrl = sanitizeValue(pickNonEmptyString(
    raw['64\nSchool Fee Receipt Link'],
    raw['64\\nSchool Fee Receipt Link'],
    raw['School Fee Receipt Link'],
    pExp.feeReceiptPhotoUrl,
    rawExp.feeReceiptPhotoUrl,
    p.feeReceiptPhotoUrl,
    raw.fee_receipt_photo_url,
    raw.feeReceiptPhotoUrl,
    rpExp.feeReceiptPhotoUrl,
    rp.feeReceiptPhotoUrl
  ));
  const marksheetPhotoUrl = sanitizeValue(pickNonEmptyString(
    raw['65\nMarksheet Photo Link'],
    raw['65\\nMarksheet Photo Link'],
    raw['Marksheet Photo Link'],
    pExp.marksheetPhotoUrl,
    rawExp.marksheetPhotoUrl,
    p.marksheetPhotoUrl,
    raw.marksheet_photo_url,
    raw.marksheetPhotoUrl,
    rpExp.marksheetPhotoUrl,
    rp.marksheetPhotoUrl
  ));
  const signatureDataUrl = sanitizeValue(pickNonEmptyString(
    raw['6\nSignature /\nThumb Impression'],
    raw['6\nSignature / Thumb Impression'],
    raw['72\nSignature Link'],
    raw['72\\nSignature Link'],
    raw['Signature Link'],
    pConsent.signatureDataUrl,
    pConsent.signatureUrl,
    pConsent.caregiverSignature,
    rawConsent.signatureDataUrl,
    rawConsent.signatureUrl,
    rawConsent.caregiverSignature,
    p.signatureDataUrl,
    raw.signature_data_url,
    raw.signatureDataUrl,
    raw.signature_url,
    raw.signatureUrl,
    raw.consentSignatureUrl,
    rpConsent.signatureDataUrl,
    rpConsent.caregiverSignature
  ));

  const version = pickNumericField(
    [raw['2\nRevision Number'], raw.version, raw.revisionNumber, p.version, p.revisionNumber],
    [rp.version],
    fallbackVersion || 1
  );

  const hasPassbook = Boolean(raw.hasPassbook || (passbookPhotoUrl && passbookPhotoUrl !== 'Restricted Document'));
  const hasAadhaar = Boolean(raw.hasAadhaar || (aadhaarCardPhotoUrl && aadhaarCardPhotoUrl !== 'Restricted Document'));
  const hasChildPhoto = Boolean(raw.hasChildPhoto || (childPhotoUrl && childPhotoUrl !== 'Restricted Document'));
  const hasFeeReceipt = Boolean(raw.hasFeeReceipt || (feeReceiptPhotoUrl && feeReceiptPhotoUrl !== 'Restricted Document'));
  const hasMarksheet = Boolean(raw.hasMarksheet || (marksheetPhotoUrl && marksheetPhotoUrl !== 'Restricted Document'));
  const hasSignature = Boolean(raw.hasSignature || (signatureDataUrl && signatureDataUrl !== 'Restricted Document'));

  // Resolved Demographics (nested canonical paths first, then Sheet / top-level aliases, then raw_payload fallback)
  const artNumber = pickNonEmptyString(
    raw['1\nUnique ID'],
    raw['42\nART ID Number'],
    pDemo.artNumber,
    rawDemo.artNumber,
    p.artNumber,
    raw.artNumber,
    raw.art_number,
    rpDemo.artNumber,
    id
  );
  const childName = pickNonEmptyString(
    pDemo.childName,
    rawDemo.childName,
    raw['9\nChild Name'],
    p.childName,
    raw.childName,
    raw.child_name,
    rpDemo.childName,
    rp.childName
  );
  const dob = pickDateString(
    pDemo.dob,
    rawDemo.dob,
    raw['10\nDate of Birth'],
    p.dob,
    raw.dob,
    rpDemo.dob,
    rp.dob
  );
  const dateOfFilling = pickDateString(
    pDemo.dateOfFilling,
    rawDemo.dateOfFilling,
    raw['7\nVisit Date'],
    p.dateOfFilling,
    raw.dateOfFilling,
    rpDemo.dateOfFilling,
    rp.dateOfFilling
  );
  const calculatedAgeYears = pickNumericField(
    [pDemo.calculatedAgeYears, rawDemo.calculatedAgeYears, raw['11\nAge'], p.calculatedAgeYears, raw.calculated_age, raw.calculatedAgeYears],
    [rpDemo.calculatedAgeYears, rp.calculatedAgeYears],
    0
  );
  const gender = pickNonEmptyString(
    pDemo.gender,
    rawDemo.gender,
    raw['12\nGender'],
    p.gender,
    raw.gender,
    rpDemo.gender,
    rp.gender
  );
  const orphanStatus = pickNonEmptyString(
    pDemo.orphanStatus,
    rawDemo.orphanStatus,
    raw['13\nOrphan Status'],
    p.orphanStatus,
    raw.orphanStatus,
    rpDemo.orphanStatus
  );
  const caregiverName = pickNonEmptyString(
    pDemo.caregiverName,
    rawDemo.caregiverName,
    pConsent.caregiverName,
    rawConsent.caregiverName,
    raw['14\nCaregiver Full Name'],
    p.caregiverName,
    raw.caregiverName,
    raw.caregiver_name,
    rpDemo.caregiverName,
    rpConsent.caregiverName,
    rp.caregiverName
  );
  const caregiverRelationship = pickNonEmptyString(
    pDemo.caregiverRelationship,
    rawDemo.caregiverRelationship,
    pConsent.caregiverRelationship,
    rawConsent.caregiverRelationship,
    raw['15\nCaregiver Relation'],
    p.caregiverRelationship,
    raw.caregiverRelationship,
    raw.caregiver_relationship,
    rpDemo.caregiverRelationship,
    rpConsent.caregiverRelationship,
    rp.caregiverRelationship
  );
  const caregiverPhone = pickNonEmptyString(
    pDemo.contactNumber,
    pDemo.caregiverPhone,
    rawDemo.contactNumber,
    rawDemo.caregiverPhone,
    raw['16\nCaregiver Contact'],
    p.contactNumber,
    p.caregiverPhone,
    raw.caregiverPhone,
    raw.caregiver_phone,
    raw.contactNumber,
    rpDemo.contactNumber,
    rp.caregiverPhone
  );
  const resolvedAadhaar = pickNonEmptyString(
    pDemo.childAadhaarNumber,
    pDemo.maskedAadhaar,
    rawDemo.childAadhaarNumber,
    rawDemo.maskedAadhaar,
    pBank.childAadhaarNumber,
    rawBank.childAadhaarNumber,
    raw['24\nChild Aadhaar Number'],
    p.childAadhaarNumber,
    raw.masked_aadhaar,
    raw.aadhaarNumber,
    raw.childAadhaarNumber,
    rpDemo.childAadhaarNumber,
    rpBank.childAadhaarNumber
  );
  const maskedAadhaar = maskAadhaar(resolvedAadhaar);
  const fullAddress = pickNonEmptyString(
    pDemo.fullAddress,
    rawDemo.fullAddress,
    raw['17\nAddress'],
    p.fullAddress,
    raw.fullAddress,
    raw.address,
    rpDemo.fullAddress,
    rp.fullAddress
  );
  const state = pickNonEmptyString(
    pDemo.state,
    rawDemo.state,
    raw['18\nState'],
    p.state,
    raw.state,
    rpDemo.state,
    rp.state
  );
  const district = pickNonEmptyString(
    pDemo.district,
    rawDemo.district,
    raw['19\nDistrict'],
    p.district,
    raw.district,
    rpDemo.district,
    rp.district
  );
  const srName = pickNonEmptyString(
    pDemo.srName,
    rawDemo.srName,
    raw['74\nSR Name'],
    p.srName,
    raw.srName,
    rpDemo.srName
  );
  const ssrName = pickNonEmptyString(
    pDemo.ssrName,
    rawDemo.ssrName,
    raw['75\nSSR Name'],
    p.ssrName,
    raw.ssrName,
    rpDemo.ssrName
  );
  const guardianStatus = pickNonEmptyString(
    pDemo.guardianStatus,
    rawDemo.guardianStatus,
    raw['76\nStatus of Guardian/Parent'],
    p.guardianStatus,
    raw.guardianStatus,
    rpDemo.guardianStatus
  );

  // Banking & KYC
  const bankAccountHolderName = pickNonEmptyString(
    pBank.bankAccountHolderName,
    rawBank.bankAccountHolderName,
    raw['20\nBank Account Holder Name'],
    p.bankAccountHolderName,
    raw.account_holder_name,
    raw.accountHolderName,
    raw.bankAccountHolderName,
    rpBank.bankAccountHolderName
  );
  const rawBankAccount = pickNonEmptyString(
    pBank.bankAccountNumber,
    rawBank.bankAccountNumber,
    raw['21\nBank Account Number'],
    p.bankAccountNumber,
    raw.bank_account_number,
    raw.accountNumber,
    raw.bankAccountNumber,
    rpBank.bankAccountNumber
  );
  const bankAccountNumber = maskBankAccount(rawBankAccount);
  const bankIfscCode = pickNonEmptyString(
    pBank.bankIfscCode,
    rawBank.bankIfscCode,
    raw['22\nBank IFSC Code'],
    p.bankIfscCode,
    raw.ifsc_code,
    raw.ifscCode,
    raw.bankIfscCode,
    rpBank.bankIfscCode
  );
  const bankLinkedMobileNumber = pickNonEmptyString(
    pBank.bankLinkedMobileNumber,
    rawBank.bankLinkedMobileNumber,
    raw['23\nBank Linked Mobile Number'],
    p.bankLinkedMobileNumber,
    raw.bankLinkedMobileNumber,
    rpBank.bankLinkedMobileNumber
  );

  // Household & Financial
  const totalFamilyMembers = pickNumericField(
    [pHouse.totalFamilyMembers, rawHouse.totalFamilyMembers, raw['28\nTotal Family Members'], p.totalFamilyMembers, raw.totalFamilyMembers, raw.total_family_members],
    [rpHouse.totalFamilyMembers, rp.totalFamilyMembers],
    0
  );
  const numberOfChildrenUnder18 = pickNumericField(
    [pHouse.numberOfChildrenUnder18, rawHouse.numberOfChildrenUnder18, raw['29\nChildren Under 18'], p.numberOfChildrenUnder18, raw.numberOfChildrenUnder18, raw.number_of_children_under_18],
    [rpHouse.numberOfChildrenUnder18, rp.numberOfChildrenUnder18],
    0
  );
  const monthlyHouseholdIncome = pickNumericField(
    [pHouse.monthlyIncomeRs, pHouse.monthlyHouseholdIncome, rawHouse.monthlyIncomeRs, rawHouse.monthlyHouseholdIncome, raw['30\nMonthly Income'], p.monthlyIncomeRs, raw.monthly_household_income, raw.monthlyIncomeRs],
    [rpHouse.monthlyIncomeRs, rpHouse.monthlyHouseholdIncome, rp.monthlyIncomeRs],
    0
  );
  const primaryCaregiverOccupation = pickNonEmptyString(
    pHouse.mainSourceOfIncome,
    pHouse.primaryCaregiverOccupation,
    rawHouse.mainSourceOfIncome,
    rawHouse.primaryCaregiverOccupation,
    raw['31\nIncome Source'],
    p.mainSourceOfIncome,
    raw.primary_caregiver_occupation,
    raw.primaryCaregiverOccupation,
    raw.mainSourceOfIncome,
    rpHouse.mainSourceOfIncome,
    rpHouse.primaryCaregiverOccupation
  );

  // Health & Clinical
  const weightKg = pickNumericField(
    [pHealth.weightKg, rawHealth.weightKg, raw['32\nCurrent Weight (kg)'], p.weightKg, raw.weight_kg, raw.weightKg],
    [rpHealth.weightKg, rp.weightKg],
    0
  );
  const heightCm = pickNumericField(
    [pHealth.heightCm, rawHealth.heightCm, raw['33\nCurrent Height (cm)'], p.heightCm, raw.height_cm, raw.heightCm],
    [rpHealth.heightCm, rp.heightCm],
    0
  );
  const bmi = pickNumericField(
    [pHealth.bmi, rawHealth.bmi, raw['34\nBMI'], p.bmi, raw.bmi],
    [rpHealth.bmi, rp.bmi],
    0
  );
  const bmiCategory = pickNonEmptyString(
    pHealth.bmiCategory,
    rawHealth.bmiCategory,
    raw['35\nBMI Category'],
    p.bmiCategory,
    raw.nutrition_status,
    raw.nutritionStatus,
    raw.bmiCategory,
    rpHealth.bmiCategory
  );
  const haemoglobinGdl = pickNumericField(
    [pHealth.haemoglobinGdl, rawHealth.haemoglobinGdl, raw['36\nHemoglobin (g/dL)'], p.haemoglobinGdl, raw.haemoglobinGdl],
    [rpHealth.haemoglobinGdl, rp.haemoglobinGdl],
    0
  );
  const otherHealthConditions =
    Array.isArray(pHealth.otherHealthConditions) && pHealth.otherHealthConditions.length > 0
      ? pHealth.otherHealthConditions
      : Array.isArray(rawHealth.otherHealthConditions) && rawHealth.otherHealthConditions.length > 0
        ? rawHealth.otherHealthConditions
        : raw['38\nComorbidities']
          ? String(raw['38\nComorbidities']).split(',').map((s: string) => s.trim()).filter(Boolean)
          : Array.isArray(raw.otherHealthConditions) && raw.otherHealthConditions.length > 0
            ? raw.otherHealthConditions
            : Array.isArray(rpHealth.otherHealthConditions)
              ? rpHealth.otherHealthConditions
              : [];
  const otherHealthConditionSpecify = pickNonEmptyString(
    pHealth.otherHealthConditionSpecify,
    rawHealth.otherHealthConditionSpecify,
    raw['39\nComorbidities Other'],
    p.otherHealthConditionSpecify,
    raw.otherHealthConditionSpecify,
    rpHealth.otherHealthConditionSpecify
  );
  const artStatus = pickNonEmptyString(
    pHealth.artStatus,
    rawHealth.artStatus,
    raw['40\nART Status'],
    p.artStatus,
    raw.artStatus,
    rpHealth.artStatus
  ) || 'On ART';
  const artRegistrationDate = pickDateString(
    pHealth.artRegistrationDate,
    rawHealth.artRegistrationDate,
    raw['41\nART Registration Date'],
    p.artRegistrationDate,
    raw.artRegistrationDate,
    rpHealth.artRegistrationDate
  );
  const artInitiationDate = pickDateString(
    pHealth.artInitiationDate,
    rawHealth.artInitiationDate,
    artRegistrationDate,
    p.artInitiationDate,
    raw.artInitiationDate,
    rpHealth.artInitiationDate
  );
  const artIdNumber = pickNonEmptyString(
    pHealth.artIdNumber,
    rawHealth.artIdNumber,
    raw['42\nART ID Number'],
    p.artIdNumber,
    raw.artIdNumber,
    rpHealth.artIdNumber
  );
  const artMedicineType = pickNonEmptyString(
    pHealth.artMedicineType,
    rawHealth.artMedicineType,
    raw['77\nType of ART Medicines'],
    p.artMedicineType,
    raw.artMedicineType,
    rpHealth.artMedicineType
  );
  const cd4Count = pickNonEmptyString(
    pHealth.cd4Count,
    rawHealth.cd4Count,
    raw['78\nCD4 Count (Latest)'],
    p.cd4Count,
    raw.cd4Count,
    rpHealth.cd4Count
  );
  const vlStatus = pickNonEmptyString(
    pHealth.vlStatus,
    rawHealth.vlStatus,
    raw['43\nVL Status'],
    p.vlStatus,
    raw.vlStatus,
    rpHealth.vlStatus
  );
  const vlDate = pickDateString(
    pHealth.vlDate,
    rawHealth.vlDate,
    raw['44\nVL Date'],
    p.vlDate,
    raw.vlDate,
    rpHealth.vlDate
  );
  const viralLoad = pickNonEmptyString(
    pHealth.viralLoad,
    rawHealth.viralLoad,
    raw['45\nViral Load'],
    p.viralLoad,
    raw.viralLoad,
    rpHealth.viralLoad
  );
  const vlCategory = pickNonEmptyString(
    pHealth.vlCategory,
    rawHealth.vlCategory,
    raw['46\nVL Category'],
    p.vlCategory,
    raw.vlCategory,
    rpHealth.vlCategory
  ) || (viralLoad || vlStatus ? classifyVLCategory(viralLoad, vlStatus) : '');
  const hasDisability = pickNonEmptyString(
    pHealth.hasDisability,
    rawHealth.hasDisability,
    raw['79\nIs Child With Disability'],
    p.hasDisability,
    raw.hasDisability,
    rpHealth.hasDisability
  ) || 'No';
  const disabilityType = pickNonEmptyString(
    pHealth.disabilityType,
    rawHealth.disabilityType,
    raw['80\nTypes of Disability'],
    p.disabilityType,
    raw.disabilityType,
    rpHealth.disabilityType
  );
  const disabilityCertificateStatus = pickNonEmptyString(
    pHealth.disabilityCertificateStatus,
    rawHealth.disabilityCertificateStatus,
    raw['81\nDisability Certificate'],
    p.disabilityCertificateStatus,
    raw.disabilityCertificateStatus,
    rpHealth.disabilityCertificateStatus
  );

  // Nutrition
  const appetite = pickNonEmptyString(
    pNut.appetite,
    rawNut.appetite,
    raw['47\nAppetite'],
    p.appetite,
    raw.appetite,
    rpNut.appetite
  ) || 'Good';
  const mealsPerDay = pickNumericField(
    [pNut.mealsPerDay, rawNut.mealsPerDay, raw['48\nMeals per Day'], p.mealsPerDay, raw.mealsPerDay],
    [rpNut.mealsPerDay],
    3
  );
  const malnutritionSymptoms = pickNonEmptyString(
    pNut.malnutritionSymptoms,
    rawNut.malnutritionSymptoms,
    raw['83\nSymptoms of Malnutrition'],
    p.malnutritionSymptoms,
    raw.malnutritionSymptoms,
    rpNut.malnutritionSymptoms
  );

  // Education Status
  const educationStatusVal = pickNonEmptyString(
    pEd.educationStatus,
    rawEd.educationStatus,
    raw['49\nEducation Status'],
    p.educationStatus,
    rpEd.educationStatus
  );
  const educationStatusSpecify = pickNonEmptyString(
    pEd.educationStatusSpecify,
    rawEd.educationStatusSpecify,
    raw['50\nEducation Status Specify'],
    p.educationStatusSpecify,
    raw.educationStatusSpecify,
    rpEd.educationStatusSpecify
  );
  const schoolName = pickNonEmptyString(
    pEd.schoolName,
    rawEd.schoolName,
    raw['51\nSchool Name'],
    p.schoolName,
    raw.schoolName,
    rpEd.schoolName
  );
  const schoolSessionStartDate = pickDateString(
    pEd.schoolSessionStartDate,
    rawEd.schoolSessionStartDate,
    raw['52\nSchool Session Start Date'],
    p.schoolSessionStartDate,
    raw.schoolSessionStartDate,
    rpEd.schoolSessionStartDate
  );
  const schoolType = pickNonEmptyString(
    pEd.schoolType,
    rawEd.schoolType,
    raw['53\nSchool Type'],
    p.schoolType,
    raw.school_type,
    raw.schoolType,
    rpEd.schoolType
  );
  const currentClass = pickNonEmptyString(
    pEd.currentClass,
    rawEd.currentClass,
    raw['54\nCurrent Class'],
    p.currentClass,
    raw.school_grade,
    raw.schoolGrade,
    raw.currentClass,
    rpEd.currentClass
  );
  const currentClassSpecify = pickNonEmptyString(
    pEd.currentClassSpecify,
    rawEd.currentClassSpecify,
    raw['Current Class Specify'],
    p.currentClassSpecify,
    raw.school_grade_specify,
    raw.currentClassSpecify,
    rpEd.currentClassSpecify
  );
  const attendanceText = pickNonEmptyString(
    pEd.attendance,
    rawEd.attendance,
    raw['55\nAttendance Status'],
    p.attendance,
    raw.attendance,
    rpEd.attendance
  );
  const receivingEducationSchemeBenefit = pickNonEmptyString(
    pEd.receivingEducationSchemeBenefit,
    rawEd.receivingEducationSchemeBenefit,
    raw['82\nEducation Scheme Benefit'],
    p.receivingEducationSchemeBenefit,
    raw.receivingEducationSchemeBenefit,
    rpEd.receivingEducationSchemeBenefit
  ) || 'No';

  // Education Expenses
  const schoolFees = pickNumericField(
    [pExp.schoolFees, rawExp.schoolFees, raw['56\nSchool Fees'], p.schoolFees, raw.school_fees, raw.schoolFees],
    [rpExp.schoolFees],
    0
  );
  const tuitionFees = pickNumericField(
    [pExp.tuitionFees, rawExp.tuitionFees, raw['57\nPrivate Tuition Fee'], p.tuitionFees, raw.tuition_fees, raw.tuitionFees],
    [rpExp.tuitionFees],
    0
  );
  const books = pickNumericField(
    [pExp.books, rawExp.books, raw['58\nSchool Books'], p.books, raw.books],
    [rpExp.books],
    0
  );
  const stationery = pickNumericField(
    [pExp.stationery, rawExp.stationery, raw['59\nSchool Stationery'], p.stationery, raw.stationery],
    [rpExp.stationery],
    0
  );
  const uniform = pickNumericField(
    [pExp.uniform, rawExp.uniform, raw['60\nSchool Uniform'], p.uniform, raw.uniform],
    [rpExp.uniform],
    0
  );
  const transport = pickNumericField(
    [pExp.transport, rawExp.transport, raw['61\nSchool Transport'], p.transport, raw.transport],
    [rpExp.transport],
    0
  );
  const otherExpenses = pickNumericField(
    [pExp.otherExpenses, rawExp.otherExpenses, raw['62\nSchool Other Expenses'], p.otherExpenses, raw.other_expenses, raw.otherExpenses],
    [rpExp.otherExpenses],
    0
  );
  const expenseSumFallback = schoolFees + tuitionFees + books + stationery + uniform + transport + otherExpenses;
  const totalAnnualCost = pickNumericField(
    [pExp.totalAnnualCost, rawExp.totalAnnualCost, raw['63\nTotal Annual Education Cost'], p.totalAnnualCost, raw.recommended_grant_amount, raw.totalAnnualCost],
    [rpExp.totalAnnualCost],
    expenseSumFallback
  );
  const remarks = pickNonEmptyString(
    pExp.remarks,
    rawExp.remarks,
    raw['66\nRemarks (If Any)'],
    p.remarks,
    raw.remarks,
    raw.clinical_notes,
    raw.clinicalNotes,
    rpExp.remarks
  );

  // Education Support Required
  const requiredSchoolFees = pickNumericField([pReq.requiredSchoolFees, rawReq.requiredSchoolFees, p.requiredSchoolFees, raw.requiredSchoolFees], [rpReq.requiredSchoolFees], 0);
  const requiredTuitionFees = pickNumericField([pReq.requiredTuitionFees, rawReq.requiredTuitionFees, p.requiredTuitionFees, raw.requiredTuitionFees], [rpReq.requiredTuitionFees], 0);
  const requiredBooks = pickNumericField([pReq.requiredBooks, rawReq.requiredBooks, p.requiredBooks, raw.requiredBooks], [rpReq.requiredBooks], 0);
  const requiredStationery = pickNumericField([pReq.requiredStationery, rawReq.requiredStationery, p.requiredStationery, raw.requiredStationery], [rpReq.requiredStationery], 0);
  const requiredUniform = pickNumericField([pReq.requiredUniform, rawReq.requiredUniform, p.requiredUniform, raw.requiredUniform], [rpReq.requiredUniform], 0);
  const requiredTransport = pickNumericField([pReq.requiredTransport, rawReq.requiredTransport, p.requiredTransport, raw.requiredTransport], [rpReq.requiredTransport], 0);
  const requiredOtherSupport = pickNumericField([pReq.requiredOtherSupport, rawReq.requiredOtherSupport, p.requiredOtherSupport, raw.requiredOtherSupport], [rpReq.requiredOtherSupport], 0);

  // Final Review
  const approvedAllianceIndia = pickNonEmptyString(
    pFr.approvedAllianceIndia,
    rawFr.approvedAllianceIndia,
    raw['67\nApproved Alliance India'],
    p.approvedAllianceIndia,
    raw.approvedAllianceIndia,
    rpFr.approvedAllianceIndia
  );
  const organizationName = pickNonEmptyString(
    pFr.organizationName,
    rawFr.organizationName,
    raw['69\nOrganization Name'],
    p.organizationName,
    raw.organizationName,
    rpFr.organizationName
  );
  const formSubmittedBy = pickNonEmptyString(
    pFr.formSubmittedBy,
    rawFr.formSubmittedBy,
    raw['4\nSubmitted By'],
    raw['8\nInterviewer Name'],
    raw['70\nForm Submitted By'],
    p.formSubmittedBy,
    raw.interviewer_name,
    raw.interviewerName,
    raw.formSubmittedBy,
    rpFr.formSubmittedBy
  );
  const organizationEmail = pickNonEmptyString(
    pFr.organizationEmail,
    rawFr.organizationEmail,
    raw['71\nOrganization Email'],
    p.organizationEmail,
    raw.organizationEmail,
    rpFr.organizationEmail
  );

  const normalized: any = {
    ...raw,
    _uuid: id,
    client_submission_id: id,
    remote_submission_id: id,
    uniqueId: id,
    art_number: artNumber,
    child_name: childName,
    childName,
    dob,
    calculated_age: calculatedAgeYears,
    gender,
    caregiver_name: caregiverName,
    caregiverName,
    caregiver_relationship: caregiverRelationship,
    caregiverRelationship,
    caregiverPhone,
    caregiver_phone: caregiverPhone,
    masked_aadhaar: maskedAadhaar,
    address: fullAddress,
    state,
    district,
    account_holder_name: bankAccountHolderName,
    bank_account_number: bankAccountNumber,
    ifsc_code: bankIfscCode,
    monthly_household_income: monthlyHouseholdIncome,
    primary_caregiver_occupation: primaryCaregiverOccupation,
    weight_kg: weightKg,
    height_cm: heightCm,
    bmi,
    nutrition_status: bmiCategory,
    clinical_notes: pickNonEmptyString(raw['38\nComorbidities'], remarks) || remarks,
    school_enrolled: educationStatusVal
      ? !/not in school|out of school|completed|dropped out|never enrolled/i.test(educationStatusVal)
      : (raw.school_enrolled ?? raw.schoolEnrolled ?? true),
    school_type: schoolType,
    school_grade: currentClass,
    school_grade_specify: currentClassSpecify,
    attendance_percentage:
      attendanceText === 'Regular'
        ? 90
        : pickNumericField([raw.attendance_percentage, raw.attendancePercentage], [], 75),
    school_fees: schoolFees,
    tuition_fees: tuitionFees,
    books,
    stationery,
    uniform,
    transport,
    other_expenses: otherExpenses,
    approvedAllianceIndia: approvedAllianceIndia || raw.approvedAllianceIndia || p.approvedAllianceIndia || 'Pending',
    approvalStatus:
      pickNonEmptyString(
        raw.approvalStatus,
        p.approvalStatus,
        rp.approvalStatus,
        approvedAllianceIndia === 'Approved' ? 'APPROVED' : ''
      ) || (approvedAllianceIndia === 'Approved' ? 'APPROVED' : 'PENDING'),
    isApproved: Boolean(
      raw.isApproved ||
        p.isApproved ||
        String(raw.approvalStatus || p.approvalStatus || '').toUpperCase() === 'APPROVED' ||
        approvedAllianceIndia === 'Approved'
    ),
    version,
    revision: version,
    created_at:
      raw.createdAt ||
      raw.submissionTime ||
      raw['3\nSubmission Time'] ||
      raw.created_at ||
      '',
    updated_at:
      raw.updatedAt ||
      raw['73\nLast Updated'] ||
      raw.updated_at ||
      raw.submissionTime ||
      raw.createdAt ||
      raw['3\nSubmission Time'] ||
      '',
    interviewer_name: formSubmittedBy,
    interviewerName: formSubmittedBy,
    grant_recommended: true,
    recommended_grant_amount: totalAnnualCost,
    passbook_photo_url: passbookPhotoUrl,
    aadhaar_card_photo_url: aadhaarCardPhotoUrl,
    child_photo_url: childPhotoUrl,
    fee_receipt_photo_url: feeReceiptPhotoUrl,
    marksheet_photo_url: marksheetPhotoUrl,
    signature_data_url: signatureDataUrl,
    passbookPhotoUrl,
    aadhaarCardPhotoUrl,
    childPhotoUrl,
    feeReceiptPhotoUrl,
    marksheetPhotoUrl,
    signatureDataUrl,
    hasPassbook,
    hasAadhaar,
    hasChildPhoto,
    hasFeeReceipt,
    hasMarksheet,
    hasSignature,
    caregiverConsent: {
      ...rpConsent,
      ...rawConsent,
      ...pConsent,
      caregiverName: pickNonEmptyString(pConsent.caregiverName, rawConsent.caregiverName, caregiverName, rpConsent.caregiverName),
      caregiverRelationship: pickNonEmptyString(pConsent.caregiverRelationship, rawConsent.caregiverRelationship, caregiverRelationship, rpConsent.caregiverRelationship),
      ...(signatureDataUrl ? { signatureDataUrl } : {}),
    },
    bankingAndKyc: {
      ...rpBank,
      ...rawBank,
      ...pBank,
      bankAccountHolderName,
      bankAccountNumber,
      bankIfscCode,
      bankLinkedMobileNumber,
      passbookPhotoUrl,
      aadhaarCardPhotoUrl,
      childPhotoUrl,
    },
    householdFinancial: {
      ...rpHouse,
      ...rawHouse,
      ...pHouse,
      totalFamilyMembers,
      numberOfChildrenUnder18,
      monthlyIncomeRs: monthlyHouseholdIncome,
      monthlyHouseholdIncome,
      mainSourceOfIncome: primaryCaregiverOccupation,
    },
    srName,
    ssrName,
    guardianStatus,
    artInitiationDate,
    artIdNumber,
    artMedicineType,
    cd4Count,
    hasDisability,
    disabilityType,
    disabilityCertificateStatus,
    receivingEducationSchemeBenefit,
    malnutritionSymptoms,
    demographics: {
      ...rpDemo,
      ...rawDemo,
      ...pDemo,
      artNumber,
      childName,
      dob,
      ...(dateOfFilling ? { dateOfFilling } : {}),
      calculatedAgeYears,
      gender,
      orphanStatus,
      caregiverName,
      caregiverRelationship,
      contactNumber: caregiverPhone,
      fullAddress,
      state,
      district,
      srName,
      ssrName,
      guardianStatus,
    },
    health: {
      ...rpHealth,
      ...rawHealth,
      ...pHealth,
      weightKg,
      heightCm,
      bmi,
      bmiCategory,
      haemoglobinGdl,
      otherHealthConditions,
      otherHealthConditionSpecify,
      artStatus,
      artRegistrationDate,
      artInitiationDate,
      artIdNumber,
      artMedicineType,
      cd4Count,
      vlStatus,
      vlDate,
      viralLoad,
      currentlyOnArt: pHealth.currentlyOnArt || rawHealth.currentlyOnArt || p.currentlyOnArt || raw.currentlyOnArt || undefined,
      vlCategory,
      hasDisability,
      disabilityType,
      disabilityCertificateStatus,
    },
    nutrition: {
      ...rpNut,
      ...rawNut,
      ...pNut,
      appetite,
      mealsPerDay,
      malnutritionSymptoms,
    },
    educationStatus: {
      ...rpEd,
      ...rawEd,
      ...pEd,
      educationStatus: educationStatusVal,
      educationStatusSpecify,
      schoolName,
      schoolSessionStartDate,
      schoolType,
      currentClass,
      currentClassSpecify,
      attendance: attendanceText,
      receivingEducationSchemeBenefit,
    },
    educationExpenses: {
      ...rpExp,
      ...rawExp,
      ...pExp,
      schoolFees,
      tuitionFees,
      books,
      stationery,
      uniform,
      transport,
      otherExpenses,
      totalAnnualCost,
      remarks,
      feeReceiptPhotoUrl,
      marksheetPhotoUrl,
    },
    educationSupportRequired: {
      ...rpReq,
      ...rawReq,
      ...pReq,
      requiredSchoolFees,
      requiredTuitionFees,
      requiredBooks,
      requiredStationery,
      requiredUniform,
      requiredTransport,
      requiredOtherSupport,
    },
    finalReview: {
      ...rpFr,
      ...rawFr,
      ...pFr,
      ...(approvedAllianceIndia ? { approvedAllianceIndia } : {}),
      ...(organizationName ? { organizationName } : {}),
      ...(formSubmittedBy ? { formSubmittedBy } : {}),
      ...(organizationEmail ? { organizationEmail } : {}),
    },
  };

  // Ensure internal rowNumber is strictly removed
  delete normalized.rowNumber;
  delete normalized.sheetRow;

  // Sanitize all values against raw formulas
  for (const k of Object.keys(normalized)) {
    if (typeof normalized[k] === 'string' && normalized[k].startsWith('=')) {
      normalized[k] = sanitizeValue(normalized[k]);
    }
  }

  return normalized;
}


export function extractUpstreamStatusCode(res: Response, gasData: any): number {
  if (gasData?.code === 'CONFIGURATION_ERROR') return 503;
  if (gasData?.code === 'UNAUTHORIZED') return 401;
  if (gasData?.code === 'VALIDATION_ERROR') return 422;
  if (gasData?.code === 'NOT_FOUND') return 404;
  if (gasData?.code === 'CONFLICT' || gasData?.code === 'OCC_CONFLICT' || gasData?.status === 'conflict') return 409;
  if (gasData?.code === 'RATE_LIMIT_EXCEEDED') return 429;
  if (gasData?.code === 'TIMEOUT') return 504;
  if (gasData?.code === 'UPSTREAM_UNAVAILABLE') return 502;

  const rawCode = gasData?.code;
  const numCode = typeof rawCode === 'number' ? rawCode : parseInt(String(rawCode), 10);
  if (!isNaN(numCode) && numCode >= 400 && numCode <= 599) {
    return numCode;
  }
  if (gasData?.message && /not found/i.test(gasData.message)) {
    return 404;
  }
  if (res.status >= 400 && res.status <= 599) {
    return res.status;
  }
  return 502;
}

export const OPERATIONAL_APPS_SCRIPT_DEPLOYMENT_IDS = [
  'AKfycbxbo4ErI10K505h1qMIY8HY7bo-gQU2Gw6c8NSZ3Py6aOTVAsjeK28OPsxilyHjgmTL',
] as const;

export interface UpstreamEndpointValidation {
  valid: boolean;
  code?: string;
  error?: string;
  parsedUrl?: URL;
  deploymentId?: string;
}

/**
 * Validates upstream Apps Script Web App endpoints strictly:
 * - URL must parse via new URL()
 * - Protocol must be HTTPS
 * - Host must be script.google.com
 * - Path must match /macros/s/{deploymentId}/exec
 * - Prohibits secret/key/token/auth in URL query parameters (enforces JSON-body credentials)
 * - In staging (APP_ENV === 'staging' or NEXT_PUBLIC_APP_ENV === 'staging'), rejects operational deployment IDs
 * - In production, allows operational deployment IDs
 */
export function validateUpstreamEndpoint(
  urlStr?: string,
  environment?: string
): UpstreamEndpointValidation {
  if (!urlStr || typeof urlStr !== 'string' || !urlStr.trim()) {
    return {
      valid: false,
      code: 'MISSING_ENDPOINT',
      error: 'Upstream Apps Script URL is missing or empty.',
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(urlStr.trim());
  } catch {
    return {
      valid: false,
      code: 'INVALID_URL',
      error: 'Upstream Apps Script URL is malformed.',
    };
  }

  if (parsed.protocol !== 'https:') {
    return {
      valid: false,
      code: 'INSECURE_PROTOCOL',
      error: `Upstream Apps Script endpoint must use HTTPS protocol, received: ${parsed.protocol}`,
    };
  }

  if (parsed.hostname !== 'script.google.com') {
    return {
      valid: false,
      code: 'INVALID_HOST',
      error: `Upstream Apps Script endpoint must be on script.google.com, received: ${parsed.hostname}`,
    };
  }

  const pathRegex = /^\/macros\/s\/([a-zA-Z0-9_-]+)\/exec$/;
  const match = parsed.pathname.match(pathRegex);
  if (!match) {
    return {
      valid: false,
      code: 'INVALID_PATH',
      error: `Upstream Apps Script URL path must follow /macros/s/{deploymentId}/exec format, received: ${parsed.pathname}`,
    };
  }

  const deploymentId = match[1];

  // Strictly prohibit secrets in query parameters (Authentication must remain JSON-body payload.secret)
  if (
    parsed.searchParams.has('secret') ||
    parsed.searchParams.has('key') ||
    parsed.searchParams.has('token') ||
    parsed.searchParams.has('auth') ||
    parsed.searchParams.has('webhookSecret')
  ) {
    return {
      valid: false,
      code: 'QUERY_SECRET_PROHIBITED',
      error: 'Passing secrets or credentials in URL query parameters is prohibited. Use HTTPS JSON-body payload.secret.',
    };
  }

  const env = (environment || process.env.APP_ENV || process.env.NEXT_PUBLIC_APP_ENV || '').toLowerCase().trim();

  // Destination Isolation: Staging environment MUST NOT target operational deployment ID
  if (env === 'staging') {
    if ((OPERATIONAL_APPS_SCRIPT_DEPLOYMENT_IDS as readonly string[]).includes(deploymentId)) {
      return {
        valid: false,
        code: 'OPERATIONAL_DESTINATION_REJECTED',
        error: `Staging environment rejected targeting operational Apps Script deployment ID (${deploymentId}).`,
      };
    }
  }

  return {
    valid: true,
    parsedUrl: parsed,
    deploymentId,
  };
}

class CanonicalSubmissionAdapterService {
  private supabaseAdapterInstance: any = null;
  private firestoreAdapterInstance: any = null;

  public getDataEngine(): 'sheets' | 'supabase' | 'firestore' {
    if (process.env.DATA_ENGINE === 'firestore') {
      return 'firestore';
    }
    if (process.env.DATA_ENGINE === 'supabase' || process.env.STORAGE_ENGINE === 'supabase') {
      return 'supabase';
    }
    return 'sheets';
  }

  public getStorageEngine(): 'sheets' | 'supabase' | 'firestore' {
    return this.getDataEngine();
  }

  public setSupabaseAdapter(adapter: any): void {
    this.supabaseAdapterInstance = adapter;
  }

  public async getSupabaseAdapter(): Promise<any> {
    if (!this.supabaseAdapterInstance) {
      const { SupabaseSubmissionAdapter } = await import('./supabaseSubmissionAdapter');
      this.supabaseAdapterInstance = new SupabaseSubmissionAdapter();
    }
    return this.supabaseAdapterInstance;
  }

  public setFirestoreAdapter(adapter: any): void {
    this.firestoreAdapterInstance = adapter;
  }

  public async getFirestoreAdapter(): Promise<any> {
    if (!this.firestoreAdapterInstance) {
      const { FirestoreSubmissionAdapter } = await import('./firestoreSubmissionAdapter');
      const appsScriptUrl = this.getAppsScriptUrl();
      const webhookSecret = this.getWebhookSecret();
      let gatewayClient: any = undefined;
      if (this.isConfigured() && appsScriptUrl) {
        gatewayClient = {
          callGateway: async (payload: Record<string, any>) => {
            const res = await fetch(appsScriptUrl, {
              method: 'POST',
              cache: 'no-store',
              headers: {
                'Content-Type': 'application/json',
                ...(webhookSecret ? { 'X-Webhook-Secret': webhookSecret } : {}),
              },
              body: JSON.stringify({ ...payload, secret: webhookSecret }),
            });
            const gasData = await res.json().catch(() => ({}));
            return {
              status: gasData.status || (res.ok ? 'success' : 'error'),
              statusCode: res.status,
              resolvedRow: gasData.resolvedRow || gasData.rowNumber,
              currentVersion: gasData.currentVersion,
              message: gasData.message,
            };
          },
        };
      }
      this.firestoreAdapterInstance = new FirestoreSubmissionAdapter({
        gatewayClient,
      });
    }
    return this.firestoreAdapterInstance;
  }

  public triggerBestEffortMirrorDrain(): void {
    const drainFn = async () => {
      try {
        const adapter = await this.getSupabaseAdapter();
        const appsScriptUrl = this.getAppsScriptUrl();
        const webhookSecret = this.getWebhookSecret();
        if (!appsScriptUrl || !this.isConfigured()) return;

        const { SheetsMirrorWorker } = await import('./sheetsMirrorWorker');
        const gatewayClient = {
          callGateway: async (payload: Record<string, any>) => {
            const res = await fetch(appsScriptUrl, {
              method: 'POST',
              cache: 'no-store',
              headers: {
                'Content-Type': 'application/json',
                ...(webhookSecret ? { 'X-Webhook-Secret': webhookSecret } : {}),
              },
              body: JSON.stringify({ ...payload, secret: webhookSecret }),
            });
            const gasData = await res.json().catch(() => ({}));
            return {
              status: gasData.status || (res.ok ? 'success' : 'error'),
              statusCode: res.status,
              resolvedRow: gasData.resolvedRow || gasData.rowNumber,
              currentVersion: gasData.currentVersion,
              message: gasData.message,
            };
          },
        };

        const mirrorRepo = adapter.getMirrorRepo ? adapter.getMirrorRepo() : null;
        if (!mirrorRepo) return;

        const worker = new SheetsMirrorWorker(mirrorRepo, gatewayClient as any, {
          workerId: `post-commit-drain-${Date.now().toString(36)}`,
          leaseDurationMs: 60000,
        });

        await worker.drainQueue(5);
      } catch (drainErr) {
        console.warn('Best-effort mirror drain exception (outbox retains jobs):', drainErr);
      }
    };

    if (typeof (globalThis as any).waitUntil === 'function') {
      (globalThis as any).waitUntil(drainFn());
    } else {
      setImmediate(() => {
        drainFn().catch((err) => console.warn('setImmediate drain error:', err));
      });
    }
  }

  /**
   * Best-effort Firestore mirror drain.
   * Triggers after successful POST /api/submissions when DATA_ENGINE=firestore.
   * Replays up to 10 PENDING_SHEET_SYNC records once the gateway URL is configured.
   * Fire-and-forget: never throws; failures are logged but do not affect the response.
   */
  public triggerBestEffortFirestoreMirrorDrain(): void {
    const drainFn = async () => {
      try {
        const firestoreAdapter = await this.getFirestoreAdapter();
        if (!firestoreAdapter) return;
        const appsScriptUrl = this.getAppsScriptUrl();
        if (!appsScriptUrl || !this.isConfigured()) {
          // Gateway not yet configured — records stay in PENDING_SHEET_SYNC; will drain on next submission.
          return;
        }
        const summary = await firestoreAdapter.drainSheetsMirrorRetryQueue(10);
        if (summary && (summary.processed > 0 || summary.succeeded > 0)) {
          console.info(`[MIRROR_DRAIN] Firestore drain complete: processed=${summary.processed}, succeeded=${summary.succeeded}, failed=${summary.failed}`);
        }
      } catch (drainErr) {
        console.warn('[MIRROR_DRAIN] Best-effort Firestore mirror drain exception (records remain pending):', drainErr);
      }
    };

    if (typeof (globalThis as any).waitUntil === 'function') {
      (globalThis as any).waitUntil(drainFn());
    } else {
      setImmediate(() => {
        drainFn().catch((err) => console.warn('[MIRROR_DRAIN] setImmediate Firestore drain error:', err));
      });
    }
  }

  public getAppsScriptUrl(): string | undefined {
    const env = (process.env.APP_ENV || process.env.NEXT_PUBLIC_APP_ENV || '').toLowerCase().trim();
    const stagingUrl = (process.env.STAGING_APPS_SCRIPT_URL || '').trim();
    if (env === 'staging' && process.env.VERCEL_ENV !== 'production' && stagingUrl) {
      return stagingUrl;
    }
    return (
      process.env.APPS_SCRIPT_URL ||
      process.env.APPS_SCRIPT_WEBAPP_URL ||
      process.env.APPS_SCRIPT_WEBHOOK_URL ||
      process.env.STAGING_APPS_SCRIPT_URL ||
      undefined
    );
  }

  public getWebhookSecret(): string | undefined {
    return (
      process.env.WEBHOOK_SECRET ||
      process.env.APPS_SCRIPT_WEBHOOK_SECRET ||
      process.env.WEBHOOK_SHARED_SECRET ||
      undefined
    );
  }

  public isConfigured(): boolean {
    // Under test or local development environments, require E2E_STAGING_ENABLED=true
    // before attempting outbound Google Apps Script calls. This strictly enforces
    // Safety Rule 4 & 5 and protects the operational spreadsheet from test mutations.
    if (
      process.env.E2E_STAGING_ENABLED !== 'true' &&
      (process.env.NODE_ENV === 'test' ||
        process.env.NEXT_PUBLIC_APP_ENV === 'development' ||
        process.env.E2E_ALLOW_LOCAL_MOCK === 'true')
    ) {
      return false;
    }
    const url = this.getAppsScriptUrl();
    const env = process.env.APP_ENV || process.env.NEXT_PUBLIC_APP_ENV;
    const validation = validateUpstreamEndpoint(url, env);
    return validation.valid;
  }

  public isProductionOrStaging(): boolean {
    if (
      process.env.E2E_ALLOW_LOCAL_MOCK === 'true' ||
      process.env.NEXT_PUBLIC_APP_ENV === 'development' ||
      process.env.NEXT_PUBLIC_APP_ENV === 'test'
    ) {
      return false;
    }
    return (
      process.env.NODE_ENV === 'production' ||
      process.env.RENDER === 'true' ||
      process.env.APP_ENV === 'staging' ||
      process.env.APP_ENV === 'production' ||
      process.env.NEXT_PUBLIC_APP_ENV === 'staging' ||
      process.env.NEXT_PUBLIC_APP_ENV === 'production'
    );
  }

  public checkConfiguration(operationType: 'read' | 'write' = 'write'): { valid: boolean; errorResponse?: CanonicalSubmissionResult } {
    const url = this.getAppsScriptUrl();
    const env = process.env.APP_ENV || process.env.NEXT_PUBLIC_APP_ENV;
    const endpointValidation = validateUpstreamEndpoint(url, env);
    const hasSecret = Boolean(this.getWebhookSecret());

    // In production or staging, fail-closed immediately if unconfigured or destination invalid
    if (this.isProductionOrStaging()) {
      if (!endpointValidation.valid || !hasSecret) {
        let errorCode = 'CONFIGURATION_ERROR';
        if (endpointValidation.code === 'OPERATIONAL_DESTINATION_REJECTED') {
          errorCode = 'OPERATIONAL_DESTINATION_REJECTED';
        } else if (endpointValidation.code === 'QUERY_SECRET_PROHIBITED') {
          errorCode = 'QUERY_SECRET_PROHIBITED';
        }

        const errorMessage = !endpointValidation.valid
          ? `Central Google Sheets bridge destination error: ${endpointValidation.error}`
          : 'Central Google Sheets bridge (WEBHOOK_SECRET) is not configured. Requests fail-closed for data safety.';

        return {
          valid: false,
          errorResponse: {
            status: 'error',
            statusCode: 503,
            code: errorCode,
            message: errorMessage,
          },
        };
      }
    }

    // In test or local environments, if outbound staging is active, still enforce destination safety
    if (process.env.E2E_STAGING_ENABLED === 'true') {
      if (!endpointValidation.valid || !hasSecret) {
        let errorCode = 'CONFIGURATION_ERROR';
        if (endpointValidation.code === 'OPERATIONAL_DESTINATION_REJECTED') {
          errorCode = 'OPERATIONAL_DESTINATION_REJECTED';
        } else if (endpointValidation.code === 'QUERY_SECRET_PROHIBITED') {
          errorCode = 'QUERY_SECRET_PROHIBITED';
        }

        return {
          valid: false,
          errorResponse: {
            status: 'error',
            statusCode: 503,
            code: errorCode,
            message: endpointValidation.error || 'Outbound staging configuration is invalid.',
          },
        };
      }
    }

    // In local dev/test, mock store is permitted
    return { valid: true };
  }

  /**
   * CANONICAL CREATE
   */
  async createSubmission(input: CanonicalCreateInput): Promise<CanonicalSubmissionResult> {
    if (this.getDataEngine() === 'firestore') {
      const adapter = await this.getFirestoreAdapter();
      return await adapter.createSubmission(input);
    }

    if (this.getStorageEngine() === 'supabase') {
      const adapter = await this.getSupabaseAdapter();
      const createRes = await adapter.createSubmission(input);
      if (createRes.status === 'success') {
        this.triggerBestEffortMirrorDrain();
      }
      return createRes;
    }

    const configCheck = this.checkConfiguration('write');
    if (!configCheck.valid && configCheck.errorResponse) {
      return configCheck.errorResponse;
    }

    const appsScriptUrl = this.getAppsScriptUrl();
    const webhookSecret = this.getWebhookSecret();

    if (this.isConfigured() && appsScriptUrl) {
      try {
        const res = await fetch(appsScriptUrl, {
          method: 'POST',
          cache: 'no-store',
          headers: {
            'Content-Type': 'application/json',
            'X-Idempotency-Key': input.idempotencyKey,
            ...(webhookSecret ? { 'X-Webhook-Secret': webhookSecret } : {}),
          },
          body: JSON.stringify({
            action: 'create',
            idempotencyKey: input.idempotencyKey,
            requestId: input.requestId,
            secret: webhookSecret,
            ...input.payload,
          }),
        });

        const gasData = await res.json().catch(() => ({}));
        if (!res.ok || gasData.status === 'error') {
          const upstreamCode = extractUpstreamStatusCode(res, gasData);
          return {
            status: 'error',
            statusCode: upstreamCode,
            code: gasData.code || 'UPSTREAM_FAILURE',
            message: gasData.message || `Google Sheets backend returned error (${upstreamCode})`,
            requestId: input.requestId,
          };
        }

        return {
          status: 'success',
          statusCode: gasData.isDuplicate ? 200 : 201,
          acknowledged: true,
          submissionStatus: gasData.submissionStatus || 'ACCEPTED',
          assetStatus: gasData.assetStatus || 'NOT_REQUIRED',
          assetOperationSummary: gasData.assetOperationSummary,
          remoteSubmissionId: gasData.remoteSubmissionId || gasData.uniqueId,
          uniqueId: gasData.uniqueId || gasData.remoteSubmissionId,
          version: gasData.version || gasData.revisionNumber || 1,
          revisionNumber: gasData.revisionNumber || gasData.version || 1,
          updatedAt: gasData.updatedAt || new Date().toISOString(),
          isDuplicate: !!gasData.isDuplicate,
          requestId: input.requestId,
          data: gasData,
        };
      } catch (err: any) {
        console.error('Canonical CREATE fetch exception:', err?.message || err);
        return {
          status: 'error',
          statusCode: 504,
          code: 'GATEWAY_TIMEOUT',
          message: 'Unable to reach central Google Sheets bridge. Item remains safely queued in outbox.',
          requestId: input.requestId,
        };
      }
    }

    // Local / Dev Mock Store Execution
    const mockRes = MockSheetStore.createRecord(input.payload, input.idempotencyKey, input.requestId);
    return {
      status: 'success',
      statusCode: mockRes.isDuplicate ? 200 : 201,
      acknowledged: true,
      submissionStatus: mockRes.submissionStatus || 'ACCEPTED',
      assetStatus: mockRes.assetStatus || 'NOT_REQUIRED',
      assetOperationSummary: mockRes.assetOperationSummary,
      remoteSubmissionId: mockRes.remoteSubmissionId,
      uniqueId: (mockRes as any).uniqueId || mockRes.remoteSubmissionId,
      version: mockRes.version,
      revisionNumber: mockRes.version,
      updatedAt: mockRes.updatedAt,
      isDuplicate: mockRes.isDuplicate,
      requestId: input.requestId,
      data: mockRes,
    };
  }

  /**
   * CANONICAL UPDATE (OCC)
   */
  async updateSubmission(input: CanonicalUpdateInput): Promise<CanonicalSubmissionResult> {
    if (this.getDataEngine() === 'firestore') {
      const adapter = await this.getFirestoreAdapter();
      return await adapter.updateSubmission(input);
    }

    if (this.getStorageEngine() === 'supabase') {
      const adapter = await this.getSupabaseAdapter();
      const updateRes = await adapter.updateSubmission(input);
      if (updateRes.status === 'success') {
        this.triggerBestEffortMirrorDrain();
        return {
          ...updateRes,
          syncStatus: 'PENDING_SHEET_SYNC',
          sheetSyncCompleted: false,
        };
      }
      return updateRes;
    }

    const configCheck = this.checkConfiguration('write');
    if (!configCheck.valid && configCheck.errorResponse) {
      return configCheck.errorResponse;
    }

    const appsScriptUrl = this.getAppsScriptUrl();
    const webhookSecret = this.getWebhookSecret();

    if (this.isConfigured() && appsScriptUrl) {
      try {
        const res = await fetch(appsScriptUrl, {
          method: 'POST',
          cache: 'no-store',
          headers: {
            'Content-Type': 'application/json',
            'X-Idempotency-Key': input.idempotencyKey || `update-${input.submissionId}-${input.expectedVersion || 1}`,
            ...(webhookSecret ? { 'X-Webhook-Secret': webhookSecret } : {}),
          },
          body: JSON.stringify({
            action: 'update',
            submissionId: input.submissionId,
            uniqueId: input.submissionId,
            expectedVersion: input.expectedVersion,
            expectedRevision: input.expectedVersion,
            idempotencyKey: input.idempotencyKey,
            patch: input.patch,
            data: input.patch,
            secret: webhookSecret,
            requestId: input.requestId,
          }),
        });

        const gasData = await res.json().catch(() => ({}));

        // Handle OCC Conflict
        if (gasData.code === 'OCC_CONFLICT' || gasData.status === 'conflict' || res.status === 409) {
          return {
            status: 'conflict',
            statusCode: 409,
            code: 'OCC_CONFLICT',
            message: gasData.message || 'Concurrent modification conflict: record was modified by another user.',
            currentVersion: gasData.currentVersion || gasData.currentRevision,
            expectedVersion: input.expectedVersion,
            requestId: input.requestId,
          };
        }

        if (!res.ok || gasData.status === 'error') {
          const upstreamCode = extractUpstreamStatusCode(res, gasData);
          return {
            status: 'error',
            statusCode: upstreamCode,
            code: gasData.code || (upstreamCode === 404 ? 'NOT_FOUND' : 'UPSTREAM_FAILURE'),
            message: gasData.message || `Google Sheets backend returned update error (${upstreamCode})`,
            requestId: input.requestId,
          };
        }

        return {
          status: 'success',
          statusCode: 200,
          acknowledged: true,
          remoteSubmissionId: gasData.remoteSubmissionId || input.submissionId,
          uniqueId: gasData.uniqueId || input.submissionId,
          version: gasData.version || gasData.revisionNumber,
          revisionNumber: gasData.revisionNumber || gasData.version,
          updatedAt: gasData.updatedAt || new Date().toISOString(),
          isDuplicate: !!gasData.isDuplicate,
          syncStatus: 'SYNCED',
          sheetSyncCompleted: true,
          requestId: input.requestId,
          data: gasData,
        };
      } catch (err: any) {
        console.error('Canonical UPDATE fetch exception:', err?.message || err);
        return {
          status: 'error',
          statusCode: 504,
          code: 'GATEWAY_TIMEOUT',
          message: 'Unable to reach central Google Sheets bridge for update. Retained in outbox.',
          requestId: input.requestId,
        };
      }
    }

    // Local / Dev Mock Store Execution
    const mockRes = MockSheetStore.updateRecord(input.submissionId, input.patch, 'Field Worker', input.requestId);
    if ('notFound' in mockRes) {
      return {
        status: 'error',
        statusCode: 404,
        code: 'NOT_FOUND',
        message: `Record ${input.submissionId} not found`,
        requestId: input.requestId,
      };
    }

    if ('conflict' in mockRes) {
      return {
        status: 'conflict',
        statusCode: 409,
        code: 'OCC_CONFLICT',
        message: 'The record has been updated by another field worker. Please refresh before saving.',
        currentVersion: mockRes.currentVersion,
        expectedVersion: mockRes.expectedVersion,
        requestId: input.requestId,
      };
    }

    return {
      status: 'success',
      statusCode: 200,
      acknowledged: true,
      remoteSubmissionId: mockRes.record.remote_submission_id,
      uniqueId: mockRes.record.client_submission_id,
      version: mockRes.version,
      revisionNumber: mockRes.version,
      rowVersion: mockRes.record.rowVersion,
      rowHash: mockRes.record.rowHash,
      updatedAt: mockRes.record.updated_at,
      requestId: input.requestId,
      data: mockRes.record,
    };
  }

  /**
   * CANONICAL GET (READ)
   */
  async getSubmission(
    submissionId: string,
    role: UserRole = 'caseworker',
    options?: CanonicalGetSubmissionOptions
  ): Promise<CanonicalSubmissionResult> {
    if (this.getDataEngine() === 'firestore') {
      const adapter = await this.getFirestoreAdapter();
      const raw = await adapter.getSubmission(submissionId, role, options);
      if (!raw) {
        return {
          status: 'error',
          statusCode: 404,
          code: 'NOT_FOUND',
          message: `Submission ${submissionId} not found in Firestore.`,
        };
      }
      const resolvedState =
        canonicalizeStateName(
          raw.state || raw.payload?.demographics?.state || raw.payload?.state || ''
        ) ||
        raw.state ||
        raw.payload?.demographics?.state ||
        raw.payload?.state;
      const resolvedDistrict =
        raw.district || raw.payload?.demographics?.district || raw.payload?.district;
      const merged = raw.payload
        ? {
            ...raw.payload,
            id: raw.id,
            remote_submission_id: raw.id,
            remoteSubmissionId: raw.id,
            uniqueId: raw.uniqueId || raw.id,
            version: raw.version || 1,
            revisionNumber: raw.revisionNumber || 1,
            ...(raw.submittedBy !== undefined ? { submittedBy: raw.submittedBy } : {}),
            ...(raw.interviewerName !== undefined ? { interviewerName: raw.interviewerName } : {}),
            ...(raw.attachments !== undefined ? { attachments: raw.attachments } : {}),
            ...(raw.assetHistory !== undefined ? { assetHistory: raw.assetHistory } : {}),
            ...(raw.authorId !== undefined ? { authorId: raw.authorId } : {}),
            ...(raw.submittedByWorkerId !== undefined ? { submittedByWorkerId: raw.submittedByWorkerId } : {}),
            ...(raw.authorIdentifier !== undefined ? { authorIdentifier: raw.authorIdentifier } : {}),
            ...(raw.userId !== undefined ? { userId: raw.userId } : {}),
            ...(resolvedState !== undefined && resolvedState !== '' ? { state: resolvedState } : {}),
            ...(resolvedDistrict !== undefined && resolvedDistrict !== '' ? { district: resolvedDistrict } : {}),
            ...(raw.isApproved !== undefined ? { isApproved: raw.isApproved } : {}),
            ...(raw.approvedAllianceIndia !== undefined ? { approvedAllianceIndia: raw.approvedAllianceIndia } : {}),
            ...(raw.approvalStatus !== undefined ? { approvalStatus: raw.approvalStatus } : {}),
            ...(raw.status !== undefined ? { status: raw.status } : {}),
            ...(raw.submissionTime !== undefined ? { submissionTime: raw.submissionTime } : {}),
            ...(raw.createdAt !== undefined ? { createdAt: raw.createdAt } : {}),
            ...(raw.updatedAt !== undefined ? { updatedAt: raw.updatedAt } : {}),
            ...(raw.passbookPhotoUrl !== undefined ? { passbookPhotoUrl: raw.passbookPhotoUrl } : {}),
            ...(raw.aadhaarCardPhotoUrl !== undefined ? { aadhaarCardPhotoUrl: raw.aadhaarCardPhotoUrl } : {}),
            ...(raw.childPhotoUrl !== undefined ? { childPhotoUrl: raw.childPhotoUrl } : {}),
            ...(raw.feeReceiptPhotoUrl !== undefined ? { feeReceiptPhotoUrl: raw.feeReceiptPhotoUrl } : {}),
            ...(raw.marksheetPhotoUrl !== undefined ? { marksheetPhotoUrl: raw.marksheetPhotoUrl } : {}),
            ...(raw.signatureDataUrl !== undefined ? { signatureDataUrl: raw.signatureDataUrl } : {}),
            ...(raw.signatureUrl !== undefined ? { signatureUrl: raw.signatureUrl } : {}),
            ...(typeof raw.hasPassbook === 'boolean' ? { hasPassbook: raw.hasPassbook } : {}),
            ...(typeof raw.hasAadhaar === 'boolean' ? { hasAadhaar: raw.hasAadhaar } : {}),
            ...(typeof raw.hasChildPhoto === 'boolean' ? { hasChildPhoto: raw.hasChildPhoto } : {}),
            ...(typeof raw.hasFeeReceipt === 'boolean' ? { hasFeeReceipt: raw.hasFeeReceipt } : {}),
            ...(typeof raw.hasMarksheet === 'boolean' ? { hasMarksheet: raw.hasMarksheet } : {}),
            ...(typeof raw.hasSignature === 'boolean' ? { hasSignature: raw.hasSignature } : {}),
            ...(raw.deletedAt !== undefined ? { deletedAt: raw.deletedAt } : {}),
            ...(raw.deletedBy !== undefined ? { deletedBy: raw.deletedBy } : {}),
            ...(raw.deleteReason !== undefined ? { deleteReason: raw.deleteReason } : {}),
            ...(raw.isDeleted !== undefined ? { isDeleted: raw.isDeleted } : {}),
            ...(raw.financeSummary !== undefined ? { financeSummary: raw.financeSummary } : {}),
          }
        : raw;

      const normalized = options?.includeRawStorageRefs
        ? merged
        : normalizeSubmissionData(merged, raw.id, raw.version || 1);
      if (!options?.includeRawStorageRefs && normalized && typeof normalized === 'object') {
        normalized.id = raw.id;
        normalized.remote_submission_id = raw.id;
        normalized.remoteSubmissionId = raw.id;
        normalized.uniqueId = raw.uniqueId || raw.id;
        if (resolvedState !== undefined && resolvedState !== '') normalized.state = resolvedState;
        if (resolvedDistrict !== undefined && resolvedDistrict !== '') normalized.district = resolvedDistrict;
      }

      const authorised = filterAuthorisedRecord(normalized, role, {
        includeRawStorageRefs: options?.includeRawStorageRefs,
      });

      return {
        status: 'success',
        statusCode: 200,
        data: authorised,
        remoteSubmissionId: raw.id,
        uniqueId: raw.uniqueId || raw.id,
        version: raw.version || 1,
        revisionNumber: raw.revisionNumber || 1,
        rowVersion: raw.rowVersion,
        rowHash: raw.rowHash,
        submissionStatus: raw.status || 'SUBMITTED',
      };
    }

    if (this.getStorageEngine() === 'supabase') {
      const adapter = await this.getSupabaseAdapter();
      const res = await adapter.getSubmission(submissionId, role);
      if (res.status === 'success') {
        return res;
      }
      // If record is not found in Supabase, fall back to Google Sheets for pre-migration compatibility
      if (res.code !== 'NOT_FOUND') {
        return res;
      }
    }

    const configCheck = this.checkConfiguration('read');
    if (!configCheck.valid && configCheck.errorResponse) {
      return configCheck.errorResponse;
    }

    const appsScriptUrl = this.getAppsScriptUrl();
    const webhookSecret = this.getWebhookSecret();

    if (this.isConfigured() && appsScriptUrl) {
      try {
        const res = await fetch(appsScriptUrl, {
          method: 'POST',
          cache: 'no-store',
          headers: {
            'Content-Type': 'application/json',
            ...(webhookSecret ? { 'X-Webhook-Secret': webhookSecret } : {}),
          },
          body: JSON.stringify({
            action: 'read',
            submissionId,
            uniqueId: submissionId,
            secret: webhookSecret,
            role,
          }),
        });

        const gasData = await res.json().catch(() => ({}));
        if (!res.ok || gasData.status === 'error') {
          const upstreamCode = extractUpstreamStatusCode(res, gasData);
          return {
            status: 'error',
            statusCode: upstreamCode,
            code: gasData.code || (upstreamCode === 404 ? 'NOT_FOUND' : 'UPSTREAM_FAILURE'),
            message: gasData.message || 'Record not found on central bridge',
          };
        }

        const normalized = normalizeSubmissionData(gasData.data, submissionId, gasData.revisionNumber || gasData.version || 1);
        const authorised = filterAuthorisedRecord(normalized, role, {
          includeRawStorageRefs: options?.includeRawStorageRefs,
        });

        return {
          status: 'success',
          statusCode: 200,
          data: authorised,
          remoteSubmissionId: gasData.uniqueId || submissionId,
          uniqueId: gasData.uniqueId || submissionId,
          version: gasData.revisionNumber || gasData.version || 1,
        };
      } catch (err: any) {
        console.error('Canonical GET fetch exception:', err?.message || err);
        return {
          status: 'error',
          statusCode: 502,
          code: 'UPSTREAM_GATEWAY_ERROR',
          message: 'Central Sheets bridge unreachable',
        };
      }
    }

    const record = MockSheetStore.findRecord(submissionId, options?.includeDeleted);
    if (!record) {
      return {
        status: 'error',
        statusCode: 404,
        code: 'NOT_FOUND',
        message: `Submission ${submissionId} not found`,
      };
    }

    const raw = (record.raw_payload as any) || {};
    const normalized = normalizeSubmissionData({ ...raw, ...record }, submissionId, record.version);
    const authorised = filterAuthorisedRecord(normalized, role, {
      includeRawStorageRefs: options?.includeRawStorageRefs,
    });

    return {
      status: 'success',
      statusCode: 200,
      data: authorised,
      remoteSubmissionId: submissionId,
      version: record.version,
    };
  }

  /**
   * CANONICAL LIST
   */
  async listSubmissions(params: CanonicalListParams): Promise<CanonicalSubmissionResult> {
    if (this.getDataEngine() === 'firestore') {
      const adapter = await this.getFirestoreAdapter();
      const res = await adapter.listSubmissions(params);
      const callerRole: UserRole = params.role || 'caseworker';
      const sanitizedItems = (res.items || []).map((raw: any, idx: number) => {
        const merged = raw?.payload
          ? {
              ...raw.payload,
              id: raw.id,
              remote_submission_id: raw.id,
              remoteSubmissionId: raw.id,
              uniqueId: raw.uniqueId || raw.id,
              version: raw.version || 1,
              revisionNumber: raw.revisionNumber || 1,
              ...(raw.attachments !== undefined ? { attachments: raw.attachments } : {}),
              ...(raw.authorId !== undefined ? { authorId: raw.authorId } : {}),
              ...(raw.submittedByWorkerId !== undefined ? { submittedByWorkerId: raw.submittedByWorkerId } : {}),
              ...(raw.authorIdentifier !== undefined ? { authorIdentifier: raw.authorIdentifier } : {}),
              ...(raw.userId !== undefined ? { userId: raw.userId } : {}),
              ...(raw.state !== undefined ? { state: raw.state } : {}),
              ...(raw.district !== undefined ? { district: raw.district } : {}),
              ...(raw.passbookPhotoUrl ? { passbookPhotoUrl: raw.passbookPhotoUrl } : {}),
              ...(raw.aadhaarCardPhotoUrl ? { aadhaarCardPhotoUrl: raw.aadhaarCardPhotoUrl } : {}),
              ...(raw.childPhotoUrl ? { childPhotoUrl: raw.childPhotoUrl } : {}),
              ...(raw.feeReceiptPhotoUrl ? { feeReceiptPhotoUrl: raw.feeReceiptPhotoUrl } : {}),
              ...(raw.marksheetPhotoUrl ? { marksheetPhotoUrl: raw.marksheetPhotoUrl } : {}),
              ...(raw.signatureDataUrl ? { signatureDataUrl: raw.signatureDataUrl } : {}),
              ...(raw.approvalStatus !== undefined ? { approvalStatus: raw.approvalStatus } : {}),
              ...(raw.approvedAllianceIndia !== undefined ? { approvedAllianceIndia: raw.approvedAllianceIndia } : {}),
              ...(raw.isApproved !== undefined ? { isApproved: raw.isApproved } : {}),
              ...(raw.approvedAt !== undefined ? { approvedAt: raw.approvedAt } : {}),
              ...(raw.approvedBy !== undefined ? { approvedBy: raw.approvedBy } : {}),
              ...(raw.approvalDate !== undefined ? { approvalDate: raw.approvalDate } : {}),
              ...(raw.hasChildPhoto !== undefined ? { hasChildPhoto: raw.hasChildPhoto } : {}),
              ...(raw.hasAadhaar !== undefined ? { hasAadhaar: raw.hasAadhaar } : {}),
              ...(raw.hasPassbook !== undefined ? { hasPassbook: raw.hasPassbook } : {}),
              ...(raw.hasFeeReceipt !== undefined ? { hasFeeReceipt: raw.hasFeeReceipt } : {}),
              ...(raw.hasMarksheet !== undefined ? { hasMarksheet: raw.hasMarksheet } : {}),
              ...(raw.hasSignature !== undefined ? { hasSignature: raw.hasSignature } : {}),
              ...(raw.updatedAt !== undefined ? { updatedAt: raw.updatedAt } : {}),
              ...(raw.status !== undefined ? { status: raw.status } : {}),
              ...(raw.submissionTime !== undefined ? { submissionTime: raw.submissionTime } : {}),
              ...(raw.financeSummary !== undefined ? { financeSummary: raw.financeSummary } : {}),
            }
          : raw;
        const normalized = normalizeSubmissionData(
          merged,
          raw?.id || raw?.uniqueId || `FS-${idx + 1}`,
          raw?.version || raw?.revisionNumber || 1
        );
        if (normalized && raw?.id) {
          normalized.id = raw.id;
          normalized.remote_submission_id = raw.id;
          normalized.remoteSubmissionId = raw.id;
          normalized.uniqueId = raw.uniqueId || raw.id;
        }
        return filterAuthorisedRecord(normalized, callerRole);
      });
      return {
        status: 'success',
        statusCode: 200,
        data: sanitizedItems,
        pagination: {
          totalCount: res.totalCount,
          hasMore: res.hasMore,
          nextCursor: res.nextCursor,
        },
      };
    }

    if (this.getStorageEngine() === 'supabase') {
      const adapter = await this.getSupabaseAdapter();
      return await adapter.listSubmissions(params);
    }

    const configCheck = this.checkConfiguration('read');
    if (!configCheck.valid && configCheck.errorResponse) {
      return configCheck.errorResponse;
    }

    const appsScriptUrl = this.getAppsScriptUrl();
    const webhookSecret = this.getWebhookSecret();

    if (this.isConfigured() && appsScriptUrl) {
      try {
        const res = await fetch(appsScriptUrl, {
          method: 'POST',
          cache: 'no-store',
          headers: {
            'Content-Type': 'application/json',
            ...(webhookSecret ? { 'X-Webhook-Secret': webhookSecret } : {}),
          },
          body: JSON.stringify({
            action: 'list',
            cursor: params.cursor,
            limit: params.limit,
            status: params.status,
            updatedAfter: params.updatedAfter,
            state: params.state,
            district: params.district,
            secret: webhookSecret,
          }),
        });

        const gasData = await res.json().catch(() => ({}));
        if (!res.ok || gasData.status === 'error') {
          const upstreamCode = extractUpstreamStatusCode(res, gasData);
          // Empty list or NOT_FOUND from central bridge is a valid empty collection (200), never 404
          if (upstreamCode === 404 || gasData?.code === 'NOT_FOUND' || (gasData?.message && /not found/i.test(gasData.message))) {
            return {
              status: 'success',
              statusCode: 200,
              data: {
                records: [],
                total: 0,
                nextCursor: null,
                sourceUpdatedAt: new Date().toISOString(),
              },
              pagination: {
                nextCursor: null,
                hasMore: false,
                totalCount: 0,
              },
            };
          }

          // If upstream returns 400 (e.g. Unsupported action: list), that represents an
          // upstream bridge capability limitation (502), not an invalid client request from the PWA.
          const isUpstreamCapabilityIssue = upstreamCode === 400;
          return {
            status: 'error',
            statusCode: isUpstreamCapabilityIssue ? 502 : upstreamCode,
            code: isUpstreamCapabilityIssue ? 'UPSTREAM_UNAVAILABLE' : (gasData.code || 'UPSTREAM_FAILURE'),
            message: gasData.message || 'Failed to list records from central bridge',
          };
        }

        const rawList = Array.isArray(gasData.data) ? gasData.data : [];
        const normalizedList = rawList.map((item: any, idx: number) =>
          normalizeSubmissionData(
            item,
            item['1\nUnique ID'] || item.uniqueId || item['42\nART ID Number'] || item.art_number || `BEN-SYN-${idx + 1}`,
            parseInt(item['2\nRevision Number'] || item.revisionNumber || item.version || '1', 10)
          )
        );

        const totalCount = gasData.total ?? normalizedList.length;
        return {
          status: 'success',
          statusCode: 200,
          data: {
            records: normalizedList,
            total: totalCount,
            nextCursor: gasData.cursor || null,
            sourceUpdatedAt: new Date().toISOString(),
          },
          pagination: {
            nextCursor: gasData.cursor || null,
            hasMore: !!gasData.hasMore,
            totalCount,
          },
        };
      } catch (err: any) {
        console.error('Canonical LIST fetch exception:', err?.message || err);
        return {
          status: 'error',
          statusCode: 502,
          code: 'UPSTREAM_GATEWAY_ERROR',
          message: 'Failed to contact central Google Sheets bridge',
        };
      }
    }

    if (MockSheetStore.recordCount() === 0 && !MockSheetStore.isExplicitlyCleared()) {
      MockSheetStore.seedDefaultRecords();
    }
    const mockResult = MockSheetStore.listRecords(params);
    const normalizedList = mockResult.records.map((item: any, idx: number) =>
      normalizeSubmissionData(
        item,
        item['1\nUnique ID'] || item.uniqueId || item.remote_submission_id || item.client_submission_id || `BEN-SYN-${idx + 1}`,
        item['2\nRevision Number'] || item.version || 1
      )
    );

    return {
      status: 'success',
      statusCode: 200,
      data: {
        records: normalizedList,
        total: mockResult.totalCount,
        nextCursor: mockResult.nextCursor,
        sourceUpdatedAt: new Date().toISOString(),
      },
      pagination: {
        nextCursor: mockResult.nextCursor,
        hasMore: mockResult.hasMore,
        totalCount: mockResult.totalCount,
      },
    };
  }

  /**
   * CANONICAL ASSET UPDATE
   */
  async updateAsset(input: {
    submissionId: string;
    docType: string;
    fileData: string;
    documentOperationId?: string;
    expectedVersion?: number;
    expectedCurrentCellStateHash?: string;
    requestId: string;
  }): Promise<CanonicalSubmissionResult> {
    if (this.getDataEngine() === 'firestore') {
      const adapter = await this.getFirestoreAdapter();
      return await adapter.updateAsset(input);
    }

    if (this.getStorageEngine() === 'supabase') {
      const adapter = await this.getSupabaseAdapter();
      if (typeof adapter.updateAsset === 'function') {
        const appsScriptUrl = this.getAppsScriptUrl();
        const webhookSecret = this.getWebhookSecret();
        let gatewayClient: any = undefined;
        if (this.isConfigured() && appsScriptUrl) {
          gatewayClient = {
            callGateway: async (payload: Record<string, any>) => {
              const res = await fetch(appsScriptUrl, {
                method: 'POST',
                cache: 'no-store',
                headers: {
                  'Content-Type': 'application/json',
                  ...(webhookSecret ? { 'X-Webhook-Secret': webhookSecret } : {}),
                },
                body: JSON.stringify({ ...payload, secret: webhookSecret }),
              });
              const gasData = await res.json().catch(() => ({}));
              return {
                status: gasData.status || (res.ok ? 'success' : 'error'),
                statusCode: res.status,
                resolvedRow: gasData.resolvedRow || gasData.rowNumber,
                currentVersion: gasData.currentVersion,
                message: gasData.message,
              };
            },
          };
        }
        return await adapter.updateAsset(input, undefined, gatewayClient);
      }
    }
    const configCheck = this.checkConfiguration('write');
    if (!configCheck.valid && configCheck.errorResponse) {
      return configCheck.errorResponse;
    }

    const appsScriptUrl = this.getAppsScriptUrl();
    const webhookSecret = this.getWebhookSecret();

    if (this.isConfigured() && appsScriptUrl) {
      try {
        const res = await fetch(appsScriptUrl, {
          method: 'POST',
          cache: 'no-store',
          headers: {
            'Content-Type': 'application/json',
            ...(webhookSecret ? { 'X-Webhook-Secret': webhookSecret } : {}),
          },
          body: JSON.stringify({
            action: 'updateAsset',
            submissionId: input.submissionId,
            uniqueId: input.submissionId,
            docType: input.docType,
            fileData: input.fileData,
            documentOperationId: input.documentOperationId,
            expectedVersion: input.expectedVersion,
            expectedCurrentCellStateHash: input.expectedCurrentCellStateHash,
            secret: webhookSecret,
            requestId: input.requestId,
          }),
        });

        const gasData = await res.json().catch(() => ({}));
        if (!res.ok || gasData.status === 'error' || gasData.status === 'conflict') {
          const upstreamCode = extractUpstreamStatusCode(res, gasData);
          return {
            status: gasData.status === 'conflict' ? 'conflict' : 'error',
            statusCode: upstreamCode,
            code: gasData.code || 'UPSTREAM_FAILURE',
            message: gasData.message || 'Failed to update asset on central bridge',
            requestId: input.requestId,
          };
        }

        return {
          status: 'success',
          statusCode: 200,
          acknowledged: true,
          remoteSubmissionId: gasData.submissionId || input.submissionId,
          uniqueId: gasData.submissionId || input.submissionId,
          docType: gasData.docType || input.docType,
          cellFormula: gasData.cellFormula,
          assetStatus: 'UPLOADED',
          resolvedRow: gasData.resolvedRow || gasData.rowNumber,
          rowNumber: gasData.rowNumber,
          columnNumber: gasData.columnNumber,
          updatedAt: gasData.updatedAt || new Date().toISOString(),
          requestId: input.requestId,
          data: gasData,
        };
      } catch (err: any) {
        console.error('Canonical ASSET UPDATE fetch exception:', err?.message || err);
        return {
          status: 'error',
          statusCode: 504,
          code: 'GATEWAY_TIMEOUT',
          message: 'Unable to reach central Google Sheets bridge for asset update.',
          requestId: input.requestId,
        };
      }
    }

    // Local / Dev Mock Store Execution
    const mockRes = MockSheetStore.updateAsset(
      input.submissionId,
      input.docType,
      input.fileData,
      input.requestId,
      {
        expectedVersion: input.expectedVersion,
        expectedCurrentCellStateHash: input.expectedCurrentCellStateHash,
      }
    );
    if ('notFound' in mockRes) {
      return {
        status: 'error',
        statusCode: 404,
        code: 'NOT_FOUND',
        message: mockRes.message || `Submission ${input.submissionId} not found`,
        requestId: input.requestId,
      };
    }
    if ('conflict' in mockRes) {
      return {
        status: 'conflict',
        statusCode: 409,
        code: mockRes.code || 'OCC_CONFLICT',
        message: mockRes.message || 'Asset update conflict',
        requestId: input.requestId,
      };
    }

    return {
      status: 'success',
      statusCode: 200,
      acknowledged: true,
      remoteSubmissionId: mockRes.submissionId,
      uniqueId: mockRes.uniqueId,
      docType: mockRes.docType,
      cellFormula: mockRes.cellFormula,
      assetStatus: mockRes.assetStatus,
      resolvedRow: mockRes.resolvedRow,
      rowNumber: mockRes.rowNumber,
      updatedAt: mockRes.updatedAt,
      requestId: input.requestId,
      data: mockRes.record,
    };
  }

  /**
   * CANONICAL ASSET REPLACEMENT (TWO-PHASE COMMIT WITH OCC)
   */
  async replaceAsset(input: CanonicalReplaceAssetInput): Promise<CanonicalSubmissionResult> {
    if (this.getDataEngine() === 'firestore') {
      const adapter = await this.getFirestoreAdapter();
      return await adapter.updateAsset(input);
    }

    const configCheck = this.checkConfiguration('write');
    if (!configCheck.valid && configCheck.errorResponse) {
      return configCheck.errorResponse;
    }

    const appsScriptUrl = this.getAppsScriptUrl();
    const webhookSecret = this.getWebhookSecret();

    if (this.isConfigured() && appsScriptUrl) {
      try {
        const res = await fetch(appsScriptUrl, {
          method: 'POST',
          cache: 'no-store',
          headers: {
            'Content-Type': 'application/json',
            ...(webhookSecret ? { 'X-Webhook-Secret': webhookSecret } : {}),
          },
          body: JSON.stringify({
            action: 'replaceAsset',
            remoteSubmissionId: input.submissionId,
            submissionId: input.submissionId,
            uniqueId: input.submissionId,
            slotPrefix: input.docType,
            docType: input.docType,
            fileDataUrl: input.fileData,
            fileData: input.fileData,
            expectedRevision: input.expectedRevision !== undefined ? input.expectedRevision : input.expectedVersion,
            expectedVersion: input.expectedRevision !== undefined ? input.expectedRevision : input.expectedVersion,
            expectedCurrentCellStateHash: input.expectedCurrentCellStateHash,
            requestId: input.requestId,
            secret: webhookSecret,
          }),
        });

        const gasData = await res.json().catch(() => ({}));
        if (!res.ok || gasData.status === 'error') {
          return {
            status: gasData.code === 'OCC_CONFLICT' ? 'conflict' : 'error',
            statusCode: res.status || (gasData.code === 'OCC_CONFLICT' ? 409 : 500),
            code: gasData.code || 'UPSTREAM_FAILURE',
            message: gasData.message || 'Google Sheets backend returned error on asset replacement',
            requestId: input.requestId,
          };
        }

        return {
          status: 'success',
          statusCode: 200,
          acknowledged: true,
          remoteSubmissionId: gasData.submissionId || input.submissionId,
          uniqueId: gasData.uniqueId || input.submissionId,
          docType: gasData.slotPrefix || gasData.docType || input.docType,
          cellFormula: gasData.cellFormula,
          assetStatus: 'UPLOADED',
          version: gasData.newRevision || gasData.revisionNumber,
          revisionNumber: gasData.newRevision || gasData.revisionNumber,
          newRevision: gasData.newRevision,
          newFileId: gasData.newFileId,
          previousFileId: gasData.previousFileId,
          oldAssetStatus: gasData.oldAssetStatus || 'SUPERSEDED',
          updatedAt: gasData.updatedAt || new Date().toISOString(),
          requestId: input.requestId,
          data: gasData,
        };
      } catch (err: any) {
        console.error('Canonical ASSET REPLACE fetch exception:', err?.message || err);
        return {
          status: 'error',
          statusCode: 504,
          code: 'GATEWAY_TIMEOUT',
          message: 'Unable to reach central Google Sheets bridge for asset replacement.',
          requestId: input.requestId,
        };
      }
    }

    // Local / Dev Mock Store Execution
    const mockRes = MockSheetStore.replaceAsset(
      input.submissionId,
      input.docType,
      input.fileData,
      input.requestId,
      {
        expectedRevision: input.expectedRevision !== undefined ? input.expectedRevision : input.expectedVersion,
        expectedVersion: input.expectedRevision !== undefined ? input.expectedRevision : input.expectedVersion,
        expectedCurrentCellStateHash: input.expectedCurrentCellStateHash,
        simulatePointerMismatch: input.simulatePointerMismatch,
      }
    );

    if ('notFound' in mockRes) {
      return {
        status: 'error',
        statusCode: 404,
        code: 'NOT_FOUND',
        message: mockRes.message || `Submission ${input.submissionId} not found`,
        requestId: input.requestId,
      };
    }

    if ('conflict' in mockRes) {
      return {
        status: 'conflict',
        statusCode: 409,
        code: mockRes.code || 'OCC_CONFLICT',
        message: mockRes.message || 'Asset replacement conflict',
        requestId: input.requestId,
      };
    }

    if ('error' in mockRes) {
      return {
        status: 'error',
        statusCode: mockRes.statusCode || 500,
        code: mockRes.code || 'INTERNAL_ERROR',
        message: mockRes.message || 'Asset replacement failed',
        requestId: input.requestId,
      };
    }

    return {
      status: 'success',
      statusCode: 200,
      acknowledged: true,
      remoteSubmissionId: mockRes.submissionId,
      uniqueId: mockRes.uniqueId,
      docType: mockRes.docType,
      cellFormula: mockRes.cellFormula,
      assetStatus: 'UPLOADED',
      version: mockRes.newRevision,
      revisionNumber: mockRes.newRevision,
      newRevision: mockRes.newRevision,
      newFileId: mockRes.newFileId,
      previousFileId: mockRes.previousFileId,
      oldAssetStatus: mockRes.oldAssetStatus || 'SUPERSEDED',
      resolvedRow: mockRes.resolvedRow,
      rowNumber: mockRes.rowNumber,
      updatedAt: mockRes.updatedAt,
      requestId: input.requestId,
      data: mockRes.record,
    };
  }

  /**
   * CANONICAL NON-DESTRUCTIVE DOCUMENT REMOVAL
   */
  async deleteAsset(input: CanonicalDeleteAssetInput): Promise<CanonicalSubmissionResult> {
    if (this.getDataEngine() === 'firestore') {
      const adapter = await this.getFirestoreAdapter();
      return await adapter.deleteAsset(input);
    }

    const docType = String(input.docType || '').toLowerCase();
    const fieldMap: Record<string, string> = {
      passbookphoto: 'passbookPhotoUrl',
      passbook: 'passbookPhotoUrl',
      aadhaarcardphoto: 'aadhaarCardPhotoUrl',
      aadhaar: 'aadhaarCardPhotoUrl',
      childphoto: 'childPhotoUrl',
      photo: 'childPhotoUrl',
      feereceiptphoto: 'feeReceiptPhotoUrl',
      feereceipt: 'feeReceiptPhotoUrl',
      marksheetphoto: 'marksheetPhotoUrl',
      marksheet: 'marksheetPhotoUrl',
      signature: 'signatureDataUrl',
      caregiversignature: 'signatureDataUrl',
    };
    const fieldKey = fieldMap[docType] ||
      (docType.includes('passbook') ? 'passbookPhotoUrl' :
       docType.includes('aadhaar') ? 'aadhaarCardPhotoUrl' :
       docType.includes('fee') ? 'feeReceiptPhotoUrl' :
       docType.includes('mark') ? 'marksheetPhotoUrl' :
       docType.includes('sig') ? 'signatureDataUrl' :
       docType.includes('photo') ? 'childPhotoUrl' : undefined);

    if (!fieldKey) {
      return {
        status: 'error',
        statusCode: 400,
        code: 'INVALID_DOC_TYPE',
        message: `Unsupported document slot '${input.docType}'.`,
        requestId: input.requestId,
      };
    }

    return await this.updateSubmission({
      submissionId: input.submissionId,
      expectedVersion: input.expectedRevision !== undefined ? input.expectedRevision : input.expectedVersion,
      patch: { [fieldKey]: '' } as any,
      actorId: input.actorId,
      actorRole: input.actorRole,
      requestId: input.requestId,
    });
  }

  /**
   * Safe server-side row lookup for reconciliation inspection
   */
  async lookupSubmissionRow(submissionId: string, docType = 'Signature'): Promise<{
    found: boolean;
    matchCount: number;
    resolvedRow: number;
    targetColumn: number;
    currentCellVal: string;
    cellHash: string;
    cellStateCategory: string;
    version?: number;
  }> {
    const rowInfo = MockSheetStore.findRowIndex(submissionId, docType);
    const targetColumn = docType.toLowerCase().includes('sig') ? 6 :
                         docType.toLowerCase().includes('passbook') ? 25 :
                         docType.toLowerCase().includes('aadhaar') ? 26 :
                         docType.toLowerCase().includes('photo') ? 27 :
                         docType.toLowerCase().includes('fee') ? 64 :
                         docType.toLowerCase().includes('mark') ? 65 : 6;
    return {
      found: rowInfo.matchCount > 0,
      matchCount: rowInfo.matchCount,
      resolvedRow: rowInfo.rowIndex,
      targetColumn,
      currentCellVal: rowInfo.currentCellVal,
      cellHash: rowInfo.cellHash,
      cellStateCategory: rowInfo.cellStateCategory,
      version: rowInfo.record?.version,
    };
  }

  /**
   * CANONICAL SOFT DELETE
   */
  async deleteSubmission(
    submissionId: string,
    context?: {
      actorId?: string;
      actorName?: string;
      actorRole?: string;
      reason?: string;
      deletedAt?: string;
      requestId?: string;
    }
  ): Promise<{
    success: boolean;
    message: string;
    statusCode: number;
    code?: string;
    deletedAt?: string;
    uniqueId?: string;
  }> {
    if (this.getDataEngine() === 'firestore') {
      const adapter = await this.getFirestoreAdapter();
      return await adapter.deleteSubmission(submissionId, context);
    }

    if (this.getStorageEngine() === 'supabase') {
      const adapter = await this.getSupabaseAdapter();
      if (typeof adapter.deleteSubmission === 'function') {
        return await adapter.deleteSubmission(submissionId, undefined, undefined, context);
      }
    }

    const configCheck = this.checkConfiguration('write');
    if (!configCheck.valid && configCheck.errorResponse) {
      return {
        success: false,
        message: configCheck.errorResponse.message || 'Configuration error',
        statusCode: configCheck.errorResponse.statusCode,
      };
    }

    const appsScriptUrl = this.getAppsScriptUrl();
    const webhookSecret = this.getWebhookSecret();
    const nowIso = context?.deletedAt || new Date().toISOString();

    if (this.isConfigured() && appsScriptUrl) {
      try {
        const res = await fetch(appsScriptUrl, {
          method: 'POST',
          cache: 'no-store',
          headers: {
            'Content-Type': 'application/json',
            ...(webhookSecret ? { 'X-Webhook-Secret': webhookSecret } : {}),
          },
          body: JSON.stringify({
            action: 'delete',
            softDelete: true,
            submissionId,
            uniqueId: submissionId,
            deletedAt: nowIso,
            deletedBy: context?.actorId || 'system',
            reason: context?.reason || '',
            secret: webhookSecret,
          }),
        });

        const gasData = await res.json().catch(() => ({}));
        if (!res.ok || gasData.status === 'error') {
          return {
            success: false,
            message: gasData.message || ('Upstream bridge failed to delete record ' + submissionId),
            statusCode: res.status || (gasData.code === 'NOT_FOUND' ? 404 : 502),
            code: gasData.code,
          };
        }
      } catch (err: any) {
        console.error('Apps Script delete exception:', err);
        return {
          success: false,
          message: err?.message || ('Failed to communicate with bridge for deletion of ' + submissionId),
          statusCode: 504,
        };
      }
    }

    const deleted = MockSheetStore.deleteRecord(submissionId, context);
    if (!deleted && !this.isConfigured()) {
      return {
        success: false,
        code: 'NOT_FOUND',
        message: `Record ${submissionId} not found`,
        statusCode: 404,
      };
    }
    return {
      success: true,
      message: `Record ${submissionId} soft-deleted`,
      statusCode: 200,
      deletedAt: nowIso,
      uniqueId: submissionId,
    };
  }

  /**
   * CANONICAL RESTORE (Administration only)
   */
  async restoreSubmission(
    submissionId: string,
    context?: {
      actorId?: string;
      actorName?: string;
      actorRole?: string;
      reason?: string;
      requestId?: string;
    }
  ): Promise<{
    success: boolean;
    message: string;
    statusCode: number;
    code?: string;
    remoteSubmissionId?: string;
    uniqueId?: string;
    restoredAt?: string;
  }> {
    if (this.getDataEngine() === 'firestore') {
      const adapter = await this.getFirestoreAdapter();
      return await adapter.restoreSubmission(submissionId, context);
    }

    const configCheck = this.checkConfiguration('write');
    if (!configCheck.valid && configCheck.errorResponse) {
      return {
        success: false,
        message: configCheck.errorResponse.message || 'Configuration error',
        statusCode: configCheck.errorResponse.statusCode,
      };
    }

    const restored = MockSheetStore.restoreRecord(submissionId, context);
    if (!restored.success) {
      return restored;
    }
    return {
      success: true,
      message: restored.message,
      statusCode: 200,
      remoteSubmissionId: restored.record.remote_submission_id,
      uniqueId: restored.record.client_submission_id || submissionId,
      restoredAt: restored.restoredAt,
    };
  }

  /**
   * Records a persistent non-PII security/document/export audit event when Firestore is enabled.
   */
  async recordAuditEvent(event: Record<string, any>): Promise<void> {
    if (this.getDataEngine() === 'firestore') {
      const adapter = await this.getFirestoreAdapter();
      await adapter.recordAuditEvent(event);
    }
  }

  /**
   * Retrieves sanitized audit history events for a submission.
   */
  async getSubmissionAuditHistory(submissionId: string, uniqueId?: string): Promise<Array<Record<string, any>>> {
    if (this.getDataEngine() === 'firestore') {
      const adapter = await this.getFirestoreAdapter();
      return await adapter.getSubmissionAuditEvents(submissionId, uniqueId);
    }
    return [];
  }
}

export const canonicalSubmissionAdapter = new CanonicalSubmissionAdapterService();
