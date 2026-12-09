import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import type { SupabaseClient } from '@supabase/supabase-js';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { createDatabase, type AppDatabase } from '../../src/db/database';
import { formatHlc, tick, type HlcState } from '../../src/sync/hlc';
import { pendingCount, writeLocal } from '../../src/sync/local-write';
import { pullChanges } from '../../src/sync/pull';
import type { GoalRow, TransactionRow, WalletRow } from '../../src/sync/tables';
import {
  SyncError,
  createSupabaseTransport,
  normalizeFetchedRow,
} from '../../src/sync/transport';
import { FakeTransport } from '../helpers/fake-transport';

const HOUSEHOLD_ID = '22222222-2222-4222-8222-222222222222';
const REMOTE_NODE = 'f'.repeat(32);
const BASE_NOW_MS = 1765100000000;

let db: AppDatabase;
let transport: FakeTransport;

beforeEach(() => {
  db = createDatabase(`keuangan-pull-test-${crypto.randomUUID()}`);
  transport = new FakeTransport();
});

afterEach(async () => {
  vi.restoreAllMocks();
  db.close();
  await db.delete();
});

function makeRemoteWallet(
  index: number,
  overrides: Partial<WalletRow> = {},
): WalletRow {
  const padded = String(index).padStart(12, '0');
  return {
    id: `11111111-1111-4111-8111-${padded}`,
    household_id: HOUSEHOLD_ID,
    hlc: formatHlc({
      wallMs: BASE_NOW_MS + index,
      counter: 0,
      nodeId: REMOTE_NODE,
    }),
    updated_by: '99999999-9999-4999-8999-999999999999',
    deleted_at: null,
    server_seq: index,
    created_at: '2026-12-07T00:00:00.000Z',
    name: `Dompet ${index}`,
    kind: 'cash',
    owner_user_id: null,
    currency: 'IDR',
    opening_balance: String(index * 1000),
    reconciled_on: null,
    sort_order: index,
    ...overrides,
  };
}

