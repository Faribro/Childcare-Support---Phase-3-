/**
 * Cloud Firestore Submission Adapter
 *
 * Implements the canonical submission persistence interface targeting Google Cloud Firestore (Native mode).
 *
 * Safety & Architecture Invariants:
 * 1. Server-side Admin SDK only: No direct client-side Firestore access; firestore.rules deny all.
 * 2. Deduplication & Idempotency: Uses clientSubmissionId as document ID so retries overwrite instead of duplicating.
 * 3. Database Environment Isolation: Refuses to start staging (APP_ENV=staging) against '(default)' database,
 *    and refuses to start production (APP_ENV=production) against 'staging' database.
 * 4. Durable Sheets Mirror: After successful Firestore write, dispatches row to Apps Script.
 *    If mirror fails, records job in 'sheets_mirror_retry_queue' for exponential-backoff replay.
 * 5. Multi-Database Support: Configurable via FIRESTORE_DATABASE_ID (default: '(default)').
 */

import type {
  CanonicalCreateInput,
  CanonicalUpdateInput,
  CanonicalReplaceAssetInput,
  CanonicalListParams,
  CanonicalSubmissionResult,
  SupervisorListDTO,
} from './canonicalSubmissionAdapter';
import type { CompleteSubmissionPayload, PatchSubmissionPayload } from '@/lib/validations/submissionSchema';
import { canonicalizeStateName, getStateQueryVariants } from '@/lib/constants/stateNormalization';
import { resolveConsolidatedDocuments, extractEducationStatusString } from '@/lib/read-model/beneficiaryReadiness';
import { computeSubmissionRowHash, stampSubmissionRowIntegrity } from './submissionRowHash';
import {
  GcsStorageService,
  extensionForAttachmentMime,
  getStorageProvider,
  normalizeAttachmentMime,
  sanitizeGcsFilename,
} from './gcsStorageService';

export interface ReconcileSnapshotItem {
  id: string;
  uniqueId: string;
  submissionId: string;
  state: string;
  rowVersion: number;
  rowHash: string;
  version: number;
  updatedAt: string | null;
  isDeleted: boolean;
  deletedAt: string | null;
  deletedBy: string | null;
  deleteReason: string | null;
}

export interface ReconcileSnapshotPage {
  items: ReconcileSnapshotItem[];
  nextAfterId: string | null;
  hasMore: boolean;
  limit: number;
  sourceEngine: 'firestore';
  generatedAt: string;
}

export interface ReconcileFullRecord extends ReconcileSnapshotItem {
  submissionTime: string | null;
  revisionNumber: number;
  sheetRowNumber: number | null;
  mirrorStatus: string | null;
  payload: Record<string, any>;
  doc: Record<string, any>;
}

export interface FirestoreAdapterOptions {
  projectId?: string;
  databaseId?: string;
  appEnv?: string;
  storageProvider?: 'gcs' | 'tigris';
  storageService?: GcsStorageService;
  gatewayClient?: {
    callGateway: (payload: Record<string, any>) => Promise<any>;
  };
  mockDb?: any; // For isolated unit testing
}

export interface SheetsMirrorRetryRecord {
  id: string;
  submissionId: string;
  clientSubmissionId: string;
  idempotencyKey?: string;
  payload: Record<string, any>;
  status: 'PENDING' | 'SYNCED' | 'DEAD_LETTER';
  retryCount: number;
  nextRetryAt: string;
  lastError?: string;
  createdAt: string;
  updatedAt: string;
}

export function validateFirestoreDatabaseEnvironment(appEnv?: string, databaseId?: string): void {
  const cleanEnv = (appEnv || process.env.APP_ENV || process.env.NEXT_PUBLIC_APP_ENV || 'development')
    .toLowerCase()
    .trim();
  const cleanDb = (databaseId || process.env.FIRESTORE_DATABASE_ID || '(default)').trim();

  if (cleanEnv === 'staging' && cleanDb === '(default)') {
    throw new Error(
      "CONFIGURATION_ERROR: Refusing to start staging environment (APP_ENV=staging) against '(default)' Firestore database. Staging must use the 'staging' named database."
    );
  }
  if (cleanEnv === 'production' && cleanDb === 'staging') {
    throw new Error(
      "CONFIGURATION_ERROR: Refusing to start production environment (APP_ENV=production) against 'staging' Firestore database. Production must use '(default)'."
    );
  }
}

interface AttachmentSlotDescriptor {
  docType: string;
  primaryFieldKey: string;
  topKeys: string[];
  nestedContainers: Array<{ containerKey: string; keys: string[] }>;
}

const ATTACHMENT_SLOT_DESCRIPTORS: AttachmentSlotDescriptor[] = [
  {
    docType: 'passbookPhoto',
    primaryFieldKey: 'passbookPhotoUrl',
    topKeys: ['passbookPhotoUrl', 'passbook_photo_url', 'passbookProof', 'passbookLink'],
    nestedContainers: [
      { containerKey: 'bankingAndKyc', keys: ['passbookPhotoUrl', 'passbook_photo_url', 'passbookProof', 'passbookLink'] },
      { containerKey: 'bankDetails', keys: ['passbookPhotoUrl', 'passbook_photo_url', 'passbookProof', 'passbookLink'] },
    ],
  },
  {
    docType: 'aadhaarCardPhoto',
    primaryFieldKey: 'aadhaarCardPhotoUrl',
    topKeys: ['aadhaarCardPhotoUrl', 'aadhaar_card_photo_url', 'aadhaarPhotoUrl', 'aadhaarLink'],
    nestedContainers: [
      { containerKey: 'bankingAndKyc', keys: ['aadhaarCardPhotoUrl', 'aadhaar_card_photo_url', 'aadhaarPhotoUrl', 'aadhaarLink'] },
      { containerKey: 'bankDetails', keys: ['aadhaarCardPhotoUrl', 'aadhaar_card_photo_url', 'aadhaarPhotoUrl', 'aadhaarLink'] },
    ],
  },
  {
    docType: 'childPhoto',
    primaryFieldKey: 'childPhotoUrl',
    topKeys: ['childPhotoUrl', 'child_photo_url', 'childPhotoLink'],
    nestedContainers: [
      { containerKey: 'bankingAndKyc', keys: ['childPhotoUrl', 'child_photo_url', 'childPhotoLink'] },
      { containerKey: 'bankDetails', keys: ['childPhotoUrl', 'child_photo_url', 'childPhotoLink'] },
    ],
  },
  {
    docType: 'feeReceiptPhoto',
    primaryFieldKey: 'feeReceiptPhotoUrl',
    topKeys: ['feeReceiptPhotoUrl', 'fee_receipt_photo_url', 'feeReceiptUrl', 'feeReceiptLink'],
    nestedContainers: [
      { containerKey: 'educationExpenses', keys: ['feeReceiptPhotoUrl', 'fee_receipt_photo_url', 'feeReceiptUrl', 'feeReceiptLink'] },
      { containerKey: 'education', keys: ['feeReceiptPhotoUrl', 'fee_receipt_photo_url', 'feeReceiptUrl', 'feeReceiptLink'] },
    ],
  },
  {
    docType: 'marksheetPhoto',
    primaryFieldKey: 'marksheetPhotoUrl',
    topKeys: ['marksheetPhotoUrl', 'marksheet_photo_url', 'marksheetPhotoLink'],
    nestedContainers: [
      { containerKey: 'educationExpenses', keys: ['marksheetPhotoUrl', 'marksheet_photo_url', 'marksheetPhotoLink'] },
      { containerKey: 'education', keys: ['marksheetPhotoUrl', 'marksheet_photo_url', 'marksheetPhotoLink'] },
    ],
  },
  {
    docType: 'caregiverSignature',
    primaryFieldKey: 'signatureDataUrl',
    topKeys: ['signatureDataUrl', 'signature_data_url', 'signatureUrl', 'signature_url', 'caregiverSignature'],
    nestedContainers: [
      { containerKey: 'caregiverConsent', keys: ['signatureDataUrl', 'signature_data_url', 'signatureUrl', 'signature_url', 'caregiverSignature'] },
      { containerKey: 'consent', keys: ['signatureDataUrl', 'signature_data_url', 'signatureUrl', 'signature_url', 'caregiverSignature'] },
    ],
  },
];

function normalizeDocTypeCanonical(docType: string): string {
  const norm = String(docType || '').trim().toLowerCase();
  if (!norm) return 'document';
  if (norm.includes('passbook')) return 'passbookPhoto';
  if (norm.includes('aadhaar')) return 'aadhaarCardPhoto';
  if (norm.includes('fee')) return 'feeReceiptPhoto';
  if (norm.includes('mark')) return 'marksheetPhoto';
  if (norm.includes('sig')) return 'caregiverSignature';
  if (norm.includes('child') || norm === 'photo' || norm === 'childphoto') return 'childPhoto';
  return String(docType).trim();
}

const HAS_DOC_FLAG_MAP: Record<string, string> = {
  passbookPhoto: 'hasPassbook',
  aadhaarCardPhoto: 'hasAadhaar',
  childPhoto: 'hasChildPhoto',
  feeReceiptPhoto: 'hasFeeReceipt',
  marksheetPhoto: 'hasMarksheet',
  caregiverSignature: 'hasSignature',
};

const EXTRA_SLOT_SHEET_KEYS: Record<string, string[]> = {
  passbookPhoto: ['25\nPassbook Front Page Link', '25\\nPassbook Front Page Link', 'Passbook Front Page Link'],
  aadhaarCardPhoto: ['26\nAadhaar Card Link', '26\\nAadhaar Card Link', 'Aadhaar Card Link'],
  childPhoto: ['27\nPassport Size Photo Link', '27\\nPassport Size Photo Link', 'Passport Size Photo Link'],
  feeReceiptPhoto: ['64\nSchool Fee Receipt Link', '64\\nSchool Fee Receipt Link', 'School Fee Receipt Link'],
  marksheetPhoto: ['65\nMarksheet Photo Link', '65\\nMarksheet Photo Link', 'Marksheet Photo Link'],
  caregiverSignature: [
    'signatureUrl',
    'signature_url',
    'consentSignatureUrl',
    'signatureLink',
    'signaturePhotoUrl',
    '6\nSignature /\nThumb Impression',
    '6\\nSignature /\\nThumb Impression',
    '6\nSignature / Thumb Impression',
    '6\\nSignature / Thumb Impression',
    '72\nSignature Link',
    '72\\nSignature Link',
    'Signature Link',
  ],
};

const NESTED_SECTION_MERGE_KEYS = [
  'demographics',
  'caregiverConsent',
  'consent',
  'bankingAndKyc',
  'bankDetails',
  'householdFinancial',
  'health',
  'nutrition',
  'educationStatus',
  'educationExpenses',
  'educationSupportRequired',
  'finalReview',
] as const;

const FLAT_SCALAR_TO_NESTED: Record<string, Array<[string, string]>> = {
  childName: [['demographics', 'childName']],
  dob: [['demographics', 'dob']],
  gender: [['demographics', 'gender']],
  orphanStatus: [['demographics', 'orphanStatus']],
  caregiverName: [['demographics', 'caregiverName'], ['caregiverConsent', 'caregiverName']],
  caregiverRelationship: [['demographics', 'caregiverRelationship'], ['caregiverConsent', 'caregiverRelationship']],
  contactNumber: [['demographics', 'contactNumber'], ['caregiverConsent', 'contactNumber']],
  fullAddress: [['demographics', 'fullAddress']],
  state: [['demographics', 'state']],
  district: [['demographics', 'district']],
  childAadhaarNumber: [['demographics', 'childAadhaarNumber']],
  srName: [['demographics', 'srName']],
  ssrName: [['demographics', 'ssrName']],
  guardianStatus: [['demographics', 'guardianStatus']],
  bankAccountHolderName: [['bankingAndKyc', 'bankAccountHolderName']],
  bankAccountNumber: [['bankingAndKyc', 'bankAccountNumber']],
  bankIfscCode: [['bankingAndKyc', 'bankIfscCode']],
  bankLinkedMobileNumber: [['bankingAndKyc', 'bankLinkedMobileNumber']],
  totalFamilyMembers: [['householdFinancial', 'totalFamilyMembers']],
  numberOfChildrenUnder18: [['householdFinancial', 'numberOfChildrenUnder18']],
  monthlyIncomeRs: [['householdFinancial', 'monthlyIncomeRs']],
  mainSourceOfIncome: [['householdFinancial', 'mainSourceOfIncome']],
  weightKg: [['health', 'weightKg']],
  heightCm: [['health', 'heightCm']],
  bmi: [['health', 'bmi']],
  bmiCategory: [['health', 'bmiCategory']],
  haemoglobinGdl: [['health', 'haemoglobinGdl']],
  hbCategory: [['health', 'hbCategory']],
  otherHealthConditions: [['health', 'otherHealthConditions']],
  otherHealthConditionSpecify: [['health', 'otherHealthConditionSpecify']],
  artStatus: [['health', 'artStatus']],
  artRegistrationDate: [['health', 'artRegistrationDate']],
  artInitiationDate: [['health', 'artInitiationDate']],
  artIdNumber: [['health', 'artIdNumber']],
  artMedicineType: [['health', 'artMedicineType']],
  currentlyOnArt: [['health', 'currentlyOnArt']],
  cd4Count: [['health', 'cd4Count']],
  vlStatus: [['health', 'vlStatus']],
  vlDate: [['health', 'vlDate']],
  viralLoad: [['health', 'viralLoad']],
  vlCategory: [['health', 'vlCategory']],
  hasDisability: [['health', 'hasDisability']],
  disabilityType: [['health', 'disabilityType']],
  disabilityCertificateStatus: [['health', 'disabilityCertificateStatus']],
  nutritionStatus: [['health', 'nutritionStatus']],
  appetite: [['nutrition', 'appetite']],
  mealsPerDay: [['nutrition', 'mealsPerDay']],
  malnutritionSymptoms: [['nutrition', 'malnutritionSymptoms']],
  educationStatusSpecify: [['educationStatus', 'educationStatusSpecify']],
  schoolName: [['educationStatus', 'schoolName']],
  schoolSessionStartDate: [['educationStatus', 'schoolSessionStartDate']],
  schoolType: [['educationStatus', 'schoolType']],
  currentClass: [['educationStatus', 'currentClass']],
  currentClassSpecify: [['educationStatus', 'currentClassSpecify']],
  attendance: [['educationStatus', 'attendance']],
  receivingEducationSchemeBenefit: [['educationStatus', 'receivingEducationSchemeBenefit']],
  schoolFees: [['educationExpenses', 'schoolFees']],
  tuitionFees: [['educationExpenses', 'tuitionFees']],
  books: [['educationExpenses', 'books']],
  stationery: [['educationExpenses', 'stationery']],
  uniform: [['educationExpenses', 'uniform']],
  transport: [['educationExpenses', 'transport']],
  otherExpenses: [['educationExpenses', 'otherExpenses']],
  totalAnnualCost: [['educationExpenses', 'totalAnnualCost']],
  remarks: [['educationExpenses', 'remarks']],
  requiredSchoolFees: [['educationSupportRequired', 'requiredSchoolFees']],
  requiredTuitionFees: [['educationSupportRequired', 'requiredTuitionFees']],
  requiredBooks: [['educationSupportRequired', 'requiredBooks']],
  requiredStationery: [['educationSupportRequired', 'requiredStationery']],
  requiredUniform: [['educationSupportRequired', 'requiredUniform']],
  requiredTransport: [['educationSupportRequired', 'requiredTransport']],
  requiredOtherSupport: [['educationSupportRequired', 'requiredOtherSupport']],
  totalRequiredSupport: [['educationSupportRequired', 'totalRequiredSupport']],
  approvedAllianceIndia: [['finalReview', 'approvedAllianceIndia']],
  organizationName: [['finalReview', 'organizationName']],
  formSubmittedBy: [['finalReview', 'formSubmittedBy']],
  organizationEmail: [['finalReview', 'organizationEmail']],
  allInfoCorrect: [['finalReview', 'allInfoCorrect']],
};

