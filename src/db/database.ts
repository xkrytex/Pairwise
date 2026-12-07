import Dexie, { type Table } from 'dexie';
import type { CategoryRow, SyncedTable, TransactionRow, WalletRow } from '../sync/tables';

export type OutboxEntry = {
  seq?: number;
  table: SyncedTable;
  rowId: string;
};

export type SyncStateRow = {
  table: SyncedTable;
  cursor: number;
};

export type MetaRow = {
  key: string;
  value: unknown;
};

export class AppDatabase extends Dexie {
  wallets!: Table<WalletRow, string>;
  categories!: Table<CategoryRow, string>;
  transactions!: Table<TransactionRow, string>;
  outbox!: Table<OutboxEntry, number>;
  syncState!: Table<SyncStateRow, SyncedTable>;
  meta!: Table<MetaRow, string>;

  constructor(name = 'keuangan') {
    super(name);
    this.version(1).stores({
      wallets: 'id, household_id, deleted_at',
      categories: 'id, household_id, deleted_at',
      transactions: 'id, household_id, deleted_at',
      outbox: '++seq, [table+rowId], table',
      syncState: 'table',
      meta: 'key',
    });
  }
}

export function createDatabase(name = 'keuangan'): AppDatabase {
  return new AppDatabase(name);
}
