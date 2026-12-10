import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { createDebt, payDebt } from '../../src/debts/store';
import { debtRemaining } from '../../src/lib/debts';
import { periodFor } from '../../src/lib/period';
import { budgetFor } from '../../src/lib/plan';
import { goalBalance } from '../../src/lib/savings';
import { setBudget } from '../../src/plan/store';
import { saveAnnual, setAsideAnnual } from '../../src/savings/store';
import {
  pendingCount,
  softDelete,
  writeLocal,
  type LocalWriteInput,
} from '../../src/sync/local-write';
import { pullChanges } from '../../src/sync/pull';
import {
  createDeviceForUser,
  disposeDevice,
  setupHousehold,
  type HouseholdSetupWithoutOutsider,
} from '../helpers/local-supabase';

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    if (fn) {
      await fn();
    }
  }
});

function registerCleanup(fn: () => Promise<void>): void {
  cleanups.push(fn);
}

function makeWalletInput(
  householdId: string,
  overrides: Partial<LocalWriteInput<'wallets'>> = {},
): LocalWriteInput<'wallets'> {
  return {
    id: crypto.randomUUID(),
    household_id: householdId,
    deleted_at: null,
    created_at: new Date().toISOString(),
    name: 'Dompet Tunai',
    kind: 'cash',
    owner_user_id: null,
    currency: 'IDR',
    opening_balance: '1000000',
    reconciled_on: null,
    sort_order: 0,
    ...overrides,
  };
}

function makeCategoryInput(
  householdId: string,
  overrides: Partial<LocalWriteInput<'categories'>> = {},
): LocalWriteInput<'categories'> {
  return {
    id: crypto.randomUUID(),
    household_id: householdId,
    deleted_at: null,
    created_at: new Date().toISOString(),
    name: 'Belanja Harian',
    kind: 'expense',
    parent_id: null,
    icon: null,
    group_kind: 'needs',
    sort_order: 0,
    ...overrides,
  };
}

function makeTransactionInput(
  householdId: string,
  walletId: string,
  overrides: Partial<LocalWriteInput<'transactions'>> = {},
): LocalWriteInput<'transactions'> {
  return {
    id: crypto.randomUUID(),
    household_id: householdId,
    deleted_at: null,
    created_at: new Date().toISOString(),
    kind: 'expense',
    occurred_on: '2026-12-07',
    wallet_id: walletId,
    to_wallet_id: null,
    amount: '50000',
    category_id: null,
    paid_by: null,
    note: 'Makan siang',
    tags: ['harian'],
    parent_id: null,
    ...overrides,
  };
}