function getSlotDescriptorForDocType(docType: string): AttachmentSlotDescriptor | undefined {
  const canonical = normalizeDocTypeCanonical(docType);
  return ATTACHMENT_SLOT_DESCRIPTORS.find((d) => d.docType === canonical);
}

function getAllKeysForSlot(slot: AttachmentSlotDescriptor): string[] {
  return [...slot.topKeys, ...(EXTRA_SLOT_SHEET_KEYS[slot.docType] || [])];
}

function findExistingSlotRef(record: Record<string, any> | undefined, slot: AttachmentSlotDescriptor): string | undefined {
  if (!record || typeof record !== 'object') return undefined;
  const candidateScopes: Array<Record<string, any>> = [
    record,
    record.payload,
    record.raw_payload,
  ].filter((x): x is Record<string, any> => Boolean(x && typeof x === 'object'));

  for (const scope of candidateScopes) {
    for (const k of getAllKeysForSlot(slot)) {
      if (typeof scope[k] === 'string' && scope[k].trim()) {
        return scope[k].trim();
      }
    }
    for (const nc of slot.nestedContainers) {
      const nested = scope[nc.containerKey];
      if (nested && typeof nested === 'object') {
        for (const k of nc.keys) {
          if (typeof nested[k] === 'string' && nested[k].trim()) {
            return nested[k].trim();
          }
        }
      }
    }
  }
  return undefined;
}

function clearSlotKeysInObject(target: Record<string, any> | undefined, slot: AttachmentSlotDescriptor): void {
  if (!target || typeof target !== 'object') return;
  for (const k of getAllKeysForSlot(slot)) {
    delete target[k];
  }
  for (const nc of slot.nestedContainers) {
    const nested = target[nc.containerKey];
    if (nested && typeof nested === 'object') {
      for (const k of nc.keys) {
        delete nested[k];
      }
    }
  }
  if (target.raw_payload && typeof target.raw_payload === 'object') {
    clearSlotKeysInObject(target.raw_payload, slot);
  }
  const hasFlag = HAS_DOC_FLAG_MAP[slot.docType];
  if (hasFlag) {
    target[hasFlag] = false;
  }
}

function syncSlotValueAcrossRecord(
  payload: Record<string, any>,
  updates: Record<string, any>,
  slot: AttachmentSlotDescriptor,
  storedValue: string
): void {
  updates[slot.primaryFieldKey] = storedValue;
  payload[slot.primaryFieldKey] = storedValue;
  for (const nc of slot.nestedContainers) {
    if (nc.containerKey === 'bankingAndKyc' || nc.containerKey === 'educationExpenses' || nc.containerKey === 'caregiverConsent') {
      if (!payload[nc.containerKey] || typeof payload[nc.containerKey] !== 'object') {
        payload[nc.containerKey] = {};
      }
    }
    if (payload[nc.containerKey] && typeof payload[nc.containerKey] === 'object') {
      payload[nc.containerKey][slot.primaryFieldKey] = storedValue;
    }
  }
  if (payload.raw_payload && typeof payload.raw_payload === 'object') {
    payload.raw_payload[slot.primaryFieldKey] = storedValue;
  }
  const hasFlag = HAS_DOC_FLAG_MAP[slot.docType];
  if (hasFlag) {
    updates[hasFlag] = true;
    payload[hasFlag] = true;
  }
}

function collectPatchValuesForSlot(patch: Record<string, any>, slot: AttachmentSlotDescriptor): unknown[] {
  const vals: unknown[] = [];
  for (const k of getAllKeysForSlot(slot)) {
    if (Object.prototype.hasOwnProperty.call(patch, k)) {
      vals.push(patch[k]);
    }
  }
  for (const nc of slot.nestedContainers) {
    const nested = patch[nc.containerKey];
    if (nested && typeof nested === 'object') {
      for (const k of nc.keys) {
        if (Object.prototype.hasOwnProperty.call(nested, k)) {
          vals.push(nested[k]);
        }
      }
    }
  }
  return vals;
}

function clonePayloadValue(val: any): any {
  if (val === null || typeof val !== 'object') return val;
  if (Buffer.isBuffer(val)) return Buffer.from(val);
  if (val instanceof Date) return new Date(val.getTime());
  if (Array.isArray(val)) return val.map(clonePayloadValue);
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(val)) {
    out[k] = clonePayloadValue(v);
  }
  return out;
}

function inferAllowedMimeFromMagicBytes(buf: Buffer): string | null {
  if (buf.length < 4) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png';
  if (buf.length >= 12 && buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') {
    return 'image/webp';
  }
  if (buf.subarray(0, 4).toString('ascii') === '%PDF') return 'application/pdf';
  return null;
}

function decodeBinaryAttachmentInput(
  rawValue: unknown,
  docType: string,
  explicitFileName?: string,
  explicitMimeType?: string
): { buffer: Buffer; mimeType: string; fileName: string } | null {
  if (rawValue === null || rawValue === undefined) return null;

  if (Buffer.isBuffer(rawValue)) {
    if (rawValue.length === 0) return null;
    const mime = normalizeAttachmentMime(explicitMimeType || '') || inferAllowedMimeFromMagicBytes(rawValue) || '';
    if (!mime) return null;
    return {
      buffer: rawValue,
      mimeType: mime,
      fileName: sanitizeGcsFilename(explicitFileName, mime, docType),
    };
  }

  if (typeof rawValue !== 'string') return null;
  const trimmed = rawValue.trim();
  if (!trimmed) return null;

  const dataUriMatch = /^data:([a-zA-Z0-9.+_-]+\/[a-zA-Z0-9.+_-]+)((?:;[a-zA-Z0-9=._-]+)*);base64,([\s\S]+)$/.exec(trimmed);
  if (dataUriMatch) {
    const mimeType = normalizeAttachmentMime(dataUriMatch[1]);
    const metaParams = dataUriMatch[2] || '';
    const nameMatch = /;name=([^;]+)/i.exec(metaParams);
    let rawMetaName: string | undefined;
    if (nameMatch?.[1]) {
      const stripped = nameMatch[1].replace(/^"|"$/g, '');
      try {
        rawMetaName = decodeURIComponent(stripped);
      } catch {
        rawMetaName = stripped;
      }
    }
    const base64Body = dataUriMatch[3].replace(/\s+/g, '');
    if (!base64Body) return null;
    const buffer = Buffer.from(base64Body, 'base64');
    if (buffer.length === 0) return null;
    return {
      buffer,
      mimeType,
      fileName: sanitizeGcsFilename(explicitFileName || rawMetaName, mimeType, docType),
    };
  }

  // Fallback for callers submitting raw unprefixed base64 binary payloads (without URI prefixes)
  const isStoredRef =
    /^(gcs|https?|asset|storage|s3|urn):/i.test(trimmed) ||
    trimmed.startsWith('/') ||
    trimmed.startsWith('=') ||
    trimmed.startsWith('<svg');
  if (!isStoredRef && trimmed.length >= 16 && /^[A-Za-z0-9+/=\s]+$/.test(trimmed)) {
    const compact = trimmed.replace(/\s+/g, '');
    const buf = Buffer.from(compact, 'base64');
    const inferred = normalizeAttachmentMime(explicitMimeType || '') || inferAllowedMimeFromMagicBytes(buf);
    if (buf.length > 0 && inferred) {
      return {
        buffer: buf,
        mimeType: inferred,
        fileName: sanitizeGcsFilename(explicitFileName, inferred, docType),
      };
    }
  }

  return null;
}

function collectGcsUrisFromRecord(record: any): string[] {
  const uris = new Set<string>();
  const visited = new Set<any>();

  const scan = (node: any) => {
    if (!node) return;
    if (typeof node === 'string') {
      const trimmed = node.trim();
      if (trimmed.startsWith('gcs://')) {
        uris.add(trimmed);
      }
      return;
    }
    if (typeof node !== 'object' || Buffer.isBuffer(node)) return;
    if (visited.has(node)) return;
    visited.add(node);

    if (Array.isArray(node)) {
      for (const item of node) scan(item);
      return;
    }
    for (const val of Object.values(node)) {
      scan(val);
    }
  };

  scan(record);
  return Array.from(uris);
}

export class FirestoreSubmissionAdapter {
  private db: any = null;
  private readonly projectId: string;
  private readonly databaseId: string;
  private readonly appEnv: string;
  private readonly configuredStorageProvider?: 'gcs' | 'tigris';
  private storageService: GcsStorageService | null = null;
  public readonly gatewayClient?: { callGateway: (payload: Record<string, any>) => Promise<any> };

  // In-memory fallback / mock store for offline unit tests
  private readonly isMock: boolean;
  private readonly mockSubmissions = new Map<string, any>();
  private readonly mockRetryQueue = new Map<string, SheetsMirrorRetryRecord>();
  private readonly mockIdempotency = new Map<string, CanonicalSubmissionResult>();
  private readonly mockAuditEvents: Array<Record<string, any>> = [];

  constructor(options: FirestoreAdapterOptions = {}) {
    this.projectId = options.projectId || process.env.GOOGLE_CLOUD_PROJECT || 'cs-p3-production';
    this.databaseId = options.databaseId || process.env.FIRESTORE_DATABASE_ID || '(default)';
    this.gatewayClient = options.gatewayClient;
    this.configuredStorageProvider = options.storageProvider;
    this.storageService = options.storageService || null;

    const env = options.appEnv || process.env.APP_ENV || process.env.NEXT_PUBLIC_APP_ENV || 'development';
    this.appEnv = env;
    validateFirestoreDatabaseEnvironment(env, this.databaseId);

    if (options.mockDb) {
      this.db = options.mockDb;
      this.isMock = true;
    } else if (process.env.NODE_ENV === 'test' && !process.env.FORCE_LIVE_FIRESTORE) {
      this.isMock = true;
    } else {
      this.isMock = false;
    }
  }

  public getMockSubmissionsMap(): Map<string, any> {
    return this.mockSubmissions;
  }

  public getActiveGcsService(): GcsStorageService | null {
    if (this.storageService) return this.storageService;
    const provider = (this.configuredStorageProvider || getStorageProvider()).toLowerCase().trim();
    if (provider !== 'gcs') {
      return null;
    }
    try {
      const normalizedEnv = this.appEnv === 'development' ? 'staging' : this.appEnv;
      this.storageService = new GcsStorageService({
        projectId: this.projectId,
        appEnv: normalizedEnv,
      });
      return this.storageService;
    } catch (err: any) {
      if (this.appEnv.toLowerCase().trim() === 'production') {
        throw err;
      }
      console.warn(`[GCS_ADAPTER] GCS storage disabled (${err?.message || err}); falling back cleanly.`);
      return null;
    }
  }

