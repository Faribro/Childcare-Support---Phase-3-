import { NextRequest, NextResponse } from 'next/server';
import { canonicalSubmissionAdapter } from '@/lib/server/canonicalSubmissionAdapter';
import {
  resolveUserAccessScope,
  evaluateRecordAccess,
  logSecurityEvent,
} from '@/lib/server/authorisation';
import { validateAssetPayload } from '@/lib/server/assetValidation';
import { buildRateLimitHeaders, checkUserAwareRateLimit } from '@/lib/server/rateLimit';

export const dynamic = 'force-dynamic';
export const fetchCache = 'force-no-store';
export const revalidate = 0;

const ASSET_NO_STORE_HEADERS = {
  'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0',
  Pragma: 'no-cache',
  Vary: 'Cookie, Authorization',
};

export async function POST(
  req: NextRequest,
  { params }: { params: { submissionId: string } }
) {
  const requestId = `req-asset-${Date.now().toString(36)}-${Math.random().toString(36).substring(2, 6)}`;

  try {
    const scope = await resolveUserAccessScope(req);
    const rl = checkUserAwareRateLimit({
      req,
      namespace: 'asset_upload',
      perUserLimit: 200,
      sharedIpLimit: 800,
      windowMs: 60 * 1000,
      userId: scope.userId,
      isVerifiedUser: scope.isVerified,
    });
    if (!rl.allowed) {
      return NextResponse.json(
        {
          status: 'error',
          code: 'RATE_LIMIT_EXCEEDED',
          message: 'Too many asset upload requests. Please wait a minute and retry.',
          requestId,
        },
        { status: 429, headers: { ...ASSET_NO_STORE_HEADERS, ...buildRateLimitHeaders(rl) } }
      );
    }

    const submissionId = params.submissionId;
    if (!submissionId) {
      return NextResponse.json(
        { status: 'error', code: 'INVALID_ID', message: 'Missing submissionId parameter' },
        { status: 400, headers: ASSET_NO_STORE_HEADERS }
      );
    }

    if (!scope.isVerified) {
      logSecurityEvent({
        actor: scope.userId,
        actorRole: scope.role,
        eventType: 'ACCESS_DENIED',
        outcome: 'DENY',
        targetResource: submissionId,
        details: 'Unverified caller denied on POST /api/submissions/[submissionId]/asset',
      });
      return NextResponse.json(
        {
          status: 'error',
          code: 'UNAUTHORIZED',
          message: 'Authentication required to upload or update submission assets.',
          requestId,
        },
        { status: 401, headers: ASSET_NO_STORE_HEADERS }
      );
    }

    const isStateEvaluatorWithEdit = scope.role === 'STATE_REVIEWER' && scope.canEdit === true;
    const isFieldWorker = scope.role === 'FIELD_USER';
    if (scope.role !== 'ADMIN' && !isStateEvaluatorWithEdit && !isFieldWorker) {
      logSecurityEvent({
        actor: scope.userId,
        actorRole: scope.role,
        eventType: 'ACCESS_DENIED',
        outcome: 'DENY',
        targetResource: submissionId,
        details: `Caller role '${scope.role}' forbidden to upload assets (requires ADMIN, authorized STATE_REVIEWER with edit, or FIELD_USER)`,
      });
      return NextResponse.json(
        {
          status: 'error',
          code: 'FORBIDDEN',
          message: 'Asset upload is restricted to verified Administrator role. State Evaluators and Leadership operate under read-only or non-upload policies.',
          requestId,
        },
        { status: 403, headers: ASSET_NO_STORE_HEADERS }
      );
    }

    let rawBody: any;
    try {
      rawBody = await req.json();
    } catch {
      return NextResponse.json(
        { status: 'error', code: 'MALFORMED_JSON', message: 'Malformed JSON body' },
        { status: 400, headers: ASSET_NO_STORE_HEADERS }
      );
    }

    const { docType, fileData, documentOperationId, expectedVersion, expectedCurrentCellStateHash } = rawBody || {};

    if (!docType || typeof docType !== 'string') {
      return NextResponse.json(
        { status: 'error', code: 'VALIDATION_ERROR', message: 'Missing required field: docType' },
        { status: 400, headers: ASSET_NO_STORE_HEADERS }
      );
    }

    if (!fileData || typeof fileData !== 'string') {
      return NextResponse.json(
        { status: 'error', code: 'VALIDATION_ERROR', message: 'Missing required field: fileData' },
        { status: 400, headers: ASSET_NO_STORE_HEADERS }
      );
    }

    const assetCheck = validateAssetPayload(fileData, docType);
    if (!assetCheck.valid) {
      return NextResponse.json(
        {
          status: 'error',
          code: assetCheck.code || 'VALIDATION_ERROR',
          message: assetCheck.message || 'Invalid asset upload.',
          requestId,
        },
        { status: assetCheck.statusCode || 422, headers: ASSET_NO_STORE_HEADERS }
      );
    }

    if (expectedVersion === undefined || expectedVersion === null || typeof expectedVersion !== 'number' || !Number.isInteger(expectedVersion) || expectedVersion < 1) {
      return NextResponse.json(
        { status: 'error', code: 'VALIDATION_ERROR', message: 'Missing or invalid required field: expectedVersion (must be positive integer)' },
        { status: 400, headers: ASSET_NO_STORE_HEADERS }
      );
    }

    if (!expectedCurrentCellStateHash || typeof expectedCurrentCellStateHash !== 'string' || !/^[a-fA-F0-9]{64}$/.test(expectedCurrentCellStateHash.trim())) {
      return NextResponse.json(
        { status: 'error', code: 'VALIDATION_ERROR', message: 'Missing or invalid required field: expectedCurrentCellStateHash (must be 64-character hex SHA-256 hash)' },
        { status: 400, headers: ASSET_NO_STORE_HEADERS }
      );
    }

    // Enforce FIELD_USER own-record policy, STATE_REVIEWER approval locks, and non-wildcard state/district boundaries
    if (scope.role === 'FIELD_USER' || scope.role === 'STATE_REVIEWER' || !scope.allowedStates.includes('*') || !scope.allowedDistricts.includes('*')) {
      const existing = await canonicalSubmissionAdapter.getSubmission(submissionId, 'supervisor', {
        includeRawStorageRefs: true,
      });
      if (existing.status !== 'success' || !existing.data) {
        return NextResponse.json(
          { status: 'error', code: 'NOT_FOUND', message: `Record ${submissionId} not found`, requestId },
          { status: 404, headers: ASSET_NO_STORE_HEADERS }
        );
      }
      if (existing.status === 'success' && existing.data) {
        const access = evaluateRecordAccess(scope, existing.data, 'document upload');
        if (!access.allowed) {
          logSecurityEvent({
            actor: scope.userId,
            actorRole: scope.role,
            eventType: access.eventType || 'ACCESS_DENIED',
            outcome: 'DENY',
            targetResource: submissionId,
            scope: `state=${access.recordState},district=${access.recordDistrict || ''}`,
            details: access.details,
          });
          return NextResponse.json(
            {
              status: 'error',
              code: access.code,
              message: access.message,
              requestId,
            },
            { status: access.statusCode || 403, headers: ASSET_NO_STORE_HEADERS }
          );
        }

        const isApproved = Boolean(
          existing.data.isApproved === true ||
          existing.data.approvedAllianceIndia === 'APPROVED' ||
          existing.data.approvalStatus === 'APPROVED' ||
          existing.data['67\nApproved Alliance India'] === 'APPROVED'
        );

        if (isApproved && scope.role === 'STATE_REVIEWER') {
          const isBankDoc = docType.toLowerCase().includes('passbook');
          if (!isBankDoc) {
            logSecurityEvent({
              actor: scope.userId,
              actorRole: scope.role,
              eventType: 'ACCESS_DENIED',
              outcome: 'DENY',
              targetResource: submissionId,
              details: 'State reviewer attempted to upload or replace child/education document on a Leadership-approved record.',
            });
            return NextResponse.json(
              {
                status: 'error',
                code: 'RECORD_LOCKED_APPROVED',
                message: 'This assessment has been approved by Leadership. Only Administrator or Leadership users may upload or replace child or education documents after approval.',
                requestId,
              },
              { status: 403, headers: ASSET_NO_STORE_HEADERS }
            );
          }
        }

        if (scope.role === 'FIELD_USER' && isApproved) {
          // Field worker can upload outstanding banking documents (passbook / passbookPhoto),
          // but cannot overwrite intake/child/education documents.
          const isBankDoc = docType.toLowerCase().includes('passbook');
          if (!isBankDoc) {
            logSecurityEvent({
              actor: scope.userId,
              actorRole: scope.role,
              eventType: 'ACCESS_DENIED',
              outcome: 'DENY',
              targetResource: submissionId,
              details: 'Field worker attempted to upload child document on a Leadership-approved record.',
            });
            return NextResponse.json(
              {
                status: 'error',
                code: 'RECORD_LOCKED_APPROVED',
                message: 'This assessment has been approved by Leadership and supporting documents are permanently locked. Post-approval bank passbook documents may still be uploaded.',
                requestId,
              },
              { status: 403, headers: ASSET_NO_STORE_HEADERS }
            );
          }
        }
      }
    }

    const result = await canonicalSubmissionAdapter.updateAsset({
      submissionId,
      docType,
      fileData,
      documentOperationId,
      expectedVersion,
      expectedCurrentCellStateHash,
      requestId,
    });

    if (result.status === 'error' || result.status === 'conflict') {
      return NextResponse.json(
        {
          status: result.status,
          code: result.code || (result.status === 'conflict' ? 'OCC_CONFLICT' : 'UPSTREAM_FAILURE'),
          message: result.message || 'Failed to update asset',
          requestId,
        },
        { status: result.statusCode || (result.status === 'conflict' ? 409 : 500) }
      );
    }

    const safeAssetUrl = `/api/submissions/${encodeURIComponent(result.remoteSubmissionId || submissionId)}/asset?docType=${encodeURIComponent(result.docType || docType)}`;
    return NextResponse.json(
      {
        status: 'success',
        acknowledged: true,
        submissionId: result.remoteSubmissionId || submissionId,
        uniqueId: result.uniqueId || submissionId,
        slotPrefix: result.docType || docType,
        docType: result.docType || docType,
        assetUrl: safeAssetUrl,
        version: result.version || result.revisionNumber,
        newRevision: result.version || result.revisionNumber,
        assetStatus: result.assetStatus || 'UPLOADED',
        updatedAt: result.updatedAt,
        requestId,
      },
      { status: 200, headers: ASSET_NO_STORE_HEADERS }
    );
  } catch (err: any) {
    console.error('POST /api/submissions/[submissionId]/asset error:', err?.message || 'Unknown error');
    return NextResponse.json(
      { status: 'error', code: 'INTERNAL_ERROR', message: 'Internal server error', requestId },
      { status: 500 }
    );
  }
}

