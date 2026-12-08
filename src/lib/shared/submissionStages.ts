/**
 * Pure typed submission stage definitions and stage derivation engine.
 * 
 * Five orthogonal dimensions — never collapse into a single boolean:
 * 1. SubmissionLifecycle: draft | queued | submitting | submitted | submission_failed
 * 2. IntakeCompleteness: complete | incomplete | unknown
 * 3. ApprovalState: approved | pending | rejected | unknown
 * 4. BankWorkflowState: not_yet_due | pending | complete
 * 5. DocumentReviewState: uploaded | verified | missing | not_applicable
 */

import {
  isAttachmentPresent,
  isChildEnrolledInSchool,
  resolveConsolidatedDocuments,
  extractEducationStatusString,
  hasAttachmentEntryForDoc,
} from '@/lib/read-model/beneficiaryReadiness';

export { resolveConsolidatedDocuments, extractEducationStatusString, hasAttachmentEntryForDoc };

export type SubmissionLifecycle =
  | 'draft'
  | 'queued'
  | 'submitting'
  | 'submitted'
  | 'submission_failed';

export type IntakeCompleteness =
  | 'complete'         // all required non-bank fields and docs present and verified/exempt
  | 'incomplete'       // at least one required non-bank field/doc missing or rejected
  | 'pending_review'   // non-bank fields filled, but has at least one unavailable doc awaiting review
  | 'partial'          // backward-compatible alias for incomplete / partially completed intake
  | 'unknown';         // insufficient data to determine

export type ApprovalState =
  | 'approved'
  | 'pending'
  | 'rejected'
  | 'unknown';

export type BankWorkflowState =
  | 'not_yet_due'      // record not approved yet
  | 'pending'          // approved, bank info incomplete
  | 'complete';        // approved, all bank fields + proof present

export type DocumentReviewState =
  | 'uploaded'         // file reference present, not explicitly verified
  | 'verified'         // explicitly verified by evaluator
  | 'rejected'         // rejected by evaluator/leadership, replacement required
  | 'missing'          // required but absent
  | 'not_applicable'   // not required for this record type
  | 'not_available_reason_recorded'; // marked unavailable with mandatory valid reason recorded

export type BankFieldName =
  | 'accountNumber'
  | 'accountHolderName'
  | 'bankName'
  | 'branchName'
  | 'ifscCode'
  | 'passbookProof';

export interface BankFieldsRecord {
  accountNumber: string;
  accountHolderName: string;
  bankName: string;
  branchName: string;
  ifscCode: string;
  passbookProof: string;
}

export interface SubmissionStages {
  lifecycle: SubmissionLifecycle;
  intakeCompleteness: IntakeCompleteness;
  approvalState: ApprovalState;
  bankWorkflow: BankWorkflowState;
  documentReview: {
    passbook: DocumentReviewState;
    aadhaar: DocumentReviewState;
    photo: DocumentReviewState;
    signature: DocumentReviewState;
    feeReceipt: DocumentReviewState;
    marksheet: DocumentReviewState;
  };
  bankFields: BankFieldsRecord;
  missingBankFields: BankFieldName[];
  missingIntakeFields: string[];
  pendingReviewDocs?: string[];
}

/**
 * Masks a bank account number to show only the last 4 digits per DPDP Act standards.
 * Preserves leading zero string representation for the trailing digits if needed.
 */
export function maskBankAccountNumber(raw?: string | number | null): string {
  if (raw === undefined || raw === null) return '';
  const str = String(raw).trim();
  if (!str) return '';
  if (str.length <= 4) return str;
  const last4 = str.slice(-4);
  return `XXXX-XXXX-${last4}`;
}

/**
 * Extracts and normalizes bank field values from any canonical record structure.
 * Preserves leading zeros in account numbers strictly as strings.
 */
