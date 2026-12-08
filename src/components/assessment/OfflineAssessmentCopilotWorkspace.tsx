'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import {
  Sparkles,
  Save,
  RefreshCw,
  CheckCircle2,
  AlertTriangle,
  ShieldCheck,
  Check,
  X,
  Wifi,
  WifiOff,
  ArrowLeft,
  ClipboardCheck,
  Lock,
  Loader2,
} from 'lucide-react';
import { useEvaluationAccess } from '@/lib/auth/evaluationAccess';
import { EvaluationLoginModal } from '@/components/auth/EvaluationLoginModal';
import {
  Assessment83Schema,
  IFSC_REGEX,
  computeClinicalMetricsDeterministic,
  computeEducationTotal,
  isValidAadhaarVerhoeff,
  validateAssessmentForSubmission,
  type Assessment83,
} from '@/lib/schemas/assessment83';
import {
  flushSyncQueue,
  listPendingSyncAssessments,
  saveOfflineAssessment,
} from '@/lib/offline/assessmentDb';
import { runUnstructuredIntakeParser } from '@/features/copilot/copilotTools';
import { sanitizeCopilotText } from '@/lib/security/piiRedactor';
import type { CopilotProposedFieldDiff } from '@/features/copilot/copilotTypes';

function createInitialRecord(): Assessment83 {
  const randomSuffix = Math.random().toString(36).slice(2, 6).toUpperCase();
  return Assessment83Schema.parse({
    uniqueId: `DRAFT-${Date.now().toString(36).toUpperCase()}-${randomSuffix}`,
    visitDate: new Date().toISOString().split('T')[0],
  });
}