/**
 * GET /api/submissions/[submissionId]/asset?docType=<type>
 *
 * Authenticated document streaming and visual preview endpoint.
 * Serves verified and uploaded attachments (images, PDFs, SVGs) for authorized roles:
 * ADMIN, LEADERSHIP, and STATE_REVIEWER (within authorized geographic scope).
 */
export async function GET(
  req: NextRequest,
  { params }: { params: { submissionId: string } }
) {
  const submissionId = params.submissionId;
  if (!submissionId) {
    return NextResponse.json(
      { status: 'error', code: 'INVALID_ID', message: 'Missing submissionId parameter' },
      { status: 400, headers: ASSET_NO_STORE_HEADERS }
    );
  }

  const scope = await resolveUserAccessScope(req);
  if (!scope.isVerified) {
    logSecurityEvent({
      actor: scope.userId,
      actorRole: scope.role,
      eventType: 'AUTH_FAILURE',
      outcome: 'DENY',
      targetResource: submissionId,
      details: 'Unauthenticated caller denied on GET /api/submissions/[submissionId]/asset',
    });
    return NextResponse.json(
      {
        status: 'error',
        code: 'UNAUTHORIZED',
        message: 'Authentication required to view document attachments.',
      },
      { status: 401, headers: ASSET_NO_STORE_HEADERS }
    );
  }

  // Extract requested document type and disposition mode
  const { searchParams } = new URL(req.url);
  const rawDocType = (searchParams.get('docType') || searchParams.get('type') || '').trim();
  const normalizedDocTypeLower = rawDocType.toLowerCase();
  const downloadParam = (searchParams.get('download') || '').trim().toLowerCase();
  const dispositionMode = downloadParam === '1' || downloadParam === 'true' ? 'attachment' : 'inline';

  type CanonicalAssetKey =
    | 'passbookPhoto'
    | 'aadhaarCardPhoto'
    | 'childPhoto'
    | 'feeReceiptPhoto'
    | 'marksheetPhoto'
    | 'caregiverSignature';

  const aliasToCanonical: Record<string, CanonicalAssetKey> = {
    passbookphoto: 'passbookPhoto',
    passbook: 'passbookPhoto',
    passbookphotourl: 'passbookPhoto',
    aadhaarcardphoto: 'aadhaarCardPhoto',
    aadhaar: 'aadhaarCardPhoto',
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

  const canonicalKey = aliasToCanonical[normalizedDocTypeLower];

  // Canonical document field mapping
  const docTypeMap: Record<CanonicalAssetKey, string[]> = {
    passbookPhoto: [
      'passbookPhotoUrl',
      'passbook_photo_url',
      'passbookProof',
      'passbookLink',
      '25\nPassbook Front Page Link',
      '25\\nPassbook Front Page Link',
      'Passbook Front Page Link',
      'passbook front page link',
    ],
    aadhaarCardPhoto: [
      'aadhaarCardPhotoUrl',
      'aadhaar_card_photo_url',
      'aadhaarPhotoUrl',
      'aadhaarLink',
      '26\nAadhaar Card Link',
      '26\\nAadhaar Card Link',
      'Aadhaar Card Link',
      'aadhaar card link',
    ],
    childPhoto: [
      'childPhotoUrl',
      'child_photo_url',
      'childPhotoLink',
      '27\nPassport Size Photo Link',
      '27\\nPassport Size Photo Link',
      'Passport Size Photo Link',
      'passport size photo link',
    ],
    feeReceiptPhoto: [
      'feeReceiptPhotoUrl',
      'fee_receipt_photo_url',
      'feeReceiptUrl',
      'feeReceiptLink',
      '64\nSchool Fee Receipt Link',
      '64\\nSchool Fee Receipt Link',
      'School Fee Receipt Link',
      'school fee receipt link',
    ],
    marksheetPhoto: [
      'marksheetPhotoUrl',
      'marksheet_photo_url',
      'marksheetPhotoLink',
      '65\nMarksheet Photo Link',
      '65\\nMarksheet Photo Link',
      'Marksheet Photo Link',
      'marksheet photo link',
    ],
    caregiverSignature: [
      'signatureDataUrl',
      'signature_data_url',
      'signatureUrl',
      'signature_url',
      'signatureLink',
      'signaturePhotoUrl',
      'consentSignatureUrl',
      'caregiverSignature',
      '6\nSignature /\nThumb Impression',
      '6\\nSignature /\\nThumb Impression',
      '6\nSignature / Thumb Impression',
      '6\\nSignature / Thumb Impression',
      'Signature /\nThumb Impression',
      '72\nSignature Link',
      '72\\nSignature Link',
      'Signature Link',
    ],
  };

  if (!canonicalKey) {
    return NextResponse.json(
      {
        status: 'error',
        code: 'INVALID_DOC_TYPE',
        message: 'Invalid or unsupported document type. Supported: passbookPhoto, aadhaarCardPhoto, childPhoto, feeReceiptPhoto, marksheetPhoto, caregiverSignature.',
      },
      { status: 400, headers: ASSET_NO_STORE_HEADERS }
    );
  }

  const lookupFields = docTypeMap[canonicalKey];

  // Server-internal lookup for underlying storage ref (never exposed to browser)
  const result = await canonicalSubmissionAdapter.getSubmission(submissionId, 'caseworker', {
    includeRawStorageRefs: true,
  });
  if (result.status === 'error' || !result.data) {
    return NextResponse.json(
      {
        status: 'error',
        code: result.code || 'NOT_FOUND',
        message: result.message || `Record ${submissionId} not found`,
      },
      { status: result.statusCode || 404, headers: ASSET_NO_STORE_HEADERS }
    );
  }

  const record = result.data;

  // Record ownership and geographic scope enforcement
  const access = evaluateRecordAccess(scope, record, 'document attachment');
  if (!access.allowed) {
    logSecurityEvent({
      actor: scope.userId,
      actorRole: scope.role,
      eventType: access.eventType || 'ACCESS_DENIED',
      outcome: 'DENY',
      targetResource: `${submissionId}:${rawDocType}`,
      scope: `state=${access.recordState},district=${access.recordDistrict || ''}`,
      details: access.details,
    });
    return NextResponse.json(
      {
        status: 'error',
        code: access.code,
        message: access.message,
      },
      { status: access.statusCode || 403, headers: ASSET_NO_STORE_HEADERS }
    );
  }

  const extractUsableAssetRef = (candidate: any): string | null => {
    if (candidate === null || candidate === undefined) return null;

    if (typeof candidate === 'object') {
      const obj = candidate as Record<string, any>;
      const nestedFields = [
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
      for (const nf of nestedFields) {
        const extracted = extractUsableAssetRef(nf);
        if (extracted) return extracted;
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
  };

  // Collect ordered candidate containers (root, unwrapped payload, raw_payload)
  const recordScopes: any[] = [record];
  if (record.payload && typeof record.payload === 'object') recordScopes.push(record.payload);
  if (record.raw_payload && typeof record.raw_payload === 'object') recordScopes.push(record.raw_payload);

  const candidateValues: any[] = [];
  for (const scopeObj of recordScopes) {
    for (const field of lookupFields) {
      if (scopeObj && scopeObj[field] !== undefined) {
        candidateValues.push(scopeObj[field]);
      }
    }

    const bankings = [scopeObj?.bankingAndKyc, scopeObj?.bankDetails].filter(Boolean);
    const edus = [scopeObj?.educationExpenses, scopeObj?.education].filter(Boolean);
    const consents = [scopeObj?.caregiverConsent, scopeObj?.consent].filter(Boolean);

    if (canonicalKey === 'passbookPhoto') {
      for (const b of bankings) {
        candidateValues.push(b.passbookPhotoUrl, b.passbook_photo_url, b.passbookProof, b.passbookLink);
      }
    } else if (canonicalKey === 'aadhaarCardPhoto') {
      for (const b of bankings) {
        candidateValues.push(b.aadhaarCardPhotoUrl, b.aadhaar_card_photo_url, b.aadhaarPhotoUrl, b.aadhaarLink);
      }
    } else if (canonicalKey === 'childPhoto') {
      for (const b of bankings) {
        candidateValues.push(b.childPhotoUrl, b.child_photo_url, b.childPhotoLink);
      }
    } else if (canonicalKey === 'feeReceiptPhoto') {
      for (const e of edus) {
        candidateValues.push(e.feeReceiptPhotoUrl, e.fee_receipt_photo_url, e.feeReceiptUrl, e.feeReceiptLink);
      }
    } else if (canonicalKey === 'marksheetPhoto') {
      for (const e of edus) {
        candidateValues.push(e.marksheetPhotoUrl, e.marksheet_photo_url, e.marksheetPhotoLink);
      }
    } else if (canonicalKey === 'caregiverSignature') {
      for (const c of consents) {
        candidateValues.push(
          c.signatureDataUrl,
          c.signature_data_url,
          c.signatureUrl,
          c.signature_url,
          c.caregiverSignature,
          c.signatureAssetId
        );
      }
    }

    if (Array.isArray(scopeObj?.attachments)) {
      const matchingAttachments = [...scopeObj.attachments]
        .reverse()
        .filter((att: any) => {
          const attType = String(att?.docType || att?.type || '').trim().toLowerCase();
          return aliasToCanonical[attType] === canonicalKey;
        });
      for (const att of matchingAttachments) {
        candidateValues.push(att.cellFormula, att.fileData, att.dataUrl, att.url, att.gcsUri, att.storagePath, att.newFileId);
      }
    }
  }

  let docValue: string | null = null;
  for (const cand of candidateValues) {
    const resolved = extractUsableAssetRef(cand);
    if (resolved) {
      docValue = resolved;
      break;
    }
  }

  // Handle case where document is missing or placeholder
  if (!docValue) {
    return NextResponse.json(
      {
        status: 'error',
        code: 'DOCUMENT_NOT_FOUND',
        message: `No ${rawDocType} document is attached to this assessment record.`,
      },
      { status: 404, headers: ASSET_NO_STORE_HEADERS }
    );
  }

  logSecurityEvent({
    actor: scope.userId,
    actorRole: scope.role,
    eventType: 'RECORD_ACCESSED',
    outcome: 'ALLOW',
    targetResource: `${submissionId}:${rawDocType}`,
    details: `Document ${rawDocType} served to ${scope.name || scope.userId} (${scope.role})`,
  });

  let targetRef = typeof docValue === 'string' ? docValue.trim() : JSON.stringify(docValue);

  // Unwrap formula if stored as =HYPERLINK("...", "...")
  if (targetRef.startsWith('=')) {
    const urlMatch = targetRef.match(/=HYPERLINK\(\s*["']([^"']+)["']/i);
    if (urlMatch && urlMatch[1].trim()) {
      targetRef = urlMatch[1].trim();
    }
  }

  // 1. Handle SVG Data URL
  if (targetRef.startsWith('data:image/svg+xml')) {
    const commaIndex = targetRef.indexOf(',');
    const encodedSvg = commaIndex !== -1 ? targetRef.substring(commaIndex + 1) : '';
    const svgText = targetRef.includes(';base64,')
      ? Buffer.from(encodedSvg, 'base64').toString('utf8')
      : decodeURIComponent(encodedSvg);

    return new Response(svgText, {
      status: 200,
      headers: {
        'Content-Type': 'image/svg+xml; charset=utf-8',
        'Content-Length': String(Buffer.byteLength(svgText, 'utf8')),
        'Content-Disposition': `${dispositionMode}; filename="${rawDocType}.svg"`,
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'SAMEORIGIN',
        'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'self'",
        ...ASSET_NO_STORE_HEADERS,
      },
    });
  }

  // 2. Handle Binary Image Data URLs (PNG, JPEG, WebP, GIF)
  if (targetRef.startsWith('data:image/')) {
    const mimeMatch = targetRef.match(/^data:(image\/[a-zA-Z0-9\+\-\.]+)(;charset=[^;]+)?(;base64)?,(.+)$/i);
    if (mimeMatch) {
      const mime = mimeMatch[1].toLowerCase();
      const isBase64 = Boolean(mimeMatch[3]);
      const rawData = mimeMatch[4];
      const buffer = isBase64 ? Buffer.from(rawData, 'base64') : Buffer.from(decodeURIComponent(rawData), 'utf8');
      const ext = ALLOWED_MIME_TYPES[mime] || mime.split('/')[1] || 'png';
      return new Response(buffer, {
        status: 200,
        headers: {
          'Content-Type': mime,
          'Content-Length': String(buffer.length),
          'Content-Disposition': `${dispositionMode}; filename="${rawDocType}.${ext}"`,
          'X-Content-Type-Options': 'nosniff',
          'X-Frame-Options': 'SAMEORIGIN',
          ...ASSET_NO_STORE_HEADERS,
        },
      });
    }
  }

  // 3. Handle PDF Data URL
  if (targetRef.startsWith('data:application/pdf')) {
    const commaIndex = targetRef.indexOf(',');
    const base64Data = commaIndex !== -1 ? targetRef.substring(commaIndex + 1) : targetRef;
    const isBase64 = targetRef.substring(0, commaIndex !== -1 ? commaIndex : undefined).includes(';base64');
    const buffer = isBase64 ? Buffer.from(base64Data, 'base64') : Buffer.from(decodeURIComponent(base64Data), 'utf8');
    return new Response(buffer, {
      status: 200,
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Length': String(buffer.length),
        'Content-Disposition': `${dispositionMode}; filename="${rawDocType}.pdf"`,
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'SAMEORIGIN',
        ...ASSET_NO_STORE_HEADERS,
      },
    });
  }

  // 4. Handle Raw SVG text starting with <svg
  if (targetRef.trim().startsWith('<svg')) {
    const svgTrimmed = targetRef.trim();
    return new Response(svgTrimmed, {
      status: 200,
      headers: {
        'Content-Type': 'image/svg+xml; charset=utf-8',
        'Content-Length': String(Buffer.byteLength(svgTrimmed, 'utf8')),
        'Content-Disposition': `${dispositionMode}; filename="${rawDocType}.svg"`,
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'SAMEORIGIN',
        'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'self'",
        ...ASSET_NO_STORE_HEADERS,
      },
    });
  }

  // 5a. Handle Google Cloud Storage (GCS) private protocol URI (gcs:// or STORAGE_PROVIDER=gcs)
  if (
    targetRef.startsWith('gcs://') ||
    (process.env.STORAGE_PROVIDER === 'gcs' && (targetRef.startsWith('asset://') || targetRef.startsWith('storage://')))
  ) {
    try {
      const { GcsStorageService } = await import('@/lib/server/gcsStorageService');
      const gcsService = new GcsStorageService();
      const fetchRes = await gcsService.fetchAttachment(targetRef);

      if (fetchRes.status === 'NOT_FOUND') {
        console.warn(`[ASSET_GET] Storage object not found for ${submissionId}:${rawDocType}`);
        return NextResponse.json(
          {
            status: 'error',
            code: 'STORAGE_NOT_FOUND',
            message: 'Document preview unavailable: File not found in secure storage.',
          },
          { status: 404, headers: ASSET_NO_STORE_HEADERS }
        );
      }

      if (fetchRes.status !== 'SUCCESS' || !fetchRes.buffer) {
        console.error(`[ASSET_GET] GCS retrieval failed for ${submissionId}:${rawDocType}: ${fetchRes.error || 'Unknown'}`);
        return NextResponse.json(
          {
            status: 'error',
            code: 'STORAGE_RETRIEVAL_FAILED',
            message: 'Document preview unavailable: Unable to retrieve file from secure storage.',
          },
          { status: 502, headers: ASSET_NO_STORE_HEADERS }
        );
      }

      const contentType = fetchRes.contentType || 'application/octet-stream';
      const ext = ALLOWED_MIME_TYPES[contentType] || contentType.split('/')[1] || 'bin';

      return new Response(new Uint8Array(fetchRes.buffer), {
        status: 200,
        headers: {
          'Content-Type': contentType,
          'Content-Length': String(fetchRes.buffer.length),
          'Content-Disposition': `${dispositionMode}; filename="${rawDocType}.${ext}"`,
          'X-Content-Type-Options': 'nosniff',
          'X-Frame-Options': 'SAMEORIGIN',
          ...ASSET_NO_STORE_HEADERS,
        },
      });
    } catch (err: any) {
      console.error(`[ASSET_GET] GCS exception for ${submissionId}:${rawDocType}:`, err?.message || err);
      return NextResponse.json(
        {
          status: 'error',
          code: 'STORAGE_RETRIEVAL_FAILED',
          message: 'Document preview unavailable: Secure storage retrieval failed.',
        },
        { status: 502, headers: ASSET_NO_STORE_HEADERS }
      );
    }
  }

  // 5b. Handle Tigris / S3 private protocol URI (e.g. asset://, storage://, s3://, urn:asset:)
  if (
    targetRef.startsWith('asset://') ||
    targetRef.startsWith('storage://') ||
    targetRef.startsWith('s3://') ||
    targetRef.startsWith('urn:asset:')
  ) {
    const bucket = process.env.S3_BUCKET_NAME || process.env.TIGRIS_BUCKET;
    const hasS3Config = Boolean(
      process.env.AWS_ACCESS_KEY_ID &&
      process.env.AWS_SECRET_ACCESS_KEY &&
      bucket
    );

    if (!hasS3Config) {
      return NextResponse.json(
        {
          status: 'error',
          code: 'STORAGE_UNCONFIGURED',
          message: 'Document preview unavailable: Private Tigris/S3 object storage is not configured (missing AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY, or S3_BUCKET_NAME/TIGRIS_BUCKET).',
          prerequisite: 'Configure Tigris/S3 credentials (AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY, S3_BUCKET_NAME or TIGRIS_BUCKET) in server environment.',
        },
        { status: 503, headers: ASSET_NO_STORE_HEADERS }
      );
    }

    try {
      const { S3Client, GetObjectCommand } = await import('@aws-sdk/client-s3');
      const s3 = new S3Client({
        region: process.env.AWS_REGION || 'auto',
        endpoint: process.env.AWS_ENDPOINT_URL_S3,
        credentials: {
          accessKeyId: process.env.AWS_ACCESS_KEY_ID!,
          secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY!,
        },
      });

      let key = targetRef.replace(/^(asset|storage|s3|urn:asset):\/\/?/, '');
      if (bucket && key.startsWith(`${bucket}/`)) {
        key = key.substring(bucket.length + 1);
      }

      const s3Res = await s3.send(new GetObjectCommand({ Bucket: bucket!, Key: key }));
      if (!s3Res.Body) {
        return NextResponse.json(
          {
            status: 'error',
            code: 'STORAGE_EMPTY',
            message: 'Document preview unavailable: Object is empty in storage.',
          },
          { status: 404, headers: ASSET_NO_STORE_HEADERS }
        );
      }

      const bytes = await s3Res.Body.transformToByteArray();
      const contentType = s3Res.ContentType || 'application/octet-stream';
      const ext = ALLOWED_MIME_TYPES[contentType] || contentType.split('/')[1] || 'bin';

      return new Response(Buffer.from(bytes), {
        status: 200,
        headers: {
          'Content-Type': contentType,
          'Content-Length': String(bytes.length),
          'Content-Disposition': `${dispositionMode}; filename="${rawDocType}.${ext}"`,
          'X-Content-Type-Options': 'nosniff',
          'X-Frame-Options': 'SAMEORIGIN',
          ...ASSET_NO_STORE_HEADERS,
        },
      });
    } catch (err: any) {
      console.error(`[ASSET_GET] Object storage error for ${submissionId}:${rawDocType}:`, err?.message || 'Storage error');
      return NextResponse.json(
        {
          status: 'error',
          code: 'STORAGE_RETRIEVAL_FAILED',
          message: 'Document preview unavailable: Failed to retrieve object from secure storage.',
        },
        { status: 502, headers: ASSET_NO_STORE_HEADERS }
      );
    }
  }

  // 6. Handle HTTP/HTTPS URLs (e.g. from Google Drive or remote storage)
  if (targetRef.startsWith('http://') || targetRef.startsWith('https://')) {
    return await fetchTrustedRemoteAsset(targetRef, rawDocType, dispositionMode);
  }

  // 7. Unsupported / Missing document reference format
  return NextResponse.json(
    {
      status: 'error',
      code: 'DOCUMENT_UNAVAILABLE',
      message: 'Document preview unavailable: The attached document reference does not contain retrievable document bytes.',
      prerequisite: 'A valid uploaded document (image or PDF) is required.',
    },
    { status: 404, headers: ASSET_NO_STORE_HEADERS }
  );
}

const TRUSTED_DOMAINS = [
  'drive.google.com',
  'docs.google.com',
  'storage.googleapis.com',
  'googleusercontent.com',
];

const ALLOWED_MIME_TYPES: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/svg+xml': 'svg',
  'image/gif': 'gif',
  'application/pdf': 'pdf',
};

function isPrivateOrLoopbackIp(hostname: string): boolean {
  if (/^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(hostname)) return true;
  if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(hostname)) return true;
  if (/^172\.(1[6-9]|2\d|3[0-1])\.\d{1,3}\.\d{1,3}$/.test(hostname)) return true;
  if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(hostname)) return true;
  if (/^169\.254\.\d{1,3}\.\d{1,3}$/.test(hostname)) return true;
  if (hostname === '0.0.0.0') return true;
  if (hostname === '::1' || hostname === '[::1]' || hostname.startsWith('fc') || hostname.startsWith('fd') || hostname.startsWith('fe80')) return true;
  return false;
}

function isDomainAllowed(hostname: string): boolean {
  const lower = hostname.toLowerCase();

  // In test environment, allow localhost / 127.0.0.1 for synthetic mock servers
  if (process.env.NODE_ENV === 'test' && (lower === 'localhost' || lower === '127.0.0.1')) {
    return true;
  }

  // Deny private IP addresses
  if (isPrivateOrLoopbackIp(lower)) {
    return false;
  }

  // Exact match on trusted domains
  if (TRUSTED_DOMAINS.includes(lower)) {
    return true;
  }

  // Google User Content subdomains (e.g. lh3.googleusercontent.com)
  if (lower.endsWith('.googleusercontent.com')) {
    return true;
  }

  // Tigris / Fly object storage endpoints
  if (lower.endsWith('.tigris.dev') || lower.endsWith('.fly.storage.tigris.dev')) {
    return true;
  }

  // AWS S3 endpoints
  if (lower.endsWith('.amazonaws.com')) {
    return true;
  }

  // Custom allowed domains from environment if configured
  if (process.env.ALLOWED_ASSET_DOMAINS) {
    const customAllowed = process.env.ALLOWED_ASSET_DOMAINS.split(',').map((d) => d.trim().toLowerCase());
    if (customAllowed.includes(lower) || customAllowed.some((d) => lower.endsWith(`.${d}`))) {
      return true;
    }
  }

  return false;
}

function normalizeRemoteAssetUrl(urlStr: string): string {
  try {
    const parsed = new URL(urlStr);
    if (parsed.hostname.toLowerCase() === 'drive.google.com') {
      let fileId = parsed.searchParams.get('id');
      if (!fileId) {
        const fileMatch = parsed.pathname.match(/\/file\/d\/([a-zA-Z0-9_-]+)/);
        if (fileMatch) {
          fileId = fileMatch[1];
        }
      }
      if (fileId) {
        return `https://drive.google.com/uc?export=download&id=${encodeURIComponent(fileId)}`;
      }
    }
    return urlStr;
  } catch {
    return urlStr;
  }
}

async function fetchTrustedRemoteAsset(
  initialUrl: string,
  rawDocType: string,
  dispositionMode: 'inline' | 'attachment' = 'inline'
): Promise<Response> {
  let currentUrl = normalizeRemoteAssetUrl(initialUrl);

  for (let hop = 0; hop < 4; hop++) {
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(currentUrl);
    } catch {
      return NextResponse.json(
        {
          status: 'error',
          code: 'MALFORMED_URL',
          message: 'Document preview unavailable: Malformed upstream storage URL.',
        },
        { status: 400, headers: ASSET_NO_STORE_HEADERS }
      );
    }

    // Protocol check
    if (parsedUrl.protocol !== 'https:' && !(process.env.NODE_ENV === 'test' && parsedUrl.protocol === 'http:')) {
      return NextResponse.json(
        {
          status: 'error',
          code: 'INSECURE_PROTOCOL',
          message: 'Document preview unavailable: Storage URL must use HTTPS.',
        },
        { status: 403, headers: ASSET_NO_STORE_HEADERS }
      );
    }

    // Domain and SSRF check
    if (!isDomainAllowed(parsedUrl.hostname)) {
      return NextResponse.json(
        {
          status: 'error',
          code: 'UNTRUSTED_REMOTE_HOST',
          message: `Document preview unavailable: Domain "${parsedUrl.hostname}" is not in the trusted storage allowlist.`,
          prerequisite: 'Upstream documents must reside on trusted Google Drive or Tigris/S3 storage.',
        },
        { status: 403, headers: ASSET_NO_STORE_HEADERS }
      );
    }

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 8000);

    let res: globalThis.Response;
    try {
      res = await fetch(currentUrl, {
        method: 'GET',
        headers: {
          'User-Agent': 'Alliance-Childcare-PWA-AssetStreamer/3.0',
          Accept: 'image/jpeg,image/png,image/webp,image/svg+xml,application/pdf;q=0.9,*/*;q=0.8',
        },
        redirect: 'manual',
        signal: controller.signal,
      });
    } catch (err: any) {
      clearTimeout(timeoutId);
      const isTimeout = err?.name === 'AbortError';
      return NextResponse.json(
        {
          status: 'error',
          code: isTimeout ? 'UPSTREAM_TIMEOUT' : 'UPSTREAM_FETCH_FAILED',
          message: isTimeout
            ? 'Document preview unavailable: Timed out waiting for upstream storage response (8000ms).'
            : `Document preview unavailable: Could not reach upstream storage (${err?.message || 'Network error'}).`,
          prerequisite: 'Upstream storage server must be reachable.',
        },
        { status: isTimeout ? 504 : 502, headers: ASSET_NO_STORE_HEADERS }
      );
    } finally {
      clearTimeout(timeoutId);
    }

    // Handle redirects manually to enforce SSRF checks on every hop
    if ([301, 302, 303, 307, 308].includes(res.status)) {
      const location = res.headers.get('location');
      if (!location) {
        return NextResponse.json(
          {
            status: 'error',
            code: 'INVALID_REDIRECT',
            message: 'Document preview unavailable: Upstream redirect contained no Location header.',
          },
          { status: 502, headers: ASSET_NO_STORE_HEADERS }
        );
      }
      currentUrl = new URL(location, currentUrl).toString();
      continue;
    }

    if (!res.ok) {
      return NextResponse.json(
        {
          status: 'error',
          code: 'UPSTREAM_FILE_UNAVAILABLE',
          message: `Document preview unavailable: Upstream storage responded with HTTP ${res.status}.`,
          prerequisite: 'Verify file exists in remote storage and appropriate permissions are granted.',
        },
        { status: res.status >= 500 ? 502 : res.status, headers: ASSET_NO_STORE_HEADERS }
      );
    }

    // Validate Content-Type
    const rawContentType = (res.headers.get('Content-Type') || '').toLowerCase();
    const cleanContentType = rawContentType.split(';')[0].trim();

    if (cleanContentType === 'text/html') {
      return NextResponse.json(
        {
          status: 'error',
          code: 'UPSTREAM_AUTH_REQUIRED',
          message: 'Document preview unavailable: Upstream storage returned HTML or login page instead of document bytes.',
          prerequisite: 'Google Drive service account or S3 credentials required to access private document links.',
        },
        { status: 502, headers: ASSET_NO_STORE_HEADERS }
      );
    }

    const matchedExt = ALLOWED_MIME_TYPES[cleanContentType];
    if (!matchedExt) {
      return NextResponse.json(
        {
          status: 'error',
          code: 'UNSUPPORTED_MEDIA_TYPE',
          message: `Document preview unavailable: Upstream file content type "${cleanContentType}" is not a supported document format (allowed: JPEG, PNG, WebP, SVG, PDF).`,
          prerequisite: 'Documents must be uploaded as image or PDF files.',
        },
        { status: 415, headers: ASSET_NO_STORE_HEADERS }
      );
    }

    // Size limit check
    const contentLength = res.headers.get('Content-Length');
    if (contentLength && parseInt(contentLength, 10) > 15 * 1024 * 1024) {
      return NextResponse.json(
        {
          status: 'error',
          code: 'ASSET_TOO_LARGE',
          message: 'Document preview unavailable: Remote document exceeds the maximum 15MB size limit.',
        },
        { status: 413, headers: ASSET_NO_STORE_HEADERS }
      );
    }

    const arrayBuffer = await res.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);
    if (buffer.length > 15 * 1024 * 1024) {
      return NextResponse.json(
        {
          status: 'error',
          code: 'ASSET_TOO_LARGE',
          message: 'Document preview unavailable: Remote document exceeds the maximum 15MB size limit.',
        },
        { status: 413, headers: ASSET_NO_STORE_HEADERS }
      );
    }

    const headers: Record<string, string> = {
      'Content-Type': cleanContentType,
      'Content-Length': String(buffer.length),
      'Content-Disposition': `${dispositionMode}; filename="${rawDocType}.${matchedExt}"`,
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'SAMEORIGIN',
      ...ASSET_NO_STORE_HEADERS,
    };

    if (cleanContentType === 'image/svg+xml') {
      headers['Content-Security-Policy'] = "default-src 'none'; style-src 'unsafe-inline'";
    }

    return new Response(buffer, {
      status: 200,
      headers,
    });
  }

  return NextResponse.json(
    {
      status: 'error',
      code: 'TOO_MANY_REDIRECTS',
      message: 'Document preview unavailable: Exceeded maximum allowed redirects (3).',
    },
    { status: 502, headers: ASSET_NO_STORE_HEADERS }
  );
}

