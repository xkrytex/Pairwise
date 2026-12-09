import Dexie, { type Table } from 'dexie';
import type {
  BudgetRow,
  CategoryRow,
  DebtRow,
  GoalRow,
  PeriodCloseRow,
  RecurringRuleRow,
  SyncedTable,
  TransactionRow,
  WalletRow,
} from '../sync/tables';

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
  goals!: Table<GoalRow, string>;
  recurring_rules!: Table<RecurringRuleRow, string>;
  debts!: Table<DebtRow, string>;
  transactions!: Table<TransactionRow, string>;
  budgets!: Table<BudgetRow, string>;
  period_closes!: Table<PeriodCloseRow, string>;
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

    this.version(2)
      .stores({
        wallets: 'id, household_id, deleted_at',
        categories: 'id, household_id, deleted_at',
        goals: 'id, household_id, deleted_at',
        recurring_rules: 'id, household_id, deleted_at',
        transactions:
          'id, household_id, occurred_on, wallet_id, category_id, rule_id, deleted_at',
        budgets: 'id, household_id, deleted_at',
        period_closes: 'id, household_id, deleted_at',
        outbox: '++seq, [table+rowId], table',
        syncState: 'table',
        meta: 'key',
      })
      .upgrade(async (tx) => {
        await tx
          .table<Record<string, unknown>, string>('transactions')
          .toCollection()
          .modify((row) => {
            if (row.splits === undefined) {
              row.splits = null;
            }
            if (row.goal_id === undefined) {
              row.goal_id = null;
            }
            if (row.rule_id === undefined) {
              row.rule_id = null;
            }
          });
      });

    this.version(3)
      .stores({
        wallets: 'id, household_id, deleted_at',
        categories: 'id, household_id, deleted_at',
        goals: 'id, household_id, deleted_at',
        recurring_rules: 'id, household_id, deleted_at',
        debts: 'id, household_id, deleted_at',
        transactions:
          'id, household_id, occurred_on, wallet_id, category_id, rule_id, debt_id, deleted_at',
        budgets: 'id, household_id, deleted_at',
        period_closes: 'id, household_id, deleted_at',
        outbox: '++seq, [table+rowId], table',
        syncState: 'table',
        meta: 'key',
      })
      .upgrade(async (tx) => {
        await tx
          .table<Record<string, unknown>, string>('transactions')
          .toCollection()
          .modify((row) => {
            if (row.debt_id === undefined) {
              row.debt_id = null;
            }
          });
        await tx
          .table<Record<string, unknown>, string>('recurring_rules')
          .toCollection()
          .modify((row) => {
            if (row.loan_principal === undefined) {
              row.loan_principal = null;
            }
            if (row.loan_total_count === undefined) {
              row.loan_total_count = null;
            }
          });
      });
  }
}

export function createDatabase(name = 'keuangan'): AppDatabase {
  return new AppDatabase(name);
}
