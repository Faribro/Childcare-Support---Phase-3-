/**
 * Dexie.js v4 IndexedDB Schema for Childcare Support — Phase 3
 * Provides offline-first persistence for drafts, sync outbox, reference rosters, and audit logs.
 * Migrated to Version 3 for binary caregiver signature Blob isolation.
 */

import Dexie, { type Table } from 'dexie';
import type { AssessmentRecord, SyncQueueItem, AuditEvent } from '@/types/domain';

export interface ReferenceBeneficiary {
  artNumber: string;
  childName: string;
  dob: string;
  gender: string;
  caregiverName: string;
  caregiverPhone: string;
  district: string;
  lastAssessmentDate?: string;
  currentNutritionStatus?: string;
}

export interface SignatureAttachment {
  submissionUuid: string; // Foreign key to clientSubmissionId / uuid
  blob: Blob; // Binary PNG Blob
  mimeType: string; // 'image/png'
  capturedAt: string;
  caregiverName: string;
  caregiverRelationship: string;
}

export interface StoredCopilotThread {
  threadId: string;
  userId: string;
  scopeSignature: string;
  title: string;
  pinned: boolean;
  messages: unknown[];
  updatedAt: string;
  createdAt: string;
}

export class ChildcareDatabase extends Dexie {
  drafts!: Table<AssessmentRecord, number>;
  syncQueue!: Table<SyncQueueItem, number>;
  referenceBeneficiaries!: Table<ReferenceBeneficiary, string>;
  auditLogs!: Table<AuditEvent, number>;
  signatureAttachments!: Table<SignatureAttachment, string>;
  copilotThreads!: Table<StoredCopilotThread, string>;

  constructor() {
    super('AllianceChildcareDB');

    this.version(1).stores({
      drafts: '++id, uuid, stepIndex, updatedAt, [demographics.artNumber]',
      syncQueue: '++id, submissionUuid, status, retryCount, nextRetryTimestamp',
      referenceBeneficiaries: 'artNumber, childName, district, artCenter',
      auditLogs: '++id, timestamp, eventType',
    });

    this.version(2).stores({
      drafts: '++id, uuid, clientSubmissionId, remoteSubmissionId, version, stepIndex, updatedAt, syncStatus, [demographics.artNumber]',
      syncQueue: '++id, submissionUuid, idempotencyKey, operationType, status, expectedVersion, retryCount, nextRetryTimestamp, [status+nextRetryTimestamp]',
      referenceBeneficiaries: 'artNumber, childName, district',
      auditLogs: '++id, timestamp, eventType, targetUuid',
    });

    this.version(3).stores({
      drafts: '++id, uuid, clientSubmissionId, remoteSubmissionId, version, stepIndex, updatedAt, syncStatus, [demographics.artNumber]',
      syncQueue: '++id, submissionUuid, idempotencyKey, operationType, status, expectedVersion, retryCount, nextRetryTimestamp, [status+nextRetryTimestamp]',
      referenceBeneficiaries: 'artNumber, childName, district',
      auditLogs: '++id, timestamp, eventType, targetUuid',
      signatureAttachments: 'submissionUuid, capturedAt',
    });

    this.version(4).stores({
      drafts: '++id, uuid, clientSubmissionId, remoteSubmissionId, version, stepIndex, updatedAt, syncStatus, [demographics.artNumber]',
      syncQueue: '++id, submissionUuid, idempotencyKey, operationType, status, expectedVersion, retryCount, nextRetryTimestamp, [status+nextRetryTimestamp]',
      referenceBeneficiaries: 'artNumber, childName, district',
      auditLogs: '++id, timestamp, eventType, targetUuid',
      signatureAttachments: 'submissionUuid, capturedAt',
      copilotThreads: 'threadId, userId, scopeSignature, pinned, updatedAt, [userId+updatedAt]',
    });
  }
}

export const db = new ChildcareDatabase();

/**
 * Saves a caregiver signature as a raw binary Blob in IndexedDB
 */
export async function saveCaregiverSignatureBlob(
  submissionUuid: string,
  blob: Blob,
  caregiverName: string,
  caregiverRelationship: string
): Promise<void> {
  await db.signatureAttachments.put({
    submissionUuid,
    blob,
    mimeType: blob.type || 'image/png',
    capturedAt: new Date().toISOString(),
    caregiverName,
    caregiverRelationship,
  });
}

/**
 * Retrieves a caregiver signature Blob by submission UUID
 */
export async function getCaregiverSignatureBlob(
  submissionUuid: string
): Promise<SignatureAttachment | undefined> {
  return await db.signatureAttachments.get(submissionUuid);
}

/**
 * Purges a caregiver signature Blob (e.g. if consent changed to "No")
 */
export async function deleteCaregiverSignatureBlob(
  submissionUuid: string
): Promise<void> {
  await db.signatureAttachments.delete(submissionUuid);
}

/**
 * Clears all local test/dummy drafts, syncQueue items, audit logs, and supervisor cache.
 */
export async function clearAllLocalData(): Promise<void> {
  await db.drafts.clear();
  await db.syncQueue.clear();
  await db.auditLogs.clear();
  await db.signatureAttachments.clear();
  if (db.copilotThreads) {
    await db.copilotThreads.clear();
  }
  if (typeof window !== 'undefined' && typeof localStorage !== 'undefined') {
    localStorage.removeItem('childcare_supervisor_cache_v1');
  }
}

export async function saveCopilotThread(thread: StoredCopilotThread): Promise<void> {
  if (!db.copilotThreads) return;
  await db.copilotThreads.put(thread);
}

export async function listCopilotThreadsForUser(
  userId: string,
  scopeSignature: string
): Promise<StoredCopilotThread[]> {
  if (!db.copilotThreads || !userId) return [];
  const all = await db.copilotThreads.toArray();
  return all
    .filter((t) => t.userId === userId && t.scopeSignature === scopeSignature)
    .sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      return b.updatedAt.localeCompare(a.updatedAt);
    });
}

export async function deleteCopilotThread(threadId: string, userId: string): Promise<void> {
  if (!db.copilotThreads) return;
  const existing = await db.copilotThreads.get(threadId);
  if (existing && existing.userId === userId) {
    await db.copilotThreads.delete(threadId);
  }
}

