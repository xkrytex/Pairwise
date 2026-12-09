import type { SupabaseClient } from '@supabase/supabase-js';
import type { AppDatabase } from '../db/database';
import { pendingCount } from './local-write';
import { pullChanges } from './pull';
import { pushPending } from './push';
import {
  syncStatusStore,
  type SyncStatus,
  type SyncStatusStore,
} from './status';
import { SYNCED_TABLES } from './tables';
import {
  SyncError,
  type SyncErrorCode,
  type SyncTransport,
} from './transport';

const WRITE_DEBOUNCE_MS = 1_000;
const REALTIME_DEBOUNCE_MS = 300;
const PERIODIC_SYNC_INTERVAL_MS = 60_000;
const INITIAL_RETRY_DELAY_MS = 2_000;
const MAX_RETRY_DELAY_MS = 60_000;

type SyncMode = 'full' | 'pull';

export type SyncEngineDeps = {
  db: AppDatabase;
  transport: SyncTransport;
  subscribeRealtime?: (onChange: () => void) => () => void;
  now?: () => number;
  statusStore?: SyncStatusStore;
};

export type SyncEngine = {
  start(): void;
  stop(): void;
  syncNow(): Promise<void>;
  notifyLocalWrite(): void;
  getStatus(): SyncStatus;
};

function isOffline(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}

function toSyncErrorCode(err: unknown): SyncErrorCode {
  if (err instanceof SyncError) {
    return err.code;
  }
  return 'UNKNOWN';
}