  private async uploadAttachmentToGcsOrFail(
    gcsService: GcsStorageService,
    submissionId: string,
    docType: string,
    decoded: { buffer: Buffer; mimeType: string; fileName: string },
    uploadedAt: string,
    indexHint: number = 0
  ): Promise<
    | { ok: true; gcsUri: string; metadata: Record<string, any> }
    | { ok: false; statusCode: number; code: string; message: string }
  > {
    const timestamp = `${Date.now()}${indexHint > 0 ? String(indexHint) : ''}`;
    const storageKey = gcsService.buildSubmissionObjectKey(submissionId, docType, {
      fileName: decoded.fileName,
      contentType: decoded.mimeType,
      timestamp,
    });
    const uploadRes = await gcsService.uploadAttachment({
      submissionId,
      docType,
      buffer: decoded.buffer,
      contentType: decoded.mimeType,
      storageKey,
      fileName: decoded.fileName,
    });

    if (uploadRes.status === 'REJECTED_OVERSIZE') {
      return {
        ok: false,
        statusCode: 413,
        code: 'ASSET_TOO_LARGE',
        message: uploadRes.error || 'Uploaded attachment exceeds maximum allowed size.',
      };
    }
    if (uploadRes.status === 'REJECTED_UNSUPPORTED_MIME') {
      return {
        ok: false,
        statusCode: 415,
        code: 'UNSUPPORTED_MEDIA_TYPE',
        message: uploadRes.error || 'Unsupported attachment MIME type.',
      };
    }
    if (uploadRes.status !== 'STORED_PRIVATE' || !uploadRes.privateUri) {
      return {
        ok: false,
        statusCode: 502,
        code: 'GCS_UPLOAD_FAILED',
        message: uploadRes.error || 'Failed to upload attachment to Cloud Storage.',
      };
    }

    return {
      ok: true,
      gcsUri: uploadRes.privateUri,
      metadata: {
        docType,
        gcsUri: uploadRes.privateUri,
        url: uploadRes.privateUri,
        storageKey: uploadRes.storageKey,
        bucketName: uploadRes.bucketName,
        mimeType: decoded.mimeType,
        sizeBytes: uploadRes.byteSize,
        fileName: decoded.fileName,
        sha256: uploadRes.calculatedSha256,
        uploadedAt,
      },
    };
  }

  private async persistSubmissionAttachmentsToGcs(
    clientSubmissionId: string,
    firestorePayload: Record<string, any>,
    now: string,
    gcsService: GcsStorageService | null
  ): Promise<
    | {
        ok: true;
        promotedTopFields: Record<string, string>;
        attachments: any[];
      }
    | {
        ok: false;
        statusCode: number;
        code: string;
        message: string;
      }
  > {
    const promotedTopFields: Record<string, string> = {};
    const uploadedAttachments: any[] = [];
    const existingAttachments = Array.isArray(firestorePayload.attachments) ? firestorePayload.attachments : [];

    if (!gcsService) {
      return {
        ok: true,
        promotedTopFields,
        attachments: existingAttachments,
      };
    }

    const dedupeCache = new Map<string, { gcsUri: string; metadata: Record<string, any> }>();
    let seq = 0;

    const resolveOrUpload = async (
      docType: string,
      rawValue: unknown,
      explicitFileName?: string,
      explicitMimeType?: string
    ): Promise<
      | { ok: true; gcsUri: string; metadata: Record<string, any>; isNew: boolean }
      | { ok: false; statusCode: number; code: string; message: string }
      | null
    > => {
      const decoded = decodeBinaryAttachmentInput(rawValue, docType, explicitFileName, explicitMimeType);
      if (!decoded) return null;

      const hashKey = `${docType}::${decoded.buffer.length}::${decoded.buffer.subarray(0, 64).toString('base64')}`;
      const cached = dedupeCache.get(hashKey);
      if (cached) {
        return { ok: true, gcsUri: cached.gcsUri, metadata: cached.metadata, isNew: false };
      }

      seq += 1;
      const uploaded = await this.uploadAttachmentToGcsOrFail(
        gcsService,
        clientSubmissionId,
        docType,
        decoded,
        now,
        seq
      );
      if (!uploaded.ok) {
        return uploaded;
      }

      dedupeCache.set(hashKey, { gcsUri: uploaded.gcsUri, metadata: uploaded.metadata });
      return { ok: true, gcsUri: uploaded.gcsUri, metadata: uploaded.metadata, isNew: true };
    };

    const scopesToScrub: Record<string, any>[] = [firestorePayload];
    if (firestorePayload.raw_payload && typeof firestorePayload.raw_payload === 'object') {
      scopesToScrub.push(firestorePayload.raw_payload);
    }

    for (const slot of ATTACHMENT_SLOT_DESCRIPTORS) {
      for (const scope of scopesToScrub) {
        for (const key of slot.topKeys) {
          if (scope[key] !== undefined && scope[key] !== null) {
            const res = await resolveOrUpload(slot.docType, scope[key]);
            if (res) {
              if (!res.ok) return res;
              scope[key] = res.gcsUri;
              promotedTopFields[slot.primaryFieldKey] = res.gcsUri;
              if (res.isNew) uploadedAttachments.push(res.metadata);
            }
          }
        }
        for (const container of slot.nestedContainers) {
          const containerObj = scope[container.containerKey];
          if (containerObj && typeof containerObj === 'object') {
            for (const key of container.keys) {
              if (containerObj[key] !== undefined && containerObj[key] !== null) {
                const res = await resolveOrUpload(slot.docType, containerObj[key]);
                if (res) {
                  if (!res.ok) return res;
                  containerObj[key] = res.gcsUri;
                  promotedTopFields[slot.primaryFieldKey] = res.gcsUri;
                  if (res.isNew) uploadedAttachments.push(res.metadata);
                }
              }
            }
          }
        }
      }
    }

    // Handle pre-populated attachments array items containing inline data URI / buffer payloads
    const sanitizedExistingAttachments: any[] = [];
    for (const item of existingAttachments) {
      if (!item || typeof item !== 'object') {
        sanitizedExistingAttachments.push(item);
        continue;
      }
      const itemDocType = normalizeDocTypeCanonical(item.docType || item.type || 'document');
      const rawCandidate = item.buffer || item.fileData || item.dataUrl || item.url;
      const res = await resolveOrUpload(itemDocType, rawCandidate, item.fileName, item.mimeType);
      if (res) {
        if (!res.ok) return res;
        sanitizedExistingAttachments.push(res.metadata);
      } else {
        sanitizedExistingAttachments.push(item);
      }
    }

    const mergedAttachments = [...sanitizedExistingAttachments];
    for (const uploadedMeta of uploadedAttachments) {
      const alreadyPresent = mergedAttachments.some(
        (att) => att && typeof att === 'object' && att.gcsUri === uploadedMeta.gcsUri && att.docType === uploadedMeta.docType
      );
      if (!alreadyPresent) {
        mergedAttachments.push(uploadedMeta);
      }
    }
    firestorePayload.attachments = mergedAttachments;
    if (firestorePayload.raw_payload && typeof firestorePayload.raw_payload === 'object') {
      firestorePayload.raw_payload.attachments = mergedAttachments;
    }

    return {
      ok: true,
      promotedTopFields,
      attachments: mergedAttachments,
    };
  }

  public async getDb() {
    if (this.db) return this.db;
    if (this.isMock) return null;
    const firestoreMod = await import('@google-cloud/firestore');
    const FirestoreClass =
      (firestoreMod as any).Firestore ||
      (firestoreMod as any).default ||
      firestoreMod;
    this.db = new FirestoreClass({
      projectId: this.projectId,
      databaseId: this.databaseId === '(default)' ? undefined : this.databaseId,
      ignoreUndefinedProperties: true,
    });
    return this.db;
  }

  public getDatabaseId(): string {
    return this.databaseId;
  }

  public getProjectId(): string {
    return this.projectId;
  }

  /**
   * CREATE: Persists submission to Firestore and initiates immediate Apps Script mirror.
   * Document ID is strictly clientSubmissionId to ensure retried requests overwrite idempotently.
   */
  public async createSubmission(
    input: CanonicalCreateInput,
    session?: any
  ): Promise<CanonicalSubmissionResult> {
    const payload = input.payload as any;
    const clientSubmissionId =
      payload.clientSubmissionId ||
      payload.client_submission_id ||
      payload.uniqueId ||
      input.idempotencyKey ||
      `CSC-${Date.now()}`;

    // 1. Check idempotency in memory or cache
    if (input.idempotencyKey && this.mockIdempotency.has(input.idempotencyKey)) {
      const existing = this.mockIdempotency.get(input.idempotencyKey)!;
      return {
        ...existing,
        isDuplicate: true,
        statusCode: 200,
        requestId: input.requestId,
      };
    }

    const now = new Date().toISOString();
    const rawState = payload.demographics?.state || payload.state || '';
    const state = canonicalizeStateName(rawState) || rawState;

    const gcsService = this.getActiveGcsService();
    const sheetPayload = clonePayloadValue(payload);
    const firestorePayload = clonePayloadValue(payload);

    const gcsPrep = await this.persistSubmissionAttachmentsToGcs(
      clientSubmissionId,
      firestorePayload,
      now,
      gcsService
    );
    if (!gcsPrep.ok) {
      return {
        status: 'error',
        statusCode: gcsPrep.statusCode,
        code: gcsPrep.code,
        message: gcsPrep.message,
        requestId: input.requestId,
      };
    }

    const authorId = firestorePayload.authorId || firestorePayload.submittedByWorkerId || firestorePayload.authorIdentifier || '';
    const baseDocData: Record<string, any> = {
      id: clientSubmissionId,
      clientSubmissionId,
      uniqueId: firestorePayload.uniqueId || clientSubmissionId,
      version: 1,
      revisionNumber: 1,
      status: firestorePayload.status || 'SUBMITTED',
      state,
      district: firestorePayload.demographics?.district || firestorePayload.district || '',
      taluk: firestorePayload.demographics?.taluk || firestorePayload.taluk || '',
      village: firestorePayload.demographics?.village || firestorePayload.village || '',
      childName: firestorePayload.demographics?.childName || firestorePayload.childName || '',
      submittedBy: firestorePayload.interviewerName || firestorePayload.submittedBy || 'Field Worker',
      authorId,
      submittedByWorkerId: authorId,
      authorIdentifier: authorId,
      artStatus: firestorePayload.clinical?.artStatus || firestorePayload.artStatus || '',
      vlStatus: firestorePayload.clinical?.vlStatus || firestorePayload.vlStatus || '',
      attendanceStatus: firestorePayload.education?.attendance || firestorePayload.attendanceStatus || '',
      ...gcsPrep.promotedTopFields,
      payload: {
        ...firestorePayload,
        clientSubmissionId,
        authorId,
        submittedByWorkerId: authorId,
        authorIdentifier: authorId,
      },
      attachments: gcsPrep.attachments,
      idempotencyKey: input.idempotencyKey,
      submissionTime: firestorePayload.submissionTime || now,
      createdAt: now,
      updatedAt: now,
      mirrorStatus: 'PENDING_SHEET_SYNC',
    };
    const integrity = stampSubmissionRowIntegrity(null, baseDocData);
    const docData = integrity.nextState;

    // 2. Persist to Firestore (or Mock Store)
    const db = await this.getDb();
    if (db) {
      const docRef = db.collection('submissions').doc(clientSubmissionId);
      const snap = await docRef.get();
      if (snap.exists) {
        // Document already exists (idempotent overwrite / duplicate retry)
        const existingData = snap.data();
        const dupResult: CanonicalSubmissionResult = {
          status: 'success',
          statusCode: 200,
          acknowledged: true,
          uniqueId: existingData.uniqueId || clientSubmissionId,
          remoteSubmissionId: clientSubmissionId,
          version: existingData.version || 1,
          revisionNumber: existingData.revisionNumber || 1,
          submissionStatus: existingData.status || 'SUBMITTED',
          isDuplicate: true,
          requestId: input.requestId,
          syncStatus: existingData.mirrorStatus || 'SYNCED',
          sheetSyncCompleted: existingData.mirrorStatus === 'SYNCED',
        };
        return dupResult;
      }
      await docRef.set(docData);
    } else {
      if (this.mockSubmissions.has(clientSubmissionId)) {
        const existing = this.mockSubmissions.get(clientSubmissionId);
        return {
          status: 'success',
          statusCode: 200,
          acknowledged: true,
          uniqueId: existing.uniqueId,
          remoteSubmissionId: clientSubmissionId,
          version: existing.version,
          revisionNumber: existing.revisionNumber,
          submissionStatus: existing.status,
          isDuplicate: true,
          requestId: input.requestId,
          syncStatus: existing.mirrorStatus || 'SYNCED',
          sheetSyncCompleted: existing.mirrorStatus === 'SYNCED',
        };
      }
      this.mockSubmissions.set(clientSubmissionId, docData);
    }

    // 3. Mirror to Google Sheets via Apps Script (Non-blocking / Background execution)
    let sheetSyncCompleted = false;
    let syncStatus: 'SYNCED' | 'PENDING_SHEET_SYNC' = 'PENDING_SHEET_SYNC';

    if (this.gatewayClient) {
      const mirrorTask = async () => {
        try {
          const mirrorRes = await this.gatewayClient!.callGateway({
            action: 'create',
            data: sheetPayload,
            payload: { ...sheetPayload, clientSubmissionId },
            uniqueId: sheetPayload.uniqueId || sheetPayload.artNumber || sheetPayload.demographics?.artNumber || sheetPayload.uuid || clientSubmissionId,
            ...sheetPayload,
            idempotencyKey: input.idempotencyKey,
            clientSubmissionId,
          });

          if (mirrorRes && (mirrorRes.status === 'success' || mirrorRes.statusCode === 200)) {
            await this.markSubmissionSynced(clientSubmissionId, {
              sheetRowNumber: mirrorRes.resolvedRow,
            });
          } else {
            throw new Error(mirrorRes?.message || 'Apps Script returned non-success status');
          }
        } catch (mirrorErr: any) {
          // Enqueue to sheets_mirror_retry_queue for scheduled replay
          await this.enqueueMirrorRetry({
            id: clientSubmissionId,
            submissionId: clientSubmissionId,
            clientSubmissionId,
            idempotencyKey: input.idempotencyKey,
            payload: { ...payload, clientSubmissionId },
            status: 'PENDING',
            retryCount: 0,
            nextRetryAt: new Date(Date.now() + 30000).toISOString(),
            lastError: mirrorErr?.message || 'Apps Script sync failed',
            createdAt: now,
            updatedAt: now,
          });
        }
      };

      if (process.env.FORCE_SYNC_MIRROR === 'true') {
        await mirrorTask();
        const m = this.mockSubmissions.get(clientSubmissionId);
        if (m?.mirrorStatus === 'SYNCED') {
          sheetSyncCompleted = true;
          syncStatus = 'SYNCED';
        }
      } else {
        // Run unawaited background mirror so submission returns in milliseconds
        mirrorTask().catch((err) => console.error('[MIRROR:ASYNC:ERROR]', err?.message));
      }
    }

    const result: CanonicalSubmissionResult = {
      status: 'success',
      statusCode: 200,
      acknowledged: true,
      uniqueId: clientSubmissionId,
      remoteSubmissionId: clientSubmissionId,
      version: 1,
      revisionNumber: 1,
      rowVersion: integrity.rowVersion,
      rowHash: integrity.rowHash,
      submissionStatus: 'SUBMITTED',
      assetStatus: 'NOT_REQUIRED',
      requestId: input.requestId,
      syncStatus,
      sheetSyncCompleted,
    };

    if (input.idempotencyKey) {
      this.mockIdempotency.set(input.idempotencyKey, result);
    }

    return result;
  }

