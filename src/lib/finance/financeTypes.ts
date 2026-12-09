/**
 * Shared Domain Contracts & Pure Rollup Logic for Program Finance & Disbursements Ledger.
 *
 * Reused identically by server APIs and client UI to prevent calculation drift.
 */

import { deriveBeneficiaryReadiness } from '@/lib/read-model/beneficiaryReadiness';
import {
  deriveSubmissionStages,
  extractBankFields,
  type SubmissionStages,
} from '@/lib/shared/submissionStages';

export type FinanceCadence = 'Monthly' | 'Quarterly';
export type PaymentMode = 'NEFT' | 'IMPS' | 'RTGS' | 'Cheque';
export type FinanceStatus = 'BANK_PENDING' | 'READY_TO_PAY' | 'IN_PROGRESS' | 'FULLY_PAID';
export type FieldDisbursementStatus = 'DISBURSEMENT_PENDING' | 'IN_PROGRESS' | 'FULLY_DISBURSED';
export type RequiredAmountSource = 'SURVEY_GRANT' | 'ADMIN_OVERRIDE';
export type InstallmentStatus = 'ACTIVE' | 'VOIDED';

export const VALID_FINANCE_CADENCES: readonly FinanceCadence[] = ['Monthly', 'Quarterly'];
export const VALID_PAYMENT_MODES: readonly PaymentMode[] = ['NEFT', 'IMPS', 'RTGS', 'Cheque'];
export const MAX_FINANCE_AMOUNT_INR = 10_000_000;

export interface InstallmentPreviousValues {
  amount: number;
  dateOfInstallment: string;
  periodLabel: string;
  paymentMode: PaymentMode;
  utrReference: string;
  proofFileName?: string;
}

export interface InstallmentEditHistoryEntry {
  version: number;
  editedAt: string;
  editedBy: string;
  editedByName?: string;
  reason?: string;
  previousValues: InstallmentPreviousValues;
  previousProofGcsUri?: string;
  previousProofStorageKey?: string;
  previousProofMimeType?: string;
  previousProofFileName?: string;
  previousProofSizeBytes?: number;
  previousProofSha256?: string;
}

export interface FinanceInstallmentRecord {
  id: string;
  submissionId: string;
  installmentNumber: number;
  amount: number;
  dateOfInstallment: string; // YYYY-MM-DD
  cadence: FinanceCadence;
  periodLabel: string;
  paymentMode: PaymentMode;
  utrReference: string; // Optional string; '' when omitted
  proofGcsUri: string;
  proofStorageKey: string;
  proofMimeType: string;
  proofFileName: string;
  proofSizeBytes: number;
  proofSha256: string;
  proofUrl?: string;
  status: InstallmentStatus;
  version: number;
  editHistory: InstallmentEditHistoryEntry[];
  voidReason?: string;
  voidedBy?: string;
  voidedByName?: string;
  voidedAt?: string;
  idempotencyKey?: string;
  recordedBy: string;
  recordedByName?: string;
  recordedAt: string;
  updatedBy?: string;
  updatedByName?: string;
  updatedAt?: string;
}

export interface FinanceSummaryDoc {
  requiredAmount: number;
  requiredAmountSource: RequiredAmountSource;
  cadence: FinanceCadence;
  totalPaid: number;
  remainingAmount: number;
  installmentCount: number;
  financeStatus: FinanceStatus;
  lastInstallmentDate: string | null;
  bankVerified: boolean;
  overrideReason?: string;
  updatedBy?: string;
  updatedByName?: string;
  updatedAt?: string;
}

export interface FinanceBankSnapshot {
  bankVerified: boolean;
  accountHolderName: string;
  maskedAccountNumber: string;
  fullAccountNumber?: string;
  ifscCode: string;
  bankName: string;
  branchName: string;
  passbookPresent: boolean;
}

export interface FinanceLedgerRow {
  submissionId: string;
  uniqueId: string;
  childName: string;
  state: string;
  district: string;
  surveyGrantAmount: number;
  requiredAmount: number;
  requiredAmountSource: RequiredAmountSource;
  cadence: FinanceCadence;
  totalPaid: number;
  remainingAmount: number;
  progressPercent: number;
  installmentCount: number;
  financeStatus: FinanceStatus;
  lastInstallmentDate: string | null;
  bankVerified: boolean;
  bankName: string;
  maskedAccountNumber: string;
}

