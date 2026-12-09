import Dexie, { type Table, type Transaction } from 'dexie';
import type { AppDatabase } from '../db/database';
import { formatHlc, tick, type HlcState } from './hlc';
import type {
  RecurringRuleRow,
  RowFor,
  SyncedTable,
  TransactionRow,
} from './tables';

const DEVICE_ID_KEY = 'deviceId';
const HLC_STATE_KEY = 'hlcState';

type BaseWriteInput<T extends SyncedTable> = Omit<
  RowFor<T>,
  'hlc' | 'updated_by' | 'server_seq'
>;

type OptionalTransactionPlanFields = {
  splits?: TransactionRow['splits'];
  goal_id?: TransactionRow['goal_id'];
  rule_id?: TransactionRow['rule_id'];
  debt_id?: TransactionRow['debt_id'];
};

type OptionalRuleLoanFields = {
  loan_principal?: RecurringRuleRow['loan_principal'];
  loan_total_count?: RecurringRuleRow['loan_total_count'];
};

export type LocalWriteInput<T extends SyncedTable> = T extends 'transactions'
  ? Omit<
      BaseWriteInput<'transactions'>,
      'splits' | 'goal_id' | 'rule_id' | 'debt_id'
    > &
      OptionalTransactionPlanFields
  : T extends 'recurring_rules'
    ? Omit<
        BaseWriteInput<'recurring_rules'>,
        'loan_principal' | 'loan_total_count'
      > &
        OptionalRuleLoanFields
    : BaseWriteInput<T>;

function syncedTable<T extends SyncedTable>(
  db: AppDatabase,
  table: T,
): Table<RowFor<T>, string> {
  return db.table<RowFor<T>, string>(table);
}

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

async function ensureDeviceId(db: AppDatabase): Promise<string> {
  const existing = await db.meta.get(DEVICE_ID_KEY);
  if (existing && typeof existing.value === 'string') {
    return existing.value;
  }
  const id = crypto.randomUUID().replace(/-/g, '').toLowerCase();
  await db.meta.put({ key: DEVICE_ID_KEY, value: id });
  return id;
}

export async function getDeviceId(db: AppDatabase): Promise<string> {
  // Reuse the active transaction when called inside writeLocal; serialize concurrent standalone calls otherwise.
  if (Dexie.currentTransaction) {
    return ensureDeviceId(db);
  }
  return db.transaction('rw', db.meta, () => ensureDeviceId(db));
}

async function writeRowInTx<T extends SyncedTable>(
  db: AppDatabase,
  targetTable: Table<RowFor<T>, string>,
  table: T,
  row: LocalWriteInput<T> | RowFor<T>,
  nowMs: number,
  existingRow?: RowFor<T>,
): Promise<RowFor<T>> {
  const nodeId = await ensureDeviceId(db);
  const metaHlc = await db.meta.get(HLC_STATE_KEY);
  const currentState: HlcState = isHlcState(metaHlc?.value)
    ? metaHlc.value
    : { wallMs: 0, counter: 0, nodeId };

  const nextState = tick(currentState, nowMs);
  const hlc = formatHlc(nextState);
  await db.meta.put({ key: HLC_STATE_KEY, value: nextState });

  const existing = existingRow ?? (await targetTable.get(row.id));
  // Stamp created_at from the initial HLC wallMs so a pulled ahead-of-clock HLC never flags a new row as edited.
  const createdAt = existing
    ? existing.created_at
    : new Date(nextState.wallMs).toISOString();
  let fullRow: Record<string, unknown> = {
    ...row,
    created_at: createdAt,
    hlc,
    updated_by: existing?.updated_by ?? null,
    server_seq: existing?.server_seq ?? 0,
  };

  if (table === 'transactions') {
    const txInput = row as LocalWriteInput<'transactions'>;
    const existingTx = existing as TransactionRow | undefined;
    fullRow = {
      ...fullRow,
      splits:
        txInput.splits !== undefined
          ? txInput.splits
          : (existingTx?.splits ?? null),
      goal_id:
        txInput.goal_id !== undefined
          ? txInput.goal_id
          : (existingTx?.goal_id ?? null),
      rule_id:
        txInput.rule_id !== undefined
          ? txInput.rule_id
          : (existingTx?.rule_id ?? null),
      debt_id:
        txInput.debt_id !== undefined
          ? txInput.debt_id
          : (existingTx?.debt_id ?? null),
    };
  } else if (table === 'recurring_rules') {
    const ruleInput = row as LocalWriteInput<'recurring_rules'>;
    const existingRule = existing as RecurringRuleRow | undefined;
    fullRow = {
      ...fullRow,
      loan_principal:
        ruleInput.loan_principal !== undefined
          ? ruleInput.loan_principal
          : (existingRule?.loan_principal ?? null),
      loan_total_count:
        ruleInput.loan_total_count !== undefined
          ? ruleInput.loan_total_count
          : (existingRule?.loan_total_count ?? null),
    };
  }

  const typedRow = fullRow as RowFor<T>;
  await targetTable.put(typedRow);
  await db.outbox.add({ table, rowId: row.id });

  return typedRow;
}

function canReuseTransaction(
  db: AppDatabase,
  tx: Transaction | null | undefined,
  requiredTables: readonly string[],
): boolean {
  if (!tx || !tx.active || tx.db !== db || tx.mode !== 'readwrite') {
    return false;
  }
  const activeStores = new Set(tx.storeNames);
  return requiredTables.every((name) => activeStores.has(name));
}

export async function writeLocal<T extends SyncedTable>(
  db: AppDatabase,
  table: T,
  row: LocalWriteInput<T>,
  nowMs = Date.now(),
): Promise<RowFor<T>> {
  const targetTable = syncedTable(db, table);
  if (canReuseTransaction(db, Dexie.currentTransaction, [table, 'outbox', 'meta'])) {
    return writeRowInTx(db, targetTable, table, row, nowMs);
  }
  return db.transaction('rw', [targetTable, db.outbox, db.meta], () =>
    writeRowInTx(db, targetTable, table, row, nowMs),
  );
}

export async function softDelete<T extends SyncedTable>(
  db: AppDatabase,
  table: T,
  id: string,
  nowMs = Date.now(),
): Promise<RowFor<T>> {
  const targetTable = syncedTable(db, table);
  const deletedAt = new Date(nowMs).toISOString();
  const run = async () => {
    const existing = await targetTable.get(id);
    if (!existing) {
      throw new Error(`Row ${id} not found in ${table}`);
    }
    return writeRowInTx(
      db,
      targetTable,
      table,
      { ...existing, deleted_at: deletedAt },
      nowMs,
      existing,
    );
  };
  if (canReuseTransaction(db, Dexie.currentTransaction, [table, 'outbox', 'meta'])) {
    return run();
  }
  return db.transaction('rw', [targetTable, db.outbox, db.meta], run);
}

export async function pendingCount(db: AppDatabase): Promise<number> {
  return db.outbox.count();
}
