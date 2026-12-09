import {
  SYNCED_TABLES,
  type RowFor,
  type SyncRow,
  type SyncedTable,
} from '../../src/sync/tables';
import {
  MONEY_COLUMNS_BY_TABLE,
  SyncError,
  type SyncErrorCode,
  type SyncTransport,
} from '../../src/sync/transport';

type FakeTransportOptions = {
  nowMs?: () => number;
  maxClockAheadMs?: number;
  actorId?: string | null;
};

type ApplyCall = {
  table: SyncedTable;
  rows: unknown[];
};

type FetchCall = {
  table: SyncedTable;
  afterSeq: number;
  limit: number;
};

const DEFAULT_MAX_CLOCK_AHEAD_MS = 3_600_000;

function cloneRow<T extends SyncRow>(row: T): T {
  return structuredClone(row);
}

function normalizeServerRow(
  table: SyncedTable,
  row: Record<string, unknown>,
  serverSeq: number,
  actorId: string | null,
): SyncRow {
  const normalized: Record<string, unknown> = {
    ...row,
    server_seq: serverSeq,
    updated_by: row.updated_by ?? actorId,
    deleted_at: row.deleted_at ?? null,
    created_at: row.created_at ?? '2026-12-07T00:00:00.000Z',
  };

  for (const column of MONEY_COLUMNS_BY_TABLE[table]) {
    if (normalized[column] !== undefined && normalized[column] !== null) {
      normalized[column] = String(normalized[column]);
    }
  }

  return normalized as SyncRow;
}

export class FakeTransport implements SyncTransport {
  private readonly tables: Record<SyncedTable, Map<string, SyncRow>> = {
    wallets: new Map(),
    categories: new Map(),
    goals: new Map(),
    recurring_rules: new Map(),
    debts: new Map(),
    transactions: new Map(),
    budgets: new Map(),
    period_closes: new Map(),
  };

  private seq = 0;
  private nextFailure: { code: SyncErrorCode; message: string } | null = null;
  private readonly applyCalls: ApplyCall[] = [];
  private readonly fetchCalls: FetchCall[] = [];
  private readonly options: FakeTransportOptions;

  onBeforeApply?: (table: SyncedTable, rows: unknown[]) => Promise<void> | void;
  onBeforeFetch?: (
    table: SyncedTable,
    afterSeq: number,
    limit: number,
  ) => Promise<void> | void;

  constructor(options: FakeTransportOptions = {}) {
    this.options = options;
  }

  failNext(code: SyncErrorCode, message: string = code): void {
    this.nextFailure = { code, message };
  }

  seed<T extends SyncedTable>(table: T, rows: RowFor<T>[]): RowFor<T>[] {
    const tableMap = this.tables[table];
    const storedRows: RowFor<T>[] = [];

    for (const row of rows) {
      const assignedSeq = row.server_seq > 0 ? row.server_seq : ++this.seq;
      if (assignedSeq > this.seq) {
        this.seq = assignedSeq;
      }
      const copy = cloneRow({ ...row, server_seq: assignedSeq });
      tableMap.set(copy.id, copy);
      storedRows.push(cloneRow(copy));
    }

    return storedRows;
  }

  getRow<T extends SyncedTable>(table: T, id: string): RowFor<T> | undefined {
    const found = this.tables[table].get(id);
    return found ? (cloneRow(found) as RowFor<T>) : undefined;
  }

  getAll<T extends SyncedTable>(table: T): RowFor<T>[] {
    return Array.from(this.tables[table].values()).map(
      (row) => cloneRow(row) as RowFor<T>,
    );
  }

  getApplyCalls(): ReadonlyArray<ApplyCall> {
    return this.applyCalls;
  }

  getFetchCalls(): ReadonlyArray<FetchCall> {
    return this.fetchCalls;
  }

  getLatestSeq(): number {
    return this.seq;
  }

  private consumeFailure(): void {
    if (this.nextFailure) {
      const { code, message } = this.nextFailure;
      this.nextFailure = null;
      throw new SyncError(code, message);
    }
  }

  private assertTable(table: SyncedTable): void {
    if (!SYNCED_TABLES.includes(table)) {
      throw new SyncError('UNKNOWN_TABLE', 'UNKNOWN_TABLE');
    }
  }

  async applyChanges(
    table: SyncedTable,
    rows: unknown[],
  ): Promise<{ applied: string[]; rejected: string[] }> {
    this.consumeFailure();
    this.assertTable(table);

    this.applyCalls.push({ table, rows: structuredClone(rows) });

    if (this.onBeforeApply) {
      await this.onBeforeApply(table, rows);
    }

    const seenIds = new Set<string>();
    const incomingRecords = rows.map((raw) => {
      if (typeof raw !== 'object' || raw === null) {
        throw new SyncError('UNKNOWN', 'Invalid row payload');
      }
      const record = raw as Record<string, unknown>;
      const id = String(record.id);
      if (seenIds.has(id)) {
        throw new SyncError(
          'UNKNOWN',
          `Duplicate row id ${id} in single apply_changes batch`,
        );
      }
      seenIds.add(id);
      return record;
    });

    if (this.options.nowMs) {
      const maxAllowed =
        this.options.nowMs() +
        (this.options.maxClockAheadMs ?? DEFAULT_MAX_CLOCK_AHEAD_MS);
      for (const record of incomingRecords) {
        const hlc = String(record.hlc);
        const wallMs = Number(hlc.slice(0, 15));
        if (wallMs > maxAllowed) {
          throw new SyncError('CLOCK_AHEAD', 'CLOCK_AHEAD');
        }
      }
    }

    const tableMap = this.tables[table];
    const actorId = this.options.actorId ?? null;
    const applied: string[] = [];
    const rejected: string[] = [];

    for (const record of incomingRecords) {
      const id = String(record.id);
      const incomingHlc = String(record.hlc);
      const existing = tableMap.get(id);

      if (!existing || existing.hlc < incomingHlc) {
        const stored = normalizeServerRow(table, record, ++this.seq, actorId);
        tableMap.set(id, stored);
        applied.push(id);
      } else {
        rejected.push(id);
      }
    }

    return { applied, rejected };
  }

  async fetchChanges(
    table: SyncedTable,
    afterSeq: number,
    limit: number,
  ): Promise<SyncRow[]> {
    this.consumeFailure();
    this.assertTable(table);

    this.fetchCalls.push({ table, afterSeq, limit });

    if (this.onBeforeFetch) {
      await this.onBeforeFetch(table, afterSeq, limit);
    }

    return Array.from(this.tables[table].values())
      .filter((row) => row.server_seq > afterSeq)
      .sort((a, b) => a.server_seq - b.server_seq)
      .slice(0, limit)
      .map((row) => cloneRow(row));
  }
}
