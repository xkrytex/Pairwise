import { describe, expect, it } from 'vitest';
import {
  payoffDebts,
  payoffPlan,
  payoffVerdict,
  type PayoffDebt,
  type PayoffResult,
} from '../../src/lib/payoff';
import type {
  DebtRow,
  RecurringRuleRow,
  TransactionRow,
} from '../../src/sync/tables';

const HOUSEHOLD_ID = '22222222-2222-4222-8222-222222222222';
const TODAY = '2026-12-08';

function sampleRules(): RecurringRuleRow[] {
  return [
    {
      id: 'r-motor',
      household_id: HOUSEHOLD_ID,
      hlc: '0001',
      updated_by: null,
      deleted_at: null,
      server_seq: 1,
      created_at: '2026-11-25T00:00:00.000Z',
      name: 'Cicilan motor',
      amount: '850000',
      day_of_month: 18,
      wallet_id: 'w-bca',
      category_id: null,
      is_subscription: false,
      remaining_count: 14,
      loan_principal: '16000000',
      loan_total_count: 24,
      sort_order: 0,
    },
    {
      id: 'r-hp',
      household_id: HOUSEHOLD_ID,
      hlc: '0002',
      updated_by: null,
      deleted_at: null,
      server_seq: 2,
      created_at: '2026-11-25T00:00:00.000Z',
      name: 'Cicilan HP',
      amount: '450000',
      day_of_month: 20,
      wallet_id: 'w-bca',
      category_id: null,
      is_subscription: false,
      remaining_count: 5,
      loan_principal: '4500000',
      loan_total_count: 12,
      sort_order: 1,
    },
    {
      id: 'r-listrik',
      household_id: HOUSEHOLD_ID,
      hlc: '0003',
      updated_by: null,
      deleted_at: null,
      server_seq: 3,
      created_at: '2026-11-25T00:00:00.000Z',
      name: 'Listrik',
      amount: '420000',
      day_of_month: 11,
      wallet_id: 'w-bca',
      category_id: null,
      is_subscription: false,
      remaining_count: null,
      loan_principal: null,
      loan_total_count: null,
      sort_order: 2,
    },
  ];
}

function sampleDebtRows(): DebtRow[] {
  return [
    {
      id: 'd-dewi',
      household_id: HOUSEHOLD_ID,
      hlc: '0004',
      updated_by: null,
      deleted_at: null,
      server_seq: 4,
      created_at: '2026-11-25T00:00:00.000Z',
      name: 'Kak Dewi',
      direction: 'owe',
      promise: null,
      sort_order: 0,
    },
    {
      id: 'd-budi',
      household_id: HOUSEHOLD_ID,
      hlc: '0005',
      updated_by: null,
      deleted_at: null,
      server_seq: 5,
      created_at: '2026-11-25T00:00:00.000Z',
      name: 'Budi',
      direction: 'lent',
      promise: 'Jan 2027',
      sort_order: 1,
    },
  ];
}

function sampleDebtTxs(): TransactionRow[] {
  return [
    {
      id: 'tx-dewi',
      household_id: HOUSEHOLD_ID,
      hlc: '0006',
      updated_by: null,
      deleted_at: null,
      server_seq: 6,
      created_at: '2026-11-25T00:00:00.000Z',
      kind: 'adjustment',
      occurred_on: '2026-11-25',
      wallet_id: 'w-bca',
      to_wallet_id: null,
      amount: '1000000',
      category_id: null,
      paid_by: 'u1',
      note: 'Pinjam dari Kak Dewi',
      tags: [],
      parent_id: null,
      splits: null,
      goal_id: null,
      rule_id: null,
      debt_id: 'd-dewi',
    },
    {
      id: 'tx-budi',
      household_id: HOUSEHOLD_ID,
      hlc: '0007',
      updated_by: null,
      deleted_at: null,
      server_seq: 7,
      created_at: '2026-11-25T00:00:00.000Z',
      kind: 'adjustment',
      occurred_on: '2026-11-25',
      wallet_id: 'w-bca',
      to_wallet_id: null,
      amount: '-500000',
      category_id: null,
      paid_by: 'u1',
      note: 'Dipinjamkan ke Budi',
      tags: [],
      parent_id: null,
      splits: null,
      goal_id: null,
      rule_id: null,
      debt_id: 'd-budi',
    },
  ];
}