describe('pullChanges', () => {
  test('pulls 1,200 rows across pages when pageSize = 500 and saves last server_seq cursor', async () => {
    const wallets = Array.from({ length: 1200 }, (_, i) =>
      makeRemoteWallet(i + 1),
    );
    transport.seed('wallets', wallets);

    const result = await pullChanges(db, transport, 500, BASE_NOW_MS + 5000);

    expect(result).toEqual({ received: 1200 });
    expect(await db.wallets.count()).toBe(1200);
    expect(await db.syncState.get('wallets')).toEqual({
      table: 'wallets',
      cursor: 1200,
    });

    const walletFetches = transport
      .getFetchCalls()
      .filter((call) => call.table === 'wallets');
    expect(walletFetches).toEqual([
      { table: 'wallets', afterSeq: 0, limit: 500 },
      { table: 'wallets', afterSeq: 500, limit: 500 },
      { table: 'wallets', afterSeq: 1000, limit: 500 },
    ]);
  });

  test('does not overwrite an unsent local row whose hlc is newer than remote', async () => {
    const walletId = '11111111-1111-4111-8111-000000000001';
    const localRow = await writeLocal(
      db,
      'wallets',
      {
        id: walletId,
        household_id: HOUSEHOLD_ID,
        deleted_at: null,
        created_at: '2026-12-07T00:00:00.000Z',
        name: 'Dompet Lokal Terbaru',
        kind: 'cash',
        owner_user_id: null,
        currency: 'IDR',
        opening_balance: '500000',
        reconciled_on: null,
        sort_order: 0,
      },
      BASE_NOW_MS + 10_000,
    );

    transport.seed('wallets', [
      makeRemoteWallet(1, {
        id: walletId,
        name: 'Dompet Remote Lama',
        hlc: formatHlc({
          wallMs: BASE_NOW_MS + 1000,
          counter: 0,
          nodeId: REMOTE_NODE,
        }),
        server_seq: 10,
      }),
    ]);

    const result = await pullChanges(db, transport, 500, BASE_NOW_MS + 10_000);

    expect(result).toEqual({ received: 1 });
    expect(await db.wallets.get(walletId)).toEqual(localRow);
    expect(await pendingCount(db)).toBe(1);
    expect(await db.syncState.get('wallets')).toEqual({
      table: 'wallets',
      cursor: 10,
    });
  });

  test('overwrites an unsent local row when remote hlc is newer', async () => {
    const walletId = '11111111-1111-4111-8111-000000000002';
    await writeLocal(
      db,
      'wallets',
      {
        id: walletId,
        household_id: HOUSEHOLD_ID,
        deleted_at: null,
        created_at: '2026-12-07T00:00:00.000Z',
        name: 'Dompet Lokal Lama',
        kind: 'cash',
        owner_user_id: null,
        currency: 'IDR',
        opening_balance: '100000',
        reconciled_on: null,
        sort_order: 0,
      },
      BASE_NOW_MS,
    );

    const remoteRow = makeRemoteWallet(1, {
      id: walletId,
      name: 'Dompet Remote Menang',
      opening_balance: '900000',
      hlc: formatHlc({
        wallMs: BASE_NOW_MS + 20_000,
        counter: 2,
        nodeId: REMOTE_NODE,
      }),
      server_seq: 15,
    });
    transport.seed('wallets', [remoteRow]);

    const result = await pullChanges(db, transport, 500, BASE_NOW_MS);

    expect(result).toEqual({ received: 1 });
    expect(await db.wallets.get(walletId)).toEqual(remoteRow);
  });

  test('after pulling ahead-of-clock remote rows, next tick() and writeLocal() produce hlc > every remote hlc', async () => {
    const remoteMaxHlc = formatHlc({
      wallMs: BASE_NOW_MS + 60_000,
      counter: 9,
      nodeId: REMOTE_NODE,
    });
    const earlierSeqLargerHlc = formatHlc({
      wallMs: BASE_NOW_MS + 60_000,
      counter: 8,
      nodeId: REMOTE_NODE,
    });

    transport.seed('wallets', [
      makeRemoteWallet(1, { hlc: remoteMaxHlc, server_seq: 1 }),
      makeRemoteWallet(2, { hlc: earlierSeqLargerHlc, server_seq: 2 }),
    ]);

    // Fresh database with no prior hlcState in meta and a lagging local wall clock:
    await pullChanges(db, transport, 500, BASE_NOW_MS);

    const storedState = (await db.meta.get('hlcState'))?.value as HlcState;
    expect(storedState).toBeDefined();
    expect(storedState.wallMs).toBe(BASE_NOW_MS + 60_000);
    expect(storedState.counter).toBe(10);

    const nextTicked = formatHlc(tick(storedState, BASE_NOW_MS));
    expect(nextTicked > remoteMaxHlc).toBe(true);

    const written = await writeLocal(
      db,
      'wallets',
      {
        id: '11111111-1111-4111-8111-000000000099',
        household_id: HOUSEHOLD_ID,
        deleted_at: null,
        created_at: '2026-12-07T00:00:00.000Z',
        name: 'Dompet Baru',
        kind: 'cash',
        owner_user_id: null,
        currency: 'IDR',
        opening_balance: '0',
        reconciled_on: null,
        sort_order: 3,
      },
      BASE_NOW_MS,
    );
    expect(written.hlc > remoteMaxHlc).toBe(true);
  });

  test('persists page 1 cursor atomically so mid-pull network errors resume from last committed page', async () => {
    const wallets = Array.from({ length: 5 }, (_, i) => makeRemoteWallet(i + 1));
    transport.seed('wallets', wallets);

    let fetchCount = 0;
    transport.onBeforeFetch = (table) => {
      if (table === 'wallets') {
        fetchCount += 1;
        if (fetchCount === 1) {
          transport.failNext('NETWORK', 'dropped on page 2');
        }
      }
    };

    await expect(pullChanges(db, transport, 2, BASE_NOW_MS)).rejects.toSatisfy(
      (err: unknown) => err instanceof SyncError && err.code === 'NETWORK',
    );

    expect(await db.wallets.count()).toBe(2);
    expect(await db.syncState.get('wallets')).toEqual({
      table: 'wallets',
      cursor: 2,
    });

    transport.onBeforeFetch = undefined;
    const resumed = await pullChanges(db, transport, 2, BASE_NOW_MS);
    expect(resumed).toEqual({ received: 3 });
    expect(await db.wallets.count()).toBe(5);
    expect(await db.syncState.get('wallets')).toEqual({
      table: 'wallets',
      cursor: 5,
    });
  });

  test('writes clean local rows even if not in outbox', async () => {
    const walletId = '11111111-1111-4111-8111-000000000010';
    const initial = makeRemoteWallet(1, { id: walletId, name: 'Awal', server_seq: 1 });
    await db.wallets.put(initial);
    await db.syncState.put({ table: 'wallets', cursor: 1 });

    const updated = makeRemoteWallet(1, {
      id: walletId,
      name: 'Diperbarui Server',
      server_seq: 2,
    });
    transport.seed('wallets', [updated]);

    const result = await pullChanges(db, transport, 500, BASE_NOW_MS);

    expect(result).toEqual({ received: 1 });
    expect((await db.wallets.get(walletId))?.name).toBe('Diperbarui Server');
    expect(await db.syncState.get('wallets')).toEqual({
      table: 'wallets',
      cursor: 2,
    });
  });

  test('overwrites an unsent local row when remote hlc equals local hlc', async () => {
    const walletId = '11111111-1111-4111-8111-000000000011';
    const localRow = await writeLocal(
      db,
      'wallets',
      {
        id: walletId,
        household_id: HOUSEHOLD_ID,
        deleted_at: null,
        created_at: '2026-12-07T00:00:00.000Z',
        name: 'Versi Lokal',
        kind: 'cash',
        owner_user_id: null,
        currency: 'IDR',
        opening_balance: '100000',
        reconciled_on: null,
        sort_order: 0,
      },
      BASE_NOW_MS,
    );

    const remoteRow = makeRemoteWallet(1, {
      id: walletId,
      name: 'Versi Remote Tie',
      hlc: localRow.hlc,
      server_seq: 3,
    });
    transport.seed('wallets', [remoteRow]);

    await pullChanges(db, transport, 500, BASE_NOW_MS);
    expect(await db.wallets.get(walletId)).toEqual(remoteRow);
  });

  test('pulls wallets, categories, and transactions in one pass with independent cursors', async () => {
    const wallet = makeRemoteWallet(1, { server_seq: 1 });
    transport.seed('wallets', [wallet]);
    transport.seed('categories', [
      {
        id: '33333333-3333-4333-8333-000000000001',
        household_id: HOUSEHOLD_ID,
        hlc: formatHlc({ wallMs: BASE_NOW_MS + 2, counter: 0, nodeId: REMOTE_NODE }),
        updated_by: null,
        deleted_at: null,
        server_seq: 2,
        created_at: '2026-12-07T00:00:00.000Z',
        name: 'Makanan',
        kind: 'expense',
        parent_id: null,
        icon: null,
        group_kind: 'needs',
        sort_order: 0,
      },
    ]);
    transport.seed('transactions', [
      {
        id: '44444444-4444-4444-8444-000000000001',
        household_id: HOUSEHOLD_ID,
        hlc: formatHlc({ wallMs: BASE_NOW_MS + 3, counter: 0, nodeId: REMOTE_NODE }),
        updated_by: null,
        deleted_at: null,
        server_seq: 3,
        created_at: '2026-12-07T00:00:00.000Z',
        kind: 'expense',
        occurred_on: '2026-12-07',
        wallet_id: wallet.id,
        to_wallet_id: null,
        amount: '45000',
        category_id: '33333333-3333-4333-8333-000000000001',
        paid_by: null,
        note: 'Beras',
        tags: ['dapur'],
        parent_id: null,
        splits: null,
        goal_id: null,
        rule_id: null,
        debt_id: null,
      },
    ]);

    const result = await pullChanges(db, transport, 500, BASE_NOW_MS + 10);

    expect(result).toEqual({ received: 3 });
    expect(await db.wallets.count()).toBe(1);
    expect(await db.categories.count()).toBe(1);
    expect(await db.transactions.count()).toBe(1);
    expect(await db.syncState.get('wallets')).toEqual({ table: 'wallets', cursor: 1 });
    expect(await db.syncState.get('categories')).toEqual({ table: 'categories', cursor: 2 });
    expect(await db.syncState.get('transactions')).toEqual({ table: 'transactions', cursor: 3 });
  });
});