export interface FinanceLedgerKpis {
  totalSanctioned: number;
  totalDisbursed: number;
  disbursedPercent: number;
  remainingBalance: number;
  readyToPayCount: number;
  totalApprovedCount: number;
  bankPendingCount: number;
  inProgressCount: number;
  fullyPaidCount: number;
  bankVerifiedWithBalanceCount: number;
}

export interface FinanceSubmissionDetailDTO {
  submissionId: string;
  uniqueId: string;
  childName: string;
  state: string;
  district: string;
  surveyGrantAmount: number;
  bank: FinanceBankSnapshot;
  financeSummary: FinanceSummaryDoc;
  installments: FinanceInstallmentRecord[];
  permissions: {
    canWrite: boolean;
    canRevealAccount: boolean;
    canExportCsv: boolean;
  };
}

export function isFinanceLeadershipAdmin(role?: string | null): boolean {
  return role === 'LEADERSHIP' || role === 'ADMIN';
}

export function canReadFinanceLedger(role?: string | null): boolean {
  return role === 'LEADERSHIP' || role === 'ADMIN' || role === 'STATE_REVIEWER';
}

export function isApprovedBeneficiaryForFinance(
  record: Record<string, any> | null | undefined,
  stages?: SubmissionStages
): boolean {
  if (!record || typeof record !== 'object') return false;
  if (record.deletedAt || record.isDeleted === true || String(record.status || '').toUpperCase() === 'DELETED') {
    return false;
  }
  const effectiveStages = stages || deriveSubmissionStages(record);
  if (effectiveStages.lifecycle === 'draft') {
    return false;
  }
  if (effectiveStages.approvalState === 'approved') {
    return true;
  }
  const approvalStatusUpper = String(record.approvalStatus || '').trim().toUpperCase();
  if (
    approvalStatusUpper === 'APPROVED' ||
    approvalStatusUpper === 'APPROVED_BANK_PENDING' ||
    approvalStatusUpper === 'INTAKE_COMPLETE'
  ) {
    return true;
  }
  return false;
}

export function maskBankDigits(raw?: string | null): string {
  const clean = String(raw || '').trim();
  if (!clean) return '—';
  if (clean.length <= 4) return clean;
  if (/^([•*X]+-?\s*)+/.test(clean) && clean.length >= 4) {
    return `•••• ${clean.slice(-4)}`;
  }
  return `•••• ${clean.slice(-4)}`;
}

export function deriveBankSnapshotFromSubmission(
  record: Record<string, any>,
  stages?: SubmissionStages,
  options?: { includeFullAccount?: boolean }
): FinanceBankSnapshot {
  const resolvedStages = stages || deriveSubmissionStages(record);
  const bankFields = extractBankFields(record);
  const rawAcc = String(bankFields.accountNumber || '').trim();
  const masked = maskBankDigits(rawAcc);
  const bankVerified = resolvedStages.bankWorkflow === 'complete';
  const passbookPresent = !resolvedStages.missingBankFields.includes('passbookProof');

  return {
    bankVerified,
    accountHolderName: String(bankFields.accountHolderName || '').trim(),
    maskedAccountNumber: masked,
    ...(options?.includeFullAccount && rawAcc ? { fullAccountNumber: rawAcc } : {}),
    ifscCode: String(bankFields.ifscCode || '').trim().toUpperCase(),
    bankName: String(bankFields.bankName || '').trim(),
    branchName: String(bankFields.branchName || '').trim(),
    passbookPresent,
  };
}

export function extractSurveyGrantAmount(record: Record<string, any>): number {
  const readiness = deriveBeneficiaryReadiness(record);
  const val = Number(readiness.grantAmount || record?.totalRequiredSupport || 0);
  if (!Number.isFinite(val) || val < 0) return 0;
  return Math.round(val);
}

