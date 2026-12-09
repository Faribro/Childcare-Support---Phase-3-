'use client';

import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  Check,
  CheckCircle2,
  Copy,
  Download,
  IndianRupee,
  Lock,
  RefreshCw,
  Search,
  Wallet,
  X,
} from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { sanitizeCsvCell } from '@/components/supervisor/linelistFilterUtils';
import {
  formatInr,
  formatIstDate,
  type FinanceCadence,
  type FinanceLedgerKpis,
  type FinanceLedgerRow,
  type FinanceStatus,
} from '@/lib/finance/financeTypes';

export interface ProgramFinanceLedgerProps {
  rows: FinanceLedgerRow[];
  kpis: FinanceLedgerKpis;
  permissions: {
    canWrite: boolean;
    canExportCsv: boolean;
    isReadOnlyStateView: boolean;
  };
  isLoading: boolean;
  error?: string | null;
  onRefresh: () => void | Promise<void>;
  onBackToLinelist: () => void;
  onSelectChild: (row: FinanceLedgerRow) => void;
}

type StatusFilter = 'ALL' | FinanceStatus;
type CadenceFilter = 'ALL' | FinanceCadence;

export function ProgramFinanceLedger({
  rows,
  kpis,
  permissions,
  isLoading,
  error,
  onRefresh,
  onBackToLinelist,
  onSelectChild,
}: ProgramFinanceLedgerProps) {
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('ALL');
  const [cadenceFilter, setCadenceFilter] = useState<CadenceFilter>('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [isRefreshing, setIsRefreshing] = useState(false);

  const filteredRows = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return rows.filter((row) => {
      if (statusFilter !== 'ALL' && row.financeStatus !== statusFilter) return false;
      if (cadenceFilter !== 'ALL' && row.cadence !== cadenceFilter) return false;
      if (q) {
        const hay = `${row.uniqueId} ${row.submissionId} ${row.childName} ${row.district} ${row.state} ${row.bankName}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [rows, statusFilter, cadenceFilter, searchQuery]);

  const handleCopyRefId = async (e: React.MouseEvent, refId: string) => {
    e.stopPropagation();
    try {
      await navigator.clipboard.writeText(refId);
      setCopiedId(refId);
      setTimeout(() => setCopiedId((prev) => (prev === refId ? null : prev)), 1800);
    } catch {
      // Ignore clipboard permission errors in restricted contexts
    }
  };

  const handleManualRefresh = async () => {
    setIsRefreshing(true);
    try {
      await onRefresh();
    } finally {
      setIsRefreshing(false);
    }
  };

  const handleExportFinanceCsv = () => {
    if (!permissions.canExportCsv || filteredRows.length === 0) return;

    const headers = [
      'Ref ID',
      'Child Name',
      'District',
      'State',
      'Bank Status',
      'Bank Name',
      'Account (Masked)',
      'Cadence',
      'Survey Grant (INR)',
      'Required Amount (INR)',
      'Plan Source',
      'Paid (INR)',
      'Progress (%)',
      'Remaining Balance (INR)',
      'Installments Count',
      'Disbursement Status',
      'Last Paid Date',
    ];

    const csvLines = [
      headers.map(sanitizeCsvCell).join(','),
      ...filteredRows.map((row) =>
        [
          sanitizeCsvCell(row.uniqueId),
          sanitizeCsvCell(row.childName),
          sanitizeCsvCell(row.district),
          sanitizeCsvCell(row.state),
          sanitizeCsvCell(row.bankVerified ? 'Verified' : 'Bank Pending'),
          sanitizeCsvCell(row.bankName || '—'),
          sanitizeCsvCell(row.maskedAccountNumber || '—'),
          sanitizeCsvCell(row.cadence),
          sanitizeCsvCell(row.surveyGrantAmount),
          sanitizeCsvCell(row.requiredAmount),
          sanitizeCsvCell(
            row.requiredAmountSource === 'ADMIN_OVERRIDE' ? 'Admin Override' : 'Survey Grant'
          ),
          sanitizeCsvCell(row.totalPaid),
          sanitizeCsvCell(row.progressPercent),
          sanitizeCsvCell(row.remainingAmount),
          sanitizeCsvCell(row.installmentCount),
          sanitizeCsvCell(row.financeStatus),
          sanitizeCsvCell(row.lastInstallmentDate || '—'),
        ].join(',')
      ),
    ];

    const blob = new Blob([csvLines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `alliance_india_finance_ledger_${new Date().toISOString().split('T')[0]}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  };

  const statusChips: Array<{
    id: StatusFilter;
    label: string;
    count: number;
  }> = [
    { id: 'ALL', label: 'All Approved', count: kpis.totalApprovedCount },
    { id: 'READY_TO_PAY', label: 'Ready to Pay', count: kpis.readyToPayCount },
    { id: 'BANK_PENDING', label: 'Bank Pending', count: kpis.bankPendingCount },
    { id: 'IN_PROGRESS', label: 'In Progress', count: kpis.inProgressCount },
    { id: 'FULLY_PAID', label: 'Fully Paid', count: kpis.fullyPaidCount },
  ];

  return (
    <section
      aria-label="Program Finance and Disbursements Ledger"
      data-testid="program-finance-ledger"
      className="space-y-4 sm:space-y-5 animate-in fade-in duration-150"
    >
      {/* Top Action Header */}
      <div className="bg-white rounded-3xl border border-slate-200/80 shadow-xs p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3.5">
        <div className="flex items-start sm:items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={onBackToLinelist}
            data-testid="finance-back-to-linelist"
            className="inline-flex items-center gap-1.5 px-3.5 py-2 min-h-[44px] rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-bold transition-colors cursor-pointer shrink-0"
          >
            <ArrowLeft className="h-4 w-4 shrink-0" />
            <span>Back to Linelist</span>
          </button>

          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-lg sm:text-xl font-extrabold text-slate-900 tracking-tight truncate">
                Program Finance &amp; Disbursements
              </h1>
              {permissions.isReadOnlyStateView && (
                <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-amber-50 text-amber-800 border border-amber-200">
                  <Lock className="h-3 w-3" />
                  <span>State Read-Only</span>
                </span>
              )}
            </div>
            <p className="text-xs text-slate-500 mt-0.5">
              Disbursement Tracking &amp; Installment Ledger •{' '}
              <strong className="text-slate-700">{kpis.totalApprovedCount}</strong> Approved Beneficiaries
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleManualRefresh}
            disabled={isRefreshing || isLoading}
            aria-label="Refresh Finance Ledger"
            className="h-11 w-11 inline-flex items-center justify-center rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 cursor-pointer transition-colors disabled:opacity-50"
            title="Refresh Finance Ledger"
          >
            <RefreshCw className={`h-4 w-4 ${isRefreshing ? 'animate-spin' : ''}`} />
          </button>

          {permissions.canExportCsv && (
            <Button
              type="button"
              variant="primary"
              onClick={handleExportFinanceCsv}
              disabled={filteredRows.length === 0}
              data-testid="export-finance-csv"
              className="h-11 px-4 rounded-xl text-xs font-bold text-white shadow-xs flex items-center gap-2"
              style={{
                background: 'linear-gradient(135deg, #07225E 0%, #155AD1 100%)',
              }}
            >
              <Download className="h-3.5 w-3.5 text-sky-200 shrink-0" />
              <span>Export Finance CSV</span>
            </Button>
          )}
        </div>
      </div>

      {/* Error State */}
      {error && (
        <div
          role="alert"
          className="rounded-2xl bg-rose-50 border border-rose-200 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-rose-900"
        >
          <div className="flex items-center gap-2.5">
            <AlertCircle className="h-4 w-4 text-rose-600 shrink-0" />
            <span className="font-semibold">{error}</span>
          </div>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={handleManualRefresh}
            className="text-xs font-bold min-h-[40px]"
          >
            Retry
          </Button>
        </div>
      )}

      {/* 4-Card KPI Strip (tabular-nums) */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        <div className="bg-white rounded-2xl border border-slate-200/80 p-4 shadow-2xs">
          <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
            Total Sanctioned (₹)
          </p>
          <p
            data-testid="kpi-total-sanctioned"
            className="mt-1.5 text-xl sm:text-2xl font-extrabold text-slate-900 tabular-nums"
          >
            {formatInr(kpis.totalSanctioned)}
          </p>
          <p className="mt-1 text-[11px] text-slate-500">
            Across {kpis.totalApprovedCount} approved children
          </p>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200/80 p-4 shadow-2xs">
          <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
            Total Disbursed (₹)
          </p>
          <div className="mt-1.5 flex items-center gap-2 flex-wrap">
            <p
              data-testid="kpi-total-disbursed"
              className="text-xl sm:text-2xl font-extrabold text-slate-900 tabular-nums"
            >
              {formatInr(kpis.totalDisbursed)}
            </p>
            <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-200 tabular-nums">
              {kpis.disbursedPercent}%
            </span>
          </div>
          <p className="mt-1 text-[11px] text-slate-500">Paid to date</p>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200/80 p-4 shadow-2xs">
          <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
            Remaining Balance (₹)
          </p>
          <p
            data-testid="kpi-remaining-balance"
            className="mt-1.5 text-xl sm:text-2xl font-extrabold text-slate-900 tabular-nums"
          >
            {formatInr(kpis.remainingBalance)}
          </p>
          <p className="mt-1 text-[11px] text-slate-500">
            {kpis.inProgressCount} in progress • {kpis.bankPendingCount} bank pending
          </p>
        </div>

        <div className="bg-white rounded-2xl border border-emerald-200/80 p-4 shadow-2xs">
          <p className="text-[11px] font-bold uppercase tracking-wider text-emerald-700">
            Ready to Pay
          </p>
          <p
            data-testid="kpi-ready-to-pay"
            className="mt-1.5 text-xl sm:text-2xl font-extrabold text-emerald-800 tabular-nums"
          >
            {kpis.readyToPayCount}
          </p>
          <p className="mt-1 text-[11px] text-slate-500">
            Bank-verified awaiting disbursement
          </p>
        </div>
      </div>

      {/* Filter Pills + Search */}
      <div className="bg-white rounded-2xl border border-slate-200/80 p-3.5 sm:p-4 shadow-2xs space-y-3">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="flex items-center gap-2 flex-wrap">
            {statusChips.map((chip) => {
              const isActive = statusFilter === chip.id;
              return (
                <button
                  key={chip.id}
                  type="button"
                  onClick={() => setStatusFilter(chip.id)}
                  data-testid={`finance-filter-${chip.id.toLowerCase()}`}
                  className={`inline-flex items-center gap-1.5 px-3 py-2 min-h-[40px] rounded-full text-xs font-bold transition-all cursor-pointer ${
                    isActive
                      ? 'bg-[#155AD1] text-white shadow-xs'
                      : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                  }`}
                >
                  <span>{chip.label}</span>
                  <span
                    className={`px-1.5 py-0.5 rounded-full text-[10px] font-bold tabular-nums ${
                      isActive
                        ? 'bg-white/20 text-white'
                        : 'bg-white text-slate-600 border border-slate-200'
                    }`}
                  >
                    {chip.count}
                  </span>
                </button>
              );
            })}

            <span className="hidden sm:inline-block h-5 w-px bg-slate-200 mx-1" aria-hidden="true" />

            {(['Monthly', 'Quarterly'] as const).map((cadence) => {
              const isActive = cadenceFilter === cadence;
              return (
                <button
                  key={cadence}
                  type="button"
                  onClick={() => setCadenceFilter(isActive ? 'ALL' : cadence)}
                  data-testid={`finance-cadence-${cadence.toLowerCase()}`}
                  className={`inline-flex items-center px-3 py-2 min-h-[40px] rounded-full text-xs font-bold transition-all cursor-pointer border ${
                    isActive
                      ? 'bg-sky-50 border-[#155AD1] text-[#07225E]'
                      : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  {cadence}
                </button>
              );
            })}
          </div>

          <div className="relative w-full lg:w-72 shrink-0">
            <Search className="h-4 w-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search Ref ID, child, district, state..."
              aria-label="Search finance ledger"
              data-testid="finance-search-input"
              className="w-full min-h-[44px] pl-9 pr-8 py-2 rounded-xl border border-slate-200 bg-slate-50/70 focus:bg-white text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#155AD1]/25 focus:border-[#155AD1]"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                aria-label="Clear search"
                className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 rounded-full text-slate-400 hover:text-slate-700 hover:bg-slate-200 cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Loading State */}
      {isLoading && rows.length === 0 ? (
        <div className="bg-white rounded-3xl border border-slate-200 p-8 text-center space-y-3">
          <div className="h-8 w-8 rounded-full border-2 border-[#155AD1] border-t-transparent animate-spin mx-auto" />
          <p className="text-xs font-semibold text-slate-500">
            Loading approved beneficiary disbursements ledger...
          </p>
        </div>
      ) : filteredRows.length === 0 ? (
        <div className="bg-white rounded-3xl border border-slate-200 p-8 text-center space-y-3">
          <div className="h-12 w-12 rounded-2xl bg-slate-100 text-slate-500 flex items-center justify-center mx-auto">
            <Wallet className="h-6 w-6" />
          </div>
          <p className="text-sm font-bold text-slate-900">
            No approved beneficiaries match the active finance filters
          </p>
          <p className="text-xs text-slate-500 max-w-md mx-auto">
            Only approved surveys appear in Program Finance &amp; Disbursements. Adjust your filters or clear search to view all {rows.length} approved children.
          </p>
          {(statusFilter !== 'ALL' || cadenceFilter !== 'ALL' || searchQuery) && (
            <button
              type="button"
              onClick={() => {
                setStatusFilter('ALL');
                setCadenceFilter('ALL');
                setSearchQuery('');
              }}
              className="inline-flex items-center gap-1.5 px-4 py-2 min-h-[44px] rounded-xl bg-slate-100 hover:bg-slate-200 text-xs font-bold text-slate-800 cursor-pointer"
            >
              Clear Filters
            </button>
          )}
        </div>
      ) : (
        <>
          {/* Desktop Table View */}
          <div className="hidden md:block bg-white rounded-3xl border border-slate-200/80 shadow-xs overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/80 text-[11px] font-extrabold uppercase tracking-wider text-slate-500">
                    <th className="py-3.5 px-4">Ref ID</th>
                    <th className="py-3.5 px-4">Child &amp; State</th>
                    <th className="py-3.5 px-4">Bank Status</th>
                    <th className="py-3.5 px-4">Cadence</th>
                    <th className="py-3.5 px-4 text-right">Required (₹)</th>
                    <th className="py-3.5 px-4 min-w-[140px]">Paid / Progress</th>
                    <th className="py-3.5 px-4 text-right">Balance (₹)</th>
                    <th className="py-3.5 px-4">Last Paid</th>
                    <th className="py-3.5 px-4 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {filteredRows.map((row) => (
                    <tr
                      key={row.submissionId}
                      data-testid={`finance-row-${row.submissionId}`}
                      onClick={() => onSelectChild(row)}
                      className="hover:bg-sky-50/40 transition-colors cursor-pointer group"
                    >
                      {/* REF ID */}
                      <td className="py-3.5 px-4 whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-50 border border-slate-200 font-mono text-[11px] font-bold text-[#07225E]">
                          <span>{row.uniqueId}</span>
                          <button
                            type="button"
                            onClick={(e) => handleCopyRefId(e, row.uniqueId)}
                            aria-label={`Copy Ref ID ${row.uniqueId}`}
                            className="p-0.5 rounded text-slate-400 hover:text-[#155AD1] cursor-pointer"
                            title="Copy Ref ID"
                          >
                            {copiedId === row.uniqueId ? (
                              <Check className="h-3 w-3 text-emerald-600" />
                            ) : (
                              <Copy className="h-3 w-3" />
                            )}
                          </button>
                        </div>
                      </td>

                      {/* CHILD & STATE */}
                      <td className="py-3.5 px-4">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onSelectChild(row);
                          }}
                          className="text-left font-bold text-slate-900 group-hover:text-[#155AD1] hover:underline cursor-pointer block"
                        >
                          {row.childName}
                        </button>
                        <div className="text-[11px] text-slate-500 mt-0.5 flex items-center gap-1.5 flex-wrap">
                          <span>
                            {row.district}, {row.state}
                          </span>
                          {row.requiredAmount === 0 && (
                            <span className="px-1.5 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200 text-[10px] font-bold">
                              ₹0 Grant — Set Plan
                            </span>
                          )}
                        </div>
                      </td>

                      {/* BANK STATUS */}
                      <td className="py-3.5 px-4 whitespace-nowrap">
                        {row.bankVerified ? (
                          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold bg-emerald-50 text-emerald-800 border border-emerald-200">
                            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 shrink-0" />
                            <span>Verified</span>
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold bg-amber-50 text-amber-800 border border-amber-200">
                            <AlertCircle className="h-3.5 w-3.5 text-amber-600 shrink-0" />
                            <span>Bank Pending</span>
                          </span>
                        )}
                      </td>

                      {/* CADENCE */}
                      <td className="py-3.5 px-4 whitespace-nowrap">
                        <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-slate-100 text-slate-700 border border-slate-200">
                          {row.cadence}
                        </span>
                      </td>

                      {/* REQUIRED (INR) */}
                      <td className="py-3.5 px-4 text-right whitespace-nowrap tabular-nums">
                        <span className="font-bold text-slate-900">
                          {formatInr(row.requiredAmount)}
                        </span>
                        {row.requiredAmountSource === 'ADMIN_OVERRIDE' && (
                          <span className="block text-[10px] font-semibold text-[#155AD1]">
                            Admin Override
                          </span>
                        )}
                      </td>

                      {/* PAID / PROGRESS */}
                      <td className="py-3.5 px-4 whitespace-nowrap tabular-nums">
                        <div className="flex items-center justify-between gap-2 text-[11px] mb-1">
                          <span className="font-bold text-slate-800">
                            {formatInr(row.totalPaid)}
                          </span>
                          <span className="font-semibold text-slate-500">
                            {row.progressPercent}%
                          </span>
                        </div>
                        <div className="h-1.5 w-full bg-slate-100 rounded-full overflow-hidden">
                          <div
                            className={`h-full rounded-full transition-all duration-300 ${
                              row.financeStatus === 'FULLY_PAID'
                                ? 'bg-emerald-500'
                                : 'bg-[#155AD1]'
                            }`}
                            style={{ width: `${Math.min(100, row.progressPercent)}%` }}
                          />
                        </div>
                      </td>

                      {/* BALANCE (INR) */}
                      <td className="py-3.5 px-4 text-right whitespace-nowrap tabular-nums font-bold text-slate-900">
                        {formatInr(row.remainingAmount)}
                      </td>

                      {/* LAST PAID */}
                      <td className="py-3.5 px-4 whitespace-nowrap text-slate-600 tabular-nums">
                        {formatIstDate(row.lastInstallmentDate)}
                      </td>

                      {/* ACTION */}
                      <td className="py-3.5 px-4 text-right whitespace-nowrap">
                        {row.bankVerified ? (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onSelectChild(row);
                            }}
                            data-testid={`open-ledger-${row.submissionId}`}
                            className="inline-flex items-center gap-1 px-3 py-1.5 min-h-[36px] rounded-xl bg-slate-900 hover:bg-[#07225E] text-white text-[11px] font-bold transition-colors cursor-pointer"
                          >
                            <IndianRupee className="h-3 w-3" />
                            <span>{permissions.canWrite ? 'Open Ledger' : 'View Ledger'}</span>
                          </button>
                        ) : (
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              disabled
                              title="Disbursements locked until bank details are verified — click child name to open plan/details"
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 min-h-[36px] rounded-xl bg-amber-50 text-amber-700 border border-amber-200 text-[11px] font-bold opacity-80 cursor-not-allowed"
                            >
                              <Lock className="h-3 w-3 shrink-0" />
                              <span>Awaiting Bank</span>
                            </button>
                          </div>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="px-4 py-3 border-t border-slate-100 bg-slate-50/50 text-xs text-slate-500 flex items-center justify-between">
              <span>
                Showing <strong className="text-slate-800">{filteredRows.length}</strong> of{' '}
                <strong className="text-slate-800">{rows.length}</strong> approved beneficiaries
              </span>
              <span className="text-[11px] text-slate-400">
                Click any child row to view or update disbursement plan &amp; installment timeline
              </span>
            </div>
          </div>

          {/* Mobile Stacked Cards (390px friendly) */}
          <div className="md:hidden space-y-3">
            {filteredRows.map((row) => (
              <div
                key={row.submissionId}
                data-testid={`finance-card-${row.submissionId}`}
                onClick={() => onSelectChild(row)}
                className="bg-white rounded-2xl border border-slate-200/90 p-4 shadow-2xs space-y-3 active:bg-sky-50/40 cursor-pointer"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-100 border border-slate-200 font-mono text-[11px] font-bold text-[#07225E]">
                        {row.uniqueId}
                      </span>
                      <button
                        type="button"
                        onClick={(e) => handleCopyRefId(e, row.uniqueId)}
                        aria-label={`Copy Ref ID ${row.uniqueId}`}
                        className="p-1.5 -m-1 rounded-lg text-slate-400 hover:text-[#155AD1] cursor-pointer"
                      >
                        {copiedId === row.uniqueId ? (
                          <Check className="h-3.5 w-3.5 text-emerald-600" />
                        ) : (
                          <Copy className="h-3.5 w-3.5" />
                        )}
                      </button>
                    </div>
                    <h3 className="text-sm font-extrabold text-slate-900 mt-1 truncate">
                      {row.childName}
                    </h3>
                    <p className="text-[11px] text-slate-500">
                      {row.district}, {row.state}
                    </p>
                  </div>

                  {row.bankVerified ? (
                    <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold bg-emerald-50 text-emerald-800 border border-emerald-200 shrink-0">
                      <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
                      <span>Verified</span>
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold bg-amber-50 text-amber-800 border border-amber-200 shrink-0">
                      <AlertCircle className="h-3.5 w-3.5 text-amber-600" />
                      <span>Bank Pending</span>
                    </span>
                  )}
                </div>

                {/* Amounts grid */}
                <div className="grid grid-cols-3 gap-2 pt-2 border-t border-slate-100 text-xs tabular-nums">
                  <div>
                    <span className="block text-[10px] font-bold uppercase text-slate-400">
                      Required
                    </span>
                    <span className="font-bold text-slate-900">{formatInr(row.requiredAmount)}</span>
                  </div>
                  <div>
                    <span className="block text-[10px] font-bold uppercase text-slate-400">
                      Paid
                    </span>
                    <span className="font-bold text-emerald-700">{formatInr(row.totalPaid)}</span>
                  </div>
                  <div>
                    <span className="block text-[10px] font-bold uppercase text-slate-400">
                      Balance
                    </span>
                    <span className="font-bold text-slate-900">{formatInr(row.remainingAmount)}</span>
                  </div>
                </div>

                <div className="space-y-1">
                  <div className="flex items-center justify-between text-[11px] text-slate-500 tabular-nums">
                    <span>
                      Cadence: <strong className="text-slate-700">{row.cadence}</strong>
                    </span>
                    <span>
                      Last paid: <strong className="text-slate-700">{formatIstDate(row.lastInstallmentDate)}</strong>
                    </span>
                  </div>
                  <div className="h-1.5 w-full bg-slate-100 rounded-full overflow-hidden">
                    <div
                      className={`h-full rounded-full ${
                        row.financeStatus === 'FULLY_PAID' ? 'bg-emerald-500' : 'bg-[#155AD1]'
                      }`}
                      style={{ width: `${Math.min(100, row.progressPercent)}%` }}
                    />
                  </div>
                </div>

                <div className="pt-1 flex items-center justify-between gap-2">
                  {row.requiredAmount === 0 ? (
                    <span className="text-[11px] font-bold text-amber-700">
                      ₹0 Grant — Tap card to set plan
                    </span>
                  ) : (
                    <span className="text-[11px] text-slate-500 tabular-nums">
                      {row.installmentCount} {row.installmentCount === 1 ? 'installment' : 'installments'}
                    </span>
                  )}

                  {row.bankVerified ? (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onSelectChild(row);
                      }}
                      className="min-h-[44px] px-4 py-2 rounded-xl bg-[#07225E] text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <IndianRupee className="h-3.5 w-3.5" />
                      <span>{permissions.canWrite ? 'Open Ledger' : 'View Ledger'}</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled
                      className="min-h-[44px] px-3.5 py-2 rounded-xl bg-amber-50 text-amber-700 border border-amber-200 text-xs font-bold inline-flex items-center gap-1.5 cursor-not-allowed"
                    >
                      <Lock className="h-3.5 w-3.5" />
                      <span>Awaiting Bank</span>
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </>
      )}
    </section>
  );
}
