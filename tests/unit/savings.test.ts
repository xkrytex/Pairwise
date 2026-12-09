import { describe, expect, it } from 'vitest';
import {
  emergencyMonths,
  goalBalance,
  splitToGoals,
} from '../../src/lib/savings';
import type { GoalRow, TransactionRow } from '../../src/sync/tables';

const HOUSEHOLD_ID = '22222222-2222-4222-8222-222222222222';

function makeGoal(
  id: string,
  name: string,
  overrides: Partial<GoalRow> = {},
): GoalRow {
  return {
    id,
    household_id: HOUSEHOLD_ID,
    hlc: '000000000000001-00000-00000000000000000000000000000001',
    updated_by: 'u1',
    deleted_at: null,
    server_seq: 1,
    created_at: '2026-11-25T00:00:00.000Z',
    name,
    kind: 'regular',
    target_amount: '10000000',
    target_months: null,
    deadline: '2027-07',
    monthly_contribution: '0',
    opening_amount: '0',
    sort_order: 0,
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
    updated_by: 'u1',
    deleted_at: null,
    server_seq: 1,
    created_at: '2026-12-01T00:00:00.000Z',
    kind: 'transfer',
    occurred_on: '2026-12-05',
    wallet_id: 'w-bca',
    to_wallet_id: 'w-save',
    amount: '100000',
    category_id: null,
    paid_by: 'u1',
    note: null,
    tags: [],
    parent_id: null,
    splits: null,
    goal_id: 'g1',
    rule_id: null,
    debt_id: null,
    ...overrides,
  };
}

describe('splitToGoals', () => {
  it('allocates proportionally rounded to 50k and puts remainder on the first goal (spec 9.3)', () => {
    const goalA = makeGoal('g-a', 'A', {
      monthly_contribution: '1000000',
      sort_order: 1,
    });
    const goalB = makeGoal('g-b', 'B', {
      monthly_contribution: '500000',
      sort_order: 2,
    });

    expect(splitToGoals(1600000n, [goalB, goalA])).toEqual([
      { goal: goalA, amount: 1050000n },
      { goal: goalB, amount: 550000n },
    ]);

    const c1 = makeGoal('g-1', 'A', {
      monthly_contribution: '1000000',
      sort_order: 1,
    });
    const c2 = makeGoal('g-2', 'B', {
      monthly_contribution: '1000000',
      sort_order: 2,
    });
    const c3 = makeGoal('g-3', 'C', {
      monthly_contribution: '1000000',
      sort_order: 3,
    });

    // 1_000_000 / 3 = 333_333 -> rounds to 350_000 each, remainder -50_000 goes into first goal A.
    expect(splitToGoals(1000000n, [c1, c2, c3])).toEqual([
      { goal: c1, amount: 300000n },
      { goal: c2, amount: 350000n },
      { goal: c3, amount: 350000n },
    ]);
  });

  it('gives the entire amount to the first active goal when all monthly contributions are zero', () => {
    const second = makeGoal('g-2', 'Kedua', {
      sort_order: 2,
      created_at: '2026-11-25T00:00:00.000Z',
    });
    const first = makeGoal('g-1', 'Pertama', {
      sort_order: 1,
      created_at: '2026-12-01T00:00:00.000Z',
    });
    const deleted = makeGoal('g-0', 'Terhapus', {
      sort_order: 0,
      deleted_at: '2026-12-02T00:00:00.000Z',
    });

    expect(splitToGoals(750000n, [second, deleted, first])).toEqual([
      { goal: first, amount: 750000n },
    ]);
  });

  it('ignores zero-contribution goals when at least one goal has a routine contribution', () => {
    const zeroGoal = makeGoal('g-0', 'Mudik', {
      sort_order: 0,
      monthly_contribution: '0',
    });
    const activeA = makeGoal('g-1', 'Darurat', {
      sort_order: 1,
      monthly_contribution: '1000000',
    });
    const activeB = makeGoal('g-2', 'Sekolah', {
      sort_order: 2,
      monthly_contribution: '500000',
    });

    expect(splitToGoals(1600000n, [zeroGoal, activeA, activeB])).toEqual([
      { goal: activeA, amount: 1050000n },
      { goal: activeB, amount: 550000n },
    ]);
  });

  it('keeps shares positive and summing to amount for tiny amounts and handles empty/zero inputs', () => {
    const c1 = makeGoal('g-1', 'A', {
      monthly_contribution: '1000000',
      sort_order: 1,
    });
    const c2 = makeGoal('g-2', 'B', {
      monthly_contribution: '1000000',
      sort_order: 2,
    });
    const c3 = makeGoal('g-3', 'C', {
      monthly_contribution: '1000000',
      sort_order: 3,
    });

    const tiny = splitToGoals(80000n, [c1, c2, c3]);
    expect(tiny.every((part) => part.amount > 0n)).toBe(true);
    expect(tiny.reduce((acc, part) => acc + part.amount, 0n)).toBe(80000n);

    expect(splitToGoals(0n, [c1])).toEqual([]);
    expect(splitToGoals(500000n, [])).toEqual([]);
  });

  it('orders goals by sort_order asc then created_at asc', () => {
    const newer = makeGoal('g-new', 'Baru', {
      sort_order: 1,
      created_at: '2026-12-05T00:00:00.000Z',
    });
    const older = makeGoal('g-old', 'Lama', {
      sort_order: 1,
      created_at: '2026-11-25T00:00:00.000Z',
    });

    expect(splitToGoals(500000n, [newer, older])).toEqual([
      { goal: older, amount: 500000n },
    ]);
  });

  it('ignores annual goals even when they have monthly_contribution or lower sort_order', () => {
    const annual = makeGoal('g-annual', 'Pajak motor', {
      kind: 'annual',
      sort_order: 0,
      monthly_contribution: '100000',
    });
    const regular = makeGoal('g-reg', 'Dana darurat', {
      kind: 'emergency',
      sort_order: 1,
      monthly_contribution: '1000000',
    });
    expect(splitToGoals(1000000n, [annual, regular])).toEqual([
      { goal: regular, amount: 1000000n },
    ]);
    expect(splitToGoals(500000n, [annual])).toEqual([]);
  });
});