  /**
   * Enqueues a failed sheets mirror request into the retry collection.
   */
  public async enqueueMirrorRetry(record: SheetsMirrorRetryRecord): Promise<void> {
    const db = await this.getDb();
    if (db) {
      await db.collection('sheets_mirror_retry_queue').doc(record.id).set(record);
    } else {
      this.mockRetryQueue.set(record.id, record);
    }
  }

  public async getRetryRecord(id: string): Promise<SheetsMirrorRetryRecord | null> {
    const db = await this.getDb();
    if (db) {
      const snap = await db.collection('sheets_mirror_retry_queue').doc(id).get();
      if (!snap.exists) return null;
      return snap.data() as SheetsMirrorRetryRecord;
    }
    return this.mockRetryQueue.get(id) || null;
  }

  /**
   * Replays pending jobs in sheets_mirror_retry_queue with exponential backoff.
   */
  public async replaySheetsMirrorRetryQueue(
    batchSize: number = 25,
    referenceTimeIso?: string
  ): Promise<{ processed: number; succeeded: number; failed: number }> {
    let processed = 0;
    let succeeded = 0;
    let failed = 0;
    const nowIso = referenceTimeIso || new Date().toISOString();

    const db = await this.getDb();
    let pendingJobs: SheetsMirrorRetryRecord[] = [];

    if (db) {
      const snap = await db
        .collection('sheets_mirror_retry_queue')
        .where('status', '==', 'PENDING')
        .where('nextRetryAt', '<=', nowIso)
        .limit(batchSize)
        .get();

      pendingJobs = snap.docs.map((d: any) => d.data() as SheetsMirrorRetryRecord);

      // Also drain any submissions stuck in PENDING_SHEET_SYNC
      if (pendingJobs.length < batchSize) {
        const remainingQuota = batchSize - pendingJobs.length;
        const pendingSubSnap = await db
          .collection('submissions')
          .where('mirrorStatus', '==', 'PENDING_SHEET_SYNC')
          .limit(remainingQuota)
          .get();

        for (const doc of pendingSubSnap.docs) {
          const subData = doc.data();
          if (!pendingJobs.some((j) => j.clientSubmissionId === subData.id || j.submissionId === subData.id)) {
            pendingJobs.push({
              id: `retry_${subData.id}`,
              submissionId: subData.id,
              clientSubmissionId: subData.id,
              payload: subData.payload || subData,
              idempotencyKey: subData.idempotencyKey || `retry_${subData.id}`,
              retryCount: 0,
              status: 'PENDING',
              nextRetryAt: nowIso,
              createdAt: subData.createdAt || nowIso,
              updatedAt: nowIso,
            });
          }
        }
      }
    } else {
      pendingJobs = Array.from(this.mockRetryQueue.values())
        .filter((j) => j.status === 'PENDING' && j.nextRetryAt <= nowIso)
        .slice(0, batchSize);
    }

    for (const job of pendingJobs) {
      processed++;
      try {
        if (!this.gatewayClient) throw new Error('No gateway client configured for retry replay');

        const res = await this.gatewayClient.callGateway({
          action: 'create',
          data: job.payload,
          payload: job.payload,
          uniqueId: job.payload?.uniqueId || job.payload?.artNumber || job.payload?.demographics?.artNumber || job.payload?.uuid || job.submissionId,
          ...(job.payload || {}),
          idempotencyKey: job.idempotencyKey,
          clientSubmissionId: job.clientSubmissionId || job.submissionId,
        });

        if (res && (res.status === 'success' || res.statusCode === 200)) {
          succeeded++;
          if (db) {
            await db.collection('sheets_mirror_retry_queue').doc(job.id).set({
              status: 'SYNCED',
              updatedAt: new Date().toISOString(),
            }, { merge: true });
          } else {
            job.status = 'SYNCED';
            job.updatedAt = new Date().toISOString();
          }
          await this.markSubmissionSynced(job.clientSubmissionId || job.submissionId, {
            sheetRowNumber: res.resolvedRow,
          });
        } else {
          throw new Error(res?.message || 'Gateway returned failure on retry');
        }
      } catch (err: any) {
        failed++;
        const nextCount = (job.retryCount || 0) + 1;
        const isDeadLetter = nextCount >= 5;
        // Exponential backoff: 30s * 2^retryCount
        const backoffSeconds = 30 * Math.pow(2, nextCount);
        const nextRetryAt = new Date(Date.now() + backoffSeconds * 1000).toISOString();

        const updates = {
          retryCount: nextCount,
          status: (isDeadLetter ? 'DEAD_LETTER' : 'PENDING') as 'DEAD_LETTER' | 'PENDING',
          nextRetryAt,
          lastError: err?.message || 'Retry failed',
          updatedAt: new Date().toISOString(),
        };

        if (db) {
          await db.collection('sheets_mirror_retry_queue').doc(job.id).set(updates, { merge: true });
        } else {
          Object.assign(job, updates);
        }
      }
    }

    return { processed, succeeded, failed };
  }

  /**
   * Alias for replaySheetsMirrorRetryQueue matching worker terminology.
   */
  public async drainSheetsMirrorRetryQueue(
    batchSize: number = 25,
    referenceTimeIso?: string
  ): Promise<{ processed: number; succeeded: number; failed: number }> {
    return this.replaySheetsMirrorRetryQueue(batchSize, referenceTimeIso);
  }

  /**
   * Helper: Resolves Firestore document reference and data across document ID, uniqueId, and clientSubmissionId.
   */
  public async resolveSubmissionDoc(id: string, db: any): Promise<{ ref: any; data: any } | null> {
    if (!db) return null;
    try {
      // 1. Direct document ID lookup
      const directDoc = db.collection('submissions').doc(id);
      const directSnap = await directDoc.get();
      if (directSnap.exists) {
        return { ref: directDoc, data: { id: directSnap.id, ...directSnap.data() } };
      }
      // 2. Query by uniqueId
      let q = await db.collection('submissions').where('uniqueId', '==', id).limit(1).get();
      if (!q.empty) {
        const snap = q.docs[0];
        return { ref: snap.ref, data: { id: snap.id, ...snap.data() } };
      }
      // 3. Query by '1\nUnique Identifier'
      q = await db.collection('submissions').where('1\nUnique Identifier', '==', id).limit(1).get();
      if (!q.empty) {
        const snap = q.docs[0];
        return { ref: snap.ref, data: { id: snap.id, ...snap.data() } };
      }
      // 4. Query by clientSubmissionId
      q = await db.collection('submissions').where('clientSubmissionId', '==', id).limit(1).get();
      if (!q.empty) {
        const snap = q.docs[0];
        return { ref: snap.ref, data: { id: snap.id, ...snap.data() } };
      }
      return null;
    } catch (err) {
      console.error(`[FIRESTORE] Error resolving submission doc for ${id}:`, err);
      throw err;
    }
  }

  public resolveMockSubmission(id: string): any {
    if (this.mockSubmissions.has(id)) {
      return this.mockSubmissions.get(id);
    }
    for (const [, item] of this.mockSubmissions.entries()) {
      if (
        item.uniqueId === id ||
        item['1\nUnique Identifier'] === id ||
        item.clientSubmissionId === id ||
        item.id === id ||
        item.payload?.uniqueId === id ||
        item.payload?.clientSubmissionId === id
      ) {
        return item;
      }
    }
    return null;
  }

  /**
   * Updates mirrorStatus to SYNCED in Firestore and records sheetRowNumber if provided.
   * Advances rowVersion & recomputes rowHash through the central integrity helper.
   */
  public async markSubmissionSynced(id: string, details?: { sheetRowNumber?: number }): Promise<void> {
    const db = await this.getDb();
    const updatePayload: Record<string, any> = {
      mirrorStatus: 'SYNCED',
      mirroredAt: new Date().toISOString(),
    };
    if (details?.sheetRowNumber !== undefined) {
      updatePayload.sheetRowNumber = details.sheetRowNumber;
    }
    if (db) {
      const resolved = await this.resolveSubmissionDoc(id, db);
      if (resolved) {
        const integrity = stampSubmissionRowIntegrity(resolved.data, updatePayload);
        await resolved.ref.update(integrity.stampedUpdates);
      }
    } else {
      const existing = this.resolveMockSubmission(id);
      if (existing) {
        const integrity = stampSubmissionRowIntegrity(existing, updatePayload);
        Object.assign(existing, integrity.stampedUpdates);
      }
    }
  }