/**
 * PUT /api/submissions/[submissionId]/asset
 *
 * Two-phase commit document replacement endpoint with OCC revision guard.
 * Replaces an existing document slot, increments record revision, and preserves
 * historical assets in the container revision folder as SUPERSEDED.
 */
async function enforceAssetMutationPolicy(
  req: NextRequest,
  scope: Awaited<ReturnType<typeof resolveUserAccessScope>>,
  submissionId: string,
  targetDocType: string,
  requestId: string,
  actionLabel: 'document replacement' | 'document removal'
): Promise<NextResponse | null> {
  const isStateEvaluatorWithEdit = scope.role === 'STATE_REVIEWER' && scope.canEdit === true;
  const isFieldWorker = scope.role === 'FIELD_USER';
  const isLeadership = scope.role === 'LEADERSHIP';
  const isAdmin = scope.role === 'ADMIN';

  if (!isAdmin && !isLeadership && !isStateEvaluatorWithEdit && !isFieldWorker) {
    logSecurityEvent({
      actor: scope.userId,
      actorRole: scope.role,
      eventType: 'ACCESS_DENIED',
      outcome: 'DENY',
      targetResource: submissionId,
      details: `Caller role '${scope.role}' forbidden to perform ${actionLabel}`,
    });
    return NextResponse.json(
      {
        status: 'error',
        code: 'FORBIDDEN',
        message: 'Asset modification is restricted to verified Administrator, Leadership, authorized in-state reviewers, or field workers.',
        requestId,
      },
      { status: 403, headers: ASSET_NO_STORE_HEADERS }
    );
  }

  if (scope.role === 'FIELD_USER' || scope.role === 'STATE_REVIEWER' || !scope.allowedStates.includes('*') || !scope.allowedDistricts.includes('*')) {
    const existing = await canonicalSubmissionAdapter.getSubmission(submissionId, 'supervisor', {
      includeRawStorageRefs: true,
    });
    if (existing.status !== 'success' || !existing.data) {
      return NextResponse.json(
        { status: 'error', code: 'NOT_FOUND', message: `Record ${submissionId} not found`, requestId },
        { status: 404, headers: ASSET_NO_STORE_HEADERS }
      );
    }

    const access = evaluateRecordAccess(scope, existing.data, actionLabel);
    if (!access.allowed) {
      logSecurityEvent({
        actor: scope.userId,
        actorRole: scope.role,
        eventType: access.eventType || 'ACCESS_DENIED',
        outcome: 'DENY',
        targetResource: submissionId,
        scope: `state=${access.recordState},district=${access.recordDistrict || ''}`,
        details: access.details,
      });
      return NextResponse.json(
        {
          status: 'error',
          code: access.code,
          message: access.message,
          requestId,
        },
        { status: access.statusCode || 403, headers: ASSET_NO_STORE_HEADERS }
      );
    }

    const isApproved = Boolean(
      existing.data.isApproved === true ||
      existing.data.approvedAllianceIndia === 'APPROVED' ||
      existing.data.approvalStatus === 'APPROVED' ||
      existing.data['67\nApproved Alliance India'] === 'APPROVED'
    );

    const isBankDoc = targetDocType.toLowerCase().includes('passbook');
    if (isApproved && scope.role === 'STATE_REVIEWER' && !isBankDoc) {
      logSecurityEvent({
        actor: scope.userId,
        actorRole: scope.role,
        eventType: 'ACCESS_DENIED',
        outcome: 'DENY',
        targetResource: submissionId,
        details: `State reviewer attempted ${actionLabel} on child/education document of a Leadership-approved record.`,
      });
      return NextResponse.json(
        {
          status: 'error',
          code: 'RECORD_LOCKED_APPROVED',
          message: 'This assessment has been approved by Leadership. Only Administrator or Leadership users may modify child or education documents after approval.',
          requestId,
        },
        { status: 403, headers: ASSET_NO_STORE_HEADERS }
      );
    }

    if (scope.role === 'FIELD_USER' && isApproved && !isBankDoc) {
      logSecurityEvent({
        actor: scope.userId,
        actorRole: scope.role,
        eventType: 'ACCESS_DENIED',
        outcome: 'DENY',
        targetResource: submissionId,
        details: `Field worker attempted ${actionLabel} on child document of a Leadership-approved record.`,
      });
      return NextResponse.json(
        {
          status: 'error',
          code: 'RECORD_LOCKED_APPROVED',
          message: 'This assessment has been approved by Leadership and supporting documents are permanently locked. Post-approval bank passbook documents may still be updated.',
          requestId,
        },
        { status: 403, headers: ASSET_NO_STORE_HEADERS }
      );
    }
  }

  return null;
}

