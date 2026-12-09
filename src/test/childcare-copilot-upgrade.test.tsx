import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { NextRequest } from 'next/server';
import { executeDeterministicCopilot } from '@/features/copilot/copilotOrchestrator';
import { AIMultimodalGateway } from '@/features/ai-multimodal/gateway';
import { CopilotDrawer } from '@/components/supervisor/copilot/CopilotDrawer';
import { INITIAL_COLUMN_FILTERS } from '@/components/supervisor/linelistFilterUtils';
import type { SupervisorBeneficiaryRow } from '@/hooks/useSupervisorData';
import { createMockFirestore, resetFirestoreDb, setFirestoreDbForTesting } from '@/lib/server/credentialRegistry';
import { resetInMemoryCopilotThreadsForTesting } from '@/lib/server/copilotThreadStore';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
}));

const mockResolveUserAccessScope = vi.fn();
const mockListSubmissions = vi.fn();

vi.mock('@/lib/server/authorisation', async () => {
  const actual = await vi.importActual<typeof import('@/lib/server/authorisation')>(
    '@/lib/server/authorisation'
  );
  return {
    ...actual,
    resolveUserAccessScope: (...args: any[]) => mockResolveUserAccessScope(...args),
    logSecurityEvent: vi.fn(),
  };
});

vi.mock('@/lib/server/canonicalSubmissionAdapter', async () => {
  const actual = await vi.importActual<typeof import('@/lib/server/canonicalSubmissionAdapter')>(
    '@/lib/server/canonicalSubmissionAdapter'
  );
  return {
    ...actual,
    canonicalSubmissionAdapter: {
      ...actual.canonicalSubmissionAdapter,
      listSubmissions: (...args: any[]) => mockListSubmissions(...args),
    },
  };
});

function makeRow(overrides: Partial<SupervisorBeneficiaryRow> = {}): SupervisorBeneficiaryRow {
  return {
    id: 'SUB-MH-UPG-1',
    remoteSubmissionId: 'SUB-MH-UPG-1',
    artNumber: 'MH-JAL-UPG-01',
    childName: 'Ananya Deshmukh',
    age: 9,
    gender: 'Female',
    state: 'Maharashtra',
    district: 'Jalna',
    schoolType: 'Government school',
    schoolEnrolled: true,
    orphanStatus: 'Single parent',
    bmi: 13.0,
    bmiCategory: 'Severe Underweight',
    hemoglobin: '6.5',
    hbCategory: 'Severe Anemia',
    viralLoad: '2400',
    vlCategory: 'Unsuppressed (≥1000 copies/mL)',
    grantAmount: 14500,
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
      '1\nUnique ID': 'SUB-MH-UPG-1',
      '42\nART ID Number': 'MH-JAL-UPG-01',
      '9\nChild Name': 'Ananya Deshmukh',
      '11\nAge': 9,
      '12\nGender': 'Female',
      '13\nOrphan Status': 'Single parent',
      '18\nState': 'Maharashtra',
      '19\nDistrict': 'Jalna',
      '56\nSchool Fees': 14500,
      '63\nTotal Annual Education Cost': 14500,
    },
    ...overrides,
  };
}

const BANNED_JARGON_STRINGS = [
  'Offline Deterministic Mode',
  'Zero-Math-Hallucination',
  'Domain-Intelligent Cohort Copilot',
  '26-Q Leadership engine',
  'Running in zero-network deterministic mode',
  'Offline Deterministic',
  'caseworker',
];

