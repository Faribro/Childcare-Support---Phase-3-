'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  Sparkles,
  X,
  Maximize2,
  Minimize2,
  PanelLeft,
  Plus,
  Pin,
  Trash2,
  MessageSquare,
  ShieldCheck,
  Loader2,
  WifiOff,
  CheckCircle2,
  Download,
} from 'lucide-react';
import type { SupervisorBeneficiaryRow } from '@/hooks/useSupervisorData';
import type { EvaluationUser } from '@/lib/auth/evaluationAccess';
import type { LinelistColumnFilters } from '@/components/supervisor/linelistFilterUtils';
import {
  listCopilotThreadsForUser,
  saveCopilotThread,
  deleteCopilotThread,
} from '@/lib/db/dexieDb';
import {
  buildActiveScopePillText,
  buildContextStarterChips,
  executeDeterministicCopilot,
} from '@/features/copilot/copilotOrchestrator';
import {
  buildCsvFromTableOrRows,
  buildOfflineXlsxBytes,
  triggerBrowserBlobDownload,
} from '@/features/copilot/clientWorkbookExport';
import type {
  CopilotActionChip,
  CopilotChatMessage,
  CopilotEngineStatus,
  CopilotFilterPatch,
  CopilotFollowUpTask,
  CopilotMode,
  CopilotRefChip,
  CopilotTableBlock,
  CopilotThinkingStep,
  CopilotThread,
  CopilotWorklistTab,
} from '@/features/copilot/copilotTypes';
import { sanitizeCopilotText } from '@/lib/security/piiRedactor';
import { CopilotComposer } from './CopilotComposer';
import { CopilotMessageCard } from './CopilotMessageCard';

interface CopilotDrawerProps {
  isOpen: boolean;
  layoutMode: 'split' | 'expanded';
  onToggleLayoutMode: () => void;
  onClose: () => void;
  authorizedRows: SupervisorBeneficiaryRow[];
  filteredRows: SupervisorBeneficiaryRow[];
  user: EvaluationUser | null;
  activeFiltersSummary: {
    searchTerm: string;
    worklistTab: CopilotWorklistTab;
    missingDocFilter: string | null;
    grantMinInr?: number | null;
    grantMaxInr?: number | null;
    columnFilters: LinelistColumnFilters;
  };
  engineStatus: CopilotEngineStatus;
  onEngineStatusChange?: (status: CopilotEngineStatus) => void;
  onApplyFilters: (patch: CopilotFilterPatch) => void;
  onInspectRefChip: (chip: CopilotRefChip) => void;
  onToast: (message: string) => void;
}

const ENGINE_BADGE: Record<
  CopilotEngineStatus,
  { label: string; dotClass: string; pillClass: string }
> = {
  air_gapped_adk: {
    label: 'Air-Gapped ADK + Ollama Online',
    dotClass: 'bg-emerald-500',
    pillClass: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  },
  air_gapped_ollama: {
    label: 'Local Ollama Online',
    dotClass: 'bg-emerald-500',
    pillClass: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  },
  offline_deterministic: {
    label: 'Offline Deterministic Mode',
    dotClass: 'bg-amber-500',
    pillClass: 'bg-amber-50 text-amber-800 border-amber-200',
  },
};