export function OfflineAssessmentCopilotWorkspace() {
  const { user, isUnlocked, isLoaded } = useEvaluationAccess();
  const [isLoginOpen, setIsLoginOpen] = useState(false);

  const [record, setRecord] = useState<Assessment83>(() => createInitialRecord());
  const [notesInput, setNotesInput] = useState('');
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [engineUsed, setEngineUsed] = useState<'air_gapped_adk' | 'offline_deterministic'>(
    'offline_deterministic'
  );
  const [assistantSummary, setAssistantSummary] = useState<string>('');
  const [proposedDiffs, setProposedDiffs] = useState<CopilotProposedFieldDiff[]>([]);
  const [clinicalFlags, setClinicalFlags] = useState<string[]>([]);
  const [pendingSyncCount, setPendingSyncCount] = useState<number>(0);
  const [isOnline, setIsOnline] = useState<boolean>(
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [statusBanner, setStatusBanner] = useState<string | null>(null);
  const [sessionId] = useState<string>(() => `ses_${Date.now().toString(36)}`);

  useEffect(() => {
    const updateNet = () => setIsOnline(navigator.onLine);
    window.addEventListener('online', updateNet);
    window.addEventListener('offline', updateNet);
    return () => {
      window.removeEventListener('online', updateNet);
      window.removeEventListener('offline', updateNet);
    };
  }, []);

  const refreshPendingCount = useCallback(async () => {
    try {
      const pending = await listPendingSyncAssessments();
      setPendingSyncCount(pending.length);
    } catch {
      setPendingSyncCount(0);
    }
  }, []);

  useEffect(() => {
    void refreshPendingCount();
  }, [refreshPendingCount]);

  // Always compute deterministic education total and clinical preview
  const liveEduTotal = useMemo(() => computeEducationTotal(record), [record]);
  const liveClinical = useMemo(
    () =>
      computeClinicalMetricsDeterministic({
        weightKg: record.currentWeightKg,
        heightCm: record.currentHeightCm,
        hemoglobinGdL: record.hemoglobinGdL,
        ageYears: record.age,
        viralLoad: record.viralLoad,
        vlStatus: record.vlStatus,
        malnutritionSymptoms: record.symptomsOfMalnutrition,
      }),
    [record]
  );

  const liveValidation = useMemo(
    () =>
      validateAssessmentForSubmission({
        ...record,
        totalAnnualEducationCost: liveEduTotal,
        bmi: liveClinical.proposedFields.bmi ?? record.bmi,
        bmiCategory: liveClinical.proposedFields.bmiCategory ?? record.bmiCategory,
        hbCategory: liveClinical.proposedFields.hbCategory ?? record.hbCategory,
        vlCategory: liveClinical.proposedFields.vlCategory ?? record.vlCategory,
      }),
    [liveClinical, liveEduTotal, record]
  );

  const updateField = useCallback(<K extends keyof Assessment83>(field: K, value: Assessment83[K]) => {
    setRecord((prev) => {
      const next = { ...prev, [field]: value };
      next.totalAnnualEducationCost = computeEducationTotal(next);
      return next;
    });
  }, []);

  const buildDiffList = useCallback(
    (proposedFields: Record<string, unknown>): CopilotProposedFieldDiff[] => {
      const diffs: CopilotProposedFieldDiff[] = [];
      for (const [field, val] of Object.entries(proposedFields)) {
        if (field === 'reviewConfirmed' || field === 'approvedAllianceIndia') continue;
        if (val === undefined || val === null || val === '') continue;
        const currentVal = (record as Record<string, unknown>)[field];
        const currentStr =
          currentVal === undefined || currentVal === null || currentVal === ''
            ? '—'
            : Array.isArray(currentVal)
            ? currentVal.join(', ')
            : String(currentVal);
        const proposedStr = Array.isArray(val) ? val.join(', ') : String(val);
        if (currentStr === proposedStr) continue;
        diffs.push({
          field,
          label: field.replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase()),
          currentValue: currentStr,
          proposedValue: Array.isArray(val) ? val.join(', ') : (val as string | number),
        });
      }
      return diffs;
    },
    [record]
  );

  const handleRunAssistant = useCallback(
    async (mode: 'extract_notes' | 'validate_and_compute') => {
      setIsAnalyzing(true);
      try {
        const sanitizedNotes = sanitizeCopilotText(notesInput);

        if (isOnline && isUnlocked) {
          try {
            const res = await fetch('/api/agent/assist', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                sessionId,
                mode,
                notes: mode === 'extract_notes' ? sanitizedNotes : undefined,
                currentRecord: {
                  ...record,
                  totalAnnualEducationCost: liveEduTotal,
                },
              }),
            });

            if (res.ok) {
              const data = await res.json();
              setEngineUsed('air_gapped_adk');
              setAssistantSummary(data.summary || 'Air-gapped ADK inspection complete.');
              setProposedDiffs(buildDiffList(data.proposedFields || {}));
              setClinicalFlags(Array.isArray(data.clinicalFlags) ? data.clinicalFlags : []);
              setIsAnalyzing(false);
              return;
            }

            const errPayload = await res.json().catch(() => null);
            if (errPayload?.fallbackDeterministic) {
              setEngineUsed('offline_deterministic');
              setAssistantSummary(
                'Local ADK sidecar offline — fell back seamlessly to deterministic rules.'
              );
              setProposedDiffs(
                buildDiffList(errPayload.fallbackDeterministic.proposedFields || {})
              );
              setClinicalFlags(
                Array.isArray(errPayload.fallbackDeterministic.clinicalFlags)
                  ? errPayload.fallbackDeterministic.clinicalFlags
                  : []
              );
              setIsAnalyzing(false);
              return;
            }
          } catch {
            // Fall back smoothly to deterministic in-browser tools below
          }
        }

        // Pure in-browser zero-network deterministic mode
        setEngineUsed('offline_deterministic');
        const combinedProposed: Record<string, unknown> = {
          ...liveClinical.proposedFields,
          totalAnnualEducationCost: liveEduTotal,
        };
        const flags = liveClinical.clinicalFlags.map((f) => f.message);

        if (mode === 'extract_notes' && sanitizedNotes.trim()) {
          const parsedNotes = runUnstructuredIntakeParser(sanitizedNotes);
          for (const d of parsedNotes.proposedDiffs) {
            combinedProposed[d.field] = d.proposedValue;
          }
          flags.push(...parsedNotes.clinicalFlags);
          setAssistantSummary(parsedNotes.narrative);
        } else {
          setAssistantSummary(
            `Offline deterministic check complete: ₹${liveEduTotal.toLocaleString(
              'en-IN'
            )} total education support; ${liveValidation.errors.length} validation item(s).`
          );
        }

        setProposedDiffs(buildDiffList(combinedProposed));
        setClinicalFlags(Array.from(new Set(flags)));
      } finally {
        setIsAnalyzing(false);
      }
    },
    [
      buildDiffList,
      isOnline,
      isUnlocked,
      liveClinical,
      liveEduTotal,
      liveValidation.errors.length,
      notesInput,
      record,
      sessionId,
    ]
  );

  const handleDiffDecision = useCallback(
    (diff: CopilotProposedFieldDiff, accept: boolean) => {
      if (diff.field === 'reviewConfirmed' || diff.field === 'approvedAllianceIndia') {
        return;
      }
      setProposedDiffs((prev) =>
        prev.map((d) =>
          d.field === diff.field ? { ...d, accepted: accept, rejected: !accept } : d
        )
      );
      if (accept) {
        setRecord((prev) => {
          const next = {
            ...prev,
            [diff.field]:
              diff.field === 'symptomsOfMalnutrition' || diff.field === 'typesOfDisability'
                ? String(diff.proposedValue)
                    .split(',')
                    .map((s) => s.trim())
                    .filter(Boolean)
                : diff.proposedValue,
          } as Assessment83;
          next.totalAnnualEducationCost = computeEducationTotal(next);
          return next;
        });
      }
    },
    []
  );

  const handleSaveOfflineDraft = useCallback(async () => {
    const merged = Assessment83Schema.parse({
      ...record,
      submittedBy: record.submittedBy || user?.name || user?.userId || 'field-worker',
      bmi: liveClinical.proposedFields.bmi ?? record.bmi,
      bmiCategory: liveClinical.proposedFields.bmiCategory ?? record.bmiCategory,
      hbCategory: liveClinical.proposedFields.hbCategory ?? record.hbCategory,
      vlCategory: liveClinical.proposedFields.vlCategory ?? record.vlCategory,
      totalAnnualEducationCost: liveEduTotal,
      approvedAllianceIndia: 'Pending',
    });
    const saved = await saveOfflineAssessment(merged, { bumpRevision: true });
    setRecord(saved);
    await refreshPendingCount();
    setStatusBanner(
      `Saved ${saved.uniqueId} (Rev ${saved.revisionNumber}) to IndexedDB offline sync queue.`
    );
    setTimeout(() => setStatusBanner(null), 4000);
  }, [liveClinical, liveEduTotal, record, refreshPendingCount, user]);

  const handleFlushQueue = useCallback(async () => {
    const result = await flushSyncQueue('/api/sync');
    await refreshPendingCount();
    setStatusBanner(
      `Sync flush completed: ${result.synced} synced, ${result.failed} deferred.`
    );
    setTimeout(() => setStatusBanner(null), 4000);
  }, [refreshPendingCount]);

  const aadhaarValue = record.childAadhaarNumber.replace(/[\s-]/g, '');
  const aadhaarCheckState = !aadhaarValue
    ? 'empty'
    : isValidAadhaarVerhoeff(aadhaarValue)
    ? 'valid'
    : 'invalid';

  const ifscValue = record.bankIfscCode.trim().toUpperCase();
  const ifscCheckState = !ifscValue
    ? 'empty'
    : IFSC_REGEX.test(ifscValue)
    ? 'valid'
    : 'invalid';

  return (
    <div className="max-w-7xl mx-auto pb-12 space-y-5">
      {/* Header Bar */}
      <div className="bg-white rounded-3xl border border-slate-200 p-4 sm:p-5 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <Link
            href="/supervisor/assessments"
            className="p-2 rounded-xl border border-slate-200 text-slate-600 hover:bg-slate-100 transition-colors"
            title="Back to Supervisor Linelist"
          >
            <ArrowLeft className="h-4 w-4" />
          </Link>
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h1 className="text-lg font-extrabold text-slate-900">
                Offline Assessment & Intake Copilot
              </h1>
              <span
                className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold border ${
                  isOnline
                    ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                    : 'bg-amber-50 text-amber-800 border-amber-200'
                }`}
              >
                {isOnline ? <Wifi className="h-3 w-3" /> : <WifiOff className="h-3 w-3" />}
                {isOnline ? 'Online (Sync Ready)' : 'Offline Mode (IndexedDB)'}
              </span>
            </div>
            <p className="text-xs text-slate-500 mt-0.5">
              Canonical 83-field offline draft studio with Verhoeff KYC checks, deterministic clinical rules & local ADK extraction.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {!isUnlocked && isLoaded && (
            <button
              type="button"
              onClick={() => setIsLoginOpen(true)}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-full border border-indigo-200 bg-indigo-50 text-indigo-900 text-xs font-bold hover:bg-indigo-100 cursor-pointer"
            >
              <Lock className="h-3.5 w-3.5" />
              <span>Sign In for Live Sync</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => void handleSaveOfflineDraft()}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-slate-900 text-white text-xs font-bold hover:bg-slate-800 cursor-pointer"
          >
            <Save className="h-3.5 w-3.5" />
            <span>Save Offline Draft</span>
          </button>
          <button
            type="button"
            disabled={!isOnline || pendingSyncCount === 0}
            onClick={() => void handleFlushQueue()}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full border border-sky-300 bg-sky-50 text-sky-950 text-xs font-bold hover:bg-sky-100 disabled:opacity-45 cursor-pointer"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>Sync Queue ({pendingSyncCount})</span>
          </button>
        </div>
      </div>

      {statusBanner && (
        <div className="px-4 py-3 rounded-2xl bg-emerald-50 border border-emerald-200 text-xs font-semibold text-emerald-900 flex items-center gap-2">
          <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
          <span>{statusBanner}</span>
        </div>
      )}

      {/* Main Two-Column Layout: 6-Section Form + Local AI Copilot Sidebar */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        <div className="lg:col-span-8 space-y-5">
          {/* Section 1: Metadata & Consent */}
          <section className="bg-white rounded-2xl border border-slate-200 p-4 sm:p-5 space-y-3 shadow-2xs">
            <h2 className="text-sm font-extrabold text-slate-900">
              Section 1 · Metadata & Consent
            </h2>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
              <label className="space-y-1">
                <span className="font-semibold text-slate-600">Unique Draft ID</span>
                <input
                  type="text"
                  value={record.uniqueId}
                  onChange={(e) => updateField('uniqueId', e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-slate-50 font-mono text-xs"
                />
              </label>
              <label className="space-y-1">
                <span className="font-semibold text-slate-600">Visit Date</span>
                <input
                  type="date"
                  value={record.visitDate}
                  onChange={(e) => updateField('visitDate', e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200"
                />
              </label>
              <label className="space-y-1">
                <span className="font-semibold text-slate-600">Interviewer Name</span>
                <input
                  type="text"
                  value={record.interviewerName}
                  onChange={(e) => updateField('interviewerName', e.target.value)}
                  placeholder="ORW / Caseworker name"
                  className="w-full px-3 py-2 rounded-xl border border-slate-200"
                />
              </label>
            </div>
            <label className="flex items-center gap-2 text-xs font-semibold text-slate-800 pt-1 cursor-pointer">
              <input
                type="checkbox"
                checked={record.consentObtained}
                onChange={(e) => updateField('consentObtained', e.target.checked)}
                className="h-4 w-4 rounded border-slate-300 text-indigo-600"
              />
              <span>Caregiver Informed Consent Obtained (Mandatory)</span>
            </label>
          </section>

          {/* Section 2: Demographics */}
          <section className="bg-white rounded-2xl border border-slate-200 p-4 sm:p-5 space-y-3 shadow-2xs">
            <h2 className="text-sm font-extrabold text-slate-900">
              Section 2 · Child & Caregiver Demographics
            </h2>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
              <label className="space-y-1">
                <span className="font-semibold text-slate-600">Child Name</span>
                <input
                  type="text"
                  value={record.childName}
                  onChange={(e) => updateField('childName', e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200"
                />
              </label>
              <label className="space-y-1">
                <span className="font-semibold text-slate-600">Age (Years)</span>
                <input
                  type="number"
                  value={record.age ?? ''}
                  onChange={(e) =>
                    updateField('age', e.target.value === '' ? null : Number(e.target.value))
                  }
                  className="w-full px-3 py-2 rounded-xl border border-slate-200"
                />
              </label>
              <label className="space-y-1">
                <span className="font-semibold text-slate-600">Gender</span>
                <select
                  value={record.gender}
                  onChange={(e) => updateField('gender', e.target.value as Assessment83['gender'])}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-white"
                >
                  <option value="">Select</option>
                  <option value="Female">Female</option>
                  <option value="Male">Male</option>
                  <option value="Transgender">Transgender</option>
                  <option value="Other">Other</option>
                </select>
              </label>
              <label className="space-y-1">
                <span className="font-semibold text-slate-600">State</span>
                <input
                  type="text"
                  value={record.state}
                  onChange={(e) => updateField('state', e.target.value)}
                  placeholder="Maharashtra"
                  className="w-full px-3 py-2 rounded-xl border border-slate-200"
                />
              </label>
              <label className="space-y-1">
                <span className="font-semibold text-slate-600">District</span>
                <input
                  type="text"
                  value={record.district}
                  onChange={(e) => updateField('district', e.target.value)}
                  placeholder="Jalna"
                  className="w-full px-3 py-2 rounded-xl border border-slate-200"
                />
              </label>
              <label className="space-y-1">
                <span className="font-semibold text-slate-600">Orphan Status</span>
                <input
                  type="text"
                  value={record.orphanStatus}
                  onChange={(e) => updateField('orphanStatus', e.target.value)}
                  placeholder="Single / Double / Both parents alive"
                  className="w-full px-3 py-2 rounded-xl border border-slate-200"
                />
              </label>
            </div>
          </section>

          {/* Section 3: Banking & KYC */}
          <section className="bg-white rounded-2xl border border-slate-200 p-4 sm:p-5 space-y-3 shadow-2xs">
            <h2 className="text-sm font-extrabold text-slate-900">
              Section 3 · Banking & Identity KYC
            </h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <label className="space-y-1">
                <span className="font-semibold text-slate-600">Account Holder Name</span>
                <input
                  type="text"
                  value={record.bankAccountHolderName}
                  onChange={(e) => updateField('bankAccountHolderName', e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200"
                />
              </label>
              <label className="space-y-1">
                <span className="font-semibold text-slate-600">Bank Account Number</span>
                <input
                  type="text"
                  value={record.bankAccountNumber}
                  onChange={(e) => updateField('bankAccountNumber', e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 font-mono"
                />
              </label>
              <label className="space-y-1">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-slate-600">IFSC Code</span>
                  {ifscCheckState === 'valid' && (
                    <span className="text-[10px] font-bold text-emerald-700">Valid IFSC</span>
                  )}
                  {ifscCheckState === 'invalid' && (
                    <span className="text-[10px] font-bold text-rose-700">Invalid IFSC</span>
                  )}
                </div>
                <input
                  type="text"
                  value={record.bankIfscCode}
                  onChange={(e) => updateField('bankIfscCode', e.target.value.toUpperCase())}
                  placeholder="SBIN0001234"
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 font-mono uppercase"
                />
              </label>
              <label className="space-y-1">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-slate-600">Child Aadhaar (Verhoeff)</span>
                  {aadhaarCheckState === 'valid' && (
                    <span className="text-[10px] font-bold text-emerald-700">Checksum OK</span>
                  )}
                  {aadhaarCheckState === 'invalid' && (
                    <span className="text-[10px] font-bold text-rose-700">Checksum Error</span>
                  )}
                </div>
                <input
                  type="text"
                  value={record.childAadhaarNumber}
                  onChange={(e) => updateField('childAadhaarNumber', e.target.value)}
                  placeholder="12-digit Aadhaar"
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 font-mono"
                />
              </label>
            </div>
          </section>

          {/* Section 4 & 5: Household + Clinical, Nutrition & HIV Care */}
          <section className="bg-white rounded-2xl border border-slate-200 p-4 sm:p-5 space-y-3 shadow-2xs">
            <h2 className="text-sm font-extrabold text-slate-900">
              Section 4 & 5 · Clinical, Nutrition & HIV Care
            </h2>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
              <label className="space-y-1">
                <span className="font-semibold text-slate-600">Weight (kg)</span>
                <input
                  type="number"
                  step="0.1"
                  value={record.currentWeightKg ?? ''}
                  onChange={(e) =>
                    updateField(
                      'currentWeightKg',
                      e.target.value === '' ? null : Number(e.target.value)
                    )
                  }
                  className="w-full px-3 py-2 rounded-xl border border-slate-200"
                />
              </label>
              <label className="space-y-1">
                <span className="font-semibold text-slate-600">Height (cm)</span>
                <input
                  type="number"
                  step="0.1"
                  value={record.currentHeightCm ?? ''}
                  onChange={(e) =>
                    updateField(
                      'currentHeightCm',
                      e.target.value === '' ? null : Number(e.target.value)
                    )
                  }
                  className="w-full px-3 py-2 rounded-xl border border-slate-200"
                />
              </label>
              <div className="space-y-1">
                <span className="font-semibold text-slate-600">Auto BMI / Category</span>
                <div className="px-3 py-2 rounded-xl border border-slate-200 bg-slate-50 font-bold text-slate-800">
                  {liveClinical.proposedFields.bmi !== undefined
                    ? `${liveClinical.proposedFields.bmi} · ${liveClinical.proposedFields.bmiCategory}`
                    : 'Enter weight & height'}
                </div>
              </div>
              <label className="space-y-1">
                <span className="font-semibold text-slate-600">Hemoglobin (g/dL)</span>
                <input
                  type="number"
                  step="0.1"
                  value={record.hemoglobinGdL ?? ''}
                  onChange={(e) =>
                    updateField(
                      'hemoglobinGdL',
                      e.target.value === '' ? null : Number(e.target.value)
                    )
                  }
                  className="w-full px-3 py-2 rounded-xl border border-slate-200"
                />
              </label>
              <label className="space-y-1">
                <span className="font-semibold text-slate-600">ART Status</span>
                <select
                  value={record.artStatus}
                  onChange={(e) =>
                    updateField('artStatus', e.target.value as Assessment83['artStatus'])
                  }
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-white"
                >
                  <option value="">Select</option>
                  <option value="On ART">On ART</option>
                  <option value="Pre-ART">Pre-ART</option>
                  <option value="Not on ART">Not on ART</option>
                  <option value="Defaulted / Interrupted">Defaulted / Interrupted</option>
                  <option value="Transferred In">Transferred In</option>
                  <option value="HIV Negative">HIV Negative</option>
                  <option value="Unknown">Unknown</option>
                </select>
              </label>
              <label className="space-y-1">
                <span className="font-semibold text-slate-600">Viral Load (copies/mL)</span>
                <input
                  type="number"
                  value={record.viralLoad ?? ''}
                  onChange={(e) =>
                    updateField('viralLoad', e.target.value === '' ? null : Number(e.target.value))
                  }
                  className="w-full px-3 py-2 rounded-xl border border-slate-200"
                />
              </label>
              <label className="space-y-1">
                <span className="font-semibold text-slate-600">ART ID Number</span>
                <input
                  type="text"
                  value={record.artIdNumber}
                  onChange={(e) => updateField('artIdNumber', e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 font-mono"
                />
              </label>
              <label className="space-y-1">
                <span className="font-semibold text-slate-600">Type of ART Medicines</span>
                <input
                  type="text"
                  value={record.typeOfArtMedicines}
                  onChange={(e) => updateField('typeOfArtMedicines', e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200"
                />
              </label>
              <label className="space-y-1">
                <span className="font-semibold text-slate-600">Monthly Income (INR)</span>
                <input
                  type="number"
                  value={record.monthlyIncome ?? ''}
                  onChange={(e) =>
                    updateField(
                      'monthlyIncome',
                      e.target.value === '' ? null : Number(e.target.value)
                    )
                  }
                  className="w-full px-3 py-2 rounded-xl border border-slate-200"
                />
              </label>
            </div>
          </section>

          {/* Section 6: Education & Expenses + Human Governance Gate */}
          <section className="bg-white rounded-2xl border border-slate-200 p-4 sm:p-5 space-y-3 shadow-2xs">
            <div className="flex items-center justify-between flex-wrap gap-2">
              <h2 className="text-sm font-extrabold text-slate-900">
                Section 6 · Education Support & Governance Lock
              </h2>
              <span className="px-2.5 py-1 rounded-full bg-indigo-50 border border-indigo-200 text-xs font-extrabold text-indigo-900">
                Computed Total: ₹{liveEduTotal.toLocaleString('en-IN')}
              </span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
              <label className="space-y-1">
                <span className="font-semibold text-slate-600">Education Status</span>
                <select
                  value={record.educationStatus}
                  onChange={(e) =>
                    updateField(
                      'educationStatus',
                      e.target.value as Assessment83['educationStatus']
                    )
                  }
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-white"
                >
                  <option value="">Select</option>
                  <option value="Currently attending school">Currently attending school</option>
                  <option value="Enrolled">Enrolled</option>
                  <option value="Dropout">Dropout</option>
                  <option value="Never Enrolled">Never Enrolled</option>
                  <option value="Not In School">Not In School</option>
                  <option value="Too Young">Too Young</option>
                </select>
              </label>
              <label className="space-y-1">
                <span className="font-semibold text-slate-600">School Name</span>
                <input
                  type="text"
                  value={record.schoolName}
                  onChange={(e) => updateField('schoolName', e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200"
                />
              </label>
              <label className="space-y-1">
                <span className="font-semibold text-slate-600">Current Class</span>
                <input
                  type="text"
                  value={record.currentClass}
                  onChange={(e) => updateField('currentClass', e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200"
                />
              </label>
              <label className="space-y-1">
                <span className="font-semibold text-slate-600">School Fees (₹)</span>
                <input
                  type="number"
                  value={record.schoolFees ?? 0}
                  onChange={(e) => updateField('schoolFees', Number(e.target.value) || 0)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200"
                />
              </label>
              <label className="space-y-1">
                <span className="font-semibold text-slate-600">Books & Stationery (₹)</span>
                <input
                  type="number"
                  value={record.schoolBooks ?? 0}
                  onChange={(e) => updateField('schoolBooks', Number(e.target.value) || 0)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200"
                />
              </label>
              <label className="space-y-1">
                <span className="font-semibold text-slate-600">Uniform & Transport (₹)</span>
                <input
                  type="number"
                  value={record.schoolUniform ?? 0}
                  onChange={(e) => updateField('schoolUniform', Number(e.target.value) || 0)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200"
                />
              </label>
            </div>

            <div className="pt-3 border-t border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <label className="flex items-center gap-2 text-xs font-bold text-slate-900 cursor-pointer">
                <input
                  type="checkbox"
                  checked={record.reviewConfirmed}
                  onChange={(e) => updateField('reviewConfirmed', e.target.checked)}
                  className="h-4 w-4 rounded border-slate-300 text-indigo-600"
                />
                <span>Human Review Confirmed (AI never auto-checks this box)</span>
              </label>
              <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-amber-50 border border-amber-200 text-[11px] font-bold text-amber-900">
                <ShieldCheck className="h-3.5 w-3.5 text-amber-700" />
                Alliance Approval: {record.approvedAllianceIndia} (Human Gate Locked)
              </span>
            </div>
          </section>
        </div>

        {/* Right Sticky Local AI Field Copilot */}
        <aside className="lg:col-span-4 bg-white rounded-3xl border border-indigo-200 p-4 sm:p-5 shadow-sm lg:sticky lg:top-4 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <div className="h-8 w-8 rounded-xl bg-gradient-to-br from-indigo-600 to-sky-500 flex items-center justify-center text-white">
                <Sparkles className="h-4 w-4" />
              </div>
              <div>
                <h2 className="text-sm font-extrabold text-slate-900">Local Field Intake Copilot</h2>
                <p className="text-[10px] font-bold text-slate-500">
                  {engineUsed === 'air_gapped_adk'
                    ? 'Connected: Local Loopback ADK (:8000)'
                    : 'Active: Offline Deterministic Rules'}
                </p>
              </div>
            </div>
          </div>

          <div className="space-y-2">
            <label className="block text-xs font-bold text-slate-700">
              Field Interview Notes (English / Hindi Devanagari)
            </label>
            <textarea
              rows={4}
              value={notesInput}
              onChange={(e) => setNotesInput(e.target.value)}
              placeholder="e.g. Child age 11 Female Jalna weight 24 kg height 130 cm Hb 6.8 VL 2400 On ART school fees 4500 books 1200"
              className="w-full px-3 py-2.5 rounded-2xl border border-slate-200 bg-slate-50 text-xs focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500/25"
            />
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                disabled={isAnalyzing}
                onClick={() => void handleRunAssistant('extract_notes')}
                className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-indigo-600 text-white text-xs font-bold hover:bg-indigo-700 disabled:opacity-50 cursor-pointer"
              >
                {isAnalyzing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
                <span>Extract Notes</span>
              </button>
              <button
                type="button"
                disabled={isAnalyzing}
                onClick={() => void handleRunAssistant('validate_and_compute')}
                className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl border border-slate-200 bg-slate-50 text-slate-800 text-xs font-bold hover:bg-slate-100 disabled:opacity-50 cursor-pointer"
              >
                <ClipboardCheck className="h-3.5 w-3.5 text-indigo-600" />
                <span>Audit Clinical & KYC</span>
              </button>
            </div>
          </div>

          {assistantSummary && (
            <div className="p-3 rounded-2xl bg-indigo-50/70 border border-indigo-200 text-xs text-indigo-950 leading-relaxed">
              {assistantSummary}
            </div>
          )}

          {/* Proposed Field Diffs with Explicit Accept / Reject */}
          {proposedDiffs.length > 0 && (
            <div className="space-y-2">
              <p className="text-[11px] font-extrabold uppercase tracking-wider text-slate-500">
                Proposed Field Updates (Human Review)
              </p>
              <div className="space-y-1.5 max-h-60 overflow-y-auto pr-1">
                {proposedDiffs.map((diff) => (
                  <div
                    key={diff.field}
                    className="p-2.5 rounded-xl border border-amber-200 bg-amber-50/60 flex items-center justify-between gap-2 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="font-bold text-slate-900">{diff.label}</div>
                      <div className="text-[11px] text-slate-600 truncate">
                        {diff.currentValue} →{' '}
                        <span className="font-bold text-indigo-900">{String(diff.proposedValue)}</span>
                      </div>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => handleDiffDecision(diff, true)}
                        className={`p-1.5 rounded-lg border cursor-pointer ${
                          diff.accepted
                            ? 'bg-emerald-600 border-emerald-600 text-white'
                            : 'bg-white border-emerald-200 text-emerald-700 hover:bg-emerald-50'
                        }`}
                        title="Accept proposal"
                        aria-label={`Accept ${diff.field}`}
                      >
                        <Check className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDiffDecision(diff, false)}
                        className={`p-1.5 rounded-lg border cursor-pointer ${
                          diff.rejected
                            ? 'bg-rose-600 border-rose-600 text-white'
                            : 'bg-white border-rose-200 text-rose-700 hover:bg-rose-50'
                        }`}
                        title="Reject proposal"
                        aria-label={`Reject ${diff.field}`}
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Clinical Alerts */}
          {(clinicalFlags.length > 0 || liveClinical.clinicalFlags.length > 0) && (
            <div className="space-y-1.5">
              <p className="text-[11px] font-extrabold uppercase tracking-wider text-rose-700">
                Clinical Flags (NACO 2021)
              </p>
              <div className="space-y-1">
                {Array.from(
                  new Set([
                    ...clinicalFlags,
                    ...liveClinical.clinicalFlags.map((f) => f.message),
                  ])
                ).map((flag, i) => (
                  <div
                    key={i}
                    className="p-2 rounded-xl bg-rose-50 border border-rose-200 text-[11px] text-rose-900 flex items-start gap-1.5"
                  >
                    <AlertTriangle className="h-3.5 w-3.5 text-rose-600 shrink-0 mt-0.5" />
                    <span>{flag}</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Validation Checklist */}
          <div className="space-y-1.5">
            <p className="text-[11px] font-extrabold uppercase tracking-wider text-slate-500">
              Submission Readiness ({liveValidation.errors.length} issue
              {liveValidation.errors.length === 1 ? '' : 's'})
            </p>
            {liveValidation.errors.length === 0 ? (
              <div className="p-2.5 rounded-xl bg-emerald-50 border border-emerald-200 text-xs font-semibold text-emerald-900 flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
                <span>All KYC, clinical dependency & human gates satisfied.</span>
              </div>
            ) : (
              <div className="space-y-1 max-h-40 overflow-y-auto">
                {liveValidation.errors.map((err, idx) => (
                  <div
                    key={`${err.field}-${idx}`}
                    className="p-2 rounded-xl bg-slate-50 border border-slate-200 text-[11px] text-slate-700"
                  >
                    <strong className="text-slate-900">{err.field}:</strong> {err.message}
                  </div>
                ))}
              </div>
            )}
          </div>
        </aside>
      </div>

      <EvaluationLoginModal isOpen={isLoginOpen} onClose={() => setIsLoginOpen(false)} />
    </div>
  );
}
