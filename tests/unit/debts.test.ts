import { describe, expect, it } from 'vitest';
import { debtRemaining } from '../../src/lib/debts';
import type { DebtRow, TransactionRow } from '../../src/sync/tables';

const HOUSEHOLD_ID = '22222222-2222-4222-8222-222222222222';

function makeDebt(
  id: string,
  direction: 'owe' | 'lent',
  name: string,
): DebtRow {
  return {
    id,
    household_id: HOUSEHOLD_ID,
    hlc: '0001',
    updated_by: null,
    deleted_at: null,
    server_seq: 1,
    created_at: '2026-11-25T00:00:00.000Z',
    name,
    direction,
    promise: null,
    sort_order: 0,
  };
}

function makeTx(
  id: string,
  debtId: string | null,
  amount: string,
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
    kind: 'adjustment',
    occurred_on: '2026-12-05',
    wallet_id: 'w-bca',
    to_wallet_id: null,
    amount,
    category_id: null,
    paid_by: 'u1',
    note: null,
    tags: [],
    parent_id: null,
    splits: null,
    goal_id: null,
    rule_id: null,
    debt_id: debtId,
    ...overrides,
  };
}

describe('debtRemaining', () => {
  it('computes remaining owe balance and ignores soft-deleted transactions', () => {
    const dewi = makeDebt('d-dewi', 'owe', 'Kak Dewi');
    const txs = [
      makeTx('t1', 'd-dewi', '1000000'),
      makeTx('t2', 'd-dewi', '-250000'),
      makeTx('t3', 'd-dewi', '-500000', {
        deleted_at: '2026-12-06T00:00:00.000Z',
      }),
      makeTx('t4', 'd-other', '999000'),
    ];
    expect(debtRemaining(dewi, txs)).toBe(750_000n);
  });

  it('negates sum for lent receivables so positive means still owed to us', () => {
    const budi = makeDebt('d-budi', 'lent', 'Budi');
    const txs = [
      makeTx('t1', 'd-budi', '-500000'),
      makeTx('t2', 'd-budi', '200000'),
    ];
    expect(debtRemaining(budi, txs)).toBe(300_000n);
    expect(debtRemaining(budi, [makeTx('t1', 'd-budi', '-500000')])).toBe(
      500_000n,
    );
  });
});
