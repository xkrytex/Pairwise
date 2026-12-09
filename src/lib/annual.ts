import { toAmount, type GoalRow } from '../sync/tables';
import type { LocalDate } from './dates';
import { addMonths, monthOf, monthsBetween, type YearMonth } from './months';

export function annualMonthly(
  goal: GoalRow,
  balance: bigint,
  today: LocalDate,
): bigint {
  const target = goal.target_amount !== null ? toAmount(goal.target_amount) : 0n;
  if (target <= 0n || balance >= target) {
    return 0n;
  }

  const monthsLeft =
    goal.deadline !== null
      ? Math.max(1, monthsBetween(monthOf(today), goal.deadline))
      : 1;
  const missing = target - balance;
  const unit = 1000n * BigInt(monthsLeft);
  return ((missing + unit - 1n) / unit) * 1000n;
}

export function annualTotal(
  items: Array<{ goal: GoalRow; balance: bigint }>,
  today: LocalDate,
): bigint {
  let total = 0n;
  for (const item of items) {
    if (item.goal.deleted_at === null) {
      total += annualMonthly(item.goal, item.balance, today);
    }
  }
  return total;
}

export function nextDeadline(ym: YearMonth): YearMonth {
  return addMonths(ym, 12);
}

export function isDueThisMonth(goal: GoalRow, today: LocalDate): boolean {
  return goal.deleted_at === null && goal.deadline === monthOf(today);
}
