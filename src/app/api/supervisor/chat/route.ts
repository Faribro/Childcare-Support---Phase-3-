import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import {
  resolveUserAccessScope,
  filterRecordsByScope,
  logSecurityEvent,
} from '@/lib/server/authorisation';
import {
  canonicalSubmissionAdapter,
  filterAuthorisedRecord,
  type UserRole,
} from '@/lib/server/canonicalSubmissionAdapter';
import {
  parseBeneficiaryRecord,
  deduplicateRecordsByChild,
  type SupervisorBeneficiaryRow,
} from '@/lib/read-model/supervisorReadModel';
import {
  filterBeneficiaryRows,
  INITIAL_COLUMN_FILTERS,
  type LinelistColumnFilters,
} from '@/components/supervisor/linelistFilterUtils';
import { AIMultimodalGateway } from '@/features/ai-multimodal/gateway';
import {
  buildActiveScopePillText,
  executeDeterministicCopilot,
} from '@/features/copilot/copilotOrchestrator';
import { applyGrantRangeToRows } from '@/features/copilot/copilotTools';
import { redactSensitiveObject, safeAuditLog, sanitizeCopilotText } from '@/lib/security/piiRedactor';
import { deriveSubmissionStages } from '@/lib/shared/submissionStages';

export const dynamic = 'force-dynamic';
export const fetchCache = 'force-no-store';
export const revalidate = 0;

const NO_STORE_HEADERS = {
  'Cache-Control': 'private, no-store, no-cache, max-age=0, must-revalidate',
  Pragma: 'no-cache',
};

const ChatRequestSchema = z.object({
  query: z.string().min(1).max(4000),
  mode: z.enum(['auto', 'leadership_26q', 'clinical_kyc', 'offline']).default('auto'),
  attachedNotes: z.string().max(12000).optional(),
  activeScopeLabel: z.string().max(200).optional(),
  stream: z.boolean().optional(),
  history: z
    .array(
      z.object({
        role: z.enum(['user', 'assistant']),
        content: z.string().max(4000),
      })
    )
    .max(20)
    .optional(),
  activeFilters: z
    .object({
      searchTerm: z.string().optional(),
      worklistTab: z
        .enum(['all', 'bank_pending', 'pending_approval', 'intake_pending', 'intake_complete'])
        .optional(),
      missingDocFilter: z.string().nullable().optional(),
      grantMinInr: z.number().nullable().optional(),
      grantMaxInr: z.number().nullable().optional(),
      columnFilters: z.record(z.string(), z.array(z.string())).optional(),
    })
    .optional(),
});