export function extractBankFields(record: any): BankFieldsRecord {
  if (!record || typeof record !== 'object') {
    return {
      accountNumber: '',
      accountHolderName: '',
      bankName: '',
      branchName: '',
      ifscCode: '',
      passbookProof: '',
    };
  }

  // Account Number: preserve as string, handle numbers or strings with leading zeros
  const rawAccount =
    record.accountNumber ??
    record.bankAccountNumber ??
    record.bank_account_number ??
    record.bankingAndKyc?.bankAccountNumber ??
    record.bankDetails?.bankAccountNumber ??
    record['21\nBank Account Number'] ??
    record['Bank Account Number'] ??
    record.raw_payload?.bankingAndKyc?.bankAccountNumber;

  let accountNumber = '';
  if (rawAccount !== undefined && rawAccount !== null) {
    accountNumber = String(rawAccount).trim();
  }

  // Account Holder Name
  const accountHolderName = String(
    record.accountHolderName ||
    record.bankAccountHolderName ||
    record.account_holder_name ||
    record.bankingAndKyc?.bankAccountHolderName ||
    record.bankDetails?.bankAccountHolderName ||
    record['20\nBank Account Holder Name'] ||
    record['Bank Account Holder Name'] ||
    record.raw_payload?.bankingAndKyc?.bankAccountHolderName ||
    ''
  ).trim();

  // Bank Name
  const bankName = String(
    record.bankName ||
    record.bank_name ||
    record.bankingAndKyc?.bankName ||
    record.bankDetails?.bankName ||
    record['Bank Name'] ||
    record.raw_payload?.bankingAndKyc?.bankName ||
    ''
  ).trim();

  // Branch Name
  const branchName = String(
    record.branchName ||
    record.branch_name ||
    record.bankingAndKyc?.branchName ||
    record.bankDetails?.branchName ||
    record['Branch Name'] ||
    record.raw_payload?.bankingAndKyc?.branchName ||
    ''
  ).trim();

  // IFSC Code
  const ifscCode = String(
    record.ifscCode ||
    record.bankIfscCode ||
    record.ifsc_code ||
    record.bankingAndKyc?.bankIfscCode ||
    record.bankDetails?.bankIfscCode ||
    record['22\nBank IFSC Code'] ||
    record['Bank IFSC Code'] ||
    record.raw_payload?.bankingAndKyc?.bankIfscCode ||
    ''
  ).trim();

  // Passbook Proof: check string reference or attachment confirmation
  const passbookProofVal =
    record.passbookProof ||
    record.passbookPhotoUrl ||
    record.passbook_photo_url ||
    record.bankingAndKyc?.passbookPhotoUrl ||
    record.bankDetails?.passbookPhotoCaptured ||
    record['25\nPassbook Front Page Link'] ||
    record['Passbook Front Page Link'] ||
    record.raw_payload?.bankingAndKyc?.passbookPhotoUrl ||
    '';

  const hasPassbookBool = typeof record.hasPassbook === 'boolean' ? record.hasPassbook : undefined;
  const isProofValid = isAttachmentPresent(passbookProofVal, hasPassbookBool);
  const passbookProof = isProofValid ? (typeof passbookProofVal === 'string' && passbookProofVal ? passbookProofVal : 'verified_attachment') : '';

  return {
    accountNumber,
    accountHolderName,
    bankName,
    branchName,
    ifscCode,
    passbookProof,
  };
}

/**
 * Normalizes approval state to 'approved' | 'pending' | 'rejected' | 'unknown'.
 */
export function deriveApprovalState(record: any): ApprovalState {
  if (!record || typeof record !== 'object') return 'unknown';

  if (record.approvalState && ['approved', 'pending', 'rejected', 'unknown'].includes(record.approvalState)) {
    return record.approvalState as ApprovalState;
  }

  if (record.isApproved === true) return 'approved';

  const rawApproved =
    record['67\nApproved Alliance India'] ??
    record['Approved Alliance India'] ??
    record['71\nAlliance India Approval'] ??
    record.approval ??
    record.isApproved ??
    record.approvedAllianceIndia ??
    record.approved_alliance_india ??
    record.approvedStatus ??
    record.finalReview?.approvedAllianceIndia ??
    record.raw_payload?.finalReview?.approvedAllianceIndia;

  if (rawApproved === true) return 'approved';
  if (rawApproved === false) return 'pending';
  if (!rawApproved) return 'pending';

  const str = String(rawApproved).trim().toLowerCase();
  if (str === 'approved' || str === 'yes' || str.startsWith('approv')) {
    return 'approved';
  }
  if (str === 'rejected' || str === 'reject' || str.startsWith('reject')) {
    return 'rejected';
  }
  if (str === 'pending' || str === 'no' || str === 'review_needed') {
    return 'pending';
  }

  return 'unknown';
}

