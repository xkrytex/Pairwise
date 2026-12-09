import { describe, expect, it } from 'vitest';
import { periodFor } from '../../src/lib/period';
import {
  billReminders,
  salaryReminder,
  type SalaryReminderMember,
} from '../../src/lib/reminders';
import type { RecurringRuleRow, TransactionRow } from '../../src/sync/tables';

const HOUSEHOLD_ID = '22222222-2222-4222-8222-222222222222';

function makeMember(
  overrides: Partial<SalaryReminderMember> = {},
): SalaryReminderMember {
  return {
    userId: 'u-me',
    incomeKind: 'fixed',
    monthlyAllowance: null,
    expectedIncome: 8000000n,
    ...overrides,
  };
}

function makeTx(
  id: string,
  overrides: Partial<TransactionRow> = {},
): TransactionRow {
  return {
    id,
    household_id: HOUSEHOLD_ID,
    hlc: '000000000000001-00000-00000000000000000000000000000001',
    updated_by: 'u-me',
    deleted_at: null,
    server_seq: 1,
    created_at: '2026-11-25T08:00:00.000Z',
    kind: 'income',
    occurred_on: '2026-11-25',
    wallet_id: 'w-bca',
    to_wallet_id: null,
    amount: '8000000',
    category_id: 'cat-gaji',
    paid_by: 'u-me',
    note: 'Gaji',
    tags: [],
    parent_id: null,
    splits: null,
    goal_id: null,
    rule_id: null,
    debt_id: null,
    ...overrides,
  };
}

function makeRule(
  id: string,
  name: string,
  overrides: Partial<RecurringRuleRow> = {},
): RecurringRuleRow {
  return {
    id,
    household_id: HOUSEHOLD_ID,
    hlc: '000000000000001-00000-00000000000000000000000000000001',
    updated_by: 'u-me',
    deleted_at: null,
    server_seq: 1,
    created_at: '2026-11-25T00:00:00.000Z',
    name,
    amount: '350000',
    day_of_month: 27,
    wallet_id: 'w-bca',
    category_id: null,
    is_subscription: false,
    remaining_count: null,
    loan_principal: null,
    loan_total_count: null,
    sort_order: 0,
    ...overrides,
  };
}

describe('salaryReminder', () => {
  const period = periodFor(25, '2026-11-25');

  it('appears on the first day of the period for fixed income not yet recorded or snoozed', () => {
    expect(
      salaryReminder({
        me: makeMember(),
        period,
        today: '2026-11-25',
        txs: [],
        salaryCategoryId: 'cat-gaji',
        defaultWalletName: 'BCA Kamu',
        snoozedOn: null,
      }),
    ).toEqual({
      incomeName: 'Gaji',
      amount: 8000000n,
      walletName: 'BCA Kamu',
    });
  });

  it('returns null when already recorded, snoozed today, not first day, irregular, or expectedIncome is null', () => {
    const baseArgs = {
      me: makeMember(),
      period,
      today: '2026-11-25',
      txs: [] as TransactionRow[],
      salaryCategoryId: 'cat-gaji',
      defaultWalletName: 'BCA Kamu',
      snoozedOn: null,
    };

    // Already recorded by this member in this period.
    expect(
      salaryReminder({
        ...baseArgs,
        txs: [makeTx('t-gaji')],
      }),
    ).toBeNull();

    // Partner's salary, non-salary income, yesterday snooze, or soft-deleted salary does not suppress my reminder.
    expect(
      salaryReminder({
        ...baseArgs,
        snoozedOn: '2026-11-24',
        txs: [
          makeTx('t-partner', { paid_by: 'u-rina' }),
          makeTx('t-bonus', { category_id: 'cat-thr' }),
          makeTx('t-deleted', { deleted_at: '2026-11-25T09:00:00.000Z' }),
        ],
      }),
    ).not.toBeNull();

    // Snoozed today.
    expect(
      salaryReminder({
        ...baseArgs,
        snoozedOn: '2026-11-25',
      }),
    ).toBeNull();

    // Not the first day of the period.
    expect(
      salaryReminder({
        ...baseArgs,
        today: '2026-11-26',
      }),
    ).toBeNull();

    // Irregular income.
    expect(
      salaryReminder({
        ...baseArgs,
        me: makeMember({ incomeKind: 'irregular', monthlyAllowance: 1500000n }),
      }),
    ).toBeNull();

    // expectedIncome is null or undefined.
    expect(
      salaryReminder({
        ...baseArgs,
        me: makeMember({ expectedIncome: null }),
      }),
    ).toBeNull();
    expect(
      salaryReminder({
        ...baseArgs,
        me: {
          userId: 'u-me',
          incomeKind: 'fixed',
          monthlyAllowance: null,
        },
      }),
    ).toBeNull();
  });
});

