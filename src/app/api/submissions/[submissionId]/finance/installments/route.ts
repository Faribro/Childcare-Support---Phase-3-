import { NextRequest, NextResponse } from 'next/server';
import { createFinanceInstallmentForScope } from '@/lib/server/financeLedgerService';
import {
  FINANCE_NO_STORE_HEADERS,
  financeServiceResultToResponse,
  parseFinanceInstallmentRequest,
  requireAuthenticatedFinanceScope,
  requireValidFinanceMutationOrigin,
} from '@/lib/server/financeRouteHelpers';
import { logServerError } from '@/lib/server/errorLogger';
import type { FinanceCadence, PaymentMode } from '@/lib/finance/financeTypes';

export const dynamic = 'force-dynamic';
export const fetchCache = 'force-no-store';
export const revalidate = 0;

/**
 * POST /api/submissions/[submissionId]/finance/installments
 * Records a new disbursement installment with mandatory <=10MB PDF/JPG/PNG proof upload to private GCS
 * and atomic parent financeSummary recalculation. Restricted to LEADERSHIP / ADMIN.
 */
export async function POST(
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

    const parsed = await parseFinanceInstallmentRequest(req);
    if (!parsed.ok) return parsed.response;

    const p = parsed.payload;
    const result = await createFinanceInstallmentForScope(
      submissionId,
      {
        amount: p.amount as number,
        dateOfInstallment: String(p.dateOfInstallment || ''),
        periodLabel: String(p.periodLabel || ''),
        paymentMode: p.paymentMode as PaymentMode,
        utrReference: p.utrReference,
        cadence: p.cadence as FinanceCadence | undefined,
        idempotencyKey: p.idempotencyKey,
        proofFileData: p.proofFileData,
        proofBuffer: p.proofBuffer,
        proofMimeType: p.proofMimeType,
        proofFileName: p.proofFileName,
      },
      auth.scope
    );

    return financeServiceResultToResponse(result);
  } catch (error) {
    logServerError('POST /api/submissions/[submissionId]/finance/installments failed', error);
    return NextResponse.json(
      { status: 'error', code: 'INTERNAL_ERROR', message: 'Failed to record disbursement installment.' },
      { status: 500, headers: FINANCE_NO_STORE_HEADERS }
    );
  }
}
