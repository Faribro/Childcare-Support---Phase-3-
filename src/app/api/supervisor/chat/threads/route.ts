import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import {
  resolveUserAccessScope,
  validateMutationOrigin,
  logSecurityEvent,
} from '@/lib/server/authorisation';
import {
  deleteCopilotThreadServer,
  listCopilotThreadsServer,
  saveCopilotThreadServer,
} from '@/lib/server/copilotThreadStore';
import type { CopilotThread } from '@/features/copilot/copilotTypes';

export const dynamic = 'force-dynamic';
export const fetchCache = 'force-no-store';
export const revalidate = 0;

const NO_STORE_HEADERS = {
  'Cache-Control': 'private, no-store, no-cache, max-age=0, must-revalidate',
  Pragma: 'no-cache',
};

function hasSupervisorCopilotAccess(role: string, isVerified: boolean): boolean {
  if (!isVerified) return false;
  return ['ADMIN', 'LEADERSHIP', 'STATE_REVIEWER', 'AUDITOR'].includes(role);
}

const ThreadMessageSchema = z.object({
  id: z.string().min(1).max(120),
  role: z.enum(['user', 'assistant']),
  content: z.string().max(32000),
  timestamp: z.string().max(80),
  mode: z.enum(['auto', 'leadership_26q', 'clinical_kyc', 'offline']).optional(),
  engine: z.enum(['air_gapped_adk', 'air_gapped_ollama', 'offline_deterministic']).optional(),
  turnKind: z.enum(['conversational', 'analytical', 'guardrail']).optional(),
  thinkingSteps: z.array(z.any()).optional(),
  kpis: z.array(z.any()).optional(),
  tables: z.array(z.any()).optional(),
  refChips: z.array(z.any()).optional(),
  actionChips: z.array(z.any()).optional(),
  proposedDiffs: z.array(z.any()).optional(),
  validationIssues: z.array(z.any()).optional(),
  followUpTasks: z.array(z.any()).optional(),
  exportDatasetIds: z.array(z.string()).max(1000).optional(),
  feedback: z.enum(['up', 'down']).nullable().optional(),
});

const SaveThreadSchema = z.object({
  threadId: z.string().min(1).max(120),
  scopeSignature: z.string().min(1).max(120),
  title: z.string().min(1).max(160),
  pinned: z.boolean().default(false),
  messages: z.array(ThreadMessageSchema).max(60),
  createdAt: z.string().max(80),
  updatedAt: z.string().max(80),
});

export async function GET(req: NextRequest) {
  const scope = await resolveUserAccessScope(req);
  if (!scope.isVerified) {
    return NextResponse.json(
      { status: 'error', code: 'UNAUTHORIZED', message: 'Authentication required.' },
      { status: 401, headers: NO_STORE_HEADERS }
    );
  }
  if (!hasSupervisorCopilotAccess(scope.role, scope.isVerified)) {
    return NextResponse.json(
      { status: 'error', code: 'FORBIDDEN', message: 'Supervisor or Leadership access required.' },
      { status: 403, headers: NO_STORE_HEADERS }
    );
  }

  const scopeSignature = req.nextUrl.searchParams.get('scopeSignature') || undefined;
  const threads = await listCopilotThreadsServer(scope.userId, scopeSignature);
  return NextResponse.json(
    { status: 'success', data: { threads } },
    { headers: NO_STORE_HEADERS }
  );
}

export async function PUT(req: NextRequest) {
  const originCheck = validateMutationOrigin(req);
  if (!originCheck.valid) {
    return NextResponse.json(
      { status: 'error', code: 'FORBIDDEN_ORIGIN', message: originCheck.reason || 'Invalid origin.' },
      { status: 403, headers: NO_STORE_HEADERS }
    );
  }

  const scope = await resolveUserAccessScope(req);
  if (!scope.isVerified) {
    return NextResponse.json(
      { status: 'error', code: 'UNAUTHORIZED', message: 'Authentication required.' },
      { status: 401, headers: NO_STORE_HEADERS }
    );
  }
  if (!hasSupervisorCopilotAccess(scope.role, scope.isVerified)) {
    logSecurityEvent({
      actor: scope.userId,
      actorRole: scope.role,
      eventType: 'ACCESS_DENIED',
      outcome: 'DENY',
      targetResource: '/api/supervisor/chat/threads',
      details: `Role ${scope.role} forbidden to save Copilot threads.`,
    });
    return NextResponse.json(
      { status: 'error', code: 'FORBIDDEN', message: 'Supervisor or Leadership access required.' },
      { status: 403, headers: NO_STORE_HEADERS }
    );
  }

  const body = await req.json().catch(() => null);
  const parsed = SaveThreadSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        status: 'error',
        code: 'VALIDATION_ERROR',
        message: 'Invalid Copilot thread payload.',
        details: parsed.error.flatten(),
      },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  const threadPayload: CopilotThread = {
    ...parsed.data,
    userId: scope.userId,
  };
  const saved = await saveCopilotThreadServer(scope.userId, threadPayload);
  return NextResponse.json(
    { status: 'success', data: { thread: saved } },
    { headers: NO_STORE_HEADERS }
  );
}

export async function DELETE(req: NextRequest) {
  const originCheck = validateMutationOrigin(req);
  if (!originCheck.valid) {
    return NextResponse.json(
      { status: 'error', code: 'FORBIDDEN_ORIGIN', message: originCheck.reason || 'Invalid origin.' },
      { status: 403, headers: NO_STORE_HEADERS }
    );
  }

  const scope = await resolveUserAccessScope(req);
  if (!scope.isVerified) {
    return NextResponse.json(
      { status: 'error', code: 'UNAUTHORIZED', message: 'Authentication required.' },
      { status: 401, headers: NO_STORE_HEADERS }
    );
  }
  if (!hasSupervisorCopilotAccess(scope.role, scope.isVerified)) {
    return NextResponse.json(
      { status: 'error', code: 'FORBIDDEN', message: 'Supervisor or Leadership access required.' },
      { status: 403, headers: NO_STORE_HEADERS }
    );
  }

  let threadId = req.nextUrl.searchParams.get('threadId') || '';
  if (!threadId) {
    const body = await req.json().catch(() => null);
    if (body && typeof body.threadId === 'string') {
      threadId = body.threadId;
    }
  }
  if (!threadId) {
    return NextResponse.json(
      { status: 'error', code: 'VALIDATION_ERROR', message: 'Missing threadId parameter.' },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  await deleteCopilotThreadServer(scope.userId, threadId);
  return NextResponse.json(
    { status: 'success', data: { deleted: true, threadId } },
    { headers: NO_STORE_HEADERS }
  );
}
