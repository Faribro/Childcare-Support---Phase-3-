/**
 * Transactional Finance & Disbursements Ledger Service.
 *
 * Security & Concurrency Invariants:
 * 1. Approved beneficiaries ONLY (`APPROVED`, `APPROVED_BANK_PENDING`, `INTAKE_COMPLETE`, etc.).
 * 2. Includes approved children even when initial survey grantAmount === 0 (for Option A override).
 * 3. Every installment create / edit / void / plan override executes inside a single atomic Firestore
 *    transaction updating both `submissions/{docId}/installments/{installmentId}` and parent `financeSummary`.
 * 4. Proof documents are stored exclusively in private GCS under
 *    `finance/<submissionId>/<installmentId>/<timestamp>-<sanitizedFilename>` (never base64 in Firestore).
 * 5. Edit & void mutations enforce `expectedVersion` optimistic concurrency (`409 VERSION_CONFLICT`),
 *    append immutable `editHistory[]`, and never hard-delete financial entries.
 * 6. State Reviewers (`STATE_REVIEWER`) are strictly read-only & scoped to their allowed states/districts.
 */

import crypto from 'crypto';
import { canonicalSubmissionAdapter, normalizeSubmissionData } from './canonicalSubmissionAdapter';
import {
  isDistrictAuthorized,
  isStateAuthorized,
  logSecurityEvent,
  type UserAccessScope,
} from './authorisation';
import { GcsStorageService } from './gcsStorageService';
import {
  buildFinanceProofStorageKey,
  MAX_FINANCE_PROOF_BYTES,
  validateFinanceProofInput,
} from './financeProofValidation';
import { deriveSubmissionStages } from '@/lib/shared/submissionStages';
import {
  canReadFinanceLedger,
  computeFinanceLedgerKpis,
  computeFinanceRollup,
  deriveBankSnapshotFromSubmission,
  extractSurveyGrantAmount,
  findDuplicateUtrMatch,
  isApprovedBeneficiaryForFinance,
  isFinanceLeadershipAdmin,
  MAX_FINANCE_AMOUNT_INR,
  VALID_FINANCE_CADENCES,
  VALID_PAYMENT_MODES,
  validateInstallmentDateYmd,
  type FinanceCadence,
  type FinanceInstallmentRecord,
  type FinanceLedgerKpis,
  type FinanceLedgerRow,
  type FinanceStatus,
  type FinanceSubmissionDetailDTO,
  type FinanceSummaryDoc,
  type InstallmentEditHistoryEntry,
  type PaymentMode,
} from '@/lib/finance/financeTypes';

export interface FinanceServiceError {
  ok: false;
  statusCode: number;
  code: string;
  message: string;
  extra?: Record<string, any>;
}

export interface FinanceServiceSuccess<T> {
  ok: true;
  statusCode: number;
  data: T;
}

export type FinanceServiceResult<T> = FinanceServiceSuccess<T> | FinanceServiceError;

// Per-adapter/process mock installment store for deterministic transaction-like unit testing
let mockInstallmentsByDoc = new WeakMap<object, Map<string, FinanceInstallmentRecord[]>>();
const globalFallbackInstallments = new Map<string, FinanceInstallmentRecord[]>();
let fallbackFinanceGcs: GcsStorageService | null = null;

export function resetFinanceMockStateForTesting(): void {
  mockInstallmentsByDoc = new WeakMap<object, Map<string, FinanceInstallmentRecord[]>>();
  globalFallbackInstallments.clear();
  fallbackFinanceGcs = null;
}

function getMockBucketForAdapter(adapter: any): Map<string, FinanceInstallmentRecord[]> {
  if (adapter && typeof adapter === 'object') {
    let existing = mockInstallmentsByDoc.get(adapter);
    if (!existing) {
      existing = new Map<string, FinanceInstallmentRecord[]>();
      mockInstallmentsByDoc.set(adapter, existing);
    }
    return existing;
  }
  return globalFallbackInstallments;
}

function resolveFinanceGcsService(adapter: any): GcsStorageService {
  const active = typeof adapter?.getActiveGcsService === 'function' ? adapter.getActiveGcsService() : null;
  if (active) return active;
  if (!fallbackFinanceGcs) {
    const rawEnv = (process.env.APP_ENV || process.env.NEXT_PUBLIC_APP_ENV || 'staging').toLowerCase().trim();
    const appEnv = rawEnv === 'production' ? 'production' : 'staging';
    const defaultBucket = appEnv === 'production' ? 'cs-p3-childcare-production' : 'cs-p3-childcare-staging';
    fallbackFinanceGcs = new GcsStorageService({
      appEnv,
      bucketName: process.env.GCS_BUCKET_NAME || defaultBucket,
      projectId: process.env.GOOGLE_CLOUD_PROJECT || 'cs-p3-production',
    });
  }
  return fallbackFinanceGcs;
}

function isDeletedDoc(raw: any): boolean {
  return Boolean(raw && (raw.deletedAt || raw.isDeleted === true || raw.status === 'DELETED'));
}

function mergeRawWithPayload(raw: any): any {
  if (!raw || typeof raw !== 'object') return raw;
  const base = raw.payload && typeof raw.payload === 'object'
    ? { ...raw.payload, ...raw }
    : { ...raw };
  const docId = String(raw.id || raw.remoteSubmissionId || raw.clientSubmissionId || raw.uniqueId || '');
  const normalized = normalizeSubmissionData(base, docId, Number(raw.version || raw.revisionNumber || 1));
  if (raw.financeSummary !== undefined) normalized.financeSummary = raw.financeSummary;
  if (raw.financePlan !== undefined) normalized.financePlan = raw.financePlan;
  if (raw.state !== undefined && raw.state !== '') normalized.state = raw.state;
  if (raw.district !== undefined && raw.district !== '') normalized.district = raw.district;
  normalized.id = docId;
  normalized.remoteSubmissionId = docId;
  normalized.uniqueId = raw.uniqueId || normalized.uniqueId || docId;
  return normalized;
}

function buildInstallmentProofUrl(submissionId: string, installmentId: string, version?: number): string {
  const base = `/api/submissions/${encodeURIComponent(submissionId)}/finance/installments/${encodeURIComponent(installmentId)}/proof`;
  return typeof version === 'number' && version >= 1 ? `${base}?version=${version}` : base;
}

function sortInstallmentsChronologically(list: FinanceInstallmentRecord[]): FinanceInstallmentRecord[] {
  return [...list].sort((a, b) => {
    const dCmp = (a.dateOfInstallment || '').localeCompare(b.dateOfInstallment || '');
    if (dCmp !== 0) return dCmp;
    const nCmp = (a.installmentNumber || 0) - (b.installmentNumber || 0);
    if (nCmp !== 0) return nCmp;
    return (a.recordedAt || '').localeCompare(b.recordedAt || '');
  });
}

function sanitizeInstallmentForClient(
  inst: FinanceInstallmentRecord,
  submissionId: string
): FinanceInstallmentRecord {
  return {
    ...inst,
    proofUrl: buildInstallmentProofUrl(submissionId, inst.id),
    utrReference: inst.utrReference || '',
    editHistory: Array.isArray(inst.editHistory) ? inst.editHistory : [],
  };
}

