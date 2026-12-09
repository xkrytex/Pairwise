import 'fake-indexeddb/auto';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { createDatabase, type AppDatabase } from '../../src/db/database';
import { formatHlc } from '../../src/sync/hlc';
import { softDelete, writeLocal } from '../../src/sync/local-write';
import type { CategoryRow, TransactionRow } from '../../src/sync/tables';

const mocks = vi.hoisted(() => ({
  notifySyncWrite: vi.fn(),
}));

vi.mock('../../src/auth/session', () => ({
  notifySyncWrite: mocks.notifySyncWrite,
}));

import {
  getLastWalletId,
  isTxEdited,
  rankCategories,
  restoreTx,
  setLastWalletId,
} from '../../src/lib/recent';

const HOUSEHOLD_ID = '22222222-2222-4222-8222-222222222222';
const USER_A = 'user-a';
const USER_B = 'user-b';
const NODE_ID = 'a'.repeat(32);

const openedDbs: AppDatabase[] = [];

function makeDb(): AppDatabase {
  const db = createDatabase(`keuangan-recent-test-${crypto.randomUUID()}`);
  openedDbs.push(db);
  return db;
}

function makeCategory(
  id: string,
  name: string,
  sortOrder: number,
  overrides: Partial<CategoryRow> = {},
): CategoryRow {
  return {
    id,
    household_id: HOUSEHOLD_ID,
    hlc: formatHlc({ wallMs: 1_700_000_000_000, counter: 0, nodeId: NODE_ID }),
    updated_by: USER_A,
    deleted_at: null,
    server_seq: 1,
    created_at: '2026-11-01T00:00:00.000Z',
    name,
    kind: 'expense',
    parent_id: null,
    icon: null,
    group_kind: 'needs',
    sort_order: sortOrder,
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
    hlc: formatHlc({ wallMs: 1_700_000_000_000, counter: 0, nodeId: NODE_ID }),
    updated_by: USER_A,
    deleted_at: null,
    server_seq: 1,
    created_at: '2026-12-09T01:00:00.000Z',
    kind: 'expense',
    occurred_on: '2026-12-09',
    wallet_id: 'w-bca',
    to_wallet_id: null,
    amount: '25000',
    category_id: 'cat-dapur',
    paid_by: USER_A,
    note: null,
    tags: [],
    parent_id: null,
    splits: null,
    goal_id: null,
    rule_id: null,
    debt_id: null,
    ...overrides,
  };
}

afterEach(async () => {
  mocks.notifySyncWrite.mockReset();
  while (openedDbs.length > 0) {
    const db = openedDbs.pop()!;
    db.close();
    await db.delete();
  }
});