function hasSupervisorCopilotAccess(role: string, isVerified: boolean): boolean {
  if (!isVerified) return false;
  return ['ADMIN', 'LEADERSHIP', 'STATE_REVIEWER', 'AUDITOR'].includes(role);
}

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
      { status: 'error', code: 'FORBIDDEN', message: 'Supervisor or Leadership role required.' },
      { status: 403, headers: NO_STORE_HEADERS }
    );
  }

  try {
    const health = await AIMultimodalGateway.probeAirGappedHealth();
    return NextResponse.json(
      {
        status: 'success',
        data: {
          engineStatus: health.mode,
          adkReachable: health.adkReachable,
          ollamaReachable: health.ollamaReachable,
          airGappedOnly: health.airGappedOnly,
          modelId: health.modelId,
        },
      },
      { headers: NO_STORE_HEADERS }
    );
  } catch (err) {
    safeAuditLog('api.supervisor.chat.health_violation', {
      message: err instanceof Error ? err.message : 'Air-gap configuration violation',
    });
    return NextResponse.json(
      {
        status: 'error',
        code: 'AIR_GAP_VIOLATION',
        message: 'Non-loopback AI endpoint rejected under air-gap policy.',
      },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}

export async function POST(req: NextRequest) {
  const requestId = `chat-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

  try {
    const scope = await resolveUserAccessScope(req);
    if (!scope.isVerified) {
      logSecurityEvent({
        actor: scope.userId,
        actorRole: scope.role,
        eventType: 'AUTH_FAILURE',
        outcome: 'DENY',
        targetResource: '/api/supervisor/chat',
        details: 'Unverified caller denied on Supervisor Copilot chat API.',
      });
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
        targetResource: '/api/supervisor/chat',
        details: `Role ${scope.role} forbidden to access Supervisor Intelligence Copilot.`,
      });
      return NextResponse.json(
        { status: 'error', code: 'FORBIDDEN', message: 'Supervisor or Leadership access required.' },
        { status: 403, headers: NO_STORE_HEADERS }
      );
    }

    const body = await req.json().catch(() => null);
    const parsed = ChatRequestSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        {
          status: 'error',
          code: 'VALIDATION_ERROR',
          message: 'Invalid Copilot query payload.',
          details: parsed.error.flatten(),
        },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    const { query, mode, attachedNotes, activeScopeLabel, activeFilters, history } = parsed.data;
    const mapperRole: UserRole = scope.role === 'AUDITOR' ? 'auditor' : 'supervisor';

    safeAuditLog('api.supervisor.chat.query', {
      requestId,
      actor: scope.userId,
      role: scope.role,
      mode,
      queryPreview: sanitizeCopilotText(query).slice(0, 120),
    });

    // Fetch live authorized dataset directly from canonical server adapter
    const listRes = await canonicalSubmissionAdapter.listSubmissions({
      limit: 100,
      role: mapperRole,
    });

    if (listRes.status === 'error') {
      return NextResponse.json(
        {
          status: 'error',
          code: listRes.code || 'UPSTREAM_UNAVAILABLE',
          message: listRes.message || 'Unable to fetch authorized submissions for Copilot analysis.',
        },
        { status: listRes.statusCode || 502, headers: NO_STORE_HEADERS }
      );
    }

    const rawRecords = listRes.data?.records || (Array.isArray(listRes.data) ? listRes.data : []);
    const scopedRows: SupervisorBeneficiaryRow[] = filterRecordsByScope(scope, rawRecords).map((r: any) =>
      parseBeneficiaryRecord(filterAuthorisedRecord(r, mapperRole))
    );
    const authorizedRows = deduplicateRecordsByChild(scopedRows).distinctRecords;

    // Narrow to active Linelist view inside already-authorized rows
    const evalUser = {
      userId: scope.userId,
      name: scope.name,
      role: scope.role,
      allowedStates: scope.allowedStates,
      allowedDistricts: scope.allowedDistricts,
      isVerified: true,
    };

    const columnFilters: LinelistColumnFilters = {
      ...INITIAL_COLUMN_FILTERS,
      ...((activeFilters?.columnFilters as Partial<LinelistColumnFilters> | undefined) || {}),
    };
    let filteredRows = filterBeneficiaryRows(
      authorizedRows,
      columnFilters,
      activeFilters?.searchTerm || '',
      evalUser
    );
    if (activeFilters?.worklistTab === 'bank_pending') {
      filteredRows = filteredRows.filter((r) => {
        const st = deriveSubmissionStages(r.rawRecord || r);
        return r.isApproved && st.bankWorkflow === 'pending';
      });
    } else if (activeFilters?.worklistTab === 'pending_approval') {
      filteredRows = filteredRows.filter((r) => !r.isApproved);
    } else if (activeFilters?.worklistTab === 'intake_pending') {
      filteredRows = filteredRows.filter((r) => {
        const st = deriveSubmissionStages(r.rawRecord || r);
        return (
          st.intakeCompleteness === 'incomplete' ||
          st.intakeCompleteness === 'pending_review' ||
          st.intakeCompleteness === 'partial'
        );
      });
    } else if (activeFilters?.worklistTab === 'intake_complete') {
      filteredRows = filteredRows.filter((r) => {
        const st = deriveSubmissionStages(r.rawRecord || r);
        return r.isApproved && st.bankWorkflow === 'complete' && st.intakeCompleteness === 'complete';
      });
    }
    if (activeFilters?.missingDocFilter) {
      const needle = activeFilters.missingDocFilter.toLowerCase();
      filteredRows = filteredRows.filter((r) =>
        r.documentStatus.pendingDocs.some((d) => d.toLowerCase().includes(needle))
      );
    }
    filteredRows = applyGrantRangeToRows(
      filteredRows,
      activeFilters?.grantMinInr,
      activeFilters?.grantMaxInr
    );

    // Execute tool-first orchestration (conversational intents + exact cohort analytics)
    let engineStatus: 'air_gapped_adk' | 'air_gapped_ollama' | 'offline_deterministic' =
      'offline_deterministic';

    const deterministicMsg = executeDeterministicCopilot({
      query,
      mode,
      authorizedRows,
      filteredRows,
      user: evalUser,
      activeScopeLabel,
      engineStatus,
      attachedNotes,
      history,
    });

    const cohortContextSummary = buildActiveScopePillText(authorizedRows, filteredRows, evalUser);
    const isGuardrailMessage =
      deterministicMsg.content.startsWith('⛔') || deterministicMsg.content.startsWith('🔒');

    // Optional LLM synthesis grounded in cohort scope (conversational) or exact tool facts (analytical)
    let finalContent = deterministicMsg.content;
    if (mode !== 'offline' && !isGuardrailMessage) {
      const turnKind = deterministicMsg.turnKind === 'conversational' ? 'conversational' : 'analytical';
      try {
        const synth = await AIMultimodalGateway.runAgenticCopilotTurn({
          userQuery: query,
          history,
          turnKind,
          cohortContextSummary,
          deterministicSummary: turnKind === 'analytical' ? deterministicMsg.content : undefined,
          userId: scope.userId,
          sessionId: requestId,
        });
        engineStatus = synth.engine;
        if (synth.text) {
          finalContent =
            turnKind === 'conversational'
              ? synth.text
              : `${synth.text}\n\n${deterministicMsg.content}`;
        }
      } catch (airGapErr) {
        // If AIR_GAPPED_AI_ONLY=true rejected a non-loopback configured URL, surface 500 fail-closed!
        if (airGapErr instanceof Error && /Air-gap policy violation/i.test(airGapErr.message)) {
          safeAuditLog('api.supervisor.chat.air_gap_block', { message: airGapErr.message });
          return NextResponse.json(
            { status: 'error', code: 'AIR_GAP_VIOLATION', message: airGapErr.message },
            { status: 500, headers: NO_STORE_HEADERS }
          );
        }
        engineStatus = 'offline_deterministic';
      }
    }

    const finalPayload = redactSensitiveObject({
      ...deterministicMsg,
      engine: engineStatus,
      content: sanitizeCopilotText(finalContent),
    });

    const wantsStream =
      parsed.data.stream === true ||
      (req.headers.get('accept') || '').includes('text/event-stream');

    if (wantsStream) {
      const encoder = new TextEncoder();
      const stream = new ReadableStream({
        start(controller) {
          const pushEvent = (event: string, data: unknown) => {
            controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
          };
          for (const step of finalPayload.thinkingSteps || []) {
            pushEvent('thinking', step);
          }
          const chunks = finalPayload.content.match(/.{1,140}(\s|$)/gs) || [finalPayload.content];
          for (const chunk of chunks) {
            pushEvent('delta', { text: chunk });
          }
          pushEvent('final', { status: 'success', data: finalPayload });
          controller.close();
        },
      });
      return new NextResponse(stream, {
        status: 200,
        headers: {
          ...NO_STORE_HEADERS,
          'Content-Type': 'text/event-stream; charset=utf-8',
        },
      });
    }

    return NextResponse.json(
      { status: 'success', data: finalPayload },
      { headers: NO_STORE_HEADERS }
    );
  } catch (err) {
    safeAuditLog('api.supervisor.chat.error', {
      requestId,
      message: err instanceof Error ? err.message : 'Unexpected failure',
    });
    return NextResponse.json(
      { status: 'error', code: 'INTERNAL_ERROR', message: 'Copilot analysis failed cleanly.' },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}
