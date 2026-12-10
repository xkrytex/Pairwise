import Dexie from 'dexie';
import { notifySyncWrite } from '../auth/session';
import type { AppDatabase } from '../db/database';
import { annualMonthly, nextDeadline } from '../lib/annual';
import type { LocalDate } from '../lib/dates';
import { formatRupiah } from '../lib/money';
import type { YearMonth } from '../lib/months';
import { goalBalance } from '../lib/savings';
import { ensureSavings } from '../plan/store';
import { softDelete, writeLocal } from '../sync/local-write';
import {
  toAmount,
  type GoalRow,
  type TransactionRow,
} from '../sync/tables';

const YEAR_MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

function compareGoals(a: GoalRow, b: GoalRow): number {
  if (a.sort_order !== b.sort_order) {
    return a.sort_order - b.sort_order;
  }
  if (a.created_at !== b.created_at) {
    return a.created_at < b.created_at ? -1 : 1;
  }
  if (a.id !== b.id) {
    return a.id < b.id ? -1 : 1;
  }
  return 0;
}

async function savingsWalletIdSet(
  db: AppDatabase,
  householdId: string,
): Promise<Set<string>> {
  const wallets = await db.wallets
    .where('household_id')
    .equals(householdId)
    .filter((w) => w.deleted_at === null && w.kind === 'savings')
    .toArray();
  return new Set(wallets.map((w) => w.id));
}

async function moveAndDeleteGoalInTx(
  db: AppDatabase,
  goal: GoalRow,
  moveTo: GoalRow | null,
  activeTxs: TransactionRow[],
  balance: bigint,
  nowMs: number,
): Promise<void> {
  if (balance > 0n) {
    if (!moveTo || moveTo.id === goal.id || moveTo.deleted_at !== null) {
      throw new Error(
        `Cannot delete goal ${goal.id} with positive balance without a valid target goal.`,
      );
    }

    const matchingTxs = activeTxs.filter((tx) => tx.goal_id === goal.id);
    for (const tx of matchingTxs) {
      await writeLocal(
        db,
        'transactions',
        {
          ...tx,
          goal_id: moveTo.id,
        },
        nowMs,
      );
    }

    const oldOpening = toAmount(goal.opening_amount);
    if (oldOpening > 0n) {
      const nextTargetOpening = toAmount(moveTo.opening_amount) + oldOpening;
      await writeLocal(
        db,
        'goals',
        {
          ...moveTo,
          opening_amount: nextTargetOpening.toString(),
        },
        nowMs,
      );
    }
  }

  await softDelete(db, 'goals', goal.id, nowMs);
}

