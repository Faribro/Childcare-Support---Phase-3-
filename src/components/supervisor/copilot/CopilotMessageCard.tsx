'use client';

import React, { useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Copy,
  Check,
  Download,
  ExternalLink,
  Filter,
  Globe,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  ThumbsUp,
  ThumbsDown,
  AlertTriangle,
  CheckCircle2,
  ClipboardCheck,
  ArrowUpDown,
} from 'lucide-react';
import type {
  CopilotActionChip,
  CopilotChatMessage,
  CopilotProposedFieldDiff,
  CopilotRefChip,
  CopilotTableBlock,
} from '@/features/copilot/copilotTypes';

interface CopilotMessageCardProps {
  message: CopilotChatMessage;
  onRefChipClick: (chip: CopilotRefChip) => void;
  onActionChipClick: (chip: CopilotActionChip, msg: CopilotChatMessage) => void;
  onExportTable: (table: CopilotTableBlock, format: 'xlsx' | 'csv', msg: CopilotChatMessage) => void;
  onRegenerate?: (msg: CopilotChatMessage) => void;
  onFeedback?: (msgId: string, feedback: 'up' | 'down') => void;
  onToggleDiffDecision?: (msgId: string, field: string, accept: boolean) => void;
}

function renderFormattedLine(line: string, key: number) {
  const parts = line.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return (
    <span key={key}>
      {parts.map((part, idx) => {
        if (part.startsWith('**') && part.endsWith('**')) {
          return (
            <strong key={idx} className="font-bold text-slate-900">
              {part.slice(2, -2)}
            </strong>
          );
        }
        if (part.startsWith('`') && part.endsWith('`')) {
          return (
            <code
              key={idx}
              className="rounded bg-slate-100 px-1 py-0.5 font-mono text-[11px] text-[#093282]"
            >
              {part.slice(1, -1)}
            </code>
          );
        }
        return <React.Fragment key={idx}>{part}</React.Fragment>;
      })}
    </span>
  );
}

function SafeRichText({ text }: { text?: string }) {
  const lines = String(text ?? '').split('\n');
  return (
    <div className="space-y-1.5 text-[13px] leading-relaxed text-slate-700">
      {lines.map((line, i) => {
        const trimmed = line.trim();
        if (!trimmed) return <div key={i} className="h-1" />;
        if (trimmed === '---') return <hr key={i} className="border-slate-200 my-2" />;
        if (trimmed.startsWith('- ')) {
          return (
            <div key={i} className="flex items-start gap-2 pl-1">
              <span className="mt-2 h-1.5 w-1.5 rounded-full bg-[#155AD1] shrink-0" />
              <div>{renderFormattedLine(trimmed.slice(2), i)}</div>
            </div>
          );
        }
        return <p key={i}>{renderFormattedLine(trimmed, i)}</p>;
      })}
    </div>
  );
}

