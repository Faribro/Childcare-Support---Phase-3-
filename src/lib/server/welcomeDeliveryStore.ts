/**
 * Persistent Audit & Delivery Store for Launch Welcome Emails
 *
 * Security Guarantees:
 * - Never persists 3-digit Administration/State Gate Codes, 6-digit Login OTPs,
 *   single-use ALN invitation codes, or bridge secrets.
 * - Supports accidental-duplicate prevention within a configurable cooldown window
 *   while recording controlled retry attempts and per-recipient outcomes.
 */

import crypto from 'crypto';
import { getFirestoreDb } from './credentialRegistry';

export const WELCOME_EMAIL_DELIVERIES_COLLECTION = 'welcome_email_deliveries';
export const DEFAULT_WELCOME_DUPLICATE_WINDOW_MS = 24 * 60 * 60 * 1000;

export type WelcomeDeliveryKind = 'admin_welcome' | 'state_welcome' | 'state_invitation';
export type WelcomeDeliveryStatus = 'SENT' | 'FAILED' | 'SKIPPED_DUPLICATE';

export interface WelcomeEmailDeliveryRecord {
  id: string;
  kind: WelcomeDeliveryKind;
  recipientEmail: string;
  recipientName: string;
  stateScope: string;
  actorEmail: string;
  status: WelcomeDeliveryStatus;
  subject: string;
  errorMessage?: string;
  messageId?: string;
  attemptNumber: number;
  retryOfId?: string | null;
  sentAt: number;
}

export interface RecordWelcomeDeliveryInput {
  kind: WelcomeDeliveryKind;
  recipientEmail: string;
  recipientName: string;
  stateScope: string;
  actorEmail: string;
  status: WelcomeDeliveryStatus;
  subject: string;
  errorMessage?: string;
  messageId?: string;
  attemptNumber?: number;
  retryOfId?: string | null;
  sentAt?: number;
}

export interface WelcomeDeliveryStore {
  recordDelivery(input: RecordWelcomeDeliveryInput): Promise<WelcomeEmailDeliveryRecord>;
  getDeliveryById(id: string): Promise<WelcomeEmailDeliveryRecord | null>;
  findRecentSuccessfulDelivery(params: {
    kind: WelcomeDeliveryKind;
    recipientEmail: string;
    stateScope: string;
    now?: number;
    windowMs?: number;
  }): Promise<WelcomeEmailDeliveryRecord | null>;
  listDeliveries(filters?: {
    kind?: WelcomeDeliveryKind;
    stateScope?: string;
    recipientEmail?: string;
    limit?: number;
  }): Promise<WelcomeEmailDeliveryRecord[]>;
}

function sanitizeLogText(raw?: string | null, maxLen = 180): string | undefined {
  if (!raw || typeof raw !== 'string') return undefined;
  return raw
    .replace(/ALN-[A-Z0-9-]+/gi, '[REDACTED_INVITE_CODE]')
    .replace(/\b\d{6}\b/g, '[REDACTED_OTP]')
    .replace(/bearer\s+[a-z0-9._-]+/gi, 'Bearer [REDACTED]')
    .slice(0, maxLen);
}

function buildDeliveryRecord(input: RecordWelcomeDeliveryInput): WelcomeEmailDeliveryRecord {
  return {
    id: `wdel_${Date.now()}_${crypto.randomBytes(6).toString('hex')}`,
    kind: input.kind,
    recipientEmail: input.recipientEmail.trim().toLowerCase(),
    recipientName: (input.recipientName || '').trim().slice(0, 120),
    stateScope: (input.stateScope || 'ALL').trim(),
    actorEmail: input.actorEmail.trim().toLowerCase(),
    status: input.status,
    subject: sanitizeLogText(input.subject, 160) || '',
    ...(input.errorMessage ? { errorMessage: sanitizeLogText(input.errorMessage, 220) } : {}),
    ...(input.messageId ? { messageId: sanitizeLogText(input.messageId, 120) } : {}),
    attemptNumber: Math.max(1, Number(input.attemptNumber || 1)),
    retryOfId: input.retryOfId || null,
    sentAt: Number.isFinite(input.sentAt) ? Number(input.sentAt) : Date.now(),
  };
}

function matchesFilters(
  rec: WelcomeEmailDeliveryRecord,
  filters?: {
    kind?: WelcomeDeliveryKind;
    stateScope?: string;
    recipientEmail?: string;
  }
): boolean {
  if (!filters) return true;
  if (filters.kind && rec.kind !== filters.kind) return false;
  if (
    filters.stateScope &&
    rec.stateScope.toLowerCase() !== filters.stateScope.trim().toLowerCase()
  ) {
    return false;
  }
  if (
    filters.recipientEmail &&
    rec.recipientEmail.toLowerCase() !== filters.recipientEmail.trim().toLowerCase()
  ) {
    return false;
  }
  return true;
}

export class MemoryWelcomeDeliveryStore implements WelcomeDeliveryStore {
  private records = new Map<string, WelcomeEmailDeliveryRecord>();

  async recordDelivery(input: RecordWelcomeDeliveryInput): Promise<WelcomeEmailDeliveryRecord> {
    const rec = buildDeliveryRecord(input);
    this.records.set(rec.id, rec);
    return { ...rec };
  }

