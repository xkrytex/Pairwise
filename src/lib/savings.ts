import { toAmount, type GoalRow, type TransactionRow } from '../sync/tables';
import { formatDecimal } from './dates';

const ROUND_UNIT = 50_000n;
const HALF_ROUND_UNIT = 25_000n;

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

export function splitToGoals(
  amount: bigint,
  goals: GoalRow[],
): Array<{ goal: GoalRow; amount: bigint }> {
  if (amount <= 0n) {
    return [];
  }

  const sorted = goals
    .filter((goal) => goal.deleted_at === null && goal.kind !== 'annual')
    .sort(compareGoals);
  if (sorted.length === 0) {
    return [];
  }

  const weighted = sorted.filter(
    (goal) => toAmount(goal.monthly_contribution) > 0n,
  );
  if (weighted.length === 0) {
    return [{ goal: sorted[0], amount }];
  }

  let totalWeight = 0n;
  for (const goal of weighted) {
    totalWeight += toAmount(goal.monthly_contribution);
  }

  const shares: bigint[] = [];
  let roundedTotal = 0n;
  for (const goal of weighted) {
    const weight = toAmount(goal.monthly_contribution);
    // Round half-up to nearest Rp50.000 using exact rational bigint arithmetic.
    const rounded =
      ((amount * weight + totalWeight * HALF_ROUND_UNIT) /
        (totalWeight * ROUND_UNIT)) *
      ROUND_UNIT;
    shares.push(rounded);
    roundedTotal += rounded;
  }

  // Visual spec 9.3 puts rounding remainder on the first goal rather than the last.
  shares[0] += amount - roundedTotal;

  // Prevent negative allocation on the first goal when tiny amounts round up across multiple goals.
  for (let i = shares.length - 1; i >= 1 && shares[0] < 0n; i -= 1) {
    const take = shares[i] < -shares[0] ? shares[i] : -shares[0];
    shares[i] -= take;
    shares[0] += take;
  }

  const result: Array<{ goal: GoalRow; amount: bigint }> = [];
  for (let i = 0; i < weighted.length; i += 1) {
    if (shares[i] > 0n) {
      result.push({ goal: weighted[i], amount: shares[i] });
    }
  }
  return result;
}

export function goalBalance(
  goal: GoalRow,
  txs: TransactionRow[],
  savingsWalletIds: Set<string>,
): bigint {
  let balance = toAmount(goal.opening_amount);

  for (const tx of txs) {
    if (tx.deleted_at !== null || tx.goal_id !== goal.id) {
      continue;
    }

    if (tx.kind === 'transfer') {
      const fromSavings = savingsWalletIds.has(tx.wallet_id);
      const toSavings =
        tx.to_wallet_id !== null && savingsWalletIds.has(tx.to_wallet_id);

      if (toSavings && !fromSavings) {
        balance += toAmount(tx.amount);
      } else if (fromSavings && !toSavings) {
        balance -= toAmount(tx.amount);
      }
    } else if (tx.kind === 'expense' && savingsWalletIds.has(tx.wallet_id)) {
      // Annual cost payments taken from the savings wallet deduct from the goal fund;
      // shortfall expenses from a daily wallet carry goal_id too and must not deduct here.
      balance -= toAmount(tx.amount);
    }
  }

  return balance;
}

export function emergencyMonths(
  balance: bigint,
  monthlyNeed: bigint,
): string | null {
  if (monthlyNeed <= 0n) {
    return null;
  }

  const negative = balance < 0n;
  const absBalance = negative ? -balance : balance;
  const tenths = (absBalance * 10n + monthlyNeed / 2n) / monthlyNeed;
  const signedTenths = negative && tenths > 0n ? -tenths : tenths;
  return formatDecimal(Number(signedTenths) / 10, 1);
}
