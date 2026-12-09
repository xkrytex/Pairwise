import { notifySyncWrite } from '../auth/session';
import type { AppDatabase } from '../db/database';
import type { LocalDate } from '../lib/dates';
import { debtRemaining } from '../lib/debts';
import { formatRupiah } from '../lib/money';
import { writeLocal } from '../sync/local-write';
import type { DebtDirection, DebtRow } from '../sync/tables';

export async function createDebt(
  db: AppDatabase,
  householdId: string,
  args: {
    direction: DebtDirection;
    name: string;
    amount: bigint;
    walletId: string;
    promise: string | null;
    paidBy: string;
    occurredOn: LocalDate;
  },
): Promise<DebtRow> {
  const trimmedName = args.name.trim();
  if (trimmedName.length === 0 || trimmedName.length > 60) {
    throw new Error('Debt name must be between 1 and 60 characters.');
  }
  if (args.amount <= 0n) {
    throw new RangeError('Debt amount must be positive.');
  }

  const trimmedPromise = args.promise?.trim() ?? '';
  if (trimmedPromise.length > 200) {
    throw new Error('Debt promise must be at most 200 characters.');
  }

  const nowMs = Date.now();
  let created!: DebtRow;

  await db.transaction(
    'rw',
    [db.debts, db.transactions, db.outbox, db.meta],
    async () => {
      const existingDebts = await db.debts
        .where('household_id')
        .equals(householdId)
        .toArray();
      const sortOrder =
        existingDebts.reduce((max, row) => Math.max(max, row.sort_order), -1) +
        1;

      created = await writeLocal(
        db,
        'debts',
        {
          id: crypto.randomUUID(),
          household_id: householdId,
          name: trimmedName,
          direction: args.direction,
          promise: trimmedPromise.length > 0 ? trimmedPromise : null,
          sort_order: sortOrder,
          deleted_at: null,
          created_at: new Date(nowMs).toISOString(),
        },
        nowMs,
      );

      const signedAmount =
        args.direction === 'owe' ? args.amount : -args.amount;
      const note =
        args.direction === 'owe'
          ? `Pinjam dari ${trimmedName}`
          : `Dipinjamkan ke ${trimmedName}`;

      await writeLocal(
        db,
        'transactions',
        {
          id: crypto.randomUUID(),
          household_id: householdId,
          kind: 'adjustment',
          occurred_on: args.occurredOn,
          wallet_id: args.walletId,
          to_wallet_id: null,
          amount: signedAmount.toString(),
          category_id: null,
          paid_by: args.paidBy,
          note,
          tags: [],
          parent_id: null,
          splits: null,
          goal_id: null,
          rule_id: null,
          debt_id: created.id,
          deleted_at: null,
          created_at: new Date(nowMs).toISOString(),
        },
        nowMs,
      );
    },
  );

  notifySyncWrite();
  return created;
}

export async function payDebt(
  db: AppDatabase,
  householdId: string,
  args: {
    debt: DebtRow;
    amount: bigint;
    walletId: string;
    paidBy: string;
    occurredOn: LocalDate;
  },
): Promise<{ remaining: bigint }> {
  if (args.amount <= 0n) {
    throw new RangeError('Debt payment amount must be positive.');
  }

  const nowMs = Date.now();
  let remaining = 0n;

  await db.transaction(
    'rw',
    [db.transactions, db.outbox, db.meta],
    async () => {
      const txs = await db.transactions
        .where('household_id')
        .equals(householdId)
        .filter((tx) => tx.deleted_at === null && tx.debt_id === args.debt.id)
        .toArray();

      const currentRemaining = debtRemaining(args.debt, txs);
      if (args.amount > currentRemaining) {
        throw new RangeError(
          `Lebih besar dari sisa ${formatRupiah(currentRemaining)}.`,
        );
      }

      const signedAmount =
        args.debt.direction === 'owe' ? -args.amount : args.amount;
      const note =
        args.debt.direction === 'owe'
          ? `Bayar utang ke ${args.debt.name}`
          : `Terima dari ${args.debt.name}`;

      await writeLocal(
        db,
        'transactions',
        {
          id: crypto.randomUUID(),
          household_id: householdId,
          kind: 'adjustment',
          occurred_on: args.occurredOn,
          wallet_id: args.walletId,
          to_wallet_id: null,
          amount: signedAmount.toString(),
          category_id: null,
          paid_by: args.paidBy,
          note,
          tags: [],
          parent_id: null,
          splits: null,
          goal_id: null,
          rule_id: null,
          debt_id: args.debt.id,
          deleted_at: null,
          created_at: new Date(nowMs).toISOString(),
        },
        nowMs,
      );

      remaining = currentRemaining - args.amount;
    },
  );

  notifySyncWrite();
  return { remaining };
}