describe('rankCategories', () => {
  test('places most recently used category first, then 60-day usage count desc, then sort_order and name', () => {
    const categories: CategoryRow[] = [
      makeCategory('c-dapur', 'Dapur', 0),
      makeCategory('c-jajan', 'Jajan', 1),
      makeCategory('c-trans', 'Transportasi', 2),
      makeCategory('c-anak', 'Anak', 3),
      makeCategory('c-rumah', 'Rumah', 4),
      makeCategory('c-deleted', 'Terhapus', 0, {
        deleted_at: '2026-12-01T00:00:00.000Z',
      }),
      makeCategory('c-gaji', 'Gaji', 0, { kind: 'income', group_kind: null }),
    ];

    const txs: TransactionRow[] = [
      // Transportasi used 4 times within last 60 days, latest on 2026-12-08
      makeTx('t1', { category_id: 'c-trans', occurred_on: '2026-12-01' }),
      makeTx('t2', { category_id: 'c-trans', occurred_on: '2026-12-03' }),
      makeTx('t3', { category_id: 'c-trans', occurred_on: '2026-12-05' }),
      makeTx('t4', { category_id: 'c-trans', occurred_on: '2026-12-08' }),
      // Dapur used 2 times within 60 days + 3 times older than 60 days (ignored in 60-day window)
      makeTx('t5', { category_id: 'c-dapur', occurred_on: '2026-12-04' }),
      makeTx('t6', { category_id: 'c-dapur', occurred_on: '2026-12-06' }),
      makeTx('t-old-1', { category_id: 'c-dapur', occurred_on: '2026-09-01' }),
      makeTx('t-old-2', { category_id: 'c-dapur', occurred_on: '2026-09-02' }),
      makeTx('t-old-3', { category_id: 'c-dapur', occurred_on: '2026-09-03' }),
      // Anak used only once, on 2026-12-09 -> MUST be first!
      makeTx('t7', { category_id: 'c-anak', occurred_on: '2026-12-09' }),
      // Soft-deleted newer tx on Jajan -> ignored completely
      makeTx('t-del', {
        category_id: 'c-jajan',
        occurred_on: '2026-12-09',
        created_at: '2026-12-09T12:00:00.000Z',
        deleted_at: '2026-12-09T12:05:00.000Z',
      }),
      // Income tx -> ignored for expense ranking
      makeTx('t-in', {
        kind: 'income',
        category_id: 'c-gaji',
        occurred_on: '2026-12-09',
        created_at: '2026-12-09T15:00:00.000Z',
      }),
    ];

    const ranked = rankCategories(categories, txs, 'expense', '2026-12-09');
    expect(ranked.map((c) => c.id)).toEqual([
      'c-anak', // most recently used (2026-12-09)
      'c-trans', // 4 uses in last 60 days
      'c-dapur', // 2 uses in last 60 days
      'c-jajan', // 0 uses, sort_order 1
      'c-rumah', // 0 uses, sort_order 4
    ]);

    const rankedIncome = rankCategories(categories, txs, 'income', '2026-12-09');
    expect(rankedIncome.map((c) => c.id)).toEqual(['c-gaji']);
  });

  test('breaks ties in same day using created_at, hlc, and id desc, and tie-breaks unused by sort_order then name', () => {
    const categories: CategoryRow[] = [
      makeCategory('c-z', 'Zakat', 2),
      makeCategory('c-b', 'Belanja', 1),
      makeCategory('c-a', 'Anak', 1),
    ];

    const txs: TransactionRow[] = [
      makeTx('t1', {
        category_id: 'c-a',
        occurred_on: '2026-12-09',
        created_at: '2026-12-09T01:00:00.000Z',
      }),
      makeTx('t2', {
        category_id: 'c-z',
        occurred_on: '2026-12-09',
        created_at: '2026-12-09T03:00:00.000Z',
      }),
    ];

    const ranked = rankCategories(categories, txs, 'expense', '2026-12-09');
    expect(ranked.map((c) => c.id)).toEqual(['c-z', 'c-a', 'c-b']);

    const unusedRanked = rankCategories(categories, [], 'expense', '2026-12-09');
    expect(unusedRanked.map((c) => c.id)).toEqual(['c-a', 'c-b', 'c-z']);
  });
});

describe('lastWalletId', () => {
  test('stores and reads last wallet per user in db.meta', async () => {
    const db = makeDb();

    expect(await getLastWalletId(db, USER_A)).toBeNull();
    expect(await getLastWalletId(db, USER_B)).toBeNull();

    await setLastWalletId(db, USER_A, 'w-bca');
    await setLastWalletId(db, USER_B, 'w-tunai');

    expect(await getLastWalletId(db, USER_A)).toBe('w-bca');
    expect(await getLastWalletId(db, USER_B)).toBe('w-tunai');

    const metaA = await db.meta.get(`lastWallet:${USER_A}`);
    const metaB = await db.meta.get(`lastWallet:${USER_B}`);
    expect(metaA?.value).toBe('w-bca');
    expect(metaB?.value).toBe('w-tunai');
  });
});