describe('goalBalance', () => {
  it('computes opening amount plus transfers into savings minus transfers out of savings', () => {
    const goal = makeGoal('g1', 'Dana darurat', { opening_amount: '20000000' });
    const savingsIds = new Set(['w-save', 'w-save-2']);

    const txs: TransactionRow[] = [
      makeTx('t-in', {
        wallet_id: 'w-bca',
        to_wallet_id: 'w-save',
        amount: '1500000',
        goal_id: 'g1',
      }),
      makeTx('t-out', {
        wallet_id: 'w-save',
        to_wallet_id: 'w-bca',
        amount: '500000',
        goal_id: 'g1',
      }),
      makeTx('t-internal', {
        wallet_id: 'w-save',
        to_wallet_id: 'w-save-2',
        amount: '300000',
        goal_id: 'g1',
      }),
      makeTx('t-other-goal', {
        wallet_id: 'w-bca',
        to_wallet_id: 'w-save',
        amount: '900000',
        goal_id: 'g2',
      }),
      makeTx('t-del', {
        wallet_id: 'w-bca',
        to_wallet_id: 'w-save',
        amount: '400000',
        goal_id: 'g1',
        deleted_at: '2026-12-06T00:00:00.000Z',
      }),
      makeTx('t-exp-savings', {
        kind: 'expense',
        wallet_id: 'w-save',
        to_wallet_id: null,
        amount: '100000',
        goal_id: 'g1',
      }),
      makeTx('t-exp-daily-shortfall', {
        kind: 'expense',
        wallet_id: 'w-bca',
        to_wallet_id: null,
        amount: '150000',
        goal_id: 'g1',
      }),
    ];

    expect(goalBalance(goal, txs, savingsIds)).toBe(20900000n);
  });

  it('computes annual goal balance after set-aside transfer and payment from savings wallet', () => {
    const annual = makeGoal('g-stnk', 'Pajak motor', {
      kind: 'annual',
      opening_amount: '150000',
      target_amount: '450000',
      deadline: '2027-03',
    });
    const savingsIds = new Set(['w-save']);
    const txs: TransactionRow[] = [
      makeTx('t-set-aside', {
        kind: 'transfer',
        wallet_id: 'w-bca',
        to_wallet_id: 'w-save',
        amount: '100000',
        goal_id: 'g-stnk',
      }),
      makeTx('t-pay-fund', {
        kind: 'expense',
        wallet_id: 'w-save',
        to_wallet_id: null,
        amount: '250000',
        goal_id: 'g-stnk',
      }),
      makeTx('t-pay-shortfall', {
        kind: 'expense',
        wallet_id: 'w-bca',
        to_wallet_id: null,
        amount: '200000',
        goal_id: 'g-stnk',
      }),
    ];
    expect(goalBalance(annual, txs, savingsIds)).toBe(0n);
  });
});

describe('emergencyMonths', () => {
  it('returns null when monthlyNeed is non-positive and formats 1 decimal with comma', () => {
    expect(emergencyMonths(20000000n, 0n)).toBeNull();
    expect(emergencyMonths(20000000n, -1000n)).toBeNull();
    expect(emergencyMonths(25800000n, 6000000n)).toBe('4,3');
    expect(emergencyMonths(22200000n, 6000000n)).toBe('3,7');
    expect(emergencyMonths(1050000n, 1000000n)).toBe('1,1');
    expect(emergencyMonths(0n, 6000000n)).toBe('0,0');
    expect(emergencyMonths(-1050000n, 1000000n)).toBe('-1,1');
  });
});