  async getDeliveryById(id: string): Promise<WelcomeEmailDeliveryRecord | null> {
    const found = this.records.get(id);
    return found ? { ...found } : null;
  }

  async findRecentSuccessfulDelivery(params: {
    kind: WelcomeDeliveryKind;
    recipientEmail: string;
    stateScope: string;
    now?: number;
    windowMs?: number;
  }): Promise<WelcomeEmailDeliveryRecord | null> {
    const now = params.now ?? Date.now();
    const windowMs = params.windowMs ?? DEFAULT_WELCOME_DUPLICATE_WINDOW_MS;
    const normEmail = params.recipientEmail.trim().toLowerCase();
    const normState = params.stateScope.trim().toLowerCase();

    let latest: WelcomeEmailDeliveryRecord | null = null;
    for (const rec of this.records.values()) {
      if (
        rec.kind === params.kind &&
        rec.status === 'SENT' &&
        rec.recipientEmail === normEmail &&
        rec.stateScope.toLowerCase() === normState &&
        now - rec.sentAt < windowMs
      ) {
        if (!latest || rec.sentAt > latest.sentAt) {
          latest = rec;
        }
      }
    }
    return latest ? { ...latest } : null;
  }

  async listDeliveries(filters?: {
    kind?: WelcomeDeliveryKind;
    stateScope?: string;
    recipientEmail?: string;
    limit?: number;
  }): Promise<WelcomeEmailDeliveryRecord[]> {
    const limit = Math.max(1, Math.min(200, Number(filters?.limit || 50)));
    return Array.from(this.records.values())
      .filter((rec) => matchesFilters(rec, filters))
      .sort((a, b) => b.sentAt - a.sentAt)
      .slice(0, limit)
      .map((rec) => ({ ...rec }));
  }

  clear(): void {
    this.records.clear();
  }
}

export class FirestoreWelcomeDeliveryStore implements WelcomeDeliveryStore {
  async recordDelivery(input: RecordWelcomeDeliveryInput): Promise<WelcomeEmailDeliveryRecord> {
    const db = await getFirestoreDb();
    const rec = buildDeliveryRecord(input);
    await db.collection(WELCOME_EMAIL_DELIVERIES_COLLECTION).doc(rec.id).set(rec);
    return rec;
  }

  async getDeliveryById(id: string): Promise<WelcomeEmailDeliveryRecord | null> {
    if (!id || !id.trim()) return null;
    const db = await getFirestoreDb();
    const snap = await db.collection(WELCOME_EMAIL_DELIVERIES_COLLECTION).doc(id.trim()).get();
    return snap.exists ? (snap.data() as WelcomeEmailDeliveryRecord) : null;
  }

  async findRecentSuccessfulDelivery(params: {
    kind: WelcomeDeliveryKind;
    recipientEmail: string;
    stateScope: string;
    now?: number;
    windowMs?: number;
  }): Promise<WelcomeEmailDeliveryRecord | null> {
    const now = params.now ?? Date.now();
    const windowMs = params.windowMs ?? DEFAULT_WELCOME_DUPLICATE_WINDOW_MS;
    const normEmail = params.recipientEmail.trim().toLowerCase();
    const normState = params.stateScope.trim().toLowerCase();

    const db = await getFirestoreDb();
    const snap = await db
      .collection(WELCOME_EMAIL_DELIVERIES_COLLECTION)
      .where('recipientEmail', '==', normEmail)
      .get();

    let latest: WelcomeEmailDeliveryRecord | null = null;
    for (const doc of snap.docs || []) {
      const rec = doc.data() as WelcomeEmailDeliveryRecord;
      if (
        rec.kind === params.kind &&
        rec.status === 'SENT' &&
        rec.stateScope.toLowerCase() === normState &&
        now - rec.sentAt < windowMs
      ) {
        if (!latest || rec.sentAt > latest.sentAt) {
          latest = rec;
        }
      }
    }
    return latest;
  }

  async listDeliveries(filters?: {
    kind?: WelcomeDeliveryKind;
    stateScope?: string;
    recipientEmail?: string;
    limit?: number;
  }): Promise<WelcomeEmailDeliveryRecord[]> {
    const db = await getFirestoreDb();
    const snap = await db.collection(WELCOME_EMAIL_DELIVERIES_COLLECTION).get();
    const limit = Math.max(1, Math.min(200, Number(filters?.limit || 50)));
    return (snap.docs || [])
      .map((doc: any) => doc.data() as WelcomeEmailDeliveryRecord)
      .filter((rec: WelcomeEmailDeliveryRecord) => matchesFilters(rec, filters))
      .sort((a: WelcomeEmailDeliveryRecord, b: WelcomeEmailDeliveryRecord) => (b.sentAt || 0) - (a.sentAt || 0))
      .slice(0, limit);
  }
}

let testingDeliveryStore: WelcomeDeliveryStore | null = null;
let defaultFirestoreStore: FirestoreWelcomeDeliveryStore | null = null;

export function getWelcomeDeliveryStore(): WelcomeDeliveryStore {
  if (testingDeliveryStore) {
    return testingDeliveryStore;
  }
  if (!defaultFirestoreStore) {
    defaultFirestoreStore = new FirestoreWelcomeDeliveryStore();
  }
  return defaultFirestoreStore;
}

export function setWelcomeDeliveryStoreForTesting(store: WelcomeDeliveryStore | null): void {
  testingDeliveryStore = store;
}
