import Dexie from 'dexie';
import { notifySyncWrite } from '../auth/session';
import type { AppDatabase } from '../db/database';
import { addDays, type LocalDate } from '../lib/dates';
import { isDailyWallet, sortWallets, walletBalance } from '../lib/ledger';
import type { Period } from '../lib/period';
import { splitToGoals } from '../lib/savings';
import { remapCategory } from '../lib/splits';
import { softDelete, writeLocal } from '../sync/local-write';
import {
  toAmount,
  type BudgetRow,
  type GoalRow,
  type RecurringRuleRow,
  type TransactionRow,
  type WalletRow,
} from '../sync/tables';

export type SaveRuleInput = {
  id?: string;
  name: string;
  amount: bigint;
  dayOfMonth: number;
  walletId: string | null;
  isSubscription: boolean;
  remainingCount: number | null;
  loanPrincipal?: bigint | null;
  loanTotalCount?: number | null;
  categoryId?: string | null;
  sortOrder?: number;
};

function compareOldest<T extends { created_at: string; id: string }>(
  a: T,
  b: T,
): number {
  if (a.created_at !== b.created_at) {
    return a.created_at < b.created_at ? -1 : 1;
  }
  if (a.id !== b.id) {
    return a.id < b.id ? -1 : 1;
  }
  return 0;
}

function canReuseStores(
  db: AppDatabase,
  requiredStores: readonly string[],
): boolean {
  const tx = Dexie.currentTransaction;
  if (!tx || !tx.active || tx.db !== db || tx.mode !== 'readwrite') {
    return false;
  }
  const activeStores = new Set(tx.storeNames);
  return requiredStores.every((store) => activeStores.has(store));
}

export async function setBudget(
  db: AppDatabase,
  householdId: string,
  categoryId: string,
  period: Period,
  amount: bigint,
): Promise<void> {
  if (amount < 0n) {
    throw new RangeError('Budget amount cannot be negative.');
  }

  const nowMs = Date.now();
  await db.transaction(
    'rw',
    [db.budgets, db.outbox, db.meta],
    async () => {
      const existingRows = await db.budgets
        .where('household_id')
        .equals(householdId)
        .filter(
          (row) =>
            row.deleted_at === null &&
            row.category_id === categoryId &&
            row.period_start === period.start,
        )
        .toArray();

      let target: BudgetRow | null = null;
      for (const row of existingRows) {
        if (
          target === null ||
          row.hlc > target.hlc ||
          (row.hlc === target.hlc && row.id > target.id)
        ) {
          target = row;
        }
      }

      if (target) {
        await writeLocal(
          db,
          'budgets',
          {
            ...target,
            amount: amount.toString(),
          },
          nowMs,
        );
      } else {
        await writeLocal(
          db,
          'budgets',
          {
            id: crypto.randomUUID(),
            household_id: householdId,
            category_id: categoryId,
            period_start: period.start,
            amount: amount.toString(),
            deleted_at: null,
            created_at: new Date(nowMs).toISOString(),
          },
          nowMs,
        );
      }
    },
  );

  notifySyncWrite();
}

