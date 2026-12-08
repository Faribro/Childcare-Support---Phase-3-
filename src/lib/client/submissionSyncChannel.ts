/**
 * Lightweight same-origin / same-tab notification bus so home dashboard counters
 * (especially `approvedBankPendingCount`) update immediately without a manual reload
 * whenever an approval or bank-details update completes anywhere in the app.
 */

const CHANNEL_NAME = 'childcare-submission-updates';
const WINDOW_EVENT_NAME = 'childcare:submission-updated';
const STORAGE_KEY = 'childcare_submission_last_update_v1';

export interface SubmissionSyncSignal {
  type: 'submission_updated';
  reason: string;
  ts: number;
}

export function notifySubmissionStatusChanged(reason = 'mutation'): void {
  if (typeof window === 'undefined') return;
  const payload: SubmissionSyncSignal = {
    type: 'submission_updated',
    reason,
    ts: Date.now(),
  };

  try {
    window.dispatchEvent(new CustomEvent(WINDOW_EVENT_NAME, { detail: payload }));
  } catch {
    // Ignore non-browser event errors
  }

  try {
    if (typeof BroadcastChannel !== 'undefined') {
      const channel = new BroadcastChannel(CHANNEL_NAME);
      channel.postMessage(payload);
      channel.close();
    }
  } catch {
    // Ignore BroadcastChannel restriction in private webviews
  }

  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore quota / private storage errors
  }
}

export function subscribeSubmissionStatusChanged(
  onUpdate: (signal: SubmissionSyncSignal) => void
): () => void {
  if (typeof window === 'undefined') return () => {};

  const handleWindowEvent = (evt: Event) => {
    const customEvt = evt as CustomEvent<SubmissionSyncSignal>;
    if (customEvt?.detail?.type === 'submission_updated') {
      onUpdate(customEvt.detail);
    } else {
      onUpdate({ type: 'submission_updated', reason: 'event', ts: Date.now() });
    }
  };

  const handleStorage = (evt: StorageEvent) => {
    if (evt.key !== STORAGE_KEY || !evt.newValue) return;
    try {
      const parsed = JSON.parse(evt.newValue) as SubmissionSyncSignal;
      if (parsed?.type === 'submission_updated') {
        onUpdate(parsed);
      }
    } catch {
      onUpdate({ type: 'submission_updated', reason: 'storage', ts: Date.now() });
    }
  };

  let bc: BroadcastChannel | null = null;
  const handleBc = (evt: MessageEvent) => {
    const data = evt.data as SubmissionSyncSignal;
    if (data?.type === 'submission_updated') {
      onUpdate(data);
    }
  };

  window.addEventListener(WINDOW_EVENT_NAME, handleWindowEvent as EventListener);
  window.addEventListener('storage', handleStorage);

  try {
    if (typeof BroadcastChannel !== 'undefined') {
      bc = new BroadcastChannel(CHANNEL_NAME);
      bc.addEventListener('message', handleBc);
    }
  } catch {
    bc = null;
  }

  return () => {
    window.removeEventListener(WINDOW_EVENT_NAME, handleWindowEvent as EventListener);
    window.removeEventListener('storage', handleStorage);
    if (bc) {
      try {
        bc.removeEventListener('message', handleBc);
        bc.close();
      } catch {
        // Ignore cleanup failure
      }
    }
  };
}
