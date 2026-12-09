import { describe, expect, it } from 'vitest';
import { periodFor } from '../../src/lib/period';
import {
  budgetFor,
  catStatus,
  incomeTotal,
  pace,
  reserve,
  saveTarget,
} from '../../src/lib/plan';
import type { BudgetRow, GoalRow } from '../../src/sync/tables';

const HOUSEHOLD_ID = '22222222-2222-4222-8222-222222222222';

function makeBudget(
  id: string,
  overrides: Partial<BudgetRow> = {},
): BudgetRow {
  return {
    id,
    household_id: HOUSEHOLD_ID,
    hlc: '000000000000001-00000-00000000000000000000000000000001',
    updated_by: null,
    deleted_at: null,
    server_seq: 1,
    created_at: '2026-11-25T00:00:00.000Z',
    category_id: 'cat-dapur',
    period_start: '2026-11-25',
    amount: '1500000',
    ...overrides,
  };
}

function makeGoal(id: string, overrides: Partial<GoalRow> = {}): GoalRow {
  return {
    id,
    household_id: HOUSEHOLD_ID,
    hlc: '000000000000001-00000-00000000000000000000000000000001',
    updated_by: null,
    deleted_at: null,
    server_seq: 1,
    created_at: '2026-11-25T00:00:00.000Z',
    name: 'Dana darurat',
    kind: 'regular',
    target_amount: '10000000',
    target_months: null,
    deadline: '2027-07',
    monthly_contribution: '1000000',
    opening_amount: '0',
    sort_order: 0,
    ...overrides,
  };
}

describe('budgetFor', () => {
  it('returns 0n when no active budget matches the category on or before periodStart', () => {
    const budgets = [
      makeBudget('b-other', { category_id: 'cat-jajan', amount: '600000' }),
      makeBudget('b-future', { period_start: '2026-12-25', amount: '900000' }),
    ];
    expect(budgetFor(budgets, 'cat-dapur', '2026-11-25')).toBe(0n);
  });

  it('carries forward prior period budget and lets current period budget override it', () => {
    const prior = makeBudget('b-prior', {
      period_start: '2026-10-25',
      amount: '1200000',
    });
    expect(budgetFor([prior], 'cat-dapur', '2026-11-25')).toBe(1200000n);

    const current = makeBudget('b-current', {
      period_start: '2026-11-25',
      amount: '1500000',
    });
    expect(budgetFor([prior, current], 'cat-dapur', '2026-11-25')).toBe(
      1500000n,
    );
  });

  it('breaks ties on identical period_start by highest hlc and ignores soft-deleted rows', () => {
    const older = makeBudget('b-1', {
      period_start: '2026-11-25',
      hlc: '000000000000100-00000-00000000000000000000000000000001',
      amount: '1400000',
    });
    const newer = makeBudget('b-2', {
      period_start: '2026-11-25',
      hlc: '000000000000200-00000-00000000000000000000000000000001',
      amount: '1650000',
    });
    const deletedNewer = makeBudget('b-3', {
      period_start: '2026-11-25',
      hlc: '000000000000300-00000-00000000000000000000000000000001',
      amount: '9999999',
      deleted_at: '2026-12-01T00:00:00.000Z',
    });

    expect(
      budgetFor([older, newer, deletedNewer], 'cat-dapur', '2026-11-25'),
    ).toBe(1650000n);
  });
});

describe('pace', () => {
  const period = periodFor(25, '2026-12-08');

  it('computes outDate and uncovered days from bigint rate', () => {
    expect(
      pace({
        period,
        today: '2026-12-08',
        varSpent: 1400000n,
        paidBills: 0n,
        unpaidBills: 0n,
        planTotal: 2500000n,
      }),
    ).toEqual({
      spent: 1400000n,
      left: 1100000n,
      lastDay: 25,
      uncovered: 5,
      outDate: '2026-12-20',
      noPlan: false,
    });
  });

  it('accounts for paidBills and unpaidBills and caps at period length when covered', () => {
    expect(
      pace({
        period,
        today: '2026-12-08',
        varSpent: 700000n,
        paidBills: 300000n,
        unpaidBills: 200000n,
        planTotal: 3000000n,
      }),
    ).toEqual({
      spent: 1000000n,
      left: 1800000n,
      lastDay: 30,
      uncovered: 0,
      outDate: null,
      noPlan: false,
    });
  });

  it('sets lastDay to idx when left <= 0n', () => {
    expect(
      pace({
        period,
        today: '2026-12-08',
        varSpent: 2000000n,
        paidBills: 500000n,
        unpaidBills: 200000n,
        planTotal: 2500000n,
      }),
    ).toEqual({
      spent: 2500000n,
      left: -200000n,
      lastDay: 14,
      uncovered: 16,
      outDate: '2026-12-09',
      noPlan: false,
    });

    expect(
      pace({
        period,
        today: '2026-12-24',
        varSpent: 2500000n,
        paidBills: 0n,
        unpaidBills: 0n,
        planTotal: 2500000n,
      }),
    ).toEqual({
      spent: 2500000n,
      left: 0n,
      lastDay: 30,
      uncovered: 0,
      outDate: null,
      noPlan: false,
    });
  });

  it('covers full period when varSpent is 0n', () => {
    expect(
      pace({
        period,
        today: '2026-12-08',
        varSpent: 0n,
        paidBills: 350000n,
        unpaidBills: 150000n,
        planTotal: 2500000n,
      }),
    ).toEqual({
      spent: 350000n,
      left: 2000000n,
      lastDay: 30,
      uncovered: 0,
      outDate: null,
      noPlan: false,
    });
  });

  it('flags noPlan and covers full period when planTotal is 0n', () => {
    expect(
      pace({
        period,
        today: '2026-12-08',
        varSpent: 100000n,
        paidBills: 0n,
        unpaidBills: 0n,
        planTotal: 0n,
      }),
    ).toEqual({
      spent: 100000n,
      left: -100000n,
      lastDay: 30,
      uncovered: 0,
      outDate: null,
      noPlan: true,
    });
  });

  it('clamps today inside period bounds when calculating day index', () => {
    expect(
      pace({
        period,
        today: '2026-11-20',
        varSpent: 100000n,
        paidBills: 0n,
        unpaidBills: 0n,
        planTotal: 1000000n,
      }),
    ).toEqual({
      spent: 100000n,
      left: 900000n,
      lastDay: 10,
      uncovered: 20,
      outDate: '2026-12-05',
      noPlan: false,
    });

    expect(
      pace({
        period,
        today: '2026-12-30',
        varSpent: 3000000n,
        paidBills: 0n,
        unpaidBills: 0n,
        planTotal: 2500000n,
      }),
    ).toEqual({
      spent: 3000000n,
      left: -500000n,
      lastDay: 30,
      uncovered: 0,
      outDate: null,
      noPlan: false,
    });
  });
});

