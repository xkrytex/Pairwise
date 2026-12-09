import type { HouseholdMember } from '../household/household';
import { toAmount, type BudgetRow, type GoalRow } from '../sync/tables';
import { addDays, type LocalDate } from './dates';
import { formatRupiah } from './money';
import { dayIndex, type Period } from './period';

export type PaceInput = {
  period: Period;
  today: LocalDate;
  varSpent: bigint;
  paidBills: bigint;
  unpaidBills: bigint;
  planTotal: bigint;
};

export type PaceResult = {
  spent: bigint;
  left: bigint;
  lastDay: number;
  uncovered: number;
  outDate: LocalDate | null;
  noPlan: boolean;
};

export type CatStatus = {
  kind: 'over' | 'fast' | 'ok';
  amount: bigint;
  text: string;
  sortKey: bigint;
};

export type IncomeMember = Pick<
  HouseholdMember,
  'incomeKind' | 'monthlyAllowance' | 'removedAt'
> & {
  expectedIncome?: bigint | null;
};

export function budgetFor(
  budgets: BudgetRow[],
  categoryId: string,
  periodStart: LocalDate,
): bigint {
  let best: BudgetRow | null = null;
  for (const row of budgets) {
    if (
      row.deleted_at !== null ||
      row.category_id !== categoryId ||
      row.period_start > periodStart
    ) {
      continue;
    }
    if (
      best === null ||
      row.period_start > best.period_start ||
      (row.period_start === best.period_start &&
        (row.hlc > best.hlc || (row.hlc === best.hlc && row.id > best.id)))
    ) {
      best = row;
    }
  }
  return best === null ? 0n : toAmount(best.amount);
}

export function pace(input: PaceInput): PaceResult {
  const { period, today, varSpent, paidBills, unpaidBills, planTotal } = input;
  const len = period.length;
  const idx = Math.max(1, Math.min(len, dayIndex(period, today)));
  const spent = varSpent + paidBills;
  const left = planTotal - spent - unpaidBills;
  const noPlan = planTotal === 0n;

  let lastDay: number;
  if (noPlan) {
    lastDay = len;
  } else if (left <= 0n) {
    lastDay = idx;
  } else if (varSpent <= 0n) {
    lastDay = len;
  } else {
    const extraDays = (left * BigInt(idx)) / varSpent;
    const remaining = BigInt(len - idx);
    lastDay = extraDays >= remaining ? len : idx + Number(extraDays);
  }

  const uncovered = len - lastDay;
  const outDate = uncovered > 0 ? addDays(period.start, lastDay) : null;
  return { spent, left, lastDay, uncovered, outDate, noPlan };
}

function ceil1k(amount: bigint): bigint {
  if (amount <= 0n) {
    return 0n;
  }
  return ((amount + 999n) / 1000n) * 1000n;
}

export function catStatus(
  plan: bigint,
  spent: bigint,
  idx: number,
  len: number,
): CatStatus {
  const safeLen = BigInt(Math.max(1, len));
  const expected = (plan * BigInt(idx)) / safeLen;
  const sortKey = spent - expected;

  if (spent > plan) {
    const amount = spent - plan;
    return {
      kind: 'over',
      amount,
      text: `lewat ${formatRupiah(amount)}`,
      sortKey,
    };
  }

  // Flag pace warnings only when ahead by strictly more than 5% of the category plan.
  if (sortKey > 0n && sortKey * 20n > plan) {
    const amount = ceil1k(sortKey);
    return {
      kind: 'fast',
      amount,
      text: `${formatRupiah(amount)} lebih cepat`,
      sortKey,
    };
  }

  return {
    kind: 'ok',
    amount: 0n,
    text: 'sesuai jadwal',
    sortKey,
  };
}

export function incomeTotal(members: ReadonlyArray<IncomeMember>): bigint {
  let total = 0n;
  for (const member of members) {
    if (member.removedAt !== undefined && member.removedAt !== null) {
      continue;
    }
    if (member.incomeKind === 'fixed') {
      total += member.expectedIncome ?? 0n;
    } else {
      total += member.monthlyAllowance ?? 0n;
    }
  }
  return total;
}

export function saveTarget(
  income: bigint,
  savePct: number,
  goals: GoalRow[],
): bigint {
  const pct = BigInt(Math.round(savePct));
  const product = income * pct;
  const pctTarget = product <= 0n ? 0n : (product + 50n) / 100n;

  let goalsSum = 0n;
  for (const goal of goals) {
    if (goal.deleted_at === null && goal.kind !== 'annual') {
      goalsSum += toAmount(goal.monthly_contribution);
    }
  }
  return pctTarget >= goalsSum ? pctTarget : goalsSum;
}

export function reserve(
  income: bigint,
  save: bigint,
  planTotal: bigint,
): bigint {
  return income - save - planTotal;
}
