import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import React from 'react';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { NextRequest } from 'next/server';

const mockRouter = {
  push: vi.fn(),
  replace: vi.fn(),
  prefetch: vi.fn(),
};
let mockParams: Record<string, string> = {
  submissionId: 'e1111111-2222-4333-8444-555555555555',
  draftId: 'draft-1111-4333-8444-555555555555',
};

vi.mock('next/navigation', () => ({
  useRouter: () => mockRouter,
  useParams: () => mockParams,
  usePathname: () => `/assessment/record/${mockParams.submissionId || ''}`,
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock('@/components/layout/AppShell', () => ({
  AppShell: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="mock-app-shell">{children}</div>
  ),
}));

const mockUseEvaluationAccess = vi.fn();
vi.mock('@/lib/auth/evaluationAccess', async () => {
  const actual = await vi.importActual<typeof import('@/lib/auth/evaluationAccess')>(
    '@/lib/auth/evaluationAccess'
  );
  return {
    ...actual,
    useEvaluationAccess: () => mockUseEvaluationAccess(),
  };
});

let mockDraftRecord: any = null;
vi.mock('@/lib/db/draftRepository', () => ({
  getDraftByAnyId: vi.fn(async () => mockDraftRecord),
  saveDraft: vi.fn(async () => 1),
  deleteDraftByUuid: vi.fn(async () => {}),
  getAllDrafts: vi.fn(async () => []),
}));

vi.mock('@/lib/db/dexieDb', () => ({
  db: {
    syncQueue: {
      toArray: vi.fn(async () => []),
    },
    drafts: {
      toArray: vi.fn(async () => []),
    },
  },
  getCaregiverSignatureBlob: vi.fn(async () => null),
  saveCaregiverSignatureBlob: vi.fn(async () => {}),
}));

vi.mock('@/lib/db/syncQueueRepository', () => ({
  getAllQueueItems: vi.fn(async () => []),
}));

vi.mock('@/lib/constants/pincodeDirectory', () => ({
  preloadPincodeDirectory: vi.fn(),
  lookupPincodeAsync: vi.fn(async () => null),
}));

import { toDateInputString } from '@/lib/utils/dateInput';
import {
  canonicalSubmissionAdapter,
  filterAuthorisedRecord,
  normalizeSubmissionData,
} from '@/lib/server/canonicalSubmissionAdapter';
import { initializeTestFixtures } from '@/lib/server/credentialRegistry';
import { createSessionToken } from '@/lib/server/sessionService';
import { GET as getSubmissionDetailRoute } from '@/app/api/submissions/[submissionId]/route';
import RecordDetailPage from '@/app/assessment/record/[submissionId]/page';
import EditAssessmentPage from '@/app/assessment/record/[submissionId]/edit/page';
import ResumeDraftSinglePage from '@/app/assessment/draft/[draftId]/page';

const TINY_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

const SYNTHETIC_SUBMISSION_UUID = 'e1111111-2222-4333-8444-555555555555';

/**
 * 100% synthetic anonymized Firestore v1-shaped record mirroring the nested
 * document schema and top-level stale/empty aliases that caused hydration loss.
 */
function buildSyntheticFirestoreV1Doc() {
  return {
    id: SYNTHETIC_SUBMISSION_UUID,
    remoteSubmissionId: SYNTHETIC_SUBMISSION_UUID,
    uniqueId: 'MH-NAG-000101-01',
    version: 1,
    rowVersion: 1,
    authorId: 'worker-maharashtra-01',
    submittedByWorkerId: 'worker-maharashtra-01',
    userId: 'worker-maharashtra-01',
    createdByUserId: 'worker-maharashtra-01',
    assignedState: 'Maharashtra',
    // Simulate stale empty / zero top-level aliases present on raw Firestore doc
    dob: '',
    gender: '',
    caregiverName: '',
    caregiverRelationship: '',
    weightKg: 0,
    heightCm: 0,
    monthlyIncomeRs: 0,
    schoolFees: 0,
    artStatus: '',
    vlStatus: '',
    feeReceiptPhotoUrl: 'gcs://synthetic-bucket/MH-NAG-000101-01/fee_receipt_v1.jpg',
    hasFeeReceipt: true,
    hasSignature: true,
    supportCategories: ['education', 'nutrition', 'hiv_support'],
    createdAt: '2026-12-01T05:30:00.000Z',
    updatedAt: '2026-12-01T05:30:00.000Z',
    payload: {
      supportCategories: ['education', 'nutrition', 'hiv_support'],
      consent: {
        agreeToParticipate: true,
      },
      caregiverConsent: {
        consentProvided: true,
        caregiverName: 'Meera Verma',
        caregiverRelationship: 'Mother',
        signatureStatus: 'UPLOADED',
        signatureDataUrl: 'gcs://synthetic-bucket/MH-NAG-000101-01/signature_v1.png',
      },
      demographics: {
        artNumber: 'MH-NAG-000101-01',
        dateOfFilling: '01-12-2026',
        childName: 'Kiran Verma',
        dob: '15-08-2016',
        calculatedAgeYears: 10,
        gender: 'F',
        orphanStatus: 'Single orphan (one parent deceased)',
        caregiverName: 'Meera Verma',
        caregiverRelationship: 'Mother',
        contactNumber: '9876501234',
        fullAddress: '14 Lotus Nagar, Hingna Road, Nagpur',
        state: 'Maharashtra',
        district: 'Nagpur',
        pinCode: '440016',
        childAadhaarNumber: '998877665544',
        srName: 'Synthetic SR Maharashtra',
        ssrName: 'Synthetic SSR Nagpur',
        guardianStatus: 'Working Mother',
      },
      bankingAndKyc: {
        bankAccountHolderName: 'Meera Verma',
        bankAccountNumber: '112233445566',
        bankIfscCode: 'SBIN0001122',
        bankLinkedMobileNumber: '9876501234',
        passbookPhotoUrl: '',
        aadhaarCardPhotoUrl: '',
        childPhotoUrl: '',
      },
      householdFinancial: {
        totalFamilyMembers: 4,
        numberOfChildrenUnder18: 2,
        monthlyIncomeRs: 7500,
        mainSourceOfIncome: 'Daily Wage Labour',
      },
      health: {
        weightKg: 21.5,
        heightCm: 118,
        bmi: 15.4,
        bmiCategory: 'Normal',
        haemoglobinGdl: 11.8,
        hbCategory: 'Normal',
        artStatus: 'On ART',
        artRegistrationDate: '2021-04-12',
        artInitiationDate: '2021-04-12',
        artIdNumber: 'ART-NGP-4411',
        artMedicineType: 'TLD Tablet',
        cd4Count: '410',
        vlStatus: 'Awaiting results',
        vlDate: '',
        viralLoad: '',
        hasDisability: 'No',
      },
      nutrition: {
        appetite: 'Good',
        mealsPerDay: 3,
        malnutritionSymptoms: 'None observed',
      },
      educationStatus: {
        educationStatus: 'Currently going to school',
        schoolName: 'Z.P. Primary School Hingna',
        schoolSessionStartDate: '15/06/2026',
        schoolType: 'Government',
        currentClass: 'Class 4',
        attendance: 'Regular',
        receivingEducationSchemeBenefit: 'Yes',
      },
      educationExpenses: {
        schoolFees: 1500,
        tuitionFees: 0,
        books: 600,
        stationery: 350,
        uniform: 700,
        transport: 0,
        otherExpenses: 250,
        totalAnnualCost: 3400,
        feeReceiptPhotoUrl: 'gcs://synthetic-bucket/MH-NAG-000101-01/fee_receipt_v1.jpg',
        marksheetPhotoUrl: '',
        remarks: 'Quarterly review complete',
      },
      educationSupportRequired: {
        requiredSchoolFees: 0,
        requiredTuitionFees: 0,
        requiredBooks: 500,
        requiredStationery: 0,
        requiredUniform: 700,
        requiredTransport: 0,
        requiredOtherSupport: 0,
      },
      finalReview: {
        approvedAllianceIndia: 'Pending',
        allInfoCorrect: true,
        organizationName: 'Synthetic NGO Partner',
        formSubmittedBy: 'Ananya Kulkarni',
        organizationEmail: 'ananya.kulkarni@example.org',
      },
    },
  };
}

describe('Date Normalization, Nested Data Integrity & Multi-Role Edit Hydration', () => {
  const originalFetch = global.fetch;
  const originalScrollIntoView = Element.prototype.scrollIntoView;

  beforeEach(async () => {
    process.env.SESSION_SECRET =
      'a_very_secure_test_session_secret_for_cryptographic_signing_32_chars_long!';
    (process.env as Record<string, string>).NODE_ENV = 'test';
    await initializeTestFixtures();
    mockParams = {
      submissionId: SYNTHETIC_SUBMISSION_UUID,
      draftId: 'draft-1111-4333-8444-555555555555',
    };
    mockDraftRecord = null;
    localStorage.clear();
    Element.prototype.scrollIntoView = vi.fn();
    (globalThis as any).IntersectionObserver = vi.fn(() => ({
      observe: vi.fn(),
      unobserve: vi.fn(),
      disconnect: vi.fn(),
    }));
  }, 30000);

  afterEach(() => {
    cleanup();
    global.fetch = originalFetch;
    Element.prototype.scrollIntoView = originalScrollIntoView;
    vi.restoreAllMocks();
  });

  describe('1. toDateInputString Unit Tests', () => {
    it('normalizes YYYY-MM-DD, ISO timestamps, DD-MM-YYYY, and DD/MM/YYYY without timezone off-by-one shift', () => {
      expect(toDateInputString('2015-08-15')).toBe('2015-08-15');
      expect(toDateInputString('2015-08-15T00:00:00.000Z')).toBe('2015-08-15');
      expect(toDateInputString('2015-08-15T18:30:00+05:30')).toBe('2015-08-15');
      expect(toDateInputString('2015-08-15 09:45:12')).toBe('2015-08-15');
      expect(toDateInputString('15-08-2015')).toBe('2015-08-15');
      expect(toDateInputString('15/08/2015')).toBe('2015-08-15');
      expect(toDateInputString('5/8/2015')).toBe('2015-08-05');
    });

    it('handles Date instances, Firestore SDK Timestamps (.toDate), and serialized seconds/_seconds objects', () => {
      expect(toDateInputString(new Date('2015-08-15T00:00:00.000Z'))).toBe('2015-08-15');
      expect(toDateInputString(new Date(2015, 7, 15))).toBe('2015-08-15');
      expect(
        toDateInputString({
          toDate: () => new Date('2015-08-15T00:00:00.000Z'),
        })
      ).toBe('2015-08-15');
      expect(toDateInputString({ seconds: 1439596800, nanoseconds: 0 })).toBe('2015-08-15');
      expect(toDateInputString({ _seconds: 1439596800, _nanoseconds: 500000000 })).toBe(
        '2015-08-15'
      );
    });

    it('returns "" cleanly for null, empty, and invalid calendar dates (never "NaN-NaN-NaN")', () => {
      expect(toDateInputString(null)).toBe('');
      expect(toDateInputString(undefined)).toBe('');
      expect(toDateInputString('')).toBe('');
      expect(toDateInputString('   ')).toBe('');
      expect(toDateInputString('31-02-2015')).toBe('');
      expect(toDateInputString('2015-13-45')).toBe('');
      expect(toDateInputString('not-a-date')).toBe('');
      expect(toDateInputString(new Date('invalid-date'))).toBe('');
      expect(toDateInputString({})).toBe('');
    });
  });

  describe('2. normalizeSubmissionData Zero-Clobber Hardening', () => {
    it('reads nested canonical paths first and never clobbers non-empty values with stale top-level blanks or default zeros', () => {
      const rawV1 = buildSyntheticFirestoreV1Doc();
      const normalized = normalizeSubmissionData(rawV1, SYNTHETIC_SUBMISSION_UUID, 1);

      expect(normalized.demographics.childName).toBe('Kiran Verma');
      expect(normalized.demographics.dob).toBe('2016-08-15');
      expect(normalized.dob).toBe('2016-08-15');
      expect(normalized.demographics.gender).toBe('F');
      expect(normalized.gender).toBe('F');
      expect(normalized.demographics.caregiverName).toBe('Meera Verma');
      expect(normalized.caregiverName).toBe('Meera Verma');
      expect(normalized.caregiverConsent.caregiverName).toBe('Meera Verma');

      expect(normalized.health.weightKg).toBe(21.5);
      expect(normalized.weight_kg).toBe(21.5);
      expect(normalized.health.heightCm).toBe(118);
      expect(normalized.height_cm).toBe(118);
      expect(normalized.health.haemoglobinGdl).toBe(11.8);
      expect(normalized.health.vlStatus).toBe('Awaiting results');

      expect(normalized.householdFinancial.totalFamilyMembers).toBe(4);
      expect(normalized.householdFinancial.numberOfChildrenUnder18).toBe(2);
      expect(normalized.householdFinancial.monthlyIncomeRs).toBe(7500);
      expect(normalized.monthly_household_income).toBe(7500);
      expect(normalized.householdFinancial.mainSourceOfIncome).toBe('Daily Wage Labour');

      expect(normalized.educationExpenses.schoolFees).toBe(1500);
      // Explicit stored numeric 0 must remain 0
      expect(normalized.educationExpenses.tuitionFees).toBe(0);
      expect(normalized.educationExpenses.transport).toBe(0);
      expect(normalized.educationSupportRequired.requiredSchoolFees).toBe(0);
      expect(normalized.educationSupportRequired.requiredBooks).toBe(500);

      expect(normalized.bankingAndKyc.bankAccountHolderName).toBe('Meera Verma');
      expect(normalized.bankingAndKyc.bankAccountNumber).toBe('XXXX-XXXX-5566');
      expect(normalized.bankingAndKyc.bankIfscCode).toBe('SBIN0001122');

      expect(normalized.finalReview.formSubmittedBy).toBe('Ananya Kulkarni');
      expect(normalized.interviewer_name).toBe('Ananya Kulkarni');
    });

    it('normalizes Firestore Timestamp dob objects cleanly inside normalizeSubmissionData', () => {
      const rawDoc = buildSyntheticFirestoreV1Doc();
      (rawDoc.payload.demographics as any).dob = {
        toDate: () => new Date('2016-08-15T00:00:00.000Z'),
      };
      const normalized = normalizeSubmissionData(rawDoc, SYNTHETIC_SUBMISSION_UUID, 1);
      expect(normalized.dob).toBe('2016-08-15');
      expect(normalized.demographics.dob).toBe('2016-08-15');
    });
  });

  describe('3. Full Role Hydration Parity (FIELD_USER, STATE_REVIEWER, ADMIN)', () => {
    const roleConfigs: Array<{
      role: 'FIELD_USER' | 'STATE_REVIEWER' | 'ADMIN';
      userId: string;
      name: string;
      expectedPhone: string;
      canEdit: boolean;
    }> = [
      {
        role: 'FIELD_USER',
        userId: 'worker-maharashtra-01',
        name: 'Ananya Kulkarni',
        expectedPhone: '9876501234',
        canEdit: true,
      },
      {
        role: 'STATE_REVIEWER',
        userId: 'rev-mh-01',
        name: 'Maharashtra Coordinator',
        expectedPhone: '******1234',
        canEdit: true,
      },
      {
        role: 'ADMIN',
        userId: 'admin-01',
        name: 'Central Admin',
        expectedPhone: '******1234',
        canEdit: true,
      },
    ];

    it.each(roleConfigs)(
      'GET -> Record View -> Edit Form preserves every stored field for $role',
      async ({ role, userId, name, expectedPhone, canEdit }) => {
        const rawDoc = buildSyntheticFirestoreV1Doc();
        vi.spyOn(canonicalSubmissionAdapter, 'getSubmission').mockImplementation(
          async (_id, verifiedRole = 'supervisor') => ({
            status: 'success',
            statusCode: 200,
            data: filterAuthorisedRecord(
              normalizeSubmissionData(rawDoc, SYNTHETIC_SUBMISSION_UUID, 1),
              verifiedRole
            ),
          })
        );

        const token = createSessionToken({
          userId,
          role,
          name,
          allowedStates: role === 'ADMIN' ? ['*'] : ['Maharashtra'],
          allowedDistricts: ['*'],
          canEdit,
        });

        const getRes = await getSubmissionDetailRoute(
          new NextRequest(
            `http://localhost:3000/api/submissions/${SYNTHETIC_SUBMISSION_UUID}`,
            { headers: { cookie: `evaluation_session_token=${token}` } }
          ),
          { params: { submissionId: SYNTHETIC_SUBMISSION_UUID } }
        );
        expect(getRes.status).toBe(200);
        const getPayload = await getRes.json();

        expect(getPayload.data.caregiverName).toBe('Meera Verma');
        expect(getPayload.data.dob).toBe('2016-08-15');
        expect(getPayload.data.gender).toBe('F');
        expect(getPayload.data.demographics.contactNumber).toBe(expectedPhone);
        expect(getPayload.data.bankingAndKyc.bankAccountNumber).toBe('XXXX-XXXX-5566');
        expect(getPayload.data.health.weightKg).toBe(21.5);
        expect(getPayload.data.householdFinancial.monthlyIncomeRs).toBe(7500);
        expect(getPayload.data.educationExpenses.tuitionFees).toBe(0);
        expect(JSON.stringify(getPayload.data)).not.toContain('gcs://');

        mockUseEvaluationAccess.mockReturnValue({
          user: {
            id: userId,
            role,
            name,
            assignedState: 'Maharashtra',
            allowedStates: role === 'ADMIN' ? ['*'] : ['Maharashtra'],
            canEdit,
          },
          isUnlocked: true,
          isLoaded: true,
        });

        global.fetch = vi.fn(async (input: RequestInfo | URL) => {
          const url = String(input);
          if (url.includes('/asset?')) {
            return new Response(new Blob(['png'], { type: 'image/png' }), {
              status: 200,
              headers: { 'content-type': 'image/png' },
            });
          }
          return {
            ok: true,
            status: 200,
            json: async () => getPayload,
          } as any;
        }) as any;

        // 3a. Verify Record View renders real values and zero fabricated defaults
        const viewRender = render(<RecordDetailPage />);
        await waitFor(() => {
          expect(screen.getByText('Kiran Verma')).toBeInTheDocument();
        });
        expect(viewRender.container.textContent).toContain('2016-08-15');
        expect(viewRender.container.textContent).toContain('Meera Verma');
        expect(viewRender.container.textContent).toContain('21.5 kg');
        expect(viewRender.container.textContent).toContain('118 cm');
        expect(viewRender.container.textContent).toContain('11.8 g/dL');
        expect(viewRender.container.textContent).toContain('410');
        expect(viewRender.container.textContent).toContain('Awaiting results');
        expect(viewRender.container.textContent).not.toContain('< 50 copies/mL');
        expect(viewRender.container.textContent).not.toContain('Undetectable');
        expect(viewRender.container.textContent).toContain('Z.P. Primary School Hingna');
        expect(viewRender.container.textContent).toContain('Ananya Kulkarni');
        viewRender.unmount();

        // 3b. Verify Edit Form hydrates caregiverName, dob, gender, health, and review inputs accurately
        const editRender = render(<EditAssessmentPage />);
        const caregiverInput = await waitFor(() => {
          const el = editRender.container.querySelector('#caregiver-name') as HTMLInputElement | null;
          if (!el || !el.value) throw new Error('Edit form still loading');
          return el;
        });
        const dobInput = editRender.container.querySelector('#demographics-dob') as HTMLInputElement;
        const childNameInput = editRender.container.querySelector(
          '#demographics-childName'
        ) as HTMLInputElement;
        const submitterInput = editRender.container.querySelector(
          '#review-formSubmittedBy'
        ) as HTMLInputElement;

        expect(caregiverInput.value).toBe('Meera Verma');
        expect(childNameInput.value).toBe('Kiran Verma');
        expect(dobInput.value).toBe('2016-08-15');
        expect(submitterInput.value).toBe('Ananya Kulkarni');
        const checkedGender = editRender.container.querySelector(
          'input[name="gender"]:checked'
        ) as HTMLInputElement | null;
        expect(checkedGender?.value).toBe('F');
        editRender.unmount();
      }
    );

    it('hydrates DD-MM-YYYY, DD/MM/YYYY, ISO timestamps, and Firestore Timestamps when resuming a Draft', async () => {
      mockUseEvaluationAccess.mockReturnValue({
        user: {
          id: 'worker-maharashtra-01',
          role: 'FIELD_USER',
          name: 'Ananya Kulkarni',
          assignedState: 'Maharashtra',
        },
        isUnlocked: true,
        isLoaded: true,
      });

      mockDraftRecord = {
        id: 1,
        uuid: 'draft-1111-4333-8444-555555555555',
        clientSubmissionId: 'draft-1111-4333-8444-555555555555',
        supportCategories: ['education', 'nutrition', 'hiv_support'],
        consent: { agreeToParticipate: true },
        demographics: {
          dateOfFilling: '07/12/2026',
          childName: 'Kiran Verma',
          dob: '15-08-2016',
          gender: 'F',
          caregiverName: 'Meera Verma',
          caregiverRelationship: 'Mother',
          contactNumber: '9876501234',
          state: 'Maharashtra',
          district: 'Nagpur',
        },
        health: {
          artStatus: 'On ART',
          artRegistrationDate: { seconds: 1673308800, nanoseconds: 0 }, // 2023-01-10
          vlStatus: 'Tested > 6 months ago',
          vlDate: '10/03/2026',
        },
        educationStatus: {
          educationStatus: 'Currently going to school',
          schoolSessionStartDate: '2026-06-15T00:00:00.000Z',
        },
      };

      const { container } = render(<ResumeDraftSinglePage />);

      const dobInput = await waitFor(() => {
        const el = container.querySelector('#demographics-dob') as HTMLInputElement | null;
        if (!el || el.value !== '2016-08-15') {
          throw new Error(`Draft DOB not hydrated cleanly yet: ${el?.value}`);
        }
        return el;
      });
      expect(dobInput.value).toBe('2016-08-15');
      expect((container.querySelector('#health-artInitiationDate') as HTMLInputElement).value).toBe(
        '2023-01-10'
      );
      expect(
        (container.querySelector('#education-schoolSessionStartDate') as HTMLInputElement).value
      ).toBe('2026-06-15');
    });
  });

  describe('4. Edit Form Save-Validation UX (Clear Visible Error + Scroll & Focus)', () => {
    it('shows visible inline and banner error naming missing required fields and scrolls/focuses on Save without calling PATCH', async () => {
      const rawDoc = buildSyntheticFirestoreV1Doc();
      const normalizedPayload = {
        status: 'success',
        data: normalizeSubmissionData(rawDoc, SYNTHETIC_SUBMISSION_UUID, 1),
        capabilities: { canEdit: true, canDelete: true },
      };

      mockUseEvaluationAccess.mockReturnValue({
        user: {
          id: 'admin-01',
          role: 'ADMIN',
          name: 'Central Admin',
          allowedStates: ['*'],
          canEdit: true,
        },
        isUnlocked: true,
        isLoaded: true,
      });

      const fetchSpy = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/asset?')) {
          return new Response(new Blob(['png'], { type: 'image/png' }), {
            status: 200,
            headers: { 'content-type': 'image/png' },
          });
        }
        return {
          ok: true,
          status: 200,
          json: async () => normalizedPayload,
        } as any;
      });
      global.fetch = fetchSpy as any;

      const { container } = render(<EditAssessmentPage />);

      const caregiverInput = await waitFor(() => {
        const el = container.querySelector('#caregiver-name') as HTMLInputElement | null;
        if (!el || el.value !== 'Meera Verma') throw new Error('Form not loaded');
        return el;
      });

      // Clear required Caregiver Name
      fireEvent.change(caregiverInput, { target: { value: '' } });

      const focusSpy = vi.spyOn(caregiverInput, 'focus');
      const saveBtn = screen.getByRole('button', { name: /Save & Submit Revision/i });
      fireEvent.click(saveBtn);

      await waitFor(() => {
        const topAlert = screen.getByTestId('edit-form-error-top');
        expect(topAlert).toBeInTheDocument();
        expect(topAlert.textContent).toMatch(/Caregiver/i);
        expect(topAlert.textContent?.toLowerCase()).not.toContain('caseworker');
        expect(topAlert.textContent?.toLowerCase()).not.toContain('intake');
      });

      const footerAlert = screen.getByTestId('edit-form-error-footer');
      expect(footerAlert.textContent).toMatch(/Caregiver/i);
      expect(caregiverInput.getAttribute('aria-invalid')).toBe('true');
      await waitFor(() => {
        expect(Element.prototype.scrollIntoView).toHaveBeenCalled();
        expect(focusSpy).toHaveBeenCalled();
      });

      // Fix Caregiver Name, then clear DOB and test DOB validation error too
      fireEvent.change(caregiverInput, { target: { value: 'Meera Verma' } });
      await waitFor(() => {
        expect(screen.queryByTestId('edit-form-error-top')).toBeNull();
      });

      const dobInput = container.querySelector('#demographics-dob') as HTMLInputElement;
      const dobFocusSpy = vi.spyOn(dobInput, 'focus');
      fireEvent.change(dobInput, { target: { value: '' } });
      fireEvent.click(screen.getByRole('button', { name: /Save & Submit Revision/i }));

      await waitFor(() => {
        const topAlert = screen.getByTestId('edit-form-error-top');
        expect(topAlert.textContent).toMatch(/date of birth/i);
      });
      expect(dobInput.getAttribute('aria-invalid')).toBe('true');
      await waitFor(() => {
        expect(dobFocusSpy).toHaveBeenCalled();
      });

      // Verify zero PATCH calls attempted while blocked
      const patchCalls = fetchSpy.mock.calls.filter(([, init]: any) => init?.method === 'PATCH');
      expect(patchCalls).toHaveLength(0);
    });
  });
});
