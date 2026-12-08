import { Assessment83, Assessment83Schema } from '@/lib/schemas/assessment83';

const DB_NAME = 'childcare_support_offline_v1';
const DB_VERSION = 1;
const STORE_RECORDS = 'assessments';

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_RECORDS)) {
        const store = db.createObjectStore(STORE_RECORDS, { keyPath: 'uniqueId' });
        store.createIndex('syncNeeded', 'syncNeeded', { unique: false });
        store.createIndex('lastUpdated', 'lastUpdated', { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function saveOfflineAssessment(
  record: Assessment83,
  options: { bumpRevision?: boolean } = {}
): Promise<Assessment83> {
  const existing = await getOfflineAssessment(record.uniqueId);
  const db = await openDb();

  const nextRevision = options.bumpRevision
    ? (existing?.revisionNumber ?? record.revisionNumber) + 1
    : record.revisionNumber;

  const validated = Assessment83Schema.parse({
    ...record,
    revisionNumber: nextRevision,
    syncNeeded: true,
    lastUpdated: new Date().toISOString(),
  });

  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_RECORDS, 'readwrite');
    tx.objectStore(STORE_RECORDS).put(validated);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });

  return validated;
}

export async function getOfflineAssessment(uniqueId: string): Promise<Assessment83 | null> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_RECORDS, 'readonly');
    const req = tx.objectStore(STORE_RECORDS).get(uniqueId);
    req.onsuccess = () => resolve((req.result as Assessment83) ?? null);
    req.onerror = () => reject(req.error);
  });
}

export async function listPendingSyncAssessments(): Promise<Assessment83[]> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_RECORDS, 'readonly');
    const req = tx.objectStore(STORE_RECORDS).getAll();
    req.onsuccess = () => {
      const rows = (req.result as Assessment83[]) ?? [];
      resolve(rows.filter((r) => r.syncNeeded));
    };
    req.onerror = () => reject(req.error);
  });
}

export async function flushSyncQueue(
  syncEndpoint = '/api/sync'
): Promise<{ synced: number; failed: number }> {
  const pending = await listPendingSyncAssessments();
  let synced = 0;
  let failed = 0;

  for (const record of pending) {
    try {
      const res = await fetch(syncEndpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          items: [
            {
              submissionUuid: record.uniqueId,
              operationType: record.revisionNumber > 1 ? 'UPDATE' : 'CREATE',
              idempotencyKey: `copilot-offline-${record.uniqueId}-rev${record.revisionNumber}`,
              expectedVersion: record.revisionNumber,
              payload: record,
            },
          ],
        }),
      });
      if (!res.ok) {
        failed++;
        continue;
      }
      const db = await openDb();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_RECORDS, 'readwrite');
        tx.objectStore(STORE_RECORDS).put({
          ...record,
          syncNeeded: false,
          submissionTime: record.submissionTime ?? new Date().toISOString(),
          lastUpdated: new Date().toISOString(),
        });
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      synced++;
    } catch {
      failed++;
    }
  }
  return { synced, failed };
}