describe('Childcare Copilot Upgrade — Full-Screen, Jargon-Free, Conversational & Persistent', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetInMemoryCopilotThreadsForTesting();
    setFirestoreDbForTesting(createMockFirestore());
    if (typeof localStorage !== 'undefined') {
      localStorage.clear();
    }
    window.HTMLElement.prototype.scrollIntoView = vi.fn();
    process.env.AIR_GAPPED_AI_ONLY = 'true';
    delete process.env.OPENROUTER_API_KEY;
    delete process.env.NVIDIA_API_KEY;
  });

  afterEach(() => {
    cleanup();
    resetFirestoreDb();
    delete process.env.OPENROUTER_API_KEY;
    delete process.env.NVIDIA_API_KEY;
    process.env.AIR_GAPPED_AI_ONLY = 'true';
  });

  it('1. conversational greetings ("hey", "what can you do?") return natural replies with zero KYC checklist dump', async () => {
    const cohort = [makeRow()];

    const heyReply = executeDeterministicCopilot({
      query: 'hey',
      mode: 'auto',
      authorizedRows: cohort,
      filteredRows: cohort,
      user: {
        userId: 'rev-mh',
        name: 'Asha Kulkarni',
        role: 'STATE_REVIEWER',
        allowedStates: ['Maharashtra'],
        allowedDistricts: ['*'],
        isVerified: true,
      },
    });

    expect(heyReply.turnKind).toBe('conversational');
    expect(heyReply.content).toMatch(/Hi Asha!/i);
    expect(heyReply.content).toContain('1 survey');
    expect(heyReply.tables).toBeUndefined();
    expect(heyReply.validationIssues).toBeUndefined();
    expect(heyReply.content).not.toMatch(/KYC Checklist/i);

    const capReply = executeDeterministicCopilot({
      query: 'what can you do?',
      mode: 'auto',
      authorizedRows: cohort,
      filteredRows: cohort,
    });
    expect(capReply.turnKind).toBe('conversational');
    expect(capReply.tables).toBeUndefined();
    expect(capReply.validationIssues).toBeUndefined();

    // Verify API endpoint handles "hey" naturally as well
    mockResolveUserAccessScope.mockResolvedValueOnce({
      userId: 'rev-mh',
      name: 'Asha Kulkarni',
      role: 'STATE_REVIEWER',
      isVerified: true,
      allowedStates: ['Maharashtra'],
      allowedDistricts: ['*'],
    });
    mockListSubmissions.mockResolvedValueOnce({
      status: 'success',
      data: { records: [cohort[0].rawRecord], total: 1 },
    });

    const { POST } = await import('@/app/api/supervisor/chat/route');
    const apiRes = await POST(
      new NextRequest('http://localhost/api/supervisor/chat', {
        method: 'POST',
        body: JSON.stringify({ query: 'hey', mode: 'auto', stream: false }),
      })
    );
    expect(apiRes.status).toBe(200);
    const json = await apiRes.json();
    expect(json.data.turnKind).toBe('conversational');
    expect(json.data.tables).toBeUndefined();
    expect(json.data.validationIssues).toBeUndefined();
    expect(json.data.content).not.toContain('KYC Checklist');
  });

  it('2. analytical queries return exact deterministic counts + action chips + privacy-scrubbed cloud gateway works when enabled', async () => {
    const cohort = [makeRow()];
    const analytical = executeDeterministicCopilot({
      query: 'Summarize pending reviews and missing documents',
      mode: 'auto',
      authorizedRows: cohort,
      filteredRows: cohort,
    });

    expect(analytical.turnKind).toBe('analytical');
    expect(analytical.kpis?.some((k) => k.id === 'total' && k.value === '1')).toBe(true);
    expect(analytical.actionChips?.some((c) => c.type === 'export_excel')).toBe(true);
    expect(analytical.actionChips?.some((c) => c.type === 'export_csv')).toBe(true);
    expect(analytical.actionChips?.some((c) => c.type === 'apply_filters')).toBe(true);

    // Hybrid gateway with privacy scrubbing when AIR_GAPPED_AI_ONLY=false
    process.env.AIR_GAPPED_AI_ONLY = 'false';
    process.env.OPENROUTER_API_KEY = 'or-test-key';
    const originalFetch = global.fetch;
    const fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('openrouter.ai')) {
        const body = JSON.parse(String(init?.body || '{}'));
        // Ensure raw Aadhaar sent in history is scrubbed before external API
        expect(JSON.stringify(body.messages)).not.toContain('4991 1862 5243');
        expect(JSON.stringify(body.messages)).toContain('XXXX_XXXX_5243');
        return new Response(
          JSON.stringify({
            choices: [{ message: { content: 'There is 1 survey currently awaiting documents in Jalna.' } }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      throw new Error('Loopback offline');
    });
    global.fetch = fetchSpy as unknown as typeof fetch;

    const gatewayReply = await AIMultimodalGateway.runAgenticCopilotTurn({
      userQuery: 'Can you summarize?',
      history: [{ role: 'user', content: 'Check Aadhaar 4991 1862 5243' }],
      turnKind: 'conversational',
      cohortContextSummary: 'Scope: Maharashtra · 1 matching record',
      userId: 'rev-mh',
      sessionId: 'sess-1',
    });

    global.fetch = originalFetch;
    expect(gatewayReply.text).toBe('There is 1 survey currently awaiting documents in Jalna.');
  });

  it('3. persists threads across API (Firestore mock) with strict user scoping & restores UI threads after reload', async () => {
    const serverThreads = new Map<string, any>();

    // Verify server API CRUD + cross-user isolation
    const { GET, PUT, DELETE } = await import('@/app/api/supervisor/chat/threads/route');

    mockResolveUserAccessScope.mockResolvedValue({
      userId: 'rev-user-a',
      name: 'Reviewer A',
      role: 'STATE_REVIEWER',
      isVerified: true,
      allowedStates: ['Maharashtra'],
      allowedDistricts: ['*'],
    });

    const putRes = await PUT(
      new NextRequest('http://localhost/api/supervisor/chat/threads', {
        method: 'PUT',
        body: JSON.stringify({
          threadId: 'thr_persist_1',
          scopeSignature: 'STATE_REVIEWER:Maharashtra',
          title: 'Jalna pending docs review',
          pinned: false,
          messages: [
            { id: 'm1', role: 'user', content: 'hey', timestamp: '2026-12-09T10:00:00.000Z' },
            {
              id: 'm2',
              role: 'assistant',
              content: 'Hi! How can I help you today?',
              timestamp: '2026-12-09T10:00:01.000Z',
            },
          ],
          createdAt: '2026-12-09T10:00:00.000Z',
          updatedAt: '2026-12-09T10:00:01.000Z',
        }),
      })
    );
    expect(putRes.status).toBe(200);

    // Another user cannot see Reviewer A's threads
    mockResolveUserAccessScope.mockResolvedValueOnce({
      userId: 'rev-user-b',
      name: 'Reviewer B',
      role: 'STATE_REVIEWER',
      isVerified: true,
      allowedStates: ['Gujarat'],
      allowedDistricts: ['*'],
    });
    const otherGet = await GET(new NextRequest('http://localhost/api/supervisor/chat/threads'));
    const otherJson = await otherGet.json();
    expect(otherJson.data.threads).toHaveLength(0);

    // Reviewer A retrieves saved thread
    const sameGet = await GET(new NextRequest('http://localhost/api/supervisor/chat/threads'));
    const sameJson = await sameGet.json();
    expect(sameJson.data.threads).toHaveLength(1);
    expect(sameJson.data.threads[0].title).toBe('Jalna pending docs review');

    // Delete works for owner
    const delRes = await DELETE(
      new NextRequest('http://localhost/api/supervisor/chat/threads?threadId=thr_persist_1', {
        method: 'DELETE',
      })
    );
    expect(delRes.status).toBe(200);

    // Now test React UI save & reload restoration
    global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/supervisor/chat/threads')) {
        const method = init?.method || 'GET';
        if (method === 'PUT') {
          const payload = JSON.parse(String(init?.body || '{}'));
          serverThreads.set(payload.threadId, { ...payload, userId: 'rev-ui-persist' });
          return new Response(
            JSON.stringify({ status: 'success', data: { thread: serverThreads.get(payload.threadId) } }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response(
          JSON.stringify({ status: 'success', data: { threads: Array.from(serverThreads.values()) } }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      // Chat API returns conversational turn
      const body = JSON.parse(String(init?.body || '{}'));
      const reply = executeDeterministicCopilot({
        query: body.query || 'hey',
        mode: body.mode || 'auto',
        authorizedRows: [makeRow()],
        filteredRows: [makeRow()],
      });
      return new Response(JSON.stringify({ status: 'success', data: reply }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as unknown as typeof fetch;

    const props = {
      isOpen: true,
      onClose: vi.fn(),
      authorizedRows: [makeRow()],
      filteredRows: [makeRow()],
      user: {
        userId: 'rev-ui-persist',
        name: 'Meera Joshi',
        role: 'STATE_REVIEWER' as const,
        allowedStates: ['Maharashtra'],
        allowedDistricts: ['*'],
        isVerified: true,
      },
      activeFiltersSummary: {
        searchTerm: '',
        worklistTab: 'all' as const,
        missingDocFilter: null,
        columnFilters: INITIAL_COLUMN_FILTERS,
      },
      engineStatus: 'offline_deterministic' as const,
      onApplyFilters: vi.fn(),
      onInspectRefChip: vi.fn(),
      onToast: vi.fn(),
    };

    const { unmount } = render(<CopilotDrawer {...props} />);
    fireEvent.change(screen.getByTestId('copilot-composer-input'), { target: { value: 'hey' } });
    fireEvent.click(screen.getByTestId('copilot-send-button'));

    await waitFor(() => {
      expect(screen.getByText(/How can I help you today/i)).toBeInTheDocument();
    });

    // Unmount and remount to simulate full page refresh
    unmount();
    render(<CopilotDrawer {...props} />);

    await waitFor(() => {
      expect(screen.getByText(/How can I help you today/i)).toBeInTheDocument();
    });
  });

  it('4. full-screen container, Experiment badge top-right, clean empty state, and ZERO removed jargon strings', async () => {
    global.fetch = vi.fn(async () =>
      new Response(JSON.stringify({ status: 'success', data: { threads: [] } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    ) as unknown as typeof fetch;

    const { container } = render(
      <CopilotDrawer
        isOpen={true}
        onClose={vi.fn()}
        authorizedRows={[makeRow()]}
        filteredRows={[makeRow()]}
        user={{
          userId: 'rev-mh',
          name: 'Reviewer',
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
        onApplyFilters={vi.fn()}
        onInspectRefChip={vi.fn()}
        onToast={vi.fn()}
      />
    );

    const drawer = screen.getByTestId('copilot-drawer');
    expect(drawer.className).toContain('fixed');
    expect(drawer.className).toContain('inset-0');
    expect(drawer.className).toContain('h-dvh');
    expect(drawer.className).toContain('w-screen');

    // No window resize / dock-expand toggle button
    expect(screen.queryByRole('button', { name: /Expand full workspace/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Dock split pane/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('separator', { name: /Resize Copilot panel/i })).not.toBeInTheDocument();

    // Experiment badge visible in top header
    const badge = screen.getByTestId('copilot-experiment-badge');
    expect(badge).toHaveTextContent('Experiment');

    // Clean welcome message & 4 starter chips
    expect(
      screen.getByText(/Hi! Ask me anything about your beneficiary cohort, pending documents, clinical alerts, or reports\./i)
    ).toBeInTheDocument();

    const text = (container.textContent || '').toLowerCase();
    for (const banned of BANNED_JARGON_STRINGS) {
      expect(text).not.toContain(banned.toLowerCase());
    }
  });
});
