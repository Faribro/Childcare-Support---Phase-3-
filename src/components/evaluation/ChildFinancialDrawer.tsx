'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Ban,
  Building2,
  Check,
  CheckCircle2,
  Copy,
  Eye,
  EyeOff,
  FileText,
  History,
  Loader2,
  Lock,
  Pencil,
  Plus,
  Upload,
  X,
} from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { DocumentViewerModal } from '@/components/evaluation/DocumentPreviewThumbnail';
import {
  findDuplicateUtrMatch,
  formatInr,
  formatIstDate,
  formatIstDateTime,
  getTodayIstYmd,
  suggestNextPeriodLabel,
  VALID_PAYMENT_MODES,
  type FinanceCadence,
  type FinanceInstallmentRecord,
  type FinanceSubmissionDetailDTO,
  type PaymentMode,
} from '@/lib/finance/financeTypes';

export interface ChildFinancialDrawerProps {
  submissionId: string | null;
  isOpen: boolean;
  onClose: () => void;
  onMutated: () => void | Promise<void>;
}

const MAX_PROOF_SIZE_BYTES = 10 * 1024 * 1024;
const ALLOWED_PROOF_EXTENSIONS = /\.(pdf|jpe?g|png)$/i;
const ALLOWED_PROOF_MIMES = new Set(['application/pdf', 'image/jpeg', 'image/jpg', 'image/png']);

function isAcceptedProofFile(file: File): string | null {
  if (!file) return 'Please select a document proof file (PDF, JPG, or PNG).';
  const mime = (file.type || '').toLowerCase();
  const extOk = ALLOWED_PROOF_EXTENSIONS.test(file.name || '');
  const mimeOk = mime ? ALLOWED_PROOF_MIMES.has(mime) : false;
  if (!mimeOk && !extOk) {
    return 'Unsupported file format. Upload PDF, JPG, or PNG only.';
  }
  if (file.size <= 0) {
    return 'Selected file is empty.';
  }
  if (file.size > MAX_PROOF_SIZE_BYTES) {
    return `File size (${(file.size / (1024 * 1024)).toFixed(1)} MB) exceeds the 10 MB limit.`;
  }
  return null;
}

function makeClientIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `inst-${crypto.randomUUID()}`;
  }
  return `inst-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`;
}