  /**
   * UPDATE: Updates submission in Firestore (deep-merging section containers,
   * handling GCS document uploads/replacements/removals while preserving prior
   * objects in assetHistory) and mirrors patch to Google Sheets.
   */
  public async updateSubmission(
    input: CanonicalUpdateInput,
    session?: any
  ): Promise<CanonicalSubmissionResult> {
    const { submissionId, patch } = input;
    const now = new Date().toISOString();
    const db = await this.getDb();

    let existing: any = null;
    let actualDocRef: any = null;
    if (db) {
      const resolved = await this.resolveSubmissionDoc(submissionId, db);
      if (!resolved || resolved.data.deletedAt || resolved.data.isDeleted === true || resolved.data.status === 'DELETED') {
        return {
          status: 'error',
          statusCode: 404,
          code: 'NOT_FOUND',
          message: `Submission ${submissionId} not found in Firestore.`,
        };
      }
      existing = resolved.data;
      actualDocRef = resolved.ref;
    } else {
      existing = this.resolveMockSubmission(submissionId);
      if (!existing || existing.deletedAt || existing.isDeleted === true || existing.status === 'DELETED') {
        return {
          status: 'error',
          statusCode: 404,
          code: 'NOT_FOUND',
          message: `Submission ${submissionId} not found in Firestore.`,
        };
      }
    }

    const currentVersion = Number(existing.version || existing.revisionNumber || 1);
    if (
      input.expectedVersion !== undefined &&
      Number.isFinite(Number(input.expectedVersion)) &&
      Number(input.expectedVersion) !== currentVersion
    ) {
      return {
        status: 'conflict',
        statusCode: 409,
        code: 'OCC_CONFLICT',
        message: `OCC conflict during update: expected version ${input.expectedVersion} but current version is ${currentVersion}.`,
        currentVersion,
        expectedVersion: Number(input.expectedVersion),
        requestId: input.requestId,
      };
    }

    const nextVersion = currentVersion + 1;
    const patchObj = (patch && typeof patch === 'object' ? clonePayloadValue(patch) : {}) as Record<string, any>;
    const updatedPayload = clonePayloadValue(existing.payload || existing) as Record<string, any>;

    // Apply flat patch fields without clobbering nested objects
    for (const [k, v] of Object.entries(patchObj)) {
      if (v === undefined) continue;
      if ((NESTED_SECTION_MERGE_KEYS as readonly string[]).includes(k) && v && typeof v === 'object' && !Array.isArray(v)) {
        updatedPayload[k] = {
          ...(updatedPayload[k] && typeof updatedPayload[k] === 'object' ? updatedPayload[k] : {}),
          ...v,
        };
      } else if (k === 'educationStatus' && typeof v === 'string') {
        const prevEd = updatedPayload.educationStatus && typeof updatedPayload.educationStatus === 'object' ? updatedPayload.educationStatus : {};
        updatedPayload.educationStatus = { ...prevEd, educationStatus: v };
      } else {
        updatedPayload[k] = v;
      }
    }

    // Mirror flat edited scalars into nested section objects so normalizers stay consistent
    for (const [flatKey, targets] of Object.entries(FLAT_SCALAR_TO_NESTED)) {
      if (patchObj[flatKey] !== undefined) {
        for (const [containerKey, nestedKey] of targets) {
          if (!updatedPayload[containerKey] || typeof updatedPayload[containerKey] !== 'object') {
            updatedPayload[containerKey] = {};
          }
          updatedPayload[containerKey][nestedKey] = patchObj[flatKey];
        }
      }
    }

    const canonicalSubId = existing.id || existing.clientSubmissionId || submissionId;
    const resolvedUniqueId = existing.uniqueId || existing['1\nUnique Identifier'] || submissionId;
    const existingAttachments: any[] = Array.isArray(existing.attachments) ? clonePayloadValue(existing.attachments) : [];
    const nextAssetHistory: any[] = Array.isArray(existing.assetHistory) ? clonePayloadValue(existing.assetHistory) : [];
    const clearedDocTypes = new Set<string>();
    const replacedDocTypes = new Set<string>();
    const docAuditEvents: Array<{ eventType: 'DOCUMENT_REPLACED' | 'DOCUMENT_REMOVED'; docType: string }> = [];
    const directMockSlotPromotions: Array<{ slot: AttachmentSlotDescriptor; value: string }> = [];
    const updates: Record<string, any> = {
      version: nextVersion,
      revisionNumber: nextVersion,
      updatedAt: now,
    };

    for (const slot of ATTACHMENT_SLOT_DESCRIPTORS) {
      const candidateVals = collectPatchValuesForSlot(patchObj, slot);
      if (candidateVals.length === 0) continue;

      const binaryCandidate = candidateVals.find((val) => Boolean(decodeBinaryAttachmentInput(val, slot.docType)));
      const hasExplicitClear = candidateVals.some((val) => val === '' || val === null);

      const prevAtt = existingAttachments.find(
        (att: any) => normalizeDocTypeCanonical(att?.docType || att?.canonicalDocType || att?.type || '') === slot.docType
      );
      const prevExistingRef = findExistingSlotRef(existing, slot) || prevAtt?.gcsUri || prevAtt?.url;

      if (binaryCandidate !== undefined) {
        replacedDocTypes.add(slot.docType);
        if (prevAtt || prevExistingRef) {
          nextAssetHistory.push({
            docType: slot.docType,
            status: 'SUPERSEDED',
            previousRevision: currentVersion,
            newRevision: nextVersion,
            replacedAt: now,
            actorId: input.actorId || 'system',
            actorRole: input.actorRole || 'SYSTEM',
            requestId: input.requestId,
            previousAssetPreserved: true,
            ...(prevAtt?.sha256 ? { previousSha256: prevAtt.sha256 } : {}),
            ...(prevAtt?.newFileId ? { previousFileId: prevAtt.newFileId } : {}),
          });
        }
        docAuditEvents.push({ eventType: 'DOCUMENT_REPLACED', docType: slot.docType });
        if (typeof binaryCandidate === 'string') {
          directMockSlotPromotions.push({ slot, value: binaryCandidate });
        }
      } else if (hasExplicitClear) {
        clearedDocTypes.add(slot.docType);
        if (prevAtt || prevExistingRef) {
          nextAssetHistory.push({
            docType: slot.docType,
            status: 'REMOVED',
            previousRevision: currentVersion,
            newRevision: nextVersion,
            removedAt: now,
            actorId: input.actorId || 'system',
            actorRole: input.actorRole || 'SYSTEM',
            requestId: input.requestId,
            previousAssetPreserved: true,
            ...(prevAtt?.sha256 ? { previousSha256: prevAtt.sha256 } : {}),
            ...(prevAtt?.newFileId ? { previousFileId: prevAtt.newFileId } : {}),
          });
        }
        clearSlotKeysInObject(updatedPayload, slot);
        for (const k of getAllKeysForSlot(slot)) {
          updates[k] = '';
        }
        const hasFlag = HAS_DOC_FLAG_MAP[slot.docType];
        if (hasFlag) {
          updates[hasFlag] = false;
        }
        docAuditEvents.push({ eventType: 'DOCUMENT_REMOVED', docType: slot.docType });
      }
    }

    // Prepare attachment list without cleared or about-to-be-replaced entries before GCS upload
    const retainedAttachments = existingAttachments.filter((att: any) => {
      const canonical = normalizeDocTypeCanonical(att?.docType || att?.canonicalDocType || att?.type || '');
      return !clearedDocTypes.has(canonical) && !replacedDocTypes.has(canonical);
    });
    updatedPayload.attachments = retainedAttachments;

    const gcsService = this.getActiveGcsService();
    const gcsPrep = await this.persistSubmissionAttachmentsToGcs(
      canonicalSubId,
      updatedPayload,
      now,
      gcsService
    );
    if (!gcsPrep.ok) {
      return {
        status: 'error',
        statusCode: gcsPrep.statusCode,
        code: gcsPrep.code,
        message: gcsPrep.message,
        requestId: input.requestId,
      };
    }

    updates.attachments = gcsPrep.attachments;
    updates.assetHistory = nextAssetHistory;
    updatedPayload.attachments = gcsPrep.attachments;
    updatedPayload.assetHistory = nextAssetHistory;
    updatedPayload.version = nextVersion;
    updatedPayload.revisionNumber = nextVersion;
    updatedPayload.updatedAt = now;

    // Promote newly uploaded GCS URIs onto top-level & nested containers
    for (const [k, v] of Object.entries(gcsPrep.promotedTopFields)) {
      const slot = ATTACHMENT_SLOT_DESCRIPTORS.find((d) => d.primaryFieldKey === k);
      if (slot) {
        syncSlotValueAcrossRecord(updatedPayload, updates, slot, v);
      } else {
        updates[k] = v;
      }
    }

    // When GCS is inactive (unit tests/mock env), still promote binary replacement cleanly
    if (!gcsService) {
      for (const { slot, value } of directMockSlotPromotions) {
        syncSlotValueAcrossRecord(updatedPayload, updates, slot, value);
      }
    }

    // Recompute authoritative boolean presence flags
    for (const slot of ATTACHMENT_SLOT_DESCRIPTORS) {
      const hasFlag = HAS_DOC_FLAG_MAP[slot.docType];
      if (!hasFlag) continue;
      if (clearedDocTypes.has(slot.docType)) {
        updates[hasFlag] = false;
        updatedPayload[hasFlag] = false;
        continue;
      }
      const inAttachments = gcsPrep.attachments.some(
        (att: any) => normalizeDocTypeCanonical(att?.docType || att?.canonicalDocType || att?.type || '') === slot.docType
      );
      const present = Boolean(
        inAttachments ||
        gcsPrep.promotedTopFields[slot.primaryFieldKey] ||
        findExistingSlotRef(updatedPayload, slot) ||
        findExistingSlotRef(updates, slot)
      );
      updates[hasFlag] = present;
      updatedPayload[hasFlag] = present;
    }

    updates.payload = updatedPayload;

    if (patchObj.status) updates.status = patchObj.status;
    if (patchObj.editReason !== undefined) updates.editReason = patchObj.editReason;
    if (patchObj.childName || patchObj.demographics?.childName) {
      updates.childName = patchObj.childName || patchObj.demographics?.childName;
    }
    if (patchObj.state || patchObj.demographics?.state) {
      const rawSt = patchObj.state || patchObj.demographics?.state;
      updates.state = canonicalizeStateName(rawSt) || rawSt;
    }
    if (patchObj.district || patchObj.demographics?.district) {
      updates.district = patchObj.district || patchObj.demographics?.district;
    }
    if (patchObj.artStatus || patchObj.health?.artStatus) {
      updates.artStatus = patchObj.artStatus || patchObj.health?.artStatus;
    }
    if (patchObj.vlStatus || patchObj.health?.vlStatus) {
      updates.vlStatus = patchObj.vlStatus || patchObj.health?.vlStatus;
    }
    if (patchObj.attendance || patchObj.educationStatus?.attendance) {
      updates.attendanceStatus = patchObj.attendance || patchObj.educationStatus?.attendance;
    }
    if (patchObj.formSubmittedBy || patchObj.finalReview?.formSubmittedBy) {
      updates.submittedBy = patchObj.formSubmittedBy || patchObj.finalReview?.formSubmittedBy;
    }
    if (patchObj.approvedAllianceIndia !== undefined || patchObj.finalReview?.approvedAllianceIndia !== undefined) {
      const rawApp = patchObj.approvedAllianceIndia ?? patchObj.finalReview?.approvedAllianceIndia;
      updates.approvedAllianceIndia = rawApp;
      const approvedBool = String(rawApp).toUpperCase() === 'APPROVED';
      updates.approvalStatus = approvedBool ? 'APPROVED' : rawApp;
      updates.isApproved = approvedBool;
    }

    const integrity = stampSubmissionRowIntegrity(existing, updates);

    if (db && actualDocRef) {
      await actualDocRef.update(integrity.stampedUpdates);
    } else if (existing) {
      Object.assign(existing, integrity.stampedUpdates);
    }

    for (const ev of docAuditEvents) {
      await this.recordAuditEvent({
        eventType: ev.eventType,
        submissionId: canonicalSubId,
        uniqueId: resolvedUniqueId,
        docType: ev.docType,
        previousRevision: currentVersion,
        newRevision: nextVersion,
        actorId: input.actorId || 'system',
        actorRole: input.actorRole || 'SYSTEM',
        timestamp: now,
        requestId: input.requestId,
        previousAssetPreserved: true,
      });
    }

    // Mirror update to Google Sheets
    if (this.gatewayClient) {
      try {
        await this.gatewayClient.callGateway({
          action: 'update',
          uniqueId: resolvedUniqueId,
          data: patch,
          payload: patch,
          patch,
          idempotencyKey: input.idempotencyKey,
        });
      } catch (mirrorErr) {
        console.warn(`[FIRESTORE_MIRROR] Update mirror failed for ${resolvedUniqueId}:`, mirrorErr);
      }
    }

    return {
      status: 'success',
      statusCode: 200,
      acknowledged: true,
      uniqueId: resolvedUniqueId,
      remoteSubmissionId: existing.id || submissionId,
      version: nextVersion,
      revisionNumber: nextVersion,
      rowVersion: integrity.rowVersion,
      rowHash: integrity.rowHash,
      updatedAt: now,
      submissionStatus: updates.status || existing.status,
      requestId: input.requestId,
    };
  }

  /**
   * GET: Retrieves submission by ID from Firestore (supporting docId, uniqueId, or clientSubmissionId).
   * Excludes soft-deleted tombstones unless options.includeDeleted is true.
   */
  public async getSubmission(
    id: string,
    session?: any,
    options?: { includeDeleted?: boolean }
  ): Promise<any> {
    const isDeletedRecord = (rec: any) =>
      Boolean(rec && (rec.deletedAt || rec.isDeleted === true || rec.status === 'DELETED'));

    const db = await this.getDb();
    if (db) {
      const resolved = await this.resolveSubmissionDoc(id, db);
      if (!resolved) return null;
      if (!options?.includeDeleted && isDeletedRecord(resolved.data)) {
        return null;
      }
      return resolved.data;
    }
    const mockRec = this.resolveMockSubmission(id);
    if (!mockRec) return null;
    if (!options?.includeDeleted && isDeletedRecord(mockRec)) {
      return null;
    }
    return mockRec;
  }

  /**
   * LIST: Queries submissions with optional state/district filtering and cursor pagination.
   */
  public async listSubmissions(
    params: CanonicalListParams & { includeDeleted?: boolean } = {},
    session?: any
  ): Promise<any> {
    const limit = params.limit || 50;
    const includeDeleted = Boolean(params.includeDeleted);
    const isDeletedRecord = (rec: any) =>
      Boolean(rec && (rec.deletedAt || rec.isDeleted === true || rec.status === 'DELETED'));
    const db = await this.getDb();

    if (db) {
      let query = db.collection('submissions').orderBy('submissionTime', 'desc');
      if (params.state && params.state !== '*' && params.state.toUpperCase() !== 'ALL') {
        const variants = getStateQueryVariants(params.state);
        if (variants.length > 0) {
          query = query.where('state', 'in', variants);
        }
      }
      if (params.district && params.district !== '*' && params.district.toUpperCase() !== 'ALL') {
        query = query.where('district', '==', params.district);
      }
      if (params.status && params.status !== '*' && params.status.toUpperCase() !== 'ALL') {
        query = query.where('status', '==', params.status);
      }
      if (params.cursor) {
        query = query.startAfter(params.cursor);
      }

      const snap = await query.limit(limit).get();
      const rawItems = snap.docs.map((d: any) => d.data());
      const items = includeDeleted
        ? rawItems
        : rawItems.filter((item: any) => !isDeletedRecord(item));
      const hasMore = snap.docs.length === limit;
      const lastRaw = rawItems[rawItems.length - 1];
      const nextCursor = hasMore && lastRaw ? (lastRaw.submissionTime || lastRaw.id) : null;
      return {
        items,
        totalCount: items.length,
        hasMore,
        nextCursor,
      };
    }

    let items = Array.from(this.mockSubmissions.values());
    if (!includeDeleted) {
      items = items.filter((i) => !isDeletedRecord(i));
    }
    if (params.state && params.state !== '*' && params.state.toUpperCase() !== 'ALL') {
      const variants = getStateQueryVariants(params.state);
      items = items.filter((i) => variants.some((v) => v.toLowerCase() === (i.state || '').toLowerCase()));
    }
    if (params.district && params.district !== '*' && params.district.toUpperCase() !== 'ALL') {
      const targetDistrict = params.district.toLowerCase();
      items = items.filter((i) => (i.district || '').toLowerCase() === targetDistrict);
    }
    if (params.status && params.status !== '*' && params.status.toUpperCase() !== 'ALL') {
      const targetStatus = params.status.toLowerCase();
      items = items.filter((i) => (i.status || '').toLowerCase() === targetStatus);
    }
    items.sort((a, b) => (b.submissionTime || '').localeCompare(a.submissionTime || ''));

    const paginated = items.slice(0, limit);
    const hasMore = items.length > limit;
    const nextCursor = hasMore && paginated.length > 0 ? (paginated[paginated.length - 1].submissionTime || paginated[paginated.length - 1].id) : null;

    return {
      items: paginated,
      totalCount: items.length,
      hasMore,
      nextCursor,
    };
  }