export async function saveRule(
  db: AppDatabase,
  householdId: string,
  input: SaveRuleInput,
): Promise<RecurringRuleRow> {
  const trimmedName = input.name.trim();
  if (trimmedName.length === 0 || trimmedName.length > 60) {
    throw new Error('Rule name must be between 1 and 60 characters.');
  }
  if (input.amount <= 0n) {
    throw new RangeError('Rule amount must be positive.');
  }
  if (
    !Number.isInteger(input.dayOfMonth) ||
    input.dayOfMonth < 1 ||
    input.dayOfMonth > 31
  ) {
    throw new RangeError('dayOfMonth must be an integer between 1 and 31.');
  }
  if (
    input.remainingCount !== null &&
    (!Number.isInteger(input.remainingCount) || input.remainingCount < 0)
  ) {
    throw new RangeError(
      'remainingCount must be null or a non-negative integer.',
    );
  }

  const nowMs = Date.now();
  let saved!: RecurringRuleRow;

  await db.transaction(
    'rw',
    [db.recurring_rules, db.outbox, db.meta],
    async () => {
      const existing = input.id
        ? await db.recurring_rules.get(input.id)
        : undefined;

      const loanPrincipal =
        input.loanPrincipal !== undefined
          ? input.loanPrincipal
          : existing?.loan_principal !== null &&
              existing?.loan_principal !== undefined
            ? toAmount(existing.loan_principal)
            : null;
      const loanTotalCount =
        input.loanTotalCount !== undefined
          ? input.loanTotalCount
          : (existing?.loan_total_count ?? null);

      const hasPrincipal = loanPrincipal !== null;
      const hasTotalCount = loanTotalCount !== null;
      if (hasPrincipal !== hasTotalCount) {
        throw new RangeError(
          'loanPrincipal and loanTotalCount must both be set or both be null.',
        );
      }
      if (hasPrincipal && hasTotalCount) {
        if (input.remainingCount === null) {
          throw new RangeError(
            'Loan details require remainingCount to be set.',
          );
        }
        if (loanPrincipal <= 0n) {
          throw new RangeError('loanPrincipal must be positive.');
        }
        if (
          !Number.isInteger(loanTotalCount) ||
          loanTotalCount < 1 ||
          loanTotalCount > 600
        ) {
          throw new RangeError(
            'loanTotalCount must be an integer between 1 and 600.',
          );
        }
        if (loanTotalCount < input.remainingCount) {
          throw new RangeError(
            'loanTotalCount cannot be less than remainingCount.',
          );
        }
      }

      let sortOrder = input.sortOrder;
      if (sortOrder === undefined) {
        if (existing) {
          sortOrder = existing.sort_order;
        } else {
          const allRules = await db.recurring_rules
            .where('household_id')
            .equals(householdId)
            .toArray();
          sortOrder =
            allRules.reduce(
              (max, row) => Math.max(max, row.sort_order),
              -1,
            ) + 1;
        }
      }

      saved = await writeLocal(
        db,
        'recurring_rules',
        {
          id: input.id ?? crypto.randomUUID(),
          household_id: householdId,
          name: trimmedName,
          amount: input.amount.toString(),
          day_of_month: input.dayOfMonth,
          wallet_id: input.walletId,
          category_id:
            input.categoryId !== undefined
              ? input.categoryId
              : (existing?.category_id ?? null),
          is_subscription: input.isSubscription,
          remaining_count: input.remainingCount,
          loan_principal:
            loanPrincipal !== null ? loanPrincipal.toString() : null,
          loan_total_count: loanTotalCount,
          sort_order: sortOrder,
          deleted_at: null,
          created_at: existing?.created_at ?? new Date(nowMs).toISOString(),
        },
        nowMs,
      );
    },
  );

  notifySyncWrite();
  return saved;
}

export async function deleteRule(db: AppDatabase, id: string): Promise<void> {
  await softDelete(db, 'recurring_rules', id);
  notifySyncWrite();
}

export async function payBill(
  db: AppDatabase,
  householdId: string,
  args: {
    rule: RecurringRuleRow;
    amount: bigint;
    walletId: string;
    occurredOn: LocalDate;
    paidBy: string;
  },
): Promise<{ tx: TransactionRow; remaining: number | null }> {
  if (args.amount <= 0n) {
    throw new RangeError('Bill payment amount must be positive.');
  }

  const nowMs = Date.now();
  let createdTx!: TransactionRow;
  let remaining: number | null = args.rule.remaining_count;

  await db.transaction(
    'rw',
    [db.transactions, db.recurring_rules, db.outbox, db.meta],
    async () => {
      const liveRule = await db.recurring_rules.get(args.rule.id);
      const activeRule = liveRule ?? args.rule;

      createdTx = await writeLocal(
        db,
        'transactions',
        {
          id: crypto.randomUUID(),
          household_id: householdId,
          kind: 'expense',
          occurred_on: args.occurredOn,
          wallet_id: args.walletId,
          to_wallet_id: null,
          amount: args.amount.toString(),
          category_id: activeRule.category_id,
          paid_by: args.paidBy,
          note: activeRule.name,
          tags: [],
          parent_id: null,
          splits: null,
          goal_id: null,
          rule_id: activeRule.id,
          deleted_at: null,
          created_at: new Date(nowMs).toISOString(),
        },
        nowMs,
      );

      if (
        liveRule &&
        liveRule.deleted_at === null &&
        liveRule.remaining_count !== null
      ) {
        remaining = Math.max(0, liveRule.remaining_count - 1);
        await writeLocal(
          db,
          'recurring_rules',
          {
            ...liveRule,
            remaining_count: remaining,
            wallet_id: args.walletId,
          },
          nowMs,
        );
      } else {
        remaining = liveRule
          ? liveRule.remaining_count
          : args.rule.remaining_count;
      }
    },
  );

  notifySyncWrite();
  return { tx: createdTx, remaining };
}

