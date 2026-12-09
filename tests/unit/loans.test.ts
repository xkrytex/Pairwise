import { describe, expect, it } from 'vitest';
import {
  installmentMonthly,
  installmentRatio,
  loanInfo,
  loanRate,
  loanReading,
  ratioLevel,
} from '../../src/lib/loans';
import type { RecurringRuleRow } from '../../src/sync/tables';

const HOUSEHOLD_ID = '22222222-2222-4222-8222-222222222222';

function makeRule(
  id: string,
  overrides: Partial<RecurringRuleRow> = {},
): RecurringRuleRow {
  return {
    id,
    household_id: HOUSEHOLD_ID,
    hlc: '000000000000001-00000-00000000000000000000000000000001',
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
    ...overrides,
  };
}

describe('loanRate', () => {
  it('solves annuity monthly rate via bisection within 1e-6 for sample loans', () => {
    expect(loanRate(16_000_000n, 850_000n, 24)).toBeCloseTo(0.020423, 6);
    expect(loanRate(4_500_000n, 450_000n, 12)).toBeCloseTo(0.029229, 6);
  });

  it('returns 0 when zero-interest or invalid inputs', () => {
    expect(loanRate(5_000_000n, 500_000n, 10)).toBe(0);
    expect(loanRate(5_000_000n, 400_000n, 10)).toBe(0);
    expect(loanRate(0n, 500_000n, 10)).toBe(0);
    expect(loanRate(5_000_000n, 0n, 10)).toBe(0);
    expect(loanRate(5_000_000n, 500_000n, 0)).toBe(0);
  });
});

describe('loanInfo', () => {
  const today = '2026-12-08';

  it('computes full loan info for Cicilan motor unpaid this period', () => {
    const motor = makeRule('r-motor');
    const info = loanInfo(motor, false, today);

    expect(info.known).toBe(true);
    expect(info.remainingPay).toBe(11_900_000n);
    expect(info.lastMonth).toBe('2028-01');
    expect(info.monthlyRate).toBeCloseTo(0.020423, 6);
    expect(Number(info.remainingPrincipal)).toBeGreaterThanOrEqual(10_259_716);
    expect(Number(info.remainingPrincipal)).toBeLessThanOrEqual(10_259_718);
    expect(info.cost).toBe(4_400_000n);
    expect(info.costPct).toBeCloseTo(27.5, 4);
  });

  it('shifts lastMonth forward by one month when already paid this period', () => {
    const hp = makeRule('r-hp', {
      name: 'Cicilan HP',
      amount: '450000',
      remaining_count: 5,
      loan_principal: '4500000',
      loan_total_count: 12,
    });
    expect(loanInfo(hp, false, today).lastMonth).toBe('2027-04');
    expect(loanInfo(hp, true, today).lastMonth).toBe('2027-05');
  });

  it('falls back to known=false and remainingPay when loan fields are missing', () => {
    const plain = makeRule('r-plain', {
      amount: '300000',
      remaining_count: 6,
      loan_principal: null,
      loan_total_count: null,
    });
    const info = loanInfo(plain, false, today);

    expect(info).toEqual({
      remainingPay: 1_800_000n,
      lastMonth: '2027-05',
      known: false,
      monthlyRate: 0,
      remainingPrincipal: 1_800_000n,
      cost: null,
      costPct: null,
    });
  });

  it('handles partial or anomalous loan fields without NaN or Infinity', () => {
    const onlyPrincipal = makeRule('r-one', {
      loan_principal: '16000000',
      loan_total_count: null,
    });
    expect(loanInfo(onlyPrincipal, false, today).known).toBe(false);

    const totalBelowPrincipal = makeRule('r-low', {
      amount: '400000',
      remaining_count: 5,
      loan_principal: '5000000',
      loan_total_count: 10,
    });
    const lowInfo = loanInfo(totalBelowPrincipal, false, today);
    expect(lowInfo.monthlyRate).toBe(0);
    expect(lowInfo.remainingPrincipal).toBe(2_000_000n);
    expect(Number.isFinite(lowInfo.costPct!)).toBe(true);

    const totalBelowRemaining = makeRule('r-bad-rem', {
      amount: '850000',
      remaining_count: 14,
      loan_principal: '5000000',
      loan_total_count: 10,
    });
    const badRem = loanInfo(totalBelowRemaining, false, today);
    expect(Number.isFinite(badRem.monthlyRate)).toBe(true);
    expect(badRem.remainingPrincipal > 0n).toBe(true);

    const readingPartial = loanReading({
      amount: 850_000n,
      principal: 16_000_000n,
      totalCount: null,
      otherMonthly: 0n,
      income: 9_500_000n,
      installment: true,
    });
    expect(readingPartial).toHaveLength(1);
    expect(readingPartial[0].text).toContain('9%');
  });
});

