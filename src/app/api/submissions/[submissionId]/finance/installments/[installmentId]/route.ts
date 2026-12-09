import { NextRequest, NextResponse } from 'next/server';
import { updateFinanceInstallmentForScope } from '@/lib/server/financeLedgerService';
import {
  FINANCE_NO_STORE_HEADERS,
  financeServiceResultToResponse,
  parseFinanceInstallmentRequest,
  requireAuthenticatedFinanceScope,
  requireValidFinanceMutationOrigin,
} from '@/lib/server/financeRouteHelpers';
import { logServerError } from '@/lib/server/errorLogger';
import type { PaymentMode } from '@/lib/finance/financeTypes';

export const dynamic = 'force-dynamic';
export const fetchCache = 'force-no-store';
export const revalidate = 0;

/**
 * PATCH /api/submissions/[submissionId]/finance/installments/[installmentId]
 * Edits an existing active installment (preserving editHistory[] and optional proof replacement)
 * OR voids it (`action: 'void'`, mandatory `voidReason`) with OCC `expectedVersion` and atomic summary rollup.
 * Restricted strictly to LEADERSHIP / ADMIN.
 */
export async function PATCH(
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
    const originGuard = requireValidFinanceMutationOrigin(req);
    if (!originGuard.ok) return originGuard.response;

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

    const parsed = await parseFinanceInstallmentRequest(req);
    if (!parsed.ok) return parsed.response;

    const p = parsed.payload;
    const result = await updateFinanceInstallmentForScope(
      submissionId,
      installmentId,
      {
        action: p.action,
        expectedVersion: p.expectedVersion as number,
        amount: p.amount,
        dateOfInstallment: p.dateOfInstallment,
        periodLabel: p.periodLabel,
        paymentMode: p.paymentMode as PaymentMode | undefined,
        utrReference: p.utrReference,
        editReason: p.editReason,
        voidReason: p.voidReason,
        proofFileData: p.proofFileData,
        proofBuffer: p.proofBuffer,
        proofMimeType: p.proofMimeType,
        proofFileName: p.proofFileName,
      },
      auth.scope
    );

    return financeServiceResultToResponse(result);
  } catch (error) {
    logServerError(
      'PATCH /api/submissions/[submissionId]/finance/installments/[installmentId] failed',
      error
    );
    return NextResponse.json(
      { status: 'error', code: 'INTERNAL_ERROR', message: 'Failed to update installment entry.' },
      { status: 500, headers: FINANCE_NO_STORE_HEADERS }
    );
  }
}