export async function undoBillPayment(
  db: AppDatabase,
  txId: string,
): Promise<void> {
  const nowMs = Date.now();

  await db.transaction(
    'rw',
    [db.transactions, db.recurring_rules, db.outbox, db.meta],
    async () => {
      const tx = await db.transactions.get(txId);
      await softDelete(db, 'transactions', txId, nowMs);

      if (tx && tx.deleted_at === null && tx.rule_id !== null) {
        const rule = await db.recurring_rules.get(tx.rule_id);
        if (
          rule &&
          rule.deleted_at === null &&
          rule.remaining_count !== null
        ) {
          await writeLocal(
            db,
            'recurring_rules',
            {
              ...rule,
              remaining_count: rule.remaining_count + 1,
            },
            nowMs,
          );
        }
      }
    },
  );

  notifySyncWrite();
}

async function ensureSavingsInTx(
  db: AppDatabase,
  householdId: string,
  args: { monthlyContribution: bigint; openingAmount?: bigint },
  nowMs: number,
): Promise<{ wallet: WalletRow; emergency: GoalRow; wrote: boolean }> {
  const openingAmount = args.openingAmount ?? 0n;
  if (args.monthlyContribution < 0n || openingAmount < 0n) {
    throw new RangeError('Savings amounts cannot be negative.');
  }

  let wrote = false;
  const allWallets = await db.wallets
    .where('household_id')
    .equals(householdId)
    .toArray();
  const activeSavingsWallets = allWallets
    .filter((w) => w.deleted_at === null && w.kind === 'savings')
    .sort(compareOldest);

  const allGoals = await db.goals
    .where('household_id')
    .equals(householdId)
    .toArray();
  const activeEmergencyGoals = allGoals
    .filter((g) => g.deleted_at === null && g.kind === 'emergency')
    .sort(compareOldest);

  const hasExtraWallets = activeSavingsWallets.length > 1;
  const hasExtraGoals = activeEmergencyGoals.length > 1;
  const referencedWalletIds = new Set<string>();
  const referencedGoalIds = new Set<string>();

  if (hasExtraWallets || hasExtraGoals) {
    // Check all transactions (active and soft-deleted) so duplicate offline rows with history are never orphaned.
    const txs = await db.transactions
      .where('household_id')
      .equals(householdId)
      .toArray();
    for (const tx of txs) {
      referencedWalletIds.add(tx.wallet_id);
      if (tx.to_wallet_id !== null) {
        referencedWalletIds.add(tx.to_wallet_id);
      }
      if (tx.goal_id !== null) {
        referencedGoalIds.add(tx.goal_id);
      }
    }
  }

  let wallet: WalletRow;
  if (activeSavingsWallets.length === 0) {
    const nextSortOrder =
      allWallets.reduce((max, row) => Math.max(max, row.sort_order), -1) + 1;
    wallet = await writeLocal(
      db,
      'wallets',
      {
        id: crypto.randomUUID(),
        household_id: householdId,
        name: 'Tabungan',
        kind: 'savings',
        owner_user_id: null,
        currency: 'IDR',
        opening_balance: openingAmount.toString(),
        reconciled_on: null,
        sort_order: nextSortOrder,
        deleted_at: null,
        created_at: new Date(nowMs).toISOString(),
      },
      nowMs,
    );
    wrote = true;
  } else {
    wallet = activeSavingsWallets[0];
    for (const extra of activeSavingsWallets.slice(1)) {
      if (!referencedWalletIds.has(extra.id)) {
        await softDelete(db, 'wallets', extra.id, nowMs);
        wrote = true;
      }
    }
  }

  let emergency: GoalRow;
  if (activeEmergencyGoals.length === 0) {
    emergency = await writeLocal(
      db,
      'goals',
      {
        id: crypto.randomUUID(),
        household_id: householdId,
        name: 'Dana darurat',
        kind: 'emergency',
        target_amount: null,
        target_months: 6,
        deadline: null,
        monthly_contribution: args.monthlyContribution.toString(),
        opening_amount: openingAmount.toString(),
        sort_order: 0,
        deleted_at: null,
        created_at: new Date(nowMs).toISOString(),
      },
      nowMs,
    );
    wrote = true;
  } else {
    emergency = activeEmergencyGoals[0];
    for (const extra of activeEmergencyGoals.slice(1)) {
      if (!referencedGoalIds.has(extra.id)) {
        await softDelete(db, 'goals', extra.id, nowMs);
        wrote = true;
      }
    }
  }

  return { wallet, emergency, wrote };
}