/**
 * Derives submission lifecycle dimension.
 */
export function deriveLifecycle(record: any): SubmissionLifecycle {
  if (!record || typeof record !== 'object') return 'draft';

  if (record.lifecycle && ['draft', 'queued', 'submitting', 'submitted', 'submission_failed'].includes(record.lifecycle)) {
    return record.lifecycle as SubmissionLifecycle;
  }

  const rawStatus = String(record.status || record.syncStatus || '').toLowerCase();

  // Local outbox drafts are never submitted records
  if (record.isDraft === true || record.draftId !== undefined || record.tableName === 'drafts' || rawStatus === 'draft') {
    return 'draft';
  }

  if (
    rawStatus === 'synced' ||
    rawStatus === 'submitted' ||
    record.serverConfirmed ||
    record.isApproved === true ||
    record.approvedAllianceIndia === true ||
    record.approvedAllianceIndia === 'Approved' ||
    record.approval === 'APPROVED' ||
    record.approval === 'Approved' ||
    record['71\nAlliance India Approval'] === 'Approved' ||
    record['Alliance India Approval'] === 'Approved'
  ) {
    return 'submitted';
  }

  if (
    rawStatus === 'failed_retryable' ||
    rawStatus === 'failed_final' ||
    rawStatus === 'conflict' ||
    rawStatus === 'needs_review' ||
    rawStatus === 'failed'
  ) {
    return 'submission_failed';
  }

  if (rawStatus === 'syncing' || rawStatus === 'submitting') {
    return 'submitting';
  }

  if (rawStatus === 'ready_to_sync' || rawStatus === 'waiting' || rawStatus === 'queued' || record.queueId !== undefined) {
    return 'queued';
  }

  if (record.isDraft === true || record.draftId !== undefined || record.tableName === 'drafts') {
    return 'draft';
  }

  // If remoteSubmissionId or uniqueId with lastVisit/created_at is present without queue markers, assume submitted
  if (record.remoteSubmissionId || record.remote_submission_id || record['3\nSubmission Time']) {
    return 'submitted';
  }

  return 'draft';
}

/**
 * Pure typed function to derive all five stage dimensions of a submission.
 */
