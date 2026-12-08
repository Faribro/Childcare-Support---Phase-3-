import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import React from 'react';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';

const mockRouter = {
  push: vi.fn(),
  replace: vi.fn(),
  prefetch: vi.fn(),
};
let mockParams: Record<string, string> = { draftId: 'draft-test-01', submissionId: 'sub-test-01' };

vi.mock('next/navigation', () => ({
  useRouter: () => mockRouter,
  useParams: () => mockParams,
  usePathname: () => '/assessment/new',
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
  getCaregiverSignatureBlob: vi.fn(async () => null),
  saveCaregiverSignatureBlob: vi.fn(async () => {}),
}));

vi.mock('@/lib/db/syncQueueRepository', () => ({
  getAllQueueItems: vi.fn(async () => []),
}));

const mockLookupPincodeAsync = vi.fn();
vi.mock('@/lib/constants/pincodeDirectory', () => ({
  preloadPincodeDirectory: vi.fn(),
  lookupPincodeAsync: (...args: any[]) => mockLookupPincodeAsync(...args),
}));

import { BilingualAddressBlock } from '@/components/forms/BilingualAddressBlock';
import NewSinglePageAssessment from '@/app/assessment/new/page';
import ResumeDraftSinglePage from '@/app/assessment/draft/[draftId]/page';
import EditAssessmentPage from '@/app/assessment/record/[submissionId]/edit/page';
import {
  validateSection,
  sanitizeSubmissionPayload,
} from '@/lib/validations/formRules';

function assertNoPhoneInputsInSection(section: HTMLElement) {
  expect(section.querySelector('#demographics-contactNumber')).toBeNull();
  expect(section.querySelector('#demographics-contactNumber-input')).toBeNull();
  expect(section.querySelector('#addr-alt-phone')).toBeNull();
  expect(section.querySelector('#demographics-noPhoneAvailable')).toBeNull();
  expect(section.querySelectorAll('input[type="tel"]')).toHaveLength(0);
  expect(within(section).queryByText(/No phone available/i)).toBeNull();
  expect(within(section).queryByText(/Alternate Contact Number/i)).toBeNull();
}