export async function ensureSavings(
  db: AppDatabase,
  householdId: string,
  args: { monthlyContribution: bigint; openingAmount?: bigint },
): Promise<{ wallet: WalletRow; emergency: GoalRow }> {
  const nowMs = Date.now();
  const requiredStores = [
    'wallets',
    'goals',
    'transactions',
    'outbox',
    'meta',
  ] as const;

  if (canReuseStores(db, requiredStores)) {
    const { wallet, emergency } = await ensureSavingsInTx(
      db,
      householdId,
      args,
      nowMs,
    );
    return { wallet, emergency };
  }

  let result!: { wallet: WalletRow; emergency: GoalRow; wrote: boolean };
  await db.transaction(
    'rw',
    [db.wallets, db.goals, db.transactions, db.outbox, db.meta],
    async () => {
      result = await ensureSavingsInTx(db, householdId, args, nowMs);
    },
  );

  if (result.wrote) {
    notifySyncWrite();
  }

  return { wallet: result.wallet, emergency: result.emergency };
}

async function saveToGoalsInTx(
  db: AppDatabase,
  householdId: string,
  args: {
    incomeTx: TransactionRow;
    amount: bigint;
    label: string;
    paidBy: string;
    monthlyContribution: bigint;
  },
  nowMs: number,
): Promise<{ parts: Array<{ goal: GoalRow; amount: bigint }>; wrote: boolean }> {
  const ensured = await ensureSavingsInTx(
    db,
    householdId,
    { monthlyContribution: args.monthlyContribution },
    nowMs,
  );
  let wrote = ensured.wrote;

  const activeGoals = await db.goals
    .where('household_id')
    .equals(householdId)
    .filter((goal) => goal.deleted_at === null)
    .toArray();

  const parts = splitToGoals(args.amount, activeGoals);
  const note = `Disisihkan dari ${args.label.trim().toLowerCase()}`;

  for (const part of parts) {
    await writeLocal(
      db,
      'transactions',
      {
        id: crypto.randomUUID(),
        household_id: householdId,
        kind: 'transfer',
        occurred_on: args.incomeTx.occurred_on,
        wallet_id: args.incomeTx.wallet_id,
        to_wallet_id: ensured.wallet.id,
        amount: part.amount.toString(),
        category_id: null,
        paid_by: args.paidBy,
        note,
        tags: [],
        parent_id: args.incomeTx.id,
        splits: null,
        goal_id: part.goal.id,
        rule_id: null,
        deleted_at: null,
        created_at: new Date(nowMs).toISOString(),
      },
      nowMs,
    );
    wrote = true;
  }

  return { parts, wrote };
}

export async function saveToGoals(
  db: AppDatabase,
  householdId: string,
  args: {
    incomeTx: TransactionRow;
    amount: bigint;
    label: string;
    paidBy: string;
    monthlyContribution: bigint;
  },
): Promise<{ parts: Array<{ goal: GoalRow; amount: bigint }> }> {
  const nowMs = Date.now();
  const requiredStores = [
    'wallets',
    'goals',
    'transactions',
    'outbox',
    'meta',
  ] as const;

  if (canReuseStores(db, requiredStores)) {
    const { parts } = await saveToGoalsInTx(db, householdId, args, nowMs);
    return { parts };
  }

  let result!: { parts: Array<{ goal: GoalRow; amount: bigint }>; wrote: boolean };
  await db.transaction(
    'rw',
    [db.wallets, db.goals, db.transactions, db.outbox, db.meta],
    async () => {
      result = await saveToGoalsInTx(db, householdId, args, nowMs);
    },
  );

  if (result.wrote) {
    notifySyncWrite();
  }

  return { parts: result.parts };
}

export type ClosePeriodEarlySalary = {
  amount: bigint;
  walletId: string;
  categoryId: string;
  note: string | null;
  paidBy: string;
};

