'use client';

import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { useParams, useRouter } from 'next/navigation';
import Link from 'next/link';
import { AppShell } from '@/components/layout/AppShell';
import { Button } from '@/components/ui/Button';
import { toDateInputString } from '@/lib/utils/dateInput';
import { ExpensesAndApprovalGrid } from '@/components/education/ExpensesAndApprovalGrid';
import {
  User,
  HeartPulse,
  GraduationCap,
  Edit,
  Clock,
  ArrowLeft,
  CheckCircle2,
  ShieldCheck,
  Home,
  Utensils,
  FileDown,
  Loader2,
  Trash2,
  Eye,
  X,
  ExternalLink,
  AlertCircle,
  FileCheck,
  Landmark,
} from 'lucide-react';
import { BankDetailsEntryModal } from '@/components/sync/BankDetailsEntryModal';
import { notifySubmissionStatusChanged } from '@/lib/client/submissionSyncChannel';
import { useSmartRealtimeRefresh, broadcastRealtimeUpdate } from '@/hooks/useSmartRealtimeRefresh';

import { db } from '@/lib/db/dexieDb';
import { isValidUuidV4 } from '@/features/submission/submissionTypes';
import { formatCurrentClassDisplay } from '@/lib/constants/educationClasses';
import { useEvaluationAccess } from '@/lib/auth/evaluationAccess';
import {
  deriveBeneficiaryReadiness,
  type CanonicalDocumentType,
} from '@/lib/read-model/beneficiaryReadiness';
import { deriveSubmissionStages, maskBankAccountNumber } from '@/lib/shared/submissionStages';
import {
  DocumentPreviewThumbnail,
  DocumentViewerModal,
} from '@/components/evaluation/DocumentPreviewThumbnail';

const CANONICAL_DOC_TO_PARAM: Record<CanonicalDocumentType, string> = {
  'Bank Passbook Front Page': 'passbookPhoto',
  'Aadhaar Card': 'aadhaarCardPhoto',
  'Passport Size Photo': 'childPhoto',
  'Caregiver Signature': 'caregiverSignature',
  'School Fee Receipt': 'feeReceiptPhoto',
  'Academic Marksheet': 'marksheetPhoto',
};

function getInlineDataUrl(record: any, docType: CanonicalDocumentType): string | null {
  if (!record || typeof record !== 'object') return null;
  let candidates: Array<string | undefined> = [];
  if (docType === 'Bank Passbook Front Page') {
    candidates = [
      record.passbookPhotoUrl,
      record.passbook_photo_url,
      record.bankingAndKyc?.passbookPhotoUrl,
      record.raw_payload?.bankingAndKyc?.passbookPhotoUrl,
    ];
  } else if (docType === 'Aadhaar Card') {
    candidates = [
      record.aadhaarCardPhotoUrl,
      record.aadhaar_card_photo_url,
      record.bankingAndKyc?.aadhaarCardPhotoUrl,
      record.raw_payload?.bankingAndKyc?.aadhaarCardPhotoUrl,
    ];
  } else if (docType === 'Passport Size Photo') {
    candidates = [
      record.childPhotoUrl,
      record.child_photo_url,
      record.bankingAndKyc?.childPhotoUrl,
      record.raw_payload?.bankingAndKyc?.childPhotoUrl,
    ];
  } else if (docType === 'Caregiver Signature') {
    candidates = [
      record.signatureDataUrl,
      record.signature_data_url,
      record.signatureUrl,
      record.caregiverConsent?.signatureDataUrl,
      record.consent?.signatureDataUrl,
      record.consent?.caregiverSignature,
      record.raw_payload?.caregiverConsent?.signatureDataUrl,
      record.raw_payload?.consent?.caregiverSignature,
    ];
  } else if (docType === 'School Fee Receipt') {
    candidates = [
      record.feeReceiptPhotoUrl,
      record.fee_receipt_photo_url,
      record.educationExpenses?.feeReceiptPhotoUrl,
      record.raw_payload?.educationExpenses?.feeReceiptPhotoUrl,
    ];
  } else if (docType === 'Academic Marksheet') {
    candidates = [
      record.marksheetPhotoUrl,
      record.marksheet_photo_url,
      record.previousYearMarksheetPhotoUrl,
      record.previous_year_marksheet_photo_url,
      record.educationExpenses?.marksheetPhotoUrl,
      record.educationExpenses?.previousYearMarksheetPhotoUrl,
      record.raw_payload?.educationExpenses?.marksheetPhotoUrl,
      record.raw_payload?.educationExpenses?.previousYearMarksheetPhotoUrl,
    ];
  }

  const slotKey = CANONICAL_DOC_TO_PARAM[docType];
  const attLists = [record.attachments, record.payload?.attachments, record.assetHistory, record.payload?.assetHistory];
  for (const list of attLists) {
    if (!Array.isArray(list)) continue;
    for (const att of list) {
      if (att && typeof att === 'object' && (att.canonicalDocType === slotKey || att.docType === slotKey)) {
        candidates.push(att.dataUrl, att.fileData, att.url, att.uri);
      }
    }
  }

  for (const cand of candidates) {
    if (typeof cand === 'string') {
      const trimmed = cand.trim();
      const lower = trimmed.toLowerCase();
      if (lower.startsWith('data:image/') || lower.startsWith('data:application/pdf') || lower.startsWith('blob:')) {
        return trimmed;
      }
    }
  }
  return null;
}