function resolveEffectivePlanAndSummary(
  normalized: Record<string, any>,
  rawDoc: Record<string, any>,
  installments: FinanceInstallmentRecord[] | null
): {
  surveyGrantAmount: number;
  bank: ReturnType<typeof deriveBankSnapshotFromSubmission>;
  financeSummary: FinanceSummaryDoc;
} {
  const stages = deriveSubmissionStages(normalized);
  const surveyGrantAmount = extractSurveyGrantAmount(normalized);
  const bank = deriveBankSnapshotFromSubmission(normalized, stages, { includeFullAccount: false });
  const persistedPlan = rawDoc?.financePlan || rawDoc?.financeSummary || {};
  const persistedSummary = rawDoc?.financeSummary;

  const hasOverride = persistedPlan?.requiredAmountSource === 'ADMIN_OVERRIDE' &&
    typeof persistedPlan?.requiredAmount === 'number' &&
    Number.isFinite(persistedPlan.requiredAmount) &&
    persistedPlan.requiredAmount >= 0;

  const requiredAmount = hasOverride
    ? Math.round(persistedPlan.requiredAmount)
    : surveyGrantAmount;
  const requiredAmountSource = hasOverride ? 'ADMIN_OVERRIDE' : 'SURVEY_GRANT';
  const cadence: FinanceCadence = persistedPlan?.cadence === 'Monthly' ? 'Monthly' : 'Quarterly';

  if (installments !== null) {
    const financeSummary = computeFinanceRollup({
      requiredAmount,
      requiredAmountSource,
      cadence,
      bankVerified: bank.bankVerified,
      installments,
      overrideReason: persistedPlan?.overrideReason,
      updatedBy: persistedPlan?.updatedBy,
      updatedByName: persistedPlan?.updatedByName,
      updatedAt: persistedPlan?.updatedAt,
    });
    return { surveyGrantAmount, bank, financeSummary };
  }

  // Ledger list mode uses denormalized parent `financeSummary` rollup without N+1 subcollection queries
  const totalPaid = Number(persistedSummary?.totalPaid) || 0;
  const installmentCount = Number(persistedSummary?.installmentCount) || 0;
  const lastInstallmentDate = persistedSummary?.lastInstallmentDate || null;
  const remainingAmount = Math.max(0, requiredAmount - totalPaid);
  const financeStatus: FinanceStatus = !bank.bankVerified
    ? 'BANK_PENDING'
    : installmentCount <= 0 || totalPaid <= 0
    ? 'READY_TO_PAY'
    : requiredAmount > 0 && totalPaid >= requiredAmount
    ? 'FULLY_PAID'
    : 'IN_PROGRESS';

  return {
    surveyGrantAmount,
    bank,
    financeSummary: {
      requiredAmount,
      requiredAmountSource,
      cadence,
      totalPaid,
      remainingAmount,
      installmentCount,
      financeStatus,
      lastInstallmentDate,
      bankVerified: bank.bankVerified,
      ...(persistedPlan?.overrideReason ? { overrideReason: persistedPlan.overrideReason } : {}),
      ...(persistedSummary?.updatedBy ? { updatedBy: persistedSummary.updatedBy } : {}),
      ...(persistedSummary?.updatedByName ? { updatedByName: persistedSummary.updatedByName } : {}),
      ...(persistedSummary?.updatedAt ? { updatedAt: persistedSummary.updatedAt } : {}),
    },
  };
}

function checkRecordScope(scope: UserAccessScope, normalized: Record<string, any>, resourceId: string): FinanceServiceError | null {
  const state = String(normalized.state || normalized.demographics?.state || '');
  const district = String(normalized.district || normalized.demographics?.district || '');
  if (!isStateAuthorized(scope, state) || (district && !isDistrictAuthorized(scope, state, district))) {
    logSecurityEvent({
      actor: scope.userId,
      actorRole: scope.role,
      eventType: 'SCOPE_VIOLATION',
      outcome: 'DENY',
      targetResource: resourceId,
      scope: `state=${state},district=${district}`,
      details: `Finance access denied outside geographic scope for role ${scope.role}`,
    });
    return {
      ok: false,
      statusCode: 403,
      code: 'FORBIDDEN_SCOPE',
      message: 'Access denied to beneficiary financial records outside your assigned geographic scope.',
    };
  }
  return null;
}

async function resolveSubmissionContext(submissionId: string): Promise<{
  adapter: any;
  db: any;
  docId: string;
  docRef: any | null;
  rawDoc: any;
} | null> {
  const adapter = await canonicalSubmissionAdapter.getFirestoreAdapter();
  const db = await adapter.getDb();

  if (db) {
    const resolved = await adapter.resolveSubmissionDoc(submissionId, db);
    if (!resolved || isDeletedDoc(resolved.data)) {
      return null;
    }
    const docId = String(resolved.ref?.id || resolved.data?.id || submissionId);
    return { adapter, db, docId, docRef: resolved.ref, rawDoc: resolved.data };
  }

  const mock = adapter.resolveMockSubmission(submissionId);
  if (!mock || isDeletedDoc(mock)) {
    return null;
  }
  const docId = String(mock.id || submissionId);
  return { adapter, db: null, docId, docRef: null, rawDoc: mock };
}

/**
 * Lists approved beneficiary finance summaries + KPIs in the caller's authorized scope.
 * Includes approved children with initial grantAmount === 0.
 */
export async function listFinanceLedgerForScope(
  scope: UserAccessScope,
  filters?: {
    status?: string | null;
    cadence?: string | null;
    q?: string | null;
    state?: string | null;
  }
): Promise<
  FinanceServiceResult<{
    rows: FinanceLedgerRow[];
    allRowsCount: number;
    kpis: FinanceLedgerKpis;
    permissions: {
      canWrite: boolean;
      canExportCsv: boolean;
      isReadOnlyStateView: boolean;
    };
  }>