describe('restoreTx', () => {
  test('clears deleted_at via writeLocal, generates newer HLC, appends outbox entry, and notifies sync', async () => {
    const db = makeDb();
    const created = await writeLocal(
      db,
      'transactions',
      {
        id: 'tx-1',
        household_id: HOUSEHOLD_ID,
        kind: 'expense',
        occurred_on: '2026-12-09',
        wallet_id: 'w-bca',
        to_wallet_id: null,
        amount: '25000',
        category_id: 'cat-dapur',
        paid_by: USER_A,
        note: 'Sayur',
        tags: [],
        parent_id: null,
        deleted_at: null,
        created_at: '2026-12-09T01:00:00.000Z',
      },
      1_700_000_000_000,
    );

    const deleted = await softDelete(
      db,
      'transactions',
      created.id,
      1_700_000_010_000,
    );
    expect(deleted.deleted_at).not.toBeNull();

    const outboxBefore = await db.outbox.count();
    await restoreTx(db, created.id);

    const restored = await db.transactions.get(created.id);
    expect(restored?.deleted_at).toBeNull();
    expect(restored!.hlc > deleted.hlc).toBe(true);
    expect(await db.outbox.count()).toBe(outboxBefore + 1);
    expect(mocks.notifySyncWrite).toHaveBeenCalledTimes(1);
  });

  test('rejects when transaction id does not exist', async () => {
    const db = makeDb();
    await expect(restoreTx(db, 'missing-id')).rejects.toThrow(/missing-id/);
  });
});

describe('isTxEdited', () => {
  test('returns false within 60 seconds of created_at and true after more than 60 seconds', () => {
    const createdAt = '2026-12-09T01:00:00.000Z';
    const createdMs = Date.parse(createdAt);

    const freshTx = makeTx('tx-fresh', {
      created_at: createdAt,
      hlc: formatHlc({ wallMs: createdMs, counter: 0, nodeId: NODE_ID }),
    });
    expect(isTxEdited(freshTx)).toBe(false);

    const boundaryTx = makeTx('tx-boundary', {
      created_at: createdAt,
      hlc: formatHlc({ wallMs: createdMs + 60_000, counter: 0, nodeId: NODE_ID }),
    });
    expect(isTxEdited(boundaryTx)).toBe(false);

    const editedTx = makeTx('tx-edited', {
      created_at: createdAt,
      hlc: formatHlc({ wallMs: createdMs + 60_001, counter: 0, nodeId: NODE_ID }),
    });
    expect(isTxEdited(editedTx)).toBe(true);
  });

  test('never marks a newly written transaction as edited when local HLC is ahead of device clock by more than 60s', async () => {
    const db = makeDb();
    const deviceNowMs = Date.UTC(2026, 11, 9, 8, 0, 0);
    const partnerClockMs = deviceNowMs + 5 * 60_000;

    // Simulate pull.ts advancing local HLC after receiving a row from a partner whose phone clock is 5 minutes ahead.
    await db.meta.put({
      key: 'hlcState',
      value: {
        wallMs: partnerClockMs,
        counter: 3,
        nodeId: NODE_ID,
      },
    });

    const created = await writeLocal(
      db,
      'transactions',
      {
        id: 'tx-clock-skew-new',
        household_id: HOUSEHOLD_ID,
        kind: 'expense',
        occurred_on: '2026-12-09',
        wallet_id: 'w-bca',
        to_wallet_id: null,
        amount: '25000',
        category_id: 'cat-dapur',
        paid_by: USER_A,
        note: 'Bakso',
        tags: [],
        parent_id: null,
        deleted_at: null,
        created_at: new Date(deviceNowMs).toISOString(),
      },
      deviceNowMs,
    );

    expect(isTxEdited(created)).toBe(false);
    expect(Date.parse(created.created_at)).toBe(partnerClockMs);

    // Editing the same transaction more than 60s after its creation HLC must still preserve created_at and mark it edited.
    const edited = await writeLocal(
      db,
      'transactions',
      {
        ...created,
        amount: '30000',
        note: 'Bakso jumbo',
      },
      partnerClockMs + 61_000,
    );

    expect(edited.created_at).toBe(created.created_at);
    expect(isTxEdited(edited)).toBe(true);
  });
});