  /**
   * Supervisor List DTOs with status filtering.
   */
  public async listSupervisorSubmissions(
    params: CanonicalListParams = {},
    session?: any
  ): Promise<{ items: SupervisorListDTO[]; nextCursor: string | null; totalCount: number }> {
    const res = await this.listSubmissions(params, session);
    const dtos: SupervisorListDTO[] = res.items.map((i: any) => {
      const p = i.payload || {};
      const consolidatedDocs = resolveConsolidatedDocuments({ ...p, ...i, payload: p }).docs;
      const resolvedEduStatus = extractEducationStatusString({ ...p, ...i, payload: p });
      return {
        uniqueId: i.uniqueId || i.id,
        remoteSubmissionId: i.id,
        revisionNumber: i.revisionNumber || 1,
        version: i.version || 1,
        submissionTime: i.submissionTime || '',
        submittedBy: i.submittedBy || '',
        consentObtained: p.consentObtained || 'Yes',
        hasSignature: consolidatedDocs.caregiverSignature.present,
        visitDate: p.visitDate || '',
        interviewerName: i.submittedBy || '',
        childName: i.childName || '',
        dob: p.dob || '',
        age: Number(p.age) || 0,
        gender: p.gender || '',
        orphanStatus: p.orphanStatus || '',
        caregiverName: p.caregiverName || '',
        caregiverRelation: p.caregiverRelation || '',
        caregiverContact: p.caregiverContact || '',
        address: p.address || '',
        state: i.state || '',
        district: i.district || '',
        accountHolderName: p.accountHolderName || '',
        bankAccountNumberMasked: p.bankAccountNumber ? '••••••••' : '',
        bankIfsc: p.bankIfsc || '',
        bankMobile: p.bankMobile || '',
        maskedAadhaar: p.aadhaarNumber ? '••••••••••••' : '',
        hasPassbook: consolidatedDocs.passbookPhoto.present,
        hasAadhaar: consolidatedDocs.aadhaarCardPhoto.present,
        hasChildPhoto: consolidatedDocs.childPhoto.present,
        householdMembers: Number(p.householdMembers) || 0,
        noOfChildren: Number(p.noOfChildren) || 0,
        monthlyIncome: Number(p.monthlyIncome) || 0,
        incomeSource: p.incomeSource || '',
        weightKg: Number(p.weightKg) || 0,
        heightCm: Number(p.heightCm) || 0,
        bmi: Number(p.bmi) || 0,
        bmiCategory: p.bmiCategory || '',
        hb: Number(p.hb) || 0,
        hbCategory: p.hbCategory || '',
        comorbidities: p.comorbidities || '',
        artStatus: i.artStatus || '',
        artRegistrationDate: p.artRegistrationDate || '',
        artIdNumber: p.artIdNumber || '',
        vlStatus: i.vlStatus || '',
        vlDate: p.vlDate || '',
        vlCategory: p.vlCategory || '',
        educationStatus: resolvedEduStatus || p.educationStatus || '',
        schoolName: p.schoolName || '',
        currentClass: p.currentClass || '',
        attendanceStatus: i.attendanceStatus || '',
        totalAnnualEducationCost: Number(p.totalAnnualEducationCost) || 0,
        hasFeeReceipt: consolidatedDocs.feeReceiptPhoto.present,
        hasMarksheet: consolidatedDocs.marksheetPhoto.present,
        remarks: p.remarks || '',
        approvedAllianceIndia: p.approvedAllianceIndia || '',
        reviewConfirmed: Boolean(p.reviewConfirmed),
        organizationName: p.organizationName || '',
        formSubmittedBy: i.submittedBy || '',
        organizationEmail: p.organizationEmail || '',
        syncNeeded: p.syncNeeded || '',
        lastUpdated: i.updatedAt || '',
        submissionStatus: i.status || 'SUBMITTED',
        srName: p.srName || '',
        ssrName: p.ssrName || '',
        guardianStatus: p.guardianStatus || '',
        artMedicineType: p.artMedicineType || '',
        cd4Count: p.cd4Count,
        hasDisability: p.hasDisability || '',
        disabilityType: p.disabilityType || '',
        disabilityCertificateStatus: p.disabilityCertificateStatus || '',
        receivingEducationSchemeBenefit: p.receivingEducationSchemeBenefit || '',
        malnutritionSymptoms: p.malnutritionSymptoms || '',
        educationSchemeNames: p.educationSchemeNames || [],
        educationSchemeNameSpecify: p.educationSchemeNameSpecify || '',
        sheetRowNumber: i.sheetRowNumber,
      };
    });

    return {
      items: dtos,
      totalCount: dtos.length,
      nextCursor: null,
    };
  }

  /**
   * SOFT DELETE: Tombstones document in Firestore (deletedAt/deletedBy/deleteReason)
   * instead of erasing, and mirrors trash request best-effort to Sheets/Drive.
   */
  public async deleteSubmission(
    id: string,
    context?: {
      actorId?: string;
      actorName?: string;
      actorRole?: string;
      reason?: string;
      deletedAt?: string;
      requestId?: string;
    }
  ): Promise<any> {
    const db = await this.getDb();
    const now = context?.deletedAt || new Date().toISOString();
    let existing: any = null;
    let resolvedRef: any = null;

    if (db) {
      const resolved = await this.resolveSubmissionDoc(id, db);
      if (!resolved) {
        return {
          success: false,
          status: 'error',
          statusCode: 404,
          code: 'NOT_FOUND',
          message: `Submission ${id} not found in Firestore.`,
        };
      }
      existing = resolved.data;
      resolvedRef = resolved.ref;
    } else {
      existing = this.resolveMockSubmission(id);
      if (!existing) {
        return {
          success: false,
          status: 'error',
          statusCode: 404,
          code: 'NOT_FOUND',
          message: `Submission ${id} not found.`,
        };
      }
    }

    const resolvedId = existing.id || id;
    const resolvedUniqueId = existing.uniqueId || existing['1\nUnique Identifier'] || resolvedId;

    if (existing.deletedAt || existing.isDeleted === true || existing.status === 'DELETED') {
      return {
        success: true,
        status: 'success',
        statusCode: 200,
        deleted: true,
        softDeleted: true,
        alreadyDeleted: true,
        id: resolvedId,
        uniqueId: resolvedUniqueId,
        deletedAt: existing.deletedAt,
        deletedBy: existing.deletedBy,
        reason: existing.deleteReason,
        message: `Record ${resolvedId} is already soft-deleted.`,
      };
    }

    const cleanReason = (context?.reason || '').trim() || 'Deleted by Administration';
    const tombstone: Record<string, any> = {
      deletedAt: now,
      deletedBy: context?.actorId || 'system',
      deletedByName: context?.actorName || context?.actorId || 'System',
      deletedByRole: context?.actorRole || 'LEADERSHIP',
      deleteReason: cleanReason,
      previousStatus: existing.previousStatus || (existing.status !== 'DELETED' ? existing.status : 'SUBMITTED') || 'SUBMITTED',
      status: 'DELETED',
      isDeleted: true,
      updatedAt: now,
    };
    const integrity = stampSubmissionRowIntegrity(existing, tombstone);

    if (db && resolvedRef) {
      await resolvedRef.update(integrity.stampedUpdates);
    } else if (existing) {
      Object.assign(existing, integrity.stampedUpdates);
    }

    // Clean up associated GCS attachment objects best-effort when STORAGE_PROVIDER=gcs
    const gcsService = this.getActiveGcsService();
    if (gcsService) {
      const gcsUris = collectGcsUrisFromRecord(existing);
      if (gcsUris.length > 0) {
        await Promise.allSettled(gcsUris.map((uri) => gcsService.deleteAttachment(uri)));
      }
    }

    if (this.gatewayClient) {
      try {
        await this.gatewayClient.callGateway({
          action: 'delete',
          softDelete: true,
          uniqueId: resolvedUniqueId,
          submissionId: resolvedId,
          remoteSubmissionId: resolvedId,
          deletedAt: now,
          deletedBy: tombstone.deletedBy,
          reason: cleanReason,
          state: existing.state || existing.payload?.state || '',
          requestId: context?.requestId,
        });
      } catch (mirrorErr: any) {
        console.warn(`[FIRESTORE_MIRROR] Soft delete mirror failed for ${resolvedUniqueId}:`, mirrorErr?.message);
      }
    }

    return {
      success: true,
      status: 'success',
      statusCode: 200,
      deleted: true,
      softDeleted: true,
      id: resolvedId,
      uniqueId: resolvedUniqueId,
      deletedAt: now,
      deletedBy: tombstone.deletedBy,
      reason: cleanReason,
      rowVersion: integrity.rowVersion,
      rowHash: integrity.rowHash,
      message: `Record ${resolvedId} soft-deleted successfully.`,
    };
  }

  /**
   * RESTORE: Restores a soft-deleted submission tombstone and marks it active.
   */
  public async restoreSubmission(
    id: string,
    context?: {
      actorId?: string;
      actorName?: string;
      actorRole?: string;
      reason?: string;
      requestId?: string;
    }
  ): Promise<any> {
    const db = await this.getDb();
    const now = new Date().toISOString();
    let existing: any = null;
    let resolvedRef: any = null;

    if (db) {
      const resolved = await this.resolveSubmissionDoc(id, db);
      if (!resolved) {
        return {
          success: false,
          status: 'error',
          statusCode: 404,
          code: 'NOT_FOUND',
          message: `Submission ${id} not found in Firestore.`,
        };
      }
      existing = resolved.data;
      resolvedRef = resolved.ref;
    } else {
      existing = this.resolveMockSubmission(id);
      if (!existing) {
        return {
          success: false,
          status: 'error',
          statusCode: 404,
          code: 'NOT_FOUND',
          message: `Submission ${id} not found.`,
        };
      }
    }

    const resolvedId = existing.id || id;
    const resolvedUniqueId = existing.uniqueId || existing['1\nUnique Identifier'] || resolvedId;
    if (!existing.deletedAt && existing.isDeleted !== true && existing.status !== 'DELETED') {
      return {
        success: false,
        status: 'error',
        statusCode: 409,
        code: 'NOT_DELETED',
        message: `Record ${resolvedId} is not soft-deleted.`,
      };
    }

    const restoredStatus =
      existing.previousStatus && existing.previousStatus !== 'DELETED' ? existing.previousStatus : 'SUBMITTED';
    const restoreUpdates: Record<string, any> = {
      deletedAt: null,
      deletedBy: null,
      deletedByName: null,
      deletedByRole: null,
      deleteReason: null,
      isDeleted: false,
      status: restoredStatus,
      restoredAt: now,
      restoredBy: context?.actorId || 'system',
      restoreReason: (context?.reason || '').trim() || 'Restored by Administration',
      updatedAt: now,
    };
    const integrity = stampSubmissionRowIntegrity(existing, restoreUpdates);

    if (db && resolvedRef) {
      await resolvedRef.update(integrity.stampedUpdates);
    } else if (existing) {
      Object.assign(existing, integrity.stampedUpdates);
    }

    if (this.gatewayClient) {
      try {
        await this.gatewayClient.callGateway({
          action: 'restore',
          uniqueId: resolvedUniqueId,
          submissionId: resolvedId,
          remoteSubmissionId: resolvedId,
          data: existing.payload || existing,
          payload: existing.payload || existing,
          restoredAt: now,
          restoredBy: restoreUpdates.restoredBy,
          requestId: context?.requestId,
        });
      } catch (mirrorErr: any) {
        console.warn(`[FIRESTORE_MIRROR] Restore mirror failed for ${resolvedUniqueId}:`, mirrorErr?.message);
      }
    }

    return {
      success: true,
      status: 'success',
      statusCode: 200,
      restored: true,
      id: resolvedId,
      remoteSubmissionId: resolvedId,
      uniqueId: resolvedUniqueId,
      restoredAt: now,
      restoredBy: restoreUpdates.restoredBy,
      rowVersion: integrity.rowVersion,
      rowHash: integrity.rowHash,
      message: `Record ${resolvedId} restored successfully.`,
    };
  }

