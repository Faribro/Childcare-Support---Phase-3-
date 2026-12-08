/**
 * Server-Side Attachment Resolver for Survey PDF Export
 * Resolves private GCS / Tigris / inline data: / SVG attachments from a server-internal
 * record without ever exposing gcs:// URIs, bucket names, or storage keys.
 */

import sharp from 'sharp';
import { PDFDocument } from 'pdf-lib';

function toRealmUint8Array(buf: Uint8Array | Buffer): Uint8Array {
  if (buf instanceof Uint8Array) return buf;
  const raw = buf as unknown as ArrayLike<number>;
  const copy = new Uint8Array(raw.length);
  copy.set(raw);
  return copy;
}

export type CanonicalAttachmentSlot =
  | 'caregiverSignature'
  | 'passbookPhoto'
  | 'aadhaarCardPhoto'
  | 'childPhoto'
  | 'feeReceiptPhoto'
  | 'marksheetPhoto';

export interface CanonicalAttachmentMeta {
  slot: CanonicalAttachmentSlot;
  label: string;
  sectionRef: string;
  lookupFields: string[];
}

export const CANONICAL_ATTACHMENT_SLOTS: CanonicalAttachmentMeta[] = [
  {
    slot: 'caregiverSignature',
    label: 'Caregiver Signature / Thumb Impression',
    sectionRef: '1. Consent',
    lookupFields: [
      'signatureDataUrl',
      'signature_data_url',
      'signatureUrl',
      'signature_url',
      'signatureLink',
      'signaturePhotoUrl',
      'consentSignatureUrl',
      'caregiverSignature',
      'signatureAssetId',
      '6\nSignature /\nThumb Impression',
      '6\\nSignature /\\nThumb Impression',
      '6\nSignature / Thumb Impression',
      '6\\nSignature / Thumb Impression',
      'Signature /\nThumb Impression',
      '72\nSignature Link',
      '72\\nSignature Link',
      'Signature Link',
    ],
  },
  {
    slot: 'passbookPhoto',
    label: 'Bank Passbook Front Page',
    sectionRef: '3. Banking KYC',
    lookupFields: [
      'passbookPhotoUrl',
      'passbook_photo_url',
      'passbookProof',
      'passbookLink',
      '25\nPassbook Front Page Link',
      '25\\nPassbook Front Page Link',
      'Passbook Front Page Link',
    ],
  },
  {
    slot: 'aadhaarCardPhoto',
    label: 'Aadhaar Card (KYC)',
    sectionRef: '3. Banking KYC',
    lookupFields: [
      'aadhaarCardPhotoUrl',
      'aadhaar_card_photo_url',
      'aadhaarPhotoUrl',
      'aadhaarLink',
      '26\nAadhaar Card Link',
      '26\\nAadhaar Card Link',
      'Aadhaar Card Link',
    ],
  },
  {
    slot: 'childPhoto',
    label: 'Passport Size Photo of Child',
    sectionRef: '3. Banking KYC',
    lookupFields: [
      'childPhotoUrl',
      'child_photo_url',
      'childPhotoLink',
      '27\nPassport Size Photo Link',
      '27\\nPassport Size Photo Link',
      'Passport Size Photo Link',
    ],
  },
  {
    slot: 'feeReceiptPhoto',
    label: 'School Fee Receipt',
    sectionRef: '8. Expenses & Support',
    lookupFields: [
      'feeReceiptPhotoUrl',
      'fee_receipt_photo_url',
      'feeReceiptUrl',
      'feeReceiptLink',
      '64\nSchool Fee Receipt Link',
      '64\\nSchool Fee Receipt Link',
      'School Fee Receipt Link',
    ],
  },
  {
    slot: 'marksheetPhoto',
    label: 'Academic Marksheet / Certificate',
    sectionRef: '8. Expenses & Support',
    lookupFields: [
      'marksheetPhotoUrl',
      'marksheet_photo_url',
      'marksheetPhotoLink',
      '65\nMarksheet Photo Link',
      '65\\nMarksheet Photo Link',
      'Marksheet Photo Link',
    ],
  },
];