describe('createSupabaseTransport.fetchChanges', () => {
  test('queries ordered pages and normalizes bigint money columns and server_seq', async () => {
    const limitMock = vi.fn().mockResolvedValueOnce({
      data: [
        {
          ...makeRemoteWallet(1),
          opening_balance: 1500000,
          server_seq: '42',
        },
      ],
      error: null,
    });
    const orderMock = vi.fn().mockReturnValue({ limit: limitMock });
    const gtMock = vi.fn().mockReturnValue({ order: orderMock });
    const selectMock = vi.fn().mockReturnValue({ gt: gtMock });
    const fromMock = vi.fn().mockReturnValue({ select: selectMock });

    const fakeClient = { from: fromMock } as unknown as SupabaseClient;
    const supabaseTransport = createSupabaseTransport(fakeClient);

    const rows = await supabaseTransport.fetchChanges('wallets', 10, 500);

    expect(fromMock).toHaveBeenCalledWith('wallets');
    expect(selectMock).toHaveBeenCalledWith('*');
    expect(gtMock).toHaveBeenCalledWith('server_seq', 10);
    expect(orderMock).toHaveBeenCalledWith('server_seq', { ascending: true });
    expect(limitMock).toHaveBeenCalledWith(500);

    expect(rows).toHaveLength(1);
    const pulled = rows[0] as WalletRow;
    expect(pulled.opening_balance).toBe('1500000');
    expect(typeof pulled.opening_balance).toBe('string');
    expect(pulled.server_seq).toBe(42);
    expect(typeof pulled.server_seq).toBe('number');
  });

  test('normalizes transaction amount to decimal string and maps fetch errors to NETWORK', async () => {
    const txRow: Omit<TransactionRow, 'amount' | 'server_seq'> & {
      amount: number;
      server_seq: string;
    } = {
      id: '44444444-4444-4444-8444-444444444444',
      household_id: HOUSEHOLD_ID,
      hlc: formatHlc({ wallMs: BASE_NOW_MS, counter: 0, nodeId: REMOTE_NODE }),
      updated_by: null,
      deleted_at: null,
      server_seq: '77',
      created_at: '2026-12-07T00:00:00.000Z',
      kind: 'expense',
      occurred_on: '2026-12-07',
      wallet_id: '11111111-1111-4111-8111-000000000001',
      to_wallet_id: null,
      amount: 88000,
      category_id: null,
      paid_by: null,
      note: null,
      tags: [],
      parent_id: null,
      splits: null,
      goal_id: null,
      rule_id: null,
      debt_id: null,
    };

    const limitMock = vi
      .fn()
      .mockResolvedValueOnce({ data: [txRow], error: null })
      .mockResolvedValueOnce({
        data: null,
        error: { message: 'TypeError: Failed to fetch', code: '' },
      });
    const orderMock = vi.fn().mockReturnValue({ limit: limitMock });
    const gtMock = vi.fn().mockReturnValue({ order: orderMock });
    const selectMock = vi.fn().mockReturnValue({ gt: gtMock });
    const fromMock = vi.fn().mockReturnValue({ select: selectMock });

    const fakeClient = { from: fromMock } as unknown as SupabaseClient;
    const supabaseTransport = createSupabaseTransport(fakeClient);

    const rows = await supabaseTransport.fetchChanges('transactions', 0, 100);
    expect((rows[0] as TransactionRow).amount).toBe('88000');
    expect(rows[0]?.server_seq).toBe(77);

    await expect(
      supabaseTransport.fetchChanges('transactions', 77, 100),
    ).rejects.toSatisfy(
      (err: unknown) => err instanceof SyncError && err.code === 'NETWORK',
    );
  });

  test('normalizeFetchedRow converts all three goals money columns to strings while preserving nulls', () => {
    const normalizedRegular = normalizeFetchedRow('goals', {
      id: '55555555-5555-4555-8555-000000000001',
      household_id: HOUSEHOLD_ID,
      hlc: formatHlc({ wallMs: BASE_NOW_MS, counter: 0, nodeId: REMOTE_NODE }),
      updated_by: null,
      deleted_at: null,
      server_seq: '12',
      created_at: '2026-12-08T00:00:00.000Z',
      name: 'Renovasi Dapur',
      kind: 'regular',
      target_amount: 50000000,
      target_months: null,
      deadline: '2027-06',
      monthly_contribution: 2500000,
      opening_amount: 10000000,
      sort_order: 1,
    }) as GoalRow;

    expect(normalizedRegular.target_amount).toBe('50000000');
    expect(normalizedRegular.monthly_contribution).toBe('2500000');
    expect(normalizedRegular.opening_amount).toBe('10000000');
    expect(normalizedRegular.server_seq).toBe(12);

    const normalizedEmergency = normalizeFetchedRow('goals', {
      id: '55555555-5555-4555-8555-000000000002',
      household_id: HOUSEHOLD_ID,
      hlc: formatHlc({ wallMs: BASE_NOW_MS + 1, counter: 0, nodeId: REMOTE_NODE }),
      updated_by: null,
      deleted_at: null,
      server_seq: 13,
      created_at: '2026-12-08T00:00:00.000Z',
      name: 'Dana Darurat',
      kind: 'emergency',
      target_amount: null,
      target_months: 6,
      deadline: null,
      monthly_contribution: 0,
      opening_amount: 1000000,
      sort_order: 0,
    }) as GoalRow;

    expect(normalizedEmergency.target_amount).toBeNull();
    expect(normalizedEmergency.monthly_contribution).toBe('0');
    expect(normalizedEmergency.opening_amount).toBe('1000000');
  });
});