export async function saveGoal(
  db: AppDatabase,
  householdId: string,
  input: {
    id?: string;
    kind: 'emergency' | 'regular';
    name: string;
    targetAmount?: bigint | null;
    targetMonths?: number | null;
    deadline?: YearMonth | null;
    monthlyContribution: bigint;
  },
): Promise<GoalRow> {
  const trimmedName = input.name.trim();
  if (trimmedName.length === 0 || trimmedName.length > 60) {
    throw new Error('Goal name must be between 1 and 60 characters.');
  }
  if (input.monthlyContribution < 0n) {
    throw new RangeError('monthlyContribution cannot be negative.');
  }

  if (input.kind === 'emergency') {
    const months = input.targetMonths;
    if (
      months === undefined ||
      months === null ||
      !Number.isInteger(months) ||
      months < 1 ||
      months > 24
    ) {
      throw new RangeError('targetMonths must be an integer between 1 and 24.');
    }
    if (
      input.targetAmount !== undefined &&
      input.targetAmount !== null &&
      input.targetAmount <= 0n
    ) {
      throw new RangeError('targetAmount must be positive when provided.');
    }
  } else {
    if (
      input.targetAmount === undefined ||
      input.targetAmount === null ||
      input.targetAmount <= 0n
    ) {
      throw new RangeError('targetAmount must be positive for regular goals.');
    }
    if (
      input.deadline !== undefined &&
      input.deadline !== null &&
      !YEAR_MONTH_RE.test(input.deadline)
    ) {
      throw new RangeError('deadline must match YYYY-MM.');
    }
  }

  const nowMs = Date.now();
  let saved!: GoalRow;

  await db.transaction('rw', [db.goals, db.outbox, db.meta], async () => {
    const existing = input.id ? await db.goals.get(input.id) : undefined;
    let sortOrder: number;
    if (existing) {
      sortOrder = existing.sort_order;
    } else {
      const allGoals = await db.goals
        .where('household_id')
        .equals(householdId)
        .toArray();
      sortOrder =
        allGoals.reduce((max, row) => Math.max(max, row.sort_order), -1) + 1;
    }

    const targetAmount =
      input.targetAmount !== undefined
        ? input.targetAmount !== null
          ? input.targetAmount.toString()
          : null
        : (existing?.target_amount ?? null);
    const targetMonths =
      input.kind === 'emergency' ? (input.targetMonths ?? null) : null;
    const deadline =
      input.kind === 'regular'
        ? input.deadline !== undefined
          ? input.deadline
          : (existing?.deadline ?? null)
        : null;

    saved = await writeLocal(
      db,
      'goals',
      {
        id: input.id ?? crypto.randomUUID(),
        household_id: householdId,
        name: trimmedName,
        kind: input.kind,
        target_amount: targetAmount,
        target_months: targetMonths,
        deadline,
        monthly_contribution: input.monthlyContribution.toString(),
        opening_amount: existing?.opening_amount ?? '0',
        sort_order: sortOrder,
        deleted_at: null,
        created_at: existing?.created_at ?? new Date(nowMs).toISOString(),
      },
      nowMs,
    );
  });

  notifySyncWrite();
  return saved;
}

export async function moveGoalMoney(
  db: AppDatabase,
  householdId: string,
  args: {
    goal: GoalRow;
    amount: bigint;
    walletId: string;
    direction: 'in' | 'out';
    reason: string | null;
    paidBy: string;
    occurredOn: LocalDate;
  },
): Promise<void> {
  if (args.amount <= 0n) {
    throw new RangeError('Transfer amount must be positive.');
  }

  const nowMs = Date.now();

  await db.transaction(
    'rw',
    [db.wallets, db.goals, db.transactions, db.outbox, db.meta],
    async () => {
      const ensured = await ensureSavings(db, householdId, {
        monthlyContribution: 0n,
      });

      const liveGoal = (await db.goals.get(args.goal.id)) ?? args.goal;
      if (args.direction === 'out') {
        const [savingsIds, activeTxs] = await Promise.all([
          savingsWalletIdSet(db, householdId),
          db.transactions
            .where('household_id')
            .equals(householdId)
            .filter((tx) => tx.deleted_at === null)
            .toArray(),
        ]);
        const currentBalance = goalBalance(liveGoal, activeTxs, savingsIds);
        if (args.amount > currentBalance) {
          throw new RangeError(
            `Lebih besar dari saldo ${formatRupiah(currentBalance)}.`,
          );
        }
      }

      const trimmedReason = args.reason?.trim() ?? '';
      const note =
        args.direction === 'in'
          ? `Sisihkan ke ${liveGoal.name}`
          : trimmedReason.length > 0
            ? `Ambil ${liveGoal.name}: ${trimmedReason}`
            : `Ambil ${liveGoal.name}`;

      await writeLocal(
        db,
        'transactions',
        {
          id: crypto.randomUUID(),
          household_id: householdId,
          kind: 'transfer',
          occurred_on: args.occurredOn,
          wallet_id: args.direction === 'in' ? args.walletId : ensured.wallet.id,
          to_wallet_id:
            args.direction === 'in' ? ensured.wallet.id : args.walletId,
          amount: args.amount.toString(),
          category_id: null,
          paid_by: args.paidBy,
          note,
          tags: [],
          parent_id: null,
          splits: null,
          goal_id: liveGoal.id,
          rule_id: null,
          debt_id: null,
          deleted_at: null,
          created_at: new Date(nowMs).toISOString(),
        },
        nowMs,
      );
    },
  );

  notifySyncWrite();
}