> {
  if (!scope.isVerified || !canReadFinanceLedger(scope.role)) {
    return {
      ok: false,
      statusCode: 403,
      code: 'FORBIDDEN',
      message: 'Finance ledger access requires Administration, Leadership, or State Team reviewer clearance.',
    };
  }

  const adapter = await canonicalSubmissionAdapter.getFirestoreAdapter();
  const db = await adapter.getDb();

  let rawDocs: any[] = await adapter.listSubmissionsRawForFinance(5000);
  if (rawDocs.length === 0 && !db && canonicalSubmissionAdapter.getDataEngine() !== 'firestore') {
    const canonicalRes = await canonicalSubmissionAdapter.listSubmissions({ limit: 5000, role: 'supervisor' });
    rawDocs = canonicalRes?.data || [];
  }

  const mockInstallments = getMockBucketForAdapter(adapter);
  const allScopedRows: FinanceLedgerRow[] = [];

  for (const rawDoc of rawDocs) {
    if (!rawDoc || isDeletedDoc(rawDoc)) continue;
    const normalized = mergeRawWithPayload(rawDoc);
    const stages = deriveSubmissionStages(normalized);
    if (!isApprovedBeneficiaryForFinance(normalized, stages)) continue;

    const state = String(normalized.state || normalized.demographics?.state || '');
    const district = String(normalized.district || normalized.demographics?.district || '');
    if (!isStateAuthorized(scope, state)) continue;
    if (district && !isDistrictAuthorized(scope, state, district)) continue;

    const submissionId = String(normalized.id || normalized.uniqueId);
    const mockInsts = !db ? mockInstallments.get(submissionId) || [] : null;
    const { surveyGrantAmount, bank, financeSummary } = resolveEffectivePlanAndSummary(
      normalized,
      rawDoc,
      mockInsts
    );

    const progressPercent = financeSummary.requiredAmount > 0
      ? Math.min(100, Math.round((financeSummary.totalPaid / financeSummary.requiredAmount) * 100))
      : financeSummary.totalPaid > 0
      ? 100
      : 0;

    allScopedRows.push({
      submissionId,
      uniqueId: String(normalized.uniqueId || submissionId),
      childName: String(normalized.childName || normalized.demographics?.childName || 'Unnamed Child'),
      state: state || 'Unknown',
      district: district || 'Unknown',
      surveyGrantAmount,
      requiredAmount: financeSummary.requiredAmount,
      requiredAmountSource: financeSummary.requiredAmountSource,
      cadence: financeSummary.cadence,
      totalPaid: financeSummary.totalPaid,
      remainingAmount: financeSummary.remainingAmount,
      progressPercent,
      installmentCount: financeSummary.installmentCount,
      financeStatus: financeSummary.financeStatus,
      lastInstallmentDate: financeSummary.lastInstallmentDate,
      bankVerified: bank.bankVerified,
      bankName: bank.bankName,
      maskedAccountNumber: bank.maskedAccountNumber,
    });
  }

  const kpis = computeFinanceLedgerKpis(allScopedRows);

  // Optional server-side filtering if query params are supplied
  let filteredRows = allScopedRows;
  const statusFilter = (filters?.status || '').trim().toUpperCase();
  if (statusFilter && statusFilter !== 'ALL') {
    filteredRows = filteredRows.filter((r) => r.financeStatus === statusFilter);
  }
  const cadenceFilter = (filters?.cadence || '').trim();
  if (cadenceFilter === 'Monthly' || cadenceFilter === 'Quarterly') {
    filteredRows = filteredRows.filter((r) => r.cadence === cadenceFilter);
  }
  const stateFilter = (filters?.state || '').trim().toLowerCase();
  if (stateFilter && stateFilter !== 'all') {
    filteredRows = filteredRows.filter((r) => r.state.toLowerCase() === stateFilter);
  }
  const q = (filters?.q || '').trim().toLowerCase();
  if (q) {
    filteredRows = filteredRows.filter(
      (r) =>
        r.uniqueId.toLowerCase().includes(q) ||
        r.submissionId.toLowerCase().includes(q) ||
        r.childName.toLowerCase().includes(q) ||
        r.district.toLowerCase().includes(q) ||
        r.state.toLowerCase().includes(q)
    );
  }

  const canWrite = isFinanceLeadershipAdmin(scope.role);

  logSecurityEvent({
    actor: scope.userId,
    actorRole: scope.role,
    eventType: 'FINANCE_LEDGER_ACCESSED',
    outcome: 'ALLOW',
    targetResource: 'finance_ledger',
    scope: `states=${scope.allowedStates.join(',')}`,
    details: `Viewed finance ledger (${allScopedRows.length} approved beneficiaries, canWrite=${canWrite})`,
  });

  return {
    ok: true,
    statusCode: 200,
    data: {
      rows: filteredRows,
      allRowsCount: allScopedRows.length,
      kpis,
      permissions: {
        canWrite,
        canExportCsv: canWrite,
        isReadOnlyStateView: !canWrite,
      },
    },
  };
}

/**
 * Fetches full disbursement plan, bank snapshot (masked unless authorized `?revealAccount=1`),
 * and chronological installment timeline for a single approved beneficiary.
 */
export async function getSubmissionFinanceDetailForScope(
  submissionId: string,
  scope: UserAccessScope,
  options?: { revealAccount?: boolean }
): Promise<FinanceServiceResult<FinanceSubmissionDetailDTO>> {
  if (!scope.isVerified || !canReadFinanceLedger(scope.role)) {
    return {
      ok: false,
      statusCode: 403,
      code: 'FORBIDDEN',
      message: 'Access denied to child financial entries.',
    };
  }

  const ctx = await resolveSubmissionContext(submissionId);
  if (!ctx) {
    return {
      ok: false,
      statusCode: 404,
      code: 'NOT_FOUND',
      message: `Beneficiary submission '${submissionId}' not found.`,
    };
  }

  const normalized = mergeRawWithPayload(ctx.rawDoc);
  const scopeError = checkRecordScope(scope, normalized, ctx.docId);
  if (scopeError) return scopeError;

  const stages = deriveSubmissionStages(normalized);
  if (!isApprovedBeneficiaryForFinance(normalized, stages)) {
    return {
      ok: false,
      statusCode: 409,
      code: 'BENEFICIARY_NOT_APPROVED',
      message: 'Financial disbursement entries are only available for Leadership-approved beneficiaries.',
    };
  }

  let installments: FinanceInstallmentRecord[] = [];
  if (ctx.db && ctx.docRef) {
    installments = await ctx.adapter.getSubmissionFinanceInstallments(ctx.docId);
  } else {
    const mockMap = getMockBucketForAdapter(ctx.adapter);
    installments = [...(mockMap.get(ctx.docId) || [])];
  }

  const sortedInstallments = sortInstallmentsChronologically(installments).map((inst) =>
    sanitizeInstallmentForClient(inst, ctx.docId)
  );

  const canWrite = isFinanceLeadershipAdmin(scope.role);
  const shouldRevealAccount = Boolean(options?.revealAccount && canWrite);
  if (options?.revealAccount && !canWrite) {
    logSecurityEvent({
      actor: scope.userId,
      actorRole: scope.role,
      eventType: 'ACCESS_DENIED',
      outcome: 'DENY',
      targetResource: ctx.docId,
      details: 'Non-admin attempted full bank account reveal on finance drawer',
    });
  } else if (shouldRevealAccount) {
    logSecurityEvent({
      actor: scope.userId,
      actorRole: scope.role,
      eventType: 'FINANCE_ACCOUNT_REVEALED',
      outcome: 'ALLOW',
      targetResource: ctx.docId,
      details: `Leadership/Admin revealed full bank account for ${normalized.uniqueId || ctx.docId}`,
    });
  }

  const bank = deriveBankSnapshotFromSubmission(normalized, stages, {
    includeFullAccount: shouldRevealAccount,
  });
  const { surveyGrantAmount, financeSummary } = resolveEffectivePlanAndSummary(
    normalized,
    ctx.rawDoc,
    sortedInstallments
  );

  return {
    ok: true,
    statusCode: 200,
    data: {
      submissionId: ctx.docId,
      uniqueId: String(normalized.uniqueId || ctx.docId),
      childName: String(normalized.childName || normalized.demographics?.childName || 'Unnamed Child'),
      state: String(normalized.state || normalized.demographics?.state || 'Unknown'),
      district: String(normalized.district || normalized.demographics?.district || 'Unknown'),
      surveyGrantAmount,
      bank,
      financeSummary,
      installments: sortedInstallments,
      permissions: {
        canWrite,
        canRevealAccount: canWrite,
        canExportCsv: canWrite,
      },
    },
  };
}

/**
 * Updates Disbursement Plan (`requiredAmount` Option A override and/or `cadence`) atomically.
 * Restricted strictly to `LEADERSHIP` / `ADMIN`.
 */