function createEmptyThread(userId: string, scopeSignature: string): CopilotThread {
  const now = new Date().toISOString();
  return {
    threadId: `thr_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    userId,
    scopeSignature,
    title: 'New Intelligence Session',
    pinned: false,
    messages: [],
    createdAt: now,
    updatedAt: now,
  };
}

function deriveThreadTitle(messages: CopilotChatMessage[]): string {
  const firstUser = messages.find((m) => m.role === 'user');
  if (!firstUser) return 'New Intelligence Session';
  const cleaned = sanitizeCopilotText(firstUser.content).trim();
  return cleaned.length > 44 ? `${cleaned.slice(0, 41)}...` : cleaned;
}

export function CopilotDrawer({
  isOpen,
  layoutMode,
  onToggleLayoutMode,
  onClose,
  authorizedRows,
  filteredRows,
  user,
  activeFiltersSummary,
  engineStatus,
  onEngineStatusChange,
  onApplyFilters,
  onInspectRefChip,
  onToast,
}: CopilotDrawerProps) {
  const router = useRouter();
  const userId = user?.userId || 'supervisor_session';
  const scopeSignature = `${user?.role || 'SUPERVISOR'}:${(user?.allowedStates || ['ALL']).join(',')}`;

  const [splitWidth, setSplitWidth] = useState<number>(472);
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(layoutMode === 'expanded');
  const [threads, setThreads] = useState<CopilotThread[]>([]);
  const [activeThread, setActiveThread] = useState<CopilotThread>(() =>
    createEmptyThread(userId, scopeSignature)
  );
  const [composerValue, setComposerValue] = useState('');
  const [mode, setMode] = useState<CopilotMode>('auto');
  const [isGenerating, setIsGenerating] = useState(false);
  const [streamingSteps, setStreamingSteps] = useState<CopilotThinkingStep[]>([]);
  const [streamingText, setStreamingText] = useState('');
  const [confirmedTicketsCount, setConfirmedTicketsCount] = useState<number>(0);

  const abortControllerRef = useRef<AbortController | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const resizingRef = useRef(false);

  // Sync sidebar open state when switching to expanded mode
  useEffect(() => {
    setSidebarOpen(layoutMode === 'expanded');
  }, [layoutMode]);

  // Load persisted threads from IndexedDB safely
  useEffect(() => {
    let active = true;
    listCopilotThreadsForUser(userId, scopeSignature)
      .then((loaded) => {
        if (!active) return;
        const typedThreads = loaded as CopilotThread[];
        setThreads(typedThreads);
        setActiveThread((prev) => {
          if (prev.messages.length > 0 && prev.userId === userId && prev.scopeSignature === scopeSignature) {
            return prev;
          }
          return typedThreads[0] ?? createEmptyThread(userId, scopeSignature);
        });
      })
      .catch(() => {
        if (!active) return;
        setThreads([]);
      });
    return () => {
      active = false;
    };
  }, [userId, scopeSignature]);

  // Probe engine health when drawer opens
  useEffect(() => {
    if (!isOpen) return;
    let active = true;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      onEngineStatusChange?.('offline_deterministic');
      return;
    }
    fetch('/api/supervisor/chat', { method: 'GET', cache: 'no-store' })
      .then(async (res) => {
        if (!active) return;
        if (!res.ok) {
          onEngineStatusChange?.('offline_deterministic');
          return;
        }
        const json = await res.json().catch(() => null);
        const status = json?.data?.engineStatus as CopilotEngineStatus | undefined;
        if (status) {
          onEngineStatusChange?.(status);
        }
      })
      .catch(() => {
        if (active) onEngineStatusChange?.('offline_deterministic');
      });
    return () => {
      active = false;
    };
  }, [isOpen, onEngineStatusChange]);

  // Scroll to bottom when messages or streaming text change
  useEffect(() => {
    if (!isOpen) return;
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [activeThread.messages.length, streamingText, isGenerating, isOpen]);

  // Pointer drag resizing in desktop split mode
  useEffect(() => {
    const handleMouseMove = (e: MouseEvent) => {
      if (!resizingRef.current) return;
      const nextWidth = Math.min(540, Math.max(440, window.innerWidth - e.clientX - 20));
      setSplitWidth(nextWidth);
    };
    const handleMouseUp = () => {
      resizingRef.current = false;
    };
    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp);
    return () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
    };
  }, []);

  const persistThread = useCallback(
    async (threadToSave: CopilotThread) => {
      setActiveThread(threadToSave);
      setThreads((prev) => {
        const others = prev.filter((t) => t.threadId !== threadToSave.threadId);
        return [threadToSave, ...others].sort((a, b) => {
          if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
          return b.updatedAt.localeCompare(a.updatedAt);
        });
      });
      try {
        await saveCopilotThread(threadToSave);
      } catch {
        // Ignore IDB unavailability in private browsing or test runners
      }
    },
    []
  );

  const scopePillText = useMemo(
    () => buildActiveScopePillText(authorizedRows, filteredRows, user),
    [authorizedRows, filteredRows, user]
  );

  const starterChips = useMemo(
    () => buildContextStarterChips(authorizedRows, filteredRows, scopePillText),
    [authorizedRows, filteredRows, scopePillText]
  );

  const handleNewChat = useCallback(() => {
    abortControllerRef.current?.abort();
    setIsGenerating(false);
    setStreamingSteps([]);
    setStreamingText('');
    setActiveThread(createEmptyThread(userId, scopeSignature));
  }, [userId, scopeSignature]);

  const handleTogglePin = useCallback(
    async (thread: CopilotThread, e: React.MouseEvent) => {
      e.stopPropagation();
      const updated: CopilotThread = {
        ...thread,
        pinned: !thread.pinned,
        updatedAt: new Date().toISOString(),
      };
      await persistThread(updated);
    },
    [persistThread]
  );

  const handleDeleteThread = useCallback(
    async (threadId: string, e: React.MouseEvent) => {
      e.stopPropagation();
      setThreads((prev) => prev.filter((t) => t.threadId !== threadId));
      if (activeThread.threadId === threadId) {
        setActiveThread(createEmptyThread(userId, scopeSignature));
      }
      try {
        await deleteCopilotThread(threadId, userId);
      } catch {
        // Ignore IDB errors
      }
    },
    [activeThread.threadId, scopeSignature, userId]
  );

  const runOfflineFallback = useCallback(
    (queryText: string, modeArg: CopilotMode, attachedNotes?: string): CopilotChatMessage => {
      onEngineStatusChange?.('offline_deterministic');
      return executeDeterministicCopilot({
        query: queryText,
        mode: modeArg,
        authorizedRows,
        filteredRows,
        user,
        activeScopeLabel: scopePillText,
        engineStatus: 'offline_deterministic',
        attachedNotes,
      });
    },
    [authorizedRows, filteredRows, onEngineStatusChange, scopePillText, user]
  );

  const submitQuery = useCallback(
    async (queryInput?: string, attachedNotes?: string, modeOverride?: CopilotMode) => {
      const effectiveQuery = sanitizeCopilotText((queryInput ?? composerValue).trim());
      if (!effectiveQuery || isGenerating) return;

      const activeMode = modeOverride || mode;
      if (modeOverride && modeOverride !== mode) {
        setMode(modeOverride);
      }

      const now = new Date().toISOString();
      const userMsg: CopilotChatMessage = {
        id: `usr_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        role: 'user',
        content: effectiveQuery,
        timestamp: now,
        mode: activeMode,
      };

      const draftMessages = [...activeThread.messages, userMsg];
      const baseThread: CopilotThread = {
        ...activeThread,
        title: deriveThreadTitle(draftMessages),
        messages: draftMessages,
        updatedAt: now,
      };
      await persistThread(baseThread);
      if (!queryInput) {
        setComposerValue('');
      }

      setIsGenerating(true);
      setStreamingSteps([]);
      setStreamingText('');

      const controller = new AbortController();
      abortControllerRef.current = controller;

      try {
        const isOfflineEnv =
          activeMode === 'offline' ||
          (typeof navigator !== 'undefined' && navigator.onLine === false);

        if (isOfflineEnv) {
          const offlineReply = runOfflineFallback(effectiveQuery, activeMode, attachedNotes);
          const completedThread: CopilotThread = {
            ...baseThread,
            messages: [...draftMessages, offlineReply],
            updatedAt: new Date().toISOString(),
          };
          await persistThread(completedThread);
          return;
        }

        const res = await fetch('/api/supervisor/chat', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'text/event-stream',
          },
          body: JSON.stringify({
            query: effectiveQuery,
            mode: activeMode,
            attachedNotes: attachedNotes?.trim() ? sanitizeCopilotText(attachedNotes) : undefined,
            activeScopeLabel: scopePillText,
            stream: true,
            activeFilters: {
              searchTerm: activeFiltersSummary.searchTerm,
              worklistTab: activeFiltersSummary.worklistTab,
              missingDocFilter: activeFiltersSummary.missingDocFilter,
              grantMinInr: activeFiltersSummary.grantMinInr ?? null,
              grantMaxInr: activeFiltersSummary.grantMaxInr ?? null,
              columnFilters: activeFiltersSummary.columnFilters,
            },
          }),
          signal: controller.signal,
        });

        if (!res.ok) {
          if (res.status === 401 || res.status === 403) {
            const errJson = await res.json().catch(() => null);
            const deniedMsg: CopilotChatMessage = {
              id: `asst_${Date.now()}`,
              role: 'assistant',
              timestamp: new Date().toISOString(),
              mode: activeMode,
              engine: 'offline_deterministic',
              content:
                errJson?.message ||
                'Your supervisor session has expired or lacks access to this cohort. Please sign in again.',
            };
            await persistThread({
              ...baseThread,
              messages: [...draftMessages, deniedMsg],
              updatedAt: new Date().toISOString(),
            });
            return;
          }

          // Any other server/gateway unavailability falls back smoothly to client deterministic engine
          const fallbackMsg = runOfflineFallback(effectiveQuery, activeMode, attachedNotes);
          await persistThread({
            ...baseThread,
            messages: [...draftMessages, fallbackMsg],
            updatedAt: new Date().toISOString(),
          });
          return;
        }

        const contentType = res.headers.get('content-type') || '';
        let finalAssistantMsg: CopilotChatMessage | null = null;

        if (contentType.includes('text/event-stream') && res.body) {
          const reader = res.body.getReader();
          const decoder = new TextDecoder();
          let buffer = '';
          let eventType = 'message';
          let dataBuffer = '';

          const flushEvent = () => {
            if (!dataBuffer) return;
            try {
              const payload = JSON.parse(dataBuffer);
              if (eventType === 'thinking') {
                setStreamingSteps((prev) => [...prev, payload as CopilotThinkingStep]);
              } else if (eventType === 'delta' && typeof payload?.text === 'string') {
                setStreamingText((prev) => prev + payload.text);
              } else if (eventType === 'final' && payload?.data) {
                finalAssistantMsg = payload.data as CopilotChatMessage;
              }
            } catch {
              // Ignore malformed partial frame
            }
            eventType = 'message';
            dataBuffer = '';
          };

          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            const lines = buffer.split(/\r?\n/);
            buffer = lines.pop() ?? '';

            for (const line of lines) {
              if (!line.trim()) {
                flushEvent();
              } else if (line.startsWith('event:')) {
                eventType = line.slice(6).trim();
              } else if (line.startsWith('data:')) {
                dataBuffer += line.slice(5).trim();
              }
            }
          }
          flushEvent();
        } else {
          const json = await res.json().catch(() => null);
          if (json?.data && typeof json.data.content === 'string') {
            finalAssistantMsg = json.data as CopilotChatMessage;
          }
        }

        const resolvedMsg =
          finalAssistantMsg ?? runOfflineFallback(effectiveQuery, activeMode, attachedNotes);
        if (resolvedMsg.engine) {
          onEngineStatusChange?.(resolvedMsg.engine);
        }

        await persistThread({
          ...baseThread,
          messages: [...draftMessages, resolvedMsg],
          updatedAt: new Date().toISOString(),
        });
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') {
          return;
        }
        const fallbackMsg = runOfflineFallback(effectiveQuery, activeMode, attachedNotes);
        await persistThread({
          ...baseThread,
          messages: [...draftMessages, fallbackMsg],
          updatedAt: new Date().toISOString(),
        });
      } finally {
        setIsGenerating(false);
        setStreamingSteps([]);
        setStreamingText('');
        abortControllerRef.current = null;
      }
    },
    [
      activeFiltersSummary,
      activeThread,
      composerValue,
      isGenerating,
      mode,
      onEngineStatusChange,
      persistThread,
      runOfflineFallback,
      scopePillText,
    ]
  );

  const handleStop = useCallback(() => {
    abortControllerRef.current?.abort();
    setIsGenerating(false);
    setStreamingSteps([]);
    setStreamingText('');
  }, []);

  const handleExportWorkbook = useCallback(
    async (format: 'xlsx' | 'csv', msg?: CopilotChatMessage, specificTable?: CopilotTableBlock) => {
      const dateStr = new Date().toISOString().split('T')[0];

      if (specificTable) {
        if (format === 'csv') {
          const csv = buildCsvFromTableOrRows(specificTable, filteredRows);
          triggerBrowserBlobDownload(
            new Blob([csv], { type: 'text/csv;charset=utf-8;' }),
            `Copilot_${specificTable.id}_${dateStr}.csv`
          );
          onToast(`Downloaded CSV table (${specificTable.rows.length} rows).`);
          return;
        }
        const bytes = buildOfflineXlsxBytes(specificTable);
        triggerBrowserBlobDownload(
          new Blob([new Uint8Array(bytes).buffer], {
            type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          }),
          `Copilot_${specificTable.id}_${dateStr}.xlsx`
        );
        onToast(`Downloaded Excel workbook (${specificTable.rows.length} rows).`);
        return;
      }

      if (format === 'csv') {
        const firstTable = msg?.tables?.[0];
        const csv = buildCsvFromTableOrRows(firstTable, filteredRows);
        triggerBrowserBlobDownload(
          new Blob([csv], { type: 'text/csv;charset=utf-8;' }),
          `Childcare_Copilot_Linelist_${dateStr}.csv`
        );
        onToast(`Exported ${filteredRows.length} scoped records to CSV.`);
        return;
      }

      // Full .xlsx generation: prefer server LinelistExcelGenerator (26-Q + multi-sheet), fall back cleanly offline
      const isOnline = typeof navigator === 'undefined' || navigator.onLine !== false;
      if (isOnline) {
        try {
          const res = await fetch('/api/supervisor/chat/export', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              datasetIds: msg?.exportDatasetIds || filteredRows.map((r) => r.id),
              scopeLabel: scopePillText,
              include26QSummary: true,
            }),
          });
          if (res.ok) {
            const blob = await res.blob();
            triggerBrowserBlobDownload(
              blob,
              `Childcare_Leadership_Brief_${dateStr}.xlsx`
            );
            onToast(`Generated Excel workbook (.xlsx) for ${filteredRows.length} scoped records.`);
            return;
          }
        } catch {
          // Fall through cleanly to offline PKZIP .xlsx export
        }
      }

      const fallbackTable: CopilotTableBlock = msg?.tables?.[0] ?? {
        id: 'scoped_linelist',
        title: 'Scoped Beneficiary Cohort',
        columns: [
          { key: 'artNumber', label: 'Ref ID' },
          { key: 'childName', label: 'Child Name' },
          { key: 'state', label: 'State' },
          { key: 'district', label: 'District' },
          { key: 'schoolType', label: 'School Type' },
          { key: 'orphanStatus', label: 'Orphan Status' },
          { key: 'grantAmount', label: 'Grant Amount (INR)', align: 'right' },
          { key: 'docsStatus', label: 'Documents Status' },
          { key: 'approvalStatus', label: 'Approval Status' },
        ],
        rows: filteredRows.map((r) => ({
          artNumber: r.artNumber || r.id,
          childName: r.childName,
          state: r.state,
          district: r.district,
          schoolType: r.schoolType,
          orphanStatus: r.orphanStatus,
          grantAmount: Number(r.grantAmount) || 0,
          docsStatus: r.documentStatus.isComplete ? 'Complete' : 'Pending',
          approvalStatus: r.isApproved ? 'Approved' : r.approvedStatus || 'Pending Review',
        })),
      };

      const bytes = buildOfflineXlsxBytes(fallbackTable);
      triggerBrowserBlobDownload(
        new Blob([new Uint8Array(bytes).buffer], {
          type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        }),
        `Childcare_Copilot_Offline_${dateStr}.xlsx`
      );
      onToast(`Generated offline Excel workbook (.xlsx) with ${fallbackTable.rows.length} rows.`);
    },
    [filteredRows, onToast, scopePillText]
  );

  const handleConfirmFollowUpTasks = useCallback(
    (tasks: CopilotFollowUpTask[]) => {
      try {
        const storageKey = 'childcare_copilot_confirmed_tasks_v1';
        const existingRaw =
          typeof window !== 'undefined' ? window.localStorage.getItem(storageKey) : null;
        const existing: CopilotFollowUpTask[] = existingRaw ? JSON.parse(existingRaw) : [];
        const existingKeys = new Set(existing.map((t) => t.idempotencyKey));
        const newTasks = tasks.filter((t) => !existingKeys.has(t.idempotencyKey));
        const merged = [...existing, ...newTasks];
        if (typeof window !== 'undefined') {
          window.localStorage.setItem(storageKey, JSON.stringify(merged));
        }
        setConfirmedTicketsCount(newTasks.length);
        onToast(
          newTasks.length > 0
            ? `Confirmed ${newTasks.length} follow-up ticket(s) for field workers. No records were auto-approved.`
            : 'All follow-up tickets in this batch are already queued.'
        );
      } catch {
        onToast(`Confirmed ${tasks.length} follow-up ticket(s) in current session.`);
      }
    },
    [onToast]
  );

  const handleActionChipClick = useCallback(
    (chip: CopilotActionChip, msg: CopilotChatMessage) => {
      if (chip.type === 'apply_filters') {
        onApplyFilters(chip.filterPatch);
        return;
      }
      if (chip.type === 'view_gis') {
        const params = new URLSearchParams();
        if (chip.state) params.set('state', chip.state);
        if (chip.district) params.set('district', chip.district);
        if (chip.category) params.set('category', chip.category);
        const qs = params.toString();
        router.push(qs ? `/supervisor/gis?${qs}` : '/supervisor/gis');
        return;
      }
      if (chip.type === 'export_excel') {
        void handleExportWorkbook('xlsx', msg);
        return;
      }
      if (chip.type === 'export_csv') {
        void handleExportWorkbook('csv', msg);
        return;
      }
      if (chip.type === 'generate_tasks') {
        handleConfirmFollowUpTasks(chip.tasks);
      }
    },
    [handleConfirmFollowUpTasks, handleExportWorkbook, onApplyFilters, router]
  );

  const handleFeedback = useCallback(
    async (msgId: string, feedback: 'up' | 'down') => {
      const updatedMessages = activeThread.messages.map((m) =>
        m.id === msgId ? { ...m, feedback } : m
      );
      await persistThread({
        ...activeThread,
        messages: updatedMessages,
        updatedAt: new Date().toISOString(),
      });
    },
    [activeThread, persistThread]
  );

  const handleToggleDiffDecision = useCallback(
    async (msgId: string, field: string, accept: boolean) => {
      const updatedMessages = activeThread.messages.map((m) => {
        if (m.id !== msgId || !m.proposedDiffs) return m;
        return {
          ...m,
          proposedDiffs: m.proposedDiffs.map((d) =>
            d.field === field ? { ...d, accepted: accept, rejected: !accept } : d
          ),
        };
      });
      await persistThread({
        ...activeThread,
        messages: updatedMessages,
        updatedAt: new Date().toISOString(),
      });
    },
    [activeThread, persistThread]
  );

  const handleRegenerate = useCallback(
    (msg: CopilotChatMessage) => {
      const idx = activeThread.messages.findIndex((m) => m.id === msg.id);
      if (idx <= 0) return;
      const priorUser = [...activeThread.messages.slice(0, idx)]
        .reverse()
        .find((m) => m.role === 'user');
      if (priorUser) {
        void submitQuery(priorUser.content, undefined, msg.mode || mode);
      }
    },
    [activeThread.messages, mode, submitQuery]
  );

  const handleExportThreadMarkdown = useCallback(() => {
    const lines = [
      `# Childcare Intelligence Copilot Brief`,
      `- **Scope:** ${scopePillText}`,
      `- **Generated:** ${new Date().toLocaleString()}`,
      '',
      ...activeThread.messages.map(
        (m) => `### ${m.role === 'user' ? 'Supervisor Query' : 'Copilot Response'}\n${m.content}\n`
      ),
    ];
    triggerBrowserBlobDownload(
      new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8;' }),
      `Copilot_Brief_${new Date().toISOString().split('T')[0]}.md`
    );
    onToast('Downloaded conversation brief (.md).');
  }, [activeThread.messages, onToast, scopePillText]);

  if (!isOpen) return null;

  const badge = ENGINE_BADGE[engineStatus];
  const pinnedThreads = threads.filter((t) => t.pinned);
  const recentThreads = threads.filter((t) => !t.pinned);

  const isExpanded = layoutMode === 'expanded';

  const panelContent = (
    <div
      data-testid="copilot-drawer"
      className={`relative flex flex-col bg-slate-50/95 border border-indigo-200/80 shadow-xl overflow-hidden ${
        isExpanded
          ? 'w-full h-full sm:max-w-5xl sm:h-[90vh] sm:rounded-3xl'
          : 'w-full h-full lg:h-[calc(100vh-2rem)] rounded-t-3xl lg:rounded-3xl'
      }`}
    >
      {/* Left resize grip in desktop split mode */}
      {!isExpanded && (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize Copilot panel"
          onMouseDown={() => {
            resizingRef.current = true;
          }}
          className="hidden lg:block absolute left-0 top-0 bottom-0 w-1.5 cursor-col-resize hover:bg-indigo-400/40 z-20 transition-colors"
        />
      )}

      {/* Top Gradient Accent & Header */}
      <div className="bg-white border-b border-slate-200/90 px-4 py-3 shrink-0">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              onClick={() => setSidebarOpen((s) => !s)}
              className="p-1.5 rounded-xl border border-slate-200 text-slate-600 hover:bg-slate-100 hover:text-slate-900 transition-colors cursor-pointer"
              aria-label="Toggle thread history"
              title="Toggle thread history"
            >
              <PanelLeft className="h-4 w-4" />
            </button>
            <div className="h-8 w-8 rounded-xl bg-gradient-to-br from-indigo-600 to-sky-500 flex items-center justify-center text-white shadow-xs shrink-0">
              <Sparkles className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h2 className="text-sm font-extrabold text-slate-900 truncate">
                  Childcare Intelligence Copilot
                </h2>
              </div>
              <div className="flex items-center gap-1.5 mt-0.5 flex-wrap">
                <span
                  data-testid="copilot-engine-badge"
                  className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[10px] font-bold border ${badge.pillClass}`}
                >
                  <span className={`h-1.5 w-1.5 rounded-full ${badge.dotClass}`} />
                  {badge.label}
                </span>
                <span className="inline-flex items-center gap-1 text-[10px] text-slate-500 font-semibold">
                  <ShieldCheck className="h-3 w-3 text-emerald-600" />
                  Zero-Math-Hallucination
                </span>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {activeThread.messages.length > 0 && (
              <button
                type="button"
                onClick={handleExportThreadMarkdown}
                className="p-1.5 rounded-xl border border-slate-200 bg-white text-slate-600 hover:bg-slate-100 transition-colors cursor-pointer"
                title="Download brief (.md)"
                aria-label="Download brief"
              >
                <Download className="h-4 w-4" />
              </button>
            )}
            <button
              type="button"
              onClick={handleNewChat}
              className="hidden sm:inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl border border-slate-200 bg-white text-[11px] font-bold text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer"
              title="Start new conversation"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>New</span>
            </button>
            <button
              type="button"
              onClick={onToggleLayoutMode}
              className="hidden lg:inline-flex p-1.5 rounded-xl border border-slate-200 bg-white text-slate-600 hover:bg-slate-100 hover:text-slate-900 transition-colors cursor-pointer"
              aria-label={isExpanded ? 'Dock split pane' : 'Expand full workspace'}
              title={isExpanded ? 'Dock split pane' : 'Expand full workspace'}
            >
              {isExpanded ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-xl border border-slate-200 bg-white text-slate-500 hover:bg-rose-50 hover:text-rose-700 hover:border-rose-200 transition-colors cursor-pointer"
              aria-label="Close Copilot"
              title="Close Copilot (Esc)"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Live Active Scope Pill */}
        <div
          data-testid="copilot-scope-pill"
          className="mt-2.5 px-3 py-1.5 rounded-xl bg-gradient-to-r from-indigo-50/90 via-sky-50/80 to-slate-50 border border-indigo-200/70 flex items-center justify-between gap-2 text-[11px]"
        >
          <span className="font-semibold text-indigo-950 truncate">{scopePillText}</span>
          {confirmedTicketsCount > 0 && (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[10px] font-bold shrink-0">
              <CheckCircle2 className="h-3 w-3" />
              {confirmedTicketsCount} tickets saved
            </span>
          )}
        </div>
      </div>

      {/* Main Split Area: Collapsible Thread History Sidebar + Chat Canvas */}
      <div className="flex-1 min-h-0 flex overflow-hidden relative">
        {sidebarOpen && (
          <aside className="w-60 shrink-0 bg-white border-r border-slate-200 flex flex-col z-10 overflow-hidden">
            <div className="p-3 border-b border-slate-100">
              <button
                type="button"
                onClick={handleNewChat}
                className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-indigo-600 text-white text-xs font-bold hover:bg-indigo-700 transition-colors cursor-pointer"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>New Chat</span>
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-2 space-y-4">
              {pinnedThreads.length > 0 && (
                <div>
                  <p className="px-2 pb-1 text-[10px] font-extrabold uppercase tracking-wider text-slate-400">
                    Pinned Briefs
                  </p>
                  <div className="space-y-1">
                    {pinnedThreads.map((t) => (
                      <div
                        key={t.threadId}
                        onClick={() => setActiveThread(t)}
                        className={`group flex items-center justify-between gap-1.5 px-2.5 py-2 rounded-xl text-xs cursor-pointer transition-colors ${
                          t.threadId === activeThread.threadId
                            ? 'bg-indigo-50 text-indigo-950 font-bold'
                            : 'text-slate-700 hover:bg-slate-100'
                        }`}
                      >
                        <div className="flex items-center gap-1.5 min-w-0">
                          <Pin className="h-3 w-3 text-indigo-600 shrink-0" />
                          <span className="truncate">{t.title}</span>
                        </div>
                        <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 transition-opacity">
                          <button
                            type="button"
                            onClick={(e) => handleTogglePin(t, e)}
                            className="p-1 rounded hover:bg-white text-indigo-600 cursor-pointer"
                            aria-label="Unpin thread"
                          >
                            <Pin className="h-3 w-3" />
                          </button>
                          <button
                            type="button"
                            onClick={(e) => handleDeleteThread(t.threadId, e)}
                            className="p-1 rounded hover:bg-rose-50 text-rose-600 cursor-pointer"
                            aria-label="Delete thread"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div>
                <p className="px-2 pb-1 text-[10px] font-extrabold uppercase tracking-wider text-slate-400">
                  Recent Threads
                </p>
                {recentThreads.length === 0 ? (
                  <p className="px-2 py-3 text-[11px] text-slate-400">
                    Ask a question to start saving scoped intelligence briefs locally.
                  </p>
                ) : (
                  <div className="space-y-1">
                    {recentThreads.map((t) => (
                      <div
                        key={t.threadId}
                        onClick={() => setActiveThread(t)}
                        className={`group flex items-center justify-between gap-1.5 px-2.5 py-2 rounded-xl text-xs cursor-pointer transition-colors ${
                          t.threadId === activeThread.threadId
                            ? 'bg-indigo-50 text-indigo-950 font-bold'
                            : 'text-slate-700 hover:bg-slate-100'
                        }`}
                      >
                        <div className="flex items-center gap-1.5 min-w-0">
                          <MessageSquare className="h-3 w-3 text-slate-400 shrink-0" />
                          <span className="truncate">{t.title}</span>
                        </div>
                        <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 transition-opacity">
                          <button
                            type="button"
                            onClick={(e) => handleTogglePin(t, e)}
                            className="p-1 rounded hover:bg-white text-slate-500 hover:text-indigo-600 cursor-pointer"
                            aria-label="Pin thread"
                          >
                            <Pin className="h-3 w-3" />
                          </button>
                          <button
                            type="button"
                            onClick={(e) => handleDeleteThread(t.threadId, e)}
                            className="p-1 rounded hover:bg-rose-50 text-slate-400 hover:text-rose-600 cursor-pointer"
                            aria-label="Delete thread"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </aside>
        )}

        {/* Chat Stream + Composer Column */}
        <div className="flex-1 min-w-0 flex flex-col overflow-hidden">
          <div
            className={`flex-1 overflow-y-auto px-4 py-4 space-y-4 ${
              isExpanded ? 'mx-auto w-full max-w-[840px]' : ''
            }`}
          >
            {activeThread.messages.length === 0 ? (
              <div className="py-4 space-y-5">
                <div className="rounded-3xl bg-white border border-indigo-100 p-5 shadow-xs">
                  <div className="flex items-center gap-3 mb-2">
                    <div className="h-10 w-10 rounded-2xl bg-gradient-to-br from-indigo-600 via-blue-600 to-sky-500 flex items-center justify-center text-white shadow-sm">
                      <Sparkles className="h-5 w-5" />
                    </div>
                    <div>
                      <h3 className="text-sm font-extrabold text-slate-900">
                        Domain-Intelligent Cohort Copilot
                      </h3>
                      <p className="text-xs text-slate-500">
                        Deterministic metrics from live Linelist + NACO clinical rules + 26-Q Leadership engine.
                      </p>
                    </div>
                  </div>
                  {engineStatus === 'offline_deterministic' && (
                    <div className="mt-3 px-3 py-2 rounded-xl bg-amber-50 border border-amber-200 text-[11px] text-amber-900 flex items-center gap-2">
                      <WifiOff className="h-3.5 w-3.5 text-amber-600 shrink-0" />
                      <span>
                        Running in zero-network deterministic mode. All 26-Q totals, filters, clinical alerts, and Excel exports work offline.
                      </span>
                    </div>
                  )}
                </div>

                {/* Smart Context-Aware Starter Chips */}
                <div className="space-y-2">
                  <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400 px-1">
                    Suggested Queries for Active Cohort
                  </p>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {starterChips.map((chip) => (
                      <button
                        key={chip.id}
                        type="button"
                        onClick={() => void submitQuery(chip.prompt, undefined, chip.mode)}
                        className="text-left p-3 rounded-2xl bg-white border border-slate-200/90 hover:border-indigo-300 hover:bg-indigo-50/40 transition-all shadow-2xs group cursor-pointer"
                      >
                        <div className="flex items-start gap-2">
                          <Sparkles className="h-3.5 w-3.5 text-indigo-500 mt-0.5 shrink-0 group-hover:scale-110 transition-transform" />
                          <span className="text-xs font-semibold text-slate-700 group-hover:text-indigo-950 leading-snug">
                            {chip.label}
                          </span>
                        </div>
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            ) : (
              <>
                {activeThread.messages.map((msg) => (
                  <CopilotMessageCard
                    key={msg.id}
                    message={msg}
                    onRefChipClick={onInspectRefChip}
                    onActionChipClick={handleActionChipClick}
                    onExportTable={(table, fmt, message) =>
                      void handleExportWorkbook(fmt, message, table)
                    }
                    onRegenerate={handleRegenerate}
                    onFeedback={(id, fb) => void handleFeedback(id, fb)}
                    onToggleDiffDecision={(id, field, acc) =>
                      void handleToggleDiffDecision(id, field, acc)
                    }
                  />
                ))}

                {isGenerating && (
                  <div className="rounded-2xl bg-white border border-indigo-200/80 p-3.5 shadow-xs space-y-2">
                    <div className="flex items-center gap-2 text-xs font-bold text-indigo-800">
                      <Loader2 className="h-4 w-4 animate-spin text-indigo-600" />
                      <span>Running deterministic cohort analysis…</span>
                    </div>
                    {streamingSteps.length > 0 && (
                      <div className="space-y-1 pl-6">
                        {streamingSteps.map((s) => (
                          <div key={s.id} className="text-[11px] text-slate-600 font-medium">
                            • {s.label} ({s.durationMs}ms)
                          </div>
                        ))}
                      </div>
                    )}
                    {streamingText && (
                      <p className="text-xs text-slate-700 whitespace-pre-wrap pl-6 border-l-2 border-indigo-200">
                        {streamingText}
                      </p>
                    )}
                  </div>
                )}
              </>
            )}
            <div ref={messagesEndRef} />
          </div>

          {/* Floating Gemini Pill Composer */}
          <div className={`px-4 pb-3 pt-1 ${isExpanded ? 'mx-auto w-full max-w-[840px]' : ''}`}>
            <CopilotComposer
              value={composerValue}
              onChange={setComposerValue}
              mode={mode}
              onModeChange={setMode}
              onSubmit={(notes) => void submitQuery(undefined, notes)}
              onStop={handleStop}
              isGenerating={isGenerating}
            />
          </div>
        </div>
      </div>
    </div>
  );

  // Expanded workspace or Mobile drawer renders in a modal backdrop
  if (isExpanded) {
    return (
      <div
        className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-0 sm:p-4 animate-in fade-in duration-150"
        onClick={onClose}
      >
        <div
          className="w-full h-full flex items-center justify-center"
          onClick={(e) => e.stopPropagation()}
        >
          {panelContent}
        </div>
      </div>
    );
  }

  return (
    <>
      {/* Desktop Resizable Split-Pane */}
      <aside
        style={{ width: `${splitWidth}px` }}
        className="hidden lg:block shrink-0 sticky top-4 self-start z-30"
      >
        {panelContent}
      </aside>

      {/* Mobile / Tablet Bottom Sheet */}
      <div
        className="fixed inset-0 z-50 lg:hidden bg-slate-900/45 backdrop-blur-xs flex items-end"
        onClick={onClose}
      >
        <div
          className="w-full h-[90vh]"
          onClick={(e) => e.stopPropagation()}
        >
          {panelContent}
        </div>
      </div>
    </>
  );
}
