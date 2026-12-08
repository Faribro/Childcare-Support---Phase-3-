import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import {
  filterRecordsByScope,
  logSecurityEvent,
  resolveUserAccessScope,
} from '@/lib/server/authorisation';
import {
  canonicalSubmissionAdapter,
  filterAuthorisedRecord,
  type UserRole,
} from '@/lib/server/canonicalSubmissionAdapter';
import {
  deduplicateRecordsByChild,
  parseBeneficiaryRecord,
} from '@/lib/read-model/supervisorReadModel';
import {
  LinelistExcelGenerator,
  type LinelistExportRow,
} from '@/features/leadership-reporting/linelist-excel-generator';
import { safeAuditLog } from '@/lib/security/piiRedactor';

export const dynamic = 'force-dynamic';
export const fetchCache = 'force-no-store';
export const revalidate = 0;

const NO_STORE_HEADERS = {
  'Cache-Control': 'private, no-store, no-cache, max-age=0, must-revalidate',
  Pragma: 'no-cache',
};

const ExportBodySchema = z.object({
  recordIds: z.array(z.string()).max(500).optional(),
  stateFilter: z.string().nullable().optional(),
  title: z.string().max(160).optional(),
});

export async function POST(req: NextRequest) {
  try {
    const scope = await resolveUserAccessScope(req);
    if (!scope.isVerified) {
      return NextResponse.json(
        { status: 'error', code: 'UNAUTHORIZED', message: 'Authentication required.' },
        { status: 401, headers: NO_STORE_HEADERS }
      );
    }

    if (!['ADMIN', 'LEADERSHIP', 'STATE_REVIEWER', 'AUDITOR'].includes(scope.role)) {
      return NextResponse.json(
        { status: 'error', code: 'FORBIDDEN', message: 'Supervisor or Leadership clearance required.' },
        { status: 403, headers: NO_STORE_HEADERS }
      );
    }

    const body = await req.json().catch(() => ({}));
    const parsed = ExportBodySchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { status: 'error', code: 'VALIDATION_ERROR', message: 'Invalid export request payload.' },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    const mapperRole: UserRole = scope.role === 'AUDITOR' ? 'auditor' : 'supervisor';
    const listRes = await canonicalSubmissionAdapter.listSubmissions({
      limit: 100,
      role: mapperRole,
    });

    if (listRes.status === 'error') {
      return NextResponse.json(
        { status: 'error', code: listRes.code || 'UPSTREAM_UNAVAILABLE', message: listRes.message || 'Fetch failed' },
        { status: listRes.statusCode || 502, headers: NO_STORE_HEADERS }
      );
    }

    const rawRecords = listRes.data?.records || (Array.isArray(listRes.data) ? listRes.data : []);
    let scopedRows = deduplicateRecordsByChild(
      filterRecordsByScope(scope, rawRecords).map((r: any) =>
        parseBeneficiaryRecord(filterAuthorisedRecord(r, mapperRole))
      )
    ).distinctRecords;

    if (parsed.data.recordIds && parsed.data.recordIds.length > 0) {
      const idSet = new Set(parsed.data.recordIds);
      scopedRows = scopedRows.filter((r) => idSet.has(r.id) || idSet.has(r.artNumber));
    }

    const excelRows: LinelistExportRow[] = scopedRows.map((r, idx) => {
      const raw = r.rawRecord || {};
      const onlyDrive = (url: unknown): string | null => {
        if (typeof url !== 'string') return null;
        const clean = url.trim();
        return clean.startsWith('https://drive.google.com/') || clean.startsWith('https://docs.google.com/')
          ? clean
          : null;
      };
      const maskedChildName = `Child ${String(r.artNumber || r.id).slice(-4) || String(idx + 1).padStart(4, '0')}`;
      return {
        childId: r.artNumber || r.id,
        childNameMasked: maskedChildName,
        state: r.state || 'Maharashtra',
        district: r.district || '—',
        ageMonths: r.age !== null && r.age !== undefined ? Math.round(r.age * 12) : 0,
        gender: /^f/i.test(r.gender) ? 'F' : 'M',
        orphanStatus: r.orphanStatus || 'NON_ORPHAN',
        schoolType: r.schoolType || 'GOVERNMENT_SCHOOL',
        visitDate: r.lastVisit || new Date().toISOString().slice(0, 10),
        submissionDate: (r.createdAt || new Date().toISOString()).slice(0, 10),
        verificationStatus: r.isApproved ? 'APPROVED' : 'PENDING',
        signatureDriveUrl: onlyDrive(raw['6\nSignature /\nThumb Impression'] || raw.signatureDataUrl),
        passbookDriveUrl: onlyDrive(raw['25\nPassbook Front Page Link'] || raw.passbookPhotoUrl),
        aadhaarDriveUrl: onlyDrive(raw['26\nAadhaar Card Link'] || raw.aadhaarCardPhotoUrl),
        childPhotoDriveUrl: onlyDrive(raw['27\nPassport Size Photo Link'] || raw.childPhotoUrl),
        feeReceiptDriveUrl: onlyDrive(raw['64\nSchool Fee Receipt Link'] || raw.feeReceiptPhotoUrl),
        marksheetDriveUrl: onlyDrive(raw['65\nMarksheet Photo Link'] || raw.marksheetPhotoUrl),
      };
    });

    const generator = new LinelistExcelGenerator();
    const stateLabel =
      parsed.data.stateFilter ||
      (scope.allowedStates.includes('*') ? null : scope.allowedStates[0] || null);
    const artifact = generator.generateWorkbook(excelRows, {
      title: parsed.data.title || 'Childcare Copilot Linelist Export',
      year: new Date().getFullYear(),
      monthOrRange: 'Current_Cohort',
      dateBasis: 'VISIT_DATE',
      stateFilter: stateLabel,
      generatedByMasked: scope.userId,
    });

    logSecurityEvent({
      actor: scope.userId,
      actorRole: scope.role,
      eventType: 'RECORD_EXPORTED',
      outcome: 'ALLOW',
      targetResource: artifact.filename,
      details: `Copilot Excel export generated (${artifact.rowCount} rows, ${artifact.byteSize} bytes)`,
    });
    safeAuditLog('api.supervisor.chat.export', {
      actor: scope.userId,
      rowCount: artifact.rowCount,
      sha256: artifact.sha256.slice(0, 12),
    });

    return new NextResponse(new Uint8Array(artifact.buffer), {
      status: 200,
      headers: {
        ...NO_STORE_HEADERS,
        'Content-Type': artifact.mimeType,
        'Content-Disposition': `attachment; filename="${artifact.filename}"`,
        'X-Content-Type-Options': 'nosniff',
      },
    });
  } catch (err) {
    safeAuditLog('api.supervisor.chat.export_error', {
      message: err instanceof Error ? err.message : 'Export error',
    });
    return NextResponse.json(
      { status: 'error', code: 'INTERNAL_ERROR', message: 'Failed to build Excel workbook.' },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}
