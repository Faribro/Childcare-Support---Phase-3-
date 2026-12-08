import { describe, it, expect, beforeEach, vi } from 'vitest';
import { NextRequest } from 'next/server';
import sharp from 'sharp';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import {
  PAGE_METRICS,
  PHI,
  SPACING_PT,
  getAllDesignTokenHexes,
  hasCoolBlueOrGreenCast,
} from '@/lib/server/pdf/pdfDesignTokens';
import {
  collectAllSvgStrings,
  getWarmMonochromeLogoPng,
} from '@/lib/server/pdf/pdfArtworkSvg';
import { mapSubmissionToPdfData } from '@/lib/server/pdf/pdfDataMapper';
import type { ResolvedPdfAttachment } from '@/lib/server/pdf/attachmentResolver';
import {
  generateBeneficiaryPdfBuffer,
  generateBeneficiaryPdfBufferAsync,
} from '@/lib/server/pdfExportService';
import { extractPdfRenderedText } from '@/test/utils/pdfTextExtractor';
import { TRANSLATIONS } from '@/lib/i18n/translations';
import { GET as getExportRoute } from '@/app/api/submissions/[submissionId]/export/route';
import { canonicalSubmissionAdapter } from '@/lib/server/canonicalSubmissionAdapter';
import { createSessionToken } from '@/lib/server/sessionService';
import * as authorisationModule from '@/lib/server/authorisation';

