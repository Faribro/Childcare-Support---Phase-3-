'use client';

export const dynamic = 'force-dynamic';

import React, { useState, useEffect, useMemo, useCallback } from 'react';
import {
  validateField,
  validateSection,
  validateEntireForm,
  sanitizeSubmissionPayload,
  CURRENT_SCHEMA_VERSION,
  CATEGORY_SCHEMA_VERSION,
  deriveGuardianStatus,
} from '@/lib/validations/formRules';
import {
  type SupportCategory,
  isSectionApplicable,
  getApplicableSections,
} from '@/lib/assessment/categoryApplicability';
import { CategorySelectionStep } from '@/components/assessment/CategorySelectionStep';
import { useRouter } from 'next/navigation';
import { useEvaluationAccess } from '@/lib/auth/evaluationAccess';
import Link from 'next/link';
import { AppShell } from '@/components/layout/AppShell';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { CaregiverSignaturePad } from '@/components/ui/CaregiverSignaturePad';
import { ExpensesAndApprovalGrid } from '@/components/education/ExpensesAndApprovalGrid';
import { PhotoUpload } from '@/components/ui/PhotoUpload';
import { SectionVerticalTitle, type SectionColorScheme } from '@/components/ui/SectionVerticalTitle';
import { SectionHeader } from '@/components/ui/SectionHeader';
import { ConsentAudioNotice } from '@/components/ui/ConsentAudioNotice';
import { LocationFetchButton } from '@/components/ui/LocationFetchButton';
import { BilingualAddressBlock } from '@/components/forms/BilingualAddressBlock';
import { CaregiverContactFields } from '@/components/forms/CaregiverContactFields';
import { canonicalizeStateName } from '@/lib/constants/stateNormalization';
import { Fingerprint, Users } from 'lucide-react';
import { AnimatedAppetiteSelector } from '@/components/ui/AnimatedAppetiteSelector';
import { ImmersiveReaderControls, FORM_READING_SEQUENCE } from '@/components/ui/ImmersiveReaderControls';
import { t, cleanLabel } from '@/lib/i18n/translations';
import { saveDraft, deleteDraftByUuid } from '@/lib/db/draftRepository';
import { hasMeaningfulAssessmentData } from '@/lib/assessment/draftSafety';
import {
  canPopBackToWorkspace,
  clearNavigatedFromWorkspace,
  navigateBackToWorkspace,
} from '@/lib/navigation/workspaceHistory';
import { BackDraftConfirmationModal } from '@/components/assessment/BackDraftConfirmationModal';
import { completeSubmissionSchema } from '@/lib/validations/submissionSchema';
import { handleSchemaValidationFailure } from '@/lib/validations/submissionValidationGuard';
import { validateServerSubmissionIntake } from '@/lib/server/intakeValidation';
import { CURRENT_CLASS_OPTIONS, OTHER_SPECIFY_CLASS, isCanonicalCurrentClass } from '@/lib/constants/educationClasses';
import { EDUCATION_SCHEME_CATEGORIES, isSchemeSpecifyRequired } from '@/lib/constants/educationSchemes';
import {
  type FormValidationError,
  FIELD_REGISTRY,
  normalizeValidationErrors,
  navigateToValidationError,
  normalizeNativeValidationError,
  getResolvableSectionErrors,
} from '@/lib/validations/formValidationRegistry';
import { enqueueCreate } from '@/features/submission/submissionQueueRepository';
import { processQueue } from '@/features/submission/submissionWorker';
import { waitForSubmissionOutcome } from '@/features/submission/submissionEvents';
import { cosmicSound } from '@/lib/audio/cosmicSoundEngine';
import { getCaregiverSignatureBlob } from '@/lib/db/dexieDb';
import { generateAssessmentId } from '@/lib/utils/idGenerator';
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
  type AssessmentRecord,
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
  type VLCategory,
  type BMICategory,
  type HbCategory,
  type ApprovedAllianceStatus,
} from '@/types/domain';
import {
  User,
  ShieldCheck,
  CreditCard,
  FileText,
  Home,
  HeartPulse,
  Utensils,
  GraduationCap,
  FileCheck,
  AlertTriangle,
  CheckCircle2,
  Save,
  Send,
  ArrowLeft,
  Scale,
  Pill,
  Microscope,
  Activity,
} from 'lucide-react';

