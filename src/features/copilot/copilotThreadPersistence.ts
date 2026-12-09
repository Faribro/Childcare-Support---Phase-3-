import {
  deleteCopilotThread as deleteIdbThread,
  listCopilotThreadsForUser as listIdbThreads,
  saveCopilotThread as saveIdbThread,
} from '@/lib/db/dexieDb';
import type { CopilotThread } from './copilotTypes';

const LS_THREADS_PREFIX = 'csc_copilot_threads_v1';
const LS_ACTIVE_PREFIX = 'csc_copilot_active_thread_v1';
const LS_DELETED_PREFIX = 'csc_copilot_deleted_threads_v1';

function safeStorageSegment(val: string): string {
  return encodeURIComponent((val || 'default').trim() || 'default');
}

function getThreadsStorageKey(userId: string, scopeSignature: string): string {
  return `${LS_THREADS_PREFIX}_${safeStorageSegment(userId)}_${safeStorageSegment(scopeSignature)}`;
}

function getActiveThreadStorageKey(userId: string, scopeSignature: string): string {
  return `${LS_ACTIVE_PREFIX}_${safeStorageSegment(userId)}_${safeStorageSegment(scopeSignature)}`;
}

function getDeletedThreadsStorageKey(userId: string, scopeSignature: string): string {
  return `${LS_DELETED_PREFIX}_${safeStorageSegment(userId)}_${safeStorageSegment(scopeSignature)}`;
}

export function deriveCopilotThreadTitle(prompt: string): string {
  const cleaned = (prompt || '').replace(/\s+/g, ' ').trim();
  if (!cleaned) return 'New Conversation';
  if (cleaned.length <= 52) return cleaned;
  return `${cleaned.slice(0, 49).trimEnd()}...`;
}

export function sortCopilotThreads(threads: CopilotThread[]): CopilotThread[] {
  return [...threads].sort((a, b) => {
    if (Boolean(a.pinned) !== Boolean(b.pinned)) {
      return a.pinned ? -1 : 1;
    }
    return String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''));
  });
}

function readDeletedIds(userId: string, scopeSignature: string): Set<string> {
  if (typeof window === 'undefined' || typeof localStorage === 'undefined') return new Set();
  try {
    const raw = localStorage.getItem(getDeletedThreadsStorageKey(userId, scopeSignature));
    const parsed = raw ? (JSON.parse(raw) as unknown) : [];
    return new Set(Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : []);
  } catch {
    return new Set();
  }
}

function recordDeletedId(userId: string, scopeSignature: string, threadId: string): void {
  if (typeof window === 'undefined' || typeof localStorage === 'undefined') return;
  try {
    const set = readDeletedIds(userId, scopeSignature);
    set.add(threadId);
    localStorage.setItem(
      getDeletedThreadsStorageKey(userId, scopeSignature),
      JSON.stringify(Array.from(set).slice(-50))
    );
  } catch {
    // Ignore storage quota errors
  }
}

function clearDeletedId(userId: string, scopeSignature: string, threadId: string): void {
  if (typeof window === 'undefined' || typeof localStorage === 'undefined') return;
  try {
    const set = readDeletedIds(userId, scopeSignature);
    if (set.delete(threadId)) {
      localStorage.setItem(
        getDeletedThreadsStorageKey(userId, scopeSignature),
        JSON.stringify(Array.from(set))
      );
    }
  } catch {
    // Ignore
  }
}

export function readCachedThreadsSync(userId: string, scopeSignature: string): CopilotThread[] {
  if (typeof window === 'undefined' || typeof localStorage === 'undefined') return [];
  try {
    const raw = localStorage.getItem(getThreadsStorageKey(userId, scopeSignature));
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const deleted = readDeletedIds(userId, scopeSignature);
    return sortCopilotThreads(
      parsed.filter(
        (t): t is CopilotThread =>
          Boolean(t && typeof t.threadId === 'string' && !deleted.has(t.threadId))
      )
    );
  } catch {
    return [];
  }
}

function writeCachedThreadsSync(
  userId: string,
  scopeSignature: string,
  threads: CopilotThread[]
): void {
  if (typeof window === 'undefined' || typeof localStorage === 'undefined') return;
  try {
    const trimmed = sortCopilotThreads(threads).slice(0, 40);
    localStorage.setItem(getThreadsStorageKey(userId, scopeSignature), JSON.stringify(trimmed));
  } catch {
    // Ignore storage quota issues
  }
}

export function getSavedActiveThreadId(userId: string, scopeSignature: string): string | null {
  if (typeof window === 'undefined' || typeof localStorage === 'undefined') return null;
  try {
    return localStorage.getItem(getActiveThreadStorageKey(userId, scopeSignature));
  } catch {
    return null;
  }
}

