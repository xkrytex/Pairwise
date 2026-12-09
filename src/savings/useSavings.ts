import { useMemo } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { getAppDatabase } from '../auth/session';
import type { AppDatabase } from '../db/database';
import { activeMembers, type Household } from '../household/household';
import type { LocalDate } from '../lib/dates';
import { debtRemaining } from '../lib/debts';
import { isDailyWallet, sortWallets, walletBalance } from '../lib/ledger';
import type { LoanInfo } from '../lib/loans';
import { monthOf, monthsBetween } from '../lib/months';
import { goalBalance } from '../lib/savings';
import {
  computePlanData,
  type PlanAnnualItem,
} from '../plan/usePlan';
import {
  toAmount,
  type BudgetRow,
  type CategoryRow,
  type DebtRow,
  type GoalRow,
  type PeriodCloseRow,
  type RecurringRuleRow,
  type TransactionRow,
  type WalletRow,
} from '../sync/tables';

export type SavingsGoalItem = {
  goal: GoalRow;
  balance: bigint;
  monthlyExpense: bigint;
  monthsCovered: number;
  monthsLeft: number;
  needPerMonth: bigint;
  shortfall: bigint;
};

export type HoldingSummary = {
  wallet: WalletRow;
  balance: bigint;
  monthlyAllowance: bigint;
  targetMonths: number;
  monthsCovered: number;
  ownerName: string;
};

export type SavingsDebtItem = {
  debt: DebtRow;
  remaining: bigint;
};

export type SavingsData = {
  goals: SavingsGoalItem[];
  totalSaved: bigint;
  savedThisPeriod: bigint;
  annualGoals: PlanAnnualItem[];
  annualFund: bigint;
  holding: HoldingSummary | null;
  debts: SavingsDebtItem[];
  installments: Array<{ rule: RecurringRuleRow; info: LoanInfo }>;
  installmentMonthly: bigint;
  installmentRatio: number;
  income: bigint;
  savingsWallet: WalletRow | null;
  dailyWallets: WalletRow[];
};

export type ComputeSavingsInput = {
  household: Household;
  today: LocalDate;
  wallets: WalletRow[];
  categories: CategoryRow[];
  goals: GoalRow[];
  recurringRules: RecurringRuleRow[];
  debts: DebtRow[];
  transactions: TransactionRow[];
  budgets: BudgetRow[];
  periodCloses: PeriodCloseRow[];
};

function compareOrdered<
  T extends { sort_order: number; created_at: string; id: string },
