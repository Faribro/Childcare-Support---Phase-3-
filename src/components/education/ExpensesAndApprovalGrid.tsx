'use client';

import React, { useState, useCallback, useMemo } from 'react';
import { PhotoUpload } from '@/components/ui/PhotoUpload';
import { Input } from '@/components/ui/Input';
import {
  DocumentPreviewThumbnail,
  DocumentViewerModal,
} from '@/components/evaluation/DocumentPreviewThumbnail';
import {
  GraduationCap,
  Clock,
  FileText,
  Copy,
  Eye,
} from 'lucide-react';

export interface ExpenseItem {
  id: string;
  label: string;
  frequency: string;
  frequencyType: 'monthly' | 'bi-annual' | 'annual' | 'need-based';
  criteria: string;
  currentCost: number;
  requiredSupport: number;
  placeholder: string;
}

interface ExpensesAndApprovalGridProps {
  currentExpenses: {
    schoolFees: number;
    tuitionFees: number;
    books: number;
    stationery: number;
    uniform: number;
    transport: number;
    otherExpenses: number;
    feeReceiptPhotoUrl?: string;
    marksheetPhotoUrl?: string;
    remarks?: string;
  };
  requiredSupport: {
    requiredSchoolFees: number;
    requiredTuitionFees?: number;
    requiredBooks: number;
    requiredStationery: number;
    requiredUniform: number;
    requiredTransport: number;
    requiredOtherSupport: number;
  };
  onCurrentExpenseChange: (field: string, value: number) => void;
  onRequiredSupportChange: (field: string, value: number) => void;
  onReceiptPhotoChange?: (dataUrl?: string) => void;
  onReceiptPhotoReplace?: (dataUrl: string) => Promise<{ success: boolean; newRevision?: number; error?: string } | void>;
  onMarksheetPhotoChange?: (dataUrl?: string) => void;
  onMarksheetPhotoReplace?: (dataUrl: string) => Promise<{ success: boolean; newRevision?: number; error?: string } | void>;
  onRemarksChange?: (remarks: string) => void;
  feeReceiptNotAvailable?: boolean;
  onFeeReceiptNotAvailableChange?: (notAvailable: boolean) => void;
  feeReceiptNotAvailableReason?: string;
  onFeeReceiptNotAvailableReasonChange?: (reason: string) => void;
  marksheetNotAvailable?: boolean;
  onMarksheetNotAvailableChange?: (notAvailable: boolean) => void;
  marksheetNotAvailableReason?: string;
  onMarksheetNotAvailableReasonChange?: (reason: string) => void;
  isReadOnly?: boolean;
  canReplaceDocuments?: boolean;
  previewRefreshToken?: number | string;
  onOpenDocumentPreview?: (docType: 'feeReceiptPhoto' | 'marksheetPhoto', title: string, url: string) => void;
  errors?: Record<string, string>;
}

// ─── Expense row descriptor (static metadata) ───────────────────────────────
interface ExpenseRowMeta {
  key: string;
  reqKey: string;
  label: string;
  frequency: string;
  frequencyType: 'monthly' | 'bi-annual' | 'annual' | 'need-based';
  criteria: string;
}