export function computeFinanceStatus(args: {
  bankVerified: boolean;
  requiredAmount: number;
  totalPaid: number;
  activeInstallmentCount: number;
}): FinanceStatus {
  if (!args.bankVerified) {
    return 'BANK_PENDING';
  }
  if (args.activeInstallmentCount <= 0 || args.totalPaid <= 0) {
    return 'READY_TO_PAY';
  }
  if (args.requiredAmount > 0 && args.totalPaid >= args.requiredAmount) {
    return 'FULLY_PAID';
  }
  return 'IN_PROGRESS';
}

export function computeFinanceRollup(args: {
  requiredAmount: number;
  requiredAmountSource: RequiredAmountSource;
  cadence: FinanceCadence;
  bankVerified: boolean;
  installments: FinanceInstallmentRecord[];
  overrideReason?: string;
  updatedBy?: string;
  updatedByName?: string;
  updatedAt?: string;
}): FinanceSummaryDoc {
  const cleanRequired = Number.isFinite(args.requiredAmount) && args.requiredAmount >= 0
    ? Math.round(args.requiredAmount)
    : 0;
  const active = (args.installments || []).filter((inst) => inst.status !== 'VOIDED');
  const totalPaid = active.reduce((sum, inst) => sum + (Number(inst.amount) || 0), 0);
  const remainingAmount = Math.max(0, cleanRequired - totalPaid);

  let lastInstallmentDate: string | null = null;
  for (const inst of active) {
    if (inst.dateOfInstallment && (!lastInstallmentDate || inst.dateOfInstallment > lastInstallmentDate)) {
      lastInstallmentDate = inst.dateOfInstallment;
    }
  }

  const financeStatus = computeFinanceStatus({
    bankVerified: args.bankVerified,
    requiredAmount: cleanRequired,
    totalPaid,
    activeInstallmentCount: active.length,
  });

  return {
    requiredAmount: cleanRequired,
    requiredAmountSource: args.requiredAmountSource,
    cadence: args.cadence,
    totalPaid,
    remainingAmount,
    installmentCount: active.length,
    financeStatus,
    lastInstallmentDate,
    bankVerified: args.bankVerified,
    ...(args.overrideReason ? { overrideReason: args.overrideReason } : {}),
    ...(args.updatedBy ? { updatedBy: args.updatedBy } : {}),
    ...(args.updatedByName ? { updatedByName: args.updatedByName } : {}),
    ...(args.updatedAt ? { updatedAt: args.updatedAt } : {}),
  };
}

export function deriveFieldDisbursementStatus(
  record: Record<string, any> | null | undefined
): FieldDisbursementStatus | null {
  if (!record || typeof record !== 'object') return null;
  const stages = deriveSubmissionStages(record);
  if (!isApprovedBeneficiaryForFinance(record, stages)) {
    return null;
  }

  const rawExisting = String(record.disbursementStatus || '').trim().toUpperCase();
  if (
    rawExisting === 'FULLY_DISBURSED' ||
    rawExisting === 'IN_PROGRESS' ||
    rawExisting === 'DISBURSEMENT_PENDING'
  ) {
    return rawExisting as FieldDisbursementStatus;
  }

  const financeStatus = String(record.financeSummary?.financeStatus || '').trim().toUpperCase();
  if (financeStatus === 'FULLY_PAID') return 'FULLY_DISBURSED';
  if (financeStatus === 'IN_PROGRESS') return 'IN_PROGRESS';
  return 'DISBURSEMENT_PENDING';
}

export function suggestNextPeriodLabel(
  cadence: FinanceCadence,
  installments: FinanceInstallmentRecord[]
): string {
  const activeCount = (installments || []).filter((i) => i.status !== 'VOIDED').length;
  const nextIndex = activeCount + 1;
  return cadence === 'Monthly' ? `Month ${nextIndex}` : `Q${nextIndex}`;
}

export function getTodayIstYmd(referenceNow: Date = new Date()): string {
  // Format reliably as YYYY-MM-DD in Asia/Kolkata timezone
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Kolkata',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(referenceNow);
    const y = parts.find((p) => p.type === 'year')?.value;
    const m = parts.find((p) => p.type === 'month')?.value;
    const d = parts.find((p) => p.type === 'day')?.value;
    if (y && m && d) return `${y}-${m}-${d}`;
  } catch {
    // Fallback to UTC+05:30 offset calculation
  }
  const istMs = referenceNow.getTime() + 330 * 60 * 1000;
  return new Date(istMs).toISOString().slice(0, 10);
}

