import { toAmount, type RecurringRuleRow } from '../sync/tables';
import type { LocalDate } from './dates';
import { formatRupiah } from './money';
import { addMonths, monthOf, type YearMonth } from './months';

export type LoanInfo = {
  remainingPay: bigint;
  lastMonth: YearMonth;
  known: boolean;
  monthlyRate: number;
  remainingPrincipal: bigint;
  cost: bigint | null;
  costPct: number | null;
};

export function loanRate(
  principal: bigint,
  perPayment: bigint,
  totalCount: number,
): number {
  if (
    principal <= 0n ||
    perPayment <= 0n ||
    !Number.isInteger(totalCount) ||
    totalCount <= 0 ||
    perPayment * BigInt(totalCount) <= principal
  ) {
    return 0;
  }

  const target = Number(principal);
  const per = Number(perPayment);
  const pv = (r: number) => (per * (1 - Math.pow(1 + r, -totalCount))) / r;

  let lo = 1e-7;
  let hi = 0.5;
  for (let i = 0; i < 80; i += 1) {
    const mid = (lo + hi) / 2;
    if (pv(mid) > target) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  return (lo + hi) / 2;
}

export function loanInfo(
  rule: RecurringRuleRow,
  paidThisPeriod: boolean,
  today: LocalDate,
): LoanInfo {
  const count = Math.max(0, rule.remaining_count ?? 0);
  const amount = toAmount(rule.amount);
  const remainingPay = amount * BigInt(count);
  const offset = count > 0 ? (paidThisPeriod ? 1 : 0) + count - 1 : 0;
  const lastMonth = addMonths(monthOf(today), offset);

  if (
    rule.loan_principal === null ||
    rule.loan_total_count === null ||
    rule.loan_total_count <= 0
  ) {
    return {
      remainingPay,
      lastMonth,
      known: false,
      monthlyRate: 0,
      remainingPrincipal: remainingPay,
      cost: null,
      costPct: null,
    };
  }

  const principal = toAmount(rule.loan_principal);
  if (principal <= 0n) {
    return {
      remainingPay,
      lastMonth,
      known: false,
      monthlyRate: 0,
      remainingPrincipal: remainingPay,
      cost: null,
      costPct: null,
    };
  }

  const monthlyRate = loanRate(principal, amount, rule.loan_total_count);
  const remainingPrincipal =
    monthlyRate > 0 && count > 0
      ? BigInt(
          Math.round(
            (Number(amount) * (1 - Math.pow(1 + monthlyRate, -count))) /
              monthlyRate,
          ),
        )
      : remainingPay;
  const cost = amount * BigInt(rule.loan_total_count) - principal;
  const costPct = (Number(cost) / Number(principal)) * 100;

  return {
    remainingPay,
    lastMonth,
    known: true,
    monthlyRate,
    remainingPrincipal,
    cost,
    costPct,
  };
}

export function installmentMonthly(rules: RecurringRuleRow[]): bigint {
  let total = 0n;
  for (const rule of rules) {
    if (
      rule.deleted_at === null &&
      rule.remaining_count !== null &&
      rule.remaining_count > 0
    ) {
      total += toAmount(rule.amount);
    }
  }
  return total;
}

export function installmentRatio(monthly: bigint, income: bigint): number {
  if (income <= 0n || monthly <= 0n) {
    return 0;
  }
  return Number((monthly * 200n + income) / (income * 2n));
}

export function ratioLevel(pct: number): 'ok' | 'warn' | 'over' {
  if (pct > 40) {
    return 'over';
  }
  if (pct > 30) {
    return 'warn';
  }
  return 'ok';
}

export function loanReading(args: {
  amount: bigint | null;
  principal: bigint | null;
  totalCount: number | null;
  otherMonthly: bigint;
  income: bigint;
  installment: boolean;
}): Array<{ text: string; warn: boolean }> {
  const { amount, principal, totalCount, otherMonthly, income, installment } =
    args;
  const out: Array<{ text: string; warn: boolean }> = [];

  if (
    amount !== null &&
    amount > 0n &&
    principal !== null &&
    principal > 0n &&
    totalCount !== null &&
    totalCount >= 1
  ) {
    const paid = amount * BigInt(totalCount);
    const cost = paid - principal;
    if (cost > 0n) {
      const pct = Math.round((Number(cost) / Number(principal)) * 100);
      out.push({
        text: `Total dibayar ${formatRupiah(paid)} untuk pinjaman ${formatRupiah(principal)}. Bunga dan biaya ${formatRupiah(cost)}, sekitar ${pct}% dari pinjaman.`,
        warn: false,
      });
    } else {
      out.push({
        text: `Total dibayar ${formatRupiah(paid)} untuk pinjaman ${formatRupiah(principal)}, tanpa bunga.`,
        warn: false,
      });
    }
  }

  if (amount !== null && amount > 0n && installment && income > 0n) {
    const pct = installmentRatio(otherMonthly + amount, income);
    const level = ratioLevel(pct);
    const suffix =
      level === 'over'
        ? '. Di atas batas aman 40%.'
        : level === 'warn'
          ? '. Di atas batas yang disarankan 30%.'
          : '.';
    out.push({
      text: `Setelah cicilan ini, cicilan memakai ${pct}% uang masuk${suffix}`,
      warn: level !== 'ok',
    });
  }

  return out;
}
