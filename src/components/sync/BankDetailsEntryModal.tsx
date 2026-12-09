'use client';

import React, { useState, useEffect, useRef } from 'react';
import {
  Landmark,
  X,
  Lock,
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Loader2,
  Save,
  Smartphone,
} from 'lucide-react';
import { extractBankFields } from '@/lib/shared/submissionStages';
import { PhotoUpload } from '@/components/ui/PhotoUpload';
import { notifySubmissionStatusChanged } from '@/lib/client/submissionSyncChannel';
import { invalidatePortalCache } from '@/lib/portal/portalWarmCache';
import { broadcastRealtimeUpdate } from '@/hooks/useSmartRealtimeRefresh';
import { cosmicSound } from '@/lib/audio/cosmicSoundEngine';
import { triggerServerConfirmedCelebration } from '@/lib/audio/confirmationCue';

export interface BankDetailsEntryModalProps {
  isOpen: boolean;
  onClose: () => void;
  submission: {
    id: string;
    submissionId: string;
    childName: string;
    revisionNumber: number;
    rawRecord?: any;
  } | null;
  onSuccess: () => void;
}

function extractBankMobileFromRecord(rec: any): string {
  if (!rec || typeof rec !== 'object') return '';
  const candidates = [
    rec.bankLinkedMobileNumber,
    rec.bankMobile,
    rec.bank_linked_mobile_number,
    rec.bankingAndKyc?.bankLinkedMobileNumber,
    rec.bankingAndKyc?.bankMobile,
    rec.raw_payload?.bankingAndKyc?.bankLinkedMobileNumber,
    rec.data?.bankLinkedMobileNumber,
    rec.data?.bankMobile,
  ];
  for (const val of candidates) {
    if (typeof val === 'string' && val.trim()) return val.trim();
  }
  return '';
}

function formatExistingPassbookPreview(rawProof?: string): {
  previewValue: string | undefined;
  hasExistingAttachment: boolean;
  existingLabel: string | null;
} {
  const trimmed = (rawProof || '').trim();
  if (!trimmed || trimmed === 'Not Submitted') {
    return {
      previewValue: undefined,
      hasExistingAttachment: false,
      existingLabel: null,
    };
  }

  if (
    trimmed.startsWith('data:') ||
    trimmed.startsWith('blob:') ||
    trimmed.startsWith('http://') ||
    trimmed.startsWith('https://') ||
    trimmed.startsWith('/')
  ) {
    return {
      previewValue: trimmed,
      hasExistingAttachment: true,
      existingLabel: trimmed.startsWith('https://drive.google.com')
        ? 'Drive attachment on file'
        : 'Passbook document on file',
    };
  }

  // GCS URI (gs://...) or verified attachment token cannot render as raw img src directly
  // without a signed endpoint, so keep preview badge clear and let user replace via upload.
  return {
    previewValue: undefined,
    hasExistingAttachment: true,
    existingLabel:
      trimmed === 'verified_attachment'
        ? 'Verified passbook document on file'
        : trimmed.startsWith('gs://') || trimmed.startsWith('gcs://')
          ? 'Encrypted cloud (GCS) passbook document on file'
          : `Existing passbook reference on file (${trimmed})`,
  };
}