export async function updateFinancePlanForScope(
  submissionId: string,
  input: {
    requiredAmount?: number;
    cadence?: FinanceCadence;
    overrideReason?: string;
  },
  scope: UserAccessScope
): Promise<FinanceServiceResult<{ financeSummary: FinanceSummaryDoc }>> {
  if (!scope.isVerified || !isFinanceLeadershipAdmin(scope.role)) {
    return {
      ok: false,
      statusCode: 403,
      code: 'FORBIDDEN',
      message: 'Only Programme Leadership or Administration may modify disbursement plans.',
    };
  }

  if (input.cadence !== undefined && !VALID_FINANCE_CADENCES.includes(input.cadence)) {
    return {
      ok: false,
      statusCode: 400,
      code: 'VALIDATION_ERROR',
      message: 'Cadence must be either Monthly or Quarterly.',
    };
  }

  if (input.requiredAmount !== undefined) {
    if (
      typeof input.requiredAmount !== 'number' ||
      !Number.isFinite(input.requiredAmount) ||
      input.requiredAmount < 0 ||
      input.requiredAmount > MAX_FINANCE_AMOUNT_INR
    ) {
      return {
        ok: false,
        statusCode: 400,
        code: 'VALIDATION_ERROR',
        message: `Required amount must be between ₹0 and ₹${MAX_FINANCE_AMOUNT_INR.toLocaleString('en-IN')}.`,
      };
    }
  }

  const ctx = await resolveSubmissionContext(submissionId);
  if (!ctx) {
    return {
      ok: false,
      statusCode: 404,
      code: 'NOT_FOUND',
      message: `Beneficiary submission '${submissionId}' not found.`,
    };
  }

  const now = new Date().toISOString();
  const cleanOverrideReason = typeof input.overrideReason === 'string'
    ? input.overrideReason.trim().slice(0, 300)
    : undefined;

  const computeAndBuildUpdates = (docData: any, installments: FinanceInstallmentRecord[]) => {
    const normalized = mergeRawWithPayload(docData);
    const stages = deriveSubmissionStages(normalized);
    if (!isApprovedBeneficiaryForFinance(normalized, stages)) {
      return {
        error: {
          ok: false as const,
          statusCode: 409,
          code: 'BENEFICIARY_NOT_APPROVED',
          message: 'Cannot configure disbursement plan before beneficiary approval.',
        },
      };
    }
    const bank = deriveBankSnapshotFromSubmission(normalized, stages);
    const surveyGrantAmount = extractSurveyGrantAmount(normalized);
    const prevPlan = docData?.financePlan || docData?.financeSummary || {};

    const nextRequiredAmount =
      input.requiredAmount !== undefined
        ? Math.round(input.requiredAmount)
        : prevPlan.requiredAmountSource === 'ADMIN_OVERRIDE' && typeof prevPlan.requiredAmount === 'number'
        ? Math.round(prevPlan.requiredAmount)
        : surveyGrantAmount;

    const nextSource =
      input.requiredAmount !== undefined
        ? 'ADMIN_OVERRIDE'
        : prevPlan.requiredAmountSource === 'ADMIN_OVERRIDE'
        ? 'ADMIN_OVERRIDE'
        : 'SURVEY_GRANT';

    const nextCadence: FinanceCadence =
      input.cadence ?? (prevPlan.cadence === 'Monthly' ? 'Monthly' : 'Quarterly');

    const effectiveOverrideReason =
      cleanOverrideReason !== undefined ? cleanOverrideReason : prevPlan.overrideReason;

    const summary = computeFinanceRollup({
      requiredAmount: nextRequiredAmount,
      requiredAmountSource: nextSource,
      cadence: nextCadence,
      bankVerified: bank.bankVerified,
      installments,
      overrideReason: effectiveOverrideReason,
      updatedBy: scope.userId,
      updatedByName: scope.name,
      updatedAt: now,
    });

    const financePlan = {
      requiredAmount: summary.requiredAmount,
      requiredAmountSource: summary.requiredAmountSource,
      cadence: summary.cadence,
      ...(effectiveOverrideReason ? { overrideReason: effectiveOverrideReason } : {}),
      updatedBy: scope.userId,
      updatedByName: scope.name,
      updatedAt: now,
    };

    return { financePlan, summary };
  };

  let resultingSummary: FinanceSummaryDoc;

  if (ctx.db && ctx.docRef) {
    const txRes = await ctx.adapter.runSubmissionFinanceTransaction(
      ctx.docId,
      ({ parentData, existingInstallments, setParentUpdates }: any) => {
        const computed = computeAndBuildUpdates(parentData, existingInstallments);
        if ('error' in computed && computed.error) return computed;

        setParentUpdates({
          financePlan: computed.financePlan,
          financeSummary: computed.summary,
          updatedAt: now,
        });
        return { summary: computed.summary };
      }
    );

    if (!txRes.found) {
      return { ok: false, statusCode: 404, code: 'NOT_FOUND', message: 'Submission not found.' };
    }
    const txOut = txRes.outcome;
    if ('error' in txOut && txOut.error) return txOut.error;
    resultingSummary = txOut.summary;
  } else {
    const mockMap = getMockBucketForAdapter(ctx.adapter);
    const insts = mockMap.get(ctx.docId) || [];
    const computed = computeAndBuildUpdates(ctx.rawDoc, insts);
    if ('error' in computed && computed.error) return computed.error;
    ctx.rawDoc.financePlan = computed.financePlan;
    ctx.rawDoc.financeSummary = computed.summary;
    ctx.rawDoc.updatedAt = now;
    resultingSummary = computed.summary;
  }

  logSecurityEvent({
    actor: scope.userId,
    actorRole: scope.role,
    eventType: 'FINANCE_PLAN_UPDATED',
    outcome: 'ALLOW',
    targetResource: ctx.docId,
    details: `Updated finance plan: required=${resultingSummary.requiredAmount}, cadence=${resultingSummary.cadence}, source=${resultingSummary.requiredAmountSource}`,
  });

  return {
    ok: true,
    statusCode: 200,
    data: { financeSummary: resultingSummary },
  };
}

/**
 * Records a new installment + mandatory PDF/JPG/PNG proof upload inside an atomic transaction.
 * Keeps `utrReference` optional while returning non-blocking `duplicateUtrWarning` if matched.
 */
export async function createFinanceInstallmentForScope(
  submissionId: string,
  input: {
    amount: number;
    dateOfInstallment: string;
    periodLabel: string;
    paymentMode: PaymentMode;
    utrReference?: string;
    cadence?: FinanceCadence;
    idempotencyKey?: string;
    proofFileData?: string | null;
    proofBuffer?: Buffer | null;
    proofMimeType?: string | null;
    proofFileName?: string | null;
  },
  scope: UserAccessScope
): Promise<
  FinanceServiceResult<{
    installment: FinanceInstallmentRecord;
    financeSummary: FinanceSummaryDoc;
    idempotentReplay: boolean;
    duplicateUtrWarning: string | null;
  }>
