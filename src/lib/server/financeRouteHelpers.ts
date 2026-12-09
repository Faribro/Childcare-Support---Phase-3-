import { NextRequest, NextResponse } from 'next/server';
import {
  logSecurityEvent,
  resolveUserAccessScope,
  validateMutationOrigin,
  type UserAccessScope,
} from './authorisation';
import type { FinanceServiceResult } from './financeLedgerService';

export const FINANCE_NO_STORE_HEADERS = {
  'Cache-Control': 'private, no-store, no-cache, must-revalidate, max-age=0',
  Pragma: 'no-cache',
  Vary: 'Cookie, Authorization',
};

const MAX_FINANCE_REQUEST_BODY_BYTES = 16 * 1024 * 1024; // 16 MB allows 10 MB file + multipart/base64 overhead

export async function requireAuthenticatedFinanceScope(
  req: NextRequest
): Promise<
  | { ok: true; scope: UserAccessScope }
  | { ok: false; response: NextResponse }
> {
  const scope = await resolveUserAccessScope(req);
  if (!scope.isVerified) {
    logSecurityEvent({
      actor: scope.userId,
      actorRole: scope.role,
      eventType: 'AUTH_FAILURE',
      outcome: 'DENY',
      targetResource: req.nextUrl?.pathname || 'finance_api',
      details: 'Unauthenticated request denied on Program Finance endpoint.',
    });
    return {
      ok: false,
      response: NextResponse.json(
        {
          status: 'error',
          code: 'UNAUTHORIZED',
          message: 'Authentication required to access Program Finance records.',
        },
        { status: 401, headers: FINANCE_NO_STORE_HEADERS }
      ),
    };
  }
  return { ok: true, scope };
}

export function requireValidFinanceMutationOrigin(
  req: NextRequest
): { ok: true } | { ok: false; response: NextResponse } {
  const originCheck = validateMutationOrigin(req);
  if (!originCheck.valid) {
    return {
      ok: false,
      response: NextResponse.json(
        {
          status: 'error',
          code: 'CSRF_VIOLATION',
          message: originCheck.reason || 'Forbidden request origin.',
        },
        { status: 403, headers: FINANCE_NO_STORE_HEADERS }
      ),
    };
  }
  return { ok: true };
}

export function financeServiceResultToResponse<T extends Record<string, any>>(
  result: FinanceServiceResult<T>
): NextResponse {
  if (!result.ok) {
    return NextResponse.json(
      {
        status: 'error',
        code: result.code,
        message: result.message,
        ...(result.extra || {}),
      },
      { status: result.statusCode, headers: FINANCE_NO_STORE_HEADERS }
    );
  }

  return NextResponse.json(
    {
      status: 'success',
      data: result.data,
      ...result.data,
    },
    { status: result.statusCode, headers: FINANCE_NO_STORE_HEADERS }
  );
}

export interface ParsedInstallmentPayload {
  action?: 'edit' | 'void';
  expectedVersion?: number;
  amount?: number;
  dateOfInstallment?: string;
  periodLabel?: string;
  paymentMode?: string;
  utrReference?: string;
  cadence?: string;
  idempotencyKey?: string;
  editReason?: string;
  voidReason?: string;
  proofFileData?: string | null;
  proofBuffer?: Buffer | null;
  proofMimeType?: string | null;
  proofFileName?: string | null;
}

export async function parseFinanceInstallmentRequest(
  req: NextRequest
): Promise<
  | { ok: true; payload: ParsedInstallmentPayload }
  | { ok: false; response: NextResponse }