  /**
   * UPDATE ASSET: Updates document attachment metadata and mirrors replacement to Google Apps Script / Google Drive.
   */
  public async updateAsset(input: CanonicalReplaceAssetInput): Promise<CanonicalSubmissionResult> {
    const { submissionId, docType, fileData } = input;
    const db = await this.getDb();
    const now = new Date().toISOString();

    let existing: any = null;
    let resolvedRef: any = null;

    if (db) {
      const resolved = await this.resolveSubmissionDoc(submissionId, db);
      if (!resolved || resolved.data.deletedAt || resolved.data.isDeleted === true || resolved.data.status === 'DELETED') {
        return {
          status: 'error',
          statusCode: 404,
          code: 'NOT_FOUND',
          message: `Submission ${submissionId} not found.`,
        };
      }
      existing = resolved.data;
      resolvedRef = resolved.ref;
    } else {
      existing = this.resolveMockSubmission(submissionId);
      if (!existing || existing.deletedAt || existing.isDeleted === true || existing.status === 'DELETED') {
        return {
          status: 'error',
          statusCode: 404,
          code: 'NOT_FOUND',
          message: `Submission ${submissionId} not found.`,
        };
      }
    }

    const resolvedUniqueId = existing.uniqueId || existing['1\nUnique Identifier'] || submissionId;
    const currentRevision = Number(existing.version || existing.revisionNumber || 1);
    const expectedRev =
      input.expectedRevision !== undefined ? input.expectedRevision : input.expectedVersion;
    if (expectedRev !== undefined && currentRevision !== expectedRev) {
      return {
        status: 'conflict',
        statusCode: 409,
        code: 'OCC_CONFLICT',
        message: `OCC conflict during asset replacement: expected revision ${expectedRev} but current revision is ${currentRevision}.`,
        currentVersion: currentRevision,
        expectedVersion: expectedRev,
        requestId: input.requestId,
      };
    }

    const normDocType = String(docType || '').toLowerCase();
    const fieldMap: Record<string, string> = {
      passbookphoto: 'passbookPhotoUrl',
      passbook: 'passbookPhotoUrl',
      aadhaarcardphoto: 'aadhaarCardPhotoUrl',
      aadhaar: 'aadhaarCardPhotoUrl',
      childphoto: 'childPhotoUrl',
      photo: 'childPhotoUrl',
      feereceiptphoto: 'feeReceiptPhotoUrl',
      feereceipt: 'feeReceiptPhotoUrl',
      fee_receipt: 'feeReceiptPhotoUrl',
      marksheetphoto: 'marksheetPhotoUrl',
      marksheet: 'marksheetPhotoUrl',
      signature: 'signatureDataUrl',
      signaturedataurl: 'signatureDataUrl',
    };
    const fieldKey = fieldMap[normDocType] ||
      (normDocType.includes('passbook') ? 'passbookPhotoUrl' :
       normDocType.includes('aadhaar') ? 'aadhaarCardPhotoUrl' :
       normDocType.includes('fee') ? 'feeReceiptPhotoUrl' :
       normDocType.includes('mark') ? 'marksheetPhotoUrl' :
       normDocType.includes('sig') ? 'signatureDataUrl' :
       normDocType.includes('photo') ? 'childPhotoUrl' : undefined);

    let cellFormula: string | undefined;
    let newFileId: string | undefined;
    let newRevision: number = (existing.version || existing.revisionNumber || 1) + 1;

    const canonicalDocType = normalizeDocTypeCanonical(docType);
    const gcsService = this.getActiveGcsService();
    const parsedAsset = gcsService
      ? decodeBinaryAttachmentInput(
          (input as any).buffer || fileData,
          canonicalDocType,
          (input as any).fileName,
          (input as any).mimeType
        )
      : null;

    if (gcsService && parsedAsset) {
      if (!['image/jpeg', 'image/png', 'image/webp', 'application/pdf'].includes(parsedAsset.mimeType)) {
        return {
          status: 'error',
          statusCode: 415,
          code: 'UNSUPPORTED_MEDIA_TYPE',
          message: `Unsupported MIME type '${parsedAsset.mimeType}'.`,
          requestId: input.requestId,
        };
      }
      if (parsedAsset.buffer.length > 3 * 1024 * 1024) {
        return {
          status: 'error',
          statusCode: 413,
          code: 'ASSET_TOO_LARGE',
          message: `Attachment size ${parsedAsset.buffer.length} bytes exceeds maximum limit.`,
          requestId: input.requestId,
        };
      }
    }

    // Mirror replacement to Google Apps Script / Drive
    if (this.gatewayClient) {
      try {
        const gasRes = await this.gatewayClient.callGateway({
          action: 'replaceAsset',
          remoteSubmissionId: existing.id || submissionId,
          submissionId: resolvedUniqueId,
          uniqueId: resolvedUniqueId,
          slotPrefix: docType,
          docType,
          fileDataUrl: fileData,
          fileData,
          expectedRevision: input.expectedRevision !== undefined ? input.expectedRevision : input.expectedVersion,
          expectedVersion: input.expectedRevision !== undefined ? input.expectedRevision : input.expectedVersion,
          expectedCurrentCellStateHash: input.expectedCurrentCellStateHash,
          requestId: input.requestId,
        });

        if (gasRes && (gasRes.status === 'success' || gasRes.statusCode === 200)) {
          cellFormula = gasRes.cellFormula;
          newFileId = gasRes.newFileId;
          if (gasRes.newRevision) newRevision = gasRes.newRevision;
        } else if (gasRes && gasRes.code === 'OCC_CONFLICT') {
          return {
            status: 'conflict',
            statusCode: 409,
            code: 'OCC_CONFLICT',
            message: gasRes.message || 'OCC conflict during asset replacement.',
            requestId: input.requestId,
          };
        }
      } catch (err: any) {
        console.warn(`[FIRESTORE_MIRROR] replaceAsset mirror failed for ${resolvedUniqueId}:`, err?.message);
      }
    }

    const targetSubmissionIdForGcs = existing.id || existing.clientSubmissionId || submissionId;
    let gcsUri: string | undefined;
    let gcsMetadata: Record<string, any> | undefined;

    if (gcsService && parsedAsset) {
      const uploadRes = await this.uploadAttachmentToGcsOrFail(
        gcsService,
        targetSubmissionIdForGcs,
        canonicalDocType,
        parsedAsset,
        now
      );
      if (!uploadRes.ok) {
        return {
          status: 'error',
          statusCode: uploadRes.statusCode,
          code: uploadRes.code,
          message: uploadRes.message,
          requestId: input.requestId,
        };
      }
      gcsUri = uploadRes.gcsUri;
      gcsMetadata = uploadRes.metadata;
    }

    const existingAttachments = Array.isArray(existing.attachments) ? existing.attachments : [];
    const supersededAttachments = existingAttachments.filter(
      (att: any) => normalizeDocTypeCanonical(att?.docType || att?.canonicalDocType || att?.type || '') === canonicalDocType
    );
    const existingAssetHistory = Array.isArray(existing.assetHistory) ? existing.assetHistory : [];
    const prevLatestAtt = supersededAttachments[supersededAttachments.length - 1];

    const assetHistoryEntry = {
      docType: canonicalDocType,
      status: 'SUPERSEDED',
      previousRevision: currentRevision,
      newRevision,
      replacedAt: now,
      actorId: input.actorId || 'system',
      actorRole: input.actorRole || 'SYSTEM',
      requestId: input.requestId,
      previousAssetPreserved: true,
      ...(prevLatestAtt?.sha256 ? { previousSha256: prevLatestAtt.sha256 } : {}),
      ...(prevLatestAtt?.newFileId ? { previousFileId: prevLatestAtt.newFileId } : {}),
      ...(newFileId ? { newFileId } : {}),
    };
    const nextAssetHistory = [...existingAssetHistory, assetHistoryEntry];

    const attachments = gcsUri
      ? existingAttachments.filter(
          (att: any) => normalizeDocTypeCanonical(att?.docType || att?.canonicalDocType || att?.type || '') !== canonicalDocType
        )
      : [...existingAttachments];

    if (gcsUri && gcsMetadata) {
      attachments.push({
        ...gcsMetadata,
        docType,
        canonicalDocType,
        ...(newFileId ? { newFileId } : {}),
        ...(cellFormula ? { driveCellFormula: cellFormula } : {}),
        updatedAt: now,
      });
    } else {
      attachments.push({
        docType,
        canonicalDocType,
        fileDataPreview: typeof fileData === 'string' ? fileData.substring(0, 64) : '',
        newFileId,
        cellFormula,
        updatedAt: now,
      });
    }

    const updatePayload: Record<string, any> = {
      version: newRevision,
      revisionNumber: newRevision,
      attachments,
      assetHistory: nextAssetHistory,
      updatedAt: now,
    };

    if (fieldKey) {
      const storedVal = gcsUri || cellFormula || fileData;
      updatePayload[fieldKey] = storedVal;
      const hasFlag = HAS_DOC_FLAG_MAP[canonicalDocType];
      if (hasFlag) {
        updatePayload[hasFlag] = true;
      }
      const clonedPayload = existing.payload ? clonePayloadValue(existing.payload) : undefined;
      if (clonedPayload && typeof clonedPayload === 'object') {
        clonedPayload[fieldKey] = storedVal;
        clonedPayload.version = newRevision;
        clonedPayload.revisionNumber = newRevision;
        clonedPayload.updatedAt = now;
        if (hasFlag) {
          clonedPayload[hasFlag] = true;
        }
        const descriptor = getSlotDescriptorForDocType(canonicalDocType);
        if (descriptor) {
          for (const container of descriptor.nestedContainers) {
            if (clonedPayload[container.containerKey] && typeof clonedPayload[container.containerKey] === 'object') {
              clonedPayload[container.containerKey][descriptor.primaryFieldKey] = storedVal;
              for (const k of container.keys) {
                if (clonedPayload[container.containerKey][k] !== undefined) {
                  clonedPayload[container.containerKey][k] = storedVal;
                }
              }
            }
          }
          if (clonedPayload.raw_payload && typeof clonedPayload.raw_payload === 'object') {
            clonedPayload.raw_payload[fieldKey] = storedVal;
          }
        }
        clonedPayload.attachments = attachments;
        clonedPayload.assetHistory = nextAssetHistory;
        updatePayload.payload = clonedPayload;
      }
    }

    const integrity = stampSubmissionRowIntegrity(existing, updatePayload);

    if (db && resolvedRef) {
      await resolvedRef.update(integrity.stampedUpdates);
    } else if (existing) {
      Object.assign(existing, integrity.stampedUpdates);
    }

    await this.recordAuditEvent({
      eventType: 'DOCUMENT_REPLACED',
      submissionId: targetSubmissionIdForGcs,
      uniqueId: resolvedUniqueId,
      docType: canonicalDocType,
      previousRevision: currentRevision,
      newRevision,
      actorId: input.actorId || 'system',
      actorRole: input.actorRole || 'SYSTEM',
      timestamp: now,
      requestId: input.requestId,
      previousAssetPreserved: true,
    });

    return {
      status: 'success',
      statusCode: 200,
      acknowledged: true,
      remoteSubmissionId: existing.id || submissionId,
      uniqueId: resolvedUniqueId,
      docType,
      cellFormula,
      gcsUri,
      newFileId,
      previousFileId: prevLatestAtt?.newFileId,
      oldAssetStatus: 'SUPERSEDED',
      newRevision,
      version: newRevision,
      revisionNumber: newRevision,
      rowVersion: integrity.rowVersion,
      rowHash: integrity.rowHash,
      updatedAt: now,
      requestId: input.requestId,
    };
  }

  /**
   * DELETE ASSET (non-destructive): Clears active reference from a single document slot,
   * retains the underlying GCS object untouched, records it in assetHistory, and writes
   * a DOCUMENT_REMOVED audit event.
   */
  public async deleteAsset(input: {
    submissionId: string;
    docType: string;
    expectedRevision?: number;
    expectedVersion?: number;
    actorId?: string;
    actorRole?: string;
    reason?: string;
    requestId?: string;
  }): Promise<CanonicalSubmissionResult> {
    const { submissionId, docType } = input;
    const now = new Date().toISOString();
    const db = await this.getDb();

    let existing: any = null;
    let resolvedRef: any = null;
    if (db) {
      const resolved = await this.resolveSubmissionDoc(submissionId, db);
      if (!resolved || resolved.data.deletedAt || resolved.data.isDeleted === true || resolved.data.status === 'DELETED') {
        return {
          status: 'error',
          statusCode: 404,
          code: 'NOT_FOUND',
          message: `Submission ${submissionId} not found.`,
        };
      }
      existing = resolved.data;
      resolvedRef = resolved.ref;
    } else {
      existing = this.resolveMockSubmission(submissionId);
      if (!existing || existing.deletedAt || existing.isDeleted === true || existing.status === 'DELETED') {
        return {
          status: 'error',
          statusCode: 404,
          code: 'NOT_FOUND',
          message: `Submission ${submissionId} not found.`,
        };
      }
    }

    const currentRevision = Number(existing.version || existing.revisionNumber || 1);
    const expectedRev = input.expectedRevision !== undefined ? input.expectedRevision : input.expectedVersion;
    if (expectedRev !== undefined && currentRevision !== expectedRev) {
      return {
        status: 'conflict',
        statusCode: 409,
        code: 'OCC_CONFLICT',
        message: `OCC conflict during document removal: expected revision ${expectedRev} but current revision is ${currentRevision}.`,
        currentVersion: currentRevision,
        expectedVersion: expectedRev,
        requestId: input.requestId,
      };
    }

    const slot = getSlotDescriptorForDocType(docType);
    if (!slot) {
      return {
        status: 'error',
        statusCode: 400,
        code: 'INVALID_DOC_TYPE',
        message: `Unsupported document slot '${docType}'.`,
        requestId: input.requestId,
      };
    }

    const resolvedUniqueId = existing.uniqueId || existing['1\nUnique Identifier'] || submissionId;
    const targetSubmissionId = existing.id || existing.clientSubmissionId || submissionId;
    const newRevision = currentRevision + 1;
    const existingAttachments = Array.isArray(existing.attachments) ? clonePayloadValue(existing.attachments) : [];
    const removedAtt = existingAttachments.find(
      (att: any) => normalizeDocTypeCanonical(att?.docType || att?.canonicalDocType || att?.type || '') === slot.docType
    );
    const prevRef = findExistingSlotRef(existing, slot) || removedAtt?.gcsUri || removedAtt?.url;
    const existingAssetHistory = Array.isArray(existing.assetHistory) ? clonePayloadValue(existing.assetHistory) : [];

    const nextAssetHistory = [
      ...existingAssetHistory,
      {
        docType: slot.docType,
        status: 'REMOVED',
        previousRevision: currentRevision,
        newRevision,
        removedAt: now,
        actorId: input.actorId || 'system',
        actorRole: input.actorRole || 'SYSTEM',
        requestId: input.requestId,
        previousAssetPreserved: true,
        ...(input.reason ? { reason: input.reason } : {}),
        ...(removedAtt?.sha256 ? { previousSha256: removedAtt.sha256 } : {}),
        ...(removedAtt?.newFileId ? { previousFileId: removedAtt.newFileId } : {}),
      },
    ];

    const attachments = existingAttachments.filter(
      (att: any) => normalizeDocTypeCanonical(att?.docType || att?.canonicalDocType || att?.type || '') !== slot.docType
    );

    const updatePayload: Record<string, any> = {
      version: newRevision,
      revisionNumber: newRevision,
      attachments,
      assetHistory: nextAssetHistory,
      updatedAt: now,
    };

    for (const k of getAllKeysForSlot(slot)) {
      updatePayload[k] = '';
    }
    const hasFlag = HAS_DOC_FLAG_MAP[slot.docType];
    if (hasFlag) {
      updatePayload[hasFlag] = false;
    }

    const clonedPayload = existing.payload ? clonePayloadValue(existing.payload) : undefined;
    if (clonedPayload && typeof clonedPayload === 'object') {
      clearSlotKeysInObject(clonedPayload, slot);
      clonedPayload.attachments = attachments;
      clonedPayload.assetHistory = nextAssetHistory;
      clonedPayload.version = newRevision;
      clonedPayload.revisionNumber = newRevision;
      clonedPayload.updatedAt = now;
      updatePayload.payload = clonedPayload;
    }

    const integrity = stampSubmissionRowIntegrity(existing, updatePayload);
    if (db && resolvedRef) {
      await resolvedRef.update(integrity.stampedUpdates);
    } else if (existing) {
      Object.assign(existing, integrity.stampedUpdates);
    }

    await this.recordAuditEvent({
      eventType: 'DOCUMENT_REMOVED',
      submissionId: targetSubmissionId,
      uniqueId: resolvedUniqueId,
      docType: slot.docType,
      previousRevision: currentRevision,
      newRevision,
      actorId: input.actorId || 'system',
      actorRole: input.actorRole || 'SYSTEM',
      timestamp: now,
      requestId: input.requestId,
      previousAssetPreserved: Boolean(prevRef),
    });

    return {
      status: 'success',
      statusCode: 200,
      acknowledged: true,
      remoteSubmissionId: targetSubmissionId,
      uniqueId: resolvedUniqueId,
      docType: slot.docType,
      oldAssetStatus: 'REMOVED',
      newRevision,
      version: newRevision,
      revisionNumber: newRevision,
      rowVersion: integrity.rowVersion,
      rowHash: integrity.rowHash,
      updatedAt: now,
      requestId: input.requestId,
    };
  }

