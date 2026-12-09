import { NextRequest, NextResponse } from 'next/server';
import { getSubmissionFinanceDetailForScope } from '@/lib/server/financeLedgerService';
import {
  FINANCE_NO_STORE_HEADERS,
  financeServiceResultToResponse,
  requireAuthenticatedFinanceScope,
} from '@/lib/server/financeRouteHelpers';
import { logServerError } from '@/lib/server/errorLogger';

export const dynamic = 'force-dynamic';
export const fetchCache = 'force-no-store';
export const revalidate = 0;

/**
 * GET /api/submissions/[submissionId]/finance
 * Returns child finance summary, verified bank snapshot (masked unless ADMIN/LEADERSHIP + ?revealAccount=1),
 * and chronological installments[] timeline.
 */
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ submissionId: string }> | { submissionId: string } }
) {
  try {
    const { submissionId } = await Promise.resolve(params);
    if (!submissionId) {
      return NextResponse.json(
        { status: 'error', code: 'INVALID_ID', message: 'Missing submissionId parameter.' },
        { status: 400, headers: FINANCE_NO_STORE_HEADERS }
      );
    }

    const auth = await requireAuthenticatedFinanceScope(req);
    if (!auth.ok) return auth.response;

    const revealParam = req.nextUrl.searchParams.get('revealAccount');
    const revealAccount = revealParam === '1' || revealParam === 'true';

    const result = await getSubmissionFinanceDetailForScope(submissionId, auth.scope, {
      revealAccount,
    });

    return financeServiceResultToResponse(result);
  } catch (error) {
    logServerError('GET /api/submissions/[submissionId]/finance failed', error);
    return NextResponse.json(
      { status: 'error', code: 'INTERNAL_ERROR', message: 'Failed to load child financial ledger.' },
      { status: 500, headers: FINANCE_NO_STORE_HEADERS }
    );
  }
}
