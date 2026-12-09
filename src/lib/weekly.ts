import {
  toAmount,
  type RecurringRuleRow,
  type TransactionRow,
} from '../sync/tables';
import { addDays, formatDateShort, type LocalDate } from './dates';
import { formatRupiah } from './money';
import { billDueDate, type Period } from './period';

export type WeeklySummary = {
  start: LocalDate;
  end: LocalDate;
  total: bigint;
  previous: bigint | null;
  top: Array<{ categoryId: string; amount: bigint }>;
  bills: Array<{ rule: RecurringRuleRow; due: LocalDate }>;
  showToday: boolean;
};

function dayOfWeekMon0(d: LocalDate): number {
  const [y, m, day] = d.split('-').map(Number);
  const utcDay = new Date(Date.UTC(y, m - 1, day)).getUTCDay();
  return (utcDay + 6) % 7;
}

function isIncludedWeeklyExpense(
  tx: TransactionRow,
  start: LocalDate,
  end: LocalDate,
  savingsWalletIds?: Set<string>,
): boolean {
  if (
    tx.deleted_at !== null ||
    tx.kind !== 'expense' ||
    tx.occurred_on < start ||
    tx.occurred_on > end
  ) {
    return false;
  }
  if (savingsWalletIds !== undefined) {
    return !savingsWalletIds.has(tx.wallet_id);
  }
  return tx.goal_id === null;
}

export function weeklySummary(args: {
  today: LocalDate;
  txs: TransactionRow[];
  rules: RecurringRuleRow[];
  paidRuleIds: Set<string>;
  period: Period;
  firstRecordOn: LocalDate | null;
  savingsWalletIds?: Set<string>;
}): WeeklySummary {
  const {
    today,
    txs,
    rules,
    paidRuleIds,
    period,
    firstRecordOn,
    savingsWalletIds,
  } = args;

  const dow = dayOfWeekMon0(today);
  const thisMon = addDays(today, -dow);
  const end = addDays(thisMon, -1);
  const start = addDays(end, -6);
  const thisSun = addDays(thisMon, 6);

  let total = 0n;
  const byCategory = new Map<string, bigint>();

  for (const tx of txs) {
    if (!isIncludedWeeklyExpense(tx, start, end, savingsWalletIds)) {
      continue;
    }
    total += toAmount(tx.amount);

    if (tx.rule_id !== null || tx.goal_id !== null) {
      continue;
    }
    if (tx.splits !== null && tx.splits.length > 0) {
      for (const part of tx.splits) {
        byCategory.set(
          part.category_id,
          (byCategory.get(part.category_id) ?? 0n) + toAmount(part.amount),
        );
      }
    } else if (tx.category_id !== null) {
      byCategory.set(
        tx.category_id,
        (byCategory.get(tx.category_id) ?? 0n) + toAmount(tx.amount),
      );
    }
  }

  const top = [...byCategory.entries()]
    .sort((a, b) => (b[1] > a[1] ? 1 : b[1] < a[1] ? -1 : 0))
    .slice(0, 3)
    .map(([categoryId, amount]) => ({ categoryId, amount }));

  const prevStart = addDays(start, -7);
  const prevEnd = addDays(end, -7);
  let previous: bigint | null = null;
  if (firstRecordOn !== null && firstRecordOn <= prevStart) {
    let prevTotal = 0n;
    for (const tx of txs) {
      if (isIncludedWeeklyExpense(tx, prevStart, prevEnd, savingsWalletIds)) {
        prevTotal += toAmount(tx.amount);
      }
    }
    previous = prevTotal;
  }

  const bills: Array<{ rule: RecurringRuleRow; due: LocalDate }> = [];
  for (const rule of rules) {
    if (
      rule.deleted_at !== null ||
      paidRuleIds.has(rule.id) ||
      (rule.remaining_count !== null && rule.remaining_count <= 0)
    ) {
      continue;
    }
    const due = billDueDate(rule.day_of_month, period);
    if (due !== null && due >= thisMon && due <= thisSun) {
      bills.push({ rule, due });
    }
  }
  bills.sort(
    (a, b) =>
      a.due.localeCompare(b.due) ||
      a.rule.sort_order - b.rule.sort_order ||
      a.rule.name.localeCompare(b.rule.name),
  );

  return {
    start,
    end,
    total,
    previous,
    top,
    bills,
    showToday: dow <= 2,
  };
}

export function andList(items: string[]): string {
  if (items.length <= 1) {
    return items[0] ?? '';
  }
  if (items.length === 2) {
    return `${items[0]} dan ${items[1]}`;
  }
  return `${items.slice(0, -1).join(', ')}, dan ${items[items.length - 1]}`;
}

export function weeklyText(
  s: WeeklySummary,
  names: {
    category: (id: string) => string;
    bill: (rule: RecurringRuleRow) => string;
  },
): { title: string; body: string } {
  const title = `Ringkasan minggu lalu, ${formatDateShort(s.start)} sampai ${formatDateShort(s.end)}`;

  let cmp = '';
  if (s.previous !== null) {
    if (s.total === s.previous) {
      cmp = ', sama dengan minggu sebelumnya';
    } else if (s.total > s.previous) {
      cmp = `, naik ${formatRupiah(s.total - s.previous)} dari minggu sebelumnya`;
    } else {
      cmp = `, turun ${formatRupiah(s.previous - s.total)} dari minggu sebelumnya`;
    }
  }

  const top =
    s.top.length > 0
      ? ` Terbesar: ${andList(s.top.map((item) => `${names.category(item.categoryId)} ${formatRupiah(item.amount)}`))}.`
      : '';

  const bills =
    s.bills.length > 0
      ? ` Minggu ini ada ${s.bills.length} tagihan: ${andList(s.bills.map((item) => `${names.bill(item.rule)} ${formatDateShort(item.due)}`))}.`
      : ' Minggu ini tidak ada tagihan jatuh tempo.';

  return {
    title,
    body: `Uang keluar ${formatRupiah(s.total)}${cmp}.${top}${bills}`,
  };
}