describe('AppDatabase version 2 upgrade', () => {
  test('backfills splits, goal_id, and rule_id as null when upgrading a v1 database with existing transactions', async () => {
    const upgradeDbName = `keuangan-v1-upgrade-${crypto.randomUUID()}`;
    const v1Db = new Dexie(upgradeDbName);
    v1Db.version(1).stores({
      wallets: 'id, household_id, deleted_at',
      categories: 'id, household_id, deleted_at',
      transactions: 'id, household_id, deleted_at',
      outbox: '++seq, [table+rowId], table',
      syncState: 'table',
      meta: 'key',
    });

    await v1Db.open();
    await v1Db.table('transactions').put({
      id: '44444444-4444-4444-8444-000000000099',
      household_id: HOUSEHOLD_ID,
      hlc: formatHlc({ wallMs: BASE_NOW_MS, counter: 0, nodeId: REMOTE_NODE }),
      updated_by: null,
      deleted_at: null,
      server_seq: 5,
      created_at: '2026-12-07T00:00:00.000Z',
      kind: 'expense',
      occurred_on: '2026-12-07',
      wallet_id: '11111111-1111-4111-8111-000000000001',
      to_wallet_id: null,
      amount: '55000',
      category_id: null,
      paid_by: null,
      note: 'Transaksi versi 1',
      tags: [],
      parent_id: null,
    });
    v1Db.close();

    const upgradedDb = createDatabase(upgradeDbName);
    try {
      const upgradedTx = await upgradedDb.transactions.get(
        '44444444-4444-4444-8444-000000000099',
      );
      expect(upgradedTx?.splits).toBeNull();
      expect(upgradedTx?.goal_id).toBeNull();
      expect(upgradedTx?.rule_id).toBeNull();
    } finally {
      upgradedDb.close();
      await upgradedDb.delete();
    }
  });
});