export async function deleteGoal(
  db: AppDatabase,
  goalId: string,
  moveToId: string | null,
): Promise<void> {
  const nowMs = Date.now();

  await db.transaction(
    'rw',
    [db.wallets, db.goals, db.transactions, db.outbox, db.meta],
    async () => {
      const goal = await db.goals.get(goalId);
      if (!goal || goal.deleted_at !== null) {
        throw new Error(`Goal ${goalId} not found.`);
      }

      const [savingsIds, activeTxs] = await Promise.all([
        savingsWalletIdSet(db, goal.household_id),
        db.transactions
          .where('household_id')
          .equals(goal.household_id)
          .filter((tx) => tx.deleted_at === null)
          .toArray(),
      ]);

      const balance = goalBalance(goal, activeTxs, savingsIds);
      const moveTo = moveToId ? ((await db.goals.get(moveToId)) ?? null) : null;
      await moveAndDeleteGoalInTx(db, goal, moveTo, activeTxs, balance, nowMs);
    },
  );

  notifySyncWrite();
}

export async function saveAnnual(
  db: AppDatabase,
  householdId: string,
  input: {
    id?: string;
    name: string;
    amount: bigint;
    deadline: YearMonth;
    collected: bigint;
  },
): Promise<GoalRow> {
  const trimmedName = input.name.trim();
  if (trimmedName.length === 0 || trimmedName.length > 60) {
    throw new Error('Annual cost name must be between 1 and 60 characters.');
  }
  if (input.amount <= 0n) {
    throw new RangeError('Annual cost amount must be positive.');
  }
  if (!YEAR_MONTH_RE.test(input.deadline)) {
    throw new RangeError('deadline must match YYYY-MM.');
  }
  if (input.collected < 0n || input.collected > input.amount) {
    throw new RangeError('collected must be between 0 and amount.');
  }

  const nowMs = Date.now();
  let saved!: GoalRow;

  await db.transaction(
    'rw',
    [db.wallets, db.goals, db.transactions, db.outbox, db.meta],
    async () => {
      const existing = input.id ? await db.goals.get(input.id) : undefined;
      let openingAmount = input.collected;

      if (existing) {
        const [savingsIds, activeTxs] = await Promise.all([
          savingsWalletIdSet(db, householdId),
          db.transactions
            .where('household_id')
            .equals(householdId)
            .filter((tx) => tx.deleted_at === null)
            .toArray(),
        ]);
        const currentBalance = goalBalance(existing, activeTxs, savingsIds);
        const alreadySetAside =
          currentBalance - toAmount(existing.opening_amount);
        openingAmount = input.collected - alreadySetAside;
        if (openingAmount < 0n) {
          throw new RangeError(
            `Yang terkumpul tidak boleh lebih kecil dari yang sudah disisihkan, ${formatRupiah(alreadySetAside)}.`,
          );
        }
      }

      let sortOrder: number;
      if (existing) {
        sortOrder = existing.sort_order;
      } else {
        const allGoals = await db.goals
          .where('household_id')
          .equals(householdId)
          .toArray();
        sortOrder =
          allGoals.reduce((max, row) => Math.max(max, row.sort_order), -1) + 1;
      }

      saved = await writeLocal(
        db,
        'goals',
        {
          id: input.id ?? crypto.randomUUID(),
          household_id: householdId,
          name: trimmedName,
          kind: 'annual',
          target_amount: input.amount.toString(),
          target_months: null,
          deadline: input.deadline,
          monthly_contribution: '0',
          opening_amount: openingAmount.toString(),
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

export async function deleteAnnual(
  db: AppDatabase,
  goalId: string,
): Promise<{ movedTo: GoalRow | null; amount: bigint }> {
  const nowMs = Date.now();
  let movedTo: GoalRow | null = null;
  let movedAmount = 0n;

  await db.transaction(
    'rw',
    [db.wallets, db.goals, db.transactions, db.outbox, db.meta],
    async () => {
      const goal = await db.goals.get(goalId);
      if (!goal || goal.deleted_at !== null) {
        throw new Error(`Annual cost ${goalId} not found.`);
      }

      const [savingsIds, activeTxs, activeGoals] = await Promise.all([
        savingsWalletIdSet(db, goal.household_id),
        db.transactions
          .where('household_id')
          .equals(goal.household_id)
          .filter((tx) => tx.deleted_at === null)
          .toArray(),
        db.goals
          .where('household_id')
          .equals(goal.household_id)
          .filter((g) => g.deleted_at === null)
          .toArray(),
      ]);

      const balance = goalBalance(goal, activeTxs, savingsIds);
      if (balance > 0n) {
        const nonAnnual = activeGoals
          .filter((g) => g.kind !== 'annual' && g.id !== goal.id)
          .sort(compareGoals);
        if (nonAnnual.length > 0) {
          movedTo = nonAnnual[0];
        } else {
          const ensured = await ensureSavings(db, goal.household_id, {
            monthlyContribution: 0n,
          });
          movedTo = ensured.emergency;
        }
        movedAmount = balance;
      }

      await moveAndDeleteGoalInTx(
        db,
        goal,
        movedTo,
        activeTxs,
        balance,
        nowMs,
      );
    },
  );

  notifySyncWrite();
  return { movedTo, amount: movedAmount };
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

async function setAsideAnnualInTx(
  db: AppDatabase,
  householdId: string,
  args: {
    incomeTx: TransactionRow;
    today: LocalDate;
    paidBy: string;
  },
  nowMs: number,
): Promise<{ total: bigint; wrote: boolean }> {
  let total = 0n;
  let wrote = false;

  const [savingsIds, activeTxs, activeAnnual] = await Promise.all([
    savingsWalletIdSet(db, householdId),
    db.transactions
      .where('household_id')
      .equals(householdId)
      .filter((tx) => tx.deleted_at === null)
      .toArray(),
    db.goals
      .where('household_id')
      .equals(householdId)
      .filter((g) => g.deleted_at === null && g.kind === 'annual')
      .toArray(),
  ]);

  const planned = activeAnnual
    .sort(compareGoals)
    .map((goal) => ({
      goal,
      monthly: annualMonthly(
        goal,
        goalBalance(goal, activeTxs, savingsIds),
        args.today,
      ),
    }))
    .filter((item) => item.monthly > 0n);

  if (planned.length === 0) {
    return { total, wrote };
  }

  const ensured = await ensureSavings(db, householdId, {
    monthlyContribution: 0n,
  });

  for (const item of planned) {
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
        amount: item.monthly.toString(),
        category_id: null,
        paid_by: args.paidBy,
        note: 'Disisihkan untuk biaya tahunan',
        tags: [],
        parent_id: args.incomeTx.id,
        splits: null,
        goal_id: item.goal.id,
        rule_id: null,
        debt_id: null,
        deleted_at: null,
        created_at: new Date(nowMs).toISOString(),
      },
      nowMs,
    );
    total += item.monthly;
    wrote = true;
  }

  return { total, wrote };
}

export async function setAsideAnnual(
  db: AppDatabase,
  householdId: string,
  args: {
    incomeTx: TransactionRow;
    today: LocalDate;
    paidBy: string;
  },
): Promise<bigint> {
  const nowMs = Date.now();
  const requiredStores = [
    'wallets',
    'goals',
    'transactions',
    'outbox',
    'meta',
  ] as const;

  if (canReuseStores(db, requiredStores)) {
    const { total } = await setAsideAnnualInTx(db, householdId, args, nowMs);
    return total;
  }

  let result!: { total: bigint; wrote: boolean };
  await db.transaction(
    'rw',
    [db.wallets, db.goals, db.transactions, db.outbox, db.meta],
    async () => {
      result = await setAsideAnnualInTx(db, householdId, args, nowMs);
    },
  );

  if (result.wrote) {
    notifySyncWrite();
  }
  return result.total;
}

export async function payAnnual(
  db: AppDatabase,
  householdId: string,
  args: {
    goal: GoalRow;
    amount: bigint;
    shortfallWalletId: string | null;
    paidBy: string;
    occurredOn: LocalDate;
  },
): Promise<{
  fromFund: bigint;
  shortfall: bigint;
  nextDeadline: YearMonth;
}> {
  if (args.amount <= 0n) {
    throw new RangeError('Annual payment amount must be positive.');
  }

  const nowMs = Date.now();
  let fromFund = 0n;
  let shortfall = 0n;
  let next!: YearMonth;

  await db.transaction(
    'rw',
    [db.wallets, db.goals, db.transactions, db.outbox, db.meta],
    async () => {
      const liveGoal = (await db.goals.get(args.goal.id)) ?? args.goal;
      if (!liveGoal.deadline) {
        throw new Error(`Annual cost ${liveGoal.id} has no deadline.`);
      }

      const [savingsIds, activeTxs] = await Promise.all([
        savingsWalletIdSet(db, householdId),
        db.transactions
          .where('household_id')
          .equals(householdId)
          .filter((tx) => tx.deleted_at === null)
          .toArray(),
      ]);

      const balance = goalBalance(liveGoal, activeTxs, savingsIds);
      const available = balance > 0n ? balance : 0n;
      fromFund = args.amount <= available ? args.amount : available;
      shortfall = args.amount - fromFund;

      if (shortfall > 0n && !args.shortfallWalletId) {
        throw new Error(
          'shortfallWalletId is required when payment exceeds annual fund.',
        );
      }

      if (fromFund > 0n) {
        const ensured = await ensureSavings(db, householdId, {
          monthlyContribution: 0n,
        });
        await writeLocal(
          db,
          'transactions',
          {
            id: crypto.randomUUID(),
            household_id: householdId,
            kind: 'expense',
            occurred_on: args.occurredOn,
            wallet_id: ensured.wallet.id,
            to_wallet_id: null,
            amount: fromFund.toString(),
            category_id: null,
            paid_by: args.paidBy,
            note: liveGoal.name,
            tags: [],
            parent_id: null,
            splits: null,
            goal_id: liveGoal.id,
            rule_id: null,
            debt_id: null,
            deleted_at: null,
            created_at: new Date(nowMs).toISOString(),
          },
          nowMs,
        );
      }

      if (shortfall > 0n) {
        await writeLocal(
          db,
          'transactions',
          {
            id: crypto.randomUUID(),
            household_id: householdId,
            kind: 'expense',
            occurred_on: args.occurredOn,
            wallet_id: args.shortfallWalletId!,
            to_wallet_id: null,
            amount: shortfall.toString(),
            category_id: null,
            paid_by: args.paidBy,
            note: `${liveGoal.name}, kekurangan dana`,
            tags: [],
            parent_id: null,
            splits: null,
            goal_id: liveGoal.id,
            rule_id: null,
            debt_id: null,
            deleted_at: null,
            created_at: new Date(nowMs).toISOString(),
          },
          nowMs,
        );
      }

      next = nextDeadline(liveGoal.deadline);
      await writeLocal(
        db,
        'goals',
        {
          ...liveGoal,
          deadline: next,
        },
        nowMs,
      );
    },
  );

  notifySyncWrite();
  return { fromFund, shortfall, nextDeadline: next };
}