export function createSyncEngine(deps: SyncEngineDeps): SyncEngine {
  const {
    db,
    transport,
    subscribeRealtime,
    now = Date.now,
    statusStore = syncStatusStore,
  } = deps;

  let started = false;
  let stopped = false;
  let writeTimer: ReturnType<typeof setTimeout> | null = null;
  let realtimeTimer: ReturnType<typeof setTimeout> | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let periodicTimer: ReturnType<typeof setInterval> | null = null;
  let realtimeUnsub: (() => void) | null = null;
  let retryAttempt = 0;
  let syncEpoch = 0;

  let activeRun: Promise<void> | null = null;
  let queuedRun: {
    mode: SyncMode;
    promise: Promise<void>;
    resolve: () => void;
  } | null = null;

  function clearRetryTimer(): void {
    if (retryTimer !== null) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
  }

  async function safePendingCount(): Promise<number> {
    try {
      return await pendingCount(db);
    } catch {
      return statusStore.get().pending;
    }
  }

  function scheduleNetworkRetry(): void {
    clearRetryTimer();
    const delay = Math.min(
      INITIAL_RETRY_DELAY_MS * 2 ** Math.min(retryAttempt, 10),
      MAX_RETRY_DELAY_MS,
    );
    retryAttempt += 1;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      if (!stopped) {
        void syncNow();
      }
    }, delay);
  }

  async function executeSingleRun(mode: SyncMode): Promise<void> {
    syncEpoch += 1;
    const prev = statusStore.get();
    if (mode === 'full') {
      clearRetryTimer();
    }

    if (isOffline()) {
      const pending = await safePendingCount();
      syncEpoch += 1;
      statusStore.update({
        state: 'local',
        pending,
        error: null,
      });
      return;
    }

    if (!(mode === 'pull' && prev.state === 'error')) {
      statusStore.update({
        state: 'syncing',
        error: null,
      });
    }

    try {
      if (mode === 'full') {
        await pushPending(db, transport);
      }
      await pullChanges(db, transport, undefined, now());

      const pending = await safePendingCount();
      syncEpoch += 1;

      if (mode === 'pull' && pending > 0 && prev.state === 'error') {
        statusStore.set({
          state: 'error',
          pending,
          lastSyncedAt: prev.lastSyncedAt,
          error: prev.error,
          failingSince: prev.failingSince,
        });
        return;
      }

      if (mode === 'full' || pending === 0) {
        clearRetryTimer();
        retryAttempt = 0;
      }

      statusStore.set({
        state: pending > 0 ? 'local' : 'synced',
        pending,
        lastSyncedAt: new Date(now()).toISOString(),
        error: null,
        failingSince: null,
      });
    } catch (err) {
      const code = toSyncErrorCode(err);
      const pending = await safePendingCount();
      const failingSince =
        statusStore.get().failingSince ??
        prev.failingSince ??
        new Date(now()).toISOString();
      syncEpoch += 1;
      statusStore.update({
        state: 'error',
        pending,
        error: code,
        failingSince,
      });

      // Defer retry scheduling only if a coalesced full run will execute right away,
      // and keep any active backoff timer intact when a background pull fails.
      if (
        code === 'NETWORK' &&
        !stopped &&
        (queuedRun === null || queuedRun.mode !== 'full') &&
        !isOffline() &&
        (mode === 'full' || retryTimer === null)
      ) {
        scheduleNetworkRetry();
      }
    }
  }

  function runSync(mode: SyncMode): Promise<void> {
    if (activeRun !== null) {
      if (queuedRun === null) {
        let resolve!: () => void;
        const promise = new Promise<void>((res) => {
          resolve = res;
        });
        queuedRun = { mode, promise, resolve };
      } else if (mode === 'full') {
        queuedRun.mode = 'full';
      }
      return queuedRun.promise;
    }

    let resolveInitial!: () => void;
    const initialPromise = new Promise<void>((res) => {
      resolveInitial = res;
    });

    activeRun = (async () => {
      let currentMode: SyncMode = mode;
      let currentResolve = resolveInitial;

      try {
        while (true) {
          await executeSingleRun(currentMode);

          if (!stopped && queuedRun !== null) {
            const next = queuedRun;
            queuedRun = null;
            currentResolve();
            currentMode = next.mode;
            currentResolve = next.resolve;
            continue;
          }

          if (stopped && queuedRun !== null) {
            const abandoned = queuedRun;
            queuedRun = null;
            abandoned.resolve();
          }

          activeRun = null;
          currentResolve();
          break;
        }
      } finally {
        activeRun = null;
      }
    })();

    return initialPromise;
  }

  function syncNow(): Promise<void> {
    return runSync('full');
  }

  function notifyLocalWrite(): void {
    if (stopped) {
      return;
    }

    const epoch = syncEpoch;
    if (activeRun === null) {
      statusStore.update({
        state: 'local',
        error: null,
      });
    }

    void safePendingCount().then((pending) => {
      if (stopped || epoch !== syncEpoch) {
        return;
      }
      if (activeRun === null) {
        statusStore.update({
          state: 'local',
          pending,
          error: null,
        });
      } else {
        statusStore.update({ pending });
      }
    });

    if (writeTimer !== null) {
      clearTimeout(writeTimer);
    }
    writeTimer = setTimeout(() => {
      writeTimer = null;
      if (!stopped) {
        void syncNow();
      }
    }, WRITE_DEBOUNCE_MS);
  }

  function handleRealtimeChange(): void {
    if (stopped) {
      return;
    }
    if (realtimeTimer !== null) {
      clearTimeout(realtimeTimer);
    }
    realtimeTimer = setTimeout(() => {
      realtimeTimer = null;
      if (!stopped) {
        void runSync('pull');
      }
    }, REALTIME_DEBOUNCE_MS);
  }

  function handleOnline(): void {
    if (stopped) {
      return;
    }
    retryAttempt = 0;
    clearRetryTimer();
    void syncNow();
  }

  function handleVisibilityChange(): void {
    if (stopped) {
      return;
    }
    if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
      void syncNow();
    }
  }

  function start(): void {
    if (started) {
      return;
    }
    started = true;
    stopped = false;

    if (typeof window !== 'undefined') {
      window.addEventListener('online', handleOnline);
    }
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityChange);
    }
    if (subscribeRealtime) {
      realtimeUnsub = subscribeRealtime(handleRealtimeChange);
    }

    periodicTimer = setInterval(() => {
      if (stopped) {
        return;
      }
      if (
        typeof document !== 'undefined' &&
        document.visibilityState !== 'visible'
      ) {
        return;
      }
      // Pause background polling on error: NETWORK uses backoff retry, others require an explicit trigger.
      if (statusStore.get().state === 'error') {
        return;
      }
      void syncNow();
    }, PERIODIC_SYNC_INTERVAL_MS);

    void syncNow();
  }

  function stop(): void {
    started = false;
    stopped = true;

    if (writeTimer !== null) {
      clearTimeout(writeTimer);
      writeTimer = null;
    }
    if (realtimeTimer !== null) {
      clearTimeout(realtimeTimer);
      realtimeTimer = null;
    }
    clearRetryTimer();
    if (periodicTimer !== null) {
      clearInterval(periodicTimer);
      periodicTimer = null;
    }
    if (typeof window !== 'undefined') {
      window.removeEventListener('online', handleOnline);
    }
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    }
    if (realtimeUnsub !== null) {
      const unsub = realtimeUnsub;
      realtimeUnsub = null;
      unsub();
    }
  }

  return {
    start,
    stop,
    syncNow,
    notifyLocalWrite,
    getStatus: statusStore.get,
  };
}

export function createSupabaseRealtimeSubscriber(
  client: SupabaseClient,
  householdId: string,
): (onChange: () => void) => () => void {
  return (onChange) => {
    const channel = client.channel(`household:${householdId}`);

    for (const table of SYNCED_TABLES) {
      channel.on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table,
          filter: `household_id=eq.${householdId}`,
        },
        () => {
          onChange();
        },
      );
    }

    channel.subscribe();

    return () => {
      void client.removeChannel(channel);
    };
  };
}