> {
  if (!scope.isVerified || !isFinanceLeadershipAdmin(scope.role)) {
    return {
      ok: false,
      statusCode: 403,
      code: 'FORBIDDEN',
      message: 'Only Programme Leadership or Administration may record installment disbursements.',
    };
  }

  // 1. Validate fields
  const cleanAmount = typeof input.amount === 'number' ? Math.round(input.amount) : Number(input.amount);
  if (!Number.isFinite(cleanAmount) || cleanAmount <= 0 || cleanAmount > MAX_FINANCE_AMOUNT_INR) {
    return {
      ok: false,
      statusCode: 400,
      code: 'VALIDATION_ERROR',
      message: 'Installment amount must be a positive number.',
    };
  }

  const dateCheck = validateInstallmentDateYmd(input.dateOfInstallment);
  if (!dateCheck.valid || !dateCheck.value) {
    return {
      ok: false,
      statusCode: 400,
      code: 'VALIDATION_ERROR',
      message: dateCheck.error || 'Invalid installment date.',
    };
  }

  const cleanPeriod = String(input.periodLabel || '').trim();
  if (!cleanPeriod || cleanPeriod.length > 64) {
    return {
      ok: false,
      statusCode: 400,
      code: 'VALIDATION_ERROR',
      message: 'Period label (e.g. Q1, Month 2) is required.',
    };
  }

  if (!VALID_PAYMENT_MODES.includes(input.paymentMode)) {
    return {
      ok: false,
      statusCode: 400,
      code: 'VALIDATION_ERROR',
      message: `Invalid payment mode '${input.paymentMode}'. Allowed: ${VALID_PAYMENT_MODES.join(', ')}.`,
    };
  }

  // Optional UTR (Cheque / Voucher payments may omit UTR cleanly)
  const cleanUtr = typeof input.utrReference === 'string' ? input.utrReference.trim().slice(0, 120) : '';
  const cleanIdempotencyKey = typeof input.idempotencyKey === 'string' ? input.idempotencyKey.trim() : '';

  // 2. Mandatory proof guard BEFORE touching storage
  const proofCheck = validateFinanceProofInput({
    fileData: input.proofFileData,
    buffer: input.proofBuffer,
    mimeType: input.proofMimeType,
    fileName: input.proofFileName,
  });
  if (!proofCheck.ok) {
    return {
      ok: false,
      statusCode: proofCheck.statusCode,
      code: proofCheck.code,
      message: proofCheck.message,
    };
  }

  // 3. Verify submission existence, approval, bank readiness & idempotency
  const ctx = await resolveSubmissionContext(submissionId);
  if (!ctx) {
    return {
      ok: false,
      statusCode: 404,
      code: 'NOT_FOUND',
      message: `Beneficiary submission '${submissionId}' not found.`,
    };
  }

  const initialNormalized = mergeRawWithPayload(ctx.rawDoc);
  const initialStages = deriveSubmissionStages(initialNormalized);
  if (!isApprovedBeneficiaryForFinance(initialNormalized, initialStages)) {
    return {
      ok: false,
      statusCode: 409,
      code: 'BENEFICIARY_NOT_APPROVED',
      message: 'Cannot record installment before beneficiary approval.',
    };
  }
  const initialBank = deriveBankSnapshotFromSubmission(initialNormalized, initialStages);
  if (!initialBank.bankVerified) {
    return {
      ok: false,
      statusCode: 409,
      code: 'BANK_DETAILS_PENDING',
      message: 'Cannot record installment until verified beneficiary bank details and passbook proof are complete.',
    };
  }

  // Pre-upload idempotency check (avoids orphan GCS uploads on client double-tap / retry)
  if (cleanIdempotencyKey) {
    let existingList: FinanceInstallmentRecord[] = [];
    if (ctx.db && ctx.docRef) {
      const found = await ctx.adapter.findSubmissionFinanceInstallmentByIdempotencyKey(ctx.docId, cleanIdempotencyKey);
      existingList = found ? [found] : [];
    } else {
      const mockMap = getMockBucketForAdapter(ctx.adapter);
      existingList = (mockMap.get(ctx.docId) || []).filter((i) => i.idempotencyKey === cleanIdempotencyKey);
    }
    if (existingList.length > 0) {
      const existingInst = existingList[0];
      const detail = await getSubmissionFinanceDetailForScope(ctx.docId, scope);
      if (detail.ok) {
        const dup = findDuplicateUtrMatch(existingInst.utrReference, detail.data.installments, existingInst.id);
        return {
          ok: true,
          statusCode: 200,
          data: {
            installment: sanitizeInstallmentForClient(existingInst, ctx.docId),
            financeSummary: detail.data.financeSummary,
            idempotentReplay: true,
            duplicateUtrWarning: dup
              ? `Note: UTR "${existingInst.utrReference}" also appears on Installment ${dup.installmentNumber} (${dup.periodLabel}).`
              : null,
          },
        };
      }
    }
  }

  // 4. Upload proof bytes to private GCS (`finance/<submissionId>/<installmentId>/<ts>-<sanitizedFilename>`)
  const installmentId = crypto.randomUUID();
  const storageKey = buildFinanceProofStorageKey({
    submissionId: ctx.docId,
    installmentId,
    fileName: proofCheck.fileName,
    mimeType: proofCheck.mimeType,
  });

  const gcs = resolveFinanceGcsService(ctx.adapter);
  const uploadRes = await gcs.uploadAttachment({
    submissionId: ctx.docId,
    docType: 'financeProof',
    buffer: proofCheck.buffer,
    contentType: proofCheck.mimeType,
    expectedSha256: proofCheck.sha256,
    storageKey,
    fileName: proofCheck.fileName,
    maxBytes: MAX_FINANCE_PROOF_BYTES,
  });

  if (uploadRes.status !== 'STORED_PRIVATE') {
    return {
      ok: false,
      statusCode: 502,
      code: 'PROOF_UPLOAD_FAILED',
      message: uploadRes.error || 'Failed to upload payment proof to private storage.',
    };
  }

  const now = new Date().toISOString();

  const applyCreateInsideTx = (
    parentData: any,
    existingInsts: FinanceInstallmentRecord[]
  ):
    | { error: FinanceServiceError }
    | { replay: FinanceInstallmentRecord; summary: FinanceSummaryDoc }
    | {
        newInst: FinanceInstallmentRecord;
        summary: FinanceSummaryDoc;
        financePlan: Record<string, any>;
        duplicateUtrWarning: string | null;
      } => {
    const normalized = mergeRawWithPayload(parentData);
    const stages = deriveSubmissionStages(normalized);
    if (!isApprovedBeneficiaryForFinance(normalized, stages)) {
      return {
        error: {
          ok: false,
          statusCode: 409,
          code: 'BENEFICIARY_NOT_APPROVED',
          message: 'Beneficiary is not approved.',
        },
      };
    }
    const bank = deriveBankSnapshotFromSubmission(normalized, stages);
    if (!bank.bankVerified) {
      return {
        error: {
          ok: false,
          statusCode: 409,
          code: 'BANK_DETAILS_PENDING',
          message: 'Bank details and passbook must be verified before recording disbursements.',
        },
      };
    }

    if (cleanIdempotencyKey) {
      const dupKey = existingInsts.find((i) => i.idempotencyKey === cleanIdempotencyKey);
      if (dupKey) {
        const { financeSummary } = resolveEffectivePlanAndSummary(normalized, parentData, existingInsts);
        return { replay: dupKey, summary: financeSummary };
      }
    }

    const prevPlan = parentData?.financePlan || parentData?.financeSummary || {};
    const surveyGrantAmount = extractSurveyGrantAmount(normalized);
    const hasOverride =
      prevPlan.requiredAmountSource === 'ADMIN_OVERRIDE' && typeof prevPlan.requiredAmount === 'number';
    const requiredAmount = hasOverride ? Math.round(prevPlan.requiredAmount) : surveyGrantAmount;
    const requiredAmountSource = hasOverride ? 'ADMIN_OVERRIDE' : 'SURVEY_GRANT';
    const cadence: FinanceCadence =
      input.cadence && VALID_FINANCE_CADENCES.includes(input.cadence)
        ? input.cadence
        : prevPlan.cadence === 'Monthly'
        ? 'Monthly'
        : 'Quarterly';

    const maxNumber = existingInsts.reduce((m, i) => Math.max(m, Number(i.installmentNumber) || 0), 0);
    const dupUtr = findDuplicateUtrMatch(cleanUtr, existingInsts);
    const duplicateUtrWarning = dupUtr
      ? `Note: UTR "${cleanUtr}" already exists on active Installment ${dupUtr.installmentNumber} (${dupUtr.periodLabel}).`
      : null;

    const newInst: FinanceInstallmentRecord = {
      id: installmentId,
      submissionId: ctx.docId,
      installmentNumber: maxNumber + 1,
      amount: cleanAmount,
      dateOfInstallment: dateCheck.value!,
      cadence,
      periodLabel: cleanPeriod,
      paymentMode: input.paymentMode,
      utrReference: cleanUtr,
      proofGcsUri: uploadRes.privateUri,
      proofStorageKey: uploadRes.storageKey,
      proofMimeType: proofCheck.mimeType,
      proofFileName: proofCheck.fileName,
      proofSizeBytes: proofCheck.sizeBytes,
      proofSha256: proofCheck.sha256,
      status: 'ACTIVE',
      version: 1,
      editHistory: [],
      ...(cleanIdempotencyKey ? { idempotencyKey: cleanIdempotencyKey } : {}),
      recordedBy: scope.userId,
      recordedByName: scope.name,
      recordedAt: now,
      updatedBy: scope.userId,
      updatedByName: scope.name,
      updatedAt: now,
    };

    const allInsts = [...existingInsts, newInst];
    const summary = computeFinanceRollup({
      requiredAmount,
      requiredAmountSource,
      cadence,
      bankVerified: true,
      installments: allInsts,
      overrideReason: prevPlan.overrideReason,
      updatedBy: scope.userId,
      updatedByName: scope.name,
      updatedAt: now,
    });

    const financePlan = {
      requiredAmount: summary.requiredAmount,
      requiredAmountSource: summary.requiredAmountSource,
      cadence: summary.cadence,
      ...(prevPlan.overrideReason ? { overrideReason: prevPlan.overrideReason } : {}),
      updatedBy: prevPlan.updatedBy || scope.userId,
      updatedByName: prevPlan.updatedByName || scope.name,
      updatedAt: prevPlan.updatedAt || now,
    };

    return { newInst, summary, financePlan, duplicateUtrWarning };
  };

  let createdInst: FinanceInstallmentRecord;
  let updatedSummary: FinanceSummaryDoc;
  let duplicateUtrWarning: string | null = null;
  let idempotentReplay = false;

  if (ctx.db && ctx.docRef) {
    try {
      const txRes = await ctx.adapter.runSubmissionFinanceTransaction(
        ctx.docId,
        ({ parentData, existingInstallments, setParentUpdates, upsertInstallment }: any) => {
          const out = applyCreateInsideTx(parentData, existingInstallments);
          if ('error' in out || 'replay' in out) return out;

          upsertInstallment(installmentId, out.newInst);
          setParentUpdates({
            financePlan: out.financePlan,
            financeSummary: out.summary,
            updatedAt: now,
          });
          return out;
        }
      );

      if (!txRes.found) {
        await gcs.deleteAttachment(uploadRes.privateUri).catch(() => {});
        return { ok: false, statusCode: 404, code: 'NOT_FOUND', message: 'Submission not found.' };
      }
      const txOut = txRes.outcome;
      if ('error' in txOut) {
        await gcs.deleteAttachment(uploadRes.privateUri).catch(() => {});
        return txOut.error;
      }
      if ('replay' in txOut) {
        await gcs.deleteAttachment(uploadRes.privateUri).catch(() => {});
        createdInst = txOut.replay;
        updatedSummary = txOut.summary;
        idempotentReplay = true;
      } else {
        createdInst = txOut.newInst;
        updatedSummary = txOut.summary;
        duplicateUtrWarning = txOut.duplicateUtrWarning;
      }
    } catch (txErr: any) {
      await gcs.deleteAttachment(uploadRes.privateUri).catch(() => {});
      throw txErr;
    }
  } else {
    const mockMap = getMockBucketForAdapter(ctx.adapter);
    const existingInsts = [...(mockMap.get(ctx.docId) || [])];
    const out = applyCreateInsideTx(ctx.rawDoc, existingInsts);
    if ('error' in out) {
      await gcs.deleteAttachment(uploadRes.privateUri).catch(() => {});
      return out.error;
    }
    if ('replay' in out) {
      await gcs.deleteAttachment(uploadRes.privateUri).catch(() => {});
      createdInst = out.replay;
      updatedSummary = out.summary;
      idempotentReplay = true;
    } else {
      mockMap.set(ctx.docId, [...existingInsts, out.newInst]);
      ctx.rawDoc.financePlan = out.financePlan;
      ctx.rawDoc.financeSummary = out.summary;
      ctx.rawDoc.updatedAt = now;
      createdInst = out.newInst;
      updatedSummary = out.summary;
      duplicateUtrWarning = out.duplicateUtrWarning;
    }
  }

  logSecurityEvent({
    actor: scope.userId,
    actorRole: scope.role,
    eventType: 'FINANCE_INSTALLMENT_RECORDED',
    outcome: 'ALLOW',
    targetResource: `${ctx.docId}:${createdInst.id}`,
    details: `${idempotentReplay ? 'Idempotent replay' : 'Recorded'} installment #${createdInst.installmentNumber} amount=${createdInst.amount} totalPaid=${updatedSummary.totalPaid}`,
  });

  return {
    ok: true,
    statusCode: idempotentReplay ? 200 : 201,
    data: {
      installment: sanitizeInstallmentForClient(createdInst, ctx.docId),
      financeSummary: updatedSummary,
      idempotentReplay,
      duplicateUtrWarning,
    },
  };
}

