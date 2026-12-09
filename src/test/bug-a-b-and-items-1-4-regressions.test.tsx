import React from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import fs from 'fs';
import path from 'path';

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
    back: vi.fn(),
    prefetch: vi.fn(),
  }),
  usePathname: () => '/app',
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock('@/lib/db/signatureRepository', () => ({
  getCaregiverSignatureBlob: vi.fn().mockResolvedValue(undefined),
  saveCaregiverSignatureBlob: vi.fn().mockResolvedValue(undefined),
  deleteCaregiverSignatureBlob: vi.fn().mockResolvedValue(undefined),
}));

import {
  resolveConsolidatedDocuments,
  deriveBeneficiaryReadiness,
  extractEducationStatusString,
  isAttachmentPresent,
  isChildEnrolledInSchool,
} from '@/lib/read-model/beneficiaryReadiness';
import { deriveSubmissionStages, deriveApprovalState } from '@/lib/shared/submissionStages';
import { CaregiverSignaturePad } from '@/components/ui/CaregiverSignaturePad';
import { CompactMasthead } from '@/components/layout/CompactMasthead';
import { AnimatedHeartUnlock } from '@/components/ui/AnimatedHeartUnlock';
import {
  triggerServerConfirmedCelebration,
  resetCelebrationDedupForTests,
  SERVER_CONFIRMATION_EVENT,
} from '@/lib/audio/confirmationCue';
import { cosmicSound } from '@/lib/audio/cosmicSoundEngine';
import { SubmissionConfirmationOverlay } from '@/components/feedback/SubmissionConfirmationOverlay';
import { NeedsAttentionPanel } from '@/components/dashboard/NeedsAttentionPanel';
import { MobileKoboHomeScreen } from '@/components/mobile/MobileKoboHomeScreen';
import {
  markWorkspaceHome,
  markNavigatedFromWorkspace,
  canPopBackToWorkspace,
  clearNavigatedFromWorkspace,
  navigateBackToWorkspace,
} from '@/lib/navigation/workspaceHistory';
import {
  MemoryOnboardingStore,
  setOnboardingStoreForTesting,
} from '@/lib/server/onboardingStore';
import * as emailProviderModule from '@/lib/server/emailProvider';
import { dispatchChildApprovalBankNotifications } from '@/lib/server/childApprovalNotificationService';