export function ChildFinancialDrawer({
  submissionId,
  isOpen,
  onClose,
  onMutated,
}: ChildFinancialDrawerProps) {
  const [detail, setDetail] = useState<FinanceSubmissionDetailDTO | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [liveStatus, setLiveStatus] = useState<string>('');
  const [copiedField, setCopiedField] = useState<string | null>(null);

  // Account reveal state
  const [isAccountRevealed, setIsAccountRevealed] = useState(false);
  const [isRevealingAccount, setIsRevealingAccount] = useState(false);

  // Plan editing (Option A)
  const [isEditingPlan, setIsEditingPlan] = useState(false);
  const [planAmountInput, setPlanAmountInput] = useState('');
  const [planOverrideReason, setPlanOverrideReason] = useState('');
  const [isSavingPlan, setIsSavingPlan] = useState(false);

  // Inline Create Installment state
  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const [createAmount, setCreateAmount] = useState('');
  const [createDate, setCreateDate] = useState(getTodayIstYmd());
  const [createPeriod, setCreatePeriod] = useState('');
  const [createMode, setCreateMode] = useState<PaymentMode>('NEFT');
  const [createUtr, setCreateUtr] = useState('');
  const [createProofFile, setCreateProofFile] = useState<File | null>(null);
  const [createProofError, setCreateProofError] = useState<string | null>(null);
  const [createOverRequiredConfirmed, setCreateOverRequiredConfirmed] = useState(false);
  const [createIdempotencyKey, setCreateIdempotencyKey] = useState<string>(() => makeClientIdempotencyKey());
  const [isSubmittingCreate, setIsSubmittingCreate] = useState(false);
  const createFileInputRef = useRef<HTMLInputElement | null>(null);

  // Inline Edit Past Installment state
  const [editingInstallmentId, setEditingInstallmentId] = useState<string | null>(null);
  const [editAmount, setEditAmount] = useState('');
  const [editDate, setEditDate] = useState('');
  const [editPeriod, setEditPeriod] = useState('');
  const [editMode, setEditMode] = useState<PaymentMode>('NEFT');
  const [editUtr, setEditUtr] = useState('');
  const [editReason, setEditReason] = useState('');
  const [editReplacementFile, setEditReplacementFile] = useState<File | null>(null);
  const [editProofError, setEditProofError] = useState<string | null>(null);
  const [editOverRequiredConfirmed, setEditOverRequiredConfirmed] = useState(false);
  const [isSubmittingEdit, setIsSubmittingEdit] = useState(false);
  const editFileInputRef = useRef<HTMLInputElement | null>(null);

  // Inline Void confirmation state
  const [voidingInstallmentId, setVoidingInstallmentId] = useState<string | null>(null);
  const [voidReason, setVoidReason] = useState('');
  const [isSubmittingVoid, setIsSubmittingVoid] = useState(false);

  // Audit history expansion per node
  const [expandedHistoryIds, setExpandedHistoryIds] = useState<Record<string, boolean>>({});

  // DocumentViewerModal state for inline proof preview
  const [activeProofPreview, setActiveProofPreview] = useState<{
    title: string;
    url: string;
    inlineUrl: string;
  } | null>(null);

  const closeBtnRef = useRef<HTMLButtonElement | null>(null);

  const loadDetail = useCallback(
    async (reveal = false) => {
      if (!submissionId) return;
      setIsLoading(true);
      setLoadError(null);
      try {
        const res = await fetch(
          `/api/submissions/${encodeURIComponent(submissionId)}/finance${reveal ? '?revealAccount=1' : ''}`,
          { cache: 'no-store', credentials: 'same-origin' }
        );
        const json = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(json.message || `Failed to load child financial ledger (HTTP ${res.status}).`);
        }
        const payload = (json.data || json) as FinanceSubmissionDetailDTO;
        setDetail(payload);
        if (reveal) {
          setIsAccountRevealed(true);
        }
      } catch (err: any) {
        setLoadError(err?.message || 'Unable to load child financial entries.');
      } finally {
        setIsLoading(false);
      }
    },
    [submissionId]
  );

  // Reset modal transient states on open/target change
  useEffect(() => {
    if (!isOpen || !submissionId) return;
    setIsAccountRevealed(false);
    setIsEditingPlan(false);
    setIsCreateOpen(false);
    setEditingInstallmentId(null);
    setVoidingInstallmentId(null);
    setActionError(null);
    setLiveStatus('');
    setCreateProofFile(null);
    setCreateProofError(null);
    setEditReplacementFile(null);
    setEditProofError(null);
    setExpandedHistoryIds({});
    setActiveProofPreview(null);
    loadDetail(false);
    setTimeout(() => closeBtnRef.current?.focus(), 30);
  }, [isOpen, submissionId, loadDetail]);

  // Keyboard Escape handler
  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !activeProofPreview) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, activeProofPreview, onClose]);

  const handleCopy = async (label: string, value: string) => {
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      setCopiedField(label);
      setLiveStatus(`${label} copied.`);
      setTimeout(() => setCopiedField((prev) => (prev === label ? null : prev)), 1800);
    } catch {
      // Ignore clipboard failures
    }
  };

  const handleToggleRevealAccount = async () => {
    if (!detail?.permissions.canRevealAccount) return;
    if (isAccountRevealed) {
      setIsAccountRevealed(false);
      return;
    }
    setIsRevealingAccount(true);
    try {
      await loadDetail(true);
      setLiveStatus('Full bank account number revealed for verified review.');
    } finally {
      setIsRevealingAccount(false);
    }
  };

  const handleCadenceChange = async (newCadence: FinanceCadence) => {
    if (!detail || !detail.permissions.canWrite || detail.financeSummary.cadence === newCadence) return;
    setActionError(null);
    setIsSavingPlan(true);
    try {
      const res = await fetch(`/api/submissions/${encodeURIComponent(detail.submissionId)}/finance/plan`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ cadence: newCadence }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(json.message || 'Failed to update disbursement cadence.');
      }
      await loadDetail(isAccountRevealed);
      await onMutated();
      setLiveStatus(`Disbursement cadence updated to ${newCadence}.`);
    } catch (err: any) {
      setActionError(err?.message || 'Failed to update cadence.');
    } finally {
      setIsSavingPlan(false);
    }
  };

  const handleOpenEditPlan = () => {
    if (!detail) return;
    setPlanAmountInput(String(detail.financeSummary.requiredAmount));
    setPlanOverrideReason(detail.financeSummary.overrideReason || '');
    setIsEditingPlan(true);
    setActionError(null);
  };

  const handleSavePlanAmount = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detail || !detail.permissions.canWrite) return;
    const numeric = Number(planAmountInput);
    if (!Number.isFinite(numeric) || numeric < 0) {
      setActionError('Enter a valid non-negative Required Amount (₹).');
      return;
    }
    setIsSavingPlan(true);
    setActionError(null);
    try {
      const res = await fetch(`/api/submissions/${encodeURIComponent(detail.submissionId)}/finance/plan`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({
          requiredAmount: Math.round(numeric),
          overrideReason: planOverrideReason.trim() || undefined,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(json.message || 'Failed to save required amount.');
      }
      setIsEditingPlan(false);
      await loadDetail(isAccountRevealed);
      await onMutated();
      setLiveStatus(`Required amount updated to ${formatInr(Math.round(numeric))}.`);
    } catch (err: any) {
      setActionError(err?.message || 'Unable to save disbursement plan.');
    } finally {
      setIsSavingPlan(false);
    }
  };

  const handleOpenCreateForm = () => {
    if (!detail || !detail.bank.bankVerified || !detail.permissions.canWrite) return;
    setEditingInstallmentId(null);
    setVoidingInstallmentId(null);
    setActionError(null);
    setCreateAmount(
      detail.financeSummary.remainingAmount > 0 ? String(detail.financeSummary.remainingAmount) : ''
    );
    setCreateDate(getTodayIstYmd());
    setCreatePeriod(suggestNextPeriodLabel(detail.financeSummary.cadence, detail.installments));
    setCreateMode('NEFT');
    setCreateUtr('');
    setCreateProofFile(null);
    setCreateProofError(null);
    setCreateOverRequiredConfirmed(false);
    setCreateIdempotencyKey(makeClientIdempotencyKey());
    setIsCreateOpen(true);
  };

  const handleCreateProofSelect = (file: File | null) => {
    if (!file) {
      setCreateProofFile(null);
      setCreateProofError(null);
      return;
    }
    const err = isAcceptedProofFile(file);
    if (err) {
      setCreateProofFile(null);
      setCreateProofError(err);
      return;
    }
    setCreateProofFile(file);
    setCreateProofError(null);
  };

  const createDuplicateUtrMatch = useMemo(() => {
    if (!detail || !createUtr.trim()) return null;
    return findDuplicateUtrMatch(createUtr, detail.installments);
  }, [detail, createUtr]);

  const createNumericAmount = Number(createAmount) || 0;
  const createWouldExceedRequired = Boolean(
    detail &&
      detail.financeSummary.requiredAmount > 0 &&
      createNumericAmount > 0 &&
      detail.financeSummary.totalPaid + createNumericAmount > detail.financeSummary.requiredAmount
  );

  const handleSubmitCreateInstallment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detail || !detail.permissions.canWrite) return;
    if (!createProofFile) {
      setCreateProofError('Document proof (PDF, JPG, or PNG) is mandatory.');
      return;
    }
    if (createWouldExceedRequired && !createOverRequiredConfirmed) {
      setActionError('Confirm excess disbursement over Required Amount before saving.');
      return;
    }

    setIsSubmittingCreate(true);
    setActionError(null);
    try {
      const formData = new FormData();
      formData.append('amount', String(Math.round(createNumericAmount)));
      formData.append('dateOfInstallment', createDate);
      formData.append('periodLabel', createPeriod.trim());
      formData.append('paymentMode', createMode);
      formData.append('utrReference', createUtr.trim());
      formData.append('cadence', detail.financeSummary.cadence);
      formData.append('idempotencyKey', createIdempotencyKey);
      formData.append('proof', createProofFile);

      const res = await fetch(
        `/api/submissions/${encodeURIComponent(detail.submissionId)}/finance/installments`,
        {
          method: 'POST',
          credentials: 'same-origin',
          body: formData,
        }
      );
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(json.message || `Failed to save installment (HTTP ${res.status}).`);
      }

      setIsCreateOpen(false);
      setCreateProofFile(null);
      await loadDetail(isAccountRevealed);
      await onMutated();
      const warn = json.duplicateUtrWarning || json.data?.duplicateUtrWarning;
      setLiveStatus(
        warn
          ? `Installment saved with warning: ${warn}`
          : 'Installment recorded and proof uploaded successfully.'
      );
    } catch (err: any) {
      setActionError(err?.message || 'Unable to record installment.');
    } finally {
      setIsSubmittingCreate(false);
    }
  };

  const handleOpenEditNode = (inst: FinanceInstallmentRecord) => {
    setIsCreateOpen(false);
    setVoidingInstallmentId(null);
    setActionError(null);
    setEditingInstallmentId(inst.id);
    setEditAmount(String(inst.amount));
    setEditDate(inst.dateOfInstallment);
    setEditPeriod(inst.periodLabel);
    setEditMode(inst.paymentMode);
    setEditUtr(inst.utrReference || '');
    setEditReason('');
    setEditReplacementFile(null);
    setEditProofError(null);
    setEditOverRequiredConfirmed(false);
  };

  const handleEditProofSelect = (file: File | null) => {
    if (!file) {
      setEditReplacementFile(null);
      setEditProofError(null);
      return;
    }
    const err = isAcceptedProofFile(file);
    if (err) {
      setEditReplacementFile(null);
      setEditProofError(err);
      return;
    }
    setEditReplacementFile(file);
    setEditProofError(null);
  };

  const editDuplicateUtrMatch = useMemo(() => {
    if (!detail || !editingInstallmentId || !editUtr.trim()) return null;
    return findDuplicateUtrMatch(editUtr, detail.installments, editingInstallmentId);
  }, [detail, editingInstallmentId, editUtr]);

  const editingTargetNode = useMemo(
    () => detail?.installments.find((i) => i.id === editingInstallmentId) || null,
    [detail, editingInstallmentId]
  );

  const editNumericAmount = Number(editAmount) || 0;
  const editWouldExceedRequired = useMemo(() => {
    if (!detail || !editingTargetNode || detail.financeSummary.requiredAmount <= 0 || editNumericAmount <= 0) {
      return false;
    }
    const otherPaid =
      detail.financeSummary.totalPaid - (editingTargetNode.status === 'ACTIVE' ? editingTargetNode.amount : 0);
    return otherPaid + editNumericAmount > detail.financeSummary.requiredAmount;
  }, [detail, editingTargetNode, editNumericAmount]);

  const handleSubmitEditInstallment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detail || !editingTargetNode || !detail.permissions.canWrite) return;
    if (editWouldExceedRequired && !editOverRequiredConfirmed) {
      setActionError('Confirm updated total exceeding Required Amount before saving.');
      return;
    }
    setIsSubmittingEdit(true);
    setActionError(null);
    try {
      const formData = new FormData();
      formData.append('action', 'edit');
      formData.append('expectedVersion', String(editingTargetNode.version));
      formData.append('amount', String(Math.round(editNumericAmount)));
      formData.append('dateOfInstallment', editDate);
      formData.append('periodLabel', editPeriod.trim());
      formData.append('paymentMode', editMode);
      formData.append('utrReference', editUtr.trim());
      if (editReason.trim()) {
        formData.append('editReason', editReason.trim());
      }
      if (editReplacementFile) {
        formData.append('proof', editReplacementFile);
      }

      const res = await fetch(
        `/api/submissions/${encodeURIComponent(detail.submissionId)}/finance/installments/${encodeURIComponent(editingTargetNode.id)}`,
        {
          method: 'PATCH',
          credentials: 'same-origin',
          body: formData,
        }
      );
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (res.status === 409) {
          await loadDetail(isAccountRevealed);
        }
        throw new Error(json.message || `Failed to save changes (HTTP ${res.status}).`);
      }

      setEditingInstallmentId(null);
      setEditReplacementFile(null);
      await loadDetail(isAccountRevealed);
      await onMutated();
      const warn = json.duplicateUtrWarning || json.data?.duplicateUtrWarning;
      setLiveStatus(
        warn
          ? `Installment updated with warning: ${warn}`
          : `Installment ${editingTargetNode.installmentNumber} updated.`
      );
    } catch (err: any) {
      setActionError(err?.message || 'Unable to update installment.');
    } finally {
      setIsSubmittingEdit(false);
    }
  };

  const handleSubmitVoidInstallment = async (inst: FinanceInstallmentRecord) => {
    if (!detail || !detail.permissions.canWrite) return;
    const cleanReason = voidReason.trim();
    if (cleanReason.length < 3) {
      setActionError('Enter a clear reason (at least 3 characters) to void this installment.');
      return;
    }
    setIsSubmittingVoid(true);
    setActionError(null);
    try {
      const res = await fetch(
        `/api/submissions/${encodeURIComponent(detail.submissionId)}/finance/installments/${encodeURIComponent(inst.id)}`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'same-origin',
          body: JSON.stringify({
            action: 'void',
            expectedVersion: inst.version,
            voidReason: cleanReason,
          }),
        }
      );
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (res.status === 409) {
          await loadDetail(isAccountRevealed);
        }
        throw new Error(json.message || `Failed to void installment (HTTP ${res.status}).`);
      }
      setVoidingInstallmentId(null);
      setVoidReason('');
      await loadDetail(isAccountRevealed);
      await onMutated();
      setLiveStatus(`Installment ${inst.installmentNumber} voided and deducted from total paid.`);
    } catch (err: any) {
      setActionError(err?.message || 'Unable to void installment.');
    } finally {
      setIsSubmittingVoid(false);
    }
  };

  const openProofViewer = (inst: FinanceInstallmentRecord, titleSuffix = '', version?: number) => {
    if (!detail) return;
    const versionQs = version ? `version=${version}` : '';
    const inlineUrl = `/api/submissions/${encodeURIComponent(detail.submissionId)}/finance/installments/${encodeURIComponent(inst.id)}/proof${versionQs ? `?${versionQs}` : ''}`;
    const downloadUrl = `/api/submissions/${encodeURIComponent(detail.submissionId)}/finance/installments/${encodeURIComponent(inst.id)}/proof?download=1${versionQs ? `&${versionQs}` : ''}`;
    setActiveProofPreview({
      title: `Installment ${inst.installmentNumber} (${inst.periodLabel})${titleSuffix}`,
      inlineUrl,
      url: downloadUrl,
    });
  };

  if (!isOpen || !submissionId) return null;

  const progressPct =
    detail && detail.financeSummary.requiredAmount > 0
      ? Math.min(100, Math.round((detail.financeSummary.totalPaid / detail.financeSummary.requiredAmount) * 100))
      : detail && detail.financeSummary.totalPaid > 0
      ? 100
      : 0;

  const nextMilestoneLabel = detail
    ? suggestNextPeriodLabel(detail.financeSummary.cadence, detail.installments)
    : 'Q1';

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-slate-900/45 backdrop-blur-xs animate-in fade-in duration-150"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="finance-drawer-title"
        data-testid="child-financial-drawer"
        onClick={(e) => e.stopPropagation()}
        className="w-full sm:max-w-lg md:max-w-xl h-full bg-white shadow-2xl border-l border-slate-200 flex flex-col rounded-t-3xl sm:rounded-l-3xl sm:rounded-tr-none overflow-hidden animate-in slide-in-from-right duration-200"
      >
        {/* Polite screen-reader / UX status live region */}
        <div role="status" aria-live="polite" className="sr-only">
          {liveStatus}
        </div>

        {/* Sticky Drawer Header */}
        <div className="px-5 py-4 border-b border-slate-200 bg-white flex items-start justify-between gap-3 shrink-0">
          <div className="min-w-0">
            <h2
              id="finance-drawer-title"
              className="text-base sm:text-lg font-extrabold text-slate-900 truncate"
            >
              {detail ? `${detail.childName} • ${detail.uniqueId}` : 'Child Financial Entries'}
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              {detail
                ? `${detail.district}, ${detail.state} • Approved Beneficiary`
                : 'Loading disbursement details...'}
            </p>
            {detail && (
              <div className="mt-2 flex items-center gap-2 flex-wrap">
                {detail.bank.bankVerified ? (
                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-emerald-50 text-emerald-800 border border-emerald-200">
                    <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
                    <span>Bank Verified</span>
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-amber-50 text-amber-800 border border-amber-200">
                    <AlertCircle className="h-3.5 w-3.5 text-amber-600" />
                    <span>Bank Pending</span>
                  </span>
                )}
                {!detail.permissions.canWrite && (
                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-slate-100 text-slate-700 border border-slate-200">
                    <Lock className="h-3 w-3" />
                    <span>Read-Only</span>
                  </span>
                )}
              </div>
            )}
          </div>

          <button
            ref={closeBtnRef}
            type="button"
            onClick={onClose}
            aria-label="Close Child Financial Entries"
            data-testid="close-finance-drawer"
            className="h-11 w-11 inline-flex items-center justify-center rounded-full text-slate-500 hover:text-slate-900 hover:bg-slate-100 cursor-pointer shrink-0 transition-colors"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-5 bg-slate-50/40">
          {liveStatus && (
            <div className="rounded-xl bg-emerald-50 border border-emerald-200 px-3.5 py-2.5 text-xs font-semibold text-emerald-900 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
                <span>{liveStatus}</span>
              </div>
              <button
                type="button"
                onClick={() => setLiveStatus('')}
                className="text-emerald-700 hover:text-emerald-950 p-1 cursor-pointer"
                aria-label="Dismiss status message"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {(loadError || actionError) && (
            <div
              role="alert"
              className="rounded-xl bg-rose-50 border border-rose-200 px-3.5 py-2.5 text-xs font-semibold text-rose-900 flex items-start justify-between gap-2"
            >
              <div className="flex items-start gap-2">
                <AlertCircle className="h-4 w-4 text-rose-600 shrink-0 mt-0.5" />
                <span>{actionError || loadError}</span>
              </div>
              {actionError && (
                <button
                  type="button"
                  onClick={() => setActionError(null)}
                  className="text-rose-700 hover:text-rose-950 p-1 cursor-pointer"
                  aria-label="Dismiss error"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          )}

          {isLoading && !detail ? (
            <div className="py-16 text-center space-y-2.5">
              <Loader2 className="h-7 w-7 animate-spin text-[#155AD1] mx-auto" />
              <p className="text-xs font-semibold text-slate-500">
                Loading verified bank snapshot &amp; installment history...
              </p>
            </div>
          ) : detail ? (
            <>
              {/* 1. Verified Bank Details Card */}
              <div className="bg-white rounded-2xl border border-slate-200/90 p-4 shadow-2xs space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-xs font-bold text-slate-800">
                    <Building2 className="h-4 w-4 text-slate-500 shrink-0" />
                    <span>Verified Bank Details</span>
                  </div>
                  {detail.permissions.canRevealAccount && detail.bank.maskedAccountNumber !== '—' && (
                    <button
                      type="button"
                      onClick={handleToggleRevealAccount}
                      disabled={isRevealingAccount}
                      data-testid="reveal-bank-account-btn"
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-bold text-[#155AD1] hover:bg-sky-50 cursor-pointer transition-colors"
                    >
                      {isRevealingAccount ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : isAccountRevealed ? (
                        <EyeOff className="h-3 w-3" />
                      ) : (
                        <Eye className="h-3 w-3" />
                      )}
                      <span>{isAccountRevealed ? 'Mask A/C' : 'Reveal A/C'}</span>
                    </button>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                  <div className="sm:col-span-2 text-slate-600">
                    Account Holder:{' '}
                    <strong className="text-slate-900">{detail.bank.accountHolderName}</strong>
                  </div>

                  <div className="flex items-center gap-1.5 text-slate-600 font-mono">
                    <span>A/C:</span>
                    <strong data-testid="drawer-account-number" className="text-slate-900">
                      {isAccountRevealed && detail.bank.fullAccountNumber
                        ? detail.bank.fullAccountNumber
                        : detail.bank.maskedAccountNumber}
                    </strong>
                    {(isAccountRevealed && detail.bank.fullAccountNumber) ||
                    detail.bank.maskedAccountNumber !== '—' ? (
                      <button
                        type="button"
                        onClick={() =>
                          handleCopy(
                            'Account Number',
                            isAccountRevealed && detail.bank.fullAccountNumber
                              ? detail.bank.fullAccountNumber
                              : detail.bank.maskedAccountNumber
                          )
                        }
                        aria-label="Copy Account Number"
                        className="p-1 rounded text-slate-400 hover:text-[#155AD1] cursor-pointer"
                      >
                        {copiedField === 'Account Number' ? (
                          <Check className="h-3.5 w-3.5 text-emerald-600" />
                        ) : (
                          <Copy className="h-3.5 w-3.5" />
                        )}
                      </button>
                    ) : null}
                  </div>

                  <div className="flex items-center gap-1.5 text-slate-600 font-mono">
                    <span>IFSC:</span>
                    <strong className="text-slate-900">{detail.bank.ifscCode}</strong>
                    {detail.bank.ifscCode !== '—' && (
                      <button
                        type="button"
                        onClick={() => handleCopy('IFSC Code', detail.bank.ifscCode)}
                        aria-label="Copy IFSC Code"
                        className="p-1 rounded text-slate-400 hover:text-[#155AD1] cursor-pointer"
                      >
                        {copiedField === 'IFSC Code' ? (
                          <Check className="h-3.5 w-3.5 text-emerald-600" />
                        ) : (
                          <Copy className="h-3.5 w-3.5" />
                        )}
                      </button>
                    )}
                  </div>

                  <div className="sm:col-span-2 text-slate-600">
                    Bank: <strong className="text-slate-900">{detail.bank.bankName}</strong>
                  </div>
                </div>

                {!detail.bank.bankVerified && (
                  <div
                    data-testid="bank-pending-guidance-banner"
                    className="mt-2 rounded-xl bg-amber-50 border border-amber-200 px-3 py-2.5 text-[11px] text-amber-900 flex items-start gap-2"
                  >
                    <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0 mt-0.5" />
                    <span>
                      <strong>Bank details pending:</strong> Complete verified family bank account, IFSC, and passbook photo before recording installment payouts. You can still configure the beneficiary&apos;s Required Amount plan below.
                    </span>
                  </div>
                )}
              </div>

              {/* 2. Disbursement Plan (Option A) */}
              <div className="bg-white rounded-2xl border border-slate-200/90 p-4 shadow-2xs space-y-3">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <h3 className="text-sm font-extrabold text-slate-900">Disbursement Plan</h3>

                  {/* Segmented Cadence Toggle */}
                  <div
                    role="group"
                    aria-label="Disbursement Cadence"
                    className="inline-flex rounded-xl bg-slate-100 p-1 border border-slate-200"
                  >
                    {(['Monthly', 'Quarterly'] as const).map((cadence) => {
                      const active = detail.financeSummary.cadence === cadence;
                      return (
                        <button
                          key={cadence}
                          type="button"
                          disabled={!detail.permissions.canWrite || isSavingPlan}
                          onClick={() => handleCadenceChange(cadence)}
                          data-testid={`cadence-toggle-${cadence.toLowerCase()}`}
                          className={`px-3 py-1.5 min-h-[34px] rounded-lg text-xs font-bold transition-all ${
                            active
                              ? 'bg-[#155AD1] text-white shadow-2xs'
                              : 'text-slate-600 hover:text-slate-900'
                          } ${detail.permissions.canWrite ? 'cursor-pointer' : 'cursor-default'}`}
                        >
                          {cadence}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Required Amount Row */}
                {!isEditingPlan ? (
                  <div>
                    <div className="flex items-center justify-between text-[11px] text-slate-500 mb-1">
                      <span>
                        Required Amount (
                        {detail.financeSummary.requiredAmountSource === 'ADMIN_OVERRIDE'
                          ? 'Admin Override'
                          : 'from Grant'}
                        )
                      </span>
                      {detail.surveyGrantAmount !== detail.financeSummary.requiredAmount && (
                        <span>Survey grant: {formatInr(detail.surveyGrantAmount)}</span>
                      )}
                    </div>
                    <div className="flex items-center justify-between px-3.5 py-2.5 rounded-xl border border-slate-200 bg-slate-50/70">
                      <span
                        data-testid="drawer-required-amount"
                        className="text-base font-extrabold text-slate-900 tabular-nums"
                      >
                        {formatInr(detail.financeSummary.requiredAmount)}
                      </span>
                      {detail.permissions.canWrite && (
                        <button
                          type="button"
                          onClick={handleOpenEditPlan}
                          data-testid="edit-required-amount-btn"
                          aria-label="Edit Required Amount"
                          className="h-9 px-2.5 inline-flex items-center gap-1 rounded-lg text-xs font-bold text-[#155AD1] hover:bg-sky-50 cursor-pointer transition-colors"
                        >
                          <Pencil className="h-3.5 w-3.5" />
                          <span>Edit</span>
                        </button>
                      )}
                    </div>
                    {detail.financeSummary.overrideReason && (
                      <p className="text-[11px] text-slate-500 mt-1">
                        Plan note: {detail.financeSummary.overrideReason}
                      </p>
                    )}
                    {detail.financeSummary.requiredAmount === 0 && (
                      <p className="text-[11px] text-amber-700 font-semibold mt-1">
                        Survey grant is ₹0 — click Edit to set the sanctioned disbursement plan.
                      </p>
                    )}
                  </div>
                ) : (
                  <form onSubmit={handleSavePlanAmount} className="rounded-xl border border-blue-200 bg-blue-50/40 p-3 space-y-2.5">
                    <div className="space-y-1">
                      <label className="text-[11px] font-bold text-slate-700">
                        Required Amount (₹)
                      </label>
                      <input
                        type="number"
                        min={0}
                        step={1}
                        required
                        value={planAmountInput}
                        onChange={(e) => setPlanAmountInput(e.target.value)}
                        data-testid="plan-required-amount-input"
                        className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-slate-300 bg-white text-sm font-bold text-slate-900 tabular-nums focus:outline-none focus:ring-2 focus:ring-[#155AD1]/25"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-[11px] font-bold text-slate-700">
                        Reason (Optional)
                      </label>
                      <input
                        type="text"
                        value={planOverrideReason}
                        onChange={(e) => setPlanOverrideReason(e.target.value)}
                        placeholder="e.g., Nutrition + Fee supplement approved"
                        className="w-full min-h-[40px] px-3 py-1.5 rounded-xl border border-slate-300 bg-white text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#155AD1]/25"
                      />
                    </div>
                    <div className="flex items-center justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => setIsEditingPlan(false)}
                        disabled={isSavingPlan}
                        className="min-h-[40px] px-3 rounded-xl border border-slate-300 bg-white text-xs font-bold text-slate-700 hover:bg-slate-50 cursor-pointer"
                      >
                        Cancel
                      </button>
                      <Button
                        type="submit"
                        variant="primary"
                        disabled={isSavingPlan}
                        data-testid="save-plan-amount-btn"
                        className="min-h-[40px] px-4 rounded-xl text-xs font-bold"
                      >
                        {isSavingPlan ? 'Saving...' : 'Save Plan'}
                      </Button>
                    </div>
                  </form>
                )}

                {/* Progress Bar */}
                <div className="space-y-1.5 tabular-nums">
                  <div className="flex items-center justify-between text-xs font-semibold text-slate-700">
                    <span>
                      Paid <strong data-testid="drawer-total-paid">{formatInr(detail.financeSummary.totalPaid)}</strong> ({progressPct}%) • Remaining{' '}
                      <strong data-testid="drawer-remaining-amount">{formatInr(detail.financeSummary.remainingAmount)}</strong>
                    </span>
                  </div>
                  <div className="h-2 w-full bg-slate-100 rounded-full overflow-hidden">
                    <div
                      className="h-full rounded-full bg-emerald-500 transition-all duration-300"
                      style={{ width: `${progressPct}%` }}
                    />
                  </div>
                </div>
              </div>

              {/* 3. Interactive Vertical Installment Timeline */}
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-extrabold text-slate-900">
                    Installment Timeline ({detail.installments.length})
                  </h3>
                  <span className="text-[11px] font-semibold text-slate-500">
                    Chronological audit trail
                  </span>
                </div>

                <div className="relative pl-6 space-y-3">
                  {/* Continuous vertical rail */}
                  <div
                    aria-hidden="true"
                    className="absolute left-[11px] top-3 bottom-4 w-0.5 bg-slate-200"
                  />

                  {detail.installments.map((inst) => {
                    const isVoided = inst.status === 'VOIDED';
                    const isEditingThis = editingInstallmentId === inst.id;
                    const isVoidingThis = voidingInstallmentId === inst.id;
                    const hasEdits = (inst.editHistory?.length || 0) > 0;
                    const showHistory = Boolean(expandedHistoryIds[inst.id]);

                    return (
                      <div
                        key={inst.id}
                        data-testid={`timeline-node-${inst.id}`}
                        className="relative"
                      >
                        {/* Timeline Marker Dot */}
                        <span
                          aria-hidden="true"
                          className={`absolute -left-6 top-4 h-[22px] w-[22px] rounded-full flex items-center justify-center border-2 ${
                            isEditingThis
                              ? 'bg-white border-[#155AD1] ring-4 ring-blue-100'
                              : isVoided
                              ? 'bg-slate-200 border-slate-300 text-slate-500'
                              : 'bg-emerald-500 border-white text-white shadow-2xs'
                          }`}
                        >
                          {isEditingThis ? (
                            <span className="h-2 w-2 rounded-full bg-[#155AD1]" />
                          ) : isVoided ? (
                            <Ban className="h-3 w-3" />
                          ) : (
                            <Check className="h-3 w-3 stroke-[3]" />
                          )}
                        </span>

                        {/* Node Card */}
                        {isEditingThis ? (
                          <form
                            onSubmit={handleSubmitEditInstallment}
                            data-testid={`edit-installment-form-${inst.id}`}
                            className="bg-blue-50/50 rounded-2xl border-2 border-[#155AD1]/50 p-3.5 shadow-xs space-y-3"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <p className="text-xs font-extrabold text-[#07225E]">
                                Editing Installment {inst.installmentNumber} • v{inst.version}
                              </p>
                              <button
                                type="button"
                                onClick={() => setEditingInstallmentId(null)}
                                className="text-xs font-bold text-slate-500 hover:text-slate-900 cursor-pointer"
                              >
                                Cancel
                              </button>
                            </div>

                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                              <div>
                                <label className="block text-[11px] font-bold text-slate-700 mb-1">
                                  Amount (₹)
                                </label>
                                <input
                                  type="number"
                                  min={1}
                                  step={1}
                                  required
                                  value={editAmount}
                                  onChange={(e) => {
                                    setEditAmount(e.target.value);
                                    setEditOverRequiredConfirmed(false);
                                  }}
                                  data-testid="edit-installment-amount"
                                  className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs font-bold text-slate-900 tabular-nums"
                                />
                              </div>

                              <div>
                                <label className="block text-[11px] font-bold text-slate-700 mb-1">
                                  Date of Installment
                                </label>
                                <input
                                  type="date"
                                  max={getTodayIstYmd()}
                                  required
                                  value={editDate}
                                  onChange={(e) => setEditDate(e.target.value)}
                                  data-testid="edit-installment-date"
                                  className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs text-slate-900"
                                />
                              </div>

                              <div>
                                <label className="block text-[11px] font-bold text-slate-700 mb-1">
                                  Period Label
                                </label>
                                <input
                                  type="text"
                                  required
                                  value={editPeriod}
                                  onChange={(e) => setEditPeriod(e.target.value)}
                                  data-testid="edit-installment-period"
                                  className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs text-slate-900"
                                />
                              </div>

                              <div>
                                <label className="block text-[11px] font-bold text-slate-700 mb-1">
                                  Payment Mode
                                </label>
                                <select
                                  value={editMode}
                                  onChange={(e) => setEditMode(e.target.value as PaymentMode)}
                                  data-testid="edit-installment-mode"
                                  className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs font-semibold text-slate-900"
                                >
                                  {VALID_PAYMENT_MODES.map((m) => (
                                    <option key={m} value={m}>
                                      {m}
                                    </option>
                                  ))}
                                </select>
                              </div>

                              <div className="sm:col-span-2">
                                <label className="block text-[11px] font-bold text-slate-700 mb-1">
                                  UTR / Reference No. (Optional)
                                </label>
                                <input
                                  type="text"
                                  value={editUtr}
                                  onChange={(e) => setEditUtr(e.target.value)}
                                  placeholder="Optional for Cheque or cash voucher"
                                  data-testid="edit-installment-utr"
                                  className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs text-slate-900"
                                />
                              </div>
                            </div>

                            {editDuplicateUtrMatch && (
                              <div className="rounded-xl bg-amber-50 border border-amber-200 px-3 py-2 text-[11px] text-amber-900 flex items-start gap-2">
                                <AlertTriangle className="h-3.5 w-3.5 text-amber-600 shrink-0 mt-0.5" />
                                <span>
                                  Duplicate UTR warning: &ldquo;{editUtr.trim()}&rdquo; also appears on Installment #{editDuplicateUtrMatch.installmentNumber} ({editDuplicateUtrMatch.periodLabel}). You may still save if intentional.
                                </span>
                              </div>
                            )}

                            {editWouldExceedRequired && (
                              <label className="flex items-start gap-2 rounded-xl bg-amber-50 border border-amber-300 px-3 py-2.5 text-[11px] text-amber-950 cursor-pointer">
                                <input
                                  type="checkbox"
                                  checked={editOverRequiredConfirmed}
                                  onChange={(e) => setEditOverRequiredConfirmed(e.target.checked)}
                                  className="mt-0.5 h-4 w-4 rounded"
                                />
                                <span>
                                  <strong>Exceeds Required Amount:</strong> Total paid would exceed sanctioned {formatInr(detail.financeSummary.requiredAmount)}. Check to confirm this revision.
                                </span>
                              </label>
                            )}

                            {/* Proof Replacement (Optional on edit) */}
                            <div className="rounded-xl bg-white border border-slate-200 p-2.5 flex flex-wrap items-center justify-between gap-2">
                              <div className="flex items-center gap-2 text-xs text-slate-700 min-w-0">
                                <FileText className="h-4 w-4 text-slate-500 shrink-0" />
                                <span className="truncate font-semibold">
                                  {editReplacementFile
                                    ? `New: ${editReplacementFile.name}`
                                    : `Current: ${inst.proofFileName}`}
                                </span>
                              </div>
                              <div className="flex items-center gap-1.5">
                                <input
                                  ref={editFileInputRef}
                                  type="file"
                                  accept=".pdf,image/jpeg,image/png,application/pdf"
                                  onChange={(e) => handleEditProofSelect(e.target.files?.[0] || null)}
                                  className="hidden"
                                />
                                <button
                                  type="button"
                                  onClick={() => editFileInputRef.current?.click()}
                                  className="px-2.5 py-1.5 min-h-[34px] rounded-lg border border-slate-300 bg-slate-50 hover:bg-slate-100 text-[11px] font-bold text-slate-800 cursor-pointer"
                                >
                                  Replace
                                </button>
                                {editReplacementFile && (
                                  <button
                                    type="button"
                                    onClick={() => handleEditProofSelect(null)}
                                    className="px-2 py-1.5 rounded-lg text-[11px] font-bold text-slate-500 hover:text-slate-900 cursor-pointer"
                                  >
                                    Keep Existing
                                  </button>
                                )}
                              </div>
                            </div>
                            {editProofError && (
                              <p className="text-[11px] font-semibold text-rose-700">{editProofError}</p>
                            )}

                            <div>
                              <label className="block text-[11px] font-bold text-slate-700 mb-1">
                                Edit Reason (Optional)
                              </label>
                              <input
                                type="text"
                                value={editReason}
                                onChange={(e) => setEditReason(e.target.value)}
                                placeholder="e.g., Corrected bank UTR typo or updated cheque clearance"
                                data-testid="edit-installment-reason"
                                className="w-full min-h-[40px] px-3 py-1.5 rounded-xl border border-slate-300 bg-white text-xs text-slate-900"
                              />
                            </div>

                            <div className="flex items-center justify-end gap-2 pt-1">
                              <button
                                type="button"
                                onClick={() => setEditingInstallmentId(null)}
                                disabled={isSubmittingEdit}
                                data-testid="cancel-edit-installment-btn"
                                className="min-h-[44px] px-4 rounded-xl border border-slate-300 bg-white text-xs font-bold text-slate-700 hover:bg-slate-50 cursor-pointer"
                              >
                                Cancel
                              </button>
                              <Button
                                type="submit"
                                variant="primary"
                                disabled={isSubmittingEdit || (editWouldExceedRequired && !editOverRequiredConfirmed)}
                                data-testid="save-edit-installment-btn"
                                className="min-h-[44px] px-4 rounded-xl text-xs font-bold"
                              >
                                {isSubmittingEdit ? 'Saving Changes...' : 'Save Changes'}
                              </Button>
                            </div>
                          </form>
                        ) : (
                          <div
                            className={`rounded-2xl border p-3.5 shadow-2xs transition-colors ${
                              isVoided
                                ? 'bg-slate-100/80 border-slate-200 opacity-75'
                                : 'bg-white border-slate-200'
                            }`}
                          >
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0">
                                <div className="flex items-center gap-2 flex-wrap">
                                  <span
                                    className={`text-xs font-extrabold ${
                                      isVoided ? 'line-through text-slate-500' : 'text-slate-900'
                                    }`}
                                  >
                                    Installment {inst.installmentNumber} • {inst.periodLabel}
                                  </span>

                                  {hasEdits && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setExpandedHistoryIds((prev) => ({
                                          ...prev,
                                          [inst.id]: !prev[inst.id],
                                        }))
                                      }
                                      data-testid={`edited-pill-${inst.id}`}
                                      title={`Last edited by ${inst.updatedByName || inst.updatedBy || 'Admin'} on ${formatIstDateTime(inst.updatedAt)}`}
                                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-50 text-amber-800 border border-amber-200 cursor-pointer hover:bg-amber-100"
                                    >
                                      <History className="h-2.5 w-2.5" />
                                      <span>Edited</span>
                                    </button>
                                  )}

                                  {isVoided && (
                                    <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-200 text-slate-700">
                                      Voided
                                    </span>
                                  )}
                                </div>

                                <p className="text-[11px] text-slate-500 mt-0.5">
                                  {formatIstDate(inst.dateOfInstallment)} • {inst.paymentMode}
                                  {inst.utrReference ? ` • ${inst.utrReference}` : ''}
                                </p>
                              </div>

                              <span
                                className={`text-sm font-extrabold tabular-nums shrink-0 ${
                                  isVoided ? 'line-through text-slate-400' : 'text-slate-900'
                                }`}
                              >
                                {formatInr(inst.amount)}
                              </span>
                            </div>

                            {isVoided && inst.voidReason && (
                              <p className="mt-2 text-[11px] text-slate-600 bg-white/80 rounded-lg px-2.5 py-1.5 border border-slate-200">
                                <strong>Void Reason:</strong> {inst.voidReason} (by{' '}
                                {inst.voidedByName || inst.voidedBy || 'Admin'} on{' '}
                                {formatIstDateTime(inst.voidedAt)})
                              </p>
                            )}

                            {/* Proof Chip & Actions */}
                            <div className="mt-2.5 flex items-center justify-between gap-2 flex-wrap">
                              <button
                                type="button"
                                onClick={() => openProofViewer(inst)}
                                data-testid={`view-proof-${inst.id}`}
                                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 min-h-[34px] rounded-xl bg-slate-50 hover:bg-sky-50 border border-slate-200 text-[11px] font-semibold text-slate-700 hover:text-[#07225E] cursor-pointer max-w-full"
                              >
                                <FileText className="h-3.5 w-3.5 text-slate-500 shrink-0" />
                                <span className="truncate max-w-[175px]">{inst.proofFileName}</span>
                                <span className="text-[#155AD1] font-bold shrink-0">View</span>
                              </button>

                              {!isVoided && detail.permissions.canWrite && (
                                <div className="flex items-center gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() => handleOpenEditNode(inst)}
                                    data-testid={`edit-installment-btn-${inst.id}`}
                                    className="inline-flex items-center gap-1 px-2.5 py-1.5 min-h-[36px] rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-[11px] font-bold text-slate-700 cursor-pointer"
                                  >
                                    <Pencil className="h-3 w-3" />
                                    <span>Edit</span>
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setEditingInstallmentId(null);
                                      setVoidingInstallmentId(isVoidingThis ? null : inst.id);
                                      setVoidReason('');
                                      setActionError(null);
                                    }}
                                    data-testid={`void-installment-btn-${inst.id}`}
                                    className="px-2.5 py-1.5 min-h-[36px] rounded-xl text-[11px] font-bold text-rose-600 hover:bg-rose-50 cursor-pointer"
                                  >
                                    Void
                                  </button>
                                </div>
                              )}
                            </div>

                            {/* Expanded Audit Edit History */}
                            {showHistory && hasEdits && (
                              <div
                                data-testid={`edit-history-panel-${inst.id}`}
                                className="mt-2.5 rounded-xl bg-amber-50/70 border border-amber-200 p-2.5 space-y-2 text-[11px] text-amber-950"
                              >
                                <p className="font-bold text-amber-900">
                                  Edit History ({inst.editHistory.length})
                                </p>
                                {inst.editHistory.map((h) => (
                                  <div key={h.version} className="border-t border-amber-200/70 pt-1.5 space-y-0.5">
                                    <div className="flex items-center justify-between gap-2">
                                      <span className="font-semibold">
                                        v{h.version} → v{h.version + 1} • {h.editedByName || h.editedBy}
                                      </span>
                                      <span className="text-[10px] text-amber-800">
                                        {formatIstDateTime(h.editedAt)}
                                      </span>
                                    </div>
                                    <p className="text-amber-900">
                                      Previous: {formatInr(h.previousValues.amount)} • {formatIstDate(h.previousValues.dateOfInstallment)} •{' '}
                                      {h.previousValues.periodLabel} • {h.previousValues.paymentMode}
                                      {h.previousValues.utrReference ? ` • ${h.previousValues.utrReference}` : ''}
                                    </p>
                                    {h.reason && (
                                      <p className="text-amber-800 italic">Reason: {h.reason}</p>
                                    )}
                                    {h.previousProofGcsUri && (
                                      <button
                                        type="button"
                                        onClick={() =>
                                          openProofViewer(inst, ` • Prior v${h.version}`, h.version)
                                        }
                                        className="text-[#155AD1] font-bold hover:underline cursor-pointer"
                                      >
                                        View prior proof ({h.previousProofFileName || `v${h.version}`})
                                      </button>
                                    )}
                                  </div>
                                ))}
                              </div>
                            )}

                            {/* Inline Void Confirmation */}
                            {isVoidingThis && (
                              <div
                                data-testid={`void-confirm-box-${inst.id}`}
                                className="mt-3 rounded-xl bg-rose-50 border border-rose-200 p-3 space-y-2"
                              >
                                <p className="text-[11px] font-bold text-rose-900">
                                  Void Installment {inst.installmentNumber}?
                                </p>
                                <p className="text-[11px] text-rose-800">
                                  Voiding subtracts {formatInr(inst.amount)} from Total Disbursed while retaining this entry in the audit trail.
                                </p>
                                <input
                                  type="text"
                                  value={voidReason}
                                  onChange={(e) => setVoidReason(e.target.value)}
                                  placeholder="Mandatory void reason (e.g., Duplicate upload or bank reversal)"
                                  data-testid="void-reason-input"
                                  className="w-full min-h-[40px] px-3 py-1.5 rounded-xl border border-rose-300 bg-white text-xs text-slate-900"
                                />
                                <div className="flex items-center justify-end gap-2">
                                  <button
                                    type="button"
                                    onClick={() => setVoidingInstallmentId(null)}
                                    disabled={isSubmittingVoid}
                                    className="min-h-[38px] px-3 rounded-xl border border-slate-300 bg-white text-xs font-bold text-slate-700 cursor-pointer"
                                  >
                                    Cancel
                                  </button>
                                  <button
                                    type="button"
                                    disabled={isSubmittingVoid || voidReason.trim().length < 3}
                                    onClick={() => handleSubmitVoidInstallment(inst)}
                                    data-testid="confirm-void-installment-btn"
                                    className="min-h-[38px] px-3.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold disabled:opacity-50 cursor-pointer"
                                  >
                                    {isSubmittingVoid ? 'Voiding...' : 'Confirm Void'}
                                  </button>
                                </div>
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}

                  {/* Bottom Dashed Next Milestone / Record New Installment Node */}
                  <div className="relative">
                    <span
                      aria-hidden="true"
                      className="absolute -left-6 top-4 h-[22px] w-[22px] rounded-full bg-white border-2 border-dashed border-[#155AD1] flex items-center justify-center"
                    >
                      <span className="h-1.5 w-1.5 rounded-full bg-[#155AD1]" />
                    </span>

                    {!isCreateOpen ? (
                      <div className="rounded-2xl border-2 border-dashed border-slate-300 bg-white/80 p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                        <div className="text-xs text-slate-600 tabular-nums">
                          <span className="font-bold text-slate-800">
                            Next: {nextMilestoneLabel}
                          </span>{' '}
                          • Remaining <strong>{formatInr(detail.financeSummary.remainingAmount)}</strong>
                        </div>

                        {detail.permissions.canWrite && (
                          <button
                            type="button"
                            disabled={!detail.bank.bankVerified}
                            onClick={handleOpenCreateForm}
                            data-testid="record-new-installment-btn"
                            title={
                              detail.bank.bankVerified
                                ? 'Record a new disbursement installment'
                                : 'Locked until beneficiary bank details are verified'
                            }
                            className={`min-h-[44px] px-4 py-2 rounded-xl text-xs font-bold inline-flex items-center justify-center gap-1.5 transition-all ${
                              detail.bank.bankVerified
                                ? 'bg-[#07225E] hover:bg-[#155AD1] text-white cursor-pointer shadow-2xs'
                                : 'bg-slate-200 text-slate-500 cursor-not-allowed'
                            }`}
                          >
                            {detail.bank.bankVerified ? (
                              <Plus className="h-4 w-4" />
                            ) : (
                              <Lock className="h-3.5 w-3.5" />
                            )}
                            <span>Record New Installment</span>
                          </button>
                        )}
                      </div>
                    ) : (
                      <form
                        onSubmit={handleSubmitCreateInstallment}
                        data-testid="create-installment-form"
                        className="rounded-2xl border-2 border-[#155AD1]/30 bg-sky-50/40 p-4 space-y-3 shadow-xs"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5 text-sm font-extrabold text-slate-900">
                            <Plus className="h-4 w-4 text-[#155AD1]" />
                            <span>Record New Installment</span>
                          </div>
                          <button
                            type="button"
                            onClick={() => setIsCreateOpen(false)}
                            className="text-xs font-bold text-slate-500 hover:text-slate-900 cursor-pointer"
                          >
                            Cancel
                          </button>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                          <div>
                            <label className="block text-[11px] font-bold text-slate-700 mb-1">
                              Amount (₹)
                            </label>
                            <input
                              type="number"
                              min={1}
                              step={1}
                              required
                              value={createAmount}
                              onChange={(e) => {
                                setCreateAmount(e.target.value);
                                setCreateOverRequiredConfirmed(false);
                              }}
                              placeholder="e.g., 6000"
                              data-testid="create-installment-amount"
                              className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs font-bold text-slate-900 tabular-nums"
                            />
                          </div>

                          <div>
                            <label className="block text-[11px] font-bold text-slate-700 mb-1">
                              Date of Installment
                            </label>
                            <input
                              type="date"
                              max={getTodayIstYmd()}
                              required
                              value={createDate}
                              onChange={(e) => setCreateDate(e.target.value)}
                              data-testid="create-installment-date"
                              className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs text-slate-900"
                            />
                          </div>

                          <div>
                            <label className="block text-[11px] font-bold text-slate-700 mb-1">
                              Period Label
                            </label>
                            <input
                              type="text"
                              required
                              value={createPeriod}
                              onChange={(e) => setCreatePeriod(e.target.value)}
                              placeholder="e.g., Q1 or Month 1"
                              data-testid="create-installment-period"
                              className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs text-slate-900"
                            />
                          </div>

                          <div>
                            <label className="block text-[11px] font-bold text-slate-700 mb-1">
                              Payment Mode
                            </label>
                            <select
                              value={createMode}
                              onChange={(e) => setCreateMode(e.target.value as PaymentMode)}
                              data-testid="create-installment-mode"
                              className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs font-semibold text-slate-900"
                            >
                              {VALID_PAYMENT_MODES.map((mode) => (
                                <option key={mode} value={mode}>
                                  {mode}
                                </option>
                              ))}
                            </select>
                          </div>

                          <div className="sm:col-span-2">
                            <label className="block text-[11px] font-bold text-slate-700 mb-1">
                              UTR / Reference No. (Optional)
                            </label>
                            <input
                              type="text"
                              value={createUtr}
                              onChange={(e) => setCreateUtr(e.target.value)}
                              placeholder="Optional for Cheque or voucher payments"
                              data-testid="create-installment-utr"
                              className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs text-slate-900"
                            />
                          </div>
                        </div>

                        {createDuplicateUtrMatch && (
                          <div className="rounded-xl bg-amber-50 border border-amber-200 px-3 py-2 text-[11px] text-amber-900 flex items-start gap-2">
                            <AlertTriangle className="h-3.5 w-3.5 text-amber-600 shrink-0 mt-0.5" />
                            <span>
                              Duplicate UTR warning: &ldquo;{createUtr.trim()}&rdquo; was already recorded in Installment #{createDuplicateUtrMatch.installmentNumber} ({createDuplicateUtrMatch.periodLabel}).
                            </span>
                          </div>
                        )}

                        {createWouldExceedRequired && (
                          <label className="flex items-start gap-2 rounded-xl bg-amber-50 border border-amber-300 px-3 py-2.5 text-[11px] text-amber-950 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={createOverRequiredConfirmed}
                              onChange={(e) => setCreateOverRequiredConfirmed(e.target.checked)}
                              className="mt-0.5 h-4 w-4 rounded"
                            />
                            <span>
                              <strong>Exceeds Remaining Plan:</strong> Total paid ({formatInr(detail.financeSummary.totalPaid + createNumericAmount)}) exceeds sanctioned {formatInr(detail.financeSummary.requiredAmount)}. Check to confirm.
                            </span>
                          </label>
                        )}

                        {/* Mandatory Proof Upload Zone */}
                        <div className="space-y-1.5">
                          <input
                            ref={createFileInputRef}
                            type="file"
                            accept=".pdf,image/jpeg,image/png,application/pdf"
                            onChange={(e) => handleCreateProofSelect(e.target.files?.[0] || null)}
                            data-testid="create-installment-proof-input"
                            className="hidden"
                          />

                          {!createProofFile ? (
                            <button
                              type="button"
                              onClick={() => createFileInputRef.current?.click()}
                              className="w-full min-h-[48px] px-3.5 py-2.5 rounded-xl border-2 border-dashed border-slate-300 bg-white hover:border-[#155AD1] hover:bg-sky-50/40 text-xs font-semibold text-slate-600 flex items-center justify-center gap-2 cursor-pointer transition-colors"
                            >
                              <Upload className="h-4 w-4 text-slate-500" />
                              <span>Document Proof (Required — PDF, JPG, PNG • max 10 MB)</span>
                            </button>
                          ) : (
                            <div className="px-3.5 py-2.5 rounded-xl bg-emerald-50 border border-emerald-200 text-xs font-semibold text-emerald-900 flex items-center justify-between gap-2">
                              <div className="flex items-center gap-2 min-w-0">
                                <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
                                <span className="truncate">
                                  {createProofFile.name} ({Math.max(1, Math.round(createProofFile.size / 1024))} KB)
                                </span>
                              </div>
                              <button
                                type="button"
                                onClick={() => handleCreateProofSelect(null)}
                                aria-label="Remove selected proof"
                                className="p-1 rounded-full text-emerald-700 hover:bg-emerald-100 cursor-pointer"
                              >
                                <X className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          )}

                          {createProofError && (
                            <p className="text-[11px] font-semibold text-rose-700">{createProofError}</p>
                          )}
                        </div>

                        <Button
                          type="submit"
                          variant="primary"
                          disabled={
                            isSubmittingCreate ||
                            !createProofFile ||
                            createNumericAmount <= 0 ||
                            !createDate ||
                            !createPeriod.trim() ||
                            (createWouldExceedRequired && !createOverRequiredConfirmed)
                          }
                          data-testid="save-create-installment-btn"
                          className="w-full min-h-[48px] rounded-xl text-xs font-extrabold text-white shadow-sm disabled:opacity-50"
                          style={{
                            background: 'linear-gradient(135deg, #07225E 0%, #155AD1 100%)',
                          }}
                        >
                          {isSubmittingCreate ? (
                            <span className="inline-flex items-center gap-2">
                              <Loader2 className="h-4 w-4 animate-spin" />
                              <span>Uploading Proof &amp; Saving...</span>
                            </span>
                          ) : (
                            <span>Save Installment &amp; Upload Proof</span>
                          )}
                        </Button>
                      </form>
                    )}
                  </div>
                </div>
              </div>
            </>
          ) : null}
        </div>
      </div>

      {/* Reused DocumentViewerModal for inline PDF / Image preview + authenticated download */}
      {activeProofPreview && (
        <DocumentViewerModal
          isOpen={true}
          title={activeProofPreview.title}
          url={activeProofPreview.url}
          inlineUrl={activeProofPreview.inlineUrl}
          canEdit={false}
          onClose={() => setActiveProofPreview(null)}
        />
      )}
    </div>
  );
}
