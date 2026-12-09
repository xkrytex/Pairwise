import { useEffect, useState } from 'react';
import {
  syncStatusStore,
  useSyncStatus,
  type SyncStatus,
  type SyncStatusStore,
} from '../sync/status';

export type Connection = 'online' | 'offline' | 'stalled';

const STALLED_AFTER_MS = 10 * 60 * 1000;
const RECHECK_INTERVAL_MS = 30 * 1000;

function readNavigatorOnline(): boolean {
  return typeof navigator === 'undefined' ? true : navigator.onLine !== false;
}

export function deriveConnection(
  status: SyncStatus,
  navigatorOnline: boolean,
  nowMs: number,
): Connection {
  if (!navigatorOnline) {
    return 'offline';
  }

  if (status.failingSince !== null) {
    const failedAtMs = Date.parse(status.failingSince);
    if (Number.isFinite(failedAtMs) && nowMs - failedAtMs > STALLED_AFTER_MS) {
      return 'stalled';
    }
  }

  return 'online';
}

export function useConnection(
  store: SyncStatusStore = syncStatusStore,
): Connection {
  const status = useSyncStatus(store);
  const [navigatorOnline, setNavigatorOnline] = useState<boolean>(
    readNavigatorOnline,
  );
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  useEffect(() => {
    const handleConnectivityChange = () => {
      setNavigatorOnline(readNavigatorOnline());
      setNowMs(Date.now());
    };

    window.addEventListener('online', handleConnectivityChange);
    window.addEventListener('offline', handleConnectivityChange);

    const unsubscribeStore = store.subscribe(() => {
      setNowMs(Date.now());
    });

    const intervalId = window.setInterval(() => {
      setNowMs(Date.now());
    }, RECHECK_INTERVAL_MS);

    return () => {
      window.removeEventListener('online', handleConnectivityChange);
      window.removeEventListener('offline', handleConnectivityChange);
      unsubscribeStore();
      window.clearInterval(intervalId);
    };
  }, [store]);

  return deriveConnection(status, navigatorOnline, nowMs);
}
