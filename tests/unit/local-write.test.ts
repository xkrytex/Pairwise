import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { createDatabase, type AppDatabase } from '../../src/db/database';
import { getDeviceId, pendingCount, softDelete, writeLocal } from '../../src/sync/local-write';
import { SYNCED_TABLES, toAmount } from '../../src/sync/tables';

let db: AppDatabase;
let dbName: string;

beforeEach(() => {
  dbName = `keuangan-test-${crypto.randomUUID()}`;
  db = createDatabase(dbName);
});

afterEach(async () => {
  vi.restoreAllMocks();
  db.close();
  await db.delete();
});

function makeWalletInput(overrides: Partial<Parameters<typeof writeLocal<'wallets'>>[2]> = {}) {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    household_id: '22222222-2222-4222-8222-222222222222',
    deleted_at: null,
    created_at: '2026-12-07T00:00:00.000Z',
    name: 'Dompet Tunai',
    kind: 'cash' as const,
    owner_user_id: null,
    currency: 'IDR',
    opening_balance: '1250000',
    reconciled_on: null,
    sort_order: 0,
    ...overrides,
  };
}

describe('tables.toAmount', () => {
  test('parses valid positive, zero, and negative decimal integer strings', () => {
    expect(toAmount('0')).toBe(0n);
    expect(toAmount('1250000')).toBe(1250000n);
    expect(toAmount('-50000')).toBe(-50000n);
  });

  test('throws RangeError on non-integer or malformed strings', () => {
    for (const bad of ['', '12.50', ' 100', '100 ', '+100', 'abc', '1e5', '-']) {
      expect(() => toAmount(bad)).toThrow(RangeError);
    }
  });

  test('exports SYNCED_TABLES matching synced schema tables', () => {
    expect(SYNCED_TABLES).toEqual([
      'wallets',
      'categories',
      'goals',
      'recurring_rules',
      'debts',
      'transactions',
      'budgets',
      'period_closes',
    ]);
  });
});

