import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { createDatabase, type AppDatabase } from '../../src/db/database';
import { debtRemaining } from '../../src/lib/debts';
import { walletBalance } from '../../src/lib/ledger';
import { writeLocal } from '../../src/sync/local-write';
import type { WalletRow } from '../../src/sync/tables';

const mocks = vi.hoisted(() => ({
  notifySyncWrite: vi.fn(),
}));

vi.mock('../../src/auth/session', () => ({
  notifySyncWrite: mocks.notifySyncWrite,
}));

import { createDebt, payDebt } from '../../src/debts/store';

const HOUSEHOLD_ID = '22222222-2222-4222-8222-222222222222';
const USER_A = '11111111-1111-4111-8111-111111111101';
const USER_B = '11111111-1111-4111-8111-111111111102';

let db: AppDatabase;
let bcaWallet: WalletRow;

beforeEach(async () => {
  mocks.notifySyncWrite.mockReset();
  db = createDatabase(`keuangan-debts-store-${crypto.randomUUID()}`);
  bcaWallet = await writeLocal(
    db,
    'wallets',
    {
      id: '33333333-3333-4333-8333-333333333301',
      household_id: HOUSEHOLD_ID,
      name: 'BCA Kamu',
      kind: 'bank',
      owner_user_id: null,
      currency: 'IDR',
      opening_balance: '500000',
      reconciled_on: null,
      sort_order: 0,
      deleted_at: null,
      created_at: '2026-11-25T00:00:00.000Z',
    },
    1765000000000,
  );
  await db.outbox.clear();
});

afterEach(async () => {
  await db.delete();
});

describe('debts/store', () => {
  test('createDebt owe increases wallet balance, records outbox entries, and payDebt reduces remaining while rejecting overpayment', async () => {
    const debt = await createDebt(db, HOUSEHOLD_ID, {
      direction: 'owe',
      name: 'Kak Dewi',
      amount: 1_000_000n,
      walletId: bcaWallet.id,
      promise: 'Maret 2027',
      paidBy: USER_A,
      occurredOn: '2026-12-08',
    });

    expect(debt.name).toBe('Kak Dewi');
    expect(debt.direction).toBe('owe');
    expect(debt.promise).toBe('Maret 2027');
    expect(mocks.notifySyncWrite).toHaveBeenCalledTimes(1);

    const txsAfterCreate = await db.transactions.toArray();
    expect(txsAfterCreate).toHaveLength(1);
    expect(txsAfterCreate[0]).toMatchObject({
      kind: 'adjustment',
      debt_id: debt.id,
      wallet_id: bcaWallet.id,
      amount: '1000000',
      note: 'Pinjam dari Kak Dewi',
    });
    expect(walletBalance(bcaWallet, txsAfterCreate)).toBe(1_500_000n);
    expect(debtRemaining(debt, txsAfterCreate)).toBe(1_000_000n);

    const outboxAfterCreate = await db.outbox.toArray();
    expect(outboxAfterCreate.map((e) => e.table)).toEqual([
      'debts',
      'transactions',
    ]);

    const res = await payDebt(db, HOUSEHOLD_ID, {
      debt,
      amount: 250_000n,
      walletId: bcaWallet.id,
      paidBy: USER_A,
      occurredOn: '2026-12-08',
    });
    expect(res.remaining).toBe(750_000n);
    expect(mocks.notifySyncWrite).toHaveBeenCalledTimes(2);

    const txsAfterPay = await db.transactions.toArray();
    expect(walletBalance(bcaWallet, txsAfterPay)).toBe(1_250_000n);
    expect(debtRemaining(debt, txsAfterPay)).toBe(750_000n);
    expect(txsAfterPay).toContainEqual(
      expect.objectContaining({
        kind: 'adjustment',
        debt_id: debt.id,
        amount: '-250000',
        note: 'Bayar utang ke Kak Dewi',
      }),
    );

    await expect(
      payDebt(db, HOUSEHOLD_ID, {
        debt,
        amount: 800_000n,
        walletId: bcaWallet.id,
        paidBy: USER_A,
        occurredOn: '2026-12-08',
      }),
    ).rejects.toThrow(/750\.000/);
    expect(mocks.notifySyncWrite).toHaveBeenCalledTimes(2);
  });

  test('createDebt lent deducts wallet balance and payDebt receives money back', async () => {
    const debt = await createDebt(db, HOUSEHOLD_ID, {
      direction: 'lent',
      name: 'Budi',
      amount: 500_000n,
      walletId: bcaWallet.id,
      promise: 'Jan 2027',
      paidBy: USER_A,
      occurredOn: '2026-12-08',
    });

    const txs1 = await db.transactions.toArray();
    expect(walletBalance(bcaWallet, txs1)).toBe(0n);
    expect(debtRemaining(debt, txs1)).toBe(500_000n);
    expect(txs1[0].note).toBe('Dipinjamkan ke Budi');

    const res = await payDebt(db, HOUSEHOLD_ID, {
      debt,
      amount: 200_000n,
      walletId: bcaWallet.id,
      paidBy: USER_A,
      occurredOn: '2026-12-09',
    });
    expect(res.remaining).toBe(300_000n);

    const txs2 = await db.transactions.toArray();
    expect(walletBalance(bcaWallet, txs2)).toBe(200_000n);
    expect(debtRemaining(debt, txs2)).toBe(300_000n);
    expect(txs2).toContainEqual(
      expect.objectContaining({
        kind: 'adjustment',
        debt_id: debt.id,
        amount: '200000',
        note: 'Terima dari Budi',
      }),
    );
  });

  test('two concurrent payments from two phones both reduce debt remaining (Focus 1)', async () => {
    const debt = await createDebt(db, HOUSEHOLD_ID, {
      direction: 'owe',
      name: 'Kak Dewi',
      amount: 1_000_000n,
      walletId: bcaWallet.id,
      promise: null,
      paidBy: USER_A,
      occurredOn: '2026-12-08',
    });

    await payDebt(db, HOUSEHOLD_ID, {
      debt,
      amount: 250_000n,
      walletId: bcaWallet.id,
      paidBy: USER_A,
      occurredOn: '2026-12-08',
    });

    // Simulate a second device's offline payment arriving with a distinct HLC and id.
    await db.transactions.put({
      id: crypto.randomUUID(),
      household_id: HOUSEHOLD_ID,
      hlc: '001765200000999-00000-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
      updated_by: USER_B,
      deleted_at: null,
      server_seq: 10,
      created_at: '2026-12-08T10:00:00.000Z',
      kind: 'adjustment',
      occurred_on: '2026-12-08',
      wallet_id: bcaWallet.id,
      to_wallet_id: null,
      amount: '-250000',
      category_id: null,
      paid_by: USER_B,
      note: 'Bayar utang ke Kak Dewi',
      tags: [],
      parent_id: null,
      splits: null,
      goal_id: null,
      rule_id: null,
      debt_id: debt.id,
    });

    const txs = await db.transactions.toArray();
    expect(debtRemaining(debt, txs)).toBe(500_000n);
  });

  test('createDebt rejects promise longer than 60 characters to match DB constraint', async () => {
    await expect(
      createDebt(db, HOUSEHOLD_ID, {
        direction: 'owe',
        name: 'Kak Dewi',
        amount: 100_000n,
        walletId: bcaWallet.id,
        promise: 'a'.repeat(61),
        paidBy: USER_A,
        occurredOn: '2026-12-08',
      }),
    ).rejects.toThrow(/60/);
  });
});