const DOC_ALIAS_TO_SLOT: Record<string, CanonicalAttachmentSlot> = {
  passbookphoto: 'passbookPhoto',
  passbook: 'passbookPhoto',
  passbookphotourl: 'passbookPhoto',
  bankpassbook: 'passbookPhoto',
  aadhaarcardphoto: 'aadhaarCardPhoto',
  aadhaar: 'aadhaarCardPhoto',
  aadhaarphotourl: 'aadhaarCardPhoto',
  aadhaarcardphotourl: 'aadhaarCardPhoto',
  childphoto: 'childPhoto',
  photo: 'childPhoto',
  childphotourl: 'childPhoto',
  feereceiptphoto: 'feeReceiptPhoto',
  feereceipt: 'feeReceiptPhoto',
  fee_receipt: 'feeReceiptPhoto',
  feereceiptphotourl: 'feeReceiptPhoto',
  marksheetphoto: 'marksheetPhoto',
  marksheet: 'marksheetPhoto',
  marksheetphotourl: 'marksheetPhoto',
  caregiversignature: 'caregiverSignature',
  signature: 'caregiverSignature',
  signaturedataurl: 'caregiverSignature',
  signatureurl: 'caregiverSignature',
};

export interface ResolvedPdfAttachment {
  slot: CanonicalAttachmentSlot;
  label: string;
  sectionRef: string;
  kind: 'image' | 'pdf' | 'error' | 'missing';
  uploadedAt?: string;
  imageBuffer?: Buffer;
  imageExt?: 'jpg' | 'png';
  width?: number;
  height?: number;
  pdfBuffer?: Buffer;
  pdfPageCount?: number;
  errorReason?: string;
  pageLabel?: string; // Assigned prior to Typst compile (e.g. "Page 1 (Consent)" or "Page 5")
}

function isUsableRawAssetRef(candidate: unknown): string | null {
  if (candidate === null || candidate === undefined) return null;

  if (typeof candidate === 'object') {
    const obj = candidate as Record<string, any>;
    const nested = [
      obj.cellFormula,
      obj.fileData,
      obj.dataUrl,
      obj.url,
      obj.gcsUri,
      obj.storagePath,
      obj.storageKey,
      obj.newFileId,
      obj.assetId,
      obj.ref,
    ];
    for (const nf of nested) {
      const resolved = isUsableRawAssetRef(nf);
      if (resolved) return resolved;
    }
    return null;
  }

  if (typeof candidate !== 'string') return null;
  const trimmed = candidate.trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();

  if (
    trimmed === 'Restricted Document' ||
    trimmed === '—' ||
    trimmed === '-' ||
    trimmed === 'N/A' ||
    lower === 'n/a' ||
    lower === 'none' ||
    lower === 'null' ||
    lower === 'undefined' ||
    lower === 'pending' ||
    lower === 'missing' ||
    lower === 'captured_local' ||
    lower === 'not uploaded' ||
    lower === 'not submitted' ||
    lower === 'no fee receipt' ||
    lower === 'no marksheet' ||
    lower === 'data_url_stored_pending_auth' ||
    lower.startsWith('/api/submissions/')
  ) {
    return null;
  }

  if (
    trimmed.startsWith('data:') ||
    trimmed.startsWith('http://') ||
    trimmed.startsWith('https://') ||
    trimmed.startsWith('gcs://') ||
    trimmed.startsWith('gs://') ||
    trimmed.startsWith('asset://') ||
    trimmed.startsWith('storage://') ||
    trimmed.startsWith('s3://') ||
    trimmed.startsWith('urn:asset:') ||
    trimmed.startsWith('<svg') ||
    trimmed.startsWith('=')
  ) {
    return trimmed;
  }

  if (trimmed.startsWith('/')) {
    return `storage://${trimmed.replace(/^\/+/, '')}`;
  }

  return trimmed;
}