describe('payoffDebts and payoffPlan', () => {
  it('returns null for empty debt list', () => {
    expect(payoffPlan([], 'rate', 500_000n)).toBeNull();
  });

  it('matches spec 18.3 and hitung-pelunasan-tahap2b.cjs reference numbers for extra 0, 500k, and 1M', () => {
    const debts = payoffDebts(
      sampleRules(),
      new Set(),
      sampleDebtRows(),
      sampleDebtTxs(),
      TODAY,
    );
    expect(debts.map((d) => d.name)).toEqual([
      'Cicilan motor',
      'Cicilan HP',
      'Utang ke Kak Dewi',
    ]);

    // extra = 0
    const rate0 = payoffPlan(debts, 'rate', 0n)!;
    const small0 = payoffPlan(debts, 'small', 0n)!;
    expect(rate0.months).toBe(12);
    expect(rate0.interest).toBe(1_583_000n);
    expect(small0.months).toBe(12);
    expect(small0.interest).toBe(1_689_000n);

    // extra = 500_000
    const rate500 = payoffPlan(debts, 'rate', 500_000n)!;
    const small500 = payoffPlan(debts, 'small', 500_000n)!;
    expect(rate500.months).toBe(9);
    expect(rate500.interest).toBe(1_127_000n);
    expect(rate500.order).toEqual([
      { name: 'Cicilan HP', doneMonth: 3 },
      { name: 'Cicilan motor', doneMonth: 8 },
      { name: 'Utang ke Kak Dewi', doneMonth: 9 },
    ]);
    expect(rate500.stuck).toEqual([]);
    expect(small500.months).toBe(9);
    expect(small500.interest).toBe(1_290_000n);
    expect(payoffVerdict(rate500, small500)).toBe(
      'Bunga tertinggi dulu lebih murah Rp164.000. Utang terkecil dulu terasa lebih cepat karena satu utang cepat hilang, tetapi bunganya lebih mahal.',
    );

    // extra = 1_000_000
    const rate1m = payoffPlan(debts, 'rate', 1_000_000n)!;
    const small1m = payoffPlan(debts, 'small', 1_000_000n)!;
    expect(rate1m.months).toBe(7);
    expect(rate1m.interest).toBe(893_000n);
    expect(small1m.months).toBe(7);
    expect(small1m.interest).toBe(1_022_000n);
  });

  it('stops immediately without 600-iteration loop when only zero-minimum debts exist with extra=0', () => {
    const onlyDewi: PayoffDebt[] = [
      {
        name: 'Utang ke Kak Dewi',
        balance: 1_000_000n,
        monthlyRate: 0,
        minPayment: 0n,
      },
    ];
    const start = performance.now();
    const res0 = payoffPlan(onlyDewi, 'rate', 0n)!;
    const elapsed = performance.now() - start;

    expect(elapsed).toBeLessThan(50);
    expect(res0.months).toBeNull();
    expect(res0.stuck).toEqual(['Utang ke Kak Dewi']);
    expect(res0.order).toEqual([{ name: 'Utang ke Kak Dewi', doneMonth: null }]);

    const res250 = payoffPlan(onlyDewi, 'rate', 250_000n)!;
    expect(res250.months).toBe(4);
    expect(res250.interest).toBe(0n);
    expect(res250.stuck).toEqual([]);
  });
});

describe('payoffVerdict', () => {
  const makeResult = (
    months: number | null,
    interestExact: number,
  ): PayoffResult => ({
    months,
    interest: BigInt(Math.ceil(interestExact / 1000) * 1000),
    interestExact,
    order: [],
    stuck: months === null ? ['Utang ke Kak Dewi'] : [],
  });

  it('returns null when both plans cannot finish', () => {
    expect(payoffVerdict(makeResult(null, 0), makeResult(null, 0))).toBeNull();
  });

  it('mentions both cheaper and faster when rate finishes sooner', () => {
    expect(
      payoffVerdict(makeResult(8, 1_000_000), makeResult(10, 1_250_000)),
    ).toBe(
      'Bunga tertinggi dulu lebih murah Rp250.000 dan lunas 2 bulan lebih cepat. Utang terkecil dulu terasa lebih cepat karena satu utang cepat hilang, tetapi bunganya lebih mahal.',
    );
  });

  it('mentions cheaper only when months are equal', () => {
    expect(
      payoffVerdict(makeResult(9, 1_126_445), makeResult(9, 1_289_551)),
    ).toBe(
      'Bunga tertinggi dulu lebih murah Rp164.000. Utang terkecil dulu terasa lebih cepat karena satu utang cepat hilang, tetapi bunganya lebih mahal.',
    );
  });

  it('says results are nearly the same when diff <= 1000 and months equal', () => {
    expect(
      payoffVerdict(makeResult(5, 100_000), makeResult(5, 100_500)),
    ).toBe(
      'Untuk utang sekarang, kedua cara hasilnya hampir sama. Pilih yang paling mudah kamu jalankan.',
    );
  });
});
