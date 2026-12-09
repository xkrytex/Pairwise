import {
  toAmount,
  type DebtRow,
  type RecurringRuleRow,
  type TransactionRow,
} from '../sync/tables';
import type { LocalDate } from './dates';
import { debtRemaining } from './debts';
import { loanInfo } from './loans';
import { formatRupiah } from './money';

export type PayoffDebt = {
  name: string;
  balance: bigint;
  monthlyRate: number;
  minPayment: bigint;
};

export type PayoffResult = {
  months: number | null;
  interest: bigint;
  interestExact: number;
  order: Array<{ name: string; doneMonth: number | null }>;
  stuck: string[];
};

function ceil1kNumber(value: number): bigint {
  if (value <= 0) {
    return 0n;
  }
  return BigInt(Math.ceil(value / 1000) * 1000);
}

export function payoffPlan(
  debts: PayoffDebt[],
  method: 'rate' | 'small',
  extra: bigint,
): PayoffResult | null {
  if (debts.length === 0) {
    return null;
  }

  const ds = debts.map((debt) => {
    const start = Number(debt.balance);
    return {
      name: debt.name,
      bal: start,
      rate: debt.monthlyRate,
      min: Number(debt.minPayment),
      start,
      paid: 0,
      done: null as number | null,
    };
  });

  const order = [...ds].sort(
    method === 'rate'
      ? (a, b) => b.rate - a.rate || a.bal - b.bal
      : (a, b) => a.bal - b.bal || b.rate - a.rate,
  );

  const extraNum = extra > 0n ? Number(extra) : 0;
  let month = 0;

  while (ds.some((d) => d.done === null) && month < 600) {
    month += 1;
    for (const d of ds) {
      if (d.done === null) {
        d.bal *= 1 + d.rate;
      }
    }

    let pool = extraNum;
    for (const d of ds) {
      if (d.done !== null) {
        pool += d.min;
        continue;
      }
      const pay = Math.min(d.min, d.bal);
      d.bal -= pay;
      d.paid += pay;
      pool += d.min - pay;
    }

    for (const d of order) {
      if (d.done !== null || d.bal <= 0.5) {
        continue;
      }
      const pay = Math.min(pool, d.bal);
      d.bal -= pay;
      d.paid += pay;
      pool -= pay;
      if (pool <= 0) {
        break;
      }
    }

    for (const d of ds) {
      if (d.done === null && d.bal <= 0.5) {
        d.done = month;
      }
    }

    // Stop immediately when nothing will ever pay down remaining zero-minimum debts.
    if (extraNum === 0 && !ds.some((d) => d.min > 0)) {
      break;
    }
  }

  const stuck = ds.filter((d) => d.done === null).map((d) => d.name);
  const interestExact = ds.reduce(
    (sum, d) => sum + Math.max(0, d.paid - (d.start - Math.max(0, d.bal))),
    0,
  );

  return {
    months: stuck.length > 0 ? null : month,
    interest: ceil1kNumber(interestExact),
    interestExact,
    order: order.map((d) => ({ name: d.name, doneMonth: d.done })),
    stuck,
  };
}

export function payoffDebts(
  rules: RecurringRuleRow[],
  paidRuleIds: Set<string>,
  debts: DebtRow[],
  txs: TransactionRow[],
  today: LocalDate,
): PayoffDebt[] {
  const result: PayoffDebt[] = [];

  for (const rule of rules) {
    if (
      rule.deleted_at !== null ||
      rule.remaining_count === null ||
      rule.remaining_count <= 0
    ) {
      continue;
    }
    const info = loanInfo(rule, paidRuleIds.has(rule.id), today);
    result.push({
      name: rule.name,
      balance: info.remainingPrincipal,
      monthlyRate: info.monthlyRate,
      minPayment: toAmount(rule.amount),
    });
  }

  for (const debt of debts) {
    if (debt.deleted_at !== null || debt.direction !== 'owe') {
      continue;
    }
    const remaining = debtRemaining(debt, txs);
    if (remaining <= 0n) {
      continue;
    }
    result.push({
      name: `Utang ke ${debt.name}`,
      balance: remaining,
      monthlyRate: 0,
      minPayment: 0n,
    });
  }

  return result;
}

export function payoffVerdict(
  a: PayoffResult,
  b: PayoffResult,
): string | null {
  if (a.months === null && b.months === null) {
    return null;
  }

  const save = Math.round(b.interestExact - a.interestExact);
  const faster = (b.months ?? 0) - (a.months ?? 0);

  if (save > 1000 || faster > 0) {
    const saveText = formatRupiah(ceil1kNumber(Math.max(0, save)));
    const fasterText =
      faster > 0 ? ` dan lunas ${faster} bulan lebih cepat` : '';
    return `Bunga tertinggi dulu lebih murah ${saveText}${fasterText}. Utang terkecil dulu terasa lebih cepat karena satu utang cepat hilang, tetapi bunganya lebih mahal.`;
  }

  return 'Untuk utang sekarang, kedua cara hasilnya hampir sama. Pilih yang paling mudah kamu jalankan.';
}