export function BankDetailsEntryModal({
  isOpen,
  onClose,
  submission,
  onSuccess,
}: BankDetailsEntryModalProps) {
  const [accountNumber, setAccountNumber] = useState('');
  const [accountHolderName, setAccountHolderName] = useState('');
  const [bankName, setBankName] = useState('');
  const [branchName, setBranchName] = useState('');
  const [ifscCode, setIfscCode] = useState('');
  const [bankMobile, setBankMobile] = useState('');
  const [passbookDataUrl, setPassbookDataUrl] = useState<string | undefined>(undefined);
  const [hasExistingPassbook, setHasExistingPassbook] = useState(false);
  const [existingPassbookLabel, setExistingPassbookLabel] = useState<string | null>(null);
  const [activeRevision, setActiveRevision] = useState<number>(1);
  const [maskedAccountHint, setMaskedAccountHint] = useState<string | null>(null);

  const [isLoading, setIsLoading] = useState(false);
  const [loadingStage, setLoadingStage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isConflict, setIsConflict] = useState(false);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const hasUserEditedRef = useRef(false);

  // Initialize fields from row snapshot + hydrate latest server version silently
  useEffect(() => {
    if (!submission || !isOpen) return;
    hasUserEditedRef.current = false;

    const existing = extractBankFields(submission.rawRecord || submission);
    const initialMasked =
      existing.accountNumber && existing.accountNumber.includes('XXXX')
        ? existing.accountNumber
        : null;
    setMaskedAccountHint(initialMasked);
    setAccountNumber(
      existing.accountNumber && !existing.accountNumber.includes('XXXX')
        ? existing.accountNumber
        : ''
    );
    setAccountHolderName(existing.accountHolderName || '');
    setBankName(existing.bankName || '');
    setBranchName(existing.branchName || '');
    setIfscCode(existing.ifscCode || '');
    setBankMobile(extractBankMobileFromRecord(submission.rawRecord || submission));

    const proofInfo = formatExistingPassbookPreview(existing.passbookProof);
    setPassbookDataUrl(proofInfo.previewValue);
    setHasExistingPassbook(proofInfo.hasExistingAttachment);
    setExistingPassbookLabel(proofInfo.existingLabel);
    setActiveRevision(
      Number.isInteger(submission.revisionNumber) && submission.revisionNumber >= 1
        ? submission.revisionNumber
        : 1
    );
    setErrorMessage(null);
    setIsConflict(false);
    setSuccessMessage(null);
    setLoadingStage(null);

    const targetId = (submission.submissionId || submission.id || '').trim();
    if (!targetId) return;

    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`/api/submissions/${encodeURIComponent(targetId)}`, {
          cache: 'no-store',
          headers: { Accept: 'application/json' },
        });
        if (!res.ok || cancelled) return;
        const json = await res.json();
        if (cancelled) return;
        const freshVersion = Number(json?.version ?? json?.data?.version);
        if (Number.isInteger(freshVersion) && freshVersion >= 1) {
          setActiveRevision(freshVersion);
        }
        if (!hasUserEditedRef.current && json?.data) {
          const freshBank = extractBankFields(json.data);
          if (freshBank.accountNumber && !freshBank.accountNumber.includes('XXXX')) {
            setAccountNumber(freshBank.accountNumber);
            setMaskedAccountHint(null);
          } else if (freshBank.accountNumber) {
            setMaskedAccountHint(freshBank.accountNumber);
          }
          if (freshBank.accountHolderName) setAccountHolderName(freshBank.accountHolderName);
          if (freshBank.bankName) setBankName(freshBank.bankName);
          if (freshBank.branchName) setBranchName(freshBank.branchName);
          if (freshBank.ifscCode) setIfscCode(freshBank.ifscCode);
          const freshMobile = extractBankMobileFromRecord(json.data);
          if (freshMobile) setBankMobile(freshMobile);

          const freshProof = formatExistingPassbookPreview(freshBank.passbookProof);
          if (freshProof.hasExistingAttachment) {
            setHasExistingPassbook(true);
            setExistingPassbookLabel(freshProof.existingLabel);
            if (freshProof.previewValue) {
              setPassbookDataUrl(freshProof.previewValue);
            }
          }
        }
      } catch {
        // Non-fatal: keep row snapshot values if detail hydration is unavailable
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [submission, isOpen]);

  if (!isOpen || !submission) return null;

  const markEdited = () => {
    hasUserEditedRef.current = true;
  };

  const handlePassbookChange = (dataUrl: string | undefined) => {
    markEdited();
    setPassbookDataUrl(dataUrl);
    if (!dataUrl) {
      setHasExistingPassbook(false);
      setExistingPassbookLabel(null);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    cosmicSound.primeFromGesture();
    setErrorMessage(null);
    setIsConflict(false);
    setSuccessMessage(null);

    const cleanAccount = accountNumber.trim();
    const cleanHolder = accountHolderName.trim();
    const cleanBank = bankName.trim();
    const cleanBranch = branchName.trim();
    const cleanIfsc = ifscCode.trim().toUpperCase();
    const cleanMobile = bankMobile.trim();
    const isNewFileSelected = Boolean(passbookDataUrl && passbookDataUrl.startsWith('data:'));

    if (!cleanAccount) {
      setErrorMessage('Account number is required.');
      return;
    }
    if (!cleanHolder) {
      setErrorMessage('Account holder name is required.');
      return;
    }
    if (!cleanBank) {
      setErrorMessage('Bank name is required.');
      return;
    }
    if (!cleanBranch) {
      setErrorMessage('Branch name is required.');
      return;
    }
    if (!cleanIfsc) {
      setErrorMessage('IFSC code is required.');
      return;
    }
    if (!isNewFileSelected && !hasExistingPassbook) {
      setErrorMessage('Passbook / Bank proof document is required. Please upload an image or PDF.');
      return;
    }

    const targetId = submission.submissionId || submission.id;
    setIsLoading(true);
    setLoadingStage('Saving bank details…');

    try {
      // Step 1: Save validated bank details via PATCH (allowed for FIELD_USER on own approved records,
      // scoped STATE_REVIEWER, LEADERSHIP, and ADMIN without touching intake fields)
      const patchBody: Record<string, any> = {
        expectedVersion: activeRevision,
        accountNumber: cleanAccount,
        bankAccountNumber: cleanAccount,
        accountHolderName: cleanHolder,
        bankAccountHolderName: cleanHolder,
        bankName: cleanBank,
        branchName: cleanBranch,
        ifscCode: cleanIfsc,
        bankIfscCode: cleanIfsc,
        ...(cleanMobile
          ? {
              bankLinkedMobileNumber: cleanMobile,
              bankMobile: cleanMobile,
            }
          : {}),
      };

      const res = await fetch(`/api/submissions/${encodeURIComponent(targetId)}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          'If-Match': `"${activeRevision}"`,
        },
        body: JSON.stringify(patchBody),
      });

      if (!res.ok) {
        if (res.status === 409) {
          setIsConflict(true);
          const conflictJson = await res.json().catch(() => ({}));
          if (Number.isInteger(conflictJson?.currentVersion)) {
            setActiveRevision(conflictJson.currentVersion);
          }
          setErrorMessage(
            'Concurrency conflict (HTTP 409): This record was updated by another user or background sync. Your entered input has been retained. Please click Save again or refresh the worklist.'
          );
        } else if (res.status === 401) {
          setErrorMessage(
            'Authentication required (HTTP 401): Your session has expired. Please sign in again.'
          );
        } else if (res.status === 403) {
          const forbiddenJson = await res.json().catch(() => ({}));
          setErrorMessage(
            forbiddenJson.message ||
              'Permission denied (HTTP 403): You do not have authorization to edit bank details for this record.'
          );
        } else if (res.status === 422) {
          const errJson = await res.json().catch(() => ({}));
          setErrorMessage(
            errJson.message || 'Validation error (HTTP 422): One or more bank fields are invalid.'
          );
        } else {
          setErrorMessage(`Server error (HTTP ${res.status}): Failed to save bank details.`);
        }
        return;
      }

      const patchJson = await res.json().catch(() => ({}));
      const postPatchVersion = Number(
        patchJson?.version ?? patchJson?.data?.version ?? activeRevision + 1
      );
      const effectiveAssetRevision =
        Number.isInteger(postPatchVersion) && postPatchVersion >= 1
          ? postPatchVersion
          : activeRevision + 1;
      setActiveRevision(effectiveAssetRevision);

      // Step 2: If a new passbook photo/PDF was selected, upload via existing GCS attachment pipeline
      if (isNewFileSelected && passbookDataUrl) {
        setLoadingStage('Uploading passbook proof to secure storage…');
        const assetRes = await fetch(
          `/api/submissions/${encodeURIComponent(targetId)}/asset`,
          {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              docType: 'passbookPhoto',
              slotPrefix: 'passbookPhoto',
              fileData: passbookDataUrl,
              expectedVersion: effectiveAssetRevision,
              expectedRevision: effectiveAssetRevision,
            }),
          }
        );

        if (!assetRes.ok) {
          const assetErr = await assetRes.json().catch(() => ({}));
          if (assetRes.status === 409) {
            setIsConflict(true);
            setErrorMessage(
              'Bank fields were saved, but the passbook upload encountered a version conflict (HTTP 409). Please click Save again to retry uploading the passbook.'
            );
          } else {
            setErrorMessage(
              assetErr.message ||
                `Bank fields were saved, but passbook upload failed (HTTP ${assetRes.status}). Please retry.`
            );
          }
          return;
        }

        const assetJson = await assetRes.json().catch(() => ({}));
        const nextVer = Number(assetJson?.newRevision ?? assetJson?.version);
        if (Number.isInteger(nextVer) && nextVer >= 1) {
          setActiveRevision(nextVer);
        }
        setHasExistingPassbook(true);
        setExistingPassbookLabel('Passbook uploaded & stored securely');
      }

      invalidatePortalCache('sync');
      notifySubmissionStatusChanged('bank_details_saved');
      broadcastRealtimeUpdate('child_nutrition:record_synced');
      triggerServerConfirmedCelebration({
        kind: 'revision',
        serverConfirmed: true,
        remoteSubmissionId: targetId,
        displayRef: submission.childName || targetId,
        version: Number(postPatchVersion) || activeRevision + 1,
        subtitleEn: 'Bank details and passbook saved on central server.',
        subtitleHi: 'बैंक विवरण और पासबुक केंद्रीय सर्वर पर सुरक्षित हो गए।',
      });
      setSuccessMessage(
        isNewFileSelected
          ? 'Bank details and passbook document saved and confirmed on server!'
          : 'Bank details saved and confirmed on server!'
      );
      setTimeout(() => {
        onSuccess();
        onClose();
      }, 700);
    } catch {
      setErrorMessage('Network connection error: Failed to communicate with server.');
    } finally {
      setIsLoading(false);
      setLoadingStage(null);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="bank-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs animate-in fade-in duration-150"
    >
      <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-lg max-h-[92vh] overflow-y-auto animate-in zoom-in-95 duration-150">
        {/* Header */}
        <div className="sticky top-0 z-10 px-6 py-4 bg-amber-50/95 backdrop-blur-xs border-b border-amber-200 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-amber-100 border border-amber-200 flex items-center justify-center text-amber-800">
              <Landmark className="w-5 h-5" />
            </div>
            <div>
              <h2 id="bank-modal-title" className="text-base font-bold text-slate-900 leading-tight">
                Beneficiary Bank Details
              </h2>
              <p className="text-xs text-slate-600 flex items-center gap-1.5 mt-0.5 flex-wrap">
                <span className="font-semibold text-slate-800">{submission.childName}</span>
                <span>•</span>
                <span className="font-mono text-[11px] bg-white px-1.5 py-0.5 rounded border border-amber-200">
                  {submission.submissionId || submission.id}
                </span>
                <span className="inline-flex items-center gap-0.5 text-[11px] text-amber-800 font-medium">
                  <Lock className="w-3 h-3" />
                  v{activeRevision}
                </span>
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="p-1.5 text-slate-400 hover:text-slate-700 hover:bg-amber-100/50 rounded-lg transition-colors cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Form Body */}
        <form onSubmit={handleSubmit} className="p-6 space-y-4">
          {errorMessage && (
            <div
              role="alert"
              className={`p-3.5 rounded-xl border text-xs flex items-start gap-2.5 animate-in fade-in ${
                isConflict
                  ? 'bg-purple-50 border-purple-200 text-purple-900'
                  : 'bg-rose-50 border-rose-200 text-rose-800'
              }`}
            >
              {isConflict ? (
                <AlertTriangle className="w-4 h-4 text-purple-600 shrink-0 mt-0.5" />
              ) : (
                <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
              )}
              <div className="leading-relaxed flex-1">{errorMessage}</div>
            </div>
          )}

          {successMessage && (
            <div
              role="status"
              className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-800 flex items-center gap-2.5 animate-in fade-in"
            >
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
              <div className="font-semibold">{successMessage}</div>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            {/* Account Number (Preserves leading zeros) */}
            <div className="sm:col-span-2">
              <label
                htmlFor="bank-acc-num"
                className="block text-xs font-semibold text-slate-700 mb-1"
              >
                Bank Account Number *
              </label>
              <input
                id="bank-acc-num"
                type="text"
                value={accountNumber}
                onChange={(e) => {
                  markEdited();
                  setAccountNumber(e.target.value);
                }}
                placeholder="e.g. 000123456789 (preserves leading zeros)"
                className="w-full px-3.5 py-2 text-sm font-mono bg-slate-50 border border-slate-300 rounded-xl focus:bg-white focus:outline-none focus:ring-2 focus:ring-amber-500 transition-all text-slate-900"
                required
              />
              <p className="mt-1 text-[11px] text-slate-500">
                Leading zeros are strictly preserved.
                {maskedAccountHint ? ` Previously recorded: ${maskedAccountHint}.` : ''}
              </p>
            </div>

            {/* Account Holder Name */}
            <div className="sm:col-span-2">
              <label
                htmlFor="bank-holder-name"
                className="block text-xs font-semibold text-slate-700 mb-1"
              >
                Account Holder Name *
              </label>
              <input
                id="bank-holder-name"
                type="text"
                value={accountHolderName}
                onChange={(e) => {
                  markEdited();
                  setAccountHolderName(e.target.value);
                }}
                placeholder="Name as printed in passbook"
                className="w-full px-3.5 py-2 text-sm bg-slate-50 border border-slate-300 rounded-xl focus:bg-white focus:outline-none focus:ring-2 focus:ring-amber-500 transition-all text-slate-900"
                required
              />
            </div>

            {/* Bank Name */}
            <div>
              <label
                htmlFor="bank-name"
                className="block text-xs font-semibold text-slate-700 mb-1"
              >
                Bank Name *
              </label>
              <input
                id="bank-name"
                type="text"
                value={bankName}
                onChange={(e) => {
                  markEdited();
                  setBankName(e.target.value);
                }}
                placeholder="e.g. State Bank of India"
                className="w-full px-3.5 py-2 text-sm bg-slate-50 border border-slate-300 rounded-xl focus:bg-white focus:outline-none focus:ring-2 focus:ring-amber-500 transition-all text-slate-900"
                required
              />
            </div>

            {/* Branch Name */}
            <div>
              <label
                htmlFor="bank-branch"
                className="block text-xs font-semibold text-slate-700 mb-1"
              >
                Branch Name *
              </label>
              <input
                id="bank-branch"
                type="text"
                value={branchName}
                onChange={(e) => {
                  markEdited();
                  setBranchName(e.target.value);
                }}
                placeholder="e.g. Pune Main Branch"
                className="w-full px-3.5 py-2 text-sm bg-slate-50 border border-slate-300 rounded-xl focus:bg-white focus:outline-none focus:ring-2 focus:ring-amber-500 transition-all text-slate-900"
                required
              />
            </div>

            {/* IFSC Code */}
            <div>
              <label
                htmlFor="bank-ifsc"
                className="block text-xs font-semibold text-slate-700 mb-1"
              >
                IFSC Code *
              </label>
              <input
                id="bank-ifsc"
                type="text"
                maxLength={11}
                value={ifscCode}
                onChange={(e) => {
                  markEdited();
                  setIfscCode(e.target.value.toUpperCase());
                }}
                placeholder="e.g. SBIN0001234"
                className="w-full px-3.5 py-2 text-sm font-mono uppercase bg-slate-50 border border-slate-300 rounded-xl focus:bg-white focus:outline-none focus:ring-2 focus:ring-amber-500 transition-all text-slate-900"
                required
              />
            </div>

            {/* Bank-Linked Mobile Number */}
            <div>
              <label
                htmlFor="bank-mobile"
                className="block text-xs font-semibold text-slate-700 mb-1 flex items-center gap-1"
              >
                <Smartphone className="w-3.5 h-3.5 text-slate-500" />
                <span>Bank-Linked Mobile</span>
              </label>
              <input
                id="bank-mobile"
                type="tel"
                maxLength={15}
                value={bankMobile}
                onChange={(e) => {
                  markEdited();
                  setBankMobile(e.target.value);
                }}
                placeholder="e.g. 9876543210"
                className="w-full px-3.5 py-2 text-sm font-mono bg-slate-50 border border-slate-300 rounded-xl focus:bg-white focus:outline-none focus:ring-2 focus:ring-amber-500 transition-all text-slate-900"
              />
            </div>

            {/* Passbook Document Upload (GCS Attachment Pipeline) */}
            <div className="sm:col-span-2 pt-1">
              {existingPassbookLabel && !passbookDataUrl && (
                <div className="mb-2 px-3 py-2 rounded-lg bg-emerald-50 border border-emerald-200 text-[11px] font-medium text-emerald-800 flex items-center gap-2">
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                  <span>{existingPassbookLabel} — upload below only if replacing.</span>
                </div>
              )}
              <PhotoUpload
                id="bank-passbook-upload"
                label="Passbook / Cancelled Cheque Document *"
                helperText="Upload a clear photo (JPEG/PNG/WebP) or PDF of the bank passbook front page or cancelled cheque. Uploaded via encrypted GCS attachment storage."
                value={passbookDataUrl}
                onChange={handlePassbookChange}
                maxSizeMb={2.5}
                disabled={isLoading}
              />
            </div>
          </div>

          <div className="pt-2 flex items-center justify-end gap-2 border-t border-slate-100">
            <button
              type="button"
              onClick={onClose}
              disabled={isLoading}
              className="px-4 py-2 text-xs font-semibold text-slate-600 hover:text-slate-900 border border-slate-200 rounded-xl hover:bg-slate-50 transition-colors cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isLoading}
              className="px-5 py-2 bg-amber-700 hover:bg-amber-800 active:bg-amber-900 text-white font-semibold text-xs rounded-xl shadow-xs transition-colors cursor-pointer flex items-center gap-2 disabled:opacity-50"
            >
              {isLoading ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>{loadingStage || 'Saving…'}</span>
                </>
              ) : (
                <>
                  <Save className="w-3.5 h-3.5" />
                  <span>Save Bank Details &amp; Passbook</span>
                </>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