> {
  const contentLengthHeader = req.headers.get('content-length');
  if (contentLengthHeader) {
    const contentLength = parseInt(contentLengthHeader, 10);
    if (!Number.isNaN(contentLength) && contentLength > MAX_FINANCE_REQUEST_BODY_BYTES) {
      return {
        ok: false,
        response: NextResponse.json(
          {
            status: 'error',
            code: 'ASSET_TOO_LARGE',
            message: 'Uploaded request payload exceeds maximum 10 MB document limit.',
          },
          { status: 413, headers: FINANCE_NO_STORE_HEADERS }
        ),
      };
    }
  }

  const headerIdempotencyKey =
    req.headers.get('Idempotency-Key') || req.headers.get('idempotency-key') || undefined;
  const contentType = (req.headers.get('content-type') || '').toLowerCase();

  if (contentType.includes('multipart/form-data')) {
    try {
      const form = await req.formData();
      const getText = (key: string): string | undefined => {
        const val = form.get(key);
        return typeof val === 'string' ? val : undefined;
      };

      const fileEntry =
        form.get('proof') ??
        form.get('proofFile') ??
        form.get('file');

      let proofBuffer: Buffer | null = null;
      let proofMimeType: string | null = getText('proofMimeType') || null;
      let proofFileName: string | null = getText('proofFileName') || null;

      if (fileEntry && typeof fileEntry !== 'string') {
        const ab =
          typeof (fileEntry as any).arrayBuffer === 'function'
            ? await (fileEntry as any).arrayBuffer()
            : await new Response(fileEntry as Blob).arrayBuffer();
        if (ab.byteLength > 0) {
          proofBuffer = Buffer.from(ab);
        }
        proofMimeType = (fileEntry as any).type || proofMimeType;
        proofFileName = (fileEntry as any).name || proofFileName;
      }

      const rawAmount = getText('amount');
      const rawVersion = getText('expectedVersion');
      const rawAction = getText('action');

      return {
        ok: true,
        payload: {
          action: rawAction === 'void' ? 'void' : rawAction === 'edit' ? 'edit' : undefined,
          expectedVersion: rawVersion !== undefined && rawVersion !== '' ? Number(rawVersion) : undefined,
          amount: rawAmount !== undefined && rawAmount !== '' ? Number(rawAmount) : undefined,
          dateOfInstallment: getText('dateOfInstallment'),
          periodLabel: getText('periodLabel'),
          paymentMode: getText('paymentMode'),
          utrReference: getText('utrReference'),
          cadence: getText('cadence'),
          idempotencyKey: getText('idempotencyKey') || headerIdempotencyKey,
          editReason: getText('editReason'),
          voidReason: getText('voidReason'),
          proofFileData: getText('proofFileData') ?? null,
          proofBuffer,
          proofMimeType,
          proofFileName,
        },
      };
    } catch {
      return {
        ok: false,
        response: NextResponse.json(
          {
            status: 'error',
            code: 'MALFORMED_FORM_DATA',
            message: 'Invalid multipart form upload payload.',
          },
          { status: 400, headers: FINANCE_NO_STORE_HEADERS }
        ),
      };
    }
  }

  let body: Record<string, any>;
  try {
    body = await req.json();
    if (!body || typeof body !== 'object') {
      throw new Error('Empty body');
    }
  } catch {
    return {
      ok: false,
      response: NextResponse.json(
        {
          status: 'error',
          code: 'MALFORMED_JSON',
          message: 'Malformed JSON payload.',
        },
        { status: 400, headers: FINANCE_NO_STORE_HEADERS }
      ),
    };
  }

  return {
    ok: true,
    payload: {
      action: body.action === 'void' ? 'void' : body.action === 'edit' ? 'edit' : undefined,
      expectedVersion:
        body.expectedVersion !== undefined ? Number(body.expectedVersion) : undefined,
      amount: body.amount !== undefined ? Number(body.amount) : undefined,
      dateOfInstallment:
        body.dateOfInstallment !== undefined ? String(body.dateOfInstallment) : undefined,
      periodLabel:
        body.periodLabel !== undefined ? String(body.periodLabel) : undefined,
      paymentMode:
        body.paymentMode !== undefined ? String(body.paymentMode) : undefined,
      utrReference:
        body.utrReference !== undefined ? String(body.utrReference) : undefined,
      cadence: body.cadence !== undefined ? String(body.cadence) : undefined,
      idempotencyKey:
        (typeof body.idempotencyKey === 'string' && body.idempotencyKey) ||
        headerIdempotencyKey,
      editReason:
        body.editReason !== undefined ? String(body.editReason) : undefined,
      voidReason:
        body.voidReason !== undefined ? String(body.voidReason) : undefined,
      proofFileData:
        typeof body.proofFileData === 'string'
          ? body.proofFileData
          : typeof body.proofBase64 === 'string'
          ? body.proofBase64
          : null,
      proofBuffer: null,
      proofMimeType: typeof body.proofMimeType === 'string' ? body.proofMimeType : null,
      proofFileName: typeof body.proofFileName === 'string' ? body.proofFileName : null,
    },
  };
}

export function sanitizeProofContentDispositionFilename(rawName: string): string {
  const cleaned = String(rawName || 'installment_proof.pdf')
    .replace(/[\r\n"\\\/]+/g, '_')
    .trim();
  return cleaned || 'installment_proof.pdf';
}
