import type { HouseholdMember } from '../household/household';
import {
  toAmount,
  type RecurringRuleRow,
  type TransactionRow,
} from '../sync/tables';
import { diffDays, type LocalDate } from './dates';
import { inPeriod } from './ledger';
import { billDueDate, type Period } from './period';

export type SalaryReminderMember = Pick<
  HouseholdMember,
  'userId' | 'incomeKind' | 'monthlyAllowance'
> & {
  expectedIncome?: bigint | null;
};

export type SalaryReminder = {
  incomeName: string;
  amount: bigint;
  walletName: string;
};

export type BillReminder = {
  rule: RecurringRuleRow;
  due: LocalDate;
  lateDays: number;
  walletName: string;
  balance: bigint;
  shortfall: bigint;
};

export function salaryReminder(args: {
  me: SalaryReminderMember;
  period: Period;
  today: LocalDate;
  txs: TransactionRow[];
  salaryCategoryId: string | null;
  defaultWalletName: string;
  snoozedOn: LocalDate | null;
}): SalaryReminder | null {
  const {
    me,
    period,
    today,
    txs,
    salaryCategoryId,
    defaultWalletName,
    snoozedOn,
  } = args;

  if (
    me.incomeKind !== 'fixed' ||
    me.expectedIncome === null ||
    me.expectedIncome === undefined ||
    me.expectedIncome <= 0n ||
    today !== period.start ||
    snoozedOn === today
  ) {
    return null;
  }

  const alreadyRecorded = txs.some(
    (tx) =>
      tx.kind === 'income' &&
      inPeriod(tx, period) &&
      tx.category_id === salaryCategoryId &&
      tx.paid_by === me.userId,
  );
  if (alreadyRecorded) {
    return null;
  }

  return {
    incomeName: 'Gaji',
    amount: me.expectedIncome,
    walletName: defaultWalletName,
  };
}

export function billReminders(args: {
  rules: RecurringRuleRow[];
  period: Period;
  today: LocalDate;
  paidRuleIds: Set<string>;
  balances: Map<string, bigint>;
  walletNames: Map<string, string>;
  fallbackWalletId: string | null;
  snoozed: Map<string, LocalDate>;
}): BillReminder[] {
  const {
    rules,
    period,
    today,
    paidRuleIds,
    balances,
    walletNames,
    fallbackWalletId,
    snoozed,
  } = args;

  const reminders: BillReminder[] = [];

  for (const rule of rules) {
    if (
      rule.deleted_at !== null ||
      (rule.remaining_count !== null && rule.remaining_count <= 0) ||
      paidRuleIds.has(rule.id) ||
      snoozed.get(rule.id) === today
    ) {
      continue;
    }

    const due = billDueDate(rule.day_of_month, period);
    if (due === null || due > today) {
      continue;
    }

    const effectiveWalletId = rule.wallet_id ?? fallbackWalletId;
    const balance = effectiveWalletId
      ? (balances.get(effectiveWalletId) ?? 0n)
      : 0n;
    const walletName =
      (effectiveWalletId ? walletNames.get(effectiveWalletId) : undefined) ??
      'Dompet';
    const amount = toAmount(rule.amount);
    const shortfall = amount > balance ? amount - balance : 0n;

    reminders.push({
      rule,
      due,
      lateDays: diffDays(due, today),
      walletName,
      balance,
      shortfall,
    });
  }

  reminders.sort((a, b) => {
    if (a.due !== b.due) {
      return a.due < b.due ? -1 : 1;
    }
    if (a.rule.sort_order !== b.rule.sort_order) {
      return a.rule.sort_order - b.rule.sort_order;
    }
    return a.rule.name.localeCompare(b.rule.name);
  });

  return reminders;
}
