import { NextRequest, NextResponse } from 'next/server';
import { updateFinancePlanForScope } from '@/lib/server/financeLedgerService';
import {
  FINANCE_NO_STORE_HEADERS,
  financeServiceResultToResponse,
  requireAuthenticatedFinanceScope,
  requireValidFinanceMutationOrigin,
} from '@/lib/server/financeRouteHelpers';
import { logServerError } from '@/lib/server/errorLogger';
import type { FinanceCadence } from '@/lib/finance/financeTypes';

export const dynamic = 'force-dynamic';
export const fetchCache = 'force-no-store';
export const revalidate = 0;

/**
 * PATCH /api/submissions/[submissionId]/finance/plan
 * Updates Option A Required Amount override and/or disbursement cadence inside an atomic transaction.
 * Restricted strictly to verified LEADERSHIP / ADMIN.
 */
export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ submissionId: string }> | { submissionId: string } }
) {
  try {
    const originGuard = requireValidFinanceMutationOrigin(req);
    if (!originGuard.ok) return originGuard.response;

    const { submissionId } = await Promise.resolve(params);
    if (!submissionId) {
      return NextResponse.json(
        { status: 'error', code: 'INVALID_ID', message: 'Missing submissionId parameter.' },
        { status: 400, headers: FINANCE_NO_STORE_HEADERS }
      );
    }

    const auth = await requireAuthenticatedFinanceScope(req);
    if (!auth.ok) return auth.response;

    let body: Record<string, any>;
    try {
      body = await req.json();
      if (!body || typeof body !== 'object') {
        throw new Error('Empty body');
      }
    } catch {
      return NextResponse.json(
        { status: 'error', code: 'MALFORMED_JSON', message: 'Malformed JSON body.' },
        { status: 400, headers: FINANCE_NO_STORE_HEADERS }
      );
    }

    const result = await updateFinancePlanForScope(
      submissionId,
      {
        requiredAmount:
          body.requiredAmount !== undefined ? Number(body.requiredAmount) : undefined,
        cadence: body.cadence !== undefined ? (body.cadence as FinanceCadence) : undefined,
        overrideReason:
          typeof body.overrideReason === 'string' ? body.overrideReason : undefined,
      },
      auth.scope
    );

    return financeServiceResultToResponse(result);
  } catch (error) {
    logServerError('PATCH /api/submissions/[submissionId]/finance/plan failed', error);
    return NextResponse.json(
      { status: 'error', code: 'INTERNAL_ERROR', message: 'Failed to update disbursement plan.' },
      { status: 500, headers: FINANCE_NO_STORE_HEADERS }
    );
  }
}