const EXPENSE_ROWS: ExpenseRowMeta[] = [
  {
    key: 'schoolFees',
    reqKey: 'requiredSchoolFees',
    label: 'School Fees',
    frequency: 'Annual / Session',
    frequencyType: 'annual',
    criteria: 'Standard tuition/admission fee per government/aided fee schedule. Verified via fee receipt.',
  },
  {
    key: 'tuitionFees',
    reqKey: 'requiredTuitionFees',
    label: 'Private Tuition Fee',
    frequency: 'Monthly (Recurring)',
    frequencyType: 'monthly',
    criteria: 'Remedial academic coaching for children needing learning catch-up or board preparation.',
  },
  {
    key: 'books',
    reqKey: 'requiredBooks',
    label: 'Books & Syllabi',
    frequency: 'Annual / Session Start',
    frequencyType: 'annual',
    criteria: 'Prescribed NCERT/State Board syllabus textbook set for current grade.',
  },
  {
    key: 'stationery',
    reqKey: 'requiredStationery',
    label: 'Stationery (Pen/Paper/Geometry Box)',
    frequency: 'Twice a year (Bi-annual)',
    frequencyType: 'bi-annual',
    criteria: 'Disbursed twice in the year: Semester 1 (June/July) & Semester 2 (Nov/Dec) covering notebooks & instruments.',
  },
  {
    key: 'uniform',
    reqKey: 'requiredUniform',
    label: 'School Uniform',
    frequency: 'Annual (1–2 Sets)',
    frequencyType: 'annual',
    criteria: '2 sets of prescribed uniform plus appropriate seasonal wear/footwear.',
  },
  {
    key: 'transport',
    reqKey: 'requiredTransport',
    label: 'School Transport',
    frequency: 'Monthly (Commute)',
    frequencyType: 'monthly',
    criteria: 'Approved for children residing > 2 km from school (shared auto/bus fare).',
  },
  {
    key: 'otherExpenses',
    reqKey: 'requiredOtherSupport',
    label: 'Other Educational Expenses',
    frequency: 'Need-based / One-time',
    frequencyType: 'need-based',
    criteria: 'Special project materials, board examination fees, or vocational supplies with written remarks.',
  },
];

// ─── Badge colour per frequency type ────────────────────────────────────────
function getBadgeStyle(type: string): string {
  switch (type) {
    case 'monthly':
      return 'bg-amber-50 text-amber-800 border-amber-200';
    case 'bi-annual':
      return 'bg-purple-50 text-purple-800 border-purple-200';
    case 'annual':
      return 'bg-teal-50 text-teal-800 border-teal-200';
    default:
      return 'bg-slate-50 text-slate-700 border-slate-200';
  }
}

// ─── Controlled number input with validation display ─────────────────────────
function CostInput({
  id,
  value,
  onChange,
  error,
  disabled = false,
  accent = false,
  'aria-label': ariaLabel,
}: {
  id: string;
  value: number;
  onChange: (val: number) => void;
  error?: string;
  disabled?: boolean;
  accent?: boolean;
  'aria-label'?: string;
}) {
  return (
    <div>
      <div className="relative">
        <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-xs text-slate-500 font-semibold pointer-events-none select-none">
          ₹
        </span>
        <input
          id={id}
          type="number"
          min="0"
          inputMode="numeric"
          value={value === 0 ? '' : value}
          disabled={disabled}
          aria-label={ariaLabel}
          aria-invalid={error ? 'true' : 'false'}
          aria-describedby={error ? `${id}-error` : undefined}
          onChange={(e) => {
            const raw = e.target.value;
            const val = raw === '' ? 0 : Math.max(0, parseInt(raw, 10) || 0);
            onChange(val);
          }}
          className={[
            'w-full pl-7 pr-2.5 py-2.5 min-h-[44px] rounded-xl text-xs font-mono font-semibold transition-colors focus:outline-none focus:ring-2',
            accent
              ? 'text-purple-950 bg-purple-50/60 focus:bg-white border border-purple-300 focus:ring-purple-400 focus:border-purple-600'
              : 'text-slate-900 bg-white border border-slate-300 focus:ring-purple-400 focus:border-purple-600',
            error ? 'border-rose-400 ring-2 ring-rose-200 focus:ring-rose-200 focus:border-rose-500' : '',
            disabled ? 'opacity-60 cursor-not-allowed bg-slate-50' : '',
          ]
            .filter(Boolean)
            .join(' ')}
        />
      </div>
      {error && (
        <p id={`${id}-error`} role="alert" className="text-[10px] text-rose-600 font-semibold mt-1">
          {error}
        </p>
      )}
    </div>
  );
}