export function deriveSubmissionStages(rawRecord: any): SubmissionStages {
  if (!rawRecord || typeof rawRecord !== 'object' || Object.keys(rawRecord).length === 0) {
    return {
      lifecycle: 'draft',
      intakeCompleteness: 'unknown',
      approvalState: 'unknown',
      bankWorkflow: 'not_yet_due',
      documentReview: {
        passbook: 'missing',
        aadhaar: 'missing',
        photo: 'missing',
        signature: 'missing',
        feeReceipt: 'not_applicable',
        marksheet: 'not_applicable',
      },
      bankFields: {
        accountNumber: '',
        accountHolderName: '',
        bankName: '',
        branchName: '',
        ifscCode: '',
        passbookProof: '',
      },
      missingBankFields: [
        'accountNumber',
        'accountHolderName',
        'bankName',
        'branchName',
        'ifscCode',
        'passbookProof',
      ],
      missingIntakeFields: ['childName', 'dob', 'gender', 'caregiverName', 'state', 'district'],
    };
  }

  const record =
    rawRecord.payload && typeof rawRecord.payload === 'object'
      ? { ...rawRecord.payload, ...rawRecord }
      : rawRecord;

  // 1. Lifecycle
  const lifecycle = deriveLifecycle(record);

  // 2. Approval State
  const approvalState = deriveApprovalState(record);

  // 3. Bank-stage fields inspection
  const bankFields = extractBankFields(record);
  const missingBankFields: BankFieldName[] = [];

  if (!bankFields.accountNumber) missingBankFields.push('accountNumber');
  if (!bankFields.accountHolderName) missingBankFields.push('accountHolderName');
  if (!bankFields.bankName) missingBankFields.push('bankName');
  if (!bankFields.branchName) missingBankFields.push('branchName');
  if (!bankFields.ifscCode) missingBankFields.push('ifscCode');
  if (!bankFields.passbookProof) missingBankFields.push('passbookProof');

  // 5. Survey & KYC Documents (resolved via single consolidated engine shared with Readiness/Linelist/View)
  // Passbook front page is bank-stage, so it does NOT block survey completeness!
  const consolidated = resolveConsolidatedDocuments(record);
  const { isEducationApplicable, isEnrolled, isSchoolDocsApplicable, docs } = consolidated;

  const isAadhaarPresent = docs.aadhaarCardPhoto.present;
  const isAadhaarVerified = docs.aadhaarCardPhoto.verified;
  const hasAadhaarExemption = docs.aadhaarCardPhoto.hasExemption;
  const isAadhaarExceptionApproved = docs.aadhaarCardPhoto.verified;
  const isAadhaarExceptionRejected = docs.aadhaarCardPhoto.rejected;

  const isPhotoPresent = docs.childPhoto.present;
  const isPhotoVerified = docs.childPhoto.verified;
  const hasPhotoExemption = docs.childPhoto.hasExemption;
  const isPhotoExceptionApproved = docs.childPhoto.verified;
  const isPhotoExceptionRejected = docs.childPhoto.rejected;

  const isSigPresent = docs.caregiverSignature.present;
  const isSigVerified = docs.caregiverSignature.verified;

  const isFeeReceiptPresent = docs.feeReceiptPhoto.present;
  const isFeeReceiptVerified = docs.feeReceiptPhoto.verified;
  const hasFeeReceiptExemption = docs.feeReceiptPhoto.hasExemption;
  const isFeeReceiptExceptionApproved = docs.feeReceiptPhoto.verified;
  const isFeeReceiptExceptionRejected = docs.feeReceiptPhoto.rejected;

  const isMarksheetPresent = docs.marksheetPhoto.present;
  const isMarksheetVerified = docs.marksheetPhoto.verified;
  const hasMarksheetExemption = docs.marksheetPhoto.hasExemption;
  const isMarksheetExceptionApproved = docs.marksheetPhoto.verified;
  const isMarksheetExceptionRejected = docs.marksheetPhoto.rejected;

  const passbookReview: DocumentReviewState = !bankFields.passbookProof && !docs.passbookPhoto.present
    ? 'missing'
    : docs.passbookPhoto.verified
    ? 'verified'
    : 'uploaded';

  const aadhaarReview: DocumentReviewState = isAadhaarPresent
    ? (isAadhaarVerified ? 'verified' : 'uploaded')
    : hasAadhaarExemption
    ? (isAadhaarExceptionRejected ? 'rejected' : isAadhaarExceptionApproved ? 'verified' : 'not_available_reason_recorded')
    : 'missing';

  const photoReview: DocumentReviewState = isPhotoPresent
    ? (isPhotoVerified ? 'verified' : 'uploaded')
    : hasPhotoExemption
    ? (isPhotoExceptionRejected ? 'rejected' : isPhotoExceptionApproved ? 'verified' : 'not_available_reason_recorded')
    : 'missing';

  const signatureReview: DocumentReviewState = !isSigPresent
    ? 'missing'
    : isSigVerified
    ? 'verified'
    : 'uploaded';

  // If uploaded (e.g. marksheet/fee receipt on Completed schooling), surface real upload instead of suppressing to not_applicable
  const feeReceiptReview: DocumentReviewState = isFeeReceiptPresent
    ? (isFeeReceiptVerified ? 'verified' : 'uploaded')
    : !isSchoolDocsApplicable
    ? 'not_applicable'
    : hasFeeReceiptExemption
    ? (isFeeReceiptExceptionRejected ? 'rejected' : isFeeReceiptExceptionApproved ? 'verified' : 'not_available_reason_recorded')
    : 'missing';

  const marksheetReview: DocumentReviewState = isMarksheetPresent
    ? (isMarksheetVerified ? 'verified' : 'uploaded')
    : !isSchoolDocsApplicable
    ? 'not_applicable'
    : hasMarksheetExemption
    ? (isMarksheetExceptionRejected ? 'rejected' : isMarksheetExceptionApproved ? 'verified' : 'not_available_reason_recorded')
    : 'missing';

  // 6. Required Intake Fields & Missing List
  const missingIntakeFields: string[] = [];
  const pendingReviewDocs: string[] = [];

  const childName = record.childName || record.child_name || record.demographics?.childName || record['9\nChild Name'];
  if (!childName || String(childName).trim().length < 2) missingIntakeFields.push('childName');

  const dob = record.dob || record.demographics?.dob || record['10\nDate of Birth'];
  if (!dob) missingIntakeFields.push('dob');

  const gender = record.gender || record.demographics?.gender || record['12\nGender'];
  if (!gender) missingIntakeFields.push('gender');

  const caregiverName = record.caregiverName || record.caregiver_name || record.demographics?.caregiverName || record['14\nCaregiver Full Name'];
  if (!caregiverName || String(caregiverName).trim().length < 2) missingIntakeFields.push('caregiverName');

  const state = record.state || record.demographics?.state || record['18\nState'];
  if (!state) missingIntakeFields.push('state');

  const district = record.district || record.demographics?.district || record['19\nDistrict'];
  if (!district) missingIntakeFields.push('district');

  // Intake Documents Missing Checks (missing or rejected documents require upload/replacement)
  if (aadhaarReview === 'missing' || aadhaarReview === 'rejected') missingIntakeFields.push('aadhaarCardPhoto');
  if (photoReview === 'missing' || photoReview === 'rejected') missingIntakeFields.push('childPhoto');
  if (signatureReview === 'missing') missingIntakeFields.push('caregiverSignature');
  if (feeReceiptReview === 'missing' || feeReceiptReview === 'rejected') missingIntakeFields.push('feeReceiptPhoto');
  if (marksheetReview === 'missing' || marksheetReview === 'rejected') missingIntakeFields.push('marksheetPhoto');

  // Documents marked unavailable with valid reason awaiting leadership/evaluator review
  if (aadhaarReview === 'not_available_reason_recorded') pendingReviewDocs.push('aadhaarCardPhoto');
  if (photoReview === 'not_available_reason_recorded') pendingReviewDocs.push('childPhoto');
  if (feeReceiptReview === 'not_available_reason_recorded') pendingReviewDocs.push('feeReceiptPhoto');
  if (marksheetReview === 'not_available_reason_recorded') pendingReviewDocs.push('marksheetPhoto');

  // Determine intake completeness (Option A: pending review documents prevent silent completion)
  let intakeCompleteness: IntakeCompleteness = 'complete';
  if (missingIntakeFields.length > 0) {
    intakeCompleteness = 'incomplete';
  } else if (pendingReviewDocs.length > 0) {
    intakeCompleteness = 'pending_review';
  }

  // 4. Bank Workflow State rule:
  // - If record is not approved yet -> 'not_yet_due'
  // - If intake is pending review or incomplete and bank fields are missing -> 'not_yet_due'
  // - If approved AND intake is complete:
  //     - All 6 bank fields present -> 'complete'
  //     - Any bank field missing -> 'pending'
  let bankWorkflow: BankWorkflowState = 'not_yet_due';
  if (lifecycle !== 'draft' && approvalState === 'approved') {
    if (intakeCompleteness === 'complete') {
      bankWorkflow = missingBankFields.length === 0 ? 'complete' : 'pending';
    } else {
      bankWorkflow = missingBankFields.length === 0 ? 'complete' : 'not_yet_due';
    }
  }

  return {
    lifecycle,
    intakeCompleteness,
    approvalState,
    bankWorkflow,
    documentReview: {
      passbook: passbookReview,
      aadhaar: aadhaarReview,
      photo: photoReview,
      signature: signatureReview,
      feeReceipt: feeReceiptReview,
      marksheet: marksheetReview,
    },
    bankFields,
    missingBankFields,
    missingIntakeFields,
    pendingReviewDocs,
  };
}
