/**
 * Server-Side Document Proof Validation for Finance Installments.
 *
 * Enforces:
 * - Required upload (empty -> 400 PROOF_REQUIRED)
 * - Allowed formats ONLY: PDF (`application/pdf`), JPEG (`image/jpeg`), PNG (`image/png`)
 * - Strict magic-byte signature verification (rejects spoofed extensions/headers)
 * - Maximum size: <= 10 MB (10,485,760 bytes)
 * - Deterministic private GCS path scoping: finance/<subId>/<instId>/<ts>-<sanitizedFilename>
 */

import crypto from 'crypto';
import {
  extensionForAttachmentMime,
  normalizeAttachmentMime,
  sanitizeGcsFilename,
} from './gcsStorageService';

export const MAX_FINANCE_PROOF_MB = 10;
export const MAX_FINANCE_PROOF_BYTES = 10 * 1024 * 1024; // 10,485,760 bytes

const ALLOWED_FINANCE_PROOF_MIMES = new Set([
  'application/pdf',
  'image/jpeg',
  'image/png',
]);

const DATA_URI_PATTERN = /^data:([a-zA-Z0-9.+_-]+\/[a-zA-Z0-9.+_-]+)(?:;[a-zA-Z0-9=._-]+)*;base64,([A-Za-z0-9+/=\s]+)$/;

export interface ValidatedFinanceProof {
  ok: true;
  buffer: Buffer;
  mimeType: 'application/pdf' | 'image/jpeg' | 'image/png';
  fileName: string;
  sizeBytes: number;
  sha256: string;
}

export interface RejectedFinanceProof {
  ok: false;
  statusCode: 400 | 413 | 415;
  code: 'PROOF_REQUIRED' | 'ASSET_TOO_LARGE' | 'UNSUPPORTED_MEDIA_TYPE' | 'INVALID_PROOF_FILE';
  message: string;
}

export type FinanceProofValidationOutcome = ValidatedFinanceProof | RejectedFinanceProof;

export function matchesFinanceProofMagicBytes(
  mimeType: string,
  buf: Buffer | Uint8Array
): boolean {
  if (!buf || buf.length < 4) return false;
  if (mimeType === 'application/pdf') {
    return buf[0] === 0x25 && buf[1] === 0x50 && buf[2] === 0x44 && buf[3] === 0x46; // %PDF
  }
  if (mimeType === 'image/jpeg') {
    return buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  }
  if (mimeType === 'image/png') {
    if (buf.length < 8) return false;
    return (
      buf[0] === 0x89 &&
      buf[1] === 0x50 &&
      buf[2] === 0x4e &&
      buf[3] === 0x47 &&
      buf[4] === 0x0d &&
      buf[5] === 0x0a &&
      buf[6] === 0x1a &&
      buf[7] === 0x0a
    );
  }
  return false;
}

export function validateFinanceProofInput(input: {
  fileData?: string | null;
  buffer?: Buffer | null;
  mimeType?: string | null;
  fileName?: string | null;
}): FinanceProofValidationOutcome {
  let rawBuffer: Buffer | null = null;
  let declaredMime = normalizeAttachmentMime(input.mimeType || '');

  if (input.buffer && Buffer.isBuffer(input.buffer)) {
    rawBuffer = input.buffer;
  } else if (typeof input.fileData === 'string' && input.fileData.trim()) {
    const trimmed = input.fileData.trim();
    const match = DATA_URI_PATTERN.exec(trimmed);
    if (!match) {
      return {
        ok: false,
        statusCode: 415,
        code: 'UNSUPPORTED_MEDIA_TYPE',
        message: 'Document proof must be a valid base64 data URI (PDF, JPG, or PNG).',
      };
    }
    declaredMime = normalizeAttachmentMime(match[1]);
    const cleanB64 = match[2].replace(/\s+/g, '');
    if (!cleanB64) {
      return {
        ok: false,
        statusCode: 400,
        code: 'PROOF_REQUIRED',
        message: 'Document proof file is empty.',
      };
    }
    rawBuffer = Buffer.from(cleanB64, 'base64');
  }

  if (!rawBuffer || rawBuffer.length === 0) {
    return {
      ok: false,
      statusCode: 400,
      code: 'PROOF_REQUIRED',
      message: 'Mandatory payment document proof (PDF, JPG, or PNG) is required.',
    };
  }

  if (rawBuffer.length > MAX_FINANCE_PROOF_BYTES) {
    const mb = (rawBuffer.length / (1024 * 1024)).toFixed(2);
    return {
      ok: false,
      statusCode: 413,
      code: 'ASSET_TOO_LARGE',
      message: `Document proof (${mb} MB) exceeds maximum limit of ${MAX_FINANCE_PROOF_MB} MB.`,
    };
  }

  if (!ALLOWED_FINANCE_PROOF_MIMES.has(declaredMime)) {
    return {
      ok: false,
      statusCode: 415,
      code: 'UNSUPPORTED_MEDIA_TYPE',
      message: `Unsupported document proof type '${declaredMime || 'unknown'}'. Allowed: PDF, JPG, PNG.`,
    };
  }

  if (!matchesFinanceProofMagicBytes(declaredMime, rawBuffer)) {
    return {
      ok: false,
      statusCode: 415,
      code: 'UNSUPPORTED_MEDIA_TYPE',
      message: `File header bytes do not match declared proof format '${declaredMime}'.`,
    };
  }

  const sanitizedName = sanitizeGcsFilename(
    input.fileName || undefined,
    declaredMime,
    'installment_proof'
  );
  const sha256 = crypto.createHash('sha256').update(rawBuffer).digest('hex');

  return {
    ok: true,
    buffer: rawBuffer,
    mimeType: declaredMime as 'application/pdf' | 'image/jpeg' | 'image/png',
    fileName: sanitizedName,
    sizeBytes: rawBuffer.length,
    sha256,
  };
}

export function buildFinanceProofStorageKey(params: {
  submissionId: string;
  installmentId: string;
  fileName: string;
  mimeType: string;
  timestampMs?: number;
}): string {
  const safeSub = (params.submissionId || 'unknown').replace(/[^a-zA-Z0-9_-]/g, '_');
  const safeInst = (params.installmentId || 'inst').replace(/[^a-zA-Z0-9_-]/g, '_');
  const ts = params.timestampMs ?? Date.now();
  const safeFile = sanitizeGcsFilename(
    params.fileName,
    params.mimeType,
    `proof.${extensionForAttachmentMime(params.mimeType)}`
  );
  return `finance/${safeSub}/${safeInst}/${ts}-${safeFile}`;
}