export default function NewSinglePageAssessment() {
  const router = useRouter();
  const { user, isLoaded: isAuthLoaded } = useEvaluationAccess();

  const [clientUuid, setClientUuid] = useState<string>('');
  const [saveStatus, setSaveStatus] = useState<'saving' | 'saved'>('saved');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitStatus, setSubmitStatus] = useState<'idle' | 'saving' | 'sending' | 'success' | 'retrying' | 'failed'>('idle');
  const [hasSavedSignature, setHasSavedSignature] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [currentLanguage, setCurrentLanguage] = useState('en');
  const [activeReadingId, setActiveReadingId] = useState<string | null>(null);
  const [validationErrors, setValidationErrors] = useState<FormValidationError[]>([]);
  const [isAuthedState, setIsAuthedState] = useState<boolean | null>(null);
  const [lockedState, setLockedState] = useState<string>('');

  // ── Category-Selection Step (Schema V3) ──────────────────────────────────
  // showCategoryStep: true  → render CategorySelectionStep before the form sections
  // selectedCategories: []  → legacy mode (all sections visible, schema v2 compat)
  const [showCategoryStep, setShowCategoryStep] = useState(true);
  const [selectedCategories, setSelectedCategories] = useState<SupportCategory[]>([]);
  const [confirmedCategories, setConfirmedCategories] = useState<SupportCategory[]>([]);
  const [hasEverContinued, setHasEverContinued] = useState(false);
  const [categoryStepError, setCategoryStepError] = useState<string | null>(null);
  const [deselectionWarning, setDeselectionWarning] = useState<{
    categories: SupportCategory[];
    onConfirm: () => void;
    onCancel: () => void;
  } | null>(null);

  // ── Phase D: Back Navigation & Draft Confirmation State ──────────────────
  const [showBackConfirmModal, setShowBackConfirmModal] = useState(false);
  const [pendingExitUrl, setPendingExitUrl] = useState<string>('/app');
  const [isModalSaving, setIsModalSaving] = useState(false);

  const isHivApplicable = useMemo(() => {
    return selectedCategories.length === 0 || selectedCategories.includes('hiv_support');
  }, [selectedCategories]);

  const applicableSections = useMemo(() => {
    return getApplicableSections(selectedCategories);
  }, [selectedCategories]);

  const sectionStepNumbers = useMemo(() => {
    const map: Record<string, string> = {};
    applicableSections.forEach((sec, idx) => {
      map[sec] = String(idx + 1).padStart(2, '0');
    });
    return map;
  }, [applicableSections]);

  const errorsByField = useMemo(() => {
    const map: Record<string, FormValidationError> = {};
    for (const e of validationErrors) {
      if (e.elementId) map[e.elementId] = e;
      if (e.fieldKey) map[e.fieldKey] = e;
    }
    return map;
  }, [validationErrors]);

  
  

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

  const getHighlightClass = (id: string) => {
    if (!activeReadingId) return 'transition-all duration-200';
    if (activeReadingId === id) {
      return 'ring-2 ring-purple-400 bg-purple-50/70 rounded-xl p-1 -m-1 transition-all duration-300 shadow-[0_0_18px_rgba(168,85,247,0.35)]';
    }
    const item = FORM_READING_SEQUENCE.find(i => i.id === activeReadingId || i.aliases?.includes(activeReadingId));
    if (item && (item.id === id || item.aliases?.includes(id))) {
      return 'ring-2 ring-purple-400 bg-purple-50/70 rounded-xl p-1 -m-1 transition-all duration-300 shadow-[0_0_18px_rgba(168,85,247,0.35)]';
    }
    return 'transition-all duration-200';
  };


  const ORPHAN_OPTIONS: { value: OrphanStatus; label: string; tooltip: string }[] = [
    { value: 'Both parents alive', label: 'Both parents alive', tooltip: 'Both biological parents are alive' },
    { value: 'Single orphan (one parent deceased)', label: 'Single orphan', tooltip: 'One parent deceased' },
    { value: 'Double orphan (both parents deceased)', label: 'Double orphan', tooltip: 'Both parents deceased' },
  ];

  // ── Premium per-section colour palettes (+ neon glow data) ───────────────
  const SC: Record<string, SectionColorScheme> = {
    consent:   { bg:'bg-rose-50/60',   border:'border-rose-200',   badge:'bg-rose-800',   text:'text-rose-900',   neonMid:'rgba(251,113,133,0.40)', neonFar:'rgba(251,113,133,0.10)', neonBorder:'rgba(251,113,133,0.50)' },
    demo:      { bg:'bg-indigo-50/60', border:'border-indigo-200', badge:'bg-indigo-800', text:'text-indigo-900', neonMid:'rgba(129,140,248,0.40)', neonFar:'rgba(129,140,248,0.10)', neonBorder:'rgba(129,140,248,0.50)' },
    banking:   { bg:'bg-amber-50/60',  border:'border-amber-200',  badge:'bg-amber-800',  text:'text-amber-900',  neonMid:'rgba(251,191,36,0.40)',  neonFar:'rgba(251,191,36,0.10)',  neonBorder:'rgba(251,191,36,0.55)'  },
    household: { bg:'bg-teal-50/60',   border:'border-teal-200',   badge:'bg-teal-800',   text:'text-teal-900',   neonMid:'rgba(45,212,191,0.40)',  neonFar:'rgba(45,212,191,0.10)',  neonBorder:'rgba(45,212,191,0.50)'  },
    clinical:  { bg:'bg-sky-50/60',    border:'border-sky-200',    badge:'bg-sky-800',    text:'text-sky-900',    neonMid:'rgba(56,189,248,0.40)',  neonFar:'rgba(56,189,248,0.10)',  neonBorder:'rgba(56,189,248,0.50)'  },
    nutrition: { bg:'bg-lime-50/60',   border:'border-lime-200',   badge:'bg-lime-800',   text:'text-lime-900',   neonMid:'rgba(163,230,53,0.45)',  neonFar:'rgba(163,230,53,0.11)',  neonBorder:'rgba(132,204,22,0.55)'  },
    education: { bg:'bg-violet-50/60', border:'border-violet-200', badge:'bg-violet-800', text:'text-violet-900', neonMid:'rgba(167,139,250,0.40)', neonFar:'rgba(167,139,250,0.10)', neonBorder:'rgba(167,139,250,0.50)' },
    expenses:  { bg:'bg-orange-50/60', border:'border-orange-200', badge:'bg-orange-800', text:'text-orange-900', neonMid:'rgba(251,146,60,0.40)',  neonFar:'rgba(251,146,60,0.10)',  neonBorder:'rgba(251,146,60,0.50)'  },
    review:    { bg:'bg-emerald-50/60',border:'border-emerald-200',badge:'bg-emerald-800',text:'text-emerald-900',neonMid:'rgba(52,211,153,0.40)',  neonFar:'rgba(52,211,153,0.10)',  neonBorder:'rgba(52,211,153,0.50)'  },
  };

  // Form State strictly covering all 73 official linelist & Sheet fields
  const [formData, setFormData] = useState({
    // Section 1: Child & Caregiver Details
    artNumber: '',
    koboId: '',
    dateOfFilling: new Date().toISOString().split('T')[0],
    childName: '',
    dob: '',
    gender: '' as Gender,
    orphanStatus: '' as OrphanStatus,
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
    agreeToParticipate: null as boolean | null,

    // Section 3: Banking & Identification (KYC) Details
    bankAccountHolderName: '',
    bankAccountNumber: '',
    bankIfscCode: '',
    bankLinkedMobileNumber: '',
    passbookPhotoUrl: '',
    passbookNotAvailable: false,
    passbookNotAvailableReason: '',
    aadhaarCardPhotoUrl: '',
    aadhaarNotAvailable: false,
    aadhaarNotAvailableReason: '',
    childPhotoUrl: '',
    childPhotoNotAvailable: false,
    childPhotoNotAvailableReason: '',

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
    appetite: '' as AppetiteLevel,
    mealsPerDay: 0,
    malnutritionSymptoms: '',

    // Section 7: Education Status
    educationStatus: '' as EducationStatus,
    educationStatusSpecify: '',
    schoolName: '',
    schoolSessionStartDate: '',
    schoolType: '' as any,
    currentClass: '',
    currentClassSpecify: '',
    attendance: '' as AttendanceType,
    receivingEducationSchemeBenefit: '',
    educationSchemeName: '',
    educationSchemeNameSpecify: '',

    // Section 8: Current Expenses & Documents
    schoolFees: 0,
    tuitionFees: 0,
    books: 0,
    stationery: 0,
    uniform: 0,
    transport: 0,
    otherExpenses: 0,
    feeReceiptPhotoUrl: '',
    feeReceiptNotAvailable: false,
    feeReceiptNotAvailableReason: '',
    marksheetPhotoUrl: '',
    marksheetNotAvailable: false,
    marksheetNotAvailableReason: '',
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
    approvedAllianceIndia: 'Pending' as ApprovedAllianceStatus,
    allInfoCorrect: null as boolean | null,
    organizationName: '',
    formSubmittedBy: '',
    organizationEmail: '',
  });

  const hasPushedHistoryGuardRef = React.useRef(false);
  const bypassPopStateRef = React.useRef(false);
  const formDataRef = React.useRef(formData);
  const hasSavedSignatureRef = React.useRef(hasSavedSignature);
  const clientUuidRef = React.useRef(clientUuid);

  useEffect(() => {
    formDataRef.current = formData;
  }, [formData]);

  useEffect(() => {
    hasSavedSignatureRef.current = hasSavedSignature;
  }, [hasSavedSignature]);

  useEffect(() => {
    clientUuidRef.current = clientUuid;
  }, [clientUuid]);

  const armHistoryGuardIfNeeded = useCallback((meaningful: boolean) => {
    if (typeof window === 'undefined' || typeof window.history?.pushState !== 'function') return;
    if (meaningful && !hasPushedHistoryGuardRef.current) {
      hasPushedHistoryGuardRef.current = true;
      const baseState =
        window.history.state && typeof window.history.state === 'object' ? window.history.state : {};
      window.history.pushState({ ...baseState, __cscUnsavedGuard: true }, '', window.location.href);
    }
  }, []);

  const exitCleanlyTo = useCallback(
    (targetUrl = '/app') => {
      if (targetUrl === '/app' && typeof window !== 'undefined') {
        if (hasPushedHistoryGuardRef.current) {
          hasPushedHistoryGuardRef.current = false;
          if (canPopBackToWorkspace() && typeof window.history?.go === 'function' && (window.history.length ?? 0) > 2) {
            bypassPopStateRef.current = true;
            clearNavigatedFromWorkspace();
            window.history.go(-2);
            return;
          }
          clearNavigatedFromWorkspace();
          router.replace('/app');
          return;
        }
        navigateBackToWorkspace(router, '/app');
        return;
      }
      router.push(targetUrl);
    },
    [router]
  );

  const handleRequestLeave = useCallback((targetUrl = '/app') => {
    const hasMeaningful = hasMeaningfulAssessmentData(formData, hasSavedSignature);
    if (!hasMeaningful) {
      if (clientUuid) {
        deleteDraftByUuid(clientUuid).catch(() => {});
      }
      exitCleanlyTo(targetUrl);
      return;
    }
    setPendingExitUrl(targetUrl);
    setShowBackConfirmModal(true);
  }, [formData, hasSavedSignature, clientUuid, exitCleanlyTo]);

  const handleModalSaveDraft = async () => {
    setIsModalSaving(true);
    try {
      if (clientUuid) {
        const record = buildCurrentDraftRecord();
        await saveDraft(record as any);
        setSaveStatus('saved');
      }
      setShowBackConfirmModal(false);
      exitCleanlyTo(pendingExitUrl);
    } catch (err) {
      console.error('Failed to save draft on exit:', err);
      setShowBackConfirmModal(false);
      exitCleanlyTo(pendingExitUrl);
    } finally {
      setIsModalSaving(false);
    }
  };

  const handleModalDiscard = async () => {
    if (clientUuid) {
      await deleteDraftByUuid(clientUuid);
    }
    setShowBackConfirmModal(false);
    exitCleanlyTo(pendingExitUrl);
  };

  const handleModalContinueEditing = () => {
    setShowBackConfirmModal(false);
    const meaningful = hasMeaningfulAssessmentData(formDataRef.current, hasSavedSignatureRef.current);
    armHistoryGuardIfNeeded(meaningful);
  };

  // Arm history sentinel only once when user actually enters meaningful data (never on blank forms)
  useEffect(() => {
    const meaningful = hasMeaningfulAssessmentData(formData, hasSavedSignature);
    if (meaningful && !showBackConfirmModal) {
      armHistoryGuardIfNeeded(true);
    }
  }, [formData, hasSavedSignature, showBackConfirmModal, armHistoryGuardIfNeeded]);

  // Intercept browser back button cleanly without pushing redundant history entries
  useEffect(() => {
    if (typeof window === 'undefined') return;

    const handlePopState = () => {
      if (bypassPopStateRef.current) {
        bypassPopStateRef.current = false;
        return;
      }
      const meaningful = hasMeaningfulAssessmentData(formDataRef.current, hasSavedSignatureRef.current);
      if (meaningful) {
        hasPushedHistoryGuardRef.current = false;
        setPendingExitUrl('/app');
        setShowBackConfirmModal(true);
      } else {
        hasPushedHistoryGuardRef.current = false;
        clearNavigatedFromWorkspace();
        if (clientUuidRef.current) {
          deleteDraftByUuid(clientUuidRef.current).catch(() => {});
        }
      }
    };

    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  const handleCategoryStepBack = useCallback(() => {
    if (hasEverContinued) {
      setSelectedCategories(confirmedCategories);
      setCategoryStepError(null);
      setShowCategoryStep(false);
    } else {
      handleRequestLeave('/app');
    }
  }, [hasEverContinued, confirmedCategories, handleRequestLeave]);

  const handleCategoryStepContinue = useCallback(() => {
    if (selectedCategories.length === 0) {
      setCategoryStepError('Select at least one support category to continue.');
      return;
    }
    setCategoryStepError(null);

    // If this is a category change after having already entered the form
    if (hasEverContinued && confirmedCategories.length > 0) {
      const removedCats = confirmedCategories.filter((c) => !selectedCategories.includes(c));
      const removedWithAnswers = removedCats.filter((cat) => {
        if (cat === 'education') {
          return Boolean(
            formData.educationStatus ||
            formData.schoolName ||
            Number(formData.schoolFees) > 0 ||
            Number(formData.tuitionFees) > 0 ||
            formData.feeReceiptPhotoUrl ||
            formData.marksheetPhotoUrl ||
            formData.remarks
          );
        }
        if (cat === 'nutrition') {
          return Boolean(
            formData.appetite ||
            Number(formData.mealsPerDay) > 0 ||
            formData.malnutritionSymptoms
          );
        }
        if (cat === 'hiv_support') {
          return Boolean(
            formData.artStatus ||
            formData.artIdNumber ||
            formData.vlStatus ||
            formData.viralLoad
          );
        }
        return false;
      });

      if (removedWithAnswers.length > 0) {
        setDeselectionWarning({
          categories: removedWithAnswers,
          onConfirm: () => {
            setConfirmedCategories(selectedCategories);
            setDeselectionWarning(null);
            setShowCategoryStep(false);
          },
          onCancel: () => {
            setSelectedCategories((prev) => Array.from(new Set([...prev, ...removedWithAnswers])));
            setDeselectionWarning(null);
          },
        });
        return;
      }
    }

    setConfirmedCategories(selectedCategories);
    setHasEverContinued(true);
    setShowCategoryStep(false);
  }, [selectedCategories, hasEverContinued, confirmedCategories, formData]);

  // ── Real-Time Field Blur & Scroll-Past Section Validation ──────────────
  const [touchedFields, setTouchedFields] = useState<Set<string>>(new Set());

  const handleFieldBlur = useCallback((fieldKey: string) => {
    setTouchedFields((prev) => {
      const next = new Set(prev);
      next.add(fieldKey);
      return next;
    });
    const err = validateField(fieldKey, formData as any, hasSavedSignature);
    setValidationErrors((prev) => {
      const reg = FIELD_REGISTRY[fieldKey];
      const elemId = reg?.elementId || fieldKey;
      const filtered = prev.filter((e) => e.fieldKey !== fieldKey && e.elementId !== elemId);
      return err ? [...filtered, err] : filtered;
    });
  }, [formData, hasSavedSignature]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const sections = document.querySelectorAll<HTMLElement>('section[id^="sec-"]');
    if (!sections || sections.length === 0) return;

    let timer: ReturnType<typeof setTimeout>;
    const observedExited = new Set<string>();

    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          const targetId = entry.target.id;
          const secKey = targetId.replace('sec-', '');
          const bounding = entry.boundingClientRect;
          if (!entry.isIntersecting && bounding.top < 0 && !observedExited.has(secKey)) {
            observedExited.add(secKey);
            clearTimeout(timer);
            timer = setTimeout(() => {
              const secErrors = validateSection(secKey, formData as any, hasSavedSignature);
              if (secErrors.length > 0) {
                setValidationErrors((prev) => {
                  const prevFieldKeys = new Set(prev.map((e) => e.fieldKey));
                  const newErrors = secErrors.filter((e) => !prevFieldKeys.has(e.fieldKey));
                  return [...prev, ...newErrors];
                });
              }
            }, 200);
          }
        });
      },
      {
        rootMargin: '-10% 0px -10% 0px',
        threshold: [0, 0.1],
      }
    );

    sections.forEach((sec) => observer.observe(sec));
    return () => {
      clearTimeout(timer);
      observer.disconnect();
    };
  }, [formData, hasSavedSignature]);

  // Self-healing real-time error clearance: as user populates valid fields,
  // stale validation errors are immediately purged and badge counts decrement.
  useEffect(() => {
    if (validationErrors.length === 0) return;

    setValidationErrors((prev) => {
      let changed = false;
      const next = prev.filter((err) => {
        const stillInvalid = validateField(
          err.fieldKey,
          formData as any,
          hasSavedSignature
        );
        if (!stillInvalid) {
          changed = true;
          return false;
        }
        return true;
      });

      return changed ? next : prev;
    });
  }, [formData, hasSavedSignature, validationErrors.length]);

  // Clear global form error when all validation errors have resolved
  useEffect(() => {
    if (validationErrors.length === 0 && formError) {
      setFormError(null);
    }
  }, [validationErrors.length, formError]);

  // Client init: UUID & Reference ID + Auto-fill persistent Field Worker profile (SR/SSR names collected at onboarding)
  useEffect(() => {
    const uuid = crypto.randomUUID();
    setClientUuid(uuid);
    const refId = generateAssessmentId('Maharashtra', 'Pune');
    setFormData((prev) => ({ ...prev, artNumber: refId, koboId: refId }));

    if (typeof window !== 'undefined') {
      let localAuthed = false;
      try {
        const cachedProfile = localStorage.getItem('field_user_profile');
        if (cachedProfile) {
          const p = JSON.parse(cachedProfile);
          if (
            p &&
            (p.id ||
              p.googleEmail ||
              p.email ||
              (p.name && p.name !== 'Field Worker' && p.assignedState))
          ) {
            localAuthed = true;
            const resolvedAssignedState = p.assignedState
              ? (canonicalizeStateName(p.assignedState) || p.assignedState)
              : '';
            const isFieldRole = !p.role || p.role === 'FIELD_USER' || p.role === 'CASEWORKER';
            if (resolvedAssignedState && isFieldRole) {
              setLockedState(resolvedAssignedState);
            }
            setFormData((prev) => ({
              ...prev,
              srName: prev.srName || p.srName || '',
              ssrName: prev.ssrName || p.ssrName || '',
              formSubmittedBy:
                prev.formSubmittedBy ||
                p.name ||
                (p.firstName ? `${p.firstName} ${p.lastName || ''}`.trim() : prev.formSubmittedBy),
              organizationName: p.organizationName || p.srName || 'India HIV/AIDS Alliance',
              organizationEmail: p.organizationEmail || p.email || p.googleEmail || '',
              state: resolvedAssignedState || prev.state,
              district: p.assignedDistrict || prev.district,
            }));
          }
        }
        const cachedSr = localStorage.getItem('field_user_sr');
        if (cachedSr) {
          const s = JSON.parse(cachedSr);
          setFormData((prev) => ({
            ...prev,
            srName: prev.srName || s.srName || '',
            ssrName: prev.ssrName || s.ssrName || '',
          }));
        }
      } catch (_) {}

      if (localAuthed) {
        setIsAuthedState(true);
        return;
      }

      // Check if session has a verified user
      if (user?.isVerified && user?.name) {
        setIsAuthedState(true);
        const nonWildcardStates = (user.allowedStates || []).filter((s) => s && s !== '*');
        const singleAssignedState =
          user.role === 'FIELD_USER' && nonWildcardStates.length === 1
            ? (canonicalizeStateName(nonWildcardStates[0]) || nonWildcardStates[0])
            : '';
        if (singleAssignedState) {
          setLockedState(singleAssignedState);
        }
        setFormData((prev) => ({
          ...prev,
          formSubmittedBy: prev.formSubmittedBy || user.name || 'Field Worker',
          organizationName: prev.organizationName || 'India HIV/AIDS Alliance',
          state: singleAssignedState || (nonWildcardStates[0] ? (canonicalizeStateName(nonWildcardStates[0]) || nonWildcardStates[0]) : prev.state),
          district: (user.allowedDistricts && user.allowedDistricts[0] !== '*' && user.allowedDistricts[0]) || prev.district,
        }));
        return;
      }

      // If server session check is still loading, wait without redirecting
      if (!isAuthLoaded) {
        return;
      }

      // Only if both local profile and server session are definitively absent/unverified
      setIsAuthedState(false);
      router.replace('/app?onboarding=open&mode=signin');
    }
  }, [user, isAuthLoaded, router]);

  // Synchronize locked assigned state whenever server session resolves
  useEffect(() => {
    if (!user?.isVerified) return;
    if (user.role !== 'FIELD_USER') {
      setLockedState('');
      return;
    }
    const nonWildcardStates = (user.allowedStates || []).filter((s) => s && s !== '*');
    if (nonWildcardStates.length === 1) {
      const assigned = canonicalizeStateName(nonWildcardStates[0]) || nonWildcardStates[0];
      setLockedState(assigned);
      setFormData((prev) => (prev.state === assigned ? prev : { ...prev, state: assigned }));
    }
  }, [user]);

  // Synchronize state and district changes with Unique ID
  useEffect(() => {
    if (formData.state && formData.district) {
      const refId = generateAssessmentId(formData.state, formData.district);
      setFormData((prev) => {
        if (!prev.artNumber || prev.artNumber.startsWith('MH-') || prev.artNumber.startsWith('IN-')) {
          return { ...prev, artNumber: refId, koboId: refId };
        }
        return prev;
      });
    }
  }, [formData.state, formData.district]);

  // Monitor caregiver signature in local IndexedDB
  useEffect(() => {
    if (!clientUuid) return;
    getCaregiverSignatureBlob(clientUuid).then((sig) => {
      setHasSavedSignature(!!sig);
    });
  }, [clientUuid]);

  // Dynamic Clinical Calculations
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
      Number(formData.requiredBooks || 0) +
      Number(formData.requiredStationery || 0) +
      Number(formData.requiredUniform || 0) +
      Number(formData.requiredTransport || 0) +
      Number(formData.requiredOtherSupport || 0)
    );
  }, [
    formData.requiredSchoolFees,
    formData.requiredBooks,
    formData.requiredStationery,
    formData.requiredUniform,
    formData.requiredTransport,
    formData.requiredOtherSupport,
  ]);

  // Helper to build canonical draft record snapshot
  const buildCurrentDraftRecord = useCallback((): Partial<AssessmentRecord> => {
    return {
      uuid: clientUuid,
      clientSubmissionId: clientUuid,
      koboId: formData.koboId || formData.artNumber,
      interviewerName: formData.formSubmittedBy?.trim() || 'Field Worker',
      stepIndex: 1, // Single-page form
      demographics: {
        artNumber: formData.artNumber,
        dateOfFilling: formData.dateOfFilling,
        childName: formData.childName,
        dob: formData.dob,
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
        srName: formData.srName,
        ssrName: formData.ssrName,
        guardianStatus: formData.guardianStatus,
      },
      consent: {
        agreeToParticipate: formData.agreeToParticipate ?? false,
        signatureTimestamp: new Date().toISOString(),
      },
      caregiverConsent: {
        consentProvided: formData.agreeToParticipate ?? false,
        consentVersion: 'v1.0-2026',
        caregiverName: formData.caregiverName || 'Caregiver',
        caregiverRelationship: formData.caregiverRelationship || '',
        consentCapturedAt: new Date().toISOString(),
        signatureRequired: true,
        signatureStatus: hasSavedSignature ? 'CAPTURED_LOCAL' : 'PENDING',
      },
      bankingAndKyc: {
        bankAccountHolderName: formData.bankAccountHolderName,
        bankAccountNumber: formData.bankAccountNumber,
        bankIfscCode: formData.bankIfscCode,
        bankLinkedMobileNumber: formData.bankLinkedMobileNumber,
        childAadhaarNumber: formData.childAadhaarNumber,
        passbookPhotoUrl: formData.passbookPhotoUrl,
        passbookNotAvailable: formData.passbookNotAvailable,
        passbookNotAvailableReason: formData.passbookNotAvailableReason,
        aadhaarCardPhotoUrl: formData.aadhaarCardPhotoUrl,
        aadhaarNotAvailable: formData.aadhaarNotAvailable,
        aadhaarNotAvailableReason: formData.aadhaarNotAvailableReason,
        childPhotoUrl: formData.childPhotoUrl,
        childPhotoNotAvailable: formData.childPhotoNotAvailable,
        childPhotoNotAvailableReason: formData.childPhotoNotAvailableReason,
      },
      householdFinancial: {
        totalFamilyMembers: Number(formData.totalFamilyMembers) || 1,
        numberOfChildrenUnder18: Number(formData.numberOfChildrenUnder18) || 0,
        monthlyIncomeRs: Number(formData.monthlyIncomeRs) || 0,
        mainSourceOfIncome: formData.mainSourceOfIncome,
      },
      health: {
        weightKg: Number(formData.weightKg) || 0,
        heightCm: Number(formData.heightCm) || 0,
        bmi: bmiValue,
        bmiCategory: bmiCategory,
        haemoglobinGdl: formData.haemoglobinGdl ? Number(formData.haemoglobinGdl) : undefined,
        hbCategory: hbCategory,
        otherHealthConditions: formData.otherHealthConditions,
        otherHealthConditionSpecify: formData.otherHealthConditionSpecify,
        artStatus: formData.artStatus,
        artRegistrationDate: formData.artRegistrationDate,
        artInitiationDate: formData.artInitiationDate,
        artIdNumber: formData.artIdNumber,
        artMedicineType: formData.artMedicineType,
          currentlyOnArt: formData.currentlyOnArt || undefined,
        cd4Count: formData.cd4Count,
        vlStatus: formData.vlStatus,
        vlDate: formData.vlDate,
        viralLoad: formData.viralLoad,
        vlCategory: vlCategory,
        hasDisability: formData.hasDisability,
        disabilityType: formData.disabilityType,
        disabilityCertificateStatus: formData.disabilityCertificateStatus,
        nutritionStatus: nutritionResult.nutritionStatus,
      },
      nutrition: {
        appetite: formData.appetite,
        mealsPerDay: Number(formData.mealsPerDay) || 3,
        malnutritionSymptoms: formData.malnutritionSymptoms,
      },
      educationStatus: {
        educationStatus: formData.educationStatus,
        educationStatusSpecify: formData.educationStatusSpecify,
        schoolName: formData.schoolName,
        schoolSessionStartDate: formData.schoolSessionStartDate,
        schoolType: formData.schoolType,
        currentClass: formData.currentClass,
        currentClassSpecify: formData.currentClass === OTHER_SPECIFY_CLASS ? formData.currentClassSpecify : undefined,
        attendance: formData.attendance,
        receivingEducationSchemeBenefit: formData.receivingEducationSchemeBenefit,
        educationSchemeName: formData.educationSchemeName,
        educationSchemeNameSpecify: formData.educationSchemeNameSpecify,
      },
      educationExpenses: {
        schoolFees: Number(formData.schoolFees) || 0,
        tuitionFees: Number(formData.tuitionFees) || 0,
        books: Number(formData.books) || 0,
        stationery: Number(formData.stationery) || 0,
        uniform: Number(formData.uniform) || 0,
        transport: Number(formData.transport) || 0,
        otherExpenses: Number(formData.otherExpenses) || 0,
        totalAnnualCost: totalAnnualEducationCost,
        feeReceiptPhotoUrl: formData.feeReceiptPhotoUrl,
        feeReceiptNotAvailable: formData.feeReceiptNotAvailable,
        feeReceiptNotAvailableReason: formData.feeReceiptNotAvailableReason,
        marksheetPhotoUrl: formData.marksheetPhotoUrl,
        marksheetNotAvailable: formData.marksheetNotAvailable,
        marksheetNotAvailableReason: formData.marksheetNotAvailableReason,
        remarks: formData.remarks,
      },
      educationSupportRequired: {
        requiredSchoolFees: Number(formData.requiredSchoolFees) || 0,
        requiredBooks: Number(formData.requiredBooks) || 0,
        requiredStationery: Number(formData.requiredStationery) || 0,
        requiredUniform: Number(formData.requiredUniform) || 0,
        requiredTransport: Number(formData.requiredTransport) || 0,
        requiredOtherSupport: Number(formData.requiredOtherSupport) || 0,
        totalRequiredSupport: totalRequiredSupport,
      },
      finalReview: {
        allInfoCorrect: formData.allInfoCorrect ?? false,
        organizationName: formData.organizationName,
        formSubmittedBy: formData.formSubmittedBy,
        organizationEmail: formData.organizationEmail,
        approvedAllianceIndia: formData.approvedAllianceIndia,
        reviewConfirmed: formData.allInfoCorrect ?? false,
      },
      approvedAllianceIndia: formData.approvedAllianceIndia,
      reviewConfirmed: formData.allInfoCorrect ?? false,
      schemaVersion: selectedCategories.length > 0 ? CATEGORY_SCHEMA_VERSION : CURRENT_SCHEMA_VERSION,
      supportCategories: selectedCategories,
      syncNeeded: 'NO',
      syncStatus: 'draft',
      updatedAt: new Date().toISOString(),
    };
  }, [
    clientUuid,
    formData,
    ageResult,
    bmiValue,
    bmiCategory,
    hbCategory,
    vlCategory,
    nutritionResult,
    totalAnnualEducationCost,
    totalRequiredSupport,
    hasSavedSignature,
    selectedCategories,
  ]);

  // Autosave to Dexie drafts table ONLY when meaningful data has been entered
  useEffect(() => {
    if (!clientUuid) return;
    if (!hasMeaningfulAssessmentData(formData, hasSavedSignature)) return;

    const timer = setTimeout(async () => {
      setSaveStatus('saving');
      try {
        const record = buildCurrentDraftRecord();
        await saveDraft(record as any);
        setSaveStatus('saved');
      } catch (err) {
        console.error('Autosave error:', err);
        setSaveStatus('saved');
      }
    }, 500);

    return () => clearTimeout(timer);
  }, [clientUuid, formData, hasSavedSignature, buildCurrentDraftRecord]);

  const handleManualSaveDraft = async () => {
    if (!clientUuid) return;
    setSaveStatus('saving');
    try {
      const record = buildCurrentDraftRecord();
      await saveDraft(record as any);
      setSaveStatus('saved');
      setFormError(null);
    } catch (e: any) {
      console.error('Manual draft save error:', e);
      setSaveStatus('saved');
      setFormError('Failed to save draft locally.');
    }
  };

  // Validation & Submission Engine
  const handleSubmit = async () => {
    cosmicSound.primeFromGesture();
    setFormError(null);
    setIsSubmitting(true);

    // Auto-fill SR & SSR name from stored field user profile or session cache if not already set.
    // REMOVED BLOCKING PROMPT: Per production specification, SR and SSR names are collected ONCE
    // during initial field worker registration/onboarding, NEVER interrupting the final submit action.
    let effectiveSrName = formData.srName;
    let effectiveSsrName = formData.ssrName;
    if (typeof window !== 'undefined') {
      try {
        if (!effectiveSrName || !effectiveSsrName) {
          const cachedProfile = localStorage.getItem('field_user_profile');
          if (cachedProfile) {
            const parsed = JSON.parse(cachedProfile);
            if (!effectiveSrName && parsed?.srName) {
              effectiveSrName = parsed.srName;
              setFormData((prev) => ({ ...prev, srName: parsed.srName }));
            }
            if (!effectiveSsrName && parsed?.ssrName) {
              effectiveSsrName = parsed.ssrName;
              setFormData((prev) => ({ ...prev, ssrName: parsed.ssrName }));
            }
          }
        }
        if (!effectiveSrName || !effectiveSsrName) {
          const cachedSr = localStorage.getItem('field_user_sr');
          if (cachedSr) {
            const parsed = JSON.parse(cachedSr);
            if (!effectiveSrName && parsed?.srName) {
              effectiveSrName = parsed.srName;
              setFormData((prev) => ({ ...prev, srName: parsed.srName }));
            }
            if (!effectiveSsrName && parsed?.ssrName) {
              effectiveSsrName = parsed.ssrName;
              setFormData((prev) => ({ ...prev, ssrName: parsed.ssrName }));
            }
          }
        }
      } catch (_) {}
    }

    try {
      // Convert locally stored signature blob to base64 Data URL
      let signatureDataUrl: string | undefined = undefined;
      try {
        const storedSig = await getCaregiverSignatureBlob(clientUuid);
        if (storedSig && storedSig.blob) {
          signatureDataUrl = await new Promise<string>((resolve) => {
            const reader = new FileReader();
            reader.onloadend = () => resolve(reader.result as string);
            reader.readAsDataURL(storedSig.blob);
          });
        }
      } catch (sigErr) {
        console.warn('Could not extract signature blob to DataURL:', sigErr);
      }

      const trimmedInterviewer = (formData.formSubmittedBy || '').trim();
      const authoritativeOrgName = (formData.organizationName || '').trim();
      const authoritativeOrgEmail = (formData.organizationEmail || '').trim().toLowerCase();

      if (!authoritativeOrgName || !authoritativeOrgEmail || !authoritativeOrgEmail.includes('@')) {
        setFormError('Authenticated field worker organisation name and verified email are required from profile. Please complete or restore your field worker profile.');
        setIsSubmitting(false);
        return;
      }

      const authoritativeGuardianStatus = deriveGuardianStatus(formData.orphanStatus, formData.guardianStatus);

      const finalRecord: AssessmentRecord = {
        uuid: clientUuid,
        clientSubmissionId: clientUuid,
        uniqueId: formData.artNumber,
        version: 1,
        koboId: formData.koboId || formData.artNumber,
        interviewerName: trimmedInterviewer,
        stepIndex: 1,
        signatureDataUrl: signatureDataUrl,
        demographics: {
          artNumber: formData.artNumber,
          dateOfFilling: formData.dateOfFilling,
          childName: formData.childName,
          dob: formData.dob,
          calculatedAgeYears: ageResult.years,
          calculatedAgeMonths: ageResult.months,
          gender: formData.gender || ('' as any),
          orphanStatus: formData.orphanStatus || ('' as any),
          caregiverName: formData.caregiverName,
          caregiverRelationship: formData.caregiverRelationship || ('' as any),
          contactNumber: formData.contactNumber ? formData.contactNumber.replace(/\s+/g, '') : '',
          caregiverPhone: formData.contactNumber ? formData.contactNumber.replace(/\s+/g, '') : '',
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
          srName: effectiveSrName || formData.srName || '',
          ssrName: effectiveSsrName || formData.ssrName || '',
          guardianStatus: authoritativeGuardianStatus,
        },
        consent: {
          agreeToParticipate: formData.agreeToParticipate === true,
          signatureDataUrl: signatureDataUrl,
          signatureTimestamp: new Date().toISOString(),
        },
        caregiverConsent: {
          consentProvided: formData.agreeToParticipate === true,
          consentVersion: 'v1.0-2026',
          caregiverName: formData.caregiverName || '',
          caregiverRelationship: formData.caregiverRelationship || '',
          consentCapturedAt: new Date().toISOString(),
          signatureRequired: true,
          signatureStatus: (hasSavedSignature || !!signatureDataUrl) ? 'CAPTURED_LOCAL' : 'PENDING',
          signatureDataUrl: signatureDataUrl,
        },
        bankingAndKyc: {
          bankAccountHolderName: formData.bankAccountHolderName,
          bankAccountNumber: formData.bankAccountNumber,
          bankIfscCode: formData.bankIfscCode,
          bankLinkedMobileNumber: formData.bankLinkedMobileNumber,
          childAadhaarNumber: formData.childAadhaarNumber,
          passbookPhotoUrl: formData.passbookPhotoUrl,
          passbookNotAvailable: formData.passbookNotAvailable,
          passbookNotAvailableReason: formData.passbookNotAvailableReason,
          aadhaarCardPhotoUrl: formData.aadhaarCardPhotoUrl,
          aadhaarNotAvailable: formData.aadhaarNotAvailable,
          aadhaarNotAvailableReason: formData.aadhaarNotAvailableReason,
          childPhotoUrl: formData.childPhotoUrl,
          childPhotoNotAvailable: formData.childPhotoNotAvailable,
          childPhotoNotAvailableReason: formData.childPhotoNotAvailableReason,
        },
        householdFinancial: {
          totalFamilyMembers: Number(formData.totalFamilyMembers) || 1,
          numberOfChildrenUnder18: Number(formData.numberOfChildrenUnder18) || 0,
          monthlyIncomeRs: Number(formData.monthlyIncomeRs) || 0,
          mainSourceOfIncome: formData.mainSourceOfIncome || ('' as any),
        },
        health: {
          weightKg: Number(formData.weightKg) || 0,
          heightCm: Number(formData.heightCm) || 0,
          bmi: bmiValue || 0,
          bmiCategory: bmiCategory,
          haemoglobinGdl: formData.haemoglobinGdl ? Number(formData.haemoglobinGdl) : undefined,
          hbCategory: hbCategory,
          otherHealthConditions: formData.otherHealthConditions,
          otherHealthConditionSpecify: formData.otherHealthConditionSpecify,
          artStatus: formData.artStatus,
          artRegistrationDate: formData.artRegistrationDate,
          artInitiationDate: formData.artInitiationDate,
          artIdNumber: formData.artIdNumber,
          artMedicineType: formData.artMedicineType,
          cd4Count: formData.cd4Count,
          vlStatus: formData.vlStatus,
          vlDate: formData.vlDate,
          viralLoad: formData.viralLoad,
          vlCategory: vlCategory,
          hasDisability: formData.hasDisability,
          disabilityType: formData.disabilityType,
          disabilityCertificateStatus: formData.disabilityCertificateStatus,
          nutritionStatus: nutritionResult.nutritionStatus,
        },
        nutrition: {
          appetite: formData.appetite,
          mealsPerDay: Number(formData.mealsPerDay) || 3,
          malnutritionSymptoms: formData.malnutritionSymptoms,
        },
        educationStatus: {
          educationStatus: formData.educationStatus,
          educationStatusSpecify: formData.educationStatusSpecify,
          schoolName: formData.schoolName,
          schoolSessionStartDate: formData.schoolSessionStartDate,
          schoolType: formData.schoolType,
          currentClass: formData.currentClass,
          currentClassSpecify: formData.currentClass === OTHER_SPECIFY_CLASS ? formData.currentClassSpecify : undefined,
          attendance: formData.attendance,
          receivingEducationSchemeBenefit: formData.receivingEducationSchemeBenefit,
          educationSchemeName: formData.educationSchemeName,
          educationSchemeNameSpecify: formData.educationSchemeNameSpecify,
        },
        educationExpenses: {
          schoolFees: Number(formData.schoolFees) || 0,
          tuitionFees: Number(formData.tuitionFees) || 0,
          books: Number(formData.books) || 0,
          stationery: Number(formData.stationery) || 0,
          uniform: Number(formData.uniform) || 0,
          transport: Number(formData.transport) || 0,
          otherExpenses: Number(formData.otherExpenses) || 0,
          totalAnnualCost: totalAnnualEducationCost,
          feeReceiptPhotoUrl: formData.feeReceiptPhotoUrl,
          feeReceiptNotAvailable: formData.feeReceiptNotAvailable,
          feeReceiptNotAvailableReason: formData.feeReceiptNotAvailableReason,
          marksheetPhotoUrl: formData.marksheetPhotoUrl,
          marksheetNotAvailable: formData.marksheetNotAvailable,
          marksheetNotAvailableReason: formData.marksheetNotAvailableReason,
          remarks: formData.remarks,
        },
        educationSupportRequired: {
          requiredSchoolFees: Number(formData.requiredSchoolFees) || 0,
          requiredBooks: Number(formData.requiredBooks) || 0,
          requiredStationery: Number(formData.requiredStationery) || 0,
          requiredUniform: Number(formData.requiredUniform) || 0,
          requiredTransport: Number(formData.requiredTransport) || 0,
          requiredOtherSupport: Number(formData.requiredOtherSupport) || 0,
          totalRequiredSupport: totalRequiredSupport,
        },
        finalReview: {
          allInfoCorrect: formData.allInfoCorrect === true,
          organizationName: authoritativeOrgName,
          formSubmittedBy: trimmedInterviewer,
          organizationEmail: authoritativeOrgEmail,
          approvedAllianceIndia: formData.approvedAllianceIndia,
          reviewConfirmed: formData.allInfoCorrect === true,
        },
        approvedAllianceIndia: formData.approvedAllianceIndia,
        reviewConfirmed: formData.allInfoCorrect === true,
        syncNeeded: 'NO',
        syncStatus: 'queued',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      // Set schemaVersion & supportCategories before validation so all validation layers are category-aware
      finalRecord.schemaVersion = selectedCategories.length > 0 ? CATEGORY_SCHEMA_VERSION : CURRENT_SCHEMA_VERSION;
      if (selectedCategories.length > 0) {
        (finalRecord as any).supportCategories = selectedCategories;
      }

      // Single Source of Truth Form Rules & Clinical Skip Logic Validation
      const validationPayload = {
        ...formData,
        ...finalRecord,
        schemaVersion: finalRecord.schemaVersion,
        ...(selectedCategories.length > 0 ? { supportCategories: selectedCategories } : {}),
      };
      const activeCategories = selectedCategories.length > 0 ? selectedCategories : undefined;
      const { valid: isFormValid, errors: fullFormErrors } = validateEntireForm(
        validationPayload,
        hasSavedSignature || !!signatureDataUrl,
        activeCategories
      );

      if (!isFormValid || fullFormErrors.length > 0) {
        const normalized = normalizeValidationErrors({
          customErrors: fullFormErrors,
        });
        setValidationErrors(normalized);
        if (normalized.length > 0) {
          navigateToValidationError(normalized[0]);
          setFormError(`${normalized.length} required fields need attention. Starting with ${normalized[0].label || 'first error'}.`);
        }
        setIsSubmitting(false);
        return;
      }

      // Sanitize payload: strip hidden skip-logic fields & inactive category blocks
      const sanitizedFinalRecord = sanitizeSubmissionPayload(finalRecord);

      // BLOCKING PRE-SUBMISSION VALIDATION: Enforce Canonical Zod Schema
      const schemaCheck = completeSubmissionSchema.safeParse(sanitizedFinalRecord);
      if (!schemaCheck.success) {
        const normalized = handleSchemaValidationFailure({
          issues: schemaCheck.error.issues,
          setError: (msg) => setFormError(msg),
          setSubmitting: (v) => setIsSubmitting(v),
        });
        setValidationErrors(normalized);
        if (normalized.length > 0) {
          navigateToValidationError(normalized[0]);
        }
        setIsSubmitting(false);
        return;
      }

      // BLOCKING PRE-SUBMISSION VALIDATION: Enforce Server Intake Requirements
      const intakeCheck = validateServerSubmissionIntake(sanitizedFinalRecord);
      if (!intakeCheck.valid) {
        const customErrors: FormValidationError[] = intakeCheck.errors.map((err) => {
          const reg = FIELD_REGISTRY[err.field] || {
            sectionKey: err.field.startsWith('finalReview') ? 'review' : 'demographics',
            elementId: err.field.replace(/\./g, '-'),
            label: err.field,
            order: 999,
          };
          return {
            path: err.field.split('.'),
            fieldKey: err.field,
            sectionKey: reg.sectionKey,
            message: err.issue,
            label: reg.label,
            elementId: reg.elementId,
          };
        });
        const normalized = normalizeValidationErrors({ customErrors });
        setValidationErrors(normalized);
        if (normalized.length > 0) {
          navigateToValidationError(normalized[0]);
          setFormError(`Please correct ${normalized.length} ${normalized.length === 1 ? 'field' : 'fields'} before submitting.`);
        }
        setIsSubmitting(false);
        return;
      }

      // Valid: clear previous errors
      setValidationErrors([]);
      setFormError(null);

      // Enforce 3 MB total submission platform budget
      const payloadBytes =
        typeof Buffer !== 'undefined'
          ? Buffer.byteLength(JSON.stringify(sanitizedFinalRecord), 'utf8')
          : new Blob([JSON.stringify(sanitizedFinalRecord)]).size;

      if (payloadBytes > 3 * 1024 * 1024) {
        setFormError(
          `Assessment submission size (${(payloadBytes / (1024 * 1024)).toFixed(2)} MB) exceeds the 3 MB platform budget. Attached documents or photos are too large. Please re-take or compress attachments before submitting.`
        );
        setIsSubmitting(false);
        return;
      }

      await enqueueCreate({
        clientSubmissionId: sanitizedFinalRecord.clientSubmissionId || sanitizedFinalRecord.uuid,
        createIdempotencyKey: `create-${sanitizedFinalRecord.clientSubmissionId || sanitizedFinalRecord.uuid}`,
        snapshot: sanitizedFinalRecord,
      });

      // Immediate Autosync Trigger via canonical worker
      const refId = finalRecord.demographics.artNumber || finalRecord.uuid;
      const targetClientId = finalRecord.clientSubmissionId || finalRecord.uuid;

      // ── NON-BLOCKING LOCAL PERSISTENCE (Issue #52) ──
      // Record is now durably stored in Dexie IndexedDB. Immediately transition
      // the UI so field workers never wait 90 seconds for upstream roundtrips.
      setSubmitStatus('success');

      if (typeof navigator !== 'undefined' && navigator.onLine) {
        // Trigger background worker non-blockingly
        processQueue('form_submit').catch(() => {/* worker manages its own retries */});
        router.push(`/assessment/sync?status=saved_queued&ref=${encodeURIComponent(refId)}`);
      } else {
        router.push(`/assessment/sync?status=offline&ref=${encodeURIComponent(refId)}`);
      }
    } catch (e: any) {
      console.error('Submission error:', e);
      setFormError(e?.message || 'Failed to submit survey to sync queue.');
      setIsSubmitting(false);
    }
  };

  const scrollToSection = (id: string) => {
    const el = document.getElementById(id);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  if (isAuthedState === null) {
    return (
      <AppShell>
        <div className="flex-1 w-full max-w-md mx-auto px-4 py-24 flex flex-col items-center justify-center text-center space-y-3">
          <div className="w-8 h-8 border-3 border-teal-700 border-t-transparent rounded-full animate-spin" />
          <p className="text-xs text-slate-500 font-medium">Verifying session…</p>
        </div>
      </AppShell>
    );
  }

  if (isAuthedState === false) {
    return (
      <AppShell>
        <div className="flex-1 w-full max-w-md mx-auto px-4 py-16 flex flex-col items-center justify-center text-center space-y-4">
          <div className="w-16 h-16 rounded-2xl bg-teal-100 flex items-center justify-center text-teal-800 shadow-xs">
            <User className="w-8 h-8" />
          </div>
          <h2 className="text-xl font-bold text-slate-900">Field Worker Sign-In Required</h2>
          <p className="text-sm text-slate-600">
            Please sign in or set up your field worker profile before starting a new child nutrition assessment.
          </p>
          <Link
            href="/app?onboarding=open&mode=signin"
            className="w-full min-h-[48px] inline-flex items-center justify-center px-4 py-2.5 rounded-xl bg-teal-800 hover:bg-teal-900 active:bg-teal-950 text-white font-semibold shadow-md transition-colors"
          >
            Sign In or Set Up Profile
          </Link>
        </div>
      </AppShell>
    );
  }

  return (
    <AppShell>
      <div className="flex-1 w-full max-w-5xl mx-auto px-4 py-4 sm:py-6 space-y-6 pb-36 sm:pb-28">
        {/* Minimal Focus Header with Return Link, Language Selector, and Immersive Reader */}
        <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-200/80">
          <div className="flex items-center space-x-2.5">
            <button
              type="button"
              onClick={() => handleRequestLeave('/app')}
              className="touch-target-44 min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 hover:text-slate-900 transition-colors shadow-2xs cursor-pointer"
              title="Return to Dashboard"
              aria-label="Return to Dashboard"
            >
              <ArrowLeft className="h-5 w-5" />
            </button>

            {/* Immersive Reader & Regional Languages Dropdown */}
            <ImmersiveReaderControls
              currentLanguage={currentLanguage}
              onLanguageChange={setCurrentLanguage}
              activeReadingId={activeReadingId}
              onReadingChange={setActiveReadingId}
              formData={formData as unknown as Record<string, unknown>}
              hasSavedSignature={hasSavedSignature}
            />
          </div>

        </div>

        {/* Global Error Notice */}
        {formError && (
          <div className="p-4 rounded-2xl bg-rose-50 border border-rose-200 text-rose-800 flex items-start space-x-3 text-xs">
            <AlertTriangle className="h-5 w-5 shrink-0 text-rose-600 mt-0.5" />
            <div className="space-y-2 flex-1">
              <p className="font-bold text-sm">Please correct the following before submitting:</p>
              <p className="mt-1">{formError}</p>
              {validationErrors.length > 0 && (
                <ul className="list-disc pl-4 space-y-0.5 text-rose-700 font-medium">
                  {validationErrors.map((err) => (
                    <li key={`${err.sectionKey}-${err.fieldKey}`}>
                      <span className="font-bold">{err.label}:</span> {err.message}
                    </li>
                  ))}
                </ul>
              )}

              {/* Phase D: On failed submission offer explicit "Save as draft" or "Continue editing" */}
              <div className="pt-2 flex flex-wrap items-center gap-2 border-t border-rose-200/60">
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={handleManualSaveDraft}
                  className="touch-target min-h-[38px] text-xs font-bold bg-amber-600 hover:bg-amber-700 text-white border-0 shadow-xs"
                >
                  <Save className="h-3.5 w-3.5 mr-1.5" />
                  Save as draft
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    if (validationErrors.length > 0) {
                      navigateToValidationError(validationErrors[0]);
                    }
                  }}
                  className="touch-target min-h-[38px] text-xs font-bold bg-white text-slate-700 hover:bg-slate-100 border border-slate-300"
                >
                  Continue editing
                </Button>
              </div>
            </div>
          </div>
        )}

        {/* ── Category Selection Step (Schema V3) ── */}
        {showCategoryStep && (
          <div className="max-w-xl mx-auto w-full">
            <CategorySelectionStep
              selected={selectedCategories}
              onChange={(cats) => {
                setSelectedCategories(cats);
                if (cats.length > 0) setCategoryStepError(null);
              }}
              error={categoryStepError}
              onContinue={handleCategoryStepContinue}
              onBack={handleCategoryStepBack}
            />
          </div>
        )}

        {/* Category Deselection Warning Confirmation Modal */}
        {deselectionWarning && (
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="deselection-warning-title"
            className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs animate-in fade-in duration-150"
          >
            <div className="w-full max-w-md bg-white rounded-3xl p-6 shadow-2xl border border-amber-200 space-y-4">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-2xl bg-amber-100 flex items-center justify-center shrink-0">
                  <AlertTriangle className="w-5 h-5 text-amber-700" />
                </div>
                <div>
                  <h3 id="deselection-warning-title" className="text-base font-bold text-slate-900">
                    Remove Support Category?
                  </h3>
                  <p className="text-xs text-slate-500">
                    {deselectionWarning.categories
                      .map((c) =>
                        c === 'education'
                          ? 'Education'
                          : c === 'nutrition'
                          ? 'Nutrition'
                          : 'HIV-related support'
                      )
                      .join(', ')}
                  </p>
                </div>
              </div>
              <p className="text-xs text-slate-600 leading-relaxed">
                You have entered answers or documents in this section. If removed, these questions will no longer be included in the submitted assessment.
              </p>
              <div className="p-3 rounded-xl bg-purple-50/80 border border-purple-200 text-xs text-purple-900">
                <strong>Data Safety:</strong> Your entered answers are safely preserved in your local draft. If you change your mind and reselect this category before submitting, your answers will be restored.
              </div>
              <div className="flex gap-3 pt-2">
                <button
                  type="button"
                  onClick={deselectionWarning.onCancel}
                  className="flex-1 h-11 rounded-xl border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-50 transition-colors"
                >
                  Keep Section
                </button>
                <button
                  type="button"
                  onClick={deselectionWarning.onConfirm}
                  className="flex-1 h-11 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold transition-colors cursor-pointer"
                >
                  Confirm &amp; Remove
                </button>
              </div>
            </div>
          </div>
        )}

        {/* ── Assessment Form Sections (shown after category selection) ── */}
        {!showCategoryStep && (
          <>
            {/* Change categories banner */}
            {selectedCategories.length > 0 && (
              <div className="flex items-center justify-between p-3 rounded-xl bg-purple-50/70 border border-purple-200 text-xs">
                <span className="text-purple-800 font-medium">
                  Showing sections for:{' '}
                  <strong>
                    {selectedCategories
                      .map((c) =>
                        c === 'education' ? 'Education' : c === 'nutrition' ? 'Nutrition' : 'HIV-related support'
                      )
                      .join(', ')}
                  </strong>
                </span>
                <button
                  type="button"
                  onClick={() => setShowCategoryStep(true)}
                  className="ml-3 text-purple-700 font-semibold underline underline-offset-2 hover:text-purple-900"
                >
                  Change
                </button>
              </div>
            )}

        {/* Unified Single Survey Entity Container (Zero Gaps) */}
        <div className="flex flex-col gap-3">
          {/* SECTION 1: Caregiver Consent & Signature Gate */}
        <section id="sec-consent" className={`neon-section relative pt-2.5 sm:pt-3 px-3 sm:px-6 pb-5 sm:pb-6 pr-3 sm:pr-13 space-y-4 scroll-mt-20 ${SC.consent.bg}`} style={{"--neon-mid":SC.consent.neonMid,"--neon-far":SC.consent.neonFar,"--neon-border":SC.consent.neonBorder} as React.CSSProperties}>
          <SectionVerticalTitle number={sectionStepNumbers['consent'] || '01'} title={t('sec_consent', currentLanguage)} colorScheme={SC.consent} />
          
          <ConsentAudioNotice
            currentLanguage={currentLanguage}
            agreeToParticipate={formData.agreeToParticipate}
            onConsentDecision={(agreed) => {
              setFormData({ ...formData, agreeToParticipate: agreed });
              if (agreed) {
                clearFieldError('caregiver-consent', 'agreeToParticipate', 'caregiverConsent.consentProvided');
              }
            }}
            renderHeader={(audioButton) => (
              <SectionHeader
                prefix="Caregiver's "
                emphasis="agreement"
                suffix=" to participate"
                emphasisColor="text-rose-600"
                borderColor="border-rose-100/80"
                eyebrowColor="text-rose-400/90"
                errorCount={errorsBySection['consent']?.length || 0}
                action={audioButton}
              />
            )}
          />

          <div className="space-y-4">

            {/* Consent Decision */}
            <div
              id="caregiver-consent"
              tabIndex={-1}
              className={`p-3.5 rounded-xl border space-y-2 transition-all ${
                errorsByField['caregiver-consent']
                  ? 'bg-rose-50/80 border-rose-400 ring-1 ring-rose-300'
                  : 'bg-slate-50/80 border-slate-200/80'
              } ${getHighlightClass('q-consent-decision')}`}
            >
              {errorsByField['caregiver-consent'] && (
                <p id="caregiver-consent-error" role="alert" className="text-xs font-semibold text-rose-600">
                  {errorsByField['caregiver-consent'].message}
                </p>
              )}
              <label className="text-[11.5px] font-bold tracking-wider text-slate-900 uppercase block">
                {t('consent_q', currentLanguage)}
              </label>

              <div className="flex items-center space-x-3 pt-0.5">
                <label
                  className={`flex items-center space-x-2.5 min-h-[44px] py-2 px-4 rounded-xl border cursor-pointer transition-all shadow-2xs ${
                    formData.agreeToParticipate === true
                      ? 'bg-purple-50/80 border-purple-500 text-purple-950 font-bold ring-2 ring-purple-400/50 shadow-[0_0_12px_rgba(168,85,247,0.25)]'
                      : 'bg-white border-black text-slate-800 hover:bg-slate-50'
                  }`}
                >
                  <input
                    type="radio"
                    name="agreeToParticipate"
                    checked={formData.agreeToParticipate === true}
                    onChange={() => {
                      setFormData({ ...formData, agreeToParticipate: true });
                      clearFieldError('caregiver-consent', 'agreeToParticipate', 'caregiverConsent.consentProvided');
                    }}
                    className="accent-purple-600 text-purple-600 focus:ring-purple-500 shrink-0"
                    aria-describedby={errorsByField['caregiver-consent'] ? 'caregiver-consent-error' : undefined}
                  />
                  <span className="text-xs font-semibold">{t('consent_yes', currentLanguage)}</span>
                </label>

                <label
                  className={`flex items-center space-x-2.5 min-h-[44px] py-2 px-4 rounded-xl border cursor-pointer transition-all shadow-2xs ${
                    formData.agreeToParticipate === false
                      ? 'bg-rose-50 border-rose-500 text-rose-950 font-bold'
                      : 'bg-white border-black text-slate-800 hover:bg-slate-50'
                  }`}
                >
                  <input
                    type="radio"
                    name="agreeToParticipate"
                    checked={formData.agreeToParticipate === false}
                    onChange={() => setFormData({ ...formData, agreeToParticipate: false })}
                    className="text-rose-600 focus:ring-rose-500 shrink-0"
                    aria-describedby={errorsByField['caregiver-consent'] ? 'caregiver-consent-error' : undefined}
                  />
                  <span className="text-xs font-semibold">{t('consent_no', currentLanguage)}</span>
                </label>
              </div>
            </div>

            {/* Caregiver Details Required for Consent & Signing */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div id="q-caregiver-name" className={getHighlightClass('q-caregiver-name')}>
                <Input
                  id="caregiver-name"
                  label={t('caregiver_name', currentLanguage)}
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
                  placeholder="e.g. Meena Sharma"
                />
              </div>

              <div
                id="q-caregiver-rel"
                className={`flex flex-col space-y-1.5 ${getHighlightClass('q-caregiver-rel')}`}
              >
                <label htmlFor="caregiver-relationship" className="text-[10.5px] font-black uppercase tracking-[0.16em] text-slate-500 block">
                  {cleanLabel(t('caregiver_relationship', currentLanguage))} <span className="text-rose-500 ml-0.5">*</span>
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
                  className={`w-full h-11 px-3 text-sm font-medium text-slate-900 bg-white border rounded-xl transition-all shadow-2xs focus:outline-none cursor-pointer ${
                    errorsByField['caregiver-relationship']
                      ? 'border-rose-400 focus:ring-2 focus:ring-rose-200'
                      : 'border-black hover:border-black focus:border-purple-600 focus:ring-2 focus:ring-purple-400/40 focus:shadow-[0_0_10px_rgba(168,85,247,0.2)]'
                  }`}
                >
                  <option value="">Select relationship...</option>
                  {['Mother', 'Father', 'Grandparent', 'Legal Guardian', 'Other'].map((rel) => (
                    <option key={rel} value={rel}>
                      {rel}
                    </option>
                  ))}
                </select>
                {errorsByField['caregiver-relationship'] && (
                  <p role="alert" className="text-xs font-semibold text-rose-600">
                    {errorsByField['caregiver-relationship'].message}
                  </p>
                )}
              </div>

              <CaregiverContactFields
                contactNumber={formData.contactNumber}
                noPhoneAvailable={formData.noPhoneAvailable}
                alternateContactNumber={formData.alternateContactNumber}
                highlightClass={getHighlightClass('q-caregiver-contact')}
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

            {/* Signature Pad or Refusal Alert */}
            <div
              id="caregiver-signature"
              tabIndex={-1}
              className={`${getHighlightClass('q-caregiver-sig')} ${
                errorsByField['caregiver-signature']
                  ? 'p-2 rounded-xl bg-rose-50/60 border border-rose-400 ring-1 ring-rose-300'
                  : ''
              }`}
            >
              {errorsByField['caregiver-signature'] && (
                <p id="caregiver-signature-error" role="alert" className="text-xs font-semibold text-rose-600 mb-2">
                  {errorsByField['caregiver-signature'].message}
                </p>
              )}
              {formData.agreeToParticipate ? (
                <div className="pt-0.5">
                  <CaregiverSignaturePad
                    submissionUuid={clientUuid}
                    caregiverName={formData.caregiverName || 'Caregiver'}
                    caregiverRelationship={formData.caregiverRelationship || ''}
                    onSignatureSaved={(blob) => {
                      setHasSavedSignature(!!blob);
                      if (blob) {
                        clearFieldError('caregiver-signature', 'signature');
                      }
                    }}
                  />
                </div>
              ) : (
                <div className="p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs flex items-center space-x-3">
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
          </div>
        </section>

        {/* SECTION 2: Child Demographics */}
        <section id="sec-child" className={`neon-section relative pt-2.5 sm:pt-3 px-3 sm:px-6 pb-5 sm:pb-6 pr-3 sm:pr-13 space-y-4 scroll-mt-20 ${SC.demo.bg}`} style={{"--neon-mid":SC.demo.neonMid,"--neon-far":SC.demo.neonFar,"--neon-border":SC.demo.neonBorder} as React.CSSProperties}>
          <SectionVerticalTitle number={sectionStepNumbers['demographics'] || '02'} title={t('sec_demographics', currentLanguage)} colorScheme={SC.demo} />
          <SectionHeader prefix="Who is the " emphasis="child" suffix=" we're supporting" emphasisColor="text-indigo-600" borderColor="border-indigo-100/80" eyebrowColor="text-indigo-400/90" errorCount={errorsBySection['demographics']?.length || 0} />

          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-4">
            {/* System Generated Unique ID Display: Unique ID directly in place of NACO REGISTRY */}
            <div className="p-3 bg-purple-50/60 border border-purple-200/80 rounded-xl sm:col-span-2 md:col-span-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 shadow-xs">
              <div className="flex items-center space-x-2.5">
                <span className="text-xs font-bold text-purple-950 uppercase tracking-wider">
                  {t('uid_label', currentLanguage)}
                </span>
                <span className="px-3 py-1 text-xs font-mono font-bold bg-slate-900 text-white rounded-md tracking-wider shadow-xs">
                  {formData.artNumber || 'Generating...'}
                </span>
              </div>
            </div>

            <div id="q-child-date">
              <Input
                label="Date of Survey Visit *"
                type="date"
                required
                value={formData.dateOfFilling}
                onChange={(e) => setFormData({ ...formData, dateOfFilling: e.target.value })}
              />
            </div>

            <div id="q-child-name" className={getHighlightClass('q-child-name')}>
              <Input
                id="demographics-childName"
                label={t('child_name', currentLanguage)}
                required
                value={formData.childName}
                onChange={(e) => {
                  const val = e.target.value;
                  setFormData({ ...formData, childName: val });
                  if (val.trim().length >= 2) {
                    clearFieldError('demographics-childName', 'childName');
                  }
                }}
                error={errorsByField['demographics-childName']?.message}
                placeholder="e.g. Aarav Sharma"
              />
            </div>

            <div id="q-child-dob">
              <Input
                id="demographics-dob"
                label={`${t('dob', currentLanguage)} (DD-MM-YYYY)`}
                type="date"
                required
                value={formData.dob}
                onChange={(e) => {
                  const val = e.target.value;
                  setFormData({ ...formData, dob: val });
                  if (val) {
                    clearFieldError('demographics-dob', 'dob');
                  }
                }}
                error={errorsByField['demographics-dob']?.message}
              />
            </div>

            <div id="demographics-gender" tabIndex={-1} className={`space-y-1.5 p-2 rounded-xl ${errorsByField['demographics-gender'] ? 'bg-rose-50/50 border border-rose-400' : ''} ${getHighlightClass('q-child-gender')}`}>
              {errorsByField['demographics-gender'] && (
                <p role="alert" className="text-xs font-semibold text-rose-600">
                  {errorsByField['demographics-gender'].message}
                </p>
              )}
              <label className="text-[10.5px] font-black uppercase tracking-[0.16em] text-slate-500 block">
                {cleanLabel(t('gender', currentLanguage))} <span className="text-rose-500 ml-0.5">*</span>
              </label>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                {[
                  { value: 'M' as Gender, label: 'Male (M)', alt: 'Male' },
                  { value: 'F' as Gender, label: 'Female (F)', alt: 'Female' },
                  { value: 'TG' as Gender, label: 'Transgender (TG)', alt: 'Transgender' },
                ].map((item) => {
                  const isSelected = formData.gender === item.value || formData.gender === item.alt;
                  return (
                    <label
                      key={item.value}
                      className={`flex items-center justify-center space-x-1.5 min-h-[44px] py-2 px-2 rounded-xl border text-xs font-semibold cursor-pointer transition-all shadow-2xs ${
                        isSelected
                          ? 'bg-purple-50/80 border-purple-500 text-purple-950 font-bold ring-2 ring-purple-400/50 shadow-[0_0_12px_rgba(168,85,247,0.25)]'
                          : 'bg-white border-black text-slate-800 hover:bg-slate-50'
                      }`}
                    >
                      <input
                        type="radio"
                        name="gender"
                        value={item.value}
                        checked={isSelected}
                        onChange={() => setFormData({ ...formData, gender: item.value })}
                        className="accent-purple-600 text-purple-600 focus:ring-purple-500 shrink-0"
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

            <div
              id="demographics-orphanStatus"
              tabIndex={-1}
              className={`space-y-1.5 sm:col-span-2 p-2 rounded-xl ${
                errorsByField['demographics-orphanStatus'] ? 'bg-rose-50/50 border border-rose-400' : ''
              } ${getHighlightClass('q-child-orphan')}`}
            >
              {errorsByField['demographics-orphanStatus'] && (
                <p role="alert" className="text-xs font-semibold text-rose-600">
                  {errorsByField['demographics-orphanStatus'].message}
                </p>
              )}
              <label className="text-[10.5px] font-black uppercase tracking-[0.16em] text-slate-500 block">
                {cleanLabel(t('orphan_status', currentLanguage))} <span className="text-rose-500 ml-0.5">*</span>
              </label>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
                {ORPHAN_OPTIONS.map((opt) => (
                  <label
                    key={opt.value}
                    title={opt.tooltip}
                    className={`group relative flex items-center space-x-2 min-h-[44px] py-2 px-3 rounded-xl border text-xs font-semibold cursor-pointer transition-all shadow-2xs ${
                      formData.orphanStatus === opt.value
                        ? 'bg-purple-50/80 border-purple-500 text-purple-950 font-bold ring-2 ring-purple-400/50 shadow-[0_0_12px_rgba(168,85,247,0.25)]'
                        : 'bg-white border-black text-slate-800 hover:bg-slate-50'
                    }`}
                  >
                    <input
                      type="radio"
                      name="orphanStatus"
                      value={opt.value}
                      checked={formData.orphanStatus === opt.value}
                      onChange={() =>
                        setFormData({
                          ...formData,
                          orphanStatus: opt.value,
                          guardianStatus: deriveGuardianStatus(opt.value, formData.guardianStatus) as any,
                        })
                      }
                      className="accent-purple-600 text-purple-600 focus:ring-purple-500 shrink-0"
                    />
                    <span className="break-words leading-tight">{opt.label}</span>

                    {opt.tooltip && opt.tooltip !== opt.label && (
                      <>
                        <span className="ml-auto inline-flex items-center justify-center w-4 h-4 rounded-full bg-slate-100 group-hover:bg-purple-100 text-slate-400 group-hover:text-purple-700 text-[10px] font-bold transition-colors shrink-0">
                          ?
                        </span>
                        {/* Hover Tooltip Popup */}
                        <div className="absolute bottom-full left-1/2 -translate-x-1/2 mb-2 hidden group-hover:flex items-center px-2.5 py-1 bg-slate-900 text-white text-[11px] font-medium rounded-lg shadow-lg whitespace-nowrap z-30 pointer-events-none animate-in fade-in duration-200">
                          <span>{opt.tooltip}</span>
                          <span className="absolute -bottom-1 left-1/2 -translate-x-1/2 border-4 border-transparent border-t-slate-900" />
                        </div>
                      </>
                    )}
                  </label>
                ))}
              </div>
            </div>

          </div>

          {/* Bilingual Paper Form A12 Address Block */}
          <div className="mt-6 pt-5 border-t border-purple-100" id="demographics-fullAddress">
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
                  // Synthesize single fullAddress for backwards compatibility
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
              errors={{
                'demographics-residenceType': errorsByField['demographics-residenceType']?.message,
                'demographics-doorAndColony': errorsByField['demographics-doorAndColony']?.message,
                'demographics-street': errorsByField['demographics-street']?.message,
                'demographics-villageCity': errorsByField['demographics-villageCity']?.message,
                'demographics-talukMandalBlock': errorsByField['demographics-talukMandalBlock']?.message,
                'demographics-state': errorsByField['demographics-state']?.message,
                'demographics-district': errorsByField['demographics-district']?.message,
                'demographics-pinCode': errorsByField['demographics-pinCode']?.message,
              }}
            />
          </div>

          {/* Dedicated Sub-Cards: Child Aadhaar & Status of Guardian / Parent */}
          <div className="mt-6 grid grid-cols-1 sm:grid-cols-2 gap-4">
            {/* Standalone Card: Child Identification (Aadhaar) */}
            <div className="p-4 sm:p-5 bg-white border border-slate-200/90 rounded-2xl shadow-2xs space-y-3" id="sec-child-aadhaar">
              <div className="flex items-center gap-2">
                <div className="p-2 bg-purple-50 rounded-xl text-purple-700">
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
          </div>
        </section>

        {/* SECTION 3: Banking & Identification (KYC) Details */}
        {isSectionApplicable('banking', selectedCategories) && (
        <section id="sec-banking" className={`neon-section relative pt-2.5 sm:pt-3 px-3 sm:px-6 pb-5 sm:pb-6 pr-3 sm:pr-13 space-y-4 scroll-mt-20 ${SC.banking.bg}`} style={{"--neon-mid":SC.banking.neonMid,"--neon-far":SC.banking.neonFar,"--neon-border":SC.banking.neonBorder} as React.CSSProperties}>
          <SectionVerticalTitle number={sectionStepNumbers['banking'] || '03'} title={t('sec_banking', currentLanguage)} colorScheme={SC.banking} />
          <SectionHeader prefix="Identity " emphasis="documents" suffix=" & verification" emphasisColor="text-amber-600" borderColor="border-amber-100/80" eyebrowColor="text-amber-500/90" errorCount={errorsBySection['banking']?.length || 0} />

          {/* Post-approval bank deferral notice: bank account & passbook are captured only after Leadership approval */}
          <div
            data-testid="bank-deferred-notice"
            className="rounded-xl border border-amber-200 bg-amber-50/80 px-4 py-3 text-xs text-amber-950 space-y-0.5"
          >
            <p className="font-bold">Bank details will be collected after approval.</p>
            <p className="text-[11px] font-medium text-amber-900">
              बैंक विवरण स्वीकृति के बाद एकत्र किए जाएंगे।
            </p>
            <p className="text-[11px] text-amber-800/90">
              Please upload the Aadhaar Card and Child Passport Size Photo below now. Bank account details and Passbook photo will unlock in your Approved - Bank pending queue after approval.
            </p>
          </div>

          {/* Verification Photo Attachments (Aadhaar & Child Photo only pre-approval) */}
          <div className="pt-2 border-t border-slate-100 grid grid-cols-1 sm:grid-cols-2 gap-4">
            <PhotoUpload
              id="banking-aadhaarCardPhotoUrl"
              label="AADHAAR CARD PHOTO"
              value={formData.aadhaarCardPhotoUrl}
              onChange={(url) => setFormData((prev) => ({ ...prev, aadhaarCardPhotoUrl: url || '' }))}
              allowNotAvailable={true}
              notAvailable={formData.aadhaarNotAvailable}
              onNotAvailableChange={(checked) => setFormData((prev) => ({ ...prev, aadhaarNotAvailable: checked }))}
              notAvailableReason={formData.aadhaarNotAvailableReason}
              onNotAvailableReasonChange={(reason) => setFormData((prev) => ({ ...prev, aadhaarNotAvailableReason: reason }))}
              error={errorsByField['banking-aadhaarCardPhotoUrl']?.message}
            />

            <PhotoUpload
              id="banking-childPhotoUrl"
              label="PASSPORT SIZE PHOTO"
              value={formData.childPhotoUrl}
              onChange={(url) => setFormData((prev) => ({ ...prev, childPhotoUrl: url || '' }))}
              allowNotAvailable={true}
              notAvailable={formData.childPhotoNotAvailable}
              onNotAvailableChange={(checked) => setFormData((prev) => ({ ...prev, childPhotoNotAvailable: checked }))}
              notAvailableReason={formData.childPhotoNotAvailableReason}
              onNotAvailableReasonChange={(reason) => setFormData((prev) => ({ ...prev, childPhotoNotAvailableReason: reason }))}
              error={errorsByField['banking-childPhotoUrl']?.message}
            />
          </div>
        </section>
        )}

        {/* SECTION 4: Household & Financial Details */}
        {isSectionApplicable('household', selectedCategories) && (
        <section id="sec-household" className={`neon-section relative pt-2.5 sm:pt-3 px-3 sm:px-6 pb-5 sm:pb-6 pr-3 sm:pr-13 space-y-4 scroll-mt-20 ${SC.household.bg}`} style={{"--neon-mid":SC.household.neonMid,"--neon-far":SC.household.neonFar,"--neon-border":SC.household.neonBorder} as React.CSSProperties}>
          <SectionVerticalTitle number={sectionStepNumbers['household'] || '04'} title={t('sec_household', currentLanguage)} colorScheme={SC.household} />
          <SectionHeader prefix="Family " emphasis="background" suffix=" & income" emphasisColor="text-teal-600" borderColor="border-teal-100/80" eyebrowColor="text-teal-500/90" errorCount={errorsBySection['household']?.length || 0} />

          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-4">
            <div id="q-hh-members" className={getHighlightClass('q-hh-members')}>
              <Input
                id="household-totalFamilyMembers"
                label={t('hh_members', currentLanguage)}
                type="number"
                min="1"
                required
                value={formData.totalFamilyMembers || ''}
                onChange={(e) =>
                  setFormData({ ...formData, totalFamilyMembers: e.target.value === '' ? ('' as any) : Number(e.target.value) })
                }
                error={errorsByField['household-totalFamilyMembers']?.message}
                placeholder="e.g. 4"
              />
            </div>

            <div id="q-hh-children" className={getHighlightClass('q-hh-children')}>
              <Input
                id="household-numberOfChildrenUnder18"
                label={t('hh_children', currentLanguage)}
                type="number"
                min="0"
                required
                value={
                  formData.numberOfChildrenUnder18 !== '' &&
                  formData.numberOfChildrenUnder18 !== undefined &&
                  formData.numberOfChildrenUnder18 !== null
                    ? formData.numberOfChildrenUnder18
                    : ''
                }
                onChange={(e) => {
                  const val = e.target.value === '' ? ('' as any) : Number(e.target.value);
                  setFormData({
                    ...formData,
                    numberOfChildrenUnder18: val,
                  });
                  if (val !== '' && !isNaN(val) && val >= 0) {
                    clearFieldError('household-numberOfChildrenUnder18', 'numberOfChildrenUnder18', 'householdFinancial.numberOfChildrenUnder18');
                  }
                }}
                onBlur={() => handleFieldBlur('householdFinancial.numberOfChildrenUnder18')}
                error={errorsByField['household-numberOfChildrenUnder18']?.message}
                placeholder="e.g. 2"
              />
            </div>

            <div id="q-hh-income" className={getHighlightClass('q-hh-income')}>
              <Input
                id="household-monthlyIncomeRs"
                label={t('hh_income', currentLanguage)}
                type="number"
                min="0"
                required
                value={formData.monthlyIncomeRs || ''}
                onChange={(e) => {
                  const val = e.target.value === '' ? ('' as any) : Number(e.target.value);
                  setFormData({ ...formData, monthlyIncomeRs: val });
                  if (val !== '' && !isNaN(val) && val >= 0) {
                    clearFieldError('household-monthlyIncomeRs', 'monthlyIncomeRs', 'householdFinancial.monthlyIncomeRs');
                  }
                }}
                onBlur={() => handleFieldBlur('householdFinancial.monthlyIncomeRs')}
                error={errorsByField['household-monthlyIncomeRs']?.message}
                placeholder="e.g. 12000"
                unit="₹"
              />
            </div>

            <div id="q-hh-source" className={`flex flex-col space-y-1.5 ${getHighlightClass('q-hh-source')}`}>
              <label htmlFor="household-mainSourceOfIncome" className="text-[10.5px] font-black uppercase tracking-[0.16em] text-slate-500 block">
                {cleanLabel(t('hh_income_source', currentLanguage))} <span className="text-rose-500 ml-0.5">*</span>
              </label>
              <select
                id="household-mainSourceOfIncome"
                value={formData.mainSourceOfIncome}
                onChange={(e) => {
                  const val = e.target.value as MainSourceOfIncome;
                  setFormData({ ...formData, mainSourceOfIncome: val });
                  if (val) {
                    clearFieldError('household-mainSourceOfIncome', 'mainSourceOfIncome', 'householdFinancial.mainSourceOfIncome');
                  }
                }}
                onBlur={() => handleFieldBlur('householdFinancial.mainSourceOfIncome')}
                className="w-full h-11 px-3 text-sm font-medium text-slate-900 bg-white border border-black hover:border-black focus:border-purple-600 focus:ring-2 focus:ring-purple-400/40 focus:shadow-[0_0_10px_rgba(168,85,247,0.2)] rounded-xl transition-all shadow-2xs focus:outline-none cursor-pointer"
              >
                <option value="">Select income source...</option>
                {[
                  'Daily wage labour',
                  'Salaried employment',
                  'Self-employed',
                  'Pension / Government support',
                  'No regular income',
                ].map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </section>
        )}

        {/* SECTION 5: Health, Clinical, ART & Viral Load */}
        {isSectionApplicable('health', selectedCategories) && (
        <section id="sec-health" className={`neon-section relative pt-2.5 sm:pt-3 px-3 sm:px-6 pb-5 sm:pb-6 pr-3 sm:pr-13 space-y-4 scroll-mt-20 ${SC.clinical.bg}`} style={{"--neon-mid":SC.clinical.neonMid,"--neon-far":SC.clinical.neonFar,"--neon-border":SC.clinical.neonBorder} as React.CSSProperties}>
          <SectionVerticalTitle number={sectionStepNumbers['health'] || '05'} title={t('sec_clinical', currentLanguage)} colorScheme={SC.clinical} />
          <SectionHeader prefix="Clinical " emphasis="health" suffix=" measurements" emphasisColor="text-sky-600" borderColor="border-sky-100/80" eyebrowColor="text-sky-500/90" errorCount={errorsBySection['health']?.length || 0} />

          <div className="space-y-4">
            {/* Sub-Card 1: Growth & Measurements */}
            {isSectionApplicable('nutrition', selectedCategories) && (
            <div className="bg-white/90 backdrop-blur-sm rounded-2xl border border-sky-200/90 p-4 sm:p-5 shadow-xs space-y-3.5">
              <div className="flex items-center justify-between border-b border-sky-100 pb-2.5">
                <div className="flex items-center space-x-2.5">
                  <div className="w-7 h-7 rounded-lg bg-sky-100 text-sky-700 flex items-center justify-center">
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
                <div id="q-cli-weight" className={getHighlightClass('q-cli-weight')}>
                  <Input
                    id="health-weightKg"
                    label={t('weight', currentLanguage)}
                    type="number"
                    step="0.1"
                    min="2"
                    max="150"
                    required
                    value={formData.weightKg ? formData.weightKg : ''}
                    onChange={(e) =>
                      setFormData({
                        ...formData,
                        weightKg: e.target.value === '' ? ('' as any) : Number(e.target.value),
                      })
                    }
                    error={errorsByField['health-weightKg']?.message}
                    placeholder="e.g. 14.5"
                    unit="kg"
                  />
                </div>

                <div id="q-cli-height" className={getHighlightClass('q-cli-height')}>
                  <Input
                    id="health-heightCm"
                    label={t('height', currentLanguage)}
                    type="number"
                    step="0.1"
                    min="40"
                    max="220"
                    required
                    value={formData.heightCm ? formData.heightCm : ''}
                    onChange={(e) =>
                      setFormData({
                        ...formData,
                        heightCm: e.target.value === '' ? ('' as any) : Number(e.target.value),
                      })
                    }
                    error={errorsByField['health-heightCm']?.message}
                    placeholder="e.g. 98.0"
                    unit="cm"
                  />
                </div>

                {/* BMI Interactive Metric Tile */}
                <div
                  id="q-cli-bmi"
                  className={`flex flex-col justify-between rounded-xl border p-3.5 transition-all shadow-2xs ${
                    bmiValue > 0
                      ? bmiCategory === 'Normal'
                        ? 'bg-emerald-50/90 border-emerald-300 shadow-[0_0_12px_rgba(16,185,129,0.18)]'
                        : bmiCategory.includes('Underweight')
                        ? 'bg-rose-50/90 border-rose-300 shadow-[0_0_12px_rgba(244,63,94,0.18)]'
                        : 'bg-amber-50/90 border-amber-300 shadow-[0_0_12px_rgba(245,158,11,0.18)]'
                      : 'bg-slate-50/90 border-slate-200'
                  } ${getHighlightClass('q-cli-bmi')}`}
                >
                  <div className="flex items-center justify-between">
                    <span className="text-[10px] uppercase font-black tracking-wider text-slate-600">
                      {t('bmi', currentLanguage)}
                    </span>
                    {bmiValue > 0 ? (
                      <span
                        className={`px-2 py-0.5 rounded-md text-[10px] font-black uppercase tracking-wider ${
                          bmiCategory === 'Normal'
                            ? 'bg-emerald-200/80 text-emerald-900'
                            : bmiCategory === 'Severe Underweight'
                            ? 'bg-rose-200/80 text-rose-900 animate-pulse'
                            : 'bg-amber-200/80 text-amber-900'
                        }`}
                      >
                        {bmiCategory}
                      </span>
                    ) : (
                      <span className="text-[10px] font-medium text-slate-400">Awaiting inputs</span>
                    )}
                  </div>

                  <div className="my-1 flex items-baseline gap-1.5">
                    {bmiValue > 0 ? (
                      <>
                        <span className="text-2xl font-black font-mono tracking-tight text-slate-900">
                          {bmiValue}
                        </span>
                        <span className="text-xs font-bold text-slate-500">kg/m²</span>
                      </>
                    ) : (
                      <span className="text-xs text-slate-400 font-medium italic">
                        Enter weight &amp; height
                      </span>
                    )}
                  </div>

                  <div className="w-full">
                    <div className="w-full h-1.5 rounded-full bg-slate-200 overflow-hidden flex">
                      <div className="w-1/3 bg-rose-400 h-full opacity-60" title="Underweight (<15)" />
                      <div className="w-1/2 bg-emerald-500 h-full opacity-70" title="Normal (15-22)" />
                      <div className="w-1/6 bg-amber-400 h-full opacity-60" title="Overweight (>22)" />
                    </div>
                  </div>
                </div>
              </div>
            </div>
            )}

            {/* Sub-Card 2: Antiretroviral Therapy (ART) Care */}
            {isHivApplicable && (
            <div className="bg-white/90 backdrop-blur-sm rounded-2xl border border-indigo-200/90 p-4 sm:p-5 shadow-xs space-y-3.5 relative z-20">
              <div className="flex items-center justify-between border-b border-indigo-100 pb-2.5">
                <div className="flex items-center space-x-2.5">
                  <div className="w-7 h-7 rounded-lg bg-indigo-100 text-indigo-700 flex items-center justify-center">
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
                <div className="flex flex-col space-y-1.5">
                  <label htmlFor="health-artStatus" className="text-[10.5px] font-black uppercase tracking-[0.16em] text-slate-500 block">
                    ART STATUS <span className="text-rose-500 ml-0.5">*</span>
                  </label>
                  <select
                    id="health-artStatus"
                    value={formData.artStatus}
                    onChange={(e) => {
                      const val = e.target.value as ARTStatus;
                      setFormData({ ...formData, artStatus: val });
                      clearFieldError('health-artStatus', 'artStatus', 'health.artStatus');
                    }}
                    onBlur={() => handleFieldBlur('health.artStatus')}
                    className="w-full h-11 px-3 text-sm font-medium text-slate-900 bg-white border border-black hover:border-black focus:border-purple-600 focus:ring-2 focus:ring-purple-400/40 focus:shadow-[0_0_10px_rgba(168,85,247,0.2)] rounded-xl transition-all shadow-2xs focus:outline-none cursor-pointer"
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
                  <div className="flex flex-col space-y-1.5 animate-fadeIn">
                    <label htmlFor="health-currentlyOnArt" className="text-[10.5px] font-black uppercase tracking-[0.16em] text-purple-900 block">
                      CURRENTLY TAKING ART? <span className="text-rose-500 ml-0.5">*</span>
                    </label>
                    <select
                      id="health-currentlyOnArt"
                      value={formData.currentlyOnArt}
                      onChange={(e) => {
                        const val = e.target.value as any;
                        setFormData({ ...formData, currentlyOnArt: val });
                        clearFieldError('health-currentlyOnArt', 'currentlyOnArt', 'health.currentlyOnArt');
                      }}
                      onBlur={() => handleFieldBlur('health.currentlyOnArt')}
                      className="w-full h-11 px-3 text-sm font-medium text-slate-900 bg-white border border-purple-600 rounded-xl focus:outline-none focus:ring-2 focus:ring-purple-400 cursor-pointer"
                    >
                      <option value="">Select Confirmation...</option>
                      <option value="Yes">Yes — Currently taking ART at receiving centre</option>
                      <option value="No">No — Not currently on treatment / transfer review</option>
                    </select>
                  </div>
                )}

                <div id="q-cli-art-num" className={getHighlightClass('q-cli-art-num')}>
                  <Input
                    id="health-artIdNumber"
                    label={artIdConfig.label}
                    required={formData.artStatus === 'On ART'}
                    value={formData.artIdNumber}
                    onChange={(e) => {
                      const val = e.target.value;
                      setFormData({ ...formData, artIdNumber: val });
                      if (val.trim().length >= 2) {
                        clearFieldError('health-artIdNumber', 'artIdNumber', 'health.artIdNumber');
                      }
                    }}
                    onBlur={() => handleFieldBlur('health.artIdNumber')}
                    error={errorsByField['health-artIdNumber']?.message}
                    placeholder="e.g. MH-PUN-00123"
                  />
                </div>

                <Input
                  id="health-artInitiationDate"
                  label={artInitiationConfig.label}
                  type="date"
                  value={formData.artInitiationDate}
                  onChange={(e) => {
                    const val = e.target.value;
                    setFormData({
                      ...formData,
                      artInitiationDate: val,
                    });
                    if (val) {
                      clearFieldError('health-artInitiationDate', 'artInitiationDate', 'health.artInitiationDate');
                    }
                  }}
                  onBlur={() => handleFieldBlur('health.artInitiationDate')}
                  error={errorsByField['health-artInitiationDate']?.message}
                />

                <div className="sm:col-span-2 relative z-30">
                  <ArtRegimenCombobox
                    id="health-artMedicineType"
                    label={regimenUIConfig.label}
                    value={formData.artMedicineType}
                    onChange={(val: string) => {
                      setFormData({ ...formData, artMedicineType: val });
                      if (val) {
                        clearFieldError('health-artMedicineType', 'artMedicineType', 'health.artMedicineType');
                      }
                    }}
                    disabled={!regimenUIConfig.isApplicable}
                    disabledExplanation={regimenUIConfig.disabledExplanation}
                    required={formData.artStatus === 'On ART'}
                    error={errorsByField['health-artMedicineType']?.message}
                    helperText={regimenUIConfig.helpText}
                  />
                </div>

                <Input
                  id="health-cd4Count"
                  label="CD4 Count (Latest)"
                  value={formData.cd4Count}
                  onChange={(e) => setFormData({ ...formData, cd4Count: e.target.value })}
                  error={errorsByField['health-cd4Count']?.message}
                  placeholder="e.g. 650 cells/mm³"
                />
              </div>
            </div>
            )}

            {/* Sub-Card 3: Diagnostics Lab Monitoring (Hb & Viral Load) */}
            {(isSectionApplicable('nutrition', selectedCategories) || isHivApplicable) && (
            <div className="bg-white/90 backdrop-blur-sm rounded-2xl border border-purple-200/90 p-4 sm:p-5 shadow-xs space-y-3.5 relative z-10">
              <div className="flex items-center justify-between border-b border-purple-100 pb-2.5">
                <div className="flex items-center space-x-2.5">
                  <div className="w-7 h-7 rounded-lg bg-purple-100 text-purple-700 flex items-center justify-center">
                    <Microscope className="w-4 h-4" />
                  </div>
                  <div>
                    <h4 className="text-xs font-black uppercase tracking-wider text-slate-800">
                      Blood Tests &amp; Lab Reports
                    </h4>
                  </div>
                </div>
              </div>

              <div className={`grid grid-cols-1 ${isSectionApplicable('nutrition', selectedCategories) && isHivApplicable ? 'lg:grid-cols-2' : ''} gap-4`}>
                {/* Part A: Hemoglobin & Anemia Staging */}
                {isSectionApplicable('nutrition', selectedCategories) && (
                <div className="p-4 rounded-xl border border-purple-100 bg-purple-50/30 space-y-3 flex flex-col justify-between">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-purple-950 flex items-center gap-1.5">
                      <Activity className="w-3.5 h-3.5 text-purple-600" />
                      Hemoglobin (Hb) Anemia Screening
                    </span>
                    <span
                      className={`px-2 py-0.5 rounded-md text-[10px] font-black uppercase tracking-wider ${
                        formData.haemoglobinGdl
                          ? hbCategory === 'Normal'
                            ? 'bg-emerald-100 text-emerald-800'
                            : hbCategory === 'Severe Anemia'
                            ? 'bg-rose-100 text-rose-800 font-black animate-pulse'
                            : 'bg-amber-100 text-amber-800'
                          : 'bg-slate-100 text-slate-500'
                      }`}
                    >
                      {formData.haemoglobinGdl ? hbCategory : 'Not Tested'}
                    </span>
                  </div>

                  <Input
                    id="health-haemoglobinGdl"
                    label="HEMOGLOBIN (G/DL)"
                    type="number"
                    step="0.1"
                    min="2"
                    max="25"
                    value={formData.haemoglobinGdl}
                    onChange={(e) => setFormData({ ...formData, haemoglobinGdl: e.target.value })}
                    error={errorsByField['health-haemoglobinGdl']?.message}
                    placeholder="e.g. 11.2"
                    unit="g/dL"
                  />

                  <p className="text-[11px] text-slate-500 leading-tight">
                    {formData.haemoglobinGdl ? (
                      Number(formData.haemoglobinGdl) < 7.0 ? (
                        <span className="text-rose-600 font-bold">🚨 Severe anemia detected (&lt; 7.0 g/dL). Urgent pediatric clinical referral recommended.</span>
                      ) : Number(formData.haemoglobinGdl) < 11.0 ? (
                        <span className="text-amber-700 font-medium">⚠️ Mild/Moderate anemia. Nutritional iron supplementation and diet tracking recommended.</span>
                      ) : (
                        <span className="text-emerald-700 font-medium">✓ Hemoglobin within normal pediatric reference range (≥ 11.0 g/dL).</span>
                      )
                    ) : (
                      'Record recent clinical lab test result. Normal threshold is ≥ 11.0 g/dL.'
                    )}
                  </p>
                </div>
                )}

                {/* Part B: Viral Load & Suppression */}
                {isHivApplicable && (
                <div className="p-4 rounded-xl border border-purple-100 bg-purple-50/30 space-y-3 flex flex-col justify-between">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-purple-950 flex items-center gap-1.5">
                      <HeartPulse className="w-3.5 h-3.5 text-purple-600" />
                      Viral Load (VL) &amp; Suppression
                    </span>
                    <span
                      className={`px-2 py-0.5 rounded-md text-[10px] font-black uppercase tracking-wider ${
                        vlPolicyResult.isUndetectable || vlPolicyResult.isSuppressed
                          ? 'bg-emerald-100 text-emerald-800'
                          : vlPolicyResult.isUnsuppressed
                          ? 'bg-rose-100 text-rose-800 font-black animate-pulse'
                          : vlPolicyResult.isNotTested
                          ? 'bg-slate-100 text-slate-500'
                          : 'bg-amber-100 text-amber-800'
                      }`}
                    >
                      {vlPolicyResult.displayBadge}
                    </span>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <div className="flex flex-col space-y-1">
                      <label htmlFor="health-vlStatus" className="text-[10px] font-black uppercase tracking-wider text-slate-500 block">
                        VL STATUS <span className="text-rose-500 ml-0.5">*</span>
                      </label>
                      <select
                        id="health-vlStatus"
                        value={formData.vlStatus}
                        onChange={(e) => setFormData({ ...formData, vlStatus: e.target.value as VLStatus })}
                        className="w-full h-11 px-2.5 text-xs font-medium text-slate-900 bg-white border border-black rounded-xl focus:outline-none focus:ring-2 focus:ring-purple-400 cursor-pointer"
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
                        label={formData.vlStatus === 'Tested > 6 months ago' ? 'VL TEST DATE (HISTORICAL)' : 'VL TEST DATE'}
                        type="date"
                        value={formData.vlDate}
                        onChange={(e) => setFormData({ ...formData, vlDate: e.target.value })}
                      />
                    ) : (
                      <div className="flex items-center text-xs text-slate-500 italic p-2 bg-slate-100/60 rounded-xl">
                        No test date applicable
                      </div>
                    )}
                  </div>

                  {formData.vlStatus === 'Not tested' ? (
                    <div className="p-3 bg-slate-100/70 border border-slate-200 rounded-xl text-xs text-slate-600">
                      Child has not undergone HIV viral load testing. Laboratory result and suppression classification are not applicable.
                    </div>
                  ) : formData.vlStatus === 'Awaiting results' ? (
                    <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl text-xs text-amber-800">
                      Viral load specimen collected; laboratory report is awaiting results. No numeric copies/mL entered.
                    </div>
                  ) : (
                    <div id="q-cli-vl" className={getHighlightClass('q-cli-vl')}>
                      <Input
                        id="health-viralLoad"
                        label={formData.vlStatus === 'Tested > 6 months ago' ? 'VIRAL LOAD RESULT (HISTORICAL >6M)' : t('viral_load', currentLanguage)}
                        value={formData.viralLoad}
                        onChange={(e) => setFormData({ ...formData, viralLoad: e.target.value })}
                        placeholder="e.g. < 50, 450, 0, or Target Not Detected"
                        helperText={vlPolicyResult.reason}
                      />
                    </div>
                  )}
                </div>
                )}
              </div>
            </div>
            )}

            {/* Sub-Card 4: Comorbidities & Co-infections */}
            {(isHivApplicable || isSectionApplicable('nutrition', selectedCategories)) && (
            <div className="bg-white/90 backdrop-blur-sm rounded-2xl border border-slate-200/90 p-4 sm:p-5 shadow-xs space-y-3">
              <div>
                <h4 className="text-xs font-black uppercase tracking-wider text-slate-800">
                  Active Co-Morbidities &amp; Health Conditions
                </h4>
                <p className="text-[11px] text-slate-500">Select all confirmed conditions requiring clinical management</p>
              </div>

              <div className="grid grid-cols-1 xs:grid-cols-2 md:grid-cols-4 gap-2.5">
                {[
                  'TB (Tuberculosis)',
                  'Hepatitis B',
                  'Hepatitis C',
                  'Any Other Health Condition (specify)',
                ].map((cond) => {
                  const isChecked = formData.otherHealthConditions.includes(cond);
                  return (
                    <label
                      key={cond}
                      className={`flex items-center space-x-2.5 min-h-[44px] py-2.5 px-3.5 rounded-xl border text-xs font-semibold cursor-pointer transition-all shadow-2xs ${
                        isChecked
                          ? 'bg-purple-50 border-purple-500 text-purple-950 font-bold ring-2 ring-purple-400/50 shadow-[0_0_12px_rgba(168,85,247,0.25)]'
                          : 'bg-white border-black text-slate-800 hover:bg-slate-50'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={isChecked}
                        onChange={(e) => {
                          if (e.target.checked) {
                            setFormData({
                              ...formData,
                              otherHealthConditions: [...formData.otherHealthConditions, cond],
                            });
                          } else {
                            setFormData({
                              ...formData,
                              otherHealthConditions: formData.otherHealthConditions.filter(
                                (c) => c !== cond
                              ),
                            });
                          }
                        }}
                        className="rounded accent-purple-600 text-purple-600 focus:ring-purple-500 shrink-0"
                      />
                      <span className="break-words leading-tight">{cond}</span>
                    </label>
                  );
                })}
              </div>

              {formData.otherHealthConditions.includes('Any Other Health Condition (specify)') && (
                <div className="pt-2 animate-in fade-in slide-in-from-top-2 duration-200">
                  <Input
                    label="SPECIFY OTHER HEALTH CONDITION DETAILS *"
                    required
                    value={formData.otherHealthConditionSpecify}
                    onChange={(e) =>
                      setFormData({ ...formData, otherHealthConditionSpecify: e.target.value })
                    }
                    placeholder="e.g. Severe Dermatitis, Asthma, Chronic Diarrhea"
                  />
                </div>
              )}
            </div>
            )}

            {/* Sub-Card 5: Disability Details */}
            <div className="bg-white/90 backdrop-blur-sm rounded-2xl border border-slate-200/90 p-4 sm:p-5 shadow-xs space-y-3">
              <div>
                <h4 className="text-xs font-black uppercase tracking-wider text-slate-800">
                  Disability Details
                </h4>
                <p className="text-[11px] text-slate-500">Record child disability status and certification</p>
              </div>

              <div id="health-hasDisability" className="space-y-1.5">
                <label className="text-[10.5px] font-black uppercase tracking-[0.16em] text-slate-500 block">
                  Is the child with disability?
                </label>
                <div className="grid grid-cols-3 gap-2">
                  {['No', 'Yes', 'Unknown'].map((opt) => (
                    <label
                      key={opt}
                      className={`flex items-center justify-center space-x-1.5 min-h-[44px] py-2 px-2 rounded-xl border text-xs font-semibold cursor-pointer transition-all shadow-2xs ${
                        formData.hasDisability === opt
                          ? 'bg-purple-50/80 border-purple-500 text-purple-950 font-bold ring-2 ring-purple-400/50 shadow-[0_0_12px_rgba(168,85,247,0.25)]'
                          : 'bg-white border-black text-slate-800 hover:bg-slate-50'
                      }`}
                    >
                      <input
                        type="radio"
                        name="hasDisability"
                        value={opt}
                        checked={formData.hasDisability === opt}
                        onChange={() => setFormData({ ...formData, hasDisability: opt })}
                        className="accent-purple-600 text-purple-600 focus:ring-purple-500 shrink-0"
                      />
                      <span>{opt}</span>
                    </label>
                  ))}
                </div>
              </div>

              {formData.hasDisability === 'Yes' && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2 animate-in fade-in duration-200">
                  <Input
                    id="health-disabilityType"
                    label="Types of Disability"
                    value={formData.disabilityType}
                    onChange={(e) => setFormData({ ...formData, disabilityType: e.target.value })}
                    error={errorsByField['health-disabilityType']?.message}
                    placeholder="e.g. Locomotor, Visual, Hearing, Intellectual"
                  />

                  <div className="flex flex-col space-y-1.5">
                    <label htmlFor="health-disabilityCertificateStatus" className="text-[10.5px] font-black uppercase tracking-[0.16em] text-slate-500 block">
                      Does the child have a disability certificate?
                    </label>
                    <select
                      id="health-disabilityCertificateStatus"
                      value={formData.disabilityCertificateStatus}
                      onChange={(e) => setFormData({ ...formData, disabilityCertificateStatus: e.target.value })}
                      className="w-full h-11 px-3 text-sm font-medium text-slate-900 bg-white border border-black hover:border-black focus:border-purple-600 focus:ring-2 focus:ring-purple-400/40 rounded-xl transition-all shadow-2xs focus:outline-none cursor-pointer"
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

        {/* SECTION 6: Nutrition Habits */}
        {isSectionApplicable('nutrition', selectedCategories) && (
        <section id="sec-nutrition" className={`neon-section relative pt-2.5 sm:pt-3 px-3 sm:px-6 pb-5 sm:pb-6 pr-3 sm:pr-13 space-y-4 scroll-mt-20 ${SC.nutrition.bg}`} style={{"--neon-mid":SC.nutrition.neonMid,"--neon-far":SC.nutrition.neonFar,"--neon-border":SC.nutrition.neonBorder} as React.CSSProperties}>
          <SectionVerticalTitle number={sectionStepNumbers['nutrition'] || '06'} title={t('sec_nutrition', currentLanguage)} colorScheme={SC.nutrition} />
          <SectionHeader prefix="Nutrition " emphasis="appetite" suffix=" & eating habits" emphasisColor="text-lime-700" borderColor="border-lime-100/80" eyebrowColor="text-lime-600/90" errorCount={errorsBySection['nutrition']?.length || 0} />

          <div className="pt-1">
            <AnimatedAppetiteSelector
              appetite={formData.appetite}
              mealsPerDay={formData.mealsPerDay}
              onAppetiteChange={(app) => setFormData((prev) => ({ ...prev, appetite: app }))}
              onMealsChange={(m) => setFormData((prev) => ({ ...prev, mealsPerDay: m }))}
              labels={{
                appetiteTitle: t('appetite', currentLanguage),
                mealsTitle: t('meals_per_day', currentLanguage),
              }}
              highlightAppetiteClass={getHighlightClass('q-nut-appetite')}
              highlightMealsClass={getHighlightClass('q-nut-meals')}
            />

            <div className="pt-3">
              <Input
                id="nutrition-malnutritionSymptoms"
                label="Symptoms of Malnutrition"
                value={formData.malnutritionSymptoms}
                onChange={(e) => setFormData({ ...formData, malnutritionSymptoms: e.target.value })}
                error={errorsByField['nutrition-malnutritionSymptoms']?.message}
                placeholder="e.g. Visible muscle wasting, edema, hair changes, severe lethargy"
              />
            </div>
          </div>
        </section>
        )}

        {/* SECTION 7: Education Status */}
        {isSectionApplicable('education', selectedCategories) && (
        <section id="sec-education" className={`neon-section relative pt-2.5 sm:pt-3 px-3 sm:px-6 pb-5 sm:pb-6 pr-3 sm:pr-13 space-y-4 scroll-mt-20 ${SC.education.bg}`} style={{"--neon-mid":SC.education.neonMid,"--neon-far":SC.education.neonFar,"--neon-border":SC.education.neonBorder} as React.CSSProperties}>
          <SectionVerticalTitle number={sectionStepNumbers['education'] || '07'} title={t('sec_education', currentLanguage)} colorScheme={SC.education} />
          <SectionHeader prefix="Child's " emphasis="learning" suffix=" & school status" emphasisColor="text-violet-600" borderColor="border-violet-100/80" eyebrowColor="text-violet-400/90" errorCount={errorsBySection['education']?.length || 0} />

          <div className="space-y-4">
            <div id="education-educationStatus" tabIndex={-1} className={`space-y-1.5 p-2 rounded-xl ${errorsByField['education-educationStatus'] ? 'bg-rose-50/50 border border-rose-400' : ''} ${getHighlightClass('q-edu-status')}`}>
              {errorsByField['education-educationStatus'] && (
                <p id="education-educationStatus-error" role="alert" className="text-xs font-semibold text-rose-600">
                  {errorsByField['education-educationStatus'].message}
                </p>
              )}
              <label className="text-[10.5px] font-black uppercase tracking-[0.16em] text-slate-500 block">
                {cleanLabel(t('edu_status', currentLanguage))} <span className="text-rose-500 ml-0.5">*</span>
              </label>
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
                    className={`flex items-center space-x-2.5 min-h-[44px] py-2.5 px-3 rounded-xl border cursor-pointer transition-all shadow-2xs ${
                      formData.educationStatus === st
                        ? 'bg-purple-50/80 border-purple-500 text-purple-950 font-bold ring-2 ring-purple-400/50 shadow-[0_0_12px_rgba(168,85,247,0.25)]'
                        : 'bg-white border-black text-slate-800 hover:bg-slate-50'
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
                      className="accent-purple-600 text-purple-600 focus:ring-purple-500 shrink-0"
                      aria-describedby={errorsByField['education-educationStatus'] ? 'education-educationStatus-error' : undefined}
                    />
                    <span className="text-xs font-semibold break-words leading-tight">{st}</span>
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
              <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-4 pt-1">
                <div id="q-edu-school" className={`sm:col-span-2 ${getHighlightClass('q-edu-school')}`}>
                  <Input
                    id="education-schoolName"
                    label={t('school_name', currentLanguage)}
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
                  <label htmlFor="education-schoolType" className="text-[10.5px] font-black uppercase tracking-[0.16em] text-slate-500 block">
                    {t('school_type', currentLanguage)}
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
                    className={`w-full h-11 px-3 text-sm font-medium text-slate-900 bg-white border rounded-xl transition-all shadow-2xs focus:outline-none cursor-pointer ${
                      errorsByField['education-schoolType']
                        ? 'border-rose-400 focus:ring-2 focus:ring-rose-200'
                        : 'border-black hover:border-black focus:border-purple-600 focus:ring-2 focus:ring-purple-400/40 focus:shadow-[0_0_10px_rgba(168,85,247,0.2)]'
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

                <div id="q-edu-class" className={`flex flex-col space-y-1.5 ${getHighlightClass('q-edu-class')}`}>
                  <label
                    htmlFor="education-currentClass"
                    className="text-[10.5px] font-black uppercase tracking-[0.16em] text-slate-500 block"
                  >
                    {t('current_class', currentLanguage)}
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
                        : 'border-black hover:border-black focus:border-purple-600 focus:ring-2 focus:ring-purple-400/40 focus:shadow-[0_0_10px_rgba(168,85,247,0.2)]'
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
                  <div id="q-edu-class-specify" className={`sm:col-span-2 ${getHighlightClass('q-edu-class-specify')}`}>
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
                  <label className="text-[10.5px] font-black uppercase tracking-[0.16em] text-slate-500 block">
                    {t('attendance', currentLanguage)}
                  </label>
                  <div className="grid grid-cols-1 xs:grid-cols-3 sm:grid-cols-3 gap-2">
                    {(['Regular', 'Irregular', 'Dropped out'] as AttendanceType[]).map((att) => (
                      <label
                        key={att}
                        className={`flex items-center justify-center space-x-1.5 min-h-[44px] py-2 px-2 rounded-xl border text-xs font-semibold cursor-pointer transition-all shadow-2xs ${
                          formData.attendance === att
                            ? 'bg-purple-50/80 border-purple-500 text-purple-950 font-bold ring-2 ring-purple-400/50 shadow-[0_0_12px_rgba(168,85,247,0.25)]'
                            : 'bg-white border-black text-slate-800 hover:bg-slate-50'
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
                          className="accent-purple-600 text-purple-600 focus:ring-purple-500 shrink-0"
                          aria-describedby={errorsByField['education-attendance'] ? 'education-attendance-error' : undefined}
                        />
                        <span>{att}</span>
                      </label>
                    ))}
                  </div>
                </div>
              </div>
            )}

            <div id="education-receivingEducationSchemeBenefit" className="space-y-1.5 pt-2">
              <label htmlFor="education-scheme-benefit" className="text-[10.5px] font-black uppercase tracking-[0.16em] text-slate-500 block">
                Is the child receiving any education-scheme benefit? <span className="text-rose-500 ml-0.5">*</span>
              </label>
              <select
                id="education-scheme-benefit"
                value={formData.receivingEducationSchemeBenefit}
                onChange={(e) => {
                  const val = e.target.value;
                  const isSchemeActive = val === 'Yes' || val === 'Applied / Under Review';
                  setFormData({
                    ...formData,
                    receivingEducationSchemeBenefit: val,
                    educationSchemeName: isSchemeActive ? formData.educationSchemeName : '',
                    educationSchemeNameSpecify: isSchemeActive ? formData.educationSchemeNameSpecify : '',
                  });
                  clearFieldError('education-scheme-benefit', 'receivingEducationSchemeBenefit', 'educationStatus.receivingEducationSchemeBenefit');
                  if (!isSchemeActive) {
                    clearFieldError('education-scheme-name', 'educationSchemeName', 'educationStatus.educationSchemeName');
                    clearFieldError('education-scheme-name-specify', 'educationSchemeNameSpecify', 'educationStatus.educationSchemeNameSpecify');
                  }
                }}
                onBlur={() => handleFieldBlur('educationStatus.receivingEducationSchemeBenefit')}
                className={`w-full h-11 px-3 text-sm font-medium text-slate-900 bg-white border rounded-xl transition-all shadow-2xs focus:outline-none cursor-pointer ${
                  errorsByField['education-scheme-benefit']
                    ? 'border-rose-400 focus:ring-2 focus:ring-rose-200'
                    : 'border-black hover:border-black focus:border-purple-600 focus:ring-2 focus:ring-purple-400/40'
                }`}
              >
                <option value="">Select Status</option>
                <option value="Yes">Yes</option>
                <option value="No">No</option>
                <option value="Applied / Under Review">Applied / Under Review</option>
                <option value="Not Applicable">Not Applicable</option>
              </select>
              {errorsByField['education-scheme-benefit'] && (
                <p id="education-scheme-benefit-error" role="alert" className="text-xs font-semibold text-rose-600">
                  {errorsByField['education-scheme-benefit'].message}
                </p>
              )}
            </div>

            {(formData.receivingEducationSchemeBenefit === 'Yes' || formData.receivingEducationSchemeBenefit === 'Applied / Under Review') && (
              <div className="space-y-4 pt-1 animate-fadeIn">
                <div id="education-scheme-name-container" className="space-y-1.5">
                  <label htmlFor="education-scheme-name" className="text-[10.5px] font-black uppercase tracking-[0.16em] text-slate-500 block">
                    WHICH EDUCATION SCHEME? <span className="text-rose-500 ml-0.5">*</span>
                  </label>
                  <select
                    id="education-scheme-name"
                    value={formData.educationSchemeName || ''}
                    onChange={(e) => {
                      const val = e.target.value;
                      const needsSpecify = isSchemeSpecifyRequired(val);
                      setFormData({
                        ...formData,
                        educationSchemeName: val,
                        educationSchemeNameSpecify: needsSpecify ? formData.educationSchemeNameSpecify : '',
                      });
                      clearFieldError('education-scheme-name', 'educationSchemeName', 'educationStatus.educationSchemeName');
                      if (!needsSpecify) {
                        clearFieldError('education-scheme-name-specify', 'educationSchemeNameSpecify', 'educationStatus.educationSchemeNameSpecify');
                      }
                    }}
                    onBlur={() => handleFieldBlur('educationStatus.educationSchemeName')}
                    className={`w-full h-11 px-3 text-sm font-medium text-slate-900 bg-white border rounded-xl transition-all shadow-2xs focus:outline-none cursor-pointer ${
                      errorsByField['education-scheme-name']
                        ? 'border-rose-400 focus:ring-2 focus:ring-rose-200'
                        : 'border-black hover:border-black focus:border-purple-600 focus:ring-2 focus:ring-purple-400/40'
                    }`}
                  >
                    <option value="">Select Education Scheme...</option>
                    {EDUCATION_SCHEME_CATEGORIES.map((cat) => (
                      <optgroup key={cat.category} label={cat.category}>
                        {cat.schemes.map((s) => (
                          <option key={s.value} value={s.value}>
                            {s.label}
                          </option>
                        ))}
                      </optgroup>
                    ))}
                  </select>
                  {errorsByField['education-scheme-name'] && (
                    <p id="education-scheme-name-error" role="alert" className="text-xs font-semibold text-rose-600">
                      {errorsByField['education-scheme-name'].message}
                    </p>
                  )}
                </div>

                {isSchemeSpecifyRequired(formData.educationSchemeName) && (
                  <div id="education-scheme-specify-container" className="space-y-1.5 animate-fadeIn">
                    <Input
                      id="education-scheme-name-specify"
                      label="SPECIFY SCHEME NAME"
                      required
                      value={formData.educationSchemeNameSpecify || ''}
                      onChange={(e) => {
                        const val = e.target.value;
                        setFormData({ ...formData, educationSchemeNameSpecify: val });
                        if (val.trim().length >= 2) {
                          clearFieldError('education-scheme-name-specify', 'educationSchemeNameSpecify', 'educationStatus.educationSchemeNameSpecify');
                        }
                      }}
                      onBlur={() => handleFieldBlur('educationStatus.educationSchemeNameSpecify')}
                      error={errorsByField['education-scheme-name-specify']?.message}
                      placeholder="e.g. Savitribai Phule Scholarship, Free Bicycle Scheme, etc."
                    />
                  </div>
                )}
              </div>
            )}
          </div>
        </section>
        )}

        {/* SECTION 8: Expenses & Programme Support */}
        {isSectionApplicable('expenses', selectedCategories) && (
        <section id="sec-expenses" className={`neon-section relative pt-2.5 sm:pt-3 px-3 sm:px-6 pb-5 sm:pb-6 pr-3 sm:pr-13 space-y-4 scroll-mt-20 ${SC.expenses.bg}`} style={{"--neon-mid":SC.expenses.neonMid,"--neon-far":SC.expenses.neonFar,"--neon-border":SC.expenses.neonBorder} as React.CSSProperties}>
          <SectionVerticalTitle number={sectionStepNumbers['expenses'] || '08'} title={t('sec_expenses', currentLanguage)} colorScheme={SC.expenses} />
          <SectionHeader prefix="Programme " emphasis="expenses" suffix=" & required support" emphasisColor="text-orange-600" borderColor="border-orange-100/80" eyebrowColor="text-orange-500/90" errorCount={errorsBySection['expenses']?.length || 0} />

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
            onCurrentExpenseChange={(field, val) => setFormData((prev) => ({ ...prev, [field]: val }))}
            onRequiredSupportChange={(field, val) => setFormData((prev) => ({ ...prev, [field]: val }))}
            onReceiptPhotoChange={(url) =>
              setFormData((prev) => ({ ...prev, feeReceiptPhotoUrl: url || '' }))
            }
            feeReceiptNotAvailable={formData.feeReceiptNotAvailable}
            onFeeReceiptNotAvailableChange={(checked) =>
              setFormData((prev) => ({ ...prev, feeReceiptNotAvailable: checked }))
            }
            feeReceiptNotAvailableReason={formData.feeReceiptNotAvailableReason}
            onFeeReceiptNotAvailableReasonChange={(reason) =>
              setFormData((prev) => ({ ...prev, feeReceiptNotAvailableReason: reason }))
            }
            onMarksheetPhotoChange={(url) =>
              setFormData((prev) => ({ ...prev, marksheetPhotoUrl: url || '' }))
            }
            marksheetNotAvailable={formData.marksheetNotAvailable}
            onMarksheetNotAvailableChange={(checked) =>
              setFormData((prev) => ({ ...prev, marksheetNotAvailable: checked }))
            }
            marksheetNotAvailableReason={formData.marksheetNotAvailableReason}
            onMarksheetNotAvailableReasonChange={(reason) =>
              setFormData((prev) => ({ ...prev, marksheetNotAvailableReason: reason }))
            }
            onRemarksChange={(rem) => setFormData((prev) => ({ ...prev, remarks: rem }))}
            errors={{
              'expenses-feeReceiptPhotoUrl': errorsByField['expenses-feeReceiptPhotoUrl']?.message || errorsByField['educationExpenses.feeReceiptPhotoUrl']?.message,
              'expenses-marksheetPhotoUrl': errorsByField['expenses-marksheetPhotoUrl']?.message || errorsByField['educationExpenses.marksheetPhotoUrl']?.message,
              'expenses-remarks': errorsByField['expenses-remarks']?.message || errorsByField['educationExpenses.remarks']?.message,
            }}
          />
        </section>
        )}

        {/* SECTION 9: Programme Approval & Final Review */}
        <section id="sec-review" className={`neon-section relative pt-2.5 sm:pt-3 px-3 sm:px-6 pb-5 sm:pb-6 pr-3 sm:pr-13 space-y-4 scroll-mt-20 ${SC.review.bg}`} style={{"--neon-mid":SC.review.neonMid,"--neon-far":SC.review.neonFar,"--neon-border":SC.review.neonBorder} as React.CSSProperties}>
          <SectionVerticalTitle number={sectionStepNumbers['review'] || '09'} title={t('sec_review', currentLanguage)} colorScheme={SC.review} />
          <SectionHeader prefix="Verify & " emphasis="submit" suffix=" this assessment" emphasisColor="text-emerald-700" borderColor="border-emerald-100/80" eyebrowColor="text-emerald-500/90" errorCount={errorsBySection['review']?.length || 0} />

          <div className="space-y-4">
            {/* Field Worker Attestation & Verification Confirmation */}
            <div
              id="review-allInfoCorrect"
              role="radiogroup"
              aria-invalid={!!errorsByField['review-allInfoCorrect']}
              tabIndex={-1}
              className={`p-4 rounded-xl border transition-all ${
                errorsByField['review-allInfoCorrect']
                  ? 'bg-rose-50/80 border-rose-400 ring-1 ring-rose-300'
                  : formData.allInfoCorrect === true
                  ? 'bg-emerald-50/70 border-emerald-300 shadow-[0_0_12px_rgba(16,185,129,0.15)]'
                  : formData.allInfoCorrect === false
                  ? 'bg-rose-50/70 border-rose-300'
                  : 'bg-white/80 border-slate-200'
              } ${getHighlightClass('q-rev-confirm')}`}
            >
              {errorsByField['review-allInfoCorrect'] && (
                <p id="review-allInfoCorrect-error" role="alert" className="text-xs font-semibold text-rose-600 mb-2">
                  {errorsByField['review-allInfoCorrect'].message}
                </p>
              )}
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <label className="text-xs font-black uppercase tracking-[0.14em] text-slate-800 block">
                    {cleanLabel(t('review_confirmed', currentLanguage))} <span className="text-rose-500 ml-0.5">*</span>
                  </label>
                  <p className="text-[11px] text-slate-500 mt-0.5">
                    I confirm that all entered details and documents have been checked and verified for accuracy.
                  </p>
                </div>
                <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 w-full sm:w-auto shrink-0">
                  <label
                    className={`flex items-center space-x-2.5 min-h-[44px] py-2 px-4 rounded-xl border cursor-pointer transition-all shadow-2xs ${
                      formData.allInfoCorrect === true
                        ? 'bg-emerald-600 border-emerald-700 text-white font-bold ring-2 ring-emerald-400/50 shadow-[0_0_12px_rgba(16,185,129,0.25)]'
                        : 'bg-white border-black text-slate-800 hover:bg-slate-50'
                    }`}
                  >
                    <input
                      type="radio"
                      name="allInfoCorrect"
                      checked={formData.allInfoCorrect === true}
                      onChange={() => {
                        setFormData({ ...formData, allInfoCorrect: true });
                        clearFieldError('review-allInfoCorrect', 'allInfoCorrect');
                      }}
                      className="accent-emerald-600 text-emerald-600 focus:ring-emerald-500 shrink-0"
                      aria-describedby={errorsByField['review-allInfoCorrect'] ? 'review-allInfoCorrect-error' : undefined}
                    />
                    <span className="text-xs font-semibold">{t('review_yes', currentLanguage)}</span>
                  </label>

                  <label
                    className={`flex items-center space-x-2.5 min-h-[44px] py-2 px-4 rounded-xl border cursor-pointer transition-all shadow-2xs ${
                      formData.allInfoCorrect === false
                        ? 'bg-rose-600 border-rose-700 text-white font-bold ring-2 ring-rose-400/50 shadow-[0_0_12px_rgba(244,63,94,0.25)]'
                        : 'bg-white border-black text-slate-800 hover:bg-slate-50'
                    }`}
                  >
                    <input
                      type="radio"
                      name="allInfoCorrect"
                      checked={formData.allInfoCorrect === false}
                      onChange={() => {
                        setFormData({ ...formData, allInfoCorrect: false });
                        clearFieldError('review-allInfoCorrect', 'allInfoCorrect');
                      }}
                      className="text-rose-600 focus:ring-rose-500 shrink-0"
                      aria-describedby={errorsByField['review-allInfoCorrect'] ? 'review-allInfoCorrect-error' : undefined}
                    />
                    <span className="text-xs font-semibold">{t('review_no', currentLanguage)}</span>
                  </label>
                </div>
              </div>
            </div>

            {/* Submitter Credentials in 3 balanced columns */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div id="q-rev-interviewer" className={getHighlightClass('q-rev-interviewer')}>
                <Input
                  id="review-formSubmittedBy"
                  name="formSubmittedBy"
                  label={t('interviewer_name', currentLanguage)}
                  required
                  value={formData.formSubmittedBy}
                  onChange={(e) => {
                    const val = e.target.value;
                    setFormData({ ...formData, formSubmittedBy: val });
                    if (val.trim().length >= 2) {
                      clearFieldError('review-formSubmittedBy', 'formSubmittedBy');
                    }
                  }}
                  error={errorsByField['review-formSubmittedBy']?.message || errorsByField['formSubmittedBy']?.message}
                  placeholder="Your full name"
                />
              </div>

              <div className="flex flex-col space-y-1">
                <span className="text-[10.5px] font-black uppercase tracking-[0.16em] text-slate-500">
                  {t('org_name', currentLanguage)}
                </span>
                <div className="h-11 px-3.5 flex items-center justify-between rounded-xl bg-slate-50 border border-slate-200 text-sm font-semibold text-slate-800">
                  <span className="truncate">{formData.organizationName || 'India HIV/AIDS Alliance'}</span>
                  <span className="inline-flex items-center gap-1 text-[10px] font-bold text-teal-700 bg-teal-50 px-2 py-0.5 rounded-md border border-teal-200/60 shrink-0">
                    <ShieldCheck className="w-3 h-3 text-teal-600" />
                    Verified
                  </span>
                </div>
              </div>

              <div className="flex flex-col space-y-1">
                <span className="text-[10.5px] font-black uppercase tracking-[0.16em] text-slate-500">
                  {t('org_email', currentLanguage)}
                </span>
                <div className="h-11 px-3.5 flex items-center justify-between rounded-xl bg-slate-50 border border-slate-200 text-sm font-semibold text-slate-800">
                  <span className="truncate">{formData.organizationEmail || 'Profile verified email'}</span>
                  <span className="inline-flex items-center gap-1 text-[10px] font-bold text-teal-700 bg-teal-50 px-2 py-0.5 rounded-md border border-teal-200/60 shrink-0">
                    <ShieldCheck className="w-3 h-3 text-teal-600" />
                    Profile
                  </span>
                </div>
              </div>
            </div>

            {/* Program Sub-Recipient & District SSR Assignment (Auto-attached from Field Worker Profile) */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 mt-3 pt-3 border-t border-slate-100">
              <Input
                id="review-srName"
                name="srName"
                label="State Sub-Recipient (SR)"
                value={formData.srName}
                onChange={(e) => setFormData({ ...formData, srName: e.target.value })}
                placeholder="State SR (from profile)"
              />
              <Input
                id="review-ssrName"
                name="ssrName"
                label="Sub-Sub-Recipient (SSR)"
                value={formData.ssrName}
                onChange={(e) => setFormData({ ...formData, ssrName: e.target.value })}
                placeholder="District SSR / Facility"
              />
            </div>
          </div>
        </section>
        </div>

        {/* Sticky Floating Bottom Action Bar (Mobile & Desktop) */}

        <div className="fixed bottom-0 left-0 right-0 z-30 bg-white/95 backdrop-blur-md border-t border-slate-200 shadow-lg px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom,0.75rem))]">
          <div className="max-w-5xl mx-auto flex flex-col gap-2">
            {/* Direct visible error banner near Submit Survey button */}
            {validationErrors.length > 0 && (
              <div
                role="alert"
                className="flex items-center justify-between gap-2 px-3 py-1.5 rounded-lg bg-rose-50 border border-rose-300 text-rose-800 text-xs font-semibold shadow-xs"
              >
                <div className="flex items-center gap-1.5 truncate">
                  <AlertTriangle className="h-4 w-4 shrink-0 text-rose-600" />
                  <span className="truncate">
                    Please correct {validationErrors.length} {validationErrors.length === 1 ? 'issue' : 'issues'}:{' '}
                    <strong className="underline decoration-rose-400">
                      {validationErrors[0]?.label}
                    </strong>{' '}
                    ({validationErrors[0]?.message})
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => navigateToValidationError(validationErrors[0])}
                  className="shrink-0 px-2 py-0.5 rounded bg-rose-600 hover:bg-rose-700 text-white font-bold text-[11px] cursor-pointer"
                >
                  Review Error
                </button>
              </div>
            )}

            <div className="flex flex-col sm:flex-row items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs w-full sm:w-auto justify-between sm:justify-start">
              <span className="font-mono font-bold text-purple-950 truncate max-w-[130px]" title={formData.artNumber}>
                {formData.artNumber || 'ID Pending'}
              </span>
              <span className="text-slate-400">•</span>
              <span className="text-slate-600 shrink-0">
                Grant: <strong className="text-purple-950 font-bold">₹{totalRequiredSupport}</strong>
              </span>
              <span className="text-slate-400">•</span>
              <span className="text-slate-600 shrink-0">
                Signature:{' '}
                {hasSavedSignature ? (
                  <strong className="text-emerald-700">Captured</strong>
                ) : (
                  <strong className="text-amber-700">Pending</strong>
                )}
              </span>
            </div>

            <div className="flex items-center space-x-3 w-full sm:w-auto justify-end">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={handleManualSaveDraft}
                className="w-full sm:w-auto touch-target min-h-[44px]"
              >
                <Save className="h-4 w-4 mr-1.5" />
                <span>{t('save_draft', currentLanguage)}</span>
              </Button>

              <Button
                type="button"
                variant="primary"
                size="sm"
                id="btn-submit-survey"
                onClick={handleSubmit}
                isLoading={isSubmitting}
                className="w-full sm:w-auto bg-purple-700 hover:bg-purple-800 text-white shadow-xs font-bold touch-target min-h-[44px]"
              >
                <Send className="h-4 w-4 mr-1.5" />
                <span>{t('submit_survey', currentLanguage)}</span>
              </Button>
            </div>
          </div>
          </div>
        </div>
        </>
        )}
      </div>

      {/* Phase D: Back Navigation Draft Confirmation Modal */}
      <BackDraftConfirmationModal
        isOpen={showBackConfirmModal}
        onSaveDraft={handleModalSaveDraft}
        onDiscard={handleModalDiscard}
        onContinueEditing={handleModalContinueEditing}
        isSaving={isModalSaving}
      />
    </AppShell>
  );
}