>(a: T, b: T): number {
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

function ceil1kDiv(missing: bigint, months: number): bigint {
  if (missing <= 0n) {
    return 0n;
  }
  const unit = 1000n * BigInt(Math.max(1, months));
  return ((missing + unit - 1n) / unit) * 1000n;
}

export function computeSavingsData(input: ComputeSavingsInput): SavingsData {
  const plan = computePlanData({
    household: input.household,
    today: input.today,
    wallets: input.wallets,
    categories: input.categories,
    goals: input.goals,
    recurringRules: input.recurringRules,
    transactions: input.transactions,
    budgets: input.budgets,
    periodCloses: input.periodCloses,
  });

  const activeTxs = input.transactions.filter((tx) => tx.deleted_at === null);
  const activeWallets = input.wallets.filter((w) => w.deleted_at === null);
  const savingsWalletIds = new Set(
    activeWallets.filter((w) => w.kind === 'savings').map((w) => w.id),
  );
  const dailyWallets = sortWallets(activeWallets.filter(isDailyWallet));

  const nonAnnualGoals = input.goals
    .filter((g) => g.deleted_at === null && g.kind !== 'annual')
    .sort(compareOrdered);

  let totalSaved = 0n;
  const goals: SavingsGoalItem[] = nonAnnualGoals.map((goal) => {
    const balance = goalBalance(goal, activeTxs, savingsWalletIds);
    totalSaved += balance;

    if (goal.kind === 'emergency') {
      const monthlyExpense =
        goal.target_amount !== null
          ? toAmount(goal.target_amount)
          : plan.planTotal;
      const monthsCovered =
        monthlyExpense > 0n ? Number(balance) / Number(monthlyExpense) : 0;
      return {
        goal,
        balance,
        monthlyExpense,
        monthsCovered,
        monthsLeft: 0,
        needPerMonth: 0n,
        shortfall: 0n,
      };
    }

    const target =
      goal.target_amount !== null ? toAmount(goal.target_amount) : 0n;
    const monthsLeft = goal.deadline
      ? Math.max(1, monthsBetween(monthOf(input.today), goal.deadline))
      : 1;
    const missing = target > balance ? target - balance : 0n;
    const needPerMonth = ceil1kDiv(missing, monthsLeft);
    const routine = toAmount(goal.monthly_contribution);
    const shortfall = needPerMonth > routine ? needPerMonth - routine : 0n;

    return {
      goal,
      balance,
      monthlyExpense: 0n,
      monthsCovered: 0,
      monthsLeft,
      needPerMonth,
      shortfall,
    };
  });

  let annualFund = 0n;
  for (const item of plan.annual) {
    annualFund += item.balance;
  }

  const holdingWallets = sortWallets(
    activeWallets.filter((w) => w.kind === 'holding'),
  );
  const activeHouseholdMembers = activeMembers(input.household.members);
  let holding: HoldingSummary | null = null;
  if (holdingWallets.length > 0) {
    const wallet = holdingWallets[0];
    const ownerMember =
      (wallet.owner_user_id !== null
        ? activeHouseholdMembers.find((m) => m.userId === wallet.owner_user_id)
        : undefined) ??
      activeHouseholdMembers.find((m) => m.incomeKind === 'irregular');
    if (ownerMember) {
      const balance = walletBalance(wallet, activeTxs);
      const monthlyAllowance = ownerMember.monthlyAllowance ?? 0n;
      const targetMonths = 3;
      const monthsCovered =
        monthlyAllowance > 0n ? Number(balance) / Number(monthlyAllowance) : 0;
      holding = {
        wallet,
        balance,
        monthlyAllowance,
        targetMonths,
        monthsCovered,
        ownerName: ownerMember.displayName,
      };
    }
  }

  const debts: SavingsDebtItem[] = input.debts
    .filter((d) => d.deleted_at === null)
    .sort(compareOrdered)
    .map((debt) => ({ debt, remaining: debtRemaining(debt, activeTxs) }))
    .filter((item) => item.remaining > 0n);

  return {
    goals,
    totalSaved,
    savedThisPeriod: plan.savedThisPeriod,
    annualGoals: plan.annual,
    annualFund,
    holding,
    debts,
    installments: plan.installments,
    installmentMonthly: plan.installmentMonthly,
    installmentRatio: plan.installmentRatio,
    income: plan.income,
    savingsWallet: plan.savingsWallet,
    dailyWallets,
  };
}

export function useSavingsData(
  household: Household,
  today: LocalDate,
  db?: AppDatabase,
): SavingsData | undefined {
  const activeDb = db ?? getAppDatabase();

  const raw = useLiveQuery(
    async () => {
      try {
        const [
          wallets,
          categories,
          goals,
          recurringRules,
          debts,
          transactions,
          budgets,
          periodCloses,
        ] = await Promise.all([
          activeDb.wallets.where('household_id').equals(household.id).toArray(),
          activeDb.categories
            .where('household_id')
            .equals(household.id)
            .toArray(),
          activeDb.goals.where('household_id').equals(household.id).toArray(),
          activeDb.recurring_rules
            .where('household_id')
            .equals(household.id)
            .toArray(),
          activeDb.debts.where('household_id').equals(household.id).toArray(),
          activeDb.transactions
            .where('household_id')
            .equals(household.id)
            .toArray(),
          activeDb.budgets.where('household_id').equals(household.id).toArray(),
          activeDb.period_closes
            .where('household_id')
            .equals(household.id)
            .toArray(),
        ]);

        return {
          householdId: household.id,
          wallets,
          categories,
          goals,
          recurringRules,
          debts,
          transactions,
          budgets,
          periodCloses,
        };
      } catch {
        return null;
      }
    },
    [activeDb, household.id],
  );

  return useMemo(() => {
    if (!raw || raw.householdId !== household.id) {
      return undefined;
    }
    return computeSavingsData({
      household,
      today,
      wallets: raw.wallets,
      categories: raw.categories,
      goals: raw.goals,
      recurringRules: raw.recurringRules,
      debts: raw.debts,
      transactions: raw.transactions,
      budgets: raw.budgets,
      periodCloses: raw.periodCloses,
    });
  }, [raw, household, today]);
}