export default function RecordDetailPage() {
  const params = useParams();
  const router = useRouter();
  const submissionId = params?.submissionId as string;
  const { user } = useEvaluationAccess();

  const [record, setRecord] = useState<any>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [isExporting, setIsExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  // Document Preview Modal State
  const [previewDoc, setPreviewDoc] = useState<{
    docType: string;
    title: string;
    url: string;
    inlineUrl?: string | null;
    state: string;
  } | null>(null);
  const [docRefreshToken, setDocRefreshToken] = useState(0);

  // Approval Mutation State
  const [isUpdatingApproval, setIsUpdatingApproval] = useState(false);
  const [approvalModalOpen, setApprovalModalOpen] = useState(false);
  const [approvalError, setApprovalError] = useState<string | null>(null);
  const [isBankModalOpen, setIsBankModalOpen] = useState(false);
  const [bankSavedNotice, setBankSavedNotice] = useState<string | null>(null);
  const [authBlocked, setAuthBlocked] = useState(false);
  const [serverCapabilities, setServerCapabilities] = useState<{
    canEdit?: boolean;
    canReplaceDocuments?: boolean;
    canUploadOutstandingDocuments?: boolean;
    canEnterBankDetails?: boolean;
  } | null>(null);

  const fetchRecord = useCallback(async (silent = false) => {
    if (!submissionId) return;
    if (!silent) {
      setIsLoading(true);
      setError(null);
    }
    try {
      // 1. Inspect local IndexedDB first (prefer newest queue item)
      let localRecord: any = null;
      let localQueueItem: any = null;
      let matchedDraft: any = null;
      let confirmedRemoteId: string | undefined = undefined;

      try {
        const queueItems = await db.syncQueue.toArray();
        const sortedQueue = [...queueItems].sort((a, b) => Number(b.id || 0) - Number(a.id || 0));
        const localQueue = sortedQueue.find(
          (q) =>
            q.submissionUuid === submissionId ||
            q.remoteSubmissionId === submissionId ||
            (q.payload as any)?.remoteSubmissionId === submissionId ||
            (q.payload as any)?.uuid === submissionId ||
            (q.payload as any)?.clientSubmissionId === submissionId ||
            (q.payload as any)?.uniqueId === submissionId ||
            (q.payload as any)?.artNumber === submissionId ||
            (q.payload as any)?.demographics?.artNumber === submissionId ||
            (q.payload as any)?.legacyBusinessReference === submissionId ||
            String(q.id) === submissionId
        );

        if (localQueue?.payload) {
          localQueueItem = localQueue;
          localRecord = localQueue.payload;
          if (isValidUuidV4(localQueue.remoteSubmissionId)) {
            confirmedRemoteId = localQueue.remoteSubmissionId;
          } else if (isValidUuidV4((localQueue.payload as any).remoteSubmissionId)) {
            confirmedRemoteId = (localQueue.payload as any).remoteSubmissionId;
          }
        }
      } catch (_) {}

      try {
        const drafts = await db.drafts.toArray();
        matchedDraft = drafts.find(
          (d: any) =>
            d.uuid === submissionId ||
            d.remoteSubmissionId === submissionId ||
            d.clientSubmissionId === submissionId ||
            d.demographics?.artNumber === submissionId ||
            d.artNumber === submissionId ||
            d.legacyBusinessReference === submissionId ||
            d.uniqueId === submissionId ||
            d.formData?.uuid === submissionId ||
            d.formData?.demographics?.artNumber === submissionId ||
            String(d.id) === submissionId ||
            (localRecord?.uuid && d.uuid === localRecord.uuid)
        );
        if (matchedDraft) {
          if (!localRecord) {
            localRecord = (matchedDraft as any).formData || matchedDraft;
          }
          if (!confirmedRemoteId && isValidUuidV4(matchedDraft.remoteSubmissionId)) {
            confirmedRemoteId = matchedDraft.remoteSubmissionId;
          }
        }
      } catch (_) {}

      const isLocallySynced =
        localQueueItem?.status === 'synced' ||
        localQueueItem?.status === 'SYNCED' ||
        Boolean(localQueueItem?.acknowledged) ||
        matchedDraft?.syncStatus === 'synced';

      // 2. If a local-only record matches WITHOUT confirmed remote ID or synced status:
      if (localRecord && !confirmedRemoteId && !isLocallySynced) {
        setRecord(localRecord);
        return;
      }

      const targetFetchId =
        confirmedRemoteId ||
        (isLocallySynced && isValidUuidV4(localRecord?.uuid) ? localRecord.uuid : undefined) ||
        (isLocallySynced && isValidUuidV4(localQueueItem?.submissionUuid) ? localQueueItem.submissionUuid : undefined) ||
        submissionId.trim();

      if (targetFetchId) {
        try {
          const res = await fetch(`/api/submissions/${encodeURIComponent(targetFetchId)}`, {
            cache: 'no-store',
          });
          if (res.ok) {
            setAuthBlocked(false);
            const body = await res.json();
            if (body.capabilities) setServerCapabilities(body.capabilities);
            if (body.data) {
              if (silent) {
                const next = body.data;
                setRecord((prev: any) => {
                  if (!prev) return next;
                  const sameVersion =
                    Number(prev.version || prev.revisionNumber || 1) ===
                    Number(next.version || next.revisionNumber || 1);
                  const prevTs = prev.updatedAt || prev.updated_at || '';
                  const nextTs = next.updatedAt || next.updated_at || '';
                  const sameDocFlags =
                    Boolean(prev.hasPassbook) === Boolean(next.hasPassbook) &&
                    Boolean(prev.hasAadhaar) === Boolean(next.hasAadhaar) &&
                    Boolean(prev.hasChildPhoto) === Boolean(next.hasChildPhoto) &&
                    Boolean(prev.hasSignature) === Boolean(next.hasSignature) &&
                    Boolean(prev.hasFeeReceipt) === Boolean(next.hasFeeReceipt) &&
                    Boolean(prev.hasMarksheet) === Boolean(next.hasMarksheet);
                  const sameWorkflow =
                    (prev.approvalStatus || prev.status || '') === (next.approvalStatus || next.status || '') &&
                    (prev.bankDetailsStatus || '') === (next.bankDetailsStatus || '');
                  if (sameVersion && prevTs === nextTs && sameDocFlags && sameWorkflow) {
                    return prev;
                  }
                  return next;
                });
              } else {
                setRecord(body.data);
              }
              return;
            }
          }
          if (res.status === 404 || res.status === 410) {
            if (silent) {
              setRecord(null);
              setError('This record was removed or deleted from central storage.');
              return;
            }
            if (!localRecord) {
              setError('Record not found.');
              return;
            }
          } else if (res.status === 401 || res.status === 403) {
            setAuthBlocked(true);
            if (!localRecord) {
              if (res.status === 401) {
                setError('Authentication required to view this record. Please sign in with your evaluation credentials.');
              } else {
                setError('Access denied: this record is outside your authorized state or district.');
              }
              return;
            }
          } else if (!localRecord) {
            setError(`Unable to load record (${res.status})`);
            return;
          }
        } catch (_) {
          if (!localRecord && !silent) {
            setError('Network error loading submission detail');
            return;
          }
        }
      }

      if (localRecord) {
        setRecord(localRecord);
      } else if (!silent) {
        setError('Record not found.');
      }
    } catch {
      if (!silent) {
        setError('Network error loading submission detail');
      }
    } finally {
      if (!silent) {
        setIsLoading(false);
      }
    }
  }, [submissionId]);

  useEffect(() => {
    if (user?.isVerified) {
      setAuthBlocked(false);
    }
    fetchRecord(false);
  }, [fetchRecord, user?.isVerified]);

  useSmartRealtimeRefresh(() => fetchRecord(true), {
    enabled: Boolean(submissionId && !authBlocked),
    intervalMs: 5000,
    minGapMs: 1500,
    events: ['child_nutrition:doc_uploaded', 'child_nutrition:submission_deleted'],
  });

  const expenses = useMemo(() => {
    const ee = record?.educationExpenses || record?.raw_payload?.educationExpenses;
    if (ee) {
      return {
        ...ee,
        schoolFees: Number(ee.schoolFees ?? record?.school_fees ?? 0),
        tuitionFees: Number(ee.tuitionFees ?? record?.tuition_fees ?? 0),
        books: Number(ee.books ?? record?.books ?? 0),
        stationery: Number(ee.stationery ?? record?.stationery ?? 0),
        uniform: Number(ee.uniform ?? record?.uniform ?? 0),
        transport: Number(ee.transport ?? record?.transport ?? 0),
        otherExpenses: Number(ee.otherExpenses ?? record?.other_expenses ?? 0),
        feeReceiptPhotoUrl:
          ee.feeReceiptPhotoUrl ||
          record.feeReceiptPhotoUrl ||
          record.fee_receipt_photo_url ||
          undefined,
        marksheetPhotoUrl:
          ee.marksheetPhotoUrl ||
          record.marksheetPhotoUrl ||
          record.marksheet_photo_url ||
          undefined,
      };
    }
    return {
      schoolFees: Number(record?.school_fees ?? 0),
      tuitionFees: Number(record?.tuition_fees ?? 0),
      books: Number(record?.books ?? 0),
      stationery: Number(record?.stationery ?? 0),
      uniform: Number(record?.uniform ?? 0),
      transport: Number(record?.transport ?? 0),
      otherExpenses: Number(record?.other_expenses ?? 0),
      feeReceiptPhotoUrl:
        record?.feeReceiptPhotoUrl ||
        record?.fee_receipt_photo_url ||
        undefined,
      marksheetPhotoUrl:
        record?.marksheetPhotoUrl ||
        record?.marksheet_photo_url ||
        undefined,
    };
  }, [record]);

  const support = useMemo(() => {
    const sr = record?.educationSupportRequired || record?.raw_payload?.educationSupportRequired;
    if (sr) {
      return {
        requiredSchoolFees: Number(sr.requiredSchoolFees ?? record?.required_school_fees ?? 0),
        requiredTuitionFees: Number(sr.requiredTuitionFees ?? record?.required_tuition_fees ?? 0),
        requiredBooks: Number(sr.requiredBooks ?? record?.required_books ?? 0),
        requiredStationery: Number(sr.requiredStationery ?? record?.required_stationery ?? 0),
        requiredUniform: Number(sr.requiredUniform ?? record?.required_uniform ?? 0),
        requiredTransport: Number(sr.requiredTransport ?? record?.required_transport ?? 0),
        requiredOtherSupport: Number(sr.requiredOtherSupport ?? record?.required_other_support ?? 0),
      };
    }
    return {
      requiredSchoolFees: Number(record?.required_school_fees ?? 0),
      requiredTuitionFees: Number(record?.required_tuition_fees ?? 0),
      requiredBooks: Number(record?.required_books ?? 0),
      requiredStationery: Number(record?.required_stationery ?? 0),
      requiredUniform: Number(record?.required_uniform ?? 0),
      requiredTransport: Number(record?.required_transport ?? 0),
      requiredOtherSupport: Number(record?.required_other_support ?? 0),
    };
  }, [record]);

  const readiness = useMemo(() => {
    if (!record) return null;
    return deriveBeneficiaryReadiness(record);
  }, [record]);

  const stages = useMemo(() => {
    if (!record) return null;
    return deriveSubmissionStages(record);
  }, [record]);

  const isApproved = useMemo(() => {
    if (!record) return false;
    if (record.isApproved === true || record.approvalStatus === 'APPROVED') return true;
    const val =
      record['Approved Alliance India'] ||
      record.approvedAllianceIndia ||
      record.finalReview?.approvedAllianceIndia ||
      record.raw_payload?.finalReview?.approvedAllianceIndia ||
      record.approved_alliance_india;
    return val === 'Approved' || val === true;
  }, [record]);

  if (isLoading) {
    return (
      <AppShell>
        <div className="max-w-md mx-auto py-16 text-center text-xs text-slate-500">
          Loading child record...
        </div>
      </AppShell>
    );
  }

  if (error || !record) {
    return (
      <AppShell>
        <div className="max-w-md mx-auto py-16 px-4 text-center">
          <div className="bg-white rounded-2xl border border-slate-200 p-8 shadow-xs">
            <h2 className="text-base font-bold text-slate-900">Record Not Found</h2>
            <p className="text-xs text-slate-500 mt-1">
              {error || 'This record could not be located on central storage.'}
            </p>
            <div className="mt-6">
              <Link href="/supervisor/assessments">
                <Button variant="primary" size="sm">
                  View Master Line-List
                </Button>
              </Link>
            </div>
          </div>
        </div>
      </AppShell>
    );
  }

  const childName = record.child_name || record.demographics?.childName || 'Beneficiary';
  const artNumber = record.art_number || record.demographics?.artNumber;
  const remoteId = record.remote_submission_id || submissionId;
  const version = record.version || 1;

  const handleDownloadPdf = async () => {
    setIsExporting(true);
    setExportError(null);
    try {
      const targetId = remoteId || submissionId;
      const res = await fetch(`/api/submissions/${encodeURIComponent(targetId)}/export`);
      if (!res.ok) {
        let errMessage = 'Failed to generate PDF summary. Please try again.';
        try {
          const errJson = await res.json();
          if (errJson?.message && typeof errJson.message === 'string') {
            errMessage = errJson.message;
          }
        } catch {
          // retain fallback error message
        }
        setExportError(errMessage);
        return;
      }
      const blob = await res.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `Survey_Report_${artNumber || targetId}.pdf`;
      document.body.appendChild(a);
      a.click();
      window.URL.revokeObjectURL(url);
      document.body.removeChild(a);
    } catch (err) {
      console.error('PDF export error:', err);
      setExportError('Network error downloading PDF summary. Please retry.');
    } finally {
      setIsExporting(false);
    }
  };

  const handleConfirmDelete = async () => {
    setIsDeleting(true);
    setDeleteError(null);
    try {
      const targetId = remoteId || submissionId;
      const res = await fetch(`/api/submissions/${encodeURIComponent(targetId)}`, {
        method: 'DELETE',
      });
      if (res.ok) {
        broadcastRealtimeUpdate('child_nutrition:submission_deleted');
        router.push('/supervisor/assessments');
        return;
      }
      const data = await res.json().catch(() => ({}));
      setDeleteError(data.error || 'Failed to delete record. Please check authorization.');
    } catch (err) {
      setDeleteError('Network error while deleting record.');
    } finally {
      setIsDeleting(false);
    }
  };

  const handleToggleApproval = async () => {
    setIsUpdatingApproval(true);
    setApprovalError(null);
    try {
      const targetId = remoteId || submissionId;
      const nextStatus = isApproved ? 'Pending' : 'Approved';

      const res = await fetch(`/api/submissions/${encodeURIComponent(targetId)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          approvedAllianceIndia: nextStatus,
          expectedVersion: version,
        }),
      });

      if (res.ok) {
        const body = await res.json();
        setRecord((prev: any) => ({
          ...prev,
          'Approved Alliance India': nextStatus,
          approved_alliance_india: nextStatus,
          version: body.version || version + 1,
        }));
        if (nextStatus === 'Approved') {
          notifySubmissionStatusChanged('child_approved');
        }
        broadcastRealtimeUpdate('child_nutrition:record_synced');
        setApprovalModalOpen(false);
        return;
      }

      if (res.status === 409) {
        setApprovalError('Concurrency conflict: this record was modified by another user. Please reload latest data.');
      } else {
        const data = await res.json().catch(() => ({}));
        setApprovalError(data.message || `Failed to update approval status (${res.status}).`);
      }
    } catch (err) {
      setApprovalError('Network error while updating approval status.');
    } finally {
      setIsUpdatingApproval(false);
    }
  };

  return (
    <AppShell>
      <div className="flex-1 w-full max-w-4xl mx-auto px-4 py-6 sm:py-8 space-y-6">
        {/* Header with Navigation & Actions */}
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between pb-4 border-b border-slate-200 gap-4">
          <div>
            <Link
              href="/supervisor/assessments"
              className="inline-flex items-center text-xs font-semibold text-slate-500 hover:text-slate-800 mb-1"
            >
              <ArrowLeft className="h-3.5 w-3.5 mr-1" />
              <span>Back to Surveys</span>
            </Link>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-xl sm:text-2xl font-bold text-slate-900">{childName}</h1>
              <span className="bg-emerald-50 text-emerald-700 border border-emerald-200 text-xs font-bold px-2 py-0.5 rounded-full flex items-center space-x-1">
                <CheckCircle2 className="h-3 w-3 mr-1" />
                <span>Synced (v{version})</span>
              </span>

              {stages && (
                <>
                  <span
                    className={`text-xs font-bold px-2.5 py-0.5 rounded-full border flex items-center gap-1 ${
                      stages.intakeCompleteness === 'complete'
                        ? 'bg-emerald-50 text-emerald-800 border-emerald-300'
                        : 'bg-amber-50 text-amber-900 border-amber-300'
                    }`}
                  >
                    <span>{stages.intakeCompleteness === 'complete' ? 'Docs Complete' : 'Docs Pending'}</span>
                  </span>

                  <span
                    className={`text-xs font-bold px-2.5 py-0.5 rounded-full border flex items-center gap-1 ${
                      stages.approvalState === 'approved'
                        ? 'bg-emerald-50 text-emerald-800 border-emerald-300'
                        : stages.approvalState === 'rejected'
                        ? 'bg-rose-50 text-rose-800 border-rose-300'
                        : 'bg-amber-50 text-amber-900 border-amber-300'
                    }`}
                  >
                    <span>
                      {stages.approvalState === 'approved'
                        ? 'Approved'
                        : stages.approvalState === 'rejected'
                        ? 'Rejected'
                        : 'Pending Approval'}
                    </span>
                  </span>

                  <span
                    className={`text-xs font-bold px-2.5 py-0.5 rounded-full border flex items-center gap-1 ${
                      stages.bankWorkflow === 'complete'
                        ? 'bg-emerald-50 text-emerald-800 border-emerald-300'
                        : stages.bankWorkflow === 'pending'
                        ? 'bg-amber-50 text-amber-900 border-amber-300'
                        : 'bg-slate-100 text-slate-600 border-slate-300'
                    }`}
                  >
                    <span>
                      {stages.bankWorkflow === 'complete'
                        ? 'Bank Details Complete'
                        : stages.bankWorkflow === 'pending'
                        ? 'Bank Details Pending'
                        : 'Bank Details Not Yet Due'}
                    </span>
                  </span>
                </>
              )}
            </div>
            <p className="text-xs text-slate-500 font-mono mt-0.5">
              ID: {artNumber} • Remote ID: {remoteId}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              onClick={handleDownloadPdf}
              disabled={isExporting}
              className="shadow-2xs text-xs"
            >
              {isExporting ? (
                <Loader2 className="h-4 w-4 mr-1.5 animate-spin" />
              ) : (
                <FileDown className="h-4 w-4 mr-1.5" />
              )}
              <span>{isExporting ? 'Generating PDF...' : 'Download PDF Summary'}</span>
            </Button>

            {(user?.role === 'ADMIN' || user?.role === 'LEADERSHIP') && (
              <Link href={`/assessment/record/${submissionId}/edit`}>
                <Button variant="primary" size="sm" className="bg-teal-700 hover:bg-teal-800 shadow-2xs text-xs">
                  <Edit className="h-4 w-4 mr-1.5" />
                  <span>Edit Record</span>
                </Button>
              </Link>
            )}

            {(stages?.approvalState === 'approved' || isApproved) &&
              (serverCapabilities?.canEnterBankDetails ??
                (user?.role === 'ADMIN' ||
                  user?.role === 'LEADERSHIP' ||
                  (user?.role === 'STATE_REVIEWER' && user?.canEdit !== false) ||
                  user?.role === 'FIELD_USER')) && (
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  onClick={() => setIsBankModalOpen(true)}
                  data-testid="record-enter-bank-btn"
                  className={`shadow-2xs text-xs cursor-pointer ${
                    stages?.bankWorkflow === 'pending'
                      ? 'bg-emerald-600 hover:bg-emerald-700 text-white'
                      : 'bg-amber-700 hover:bg-amber-800 text-white'
                  }`}
                >
                  <Landmark className="h-4 w-4 mr-1.5" />
                  <span>
                    {stages?.bankWorkflow === 'pending' ? 'Enter Bank Details' : 'Update Bank Details'}
                  </span>
                </Button>
              )}

            {user?.role === 'ADMIN' && (
              <Button
                variant="danger"
                size="sm"
                onClick={() => setShowDeleteModal(true)}
                className="bg-rose-50 text-rose-700 border border-rose-200 hover:bg-rose-100 shadow-2xs text-xs cursor-pointer"
              >
                <Trash2 className="h-4 w-4 mr-1.5" />
                <span>Delete Survey</span>
              </Button>
            )}
          </div>
        </div>

        {/* PDF Export Error Banner with Retry */}
        {exportError && (
          <div
            role="alert"
            className="bg-rose-50 border border-rose-300 rounded-2xl p-4 text-xs text-rose-900 flex items-center justify-between gap-3 shadow-xs"
          >
            <div className="flex items-start space-x-3">
              <AlertCircle className="h-5 w-5 text-rose-600 shrink-0 mt-0.5" />
              <div>
                <p className="font-bold">PDF Export Failed</p>
                <p className="mt-0.5 text-rose-800 leading-relaxed">{exportError}</p>
              </div>
            </div>
            <Button
              variant="secondary"
              size="sm"
              onClick={handleDownloadPdf}
              disabled={isExporting}
              className="shrink-0 border-rose-300 text-rose-800 hover:bg-rose-100 text-xs"
            >
              {isExporting ? 'Retrying...' : 'Retry PDF'}
            </Button>
          </div>
        )}

        {/* Approval Mutation Error Banner */}
        {approvalError && (
          <div className="bg-rose-50 border border-rose-300 rounded-2xl p-4 text-xs text-rose-900 flex items-start space-x-3 shadow-xs">
            <AlertCircle className="h-5 w-5 text-rose-600 shrink-0 mt-0.5" />
            <div className="flex-1">
              <p className="font-bold">Approval Update Error</p>
              <p className="mt-0.5 text-rose-800 leading-relaxed">{approvalError}</p>
            </div>
          </div>
        )}

        {bankSavedNotice && (
          <div className="bg-emerald-50 border border-emerald-300 rounded-2xl p-4 text-xs text-emerald-900 flex items-center space-x-3 shadow-xs">
            <CheckCircle2 className="h-5 w-5 text-emerald-600 shrink-0" />
            <p className="font-semibold">{bankSavedNotice}</p>
          </div>
        )}

        {/* Role & Post-Approval Policy Notice */}
        {user?.role && user.role !== 'ADMIN' && user.role !== 'LEADERSHIP' && (
          <div className="bg-amber-50 border border-amber-200 rounded-2xl p-4 text-xs text-amber-900 flex items-start space-x-3 shadow-xs">
            <ShieldCheck className="h-5 w-5 text-amber-600 shrink-0 mt-0.5" />
            <div>
              <p className="font-bold">
                {user.role === 'STATE_REVIEWER'
                  ? 'State Team Evaluation Policy'
                  : 'Approved Record Lock Policy'}
              </p>
              <p className="mt-0.5 text-slate-600 leading-relaxed">
                {stages?.approvalState === 'approved' || isApproved
                  ? 'General assessment survey fields, approval status, and survey deletion remain locked for your role. Post-approval Bank Details and Passbook document upload are enabled via "Enter Bank Details" above.'
                  : 'Approval changes and survey deletion remain restricted to central Administration.'}
              </p>
            </div>
          </div>
        )}

        {/* Overview Cards */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {/* Card 1: Beneficiary Identity */}
          <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs">
            <div className="flex items-center space-x-2 pb-3 mb-3 border-b border-slate-100 text-slate-700">
              <User className="h-4 w-4 text-teal-700" />
              <h3 className="text-sm font-bold text-slate-900">Beneficiary & Caregiver</h3>
            </div>
            <dl className="space-y-2 text-xs">
              <div className="flex justify-between">
                <dt className="text-slate-500">Gender / Age:</dt>
                <dd className="font-semibold text-slate-800">
                  {record.demographics?.gender || record.gender || record['12\nGender'] || record['Gender'] || record.raw_payload?.demographics?.gender || '—'} •{' '}
                  {(() => {
                    const ageVal =
                      record['Age'] ??
                      record['11\nAge'] ??
                      record.demographics?.calculatedAgeYears ??
                      record.calculated_age ??
                      record.raw_payload?.demographics?.calculatedAgeYears;
                    return ageVal !== undefined && ageVal !== null && ageVal !== '' ? `${ageVal} yrs` : '—';
                  })()}
                </dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-slate-500">Date of Birth:</dt>
                <dd className="font-mono text-slate-800">
                  {(() => {
                    const rawDob =
                      record.demographics?.dob ??
                      record.dob ??
                      record['10\nDate of Birth'] ??
                      record['Date of Birth'] ??
                      record.raw_payload?.demographics?.dob;
                    const formatted = toDateInputString(rawDob);
                    return formatted || (typeof rawDob === 'string' && rawDob.trim() ? rawDob : '—');
                  })()}
                </dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-slate-500">District / State:</dt>
                <dd className="font-semibold text-slate-800">
                  {record.demographics?.district || record.district || record['19\nDistrict'] || record['District'] || record.raw_payload?.demographics?.district || '—'} /{' '}
                  {record.demographics?.state || record.state || record['18\nState'] || record['State'] || record.raw_payload?.demographics?.state || '—'}
                </dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-slate-500">Address:</dt>
                <dd className="font-semibold text-slate-800 text-right max-w-[200px] truncate">
                  {record.demographics?.fullAddress || record.address || record['17\nAddress'] || record['Address'] || record.raw_payload?.demographics?.fullAddress || '—'}
                </dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-slate-500">Orphan Status:</dt>
                <dd className="font-semibold text-slate-800">
                  {record.demographics?.orphanStatus || record.orphanStatus || record.orphan_status || record['13\nOrphan Status'] || record['Orphan Status'] || record.raw_payload?.demographics?.orphanStatus || '—'}
                </dd>
              </div>
              {(() => {
                const srVal = record['74\nSR Name'] || record['SR Name'] || record.demographics?.srName || record.srName || record.raw_payload?.demographics?.srName;
                const ssrVal = record['75\nSSR Name'] || record['SSR Name'] || record.demographics?.ssrName || record.ssrName || record.raw_payload?.demographics?.ssrName;
                const gsVal = record['76\nStatus of Guardian/Parent'] || record['Status of Guardian/Parent'] || record.demographics?.guardianStatus || record.guardianStatus || record.raw_payload?.demographics?.guardianStatus;

                const hasSrSsr = (srVal && srVal !== '—' && srVal !== 'N/A') || (ssrVal && ssrVal !== '—' && ssrVal !== 'N/A');
                const hasGs = gsVal && gsVal !== '—' && gsVal !== 'N/A';

                return (
                  <>
                    {hasSrSsr && (
                      <div className="flex justify-between text-xs text-slate-500 italic bg-slate-50 p-1.5 rounded-lg">
                        <dt>SR / SSR Name (Historical Archive):</dt>
                        <dd className="font-mono text-slate-700">{srVal || '—'} / {ssrVal || '—'}</dd>
                      </div>
                    )}
                    {hasGs && (
                      <div className="flex justify-between text-xs text-slate-500 italic bg-slate-50 p-1.5 rounded-lg">
                        <dt>Guardian Status (Historical Archive):</dt>
                        <dd className="font-mono text-slate-700">{gsVal}</dd>
                      </div>
                    )}
                  </>
                );
              })()}
              <div className="flex justify-between border-t border-slate-100 pt-2">
                <dt className="text-slate-500">Primary Caregiver:</dt>
                <dd className="font-semibold text-slate-800">
                  {record.demographics?.caregiverName || record.caregiverName || record.caregiver_name || record.caregiverConsent?.caregiverName || record['14\nCaregiver Full Name'] || record['Caregiver Full Name'] || record.raw_payload?.demographics?.caregiverName || '—'} (
                  {record.demographics?.caregiverRelationship || record.caregiverRelationship || record.caregiver_relationship || record['15\nCaregiver Relation'] || record['Caregiver Relation'] || record.raw_payload?.demographics?.caregiverRelationship || '—'})
                </dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-slate-500">Caregiver Phone:</dt>
                <dd className="font-mono font-semibold text-slate-800">
                  {record.demographics?.contactNumber || record.caregiverPhone || record.caregiver_phone || record['16\nCaregiver Contact'] || record['Caregiver Contact'] || record.raw_payload?.demographics?.contactNumber || '—'}
                </dd>
              </div>
            </dl>
          </div>

          {/* Card 2: Clinical Nutrition & Health Finding */}
          <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs">
            <div className="flex items-center space-x-2 pb-3 mb-3 border-b border-slate-100 text-slate-700">
              <HeartPulse className="h-4 w-4 text-emerald-700" />
              <h3 className="text-sm font-bold text-slate-900">Clinical Nutrition & ART / Viral Load</h3>
            </div>
            <div className="space-y-3">
              {(() => {
                const bmiCat = record.health?.bmiCategory || record['35\nBMI Category'] || record['BMI Category'] || record.nutrition_status || record.nutrition?.nutritionStatus || record.raw_payload?.health?.bmiCategory || '';
                const heightVal = record.health?.heightCm || record.height_cm || record['33\nCurrent Height (cm)'] || record['Current Height (cm)'] || record.nutrition?.heightCm || record.raw_payload?.health?.heightCm;
                const weightVal = record.health?.weightKg || record.weight_kg || record['32\nCurrent Weight (kg)'] || record['Current Weight (kg)'] || record.nutrition?.weightKg || record.raw_payload?.health?.weightKg;
                const bmiVal = record.health?.bmi || record.bmi || record['34\nBMI'] || record['BMI'] || record.nutrition?.bmi || record.raw_payload?.health?.bmi;
                return (
                  <div
                    className={`p-3 rounded-xl border text-xs ${
                      String(bmiCat).includes('SAM')
                        ? 'bg-rose-50 border-rose-200 text-rose-900'
                        : String(bmiCat).includes('MAM')
                        ? 'bg-amber-50 border-amber-200 text-amber-900'
                        : 'bg-emerald-50 border-emerald-200 text-emerald-900'
                    }`}
                  >
                    <div className="font-bold text-sm">
                      {bmiCat || '—'}
                    </div>
                    <div className="mt-1 text-[11px] opacity-90">
                      Height: {heightVal ?? '—'} cm | Weight: {weightVal ?? '—'} kg | BMI: {bmiVal ?? '—'}
                    </div>
                  </div>
                );
              })()}

              <dl className="space-y-1.5 text-xs">
                <div className="flex justify-between">
                  <dt className="text-slate-500">Hemoglobin (Hb):</dt>
                  <dd className="font-semibold text-slate-800">
                    {(() => {
                      const hbVal = record.health?.haemoglobinGdl || record.haemoglobinGdl || record['36\nHemoglobin (g/dL)'] || record['Hemoglobin (g/dL)'] || record.raw_payload?.health?.haemoglobinGdl;
                      const hbCat = record.health?.hbCategory || record['37\nHb Category'] || record['Hb Category'] || record.raw_payload?.health?.hbCategory || '';
                      return hbVal ? `${hbVal} g/dL${hbCat ? ` (${hbCat})` : ''}` : '—';
                    })()}
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-slate-500">ART Status / ID:</dt>
                  <dd className="font-semibold text-slate-800">
                    {record.health?.artStatus || record.artStatus || record['40\nART Status'] || record['ART Status'] || record.raw_payload?.health?.artStatus || '—'} • ID:{' '}
                    {record.health?.artIdNumber || record.artIdNumber || record['42\nART ID Number'] || record['ART ID Number'] || record.raw_payload?.health?.artIdNumber || '—'}
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-slate-500">On ART Since (Initiation):</dt>
                  <dd className="font-mono text-slate-800">
                    {(() => {
                      const rawArtDate =
                        record.health?.artInitiationDate ||
                        record.artInitiationDate ||
                        record.health?.artRegistrationDate ||
                        record['41\nART Registration Date'] ||
                        record['ART Registration Date'] ||
                        record.raw_payload?.health?.artInitiationDate ||
                        record.raw_payload?.health?.artRegistrationDate;
                      const formatted = toDateInputString(rawArtDate);
                      return formatted || (typeof rawArtDate === 'string' && rawArtDate.trim() ? rawArtDate : '—');
                    })()}
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-slate-500">Type of ART Medicines:</dt>
                  <dd className="font-semibold text-slate-800">
                    {record.health?.artMedicineType || record.artMedicineType || record['77\nType of ART Medicines'] || record['Type of ART Medicines'] || record.raw_payload?.health?.artMedicineType || '—'}
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-slate-500">CD4 Count (Latest):</dt>
                  <dd className="font-semibold text-slate-800">
                    {record.health?.cd4Count || record.cd4Count || record['78\nCD4 Count (Latest)'] || record['CD4 Count (Latest)'] || record.raw_payload?.health?.cd4Count || '—'}
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-slate-500">Child With Disability:</dt>
                  <dd className="font-semibold text-slate-800">
                    {(() => {
                      const hasDis = record.health?.hasDisability || record.hasDisability || record['79\nIs Child With Disability'] || record['Is Child With Disability'] || record.raw_payload?.health?.hasDisability || 'No';
                      const disType = record.health?.disabilityType || record.disabilityType || record['80\nTypes of Disability'] || record['Types of Disability'] || record.raw_payload?.health?.disabilityType || 'Unspecified';
                      const disCert = record.health?.disabilityCertificateStatus || record.disabilityCertificateStatus || record['81\nDisability Certificate'] || record['Disability Certificate'] || record.raw_payload?.health?.disabilityCertificateStatus || 'No';
                      return (
                        <>
                          {hasDis}
                          {hasDis === 'Yes' && (
                            <span className="text-slate-600 font-normal ml-1">
                              ({disType} — Cert: {disCert})
                            </span>
                          )}
                        </>
                      );
                    })()}
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-slate-500">Symptoms of Malnutrition:</dt>
                  <dd className="text-slate-800 font-medium">
                    {record.nutrition?.malnutritionSymptoms || record.malnutritionSymptoms || record['83\nSymptoms of Malnutrition'] || record['Symptoms of Malnutrition'] || record.raw_payload?.nutrition?.malnutritionSymptoms || 'None reported'}
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-slate-500">Viral Load / Status:</dt>
                  <dd className="font-semibold text-slate-800">
                    {(() => {
                      const vlVal = record.health?.viralLoad || record.viralLoad || record['45\nViral Load'] || record['Viral Load'] || record.raw_payload?.health?.viralLoad || '';
                      const vlCat = record.health?.vlCategory || record.vlCategory || record['46\nVL Category'] || record['VL Category'] || record.raw_payload?.health?.vlCategory || '';
                      const vlStat = record.health?.vlStatus || record.vlStatus || record['43\nVL Status'] || record['VL Status'] || record.raw_payload?.health?.vlStatus || '';
                      if (vlVal) {
                        return `${vlVal} copies/mL${vlCat ? ` (${vlCat})` : vlStat ? ` (${vlStat})` : ''}`;
                      }
                      return vlStat || vlCat || '—';
                    })()}
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-slate-500">Comorbidities:</dt>
                  <dd className="text-slate-800 font-medium">
                    {(() => {
                      const list = record.health?.otherHealthConditions || record.raw_payload?.health?.otherHealthConditions;
                      if (Array.isArray(list) && list.length > 0) return list.join(', ');
                      return record['38\nComorbidities'] || record['Comorbidities'] || record.health?.otherHealthConditionSpecify || 'None';
                    })()}
                  </dd>
                </div>
              </dl>
            </div>
          </div>

          {/* Card 3: Banking & Identification (KYC) Details */}
          <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs">
            <div className="flex items-center space-x-2 pb-3 mb-3 border-b border-slate-100 text-slate-700">
              <ShieldCheck className="h-4 w-4 text-teal-700" />
              <h3 className="text-sm font-bold text-slate-900">Banking & Identification (KYC)</h3>
            </div>
            <dl className="space-y-2 text-xs">
              <div className="flex justify-between">
                <dt className="text-slate-500">Account Holder:</dt>
                <dd className="font-semibold text-slate-800">
                  {record.bankingAndKyc?.bankAccountHolderName || record.bankingAndKyc?.accountHolderName || record.account_holder_name || record.accountHolderName || record['20\nBank Account Holder Name'] || record['Bank Account Holder Name'] || record.raw_payload?.bankingAndKyc?.bankAccountHolderName || record.raw_payload?.bankingAndKyc?.accountHolderName || '—'}
                </dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-slate-500">Account Number:</dt>
                <dd className="font-mono font-semibold text-slate-800">
                  {record.bankingAndKyc?.bankAccountNumber || record.bankingAndKyc?.accountNumber || record.bank_account_number || record.bankAccountNumber || record['21\nBank Account Number'] || record['Bank Account Number'] || record.raw_payload?.bankingAndKyc?.bankAccountNumber || record.raw_payload?.bankingAndKyc?.accountNumber || '—'}
                </dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-slate-500">IFSC Code:</dt>
                <dd className="font-mono font-semibold text-slate-800">
                  {record.bankingAndKyc?.bankIfscCode || record.bankingAndKyc?.ifscCode || record.ifsc_code || record.ifscCode || record['22\nBank IFSC Code'] || record['Bank IFSC Code'] || record.raw_payload?.bankingAndKyc?.bankIfscCode || record.raw_payload?.bankingAndKyc?.ifscCode || '—'}
                </dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-slate-500">Bank Linked Mobile:</dt>
                <dd className="font-mono font-semibold text-slate-800">
                  {record.bankingAndKyc?.bankLinkedMobileNumber || record.bankLinkedMobileNumber || record['23\nBank Linked Mobile Number'] || record['Bank Linked Mobile Number'] || record.raw_payload?.bankingAndKyc?.bankLinkedMobileNumber || '—'}
                </dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-slate-500">Child Aadhaar Number:</dt>
                <dd className="font-mono font-semibold text-slate-800">
                  {record.masked_aadhaar || record.childAadhaarNumber || record['24\nChild Aadhaar Number'] || record['Child Aadhaar Number'] || record.demographics?.childAadhaarNumber || record.bankingAndKyc?.childAadhaarNumber || record.raw_payload?.demographics?.childAadhaarNumber || record.raw_payload?.bankingAndKyc?.childAadhaarNumber || '—'}
                </dd>
              </div>
              <div className="flex justify-between border-t border-slate-100 pt-2 text-[11px]">
                <dt className="text-slate-500">KYC Documents:</dt>
                <dd className={`font-semibold flex items-center space-x-1 ${readiness?.docDetails?.['Aadhaar Card']?.isPresent && readiness?.docDetails?.['Passport Size Photo']?.isPresent && readiness?.docDetails?.['Bank Passbook Front Page']?.isPresent ? 'text-emerald-700' : 'text-amber-700'}`}>
                  <CheckCircle2 className="h-3 w-3 inline mr-1" />
                  <span>
                    {readiness?.docDetails?.['Bank Passbook Front Page']?.isPresent && readiness?.docDetails?.['Aadhaar Card']?.isPresent && readiness?.docDetails?.['Passport Size Photo']?.isPresent
                      ? 'Passbook, Aadhaar & Photo recorded'
                      : `${[readiness?.docDetails?.['Bank Passbook Front Page']?.isPresent, readiness?.docDetails?.['Aadhaar Card']?.isPresent, readiness?.docDetails?.['Passport Size Photo']?.isPresent].filter(Boolean).length}/3 KYC documents uploaded`}
                  </span>
                </dd>
              </div>
            </dl>
          </div>

          {/* Card 4: Educational & Programme Approval */}
          <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs">
            <div className="flex items-center space-x-2 pb-3 mb-3 border-b border-slate-100 text-slate-700">
              <GraduationCap className="h-4 w-4 text-teal-700" />
              <h3 className="text-sm font-bold text-slate-900">Education & Programme Approval</h3>
            </div>
            <dl className="space-y-2 text-xs">
              <div className="flex justify-between">
                <dt className="text-slate-500">Education Status:</dt>
                <dd className="font-semibold text-slate-800">
                  {record.educationStatus?.educationStatus || record['49\nEducation Status'] || record['Education Status'] || record.raw_payload?.educationStatus?.educationStatus || (record.school_enrolled === false ? 'Out of School' : 'Currently going to school')}
                </dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-slate-500">School Name & Grade:</dt>
                <dd className="font-semibold text-slate-800">
                  {record.educationStatus?.schoolName || record['51\nSchool Name'] || record['School Name'] || record.raw_payload?.educationStatus?.schoolName || '—'} • {formatCurrentClassDisplay(
                    record.educationStatus?.currentClass || record.current_class || record.school_grade || record['54\nCurrent Class'] || record['Current Class'] || record.raw_payload?.educationStatus?.currentClass,
                    record.educationStatus?.currentClassSpecify || record.current_class_specify || record.school_grade_specify || record['Current Class Specify'] || record.raw_payload?.educationStatus?.currentClassSpecify
                  ) || '—'} ({record.educationStatus?.schoolType || record.school_type || record['53\nSchool Type'] || record['School Type'] || record.raw_payload?.educationStatus?.schoolType || '—'})
                </dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-slate-500">Education Scheme Benefit:</dt>
                <dd className="font-semibold text-slate-800">
                  {record.educationStatus?.receivingEducationSchemeBenefit || record['82\nEducation Scheme Benefit'] || record['Education Scheme Benefit'] || record.receivingEducationSchemeBenefit || record.raw_payload?.educationStatus?.receivingEducationSchemeBenefit || '—'}
                </dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-slate-500">Total Annual Education Cost:</dt>
                <dd className="font-bold text-teal-800 text-sm">
                  ₹{Number(record.educationExpenses?.totalAnnualCost ?? record['63\nTotal Annual Education Cost'] ?? record['Total Annual Education Cost'] ?? record.raw_payload?.educationExpenses?.totalAnnualCost ?? record.recommended_grant_amount ?? 0).toLocaleString('en-IN')}
                </dd>
              </div>
              <div className="flex justify-between border-t border-slate-100 pt-2 items-center">
                <dt className="text-slate-500">Alliance India Approval:</dt>
                <dd>
                  {(user?.role === 'ADMIN' || user?.role === 'LEADERSHIP') ? (
                    <button
                      type="button"
                      onClick={() => setApprovalModalOpen(true)}
                      disabled={isUpdatingApproval}
                      className={`inline-flex items-center space-x-1.5 px-3 py-1 rounded-full font-bold text-xs transition-all cursor-pointer shadow-2xs ${
                        isApproved
                          ? 'bg-amber-400 text-amber-950 border border-amber-500 hover:bg-amber-300 ring-2 ring-amber-400/60'
                          : 'bg-white hover:bg-slate-50 text-slate-700 border border-slate-300 hover:border-slate-400'
                      }`}
                      title={isApproved ? 'Click to revoke approval' : 'Click to approve record'}
                      aria-label={`Approval status: ${isApproved ? 'Approved' : 'Pending'}. Click to toggle.`}
                    >
                      {isUpdatingApproval ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <CheckCircle2 className="w-3.5 h-3.5" />
                      )}
                      <span>{isApproved ? 'Approved' : 'Approve Record'}</span>
                    </button>
                  ) : (
                    <span className={`px-2 py-0.5 rounded-full font-bold text-[11px] ${
                      isApproved
                        ? 'bg-emerald-100 text-emerald-800'
                        : 'bg-amber-100 text-amber-800'
                    }`}>
                      {isApproved ? 'Approved' : 'Pending'}
                    </span>
                  )}
                </dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-slate-500">Submitted By:</dt>
                <dd className="font-semibold text-slate-800">
                  {record.finalReview?.formSubmittedBy || record['70\nForm Submitted By'] || record['Form Submitted By'] || record['Submitted By'] || record.interviewer_name || record.interviewerName || record.caseworker_name || record.raw_payload?.finalReview?.formSubmittedBy || 'Field Worker'}
                </dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-slate-500">Organization:</dt>
                <dd className="font-semibold text-slate-800">
                  {record.finalReview?.organizationName || record['69\nOrganization Name'] || record['Organization Name'] || record.raw_payload?.finalReview?.organizationName || 'India HIV/AIDS Alliance'}
                </dd>
              </div>
            </dl>
          </div>
        </div>

        {/* Section: Document Verification & Private Previews */}
        {readiness && (
          <section className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between pb-3 border-b border-slate-100 gap-2">
              <div className="flex items-center space-x-2 text-slate-800">
                <FileCheck className="h-5 w-5 text-teal-700" />
                <h3 className="text-sm sm:text-base font-bold text-slate-900">
                  Document Verification &amp; Attachment Previews
                </h3>
              </div>
              <span className={`text-xs font-bold px-2.5 py-1 rounded-full border self-start sm:self-auto ${
                readiness.isComplete
                  ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                  : 'bg-amber-50 text-amber-800 border-amber-200'
              }`}>
                {readiness.isComplete ? 'All Required Documents Complete' : `${readiness.missingDocTypes.length} Document(s) Pending`}
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3.5">
              {Object.values(readiness.docDetails).map((doc) => {
                const docTypeKey = CANONICAL_DOC_TO_PARAM[doc.docType];
                const assetUrl = `/api/submissions/${encodeURIComponent(remoteId || submissionId)}/asset?docType=${docTypeKey}`;
                const inlineUrl = getInlineDataUrl(record, doc.docType);
                const previewUrl = inlineUrl || assetUrl;
                const isAvailable = doc.isPresent;

                return (
                  <div
                    key={doc.docType}
                    className={`flex flex-col justify-between p-3.5 rounded-xl border transition-all ${
                      doc.isNotApplicable
                        ? 'bg-slate-50/50 border-slate-200 text-slate-400'
                        : doc.isVerified
                        ? 'bg-emerald-50/40 border-emerald-200'
                        : doc.isPresent
                        ? 'bg-sky-50/30 border-sky-200'
                        : 'bg-rose-50/30 border-rose-200'
                    }`}
                  >
                    <div>
                      <div className="flex items-center justify-between gap-1 mb-2">
                        <span className="text-xs font-bold text-slate-800 truncate" title={doc.label}>
                          {doc.label}
                        </span>
                        <span
                          className={`text-[10px] font-bold px-2 py-0.5 rounded-full uppercase tracking-wider shrink-0 ${
                            doc.isNotApplicable
                              ? 'bg-slate-100 text-slate-500 border border-slate-200'
                              : doc.isVerified
                              ? 'bg-emerald-100 text-emerald-800 border border-emerald-300'
                              : doc.isPresent
                              ? 'bg-sky-100 text-sky-800 border border-sky-300'
                              : 'bg-rose-100 text-rose-700 border border-rose-300'
                          }`}
                        >
                          {doc.state === 'not_applicable' ? 'N/A' : doc.state === 'verified' ? 'Verified' : doc.state === 'uploaded' ? 'Uploaded' : 'Missing'}
                        </span>
                      </div>

                      {/* Thumbnail preview container */}
                      {isAvailable ? (
                        <DocumentPreviewThumbnail
                          title={doc.label}
                          assetUrl={assetUrl}
                          inlineUrl={inlineUrl}
                          refreshToken={`${version}:${docRefreshToken}`}
                          onPreview={() =>
                            setPreviewDoc({
                              docType: docTypeKey,
                              title: doc.label,
                              url: previewUrl,
                              inlineUrl,
                              state: doc.state,
                            })
                          }
                        />
                      ) : (
                        <div className="h-32 w-full bg-slate-100/60 rounded-lg border border-dashed border-slate-300 flex flex-col items-center justify-center text-center p-3">
                          <AlertCircle className="h-6 w-6 text-slate-400 mb-1" />
                          <span className="text-xs text-slate-500 font-medium">
                            {doc.isNotApplicable ? 'Not applicable for child' : 'Document not uploaded'}
                          </span>
                        </div>
                      )}
                    </div>

                    {isAvailable && (
                      <div className="mt-3 pt-2 border-t border-slate-100 flex items-center justify-between gap-2">
                        <button
                          type="button"
                          onClick={() =>
                            setPreviewDoc({
                              docType: docTypeKey,
                              title: doc.label,
                              url: previewUrl,
                              inlineUrl,
                              state: doc.state,
                            })
                          }
                          className="inline-flex items-center text-xs font-bold text-teal-700 hover:text-teal-900 transition-colors cursor-pointer min-h-[36px]"
                        >
                          <Eye className="h-3.5 w-3.5 mr-1" />
                          <span>View in Window</span>
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {/* Section 6: Education Expenses & Programme Approval Breakdown */}
        <section className="space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold text-slate-900">
              Education Expenses & Programme Approval Breakdown
            </h3>
            <span className="text-xs text-slate-500">Synced record summary</span>
          </div>
          <ExpensesAndApprovalGrid
            isReadOnly={true}
            currentExpenses={expenses}
            requiredSupport={support}
            canReplaceDocuments={Boolean(
              user?.isVerified &&
                (user.role === 'ADMIN' ||
                  user.role === 'LEADERSHIP' ||
                  (!isApproved &&
                    (serverCapabilities?.canReplaceDocuments ??
                      (user.role === 'FIELD_USER' ||
                        (user.role === 'STATE_REVIEWER' && user.canEdit !== false)))))
            )}
            previewRefreshToken={`${version}:${docRefreshToken}`}
            onOpenDocumentPreview={(docTypeKey, title) => {
              const targetUrl = `/api/submissions/${encodeURIComponent(remoteId || submissionId)}/asset?docType=${docTypeKey}`;
              const canonical: CanonicalDocumentType =
                docTypeKey === 'feeReceiptPhoto' ? 'School Fee Receipt' : 'Academic Marksheet';
              const inlineUrl = getInlineDataUrl(record, canonical);
              setPreviewDoc({
                docType: docTypeKey,
                title,
                url: inlineUrl || targetUrl,
                inlineUrl,
                state: 'uploaded',
              });
            }}
            onCurrentExpenseChange={() => {}}
            onRequiredSupportChange={() => {}}
          />
        </section>

        {/* Delete Confirmation Modal for ADMIN */}
        {showDeleteModal && (
          <div
            className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4 animate-in fade-in"
            role="dialog"
            aria-modal="true"
            aria-labelledby="delete-survey-dialog-title"
          >
            <div className="bg-white rounded-2xl max-w-sm w-full p-6 shadow-2xl border border-slate-200 animate-in zoom-in-95 duration-150">
              <div className="h-10 w-10 rounded-xl bg-rose-50 text-rose-600 flex items-center justify-center mb-3">
                <Trash2 className="h-5 w-5" />
              </div>
              <h3 id="delete-survey-dialog-title" className="text-base font-bold text-slate-900">
                Delete Beneficiary Survey?
              </h3>
              <p className="text-xs text-slate-600 mt-1.5 leading-relaxed">
                Are you sure you want to permanently delete the survey record for{' '}
                <strong className="text-slate-900">{childName}</strong> (ART ID:{' '}
                <span className="font-mono text-teal-800">{artNumber || submissionId}</span>)?
              </p>
              <p className="text-[11px] text-rose-600 mt-2 font-medium">
                This action is irreversible and restricted to verified administrators.
              </p>
              {deleteError && (
                <p className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-lg p-2 mt-3">
                  {deleteError}
                </p>
              )}
              <div className="mt-5 flex items-center justify-end space-x-2">
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setShowDeleteModal(false);
                    setDeleteError(null);
                  }}
                  disabled={isDeleting}
                  className="text-xs"
                >
                  Cancel
                </Button>
                <Button
                  variant="danger"
                  size="sm"
                  onClick={handleConfirmDelete}
                  disabled={isDeleting}
                  className="text-xs bg-rose-600 hover:bg-rose-700 text-white"
                >
                  {isDeleting ? (
                    <>
                      <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />
                      <span>Deleting...</span>
                    </>
                  ) : (
                    <span>Yes, Permanently Delete</span>
                  )}
                </Button>
              </div>
            </div>
          </div>
        )}

        {/* Minimal Full-size Document Viewer Dialog (Download + Pencil Replace) */}
        {previewDoc && (
          <DocumentViewerModal
            isOpen={true}
            title={previewDoc.title}
            url={previewDoc.url}
            inlineUrl={
              previewDoc.inlineUrl ??
              (previewDoc.url.startsWith('data:') || previewDoc.url.startsWith('blob:')
                ? previewDoc.url
                : null)
            }
            statusBadge={previewDoc.state}
            canEdit={(() => {
              if (!user?.isVerified || (!remoteId && !submissionId)) return false;
              if (user.role === 'ADMIN' || user.role === 'LEADERSHIP') return true;
              if (user.role === 'STATE_REVIEWER') {
                return Boolean(!isApproved && user.canEdit !== false && (serverCapabilities?.canReplaceDocuments ?? true));
              }
              if (user.role === 'FIELD_USER') {
                if (isApproved) {
                  return previewDoc.docType === 'passbookPhoto' && (serverCapabilities?.canEnterBankDetails ?? true);
                }
                return Boolean(serverCapabilities?.canReplaceDocuments ?? true);
              }
              return false;
            })()}
            onReplace={async (newDataUrl: string) => {
              const targetId = remoteId || submissionId;
              const res = await fetch(`/api/submissions/${encodeURIComponent(targetId)}/asset`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  docType: previewDoc.docType,
                  fileData: newDataUrl,
                  expectedRevision: version,
                }),
              });
              const data = await res.json().catch(() => ({}));
              if (!res.ok || data.status === 'error' || data.status === 'conflict') {
                throw new Error(data.message || `Failed to replace document (HTTP ${res.status}).`);
              }
              const nextRev = data.newRevision || data.revisionNumber || version + 1;
              const nextAssetUrl =
                data.assetUrl ||
                `/api/submissions/${encodeURIComponent(targetId)}/asset?docType=${encodeURIComponent(previewDoc.docType)}`;
              const bustUrl = `${nextAssetUrl}&t=${Date.now()}`;
              setDocRefreshToken((n) => n + 1);
              setPreviewDoc((prev) => (prev ? { ...prev, url: bustUrl, inlineUrl: null } : prev));
              setRecord((prev: any) => (prev ? { ...prev, version: nextRev, revisionNumber: nextRev } : prev));
              try {
                const reloadRes = await fetch(`/api/submissions/${encodeURIComponent(targetId)}`, { cache: 'no-store' });
                if (reloadRes.ok) {
                  const body = await reloadRes.json();
                  if (body?.capabilities) setServerCapabilities(body.capabilities);
                  if (body?.data) setRecord(body.data);
                }
              } catch {
                // Keep updated version if background reload fails
              }
              broadcastRealtimeUpdate('child_nutrition:record_synced');
            }}
            onDelete={async () => {
              const targetId = remoteId || submissionId;
              const res = await fetch(
                `/api/submissions/${encodeURIComponent(targetId)}/asset?docType=${encodeURIComponent(previewDoc.docType)}`,
                {
                  method: 'DELETE',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({
                    docType: previewDoc.docType,
                    expectedRevision: version,
                  }),
                }
              );
              const data = await res.json().catch(() => ({}));
              if (!res.ok || data.status === 'error' || data.status === 'conflict') {
                throw new Error(data.message || `Failed to remove document (HTTP ${res.status}).`);
              }
              setDocRefreshToken((n) => n + 1);
              await fetchRecord(true);
              broadcastRealtimeUpdate('child_nutrition:record_synced');
            }}
            onClose={() => setPreviewDoc(null)}
          />
        )}

        {/* Approval Confirmation Dialog for ADMIN and LEADERSHIP */}
        {approvalModalOpen && (
          <div
            className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4 animate-in fade-in"
            role="dialog"
            aria-modal="true"
            aria-labelledby="approval-dialog-title"
          >
            <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl border border-slate-200 space-y-4 animate-in zoom-in-95 duration-150">
              <div className="flex items-center space-x-3 pb-3 border-b border-slate-100">
                <div className="h-10 w-10 rounded-xl bg-amber-50 border border-amber-200 text-amber-700 flex items-center justify-center">
                  <CheckCircle2 className="h-6 w-6" />
                </div>
                <div>
                  <h3 id="approval-dialog-title" className="text-base font-bold text-slate-900">
                    Confirm Approval Status Transition
                  </h3>
                  <p className="text-xs text-slate-500">
                    Beneficiary: <strong className="text-slate-800">{childName}</strong> • ART ID:{' '}
                    <span className="font-mono font-semibold text-teal-800">{artNumber || submissionId}</span>
                  </p>
                </div>
              </div>

              <div className="p-3.5 bg-slate-50 rounded-xl border border-slate-200/80 space-y-2 text-xs">
                <div className="flex justify-between items-center">
                  <span className="text-slate-500 font-medium">Current Status:</span>
                  <span className="font-bold text-slate-800">
                    {isApproved ? 'Approved' : 'Pending'}
                  </span>
                </div>
                <div className="flex justify-between items-center">
                  <span className="text-slate-500 font-medium">Proposed Transition:</span>
                  <span
                    className={`font-bold px-2 py-0.5 rounded-full ${
                      isApproved
                        ? 'bg-amber-100 text-amber-900'
                        : 'bg-emerald-100 text-emerald-900'
                    }`}
                  >
                    {isApproved ? 'Approved → Pending (Remove Approval)' : 'Pending → Approved (Approve Record)'}
                  </span>
                </div>
                <div className="flex justify-between items-center text-[11px] text-slate-400">
                  <span>Record Version (OCC):</span>
                  <span className="font-mono font-semibold">v{version}</span>
                </div>
              </div>

              <p className="text-xs text-slate-600 leading-relaxed">
                Confirming will save this approval status to the central records database under your authorized identity.
              </p>

              <div className="pt-2 flex items-center justify-end space-x-2.5">
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setApprovalModalOpen(false)}
                  disabled={isUpdatingApproval}
                  className="text-xs"
                >
                  Cancel
                </Button>
                <Button
                  variant="primary"
                  size="sm"
                  onClick={handleToggleApproval}
                  disabled={isUpdatingApproval}
                  className={`text-xs ${
                    isApproved
                      ? 'bg-amber-600 hover:bg-amber-700 text-white'
                      : 'bg-teal-800 hover:bg-teal-900 text-white'
                  }`}
                >
                  {isUpdatingApproval ? (
                    <>
                      <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />
                      <span>Updating...</span>
                    </>
                  ) : (
                    <span>{isApproved ? 'Remove Approval' : 'Approve Record'}</span>
                  )}
                </Button>
              </div>
            </div>
          </div>
        )}
      </div>

      <BankDetailsEntryModal
        isOpen={isBankModalOpen}
        submission={{
          id: submissionId,
          submissionId: remoteId || submissionId,
          childName,
          revisionNumber: version,
          rawRecord: record,
        }}
        onClose={() => setIsBankModalOpen(false)}
        onSuccess={async () => {
          setIsBankModalOpen(false);
          setBankSavedNotice('Bank details and passbook document saved on central server.');
          try {
            const targetId = remoteId || submissionId;
            const res = await fetch(`/api/submissions/${encodeURIComponent(targetId)}`, {
              cache: 'no-store',
            });
            if (res.ok) {
              const body = await res.json();
              if (body?.data) setRecord(body.data);
            }
          } catch {
            // Keep existing optimistic/saved state on transient refetch failure
          }
          broadcastRealtimeUpdate('child_nutrition:record_synced');
        }}
      />
    </AppShell>
  );
}