  private buildSnapshotItem(docId: string, data: Record<string, any>): ReconcileSnapshotItem {
    const isDeleted = Boolean(data.deletedAt || data.isDeleted === true || data.is_deleted === true || data.status === 'DELETED');
    const rowVersion =
      typeof data.rowVersion === 'number' && Number.isFinite(data.rowVersion) && data.rowVersion >= 1
        ? data.rowVersion
        : typeof data.row_version === 'number' && Number.isFinite(data.row_version) && data.row_version >= 1
          ? data.row_version
          : Number(data.version || data.revisionNumber || 1) || 1;
    const rowHash =
      typeof data.rowHash === 'string' && /^[a-f0-9]{64}$/i.test(data.rowHash)
        ? data.rowHash
        : computeSubmissionRowHash(data);

    const payload = data.payload && typeof data.payload === 'object' ? data.payload : {};
    const demo = payload.demographics && typeof payload.demographics === 'object' ? payload.demographics : data.demographics || {};
    const state = String(
      data.state ||
      demo.state ||
      payload.state ||
      data['18\nState'] ||
      ''
    ).trim();

    return {
      id: docId,
      uniqueId: String(data.uniqueId || data['1\nUnique Identifier'] || data.clientSubmissionId || data.id || docId).trim(),
      submissionId: String(data.clientSubmissionId || data.id || docId).trim(),
      state,
      rowVersion,
      rowHash,
      version: Number(data.version || data.revisionNumber || 1) || 1,
      updatedAt: data.updatedAt || data.submissionTime || data.createdAt || null,
      isDeleted,
      deletedAt: data.deletedAt || data.deleted_at || null,
      deletedBy: data.deletedBy || data.deleted_by || null,
      deleteReason: data.deleteReason || data.delete_reason || null,
    };
  }

  /**
   * Keyset-paginated, ID-ordered reconciliation snapshot over all Firestore submissions
   * (both active records and soft-deleted tombstones) without leaking child PII.
   */
  public async listReconcileSnapshot(
    params: { afterId?: string; limit?: number } = {}
  ): Promise<ReconcileSnapshotPage> {
    const limit = Math.min(Math.max(Math.trunc(Number(params.limit) || 200), 1), 500);
    const afterId = params.afterId ? String(params.afterId).trim() : '';

    const db = await this.getDb();
    let rawDocs: Array<{ docId: string; data: Record<string, any> }> = [];

    if (db) {
      const col = db.collection('submissions');
      if (typeof col.orderBy === 'function') {
        const firestoreMod = await import('@google-cloud/firestore').catch(() => null as any);
        const docIdField = firestoreMod?.FieldPath?.documentId?.() ?? '__name__';
        let query = col.orderBy(docIdField);
        if (afterId) {
          query = query.startAfter(afterId);
        }
        const snap = await query.limit(limit + 1).get();
        rawDocs = (snap.docs || []).map((d: any) => {
          const data = typeof d.data === 'function' ? d.data() : d;
          return {
            docId: String(d.id || data?.id || ''),
            data,
          };
        });
      } else {
        const snap = await col.get();
        rawDocs = (snap.docs || [])
          .map((d: any) => {
            const data = typeof d.data === 'function' ? d.data() : d;
            return {
              docId: String(d.id || data?.id || ''),
              data,
            };
          })
          .sort((a: { docId: string }, b: { docId: string }) =>
            a.docId < b.docId ? -1 : a.docId > b.docId ? 1 : 0
          )
          .filter((entry: { docId: string }) => !afterId || entry.docId > afterId)
          .slice(0, limit + 1);
      }
    } else {
      rawDocs = Array.from(this.mockSubmissions.entries())
        .map(([docId, data]) => ({ docId: String(docId), data }))
        .sort((a, b) => (a.docId < b.docId ? -1 : a.docId > b.docId ? 1 : 0))
        .filter((entry) => !afterId || entry.docId > afterId)
        .slice(0, limit + 1);
    }

    const hasMore = rawDocs.length > limit;
    const pageRows = hasMore ? rawDocs.slice(0, limit) : rawDocs;
    const items = pageRows.map((entry) => this.buildSnapshotItem(entry.docId, entry.data));
    const nextAfterId = hasMore && pageRows.length > 0 ? pageRows[pageRows.length - 1].docId : null;

    return {
      items,
      nextAfterId,
      hasMore,
      limit,
      sourceEngine: 'firestore',
      generatedAt: new Date().toISOString(),
    };
  }

  /**
   * Fetches full Firestore document payload for on-demand repair of a missing or
   * hash-mismatched Sheet row during reconciliation.
   */
  public async getReconcileSubmissionRecord(submissionId: string): Promise<ReconcileFullRecord | null> {
    const cleanId = String(submissionId || '').trim();
    if (!cleanId) return null;

    const db = await this.getDb();
    let docId = cleanId;
    let data: Record<string, any> | null = null;

    if (db) {
      const resolved = await this.resolveSubmissionDoc(cleanId, db);
      if (!resolved) return null;
      docId = String(resolved.ref?.id || resolved.data.id || cleanId);
      data = resolved.data;
    } else {
      const existing = this.resolveMockSubmission(cleanId);
      if (!existing) return null;
      docId = String(existing.id || cleanId);
      data = existing;
    }

    if (!data) return null;

    const baseItem = this.buildSnapshotItem(docId, data);
    return {
      ...baseItem,
      submissionTime: data.submissionTime || data.createdAt || null,
      revisionNumber: Number(data.revisionNumber || data.version || 1) || 1,
      sheetRowNumber: typeof data.sheetRowNumber === 'number' ? data.sheetRowNumber : null,
      mirrorStatus: data.mirrorStatus || null,
      payload: data.payload && typeof data.payload === 'object' ? { ...data.payload } : {},
      doc: { ...data },
    };
  }

  /**
   * Persists a non-PII audit event to Firestore `audit_events` collection (or mock array).
   * Strips any accidental bucketName, storageKey, gcsUri, or cellFormula before persistence.
   */
  public async recordAuditEvent(event: Record<string, any>): Promise<void> {
    const cleanEvent: Record<string, any> = {};
    for (const [k, v] of Object.entries(event || {})) {
      if (
        ['bucketName', 'storageKey', 'storagePath', 'gcsUri', 'cellFormula', 'driveCellFormula'].includes(k)
      ) {
        continue;
      }
      if (typeof v === 'string' && v.trim().toLowerCase().startsWith('gcs://')) {
        continue;
      }
      cleanEvent[k] = v;
    }
    const timestamp = cleanEvent.timestamp || new Date().toISOString();
    const id = `audit-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const record = {
      id,
      ...cleanEvent,
      timestamp,
    };

    try {
      const db = await this.getDb();
      if (db) {
        await db.collection('audit_events').doc(id).set(record);
      } else {
        this.mockAuditEvents.push(record);
      }
    } catch (err: any) {
      console.warn('[FIRESTORE_AUDIT] Non-fatal audit_events write warning:', err?.message || err);
    }
  }

  /**
   * Queries sanitized audit events for a given submission ID / uniqueId from Firestore `audit_events`.
   */
  public async getSubmissionAuditEvents(submissionId: string, uniqueId?: string): Promise<Array<Record<string, any>>> {
    const targets = new Set<string>([submissionId, ...(uniqueId ? [uniqueId] : [])].filter(Boolean));
    try {
      const db = await this.getDb();
      if (db) {
        const results: Record<string, any>[] = [];
        for (const t of targets) {
          const snap = await db.collection('audit_events').where('submissionId', '==', t).get();
          for (const d of snap.docs || []) {
            results.push(typeof d.data === 'function' ? d.data() : d);
          }
          if (t !== submissionId) {
            const snapU = await db.collection('audit_events').where('uniqueId', '==', t).get();
            for (const d of snapU.docs || []) {
              results.push(typeof d.data === 'function' ? d.data() : d);
            }
          }
        }
        const seen = new Set<string>();
        return results
          .filter((ev) => {
            const key = String(ev.id || `${ev.eventType}-${ev.timestamp}-${ev.docType}`);
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
          })
          .sort((a, b) => String(b.timestamp || '').localeCompare(String(a.timestamp || '')));
      }
      return this.mockAuditEvents
        .filter((ev) => targets.has(String(ev.submissionId || '')) || targets.has(String(ev.uniqueId || '')))
        .sort((a, b) => String(b.timestamp || '').localeCompare(String(a.timestamp || '')));
    } catch (err: any) {
      console.warn('[FIRESTORE_AUDIT] Error reading audit_events:', err?.message || err);
      return [];
    }
  }

  /**
   * Lists raw submission documents from Firestore `submissions` (or mock store) for Program Finance.
   */
  public async listSubmissionsRawForFinance(limitCount = 5000): Promise<any[]> {
    const db = await this.getDb();
    if (db) {
      const snap = await db
        .collection('submissions')
        .orderBy('submissionTime', 'desc')
        .limit(limitCount)
        .get();
      return snap.docs.map((d: any) => ({ ...d.data(), id: d.data()?.id || d.id }));
    }
    const mockRes = await this.listSubmissions({ limit: limitCount });
    return mockRes?.items || [];
  }

  /**
   * Reads all installment documents under `submissions/{docId}/installments`.
   */
  public async getSubmissionFinanceInstallments(docId: string): Promise<any[]> {
    const db = await this.getDb();
    if (!db) return [];
    const resolved = await this.resolveSubmissionDoc(docId, db);
    if (!resolved) return [];
    const snap = await resolved.ref.collection('installments').get();
    return snap.docs.map((d: any) => ({ ...d.data(), id: d.id }));
  }

  /**
   * Finds an existing installment matching an idempotency key under `submissions/{docId}/installments`.
   */
  public async findSubmissionFinanceInstallmentByIdempotencyKey(
    docId: string,
    idempotencyKey: string
  ): Promise<any | null> {
    const db = await this.getDb();
    if (!db || !idempotencyKey) return null;
    const resolved = await this.resolveSubmissionDoc(docId, db);
    if (!resolved) return null;
    const snap = await resolved.ref
      .collection('installments')
      .where('idempotencyKey', '==', idempotencyKey)
      .limit(1)
      .get();
    if (!snap.docs || snap.docs.length === 0) return null;
    const doc = snap.docs[0];
    return { ...doc.data(), id: doc.id };
  }

  /**
   * Reads a single installment document by ID under `submissions/{docId}/installments/{installmentId}`.
   */
  public async getSubmissionFinanceInstallmentById(
    docId: string,
    installmentId: string
  ): Promise<any | null> {
    const db = await this.getDb();
    if (!db) return null;
    const resolved = await this.resolveSubmissionDoc(docId, db);
    if (!resolved) return null;
    const instDoc = await resolved.ref.collection('installments').doc(installmentId).get();
    if (!instDoc.exists) return null;
    return { ...instDoc.data(), id: instDoc.id };
  }

  /**
   * Executes an atomic Firestore transaction across `submissions/{docId}` (parent doc) and
   * `submissions/{docId}/installments/{installmentId}`, stamping rowVersion/rowHash integrity.
   */
  public async runSubmissionFinanceTransaction<T>(
    docId: string,
    handler: (ctx: {
      parentData: any;
      existingInstallments: any[];
      setParentUpdates: (updates: Record<string, any>) => void;
      upsertInstallment: (installmentId: string, data: any) => void;
    }) => Promise<T> | T
  ): Promise<{ found: false } | { found: true; outcome: T }> {
    const db = await this.getDb();
    if (!db) {
      throw new Error('runSubmissionFinanceTransaction requires an active Firestore DB instance.');
    }
    const resolved = await this.resolveSubmissionDoc(docId, db);
    if (!resolved) {
      return { found: false };
    }

    const outcome = await db.runTransaction(async (tx: any) => {
      const parentSnap = await tx.get(resolved.ref);
      const parentData = parentSnap.exists ? parentSnap.data() : null;
      if (!parentData || parentData.deletedAt || parentData.isDeleted === true || parentData.status === 'DELETED') {
        return { _notFound: true } as any;
      }

      const instColRef = resolved.ref.collection('installments');
      const instSnap = await tx.get(instColRef);
      const existingInstallments = instSnap.docs.map((d: any) => ({ ...d.data(), id: d.id }));

      let pendingParentUpdates: Record<string, any> | null = null;
      const pendingInstWrites: Array<{ id: string; data: any }> = [];

      const res = await handler({
        parentData,
        existingInstallments,
        setParentUpdates: (updates) => {
          pendingParentUpdates = updates;
        },
        upsertInstallment: (instId, data) => {
          pendingInstWrites.push({ id: instId, data });
        },
      });

      for (const item of pendingInstWrites) {
        tx.set(instColRef.doc(item.id), item.data);
      }
      if (pendingParentUpdates) {
        const integrity = stampSubmissionRowIntegrity(parentData, pendingParentUpdates);
        tx.update(resolved.ref, integrity.stampedUpdates);
      }

      return { _notFound: false, value: res };
    });

    if (outcome && outcome._notFound) {
      return { found: false };
    }
    return { found: true, outcome: outcome.value as T };
  }
}