export function validateInstallmentDateYmd(
  rawDate: unknown,
  referenceNow: Date = new Date()
): { valid: boolean; value?: string; error?: string } {
  if (typeof rawDate !== 'string') {
    return { valid: false, error: 'Date of installment is required (YYYY-MM-DD).' };
  }
  const trimmed = rawDate.trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (!m) {
    return { valid: false, error: 'Date of installment must be in YYYY-MM-DD format.' };
  }
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  if (
    parsed.getUTCFullYear() !== year ||
    parsed.getUTCMonth() !== month - 1 ||
    parsed.getUTCDate() !== day ||
    year < 2000
  ) {
    return { valid: false, error: 'Invalid calendar date for installment.' };
  }
  const todayIst = getTodayIstYmd(referenceNow);
  if (trimmed > todayIst) {
    return { valid: false, error: `Installment date cannot be in the future (after ${todayIst}).` };
  }
  return { valid: true, value: trimmed };
}

export function findDuplicateUtrMatch(
  utrReference: string,
  installments: FinanceInstallmentRecord[],
  excludeInstallmentId?: string
): FinanceInstallmentRecord | null {
  const normalized = (utrReference || '').trim().toLowerCase();
  if (!normalized) return null;
  for (const inst of installments || []) {
    if (inst.status === 'VOIDED') continue;
    if (excludeInstallmentId && inst.id === excludeInstallmentId) continue;
    const existingUtr = (inst.utrReference || '').trim().toLowerCase();
    if (existingUtr && existingUtr === normalized) {
      return inst;
    }
  }
  return null;
}

export function computeFinanceLedgerKpis(rows: FinanceLedgerRow[]): FinanceLedgerKpis {
  let totalSanctioned = 0;
  let totalDisbursed = 0;
  let remainingBalance = 0;
  let readyToPayCount = 0;
  let bankPendingCount = 0;
  let inProgressCount = 0;
  let fullyPaidCount = 0;
  let bankVerifiedWithBalanceCount = 0;

  for (const r of rows) {
    totalSanctioned += r.requiredAmount;
    totalDisbursed += r.totalPaid;
    remainingBalance += r.remainingAmount;
    if (r.financeStatus === 'READY_TO_PAY') readyToPayCount++;
    else if (r.financeStatus === 'BANK_PENDING') bankPendingCount++;
    else if (r.financeStatus === 'IN_PROGRESS') inProgressCount++;
    else if (r.financeStatus === 'FULLY_PAID') fullyPaidCount++;

    if (r.bankVerified && r.remainingAmount > 0) {
      bankVerifiedWithBalanceCount++;
    }
  }

  const disbursedPercent = totalSanctioned > 0
    ? Math.min(100, Math.round((totalDisbursed / totalSanctioned) * 100))
    : 0;

  return {
    totalSanctioned,
    totalDisbursed,
    disbursedPercent,
    remainingBalance,
    readyToPayCount,
    totalApprovedCount: rows.length,
    bankPendingCount,
    inProgressCount,
    fullyPaidCount,
    bankVerifiedWithBalanceCount,
  };
}

export function formatInr(amount: number): string {
  const n = Number.isFinite(amount) ? Math.round(amount) : 0;
  return `₹${n.toLocaleString('en-IN')}`;
}

export function formatIstDate(ymd?: string | null): string {
  if (!ymd) return '—';
  const str = String(ymd).trim();
  const parsed = /^\d{4}-\d{2}-\d{2}$/.test(str)
    ? new Date(`${str}T00:00:00+05:30`)
    : new Date(str);
  if (Number.isNaN(parsed.getTime())) return str;
  try {
    return new Intl.DateTimeFormat('en-IN', {
      timeZone: 'Asia/Kolkata',
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    }).format(parsed);
  } catch {
    return str;
  }
}

export function formatIstDateTime(iso?: string | null): string {
  if (!iso) return '—';
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return String(iso);
  try {
    return new Intl.DateTimeFormat('en-IN', {
      timeZone: 'Asia/Kolkata',
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(parsed);
  } catch {
    return String(iso);
  }
}
