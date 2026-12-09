import { NextRequest, NextResponse } from 'next/server';
import { listFinanceLedgerForScope } from '@/lib/server/financeLedgerService';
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
 * GET /api/finance/ledger
 * Returns approved beneficiaries + 4 KPIs scoped strictly to caller permissions:
 * - LEADERSHIP / ADMIN: full read/write + CSV export
 * - STATE_REVIEWER: read-only strictly scoped to allowedStates / allowedDistricts
 * - FIELD_USER: 403 Forbidden
 */
export async function GET(req: NextRequest) {
  try {
    const auth = await requireAuthenticatedFinanceScope(req);
    if (!auth.ok) return auth.response;

    const sp = req.nextUrl.searchParams;
    const result = await listFinanceLedgerForScope(auth.scope, {
      status: sp.get('status'),
      cadence: sp.get('cadence'),
      q: sp.get('q'),
      state: sp.get('state'),
    });

    return financeServiceResultToResponse(result);
  } catch (error) {
    logServerError('GET /api/finance/ledger failed', error);
    return NextResponse.json(
      { status: 'error', code: 'INTERNAL_ERROR', message: 'Failed to load Program Finance ledger.' },
      { status: 500, headers: FINANCE_NO_STORE_HEADERS }
    );
  }
}