export async function PUT(
  req: NextRequest,
  { params }: { params: { submissionId: string } }
) {
  const requestId = `req-replace-${Date.now().toString(36)}-${Math.random().toString(36).substring(2, 6)}`;

  try {
    const scope = await resolveUserAccessScope(req);
    const rl = checkUserAwareRateLimit({
      req,
      namespace: 'asset_upload',
      perUserLimit: 200,
      sharedIpLimit: 800,
      windowMs: 60 * 1000,
      userId: scope.userId,
      isVerifiedUser: scope.isVerified,
    });
    if (!rl.allowed) {
      return NextResponse.json(
        {
          status: 'error',
          code: 'RATE_LIMIT_EXCEEDED',
          message: 'Too many document replacement requests. Please wait a minute and retry.',
          requestId,
        },
        { status: 429, headers: { ...ASSET_NO_STORE_HEADERS, ...buildRateLimitHeaders(rl) } }
      );
    }

    const submissionId = params.submissionId;
    if (!submissionId) {
      return NextResponse.json(
        { status: 'error', code: 'INVALID_ID', message: 'Missing submissionId parameter' },
        { status: 400, headers: ASSET_NO_STORE_HEADERS }
      );
    }
    if (!scope.isVerified) {
      logSecurityEvent({
        actor: scope.userId,
        actorRole: scope.role,
        eventType: 'ACCESS_DENIED',
        outcome: 'DENY',
        targetResource: submissionId,
        details: 'Unverified caller denied on PUT /api/submissions/[submissionId]/asset',
      });
      return NextResponse.json(
        {
          status: 'error',
          code: 'UNAUTHORIZED',
          message: 'Authentication required to replace submission assets.',
          requestId,
        },
        { status: 401, headers: ASSET_NO_STORE_HEADERS }
      );
    }

    let rawBody: any;
    try {
      rawBody = await req.json();
    } catch {
      return NextResponse.json(
        { status: 'error', code: 'MALFORMED_JSON', message: 'Malformed JSON body' },
        { status: 400, headers: ASSET_NO_STORE_HEADERS }
      );
    }

    const { docType, slotPrefix, fileData, fileDataUrl, expectedRevision, expectedVersion, expectedCurrentCellStateHash, simulatePointerMismatch } = rawBody || {};

    const targetDocType = docType || slotPrefix;
    if (!targetDocType || typeof targetDocType !== 'string') {
      return NextResponse.json(
        { status: 'error', code: 'VALIDATION_ERROR', message: 'Missing required field: docType or slotPrefix' },
        { status: 400, headers: ASSET_NO_STORE_HEADERS }
      );
    }

    const targetFileData = fileData || fileDataUrl;
    if (!targetFileData || typeof targetFileData !== 'string') {
      return NextResponse.json(
        { status: 'error', code: 'VALIDATION_ERROR', message: 'Missing required field: fileData or fileDataUrl' },
        { status: 400, headers: ASSET_NO_STORE_HEADERS }
      );
    }

    const assetCheck = validateAssetPayload(targetFileData, targetDocType);
    if (!assetCheck.valid) {
      return NextResponse.json(
        {
          status: 'error',
          code: assetCheck.code || 'VALIDATION_ERROR',
          message: assetCheck.message || 'Invalid replacement asset upload.',
          requestId,
        },
        { status: assetCheck.statusCode || 422, headers: ASSET_NO_STORE_HEADERS }
      );
    }

    const targetRevision = expectedRevision !== undefined ? expectedRevision : expectedVersion;
    if (targetRevision === undefined || targetRevision === null || typeof targetRevision !== 'number' || !Number.isInteger(targetRevision) || targetRevision < 1) {
      return NextResponse.json(
        { status: 'error', code: 'VALIDATION_ERROR', message: 'Missing or invalid required field: expectedRevision (must be positive integer)' },
        { status: 400, headers: ASSET_NO_STORE_HEADERS }
      );
    }

    if (expectedCurrentCellStateHash !== undefined && expectedCurrentCellStateHash !== null && expectedCurrentCellStateHash !== '') {
      if (typeof expectedCurrentCellStateHash !== 'string' || !/^[a-fA-F0-9]{64}$/.test(expectedCurrentCellStateHash.trim())) {
        return NextResponse.json(
          { status: 'error', code: 'VALIDATION_ERROR', message: 'Missing or invalid required field: expectedCurrentCellStateHash (must be 64-character hex SHA-256 hash)' },
          { status: 400, headers: ASSET_NO_STORE_HEADERS }
        );
      }
    }

    const accessDenial = await enforceAssetMutationPolicy(
      req,
      scope,
      submissionId,
      targetDocType,
      requestId,
      'document replacement'
    );
    if (accessDenial) {
      return accessDenial;
    }

    const result = await canonicalSubmissionAdapter.replaceAsset({
      submissionId,
      docType: targetDocType,
      fileData: targetFileData,
      expectedRevision: targetRevision,
      expectedCurrentCellStateHash: expectedCurrentCellStateHash ? expectedCurrentCellStateHash.trim() : undefined,
      requestId,
      simulatePointerMismatch: !!simulatePointerMismatch,
      actorId: scope.userId,
      actorRole: scope.role,
    });

    if (result.status === 'error' || result.status === 'conflict') {
      return NextResponse.json(
        {
          status: result.status,
          code: result.code || (result.status === 'conflict' ? 'OCC_CONFLICT' : 'UPSTREAM_FAILURE'),
          message: result.message || 'Failed to replace asset',
          requestId,
        },
        { status: result.statusCode || (result.status === 'conflict' ? 409 : 500), headers: ASSET_NO_STORE_HEADERS }
      );
    }

    logSecurityEvent({
      actor: scope.userId,
      actorRole: scope.role,
      eventType: 'DOCUMENT_REPLACED',
      outcome: 'ALLOW',
      targetResource: `${submissionId}:${result.docType || targetDocType}`,
      details: `Replaced document slot ${result.docType || targetDocType} -> revision ${result.version || result.revisionNumber || targetRevision + 1}`,
    });

    const safeAssetUrl = `/api/submissions/${encodeURIComponent(result.remoteSubmissionId || submissionId)}/asset?docType=${encodeURIComponent(result.docType || targetDocType)}`;
    return NextResponse.json(
      {
        status: 'success',
        acknowledged: true,
        submissionId: result.remoteSubmissionId || submissionId,
        uniqueId: result.uniqueId || submissionId,
        slotPrefix: result.docType || targetDocType,
        docType: result.docType || targetDocType,
        assetUrl: safeAssetUrl,
        newFileId: (result as any).newFileId,
        previousFileId: (result as any).previousFileId,
        version: result.version || result.revisionNumber,
        newRevision: result.version || result.revisionNumber,
        revisionNumber: result.version || result.revisionNumber,
        oldAssetStatus: (result as any).oldAssetStatus || 'SUPERSEDED',
        updatedAt: result.updatedAt,
        requestId,
      },
      { status: 200, headers: ASSET_NO_STORE_HEADERS }
    );
  } catch (err: any) {
    console.error('PUT /api/submissions/[submissionId]/asset error:', err?.message || 'Unknown error');
    return NextResponse.json(
      { status: 'error', code: 'INTERNAL_ERROR', message: 'Internal server error', requestId },
      { status: 500, headers: ASSET_NO_STORE_HEADERS }
    );
  }
}

