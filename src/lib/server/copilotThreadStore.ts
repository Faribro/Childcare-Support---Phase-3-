import { getFirestoreDb } from '@/lib/server/credentialRegistry';
import { redactSensitiveObject, sanitizeCopilotText } from '@/lib/security/piiRedactor';
import type { CopilotThread } from '@/features/copilot/copilotTypes';

const COPILOT_THREADS_COLLECTION = 'copilotThreads';
const FALLBACK_FLAT_COLLECTION = 'copilot_threads';

// Dev/test in-memory fallback when Firestore credentials are not configured
const inMemoryThreadMap = new Map<string, CopilotThread>();

function sanitizeKeySegment(raw: string, fallback: string): string {
  const cleaned = (raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._@-]+/g, '_')
    .slice(0, 140);
  return cleaned || fallback;
}

function makeMemoryKey(userId: string, threadId: string): string {
  return `${sanitizeKeySegment(userId, 'anon')}::${sanitizeKeySegment(threadId, 'thread')}`;
}

export function sanitizeThreadForPersistence(userId: string, thread: CopilotThread): CopilotThread {
  const safeMessages = (Array.isArray(thread.messages) ? thread.messages : []).slice(-60).map((msg) =>
    redactSensitiveObject({
      ...msg,
      content: typeof msg.content === 'string' ? sanitizeCopilotText(msg.content) : '',
    })
  );

  const safeTitle = sanitizeCopilotText(thread.title || 'New Chat').trim().slice(0, 120) || 'New Chat';
  const nowIso = new Date().toISOString();

  return {
    threadId: sanitizeKeySegment(thread.threadId, `thread_${Date.now()}`),
    userId,
    scopeSignature: sanitizeCopilotText(thread.scopeSignature || 'all').slice(0, 120),
    title: safeTitle,
    pinned: Boolean(thread.pinned),
    messages: safeMessages,
    createdAt: thread.createdAt || nowIso,
    updatedAt: thread.updatedAt || nowIso,
  };
}

function sortThreads(threads: CopilotThread[]): CopilotThread[] {
  return [...threads].sort((a, b) => {
    if (Boolean(a.pinned) !== Boolean(b.pinned)) {
      return a.pinned ? -1 : 1;
    }
    return String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''));
  });
}

async function resolveSafeFirestoreDb(customDb?: any): Promise<any | null> {
  try {
    return await getFirestoreDb(customDb);
  } catch {
    return null;
  }
}

export async function listCopilotThreadsServer(
  userId: string,
  scopeSignature?: string,
  customDb?: any
): Promise<CopilotThread[]> {
  const safeUser = sanitizeKeySegment(userId, 'anon');
  const db = await resolveSafeFirestoreDb(customDb);

  if (db) {
    try {
      const userDoc = db.collection(COPILOT_THREADS_COLLECTION).doc(safeUser);
      if (typeof userDoc.collection === 'function') {
        const snap = await userDoc.collection('threads').get();
        const rows = (snap?.docs || [])
          .map((d: any) => (typeof d.data === 'function' ? d.data() : d.data) as CopilotThread)
          .filter(
            (t: CopilotThread | undefined): t is CopilotThread =>
              Boolean(t && t.threadId && t.userId === userId && (!scopeSignature || t.scopeSignature === scopeSignature))
          );
        return sortThreads(rows).slice(0, 50);
      }

      const flatSnap = await db
        .collection(FALLBACK_FLAT_COLLECTION)
        .where('userId', '==', userId)
        .get();
      const rows = (flatSnap?.docs || [])
        .map((d: any) => (typeof d.data === 'function' ? d.data() : d.data) as CopilotThread)
        .filter(
          (t: CopilotThread | undefined): t is CopilotThread =>
            Boolean(t && t.threadId && (!scopeSignature || t.scopeSignature === scopeSignature))
        );
      return sortThreads(rows).slice(0, 50);
    } catch {
      // Fall back cleanly to in-memory map if Firestore query is unavailable
    }
  }

  const memRows = Array.from(inMemoryThreadMap.values()).filter(
    (t) => t.userId === userId && (!scopeSignature || t.scopeSignature === scopeSignature)
  );
  return sortThreads(memRows).slice(0, 50);
}

export async function saveCopilotThreadServer(
  userId: string,
  thread: CopilotThread,
  customDb?: any
): Promise<CopilotThread> {
  const sanitized = sanitizeThreadForPersistence(userId, thread);
  const safeUser = sanitizeKeySegment(userId, 'anon');
  const safeThreadId = sanitized.threadId;

  inMemoryThreadMap.set(makeMemoryKey(userId, safeThreadId), sanitized);

  const db = await resolveSafeFirestoreDb(customDb);
  if (db) {
    try {
      const userDoc = db.collection(COPILOT_THREADS_COLLECTION).doc(safeUser);
      if (typeof userDoc.collection === 'function') {
        await userDoc.set(
          { userId, updatedAt: sanitized.updatedAt },
          { merge: true }
        );
        await userDoc.collection('threads').doc(safeThreadId).set(sanitized);
      } else {
        await db
          .collection(FALLBACK_FLAT_COLLECTION)
          .doc(`${safeUser}__${safeThreadId}`)
          .set(sanitized);
      }
    } catch {
      // In-memory store retains state if Firestore write fails in offline/dev environments
    }
  }

  return sanitized;
}

export async function deleteCopilotThreadServer(
  userId: string,
  threadId: string,
  customDb?: any
): Promise<boolean> {
  const safeUser = sanitizeKeySegment(userId, 'anon');
  const safeThreadId = sanitizeKeySegment(threadId, '');
  if (!safeThreadId) return false;

  inMemoryThreadMap.delete(makeMemoryKey(userId, safeThreadId));

  const db = await resolveSafeFirestoreDb(customDb);
  if (db) {
    try {
      const userDoc = db.collection(COPILOT_THREADS_COLLECTION).doc(safeUser);
      if (typeof userDoc.collection === 'function') {
        await userDoc.collection('threads').doc(safeThreadId).delete();
      } else {
        await db
          .collection(FALLBACK_FLAT_COLLECTION)
          .doc(`${safeUser}__${safeThreadId}`)
          .delete();
      }
    } catch {
      // Ignore missing docs or offline local fallback
    }
  }

  return true;
}

export function resetInMemoryCopilotThreadsForTesting(): void {
  inMemoryThreadMap.clear();
}
