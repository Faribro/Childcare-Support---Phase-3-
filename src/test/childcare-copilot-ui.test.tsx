import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { CopilotDrawer } from '@/components/supervisor/copilot/CopilotDrawer';
import { EvaluationLinelistTable } from '@/components/evaluation/EvaluationLinelistTable';
import { INITIAL_COLUMN_FILTERS } from '@/components/supervisor/linelistFilterUtils';
import type { SupervisorBeneficiaryRow } from '@/hooks/useSupervisorData';

const mockPush = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: mockPush }),
}));

function makeUiRow(overrides: Partial<SupervisorBeneficiaryRow> = {}): SupervisorBeneficiaryRow {
  return {
    id: 'SUB-MH-UI-1',
    remoteSubmissionId: 'SUB-MH-UI-1',
    artNumber: 'MH-JAL-UI-01',
    childName: 'Meera Jadhav',
    age: 11,
    gender: 'Female',
    state: 'Maharashtra',
    district: 'Jalna',
    schoolType: 'Government school',
    schoolEnrolled: true,
    orphanStatus: 'Single parent',
    bmi: 13.2,
    bmiCategory: 'Severe Underweight',
    hemoglobin: '6.8',
    hbCategory: 'Severe Anemia',
    viralLoad: '450',
    vlCategory: 'Suppressed (<1000 copies/mL)',
    grantAmount: 9500,
    syncState: 'SYNCED',
    lastVisit: '2026-12-01',
    approvedStatus: 'Pending Review',
    isApproved: false,
    submittedBy: 'ORWAnita',
    interviewerName: 'Anita Shinde',
    version: 1,
    createdAt: '2026-12-01T10:00:00.000Z',
    updatedAt: '2026-12-01T10:00:00.000Z',
    documentStatus: {
      isComplete: false,
      totalRequired: 6,
      uploadedCount: 4,
      pendingDocs: ['Bank Passbook Front Page', 'Signature / Consent'],
      uploadedDocs: ['Aadhaar Card', 'Passport Size Photo', 'School Fee Receipt', 'Marksheet / Certificate'],
    },
    rawRecord: {
      '1\nUnique ID': 'SUB-MH-UI-1',
      '42\nART ID Number': 'MH-JAL-UI-01',
      '9\nChild Name': 'Meera Jadhav',
      '18\nState': 'Maharashtra',
      '19\nDistrict': 'Jalna',
      '56\nSchool Fees': 9500,
      '63\nTotal Annual Education Cost': 9500,
    },
    ...overrides,
  };
}

describe('Childcare Intelligence Copilot — React UI Interactions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    if (typeof localStorage !== 'undefined') localStorage.clear();
    window.HTMLElement.prototype.scrollIntoView = vi.fn();
    global.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/supervisor/chat/threads')) {
        return new Response(JSON.stringify({ status: 'success', data: { threads: [] } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(
        JSON.stringify({
          status: 'success',
          data: { engineStatus: 'offline_deterministic' },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as unknown as typeof fetch;
  });

  it('renders scope pill & starter chips, runs deterministic query offline, triggers Apply Filters and REF chip modal inspection', async () => {
    const onApplyFilters = vi.fn();
    const onInspectRefChip = vi.fn();
    const onToast = vi.fn();
    const row = makeUiRow();

    render(
      <CopilotDrawer
        isOpen={true}
        layoutMode="expanded"
        onToggleLayoutMode={vi.fn()}
        onClose={vi.fn()}
        authorizedRows={[row]}
        filteredRows={[row]}
        user={{
          userId: 'rev-1',
          name: 'MH Reviewer',
          role: 'STATE_REVIEWER',
          allowedStates: ['Maharashtra'],
          allowedDistricts: ['*'],
          isVerified: true,
        }}
        activeFiltersSummary={{
          searchTerm: '',
          worklistTab: 'all',
          missingDocFilter: null,
          columnFilters: INITIAL_COLUMN_FILTERS,
        }}
        engineStatus="offline_deterministic"
        onApplyFilters={onApplyFilters}
        onInspectRefChip={onInspectRefChip}
        onToast={onToast}
      />
    );

    expect(screen.getByTestId('copilot-scope-pill')).toHaveTextContent('Maharashtra');
    expect(screen.getByTestId('copilot-experiment-badge')).toHaveTextContent('Experiment');

    // Click dynamic filter starter chip
    const filterStarter = screen.getByText(/Filter surveys with missing documents in Jalna/i);
    fireEvent.click(filterStarter);

    await waitFor(() => {
      expect(screen.getByText(/Identified/i)).toBeInTheDocument();
    });

    // Click "Apply Filters to Linelist" interactive button
    const applyBtn = screen.getByRole('button', { name: /Apply Filters to Linelist/i });
    fireEvent.click(applyBtn);
    expect(onApplyFilters).toHaveBeenCalledTimes(1);

    // Click REF ID chip to open Record modal
    const refChip = screen.getByRole('button', { name: /MH-JAL-UI-01/i });
    fireEvent.click(refChip);
    expect(onInspectRefChip).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'SUB-MH-UI-1', artNumber: 'MH-JAL-UI-01' })
    );
  });

  it('never displays Date of Birth, Gender, or Caregiver Name inside Docs Pending popover', () => {
    render(
      <EvaluationLinelistTable
        onOpenApprovalModal={vi.fn()}
        onViewRecord={vi.fn()}
        rows={[
          {
            id: 'SUB-DOC-TEST',
            displayCode: 'MH-JAL-071502-01',
            childName: 'Farid Sayyed',
            workerName: 'Farid Sayyed',
            ageText: '10 yrs',
            sexText: 'Male',
            district: 'Jalna',
            state: 'Maharashtra',
            schoolType: 'Government school',
            orphanStatus: 'Both parents alive',
            grantAmountInr: 0,
            docsStatus: 'intake_pending',
            missingDocs: ['Bank Passbook Front Page', 'Aadhaar Card'],
            missingReasons: ['Date of Birth', 'Gender', 'Caregiver Name', 'Aadhaar Card'],
            approvalStatus: 'pending',
          },
        ]}
      />
    );

    const infoBtn = screen.getAllByRole('button', { name: /View missing items for Farid Sayyed/i })[0];
    fireEvent.click(infoBtn);

    expect(screen.getAllByText('Bank Passbook Front Page').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('Aadhaar Card').length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByText('Date of Birth')).not.toBeInTheDocument();
    expect(screen.queryByText('Gender')).not.toBeInTheDocument();
    expect(screen.queryByText('Caregiver Name')).not.toBeInTheDocument();
  });
});
