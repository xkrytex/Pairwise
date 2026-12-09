import { useSyncExternalStore } from 'react';
import type { SyncError, SyncErrorCode } from './transport';

export type SyncState = 'local' | 'syncing' | 'synced' | 'error';

export type SyncStatus = {
  state: SyncState;
  pending: number;
  lastSyncedAt: string | null;
  error: SyncError['code'] | null;
  failingSince: string | null;
};

export type SyncStatusStore = {
  get(): SyncStatus;
  subscribe(fn: () => void): () => void;
  set(next: SyncStatus): void;
  update(patch: Partial<SyncStatus>): void;
};

const DEFAULT_STATUS: SyncStatus = {
  state: 'local',
  pending: 0,
  lastSyncedAt: null,
  error: null,
  failingSince: null,
};

function isSameStatus(a: SyncStatus, b: SyncStatus): boolean {
  return (
    a.state === b.state &&
    a.pending === b.pending &&
    a.lastSyncedAt === b.lastSyncedAt &&
    a.error === b.error &&
    a.failingSince === b.failingSince
  );
}

export function createSyncStatusStore(
  initial: SyncStatus = DEFAULT_STATUS,
): SyncStatusStore {
  let current: SyncStatus = { ...initial };
  const listeners = new Set<() => void>();

  const get = (): SyncStatus => current;

  const subscribe = (fn: () => void): (() => void) => {
    listeners.add(fn);
    return () => {
      listeners.delete(fn);
    };
  };

  const set = (next: SyncStatus): void => {
    if (isSameStatus(current, next)) {
      return;
    }
    current = { ...next };
    for (const listener of Array.from(listeners)) {
      listener();
    }
  };

  const update = (patch: Partial<SyncStatus>): void => {
    set({ ...current, ...patch });
  };

  return { get, subscribe, set, update };
}

export const syncStatusStore: SyncStatusStore = createSyncStatusStore();

export function useSyncStatus(
  store: SyncStatusStore = syncStatusStore,
): SyncStatus {
  return useSyncExternalStore(store.subscribe, store.get, store.get);
}

const SYNC_ERROR_MESSAGES: Record<SyncErrorCode, string> = {
  CLOCK_AHEAD:
    'Jam di perangkat ini tidak sesuai. Periksa pengaturan tanggal dan jam.',
  NOT_MEMBER:
    'Akun ini tidak lagi terdaftar di rumah tangga. Hubungi admin.',
  NETWORK: 'Belum tersambung. Catatan tetap tersimpan di perangkat.',
  UNKNOWN_TABLE:
    'Terjadi ketidaksesuaian data saat sinkronisasi. Muat ulang aplikasi.',
  UNKNOWN: 'Gagal menyinkronkan data. Coba lagi beberapa saat lagi.',
};

export function syncErrorMessage(code: SyncError['code']): string {
  return SYNC_ERROR_MESSAGES[code] ?? SYNC_ERROR_MESSAGES.UNKNOWN;
}
