import { useEffect, useState } from 'react';
import {
  requestPersistentStorage,
  type PersistentStorageStatus,
} from '../lib/storage';
import {
  syncErrorMessage,
  useSyncStatus,
  type SyncStatus,
} from '../sync/status';

function formatStatusLabel(status: SyncStatus): string {
  switch (status.state) {
    case 'local':
      return 'Tersimpan di perangkat';
    case 'syncing':
      return 'Mengirim…';
    case 'synced':
      return 'Tersinkron';
    case 'error':
      return status.error ? syncErrorMessage(status.error) : 'Sinkronisasi gagal.';
  }
}

export function SyncBadge() {
  const status = useSyncStatus();
  const [storageStatus, setStorageStatus] =
    useState<PersistentStorageStatus | null>(null);

  useEffect(() => {
    let active = true;
    void requestPersistentStorage().then((result) => {
      if (active) {
        setStorageStatus(result);
      }
    });
    return () => {
      active = false;
    };
  }, []);

  return (
    <section aria-label="Status sinkronisasi">
      <h2>Status Sinkronisasi</h2>
      <p>
        Status: <span>{formatStatusLabel(status)}</span>
      </p>
      {status.pending > 0 ? <p>Catatan tertunda: {status.pending}</p> : null}
      <p>
        Penyimpanan persisten: <span>{storageStatus ?? 'memeriksa'}</span>
      </p>
    </section>
  );
}
