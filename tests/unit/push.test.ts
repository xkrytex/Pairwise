import 'fake-indexeddb/auto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { createDatabase, type AppDatabase } from '../../src/db/database';
import { formatHlc } from '../../src/sync/hlc';
import { pendingCount, writeLocal } from '../../src/sync/local-write';
import { pushPending } from '../../src/sync/push';
import {
  SyncError,
  createSupabaseTransport,
} from '../../src/sync/transport';
import { FakeTransport } from '../helpers/fake-transport';

const HOUSEHOLD_ID = '22222222-2222-4222-8222-222222222222';
const BASE_NOW_MS = 1765100000000;

let db: AppDatabase;
let transport: FakeTransport;

beforeEach(() => {
  db = createDatabase(`keuangan-push-test-${crypto.randomUUID()}`);
  transport = new FakeTransport();
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  db.close();
  await db.delete();
});

function makeWalletInput(
  overrides: Partial<Parameters<typeof writeLocal<'wallets'>>[2]> = {},
) {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    household_id: HOUSEHOLD_ID,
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

function makeCategoryInput(
  overrides: Partial<Parameters<typeof writeLocal<'categories'>>[2]> = {},
) {
  return {
    id: '33333333-3333-4333-8333-333333333333',
    household_id: HOUSEHOLD_ID,
    deleted_at: null,
    created_at: '2026-12-07T00:00:00.000Z',
    name: 'Belanja Harian',
    kind: 'expense' as const,
    parent_id: null,
    icon: null,
    group_kind: 'needs' as const,
    sort_order: 0,
    ...overrides,
  };
}

function makeTransactionInput(
  overrides: Partial<Parameters<typeof writeLocal<'transactions'>>[2]> = {},
) {
  return {
    id: '44444444-4444-4444-8444-444444444444',
    household_id: HOUSEHOLD_ID,
    deleted_at: null,
    created_at: '2026-12-07T00:00:00.000Z',
    kind: 'expense' as const,
    occurred_on: '2026-12-07',
    wallet_id: '11111111-1111-4111-8111-111111111111',
    to_wallet_id: null,
    amount: '75000',
    category_id: '33333333-3333-4333-8333-333333333333',
    paid_by: null,
    note: 'Makan siang',
    tags: ['makan'],
    parent_id: null,
    ...overrides,
  };
}

describe('pushPending', () => {
  test('pushes pending rows to the server and empties the outbox', async () => {
    const written = await writeLocal(db, 'wallets', makeWalletInput(), BASE_NOW_MS);

    const result = await pushPending(db, transport);

    expect(result).toEqual({ sent: 1 });
    expect(await pendingCount(db)).toBe(0);

    const serverRow = transport.getRow('wallets', written.id);
    expect(serverRow).toBeDefined();
    expect(serverRow?.name).toBe('Dompet Tunai');
    expect(serverRow?.hlc).toBe(written.hlc);
    expect(serverRow?.server_seq).toBe(1);

    const sentPayload = transport.getApplyCalls()[0]?.rows[0] as Record<
      string,
      unknown
    >;
    expect('updated_by' in sentPayload).toBe(false);
    expect('server_seq' in sentPayload).toBe(false);
  });

  test('keeps outbox entries intact when transport fails with NETWORK', async () => {
    const written = await writeLocal(db, 'wallets', makeWalletInput(), BASE_NOW_MS);
    transport.failNext('NETWORK', 'Network offline');

    await expect(pushPending(db, transport)).rejects.toSatisfy(
      (err: unknown) => err instanceof SyncError && err.code === 'NETWORK',
    );

    expect(await pendingCount(db)).toBe(1);
    expect(transport.getRow('wallets', written.id)).toBeUndefined();
  });

  test('keeps concurrent local writes added while push is in flight', async () => {
    await writeLocal(
      db,
      'wallets',
      makeWalletInput({ name: 'Versi Awal' }),
      BASE_NOW_MS,
    );

    let triggeredConcurrentWrite = false;
    transport.onBeforeApply = async () => {
      if (!triggeredConcurrentWrite) {
        triggeredConcurrentWrite = true;
        await writeLocal(
          db,
          'wallets',
          makeWalletInput({ name: 'Versi Concurrent' }),
          BASE_NOW_MS + 1000,
        );
      }
    };

    const firstPush = await pushPending(db, transport);
    expect(firstPush).toEqual({ sent: 1 });
    expect(await pendingCount(db)).toBe(1);

    const secondPush = await pushPending(db, transport);
    expect(secondPush).toEqual({ sent: 1 });
    expect(await pendingCount(db)).toBe(0);

    const serverRow = transport.getRow(
      'wallets',
      '11111111-1111-4111-8111-111111111111',
    );
    expect(serverRow?.name).toBe('Versi Concurrent');
  });

  test('pushes wallets and categories before transactions that reference them', async () => {
    // Write transaction first locally so outbox seq order would be transaction -> category -> wallet.
    const walletId = '11111111-1111-4111-8111-111111111111';
    const categoryId = '33333333-3333-4333-8333-333333333333';
    const txId = '44444444-4444-4444-8444-444444444444';

    await writeLocal(
      db,
      'transactions',
      makeTransactionInput({ id: txId, wallet_id: walletId, category_id: categoryId }),
      BASE_NOW_MS,
    );
    await writeLocal(
      db,
      'categories',
      makeCategoryInput({ id: categoryId }),
      BASE_NOW_MS + 10,
    );
    await writeLocal(
      db,
      'wallets',
      makeWalletInput({ id: walletId }),
      BASE_NOW_MS + 20,
    );

    const result = await pushPending(db, transport);

    expect(result).toEqual({ sent: 3 });
    expect(transport.getApplyCalls().map((call) => call.table)).toEqual([
      'wallets',
      'categories',
      'transactions',
    ]);
    expect(await pendingCount(db)).toBe(0);
  });

  test('pushes goals and recurring_rules before transactions in one round', async () => {
    const walletId = '11111111-1111-4111-8111-111111111111';
    const categoryId = '33333333-3333-4333-8333-333333333333';
    const goalId = '55555555-5555-4555-8555-555555555555';
    const ruleId = '66666666-6666-4666-8666-666666666666';
    const txId = '44444444-4444-4444-8444-444444444445';

    await writeLocal(
      db,
      'transactions',
      makeTransactionInput({
        id: txId,
        wallet_id: walletId,
        category_id: categoryId,
        goal_id: goalId,
        rule_id: ruleId,
      }),
      BASE_NOW_MS,
    );
    await writeLocal(
      db,
      'recurring_rules',
      {
        id: ruleId,
        household_id: HOUSEHOLD_ID,
        deleted_at: null,
        created_at: '2026-12-08T00:00:00.000Z',
        name: 'Internet Rumah',
        amount: '350000',
        day_of_month: 20,
        wallet_id: walletId,
        category_id: categoryId,
        is_subscription: false,
        remaining_count: null,
        sort_order: 0,
      },
      BASE_NOW_MS + 10,
    );
    await writeLocal(
      db,
      'goals',
      {
        id: goalId,
        household_id: HOUSEHOLD_ID,
        deleted_at: null,
        created_at: '2026-12-08T00:00:00.000Z',
        name: 'Dana Darurat',
        kind: 'emergency',
        target_amount: null,
        target_months: 6,
        deadline: null,
        monthly_contribution: '1000000',
        opening_amount: '5000000',
        sort_order: 0,
      },
      BASE_NOW_MS + 20,
    );

    const result = await pushPending(db, transport);

    expect(result).toEqual({ sent: 3 });
    expect(transport.getApplyCalls().map((call) => call.table)).toEqual([
      'goals',
      'recurring_rules',
      'transactions',
    ]);
    expect(await pendingCount(db)).toBe(0);
  });

  test('deduplicates repeated local edits per rowId and sends latest row once', async () => {
    const id = '11111111-1111-4111-8111-111111111111';
    await writeLocal(db, 'wallets', makeWalletInput({ id, name: 'Pertama' }), BASE_NOW_MS);
    const second = await writeLocal(
      db,
      'wallets',
      makeWalletInput({ id, name: 'Terbaru' }),
      BASE_NOW_MS + 50,
    );

    expect(await pendingCount(db)).toBe(2);

    const result = await pushPending(db, transport);

    expect(result).toEqual({ sent: 1 });
    expect(await pendingCount(db)).toBe(0);
    expect(transport.getApplyCalls()[0]?.rows).toHaveLength(1);
    expect(transport.getRow('wallets', id)?.name).toBe('Terbaru');
    expect(transport.getRow('wallets', id)?.hlc).toBe(second.hlc);
  });

  test('splits large tables into batchSize chunks and preserves unsent chunks on mid-push failure', async () => {
    for (let i = 0; i < 5; i += 1) {
      await writeLocal(
        db,
        'wallets',
        makeWalletInput({
          id: `11111111-1111-4111-8111-11111111110${i}`,
          name: `Dompet ${i}`,
        }),
        BASE_NOW_MS + i,
      );
    }

    let calls = 0;
    transport.onBeforeApply = () => {
      calls += 1;
      if (calls === 1) {
        transport.failNext('NETWORK', 'dropped on second chunk');
      }
    };

    await expect(pushPending(db, transport, 2)).rejects.toSatisfy(
      (err: unknown) => err instanceof SyncError && err.code === 'NETWORK',
    );
    expect(await pendingCount(db)).toBe(3);

    transport.onBeforeApply = undefined;
    const resumed = await pushPending(db, transport, 2);
    expect(resumed).toEqual({ sent: 3 });
    expect(await pendingCount(db)).toBe(0);
    expect(transport.getAll('wallets')).toHaveLength(5);
  });

  test('clears outbox entry when server rejects stale row after successful RPC', async () => {
    const id = '11111111-1111-4111-8111-111111111111';
    transport.seed('wallets', [
      {
        ...makeWalletInput({ id, name: 'Dari Istri' }),
        hlc: formatHlc({
          wallMs: BASE_NOW_MS + 10_000,
          counter: 0,
          nodeId: 'f'.repeat(32),
        }),
        updated_by: null,
        server_seq: 1,
      },
    ]);

    await writeLocal(db, 'wallets', makeWalletInput({ id, name: 'Lokal Lama' }), BASE_NOW_MS);

    const result = await pushPending(db, transport);

    expect(result).toEqual({ sent: 1 });
    expect(await pendingCount(db)).toBe(0);
    expect(transport.getRow('wallets', id)?.name).toBe('Dari Istri');
  });

  test('returns sent: 0 without calling transport when outbox is empty', async () => {
    const result = await pushPending(db, transport);
    expect(result).toEqual({ sent: 0 });
    expect(transport.getApplyCalls()).toHaveLength(0);
  });

  test('pushes debts before transactions in FK-safe order', async () => {
    const wallet = await writeLocal(db, 'wallets', makeWalletInput(), BASE_NOW_MS);
    const debtId = '66666666-6666-4666-8666-666666666601';
    await writeLocal(
      db,
      'transactions',
      makeTransactionInput({
        id: '77777777-7777-4777-8777-777777777701',
        kind: 'adjustment',
        wallet_id: wallet.id,
        category_id: null,
        amount: '1000000',
        note: 'Pinjam dari Kak Dewi',
        debt_id: debtId,
      }),
      BASE_NOW_MS + 100,
    );
    await writeLocal(
      db,
      'debts',
      {
        id: debtId,
        household_id: HOUSEHOLD_ID,
        name: 'Kak Dewi',
        direction: 'owe',
        promise: null,
        sort_order: 0,
        deleted_at: null,
        created_at: '2026-12-08T00:00:00.000Z',
      },
      BASE_NOW_MS + 200,
    );

    const result = await pushPending(db, transport);
    expect(result).toEqual({ sent: 3 });

    const pushedTables = transport.getApplyCalls().map((c) => c.table);
    expect(pushedTables.indexOf('debts')).toBeGreaterThanOrEqual(0);
    expect(pushedTables.indexOf('transactions')).toBeGreaterThanOrEqual(0);
    expect(pushedTables.indexOf('debts')).toBeLessThan(
      pushedTables.indexOf('transactions'),
    );
  });
});

describe('createSupabaseTransport.applyChanges & getSupabase', () => {
  test('sends money fields as decimal strings to apply_changes RPC', async () => {
    const rpcMock = vi.fn().mockResolvedValue({
      data: { applied: ['id-1'], rejected: [] },
      error: null,
    });
    const fakeClient = { rpc: rpcMock } as unknown as SupabaseClient;
    const supabaseTransport = createSupabaseTransport(fakeClient);

    const walletPayload = {
      ...makeWalletInput({ id: 'id-1' }),
      opening_balance: 2500000 as unknown as string,
      hlc: formatHlc({ wallMs: BASE_NOW_MS, counter: 0, nodeId: 'a'.repeat(32) }),
    };

    const walletRes = await supabaseTransport.applyChanges('wallets', [walletPayload]);
    expect(walletRes).toEqual({ applied: ['id-1'], rejected: [] });
    expect(rpcMock).toHaveBeenNthCalledWith(1, 'apply_changes', {
      p_table: 'wallets',
      p_rows: [expect.objectContaining({ id: 'id-1', opening_balance: '2500000' })],
    });

    const txPayload = {
      ...makeTransactionInput({ id: 'id-2' }),
      amount: 99000n as unknown as string,
      hlc: formatHlc({ wallMs: BASE_NOW_MS, counter: 1, nodeId: 'a'.repeat(32) }),
    };
    await supabaseTransport.applyChanges('transactions', [txPayload]);
    expect(rpcMock).toHaveBeenNthCalledWith(2, 'apply_changes', {
      p_table: 'transactions',
      p_rows: [expect.objectContaining({ id: 'id-2', amount: '99000' })],
    });

    const rulePayload = {
      id: 'id-3',
      household_id: HOUSEHOLD_ID,
      name: 'Cicilan motor',
      amount: 850000 as unknown as string,
      day_of_month: 18,
      wallet_id: 'id-1',
      category_id: null,
      is_subscription: false,
      remaining_count: 14,
      loan_principal: 16000000 as unknown as string,
      loan_total_count: 24,
      sort_order: 0,
      deleted_at: null,
      created_at: '2026-12-08T00:00:00.000Z',
      hlc: formatHlc({ wallMs: BASE_NOW_MS, counter: 2, nodeId: 'a'.repeat(32) }),
    };
    await supabaseTransport.applyChanges('recurring_rules', [rulePayload]);
    expect(rpcMock).toHaveBeenNthCalledWith(3, 'apply_changes', {
      p_table: 'recurring_rules',
      p_rows: [
        expect.objectContaining({
          id: 'id-3',
          amount: '850000',
          loan_principal: '16000000',
        }),
      ],
    });
  });

  test.each([
    ['CLOCK_AHEAD', 'CLOCK_AHEAD'],
    ['NOT_MEMBER: user is not a member', 'NOT_MEMBER'],
    ['UNKNOWN_TABLE: bad table', 'UNKNOWN_TABLE'],
    ['TypeError: Failed to fetch', 'NETWORK'],
    ['FetchError: request failed due to offline connection', 'NETWORK'],
    ['some unexpected constraint violation', 'UNKNOWN'],
  ] as const)(
    'maps RPC error message %s to SyncError(%s)',
    async (message, expectedCode) => {
      const fakeClient = {
        rpc: vi.fn().mockResolvedValue({
          data: null,
          error: { message, code: 'P0001' },
        }),
      } as unknown as SupabaseClient;

      const supabaseTransport = createSupabaseTransport(fakeClient);

      await expect(
        supabaseTransport.applyChanges('wallets', []),
      ).rejects.toSatisfy(
        (err: unknown) => err instanceof SyncError && err.code === expectedCode,
      );
    },
  );

  test('maps thrown TypeError from fetch failure to SyncError(NETWORK)', async () => {
    const fakeClient = {
      rpc: vi.fn().mockRejectedValue(new TypeError('Failed to fetch')),
    } as unknown as SupabaseClient;

    const supabaseTransport = createSupabaseTransport(fakeClient);

    await expect(
      supabaseTransport.applyChanges('wallets', []),
    ).rejects.toSatisfy(
      (err: unknown) => err instanceof SyncError && err.code === 'NETWORK',
    );
  });

  test('getSupabase returns a singleton configured via env', async () => {
    vi.resetModules();
    vi.stubEnv('VITE_SUPABASE_URL', 'https://example.supabase.co');
    vi.stubEnv('VITE_SUPABASE_ANON_KEY', 'anon-test-key');

    const { getSupabase } = await import('../../src/lib/supabase');
    const first = getSupabase();
    const second = getSupabase();

    expect(first).toBe(second);
    expect(typeof first.rpc).toBe('function');
    expect(typeof first.from).toBe('function');
  });
});