describe('two-device integration against local Supabase', () => {
  // Share one clean household across non-destructive scenarios to stay well below GoTrue's local sign-in rate limit.
  describe('shared household sync and conflict scenarios', () => {
    let shared: HouseholdSetupWithoutOutsider;

    beforeAll(async () => {
      shared = await setupHousehold({ withOutsider: false });
    });

    beforeEach(() => {
      shared.husband.setOffline(false);
      shared.wife.setOffline(false);
    });

    afterAll(async () => {
      if (shared) {
        await shared.cleanup();
      }
    });

    test('husband records a transaction -> wife sees it after syncNow()', async () => {
      const { husband, wife, householdId } = shared;

      const wallet = await writeLocal(
        husband.db,
        'wallets',
        makeWalletInput(householdId, {
          name: 'Dompet Utama',
          opening_balance: '2000000',
        }),
      );
      const category = await writeLocal(
        husband.db,
        'categories',
        makeCategoryInput(householdId, { name: 'Kebutuhan Dapur' }),
      );
      const tx = await writeLocal(
        husband.db,
        'transactions',
        makeTransactionInput(householdId, wallet.id, {
          category_id: category.id,
          amount: '75000',
          note: 'Beli beras',
          tags: ['dapur'],
        }),
      );

      await husband.engine.syncNow();
      expect(husband.statusStore.get().state).toBe('synced');
      expect(await pendingCount(husband.db)).toBe(0);

      await wife.engine.syncNow();
      expect(wife.statusStore.get().state).toBe('synced');
      expect(await pendingCount(wife.db)).toBe(0);

      const wifeWallet = await wife.db.wallets.get(wallet.id);
      const wifeCategory = await wife.db.categories.get(category.id);
      const wifeTx = await wife.db.transactions.get(tx.id);

      expect(wifeWallet?.name).toBe('Dompet Utama');
      expect(wifeWallet?.opening_balance).toBe('2000000');
      expect(wifeCategory?.name).toBe('Kebutuhan Dapur');
      expect(wifeTx).toBeDefined();
      expect(wifeTx?.amount).toBe('75000');
      expect(wifeTx?.note).toBe('Beli beras');
      expect(wifeTx?.tags).toEqual(['dapur']);
      expect(wifeTx?.hlc).toBe(tx.hlc);
      expect(wifeTx?.updated_by).toBe(husband.userId);
      expect(wifeTx?.server_seq).toBeGreaterThan(0);
    });

    test('both offline edit the same transaction, then reconnect -> converge on higher HLC and audit_log keeps losing version', async () => {
      const { husband, wife, householdId } = shared;

      const wallet = await writeLocal(
        husband.db,
        'wallets',
        makeWalletInput(householdId),
      );
      const initialTx = await writeLocal(
        husband.db,
        'transactions',
        makeTransactionInput(householdId, wallet.id, {
          amount: '50000',
          note: 'Awal',
        }),
      );

      await husband.engine.syncNow();
      await wife.engine.syncNow();

      const wifeInitial = await wife.db.transactions.get(initialTx.id);
      expect(wifeInitial).toBeDefined();

      husband.setOffline(true);
      wife.setOffline(true);

      const baseNow = Date.now();
      const husbandEdited = await writeLocal(
        husband.db,
        'transactions',
        {
          ...initialTx,
          amount: '60000',
          note: 'Edit suami kalah',
        },
        baseNow + 2_000,
      );
      const wifeEdited = await writeLocal(
        wife.db,
        'transactions',
        {
          ...wifeInitial!,
          amount: '95000',
          note: 'Edit istri menang',
        },
        baseNow + 10_000,
      );
      expect(wifeEdited.hlc > husbandEdited.hlc).toBe(true);

      await husband.engine.syncNow();
      expect(husband.statusStore.get().state).toBe('error');
      expect(husband.statusStore.get().error).toBe('NETWORK');
      expect(await pendingCount(husband.db)).toBe(1);

      await wife.engine.syncNow();
      expect(wife.statusStore.get().state).toBe('error');
      expect(wife.statusStore.get().error).toBe('NETWORK');
      expect(await pendingCount(wife.db)).toBe(1);

      wife.setOffline(false);
      await wife.engine.syncNow();
      expect(wife.statusStore.get().state).toBe('synced');
      expect(await pendingCount(wife.db)).toBe(0);

      husband.setOffline(false);
      await husband.engine.syncNow();
      expect(husband.statusStore.get().state).toBe('synced');
      expect(await pendingCount(husband.db)).toBe(0);

      const husbandFinal = await husband.db.transactions.get(initialTx.id);
      const wifeFinal = await wife.db.transactions.get(initialTx.id);

      expect(husbandFinal?.hlc).toBe(wifeEdited.hlc);
      expect(husbandFinal?.amount).toBe('95000');
      expect(husbandFinal?.note).toBe('Edit istri menang');
      expect(husbandFinal?.updated_by).toBe(wife.userId);

      expect(wifeFinal?.hlc).toBe(wifeEdited.hlc);
      expect(wifeFinal?.amount).toBe('95000');
      expect(wifeFinal?.note).toBe('Edit istri menang');
      expect(wifeFinal?.updated_by).toBe(wife.userId);

      const { data: auditRows, error: auditErr } = await husband.client
        .from('audit_log')
        .select('action, old_data, new_data')
        .eq('row_id', initialTx.id)
        .order('id', { ascending: true });

      expect(auditErr).toBeNull();
      const rejectedRows = (auditRows ?? []).filter((row) => row.action === 'rejected');
      expect(rejectedRows).toHaveLength(1);
      expect(rejectedRows[0]?.new_data).toMatchObject({
        hlc: husbandEdited.hlc,
        note: 'Edit suami kalah',
        amount: '60000',
      });
      expect(rejectedRows[0]?.old_data).toMatchObject({
        hlc: wifeEdited.hlc,
        note: 'Edit istri menang',
      });
    });

    test('apply_changes response dropped after server applies -> resend creates no duplicates (Fokus tinjauan 2)', async () => {
      const { husband, wife, householdId } = shared;

      const wallet = await writeLocal(
        husband.db,
        'wallets',
        makeWalletInput(householdId),
      );
      await husband.engine.syncNow();

      const tx = await writeLocal(
        husband.db,
        'transactions',
        makeTransactionInput(householdId, wallet.id, {
          amount: '125000',
          note: 'Respon hilang',
        }),
      );

      husband.dropNextApplyResponse();
      await husband.engine.syncNow();

      expect(husband.statusStore.get().state).toBe('error');
      expect(husband.statusStore.get().error).toBe('NETWORK');
      expect(await pendingCount(husband.db)).toBe(1);

      const { data: afterDropRows, error: afterDropErr } = await husband.client
        .from('transactions')
        .select('id')
        .eq('wallet_id', wallet.id);
      expect(afterDropErr).toBeNull();
      expect(afterDropRows).toHaveLength(1);
      expect(afterDropRows?.[0]?.id).toBe(tx.id);

      await husband.engine.syncNow();
      expect(husband.statusStore.get().state).toBe('synced');
      expect(await pendingCount(husband.db)).toBe(0);
      expect(
        await husband.db.transactions.filter((row) => row.wallet_id === wallet.id).count(),
      ).toBe(1);

      const { data: afterResendRows, error: afterResendErr } = await husband.client
        .from('transactions')
        .select('id, amount, note')
        .eq('wallet_id', wallet.id);
      expect(afterResendErr).toBeNull();
      expect(afterResendRows).toHaveLength(1);
      expect(String(afterResendRows?.[0]?.amount)).toBe('125000');

      await wife.engine.syncNow();
      expect(
        await wife.db.transactions.filter((row) => row.wallet_id === wallet.id).count(),
      ).toBe(1);
      expect((await wife.db.transactions.get(tx.id))?.note).toBe('Respon hilang');

      const { data: auditRows, error: auditErr } = await husband.client
        .from('audit_log')
        .select('action')
        .eq('row_id', tx.id)
        .order('id', { ascending: true });
      expect(auditErr).toBeNull();
      expect((auditRows ?? []).map((row) => row.action)).toEqual([
        'insert',
        'rejected',
      ]);
    });

    test('one device softDeletes while another edits the same row -> both devices converge to highest HLC', async () => {
      const { husband, wife, householdId } = shared;

      const wallet = await writeLocal(
        husband.db,
        'wallets',
        makeWalletInput(householdId),
      );
      const txDeleteWins = await writeLocal(
        husband.db,
        'transactions',
        makeTransactionInput(householdId, wallet.id, { note: 'Awal A' }),
      );
      const txEditWins = await writeLocal(
        husband.db,
        'transactions',
        makeTransactionInput(householdId, wallet.id, { note: 'Awal B' }),
      );

      await husband.engine.syncNow();
      await wife.engine.syncNow();

      const wifeCopyA = await wife.db.transactions.get(txDeleteWins.id);
      const wifeCopyB = await wife.db.transactions.get(txEditWins.id);
      expect(wifeCopyA).toBeDefined();
      expect(wifeCopyB).toBeDefined();

      husband.setOffline(true);
      wife.setOffline(true);

      const baseNow = Date.now();
      await writeLocal(
        wife.db,
        'transactions',
        { ...wifeCopyA!, note: 'Edit kalah A' },
        baseNow + 2_000,
      );
      const husbandDeletedA = await softDelete(
        husband.db,
        'transactions',
        txDeleteWins.id,
        baseNow + 10_000,
      );

      await softDelete(
        husband.db,
        'transactions',
        txEditWins.id,
        baseNow + 3_000,
      );
      const wifeEditedB = await writeLocal(
        wife.db,
        'transactions',
        { ...wifeCopyB!, deleted_at: null, note: 'Edit menang B' },
        baseNow + 12_000,
      );

      husband.setOffline(false);
      wife.setOffline(false);

      await husband.engine.syncNow();
      await wife.engine.syncNow();
      await husband.engine.syncNow();

      expect(await pendingCount(husband.db)).toBe(0);
      expect(await pendingCount(wife.db)).toBe(0);

      const husbandA = await husband.db.transactions.get(txDeleteWins.id);
      const wifeA = await wife.db.transactions.get(txDeleteWins.id);
      expect(husbandA?.deleted_at).not.toBeNull();
      expect(wifeA?.deleted_at).not.toBeNull();
      expect(husbandA?.hlc).toBe(husbandDeletedA.hlc);
      expect(wifeA?.hlc).toBe(husbandDeletedA.hlc);

      const husbandB = await husband.db.transactions.get(txEditWins.id);
      const wifeB = await wife.db.transactions.get(txEditWins.id);
      expect(husbandB?.deleted_at).toBeNull();
      expect(wifeB?.deleted_at).toBeNull();
      expect(husbandB?.note).toBe('Edit menang B');
      expect(wifeB?.note).toBe('Edit menang B');
      expect(husbandB?.hlc).toBe(wifeEditedB.hlc);
      expect(wifeB?.hlc).toBe(wifeEditedB.hlc);
    });

    test('Stage 2a: husband writes goals, recurring_rules, budgets, split transaction, and period_closes -> wife pulls all intact', async () => {
      const { husband, wife, householdId } = shared;

      const wallet = await writeLocal(
        husband.db,
        'wallets',
        makeWalletInput(householdId, {
          name: 'BCA Stage 2a',
          kind: 'bank',
          opening_balance: '5000000',
        }),
      );
      const savingsWallet = await writeLocal(
        husband.db,
        'wallets',
        makeWalletInput(householdId, {
          name: 'Tabungan Stage 2a',
          kind: 'savings',
          opening_balance: '2000000',
        }),
      );
      const catDapur = await writeLocal(
        husband.db,
        'categories',
        makeCategoryInput(householdId, { name: 'Dapur 2a' }),
      );
      const catAnak = await writeLocal(
        husband.db,
        'categories',
        makeCategoryInput(householdId, { name: 'Anak 2a' }),
      );
      const goal = await writeLocal(husband.db, 'goals', {
        id: crypto.randomUUID(),
        household_id: householdId,
        name: 'Dana darurat',
        kind: 'emergency',
        target_amount: null,
        target_months: 6,
        deadline: null,
        monthly_contribution: '1600000',
        opening_amount: '2000000',
        sort_order: 0,
        deleted_at: null,
        created_at: new Date().toISOString(),
      });
      const rule = await writeLocal(husband.db, 'recurring_rules', {
        id: crypto.randomUUID(),
        household_id: householdId,
        name: 'Listrik',
        amount: '350000',
        day_of_month: 10,
        wallet_id: wallet.id,
        category_id: catDapur.id,
        is_subscription: false,
        remaining_count: null,
        sort_order: 0,
        deleted_at: null,
        created_at: new Date().toISOString(),
      });
      const budget = await writeLocal(husband.db, 'budgets', {
        id: crypto.randomUUID(),
        household_id: householdId,
        category_id: catDapur.id,
        period_start: '2026-11-25',
        amount: '1800000',
        deleted_at: null,
        created_at: new Date().toISOString(),
      });
      const splitTx = await writeLocal(
        husband.db,
        'transactions',
        makeTransactionInput(householdId, wallet.id, {
          amount: '100000',
          category_id: null,
          note: 'Indomaret pecahan',
          tags: ['mudik2027'],
          splits: [
            { category_id: catDapur.id, amount: '60000' },
            { category_id: catAnak.id, amount: '40000' },
          ],
          goal_id: null,
          rule_id: null,
        }),
      );
      const closeRow = await writeLocal(husband.db, 'period_closes', {
        id: crypto.randomUUID(),
        household_id: householdId,
        period_start: '2026-11-25',
        leftover_moved: '450000',
        goal_id: goal.id,
        deleted_at: null,
        created_at: new Date().toISOString(),
      });

      await husband.engine.syncNow();
      expect(husband.statusStore.get().state).toBe('synced');
      expect(await pendingCount(husband.db)).toBe(0);

      await wife.engine.syncNow();
      expect(wife.statusStore.get().state).toBe('synced');
      expect(await pendingCount(wife.db)).toBe(0);

      const wifeSavingsWallet = await wife.db.wallets.get(savingsWallet.id);
      expect(wifeSavingsWallet?.kind).toBe('savings');
      expect(wifeSavingsWallet?.opening_balance).toBe('2000000');

      const wifeGoal = await wife.db.goals.get(goal.id);
      expect(wifeGoal?.name).toBe('Dana darurat');
      expect(wifeGoal?.monthly_contribution).toBe('1600000');
      expect(wifeGoal?.opening_amount).toBe('2000000');

      const wifeRule = await wife.db.recurring_rules.get(rule.id);
      expect(wifeRule?.name).toBe('Listrik');
      expect(wifeRule?.amount).toBe('350000');
      expect(wifeRule?.day_of_month).toBe(10);
      expect(wifeRule?.wallet_id).toBe(wallet.id);

      const wifeBudget = await wife.db.budgets.get(budget.id);
      expect(wifeBudget?.amount).toBe('1800000');
      expect(wifeBudget?.period_start).toBe('2026-11-25');

      const wifeSplitTx = await wife.db.transactions.get(splitTx.id);
      expect(wifeSplitTx?.amount).toBe('100000');
      expect(wifeSplitTx?.tags).toEqual(['mudik2027']);
      expect(wifeSplitTx?.splits).toEqual([
        { category_id: catDapur.id, amount: '60000' },
        { category_id: catAnak.id, amount: '40000' },
      ]);

      const wifeClose = await wife.db.period_closes.get(closeRow.id);
      expect(wifeClose?.period_start).toBe('2026-11-25');
      expect(wifeClose?.leftover_moved).toBe('450000');
      expect(wifeClose?.goal_id).toBe(goal.id);
    });
  });

  test('wife offline while husband creates 1,200 transactions -> after reconnecting wife has 1,200 transactions (Fokus tinjauan 3)', async () => {
    const setup = await setupHousehold({ withOutsider: false });
    registerCleanup(setup.cleanup);
    const { husband, wife, householdId } = setup;

    wife.setOffline(true);
    await wife.engine.syncNow();
    expect(wife.statusStore.get().state).toBe('error');
    expect(wife.statusStore.get().error).toBe('NETWORK');

    const wallet = await writeLocal(
      husband.db,
      'wallets',
      makeWalletInput(householdId, { name: 'Dompet 1200' }),
    );

    const txIds: string[] = [];
    for (let i = 1; i <= 1_200; i += 1) {
      const tx = await writeLocal(
        husband.db,
        'transactions',
        makeTransactionInput(householdId, wallet.id, {
          amount: String(1_000 + i),
          note: `Transaksi ${i}`,
        }),
      );
      txIds.push(tx.id);
    }

    expect(await pendingCount(husband.db)).toBe(1_201);

    await husband.engine.syncNow();
    expect(husband.statusStore.get().state).toBe('synced');
    expect(await pendingCount(husband.db)).toBe(0);

    wife.setOffline(false);
    await wife.engine.syncNow();
    expect(wife.statusStore.get().state).toBe('synced');
    expect(await pendingCount(wife.db)).toBe(0);

    expect(await wife.db.wallets.count()).toBe(1);
    expect(await wife.db.transactions.count()).toBe(1_200);

    const first = await wife.db.transactions.get(txIds[0]!);
    const middle = await wife.db.transactions.get(txIds[599]!);
    const last = await wife.db.transactions.get(txIds[1_199]!);

    expect(first?.amount).toBe('1001');
    expect(first?.note).toBe('Transaksi 1');
    expect(middle?.amount).toBe('1600');
    expect(middle?.note).toBe('Transaksi 600');
    expect(last?.amount).toBe('2200');
    expect(last?.note).toBe('Transaksi 1200');
  });

  test('wife clock set 1 year ahead -> push rejected with CLOCK_AHEAD, status error, outbox intact (Fokus tinjauan 1)', async () => {
    const setup = await setupHousehold({ withOutsider: false });
    registerCleanup(setup.cleanup);
    const { husband, wife, householdId } = setup;

    const wallet = await writeLocal(husband.db, 'wallets', makeWalletInput(householdId));
    await husband.engine.syncNow();
    await wife.engine.syncNow();

    const oneYearAheadMs = Date.now() + 365 * 24 * 60 * 60 * 1_000;
    const skewedTx = await writeLocal(
      wife.db,
      'transactions',
      makeTransactionInput(householdId, wallet.id, {
        amount: '88000',
        note: 'Jam masa depan',
      }),
      oneYearAheadMs,
    );

    await wife.engine.syncNow();

    expect(wife.statusStore.get().state).toBe('error');
    expect(wife.statusStore.get().error).toBe('CLOCK_AHEAD');
    expect(wife.statusStore.get().pending).toBe(1);
    expect(await pendingCount(wife.db)).toBe(1);

    const { data: serverRows, error: serverErr } = await husband.client
      .from('transactions')
      .select('id')
      .eq('id', skewedTx.id);
    expect(serverErr).toBeNull();
    expect(serverRows).toHaveLength(0);
  });

  test('outsider pulls 0 household rows; removed wife pulls 0 rows and fails push with NOT_MEMBER (Fokus tinjauan 5)', async () => {
    const setup = await setupHousehold();
    registerCleanup(setup.cleanup);
    const { husband, wife, outsider, householdId, admin } = setup;

    const wallet = await writeLocal(husband.db, 'wallets', makeWalletInput(householdId));
    const tx1 = await writeLocal(
      husband.db,
      'transactions',
      makeTransactionInput(householdId, wallet.id, { note: 'Sebelum keluar' }),
    );
    await husband.engine.syncNow();

    await outsider.engine.syncNow();
    expect(outsider.statusStore.get().state).toBe('synced');
    expect(await outsider.db.wallets.count()).toBe(0);
    expect(await outsider.db.categories.count()).toBe(0);
    expect(await outsider.db.transactions.count()).toBe(0);

    await wife.engine.syncNow();
    expect(await wife.db.transactions.count()).toBe(1);
    expect(await wife.db.transactions.get(tx1.id)).toBeDefined();

    const tx2 = await writeLocal(
      husband.db,
      'transactions',
      makeTransactionInput(householdId, wallet.id, { note: 'Setelah keluar' }),
    );
    await husband.engine.syncNow();

    const { error: removeError } = await admin
      .from('household_members')
      .delete()
      .eq('household_id', householdId)
      .eq('user_id', wife.userId);
    expect(removeError).toBeNull();

    const pullResult = await pullChanges(wife.db, wife.transport);
    expect(pullResult.received).toBe(0);
    await wife.engine.syncNow();
    expect(await wife.db.transactions.count()).toBe(1);
    expect(await wife.db.transactions.get(tx2.id)).toBeUndefined();

    const tx3 = await writeLocal(
      wife.db,
      'transactions',
      makeTransactionInput(householdId, wallet.id, { note: 'Ditolak bukan anggota' }),
    );
    await wife.engine.syncNow();

    expect(wife.statusStore.get().state).toBe('error');
    expect(wife.statusStore.get().error).toBe('NOT_MEMBER');
    expect(wife.statusStore.get().pending).toBe(1);
    expect(await pendingCount(wife.db)).toBe(1);

    const { data: serverTx3, error: tx3Err } = await admin
      .from('transactions')
      .select('id')
      .eq('id', tx3.id);
    expect(tx3Err).toBeNull();
    expect(serverTx3).toHaveLength(0);
  });

  test('new device for husband (empty DB) pulls all data starting from server_seq 0', async () => {
    const setup = await setupHousehold({ withOutsider: false });
    registerCleanup(setup.cleanup);
    const { husband, wife, householdId } = setup;

    const wallet = await writeLocal(
      husband.db,
      'wallets',
      makeWalletInput(householdId, { name: 'BCA Keluarga', opening_balance: '5000000' }),
    );
    const category = await writeLocal(
      husband.db,
      'categories',
      makeCategoryInput(householdId, { name: 'Transportasi' }),
    );
    const tx1 = await writeLocal(
      husband.db,
      'transactions',
      makeTransactionInput(householdId, wallet.id, {
        category_id: category.id,
        amount: '35000',
        note: 'Bensin',
      }),
    );
    const tx2 = await writeLocal(
      husband.db,
      'transactions',
      makeTransactionInput(householdId, wallet.id, {
        category_id: category.id,
        amount: '15000',
        note: 'Parkir',
      }),
    );
    await husband.engine.syncNow();

    await wife.engine.syncNow();
    const tx3 = await writeLocal(
      wife.db,
      'transactions',
      makeTransactionInput(householdId, wallet.id, {
        category_id: category.id,
        amount: '42000',
        note: 'Tol',
      }),
    );
    await wife.engine.syncNow();

    const husbandDevice2 = await createDeviceForUser(
      {
        id: husband.userId,
        email: husband.email,
        password: husband.password,
      },
      'husband-new',
    );
    registerCleanup(() => disposeDevice(husbandDevice2));

    expect(await husbandDevice2.db.wallets.count()).toBe(0);
    expect(await husbandDevice2.db.categories.count()).toBe(0);
    expect(await husbandDevice2.db.transactions.count()).toBe(0);
    expect(await husbandDevice2.db.syncState.toArray()).toEqual([]);

    await husbandDevice2.engine.syncNow();

    expect(husbandDevice2.statusStore.get().state).toBe('synced');
    expect(await pendingCount(husbandDevice2.db)).toBe(0);
    expect(await husbandDevice2.db.wallets.count()).toBe(1);
    expect(await husbandDevice2.db.categories.count()).toBe(1);
    expect(await husbandDevice2.db.transactions.count()).toBe(3);

    expect((await husbandDevice2.db.wallets.get(wallet.id))?.name).toBe('BCA Keluarga');
    expect((await husbandDevice2.db.categories.get(category.id))?.name).toBe('Transportasi');
    expect((await husbandDevice2.db.transactions.get(tx1.id))?.note).toBe('Bensin');
    expect((await husbandDevice2.db.transactions.get(tx2.id))?.note).toBe('Parkir');
    expect((await husbandDevice2.db.transactions.get(tx3.id))?.note).toBe('Tol');

    const walletCursor = await husbandDevice2.db.syncState.get('wallets');
    const categoryCursor = await husbandDevice2.db.syncState.get('categories');
    const txCursor = await husbandDevice2.db.syncState.get('transactions');
    expect(walletCursor?.cursor).toBeGreaterThan(0);
    expect(categoryCursor?.cursor).toBeGreaterThan(0);
    expect(txCursor?.cursor).toBeGreaterThan(0);
  });

  test('Stage 2a: transaction with mismatched splits total is rejected by server and stays in local outbox', async () => {
    const setup = await setupHousehold({ withOutsider: false });
    registerCleanup(setup.cleanup);
    const { husband, householdId } = setup;

    const wallet = await writeLocal(
      husband.db,
      'wallets',
      makeWalletInput(householdId, { name: 'Dompet Split Salah' }),
    );
    const catA = await writeLocal(
      husband.db,
      'categories',
      makeCategoryInput(householdId, { name: 'Dapur Split' }),
    );
    const catB = await writeLocal(
      husband.db,
      'categories',
      makeCategoryInput(householdId, { name: 'Anak Split' }),
    );
    await husband.engine.syncNow();
    expect(await pendingCount(husband.db)).toBe(0);

    const badTx = await writeLocal(
      husband.db,
      'transactions',
      makeTransactionInput(householdId, wallet.id, {
        amount: '100000',
        category_id: null,
        note: 'Pecahan salah total',
        splits: [
          { category_id: catA.id, amount: '60000' },
          { category_id: catB.id, amount: '30000' },
        ],
      }),
    );

    await husband.engine.syncNow();

    expect(husband.statusStore.get().state).toBe('error');
    expect(await pendingCount(husband.db)).toBe(1);

    const { data: serverRows, error: serverErr } = await husband.client
      .from('transactions')
      .select('id')
      .eq('id', badTx.id);
    expect(serverErr).toBeNull();
    expect(serverRows).toHaveLength(0);
  });

  test('Stage 2a: both devices offline call setBudget on same category & period -> after reconnect both read highest HLC value', async () => {
    const setup = await setupHousehold({ withOutsider: false });
    registerCleanup(setup.cleanup);
    const { husband, wife, householdId } = setup;

    const jajan = await writeLocal(
      husband.db,
      'categories',
      makeCategoryInput(householdId, { name: 'Jajan Konflik 2a' }),
    );
    await husband.engine.syncNow();
    await wife.engine.syncNow();

    const period = periodFor(25, '2026-12-08');

    husband.setOffline(true);
    wife.setOffline(true);

    await setBudget(husband.db, householdId, jajan.id, period, 500_000n);
    await new Promise((resolve) => setTimeout(resolve, 25));
    await setBudget(wife.db, householdId, jajan.id, period, 850_000n);

    const husbandLocalRow = (await husband.db.budgets.toArray())[0];
    const wifeLocalRow = (await wife.db.budgets.toArray())[0];
    expect(wifeLocalRow!.hlc > husbandLocalRow!.hlc).toBe(true);

    husband.setOffline(false);
    wife.setOffline(false);

    await husband.engine.syncNow();
    await wife.engine.syncNow();
    await husband.engine.syncNow();

    expect(await pendingCount(husband.db)).toBe(0);
    expect(await pendingCount(wife.db)).toBe(0);

    const husbandBudgets = await husband.db.budgets.toArray();
    const wifeBudgets = await wife.db.budgets.toArray();

    expect(budgetFor(husbandBudgets, jajan.id, period.start)).toBe(850_000n);
    expect(budgetFor(wifeBudgets, jajan.id, period.start)).toBe(850_000n);
  });

  test('Stage 2b: concurrent offline partial debt payments on two devices both count after sync', async () => {
    const setup = await setupHousehold({ withOutsider: false });
    registerCleanup(setup.cleanup);
    const { husband, wife, householdId } = setup;

    const wallet = await writeLocal(
      husband.db,
      'wallets',
      makeWalletInput(householdId, {
        name: 'BCA Utang',
        opening_balance: '3000000',
      }),
    );
    const debt = await createDebt(husband.db, householdId, {
      direction: 'owe',
      name: 'Kak Dewi',
      amount: 1_000_000n,
      walletId: wallet.id,
      promise: null,
      paidBy: husband.userId,
      occurredOn: '2026-12-08',
    });

    await husband.engine.syncNow();
    await wife.engine.syncNow();
    expect(await wife.db.debts.get(debt.id)).toBeDefined();

    husband.setOffline(true);
    wife.setOffline(true);

    const wifeDebt = (await wife.db.debts.get(debt.id))!;
    await payDebt(wife.db, householdId, {
      debt: wifeDebt,
      amount: 300_000n,
      walletId: wallet.id,
      paidBy: wife.userId,
      occurredOn: '2026-12-08',
    });
    await payDebt(husband.db, householdId, {
      debt,
      amount: 200_000n,
      walletId: wallet.id,
      paidBy: husband.userId,
      occurredOn: '2026-12-08',
    });

    husband.setOffline(false);
    wife.setOffline(false);

    await husband.engine.syncNow();
    await wife.engine.syncNow();
    await husband.engine.syncNow();

    expect(await pendingCount(husband.db)).toBe(0);
    expect(await pendingCount(wife.db)).toBe(0);

    const husbandTxs = await husband.db.transactions.toArray();
    const wifeTxs = await wife.db.transactions.toArray();
    const husbandFinalDebt = (await husband.db.debts.get(debt.id))!;
    const wifeFinalDebt = (await wife.db.debts.get(debt.id))!;

    expect(debtRemaining(husbandFinalDebt, husbandTxs)).toBe(500_000n);
    expect(debtRemaining(wifeFinalDebt, wifeTxs)).toBe(500_000n);
  });

  test('Stage 2b: annual cost added and set aside on device A syncs collected fund to device B', async () => {
    const setup = await setupHousehold({ withOutsider: false });
    registerCleanup(setup.cleanup);
    const { husband, wife, householdId } = setup;

    const wallet = await writeLocal(
      husband.db,
      'wallets',
      makeWalletInput(householdId, {
        name: 'BCA Tahunan',
        opening_balance: '8000000',
      }),
    );
    const goal = await saveAnnual(husband.db, householdId, {
      name: 'Pajak motor',
      amount: 450_000n,
      deadline: '2027-03',
      collected: 150_000n,
    });
    const salaryTx = await writeLocal(
      husband.db,
      'transactions',
      makeTransactionInput(householdId, wallet.id, {
        kind: 'income',
        occurred_on: '2026-12-08',
        amount: '8000000',
        note: 'Gaji',
      }),
    );
    const setAside = await setAsideAnnual(husband.db, householdId, {
      incomeTx: salaryTx,
      today: '2026-12-08',
      paidBy: husband.userId,
    });
    expect(setAside).toBe(100_000n);

    await husband.engine.syncNow();
    expect(await pendingCount(husband.db)).toBe(0);

    await wife.engine.syncNow();
    expect(await pendingCount(wife.db)).toBe(0);

    const wifeGoal = await wife.db.goals.get(goal.id);
    expect(wifeGoal).toBeDefined();
    expect(wifeGoal?.kind).toBe('annual');
    expect(wifeGoal?.deadline).toBe('2027-03');

    const wifeWallets = await wife.db.wallets.toArray();
    const wifeSavingsIds = new Set(
      wifeWallets.filter((w) => w.kind === 'savings').map((w) => w.id),
    );
    const wifeTxs = await wife.db.transactions.toArray();
    expect(goalBalance(wifeGoal!, wifeTxs, wifeSavingsIds)).toBe(250_000n);
  });

  test('Stage 2b: removed member cannot push or pull while admin continues syncing normally', async () => {
    const setup = await setupHousehold({ withOutsider: false });
    registerCleanup(setup.cleanup);
    const { husband, wife, householdId, admin } = setup;

    const wallet = await writeLocal(
      husband.db,
      'wallets',
      makeWalletInput(householdId, { name: 'BCA Bersama' }),
    );
    await husband.engine.syncNow();
    await wife.engine.syncNow();
    expect(await wife.db.wallets.get(wallet.id)).toBeDefined();

    // Remove wife via service_role RPC (same DB operation called by manage-members Edge Function)
    const { error: removeErr } = await admin.rpc('remove_member', {
      p_household_id: householdId,
      p_user_id: wife.userId,
    });
    expect(removeErr).toBeNull();

    // Wife attempts to push a local transaction -> rejected by server, stays in outbox
    const wifeTx = await writeLocal(
      wife.db,
      'transactions',
      makeTransactionInput(householdId, wallet.id, {
        amount: '30000',
        note: 'Catatan setelah dihapus',
      }),
    );
    await wife.engine.syncNow();
    expect(wife.statusStore.get().state).toBe('error');
    expect(await pendingCount(wife.db)).toBe(1);

    // Husband creates a new transaction and syncs normally
    const husbandTx = await writeLocal(
      husband.db,
      'transactions',
      makeTransactionInput(householdId, wallet.id, {
        amount: '45000',
        note: 'Catatan admin tetap jalan',
      }),
    );
    await husband.engine.syncNow();
    expect(husband.statusStore.get().state).toBe('synced');
    expect(await pendingCount(husband.db)).toBe(0);

    // Wife cannot see husband's new transaction when pulling directly
    const pulled = await pullChanges(wife.db, wife.transport);
    expect(pulled.received).toBe(0);
    expect(await wife.db.transactions.get(husbandTx.id)).toBeUndefined();

    // Server never accepted wife's post-removal transaction
    const { data: serverWifeRows } = await admin
      .from('transactions')
      .select('id')
      .eq('id', wifeTx.id);
    expect(serverWifeRows).toHaveLength(0);
  });
});