describe('catStatus', () => {
  it('returns over when spent exceeds plan', () => {
    expect(catStatus(600000n, 648000n, 14, 30)).toEqual({
      kind: 'over',
      amount: 48000n,
      text: 'lewat Rp48.000',
      sortKey: 368000n,
    });
  });

  it('returns fast with ceil1k rounding when ahead by more than 5% of plan', () => {
    expect(catStatus(1500000n, 820000n, 14, 30)).toEqual({
      kind: 'fast',
      amount: 120000n,
      text: 'Rp120.000 lebih cepat',
      sortKey: 120000n,
    });

    expect(catStatus(1000000n, 580500n, 15, 30)).toEqual({
      kind: 'fast',
      amount: 81000n,
      text: 'Rp81.000 lebih cepat',
      sortKey: 80500n,
    });
  });

  it('returns ok when within or at the 5% pace tolerance', () => {
    expect(catStatus(1000000n, 550000n, 15, 30)).toEqual({
      kind: 'ok',
      amount: 0n,
      text: 'sesuai jadwal',
      sortKey: 50000n,
    });

    expect(catStatus(500000n, 230000n, 14, 30)).toEqual({
      kind: 'ok',
      amount: 0n,
      text: 'sesuai jadwal',
      sortKey: -3333n,
    });
  });

  it('handles zero category plan cleanly', () => {
    expect(catStatus(0n, 0n, 14, 30)).toEqual({
      kind: 'ok',
      amount: 0n,
      text: 'sesuai jadwal',
      sortKey: 0n,
    });

    expect(catStatus(0n, 50000n, 14, 30)).toEqual({
      kind: 'over',
      amount: 50000n,
      text: 'lewat Rp50.000',
      sortKey: 50000n,
    });
  });
});

describe('incomeTotal, saveTarget, and reserve', () => {
  it('incomeTotal sums expectedIncome for fixed and monthlyAllowance for irregular members', () => {
    expect(
      incomeTotal([
        {
          incomeKind: 'fixed',
          monthlyAllowance: null,
          expectedIncome: 8000000n,
        },
        {
          incomeKind: 'irregular',
          monthlyAllowance: 1500000n,
          expectedIncome: null,
        },
        {
          incomeKind: 'fixed',
          monthlyAllowance: 500000n,
          expectedIncome: null,
        },
        {
          incomeKind: 'irregular',
          monthlyAllowance: null,
        },
      ]),
    ).toBe(9500000n);
  });

  it('saveTarget uses max of rounded percentage and active goals monthly contributions', () => {
    const activeGoal = makeGoal('g1', { monthly_contribution: '2000000' });
    const annualGoal = makeGoal('g-annual', {
      kind: 'annual',
      monthly_contribution: '5000000',
    });
    const deletedGoal = makeGoal('g2', {
      monthly_contribution: '5000000',
      deleted_at: '2026-12-01T00:00:00.000Z',
    });

    expect(saveTarget(8000000n, 20, [activeGoal, annualGoal, deletedGoal])).toBe(
      2000000n,
    );
    expect(saveTarget(8000000n, 20, [])).toBe(1600000n);
    expect(saveTarget(105n, 10, [])).toBe(11n);
    expect(saveTarget(104n, 10, [])).toBe(10n);
  });

  it('reserve returns income minus save and planTotal', () => {
    expect(reserve(8000000n, 1600000n, 5000000n)).toBe(1400000n);
    expect(reserve(8000000n, 1600000n, 7000000n)).toBe(-600000n);
  });
});
