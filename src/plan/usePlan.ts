import { useMemo } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { getAppDatabase } from '../auth/session';
import type { AppDatabase } from '../db/database';
import { normalizeCategoryName } from '../household/defaults';
import type { Household } from '../household/household';
import {
  annualMonthly,
  annualTotal as computeAnnualTotal,
  isDueThisMonth,
} from '../lib/annual';
import type { LocalDate } from '../lib/dates';
import { inPeriod, walletBalance } from '../lib/ledger';
import {
  installmentMonthly as computeInstallmentMonthly,
  installmentRatio as computeInstallmentRatio,
  loanInfo,
  type LoanInfo,
} from '../lib/loans';
import {
  billDueDate,
  dayIndex,
  resolvePeriod,
  type Period,
} from '../lib/period';
import {
  budgetFor,
  catStatus,
  incomeTotal,
  pace,
  reserve,
  saveTarget,
  type CatStatus,
  type PaceResult,
} from '../lib/plan';
import { emergencyMonths, goalBalance } from '../lib/savings';
import { spentByCategory } from '../lib/splits';
import {
  toAmount,
  type BudgetRow,
  type CategoryRow,
  type GoalRow,
  type PeriodCloseRow,
  type RecurringRuleRow,
  type TransactionRow,
  type WalletRow,
} from '../sync/tables';

export type PlanCategoryItem = {
  row: CategoryRow;
  plan: bigint;
  spent: bigint;
  status: CatStatus;
};

export type PlanRuleItem = {
  row: RecurringRuleRow;
  due: LocalDate | null;
  paid: boolean;
  late: boolean;
};

export type PlanAnnualItem = {
  goal: GoalRow;
  balance: bigint;
  monthly: bigint;
  dueThisMonth: boolean;
};

export type PlanInstallmentItem = {
  rule: RecurringRuleRow;
  info: LoanInfo;
};

export type PendingIncome = {
  tx: TransactionRow;
  saveAmount: bigint;
  annualAmount: bigint;
  windfall: boolean;
};

export type PlanData = {
  period: Period;
  idx: number;
  closes: LocalDate[];
  categories: PlanCategoryItem[];
  rules: PlanRuleItem[];
  annual: PlanAnnualItem[];
  annualTotal: bigint;
  annualSetThisPeriod: boolean;
  installments: PlanInstallmentItem[];
  installmentMonthly: bigint;
  installmentRatio: number;
  billTotal: bigint;
  budgetTotal: bigint;
  planTotal: bigint;
  pace: PaceResult;
  income: bigint;
  save: bigint;
  reserve: bigint;
  savingsWallet: WalletRow | null;
  emergency: GoalRow | null;
  savingsBalance: bigint;
  savedThisPeriod: bigint;
  emergencyMonths: string | null;
  pendingIncome: PendingIncome | null;
  closedThisPeriod: boolean;
};

export type ComputePlanInput = {
  household: Household;
  today: LocalDate;
  wallets: WalletRow[];
  categories: CategoryRow[];
  goals: GoalRow[];
  recurringRules: RecurringRuleRow[];
  transactions: TransactionRow[];
  budgets: BudgetRow[];
  periodCloses: PeriodCloseRow[];
};

const WINDFALL_CATEGORY_NAME = normalizeCategoryName('Uang tak terduga');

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

function compareTxNewest(a: TransactionRow, b: TransactionRow): number {
  if (a.occurred_on !== b.occurred_on) {
    return a.occurred_on > b.occurred_on ? -1 : 1;
  }
  if (a.created_at !== b.created_at) {
    return a.created_at > b.created_at ? -1 : 1;
  }
  if (a.hlc !== b.hlc) {
    return a.hlc > b.hlc ? -1 : 1;
  }
  if (a.id !== b.id) {
    return a.id > b.id ? -1 : 1;
  }
  return 0;
}

function compareRuleOrder(a: RecurringRuleRow, b: RecurringRuleRow): number {
  if (a.sort_order !== b.sort_order) {
    return a.sort_order - b.sort_order;
  }
  if (a.created_at !== b.created_at) {
    return a.created_at < b.created_at ? -1 : 1;
  }
  return a.name.localeCompare(b.name);
}