/**
 * Edits an existing active installment (with optional proof replacement + audit trail) OR voids it
 * with a mandatory reason. Enforces `expectedVersion` optimistic concurrency (`409 VERSION_CONFLICT`).
 */
export async function updateFinanceInstallmentForScope(
  submissionId: string,
  installmentId: string,
  input: {
    action?: 'edit' | 'void';
    expectedVersion: number;
    amount?: number;
    dateOfInstallment?: string;
    periodLabel?: string;
    paymentMode?: PaymentMode;
    utrReference?: string;
    editReason?: string;
    voidReason?: string;
    proofFileData?: string | null;
    proofBuffer?: Buffer | null;
    proofMimeType?: string | null;
    proofFileName?: string | null;
  },
  scope: UserAccessScope
): Promise<
  FinanceServiceResult<{
    installment: FinanceInstallmentRecord;
    financeSummary: FinanceSummaryDoc;
    duplicateUtrWarning: string | null;
  }>
> {
  if (!scope.isVerified || !isFinanceLeadershipAdmin(scope.role)) {
    return {
      ok: false,
      statusCode: 403,
      code: 'FORBIDDEN',
      message: 'Only Programme Leadership or Administration may edit or void installment entries.',
    };
  }

  if (
    typeof input.expectedVersion !== 'number' ||
    !Number.isInteger(input.expectedVersion) ||
    input.expectedVersion < 1
  ) {
    return {
      ok: false,
      statusCode: 400,
      code: 'VALIDATION_ERROR',
      message: 'expectedVersion (positive integer) is required for optimistic concurrency control.',
    };
  }

  const action = input.action === 'void' ? 'void' : 'edit';

  if (action === 'void') {
    const cleanVoidReason = String(input.voidReason || '').trim();
    if (!cleanVoidReason || cleanVoidReason.length < 3) {
      return {
        ok: false,
        statusCode: 400,
        code: 'VOID_REASON_REQUIRED',
        message: 'A voidReason is required when voiding an installment entry.',
      };
    }
  } else {
    if (input.amount !== undefined) {
      const a = Number(input.amount);
      if (!Number.isFinite(a) || a <= 0 || a > MAX_FINANCE_AMOUNT_INR) {
        return {
          ok: false,
          statusCode: 400,
          code: 'VALIDATION_ERROR',
          message: 'Installment amount must be a positive number.',
        };
      }
    }
    if (input.dateOfInstallment !== undefined) {
      const dc = validateInstallmentDateYmd(input.dateOfInstallment);
      if (!dc.valid) {
        return { ok: false, statusCode: 400, code: 'VALIDATION_ERROR', message: dc.error || 'Invalid date.' };
      }
    }
    if (input.periodLabel !== undefined && !String(input.periodLabel).trim()) {
      return {
        ok: false,
        statusCode: 400,
        code: 'VALIDATION_ERROR',
        message: 'Period label cannot be empty.',
      };
    }
    if (input.paymentMode !== undefined && !VALID_PAYMENT_MODES.includes(input.paymentMode)) {
      return {
        ok: false,
        statusCode: 400,
        code: 'VALIDATION_ERROR',
        message: `Invalid payment mode '${input.paymentMode}'.`,
      };
    }
  }

  const ctx = await resolveSubmissionContext(submissionId);
  if (!ctx) {
    return {
      ok: false,
      statusCode: 404,
      code: 'NOT_FOUND',
      message: `Beneficiary submission '${submissionId}' not found.`,
    };
  }

  // Optional replacement proof upload for edit mode
  let replacementUpload: {
    privateUri: string;
    storageKey: string;
    mimeType: 'application/pdf' | 'image/jpeg' | 'image/png';
    fileName: string;
    sizeBytes: number;
    sha256: string;
  } | null = null;

  const hasNewProof = Boolean(input.proofFileData || input.proofBuffer);
  const gcs = resolveFinanceGcsService(ctx.adapter);

  if (action === 'edit' && hasNewProof) {
    const proofCheck = validateFinanceProofInput({
      fileData: input.proofFileData,
      buffer: input.proofBuffer,
      mimeType: input.proofMimeType,
      fileName: input.proofFileName,
    });
    if (!proofCheck.ok) {
      return {
        ok: false,
        statusCode: proofCheck.statusCode,
        code: proofCheck.code,
        message: proofCheck.message,
      };
    }

    const storageKey = buildFinanceProofStorageKey({
      submissionId: ctx.docId,
      installmentId,
      fileName: proofCheck.fileName,
      mimeType: proofCheck.mimeType,
    });
    const uploadRes = await gcs.uploadAttachment({
      submissionId: ctx.docId,
      docType: 'financeProof',
      buffer: proofCheck.buffer,
      contentType: proofCheck.mimeType,
      expectedSha256: proofCheck.sha256,
      storageKey,
      fileName: proofCheck.fileName,
      maxBytes: MAX_FINANCE_PROOF_BYTES,
    });
    if (uploadRes.status !== 'STORED_PRIVATE') {
      return {
        ok: false,
        statusCode: 502,
        code: 'PROOF_UPLOAD_FAILED',
        message: uploadRes.error || 'Failed to upload replacement proof.',
      };
    }
    replacementUpload = {
      privateUri: uploadRes.privateUri,
      storageKey: uploadRes.storageKey,
      mimeType: proofCheck.mimeType,
      fileName: proofCheck.fileName,
      sizeBytes: proofCheck.sizeBytes,
      sha256: proofCheck.sha256,
    };
  }

  const now = new Date().toISOString();

  const applyMutationInsideTx = (
    parentData: any,
    existingInsts: FinanceInstallmentRecord[]
  ):
    | { error: FinanceServiceError }
    | {
        updatedInst: FinanceInstallmentRecord;
        summary: FinanceSummaryDoc;
        duplicateUtrWarning: string | null;
      } => {
    const target = existingInsts.find((i) => i.id === installmentId);
    if (!target) {
      return {
        error: {
          ok: false,
          statusCode: 404,
          code: 'NOT_FOUND',
          message: `Installment '${installmentId}' not found.`,
        },
      };
    }

    if (target.version !== input.expectedVersion) {
      return {
        error: {
          ok: false,
          statusCode: 409,
          code: 'VERSION_CONFLICT',
          message: `Installment was modified concurrently (expected v${input.expectedVersion}, actual v${target.version}). Reload to review latest values.`,
          extra: { currentVersion: target.version },
        },
      };
    }

    if (target.status === 'VOIDED') {
      return {
        error: {
          ok: false,
          statusCode: 409,
          code: 'ALREADY_VOIDED',
          message: 'Voided installment entries are locked and cannot be edited or re-voided.',
        },
      };
    }

    let updatedInst: FinanceInstallmentRecord;
    let duplicateUtrWarning: string | null = null;

    if (action === 'void') {
      updatedInst = {
        ...target,
        status: 'VOIDED',
        voidReason: String(input.voidReason || '').trim().slice(0, 500),
        voidedBy: scope.userId,
        voidedByName: scope.name,
        voidedAt: now,
        version: target.version + 1,
        updatedBy: scope.userId,
        updatedByName: scope.name,
        updatedAt: now,
      };
    } else {
      const nextAmount = input.amount !== undefined ? Math.round(Number(input.amount)) : target.amount;
      const nextDate = input.dateOfInstallment !== undefined ? input.dateOfInstallment.trim() : target.dateOfInstallment;
      const nextPeriod = input.periodLabel !== undefined ? input.periodLabel.trim() : target.periodLabel;
      const nextMode = input.paymentMode !== undefined ? input.paymentMode : target.paymentMode;
      const nextUtr =
        input.utrReference !== undefined ? String(input.utrReference).trim().slice(0, 120) : (target.utrReference || '');

      const historyEntry: InstallmentEditHistoryEntry = {
        version: target.version,
        editedAt: now,
        editedBy: scope.userId,
        editedByName: scope.name,
        ...(input.editReason?.trim() ? { reason: input.editReason.trim().slice(0, 300) } : {}),
        previousValues: {
          amount: target.amount,
          dateOfInstallment: target.dateOfInstallment,
          periodLabel: target.periodLabel,
          paymentMode: target.paymentMode,
          utrReference: target.utrReference || '',
          proofFileName: target.proofFileName,
        },
        ...(replacementUpload
          ? {
              previousProofGcsUri: target.proofGcsUri,
              previousProofStorageKey: target.proofStorageKey,
              previousProofMimeType: target.proofMimeType,
              previousProofFileName: target.proofFileName,
              previousProofSizeBytes: target.proofSizeBytes,
              previousProofSha256: target.proofSha256,
            }
          : {}),
      };

      const dup = findDuplicateUtrMatch(nextUtr, existingInsts, target.id);
      if (dup) {
        duplicateUtrWarning = `Note: UTR "${nextUtr}" already exists on active Installment ${dup.installmentNumber} (${dup.periodLabel}).`;
      }

      updatedInst = {
        ...target,
        amount: nextAmount,
        dateOfInstallment: nextDate,
        periodLabel: nextPeriod,
        paymentMode: nextMode,
        utrReference: nextUtr,
        ...(replacementUpload
          ? {
              proofGcsUri: replacementUpload.privateUri,
              proofStorageKey: replacementUpload.storageKey,
              proofMimeType: replacementUpload.mimeType,
              proofFileName: replacementUpload.fileName,
              proofSizeBytes: replacementUpload.sizeBytes,
              proofSha256: replacementUpload.sha256,
            }
          : {}),
        version: target.version + 1,
        editHistory: [...(Array.isArray(target.editHistory) ? target.editHistory : []), historyEntry],
        updatedBy: scope.userId,
        updatedByName: scope.name,
        updatedAt: now,
      };
    }

    const nextAllInsts = existingInsts.map((i) => (i.id === installmentId ? updatedInst : i));
    const normalized = mergeRawWithPayload(parentData);
    const { financeSummary } = resolveEffectivePlanAndSummary(normalized, parentData, nextAllInsts);

    return { updatedInst, summary: financeSummary, duplicateUtrWarning };
  };

  let finalInst: FinanceInstallmentRecord;
  let finalSummary: FinanceSummaryDoc;
  let duplicateUtrWarning: string | null = null;

  if (ctx.db && ctx.docRef) {
    try {
      const txRes = await ctx.adapter.runSubmissionFinanceTransaction(
        ctx.docId,
        ({ parentData, existingInstallments, setParentUpdates, upsertInstallment }: any) => {
          const out = applyMutationInsideTx(parentData, existingInstallments);
          if ('error' in out) return out;

          upsertInstallment(installmentId, out.updatedInst);
          setParentUpdates({
            financeSummary: out.summary,
            updatedAt: now,
          });
          return out;
        }
      );

      if (!txRes.found) {
        if (replacementUpload) {
          await gcs.deleteAttachment(replacementUpload.privateUri).catch(() => {});
        }
        return { ok: false, statusCode: 404, code: 'NOT_FOUND', message: 'Submission not found.' };
      }
      const txOut = txRes.outcome;
      if ('error' in txOut) {
        if (replacementUpload) {
          await gcs.deleteAttachment(replacementUpload.privateUri).catch(() => {});
        }
        return txOut.error;
      }
      finalInst = txOut.updatedInst;
      finalSummary = txOut.summary;
      duplicateUtrWarning = txOut.duplicateUtrWarning;
    } catch (txErr) {
      if (replacementUpload) {
        await gcs.deleteAttachment(replacementUpload.privateUri).catch(() => {});
      }
      throw txErr;
    }
  } else {
    const mockMap = getMockBucketForAdapter(ctx.adapter);
    const existingInsts = [...(mockMap.get(ctx.docId) || [])];
    const out = applyMutationInsideTx(ctx.rawDoc, existingInsts);
    if ('error' in out) {
      if (replacementUpload) {
        await gcs.deleteAttachment(replacementUpload.privateUri).catch(() => {});
      }
      return out.error;
    }
    mockMap.set(
      ctx.docId,
      existingInsts.map((i) => (i.id === installmentId ? out.updatedInst : i))
    );
    ctx.rawDoc.financeSummary = out.summary;
    ctx.rawDoc.updatedAt = now;
    finalInst = out.updatedInst;
    finalSummary = out.summary;
    duplicateUtrWarning = out.duplicateUtrWarning;
  }

  logSecurityEvent({
    actor: scope.userId,
    actorRole: scope.role,
    eventType: action === 'void' ? 'FINANCE_INSTALLMENT_VOIDED' : 'FINANCE_INSTALLMENT_EDITED',
    outcome: 'ALLOW',
    targetResource: `${ctx.docId}:${installmentId}`,
    details: `${action === 'void' ? 'Voided' : 'Edited'} installment #${finalInst.installmentNumber} -> v${finalInst.version}, totalPaid=${finalSummary.totalPaid}`,
  });

  return {
    ok: true,
    statusCode: 200,
    data: {
      installment: sanitizeInstallmentForClient(finalInst, ctx.docId),
      financeSummary: finalSummary,
      duplicateUtrWarning,
    },
  };
}

