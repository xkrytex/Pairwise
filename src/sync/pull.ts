import type { AppDatabase } from '../db/database';
import { receive, type HlcState } from './hlc';
import { getDeviceId } from './local-write';
import { SYNCED_TABLES, type RowFor, type SyncedTable } from './tables';
import type { SyncTransport } from './transport';

// Must stay aligned with local-write.ts so pulled HLCs advance the shared clock state.
const HLC_STATE_KEY = 'hlcState';

function isHlcState(value: unknown): value is HlcState {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.wallMs === 'number' &&
    typeof candidate.counter === 'number' &&
    typeof candidate.nodeId === 'string'
  );
}

async function applyPulledPage(
  db: AppDatabase,
  table: SyncedTable,
  page: RowFor<SyncedTable>[],
  nowMs: number,
): Promise<number> {
  const targetTable = db.table<RowFor<SyncedTable>, string>(table);

  return db.transaction(
    'rw',
    [targetTable, db.outbox, db.syncState, db.meta],
    async () => {
      const uniqueIds = Array.from(new Set(page.map((row) => row.id)));
      const pendingEntries = await db.outbox
        .where('[table+rowId]')
        .anyOf(uniqueIds.map((id) => [table, id]))
        .toArray();
      const dirtyIds = new Set(pendingEntries.map((entry) => entry.rowId));

      const localById = new Map<string, RowFor<SyncedTable>>();
      if (dirtyIds.size > 0) {
        const dirtyIdList = Array.from(dirtyIds);
        const localRows = await targetTable.bulkGet(dirtyIdList);
        for (let i = 0; i < dirtyIdList.length; i += 1) {
          const local = localRows[i];
          if (local) {
            localById.set(dirtyIdList[i], local);
          }
        }
      }

      const rowsToWrite: RowFor<SyncedTable>[] = [];
      let maxRemoteHlc = page[0].hlc;
      let maxServerSeq = page[0].server_seq;

      for (const remote of page) {
        if (remote.hlc > maxRemoteHlc) {
          maxRemoteHlc = remote.hlc;
        }
        if (remote.server_seq > maxServerSeq) {
          maxServerSeq = remote.server_seq;
        }

        const inOutbox = dirtyIds.has(remote.id);
        const local = localById.get(remote.id);

        if (!inOutbox || !local || remote.hlc >= local.hlc) {
          rowsToWrite.push(remote);
          if (inOutbox) {
            localById.set(remote.id, remote);
          }
        }
      }

      if (rowsToWrite.length > 0) {
        await targetTable.bulkPut(rowsToWrite);
      }

      const nodeId = await getDeviceId(db);
      const metaHlc = await db.meta.get(HLC_STATE_KEY);
      const currentState: HlcState = isHlcState(metaHlc?.value)
        ? metaHlc.value
        : { wallMs: 0, counter: 0, nodeId };

      const nextState = receive(currentState, maxRemoteHlc, nowMs);
      await db.meta.put({ key: HLC_STATE_KEY, value: nextState });
      await db.syncState.put({ table, cursor: maxServerSeq });

      return maxServerSeq;
    },
  );
}

export async function pullChanges(
  db: AppDatabase,
  transport: SyncTransport,
  pageSize = 500,
  nowMs = Date.now(),
): Promise<{ received: number }> {
  if (!Number.isInteger(pageSize) || pageSize <= 0) {
    throw new RangeError('pageSize must be a positive integer');
  }

  let received = 0;

  for (const table of SYNCED_TABLES) {
    let cursor = (await db.syncState.get(table))?.cursor ?? 0;

    while (true) {
      const page = (await transport.fetchChanges(
        table,
        cursor,
        pageSize,
      )) as RowFor<SyncedTable>[];

      if (page.length === 0) {
        break;
      }

      const nextCursor = await applyPulledPage(db, table, page, nowMs);
      received += page.length;

      if (page.length < pageSize || nextCursor <= cursor) {
        break;
      }
      cursor = nextCursor;
    }
  }

  return { received };
}
