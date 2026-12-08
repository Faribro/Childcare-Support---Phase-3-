'use client';

import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { useParams, useRouter } from 'next/navigation';
import Link from 'next/link';
import { AppShell } from '@/components/layout/AppShell';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { CaregiverSignaturePad } from '@/components/ui/CaregiverSignaturePad';
import { ExpensesAndApprovalGrid } from '@/components/education/ExpensesAndApprovalGrid';
import { PhotoUpload } from '@/components/ui/PhotoUpload';
import { AnimatedAppetiteSelector } from '@/components/ui/AnimatedAppetiteSelector';
import { LocationFetchButton } from '@/components/ui/LocationFetchButton';
import { BilingualAddressBlock } from '@/components/forms/BilingualAddressBlock';
import { CaregiverContactFields } from '@/components/forms/CaregiverContactFields';
import { canonicalizeStateName } from '@/lib/constants/stateNormalization';
import { Fingerprint, Users } from 'lucide-react';
import { ConsentAudioNotice } from '@/components/ui/ConsentAudioNotice';
import { getAllQueueItems } from '@/lib/db/syncQueueRepository';
import { enqueueCreate, enqueueUpdate, syncRemoteRevisionLocally } from '@/features/submission/submissionQueueRepository';
import { processQueue } from '@/features/submission/submissionWorker';
import { waitForSubmissionOutcome } from '@/features/submission/submissionEvents';
import { isValidUuidV4, generateUuidV4, hasVerifiableConsent, normalizeCaregiverConsent } from '@/features/submission/submissionTypes';
import { normalizeSubmissionPayload } from '@/features/submission/submissionMapper';
import { broadcastRealtimeUpdate } from '@/hooks/useSmartRealtimeRefresh';
import { deriveApprovalState } from '@/lib/shared/submissionStages';
import { notifySubmissionStatusChanged } from '@/lib/client/submissionSyncChannel';
import { invalidatePortalCache } from '@/lib/portal/portalWarmCache';
import { cosmicSound } from '@/lib/audio/cosmicSoundEngine';
import { getAllDrafts } from '@/lib/db/draftRepository';
import { getCaregiverSignatureBlob, saveCaregiverSignatureBlob } from '@/lib/db/dexieDb';
import { completeSubmissionSchema } from '@/lib/validations/submissionSchema';
import { toDateInputString } from '@/lib/utils/dateInput';
import { handleSchemaValidationFailure } from '@/lib/validations/submissionValidationGuard';
import { CURRENT_CLASS_OPTIONS, OTHER_SPECIFY_CLASS, isCanonicalCurrentClass } from '@/lib/constants/educationClasses';
import {
  type FormValidationError,
  FIELD_REGISTRY,
  normalizeValidationErrors,
  navigateToValidationError,
  normalizeNativeValidationError,
  getResolvableSectionErrors,
} from '@/lib/validations/formValidationRegistry';
import {
  calculateAge,
  calculateBMI,
  classifyNutritionStatus,
  classifyBMICategory,
  classifyHbCategory,
  classifyVLCategory,
} from '@/lib/clinical/nutritionCalculations';
import { ArtRegimenCombobox } from '@/components/clinical/ArtRegimenCombobox';
import { getRegimenUIConfig, getArtInitiationConfig, getArtIdConfig, isCurrentRegimenApplicable } from '@/lib/clinical/artStatusLogic';
import { classifyVLCategoryPolicy } from '@/lib/clinical/viralLoadPolicy';
import {
  INDIAN_STATES_AND_UTS,
  type Gender,
  type OrphanStatus,
  type CaregiverRelationship,
  type MainSourceOfIncome,
  type AppetiteLevel,
  type EducationStatus,
  type SchoolType,
  type AttendanceType,
  type ARTStatus,
  type VLStatus,
  type ApprovedAllianceStatus,
} from '@/types/domain';
import {
  User,
  ShieldCheck,
  CreditCard,
  FileText,
  HeartPulse,
  Utensils,
  GraduationCap,
  Save,
  ArrowLeft,
  AlertTriangle,
  CheckCircle2,
  RefreshCw,
  Clock,
  History,
  Home,
  FileCheck,
  Scale,
  Pill,
  Microscope,
  Activity,
  Landmark,
} from 'lucide-react';
import { BankDetailsEntryModal } from '@/components/sync/BankDetailsEntryModal';
import { useEvaluationAccess } from '@/lib/auth/evaluationAccess';
import {
  type SupportCategory,
  isSectionApplicable,
  getApplicableSections,
} from '@/lib/assessment/categoryApplicability';
import {
  CATEGORY_SCHEMA_VERSION,
  CURRENT_SCHEMA_VERSION,
} from '@/lib/validations/formRules';

async function computeDocumentCellHash(content: string): Promise<string> {
  const trimmed = (content || '').trim();
  if (typeof window !== 'undefined' && window.crypto && window.crypto.subtle) {
    const enc = new TextEncoder();
    const data = enc.encode(trimmed);
    const hashBuf = await window.crypto.subtle.digest('SHA-256', data);
    const hashArr = Array.from(new Uint8Array(hashBuf));
    return hashArr.map((b) => b.toString(16).padStart(2, '0')).join('');
  }
  return '0'.repeat(64);
}

export default function EditRecordPage() {
  const params = useParams();
  const router = useRouter();
  const rawId = (params?.submissionId as string) || '';
  const submissionId = decodeURIComponent(rawId);
  const { user } = useEvaluationAccess();

  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [saveSuccess, setSaveSuccess] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [validationErrors, setValidationErrors] = useState<FormValidationError[]>([]);
  const hadValidationErrorsRef = React.useRef(false);
  const [selectedCategories, setSelectedCategories] = useState<SupportCategory[]>([]);

  const errorsByField = useMemo(
    () => Object.fromEntries(validationErrors.map((e) => [e.elementId, e])),
    [validationErrors]
  );

  const errorsBySection = useMemo(() => {
    return getResolvableSectionErrors(validationErrors);
  }, [validationErrors]);

  const clearFieldError = useCallback((...identifiers: string[]) => {
    setValidationErrors((prev) => {
      if (prev.length === 0) return prev;
      const idSet = new Set(identifiers.filter(Boolean));
      const next = prev.filter(
        (err) =>
          !idSet.has(err.elementId) &&
          !idSet.has(err.fieldKey) &&
          !idSet.has(err.path.join('.')) &&
          !err.path.some((p) => idSet.has(p))
      );
      return next.length === prev.length ? prev : next;
    });
  }, []);

  const handleNativeInvalidCapture = (e: React.FormEvent<HTMLElement>) => {
    e.preventDefault();
    const target = e.target as HTMLElement;
    if (target) {
      const nativeErr = normalizeNativeValidationError(target);
      setValidationErrors((prev) => {
        const next = normalizeValidationErrors({
          customErrors: [...prev, nativeErr],
        });
        navigateToValidationError(next[0]);
        return next;
      });
    }
  };
  const [conflictError, setConflictError] = useState<any>(null);
  const [currentVersion, setCurrentVersion] = useState<number>(1);
  const [confirmedRemoteSubmissionId, setConfirmedRemoteSubmissionId] = useState<string | undefined>(undefined);
  // Server-evaluated capabilities model (canEdit, canDelete, canEnterBankDetails, reason)
  const [capabilities, setCapabilities] = useState<{ canEdit: boolean; canDelete: boolean; canEnterBankDetails?: boolean; reason?: string } | null>(null);
  const [isLoadingCapabilities, setIsLoadingCapabilities] = useState<boolean>(true);
  const [isBankModalOpen, setIsBankModalOpen] = useState<boolean>(false);
  const [bankSavedBanner, setBankSavedBanner] = useState<string | null>(null);
  // Captures the form values exactly as loaded from DB — used to diff edits before enqueueUpdate.
  const [originalSnapshot, setOriginalSnapshot] = useState<Record<string, any> | null>(null);
  // Preserves the original consent snapshot separately from editable fields
  const [originalConsentSnapshot, setOriginalConsentSnapshot] = useState<any>(null);
  // Preserves the complete original local record so edit starts from snapshot
  const [fullOriginalRecord, setFullOriginalRecord] = useState<any>(null);

    const [docReplaceSuccess, setDocReplaceSuccess] = useState<string | null>(null);

  const handleReplaceDocument = useCallback(
    async (
      docType: 'passbookPhoto' | 'aadhaarCardPhoto' | 'childPhoto' | 'feeReceiptPhoto' | 'marksheetPhoto',
      newDataUrl: string,
      currentVal: string
    ) => {
      setConflictError(null);
      setFormError(null);
      setDocReplaceSuccess(null);

      const targetId = confirmedRemoteSubmissionId || (fullOriginalRecord?.remoteSubmissionId) || submissionId;
      if (!targetId) {
        const msg = 'Unable to replace document: Record identifier is missing.';
        setFormError(msg);
        throw new Error(msg);
      }

      // Compute SHA-256 hash only when replacing an actual Sheet cell formula
      const isFormulaRef = typeof currentVal === 'string' && currentVal.trim().startsWith('=');
      const cellHash = isFormulaRef ? await computeDocumentCellHash(currentVal) : undefined;

      try {
        const res = await fetch(`/api/submissions/${encodeURIComponent(targetId)}/asset`, {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            docType,
            fileData: newDataUrl,
            expectedRevision: currentVersion,
            ...(cellHash ? { expectedCurrentCellStateHash: cellHash } : {}),
          }),
        });

        const data = await res.json().catch(() => ({}));

        if (!res.ok || data.status === 'error' || data.status === 'conflict') {
          if (res.status === 409 || data.code === 'OCC_CONFLICT') {
            const conflictMsg = 'Document Replacement Conflict: The record was modified on the server (version mismatch or cell state changed). Please reload the latest record.';
            setConflictError({ code: 'OCC_CONFLICT', message: conflictMsg });
            throw new Error(conflictMsg);
          }
          if (res.status === 401 || res.status === 403 || data.code === 'FORBIDDEN' || data.code === 'UNAUTHORIZED' || data.code === 'FORBIDDEN_SCOPE') {
            const permMsg = data.message || 'Permission Denied: You do not have authorization to replace documents on this record.';
            setFormError(`Permission Denied: ${permMsg}`);
            throw new Error(`Permission Denied: ${permMsg}`);
          }
          const errDetail = data.message || 'Failed to replace document on the server.';
          setFormError(`Document Replacement Failed: ${errDetail}`);
          throw new Error(errDetail);
        }

        const newRev = data.newRevision || data.revisionNumber || (currentVersion + 1);
        setCurrentVersion(newRev);

        const fieldMap: Record<string, keyof typeof formData> = {
          passbookPhoto: 'passbookPhotoUrl',
          aadhaarCardPhoto: 'aadhaarCardPhotoUrl',
          childPhoto: 'childPhotoUrl',
          feeReceiptPhoto: 'feeReceiptPhotoUrl',
          marksheetPhoto: 'marksheetPhotoUrl',
        };
        const flagMap: Record<string, string> = {
          passbookPhoto: 'hasPassbook',
          aadhaarCardPhoto: 'hasAadhaar',
          childPhoto: 'hasChildPhoto',
          feeReceiptPhoto: 'hasFeeReceipt',
          marksheetPhoto: 'hasMarksheet',
          caregiverSignature: 'hasSignature',
        };
        const fieldKey = fieldMap[docType];
        const flagKey = flagMap[docType];
        const nextResolvedAssetUrl = data.assetUrl || newDataUrl;
        if (fieldKey) {
          setFormData((prev) => ({ ...prev, [fieldKey]: newDataUrl }));
          setOriginalSnapshot((prev) => (prev ? { ...prev, [fieldKey]: newDataUrl } : prev));
        }

        setFullOriginalRecord((prev: any) => {
          if (!prev) return prev;
          const prevAttachments = Array.isArray(prev.attachments) ? prev.attachments : [];
          const filteredAttachments = prevAttachments.filter(
            (att: any) => String(att?.canonicalDocType || att?.docType || '') !== docType
          );
          const nextAttachment = {
            canonicalDocType: docType,
            docType,
            url: nextResolvedAssetUrl,
            uploadedAt: new Date().toISOString(),
            status: 'UPLOADED',
          };
          return {
            ...prev,
            version: newRev,
            revision: newRev,
            ...(fieldKey ? { [fieldKey]: nextResolvedAssetUrl } : {}),
            ...(flagKey ? { [flagKey]: true } : {}),
            attachments: [...filteredAttachments, nextAttachment],
          };
        });

        setDocReplaceSuccess(`Document replaced successfully and committed to revision ${newRev}.`);
        await syncRemoteRevisionLocally(
          [submissionId, targetId, fullOriginalRecord?.uuid, fullOriginalRecord?.clientSubmissionId, fullOriginalRecord?.uniqueId],
          isValidUuidV4(targetId) ? targetId : confirmedRemoteSubmissionId,
          newRev,
          {
            ...(fieldKey ? { [fieldKey]: nextResolvedAssetUrl } : {}),
            ...(flagKey ? { [flagKey]: true } : {}),
          }
        );
        invalidatePortalCache('all');
        broadcastRealtimeUpdate('child_nutrition:record_synced');
        return { success: true, newRevision: newRev };
      } catch (err: any) {
        if (!err.message?.includes('Document Replacement') && !err.message?.includes('Permission Denied') && !err.message?.includes('Conflict')) {
          const netMsg = 'Network Error: Unable to reach server for document replacement. Your existing document has been preserved.';
          setFormError(netMsg);
          throw new Error(netMsg);
        }
        throw err;
      }
    },
    [confirmedRemoteSubmissionId, fullOriginalRecord, submissionId, currentVersion]
  );