describe('installmentMonthly, installmentRatio, and ratioLevel', () => {
  it('sums active rules with remaining_count > 0 only', () => {
    const rules = [
      makeRule('r-motor', { amount: '850000', remaining_count: 14 }),
      makeRule('r-hp', { amount: '450000', remaining_count: 5 }),
      makeRule('r-monthly', { amount: '350000', remaining_count: null }),
      makeRule('r-done', { amount: '200000', remaining_count: 0 }),
      makeRule('r-del', {
        amount: '900000',
        remaining_count: 10,
        deleted_at: '2026-12-01T00:00:00.000Z',
      }),
    ];
    expect(installmentMonthly(rules)).toBe(1_300_000n);
  });

  it('computes rounded ratio percentage and 0 when income is 0', () => {
    expect(installmentRatio(1_300_000n, 9_500_000n)).toBe(14);
    expect(installmentRatio(3_950_000n, 9_500_000n)).toBe(42);
    expect(installmentRatio(1_300_000n, 0n)).toBe(0);
  });

  it('classifies ratioLevel thresholds at 30 and 40', () => {
    expect(ratioLevel(0)).toBe('ok');
    expect(ratioLevel(30)).toBe('ok');
    expect(ratioLevel(31)).toBe('warn');
    expect(ratioLevel(40)).toBe('warn');
    expect(ratioLevel(41)).toBe('over');
  });
});

describe('loanReading', () => {
  it('builds cost + safe ratio reading for loan with interest', () => {
    expect(
      loanReading({
        amount: 850_000n,
        principal: 16_000_000n,
        totalCount: 24,
        otherMonthly: 450_000n,
        income: 9_500_000n,
        installment: true,
      }),
    ).toEqual([
      {
        text: 'Total dibayar Rp20.400.000 untuk pinjaman Rp16.000.000. Bunga dan biaya Rp4.400.000, sekitar 28% dari pinjaman.',
        warn: false,
      },
      {
        text: 'Setelah cicilan ini, cicilan memakai 14% uang masuk.',
        warn: false,
      },
    ]);
  });

  it('reports zero-interest loans cleanly', () => {
    expect(
      loanReading({
        amount: 500_000n,
        principal: 5_000_000n,
        totalCount: 10,
        otherMonthly: 0n,
        income: 9_500_000n,
        installment: true,
      }),
    ).toEqual([
      {
        text: 'Total dibayar Rp5.000.000 untuk pinjaman Rp5.000.000, tanpa bunga.',
        warn: false,
      },
      {
        text: 'Setelah cicilan ini, cicilan memakai 5% uang masuk.',
        warn: false,
      },
    ]);
  });

  it('flags warn=true when ratio exceeds 30% or 40%', () => {
    expect(
      loanReading({
        amount: 2_650_000n,
        principal: null,
        totalCount: null,
        otherMonthly: 1_300_000n,
        income: 9_500_000n,
        installment: true,
      }),
    ).toEqual([
      {
        text: 'Setelah cicilan ini, cicilan memakai 42% uang masuk. Di atas batas aman 40%.',
        warn: true,
      },
    ]);

    expect(
      loanReading({
        amount: 2_000_000n,
        principal: null,
        totalCount: null,
        otherMonthly: 1_300_000n,
        income: 9_500_000n,
        installment: true,
      }),
    ).toEqual([
      {
        text: 'Setelah cicilan ini, cicilan memakai 35% uang masuk. Di atas batas yang disarankan 30%.',
        warn: true,
      },
    ]);
  });

  it('omits ratio sentence when income is 0 or rule is not an installment', () => {
    expect(
      loanReading({
        amount: 850_000n,
        principal: 16_000_000n,
        totalCount: 24,
        otherMonthly: 450_000n,
        income: 0n,
        installment: true,
      }),
    ).toHaveLength(1);

    expect(
      loanReading({
        amount: 850_000n,
        principal: null,
        totalCount: null,
        otherMonthly: 450_000n,
        income: 9_500_000n,
        installment: false,
      }),
    ).toEqual([]);
  });
});