describe('Survey PDF Redesign: Golden Ratio (φ = 1.618), Warm Monochrome/Crimson & Attachments', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  describe('1. Strictly Warm Monochrome + Crimson Palette (ZERO Blues, ZERO Greens)', () => {
    it('contains zero blue-dominant or green-dominant hex colors in design tokens and vector SVGs', () => {
      const hexes = getAllDesignTokenHexes();
      expect(hexes.length).toBeGreaterThan(10);
      for (const hex of hexes) {
        expect(hasCoolBlueOrGreenCast(hex)).toBe(false);
      }

      const svgs = collectAllSvgStrings();
      for (const svg of svgs) {
        const matches = [...svg.matchAll(/#[0-9a-fA-F]{6}/g)].map((m) => m[0]);
        for (const m of matches) {
          expect(hasCoolBlueOrGreenCast(m)).toBe(false);
        }
      }
    });

    it('recolors public/alliance-india-logo.png via sharp so zero green-dominant or blue-dominant pixels exist', async () => {
      const logoPng = await getWarmMonochromeLogoPng();
      expect(Buffer.isBuffer(logoPng)).toBe(true);
      expect(logoPng.length).toBeGreaterThan(200);

      const { data } = await sharp(logoPng).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
      for (let i = 0; i < data.length; i += 4) {
        const r = data[i];
        const g = data[i + 1];
        const b = data[i + 2];
        const a = data[i + 3];
        if (a < 8) continue;
        expect(g).toBeLessThanOrEqual(r);
        expect(b).toBeLessThanOrEqual(r);
      }
    });

    it('adheres strictly to Golden Ratio geometry metrics', () => {
      const ratio = PAGE_METRICS.majorColMm / PAGE_METRICS.minorColMm;
      expect(Math.abs(ratio - PHI)).toBeLessThan(0.02);
      expect(PAGE_METRICS.majorColMm + PAGE_METRICS.gutterMm + PAGE_METRICS.minorColMm).toBe(
        PAGE_METRICS.contentWidthMm
      );
      expect(SPACING_PT.sm / SPACING_PT.xs).toBeCloseTo(PHI, 1);
      expect(SPACING_PT.md / SPACING_PT.sm).toBeCloseTo(PHI, 1);
      expect(SPACING_PT.lg / SPACING_PT.md).toBeCloseTo(PHI, 1);
    });
  });

  describe('2. Canonical 9 Sections, Bilingual Devanagari Consent, RBAC Masking & Sanitization', () => {
    const richRecord = {
      id: 'a86edea8-022c-499b-a1a8-426cd1d45398',
      uniqueId: 'MH-JAL-071502-01',
      isApproved: true,
      approvedAllianceIndia: 'APPROVED',
      selectedCategories: ['education', 'nutrition', 'hiv_support'],
      submissionTime: '2026-12-07T04:30:00Z',
      demographics: {
        artNumber: 'MH-JAL-071502-01',
        childName: 'आराध्य कदम',
        dob: '2016-03-20',
        calculatedAgeYears: 10,
        gender: 'TG',
        orphanStatus: 'Single orphan (one parent deceased)',
        guardianStatus: 'Alive',
        caregiverName: 'Sunita Kadam',
        caregiverRelationship: 'Mother',
        contactNumber: '9822055667',
        alternateContactNumber: '9765011223',
        childAadhaarNumber: '966055472512',
        srName: 'Alliance India SR',
        ssrName: 'Jalna Support SSR',
        state: 'Maharashtra',
        district: 'Jalna',
        pinCode: '431203',
        fullAddress: 'Main Road, Jalna',
      },
      caregiverConsent: {
        consentProvided: true,
        consentVersion: 'v2.0',
        consentCapturedAt: '2026-12-07T04:20:00Z',
        caregiverName: 'Sunita Kadam',
        caregiverRelationship: 'Mother',
      },
      bankingAndKyc: {
        bankAccountHolderName: 'Sunita Kadam',
        bankAccountNumber: '334455667788',
        bankIfscCode: 'SBIN0004321',
      },
      householdFinancial: {
        totalFamilyMembers: 4,
        numberOfChildrenUnder18: 2,
        monthlyIncomeRs: 9500,
        mainSourceOfIncome: 'Daily wage labour',
      },
      health: {
        weightKg: 28,
        heightCm: 132,
        bmi: 16.1,
        bmiCategory: 'Normal',
        haemoglobinGdl: 11.8,
        hbCategory: 'Normal',
        artStatus: 'On ART',
        artIdNumber: '0049281',
        cd4Count: '710 cells/mm3',
        viralLoad: '40',
        vlCategory: 'Suppressed',
        hasDisability: 'No',
      },
      nutrition: {
        appetite: 'Good',
        mealsPerDay: 3,
        malnutritionSymptoms: 'No acute symptoms',
      },
      educationStatus: {
        educationStatus: 'Currently going to school',
        schoolName: 'Z.P. School Jalna',
        schoolType: 'Government school',
        currentClass: 'Class 5',
        attendance: 'Regular',
        receivingEducationSchemeBenefit: 'Yes',
      },
      educationExpenses: {
        schoolFees: 2500,
        books: 500,
        totalAnnualCost: 3000,
        remarks: 'Routine intake caseworker note gcs://cs-p3-childcare-production/secret.jpg LOGO DPDP',
      },
      educationSupportRequired: {
        requiredSchoolFees: 2500,
        requiredBooks: 500,
        totalRequiredSupport: 3000,
      },
      finalReview: {
        allInfoCorrect: true,
        formSubmittedBy: 'Priya Deshmukh',
        organizationName: 'India HIV/AIDS Alliance',
        organizationEmail: 'priya@allianceindia.org',
      },
    };

    it('enforces exact section order, Field Worker attribution, real consent copy, and forbidden token stripping', async () => {
      const mapped = mapSubmissionToPdfData(richRecord, { maskContactPhone: true });
      expect(mapped.sections.map((s) => s.key)).toEqual([
        'consent',
        'demographics',
        'banking',
        'household',
        'health',
        'nutrition',
        'education',
        'expenses',
        'review',
      ]);
      expect(mapped.fieldWorkerName).toBe('Priya Deshmukh');
      expect(mapped.sections[0].consentBlock?.noticeBodyEn).toBe(TRANSLATIONS.en.consent_audio_statement);
      expect(mapped.sections[0].consentBlock?.noticeBodyHi).toBe(TRANSLATIONS.hi.consent_audio_statement);

      // RBAC masking check
      const caregiverContactField = mapped.sections[0].fields.find((f) => f.label.includes('Contact'));
      expect(caregiverContactField?.value).toBe('******5667');
      const aadhaarField = mapped.sections[1].fields.find((f) => f.label.includes('Aadhaar'));
      expect(aadhaarField?.value).toBe('XXXX-XXXX-2512');
      const bankField = mapped.sections[2].fields.find((f) => f.label.includes('Account Number'));
      expect(bankField?.value).toBe('XXXX-XXXX-7788');

      // Submitting author receives unmasked phone, while Aadhaar & Bank stay masked
      const mappedAuthor = mapSubmissionToPdfData(richRecord, { maskContactPhone: false });
      expect(mappedAuthor.sections[0].fields.find((f) => f.label.includes('Contact'))?.value).toBe('9822055667');
      expect(mappedAuthor.sections[1].fields.find((f) => f.label.includes('Aadhaar'))?.value).toBe('XXXX-XXXX-2512');
      expect(mappedAuthor.sections[2].fields.find((f) => f.label.includes('Account Number'))?.value).toBe('XXXX-XXXX-7788');

      const { buffer } = await generateBeneficiaryPdfBufferAsync(richRecord, { maskContactPhone: true });
      const { fullText } = await extractPdfRenderedText(buffer);

      expect(fullText).toContain('Priya Deshmukh');
      expect(fullText).toContain('710 cells/mm³');
      expect(fullText).toContain('Transgender (TG)');
      expect(fullText).toContain('Namaste. Before we begin');
      expect(fullText).toContain('SELECTED SUPPORT SCOPE');
      expect(fullText).toContain('REVIEW STATUS');
      expect(fullText).not.toContain('gcs://');
      expect(fullText).not.toContain('cs-p3-childcare-production');
      expect(fullText).not.toContain('caseworker');
      expect(fullText).not.toContain('intake');
      expect(fullText).not.toContain('DPDP');
      expect(fullText).not.toContain('[Consent statement text from app]');
      expect(collectAllSvgStrings().some((s) => s.includes('viewBox="0 0 324 200"'))).toBe(false);
      expect(fullText).not.toContain('ATTACHMENT - PLACEHOLDER');
      expect(fullText).not.toContain('LOGO');
      expect(fullText).not.toContain('undefined');
      expect(fullText).not.toContain('NaN');
      expect(fullText).not.toContain('[object Object]');
    });

    it('marks non-selected sections cleanly as Not applicable without bloated fake fields', async () => {
      const eduOnlyRecord = {
        ...richRecord,
        selectedCategories: ['education'],
      };
      const pdfBuf = generateBeneficiaryPdfBuffer(eduOnlyRecord, { maskContactPhone: true });
      const { fullText } = await extractPdfRenderedText(pdfBuf);
      expect(fullText).toContain('Not applicable');
      expect(fullText).toContain('07. Education Status & Schooling');
    });
  });

  describe('3. Embedded Images, Signature, Multi-Page PDF Merge & Corrupt PDF Fallback', () => {
    it('embeds signature PNG in Consent, photo attachment page, multi-page PDF merge, and corrupt fallback safely', async () => {
      const sigPng = await sharp({
        create: { width: 120, height: 40, channels: 4, background: { r: 26, g: 23, b: 22, alpha: 1 } },
      })
        .png()
        .toBuffer();

      const feeJpg = await sharp({
        create: { width: 200, height: 140, channels: 3, background: { r: 140, g: 29, b: 36 } },
      })
        .jpeg({ quality: 80 })
        .toBuffer();

      const uploadedPdf = await PDFDocument.create();
      const bold = await uploadedPdf.embedFont(StandardFonts.HelveticaBold);
      const p1 = uploadedPdf.addPage([400, 600]);
      p1.drawText('MARKSHEET PAGE 1', { x: 40, y: 500, size: 14, font: bold });
      const p2 = uploadedPdf.addPage([400, 600]);
      p2.drawText('MARKSHEET PAGE 2', { x: 40, y: 500, size: 14, font: bold });
      const uploadedPdfBytes = Buffer.from(await uploadedPdf.save());

      const attachments: ResolvedPdfAttachment[] = [
        {
          slot: 'caregiverSignature',
          label: 'Caregiver Signature / Thumb Impression',
          sectionRef: '1. Consent',
          kind: 'image',
          imageBuffer: sigPng,
          imageExt: 'png',
          uploadedAt: '2026-12-07T04:20:00Z',
        },
        {
          slot: 'feeReceiptPhoto',
          label: 'School Fee Receipt',
          sectionRef: '8. Expenses & Support',
          kind: 'image',
          imageBuffer: feeJpg,
          imageExt: 'jpg',
          uploadedAt: '2026-12-07T04:22:00Z',
        },
        {
          slot: 'marksheetPhoto',
          label: 'Academic Marksheet / Certificate',
          sectionRef: '8. Expenses & Support',
          kind: 'pdf',
          pdfBuffer: uploadedPdfBytes,
          pdfPageCount: 2,
          uploadedAt: '2026-12-07T04:24:00Z',
        },
        {
          slot: 'passbookPhoto',
          label: 'Bank Passbook Front Page',
          sectionRef: '3. Banking KYC',
          kind: 'error',
          errorReason: 'Uploaded PDF is encrypted or contains zero readable pages.',
          uploadedAt: '2026-12-07T04:25:00Z',
        },
      ];

      const { buffer, pageCount } = await generateBeneficiaryPdfBufferAsync(
        {
          id: 'SUB-ATTACH-01',
          demographics: { childName: 'Kavya Nair', artNumber: 'MH-PUN-999', state: 'Maharashtra', district: 'Pune' },
          finalReview: { formSubmittedBy: 'Anil More' },
        },
        { attachments, maskContactPhone: true }
      );

      expect(pageCount).toBeGreaterThanOrEqual(7);
      const { fullText, metadata } = await extractPdfRenderedText(buffer);
      expect(metadata.title).toBe('Survey Report - MH-PUN-999');
      expect(fullText).toContain('School Fee Receipt Attached');
      expect(fullText).toMatch(/School Fee Receipt Attached .* Page \d+/);
      expect(fullText).toMatch(/Bank Passbook Front Page Attachment Unavailable .* Page \d+/);
      expect(fullText).toMatch(/Page \d+ \(Consent\)/);
      expect(fullText).toContain('Attachment Preview Unavailable');
      expect(fullText).toContain('Uploaded PDF is encrypted or contains zero readable pages.');
      expect(fullText).toContain(`Page 1 of ${pageCount}`);
      expect(fullText).toContain(`Page ${pageCount} of ${pageCount}`);
    });
  });

  describe('4. /export Endpoint RBAC, Standardized Filename & Durable Audit Emission', () => {
    it('enforces 401/403, serves Survey_Report_<id>.pdf, and emits logSecurityEvent + recordAuditEvent(RECORD_EXPORTED)', async () => {
      const recordData = {
        id: 'SUB-EXPORT-01',
        uniqueId: 'MH-JAL-071502-01',
        state: 'Maharashtra',
        district: 'Jalna',
        createdBy: 'worker@allianceindia.org',
        demographics: {
          artNumber: 'MH-JAL-071502-01',
          childName: 'Rohan Kale',
          state: 'Maharashtra',
          district: 'Jalna',
          contactNumber: '9876543210',
        },
        educationExpenses: {
          feeReceiptPhotoUrl: 'gcs://cs-p3-childcare-production/missing-file.jpg',
        },
        finalReview: {
          formSubmittedBy: 'Sneha Joshi',
        },
      };

      const getSpy = vi.spyOn(canonicalSubmissionAdapter, 'getSubmission').mockResolvedValue({
        status: 'success',
        statusCode: 200,
        version: 1,
        data: recordData,
      } as any);
      const auditRecordSpy = vi.spyOn(canonicalSubmissionAdapter, 'recordAuditEvent').mockResolvedValue();
      const secSpy = vi.spyOn(authorisationModule, 'logSecurityEvent');

      // Anonymous -> 401
      const anonRes = await getExportRoute(
        new NextRequest('http://localhost:3000/api/submissions/SUB-EXPORT-01/export', {
          headers: { 'x-test-unauthenticated': 'true' },
        }),
        { params: { submissionId: 'SUB-EXPORT-01' } }
      );
      expect(anonRes.status).toBe(401);

      // Cross-state -> 403
      const dlToken = createSessionToken({
        userId: 'rev-dl',
        name: 'DL Rev',
        role: 'STATE_REVIEWER',
        allowedStates: ['Delhi'],
        allowedDistricts: ['*'],
      });
      const dlRes = await getExportRoute(
        new NextRequest('http://localhost:3000/api/submissions/SUB-EXPORT-01/export', {
          headers: { Cookie: `evaluation_session_token=${dlToken}` },
        }),
        { params: { submissionId: 'SUB-EXPORT-01' } }
      );
      expect(dlRes.status).toBe(403);

      // Authorized in-state reviewer -> 200 + masked contact + durable audit event
      const mhToken = createSessionToken({
        userId: 'rev-mh',
        name: 'MH Rev',
        role: 'STATE_REVIEWER',
        allowedStates: ['Maharashtra'],
        allowedDistricts: ['*'],
      });
      const mhRes = await getExportRoute(
        new NextRequest('http://localhost:3000/api/submissions/SUB-EXPORT-01/export', {
          headers: { Cookie: `evaluation_session_token=${mhToken}` },
        }),
        { params: { submissionId: 'SUB-EXPORT-01' } }
      );
      expect(mhRes.status).toBe(200);
      expect(mhRes.headers.get('Content-Disposition')).toBe(
        'attachment; filename="Survey_Report_MH-JAL-071502-01.pdf"'
      );
      expect(getSpy).toHaveBeenCalledWith('SUB-EXPORT-01', 'supervisor', { includeRawStorageRefs: true });
      expect(secSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          eventType: 'RECORD_EXPORTED',
          outcome: 'ALLOW',
          targetResource: 'SUB-EXPORT-01',
        })
      );
      expect(auditRecordSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          eventType: 'RECORD_EXPORTED',
          submissionId: 'SUB-EXPORT-01',
          actorId: 'rev-mh',
        })
      );
    });
  });
});
