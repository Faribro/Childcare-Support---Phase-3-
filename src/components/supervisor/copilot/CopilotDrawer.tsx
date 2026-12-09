'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  Sparkles,
  X,
  ArrowLeft,
  PanelLeft,
  Plus,
  Pin,
  Trash2,
  MessageSquare,
  Loader2,
  CheckCircle2,
  Download,
} from 'lucide-react';
import type { SupervisorBeneficiaryRow } from '@/hooks/useSupervisorData';
import type { EvaluationUser } from '@/lib/auth/evaluationAccess';
import type { LinelistColumnFilters } from '@/components/supervisor/linelistFilterUtils';
import {
  deriveCopilotThreadTitle,
  getSavedActiveThreadId,
  loadPersistedCopilotThreads,
  persistCopilotThread,
  readCachedThreadsSync,
  removePersistedCopilotThread,
  setSavedActiveThreadId,
  sortCopilotThreads,
} from '@/features/copilot/copilotThreadPersistence';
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
  layoutMode?: 'split' | 'expanded';
  onToggleLayoutMode?: () => void;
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

function createEmptyThread(userId: string, scopeSignature: string): CopilotThread {
  const now = new Date().toISOString();
  return {
    threadId: `thr_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    userId,
    scopeSignature,
    title: 'New Conversation',
    pinned: false,
    messages: [],
    createdAt: now,
    updatedAt: now,
  };
}

function deriveThreadTitle(messages: CopilotChatMessage[]): string {
  const firstUser = messages.find((m) => m.role === 'user');
  if (!firstUser) return 'New Conversation';
  return deriveCopilotThreadTitle(sanitizeCopilotText(firstUser.content));
}

export function CopilotDrawer({
  isOpen,
  onClose,
  authorizedRows,
  filteredRows,
  user,
  activeFiltersSummary,
  engineStatus: _engineStatus,
  onEngineStatusChange,
  onApplyFilters,
  onInspectRefChip,
  onToast,
}: CopilotDrawerProps) {
  const router = useRouter();
  const userId = user?.userId || 'supervisor_session';
  const scopeSignature = `${user?.role || 'SUPERVISOR'}:${(user?.allowedStates || ['ALL']).join(',')}`;

  const [sidebarOpen, setSidebarOpen] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 768 : true
  );
  const [threads, setThreads] = useState<CopilotThread[]>(() =>
    readCachedThreadsSync(userId, scopeSignature)
  );
  const [activeThread, setActiveThread] = useState<CopilotThread>(() => {
    const cached = readCachedThreadsSync(userId, scopeSignature);
    const savedId = getSavedActiveThreadId(userId, scopeSignature);
    return (
      (savedId ? cached.find((t) => t.threadId === savedId) : undefined) ??
      cached[0] ??
      createEmptyThread(userId, scopeSignature)
    );
  });
  const [composerValue, setComposerValue] = useState('');
  const [mode, setMode] = useState<CopilotMode>('auto');
  const [isGenerating, setIsGenerating] = useState(false);
  const [streamingSteps, setStreamingSteps] = useState<CopilotThinkingStep[]>([]);
  const [streamingText, setStreamingText] = useState('');
  const [confirmedTicketsCount, setConfirmedTicketsCount] = useState<number>(0);

  const abortControllerRef = useRef<AbortController | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const startedManualNewChatRef = useRef(false);

  // Lock background scroll while full-screen workspace is open
  useEffect(() => {
    if (!isOpen || typeof document === 'undefined') return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, [isOpen]);

  // Collapse inline sidebar automatically when viewport narrows below md breakpoint (768px)
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleResize = () => {
      if (window.innerWidth < 768) {
        setSidebarOpen(false);
      }
    };
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  // Load persisted threads from localStorage + IndexedDB + Firestore cleanly
  useEffect(() => {
    let active = true;
    const syncCached = readCachedThreadsSync(userId, scopeSignature);
    if (syncCached.length > 0) {
      setThreads(syncCached);
    }
    loadPersistedCopilotThreads(userId, scopeSignature)
      .then((loaded) => {
        if (!active) return;
        setThreads(loaded);
        if (startedManualNewChatRef.current) return;
        const savedId = getSavedActiveThreadId(userId, scopeSignature);
        setActiveThread((prev) => {
          if (
            prev.messages.length > 0 &&
            prev.userId === userId &&
            prev.scopeSignature === scopeSignature
          ) {
            return loaded.find((t) => t.threadId === prev.threadId) ?? prev;
          }
          const matched = savedId ? loaded.find((t) => t.threadId === savedId) : undefined;
          return matched ?? loaded[0] ?? createEmptyThread(userId, scopeSignature);
        });
      })
      .catch(() => {
        if (!active) return;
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

  const persistThread = useCallback(
    async (threadToSave: CopilotThread) => {
      startedManualNewChatRef.current = false;
      setActiveThread(threadToSave);
      setSavedActiveThreadId(userId, scopeSignature, threadToSave.threadId);
      setThreads((prev) =>
        sortCopilotThreads([
          threadToSave,
          ...prev.filter((t) => t.threadId !== threadToSave.threadId),
        ])
      );
      await persistCopilotThread(threadToSave);
    },
    [scopeSignature, userId]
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
    startedManualNewChatRef.current = true;
    setIsGenerating(false);
    setStreamingSteps([]);
    setStreamingText('');
    setSavedActiveThreadId(userId, scopeSignature, null);
    setActiveThread(createEmptyThread(userId, scopeSignature));
    if (typeof window !== 'undefined' && window.innerWidth < 768) {
      setSidebarOpen(false);
    }
  }, [userId, scopeSignature]);

  const handleSelectThread = useCallback(
    (thread: CopilotThread) => {
      startedManualNewChatRef.current = false;
      setActiveThread(thread);
      setSavedActiveThreadId(userId, scopeSignature, thread.threadId);
      if (typeof window !== 'undefined' && window.innerWidth < 768) {
        setSidebarOpen(false);
      }
    },
    [scopeSignature, userId]
  );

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
      const remaining = threads.filter((t) => t.threadId !== threadId);
      setThreads(remaining);
      if (activeThread.threadId === threadId) {
        const nextThread = remaining[0] ?? createEmptyThread(userId, scopeSignature);
        setActiveThread(nextThread);
        setSavedActiveThreadId(userId, scopeSignature, remaining[0] ? remaining[0].threadId : null);
      }
      await removePersistedCopilotThread(threadId, userId, scopeSignature);
    },
    [activeThread.threadId, scopeSignature, threads, userId]
  );

  const runOfflineFallback = useCallback(
    (
      queryText: string,
      modeArg: CopilotMode,
      attachedNotes?: string,
      history?: Array<{ role: 'user' | 'assistant'; content: string }>
    ): CopilotChatMessage => {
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
        history,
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

      const priorHistory = activeThread.messages
        .slice(-10)
        .map((m) => ({
          role: m.role,
          content: sanitizeCopilotText(m.content),
        }));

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
        userId,
        scopeSignature,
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
          const offlineReply = runOfflineFallback(
            effectiveQuery,
            activeMode,
            attachedNotes,
            priorHistory
          );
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
            history: priorHistory,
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

          // Any other server/gateway unavailability falls back smoothly to client assistant engine
          const fallbackMsg = runOfflineFallback(
            effectiveQuery,
            activeMode,
            attachedNotes,
            priorHistory
          );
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
          finalAssistantMsg ??
          runOfflineFallback(effectiveQuery, activeMode, attachedNotes, priorHistory);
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
        const fallbackMsg = runOfflineFallback(
          effectiveQuery,
          activeMode,
          attachedNotes,
          priorHistory
        );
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
      scopeSignature,
      userId,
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
        onClose();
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
    [handleConfirmFollowUpTasks, handleExportWorkbook, onApplyFilters, onClose, router]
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

  const pinnedThreads = threads.filter((t) => t.pinned);
  const recentThreads = threads.filter((t) => !t.pinned);

  return (
    <div
      data-testid="copilot-drawer"
      className="fixed inset-0 z-50 h-dvh w-screen bg-white flex flex-col overflow-hidden animate-in fade-in duration-150"
    >
      {/* Top Header */}
      <div className="bg-white border-b border-slate-200/90 px-3 sm:px-5 py-3 shrink-0">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              onClick={() => setSidebarOpen((s) => !s)}
              className="p-2 rounded-xl border border-slate-200 text-slate-600 hover:bg-slate-100 hover:text-slate-900 transition-colors cursor-pointer shrink-0"
              aria-label="Toggle thread history"
              title="Toggle recent threads"
            >
              <PanelLeft className="h-4 w-4" />
            </button>
            <div className="hidden sm:flex h-8 w-8 rounded-xl bg-gradient-to-br from-indigo-600 to-sky-500 items-center justify-center text-white shadow-xs shrink-0">
              <Sparkles className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <h2 className="text-sm sm:text-base font-extrabold text-slate-900 truncate">
                Childcare Assistant
              </h2>
            </div>
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            <span
              data-testid="copilot-experiment-badge"
              className="inline-flex items-center rounded-full border border-indigo-200 bg-indigo-50 px-2.5 py-0.5 text-[11px] font-semibold text-indigo-700 shrink-0"
            >
              Experiment
            </span>
            {activeThread.messages.length > 0 && (
              <button
                type="button"
                onClick={handleExportThreadMarkdown}
                className="p-2 rounded-xl border border-slate-200 bg-white text-slate-600 hover:bg-slate-100 transition-colors cursor-pointer shrink-0"
                title="Download summary (.md)"
                aria-label="Download brief"
              >
                <Download className="h-4 w-4" />
              </button>
            )}
            <button
              type="button"
              onClick={handleNewChat}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl border border-slate-200 bg-white text-xs font-bold text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer shrink-0"
              title="Start new chat"
            >
              <Plus className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">New</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl border border-slate-200 bg-white text-xs font-bold text-slate-600 hover:bg-rose-50 hover:text-rose-700 hover:border-rose-200 transition-colors cursor-pointer shrink-0"
              aria-label="Close Copilot"
              title="Back to Linelist (Esc)"
            >
              <ArrowLeft className="hidden sm:inline h-3.5 w-3.5" />
              <span className="hidden sm:inline">Back to Linelist</span>
              <X className="h-4 w-4 sm:hidden" />
            </button>
          </div>
        </div>

        {/* Live Active Scope Pill */}
        <div
          data-testid="copilot-scope-pill"
          className="mt-2.5 px-3 py-1.5 rounded-xl bg-slate-50 border border-slate-200/80 flex items-center justify-between gap-2 text-[11px]"
        >
          <span className="font-semibold text-slate-700 truncate">{scopePillText}</span>
          {confirmedTicketsCount > 0 && (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[10px] font-bold shrink-0">
              <CheckCircle2 className="h-3 w-3" />
              {confirmedTicketsCount} tasks saved
            </span>
          )}
        </div>
      </div>

      {/* Main Split Area: Collapsible Thread History Sidebar + Full-Width Chat Canvas */}
      <div className="flex-1 min-h-0 flex overflow-hidden relative bg-slate-50/50">
        {sidebarOpen && (
          <>
            <div
              className="absolute inset-0 bg-slate-900/25 z-20 md:hidden"
              onClick={() => setSidebarOpen(false)}
              aria-hidden="true"
            />
            <aside
              data-testid="copilot-threads-sidebar"
              className="absolute md:static inset-y-0 left-0 z-30 w-68 md:w-64 shrink-0 bg-white border-r border-slate-200 flex flex-col overflow-hidden shadow-xl md:shadow-none"
            >
              <div className="p-3 border-b border-slate-100 flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleNewChat}
                  className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-[#155AD1] text-white text-xs font-bold hover:bg-[#093282] transition-colors cursor-pointer"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>New Chat</span>
                </button>
                <button
                  type="button"
                  onClick={() => setSidebarOpen(false)}
                  className="md:hidden p-2 rounded-xl border border-slate-200 text-slate-500 hover:bg-slate-100"
                  aria-label="Close threads menu"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div className="flex-1 overflow-y-auto p-2.5 space-y-4">
                {pinnedThreads.length > 0 && (
                  <div>
                    <p className="px-2 pb-1 text-[10px] font-extrabold uppercase tracking-wider text-slate-400">
                      Pinned
                    </p>
                    <div className="space-y-1">
                      {pinnedThreads.map((t) => (
                        <div
                          key={t.threadId}
                          onClick={() => handleSelectThread(t)}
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
                          <div className="flex items-center gap-0.5 opacity-100 md:opacity-0 md:group-hover:opacity-100 transition-opacity shrink-0">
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
                      Your saved conversations will appear here.
                    </p>
                  ) : (
                    <div className="space-y-1">
                      {recentThreads.map((t) => (
                        <div
                          key={t.threadId}
                          onClick={() => handleSelectThread(t)}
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
                          <div className="flex items-center gap-0.5 opacity-100 md:opacity-0 md:group-hover:opacity-100 transition-opacity shrink-0">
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
          </>
        )}

        {/* Chat Stream + Composer Column */}
        <div className="flex-1 min-w-0 flex flex-col overflow-hidden">
          <div className="flex-1 overflow-y-auto px-3 sm:px-6 py-5 sm:py-8">
            <div className="mx-auto w-full max-w-3xl space-y-4">
              {activeThread.messages.length === 0 ? (
                <div className="py-4 sm:py-8 space-y-6">
                  <div className="rounded-3xl bg-white border border-slate-200/80 p-5 sm:p-6 shadow-xs">
                    <div className="flex items-start sm:items-center gap-3.5">
                      <div className="h-11 w-11 rounded-2xl bg-gradient-to-br from-indigo-600 via-blue-600 to-sky-500 flex items-center justify-center text-white shadow-sm shrink-0">
                        <Sparkles className="h-5 w-5" />
                      </div>
                      <div className="space-y-1">
                        <h3 className="text-base sm:text-lg font-extrabold text-slate-900">
                          Childcare Assistant
                        </h3>
                        <p className="text-xs sm:text-sm text-slate-600 leading-relaxed">
                          Hi! Ask me anything about your beneficiary cohort, pending documents, clinical alerts, or reports.
                        </p>
                      </div>
                    </div>
                  </div>

                  {/* Starter Prompts */}
                  <div className="space-y-2.5">
                    <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400 px-1">
                      Suggested questions
                    </p>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      {starterChips.map((chip) => (
                        <button
                          key={chip.id}
                          type="button"
                          onClick={() => void submitQuery(chip.prompt, undefined, chip.mode)}
                          className="text-left p-3.5 rounded-2xl bg-white border border-slate-200/90 hover:border-indigo-300 hover:bg-indigo-50/40 transition-all shadow-2xs group cursor-pointer"
                        >
                          <div className="flex items-start gap-2.5">
                            <Sparkles className="h-3.5 w-3.5 text-indigo-500 mt-0.5 shrink-0 group-hover:scale-110 transition-transform" />
                            <span className="text-xs sm:text-[13px] font-semibold text-slate-700 group-hover:text-indigo-950 leading-snug">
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
                        <span>Thinking…</span>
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
          </div>

          {/* Floating Pill Composer */}
          <div className="px-3 sm:px-6 pb-3 pt-1 bg-white/90 border-t border-slate-100">
            <div className="mx-auto w-full max-w-3xl">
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
    </div>
  );
}
