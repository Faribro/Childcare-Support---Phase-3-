import { NextRequest, NextResponse } from 'next/server';
import { streamInstallmentProofForScope } from '@/lib/server/financeLedgerService';
import {
  FINANCE_NO_STORE_HEADERS,
  requireAuthenticatedFinanceScope,
  sanitizeProofContentDispositionFilename,
} from '@/lib/server/financeRouteHelpers';
import { logServerError } from '@/lib/server/errorLogger';

export const dynamic = 'force-dynamic';
export const fetchCache = 'force-no-store';
export const revalidate = 0;

/**
 * GET /api/submissions/[submissionId]/finance/installments/[installmentId]/proof
 * Authenticated proxy streaming active or historical (`?version=N`) proof bytes from private GCS.
 * Accessible to LEADERSHIP, ADMIN, and state-scoped STATE_REVIEWER (403 for FIELD_USER).
 */
export async function GET(
  req: NextRequest,
  {
    params,
  }: {
    params:
      | Promise<{ submissionId: string; installmentId: string }>
      | { submissionId: string; installmentId: string };
  }
) {
  try {
    const { submissionId, installmentId } = await Promise.resolve(params);
    if (!submissionId || !installmentId) {
      return NextResponse.json(
        {
          status: 'error',
          code: 'INVALID_ID',
          message: 'Missing submissionId or installmentId parameter.',
        },
        { status: 400, headers: FINANCE_NO_STORE_HEADERS }
      );
    }

    const auth = await requireAuthenticatedFinanceScope(req);
    if (!auth.ok) return auth.response;

    const rawVersion = req.nextUrl.searchParams.get('version');
    const parsedVersion = rawVersion ? Number(rawVersion) : null;
    const requestedVersion =
      parsedVersion !== null && Number.isInteger(parsedVersion) && parsedVersion > 0
        ? parsedVersion
        : null;

    const result = await streamInstallmentProofForScope(
      submissionId,
      installmentId,
      auth.scope,
      requestedVersion
    );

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

    const disposition =
      req.nextUrl.searchParams.get('download') === '1' ? 'attachment' : 'inline';
    const safeFileName = sanitizeProofContentDispositionFilename(result.data.fileName);

    return new NextResponse(new Uint8Array(result.data.buffer), {
      status: 200,
      headers: {
        ...FINANCE_NO_STORE_HEADERS,
        'Content-Type': result.data.mimeType,
        'Content-Length': String(result.data.buffer.length),
        'Content-Disposition': `${disposition}; filename="${safeFileName}"`,
        'X-Content-Type-Options': 'nosniff',
        'Cross-Origin-Resource-Policy': 'same-origin',
      },
    });
  } catch (error) {
    logServerError(
      'GET /api/submissions/[submissionId]/finance/installments/[installmentId]/proof failed',
      error
    );
    return NextResponse.json(
      { status: 'error', code: 'INTERNAL_ERROR', message: 'Failed to stream installment proof.' },
      { status: 500, headers: FINANCE_NO_STORE_HEADERS }
    );
  }
}