describe('BUG A/B and Items 1-4 Regressions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetCelebrationDedupForTests();
    if (typeof window !== 'undefined') {
      window.sessionStorage.clear();
      window.localStorage.clear();
    }
    document.documentElement.style.overflow = '';
    document.documentElement.style.paddingRight = '';
    document.body.style.overflow = '';
    document.body.style.paddingRight = '';
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    document.documentElement.style.overflow = '';
    document.documentElement.style.paddingRight = '';
    document.body.style.overflow = '';
    document.body.style.paddingRight = '';
  });

  // ───────────────────────────────────────────────────────────────────────────
  // BUG A: Consolidated Document Detection Across All 6 Docs + Completed Schooling
  // ───────────────────────────────────────────────────────────────────────────
  describe('BUG A: Consolidated document detection & Completed schooling uploaded school docs', () => {
    it('recognizes gcs://, gs://, { gcsUri, gsUri }, attachments[], assetHistory[], /api/submissions/.../asset and previousYearMarksheetPhotoUrl while rejecting bare CAPTURED_LOCAL and false confirm', () => {
      expect(isAttachmentPresent('https://valid.url', false)).toBe(false);
      expect(isAttachmentPresent('gcs://bucket/file.jpg')).toBe(true);
      expect(isAttachmentPresent('gs://bucket/file.jpg')).toBe(true);
      expect(isAttachmentPresent({ gcsUri: 'gs://bucket/a.png' })).toBe(true);
      expect(isAttachmentPresent({ gsUri: 'gs://bucket/b.png' })).toBe(true);
      expect(isAttachmentPresent('/api/submissions/sub-1/asset?docType=marksheetPhoto')).toBe(true);

      const falsePositiveSig = resolveConsolidatedDocuments({
        educationStatus: 'Currently attending school',
        caregiverConsent: { signatureStatus: 'CAPTURED_LOCAL', signatureDataUrl: '' },
      });
      expect(falsePositiveSig.docs.caregiverSignature.present).toBe(false);

      const multiFormatRecord = {
        educationStatus: { educationStatus: 'Currently attending school', schoolType: 'Govt' },
        passbookPhotoUrl: { gcsUri: 'gs://csc-docs/passbook.jpg' },
        aadhaarCardPhotoUrl: 'gcs://csc-docs/aadhaar.jpg',
        childPhotoUrl: '/api/submissions/sub-99/asset?docType=childPhoto',
        caregiverConsent: { signatureStatus: 'CAPTURED_LOCAL', signatureAssetId: 'sig-asset-99' },
        attachments: [{ docType: 'feeReceiptPhoto', url: 'https://storage.googleapis.com/csc/fee.jpg' }],
        assetHistory: [{ docType: 'marksheetPhoto', gsUri: 'gs://csc-docs/marksheet.pdf' }],
      };

      const consolidated = resolveConsolidatedDocuments(multiFormatRecord);
      expect(consolidated.docs.passbookPhoto.present).toBe(true);
      expect(consolidated.docs.aadhaarCardPhoto.present).toBe(true);
      expect(consolidated.docs.childPhoto.present).toBe(true);
      expect(consolidated.docs.caregiverSignature.present).toBe(true);
      expect(consolidated.docs.feeReceiptPhoto.present).toBe(true);
      expect(consolidated.docs.marksheetPhoto.present).toBe(true);
      expect(extractEducationStatusString(multiFormatRecord)).toBe('Currently attending school');
    });

    it('surfaces uploaded previous-year marksheet & fee receipt on Completed schooling records across consolidated resolver, readiness, and submissionStages', () => {
      const completedWithUploads = {
        approval: 'Pending',
        childName: 'Asha Devi',
        dob: '2012-03-14',
        gender: 'Female',
        caregiverName: 'Sita Devi',
        state: 'Maharashtra',
        district: 'Pune',
        educationStatus: {
          educationStatus: 'Completed schooling',
          school_enrolled: true, // stale boolean that should not override scalar status
        },
        aadhaarCardPhotoUrl: 'gs://bucket/aadhaar.jpg',
        childPhotoUrl: 'gs://bucket/child.jpg',
        signatureDataUrl: 'gs://bucket/sig.png',
        previousYearMarksheetPhotoUrl: '/api/submissions/sub-22/asset?docType=marksheetPhoto',
        feeReceiptPhotoUrl: 'gcs://bucket/fee.jpg',
      };

      expect(isChildEnrolledInSchool(completedWithUploads)).toBe(false);
      const consolidated = resolveConsolidatedDocuments(completedWithUploads);
      expect(consolidated.docs.marksheetPhoto.present).toBe(true);
      expect(consolidated.docs.feeReceiptPhoto.present).toBe(true);

      const readiness = deriveBeneficiaryReadiness(completedWithUploads);
      expect(readiness.isOutOfSchool).toBe(true);
      expect(readiness.presentDocTypes).toEqual(
        expect.arrayContaining([
          'Academic Marksheet',
          'School Fee Receipt',
          'Aadhaar Card',
          'Passport Size Photo',
          'Caregiver Signature',
        ])
      );

      const stages = deriveSubmissionStages(completedWithUploads);
      expect(stages.documentReview.marksheet).toBe('uploaded');
      expect(stages.documentReview.feeReceipt).toBe('uploaded');
      expect(stages.intakeCompleteness).toBe('complete');

      // When NO school docs uploaded for Completed schooling, still marks N/A & not missing
      const completedWithoutUploads = {
        approval: 'Pending',
        childName: 'Asha Devi',
        dob: '2012-03-14',
        gender: 'Female',
        caregiverName: 'Sita Devi',
        state: 'Maharashtra',
        district: 'Pune',
        educationStatus: 'Completed schooling',
        aadhaarCardPhotoUrl: 'gs://bucket/aadhaar.jpg',
        childPhotoUrl: 'gs://bucket/child.jpg',
        signatureDataUrl: 'gs://bucket/sig.png',
      };
      const emptyStages = deriveSubmissionStages(completedWithoutUploads);
      expect(emptyStages.documentReview.marksheet).toBe('not_applicable');
      expect(emptyStages.documentReview.feeReceipt).toBe('not_applicable');
      expect(emptyStages.intakeCompleteness).toBe('complete');
    });

    it('verifies edit page handleReplaceDocument updates has* flags and upserts attachments', () => {
      const editSrc = fs.readFileSync(
        path.resolve(process.cwd(), 'src/app/assessment/record/[submissionId]/edit/page.tsx'),
        'utf-8'
      );
      expect(editSrc).toContain('hasFeeReceipt');
      expect(editSrc).toContain('hasMarksheet');
      expect(editSrc).toContain('hasPassbook');
      expect(editSrc).toContain('attachments:');
    });
  });

  // ───────────────────────────────────────────────────────────────────────────
  // BUG B: Masthead Spacer Stability + Heart Scroll Lock
  // ───────────────────────────────────────────────────────────────────────────
  describe('BUG B: CompactMasthead never auto-hides on Home & Heart entry locks scroll without reset', () => {
    it('keeps CompactMasthead spacer visible on /app even past 6 seconds for field/unverified users', () => {
      vi.useFakeTimers();
      const { container } = render(<CompactMasthead pendingSyncCount={0} submittedCount={0} />);
      const header = container.querySelector('header');
      expect(header).not.toBeNull();
      expect(header?.className).not.toContain('pointer-events-none');

      act(() => {
        vi.advanceTimersByTime(7000);
      });

      expect(header?.className).not.toContain('pointer-events-none');
      expect(container.innerHTML).toContain('h-14');
      expect(header?.className).not.toContain('h-0');
    });

    it('locks background scroll during heart cadence entry, ignores scroll/resize mid-entry, and unlocks on blur/unmount', () => {
      const { unmount } = render(<AnimatedHeartUnlock />);
      const trigger = screen.getByTestId('numbered-heart-trigger');
      const badge = screen.getByTestId('heart-sequence-badge');
      expect(badge.textContent).toBe('0·-·-');

      fireEvent.click(trigger);
      expect(badge.textContent).toBe('1·-·-');
      expect(document.documentElement.style.overflow).toBe('hidden');
      expect(document.body.style.overflow).toBe('hidden');
      expect(document.body.style.position).toBe('fixed');

      act(() => {
        window.dispatchEvent(new Event('scroll'));
        window.dispatchEvent(new Event('resize'));
      });
      expect(badge.textContent).toBe('1·-·-');

      unmount();
      expect(document.documentElement.style.overflow).toBe('');
      expect(document.body.style.overflow).toBe('');
      expect(document.body.style.position).toBe('');
    });
  });

  // ───────────────────────────────────────────────────────────────────────────
  // ITEM 1: Scroll-Safe CaregiverSignaturePad
  // ───────────────────────────────────────────────────────────────────────────
  describe('Item 1: Scroll-safe CaregiverSignaturePad locked preview, confirmation guard & latch', () => {
    it('renders locked pan-y preview in Edit mode, requires Change -> Confirm replace, and preserves original URL on Cancel/Keep', () => {
      const onSignatureChange = vi.fn();
      render(
        <CaregiverSignaturePad
          submissionUuid="sub-edit-1"
          caregiverName="Radha"
          caregiverRelationship="Mother"
          initialSignatureUrl="data:image/png;base64,iVBORw0KGgo="
          onSignatureChange={onSignatureChange}
        />
      );

      const preview = screen.getByTestId('signature-locked-preview');
      expect(preview.style.touchAction).toBe('pan-y');
      expect(screen.queryByRole('button', { name: /Tap to Sign Inside Box/i })).toBeNull();

      // First click Change signature opens confirmation guard
      fireEvent.click(screen.getByRole('button', { name: /Change signature/i }));
      expect(screen.getByRole('button', { name: /Confirm replace/i })).toBeDefined();
      expect(screen.getByRole('button', { name: /Keep existing/i })).toBeDefined();

      // Clicking Keep existing returns cleanly to locked preview
      fireEvent.click(screen.getByRole('button', { name: /Keep existing/i }));
      expect(screen.getByTestId('signature-locked-preview')).toBeDefined();

      // Confirm replace unlocks canvas with Cancel / Keep existing latch
      fireEvent.click(screen.getByRole('button', { name: /Change signature/i }));
      fireEvent.click(screen.getByRole('button', { name: /Confirm replace/i }));
      expect(screen.queryByTestId('signature-locked-preview')).toBeNull();
      const cancelKeep = screen.getByRole('button', { name: /Cancel \/ Keep existing/i });
      fireEvent.click(cancelKeep);
      expect(onSignatureChange).toHaveBeenLastCalledWith('data:image/png;base64,iVBORw0KGgo=');
      expect(screen.getByTestId('signature-locked-preview')).toBeDefined();
    });

    it('renders idle new canvas with touch-action pan-y and switches to none on Tap to Sign Inside Box', () => {
      const { container } = render(
        <CaregiverSignaturePad
          submissionUuid="sub-new-1"
          caregiverName="Sita"
          caregiverRelationship="Mother"
        />
      );
      const canvas = container.querySelector('canvas') as HTMLCanvasElement;
      expect(canvas).not.toBeNull();
      expect(canvas.style.touchAction).toBe('pan-y');

      fireEvent.click(screen.getByRole('button', { name: /Tap to Sign Inside Box/i }));
      expect(canvas.style.touchAction).toBe('none');
      expect(screen.getByRole('button', { name: /Done Signing \(Scroll Page\)/i })).toBeDefined();

      // Single-pointer touch stroke followed by second touch pointer cancels cleanly without leaving active drawing lock
      fireEvent.pointerDown(canvas, { pointerId: 1, pointerType: 'touch', isPrimary: true, clientX: 20, clientY: 20 });
      fireEvent.pointerDown(canvas, { pointerId: 2, pointerType: 'touch', isPrimary: false, clientX: 60, clientY: 60 });
      fireEvent.pointerMove(canvas, { pointerId: 1, pointerType: 'touch', isPrimary: true, clientX: 40, clientY: 40 });
      fireEvent.pointerUp(canvas, { pointerId: 1, pointerType: 'touch', isPrimary: true, clientX: 40, clientY: 40 });
      expect(screen.getByRole('button', { name: /Save & Confirm Signature/i })).toBeDefined();
    });
  });

  // ───────────────────────────────────────────────────────────────────────────
  // ITEM 2: Server-Confirmed Celebration Gate, Deduplication & Audio Prime
  // ───────────────────────────────────────────────────────────────────────────
  describe('Item 2: Server-confirmed celebration gate, dedup, visibility mute & overlay', () => {
    it('strictly ignores unconfirmed (offline/local_saved) cues and deduplicates server-confirmed events', () => {
      const playSpy = vi.spyOn(cosmicSound, 'playConfirmationChime').mockImplementation(() => {});
      const events: any[] = [];
      const handler = (e: Event) => events.push((e as CustomEvent).detail);
      window.addEventListener(SERVER_CONFIRMATION_EVENT, handler);

      // Must reject serverConfirmed: false or blank remoteSubmissionId for surveys
      expect(
        triggerServerConfirmedCelebration({
          kind: 'submit',
          serverConfirmed: false,
          remoteSubmissionId: 'srv-1',
        })
      ).toBe(false);
      expect(
        triggerServerConfirmedCelebration({
          kind: 'submit',
          serverConfirmed: true,
          remoteSubmissionId: '',
        })
      ).toBe(false);
      expect(playSpy).not.toHaveBeenCalled();

      // First confirmed event succeeds
      expect(
        triggerServerConfirmedCelebration({
          kind: 'submit',
          serverConfirmed: true,
          remoteSubmissionId: 'srv-42',
          displayRef: 'MH-PUN-0042',
          version: 1,
        })
      ).toBe(true);
      expect(playSpy).toHaveBeenCalledTimes(1);
      expect(events).toHaveLength(1);

      // Duplicate (same remoteSubmissionId + version) is ignored cleanly
      expect(
        triggerServerConfirmedCelebration({
          kind: 'submit',
          serverConfirmed: true,
          remoteSubmissionId: 'srv-42',
          version: 1,
        })
      ).toBe(false);
      expect(playSpy).toHaveBeenCalledTimes(1);

      // Hidden tab must not play chime or display delayed chime later
      const origVis = document.visibilityState;
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
      expect(
        triggerServerConfirmedCelebration({
          kind: 'sync',
          serverConfirmed: true,
          remoteSubmissionId: 'srv-hidden-1',
          version: 1,
        })
      ).toBe(false);
      expect(playSpy).toHaveBeenCalledTimes(1);
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: origVis });

      // Gesture audio priming never throws and respects unmuted state cleanly
      expect(() => cosmicSound.primeFromGesture()).not.toThrow();

      window.removeEventListener(SERVER_CONFIRMATION_EVENT, handler);
    });

    it('renders garden confirmation overlay with Survey ID and no mute toggle button', () => {
      // Even when cosmic ambient sound is muted, confirmation chimes remain active
      cosmicSound.setEnabled(false);
      render(<SubmissionConfirmationOverlay />);
      act(() => {
        window.dispatchEvent(
          new CustomEvent(SERVER_CONFIRMATION_EVENT, {
            detail: {
              kind: 'revision',
              serverConfirmed: true,
              remoteSubmissionId: 'srv-900',
              displayRef: 'MH-JAL-071502-01',
            },
          })
        );
      });

      expect(screen.getByText('Revision submitted')).toBeDefined();
      expect(screen.getByText(/MH-JAL-071502-01/)).toBeDefined();
      expect(
        screen.queryByRole('button', { name: /Mute confirmation sounds|Unmute confirmation sounds/i })
      ).toBeNull();
      expect(screen.getByRole('button', { name: /Close confirmation/i })).toBeDefined();
      cosmicSound.setEnabled(true);
    });
  });

  // ───────────────────────────────────────────────────────────────────────────
  // ITEM 3: Pre-Approval Bank Deferral, Live Labels & State-Isolated Emails
  // ───────────────────────────────────────────────────────────────────────────
  describe('Item 3: Pre-approval bank deferral, Approved - Bank pending label & isolated emails', () => {
    it('renders "Approved - Bank pending" labels in dashboard cards and derives non-approved record status safely', () => {
      expect(deriveApprovalState({ approvedAllianceIndia: 'Pending' })).toBe('pending');
      expect(deriveApprovalState({ isApproved: true })).toBe('approved');

      render(<NeedsAttentionPanel localDraftsCount={0} submittedMissingDocsCount={0} approvedBankPendingCount={2} />);
      expect(screen.getByText('2 Approved - Bank pending')).toBeDefined();

      render(
        <MobileKoboHomeScreen
          isAuthenticated={true}
          approvedBankPendingCount={3}
          submittedCount={5}
        />
      );
      expect(screen.getByText('3 Approved - Bank pending')).toBeDefined();
    });

    it('verifies new, draft, and edit pages defer bank fields until approval without wiping existing data', () => {
      const newSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/app/assessment/new/page.tsx'), 'utf-8');
      const draftSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/app/assessment/draft/[draftId]/page.tsx'), 'utf-8');
      const editSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/app/assessment/record/[submissionId]/edit/page.tsx'), 'utf-8');

      expect(newSrc).toContain('Bank details will be collected after approval.');
      expect(newSrc).not.toContain('id="q-bank-holder"');
      expect(draftSrc).toContain('Bank details will be collected after approval.');
      expect(draftSrc).not.toContain('id="q-bank-holder"');
      expect(editSrc).toContain('isRecordApproved');
      expect(editSrc).toContain('Bank details will be collected after approval.');
    });

    it('sends approval emails only to matching state coordinator + worker with zero caseworker wording', async () => {
      const store = new MemoryOnboardingStore();
      setOnboardingStoreForTesting(store);

      const mhCoord = await store.createStateTeamRegistration({
        firstName: 'Anjali',
        lastName: 'Deshmukh',
        workEmail: 'mh.coord@example.org',
        requestedState: 'Maharashtra',
        organization: 'Alliance MH Office',
      });
      await store.verifyStateTeamEmail(mhCoord.workEmail);
      await store.approveStateTeamRegistration(mhCoord.id, 'lead-01', 'Maharashtra');

      const upCoord = await store.createStateTeamRegistration({
        firstName: 'Ramesh',
        lastName: 'Verma',
        workEmail: 'up.coord@example.org',
        requestedState: 'Uttar Pradesh',
        organization: 'Alliance UP Office',
      });
      await store.verifyStateTeamEmail(upCoord.workEmail);
      await store.approveStateTeamRegistration(upCoord.id, 'lead-01', 'Uttar Pradesh');

      const workerProfile = await store.createFieldUserProfile({
        googleSub: 'sub-worker-reg-1',
        googleEmail: 'worker.mh@example.org',
        firstName: 'Sunita',
        lastName: 'Pawar',
        assignedState: 'Maharashtra',
        assignedDistrict: 'Pune',
        invitationId: 'inv-mh-reg',
      });

      const sent: Array<{ to: string; html?: string; subject: string }> = [];
      vi.spyOn(emailProviderModule, 'getEmailProvider').mockReturnValue({
        sendEmail: vi.fn(async (input) => {
          sent.push({ to: input.to, html: input.html, subject: input.subject });
          return { success: true, provider: 'TEST', messageId: `m-${sent.length}` } as any;
        }),
      } as any);

      await dispatchChildApprovalBankNotifications({
        submissionId: 'sub-email-test',
        actorId: 'lead-01',
        actorName: 'Leadership Admin',
        updatedRecord: {
          id: 'sub-email-test',
          uniqueId: 'MH-PUN-9911',
          artNumber: 'MH-PUN-9911',
          childName: 'Test Child',
          state: 'Maharashtra',
          district: 'Pune',
          authorId: workerProfile.id,
          submittedByWorkerId: workerProfile.id,
          formSubmittedBy: 'Sunita Pawar',
          organizationEmail: 'worker.mh@example.org',
          approvedAllianceIndia: 'Approved',
          version: 2,
        },
      });

      const recipients = sent.map((m) => m.to);
      expect(recipients).toContain('mh.coord@example.org');
      expect(recipients).toContain('worker.mh@example.org');
      expect(recipients).not.toContain('up.coord@example.org');
      for (const msg of sent) {
        expect((msg.html || '').toLowerCase()).not.toContain('caseworker');
      }
    });
  });

  // ───────────────────────────────────────────────────────────────────────────
  // ITEM 4: Clean Back Navigation Without document.referrer
  // ───────────────────────────────────────────────────────────────────────────
  describe('Item 4: Clean history-safe Back navigation without document.referrer', () => {
    it('pops back cleanly when entered from workspace and falls back to router.replace without looping', () => {
      Object.defineProperty(window.history, 'length', { configurable: true, value: 3 });
      const back = vi.fn();
      const replace = vi.fn();
      const push = vi.fn();

      // Fresh direct entry without workspace session -> uses router.replace('/app')
      clearNavigatedFromWorkspace();
      expect(canPopBackToWorkspace()).toBe(false);
      navigateBackToWorkspace({ back, replace, push }, '/app');
      expect(replace).toHaveBeenCalledWith('/app');
      expect(back).not.toHaveBeenCalled();

      // Navigated from /app -> pops via router.back() cleanly
      markWorkspaceHome();
      markNavigatedFromWorkspace();
      expect(canPopBackToWorkspace()).toBe(true);
      navigateBackToWorkspace({ back, replace, push }, '/app');
      expect(back).toHaveBeenCalledTimes(1);
    });

    it('verifies production code does not use document.referrer for Back logic and new/page avoids blank pushState trap', () => {
      const newSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/app/assessment/new/page.tsx'), 'utf-8');
      const syncSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/app/assessment/sync/page.tsx'), 'utf-8');
      const draftsSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/app/assessment/drafts/page.tsx'), 'utf-8');
      const historyCodeOnly = fs
        .readFileSync(path.resolve(process.cwd(), 'src/lib/navigation/workspaceHistory.ts'), 'utf-8')
        .replace(/\/\*[\s\S]*?\*\//g, '');

      expect(newSrc).not.toContain('document.referrer');
      expect(syncSrc).not.toContain('document.referrer');
      expect(draftsSrc).not.toContain('document.referrer');
      expect(historyCodeOnly).not.toContain('document.referrer');
      expect(newSrc).toContain('armHistoryGuardIfNeeded');
    });
  });
});
