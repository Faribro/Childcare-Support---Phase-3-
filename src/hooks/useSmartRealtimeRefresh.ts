'use client';

import { useEffect, useRef } from 'react';

const REALTIME_CHANNEL_NAME = 'child_nutrition_realtime_sync';
const REALTIME_STORAGE_KEY = 'child_nutrition:realtime_tick';

/**
 * Broadcasts a lightweight realtime invalidation signal to sibling handlers and open browser tabs.
 */
export function broadcastRealtimeUpdate(topic: string = 'general'): void {
  if (typeof window === 'undefined') return;

  try {
    window.dispatchEvent(new CustomEvent(topic));
  } catch {}

  try {
    if (typeof BroadcastChannel !== 'undefined') {
      const ch = new BroadcastChannel(REALTIME_CHANNEL_NAME);
      ch.postMessage({ topic, at: Date.now() });
      ch.close();
    }
  } catch {}

  try {
    localStorage.setItem(REALTIME_STORAGE_KEY, `${topic}:${Date.now()}`);
  } catch {}
}

export interface SmartRealtimeRefreshOptions {
  enabled?: boolean;
  intervalMs?: number;
  minGapMs?: number;
  events?: string[];
}

/**
 * Keeps supervisor directories and queues fresh automatically using native browser events
 * (tab visibility, window focus, network reconnect, BroadcastChannel, storage) plus an adaptive
 * visible-tab background timer — replacing manual Refresh buttons.
 */
export function useSmartRealtimeRefresh(
  onRefresh: () => void | Promise<void>,
  options: SmartRealtimeRefreshOptions = {}
): void {
  const {
    enabled = true,
    intervalMs = 12000,
    minGapMs = 1500,
    events = [],
  } = options;

  const callbackRef = useRef(onRefresh);
  callbackRef.current = onRefresh;
  const lastRunRef = useRef<number>(0);
  const inFlightRef = useRef<boolean>(false);
  const eventsKey = events.join('|');

  useEffect(() => {
    if (!enabled || typeof window === 'undefined') return;

    const triggerRefresh = (force = false) => {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      if (
        !force &&
        typeof document !== 'undefined' &&
        document.visibilityState &&
        document.visibilityState !== 'visible'
      ) {
        return;
      }

      const now = Date.now();
      if (!force && now - lastRunRef.current < minGapMs) return;
      if (inFlightRef.current) return;

      lastRunRef.current = now;
      inFlightRef.current = true;
      Promise.resolve(callbackRef.current())
        .catch(() => {})
        .finally(() => {
          inFlightRef.current = false;
        });
    };

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        triggerRefresh(false);
      }
    };
    const handleFocus = () => triggerRefresh(false);
    const handleOnline = () => triggerRefresh(true);
    const handleCustom = () => triggerRefresh(true);
    const handleStorage = (e: StorageEvent) => {
      if (e.key === REALTIME_STORAGE_KEY) {
        triggerRefresh(true);
      }
    };

    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('focus', handleFocus);
    window.addEventListener('online', handleOnline);
    window.addEventListener('pageshow', handleFocus);
    window.addEventListener('storage', handleStorage);
    window.addEventListener('child_nutrition:sync_completed', handleCustom);
    window.addEventListener('child_nutrition:record_synced', handleCustom);

    const customTopics = eventsKey ? eventsKey.split('|').filter(Boolean) : [];
    for (const evt of customTopics) {
      window.addEventListener(evt, handleCustom);
    }

    let channel: BroadcastChannel | null = null;
    try {
      if (typeof BroadcastChannel !== 'undefined') {
        channel = new BroadcastChannel(REALTIME_CHANNEL_NAME);
        channel.onmessage = () => triggerRefresh(true);
      }
    } catch {}

    const timer = setInterval(() => {
      triggerRefresh(false);
    }, Math.max(4000, intervalMs));

    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('focus', handleFocus);
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('pageshow', handleFocus);
      window.removeEventListener('storage', handleStorage);
      window.removeEventListener('child_nutrition:sync_completed', handleCustom);
      window.removeEventListener('child_nutrition:record_synced', handleCustom);
      for (const evt of customTopics) {
        window.removeEventListener(evt, handleCustom);
      }
      if (channel) {
        try {
          channel.close();
        } catch {}
      }
    };
  }, [enabled, intervalMs, minGapMs, eventsKey]);
}