export async function DELETE(
  req: NextRequest,
  { params }: { params: { submissionId: string } }
) {
  const requestId = `req-asset-del-${Date.now().toString(36)}-${Math.random().toString(36).substring(2, 6)}`;

  try {
    const scope = await resolveUserAccessScope(req);
    const submissionId = params.submissionId;
    if (!submissionId) {
      return NextResponse.json(
        { status: 'error', code: 'INVALID_ID', message: 'Missing submissionId parameter' },
        { status: 400, headers: ASSET_NO_STORE_HEADERS }
      );
    }

    if (!scope.isVerified) {
      logSecurityEvent({
        actor: scope.userId,
        actorRole: scope.role,
        eventType: 'ACCESS_DENIED',
        outcome: 'DENY',
        targetResource: submissionId,
        details: 'Unverified caller denied on DELETE /api/submissions/[submissionId]/asset',
      });
      return NextResponse.json(
        {
          status: 'error',
          code: 'UNAUTHORIZED',
          message: 'Authentication required to remove submission documents.',
          requestId,
        },
        { status: 401, headers: ASSET_NO_STORE_HEADERS }
      );
    }

    const url = new URL(req.url);
    const body = await req.json().catch(() => ({} as any));
    const targetDocType = url.searchParams.get('docType') || body?.docType || body?.slotPrefix || '';
    if (!targetDocType || typeof targetDocType !== 'string') {
      return NextResponse.json(
        { status: 'error', code: 'VALIDATION_ERROR', message: 'Missing required parameter: docType' },
        { status: 400, headers: ASSET_NO_STORE_HEADERS }
      );
    }

    const rawRev = body?.expectedRevision ?? body?.expectedVersion ?? url.searchParams.get('expectedRevision');
    const targetRevision =
      rawRev !== undefined && rawRev !== null && rawRev !== '' && Number.isInteger(Number(rawRev)) && Number(rawRev) >= 1
        ? Number(rawRev)
        : undefined;

    const accessDenial = await enforceAssetMutationPolicy(
      req,
      scope,
      submissionId,
      targetDocType,
      requestId,
      'document removal'
    );
    if (accessDenial) {
      return accessDenial;
    }

    const result = await canonicalSubmissionAdapter.deleteAsset({
      submissionId,
      docType: targetDocType,
      expectedRevision: targetRevision,
      actorId: scope.userId,
      actorRole: scope.role,
      reason: typeof body?.reason === 'string' ? body.reason : undefined,
      requestId,
    });

    if (result.status === 'error' || result.status === 'conflict') {
      return NextResponse.json(
        {
          status: result.status,
          code: result.code || (result.status === 'conflict' ? 'OCC_CONFLICT' : 'UPSTREAM_FAILURE'),
          message: result.message || 'Failed to remove document',
          requestId,
        },
        { status: result.statusCode || (result.status === 'conflict' ? 409 : 500), headers: ASSET_NO_STORE_HEADERS }
      );
    }

    logSecurityEvent({
      actor: scope.userId,
      actorRole: scope.role,
      eventType: 'DOCUMENT_REMOVED',
      outcome: 'ALLOW',
      targetResource: `${submissionId}:${result.docType || targetDocType}`,
      details: `Removed active reference from document slot ${result.docType || targetDocType} (previous object preserved in archive) -> revision ${result.version || result.revisionNumber}`,
    });

    return NextResponse.json(
      {
        status: 'success',
        acknowledged: true,
        removed: true,
        submissionId: result.remoteSubmissionId || submissionId,
        uniqueId: result.uniqueId || submissionId,
        docType: result.docType || targetDocType,
        version: result.version || result.revisionNumber,
        newRevision: result.version || result.revisionNumber,
        revisionNumber: result.version || result.revisionNumber,
        updatedAt: result.updatedAt,
        requestId,
      },
      { status: 200, headers: ASSET_NO_STORE_HEADERS }
    );
  } catch (err: any) {
    console.error('DELETE /api/submissions/[submissionId]/asset error:', err?.message || 'Unknown error');
    return NextResponse.json(
      { status: 'error', code: 'INTERNAL_ERROR', message: 'Internal server error', requestId },
      { status: 500, headers: ASSET_NO_STORE_HEADERS }
    );
  }
}
