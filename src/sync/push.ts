import type { AppDatabase } from '../db/database';
import { SYNCED_TABLES, type RowFor, type SyncedTable } from './tables';
import type { SyncTransport } from './transport';

function stripServerColumns<T extends SyncedTable>(
  row: RowFor<T>,
): Omit<RowFor<T>, 'updated_by' | 'server_seq'> {
  const copy: Record<string, unknown> = { ...row };
  delete copy.updated_by;
  delete copy.server_seq;
  return copy as Omit<RowFor<T>, 'updated_by' | 'server_seq'>;
}

export async function pushPending(
  db: AppDatabase,
  transport: SyncTransport,
  batchSize = 200,
): Promise<{ sent: number }> {
  if (!Number.isInteger(batchSize) || batchSize <= 0) {
    throw new RangeError('batchSize must be a positive integer');
  }

  // Snapshot the outbox before pushing so concurrent writes during flight stay queued.
  const snapshot = await db.outbox.orderBy('seq').toArray();
  if (snapshot.length === 0) {
    return { sent: 0 };
  }

  let sent = 0;

  for (const table of SYNCED_TABLES) {
    const seqsByRowId = new Map<string, number[]>();
    for (const entry of snapshot) {
      if (entry.table !== table || entry.seq === undefined) {
        continue;
      }
      const seqs = seqsByRowId.get(entry.rowId);
      if (seqs) {
        seqs.push(entry.seq);
      } else {
        seqsByRowId.set(entry.rowId, [entry.seq]);
      }
    }

    if (seqsByRowId.size === 0) {
      continue;
    }

    const uniqueIds = Array.from(seqsByRowId.keys());
    const tableRef = db.table<RowFor<typeof table>, string>(table);

    for (let i = 0; i < uniqueIds.length; i += batchSize) {
      const chunkIds = uniqueIds.slice(i, i + batchSize);
      const rows = await tableRef.bulkGet(chunkIds);

      const payloadRows: Omit<RowFor<typeof table>, 'updated_by' | 'server_seq'>[] =
        [];
      const chunkSeqs: number[] = [];

      for (let j = 0; j < chunkIds.length; j += 1) {
        const row = rows[j];
        const seqs = seqsByRowId.get(chunkIds[j]) ?? [];
        chunkSeqs.push(...seqs);
        if (row) {
          payloadRows.push(stripServerColumns(row));
        }
      }

      if (payloadRows.length > 0) {
        await transport.applyChanges(table, payloadRows);
        sent += payloadRows.length;
      }

      if (chunkSeqs.length > 0) {
        await db.outbox.bulkDelete(chunkSeqs);
      }
    }
  }

  return { sent };
}
