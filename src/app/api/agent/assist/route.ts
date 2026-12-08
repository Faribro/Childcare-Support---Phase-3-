import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { resolveUserAccessScope, logSecurityEvent } from '@/lib/server/authorisation';
import { safeAuditLog } from '@/lib/security/piiRedactor';
import {
  Assessment83Schema,
  computeClinicalMetricsDeterministic,
  computeEducationTotal,
  validateAssessmentForSubmission,
} from '@/lib/schemas/assessment83';
import { AIMultimodalGateway } from '@/features/ai-multimodal/gateway';

export const dynamic = 'force-dynamic';

const ADK_API_BASE = (process.env.ADK_API_BASE ?? 'http://127.0.0.1:8000').trim();
const ADK_APP_NAME = 'childcare_intake_agent';

const AssistRequestSchema = z.object({
  sessionId: z.string().min(4).max(128),
  userId: z.string().min(1).max(128).optional(),
  mode: z.enum(['extract_notes', 'validate_and_compute']),
  notes: z.string().max(12000).optional(),
  currentRecord: Assessment83Schema.partial(),
});

async function ensureAdkSession(userId: string, sessionId: string): Promise<void> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3000);
  try {
    const res = await fetch(
      `${ADK_API_BASE}/apps/${ADK_APP_NAME}/users/${encodeURIComponent(userId)}/sessions/${encodeURIComponent(sessionId)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
        cache: 'no-store',
        signal: controller.signal,
      }
    );
    if (!res.ok && res.status !== 409 && res.status !== 400) {
      throw new Error(`ADK session init failed with status ${res.status}`);
    }
  } finally {
    clearTimeout(timer);
  }
}

export async function POST(req: NextRequest) {
  try {
    // 1. Fail-closed loopback check (blocks non-loopback targets even before reading body)
    AIMultimodalGateway.assertLoopbackEndpoint(ADK_API_BASE);

    // 2. Server-side session verification (never trust client-supplied role/userId)
    const scope = await resolveUserAccessScope(req);
    if (!scope.isVerified) {
      logSecurityEvent({
        actor: scope.userId,
        actorRole: scope.role,
        eventType: 'ACCESS_DENIED',
        outcome: 'DENY',
        targetResource: '/api/agent/assist',
        details: 'Unverified caller denied on /api/agent/assist',
      });
      return NextResponse.json(
        { error: 'Authentication required to run local intake copilot.' },
        { status: 401 }
      );
    }

    const body = await req.json().catch(() => null);
    const parsed = AssistRequestSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Invalid request payload', details: parsed.error.flatten() },
        { status: 400 }
      );
    }

    const { sessionId, mode, notes, currentRecord } = parsed.data;
    const effectiveUserId = scope.userId;
    safeAuditLog('api.agent.assist.request', {
      sessionId,
      userId: effectiveUserId,
      mode,
      uniqueId: currentRecord.uniqueId,
    });

    // 3. Deterministic baseline metrics & rules (never delegated to LLM math)
    const mergedForCheck = Assessment83Schema.parse({
      uniqueId: currentRecord.uniqueId ?? 'DRAFT-TEMP',
      ...currentRecord,
    });
    const deterministicEduTotal = computeEducationTotal(mergedForCheck);
    const deterministicClinical = computeClinicalMetricsDeterministic({
      weightKg: mergedForCheck.currentWeightKg,
      heightCm: mergedForCheck.currentHeightCm,
      hemoglobinGdL: mergedForCheck.hemoglobinGdL,
      ageYears: mergedForCheck.age,
      viralLoad: mergedForCheck.viralLoad,
      vlStatus: mergedForCheck.vlStatus,
      malnutritionSymptoms: mergedForCheck.symptomsOfMalnutrition,
    });
    const deterministicValidation = validateAssessmentForSubmission(mergedForCheck);

    // 4. Call local loopback ADK sidecar
    try {
      await ensureAdkSession(effectiveUserId, sessionId);

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 8000);
      const promptText =
        mode === 'extract_notes'
          ? `Extract 83-field values from these field interview notes, invoke deterministic tools, and return ONLY JSON.\n\nCURRENT_STATE:\n${JSON.stringify(currentRecord)}\n\nNOTES:\n${notes ?? ''}`
          : `Run clinical, cost, and KYC validators on this record and return ONLY JSON.\n\nRECORD:\n${JSON.stringify(currentRecord)}`;

      const adkResponse = await fetch(`${ADK_API_BASE}/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          appName: ADK_APP_NAME,
          userId: effectiveUserId,
          sessionId,
          newMessage: {
            role: 'user',
            parts: [{ text: promptText }],
          },
        }),
        cache: 'no-store',
        signal: controller.signal,
      });
      clearTimeout(timer);

      if (!adkResponse.ok) {
        return NextResponse.json(
          {
            error: 'Local ADK sidecar unavailable',
            engine: 'offline_deterministic',
            fallbackDeterministic: {
              proposedFields: {
                ...deterministicClinical.proposedFields,
                totalAnnualEducationCost: deterministicEduTotal,
              },
              validationIssues: deterministicValidation.errors,
              clinicalFlags: deterministicClinical.clinicalFlags.map((f) => f.message),
            },
          },
          { status: 503 }
        );
      }

      const events = (await adkResponse.json()) as Array<{
        content?: { parts?: Array<{ text?: string }> };
      }>;

      const lastText =
        [...events]
          .reverse()
          .flatMap((e) => e.content?.parts ?? [])
          .find((p) => typeof p.text === 'string' && p.text.trim().length > 0)?.text ?? '{}';

      let agentPayload: Record<string, unknown> = {};
      try {
        const jsonMatch = lastText.match(/\{[\s\S]*\}/);
        agentPayload = jsonMatch ? JSON.parse(jsonMatch[0]) : {};
      } catch {
        agentPayload = { summary: lastText, proposedFields: {}, validationIssues: [] };
      }

      const rawProposed = { ...((agentPayload.proposedFields ?? {}) as Record<string, unknown>) };
      // Enforce human-in-the-loop governance locks
      delete rawProposed.reviewConfirmed;
      delete rawProposed.approvedAllianceIndia;

      // Override math deterministically so LLM drift never reaches UI
      if (deterministicClinical.proposedFields.bmi !== undefined) {
        rawProposed.bmi = deterministicClinical.proposedFields.bmi;
        rawProposed.bmiCategory = deterministicClinical.proposedFields.bmiCategory;
      }
      if (deterministicClinical.proposedFields.hbCategory !== undefined) {
        rawProposed.hbCategory = deterministicClinical.proposedFields.hbCategory;
      }
      if (deterministicClinical.proposedFields.vlCategory !== undefined) {
        rawProposed.vlCategory = deterministicClinical.proposedFields.vlCategory;
      }
      rawProposed.totalAnnualEducationCost = deterministicEduTotal;

      safeAuditLog('api.agent.assist.response', {
        sessionId,
        proposedKeys: Object.keys(rawProposed),
        deterministicIssueCount: deterministicValidation.errors.length,
      });

      return NextResponse.json({
        engine: 'air_gapped_adk',
        summary:
          typeof agentPayload.summary === 'string'
            ? agentPayload.summary
            : 'Review proposed updates and clinical/KYC checks below.',
        proposedFields: rawProposed,
        validationIssues: deterministicValidation.errors,
        clinicalFlags: deterministicClinical.clinicalFlags.map((f) => f.message),
        requiresHumanConfirmation: true,
      });
    } catch {
      return NextResponse.json(
        {
          error: 'Local ADK sidecar unavailable',
          engine: 'offline_deterministic',
          fallbackDeterministic: {
            proposedFields: {
              ...deterministicClinical.proposedFields,
              totalAnnualEducationCost: deterministicEduTotal,
            },
            validationIssues: deterministicValidation.errors,
            clinicalFlags: deterministicClinical.clinicalFlags.map((f) => f.message),
          },
        },
        { status: 503 }
      );
    }
  } catch (err) {
    safeAuditLog('api.agent.assist.error', {
      message: err instanceof Error ? err.message : 'Unknown error',
    });
    return NextResponse.json({ error: 'Offline agent request failed' }, { status: 500 });
  }
}