describe('local-write', () => {
  test('writeLocal saves the row and one outbox entry with pendingCount = 1', async () => {
    const input = makeWalletInput();
    const written = await writeLocal(db, 'wallets', input, 1765100000000);

    expect(written.id).toBe(input.id);
    expect(written.server_seq).toBe(0);
    expect(written.updated_by).toBeNull();
    expect(written.hlc).toMatch(/^001765100000000-00000-[0-9a-f]{32}$/);

    const stored = await db.wallets.get(input.id);
    expect(stored).toEqual(written);

    const outboxEntries = await db.outbox.toArray();
    expect(outboxEntries).toHaveLength(1);
    expect(outboxEntries[0]).toMatchObject({ table: 'wallets', rowId: input.id });
    expect(await pendingCount(db)).toBe(1);
  });

  test('two consecutive writeLocal calls on the same id produce increasing hlc and two outbox entries', async () => {
    const first = await writeLocal(db, 'wallets', makeWalletInput(), 1765100000000);

    await db.wallets.update(first.id, {
      server_seq: 42,
      updated_by: '33333333-3333-4333-8333-333333333333',
    });

    const second = await writeLocal(
      db,
      'wallets',
      makeWalletInput({ name: 'Dompet Utama' }),
      1765100000000,
    );

    expect(first.hlc < second.hlc).toBe(true);
    expect(second.name).toBe('Dompet Utama');
    expect(second.server_seq).toBe(42);
    expect(second.updated_by).toBe('33333333-3333-4333-8333-333333333333');
    expect(await pendingCount(db)).toBe(2);
  });

  test('rolls back data row and hlcState when outbox write fails', async () => {
    const input = makeWalletInput();
    vi.spyOn(db.outbox, 'add').mockRejectedValueOnce(new Error('outbox failure'));

    await expect(writeLocal(db, 'wallets', input, 1765100000000)).rejects.toThrow(
      'outbox failure',
    );

    expect(await db.wallets.get(input.id)).toBeUndefined();
    expect(await pendingCount(db)).toBe(0);
    expect(await db.meta.get('hlcState')).toBeUndefined();
  });

  test('softDelete sets deleted_at while keeping the row and queuing outbox', async () => {
    const created = await writeLocal(db, 'wallets', makeWalletInput(), 1765100000000);
    const deleteAtMs = 1765100060000;
    const deleted = await softDelete(db, 'wallets', created.id, deleteAtMs);

    expect(deleted.deleted_at).toBe(new Date(deleteAtMs).toISOString());
    expect(created.hlc < deleted.hlc).toBe(true);

    const stored = await db.wallets.get(created.id);
    expect(stored).toEqual(deleted);
    expect(await pendingCount(db)).toBe(2);
  });

  test('softDelete throws a clear error when row id does not exist', async () => {
    await expect(
      softDelete(db, 'wallets', '99999999-9999-4999-8999-999999999999', 1765100000000),
    ).rejects.toThrow(/not found/i);
  });

  test('getDeviceId persists and returns the same 32 lowercase hex characters', async () => {
    const [first, concurrent] = await Promise.all([getDeviceId(db), getDeviceId(db)]);
    const insideTx = await db.transaction('rw', db.meta, () => getDeviceId(db));

    expect(first).toMatch(/^[0-9a-f]{32}$/);
    expect(concurrent).toBe(first);
    expect(insideTx).toBe(first);
  });

  test('writeLocal supports categories and transactions tables', async () => {
    const category = await writeLocal(
      db,
      'categories',
      {
        id: '44444444-4444-4444-8444-444444444444',
        household_id: '22222222-2222-4222-8222-222222222222',
        deleted_at: null,
        created_at: '2026-12-07T00:00:00.000Z',
        name: 'Belanja Harian',
        kind: 'expense',
        parent_id: null,
        icon: null,
        group_kind: 'needs',
        sort_order: 1,
      },
      1765100000000,
    );

    const tx = await writeLocal(
      db,
      'transactions',
      {
        id: '55555555-5555-4555-8555-555555555555',
        household_id: '22222222-2222-4222-8222-222222222222',
        deleted_at: null,
        created_at: '2026-12-07T00:00:00.000Z',
        kind: 'expense',
        occurred_on: '2026-12-07',
        wallet_id: '11111111-1111-4111-8111-111111111111',
        to_wallet_id: null,
        amount: '75000',
        category_id: category.id,
        paid_by: null,
        note: 'Makan siang',
        tags: ['makan'],
        parent_id: null,
      },
      1765100001000,
    );

    expect(await db.categories.get(category.id)).toEqual(category);
    expect(await db.transactions.get(tx.id)).toEqual(tx);
    expect(tx.splits).toBeNull();
    expect(tx.goal_id).toBeNull();
    expect(tx.rule_id).toBeNull();
    expect(toAmount(tx.amount)).toBe(75000n);
    expect(await pendingCount(db)).toBe(2);
  });

  test('preserves existing splits, goal_id, and rule_id on transaction update when omitted', async () => {
    const txId = '55555555-5555-4555-8555-555555555556';
    const initial = await writeLocal(
      db,
      'transactions',
      {
        id: txId,
        household_id: '22222222-2222-4222-8222-222222222222',
        deleted_at: null,
        created_at: '2026-12-08T00:00:00.000Z',
        kind: 'expense',
        occurred_on: '2026-12-08',
        wallet_id: '11111111-1111-4111-8111-111111111111',
        to_wallet_id: null,
        amount: '100000',
        category_id: null,
        paid_by: null,
        note: 'Split awal',
        tags: [],
        parent_id: null,
        splits: [
          { category_id: '44444444-4444-4444-8444-444444444441', amount: '60000' },
          { category_id: '44444444-4444-4444-8444-444444444442', amount: '40000' },
        ],
        goal_id: '66666666-6666-4666-8666-666666666661',
        rule_id: '77777777-7777-4777-8777-777777777771',
      },
      1765100000000,
    );

    const updated = await writeLocal(
      db,
      'transactions',
      {
        id: txId,
        household_id: '22222222-2222-4222-8222-222222222222',
        deleted_at: null,
        created_at: '2026-12-08T00:00:00.000Z',
        kind: 'expense',
        occurred_on: '2026-12-08',
        wallet_id: '11111111-1111-4111-8111-111111111111',
        to_wallet_id: null,
        amount: '100000',
        category_id: null,
        paid_by: null,
        note: 'Ubah catatan saja',
        tags: [],
        parent_id: null,
      },
      1765100005000,
    );

    expect(updated.note).toBe('Ubah catatan saja');
    expect(updated.splits).toEqual(initial.splits);
    expect(updated.goal_id).toBe(initial.goal_id);
    expect(updated.rule_id).toBe(initial.rule_id);
  });

  test('preserves debt_id on transaction update when omitted and clears when null', async () => {
    const txId = '55555555-5555-4555-8555-555555555557';
    const debtId = '88888888-8888-4888-8888-888888888881';
    await writeLocal(
      db,
      'transactions',
      {
        id: txId,
        household_id: '22222222-2222-4222-8222-222222222222',
        deleted_at: null,
        created_at: '2026-12-08T00:00:00.000Z',
        kind: 'adjustment',
        occurred_on: '2026-12-08',
        wallet_id: '11111111-1111-4111-8111-111111111111',
        to_wallet_id: null,
        amount: '1000000',
        category_id: null,
        paid_by: null,
        note: 'Pinjam dari Kak Dewi',
        tags: [],
        parent_id: null,
        debt_id: debtId,
      },
      1765100000000,
    );

    const preserved = await writeLocal(
      db,
      'transactions',
      {
        id: txId,
        household_id: '22222222-2222-4222-8222-222222222222',
        deleted_at: null,
        created_at: '2026-12-08T00:00:00.000Z',
        kind: 'adjustment',
        occurred_on: '2026-12-08',
        wallet_id: '11111111-1111-4111-8111-111111111111',
        to_wallet_id: null,
        amount: '1000000',
        category_id: null,
        paid_by: null,
        note: 'Pinjam dari Kak Dewi (ubah)',
        tags: [],
        parent_id: null,
      },
      1765100001000,
    );
    expect(preserved.debt_id).toBe(debtId);

    const cleared = await writeLocal(
      db,
      'transactions',
      {
        id: txId,
        household_id: '22222222-2222-4222-8222-222222222222',
        deleted_at: null,
        created_at: '2026-12-08T00:00:00.000Z',
        kind: 'adjustment',
        occurred_on: '2026-12-08',
        wallet_id: '11111111-1111-4111-8111-111111111111',
        to_wallet_id: null,
        amount: '1000000',
        category_id: null,
        paid_by: null,
        note: 'Koreksi biasa',
        tags: [],
        parent_id: null,
        debt_id: null,
      },
      1765100002000,
    );
    expect(cleared.debt_id).toBeNull();
  });

  test('preserves recurring_rules loan fields when omitted and clears when null', async () => {
    const ruleId = '99999999-9999-4999-8999-999999999901';
    const created = await writeLocal(
      db,
      'recurring_rules',
      {
        id: ruleId,
        household_id: '22222222-2222-4222-8222-222222222222',
        deleted_at: null,
        created_at: '2026-12-08T00:00:00.000Z',
        name: 'Cicilan motor',
        amount: '850000',
        day_of_month: 18,
        wallet_id: '11111111-1111-4111-8111-111111111111',
        category_id: null,
        is_subscription: false,
        remaining_count: 14,
        loan_principal: '16000000',
        loan_total_count: 24,
        sort_order: 0,
      },
      1765100000000,
    );
    expect(created.loan_principal).toBe('16000000');
    expect(created.loan_total_count).toBe(24);

    const preserved = await writeLocal(
      db,
      'recurring_rules',
      {
        id: ruleId,
        household_id: '22222222-2222-4222-8222-222222222222',
        deleted_at: null,
        created_at: '2026-12-08T00:00:00.000Z',
        name: 'Cicilan motor',
        amount: '850000',
        day_of_month: 18,
        wallet_id: '11111111-1111-4111-8111-111111111111',
        category_id: null,
        is_subscription: false,
        remaining_count: 13,
        sort_order: 0,
      },
      1765100001000,
    );
    expect(preserved.loan_principal).toBe('16000000');
    expect(preserved.loan_total_count).toBe(24);

    const cleared = await writeLocal(
      db,
      'recurring_rules',
      {
        id: ruleId,
        household_id: '22222222-2222-4222-8222-222222222222',
        deleted_at: null,
        created_at: '2026-12-08T00:00:00.000Z',
        name: 'Cicilan motor',
        amount: '850000',
        day_of_month: 18,
        wallet_id: '11111111-1111-4111-8111-111111111111',
        category_id: null,
        is_subscription: false,
        remaining_count: null,
        loan_principal: null,
        loan_total_count: null,
        sort_order: 0,
      },
      1765100002000,
    );
    expect(cleared.loan_principal).toBeNull();
    expect(cleared.loan_total_count).toBeNull();
  });
});
