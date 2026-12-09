import { describe, expect, it } from 'vitest';
import {
  annualMonthly,
  annualTotal,
  isDueThisMonth,
  nextDeadline,
} from '../../src/lib/annual';
import type { GoalRow } from '../../src/sync/tables';

const HOUSEHOLD_ID = '22222222-2222-4222-8222-222222222222';
const TODAY = '2026-12-08';

function makeAnnual(
  id: string,
  name: string,
  targetAmount: string,
  deadline: string,
  overrides: Partial<GoalRow> = {},
): GoalRow {
  return {
    id,
    household_id: HOUSEHOLD_ID,
    hlc: '0001',
    updated_by: null,
    deleted_at: null,
    server_seq: 1,
    created_at: '2026-11-25T00:00:00.000Z',
    name,
    kind: 'annual',
    target_amount: targetAmount,
    target_months: null,
    deadline,
    monthly_contribution: '0',
    opening_amount: '0',
    sort_order: 0,
    ...overrides,
  };
}

describe('annual cost helpers', () => {
  it('computes monthly set-aside rounded up to Rp1.000 for sample annual costs', () => {
    const stnk = makeAnnual('g-stnk', 'Pajak motor', '450000', '2027-03');
    const spp = makeAnnual('g-spp', 'Daftar ulang sekolah', '1200000', '2027-07');
    const pbb = makeAnnual('g-pbb', 'PBB rumah', '380000', '2027-08');

    expect(annualMonthly(stnk, 150_000n, TODAY)).toBe(100_000n);
    expect(annualMonthly(spp, 300_000n, TODAY)).toBe(129_000n);
    expect(annualMonthly(pbb, 0n, TODAY)).toBe(48_000n);
    expect(
      annualTotal(
        [
          { goal: stnk, balance: 150_000n },
          { goal: spp, balance: 300_000n },
          { goal: pbb, balance: 0n },
        ],
        TODAY,
      ),
    ).toBe(277_000n);
  });

  it('returns 0n when balance meets or exceeds target and divides by 1 when due this month', () => {
    const stnk = makeAnnual('g-stnk', 'Pajak motor', '450000', '2027-03');
    expect(annualMonthly(stnk, 450_000n, TODAY)).toBe(0n);
    expect(annualMonthly(stnk, 500_000n, TODAY)).toBe(0n);

    const dueNow = makeAnnual('g-now', 'Servis', '450000', '2026-12');
    expect(annualMonthly(dueNow, 150_000n, TODAY)).toBe(300_000n);
    expect(isDueThisMonth(dueNow, TODAY)).toBe(true);
    expect(isDueThisMonth(stnk, TODAY)).toBe(false);
  });

  it('advances deadline by 12 months', () => {
    expect(nextDeadline('2027-03')).toBe('2028-03');
    expect(nextDeadline('2026-12')).toBe('2027-12');
  });
});