export async function closePeriod(
  db: AppDatabase,
  householdId: string,
  args: {
    period: Period;
    today: LocalDate;
    early: boolean;
    moveLeftover: boolean;
    paidBy: string;
    monthlyContribution: bigint;
    earlySalary?: ClosePeriodEarlySalary;
  },
): Promise<{
  newStart: LocalDate;
  moved: bigint;
  goalName: string | null;
  salaryTx: TransactionRow | null;
}> {
  if (args.earlySalary && args.earlySalary.amount <= 0n) {
    throw new RangeError('Early salary amount must be positive.');
  }

  const nowMs = Date.now();
  const newStart = args.early ? args.today : args.period.nextPayday;
  const leftoverDate = args.early ? addDays(args.today, -1) : args.today;

  let moved = 0n;
  let emergency: GoalRow | null = null;
  let salaryTx: TransactionRow | null = null;

  await db.transaction(
    'rw',
    [
      db.wallets,
      db.goals,
      db.transactions,
      db.period_closes,
      db.outbox,
      db.meta,
    ],
    async () => {
      if (args.moveLeftover) {
        const [wallets, activeTxs] = await Promise.all([
          db.wallets
            .where('household_id')
            .equals(householdId)
            .filter((w) => w.deleted_at === null)
            .toArray(),
          db.transactions
            .where('household_id')
            .equals(householdId)
            .filter((t) => t.deleted_at === null)
            .toArray(),
        ]);

        const dailyWallets = sortWallets(wallets.filter(isDailyWallet));
        const positiveWallets: Array<{ wallet: WalletRow; balance: bigint }> =
          [];
        for (const wallet of dailyWallets) {
          const balance = walletBalance(wallet, activeTxs);
          if (balance > 0n) {
            positiveWallets.push({ wallet, balance });
          }
        }

        if (positiveWallets.length > 0) {
          const ensured = await ensureSavingsInTx(
            db,
            householdId,
            { monthlyContribution: args.monthlyContribution },
            nowMs,
          );
          emergency = ensured.emergency;

          const note = `Sisa periode ke ${emergency.name}`;
          for (const item of positiveWallets) {
            await writeLocal(
              db,
              'transactions',
              {
                id: crypto.randomUUID(),
                household_id: householdId,
                kind: 'transfer',
                occurred_on: leftoverDate,
                wallet_id: item.wallet.id,
                to_wallet_id: ensured.wallet.id,
                amount: item.balance.toString(),
                category_id: null,
                paid_by: args.paidBy,
                note,
                tags: [],
                parent_id: null,
                splits: null,
                goal_id: emergency.id,
                rule_id: null,
                deleted_at: null,
                created_at: new Date(nowMs).toISOString(),
              },
              nowMs,
            );
            moved += item.balance;
          }
        }
      }

      const movedGoalId = moved > 0n && emergency ? emergency.id : null;
      await writeLocal(
        db,
        'period_closes',
        {
          id: crypto.randomUUID(),
          household_id: householdId,
          period_start: newStart,
          leftover_moved: moved.toString(),
          goal_id: movedGoalId,
          deleted_at: null,
          created_at: new Date(nowMs).toISOString(),
        },
        nowMs,
      );

      if (args.earlySalary) {
        salaryTx = await writeLocal(
          db,
          'transactions',
          {
            id: crypto.randomUUID(),
            household_id: householdId,
            kind: 'income',
            occurred_on: args.today,
            wallet_id: args.earlySalary.walletId,
            to_wallet_id: null,
            amount: args.earlySalary.amount.toString(),
            category_id: args.earlySalary.categoryId,
            paid_by: args.earlySalary.paidBy,
            note: args.earlySalary.note,
            tags: [],
            parent_id: null,
            splits: null,
            goal_id: null,
            rule_id: null,
            deleted_at: null,
            created_at: new Date(nowMs).toISOString(),
          },
          nowMs,
        );
      }
    },
  );

  notifySyncWrite();

  return {
    newStart,
    moved,
    goalName: moved > 0n && emergency ? (emergency as GoalRow).name : null,
    salaryTx,
  };
}

export async function remapAndDeleteCategory(
  db: AppDatabase,
  categoryId: string,
  toId: string | null,
): Promise<number> {
  if (toId !== null && toId === categoryId) {
    throw new Error('Target category must differ from deleted category.');
  }

  const nowMs = Date.now();
  let movedCount = 0;

  await db.transaction(
    'rw',
    [db.categories, db.transactions, db.outbox, db.meta],
    async () => {
      const category = await db.categories.get(categoryId);
      if (!category || category.deleted_at !== null) {
        throw new Error(`Category ${categoryId} not found`);
      }

      const txs = await db.transactions
        .where('household_id')
        .equals(category.household_id)
        .filter((tx) => tx.deleted_at === null)
        .toArray();

      const matching = txs.filter(
        (tx) =>
          tx.category_id === categoryId ||
          (tx.splits !== null &&
            tx.splits.some((part) => part.category_id === categoryId)),
      );

      movedCount = matching.length;
      if (movedCount > 0 && !toId) {
        throw new Error(
          `Cannot delete category ${categoryId} used by ${movedCount} transactions without target category.`,
        );
      }

      for (const tx of matching) {
        const remapped = remapCategory(tx, categoryId, toId!);
        await writeLocal(
          db,
          'transactions',
          {
            ...tx,
            category_id: remapped.category_id,
            splits: remapped.splits,
          },
          nowMs,
        );
      }

      await softDelete(db, 'categories', categoryId, nowMs);
    },
  );

  notifySyncWrite();
  return movedCount;
}