export function setSavedActiveThreadId(
  userId: string,
  scopeSignature: string,
  threadId: string | null
): void {
  if (typeof window === 'undefined' || typeof localStorage === 'undefined') return;
  try {
    const key = getActiveThreadStorageKey(userId, scopeSignature);
    if (!threadId) {
      localStorage.removeItem(key);
    } else {
      localStorage.setItem(key, threadId);
    }
  } catch {
    // Ignore
  }
}

function mergeThreadLists(lists: CopilotThread[][], deletedIds: Set<string>): CopilotThread[] {
  const byId = new Map<string, CopilotThread>();
  for (const list of lists) {
    for (const thread of list) {
      if (!thread?.threadId || deletedIds.has(thread.threadId)) continue;
      const existing = byId.get(thread.threadId);
      if (!existing) {
        byId.set(thread.threadId, thread);
        continue;
      }
      const existingTs = String(existing.updatedAt || '');
      const incomingTs = String(thread.updatedAt || '');
      if (incomingTs > existingTs) {
        byId.set(thread.threadId, thread);
      } else if (incomingTs === existingTs && (thread.messages?.length || 0) > (existing.messages?.length || 0)) {
        byId.set(thread.threadId, thread);
      }
    }
  }
  return sortCopilotThreads(Array.from(byId.values())).slice(0, 40);
}

/**
 * Loads persisted threads combining localStorage (immediate), IndexedDB (offline-durable),
 * and Firestore (/api/supervisor/chat/threads) for cross-session persistence.
 */
export async function loadPersistedCopilotThreads(
  userId: string,
  scopeSignature: string
): Promise<CopilotThread[]> {
  const deleted = readDeletedIds(userId, scopeSignature);
  const localCache = readCachedThreadsSync(userId, scopeSignature);

  let idbThreads: CopilotThread[] = [];
  try {
    idbThreads = (await listIdbThreads(userId, scopeSignature)) as unknown as CopilotThread[];
  } catch {
    idbThreads = [];
  }

  let serverThreads: CopilotThread[] = [];
  try {
    const res = await fetch(
      `/api/supervisor/chat/threads?scopeSignature=${encodeURIComponent(scopeSignature)}`,
      {
        method: 'GET',
        credentials: 'same-origin',
        cache: 'no-store',
      }
    );
    if (res.ok) {
      const json = (await res.json()) as { data?: { threads?: CopilotThread[] } };
      if (Array.isArray(json?.data?.threads)) {
        serverThreads = json.data.threads;
      }
    }
  } catch {
    // Fail-soft when offline
  }

  const merged = mergeThreadLists([localCache, idbThreads, serverThreads], deleted);
  writeCachedThreadsSync(userId, scopeSignature, merged);
  for (const t of merged) {
    void saveIdbThread(t).catch(() => {});
  }
  return merged;
}

/**
 * Write-through persistence: synchronously updates localStorage cache, then mirrors
 * asynchronously to IndexedDB and Firestore (/api/supervisor/chat/threads).
 */
export async function persistCopilotThread(thread: CopilotThread): Promise<void> {
  clearDeletedId(thread.userId, thread.scopeSignature, thread.threadId);
  const existing = readCachedThreadsSync(thread.userId, thread.scopeSignature);
  const next = mergeThreadLists([existing.filter((t) => t.threadId !== thread.threadId), [thread]], new Set());
  writeCachedThreadsSync(thread.userId, thread.scopeSignature, next);

  await saveIdbThread(thread).catch(() => {});

  try {
    await fetch('/api/supervisor/chat/threads', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({
        threadId: thread.threadId,
        scopeSignature: thread.scopeSignature,
        title: thread.title,
        pinned: thread.pinned,
        messages: thread.messages,
        createdAt: thread.createdAt,
        updatedAt: thread.updatedAt,
      }),
    });
  } catch {
    // Offline fallback stays durable in localStorage + IndexedDB
  }
}

export async function removePersistedCopilotThread(
  threadId: string,
  userId: string,
  scopeSignature: string
): Promise<void> {
  recordDeletedId(userId, scopeSignature, threadId);
  const existing = readCachedThreadsSync(userId, scopeSignature);
  writeCachedThreadsSync(
    userId,
    scopeSignature,
    existing.filter((t) => t.threadId !== threadId)
  );
  if (getSavedActiveThreadId(userId, scopeSignature) === threadId) {
    setSavedActiveThreadId(userId, scopeSignature, null);
  }

  await deleteIdbThread(threadId, userId).catch(() => {});

  try {
    await fetch(`/api/supervisor/chat/threads?threadId=${encodeURIComponent(threadId)}`, {
      method: 'DELETE',
      credentials: 'same-origin',
    });
  } catch {
    // Ignore offline errors
  }
}
