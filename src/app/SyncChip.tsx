import { formatTime } from '../lib/dates';
import {
  syncStatusStore,
  useSyncStatus,
  type SyncStatusStore,
} from '../sync/status';
import { cx } from '../ui/primitives/cx';
import { useConnection } from './connection';

export type SyncChipProps = {
  timeZone?: string;
  store?: SyncStatusStore;
};

function safeFormatTime(iso: string, timeZone: string): string | null {
  try {
    return formatTime(iso, timeZone);
  } catch {
    return null;
  }
}

export function SyncChip({
  timeZone = 'Asia/Jakarta',
  store = syncStatusStore,
}: SyncChipProps) {
  const connection = useConnection(store);
  const status = useSyncStatus(store);

  let modifier: 'off' | 'paused' | null = null;
  let label: string;

  if (connection === 'offline') {
    modifier = 'off';
    label =
      status.pending > 0 ? `Offline, ${status.pending} menunggu` : 'Offline';
  } else if (connection === 'stalled') {
    modifier = 'paused';
    label = 'Belum tersinkron';
  } else {
    const formatted =
      status.lastSyncedAt !== null
        ? safeFormatTime(status.lastSyncedAt, timeZone)
        : null;
    label = formatted ? `Tersinkron ${formatted}` : 'Belum tersinkron';
  }

  return (
    <span className={cx('sync', modifier)} aria-live="polite">
      <i aria-hidden="true" />
      {label}
    </span>
  );
}