export function computePlanData(input: ComputePlanInput): PlanData {
  const {
    household,
    today,
    wallets,
    categories,
    goals,
    recurringRules,
    transactions,
    budgets,
    periodCloses,
  } = input;

  const closes = periodCloses
    .filter((row) => row.deleted_at === null)
    .map((row) => row.period_start);
  const period = resolvePeriod(household.payday, closes, today);
  const idx = dayIndex(period, today);

  const activeTxs = transactions.filter((tx) => tx.deleted_at === null);
  const activeBudgets = budgets.filter((row) => row.deleted_at === null);
  const activeGoals = goals.filter((goal) => goal.deleted_at === null);

  const spentMap = spentByCategory(activeTxs, period);
  const activeExpenseCategories = categories
    .filter((cat) => cat.deleted_at === null && cat.kind === 'expense')
    .sort((a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name));

  let budgetTotal = 0n;
  const planCategories: PlanCategoryItem[] = activeExpenseCategories.map(
    (row) => {
      const plan = budgetFor(activeBudgets, row.id, period.start);
      const spent = spentMap.get(row.id) ?? 0n;
      budgetTotal += plan;
      return {
        row,
        plan,
        spent,
        status: catStatus(plan, spent, idx, period.length),
      };
    },
  );

  let varSpent = 0n;
  for (const amount of spentMap.values()) {
    varSpent += amount;
  }

  const paidRuleIds = new Set<string>();
  let paidBills = 0n;
  for (const tx of activeTxs) {
    if (
      tx.kind === 'expense' &&
      tx.rule_id !== null &&
      inPeriod(tx, period)
    ) {
      paidRuleIds.add(tx.rule_id);
      paidBills += toAmount(tx.amount);
    }
  }

  const activeRules = recurringRules
    .filter(
      (rule) =>
        rule.deleted_at === null &&
        (rule.remaining_count === null || rule.remaining_count > 0),
    )
    .sort(compareRuleOrder);

  let billTotal = 0n;
  let unpaidBills = 0n;
  const preliminaryRules = activeRules.map((row) => {
    const due = billDueDate(row.day_of_month, period);
    const paid = paidRuleIds.has(row.id);
    if (due !== null) {
      const amount = toAmount(row.amount);
      billTotal += amount;
      if (!paid) {
        unpaidBills += amount;
      }
    }
    return { row, due, paid };
  });

  const activeSavingsWallets = wallets
    .filter((w) => w.deleted_at === null && w.kind === 'savings')
    .sort(compareOldest);
  const savingsWallet = activeSavingsWallets[0] ?? null;
  const savingsWalletIds = new Set(activeSavingsWallets.map((w) => w.id));

  const annualGoals = activeGoals
    .filter((goal) => goal.kind === 'annual')
    .sort(
      (a, b) =>
        a.sort_order - b.sort_order ||
        a.created_at.localeCompare(b.created_at) ||
        a.id.localeCompare(b.id),
    );
  const annualGoalIds = new Set(annualGoals.map((goal) => goal.id));
  const annual: PlanAnnualItem[] = annualGoals.map((goal) => {
    const balance = goalBalance(goal, activeTxs, savingsWalletIds);
    return {
      goal,
      balance,
      monthly: annualMonthly(goal, balance, today),
      dueThisMonth: isDueThisMonth(goal, today),
    };
  });
  const annualTotalVal = computeAnnualTotal(annual, today);

  let annualTransferThisPeriod = 0n;
  let annualSetThisPeriod = false;
  let annualDailyShortfallThisPeriod = 0n;
  for (const tx of activeTxs) {
    if (!inPeriod(tx, period)) {
      continue;
    }
    if (
      tx.kind === 'transfer' &&
      tx.goal_id !== null &&
      annualGoalIds.has(tx.goal_id) &&
      tx.to_wallet_id !== null &&
      savingsWalletIds.has(tx.to_wallet_id) &&
      !savingsWalletIds.has(tx.wallet_id)
    ) {
      annualSetThisPeriod = true;
      annualTransferThisPeriod += toAmount(tx.amount);
    } else if (
      tx.kind === 'expense' &&
      tx.goal_id !== null &&
      !savingsWalletIds.has(tx.wallet_id)
    ) {
      annualDailyShortfallThisPeriod += toAmount(tx.amount);
    }
  }

  // Keep planTotal invariant across setAsideAnnual so pace.left never shifts when setting aside annual funds.
  const annualPlanContribution = annualSetThisPeriod
    ? annualTransferThisPeriod
    : annualTotalVal;
  const planTotal = billTotal + annualPlanContribution + budgetTotal;
  const paceResult = pace({
    period,
    today,
    varSpent,
    paidBills:
      paidBills +
      (annualSetThisPeriod ? annualTransferThisPeriod : 0n) +
      annualDailyShortfallThisPeriod,
    unpaidBills: unpaidBills + (annualSetThisPeriod ? 0n : annualTotalVal),
    planTotal,
  });

  const rules: PlanRuleItem[] = preliminaryRules.map(({ row, due, paid }) => ({
    row,
    due,
    paid,
    late:
      !paid &&
      due !== null &&
      paceResult.uncovered > 0 &&
      paceResult.outDate !== null &&
      due > paceResult.outDate,
  }));

  const income = incomeTotal(household.members);
  const save = saveTarget(income, household.settings.savePct, activeGoals);
  const res = reserve(income, save, planTotal);

  const installments: PlanInstallmentItem[] = activeRules
    .filter((rule) => rule.remaining_count !== null && rule.remaining_count > 0)
    .map((rule) => ({
      rule,
      info: loanInfo(rule, paidRuleIds.has(rule.id), today),
    }));
  const instMonthly = computeInstallmentMonthly(activeRules);
  const instRatio = computeInstallmentRatio(instMonthly, income);

  const activeEmergencyGoals = activeGoals
    .filter((g) => g.kind === 'emergency')
    .sort(compareOldest);
  const emergency = activeEmergencyGoals[0] ?? null;

  let savingsBalance = 0n;
  for (const wallet of activeSavingsWallets) {
    savingsBalance += walletBalance(wallet, activeTxs);
  }

  let savedThisPeriod = 0n;
  const allocatedIncomeIds = new Set<string>();
  for (const tx of activeTxs) {
    if (tx.kind !== 'transfer') {
      continue;
    }
    const toSavings =
      tx.to_wallet_id !== null && savingsWalletIds.has(tx.to_wallet_id);
    const fromSavings = savingsWalletIds.has(tx.wallet_id);

    if (toSavings && tx.parent_id !== null) {
      allocatedIncomeIds.add(tx.parent_id);
    }
    if (toSavings && !fromSavings && inPeriod(tx, period)) {
      savedThisPeriod += toAmount(tx.amount);
    }
  }

  const emergencyBal = emergency
    ? goalBalance(emergency, activeTxs, savingsWalletIds)
    : null;
  const emergencyMonthsLabel =
    emergency && emergencyBal !== null
      ? emergencyMonths(emergencyBal, planTotal)
      : null;

  const categoryMap = new Map(categories.map((cat) => [cat.id, cat]));
  const walletMap = new Map(wallets.map((w) => [w.id, w]));
  const unallocatedIncomes = activeTxs
    .filter(
      (tx) =>
        tx.kind === 'income' &&
        inPeriod(tx, period) &&
        !allocatedIncomeIds.has(tx.id),
    )
    .sort(compareTxNewest);

  let pendingIncome: PendingIncome | null = null;
  for (const candidate of unallocatedIncomes) {
    const category = candidate.category_id
      ? categoryMap.get(candidate.category_id)
      : undefined;
    const windfall =
      category !== undefined &&
      category.deleted_at === null &&
      normalizeCategoryName(category.name) === WINDFALL_CATEGORY_NAME;
    const pct = windfall
      ? household.settings.windfallPct
      : household.settings.savePct;
    const txAmount = toAmount(candidate.amount);
    const pctBigInt = BigInt(Math.round(pct));
    const saveAmount =
      txAmount <= 0n || pctBigInt <= 0n
        ? 0n
        : (txAmount * pctBigInt + 50n) / 100n;
    const sourceWallet = walletMap.get(candidate.wallet_id);
    const isHolding = sourceWallet?.kind === 'holding';
    const annualAmount =
      !windfall && !isHolding && !annualSetThisPeriod ? annualTotalVal : 0n;
    if (saveAmount > 0n || annualAmount > 0n) {
      pendingIncome = {
        tx: candidate,
        saveAmount,
        annualAmount,
        windfall,
      };
      break;
    }
  }

  return {
    period,
    idx,
    closes,
    categories: planCategories,
    rules,
    annual,
    annualTotal: annualTotalVal,
    annualSetThisPeriod,
    installments,
    installmentMonthly: instMonthly,
    installmentRatio: instRatio,
    billTotal,
    budgetTotal,
    planTotal,
    pace: paceResult,
    income,
    save,
    reserve: res,
    savingsWallet,
    emergency,
    savingsBalance,
    savedThisPeriod,
    emergencyMonths: emergencyMonthsLabel,
    pendingIncome,
    closedThisPeriod: closes.includes(period.nextPayday),
  };
}

export function usePlanData(
  household: Household,
  today: LocalDate,
  db?: AppDatabase,
): PlanData | undefined {
  const activeDb = db ?? getAppDatabase();

  const raw = useLiveQuery(
    async () => {
      try {
        const [
          wallets,
          categories,
          goals,
          recurringRules,
          transactions,
          budgets,
          periodCloses,
        ] = await Promise.all([
          activeDb.wallets.where('household_id').equals(household.id).toArray(),
          activeDb.categories.where('household_id').equals(household.id).toArray(),
          activeDb.goals.where('household_id').equals(household.id).toArray(),
          activeDb.recurring_rules
            .where('household_id')
            .equals(household.id)
            .toArray(),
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
    return computePlanData({
      household,
      today,
      wallets: raw.wallets,
      categories: raw.categories,
      goals: raw.goals,
      recurringRules: raw.recurringRules,
      transactions: raw.transactions,
      budgets: raw.budgets,
      periodCloses: raw.periodCloses,
    });
  }, [raw, household, today]);
}