describe('Stage 2b sync normalization, pull, and Dexie v3 upgrade', () => {
  test('normalizeFetchedRow stringifies loan_principal on recurring_rules and preserves null', () => {
    const withLoan = normalizeFetchedRow('recurring_rules', {
      id: '55555555-5555-4555-8555-000000000001',
      household_id: HOUSEHOLD_ID,
      hlc: formatHlc({ wallMs: BASE_NOW_MS, counter: 0, nodeId: REMOTE_NODE }),
      updated_by: null,
      deleted_at: null,
      server_seq: 20,
      created_at: '2026-12-08T00:00:00.000Z',
      name: 'Cicilan motor',
      amount: 850000,
      day_of_month: 18,
      wallet_id: null,
      category_id: null,
      is_subscription: false,
      remaining_count: 14,
      loan_principal: 16000000,
      loan_total_count: 24,
      sort_order: 0,
    }) as Record<string, unknown>;

    expect(withLoan.amount).toBe('850000');
    expect(withLoan.loan_principal).toBe('16000000');
    expect(withLoan.loan_total_count).toBe(24);

    const withoutLoan = normalizeFetchedRow('recurring_rules', {
      ...withLoan,
      id: '55555555-5555-4555-8555-000000000002',
      loan_principal: null,
      loan_total_count: null,
    }) as Record<string, unknown>;

    expect(withoutLoan.loan_principal).toBeNull();
    expect(withoutLoan.loan_total_count).toBeNull();
  });

  test('pullChanges pulls annual goals cleanly without errors', async () => {
    transport.seed('goals', [
      {
        id: '44444444-4444-4444-8444-000000000010',
        household_id: HOUSEHOLD_ID,
        hlc: formatHlc({ wallMs: BASE_NOW_MS, counter: 0, nodeId: REMOTE_NODE }),
        updated_by: null,
        deleted_at: null,
        server_seq: 1,
        created_at: '2026-12-08T00:00:00.000Z',
        name: 'Pajak motor',
        kind: 'annual',
        target_amount: '450000',
        target_months: null,
        deadline: '2027-03',
        monthly_contribution: '0',
        opening_amount: '150000',
        sort_order: 0,
      } as GoalRow,
    ]);

    const res = await pullChanges(db, transport, 500, BASE_NOW_MS + 1000);
    expect(res.received).toBe(1);
    const saved = await db.goals.get('44444444-4444-4444-8444-000000000010');
    expect(saved?.kind).toBe('annual');
    expect(saved?.deadline).toBe('2027-03');
  });

  test('upgrading Dexie from v2 to v3 backfills debt_id and loan columns to null', async () => {
    const upgradeDbName = `keuangan-v2-upgrade-${crypto.randomUUID()}`;
    const v2Db = new Dexie(upgradeDbName);
    v2Db.version(1).stores({
      wallets: 'id, household_id, deleted_at',
      categories: 'id, household_id, deleted_at',
      transactions: 'id, household_id, deleted_at',
      outbox: '++seq, [table+rowId], table',
      syncState: 'table',
      meta: 'key',
    });
    v2Db.version(2).stores({
      wallets: 'id, household_id, deleted_at',
      categories: 'id, household_id, deleted_at',
      goals: 'id, household_id, deleted_at',
      recurring_rules: 'id, household_id, deleted_at',
      transactions:
        'id, household_id, occurred_on, wallet_id, category_id, rule_id, deleted_at',
      budgets: 'id, household_id, deleted_at',
      period_closes: 'id, household_id, deleted_at',
      outbox: '++seq, [table+rowId], table',
      syncState: 'table',
      meta: 'key',
    });

    await v2Db.open();
    await v2Db.table('transactions').put({
      id: '44444444-4444-4444-8444-000000000077',
      household_id: HOUSEHOLD_ID,
      hlc: formatHlc({ wallMs: BASE_NOW_MS, counter: 0, nodeId: REMOTE_NODE }),
      updated_by: null,
      deleted_at: null,
      server_seq: 5,
      created_at: '2026-12-08T00:00:00.000Z',
      kind: 'expense',
      occurred_on: '2026-12-08',
      wallet_id: '11111111-1111-4111-8111-000000000001',
      to_wallet_id: null,
      amount: '55000',
      category_id: null,
      paid_by: null,
      note: 'Transaksi versi 2',
      tags: [],
      parent_id: null,
      splits: null,
      goal_id: null,
      rule_id: null,
    });
    await v2Db.table('recurring_rules').put({
      id: '55555555-5555-4555-8555-000000000077',
      household_id: HOUSEHOLD_ID,
      hlc: formatHlc({ wallMs: BASE_NOW_MS, counter: 1, nodeId: REMOTE_NODE }),
      updated_by: null,
      deleted_at: null,
      server_seq: 6,
      created_at: '2026-12-08T00:00:00.000Z',
      name: 'Listrik',
      amount: '350000',
      day_of_month: 10,
      wallet_id: null,
      category_id: null,
      is_subscription: false,
      remaining_count: null,
      sort_order: 0,
    });
    v2Db.close();

    const upgradedDb = createDatabase(upgradeDbName);
    try {
      const tx = (await upgradedDb.transactions.get(
        '44444444-4444-4444-8444-000000000077',
      )) as unknown as Record<string, unknown>;
      const rule = (await upgradedDb.recurring_rules.get(
        '55555555-5555-4555-8555-000000000077',
      )) as unknown as Record<string, unknown>;

      expect(tx.debt_id).toBeNull();
      expect(rule.loan_principal).toBeNull();
      expect(rule.loan_total_count).toBeNull();
    } finally {
      upgradedDb.close();
      await upgradedDb.delete();
    }
  });
});