const [amendmentReason, setAmendmentReason] = useState<string>('');
  const [hasSavedSignature, setHasSavedSignature] = useState(false);
  const [currentLanguage, setCurrentLanguage] = useState<string>('en');
  const [existingSignatureUrl, setExistingSignatureUrl] = useState<string>('');
  const [fallbackSigUuid, setFallbackSigUuid] = useState<string>('');
  const [lockedState, setLockedState] = useState<string>('');

  useEffect(() => {
    if (user?.isVerified) {
      if (user.role !== 'FIELD_USER') {
        setLockedState('');
        return;
      }
      const nonWildcardStates = (user.allowedStates || []).filter((s) => s && s !== '*');
      if (nonWildcardStates.length === 1) {
        setLockedState(canonicalizeStateName(nonWildcardStates[0]) || nonWildcardStates[0]);
        return;
      }
    }
    if (typeof window !== 'undefined') {
      try {
        const cachedProfile = localStorage.getItem('field_user_profile');
        if (cachedProfile) {
          const p = JSON.parse(cachedProfile);
          const isFieldRole = !p?.role || p.role === 'FIELD_USER' || p.role === 'CASEWORKER';
          if (p?.assignedState && isFieldRole) {
            setLockedState(canonicalizeStateName(p.assignedState) || p.assignedState);
          }
        }
      } catch (_) {}
    }
  }, [user]);

  // Form State covering all 73 Linelist & Google Sheet fields
  const [formData, setFormData] = useState({
    // Section 1: Child & Caregiver Details
    artNumber: '',
    koboId: '',
    dateOfFilling: new Date().toISOString().split('T')[0],
    childName: '',
    dob: '',
    gender: 'Male' as Gender,
    orphanStatus: 'Both parents alive' as OrphanStatus,
    caregiverName: '',
    caregiverRelationship: '' as CaregiverRelationship | '',
    contactNumber: '',
    noPhoneAvailable: false,
    alternateContactNumber: '',
    residenceType: '' as 'Owned' | 'Rented' | 'Others' | '',
    doorAndColony: '',
    street: '',
    villageCity: '',
    talukMandalBlock: '',
    landmark: '',
    fullAddress: '',
    state: '',
    district: '',
    pinCode: '',
    childAadhaarNumber: '',
    srName: '',
    ssrName: '',
    guardianStatus: '' as 'Alive' | 'Deceased' | 'Ill' | 'Migrated' | 'Unknown' | '',

    // Section 2: Consent
    agreeToParticipate: true,

    // Section 3: Banking & Identification (KYC) Details
    bankAccountHolderName: '',
    bankAccountNumber: '',
    bankIfscCode: '',
    bankLinkedMobileNumber: '',
    passbookPhotoUrl: '',
    aadhaarCardPhotoUrl: '',
    childPhotoUrl: '',

    // Section 4: Household & Financial Details
    totalFamilyMembers: '' as any,
    numberOfChildrenUnder18: '' as any,
    monthlyIncomeRs: '' as any,
    mainSourceOfIncome: '' as any,

    // Section 5: Health, Clinical, ART & Viral Load
    weightKg: '' as any,
    heightCm: '' as any,
    haemoglobinGdl: '',
    otherHealthConditions: [] as string[],
    otherHealthConditionSpecify: '',
    artStatus: '' as any,
    artRegistrationDate: '',
    artInitiationDate: '',
    artIdNumber: '',
    artMedicineType: '',
    currentlyOnArt: '' as 'Yes' | 'No' | '',
    cd4Count: '',
    vlStatus: '' as any,
    vlDate: '',
    viralLoad: '',
    hasDisability: '',
    disabilityType: '',
    disabilityCertificateStatus: '',

    // Section 6: Nutrition Habits
    appetite: '' as any,
    mealsPerDay: '' as any,
    malnutritionSymptoms: '',

    // Section 7: Education Status
    educationStatus: '' as any,
    educationStatusSpecify: '',
    schoolName: '',
    schoolSessionStartDate: '',
    schoolType: '' as any,
    currentClass: '',
    currentClassSpecify: '',
    attendance: '' as any,
    receivingEducationSchemeBenefit: '',

    // Section 8: Current Expenses & Documents
    schoolFees: 0,
    tuitionFees: 0,
    books: 0,
    stationery: 0,
    uniform: 0,
    transport: 0,
    otherExpenses: 0,
    feeReceiptPhotoUrl: '',
    marksheetPhotoUrl: '',
    remarks: '',

    // Section 8: Support Required
    requiredSchoolFees: 0,
    requiredTuitionFees: 0,
    requiredBooks: 0,
    requiredStationery: 0,
    requiredUniform: 0,
    requiredTransport: 0,
    requiredOtherSupport: 0,

    // Section 9: Programme Approval & Final Review
    approvedAllianceIndia: 'Approved' as ApprovedAllianceStatus,
    allInfoCorrect: true,
    organizationName: 'India HIV/AIDS Alliance',
    formSubmittedBy: 'Field Worker',
    organizationEmail: 'fieldworker@allianceindia.org',
  });

  // Clear global validation error banner only when resolving from > 0 field errors back to 0
  useEffect(() => {
    if (validationErrors.length > 0) {
      hadValidationErrorsRef.current = true;
      return;
    }
    if (hadValidationErrorsRef.current && formError) {
      setFormError(null);
      hadValidationErrorsRef.current = false;
    }
  }, [validationErrors.length, formError]);

  const loadRecord = useCallback(async () => {
    setIsLoading(true);
    setConflictError(null);
    try {
      let localRecord: any = null;
      let queueItem: any = null;

      // 1. Check local Dexie sync queue (prefer newest item so prior CREATE never shadows UPDATEs)
      try {
        const queue = await getAllQueueItems();
        const sortedQueue = [...queue].sort((a, b) => Number(b.id || 0) - Number(a.id || 0));
        const queued = sortedQueue.find(
          (q) =>
            q.submissionUuid === submissionId ||
            q.remoteSubmissionId === submissionId ||
            q.payload?.remoteSubmissionId === submissionId ||
            q.payload?.uuid === submissionId ||
            q.payload?.clientSubmissionId === submissionId ||
            q.payload?.demographics?.artNumber === submissionId ||
            (q.payload as any)?.artNumber === submissionId ||
            q.payload?.uniqueId === submissionId ||
            String(q.id) === submissionId
        );
        if (queued && queued.payload) {
          localRecord = queued.payload;
          queueItem = queued;
          if (queued.expectedVersion) {
            setCurrentVersion(queued.expectedVersion);
          }
        }
      } catch (_) {}

      // 2. Check local Dexie drafts even if syncQueue matched (markSubmitted stores remoteSubmissionId on drafts!)
      let matchedDraft: any = null;
      try {
        const drafts = await getAllDrafts();
        matchedDraft = drafts.find(
          (d) =>
            d.uuid === submissionId ||
            d.remoteSubmissionId === submissionId ||
            d.clientSubmissionId === submissionId ||
            d.demographics?.artNumber === submissionId ||
            (d as any).artNumber === submissionId ||
            d.legacyBusinessReference === submissionId ||
            d.uniqueId === submissionId ||
            String(d.id) === submissionId ||
            (localRecord?.uuid && d.uuid === localRecord.uuid)
        ) || null;
        if (!localRecord && matchedDraft) {
          localRecord = matchedDraft;
        }
      } catch (_) {}

      // 3. Remote check:
      // ZERO remote GET for genuinely unsynced local-only records without a confirmed UUIDv4 remoteSubmissionId.
      // When an item IS marked synced (even if legacy syncQueue item lacked remoteSubmissionId), fetch authoritative server state.
      let remoteRecord: any = null;
      const candidateRemoteId =
        queueItem?.remoteSubmissionId ||
        localRecord?.remoteSubmissionId ||
        matchedDraft?.remoteSubmissionId;
      const hasConfirmedRemoteId = isValidUuidV4(candidateRemoteId);
      const isLocallyMarkedSynced =
        queueItem?.status === 'synced' ||
        queueItem?.status === 'SYNCED' ||
        Boolean(queueItem?.acknowledged) ||
        matchedDraft?.syncStatus === 'synced';

      if (hasConfirmedRemoteId) {
        // Confirmed server remote ID exists — fetch latest state using confirmed remote ID (never ART ID)
        try {
          const res = await fetch(`/api/submissions/${encodeURIComponent(candidateRemoteId)}`, {
            cache: 'no-store',
          });
          if (res.ok) {
            const body = await res.json();
            if (body.data) remoteRecord = body.data;
            if (body.capabilities) setCapabilities(body.capabilities);
          } else if (res.status === 401 || res.status === 403) {
            const errBody = await res.json().catch(() => ({}));
            setCapabilities({
              canEdit: false,
              canDelete: false,
              reason: errBody.message || 'You do not have authorization to edit this assessment.',
            });
          }
        } catch (_) {}
      } else if (isLocallyMarkedSynced || !localRecord) {
        const lookupId = isLocallyMarkedSynced
          ? (isValidUuidV4(localRecord?.uuid)
              ? localRecord.uuid
              : isValidUuidV4(localRecord?.clientSubmissionId)
              ? localRecord.clientSubmissionId
              : isValidUuidV4(queueItem?.submissionUuid)
              ? queueItem.submissionUuid
              : String(submissionId || '').trim())
          : String(submissionId || '').trim();
        if (lookupId) {
          try {
            const res = await fetch(`/api/submissions/${encodeURIComponent(lookupId)}`, {
              cache: 'no-store',
            });
            if (res.ok) {
              const body = await res.json();
              if (body.data) remoteRecord = body.data;
              if (body.capabilities) setCapabilities(body.capabilities);
            } else if (res.status === 401 || res.status === 403) {
              const errBody = await res.json().catch(() => ({}));
              setCapabilities({
                canEdit: false,
                canDelete: false,
                reason: errBody.message || 'You do not have authorization to edit this assessment.',
              });
            }
          } catch (_) {}
        }
      }

      // If localRecord was not found by submissionId, but remoteRecord was loaded, lookup local Dexie by remote identifiers
      if (!localRecord && remoteRecord) {
        const candidates = [
          remoteRecord.art_number,
          remoteRecord.uniqueId,
          remoteRecord.client_submission_id,
          remoteRecord._uuid,
          remoteRecord['1\nUnique ID'],
        ].filter(Boolean);

        try {
          const queue = await getAllQueueItems();
          const queued = queue.find((q) =>
            candidates.some(
              (c) =>
                q.submissionUuid === c ||
                q.payload?.uuid === c ||
                q.payload?.clientSubmissionId === c ||
                q.payload?.demographics?.artNumber === c ||
                (q.payload as any)?.artNumber === c
            )
          );
          if (queued && queued.payload) localRecord = queued.payload;
        } catch (_) {}

        if (!localRecord) {
          try {
            const drafts = await getAllDrafts();
            const draft = drafts.find((d) =>
              candidates.some(
                (c) =>
                  d.uuid === c ||
                  d.clientSubmissionId === c ||
                  d.demographics?.artNumber === c
              )
            );
            if (draft) localRecord = draft;
          } catch (_) {}
        }
      }

      // Authoritative merge:
      // When remoteRecord exists and there is no un-synced pending local queue item or draft,
      // server state is 100% authoritative so stale local copies never mask missing/deleted server docs.
      const hasUnsyncedLocalEdits = Boolean(
        (queueItem && queueItem.status !== 'synced' && queueItem.status !== 'SYNCED') ||
          (!queueItem &&
            matchedDraft &&
            (matchedDraft.syncStatus === 'draft' ||
              matchedDraft.syncStatus === 'pending' ||
              matchedDraft.syncStatus === 'failed'))
      );
      const preferServer = Boolean(remoteRecord && !hasUnsyncedLocalEdits);
      const mergeBase = preferServer ? remoteRecord : localRecord;
      const secondaryBase = preferServer ? null : remoteRecord;
      const foundRecord: any = (remoteRecord || localRecord)
        ? {
            ...(secondaryBase || {}),
            ...(mergeBase || {}),
            bankingAndKyc: {
              ...(secondaryBase?.bankingAndKyc || secondaryBase?.bankDetails || {}),
              ...(mergeBase?.bankingAndKyc || mergeBase?.bankDetails || {}),
            },
            educationExpenses: {
              ...(secondaryBase?.educationExpenses || {}),
              ...(mergeBase?.educationExpenses || {}),
            },
            demographics: {
              ...(secondaryBase?.demographics || {}),
              ...(mergeBase?.demographics || {}),
            },
            consent: {
              ...(secondaryBase?.consent || secondaryBase?.caregiverConsent || {}),
              ...(mergeBase?.consent || mergeBase?.caregiverConsent || {}),
            },
            caregiverConsent: {
              ...(secondaryBase?.caregiverConsent || {}),
              ...(mergeBase?.caregiverConsent || {}),
            },
          }
        : null;

      if (foundRecord) {
        const d = foundRecord.demographics || foundRecord;
        const c = foundRecord.consent || foundRecord;
        const b = foundRecord.bankingAndKyc || foundRecord.bankDetails || foundRecord;
        const hf = foundRecord.householdFinancial || foundRecord.household || foundRecord;
        const h = foundRecord.health || foundRecord.clinical || foundRecord;
        const n = foundRecord.nutrition || foundRecord;
        const ed = foundRecord.educationStatus || foundRecord.education || foundRecord;
        const exp = foundRecord.educationExpenses || foundRecord;
        const req = foundRecord.educationSupportRequired || foundRecord;
        const fr = foundRecord.finalReview || foundRecord;

        let restoredCategories: SupportCategory[] = [];
        if (Array.isArray(foundRecord.supportCategories) && foundRecord.supportCategories.length > 0) {
          restoredCategories = foundRecord.supportCategories;
        } else if (Array.isArray(foundRecord.categories) && foundRecord.categories.length > 0) {
          restoredCategories = foundRecord.categories;
        } else {
          // Content-based inference fallback for records without category array
          const hasEducationData = Boolean(
            ed.educationStatus ||
            ed.schoolName ||
            exp.feeReceiptPhotoUrl ||
            exp.marksheetPhotoUrl ||
            exp.remarks ||
            (exp.totalAnnualCost && Number(exp.totalAnnualCost) > 0) ||
            (exp.schoolFees && Number(exp.schoolFees) > 0)
          );
          const hasNutritionData = Boolean(n.appetite || n.malnutritionSymptoms || n.mealsPerDay);
          const hasHivData = Boolean(h.artNumber || h.artStatus || h.artRegistrationDate || h.cd4Count || h.viralLoad);

          if (!hasEducationData && hasNutritionData) {
            restoredCategories = hasHivData ? ['nutrition', 'hiv_support'] : ['nutrition'];
          }
        }
        if (restoredCategories.length > 0) {
          setSelectedCategories(restoredCategories);
        }

        const serverRev = remoteRecord
          ? Number(
              remoteRecord.version ||
              remoteRecord.revision ||
              remoteRecord['2\\nRevision Number'] ||
              remoteRecord['2\nRevision Number'] ||
              1
            )
          : 0;
        const rev = serverRev || Number(
          foundRecord.version ||
          foundRecord.revision ||
          foundRecord['2\\nRevision Number'] ||
          foundRecord['2\nRevision Number'] ||
          1
        );
        setCurrentVersion(rev);

        // Persist the confirmed remoteSubmissionId for use in enqueue decisions
        const resolvedRemoteCandidate =
          remoteRecord?.remoteSubmissionId ||
          remoteRecord?.id ||
          foundRecord.remoteSubmissionId ||
          matchedDraft?.remoteSubmissionId ||
          localRecord?.remoteSubmissionId ||
          (isValidUuidV4(foundRecord.id) ? foundRecord.id : null);
        const loadedRemoteId = isValidUuidV4(resolvedRemoteCandidate) ? resolvedRemoteCandidate : null;
        setConfirmedRemoteSubmissionId(loadedRemoteId || undefined);


        const reason =
          foundRecord.editReason ||
          foundRecord.edit_reason ||
          foundRecord['48\\nEdit Reason'] ||
          foundRecord['48\nEdit Reason'] ||
          '';
        setAmendmentReason(reason);

        const targetSafeId =
          loadedRemoteId ||
          foundRecord.remoteSubmissionId ||
          foundRecord.remote_submission_id ||
          foundRecord.id ||
          submissionId;

        const cleanPhotoVal = (val: any, docTypeParam?: string): string => {
          if (!val || typeof val !== 'string') return '';
          const trimmed = val.trim();
          if (trimmed === 'DATA_URL_STORED_PENDING_AUTH' || trimmed.toLowerCase() === 'data_url_stored_pending_auth') return '';
          if (/^(gcs|gs|asset|storage|s3|urn:asset):/i.test(trimmed)) {
            return docTypeParam && targetSafeId
              ? `/api/submissions/${encodeURIComponent(targetSafeId)}/asset?docType=${encodeURIComponent(docTypeParam)}`
              : '';
          }
          return trimmed;
        };

        // Comprehensive document photo extraction: never fall back to stale localRecord
        // when authoritative server state was loaded without unsynced local edits.
        const passbookPhoto = cleanPhotoVal(
          b.passbookPhotoUrl ||
          b.passbook_photo_url ||
          foundRecord.passbookPhotoUrl ||
          foundRecord.passbook_photo_url ||
          (!preferServer ? localRecord?.bankingAndKyc?.passbookPhotoUrl || localRecord?.passbookPhotoUrl : '') ||
          remoteRecord?.bankingAndKyc?.passbookPhotoUrl ||
          remoteRecord?.passbookPhotoUrl ||
          remoteRecord?.passbook_photo_url ||
          foundRecord['25\nPassbook Front Page Link'] ||
          '',
          'passbookPhoto'
        );

        const aadhaarPhoto = cleanPhotoVal(
          b.aadhaarCardPhotoUrl ||
          b.aadhaar_card_photo_url ||
          foundRecord.aadhaarCardPhotoUrl ||
          foundRecord.aadhaar_card_photo_url ||
          (!preferServer ? localRecord?.bankingAndKyc?.aadhaarCardPhotoUrl || localRecord?.aadhaarCardPhotoUrl : '') ||
          remoteRecord?.bankingAndKyc?.aadhaarCardPhotoUrl ||
          remoteRecord?.aadhaarCardPhotoUrl ||
          remoteRecord?.aadhaar_card_photo_url ||
          foundRecord['26\nAadhaar Card Link'] ||
          '',
          'aadhaarCardPhoto'
        );

        const childPhoto = cleanPhotoVal(
          b.childPhotoUrl ||
          b.child_photo_url ||
          foundRecord.childPhotoUrl ||
          foundRecord.child_photo_url ||
          (!preferServer ? localRecord?.bankingAndKyc?.childPhotoUrl || localRecord?.childPhotoUrl : '') ||
          remoteRecord?.bankingAndKyc?.childPhotoUrl ||
          remoteRecord?.childPhotoUrl ||
          remoteRecord?.child_photo_url ||
          foundRecord['27\nPassport Size Photo Link'] ||
          '',
          'childPhoto'
        );

        const feeReceiptPhoto = cleanPhotoVal(
          exp.feeReceiptPhotoUrl ||
          exp.fee_receipt_photo_url ||
          foundRecord.feeReceiptPhotoUrl ||
          foundRecord.fee_receipt_photo_url ||
          (!preferServer ? localRecord?.educationExpenses?.feeReceiptPhotoUrl || localRecord?.feeReceiptPhotoUrl : '') ||
          remoteRecord?.educationExpenses?.feeReceiptPhotoUrl ||
          remoteRecord?.feeReceiptPhotoUrl ||
          remoteRecord?.fee_receipt_photo_url ||
          foundRecord['64\nSchool Fee Receipt Link'] ||
          '',
          'feeReceiptPhoto'
        );

        const marksheetPhoto = cleanPhotoVal(
          exp.marksheetPhotoUrl ||
          exp.marksheet_photo_url ||
          foundRecord.marksheetPhotoUrl ||
          foundRecord.marksheet_photo_url ||
          (!preferServer ? localRecord?.educationExpenses?.marksheetPhotoUrl || localRecord?.marksheetPhotoUrl : '') ||
          remoteRecord?.educationExpenses?.marksheetPhotoUrl ||
          remoteRecord?.marksheetPhotoUrl ||
          remoteRecord?.marksheet_photo_url ||
          foundRecord['65\nMarksheet Photo Link'] ||
          '',
          'marksheetPhoto'
        );

        const sigDataUrl = cleanPhotoVal(
          c.signatureDataUrl ||
          c.signatureUrl ||
          c.signature_data_url ||
          foundRecord.signatureDataUrl ||
          foundRecord.signature_data_url ||
          (!preferServer ? localRecord?.caregiverConsent?.signatureDataUrl || localRecord?.consent?.signatureDataUrl : '') ||
          remoteRecord?.caregiverConsent?.signatureDataUrl ||
          remoteRecord?.consent?.signatureDataUrl ||
          remoteRecord?.signatureDataUrl ||
          remoteRecord?.signature_data_url ||
          foundRecord['72\nSignature Link'] ||
          '',
          'caregiverSignature'
        );

        if (sigDataUrl) {
          setExistingSignatureUrl(sigDataUrl);
          setHasSavedSignature(true);
        }

        const fbUuid = localRecord?.uuid || localRecord?.clientSubmissionId || foundRecord.uuid || '';
        if (fbUuid) {
          setFallbackSigUuid(fbUuid);
        }

        const cc = foundRecord.caregiverConsent || {};
        const hasConsent =
          hasVerifiableConsent(foundRecord) ||
          cc.consentProvided === true ||
          cc.agreeToParticipate === true ||
          c.agreeToParticipate === true ||
          Boolean(sigDataUrl);

        const normalizedConsent = hasConsent ? normalizeCaregiverConsent(foundRecord) : null;

        const consentSnap = {
          hasVerifiableConsent: hasConsent,
          caregiverConsent: normalizedConsent
            ? {
                consentProvided: normalizedConsent.consentProvided,
                consentVersion: normalizedConsent.consentVersion,
                caregiverName: normalizedConsent.caregiverName,
                caregiverRelationship: normalizedConsent.caregiverRelationship,
                consentCapturedAt: normalizedConsent.consentCapturedAt,
                signatureRequired: normalizedConsent.signatureRequired,
                signatureStatus: normalizedConsent.signatureStatus,
                signatureAssetId: normalizedConsent.signatureAssetId,
                signatureDataUrl: normalizedConsent.signatureDataUrl || sigDataUrl,
                signatureUrl: normalizedConsent.signatureUrl,
              }
            : (foundRecord.caregiverConsent ? { ...foundRecord.caregiverConsent } : null),
          consent: {
            agreeToParticipate: c.agreeToParticipate ?? (hasConsent ? true : undefined),
            signatureDataUrl: c.signatureDataUrl || sigDataUrl,
            signatureTimestamp: c.signatureTimestamp || normalizedConsent?.consentCapturedAt,
          },
          signatureDataUrl: sigDataUrl || normalizedConsent?.signatureDataUrl,
        };
        setOriginalConsentSnapshot(consentSnap);
        setFullOriginalRecord(foundRecord);

        const pickNum = (candidates: any[], fallback: number): number => {
          for (const val of candidates) {
            if (val !== undefined && val !== null && val !== '') {
              const num = Number(val);
              if (!Number.isNaN(num)) return num;
            }
          }
          return fallback;
        };

        const loadedFormData = {
          artNumber: d.artNumber || foundRecord['1\nUnique ID'] || foundRecord.uniqueId || submissionId,
          koboId: foundRecord.koboId || d.artNumber || '',
          dateOfFilling: toDateInputString(d.dateOfFilling || foundRecord.dateOfFilling || foundRecord['7\nVisit Date']) || new Date().toISOString().split('T')[0],
          childName: d.childName || foundRecord.childName || foundRecord.child_name || foundRecord['9\nChild Name'] || '',
          dob: toDateInputString(d.dob || foundRecord.dob || foundRecord['10\nDate of Birth'] || ''),
          gender: (d.gender || foundRecord.gender || foundRecord['12\nGender'] || 'Male') as Gender,
          orphanStatus: (d.orphanStatus || foundRecord.orphanStatus || foundRecord['13\nOrphan Status'] || 'Both parents alive') as OrphanStatus,
          caregiverName: d.caregiverName || c.caregiverName || cc.caregiverName || foundRecord.caregiverName || foundRecord.caregiver_name || foundRecord['14\nCaregiver Full Name'] || '',
          caregiverRelationship: (d.caregiverRelationship || c.caregiverRelationship || cc.caregiverRelationship || foundRecord.caregiverRelationship || foundRecord.caregiver_relationship || foundRecord['15\nCaregiver Relation'] || '') as CaregiverRelationship | '',
          contactNumber: d.contactNumber || d.caregiverPhone || foundRecord.caregiverPhone || foundRecord['16\nCaregiver Contact'] || foundRecord.caregiver_phone || '',
          noPhoneAvailable: Boolean(d.noPhoneAvailable),
          alternateContactNumber: d.alternateContactNumber || '',
          residenceType: d.residenceType || '',
          doorAndColony: d.doorAndColony || '',
          street: d.street || '',
          villageCity: d.villageCity || '',
          talukMandalBlock: d.talukMandalBlock || '',
          landmark: d.landmark || '',
          fullAddress: d.fullAddress || foundRecord['17\nAddress'] || foundRecord.address || '',
          state: d.state || foundRecord['18\nState'] || '',
          district: d.district || foundRecord['19\nDistrict'] || '',
          pinCode: d.pinCode || '',
          childAadhaarNumber: d.childAadhaarNumber || b.childAadhaarNumber || foundRecord['24\nChild Aadhaar Number'] || '',
          srName: d.srName || foundRecord['74\nSR Name'] || foundRecord.srName || '',
          ssrName: d.ssrName || foundRecord['75\nSSR Name'] || foundRecord.ssrName || '',
          guardianStatus: d.guardianStatus || foundRecord['76\nStatus of Guardian/Parent'] || foundRecord.guardianStatus || '',

          agreeToParticipate: hasConsent
            ? true
            : (c.agreeToParticipate ?? (cc.consentProvided ?? false)),

          bankAccountHolderName: b.bankAccountHolderName || b.accountHolderName || foundRecord['20\nBank Account Holder Name'] || foundRecord.account_holder_name || '',
          bankAccountNumber: b.bankAccountNumber || b.accountNumber || foundRecord['21\nBank Account Number'] || foundRecord.bank_account_number || '',
          bankIfscCode: b.bankIfscCode || b.ifscCode || foundRecord['22\nBank IFSC Code'] || foundRecord.ifsc_code || '',
          bankLinkedMobileNumber: b.bankLinkedMobileNumber || foundRecord['23\nBank Linked Mobile Number'] || '',
          passbookPhotoUrl: passbookPhoto,
          aadhaarCardPhotoUrl: aadhaarPhoto,
          childPhotoUrl: childPhoto,

          totalFamilyMembers: (hf.totalFamilyMembers || foundRecord['28\nHousehold Members']) !== undefined ? (hf.totalFamilyMembers || foundRecord['28\nHousehold Members']) : '',
          numberOfChildrenUnder18: (hf.numberOfChildrenUnder18 || foundRecord['29\nNo of Children']) !== undefined ? (hf.numberOfChildrenUnder18 || foundRecord['29\nNo of Children']) : '',
          monthlyIncomeRs: (hf.monthlyIncomeRs || hf.monthlyHouseholdIncome || foundRecord.monthly_household_income || foundRecord['30\nMonthly Income']) !== undefined ? (hf.monthlyIncomeRs || hf.monthlyHouseholdIncome || foundRecord.monthly_household_income || foundRecord['30\nMonthly Income']) : '',
          mainSourceOfIncome: (hf.mainSourceOfIncome || foundRecord['31\nIncome Source'] || '') as MainSourceOfIncome,

          weightKg: (h.weightKg || n.weightKg || foundRecord['32\nCurrent Weight (kg)'] || foundRecord.weight_kg) !== undefined ? (h.weightKg || n.weightKg || foundRecord['32\nCurrent Weight (kg)'] || foundRecord.weight_kg) : '',
          heightCm: (h.heightCm || n.heightCm || foundRecord['33\nCurrent Height (cm)'] || foundRecord.height_cm) !== undefined ? (h.heightCm || n.heightCm || foundRecord['33\nCurrent Height (cm)'] || foundRecord.height_cm) : '',
          haemoglobinGdl: String(h.haemoglobinGdl || foundRecord['36\nHemoglobin (g/dL)'] || ''),
          otherHealthConditions: h.otherHealthConditions || [],
          otherHealthConditionSpecify: h.otherHealthConditionSpecify || '',
          artStatus: (h.artStatus || foundRecord['40\nART Status'] || '') as ARTStatus,
          artRegistrationDate: toDateInputString(h.artRegistrationDate || foundRecord['41\nART Registration Date'] || ''),
          artInitiationDate: toDateInputString(h.artInitiationDate || foundRecord.artInitiationDate || h.artRegistrationDate || foundRecord['41\nART Registration Date'] || ''),
          artIdNumber: h.artIdNumber || foundRecord['42\nART ID Number'] || '',
          artMedicineType: h.artMedicineType || foundRecord['77\nType of ART Medicines'] || foundRecord.artMedicineType || '',
          currentlyOnArt: (h.currentlyOnArt || foundRecord.currentlyOnArt || '') as any,
          cd4Count: String(h.cd4Count !== undefined ? h.cd4Count : (foundRecord['78\nCD4 Count (Latest)'] || foundRecord.cd4Count || '')),
          vlStatus: (h.vlStatus || foundRecord['43\nVL Status'] || '') as VLStatus,
          vlDate: toDateInputString(h.vlDate || foundRecord['44\nVL Date'] || ''),
          viralLoad: String(h.viralLoad || foundRecord['45\nViral Load'] || ''),
          hasDisability: h.hasDisability || foundRecord['79\nIs Child With Disability'] || foundRecord.hasDisability || '',
          disabilityType: h.disabilityType || foundRecord['80\nTypes of Disability'] || foundRecord.disabilityType || '',
          disabilityCertificateStatus: h.disabilityCertificateStatus || foundRecord['81\nDisability Certificate'] || foundRecord.disabilityCertificateStatus || '',

          appetite: (n.appetite || foundRecord['47\nAppetite'] || '') as AppetiteLevel,
          mealsPerDay: (n.mealsPerDay || foundRecord['48\nMeals per Day']) !== undefined ? (n.mealsPerDay || foundRecord['48\nMeals per Day']) : '',
          malnutritionSymptoms: n.malnutritionSymptoms || foundRecord['83\nSymptoms of Malnutrition'] || foundRecord.malnutritionSymptoms || '',

          educationStatus: (ed.educationStatus || foundRecord['49\nEducation Status'] || '') as EducationStatus,
          educationStatusSpecify: ed.educationStatusSpecify || '',
          schoolName: ed.schoolName || foundRecord['51\nSchool Name'] || '',
          schoolSessionStartDate: toDateInputString(ed.schoolSessionStartDate || foundRecord['52\nSchool Session Start Date'] || ''),
          schoolType: (ed.schoolType || foundRecord['53\nSchool Type'] || '') as SchoolType,
          currentClass: (ed.currentClass !== undefined ? ed.currentClass : (ed.schoolGrade || foundRecord['54\nCurrent Class'] || '')) || '',
          currentClassSpecify: ed.currentClassSpecify || foundRecord.currentClassSpecify || '',
          attendance: (ed.attendance || foundRecord['55\nAttendance Status'] || '') as AttendanceType,
          receivingEducationSchemeBenefit: ed.receivingEducationSchemeBenefit || foundRecord['82\nEducation Scheme Benefit'] || foundRecord.receivingEducationSchemeBenefit || '',

          schoolFees: pickNum([exp.schoolFees, foundRecord.schoolFees, foundRecord.school_fees, foundRecord['56\nSchool Fees']], 0),
          tuitionFees: pickNum([exp.tuitionFees, foundRecord.tuitionFees, foundRecord.tuition_fees, foundRecord['57\nPrivate Tuition Fee']], 0),
          books: pickNum([exp.books, foundRecord.books, foundRecord['58\nSchool Books']], 0),
          stationery: pickNum([exp.stationery, foundRecord.stationery, foundRecord['59\nSchool Stationery']], 0),
          uniform: pickNum([exp.uniform, foundRecord.uniform, foundRecord['60\nSchool Uniform']], 0),
          transport: pickNum([exp.transport, foundRecord.transport, foundRecord['61\nSchool Transport']], 0),
          otherExpenses: pickNum([exp.otherExpenses, foundRecord.otherExpenses, foundRecord.other_expenses, foundRecord['62\nSchool Other Expenses']], 0),
          feeReceiptPhotoUrl: feeReceiptPhoto,
          marksheetPhotoUrl: marksheetPhoto,
          remarks: exp.remarks || foundRecord.remarks || foundRecord['66\nRemarks (If Any)'] || '',

          requiredSchoolFees: pickNum([req.requiredSchoolFees, foundRecord.requiredSchoolFees, foundRecord.required_school_fees], 0),
          requiredTuitionFees: pickNum([req.requiredTuitionFees, foundRecord.requiredTuitionFees, foundRecord.required_tuition_fees], 0),
          requiredBooks: pickNum([req.requiredBooks, foundRecord.requiredBooks, foundRecord.required_books], 0),
          requiredStationery: pickNum([req.requiredStationery, foundRecord.requiredStationery, foundRecord.required_stationery], 0),
          requiredUniform: pickNum([req.requiredUniform, foundRecord.requiredUniform, foundRecord.required_uniform], 0),
          requiredTransport: pickNum([req.requiredTransport, foundRecord.requiredTransport, foundRecord.required_transport], 0),
          requiredOtherSupport: pickNum([req.requiredOtherSupport, foundRecord.requiredOtherSupport, foundRecord.required_other_support], 0),

          approvedAllianceIndia: (foundRecord.approvedAllianceIndia || fr.approvedAllianceIndia || foundRecord['67\nApproved Alliance India'] || 'Approved') as ApprovedAllianceStatus,
          allInfoCorrect: true,
          organizationName: fr.organizationName || foundRecord['69\nOrganization Name'] || 'India HIV/AIDS Alliance',
          formSubmittedBy: fr.formSubmittedBy || foundRecord.interviewerName || foundRecord['70\nForm Submitted By'] || 'Field Worker',
          organizationEmail: fr.organizationEmail || foundRecord['71\nOrganization Email'] || 'fieldworker@allianceindia.org',
        };

        setFormData(loadedFormData);

        // Capture the values at load time directly from loadedFormData so diffing in handleSaveRevision is 100% consistent.
        setOriginalSnapshot({
          weightKg: loadedFormData.weightKg,
          heightCm: loadedFormData.heightCm,
          haemoglobinGdl: loadedFormData.haemoglobinGdl,
          monthlyIncomeRs: loadedFormData.monthlyIncomeRs,
          totalFamilyMembers: loadedFormData.totalFamilyMembers,
          numberOfChildrenUnder18: loadedFormData.numberOfChildrenUnder18,
          mainSourceOfIncome: loadedFormData.mainSourceOfIncome,
          appetite: loadedFormData.appetite,
          mealsPerDay: loadedFormData.mealsPerDay,
          educationStatus: loadedFormData.educationStatus,
          schoolName: loadedFormData.schoolName,
          schoolType: loadedFormData.schoolType,
          currentClass: loadedFormData.currentClass,
          currentClassSpecify: loadedFormData.currentClassSpecify,
          attendance: loadedFormData.attendance,
          schoolFees: loadedFormData.schoolFees,
          tuitionFees: loadedFormData.tuitionFees,
          books: loadedFormData.books,
          stationery: loadedFormData.stationery,
          uniform: loadedFormData.uniform,
          transport: loadedFormData.transport,
          otherExpenses: loadedFormData.otherExpenses,
          requiredSchoolFees: loadedFormData.requiredSchoolFees,
          requiredTuitionFees: loadedFormData.requiredTuitionFees,
          requiredBooks: loadedFormData.requiredBooks,
          requiredStationery: loadedFormData.requiredStationery,
          requiredUniform: loadedFormData.requiredUniform,
          requiredTransport: loadedFormData.requiredTransport,
          requiredOtherSupport: loadedFormData.requiredOtherSupport,
          approvedAllianceIndia: loadedFormData.approvedAllianceIndia,
          remarks: loadedFormData.remarks,
        });

        // Check local signature
        try {
          const sig = (await getCaregiverSignatureBlob(submissionId)) ||
            (fbUuid ? await getCaregiverSignatureBlob(fbUuid) : undefined);
          if (sig) {
            setHasSavedSignature(true);
            if (sig.blob) {
              const reader = new FileReader();
              reader.onloadend = () => {
                if (typeof reader.result === 'string') {
                  const dataUrl = reader.result;
                  setExistingSignatureUrl((prev) => prev || dataUrl);
                  setOriginalConsentSnapshot((prev: any) => {
                    if (!prev) return prev;
                    return {
                      ...prev,
                      hasVerifiableConsent: true,
                      signatureDataUrl: prev.signatureDataUrl || dataUrl,
                      caregiverConsent: prev.caregiverConsent
                        ? {
                            ...prev.caregiverConsent,
                            consentProvided: true,
                            signatureDataUrl: prev.caregiverConsent.signatureDataUrl || dataUrl,
                            signatureStatus: 'CAPTURED_LOCAL',
                          }
                        : {
                            consentProvided: true,
                            consentVersion: 'v1.0-2026',
                            caregiverName: d.caregiverName || 'Caregiver',
                            caregiverRelationship: d.caregiverRelationship || '',
                            consentCapturedAt: new Date().toISOString(),
                            signatureRequired: true,
                            signatureStatus: 'CAPTURED_LOCAL',
                            signatureDataUrl: dataUrl,
                          },
                    };
                  });
                }
              };
              reader.readAsDataURL(sig.blob);
            }
          }
        } catch (_) {}
      }

      if (foundRecord) {
        const isApproved = Boolean(
          foundRecord.isApproved === true ||
          foundRecord.approvedAllianceIndia === 'APPROVED' ||
          foundRecord.approvalStatus === 'APPROVED' ||
          foundRecord['67\nApproved Alliance India'] === 'APPROVED' ||
          foundRecord.approvedStatus === 'APPROVED'
        );
        setCapabilities((prev) => {
          if (prev) return prev;
          if (user?.role === 'STATE_REVIEWER' && user?.canEdit === false) {
            return {
              canEdit: false,
              canDelete: false,
              reason: 'Your current State Evaluator session operates under a read-only policy.',
            };
          }
          if (isApproved && user?.role === 'FIELD_USER') {
            return {
              canEdit: false,
              canDelete: false,
              canEnterBankDetails: true,
              reason: 'This assessment has been approved by Administration and survey fields are locked. You can still submit post-approval bank details and upload passbook proof below.',
            };
          }
          return {
            canEdit: true,
            canDelete: false,
            canEnterBankDetails: true,
          };
        });

        // If loaded from a failed queue item with validation issues, highlight them immediately
        if (queueItem?.validationIssuePaths && Array.isArray(queueItem.validationIssuePaths) && queueItem.validationIssuePaths.length > 0) {
          const customErrors: FormValidationError[] = queueItem.validationIssuePaths.map((pathStr: string) => {
            const reg = FIELD_REGISTRY[pathStr] || {
              sectionKey: pathStr.startsWith('finalReview') ? 'review' : 'demographics',
              elementId: pathStr.replace(/\./g, '-'),
              label: pathStr,
              order: 999,
            };
            return {
              path: pathStr.split('.'),
              fieldKey: pathStr,
              sectionKey: reg.sectionKey,
              message: `${reg.label} requires correction before submission.`,
              label: reg.label,
              elementId: reg.elementId,
            };
          });
          const normalized = normalizeValidationErrors({ customErrors });
          setValidationErrors(normalized);
          if (normalized.length > 0) {
            setTimeout(() => {
              navigateToValidationError(normalized[0]);
            }, 300);
          }
        }
      }
    } catch (err) {
      console.error('[EditRecordPage] Error loading record:', err);
    } finally {
      setIsLoading(false);
      setIsLoadingCapabilities(false);
    }
  }, [submissionId]);

  useEffect(() => {
    loadRecord();
  }, [loadRecord]);

  useEffect(() => {
    if (typeof window !== 'undefined') {
      const searchParams = new URLSearchParams(window.location.search);
      if (searchParams.get('focus') === 'interviewerName' || window.location.hash === '#q-rev-interviewer') {
        const timer = setTimeout(() => {
          const el = document.getElementById('formSubmittedBy') || document.getElementById('q-rev-interviewer');
          if (el) {
            el.scrollIntoView({ behavior: 'smooth', block: 'center' });
            (el as HTMLElement).focus?.();
          }
        }, 400);
        return () => clearTimeout(timer);
      }
    }
  }, []);

  // Real-time Clinical Calculations
  const ageResult = useMemo(() => {
    if (!formData.dob) return { years: 0, months: 0, totalMonths: 0 };
    try {
      return calculateAge(formData.dob);
    } catch {
      return { years: 0, months: 0, totalMonths: 0 };
    }
  }, [formData.dob]);

  const bmiValue = useMemo(() => {
    return calculateBMI(Number(formData.weightKg) || 0, Number(formData.heightCm) || 0);
  }, [formData.weightKg, formData.heightCm]);

  const bmiCategory = useMemo(() => {
    return classifyBMICategory(bmiValue, ageResult.years || 5);
  }, [bmiValue, ageResult.years]);

  const hbCategory = useMemo(() => {
    return classifyHbCategory(formData.haemoglobinGdl, ageResult.years || 5);
  }, [formData.haemoglobinGdl, ageResult.years]);

    const vlPolicyResult = useMemo(() => {
    return classifyVLCategoryPolicy({
      viralLoad: formData.viralLoad,
      vlStatus: formData.vlStatus,
    });
  }, [formData.viralLoad, formData.vlStatus]);

  const vlCategory = vlPolicyResult.vlCategory;

  const isRecordApproved = useMemo(
    () => deriveApprovalState(fullOriginalRecord) === 'approved',
    [fullOriginalRecord]
  );

  const regimenUIConfig = useMemo(() => {
    return getRegimenUIConfig(formData.artStatus, formData.currentlyOnArt);
  }, [formData.artStatus, formData.currentlyOnArt]);

  const artInitiationConfig = useMemo(() => {
    return getArtInitiationConfig(formData.artStatus);
  }, [formData.artStatus]);

  const artIdConfig = useMemo(() => {
    return getArtIdConfig(formData.artStatus);
  }, [formData.artStatus]);

  const nutritionResult = useMemo(() => {
    return classifyNutritionStatus({
      ageYears: ageResult.years || 5,
      heightCm: Number(formData.heightCm) || 100,
      weightKg: Number(formData.weightKg) || 15,
    });
  }, [ageResult.years, formData.heightCm, formData.weightKg]);

  const totalAnnualEducationCost = useMemo(() => {
    return (
      Number(formData.schoolFees || 0) +
      Number(formData.tuitionFees || 0) +
      Number(formData.books || 0) +
      Number(formData.stationery || 0) +
      Number(formData.uniform || 0) +
      Number(formData.transport || 0) +
      Number(formData.otherExpenses || 0)
    );
  }, [
    formData.schoolFees,
    formData.tuitionFees,
    formData.books,
    formData.stationery,
    formData.uniform,
    formData.transport,
    formData.otherExpenses,
  ]);

  const totalRequiredSupport = useMemo(() => {
    return (
      Number(formData.requiredSchoolFees || 0) +
      Number(formData.requiredTuitionFees || 0) +
      Number(formData.requiredBooks || 0) +
      Number(formData.requiredStationery || 0) +
      Number(formData.requiredUniform || 0) +
      Number(formData.requiredTransport || 0) +
      Number(formData.requiredOtherSupport || 0)
    );
  }, [
    formData.requiredSchoolFees,
    formData.requiredTuitionFees,
    formData.requiredBooks,
    formData.requiredStationery,
    formData.requiredUniform,
    formData.requiredTransport,
    formData.requiredOtherSupport,
  ]);

  const scrollToSection = (id: string) => {
    const el = document.getElementById(id);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  const handleSaveRevision = async (e: React.FormEvent) => {
    e.preventDefault();
    cosmicSound.primeFromGesture();
    const missingErrors: FormValidationError[] = [];

    if (!formData.caregiverName || formData.caregiverName.trim().length < 2) {
      missingErrors.push({
        path: ['demographics', 'caregiverName'],
        fieldKey: 'caregiverName',
        elementId: 'caregiver-name',
        message: "Caregiver's full name is required (at least 2 characters).",
        sectionKey: 'consent',
        label: "Caregiver's Full Name",
      });
    }

    if (!formData.childName || !formData.childName.trim()) {
      missingErrors.push({
        path: ['demographics', 'childName'],
        fieldKey: 'demographics.childName',
        elementId: 'demographics-childName',
        message: "Child's full name is required.",
        sectionKey: 'demographics',
        label: "Child's Full Name",
      });
    }

    if (!formData.dob || !formData.dob.trim() || !toDateInputString(formData.dob)) {
      missingErrors.push({
        path: ['demographics', 'dob'],
        fieldKey: 'demographics.dob',
        elementId: 'demographics-dob',
        message: 'Valid date of birth is required.',
        sectionKey: 'demographics',
        label: 'Date of Birth',
      });
    }

    if (
      formData.currentClass === OTHER_SPECIFY_CLASS &&
      (!formData.currentClassSpecify || formData.currentClassSpecify.trim().length === 0)
    ) {
      missingErrors.push({
        path: ['educationStatus', 'currentClassSpecify'],
        fieldKey: 'educationStatus.currentClassSpecify',
        elementId: 'education-currentClassSpecify',
        message: 'Please specify current class/course.',
        sectionKey: 'education',
        label: 'Current Class Specification',
      });
    }

    const trimmedInterviewer = (formData.formSubmittedBy || '').trim();
    if (trimmedInterviewer.length < 2) {
      missingErrors.push({
        path: ['finalReview', 'formSubmittedBy'],
        fieldKey: 'finalReview.formSubmittedBy',
        elementId: 'review-formSubmittedBy',
        message: 'Please enter the field worker name using at least 2 characters.',
        sectionKey: 'review',
        label: 'Field Worker Name',
      });
    }

    if (missingErrors.length > 0) {
      const normalized = normalizeValidationErrors({ customErrors: missingErrors });
      hadValidationErrorsRef.current = true;
      setValidationErrors(normalized);
      const fieldNames = normalized.map((err) => err.label || err.fieldKey).join(', ');
      setFormError(
        normalized.length === 1
          ? `Cannot save survey revision: ${normalized[0].message}`
          : `Cannot save survey revision — please complete required fields: ${fieldNames}.`
      );
      if (normalized[0]) {
        navigateToValidationError(normalized[0]);
      }
      return;
    }

    const note = amendmentReason.trim() || 'Assessment information updated during clinical review';
    setIsSaving(true);
    setConflictError(null);
    setFormError(null);

    const nextVersion = currentVersion + 1;

    const patchPayload: any = {
      ...formData,
      formSubmittedBy: trimmedInterviewer,
      interviewerName: trimmedInterviewer,
      expectedVersion: currentVersion,
      version: nextVersion,
      revision: nextVersion,
      editReason: note,
      uniqueId: formData.artNumber || submissionId,
      artNumber: formData.artNumber || submissionId,
      calculatedAgeYears: ageResult.years,
      bmi: bmiValue,
      bmiCategory: bmiCategory,
      hbCategory: hbCategory,
      vlCategory: vlCategory,
      nutritionStatus: nutritionResult.nutritionStatus,
      totalAnnualCost: totalAnnualEducationCost,
      totalRequiredSupport: totalRequiredSupport,
      signatureDataUrl: existingSignatureUrl,
      signature_data_url: existingSignatureUrl,
      schemaVersion: selectedCategories.length > 0 ? CATEGORY_SCHEMA_VERSION : CURRENT_SCHEMA_VERSION,
      ...(selectedCategories.length > 0 ? { supportCategories: selectedCategories } : {}),
    };

    let queuePayload: any = null;
    let confirmedRemoteId: string | undefined = undefined;

    try {
      // 1. Enqueue in local Dexie Sync Queue via canonical pipeline
      try {
        let signatureDataUrlToUse = existingSignatureUrl;
        if (!signatureDataUrlToUse) {
          try {
            const sig = (await getCaregiverSignatureBlob(submissionId)) ||
              (fallbackSigUuid ? await getCaregiverSignatureBlob(fallbackSigUuid) : undefined);
            if (sig && sig.blob) {
              signatureDataUrlToUse = await new Promise<string>((resolve) => {
                const reader = new FileReader();
                reader.onloadend = () => resolve(reader.result as string);
                reader.readAsDataURL(sig.blob);
              });
              if (signatureDataUrlToUse) {
                setExistingSignatureUrl(signatureDataUrlToUse);
                setHasSavedSignature(true);
              }
            }
          } catch (e) {
            console.warn('Failed reading signature blob at save time:', e);
          }
        }

        const baseRecord = fullOriginalRecord ? JSON.parse(JSON.stringify(fullOriginalRecord)) : {};

        const canonicalUuid = isValidUuidV4(baseRecord.uuid)
          ? baseRecord.uuid
          : isValidUuidV4(baseRecord.clientSubmissionId)
          ? baseRecord.clientSubmissionId
          : isValidUuidV4(submissionId)
          ? submissionId
          : generateUuidV4();

        if (canonicalUuid !== submissionId) {
          try {
            const existingAttachment = await getCaregiverSignatureBlob(submissionId);
            if (existingAttachment) {
              await saveCaregiverSignatureBlob(
                canonicalUuid,
                existingAttachment.blob,
                existingAttachment.caregiverName,
                existingAttachment.caregiverRelationship
              );
            }
          } catch (_) {}
        }

        queuePayload = {
          ...baseRecord,
          uuid: canonicalUuid,
          clientSubmissionId: canonicalUuid,
          remoteSubmissionId: confirmedRemoteSubmissionId || baseRecord.remoteSubmissionId || undefined,
          uniqueId: formData.artNumber || submissionId || baseRecord.uniqueId,
          interviewerName: trimmedInterviewer,
          version: nextVersion,
          revision: nextVersion,
          editReason: note,

          demographics: {
            ...(baseRecord.demographics || {}),
            artNumber: formData.artNumber || baseRecord.demographics?.artNumber || submissionId,
            dateOfFilling: formData.dateOfFilling || baseRecord.demographics?.dateOfFilling,
            childName: formData.childName,
            dob: formData.dob || baseRecord.demographics?.dob,
            calculatedAgeYears: ageResult.years,
            calculatedAgeMonths: ageResult.months,
            gender: formData.gender,
            orphanStatus: formData.orphanStatus,
            caregiverName: formData.caregiverName,
            caregiverRelationship: formData.caregiverRelationship,
            contactNumber: formData.contactNumber,
            caregiverPhone: formData.contactNumber,
            noPhoneAvailable: formData.noPhoneAvailable,
            alternateContactNumber: formData.alternateContactNumber,
            residenceType: formData.residenceType,
            doorAndColony: formData.doorAndColony,
            street: formData.street,
            villageCity: formData.villageCity,
            talukMandalBlock: formData.talukMandalBlock,
            landmark: formData.landmark,
            pinCode: formData.pinCode,
            fullAddress: formData.fullAddress,
            state: formData.state,
            district: formData.district,
            childAadhaarNumber: formData.childAadhaarNumber,
            srName: formData.srName || baseRecord.demographics?.srName || baseRecord['74\nSR Name'] || '',
            ssrName: formData.ssrName || baseRecord.demographics?.ssrName || baseRecord['75\nSSR Name'] || '',
            guardianStatus: formData.guardianStatus || baseRecord.demographics?.guardianStatus || baseRecord['76\nStatus of Guardian/Parent'] || '',
          },
          bankingAndKyc: {
            ...(baseRecord.bankingAndKyc || {}),
            bankAccountHolderName: formData.bankAccountHolderName,
            bankAccountNumber: formData.bankAccountNumber,
            bankIfscCode: formData.bankIfscCode,
            bankLinkedMobileNumber: formData.bankLinkedMobileNumber,
            passbookPhotoUrl: formData.passbookPhotoUrl !== undefined ? formData.passbookPhotoUrl : baseRecord.bankingAndKyc?.passbookPhotoUrl,
            aadhaarCardPhotoUrl: formData.aadhaarCardPhotoUrl !== undefined ? formData.aadhaarCardPhotoUrl : baseRecord.bankingAndKyc?.aadhaarCardPhotoUrl,
            childPhotoUrl: formData.childPhotoUrl !== undefined ? formData.childPhotoUrl : baseRecord.bankingAndKyc?.childPhotoUrl,
          },
          householdFinancial: {
            ...(baseRecord.householdFinancial || {}),
            totalFamilyMembers: Number(formData.totalFamilyMembers) || 4,
            numberOfChildrenUnder18: Number(formData.numberOfChildrenUnder18) || 2,
            monthlyIncomeRs: Number(formData.monthlyIncomeRs) || 0,
            mainSourceOfIncome: formData.mainSourceOfIncome,
          },
          health: {
            ...(baseRecord.health || {}),
            weightKg: Number(formData.weightKg) || 0,
            heightCm: Number(formData.heightCm) || 0,
            bmi: bmiValue,
            bmiCategory,
            haemoglobinGdl: Number(formData.haemoglobinGdl) || 12,
            hbCategory,
            otherHealthConditions: formData.otherHealthConditions,
            otherHealthConditionSpecify: formData.otherHealthConditionSpecify,
            artStatus: formData.artStatus,
            artRegistrationDate: formData.artRegistrationDate,
            artInitiationDate: formData.artInitiationDate || baseRecord.health?.artInitiationDate || '',
            artIdNumber: formData.artIdNumber || baseRecord.health?.artIdNumber || '',
            artMedicineType: formData.artMedicineType || baseRecord.health?.artMedicineType || '',
            currentlyOnArt: formData.currentlyOnArt || baseRecord.health?.currentlyOnArt || undefined,
            cd4Count: formData.cd4Count || baseRecord.health?.cd4Count || '',
            vlStatus: formData.vlStatus,
            vlDate: formData.vlDate,
            viralLoad: formData.viralLoad,
            vlCategory,
            nutritionStatus: nutritionResult.nutritionStatus,
          },
          nutrition: {
            ...(baseRecord.nutrition || {}),
            appetite: formData.appetite,
            mealsPerDay: Number(formData.mealsPerDay) || 3,
          },
          educationStatus: {
            ...(baseRecord.educationStatus || {}),
            educationStatus: formData.educationStatus,
            schoolName: formData.schoolName,
            schoolSessionStartDate: formData.schoolSessionStartDate,
            schoolType: formData.schoolType,
            currentClass: formData.currentClass,
            currentClassSpecify: formData.currentClass === OTHER_SPECIFY_CLASS ? formData.currentClassSpecify : undefined,
            attendance: formData.attendance,
          },
          educationExpenses: {
            ...(baseRecord.educationExpenses || {}),
            schoolFees: Number(formData.schoolFees) || 0,
            tuitionFees: Number(formData.tuitionFees) || 0,
            books: Number(formData.books) || 0,
            stationery: Number(formData.stationery) || 0,
            uniform: Number(formData.uniform) || 0,
            transport: Number(formData.transport) || 0,
            otherExpenses: Number(formData.otherExpenses) || 0,
            totalAnnualCost: totalAnnualEducationCost,
            feeReceiptPhotoUrl: formData.feeReceiptPhotoUrl !== undefined ? formData.feeReceiptPhotoUrl : baseRecord.educationExpenses?.feeReceiptPhotoUrl,
            marksheetPhotoUrl: formData.marksheetPhotoUrl !== undefined ? formData.marksheetPhotoUrl : baseRecord.educationExpenses?.marksheetPhotoUrl,
            remarks: formData.remarks,
          },
          educationSupportRequired: {
            ...(baseRecord.educationSupportRequired || {}),
            requiredSchoolFees: Number(formData.requiredSchoolFees) || 0,
            requiredTuitionFees: Number(formData.requiredTuitionFees) || 0,
            requiredBooks: Number(formData.requiredBooks) || 0,
            requiredStationery: Number(formData.requiredStationery) || 0,
            requiredUniform: Number(formData.requiredUniform) || 0,
            requiredTransport: Number(formData.requiredTransport) || 0,
            requiredOtherSupport: Number(formData.requiredOtherSupport) || 0,
            totalRequiredSupport: totalRequiredSupport,
          },
          finalReview: {
            ...(baseRecord.finalReview || {}),
            approvedAllianceIndia: formData.approvedAllianceIndia,
            allInfoCorrect: true,
            organizationName: formData.organizationName || 'India HIV/AIDS Alliance',
            formSubmittedBy: trimmedInterviewer,
            organizationEmail: formData.organizationEmail,
          },
          updatedAt: new Date().toISOString(),
        };

        const effectiveSigUrl =
          signatureDataUrlToUse ||
          existingSignatureUrl ||
          originalConsentSnapshot?.caregiverConsent?.signatureDataUrl ||
          originalConsentSnapshot?.signatureDataUrl ||
          baseRecord.caregiverConsent?.signatureDataUrl ||
          baseRecord.consent?.signatureDataUrl ||
          baseRecord.signatureDataUrl ||
          undefined;

        if (effectiveSigUrl) {
          queuePayload.signatureDataUrl = effectiveSigUrl;
        }

        if (formData.agreeToParticipate === false) {
          // Explicit refusal by user
          queuePayload.agreeToParticipate = false;
          queuePayload.consent = {
            agreeToParticipate: false,
            signatureDataUrl: undefined,
          };
          if (queuePayload.caregiverConsent) {
            queuePayload.caregiverConsent = {
              ...queuePayload.caregiverConsent,
              consentProvided: false,
              agreeToParticipate: false,
            };
          }
        } else {
          // Both consent flag AND real signature must exist independently
          const originalHadVerifiableConsent =
            Boolean(originalConsentSnapshot?.hasVerifiableConsent) ||
            hasVerifiableConsent(baseRecord) ||
            hasVerifiableConsent(fullOriginalRecord);

          const hasRealSignature =
            hasSavedSignature ||
            Boolean(effectiveSigUrl) ||
            Boolean(baseRecord.caregiverConsent?.signatureAssetId) ||
            Boolean(originalConsentSnapshot?.caregiverConsent?.signatureAssetId) ||
            baseRecord.caregiverConsent?.signatureRequired === false;

          if (originalHadVerifiableConsent && hasRealSignature) {
            const prevCC = baseRecord.caregiverConsent || originalConsentSnapshot?.caregiverConsent || {};
            const prevC = baseRecord.consent || originalConsentSnapshot?.consent || {};

            const normalizedConsent = normalizeCaregiverConsent({
              caregiverConsent: {
                ...prevCC,
                consentProvided: true,
                consentVersion: prevCC.consentVersion || 'v1.0-2026',
                caregiverName: formData.caregiverName || prevCC.caregiverName || queuePayload.demographics?.caregiverName || 'Caregiver',
                caregiverRelationship: formData.caregiverRelationship || prevCC.caregiverRelationship || queuePayload.demographics?.caregiverRelationship || '',
                consentCapturedAt: prevCC.consentCapturedAt || prevC.signatureTimestamp || baseRecord.createdAt || new Date().toISOString(),
                signatureRequired: prevCC.signatureRequired ?? true,
                signatureStatus: effectiveSigUrl || hasSavedSignature ? 'CAPTURED_LOCAL' : (prevCC.signatureStatus || 'PENDING'),
                signatureAssetId: prevCC.signatureAssetId,
                signatureDataUrl: effectiveSigUrl,
                signatureUrl: prevCC.signatureUrl,
              },
              consent: {
                ...prevC,
                agreeToParticipate: true,
                signatureDataUrl: effectiveSigUrl,
                signatureTimestamp: prevCC.consentCapturedAt || prevC.signatureTimestamp || new Date().toISOString(),
              },
              demographics: queuePayload.demographics,
            });

            if (normalizedConsent) {
              queuePayload.caregiverConsent = normalizedConsent;
              queuePayload.consent = {
                agreeToParticipate: true,
                signatureDataUrl: normalizedConsent.signatureDataUrl,
                signatureTimestamp: normalizedConsent.consentCapturedAt,
              };
              if (normalizedConsent.signatureDataUrl) {
                queuePayload.signatureDataUrl = normalizedConsent.signatureDataUrl;
              }
            }
          } else {
            // Original genuinely had no verifiable consent — DO NOT fabricate consentProvided: true
            if (queuePayload.caregiverConsent) {
              queuePayload.caregiverConsent = {
                ...queuePayload.caregiverConsent,
                consentProvided: false,
              };
            }
          }
        }

        // Pass through canonical normalizer
        queuePayload = normalizeSubmissionPayload(queuePayload);

        // INVARIANT: Only enqueue UPDATE if the record has a confirmed server remoteSubmissionId.
        // If no remoteSubmissionId is present, this record was never acknowledged by the server
        // and must use POST (CREATE), never PATCH (UPDATE).
        confirmedRemoteId =
          confirmedRemoteSubmissionId ||
          (queuePayload as any).remoteSubmissionId ||
          (isValidUuidV4(baseRecord.id) ? baseRecord.id : undefined);
        const confirmedVersion = currentVersion;

        if (confirmedRemoteId && confirmedVersion >= 1) {
          // ── BLOCKER 1 FIX: Build explicit changes object by diffing editable fields ──
          // The allowed editable fields are those a field worker may legitimately change
          // during a clinical follow-up visit. Identity fields (artNumber, uuid,
          // remoteSubmissionId) are NEVER part of changes.
          const EDITABLE_FIELDS: Array<keyof typeof formData> = [
            // Section 1: Demographics, Caregiver & Address
            'childName', 'dob', 'gender', 'orphanStatus', 'caregiverName', 'caregiverRelationship',
            'contactNumber', 'noPhoneAvailable', 'alternateContactNumber', 'residenceType',
            'doorAndColony', 'street', 'villageCity', 'talukMandalBlock', 'landmark', 'fullAddress',
            'state', 'district', 'pinCode', 'childAadhaarNumber', 'srName', 'ssrName', 'guardianStatus',
            // Section 3: Banking & Identification (KYC) Details
            'bankAccountHolderName', 'bankAccountNumber', 'bankIfscCode', 'bankLinkedMobileNumber',
            'passbookPhotoUrl', 'aadhaarCardPhotoUrl', 'childPhotoUrl',
            // Section 4: Household & Financial Details
            'totalFamilyMembers', 'numberOfChildrenUnder18', 'monthlyIncomeRs', 'mainSourceOfIncome',
            // Section 5: Health, Clinical, ART & Viral Load
            'weightKg', 'heightCm', 'haemoglobinGdl', 'otherHealthConditionSpecify',
            'artStatus', 'artRegistrationDate', 'artInitiationDate', 'artIdNumber', 'artMedicineType',
            'currentlyOnArt', 'cd4Count', 'vlStatus', 'vlDate', 'viralLoad',
            'hasDisability', 'disabilityType', 'disabilityCertificateStatus',
            // Section 6: Nutrition Habits
            'appetite', 'mealsPerDay', 'malnutritionSymptoms',
            // Section 7: Education Status
            'educationStatus', 'educationStatusSpecify', 'schoolName', 'schoolSessionStartDate',
            'schoolType', 'currentClass', 'currentClassSpecify', 'attendance', 'receivingEducationSchemeBenefit',
            // Section 8: Current Expenses & Documents
            'schoolFees', 'tuitionFees', 'books', 'stationery', 'uniform', 'transport', 'otherExpenses',
            'feeReceiptPhotoUrl', 'marksheetPhotoUrl', 'remarks',
            // Section 8: Support Required
            'requiredSchoolFees', 'requiredTuitionFees', 'requiredBooks', 'requiredStationery',
            'requiredUniform', 'requiredTransport', 'requiredOtherSupport',
            // Section 9: Programme Approval
            'approvedAllianceIndia', 'organizationName', 'formSubmittedBy', 'organizationEmail',
          ];

          const changes: Record<string, { previous: any; current: any }> = {};
          const prev = originalSnapshot || {};
          for (const field of EDITABLE_FIELDS) {
            const prevVal = prev[field as string] ?? '';
            const currVal = (formData as any)[field] ?? '';
            // Use loose comparison for numeric types loaded from DB that may differ in type
            // eslint-disable-next-line eqeqeq
            if (String(prevVal) != String(currVal)) {
              changes[field] = { previous: prev[field as string], current: currVal };
            }
          }

          if (Object.keys(changes).length === 0) {
            setFormError('No changes detected. Please modify at least one field before saving.');
            setIsSaving(false);
            return;
          }

          // Flatten changes to current values only for the gateway PATCH body
          const flatChanges: Record<string, any> = {};
          for (const [field, diff] of Object.entries(changes)) {
            flatChanges[field] = diff.current;
          }

          // Safe UPDATE: record has a server-confirmed remote ID, version >= 1, and non-empty changes
          await enqueueUpdate({
            clientSubmissionId: queuePayload.clientSubmissionId || queuePayload.uuid || submissionId,
            submissionUuid: queuePayload.uuid || submissionId,
            remoteSubmissionId: confirmedRemoteId,
            expectedVersion: confirmedVersion,
            changes: flatChanges,
            snapshot: queuePayload as any,
          });
        } else {
          // No server confirmation — must CREATE, not UPDATE.
          const canonicalUuid = isValidUuidV4(queuePayload.uuid)
            ? queuePayload.uuid
            : isValidUuidV4(queuePayload.clientSubmissionId)
            ? queuePayload.clientSubmissionId
            : isValidUuidV4(submissionId)
            ? submissionId
            : generateUuidV4();

          queuePayload.uuid = canonicalUuid;
          queuePayload.clientSubmissionId = canonicalUuid;
          if (!queuePayload.demographics) queuePayload.demographics = {};
          if (!queuePayload.demographics.artNumber && !isValidUuidV4(submissionId)) {
            queuePayload.demographics.artNumber = submissionId;
          }

          // BLOCKING: halt on ANY schema error before CREATE enqueue
          const schemaValidation = completeSubmissionSchema.safeParse(queuePayload);
          if (!schemaValidation.success) {
            handleSchemaValidationFailure({
              issues: schemaValidation.error.issues,
              setError: setFormError,
              setSubmitting: (v) => setIsSaving(v),
            });
            return;
          }

          await enqueueCreate({
            clientSubmissionId: canonicalUuid,
            createIdempotencyKey: `create-${canonicalUuid}`,
            snapshot: queuePayload as any,
          });
        }

      } catch (dexieErr) {
        console.error('Dexie queue update error:', dexieErr);
      }

      setSaveSuccess(true);
      const refId = formData.artNumber || submissionId;
      const targetClientId = confirmedRemoteId ? submissionId : (queuePayload?.clientSubmissionId || submissionId);

      // ── STRICT SERVER-CONFIRMATION GATE ──
      // Only route with server-confirmed revision status after HTTP 200 acknowledgement;
      // offline or timed-out saves remain quiet local_saved / offline without celebratory audio.
      if (typeof navigator !== 'undefined' && navigator.onLine) {
        const outcomePromise = waitForSubmissionOutcome(targetClientId, { timeoutMs: 8000 });
        await processQueue('form_update').catch(() => {/* background errors handled by worker */});
        const outcome = await outcomePromise;
        invalidatePortalCache('all');
        broadcastRealtimeUpdate('child_nutrition:record_synced');
        if (outcome.status === 'success') {
          router.push(`/assessment/sync?status=revision_saved&submitted=true&ref=${encodeURIComponent(refId)}`);
        } else if (outcome.status === 'failed') {
          const errDetail = outcome.payload?.message || 'Unable to save revision on the central server.';
          setFormError(errDetail);
          setSaveSuccess(false);
        } else {
          router.push(`/assessment/sync?status=local_saved&submitted=true&ref=${encodeURIComponent(refId)}`);
        }
      } else {
        router.push(`/assessment/sync?status=offline&submitted=true&ref=${encodeURIComponent(refId)}`);
      }
    } catch (err: any) {
      alert('Error updating record: ' + (err.message || 'Unknown network error'));
    } finally {
      setIsSaving(false);
    }
  };

  if (isLoading || isLoadingCapabilities) {
    return (
      <AppShell>
        <div className="max-w-md mx-auto py-24 text-center space-y-3">
          <div className="w-8 h-8 border-3 border-teal-600 border-t-transparent rounded-full animate-spin mx-auto" />
          <p className="text-xs text-slate-500 font-medium">Checking permissions and loading full assessment...</p>
        </div>
      </AppShell>
    );
  }

  // Server-evaluated edit capabilities guard:
  // Evaluated by /api/submissions/[submissionId] based on role, state scope, author match, and approval status.
  if (capabilities && capabilities.canEdit === false) {
    return (
      <AppShell>
        <div className="max-w-2xl mx-auto py-16 px-4 space-y-6">
          <div className="bg-amber-50 border border-amber-200 rounded-2xl p-6 sm:p-8 shadow-xs text-center space-y-4">
            <div className="w-12 h-12 bg-amber-100 text-amber-700 rounded-full flex items-center justify-center mx-auto">
              <ShieldCheck className="w-6 h-6" />
            </div>
            <div>
              <h2 className="text-base sm:text-lg font-bold text-slate-900">
                Edit Access Restricted
              </h2>
              <p className="text-xs sm:text-sm text-slate-600 mt-2 max-w-md mx-auto leading-relaxed">
                {capabilities.reason || 'You do not have authorization to edit this record.'}
              </p>
            </div>
            {bankSavedBanner && (
              <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-xs font-semibold text-emerald-800 max-w-md mx-auto">
                {bankSavedBanner}
              </div>
            )}
            <div className="flex flex-wrap items-center justify-center gap-3 pt-3">
              {capabilities.canEnterBankDetails && (
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  onClick={() => setIsBankModalOpen(true)}
                  className="bg-emerald-600 hover:bg-emerald-700 text-white text-xs cursor-pointer"
                >
                  <Landmark className="w-3.5 h-3.5 mr-1.5" />
                  <span>Enter / Update Bank Details &amp; Passbook</span>
                </Button>
              )}
              <Link href={`/assessment/record/${encodeURIComponent(submissionId)}`}>
                <Button variant="primary" size="sm" className="bg-teal-700 hover:bg-teal-800 text-xs">
                  View Record Details
                </Button>
              </Link>
              <Link href="/assessment/sync">
                <Button variant="secondary" size="sm" className="text-xs">
                  Return to Dashboard
                </Button>
              </Link>
            </div>
          </div>
        </div>
        {isBankModalOpen && (
          <BankDetailsEntryModal
            isOpen={true}
            submission={{
              id: submissionId,
              submissionId: confirmedRemoteSubmissionId || fullOriginalRecord?.remoteSubmissionId || submissionId,
              childName: fullOriginalRecord?.childName || fullOriginalRecord?.demographics?.childName || 'Beneficiary',
              revisionNumber: currentVersion || 1,
              rawRecord: fullOriginalRecord,
            }}
            onClose={() => setIsBankModalOpen(false)}
            onSuccess={() => {
              setIsBankModalOpen(false);
              setCurrentVersion((v) => v + 1);
              setBankSavedBanner('Bank details and passbook document updated on server.');
              notifySubmissionStatusChanged('bank_details_saved');
              broadcastRealtimeUpdate('child_nutrition:record_synced');
            }}
          />
        )}
      </AppShell>
    );
  }

  return (
    <AppShell>
      <div className="flex-1 w-full max-w-4xl mx-auto px-4 py-6 sm:py-10 space-y-6 animate-in fade-in duration-200">
        {/* Top Navigation & Breadcrumb */}
        <div className="flex items-center justify-between pb-3 border-b border-[hsl(215,18%,88%)]">
          <Link
            href="/assessment/sync"
            className="inline-flex items-center text-xs font-bold text-slate-500 hover:text-slate-800 transition-colors"
          >
            <ArrowLeft className="h-4 w-4 mr-1.5" />
            <span>Cancel &amp; Return to Submitted Assessments</span>
          </Link>
          <span className="text-xs font-mono font-bold text-teal-800 bg-teal-50 px-2.5 py-1 rounded-md border border-teal-200">
            {formData.artNumber || submissionId}
          </span>
        </div>

        {/* OCC 409 Conflict Alert Banner */}
        {conflictError && (
          <div className="bg-rose-50 border border-rose-300 rounded-2xl p-5 shadow-xs flex items-start space-x-3.5">
            <AlertTriangle className="h-6 w-6 text-rose-600 shrink-0 mt-0.5" />
            <div className="flex-1">
              <h3 className="text-sm font-bold text-rose-950">Concurrency Conflict (HTTP 409)</h3>
              <p className="text-xs text-rose-800 mt-1 leading-relaxed">
                {conflictError.message}
                <br />
                Your base was <strong>v{conflictError.expectedVersion}</strong>, but the sheet/server is at <strong>v{conflictError.currentVersion}</strong>.
              </p>
              <div className="mt-3">
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={loadRecord}
                  className="bg-white border-rose-300 text-rose-900 font-bold"
                >
                  <RefreshCw className="h-3.5 w-3.5 mr-1.5" />
                  <span>Refresh Latest Data</span>
                </Button>
              </div>
            </div>
          </div>
        )}

        {/* Save Success Banner */}
        {saveSuccess && (
          <div className="bg-emerald-50 border border-emerald-300 rounded-2xl p-4 flex items-center space-x-2.5 text-emerald-900 text-xs font-bold shadow-xs">
            <CheckCircle2 className="h-5 w-5 text-emerald-600 shrink-0" />
            <span>Revision v{currentVersion + 1} saved successfully! Redirecting to Submitted Assessments...</span>
          </div>
        )}

        {/* Document Replacement Success Banner */}
        {docReplaceSuccess && (
          <div className="bg-emerald-50 border border-emerald-300 rounded-2xl p-4 flex items-center space-x-2.5 text-emerald-900 text-xs font-bold shadow-xs" role="status">
            <CheckCircle2 className="h-5 w-5 text-emerald-600 shrink-0" />
            <span>{docReplaceSuccess}</span>
          </div>
        )}

        {/* Revision Tracking Header Card */}
        <div className="p-5 sm:p-6 bg-white border border-[hsl(215,18%,82%)] rounded-2xl shadow-xs space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <h1 className="text-lg sm:text-xl font-bold text-slate-900">
                Editing Existing Assessment: {formData.childName || 'Child'} (ART ID: {formData.artNumber || submissionId})
              </h1>
              <p className="text-xs text-slate-500 mt-0.5">
                Beneficiary: <strong className="text-slate-800">{formData.childName || 'Child'}</strong> • Unique Reference: <span className="font-mono text-teal-800">{formData.artNumber || submissionId}</span>
              </p>
            </div>

            <div className="flex items-center gap-2">
              <span className="text-[11px] font-bold px-2.5 py-1 rounded-md bg-[hsl(210,80%,92%)] text-[hsl(210,80%,30%)] border border-[hsl(210,80%,85%)]">
                Base Version: v{currentVersion}
              </span>
              <span className="text-[11px] font-bold px-2.5 py-1 rounded-md bg-emerald-100 text-emerald-900 border border-emerald-300">
                Submitting: Revision {currentVersion + 1}
              </span>
            </div>
          </div>

          {/* Reason for Amendment / Update Audit Trail Input */}
          <div className="pt-3 border-t border-[hsl(215,18%,90%)] space-y-1.5">
            <label className="text-xs font-bold text-slate-800 flex items-center gap-1.5">
              <History className="h-3.5 w-3.5 text-teal-700" />
              <span>Reason for Amendment / Revision Note *</span>
            </label>
            <input
              type="text"
              required
              placeholder="e.g. Updated child anthropometric measurements and fee receipt for Q3 review"
              value={amendmentReason}
              onChange={(e) => setAmendmentReason(e.target.value)}
              className="w-full px-3.5 py-2 text-xs rounded-xl border border-[hsl(215,18%,85%)] bg-slate-50/50 text-slate-900 placeholder-slate-400 focus:outline-hidden focus:ring-2 focus:ring-teal-600 focus:bg-white"
            />
          </div>
        </div>

        {formError && (
          <div
            role="alert"
            aria-live="assertive"
            data-testid="edit-form-error-top"
            className="p-4 rounded-xl bg-rose-50 border border-rose-300 text-xs font-semibold text-rose-900 space-y-2"
          >
            <div className="flex items-start gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0 text-rose-600 mt-0.5" />
              <span>{formError}</span>
            </div>
            {validationErrors.length > 0 && (
              <div className="flex flex-wrap gap-2 pl-6">
                {validationErrors.map((err) => (
                  <button
                    key={err.elementId}
                    type="button"
                    onClick={() => navigateToValidationError(err)}
                    className="underline text-rose-800 hover:text-rose-950 font-bold text-left cursor-pointer"
                  >
                    Go to {err.label || err.fieldKey}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Support Category Indicator Banner */}
        <div className="flex items-center justify-between p-3 rounded-xl bg-purple-50/70 border border-purple-200 text-xs">
          <span className="text-purple-800 font-medium">
            Showing sections for:{' '}
            <strong>
              {selectedCategories.length > 0
                ? selectedCategories
                    .map((c) =>
                      c === 'education' ? 'Education' : c === 'nutrition' ? 'Nutrition' : 'HIV-related support'
                    )
                    .join(', ')
                : 'All Support Areas (Legacy Mode)'}
            </strong>
          </span>
        </div>

        {/* Complete 9-Section Comprehensive Intake Edit Form matching New Assessment */}
        <form noValidate onSubmit={handleSaveRevision} onInvalidCapture={handleNativeInvalidCapture} className="space-y-6">
          {/* Unified Single Survey Entity Container (Zero Gaps) */}
          <div className="bg-white rounded-2xl border border-slate-200/90 shadow-sm divide-y divide-slate-100 overflow-hidden">
          {/* SECTION 1: Caregiver Consent & Signature Gate */}
          <section id="sec-consent" className="p-6 sm:p-8 space-y-5 scroll-mt-20">
            <ConsentAudioNotice
              currentLanguage={currentLanguage}
              agreeToParticipate={formData.agreeToParticipate}
              onConsentDecision={(agreed) => setFormData({ ...formData, agreeToParticipate: agreed })}
              renderHeader={(audioButton) => (
                <div className="flex flex-wrap sm:flex-nowrap items-center justify-between gap-3 pb-4 border-b border-slate-100">
                  <div className="flex items-center gap-3">
                    <span className="flex items-center justify-center h-7 w-7 rounded-lg bg-teal-50 text-teal-800 font-bold text-xs border border-teal-200/80">
                      01
                    </span>
                    <h2 className="line-1 anim-typewriter text-base sm:text-lg font-bold text-slate-900 tracking-tight">
                      Caregiver Consent &amp; Signature
                    </h2>
                  </div>
                  <div className="shrink-0">{audioButton}</div>
                </div>
              )}
            />

            <div className="space-y-4">
              {/* Consent Decision Radio Buttons */}
              <div
                id="caregiver-consent"
                role="radiogroup"
                aria-invalid={!!errorsByField['caregiver-consent']}
                tabIndex={-1}
                className={`p-3.5 rounded-xl border space-y-2 ${
                  errorsByField['caregiver-consent']
                    ? 'border-rose-400 bg-rose-50/50 ring-2 ring-rose-300'
                    : 'bg-slate-50/70 border-slate-200/80'
                }`}
              >
                {errorsByField['caregiver-consent'] && (
                  <p id="caregiver-consent-error" role="alert" className="text-xs font-semibold text-rose-600">
                    {errorsByField['caregiver-consent'].message}
                  </p>
                )}
                <label className="text-xs font-bold text-slate-900 block">
                  DO YOU AGREE TO PARTICIPATE IN THIS SURVEY? (INFORMED CONSENT) *
                </label>

                <div className="flex items-center space-x-3 pt-1">
                  <label
                    className={`flex items-center space-x-2.5 px-3.5 py-2 rounded-xl border cursor-pointer transition-all ${
                      formData.agreeToParticipate === true
                        ? 'bg-teal-50 border-teal-500 text-teal-900 font-bold shadow-xs'
                        : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-100/60'
                    }`}
                  >
                    <input
                      type="radio"
                      name="agreeToParticipate"
                      checked={formData.agreeToParticipate === true}
                      onChange={() => {
                        setFormData({ ...formData, agreeToParticipate: true });
                        clearFieldError('caregiver-consent', 'agreeToParticipate');
                      }}
                      aria-describedby={errorsByField['caregiver-consent'] ? 'caregiver-consent-error' : undefined}
                      className="text-teal-600 focus:ring-teal-500"
                    />
                    <span className="text-xs">Yes — Consent Granted</span>
                  </label>

                  <label
                    className={`flex items-center space-x-2.5 px-3.5 py-2 rounded-xl border cursor-pointer transition-all ${
                      formData.agreeToParticipate === false
                        ? 'bg-rose-50 border-rose-500 text-rose-900 font-bold shadow-xs'
                        : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-100/60'
                    }`}
                  >
                    <input
                      type="radio"
                      name="agreeToParticipate"
                      checked={formData.agreeToParticipate === false}
                      onChange={() => {
                        setFormData({ ...formData, agreeToParticipate: false });
                        clearFieldError('caregiver-consent', 'agreeToParticipate');
                      }}
                      aria-describedby={errorsByField['caregiver-consent'] ? 'caregiver-consent-error' : undefined}
                      className="text-rose-600 focus:ring-rose-500"
                    />
                    <span className="text-xs">No — Consent Refused</span>
                  </label>
                </div>
              </div>

              {/* Caregiver Details */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <Input
                  id="caregiver-name"
                  label="Caregiver's Full Name *"
                  required
                  value={formData.caregiverName}
                  onChange={(e) => {
                    const val = e.target.value;
                    setFormData({ ...formData, caregiverName: val });
                    if (val.trim().length >= 2) {
                      clearFieldError('caregiver-name', 'caregiverName');
                    }
                  }}
                  error={errorsByField['caregiver-name']?.message}
                  placeholder="e.g. Manoj S."
                />

                <div className="space-y-1.5">
                  <label htmlFor="caregiver-relationship" className="text-xs font-bold text-slate-800 block">
                    Relationship to Child *
                  </label>
                  <select
                    id="caregiver-relationship"
                    value={formData.caregiverRelationship}
                    onChange={(e) => {
                      const val = e.target.value as CaregiverRelationship | '';
                      setFormData({ ...formData, caregiverRelationship: val });
                      if (val) {
                        clearFieldError('caregiver-relationship', 'caregiverRelationship');
                      }
                    }}
                    aria-invalid={!!errorsByField['caregiver-relationship']}
                    aria-describedby={errorsByField['caregiver-relationship'] ? 'caregiver-relationship-error' : undefined}
                    className="w-full text-xs p-2.5 rounded-xl border border-slate-300 bg-white focus:ring-2 focus:ring-teal-500 focus:outline-none"
                  >
                    <option value="">Select relationship...</option>
                    {['Mother', 'Father', 'Grandparent', 'Legal Guardian', 'Other'].map((rel) => (
                      <option key={rel} value={rel}>
                        {rel}
                      </option>
                    ))}
                  </select>
                  {errorsByField['caregiver-relationship'] && (
                    <p id="caregiver-relationship-error" role="alert" className="text-xs font-semibold text-rose-600">
                      {errorsByField['caregiver-relationship'].message}
                    </p>
                  )}
                </div>

                <CaregiverContactFields
                  contactNumber={formData.contactNumber}
                  noPhoneAvailable={formData.noPhoneAvailable}
                  alternateContactNumber={formData.alternateContactNumber}
                  error={errorsByField['demographics-contactNumber']?.message}
                  onChange={(updates) => {
                    setFormData((prev) => {
                      const next = { ...prev, ...updates };
                      const hasValidPhone =
                        next.noPhoneAvailable === true ||
                        (typeof next.contactNumber === 'string' && /^[6-9]\d{9}$/.test(next.contactNumber));
                      if (hasValidPhone) {
                        clearFieldError('demographics-contactNumber', 'demographics.contactNumber', 'contactNumber');
                      }
                      return next;
                    });
                  }}
                />
              </div>

              {/* Signature Pad */}
              {formData.agreeToParticipate ? (
                <div
                  id="caregiver-signature"
                  tabIndex={-1}
                  className={`pt-1 ${
                    errorsByField['caregiver-signature'] ? 'border border-rose-400 bg-rose-50/50 ring-2 ring-rose-300 p-2 rounded-xl' : ''
                  }`}
                >
                  {errorsByField['caregiver-signature'] && (
                    <p id="caregiver-signature-error" role="alert" className="text-xs font-semibold text-rose-600 pb-1">
                      {errorsByField['caregiver-signature'].message}
                    </p>
                  )}
                  <CaregiverSignaturePad
                    submissionUuid={submissionId}
                    fallbackUuid={fallbackSigUuid || submissionId}
                    initialSignatureUrl={existingSignatureUrl}
                    caregiverName={formData.caregiverName}
                    caregiverRelationship={formData.caregiverRelationship || ''}
                    onSignatureChange={(dataUrl) => {
                      setExistingSignatureUrl(dataUrl);
                      setHasSavedSignature(!!dataUrl);
                      if (dataUrl) {
                        clearFieldError('caregiver-signature', 'signatureDataUrl', 'caregiverSignature');
                      }
                    }}
                    onSignatureSaved={() => {
                      setHasSavedSignature(true);
                      clearFieldError('caregiver-signature', 'signatureDataUrl', 'caregiverSignature');
                    }}
                  />
                </div>
              ) : (
                <div className="p-4 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs flex items-center space-x-3">
                  <AlertTriangle className="h-5 w-5 text-rose-600 shrink-0" />
                  <div>
                    <p className="font-bold text-sm">Consent Not Granted</p>
                    <p className="mt-0.5 text-rose-700">
                      Under Alliance India child safeguarding protocols, assessment cannot proceed without informed caregiver consent.
                    </p>
                  </div>
                </div>
              )}
            </div>
          </section>

          {/* SECTION 2: Child Demographics & Residence */}
          <section
            id="sec-child"
            className="bg-white rounded-2xl border border-[hsl(215,18%,85%)] p-5 sm:p-6 shadow-xs space-y-4 scroll-mt-20"
          >
            <div className="flex flex-col sm:flex-row sm:items-center justify-between pb-3 border-b border-slate-100 gap-2">
              <div className="flex items-center space-x-3">
                <div className="h-8 w-8 rounded-xl bg-teal-600 text-white flex items-center justify-center font-bold text-xs shadow-xs shrink-0">
                  2
                </div>
                <div>
                  <h2 className="line-1 anim-typewriter text-sm sm:text-base font-bold text-slate-900">
                    Child Demographics &amp; Residence
                  </h2>
                  <p className="text-[11px] text-slate-500">
                    Child profile, date of birth, orphan status, and residential address
                  </p>
                </div>
              </div>
              <div className="flex items-center text-xs font-semibold text-teal-700 bg-teal-50 px-2.5 py-1 rounded-full border border-teal-200 w-fit">
                <User className="w-3.5 h-3.5 mr-1 text-teal-600" />
                <span>Beneficiary Profile</span>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-4">
              {/* System Generated Unique ID Display */}
              <div className="p-3 bg-teal-50/80 border border-teal-200/90 rounded-xl sm:col-span-2 md:col-span-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-2xs">
                <div>
                  <div className="flex items-center space-x-2">
                    <span className="text-xs font-bold text-teal-950 uppercase tracking-wide">
                      Unique Beneficiary ID
                    </span>
                    <span className="px-2 py-0.5 text-[10px] font-bold bg-teal-600 text-white rounded-md tracking-wider">
                      SYSTEM ID
                    </span>
                  </div>
                  
                </div>
                <div className="flex items-center space-x-2 bg-white px-3.5 py-2 rounded-lg border border-teal-300 font-mono text-sm font-bold text-teal-950 shadow-2xs w-fit">
                  <span>{formData.artNumber || submissionId}</span>
                </div>
              </div>

              <Input
                label="Date of Filling Form (Visit Date) *"
                type="date"
                required
                value={formData.dateOfFilling}
                onChange={(e) => setFormData({ ...formData, dateOfFilling: e.target.value })}
                
              />

              <Input
                id="demographics-childName"
                error={errorsByField['demographics-childName']?.message}
                label="Child's Full Name *"
                required
                value={formData.childName}
                onChange={(e) => {
                  const val = e.target.value;
                  setFormData({ ...formData, childName: val });
                  if (val.trim()) {
                    clearFieldError('demographics-childName', 'demographics.childName', 'childName');
                  }
                }}
                
                placeholder="e.g. Rahul Manoj S."
              />

              <Input
                id="demographics-dob"
                error={errorsByField['demographics-dob']?.message}
                label="Date of Birth (DD-MM-YYYY) *"
                type="date"
                required
                value={formData.dob}
                onChange={(e) => {
                  const val = e.target.value;
                  setFormData({ ...formData, dob: val });
                  if (val.trim()) {
                    clearFieldError('demographics-dob', 'demographics.dob', 'dob');
                  }
                }}
                
              />

              <div className="space-y-1.5">
                <label className="text-xs font-bold text-slate-800 block">Sex (M/F/TG) *</label>
                <div className="grid grid-cols-3 gap-2">
                  {[
                    { value: 'M' as Gender, label: 'Male (M)', alt: 'Male' },
                    { value: 'F' as Gender, label: 'Female (F)', alt: 'Female' },
                    { value: 'TG' as Gender, label: 'Transgender (TG)', alt: 'Transgender' },
                  ].map((item) => {
                    const isSelected = formData.gender === item.value || formData.gender === item.alt;
                    return (
                      <label
                        key={item.value}
                        className={`flex items-center space-x-2 p-2.5 rounded-xl border text-xs cursor-pointer transition-colors ${
                          isSelected
                            ? 'bg-teal-50 border-teal-500 text-teal-900 font-semibold'
                            : 'bg-white border-slate-200 text-slate-700'
                        }`}
                      >
                        <input
                          type="radio"
                          name="gender"
                          value={item.value}
                          checked={isSelected}
                          onChange={() => setFormData({ ...formData, gender: item.value })}
                          className="text-teal-600 focus:ring-teal-500"
                        />
                        <span>{item.label}</span>
                      </label>
                    );
                  })}
                </div>
                {formData.gender === 'Other' && (
                  <p className="text-[11px] text-amber-700 bg-amber-50 px-2 py-1 rounded-md border border-amber-200 mt-1">
                    Historical value preserved: <strong>Other</strong>
                  </p>
                )}
              </div>

              <div className="space-y-1.5 sm:col-span-2">
                <label className="text-xs font-bold text-slate-800 block">Orphan Status *</label>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  {[
                    'Both parents alive',
                    'Single orphan (one parent deceased)',
                    'Double orphan (both parents deceased)',
                  ].map((st) => (
                    <label
                      key={st}
                      className={`flex items-center space-x-2 p-2.5 rounded-xl border text-xs cursor-pointer transition-colors ${
                        formData.orphanStatus === st
                          ? 'bg-teal-50 border-teal-500 text-teal-900 font-semibold'
                          : 'bg-white border-slate-200 text-slate-700'
                      }`}
                    >
                      <input
                        type="radio"
                        name="orphanStatus"
                        value={st}
                        checked={formData.orphanStatus === st}
                        onChange={() => setFormData({ ...formData, orphanStatus: st as OrphanStatus })}
                        className="text-teal-600 focus:ring-teal-500"
                      />
                      <span className="truncate">{st}</span>
                    </label>
                  ))}
                </div>
              </div>

            </div>

            {/* Bilingual Paper Form A12 Address Block */}
            <div className="mt-6 pt-5 border-t border-teal-100 sm:col-span-2">
              <BilingualAddressBlock
                lockedState={lockedState}
                data={{
                  residenceType: formData.residenceType,
                  doorAndColony: formData.doorAndColony,
                  street: formData.street,
                  villageCity: formData.villageCity,
                  talukMandalBlock: formData.talukMandalBlock,
                  landmark: formData.landmark,
                  state: lockedState || formData.state,
                  district: formData.district,
                  pinCode: formData.pinCode,
                }}
                onChange={(updates) => {
                  setFormData((prev) => {
                    const merged = {
                      ...prev,
                      ...updates,
                      ...(lockedState ? { state: lockedState } : {}),
                    };
                    const fullAddress = [
                      merged.doorAndColony,
                      merged.street,
                      merged.landmark,
                      merged.villageCity,
                      merged.talukMandalBlock,
                      merged.district,
                      merged.state ? `${merged.state}${merged.pinCode ? ` - ${merged.pinCode}` : ''}` : '',
                    ]
                      .filter(Boolean)
                      .join(', ');
                    return { ...merged, fullAddress };
                  });
                }}
              />
            </div>

            {/* Standalone Cards: Child Aadhaar & Status of Guardian / Parent */}
            <div className="mt-6 grid grid-cols-1 sm:grid-cols-2 gap-4 sm:col-span-2">
              {/* Standalone Card: Child Identification (Aadhaar) */}
              <div className="p-4 sm:p-5 bg-white border border-slate-200/90 rounded-2xl shadow-2xs space-y-3">
                <div className="flex items-center gap-2">
                  <div className="p-2 bg-teal-50 rounded-xl text-teal-700">
                    <Fingerprint className="w-4 h-4" />
                  </div>
                  <div>
                    <h4 className="text-xs sm:text-sm font-bold text-slate-900">
                      Child Identification (Aadhaar)
                    </h4>
                    <p className="text-[11px] text-slate-500">12-digit Indian UID number</p>
                  </div>
                </div>
                <Input
                  label="Child Aadhaar Number"
                  type="text"
                  maxLength={12}
                  value={formData.childAadhaarNumber}
                  onChange={(e) =>
                    setFormData({ ...formData, childAadhaarNumber: e.target.value.replace(/\D/g, '') })
                  }
                  placeholder="e.g. 123456789012"
                />
              </div>

              {/* Standalone Card: Status of Guardian / Parent */}
              <div className="p-4 sm:p-5 bg-white border border-slate-200/90 rounded-2xl shadow-2xs space-y-3">
                <div className="flex items-center gap-2">
                  <div className="p-2 bg-teal-50 rounded-xl text-teal-700">
                    <Users className="w-4 h-4" />
                  </div>
                  <div>
                    <h4 className="text-xs sm:text-sm font-bold text-slate-900">
                      Status of Guardian or Parent
                    </h4>
                    <p className="text-[11px] text-slate-500">Select parent/guardian vitality status</p>
                  </div>
                </div>
                <div className="space-y-1">
                  <label htmlFor="edit-guardian-status-select" className="text-[11px] font-bold uppercase tracking-wider text-slate-600 block">
                    Status
                  </label>
                  <select
                    id="edit-guardian-status-select"
                    value={formData.guardianStatus}
                    onChange={(e) => setFormData({ ...formData, guardianStatus: e.target.value as any })}
                    className="w-full h-11 px-3 text-sm font-medium text-slate-900 bg-white border border-slate-300 rounded-xl transition-all shadow-2xs focus:outline-none focus:border-teal-600 focus:ring-2 focus:ring-teal-200 cursor-pointer"
                  >
                    <option value="">-- Select Status --</option>
                    <option value="Alive">Alive</option>
                    <option value="Deceased">Deceased</option>
                    <option value="Ill">Ill</option>
                    <option value="Migrated">Migrated</option>
                    <option value="Unknown">Unknown</option>
                  </select>
                </div>
              </div>
            </div>
          </section>

          {/* SECTION 3: Banking & KYC Documents */}
          {isSectionApplicable('banking', selectedCategories) && (
          <section
            id="sec-banking"
            className="bg-white rounded-2xl border border-[hsl(215,18%,85%)] p-5 sm:p-6 shadow-xs space-y-4 scroll-mt-20"
          >
            <div className="flex flex-col sm:flex-row sm:items-center justify-between pb-3 border-b border-slate-100 gap-2">
              <div className="flex items-center space-x-3">
                <div className="h-8 w-8 rounded-xl bg-teal-600 text-white flex items-center justify-center font-bold text-xs shadow-xs shrink-0">
                  3
                </div>
                <div>
                  <h2 className="line-1 anim-typewriter text-sm sm:text-base font-bold text-slate-900">
                    {isRecordApproved ? 'Banking & KYC Documents' : 'Identity & KYC Documents'}
                  </h2>
                  <p className="text-[11px] text-slate-500">
                    {isRecordApproved
                      ? 'Beneficiary bank account details for direct benefit transfer and verification documents'
                      : 'Child Aadhaar and passport photo verification. Bank details are collected after approval.'}
                  </p>
                </div>
              </div>
              <div className="flex items-center text-xs font-semibold text-teal-700 bg-teal-50 px-2.5 py-1 rounded-full border border-teal-200 w-fit">
                <CreditCard className="w-3.5 h-3.5 mr-1 text-teal-600" />
                <span>{isRecordApproved ? 'DBT Verification' : 'KYC Verification'}</span>
              </div>
            </div>

            {isRecordApproved ? (
              <>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <Input
                    label="BANK ACCOUNT HOLDER NAME"
                    value={formData.bankAccountHolderName}
                    onChange={(e) => setFormData({ ...formData, bankAccountHolderName: e.target.value })}
                    helperText="Primary account holder name as printed in passbook"
                    placeholder="Name as printed in passbook"
                  />
                  <Input
                    label="BANK ACCOUNT NUMBER"
                    value={formData.bankAccountNumber}
                    onChange={(e) => setFormData({ ...formData, bankAccountNumber: e.target.value })}
                    
                    placeholder="e.g. 10023456789"
                  />
                  <Input
                    label="BANK IFSC CODE"
                    value={formData.bankIfscCode}
                    onChange={(e) => setFormData({ ...formData, bankIfscCode: e.target.value.toUpperCase() })}
                    
                    placeholder="e.g. SBIN0001234"
                  />
                  <Input
                    label="BANK LINKED MOBILE NUMBER"
                    value={formData.bankLinkedMobileNumber}
                    onChange={(e) => setFormData({ ...formData, bankLinkedMobileNumber: e.target.value })}
                    
                    placeholder="e.g. 9822012345"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-2 border-t border-slate-100">
                  <PhotoUpload
                    id="banking-passbookPhotoUrl"
                    error={errorsByField['banking-passbookPhotoUrl']?.message}
                    label="PASSBOOK FRONT PAGE PHOTO"
                    value={formData.passbookPhotoUrl}
                    onChange={(url?: string) => setFormData({ ...formData, passbookPhotoUrl: url || '' })}
                    onReplace={(newUrl: string) => handleReplaceDocument('passbookPhoto', newUrl, formData.passbookPhotoUrl)}
                  />
                  <PhotoUpload
                    id="banking-aadhaarCardPhotoUrl"
                    error={errorsByField['banking-aadhaarCardPhotoUrl']?.message}
                    label="AADHAAR CARD PHOTO"
                    value={formData.aadhaarCardPhotoUrl}
                    onChange={(url?: string) => setFormData({ ...formData, aadhaarCardPhotoUrl: url || '' })}
                    onReplace={(newUrl: string) => handleReplaceDocument('aadhaarCardPhoto', newUrl, formData.aadhaarCardPhotoUrl)}
                  />
                  <PhotoUpload
                    id="banking-childPhotoUrl"
                    error={errorsByField['banking-childPhotoUrl']?.message}
                    label="PASSPORT SIZE / BENEFICIARY PHOTO"
                    helperText="Recent photograph of child beneficiary"
                    value={formData.childPhotoUrl}
                    onChange={(url?: string) => setFormData({ ...formData, childPhotoUrl: url || '' })}
                    onReplace={(newUrl: string) => handleReplaceDocument('childPhoto', newUrl, formData.childPhotoUrl)}
                  />
                </div>
              </>
            ) : (
              <>
                <div
                  data-testid="bank-deferred-notice"
                  className="rounded-xl border border-amber-200 bg-amber-50/85 px-4 py-3 text-xs text-amber-950 space-y-0.5"
                >
                  <p className="font-bold">Bank details will be collected after approval.</p>
                  <p className="text-[11px] font-medium text-amber-900">
                    बैंक विवरण स्वीकृति के बाद एकत्र किए जाएंगे।
                  </p>
                  <p className="text-[11px] text-amber-800/90">
                    Bank account fields and Passbook photo unlock only after Leadership approves this survey. Existing stored record data remains safely preserved.
                  </p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2 border-t border-slate-100">
                  <PhotoUpload
                    id="banking-aadhaarCardPhotoUrl"
                    error={errorsByField['banking-aadhaarCardPhotoUrl']?.message}
                    label="AADHAAR CARD PHOTO"
                    value={formData.aadhaarCardPhotoUrl}
                    onChange={(url?: string) => setFormData({ ...formData, aadhaarCardPhotoUrl: url || '' })}
                    onReplace={(newUrl: string) => handleReplaceDocument('aadhaarCardPhoto', newUrl, formData.aadhaarCardPhotoUrl)}
                  />
                  <PhotoUpload
                    id="banking-childPhotoUrl"
                    error={errorsByField['banking-childPhotoUrl']?.message}
                    label="PASSPORT SIZE / BENEFICIARY PHOTO"
                    helperText="Recent photograph of child beneficiary"
                    value={formData.childPhotoUrl}
                    onChange={(url?: string) => setFormData({ ...formData, childPhotoUrl: url || '' })}
                    onReplace={(newUrl: string) => handleReplaceDocument('childPhoto', newUrl, formData.childPhotoUrl)}
                  />
                </div>
              </>
            )}
          </section>
          )}

          {/* SECTION 4: Household & Socio-Economic Profile */}
          {isSectionApplicable('household', selectedCategories) && (
          <section
            id="sec-household"
            className="bg-white rounded-2xl border border-[hsl(215,18%,85%)] p-5 sm:p-6 shadow-xs space-y-4 scroll-mt-20"
          >
            <div className="flex flex-col sm:flex-row sm:items-center justify-between pb-3 border-b border-slate-100 gap-2">
              <div className="flex items-center space-x-3">
                <div className="h-8 w-8 rounded-xl bg-teal-600 text-white flex items-center justify-center font-bold text-xs shadow-xs shrink-0">
                  4
                </div>
                <div>
                  <h2 className="line-1 anim-typewriter text-sm sm:text-base font-bold text-slate-900">
                    Household &amp; Socio-Economic Profile
                  </h2>
                  <p className="text-[11px] text-slate-500">
                    Family composition, dependency ratio, and monthly livelihood context
                  </p>
                </div>
              </div>
              <div className="flex items-center text-xs font-semibold text-teal-700 bg-teal-50 px-2.5 py-1 rounded-full border border-teal-200 w-fit">
                <Home className="w-3.5 h-3.5 mr-1 text-teal-600" />
                <span>Socio-Economic Profile</span>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <Input
                label="Total Family Members *"
                type="number"
                min="1"
                required
                value={formData.totalFamilyMembers || ''}
                onChange={(e) => setFormData({ ...formData, totalFamilyMembers: e.target.value === '' ? ('' as any) : Number(e.target.value) })}
              />
              <Input
                label="NO OF CHILDREN (≤18 YRS) *"
                type="number"
                min="0"
                required
                value={(formData.numberOfChildrenUnder18 as any) !== '' && formData.numberOfChildrenUnder18 !== undefined ? formData.numberOfChildrenUnder18 : ''}
                onChange={(e) => setFormData({ ...formData, numberOfChildrenUnder18: e.target.value === '' ? ('' as any) : Number(e.target.value) })}
              />
              <Input
                label="MONTHLY INCOME (RS.) *"
                type="number"
                min="0"
                required
                unit="₹"
                value={(formData.monthlyIncomeRs as any) !== '' && formData.monthlyIncomeRs !== undefined ? formData.monthlyIncomeRs : ''}
                onChange={(e) => setFormData({ ...formData, monthlyIncomeRs: e.target.value === '' ? ('' as any) : Number(e.target.value) })}
              />
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">INCOME SOURCE *</label>
                <select
                  value={formData.mainSourceOfIncome}
                  onChange={(e) => setFormData({ ...formData, mainSourceOfIncome: e.target.value as MainSourceOfIncome })}
                  className="w-full px-3 py-2 text-xs rounded-xl border border-slate-300 bg-white focus:ring-2 focus:ring-teal-500 focus:outline-none"
                >
                  <option value="">Select income source...</option>
                  <option value="Daily wage labour">Daily wage labour</option>
                  <option value="Agriculture / farming">Agriculture / farming</option>
                  <option value="Salaried employment">Salaried employment</option>
                  <option value="Informal trade / petty shop">Informal trade / petty shop</option>
                  <option value="Domestic work">Domestic work</option>
                  <option value="Other">Other</option>
                </select>
              </div>
            </div>
          </section>
          )}

          {/* SECTION 5: Clinical Health, ART & Viral Load */}
          {isSectionApplicable('health', selectedCategories) && (
          <section
            id="sec-health"
            className="bg-white rounded-2xl border border-[hsl(215,18%,85%)] p-5 sm:p-6 shadow-xs space-y-4 scroll-mt-20"
          >
            <div className="flex flex-col sm:flex-row sm:items-center justify-between pb-3 border-b border-slate-100 gap-2">
              <div className="flex items-center space-x-3">
                <div className="h-8 w-8 rounded-xl bg-teal-600 text-white flex items-center justify-center font-bold text-xs shadow-xs shrink-0">
                  5
                </div>
                <div>
                  <h2 className="line-1 anim-typewriter text-sm sm:text-base font-bold text-slate-900">
                    Clinical Health, ART &amp; Viral Load
                  </h2>
                  <p className="text-[11px] text-slate-500">
                    Anthropometric measurements, nutritional status, NACO ART treatment, and viral load suppression
                  </p>
                </div>
              </div>
              <div className="flex items-center text-xs font-semibold text-teal-700 bg-teal-50 px-2.5 py-1 rounded-full border border-teal-200 w-fit">
                <HeartPulse className="w-3.5 h-3.5 mr-1 text-teal-600" />
                <span>Clinical Health</span>
              </div>
            </div>

            <div className="space-y-4">
              {/* Sub-Card 1: Anthropometry & Growth (WHO Standards) */}
              <div className="bg-slate-50/80 rounded-2xl border border-slate-200 p-4 sm:p-5 shadow-xs space-y-3.5">
                <div className="flex items-center justify-between border-b border-slate-200/80 pb-2.5">
                  <div className="flex items-center space-x-2.5">
                    <div className="w-7 h-7 rounded-lg bg-teal-100 text-teal-700 flex items-center justify-center">
                      <Scale className="w-4 h-4" />
                    </div>
                    <div>
                      <h4 className="text-xs font-black uppercase tracking-wider text-slate-800">
                        Child Growth &amp; Nutrition Assessment
                      </h4>
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-4 items-stretch">
                  <Input
                    label="CURRENT WEIGHT (KG) *"
                    type="number"
                    step="0.1"
                    min="2"
                    max="150"
                    required
                    unit="kg"
                    value={formData.weightKg ? formData.weightKg : ''}
                    onChange={(e) => setFormData({ ...formData, weightKg: e.target.value === '' ? ('' as any) : Number(e.target.value) })}
                    placeholder="e.g. 14.5"
                  />

                  <Input
                    label="CURRENT HEIGHT (CM) *"
                    type="number"
                    step="0.1"
                    min="40"
                    max="220"
                    required
                    unit="cm"
                    value={formData.heightCm ? formData.heightCm : ''}
                    onChange={(e) => setFormData({ ...formData, heightCm: e.target.value === '' ? ('' as any) : Number(e.target.value) })}
                    placeholder="e.g. 98.0"
                  />

                  {/* BMI Metric Tile */}
                  <div className={`flex flex-col justify-between rounded-xl border p-3.5 transition-all shadow-2xs ${
                    bmiValue > 0
                      ? bmiCategory === 'Normal'
                        ? 'bg-emerald-50/90 border-emerald-300'
                        : bmiCategory.includes('Underweight')
                        ? 'bg-rose-50/90 border-rose-300'
                        : 'bg-amber-50/90 border-amber-300'
                      : 'bg-slate-50/90 border-slate-200'
                  }`}>
                    <div className="flex items-center justify-between">
                      <span className="text-[10px] uppercase font-black tracking-wider text-slate-600">BMI</span>
                      {bmiValue > 0 ? (
                        <span className={`px-2 py-0.5 rounded-md text-[10px] font-black uppercase tracking-wider ${
                          bmiCategory === 'Normal'
                            ? 'bg-emerald-200/80 text-emerald-900'
                            : bmiCategory === 'Severe Underweight'
                            ? 'bg-rose-200/80 text-rose-900 animate-pulse'
                            : 'bg-amber-200/80 text-amber-900'
                        }`}>
                          {bmiCategory}
                        </span>
                      ) : (
                        <span className="text-[10px] font-medium text-slate-400">Awaiting inputs</span>
                      )}
                    </div>

                    <div className="my-1 flex items-baseline gap-1.5">
                      {bmiValue > 0 ? (
                        <>
                          <span className="text-2xl font-black font-mono tracking-tight text-slate-900">{bmiValue}</span>
                          <span className="text-xs font-bold text-slate-500">kg/m²</span>
                        </>
                      ) : (
                        <span className="text-xs text-slate-400 font-medium italic">Enter weight &amp; height</span>
                      )}
                    </div>

                    <div className="w-full">
                      <div className="w-full h-1.5 rounded-full bg-slate-200 overflow-hidden flex">
                        <div className="w-1/3 bg-rose-400 h-full opacity-60" title="Underweight" />
                        <div className="w-1/2 bg-emerald-500 h-full opacity-70" title="Normal" />
                        <div className="w-1/6 bg-amber-400 h-full opacity-60" title="Overweight" />
                      </div>
                    </div>
                  </div>
                </div>
              </div>

              {/* Sub-Card 2: ART Care */}
              <div className="bg-slate-50/80 rounded-2xl border border-slate-200 p-4 sm:p-5 shadow-xs space-y-3.5 relative z-20">
                <div className="flex items-center justify-between border-b border-slate-200/80 pb-2.5">
                  <div className="flex items-center space-x-2.5">
                    <div className="w-7 h-7 rounded-lg bg-teal-100 text-teal-700 flex items-center justify-center">
                      <Pill className="w-4 h-4" />
                    </div>
                    <div>
                      <h4 className="text-xs font-black uppercase tracking-wider text-slate-800">
                        HIV Care &amp; Treatment Details
                      </h4>
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  <div>
                    <label className="block text-xs font-bold text-slate-700 mb-1">ART STATUS *</label>
                    <select
                      id="health-artStatus"
                      value={formData.artStatus}
                      onChange={(e) => setFormData({ ...formData, artStatus: e.target.value as ARTStatus })}
                      className="w-full h-11 px-3 text-xs rounded-xl border border-slate-300 bg-white focus:ring-2 focus:ring-teal-500 focus:outline-none cursor-pointer"
                    >
                      <option value="">Select ART status...</option>
                      {['On ART', 'Not on ART', 'Defaulted / Interrupted', 'Transferred In'].map((st) => (
                        <option key={st} value={st}>
                          {st}
                        </option>
                      ))}
                    </select>
                  </div>

                  {formData.artStatus === 'Transferred In' && (
                    <div className="flex flex-col space-y-1 animate-fadeIn">
                      <label className="block text-xs font-bold text-purple-900 mb-1">
                        CURRENTLY TAKING ART? *
                      </label>
                      <select
                        id="health-currentlyOnArt"
                        value={formData.currentlyOnArt}
                        onChange={(e) => setFormData({ ...formData, currentlyOnArt: e.target.value as any })}
                        className="w-full h-11 px-3 text-xs rounded-xl border border-purple-600 bg-white focus:ring-2 focus:ring-purple-400 focus:outline-none cursor-pointer"
                      >
                        <option value="">Select Confirmation...</option>
                        <option value="Yes">Yes — Currently taking ART at receiving centre</option>
                        <option value="No">No — Not currently on treatment / transfer review</option>
                      </select>
                    </div>
                  )}

                  <Input
                    id="health-artIdNumber"
                    label={artIdConfig.label + (formData.artStatus === 'On ART' ? ' *' : '')}
                    required={formData.artStatus === 'On ART'}
                    value={formData.artIdNumber}
                    onChange={(e: any) => setFormData({ ...formData, artIdNumber: e.target.value })}
                    placeholder="e.g. MH-PUN-00123"
                  />

                  <Input
                    id="health-artInitiationDate"
                    label={artInitiationConfig.label}
                    type="date"
                    value={formData.artInitiationDate}
                    onChange={(e: any) =>
                      setFormData({
                        ...formData,
                        artInitiationDate: e.target.value,
                      })
                    }
                  />

                  <div className="sm:col-span-2 relative z-30">
                    <ArtRegimenCombobox
                      id="health-artMedicineType"
                      label={regimenUIConfig.label}
                      value={formData.artMedicineType}
                      onChange={(val: string) => setFormData({ ...formData, artMedicineType: val })}
                      disabled={!regimenUIConfig.isApplicable}
                      disabledExplanation={regimenUIConfig.disabledExplanation}
                      required={formData.artStatus === 'On ART'}
                      helperText={regimenUIConfig.helpText}
                    />
                  </div>

                  <Input
                    id="health-cd4Count"
                    label="CD4 Count (Latest)"
                    value={formData.cd4Count}
                    onChange={(e: any) => setFormData({ ...formData, cd4Count: e.target.value })}
                    placeholder="e.g. 650 cells/mm³"
                  />
                </div>
              </div>

              {/* Sub-Card 3: Diagnostics Lab Monitoring (Hb & Viral Load) */}
              <div className="bg-slate-50/80 rounded-2xl border border-slate-200 p-4 sm:p-5 shadow-xs space-y-3.5">
                <div className="flex items-center justify-between border-b border-slate-200/80 pb-2.5">
                  <div className="flex items-center space-x-2.5">
                    <div className="w-7 h-7 rounded-lg bg-teal-100 text-teal-700 flex items-center justify-center">
                      <Microscope className="w-4 h-4" />
                    </div>
                    <div>
                      <h4 className="text-xs font-black uppercase tracking-wider text-slate-800">
                        Blood Tests &amp; Lab Reports
                      </h4>
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                  {/* Part A: Hb */}
                  <div className="p-4 rounded-xl border border-slate-200 bg-white space-y-3 flex flex-col justify-between">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-bold text-slate-900 flex items-center gap-1.5">
                        <Activity className="w-3.5 h-3.5 text-teal-600" />
                        Hemoglobin (Hb) Anemia Screening
                      </span>
                      <span className={`px-2 py-0.5 rounded-md text-[10px] font-black uppercase tracking-wider ${
                        formData.haemoglobinGdl
                          ? hbCategory === 'Normal'
                            ? 'bg-emerald-100 text-emerald-800'
                            : hbCategory === 'Severe Anemia'
                            ? 'bg-rose-100 text-rose-800 font-black animate-pulse'
                            : 'bg-amber-100 text-amber-800'
                          : 'bg-slate-100 text-slate-500'
                      }`}>
                        {formData.haemoglobinGdl ? hbCategory : 'Not Tested'}
                      </span>
                    </div>

                    <Input
                      label="HEMOGLOBIN (G/DL)"
                      type="number"
                      step="0.1"
                      min="2"
                      max="25"
                      unit="g/dL"
                      value={formData.haemoglobinGdl}
                      onChange={(e) => setFormData({ ...formData, haemoglobinGdl: e.target.value })}
                      placeholder="e.g. 11.2"
                    />

                    <p className="text-[11px] text-slate-500 leading-tight">
                      {formData.haemoglobinGdl ? (
                        Number(formData.haemoglobinGdl) < 7.0 ? (
                          <span className="text-rose-600 font-bold">🚨 Severe anemia (&lt; 7.0 g/dL). Referral recommended.</span>
                        ) : Number(formData.haemoglobinGdl) < 11.0 ? (
                          <span className="text-amber-700 font-medium">⚠️ Mild/Moderate anemia. Iron supplementation recommended.</span>
                        ) : (
                          <span className="text-emerald-700 font-medium">✓ Normal pediatric reference range (≥ 11.0 g/dL).</span>
                        )
                      ) : (
                        'Record recent clinical lab test result. Normal threshold is ≥ 11.0 g/dL.'
                      )}
                    </p>
                  </div>

                  {/* Part B: Viral Load */}
                  <div className="p-4 rounded-xl border border-slate-200 bg-white space-y-3 flex flex-col justify-between">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-bold text-slate-900 flex items-center gap-1.5">
                        <HeartPulse className="w-3.5 h-3.5 text-teal-600" />
                        Viral Load (VL) &amp; Suppression
                      </span>
                      <span className={`px-2 py-0.5 rounded-md text-[10px] font-black uppercase tracking-wider ${
                        vlPolicyResult.isUndetectable || vlPolicyResult.isSuppressed
                          ? 'bg-emerald-100 text-emerald-800'
                          : vlPolicyResult.isUnsuppressed
                          ? 'bg-rose-100 text-rose-800 font-black animate-pulse'
                          : vlPolicyResult.isNotTested
                          ? 'bg-slate-100 text-slate-500'
                          : 'bg-amber-100 text-amber-800'
                      }`}>
                        {vlPolicyResult.displayBadge}
                      </span>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <div>
                        <label className="block text-[10px] font-black uppercase tracking-wider text-slate-500 mb-1">
                          VL STATUS *
                        </label>
                        <select
                          id="health-vlStatus"
                          value={formData.vlStatus}
                          onChange={(e) => setFormData({ ...formData, vlStatus: e.target.value as VLStatus })}
                          className="w-full h-11 px-2.5 text-xs rounded-xl border border-slate-300 bg-white focus:ring-2 focus:ring-teal-500 focus:outline-none cursor-pointer"
                        >
                          <option value="">Select VL testing status...</option>
                          {[
                            'Tested in last 6 months',
                            'Tested > 6 months ago',
                            'Awaiting results',
                            'Not tested',
                          ].map((st) => (
                            <option key={st} value={st}>
                              {st}
                            </option>
                          ))}
                        </select>
                      </div>

                      {formData.vlStatus !== 'Not tested' ? (
                        <Input
                          label={formData.vlStatus === 'Tested > 6 months ago' ? 'VL TEST DATE (HISTORICAL)' : 'VIRAL LOAD TEST DATE'}
                          type="date"
                          value={formData.vlDate}
                          onChange={(e: any) => setFormData({ ...formData, vlDate: e.target.value })}
                        />
                      ) : (
                        <div className="flex items-center text-xs text-slate-500 italic p-2 bg-slate-50 rounded-xl">
                          No test date applicable
                        </div>
                      )}
                    </div>

                    {formData.vlStatus === 'Not tested' ? (
                      <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-600">
                        Child has not undergone HIV viral load testing. Laboratory result and suppression classification are not applicable.
                      </div>
                    ) : formData.vlStatus === 'Awaiting results' ? (
                      <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl text-xs text-amber-800">
                        Viral load specimen collected; laboratory report is awaiting results. No numeric copies/mL entered.
                      </div>
                    ) : (
                      <Input
                        id="health-viralLoad"
                        label={formData.vlStatus === 'Tested > 6 months ago' ? 'VIRAL LOAD (COPIES/ML) - HISTORICAL' : 'VIRAL LOAD (COPIES/ML)'}
                        value={formData.viralLoad}
                        onChange={(e: any) => setFormData({ ...formData, viralLoad: e.target.value })}
                        placeholder="e.g. < 50, 450, 0, or Target Not Detected"
                        helperText={vlPolicyResult.reason}
                      />
                    )}
                  </div>
                </div>
              </div>

              {/* Sub-Card 4: Comorbidities */}
              <div className="bg-slate-50/80 rounded-2xl border border-slate-200 p-4 sm:p-5 shadow-xs space-y-3">
                <div>
                  <h4 className="text-xs font-black uppercase tracking-wider text-slate-800">
                    Active Co-Morbidities &amp; Health Conditions
                  </h4>
                  <p className="text-[11px] text-slate-500">Select all confirmed conditions requiring clinical management</p>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                  {['TB (Tuberculosis)', 'Hepatitis B', 'Hepatitis C', 'Any Other Health Condition (specify)'].map((c) => {
                    const isChecked = formData.otherHealthConditions.includes(c);
                    return (
                      <label
                        key={c}
                        className={`flex items-center space-x-2.5 h-11 px-3.5 rounded-xl border text-xs font-semibold cursor-pointer transition-all ${
                          isChecked
                            ? 'bg-teal-50 border-teal-500 text-teal-950 font-bold ring-2 ring-teal-400/50'
                            : 'bg-white border-slate-200 text-slate-800 hover:bg-slate-50'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={isChecked}
                          onChange={(e) => {
                            if (e.target.checked) {
                              setFormData({ ...formData, otherHealthConditions: [...formData.otherHealthConditions, c] });
                            } else {
                              setFormData({ ...formData, otherHealthConditions: formData.otherHealthConditions.filter((x) => x !== c) });
                            }
                          }}
                          className="rounded text-teal-600 focus:ring-teal-500 shrink-0"
                        />
                        <span className="truncate">{c}</span>
                      </label>
                    );
                  })}
                </div>
              </div>

              {/* Disability Assessment */}
              <div className="bg-slate-50/80 rounded-2xl border border-slate-200 p-4 sm:p-5 shadow-xs space-y-3">
                <div>
                  <h4 className="text-xs font-black uppercase tracking-wider text-slate-800">
                    Disability Assessment
                  </h4>
                  <p className="text-[11px] text-slate-500">Record disability status and certification</p>
                </div>

                <div className="space-y-1.5">
                  <label className="text-xs font-bold text-slate-800 block">
                    Is the child with disability?
                  </label>
                  <div className="grid grid-cols-3 gap-2">
                    {['No', 'Yes', 'Unknown'].map((opt) => (
                      <label
                        key={opt}
                        className={`flex items-center space-x-2 p-2.5 rounded-xl border text-xs cursor-pointer transition-colors ${
                          formData.hasDisability === opt
                            ? 'bg-teal-50 border-teal-500 text-teal-900 font-semibold'
                            : 'bg-white border-slate-200 text-slate-700'
                        }`}
                      >
                        <input
                          type="radio"
                          name="hasDisability"
                          value={opt}
                          checked={formData.hasDisability === opt}
                          onChange={() => setFormData({ ...formData, hasDisability: opt })}
                          className="text-teal-600 focus:ring-teal-500"
                        />
                        <span>{opt}</span>
                      </label>
                    ))}
                  </div>
                </div>

                {formData.hasDisability === 'Yes' && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2">
                    <Input
                      label="Types of Disability"
                      value={formData.disabilityType}
                      onChange={(e) => setFormData({ ...formData, disabilityType: e.target.value })}
                      placeholder="e.g. Locomotor, Visual, Hearing, Intellectual"
                    />

                    <div>
                      <label className="block text-xs font-bold text-slate-700 mb-1">
                        Does the child have a disability certificate?
                      </label>
                      <select
                        value={formData.disabilityCertificateStatus}
                        onChange={(e) => setFormData({ ...formData, disabilityCertificateStatus: e.target.value })}
                        className="w-full h-11 px-3 text-xs rounded-xl border border-slate-300 bg-white focus:ring-2 focus:ring-teal-500 focus:outline-none"
                      >
                        <option value="">Select Certificate Status</option>
                        <option value="Yes">Yes</option>
                        <option value="No">No</option>
                        <option value="Applied / In Process">Applied / In Process</option>
                      </select>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </section>
          )}

          {/* SECTION 6: Daily Nutrition Habits */}
          {isSectionApplicable('nutrition', selectedCategories) && (
          <section
            id="sec-nutrition"
            className="bg-white rounded-2xl border border-[hsl(215,18%,85%)] p-5 sm:p-6 shadow-xs space-y-4 scroll-mt-20"
          >
            <div className="flex flex-col sm:flex-row sm:items-center justify-between pb-3 border-b border-slate-100 gap-2">
              <div className="flex items-center space-x-3">
                <div className="h-8 w-8 rounded-xl bg-teal-600 text-white flex items-center justify-center font-bold text-xs shadow-xs shrink-0">
                  6
                </div>
                <div>
                  <h2 className="line-1 anim-typewriter text-sm sm:text-base font-bold text-slate-900">
                    Appetite &amp; Nutrition Habits
                  </h2>
                  <p className="text-[11px] text-slate-500">
                    Child appetite assessment and daily meal frequency
                  </p>
                </div>
              </div>
              <div className="flex items-center text-xs font-semibold text-teal-700 bg-teal-50 px-2.5 py-1 rounded-full border border-teal-200 w-fit">
                <Utensils className="w-3.5 h-3.5 mr-1 text-teal-600" />
                <span>Nutrition Tracker</span>
              </div>
            </div>

            <div className="pt-1">
              <AnimatedAppetiteSelector
                appetite={formData.appetite}
                mealsPerDay={formData.mealsPerDay}
                onAppetiteChange={(app) => setFormData((prev) => ({ ...prev, appetite: app }))}
                onMealsChange={(m) => setFormData((prev) => ({ ...prev, mealsPerDay: m }))}
              />

              <div className="pt-3">
                <Input
                  label="Symptoms of Malnutrition"
                  value={formData.malnutritionSymptoms}
                  onChange={(e) => setFormData({ ...formData, malnutritionSymptoms: e.target.value })}
                  placeholder="e.g. Visible muscle wasting, edema, hair changes, severe lethargy"
                />
              </div>
            </div>
          </section>
          )}

          {/* SECTION 7: Education Status */}
          {isSectionApplicable('education', selectedCategories) && (
          <section id="sec-education" className="p-6 sm:p-8 space-y-5 scroll-mt-20">
            <div className="flex items-center gap-3 pb-4 border-b border-slate-100">
              <span className="flex items-center justify-center h-7 w-7 rounded-lg bg-teal-50 text-teal-800 font-bold text-xs border border-teal-200/80">
                07
              </span>
              <h2 className="text-base sm:text-lg font-bold text-slate-900 tracking-tight">
                Education Status
              </h2>
            </div>

            <div className="space-y-4">
              <div
                id="education-educationStatus"
                tabIndex={-1}
                className={`space-y-1.5 p-2 rounded-xl ${
                  errorsByField['education-educationStatus'] ? 'bg-rose-50/50 border border-rose-400' : ''
                }`}
              >
                {errorsByField['education-educationStatus'] && (
                  <p id="education-educationStatus-error" role="alert" className="text-xs font-semibold text-rose-600">
                    {errorsByField['education-educationStatus'].message}
                  </p>
                )}
                <label className="text-xs font-bold text-slate-800 block">EDUCATION STATUS *</label>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  {[
                    'Currently going to school',
                    'Dropped out of school',
                    'Never enrolled in school',
                    'Completed schooling',
                    'Other',
                  ].map((st) => (
                    <label
                      key={st}
                      className={`flex items-center space-x-2 p-2.5 rounded-xl border text-xs cursor-pointer transition-colors ${
                        formData.educationStatus === st
                          ? 'bg-teal-50 border-teal-500 text-teal-900 font-semibold'
                          : 'bg-white border-slate-200 text-slate-700'
                      }`}
                    >
                      <input
                        type="radio"
                        name="educationStatus"
                        value={st}
                        checked={formData.educationStatus === st}
                        onChange={() => {
                          setFormData({ ...formData, educationStatus: st as EducationStatus });
                          clearFieldError('education-educationStatus', 'educationStatus');
                        }}
                        className="text-teal-600 focus:ring-teal-500"
                        aria-describedby={errorsByField['education-educationStatus'] ? 'education-educationStatus-error' : undefined}
                      />
                      <span className="truncate">{st}</span>
                    </label>
                  ))}
                </div>
              </div>

              {formData.educationStatus === 'Other' && (
                <Input
                  id="education-educationStatusSpecify"
                  label="EDUCATION STATUS OTHER (PLEASE SPECIFY)"
                  value={formData.educationStatusSpecify}
                  onChange={(e) => {
                    const val = e.target.value;
                    setFormData({ ...formData, educationStatusSpecify: val });
                    if (val.trim()) {
                      clearFieldError('education-educationStatusSpecify', 'educationStatusSpecify');
                    }
                  }}
                  error={errorsByField['education-educationStatusSpecify']?.message}
                />
              )}

              {formData.educationStatus === 'Currently going to school' && (
                <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-4">
                  <div className="sm:col-span-2">
                    <Input
                      id="education-schoolName"
                      label="SCHOOL NAME"
                      value={formData.schoolName}
                      onChange={(e) => {
                        const val = e.target.value;
                        setFormData({ ...formData, schoolName: val });
                        if (val.trim()) {
                          clearFieldError('education-schoolName', 'schoolName');
                        }
                      }}
                      error={errorsByField['education-schoolName']?.message}
                      placeholder="e.g. Pune Zilla Parishad Primary School"
                    />
                  </div>
                  <Input
                    id="education-schoolSessionStartDate"
                    label="SCHOOL SESSION START DATE"
                    type="date"
                    value={formData.schoolSessionStartDate}
                    onChange={(e) => {
                      const val = e.target.value;
                      setFormData({ ...formData, schoolSessionStartDate: val });
                      if (val) {
                        clearFieldError('education-schoolSessionStartDate', 'schoolSessionStartDate');
                      }
                    }}
                    error={errorsByField['education-schoolSessionStartDate']?.message}
                  />
                  <div className="flex flex-col space-y-1.5">
                    <label htmlFor="education-schoolType" className="block text-xs font-bold text-slate-700">
                      SCHOOL TYPE
                    </label>
                    <select
                      id="education-schoolType"
                      value={formData.schoolType}
                      onChange={(e) => {
                        const val = e.target.value as SchoolType;
                        setFormData({ ...formData, schoolType: val });
                        clearFieldError('education-schoolType', 'schoolType');
                      }}
                      aria-invalid={!!errorsByField['education-schoolType']}
                      aria-describedby={errorsByField['education-schoolType'] ? 'education-schoolType-error' : undefined}
                      className={`w-full px-3 py-2 text-xs rounded-xl border bg-white focus:ring-2 focus:outline-none cursor-pointer ${
                        errorsByField['education-schoolType']
                          ? 'border-rose-400 focus:ring-rose-200'
                          : 'border-slate-300 focus:ring-teal-500'
                      }`}
                    >
                      <option value="">Select school type...</option>
                      {['Government school', 'Private school', 'Aided school'].map((st) => (
                        <option key={st} value={st}>
                          {st}
                        </option>
                      ))}
                    </select>
                    {errorsByField['education-schoolType'] && (
                      <p id="education-schoolType-error" role="alert" className="text-xs font-semibold text-rose-600">
                        {errorsByField['education-schoolType'].message}
                      </p>
                    )}
                  </div>
                  <div id="q-edu-class" className="flex flex-col space-y-1.5">
                    <label
                      htmlFor="education-currentClass"
                      className="text-xs font-bold text-slate-800 block mb-1"
                    >
                      CURRENT CLASS
                    </label>
                    <select
                      id="education-currentClass"
                      name="currentClass"
                      value={formData.currentClass}
                      onChange={(e) => {
                        const val = e.target.value;
                        if (val !== OTHER_SPECIFY_CLASS) {
                          setFormData({ ...formData, currentClass: val, currentClassSpecify: '' });
                          clearFieldError('education-currentClassSpecify', 'currentClassSpecify');
                        } else {
                          setFormData({ ...formData, currentClass: val });
                        }
                        if (val.trim()) {
                          clearFieldError('education-currentClass', 'currentClass');
                        }
                      }}
                      aria-describedby={errorsByField['education-currentClass'] ? 'education-currentClass-error' : undefined}
                      className={`w-full h-11 px-3 text-sm font-medium text-slate-900 bg-white border rounded-xl transition-all shadow-2xs focus:outline-none cursor-pointer ${
                        errorsByField['education-currentClass']
                          ? 'border-rose-400 bg-rose-50/20 focus:border-rose-500 focus:ring-2 focus:ring-rose-200'
                          : 'border-slate-300 hover:border-slate-400 focus:border-purple-600 focus:ring-2 focus:ring-purple-400/40 focus:shadow-[0_0_10px_rgba(168,85,247,0.2)]'
                      }`}
                    >
                      <option value="">Select current class</option>
                      {!isCanonicalCurrentClass(formData.currentClass) && formData.currentClass !== OTHER_SPECIFY_CLASS && formData.currentClass.trim().length > 0 && (
                        <option value={formData.currentClass}>{`Other (${formData.currentClass})`}</option>
                      )}
                      {CURRENT_CLASS_OPTIONS.map((opt) => (
                        <option key={opt} value={opt}>
                          {opt}
                        </option>
                      ))}
                    </select>
                    {errorsByField['education-currentClass'] && (
                      <p id="education-currentClass-error" role="alert" className="text-xs font-semibold text-rose-600">
                        {errorsByField['education-currentClass'].message}
                      </p>
                    )}
                  </div>

                  {formData.currentClass === OTHER_SPECIFY_CLASS && (
                    <div id="q-edu-class-specify" className="sm:col-span-2">
                      <Input
                        id="education-currentClassSpecify"
                        label="Please specify current class/course"
                        value={formData.currentClassSpecify}
                        onChange={(e) => {
                          const val = e.target.value;
                          setFormData({ ...formData, currentClassSpecify: val });
                          if (val.trim()) {
                            clearFieldError('education-currentClassSpecify', 'currentClassSpecify');
                          }
                        }}
                        error={errorsByField['education-currentClassSpecify']?.message}
                        placeholder="e.g. Diploma in Mechanical Engineering"
                        required
                      />
                    </div>
                  )}
                  <div
                    id="education-attendance"
                    tabIndex={-1}
                    className={`sm:col-span-3 space-y-1.5 p-2 rounded-xl transition-all ${
                      errorsByField['education-attendance'] ? 'bg-rose-50/50 border border-rose-400' : ''
                    }`}
                  >
                    {errorsByField['education-attendance'] && (
                      <p id="education-attendance-error" role="alert" className="text-xs font-semibold text-rose-600">
                        {errorsByField['education-attendance'].message}
                      </p>
                    )}
                    <label className="text-xs font-bold text-slate-800 block mb-1">ATTENDANCE STATUS</label>
                    <div className="grid grid-cols-3 gap-2">
                      {(['Regular', 'Irregular', 'Dropped out'] as AttendanceType[]).map((att) => (
                        <label
                          key={att}
                          className={`flex items-center space-x-2 p-2.5 rounded-xl border text-xs cursor-pointer transition-colors ${
                            formData.attendance === att
                              ? 'bg-teal-50 border-teal-500 text-teal-900 font-semibold'
                              : 'bg-white border-slate-200 text-slate-700'
                          }`}
                        >
                          <input
                            type="radio"
                            name="attendance"
                            value={att}
                            checked={formData.attendance === att}
                            onChange={() => {
                              setFormData({ ...formData, attendance: att });
                              clearFieldError('education-attendance', 'attendance');
                            }}
                            className="text-teal-600 focus:ring-teal-500"
                            aria-describedby={errorsByField['education-attendance'] ? 'education-attendance-error' : undefined}
                          />
                          <span>{att}</span>
                        </label>
                      ))}
                    </div>
                  </div>
                </div>
              )}

              <div className="pt-3">
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  Is the child receiving any education-scheme benefit?
                </label>
                <select
                  value={formData.receivingEducationSchemeBenefit}
                  onChange={(e) => setFormData({ ...formData, receivingEducationSchemeBenefit: e.target.value })}
                  className="w-full h-11 px-3 text-xs rounded-xl border border-slate-300 bg-white focus:ring-2 focus:ring-teal-500 focus:outline-none"
                >
                  <option value="">Select Status</option>
                  <option value="Yes">Yes</option>
                  <option value="No">No</option>
                  <option value="Applied / Under Review">Applied / Under Review</option>
                  <option value="Not Applicable">Not Applicable</option>
                </select>
              </div>
            </div>
          </section>
          )}

          {/* SECTION 8: Education Expenses & Aid Breakdown */}
          {isSectionApplicable('expenses', selectedCategories) && (
          <section
            id="sec-expenses"
            className="bg-white rounded-2xl border border-[hsl(215,18%,85%)] p-5 sm:p-6 shadow-xs space-y-4 scroll-mt-20"
          >
            <div className="flex flex-col sm:flex-row sm:items-center justify-between pb-3 border-b border-slate-100 gap-2">
              <div className="flex items-center space-x-3">
                <div className="h-8 w-8 rounded-xl bg-teal-600 text-white flex items-center justify-center font-bold text-xs shadow-xs shrink-0">
                  8
                </div>
                <div>
                  <h2 className="line-1 anim-typewriter text-sm sm:text-base font-bold text-slate-900">
                    Education Expenses &amp; Aid Breakdown
                  </h2>
                  <p className="text-[11px] text-slate-500">
                    Annual and monthly school expenditures, required support schedule, and bill receipts
                  </p>
                </div>
              </div>
              <div className="flex items-center text-xs font-semibold text-teal-700 bg-teal-50 px-2.5 py-1 rounded-full border border-teal-200 w-fit">
                <FileCheck className="w-3.5 h-3.5 mr-1 text-teal-600" />
                <span>Support Schedule</span>
              </div>
            </div>

            {/* Expenses & Approval Grid */}
            <div className="pt-2">
              <ExpensesAndApprovalGrid
                currentExpenses={{
                  schoolFees: formData.schoolFees,
                  tuitionFees: formData.tuitionFees,
                  books: formData.books,
                  stationery: formData.stationery,
                  uniform: formData.uniform,
                  transport: formData.transport,
                  otherExpenses: formData.otherExpenses,
                  feeReceiptPhotoUrl: formData.feeReceiptPhotoUrl,
                  marksheetPhotoUrl: formData.marksheetPhotoUrl,
                  remarks: formData.remarks,
                }}
                requiredSupport={{
                  requiredSchoolFees: formData.requiredSchoolFees,
                  requiredTuitionFees: formData.requiredTuitionFees,
                  requiredBooks: formData.requiredBooks,
                  requiredStationery: formData.requiredStationery,
                  requiredUniform: formData.requiredUniform,
                  requiredTransport: formData.requiredTransport,
                  requiredOtherSupport: formData.requiredOtherSupport,
                }}
                onCurrentExpenseChange={(field: string, val: number) =>
                  setFormData((prev) => ({ ...prev, [field]: val }))
                }
                onRequiredSupportChange={(field: string, val: number) =>
                  setFormData((prev) => ({ ...prev, [field]: val }))
                }
                onReceiptPhotoChange={(url?: string) =>
                  setFormData((prev) => ({ ...prev, feeReceiptPhotoUrl: url || '' }))
                }
                onMarksheetPhotoChange={(url?: string) =>
                  setFormData((prev) => ({ ...prev, marksheetPhotoUrl: url || '' }))
                }
                onReceiptPhotoReplace={(newUrl: string) =>
                  handleReplaceDocument('feeReceiptPhoto', newUrl, formData.feeReceiptPhotoUrl)
                }
                onMarksheetPhotoReplace={(newUrl: string) =>
                  handleReplaceDocument('marksheetPhoto', newUrl, formData.marksheetPhotoUrl)
                }
                onRemarksChange={(rem: string) =>
                  setFormData((prev) => ({ ...prev, remarks: rem }))
                }
                errors={{
                  'expenses-feeReceiptPhotoUrl': errorsByField['expenses-feeReceiptPhotoUrl']?.message || errorsByField['educationExpenses.feeReceiptPhotoUrl']?.message,
                  'expenses-marksheetPhotoUrl': errorsByField['expenses-marksheetPhotoUrl']?.message || errorsByField['educationExpenses.marksheetPhotoUrl']?.message,
                  'expenses-remarks': errorsByField['expenses-remarks']?.message || errorsByField['educationExpenses.remarks']?.message,
                }}
              />
            </div>
          </section>
          )}

          {/* SECTION 9: Review & Submitter Attestation */}
          <section
            id="sec-review"
            className="bg-white rounded-2xl border border-[hsl(215,18%,85%)] p-5 sm:p-6 shadow-xs space-y-4 scroll-mt-20"
          >
            <div className="flex flex-col sm:flex-row sm:items-center justify-between pb-3 border-b border-slate-100 gap-2">
              <div className="flex items-center space-x-3">
                <div className="h-8 w-8 rounded-xl bg-teal-600 text-white flex items-center justify-center font-bold text-xs shadow-xs shrink-0">
                  9
                </div>
                <div>
                  <h2 className="line-1 anim-typewriter text-sm sm:text-base font-bold text-slate-900">
                    Review &amp; Submitter Attestation
                  </h2>
                  <p className="text-[11px] text-slate-500">
                    Alliance India approval decision, data verification, and field worker sign-off
                  </p>
                </div>
              </div>
              <div className="flex items-center text-xs font-semibold text-teal-700 bg-teal-50 px-2.5 py-1 rounded-full border border-teal-200 w-fit">
                <ShieldCheck className="w-3.5 h-3.5 mr-1 text-teal-600" />
                <span>Programme Sign-Off</span>
              </div>
            </div>

            {/* Verification & Review Confirmation Card */}
            <div
              id="review-allInfoCorrect"
              role="radiogroup"
              aria-invalid={!!errorsByField['review-allInfoCorrect']}
              tabIndex={-1}
              className={`p-4 rounded-xl border flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                errorsByField['review-allInfoCorrect']
                  ? 'border-rose-400 bg-rose-50/70 ring-2 ring-rose-300'
                  : 'border-teal-200 bg-teal-50/60'
              }`}
            >
              {errorsByField['review-allInfoCorrect'] && (
                <p id="review-allInfoCorrect-error" role="alert" className="text-xs font-semibold text-rose-600 w-full pb-1">
                  {errorsByField['review-allInfoCorrect'].message}
                </p>
              )}
              <div>
                <h4 className="text-xs font-bold text-teal-950 uppercase tracking-wide">
                  Field Worker Verification &amp; Accuracy Attestation *
                </h4>
                <p className="text-[11px] text-teal-800/90 mt-0.5">
                  Confirm all clinical metrics, educational needs, and guardian identity documents have been verified.
                </p>
              </div>

              <div className="flex items-center space-x-3 shrink-0">
                <label
                  className={`flex items-center space-x-2 px-3.5 py-2 rounded-xl border text-xs font-semibold cursor-pointer transition-all shadow-2xs ${
                    formData.allInfoCorrect
                      ? 'bg-emerald-600 border-emerald-600 text-white font-bold ring-2 ring-emerald-400/40 shadow-xs'
                      : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50'
                  }`}
                >
                    <input
                    type="radio"
                    name="allInfoCorrect"
                    checked={formData.allInfoCorrect}
                    onChange={() => {
                      setFormData({ ...formData, allInfoCorrect: true });
                      clearFieldError('review-allInfoCorrect', 'review.allInfoCorrect', 'allInfoCorrect');
                    }}
                    aria-describedby={errorsByField['review-allInfoCorrect'] ? 'review-allInfoCorrect-error' : undefined}
                    className="accent-emerald-600 text-emerald-600 focus:ring-emerald-500"
                  />
                  <span>Yes — Verified</span>
                </label>
                <label
                  className={`flex items-center space-x-2 px-3.5 py-2 rounded-xl border text-xs font-semibold cursor-pointer transition-all shadow-2xs ${
                    !formData.allInfoCorrect
                      ? 'bg-rose-600 border-rose-600 text-white font-bold ring-2 ring-rose-400/40 shadow-xs'
                      : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  <input
                    type="radio"
                    name="allInfoCorrect"
                    checked={!formData.allInfoCorrect}
                    onChange={() => {
                      setFormData({ ...formData, allInfoCorrect: false });
                      clearFieldError('review-allInfoCorrect', 'review.allInfoCorrect', 'allInfoCorrect');
                    }}
                    aria-describedby={errorsByField['review-allInfoCorrect'] ? 'review-allInfoCorrect-error' : undefined}
                    className="accent-rose-600 text-rose-600 focus:ring-rose-500"
                  />
                  <span>No — Needs Review</span>
                </label>
              </div>
            </div>

            {/* Submitter & Organization Details in Clean 3-Column Grid */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-1">
              <div id="q-rev-interviewer">
                <Input
                  id="review-formSubmittedBy"
                  name="formSubmittedBy"
                  error={errorsByField['review-formSubmittedBy']?.message || errorsByField['formSubmittedBy']?.message}
                  label="FORM SUBMITTED BY (INTERVIEWER NAME) *"
                  required
                  value={formData.formSubmittedBy}
                  onChange={(e) => {
                    const val = e.target.value;
                    setFormData({ ...formData, formSubmittedBy: val });
                    if (val.trim().length >= 2) {
                      clearFieldError('review-formSubmittedBy', 'review.formSubmittedBy', 'formSubmittedBy');
                    }
                  }}
                  placeholder="e.g. Sunita Sharma"
                />
              </div>

              <Input
                label="ORGANIZATION NAME"
                value={formData.organizationName}
                onChange={(e) => setFormData({ ...formData, organizationName: e.target.value })}
                placeholder="India HIV/AIDS Alliance"
              />

              <Input
                label="ORGANIZATION EMAIL ID"
                type="email"
                value={formData.organizationEmail}
                onChange={(e) => setFormData({ ...formData, organizationEmail: e.target.value })}
                placeholder="fieldworker@allianceindia.org"
              />
            </div>
          </section>
          </div>

          {/* Form Action Footer */}
          {formError && (
            <div
              role="alert"
              aria-live="assertive"
              data-testid="edit-form-error-footer"
              className="p-4 rounded-xl bg-rose-50 border border-rose-300 text-xs font-semibold text-rose-900 space-y-2"
            >
              <div className="flex items-start gap-2">
                <AlertTriangle className="h-4 w-4 shrink-0 text-rose-600 mt-0.5" />
                <span>{formError}</span>
              </div>
              {validationErrors.length > 0 && (
                <div className="flex flex-wrap gap-2 pl-6">
                  {validationErrors.map((err) => (
                    <button
                      key={err.elementId}
                      type="button"
                      onClick={() => navigateToValidationError(err)}
                      className="underline text-rose-800 hover:text-rose-950 font-bold text-left cursor-pointer"
                    >
                      Fix {err.label || err.fieldKey}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          <div className="flex items-center justify-between pt-4 pb-12">
            <Link href="/assessment/sync">
              <Button type="button" variant="secondary" className="px-5">
                Cancel
              </Button>
            </Link>

            <Button
              type="submit"
              variant="primary"
              disabled={isSaving}
              className="bg-teal-700 hover:bg-teal-800 text-white font-bold px-8 py-3 rounded-xl shadow-md cursor-pointer flex items-center gap-2"
            >
              <Save className="h-4 w-4" />
              <span>{isSaving ? 'Saving Revision…' : `Save & Submit Revision (v${currentVersion + 1})`}</span>
            </Button>
          </div>
        </form>
      </div>
    </AppShell>
  );
}