function assertCaregiverContactDirectlyAfterRelationship(secConsent: HTMLElement) {
  const relSelect = secConsent.querySelector('#caregiver-relationship') as HTMLElement | null;
  const contactInput = secConsent.querySelector('#demographics-contactNumber-input') as HTMLElement | null;
  expect(relSelect).not.toBeNull();
  expect(contactInput).not.toBeNull();
  expect(within(secConsent).getByText(/Caregiver Contact Number/i)).toBeInTheDocument();

  // Verify Caregiver Contact appears AFTER Relationship to Child in DOM order
  const relToContact = relSelect!.compareDocumentPosition(contactInput!);
  expect(relToContact & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

  // And BEFORE Caregiver Signature section when present
  const sigEl = secConsent.querySelector('#caregiver-signature') as HTMLElement | null;
  if (sigEl) {
    const contactToSig = contactInput!.compareDocumentPosition(sigEl);
    expect(contactToSig & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  }
}

describe('Caregiver Contact Relocation (Bug 2) & Assigned State Lock (Bug 1)', () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    if (typeof (globalThis as any).IntersectionObserver === 'undefined') {
      (globalThis as any).IntersectionObserver = class MockIntersectionObserver {
        observe = vi.fn();
        unobserve = vi.fn();
        disconnect = vi.fn();
      };
    }
    mockParams = { draftId: 'draft-test-01', submissionId: 'sub-test-01' };
    mockLookupPincodeAsync.mockResolvedValue(null);
    mockUseEvaluationAccess.mockReturnValue({
      user: {
        isVerified: true,
        role: 'FIELD_USER',
        name: 'Maharashtra Worker',
        allowedStates: ['Maharashtra'],
        allowedDistricts: ['Pune'],
      },
      isLoaded: true,
      isUnlocked: false,
      unlock: vi.fn(),
      lock: vi.fn(),
      refresh: vi.fn(),
    });
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('1. BilingualAddressBlock (child section) renders no phone inputs and keeps lockedState immutable on Delhi PIN lookup', async () => {
    const onChange = vi.fn();
    const { container } = render(
      <section id="sec-child">
        <BilingualAddressBlock
          lockedState="Maharashtra"
          data={{
            residenceType: '',
            doorAndColony: '',
            street: '',
            villageCity: '',
            talukMandalBlock: '',
            landmark: '',
            state: 'Maharashtra',
            district: '',
            pinCode: '',
          }}
          onChange={onChange}
        />
      </section>
    );

    const secChild = container.querySelector('#sec-child') as HTMLElement;
    assertNoPhoneInputsInSection(secChild);

    const stateSelect = secChild.querySelector('#demographics-state') as HTMLSelectElement;
    expect(stateSelect).not.toBeNull();
    expect(stateSelect.value).toBe('Maharashtra');
    expect(stateSelect.disabled).toBe(true);
    expect(within(secChild).getByText(/Assigned state \(locked\)/i)).toBeInTheDocument();

    // Typing a Delhi PIN (110048) must never overwrite the worker's locked Maharashtra state
    mockLookupPincodeAsync.mockResolvedValue({
      state: 'Delhi',
      district: 'South Delhi',
      taluk: 'Kalkaji',
    });
    const pinInput = secChild.querySelector('#addr-pincode') as HTMLInputElement;
    fireEvent.change(pinInput, { target: { value: '110048' } });

    await waitFor(() => {
      expect(mockLookupPincodeAsync).toHaveBeenCalledWith('110048');
    });

    for (const [patch] of onChange.mock.calls) {
      expect(patch.state).toBeUndefined();
    }
  });

  it('2. New Assessment (/assessment/new) renders Caregiver Contact directly after Relationship to Child on first open, keeps child section free of phone inputs, and locks State', async () => {
    localStorage.setItem(
      'field_user_profile',
      JSON.stringify({
        id: 'fld_mh_worker',
        name: 'Maharashtra Worker',
        email: 'mh.worker@allianceindia.org',
        assignedState: 'Maharashtra',
      })
    );

    const { container } = render(<NewSinglePageAssessment />);

    // Advance past category selection step into the full single-page form
    const nutritionMatches = await screen.findAllByText(/Nutrition/i);
    fireEvent.click(nutritionMatches[0]);
    fireEvent.click(screen.getByRole('button', { name: /Continue/i }));

    const secConsent = await waitFor(() => {
      const el = container.querySelector('#sec-consent') as HTMLElement | null;
      if (!el) throw new Error('#sec-consent not mounted yet');
      return el;
    });
    const secChild = container.querySelector('#sec-child') as HTMLElement;
    expect(secChild).not.toBeNull();

    // Immediately on first open (no inputs filled in child section):
    assertCaregiverContactDirectlyAfterRelationship(secConsent);
    assertNoPhoneInputsInSection(secChild);

    // State in child section is pre-filled and locked to Maharashtra
    const stateSelect = secChild.querySelector('#demographics-state') as HTMLSelectElement;
    expect(stateSelect.value).toBe('Maharashtra');
    expect(stateSelect.disabled).toBe(true);

    // Typing in child section never alters visibility of Caregiver Contact in Section 1
    const childTextInput = secChild.querySelector('input[type="text"]') as HTMLInputElement;
    expect(childTextInput).not.toBeNull();
    fireEvent.change(childTextInput, { target: { value: 'Aarav Patil' } });
    expect(secConsent.querySelector('#demographics-contactNumber-input')).toBeVisible();
    assertNoPhoneInputsInSection(secChild);
  });

  it('3. Resume Draft (/assessment/draft/[draftId]) shows Caregiver Contact after Relationship to Child on open, omits phone from child section, and locks assigned State', async () => {
    localStorage.setItem(
      'field_user_profile',
      JSON.stringify({
        id: 'fld_mh_worker',
        name: 'Maharashtra Worker',
        email: 'mh.worker@allianceindia.org',
        assignedState: 'Maharashtra',
      })
    );
    mockDraftRecord = {
      id: 1,
      uuid: '11111111-2222-4333-8444-555555555555',
      clientSubmissionId: '11111111-2222-4333-8444-555555555555',
      supportCategories: ['nutrition'],
      consent: { agreeToParticipate: true },
      demographics: {
        caregiverName: 'Sunita',
        caregiverRelationship: 'Mother',
        childName: '',
        contactNumber: '',
        state: '',
        district: '',
      },
    };

    const { container } = render(<ResumeDraftSinglePage />);

    const secConsent = await waitFor(() => {
      const el = container.querySelector('#sec-consent') as HTMLElement | null;
      if (!el) throw new Error('#sec-consent not mounted yet');
      return el;
    });
    const secChild = container.querySelector('#sec-child') as HTMLElement;
    expect(secChild).not.toBeNull();

    assertCaregiverContactDirectlyAfterRelationship(secConsent);
    assertNoPhoneInputsInSection(secChild);

    const stateSelect = secChild.querySelector('#demographics-state') as HTMLSelectElement;
    expect(stateSelect.value).toBe('Maharashtra');
    expect(stateSelect.disabled).toBe(true);
  });

  it('4. Edit Assessment (/assessment/record/[submissionId]/edit) renders Caregiver Contact once in Section 1 after Relationship to Child and not in child section', async () => {
    global.fetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        status: 'success',
        data: {
          remoteSubmissionId: 'sub-test-01',
          version: 1,
          supportCategories: ['nutrition'],
          consent: { agreeToParticipate: true },
          demographics: {
            artNumber: 'MH-PUN-260101-01',
            childName: 'Priya Kale',
            dob: '2018-05-10',
            gender: 'Female',
            orphanStatus: 'Both parents alive',
            caregiverName: 'Seema Kale',
            caregiverRelationship: 'Mother',
            contactNumber: '9822055667',
            state: 'Maharashtra',
            district: 'Pune',
          },
        },
        capabilities: { canEdit: true, canDelete: false },
      }),
    })) as any;

    const { container } = render(<EditAssessmentPage />);

    const secConsent = await waitFor(() => {
      const el = container.querySelector('#sec-consent') as HTMLElement | null;
      const input = el?.querySelector('#demographics-contactNumber-input') as HTMLInputElement | null;
      if (!el || !input || input.value !== '9822055667') {
        throw new Error('Edit form not hydrated yet');
      }
      return el;
    });
    const secChild = container.querySelector('#sec-child') as HTMLElement;
    expect(secChild).not.toBeNull();

    assertCaregiverContactDirectlyAfterRelationship(secConsent);
    assertNoPhoneInputsInSection(secChild);
  });

  it('5. Validation runs Caregiver Contact under consent section while preserving demographics.contactNumber storage key', () => {
    const missingPhoneErrors = validateSection('consent', {
      caregiverConsent: {
        consentProvided: true,
        caregiverName: 'Meena',
        caregiverRelationship: 'Mother',
      },
      demographics: {
        contactNumber: '',
      },
      consent: {
        caregiverSignature: 'data:image/png;base64,abc',
      },
    } as any);

    expect(missingPhoneErrors.some((e) => e.fieldKey === 'demographics.contactNumber' && e.sectionKey === 'consent')).toBe(true);

    const noPhoneAllowedErrors = validateSection('consent', {
      caregiverConsent: {
        consentProvided: true,
        caregiverName: 'Meena',
        caregiverRelationship: 'Mother',
      },
      demographics: {
        contactNumber: '',
        noPhoneAvailable: true,
      },
      consent: {
        caregiverSignature: 'data:image/png;base64,abc',
      },
    } as any);

    expect(noPhoneAllowedErrors.some((e) => e.fieldKey === 'demographics.contactNumber')).toBe(false);

    const sanitized = sanitizeSubmissionPayload({
      demographics: {
        contactNumber: '9822055667',
        state: 'Maharashtra',
      },
    } as any);
    expect(sanitized.demographics?.contactNumber).toBe('9822055667');
  });
});