function SortableCopilotTable({
  table,
  onExport,
}: {
  table: CopilotTableBlock;
  onExport: (format: 'xlsx' | 'csv') => void;
}) {
  const [sortCol, setSortCol] = useState<string | null>(null);
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');

  const sortedRows = useMemo(() => {
    if (!sortCol) return table.rows;
    return [...table.rows].sort((a, b) => {
      const va = a[sortCol] ?? '';
      const vb = b[sortCol] ?? '';
      const na = typeof va === 'number' ? va : Number(va);
      const nb = typeof vb === 'number' ? vb : Number(vb);
      const mod = sortDir === 'asc' ? 1 : -1;
      if (!Number.isNaN(na) && !Number.isNaN(nb) && va !== '' && vb !== '') {
        return (na - nb) * mod;
      }
      return String(va).localeCompare(String(vb)) * mod;
    });
  }, [table.rows, sortCol, sortDir]);

  const toggleSort = (colKey: string) => {
    if (sortCol === colKey) {
      setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortCol(colKey);
      setSortDir('asc');
    }
  };

  return (
    <div className="rounded-2xl border border-sky-100 bg-white overflow-hidden shadow-2xs">
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 bg-[#F4F8FF] border-b border-sky-100">
        <span className="text-[11px] font-bold uppercase tracking-wide text-[#093282]">
          {table.title} ({table.rows.length})
        </span>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => onExport('xlsx')}
            className="inline-flex items-center gap-1 rounded-full bg-[#155AD1] hover:bg-[#093282] px-2.5 py-1 text-[10px] font-bold text-white transition-colors cursor-pointer"
          >
            <Download className="h-3 w-3" />
            <span>Excel</span>
          </button>
          <button
            type="button"
            onClick={() => onExport('csv')}
            className="inline-flex items-center gap-1 rounded-full border border-slate-200 bg-white hover:bg-slate-50 px-2.5 py-1 text-[10px] font-bold text-slate-700 transition-colors cursor-pointer"
          >
            <Download className="h-3 w-3" />
            <span>CSV</span>
          </button>
        </div>
      </div>

      <div className="overflow-x-auto max-h-60">
        <table className="w-full text-left text-[11px] border-collapse">
          <thead className="sticky top-0 bg-slate-50 border-b border-slate-200 text-[10px] font-bold uppercase text-slate-500">
            <tr>
              {table.columns.map((col) => (
                <th
                  key={col.key}
                  className={`py-2 px-2.5 whitespace-nowrap ${col.align === 'right' ? 'text-right' : 'text-left'}`}
                >
                  <button
                    type="button"
                    onClick={() => toggleSort(col.key)}
                    className="inline-flex items-center gap-1 hover:text-[#155AD1] cursor-pointer"
                  >
                    <span>{col.label}</span>
                    <ArrowUpDown className="h-2.5 w-2.5 opacity-60" />
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {sortedRows.map((row, rIdx) => (
              <tr key={rIdx} className="hover:bg-sky-50/40">
                {table.columns.map((col) => (
                  <td
                    key={col.key}
                    className={`py-1.5 px-2.5 text-slate-700 ${
                      col.align === 'right' ? 'text-right font-mono tabular-nums' : 'text-left'
                    }`}
                  >
                    {col.key.toLowerCase().includes('grant') && typeof row[col.key] === 'number'
                      ? `₹${Number(row[col.key]).toLocaleString('en-IN')}`
                      : String(row[col.key] ?? '—')}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function CopilotMessageCard({
  message,
  onRefChipClick,
  onActionChipClick,
  onExportTable,
  onRegenerate,
  onFeedback,
  onToggleDiffDecision,
}: CopilotMessageCardProps) {
  const [thinkingOpen, setThinkingOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [humanConfirmedTasks, setHumanConfirmedTasks] = useState(false);

  if (message.role === 'user') {
    return (
      <div className="flex justify-end">
        <div className="max-w-[85%] rounded-2xl rounded-br-sm bg-gradient-to-br from-[#155AD1] to-[#093282] px-4 py-2.5 text-[13px] font-medium text-white shadow-xs">
          {message.content}
        </div>
      </div>
    );
  }

  const handleCopy = () => {
    navigator.clipboard?.writeText(message.content).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };

  return (
    <div className="flex flex-col gap-2.5 rounded-2xl border border-slate-200/90 bg-white p-3.5 shadow-2xs">
      {/* Assistant Header + Thinking Transparency Pill */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex items-center gap-1.5 text-[11px] font-bold text-[#093282]">
          <Sparkles className="h-3.5 w-3.5 text-indigo-600" />
          <span>Childcare Intelligence</span>
          <span
            className={`rounded-full px-2 py-0.5 text-[10px] font-semibold border ${
              message.engine === 'offline_deterministic'
                ? 'bg-amber-50 text-amber-800 border-amber-200'
                : 'bg-emerald-50 text-emerald-800 border-emerald-200'
            }`}
          >
            {message.engine === 'air_gapped_adk'
              ? 'Local ADK + Ollama'
              : message.engine === 'air_gapped_ollama'
                ? 'Local Ollama'
                : 'Offline Deterministic'}
          </span>
        </div>

        {message.thinkingSteps && message.thinkingSteps.length > 0 && (
          <button
            type="button"
            onClick={() => setThinkingOpen((v) => !v)}
            className="inline-flex items-center gap-1 rounded-full border border-slate-200 bg-slate-50 hover:bg-sky-50 px-2.5 py-0.5 text-[10px] font-semibold text-slate-600 cursor-pointer"
          >
            {thinkingOpen ? (
              <ChevronDown className="h-3 w-3" />
            ) : (
              <ChevronRight className="h-3 w-3" />
            )}
            <span>
              Thinking &amp; Tool Calls ({message.thinkingSteps.length})
            </span>
          </button>
        )}
      </div>

      {thinkingOpen && message.thinkingSteps && (
        <div className="rounded-xl border border-indigo-100 bg-indigo-50/40 p-2.5 space-y-1.5">
          {message.thinkingSteps.map((step) => (
            <div key={step.id} className="flex items-start justify-between gap-2 text-[11px]">
              <div className="text-slate-700">
                <span className="font-mono font-bold text-indigo-800">{step.toolName}</span>{' '}
                — {step.summary}
              </div>
              <span className="font-mono text-[10px] text-slate-400 shrink-0">
                {step.durationMs}ms
              </span>
            </div>
          ))}
        </div>
      )}

      {/* Main Assistant Summary */}
      <SafeRichText text={message.content} />

      {/* KPI Metric Strip Cards */}
      {message.kpis && message.kpis.length > 0 && (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          {message.kpis.map((kpi) => {
            const toneClass =
              kpi.tone === 'rose'
                ? 'border-rose-200 bg-rose-50/60 text-rose-900'
                : kpi.tone === 'amber'
                  ? 'border-amber-200 bg-amber-50/60 text-amber-900'
                  : kpi.tone === 'emerald'
                    ? 'border-emerald-200 bg-emerald-50/60 text-emerald-900'
                    : kpi.tone === 'indigo'
                      ? 'border-indigo-200 bg-indigo-50/60 text-indigo-900'
                      : 'border-slate-200 bg-slate-50 text-slate-900';
            return (
              <div key={kpi.id} className={`rounded-xl border p-2.5 ${toneClass}`}>
                <div className="text-[10px] font-semibold uppercase tracking-wide opacity-80">
                  {kpi.label}
                </div>
                <div className="mt-0.5 text-base font-extrabold tabular-nums">{kpi.value}</div>
                {kpi.sublabel && (
                  <div className="mt-0.5 text-[10px] opacity-80 truncate" title={kpi.sublabel}>
                    {kpi.sublabel}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Proposed Field Diffs (Human-in-the-loop Intake Extractor) */}
      {message.proposedDiffs && message.proposedDiffs.length > 0 && (
        <div className="rounded-xl border border-amber-200 bg-amber-50/50 p-3 space-y-2">
          <div className="flex items-center gap-1.5 text-[11px] font-bold text-amber-900">
            <ShieldCheck className="h-3.5 w-3.5 text-amber-700" />
            <span>Proposed Field Updates (Requires Human Confirmation)</span>
          </div>
          <div className="space-y-1.5">
            {message.proposedDiffs.map((diff: CopilotProposedFieldDiff) => (
              <div
                key={diff.field}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-200/70 bg-white px-2.5 py-1.5 text-[11px]"
              >
                <div>
                  <span className="font-semibold text-slate-800">{diff.label}:</span>{' '}
                  <span className="font-mono font-bold text-indigo-800">
                    {String(diff.proposedValue)}
                  </span>
                </div>
                {onToggleDiffDecision && (
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => onToggleDiffDecision(message.id, diff.field, true)}
                      className={`px-2 py-0.5 rounded text-[10px] font-bold cursor-pointer ${
                        diff.accepted
                          ? 'bg-emerald-600 text-white'
                          : 'bg-emerald-50 text-emerald-800 border border-emerald-200 hover:bg-emerald-100'
                      }`}
                    >
                      {diff.accepted ? 'Accepted' : 'Accept'}
                    </button>
                    <button
                      type="button"
                      onClick={() => onToggleDiffDecision(message.id, diff.field, false)}
                      className={`px-2 py-0.5 rounded text-[10px] font-bold cursor-pointer ${
                        diff.rejected
                          ? 'bg-rose-600 text-white'
                          : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                      }`}
                    >
                      {diff.rejected ? 'Rejected' : 'Reject'}
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
          <p className="text-[10px] text-amber-800 font-medium">
            Governance Guard: `Review Confirmed` and `Approved Alliance India` always remain locked to manual verification.
          </p>
        </div>
      )}

      {/* Sortable Data Tables */}
      {message.tables &&
        message.tables.map((table) => (
          <SortableCopilotTable
            key={table.id}
            table={table}
            onExport={(fmt) => onExportTable(table, fmt, message)}
          />
        ))}

      {/* Clickable Beneficiary REF ID Chips */}
      {message.refChips && message.refChips.length > 0 && (
        <div className="space-y-1.5">
          <div className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
            Click Reference ID to Inspect Record Modal
          </div>
          <div className="flex flex-wrap gap-1.5">
            {message.refChips.map((chip) => (
              <button
                key={chip.id}
                type="button"
                onClick={() => onRefChipClick(chip)}
                data-testid={`copilot-ref-chip-${chip.artNumber}`}
                className="inline-flex items-center gap-1.5 rounded-full border border-sky-200 bg-sky-50 hover:bg-sky-100 px-2.5 py-1 text-[11px] font-semibold text-[#093282] transition-colors cursor-pointer"
                title={`Open ${chip.childName} (${chip.district}, ${chip.state})`}
              >
                <span className="font-mono font-bold">{chip.artNumber}</span>
                <span className="text-slate-600 truncate max-w-[110px]">{chip.childName}</span>
                <ExternalLink className="h-3 w-3 text-[#155AD1]" />
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Action Chips Controlling the Live UI */}
      {message.actionChips && message.actionChips.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 pt-1">
          {message.actionChips.map((chip, idx) => {
            if (chip.type === 'apply_filters') {
              return (
                <button
                  key={idx}
                  type="button"
                  onClick={() => onActionChipClick(chip, message)}
                  className="inline-flex items-center gap-1.5 rounded-full bg-indigo-600 hover:bg-indigo-700 px-3 py-1.5 text-[11px] font-bold text-white shadow-2xs transition-colors cursor-pointer"
                >
                  <Filter className="h-3 w-3" />
                  <span>{chip.label}</span>
                </button>
              );
            }
            if (chip.type === 'view_gis') {
              return (
                <button
                  key={idx}
                  type="button"
                  onClick={() => onActionChipClick(chip, message)}
                  className="inline-flex items-center gap-1.5 rounded-full border border-sky-300 bg-sky-50 hover:bg-sky-100 px-3 py-1.5 text-[11px] font-bold text-[#093282] transition-colors cursor-pointer"
                >
                  <Globe className="h-3 w-3 text-[#155AD1]" />
                  <span>{chip.label}</span>
                </button>
              );
            }
            if (chip.type === 'generate_tasks') {
              return (
                <button
                  key={idx}
                  type="button"
                  onClick={() => {
                    setHumanConfirmedTasks(true);
                    onActionChipClick(chip, message);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-full border border-emerald-300 bg-emerald-50 hover:bg-emerald-100 px-3 py-1.5 text-[11px] font-bold text-emerald-900 transition-colors cursor-pointer"
                >
                  <ClipboardCheck className="h-3 w-3 text-emerald-700" />
                  <span>{humanConfirmedTasks ? 'Tasks Staged for CSC Review' : chip.label}</span>
                </button>
              );
            }
            return (
              <button
                key={idx}
                type="button"
                onClick={() => onActionChipClick(chip, message)}
                className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-white hover:bg-slate-50 px-3 py-1.5 text-[11px] font-bold text-slate-700 transition-colors cursor-pointer"
              >
                <Download className="h-3 w-3 text-slate-500" />
                <span>{chip.label}</span>
              </button>
            );
          })}
        </div>
      )}

      {message.validationIssues && message.validationIssues.length > 0 && (
        <div className="rounded-xl border border-amber-200/80 bg-amber-50/40 p-2.5 space-y-1">
          <div className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wide text-amber-900">
            <AlertTriangle className="h-3 w-3 text-amber-600" />
            <span>Top Completeness / KYC Checklist ({message.validationIssues.length})</span>
          </div>
          {message.validationIssues.slice(0, 5).map((issue, idx) => (
            <div key={idx} className="text-[11px] text-slate-700 flex items-center gap-1.5">
              <CheckCircle2 className="h-3 w-3 text-amber-600 shrink-0" />
              <span>
                <strong className="font-mono">{issue.refId}</strong> ({issue.field}): {issue.message}
              </span>
            </div>
          ))}
        </div>
      )}

      {/* Footer Utility Actions */}
      <div className="pt-1.5 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleCopy}
            className="inline-flex items-center gap-1 hover:text-slate-900 cursor-pointer"
          >
            {copied ? <Check className="h-3 w-3 text-emerald-600" /> : <Copy className="h-3 w-3" />}
            <span>{copied ? 'Copied' : 'Copy'}</span>
          </button>
          <button
            type="button"
            onClick={() => onExportTable(message.tables?.[0] || { id: 'export', title: 'Copilot Export', columns: [], rows: [] }, 'xlsx', message)}
            className="inline-flex items-center gap-1 hover:text-[#155AD1] cursor-pointer"
          >
            <Download className="h-3 w-3" />
            <span>Export Answer</span>
          </button>
          {onRegenerate && (
            <button
              type="button"
              onClick={() => onRegenerate(message)}
              className="inline-flex items-center gap-1 hover:text-slate-900 cursor-pointer"
            >
              <RefreshCw className="h-3 w-3" />
              <span>Regenerate</span>
            </button>
          )}
        </div>

        {onFeedback && (
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              aria-label="Thumbs up"
              onClick={() => onFeedback(message.id, 'up')}
              className={`p-1 rounded hover:bg-slate-100 cursor-pointer ${
                message.feedback === 'up' ? 'text-emerald-600 bg-emerald-50' : ''
              }`}
            >
              <ThumbsUp className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              aria-label="Thumbs down"
              onClick={() => onFeedback(message.id, 'down')}
              className={`p-1 rounded hover:bg-slate-100 cursor-pointer ${
                message.feedback === 'down' ? 'text-rose-600 bg-rose-50' : ''
              }`}
            >
              <ThumbsDown className="h-3.5 w-3.5" />
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