// ─── Main component ──────────────────────────────────────────────────────────
export function ExpensesAndApprovalGrid({
  currentExpenses,
  requiredSupport,
  onCurrentExpenseChange,
  onRequiredSupportChange,
  onReceiptPhotoChange,
  onReceiptPhotoReplace,
  onMarksheetPhotoChange,
  onMarksheetPhotoReplace,
  onRemarksChange,
  feeReceiptNotAvailable = false,
  onFeeReceiptNotAvailableChange,
  feeReceiptNotAvailableReason = '',
  onFeeReceiptNotAvailableReasonChange,
  marksheetNotAvailable = false,
  onMarksheetNotAvailableChange,
  marksheetNotAvailableReason = '',
  onMarksheetNotAvailableReasonChange,
  isReadOnly = false,
  canReplaceDocuments = false,
  previewRefreshToken = 0,
  onOpenDocumentPreview,
  errors = {},
}: ExpensesAndApprovalGridProps) {
  const [localPreviewDoc, setLocalPreviewDoc] = useState<{
    docType: 'feeReceiptPhoto' | 'marksheetPhoto';
    title: string;
    url: string;
  } | null>(null);

  const safeDisplayUrl = (rawUrl?: string): string => {
    if (!rawUrl || typeof rawUrl !== 'string') return '';
    const trimmed = rawUrl.trim();
    if (!trimmed || /^(gcs|gs):\/\//i.test(trimmed)) return '';
    return trimmed;
  };
  /**
   * Per-row "Current cost = Required cost" checkbox state.
   * Key: expense row key (e.g. "schoolFees").
   * Value: true when checked — the required field mirrors the current cost.
   *
   * Behavior:
   * - Checking copies currentCost → requiredCost immediately for that row.
   * - While checked, changes to currentCost keep requiredCost in sync.
   * - Unchecking restores independent editing of requiredCost for that row.
   * - Manually editing requiredCost automatically unlinks the mirror for that row.
   * - State is UI-only; it does NOT affect IndexedDB, Sheets, Zod, or payload.
   */
  const [sameCostRows, setSameCostRows] = useState<Record<string, boolean>>({});

  // Build a stable lookup of current values for quick access (useMemo to avoid stale refs in useCallback)
  const currentMap = useMemo<Record<string, number>>(
    () => ({
      schoolFees: currentExpenses.schoolFees,
      tuitionFees: currentExpenses.tuitionFees,
      books: currentExpenses.books,
      stationery: currentExpenses.stationery,
      uniform: currentExpenses.uniform,
      transport: currentExpenses.transport,
      otherExpenses: currentExpenses.otherExpenses,
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      currentExpenses.schoolFees,
      currentExpenses.tuitionFees,
      currentExpenses.books,
      currentExpenses.stationery,
      currentExpenses.uniform,
      currentExpenses.transport,
      currentExpenses.otherExpenses,
    ]
  );

  const requiredMap: Record<string, number> = {
    requiredSchoolFees: requiredSupport.requiredSchoolFees,
    requiredTuitionFees: requiredSupport.requiredTuitionFees ?? 0,
    requiredBooks: requiredSupport.requiredBooks,
    requiredStationery: requiredSupport.requiredStationery,
    requiredUniform: requiredSupport.requiredUniform,
    requiredTransport: requiredSupport.requiredTransport,
    requiredOtherSupport: requiredSupport.requiredOtherSupport,
  };

  const handleSameCostToggle = useCallback(
    (rowKey: string, reqKey: string, checked: boolean) => {
      setSameCostRows((prev) => ({ ...prev, [rowKey]: checked }));
      if (checked) {
        // Copy current cost → required cost immediately for this row
        onRequiredSupportChange(reqKey, currentMap[rowKey] ?? 0);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [currentMap, onRequiredSupportChange]
  );

  const handleCurrentChange = useCallback(
    (rowKey: string, reqKey: string, val: number) => {
      onCurrentExpenseChange(rowKey, val);
      // If this row's mirror is active, propagate to required as well
      if (sameCostRows[rowKey]) {
        onRequiredSupportChange(reqKey, val);
      }
    },
    [sameCostRows, onCurrentExpenseChange, onRequiredSupportChange]
  );

  const totalCurrentCost = EXPENSE_ROWS.reduce(
    (sum, r) => sum + (Number(currentMap[r.key]) || 0),
    0
  );
  const totalRequired = EXPENSE_ROWS.reduce(
    (sum, r) => sum + (Number(requiredMap[r.reqKey]) || 0),
    0
  );

  return (
    <div className="space-y-4">
      {/* Programmatic Approval Guidelines Banner */}
      <div className="p-3.5 bg-purple-50/60 border border-purple-200/90 rounded-xl text-xs space-y-1.5 shadow-2xs">
        <div className="flex items-center space-x-2 text-purple-950 font-bold">
          <GraduationCap className="h-4 w-4 text-purple-700 shrink-0" />
          <span>Educational Support Approval &amp; Disbursement Guidelines</span>
        </div>
        <p className="text-slate-600 leading-relaxed text-[11.5px]">
          Each line item must be validated against programme schedules:
          <span className="font-semibold text-purple-900"> Stationery is approved twice in the year</span> (Semester 1 &amp;
          2),
          <span className="font-semibold text-amber-900"> Transport and Private Tuition are approved monthly</span>, and
          <span className="font-semibold text-purple-900"> School Fees, Books &amp; Uniform are approved annually</span>.
        </p>
      </div>

      {/* ── Desktop Table (≥768px) ──────────────────────────────────────── */}
      <div className="bg-white rounded-2xl border border-black overflow-hidden shadow-xs">
        <div className="hidden md:block overflow-x-auto">
          <table className="w-full text-left text-xs text-slate-900">
            <thead className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold uppercase tracking-wider text-slate-500">
              <tr>
                <th className="py-3 px-4 w-[22%]">Expense Category</th>
                <th className="py-3 px-4 w-[16%]">Frequency Schedule</th>
                <th className="py-3 px-4 w-[25%]">Programme Approval Criteria</th>
                <th className="py-3 px-4 w-[16%] text-right">Current Cost (₹)</th>
                <th className="py-3 px-4 w-[21%] text-right">Required Cost (₹)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {EXPENSE_ROWS.map((item) => {
                const currentVal = currentMap[item.key] ?? 0;
                const requiredVal = requiredMap[item.reqKey] ?? 0;
                const isMirrored = sameCostRows[item.key] ?? false;
                const rowError =
                  errors[item.key] ||
                  errors[`educationExpenses.${item.key}`] ||
                  errors[`expenses-${item.key}`] ||
                  (item.key === 'schoolFees' ? errors['school-fees-current-cost'] : undefined);
                const inputId =
                  item.key === 'schoolFees' ? 'school-fees-current-cost' : `expenses-${item.key}`;

                return (
                  <tr key={item.key} className="hover:bg-slate-50/70 transition-colors align-top">
                    <td className="py-3.5 px-4">
                      <span className="font-bold text-slate-900 block leading-snug">{item.label}</span>
                    </td>
                    <td className="py-3.5 px-4">
                      <span
                        className={`inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold border ${getBadgeStyle(item.frequencyType)}`}
                      >
                        <Clock className="h-3 w-3 mr-1 opacity-70 shrink-0" />
                        {item.frequency}
                      </span>
                    </td>
                    <td className="py-3.5 px-4 text-slate-600 leading-relaxed text-[11px]">{item.criteria}</td>
                    <td className="py-3.5 px-4 text-right">
                      {isReadOnly ? (
                        <span className="font-mono font-bold text-slate-800">
                          ₹{currentVal.toLocaleString('en-IN')}
                        </span>
                      ) : (
                        <CostInput
                          id={inputId}
                          value={currentVal}
                          onChange={(val) => handleCurrentChange(item.key, item.reqKey, val)}
                          error={rowError}
                          aria-label={`Current cost for ${item.label}`}
                        />
                      )}
                    </td>
                    <td className="py-3.5 px-4">
                      {isReadOnly ? (
                        <div className="text-right">
                          <span className="font-mono font-bold text-purple-950">
                            ₹{requiredVal.toLocaleString('en-IN')}
                          </span>
                        </div>
                      ) : (
                        <div className="space-y-1.5">
                          <CostInput
                            id={`req-${item.reqKey}`}
                            value={requiredVal}
                            onChange={(val) => {
                              // Manually editing required cost unlinks the mirror for this row
                              if (sameCostRows[item.key]) {
                                setSameCostRows((prev) => ({ ...prev, [item.key]: false }));
                              }
                              onRequiredSupportChange(item.reqKey, val);
                            }}
                            disabled={isMirrored}
                            accent
                            aria-label={`Required cost for ${item.label}${isMirrored ? ' (mirroring current cost)' : ''}`}
                          />
                          <label
                            className="flex items-center gap-1.5 cursor-pointer select-none group min-h-[44px] py-1"
                            title="Check to mirror current cost into required cost for this item"
                          >
                            <input
                              type="checkbox"
                              checked={isMirrored}
                              onChange={(e) => handleSameCostToggle(item.key, item.reqKey, e.target.checked)}
                              className="w-3.5 h-3.5 rounded border-slate-300 text-purple-600 focus:ring-purple-500 cursor-pointer shrink-0"
                              aria-label={`Current Cost (₹) is same as Required Cost (₹) for ${item.label}`}
                            />
                            <span className="text-[10px] leading-tight text-slate-500 group-hover:text-slate-800 flex items-center gap-1">
                              <Copy className="w-2.5 h-2.5 text-slate-400 shrink-0" aria-hidden />
                              Current Cost (₹) = Required Cost (₹)
                            </span>
                          </label>
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
            {/* Totals Footer */}
            <tfoot className="bg-slate-50 border-t-2 border-slate-200 font-bold text-xs">
              <tr>
                <td colSpan={3} className="py-3.5 px-4 text-slate-800 uppercase tracking-wider text-[11px]">
                  Total Annual Education Financial Summary
                </td>
                <td className="py-3.5 px-4 text-right font-mono text-slate-900">
                  ₹{totalCurrentCost.toLocaleString('en-IN')}
                </td>
                <td className="py-3.5 px-4 text-right font-mono text-purple-950 text-sm">
                  ₹{totalRequired.toLocaleString('en-IN')}
                </td>
              </tr>
            </tfoot>
          </table>
        </div>

        {/* ── Mobile Cards (<768px) ─────────────────────────────────────── */}
        <div className="md:hidden divide-y divide-slate-100">
          {EXPENSE_ROWS.map((item) => {
            const currentVal = currentMap[item.key] ?? 0;
            const requiredVal = requiredMap[item.reqKey] ?? 0;
            const isMirrored = sameCostRows[item.key] ?? false;
            const rowError =
              errors[item.key] ||
              errors[`educationExpenses.${item.key}`] ||
              errors[`expenses-${item.key}`] ||
              (item.key === 'schoolFees' ? errors['school-fees-current-cost'] : undefined);
            const inputId = `mobile-expenses-${item.key}`;

            return (
              <div key={item.key} className="p-4 space-y-3">
                {/* Row header: label + frequency badge */}
                <div className="space-y-1.5">
                  <h4 className="font-bold text-slate-900 text-sm leading-snug break-words">{item.label}</h4>
                  <span
                    className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold border ${getBadgeStyle(item.frequencyType)}`}
                  >
                    <Clock className="h-2.5 w-2.5 mr-1 shrink-0" />
                    {item.frequency}
                  </span>
                </div>

                {/* Approval criteria */}
                <p className="text-[11px] text-slate-500 leading-relaxed bg-slate-50 p-2.5 rounded-lg border border-slate-100 break-words">
                  <span className="font-bold text-slate-700">Approval rule: </span>
                  {item.criteria}
                </p>

                {/* Current cost field */}
                <div className="space-y-1">
                  <label htmlFor={inputId} className="text-[10px] uppercase font-bold text-slate-500 block">
                    Current Cost (₹)
                  </label>
                  {isReadOnly ? (
                    <span className="font-mono font-bold text-slate-900 text-sm">
                      ₹{currentVal.toLocaleString('en-IN')}
                    </span>
                  ) : (
                    <CostInput
                      id={inputId}
                      value={currentVal}
                      onChange={(val) => handleCurrentChange(item.key, item.reqKey, val)}
                      error={rowError}
                      aria-label={`Current cost for ${item.label}`}
                    />
                  )}
                </div>

                {/* Per-row cost-match checkbox — between current and required */}
                {!isReadOnly && (
                  <label className="flex items-center gap-2.5 cursor-pointer select-none group min-h-[44px]">
                    <input
                      type="checkbox"
                      checked={isMirrored}
                      onChange={(e) => handleSameCostToggle(item.key, item.reqKey, e.target.checked)}
                      className="w-4 h-4 rounded border-slate-300 text-purple-600 focus:ring-purple-500 cursor-pointer shrink-0"
                      aria-label={`Current Cost (₹) is same as Required Cost (₹) for ${item.label}`}
                    />
                    <span className="text-xs text-slate-600 group-hover:text-slate-900 flex items-center gap-1.5 leading-tight">
                      <Copy className="w-3 h-3 text-slate-400 shrink-0" aria-hidden />
                      Current Cost (₹) is same as Required Cost (₹)
                    </span>
                  </label>
                )}

                {/* Required cost field */}
                <div className="space-y-1">
                  <label
                    htmlFor={`mobile-req-${item.reqKey}`}
                    className="text-[10px] uppercase font-bold text-purple-800 block"
                  >
                    Required Grant (₹)
                    {isMirrored && (
                      <span className="ml-1.5 text-[9px] normal-case font-medium text-purple-500">(auto-filled)</span>
                    )}
                  </label>
                  {isReadOnly ? (
                    <span className="font-mono font-bold text-purple-950 text-sm">
                      ₹{requiredVal.toLocaleString('en-IN')}
                    </span>
                  ) : (
                    <CostInput
                      id={`mobile-req-${item.reqKey}`}
                      value={requiredVal}
                      onChange={(val) => {
                        // Manually editing required cost unlinks the mirror for this row
                        if (sameCostRows[item.key]) {
                          setSameCostRows((prev) => ({ ...prev, [item.key]: false }));
                        }
                        onRequiredSupportChange(item.reqKey, val);
                      }}
                      disabled={isMirrored}
                      accent
                      aria-label={`Required cost for ${item.label}${isMirrored ? ' (mirroring current cost)' : ''}`}
                    />
                  )}
                </div>
              </div>
            );
          })}

          {/* Mobile Totals Summary — both current and required */}
          <div className="p-4 bg-slate-50 border-t-2 border-slate-200 space-y-2">
            <p className="text-[10px] font-bold text-slate-500 uppercase tracking-wider">
              Total Annual Education Financial Summary
            </p>
            <div className="flex items-center justify-between gap-4">
              <div className="space-y-0.5">
                <p className="text-[10px] text-slate-500 font-semibold">Current Cost</p>
                <p className="font-mono font-bold text-slate-900 text-base">
                  ₹{totalCurrentCost.toLocaleString('en-IN')}
                </p>
              </div>
              <div className="text-slate-300 text-lg font-light select-none">→</div>
              <div className="space-y-0.5 text-right">
                <p className="text-[10px] text-purple-700 font-semibold">Required Grant</p>
                <p className="font-mono font-bold text-purple-950 text-base">
                  ₹{totalRequired.toLocaleString('en-IN')}
                </p>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Document Verification & Photo Uploads */}
      {isReadOnly ? (
        /* ── Read-only same-window attachment viewer ─────────────────────── */
        /* Render if at least one document URL or remark is present. If none
           were uploaded, omit the section to keep the read-only view clean. */
        Boolean(currentExpenses.feeReceiptPhotoUrl || currentExpenses.marksheetPhotoUrl || currentExpenses.remarks) && (
          <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-4 shadow-xs">
            <div className="flex items-center space-x-2 text-slate-900 font-bold text-sm pb-2 border-b border-slate-100">
              <FileText className="h-4 w-4 text-purple-700" />
              <span>Document Verification Proofs</span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              {/* Fee Receipt */}
              <div className="space-y-1.5">
                <p className="text-[10px] font-bold text-slate-500 uppercase tracking-wide">
                  School Fee Receipt
                </p>
                {currentExpenses.feeReceiptPhotoUrl ? (
                  (() => {
                    const resolvedUrl = safeDisplayUrl(currentExpenses.feeReceiptPhotoUrl);
                    const openFeeModal = () => {
                      if (!resolvedUrl) return;
                      if (onOpenDocumentPreview) {
                        onOpenDocumentPreview('feeReceiptPhoto', 'School Fee Receipt', resolvedUrl);
                      } else {
                        setLocalPreviewDoc({
                          docType: 'feeReceiptPhoto',
                          title: 'School Fee Receipt',
                          url: resolvedUrl,
                        });
                      }
                    };
                    return (
                      <div className="space-y-1.5">
                        <DocumentPreviewThumbnail
                          title="School Fee Receipt"
                          assetUrl={resolvedUrl}
                          inlineUrl={
                            resolvedUrl.startsWith('data:') || resolvedUrl.startsWith('blob:')
                              ? resolvedUrl
                              : null
                          }
                          onPreview={openFeeModal}
                          heightClass="h-28"
                          refreshToken={previewRefreshToken}
                        />
                        <button
                          type="button"
                          onClick={openFeeModal}
                          className="inline-flex items-center space-x-1.5 text-xs font-semibold text-purple-700 hover:text-purple-900 underline underline-offset-2 cursor-pointer"
                          aria-label="View school fee receipt document"
                        >
                          <Eye className="h-3.5 w-3.5 flex-shrink-0" />
                          <span>View Fee Receipt</span>
                        </button>
                      </div>
                    );
                  })()
                ) : (
                  <p className="text-xs text-slate-400 italic">Not uploaded</p>
                )}
              </div>

              {/* Marksheet */}
              <div className="space-y-1.5">
                <p className="text-[10px] font-bold text-slate-500 uppercase tracking-wide">
                  Previous Year Marksheet
                </p>
                {currentExpenses.marksheetPhotoUrl ? (
                  (() => {
                    const resolvedUrl = safeDisplayUrl(currentExpenses.marksheetPhotoUrl);
                    const openMarksheetModal = () => {
                      if (!resolvedUrl) return;
                      if (onOpenDocumentPreview) {
                        onOpenDocumentPreview('marksheetPhoto', 'Previous Year Marksheet', resolvedUrl);
                      } else {
                        setLocalPreviewDoc({
                          docType: 'marksheetPhoto',
                          title: 'Previous Year Marksheet',
                          url: resolvedUrl,
                        });
                      }
                    };
                    return (
                      <div className="space-y-1.5">
                        <DocumentPreviewThumbnail
                          title="Previous Year Marksheet"
                          assetUrl={resolvedUrl}
                          inlineUrl={
                            resolvedUrl.startsWith('data:') || resolvedUrl.startsWith('blob:')
                              ? resolvedUrl
                              : null
                          }
                          onPreview={openMarksheetModal}
                          heightClass="h-28"
                          refreshToken={previewRefreshToken}
                        />
                        <button
                          type="button"
                          onClick={openMarksheetModal}
                          className="inline-flex items-center space-x-1.5 text-xs font-semibold text-purple-700 hover:text-purple-900 underline underline-offset-2 cursor-pointer"
                          aria-label="View previous year marksheet document"
                        >
                          <Eye className="h-3.5 w-3.5 flex-shrink-0" />
                          <span>View Marksheet</span>
                        </button>
                      </div>
                    );
                  })()
                ) : (
                  <p className="text-xs text-slate-400 italic">Not uploaded</p>
                )}
              </div>
            </div>

            {currentExpenses.remarks && (
              <div className="pt-2 border-t border-slate-100">
                <p className="text-[10px] font-bold text-slate-500 uppercase tracking-wide mb-1">
                  Remarks
                </p>
                <p className="text-xs text-slate-700">{currentExpenses.remarks}</p>
              </div>
            )}

            {localPreviewDoc && (
              <DocumentViewerModal
                isOpen={true}
                title={localPreviewDoc.title}
                url={localPreviewDoc.url}
                inlineUrl={
                  localPreviewDoc.url.startsWith('data:') || localPreviewDoc.url.startsWith('blob:')
                    ? localPreviewDoc.url
                    : null
                }
                canEdit={
                  canReplaceDocuments &&
                  Boolean(
                    localPreviewDoc.docType === 'feeReceiptPhoto'
                      ? onReceiptPhotoReplace
                      : onMarksheetPhotoReplace
                  )
                }
                onReplace={async (newDataUrl: string) => {
                  if (localPreviewDoc.docType === 'feeReceiptPhoto' && onReceiptPhotoReplace) {
                    await onReceiptPhotoReplace(newDataUrl);
                  } else if (localPreviewDoc.docType === 'marksheetPhoto' && onMarksheetPhotoReplace) {
                    await onMarksheetPhotoReplace(newDataUrl);
                  }
                }}
                onClose={() => setLocalPreviewDoc(null)}
              />
            )}
          </div>
        )
      ) : (
        /* ── Write mode: full PhotoUpload inputs ────────────────────────── */
        <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-4 shadow-xs" id="sec-document-proofs">
          <div className="flex items-center space-x-2 text-slate-900 font-bold text-sm pb-2 border-b border-slate-100">
            <FileText className="h-4 w-4 text-purple-700" />
            <span>Document Verification Proofs</span>
            <span className="text-rose-500 font-bold ml-0.5" title="Mandatory section">*</span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1">
              <PhotoUpload
                id="expenses-feeReceiptPhotoUrl"
                label="SCHOOL FEE RECEIPT (PHOTO) *"
                helperText="Clear photo of the fee receipt. All text must be readable (Up to 2.5MB JPEG, PNG, or PDF)."
                value={currentExpenses.feeReceiptPhotoUrl}
                onChange={onReceiptPhotoChange}
                onReplace={onReceiptPhotoReplace}
                allowNotAvailable={true}
                notAvailable={feeReceiptNotAvailable}
                onNotAvailableChange={onFeeReceiptNotAvailableChange}
                notAvailableReason={feeReceiptNotAvailableReason}
                onNotAvailableReasonChange={onFeeReceiptNotAvailableReasonChange}
                error={errors?.['expenses-feeReceiptPhotoUrl'] || errors?.['educationExpenses.feeReceiptPhotoUrl']}
              />
            </div>

            <div className="space-y-1">
              <PhotoUpload
                id="expenses-marksheetPhotoUrl"
                label="PREVIOUS YEAR MARKSHEET (PHOTO) *"
                helperText="Photo of last year's report card. All text must be readable (Up to 2.5MB JPEG, PNG, or PDF)."
                value={currentExpenses.marksheetPhotoUrl}
                onChange={onMarksheetPhotoChange}
                onReplace={onMarksheetPhotoReplace}
                allowNotAvailable={true}
                notAvailable={marksheetNotAvailable}
                onNotAvailableChange={onMarksheetNotAvailableChange}
                notAvailableReason={marksheetNotAvailableReason}
                onNotAvailableReasonChange={onMarksheetNotAvailableReasonChange}
                error={errors?.['expenses-marksheetPhotoUrl'] || errors?.['educationExpenses.marksheetPhotoUrl']}
              />
            </div>
          </div>

          <div id="expenses-remarks" tabIndex={-1}>
            <Input
              label="REMARKS"
              helperText="Mandatory if fee receipt or marksheet is unavailable (reason for missing document)."
              value={currentExpenses.remarks || ''}
              onChange={(e) => onRemarksChange && onRemarksChange(e.target.value)}
              placeholder="e.g. Marksheet pending from school administration office"
              error={errors?.['expenses-remarks'] || errors?.['educationExpenses.remarks']}
            />
          </div>
        </div>
      )}

    </div>
  );
}
