import { describe, expect, it } from 'vitest';
import { periodFor } from '../../src/lib/period';
import { weeklySummary, weeklyText } from '../../src/lib/weekly';
import type { RecurringRuleRow, TransactionRow } from '../../src/sync/tables';

const HOUSEHOLD_ID = '22222222-2222-4222-8222-222222222222';

function makeTx(
  id: string,
  overrides: Partial<TransactionRow> = {},
): TransactionRow {
  return {
    id,
    household_id: HOUSEHOLD_ID,
    hlc: '0001',
    updated_by: null,
    deleted_at: null,
    server_seq: 1,
    created_at: '2026-12-01T00:00:00.000Z',
    kind: 'expense',
    occurred_on: '2026-12-01',
    wallet_id: 'w-bca',
    to_wallet_id: null,
    amount: '100000',
    category_id: 'cat-dapur',
    paid_by: 'u1',
    note: 'Belanja',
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
  dayOfMonth: number,
  overrides: Partial<RecurringRuleRow> = {},
): RecurringRuleRow {
  return {
    id,
    household_id: HOUSEHOLD_ID,
    hlc: '0001',
    updated_by: null,
    deleted_at: null,
    server_seq: 1,
    created_at: '2026-11-25T00:00:00.000Z',
    name,
    amount: '420000',
    day_of_month: dayOfMonth,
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

describe('weeklySummary and weeklyText', () => {
  const period = periodFor(25, '2026-12-07');

  it('computes last full Mon-Sun range, split top categories, upcoming bills, and showToday', () => {
    const txs: TransactionRow[] = [
      // Inside 30 Nov - 6 Des
      makeTx('t-split', {
        occurred_on: '2026-11-30',
        amount: '300000',
        category_id: 'cat-dapur',
        splits: [
          { category_id: 'cat-dapur', amount: '200000' },
          { category_id: 'cat-anak', amount: '100000' },
        ],
      }),
      makeTx('t-jajan', {
        occurred_on: '2026-12-02',
        amount: '150000',
        category_id: 'cat-jajan',
      }),
      makeTx('t-trans', {
        occurred_on: '2026-12-04',
        amount: '50000',
        category_id: 'cat-trans',
      }),
      makeTx('t-bill', {
        occurred_on: '2026-12-06',
        amount: '55000',
        category_id: null,
        rule_id: 'r-spotify',
      }),
      // Payment from savings wallet (annual) -> excluded from weekly total and top
      makeTx('t-annual-fund', {
        occurred_on: '2026-12-05',
        wallet_id: 'w-save',
        amount: '450000',
        category_id: null,
        goal_id: 'g-stnk',
      }),
      // Shortfall from daily wallet (annual) -> included in weekly total, excluded from top
      makeTx('t-annual-shortfall', {
        occurred_on: '2026-12-05',
        wallet_id: 'w-bca',
        amount: '150000',
        category_id: null,
        goal_id: 'g-stnk',
      }),
      // Outside range (this Monday)
      makeTx('t-this-week', {
        occurred_on: '2026-12-07',
        amount: '80000',
        category_id: 'cat-dapur',
      }),
    ];

    const listrik = makeRule('r-listrik', 'Listrik', 11);
    const bpjs = makeRule('r-bpjs', 'BPJS', 15);
    const spotify = makeRule('r-spotify', 'Spotify', 6);
    const paidOffInstallment = makeRule('r-done', 'Cicilan lunas', 9, {
      remaining_count: 0,
    });

    const summary = weeklySummary({
      today: '2026-12-07',
      txs,
      rules: [listrik, bpjs, spotify, paidOffInstallment],
      paidRuleIds: new Set(['r-spotify']),
      period,
      firstRecordOn: '2026-11-25',
      savingsWalletIds: new Set(['w-save']),
    });

    expect(summary.start).toBe('2026-11-30');
    expect(summary.end).toBe('2026-12-06');
    expect(summary.total).toBe(705_000n);
    expect(summary.previous).toBeNull();
    expect(summary.top).toEqual([
      { categoryId: 'cat-dapur', amount: 200_000n },
      { categoryId: 'cat-jajan', amount: 150_000n },
      { categoryId: 'cat-anak', amount: 100_000n },
    ]);
    expect(summary.bills).toEqual([{ rule: listrik, due: '2026-12-11' }]);
    expect(summary.showToday).toBe(true);

    const catNames: Record<string, string> = {
      'cat-dapur': 'Dapur',
      'cat-jajan': 'Jajan',
      'cat-anak': 'Anak',
    };
    expect(
      weeklyText(summary, {
        category: (id) => catNames[id] ?? id,
        bill: (r) => r.name,
      }),
    ).toEqual({
      title: 'Ringkasan minggu lalu, 30 Nov sampai 6 Des',
      body: 'Uang keluar Rp705.000. Terbesar: Dapur Rp200.000, Jajan Rp150.000, dan Anak Rp100.000. Minggu ini ada 1 tagihan: Listrik 11 Des.',
    });
  });

  it('computes previous week comparison when firstRecordOn <= start - 7 and hides on Thursday', () => {
    const txs: TransactionRow[] = [
      makeTx('t-prev', { occurred_on: '2026-11-24', amount: '400000' }),
      makeTx('t-curr', { occurred_on: '2026-12-02', amount: '550000' }),
    ];

    const thuSummary = weeklySummary({
      today: '2026-12-10',
      txs,
      rules: [],
      paidRuleIds: new Set(),
      period,
      firstRecordOn: '2026-11-23',
    });

    expect(thuSummary.showToday).toBe(false);
    expect(thuSummary.previous).toBe(400_000n);
    expect(
      weeklyText(thuSummary, {
        category: () => 'Dapur',
        bill: (r) => r.name,
      }),
    ).toEqual({
      title: 'Ringkasan minggu lalu, 30 Nov sampai 6 Des',
      body: 'Uang keluar Rp550.000, naik Rp150.000 dari minggu sebelumnya. Terbesar: Dapur Rp550.000. Minggu ini tidak ada tagihan jatuh tempo.',
    });
  });
});