describe('billReminders', () => {
  const period = periodFor(25, '2026-12-14');
  const balances = new Map<string, bigint>([
    ['w-bca', 200000n],
    ['w-bri', 500000n],
  ]);
  const walletNames = new Map<string, string>([
    ['w-bca', 'BCA Kamu'],
    ['w-bri', 'BRI Rina'],
  ]);

  it('includes bills due today and overdue bills with exact lateDays and shortfall, ordered by due date', () => {
    const dueToday = makeRule('r-today', 'BPJS', {
      day_of_month: 14,
      amount: '150000',
      wallet_id: 'w-bri',
    });
    const late3Days = makeRule('r-late', 'Listrik', {
      day_of_month: 11,
      amount: '420000',
      wallet_id: 'w-bca',
    });
    const fallbackWalletRule = makeRule('r-fallback', 'Air PDAM', {
      day_of_month: 12,
      amount: '120000',
      wallet_id: null,
    });
    const futureRule = makeRule('r-future', 'Cicilan', {
      day_of_month: 20,
      amount: '450000',
      remaining_count: 5,
    });
    const paidRule = makeRule('r-paid', 'Internet', {
      day_of_month: 27,
      amount: '350000',
    });
    const snoozedRule = makeRule('r-snoozed', 'Netflix', {
      day_of_month: 29,
      amount: '65000',
    });
    const finishedInstallment = makeRule('r-done', 'Cicilan Lunas', {
      day_of_month: 10,
      amount: '300000',
      remaining_count: 0,
    });
    const deletedRule = makeRule('r-del', 'Majalah', {
      day_of_month: 10,
      amount: '50000',
      deleted_at: '2026-12-01T00:00:00.000Z',
    });

    const reminders = billReminders({
      rules: [
        dueToday,
        futureRule,
        paidRule,
        snoozedRule,
        finishedInstallment,
        deletedRule,
        fallbackWalletRule,
        late3Days,
      ],
      period,
      today: '2026-12-14',
      paidRuleIds: new Set(['r-paid']),
      balances,
      walletNames,
      fallbackWalletId: 'w-bca',
      snoozed: new Map([['r-snoozed', '2026-12-14']]),
    });

    expect(reminders).toEqual([
      {
        rule: late3Days,
        due: '2026-12-11',
        lateDays: 3,
        walletName: 'BCA Kamu',
        balance: 200000n,
        shortfall: 220000n,
      },
      {
        rule: fallbackWalletRule,
        due: '2026-12-12',
        lateDays: 2,
        walletName: 'BCA Kamu',
        balance: 200000n,
        shortfall: 0n,
      },
      {
        rule: dueToday,
        due: '2026-12-14',
        lateDays: 0,
        walletName: 'BRI Rina',
        balance: 500000n,
        shortfall: 0n,
      },
    ]);
  });

  it('breaks ties by sort_order then name, includes yesterday snooze, and handles negative balances', () => {
    const negativeWalletBalances = new Map<string, bigint>([
      ['w-bca', -50000n],
    ]);
    const ruleB = makeRule('r-b', 'Zeta', {
      day_of_month: 14,
      amount: '100000',
      sort_order: 2,
      wallet_id: 'w-bca',
    });
    const ruleA = makeRule('r-a', 'Beta', {
      day_of_month: 14,
      amount: '100000',
      sort_order: 1,
      wallet_id: 'w-bca',
    });
    const ruleC = makeRule('r-c', 'Alpha', {
      day_of_month: 14,
      amount: '100000',
      sort_order: 1,
      wallet_id: 'w-bca',
    });

    const reminders = billReminders({
      rules: [ruleB, ruleA, ruleC],
      period,
      today: '2026-12-14',
      paidRuleIds: new Set(),
      balances: negativeWalletBalances,
      walletNames,
      fallbackWalletId: 'w-bca',
      snoozed: new Map([['r-a', '2026-12-13']]),
    });

    expect(reminders.map((r) => r.rule.id)).toEqual(['r-c', 'r-a', 'r-b']);
    expect(reminders[0].shortfall).toBe(150000n);
  });
});