function unwrapFormula(ref: string): string {
  const trimmed = ref.trim();
  if (trimmed.startsWith('=')) {
    const urlMatch = trimmed.match(/=HYPERLINK\(\s*["']([^"']+)["']/i);
    if (urlMatch && urlMatch[1]?.trim()) {
      return urlMatch[1].trim();
    }
  }
  return trimmed;
}

function findRawRefAndUploadDate(
  record: Record<string, any>,
  meta: CanonicalAttachmentMeta
): { rawRef: string | null; uploadedAt?: string } {
  const scopes: any[] = [record];
  if (record.payload && typeof record.payload === 'object') scopes.push(record.payload);
  if (record.raw_payload && typeof record.raw_payload === 'object') scopes.push(record.raw_payload);

  const candidates: any[] = [];
  let uploadedAt: string | undefined;

  // Check assetHistory latest timestamp for this slot
  for (const s of scopes) {
    if (Array.isArray(s?.assetHistory)) {
      const matchingHist = [...s.assetHistory]
        .reverse()
        .find((entry: any) => DOC_ALIAS_TO_SLOT[String(entry?.docType || '').trim().toLowerCase()] === meta.slot);
      if (matchingHist?.uploadedAt || matchingHist?.replacedAt || matchingHist?.timestamp) {
        uploadedAt = String(matchingHist.uploadedAt || matchingHist.replacedAt || matchingHist.timestamp);
        break;
      }
    }
  }

  for (const s of scopes) {
    for (const field of meta.lookupFields) {
      if (s && s[field] !== undefined) {
        candidates.push(s[field]);
      }
    }

    const bankings = [s?.bankingAndKyc, s?.bankDetails].filter(Boolean);
    const edus = [s?.educationExpenses, s?.education].filter(Boolean);
    const consents = [s?.caregiverConsent, s?.consent].filter(Boolean);

    if (meta.slot === 'passbookPhoto') {
      for (const b of bankings) candidates.push(b.passbookPhotoUrl, b.passbook_photo_url, b.passbookProof, b.passbookLink);
    } else if (meta.slot === 'aadhaarCardPhoto') {
      for (const b of bankings) candidates.push(b.aadhaarCardPhotoUrl, b.aadhaar_card_photo_url, b.aadhaarPhotoUrl, b.aadhaarLink);
    } else if (meta.slot === 'childPhoto') {
      for (const b of bankings) candidates.push(b.childPhotoUrl, b.child_photo_url, b.childPhotoLink);
    } else if (meta.slot === 'feeReceiptPhoto') {
      for (const e of edus) candidates.push(e.feeReceiptPhotoUrl, e.fee_receipt_photo_url, e.feeReceiptUrl, e.feeReceiptLink);
    } else if (meta.slot === 'marksheetPhoto') {
      for (const e of edus) candidates.push(e.marksheetPhotoUrl, e.marksheet_photo_url, e.marksheetPhotoLink);
    } else if (meta.slot === 'caregiverSignature') {
      for (const c of consents) {
        candidates.push(
          c.signatureDataUrl,
          c.signature_data_url,
          c.signatureUrl,
          c.signature_url,
          c.caregiverSignature,
          c.signatureAssetId
        );
        if (!uploadedAt && c.consentCapturedAt) uploadedAt = String(c.consentCapturedAt);
      }
    }

    if (Array.isArray(s?.attachments)) {
      const matchingAtts = [...s.attachments]
        .reverse()
        .filter((att: any) => DOC_ALIAS_TO_SLOT[String(att?.docType || att?.type || '').trim().toLowerCase()] === meta.slot);
      for (const att of matchingAtts) {
        if (!uploadedAt && (att.uploadedAt || att.createdAt || att.timestamp)) {
          uploadedAt = String(att.uploadedAt || att.createdAt || att.timestamp);
        }
        candidates.push(att.cellFormula, att.fileData, att.dataUrl, att.url, att.gcsUri, att.storagePath, att.newFileId);
      }
    }
  }

  if (!uploadedAt) {
    const fallbackDate =
      record.submissionTime ||
      record.created_at ||
      record.createdAt ||
      record.updated_at ||
      record.lastUpdated;
    if (fallbackDate && typeof fallbackDate === 'string') {
      uploadedAt = fallbackDate;
    }
  }

  for (const cand of candidates) {
    const usable = isUsableRawAssetRef(cand);
    if (usable) {
      return { rawRef: unwrapFormula(usable), uploadedAt };
    }
  }

  return { rawRef: null, uploadedAt: undefined };
}

async function fetchRawAttachmentBytes(
  targetRef: string
): Promise<{ buffer: Buffer; contentType: string } | { errorReason: string }> {
  // 1. SVG data URL
  if (targetRef.startsWith('data:image/svg+xml')) {
    const commaIdx = targetRef.indexOf(',');
    const encoded = commaIdx !== -1 ? targetRef.substring(commaIdx + 1) : '';
    const svgText = targetRef.includes(';base64,')
      ? Buffer.from(encoded, 'base64').toString('utf8')
      : decodeURIComponent(encoded);
    return { buffer: Buffer.from(svgText, 'utf8'), contentType: 'image/svg+xml' };
  }

  // 2. Binary image data URL
  if (targetRef.startsWith('data:image/')) {
    const mimeMatch = targetRef.match(/^data:(image\/[a-zA-Z0-9\+\-\.]+)(;charset=[^;]+)?(;base64)?,([\s\S]+)$/i);
    if (mimeMatch) {
      const mime = mimeMatch[1].toLowerCase();
      const isBase64 = Boolean(mimeMatch[3]);
      const rawData = mimeMatch[4];
      const buffer = isBase64 ? Buffer.from(rawData, 'base64') : Buffer.from(decodeURIComponent(rawData), 'utf8');
      return { buffer, contentType: mime };
    }
  }

  // 3. PDF data URL
  if (targetRef.startsWith('data:application/pdf')) {
    const commaIdx = targetRef.indexOf(',');
    const body = commaIdx !== -1 ? targetRef.substring(commaIdx + 1) : targetRef;
    const isBase64 = targetRef.substring(0, commaIdx !== -1 ? commaIdx : undefined).includes(';base64');
    const buffer = isBase64 ? Buffer.from(body, 'base64') : Buffer.from(decodeURIComponent(body), 'utf8');
    return { buffer, contentType: 'application/pdf' };
  }

  // 4. Raw SVG markup
  if (targetRef.trim().startsWith('<svg')) {
    return { buffer: Buffer.from(targetRef.trim(), 'utf8'), contentType: 'image/svg+xml' };
  }

  // 5a. Private GCS protocol URI
  if (
    targetRef.startsWith('gcs://') ||
    targetRef.startsWith('gs://') ||
    (process.env.STORAGE_PROVIDER === 'gcs' && (targetRef.startsWith('asset://') || targetRef.startsWith('storage://')))
  ) {
    try {
      const normalizedUri = targetRef.startsWith('gs://') ? `gcs://${targetRef.slice(5)}` : targetRef;
      const { GcsStorageService } = await import('@/lib/server/gcsStorageService');
      const gcs = new GcsStorageService();
      const res = await gcs.fetchAttachment(normalizedUri);
      if (res.status === 'SUCCESS' && res.buffer) {
        return { buffer: res.buffer, contentType: res.contentType || 'application/octet-stream' };
      }
      if (res.status === 'NOT_FOUND') {
        return { errorReason: 'Uploaded file record exists but object was not found in private storage.' };
      }
      return { errorReason: 'Unable to retrieve uploaded document from private storage.' };
    } catch {
      return { errorReason: 'Unable to retrieve uploaded document from private storage.' };
    }
  }

  // 5b. Tigris / S3 private protocol URI
  if (
    targetRef.startsWith('asset://') ||
    targetRef.startsWith('storage://') ||
    targetRef.startsWith('s3://') ||
    targetRef.startsWith('urn:asset:')
  ) {
    const bucket = process.env.S3_BUCKET_NAME || process.env.TIGRIS_BUCKET;
    if (!process.env.AWS_ACCESS_KEY_ID || !process.env.AWS_SECRET_ACCESS_KEY || !bucket) {
      return { errorReason: 'Private object storage is unconfigured in this runtime environment.' };
    }
    try {
      const { S3Client, GetObjectCommand } = await import('@aws-sdk/client-s3');
      const s3 = new S3Client({
        region: process.env.AWS_REGION || 'auto',
        endpoint: process.env.AWS_ENDPOINT_URL_S3,
        credentials: {
          accessKeyId: process.env.AWS_ACCESS_KEY_ID,
          secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
        },
      });
      let key = targetRef.replace(/^(asset|storage|s3|urn:asset):\/\/?/, '');
      if (bucket && key.startsWith(`${bucket}/`)) {
        key = key.substring(bucket.length + 1);
      }
      const s3Res = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
      if (!s3Res.Body) {
        return { errorReason: 'Stored object returned empty content.' };
      }
      const bytes = await s3Res.Body.transformToByteArray();
      return {
        buffer: Buffer.from(bytes),
        contentType: s3Res.ContentType || 'application/octet-stream',
      };
    } catch {
      return { errorReason: 'Unable to retrieve uploaded document from private storage.' };
    }
  }

  return { errorReason: 'Document reference uses an unsupported external scheme and cannot be embedded.' };
}

function isPdfBufferOrMime(buf: Buffer, contentType: string): boolean {
  if (contentType.toLowerCase().includes('application/pdf')) return true;
  return buf.length >= 4 && buf.subarray(0, 4).toString('ascii') === '%PDF';
}

/**
 * Resolves and optimizes all 6 canonical attachments for PDF embedding.
 * Compresses raster photos via sharp (max 1600px JPEG Q80) to stay within 512Mi Cloud Run RAM,
 * validates uploaded PDFs with pdf-lib, and returns structured error fallbacks instead of crashing.
 */
export async function resolveAllSubmissionAttachments(
  record: Record<string, any>
): Promise<ResolvedPdfAttachment[]> {
  const results: ResolvedPdfAttachment[] = [];

  for (const meta of CANONICAL_ATTACHMENT_SLOTS) {
    const { rawRef, uploadedAt } = findRawRefAndUploadDate(record, meta);
    if (!rawRef) {
      results.push({
        slot: meta.slot,
        label: meta.label,
        sectionRef: meta.sectionRef,
        kind: 'missing',
      });
      continue;
    }

    const fetched = await fetchRawAttachmentBytes(rawRef);
    if ('errorReason' in fetched) {
      results.push({
        slot: meta.slot,
        label: meta.label,
        sectionRef: meta.sectionRef,
        kind: 'error',
        uploadedAt,
        errorReason: fetched.errorReason,
      });
      continue;
    }

    const { buffer, contentType } = fetched;
    if (isPdfBufferOrMime(buffer, contentType)) {
      try {
        const parsedPdf = await PDFDocument.load(toRealmUint8Array(buffer), { ignoreEncryption: false });
        if (parsedPdf.isEncrypted || parsedPdf.getPageCount() === 0) {
          results.push({
            slot: meta.slot,
            label: meta.label,
            sectionRef: meta.sectionRef,
            kind: 'error',
            uploadedAt,
            errorReason: 'Uploaded PDF is encrypted or contains zero readable pages.',
          });
        } else {
          results.push({
            slot: meta.slot,
            label: meta.label,
            sectionRef: meta.sectionRef,
            kind: 'pdf',
            uploadedAt,
            pdfBuffer: buffer,
            pdfPageCount: parsedPdf.getPageCount(),
          });
        }
      } catch {
        results.push({
          slot: meta.slot,
          label: meta.label,
          sectionRef: meta.sectionRef,
          kind: 'error',
          uploadedAt,
          errorReason: 'Uploaded PDF could not be parsed (corrupt or password-protected).',
        });
      }
      continue;
    }

    // Image normalization via sharp
    try {
      const pipeline = sharp(buffer, { failOn: 'none', density: 180 }).rotate();
      if (meta.slot === 'caregiverSignature') {
        const { data, info } = await pipeline
          .resize({ width: 960, height: 320, fit: 'inside', withoutEnlargement: true })
          .flatten({ background: '#FFFDF9' })
          .png({ compressionLevel: 9 })
          .toBuffer({ resolveWithObject: true });

        results.push({
          slot: meta.slot,
          label: meta.label,
          sectionRef: meta.sectionRef,
          kind: 'image',
          uploadedAt,
          imageBuffer: data,
          imageExt: 'png',
          width: info.width,
          height: info.height,
        });
      } else {
        const { data, info } = await pipeline
          .resize({ width: 1600, height: 1600, fit: 'inside', withoutEnlargement: true })
          .flatten({ background: '#FFFDF9' })
          .jpeg({ quality: 80, mozjpeg: true })
          .toBuffer({ resolveWithObject: true });

        results.push({
          slot: meta.slot,
          label: meta.label,
          sectionRef: meta.sectionRef,
          kind: 'image',
          uploadedAt,
          imageBuffer: data,
          imageExt: 'jpg',
          width: info.width,
          height: info.height,
        });
      }
    } catch {
      results.push({
        slot: meta.slot,
        label: meta.label,
        sectionRef: meta.sectionRef,
        kind: 'error',
        uploadedAt,
        errorReason: 'Attached image could not be decoded for PDF embedding.',
      });
    }
  }

  return results;
}