/**
 * Streams active (or historical `?version=`) proof bytes from private GCS after RBAC + scope check.
 */
export async function streamInstallmentProofForScope(
  submissionId: string,
  installmentId: string,
  scope: UserAccessScope,
  requestedVersion?: number | null
): Promise<
  FinanceServiceResult<{
    buffer: Buffer;
    mimeType: string;
    fileName: string;
    sha256: string;
  }>
> {
  if (!scope.isVerified || !canReadFinanceLedger(scope.role)) {
    return {
      ok: false,
      statusCode: 403,
      code: 'FORBIDDEN',
      message: 'Installment payment proofs are restricted to Leadership, Administration, and State Team reviewers.',
    };
  }

  const ctx = await resolveSubmissionContext(submissionId);
  if (!ctx) {
    return {
      ok: false,
      statusCode: 404,
      code: 'NOT_FOUND',
      message: 'Beneficiary submission not found.',
    };
  }

  const normalized = mergeRawWithPayload(ctx.rawDoc);
  const scopeError = checkRecordScope(scope, normalized, ctx.docId);
  if (scopeError) return scopeError;

  let targetInst: FinanceInstallmentRecord | null = null;
  if (ctx.db && ctx.docRef) {
    targetInst = await ctx.adapter.getSubmissionFinanceInstallmentById(ctx.docId, installmentId);
  } else {
    const mockMap = getMockBucketForAdapter(ctx.adapter);
    targetInst = (mockMap.get(ctx.docId) || []).find((i) => i.id === installmentId) || null;
  }

  if (!targetInst) {
    return {
      ok: false,
      statusCode: 404,
      code: 'NOT_FOUND',
      message: 'Installment proof record not found.',
    };
  }

  let targetGcsUri = targetInst.proofGcsUri;
  let targetMime = targetInst.proofMimeType;
  let targetFileName = targetInst.proofFileName;

  if (typeof requestedVersion === 'number' && Number.isInteger(requestedVersion) && requestedVersion !== targetInst.version) {
    const historyEntry = (targetInst.editHistory || []).find((h) => h.version === requestedVersion);
    if (!historyEntry) {
      return {
        ok: false,
        statusCode: 404,
        code: 'VERSION_NOT_FOUND',
        message: `Installment version v${requestedVersion} was not found.`,
      };
    }
    if (historyEntry.previousProofGcsUri) {
      targetGcsUri = historyEntry.previousProofGcsUri;
      targetMime = historyEntry.previousProofMimeType || targetMime;
      targetFileName = historyEntry.previousProofFileName || targetFileName;
    } else {
      // Earlier versions before a later proof replacement kept the closest newer proof or current proof
      const laterWithProof = (targetInst.editHistory || []).find(
        (h) => h.version > requestedVersion && h.previousProofGcsUri
      );
      if (laterWithProof?.previousProofGcsUri) {
        targetGcsUri = laterWithProof.previousProofGcsUri;
        targetMime = laterWithProof.previousProofMimeType || targetMime;
        targetFileName = laterWithProof.previousProofFileName || targetFileName;
      }
    }
  }

  if (!targetGcsUri) {
    return {
      ok: false,
      statusCode: 404,
      code: 'PROOF_NOT_FOUND',
      message: 'No storage proof reference stored for this installment.',
    };
  }

  const gcs = resolveFinanceGcsService(ctx.adapter);
  const fetched = await gcs.fetchAttachment(targetGcsUri);
  if (fetched.status !== 'SUCCESS' || !fetched.buffer) {
    return {
      ok: false,
      statusCode: fetched.status === 'NOT_FOUND' ? 404 : 502,
      code: fetched.status === 'NOT_FOUND' ? 'PROOF_NOT_FOUND' : 'STORAGE_UNAVAILABLE',
      message: fetched.error || 'Unable to load payment proof from private storage.',
    };
  }

  return {
    ok: true,
    statusCode: 200,
    data: {
      buffer: fetched.buffer,
      mimeType: targetMime || fetched.contentType || 'application/octet-stream',
      fileName: targetFileName || 'installment_proof.pdf',
      sha256: fetched.sha256 || '',
    },
  };
}
