import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { createDatabase, type AppDatabase } from '../../src/db/database';
import type { Household } from '../../src/household/household';
import {
  inPeriod,
  isDailyWallet,
  isSavingsWallet,
  spentInPeriod,
  walletBalance,
} from '../../src/lib/ledger';
import { periodFor } from '../../src/lib/period';
import { writeLocal } from '../../src/sync/local-write';
import type { WalletRow } from '../../src/sync/tables';
import { SheetProvider, ToastProvider } from '../../src/ui/primitives';

const mocks = vi.hoisted(() => ({
  notifySyncWrite: vi.fn(),
  getAppDatabase: vi.fn(),
}));

vi.mock('../../src/auth/session', () => ({
  notifySyncWrite: mocks.notifySyncWrite,
  getAppDatabase: mocks.getAppDatabase,
}));

import { AppShell } from '../../src/app/AppShell';
import {
  NavigationProvider,
  useNavigation,
} from '../../src/app/navigation';
import { Wallets } from '../../src/screens/Wallets';
import { saveReconcile } from '../../src/sheets/ReconcileSheet';
import { TransferSheet, saveTransfer } from '../../src/sheets/TransferSheet';

const HOUSEHOLD_ID = '22222222-2222-4222-8222-222222222222';
const ADMIN_ID = 'user-admin';
const PARTNER_ID = 'user-partner';

function makeHousehold(overrides: Partial<Household> = {}): Household {
  return {
    id: HOUSEHOLD_ID,
    name: 'Keluarga Harmoni',
    payday: 25,
    timezone: 'Asia/Jakarta',
    role: 'admin',
    settings: {
      setupDone: true,
      savePct: 20,
      windfallPct: 50,
      periodMode: 'payday',
      leftoverAction: 'save',
    },
    members: [
      {
        userId: ADMIN_ID,
        displayName: 'Budi',
        role: 'admin',
        incomeKind: 'fixed',
        monthlyAllowance: null,
        expectedIncome: null,
      },
      {
        userId: PARTNER_ID,
        displayName: 'Rina',
        role: 'member',
        incomeKind: 'irregular',
        monthlyAllowance: 3_000_000n,
        expectedIncome: null,
      },
    ],
    ...overrides,
  };
}

let db: AppDatabase;

async function seedWalletsAndCategories(database: AppDatabase) {
  const bca = await writeLocal(database, 'wallets', {
    id: 'w-bca',
    household_id: HOUSEHOLD_ID,
    name: 'BCA',
    kind: 'bank',
    owner_user_id: null,
    currency: 'IDR',
    opening_balance: '1000000',
    reconciled_on: null,
    sort_order: 0,
    deleted_at: null,
    created_at: '2026-11-25T00:00:00.000Z',
  });
  const tunai = await writeLocal(database, 'wallets', {
    id: 'w-tunai',
    household_id: HOUSEHOLD_ID,
    name: 'Tunai',
    kind: 'cash',
    owner_user_id: null,
    currency: 'IDR',
    opening_balance: '100000',
    reconciled_on: null,
    sort_order: 1,
    deleted_at: null,
    created_at: '2026-11-25T00:00:00.000Z',
  });

  const jajan = await writeLocal(database, 'categories', {
    id: 'cat-jajan',
    household_id: HOUSEHOLD_ID,
    name: 'Jajan',
    kind: 'expense',
    parent_id: null,
    icon: null,
    group_kind: 'wants',
    sort_order: 0,
    deleted_at: null,
    created_at: '2026-11-25T00:00:00.000Z',
  });
  const adminFeeCat = await writeLocal(database, 'categories', {
    id: 'cat-admin-fee',
    household_id: HOUSEHOLD_ID,
    name: 'Biaya admin bank',
    kind: 'expense',
    parent_id: null,
    icon: null,
    group_kind: 'needs',
    sort_order: 1,
    deleted_at: null,
    created_at: '2026-11-25T00:00:00.000Z',
  });
  const unexpectedCat = await writeLocal(database, 'categories', {
    id: 'cat-unexpected',
    household_id: HOUSEHOLD_ID,
    name: 'Uang tak terduga',
    kind: 'income',
    parent_id: null,
    icon: null,
    group_kind: null,
    sort_order: 2,
    deleted_at: null,
    created_at: '2026-11-25T00:00:00.000Z',
  });

  await database.outbox.clear();
  mocks.notifySyncWrite.mockClear();

  return { bca, tunai, jajan, adminFeeCat, unexpectedCat };
}

function NavProbe() {
  const { state, params } = useNavigation();
  return (
    <div data-testid="nav-probe">
      {state.tab}:{state.stack.join('>')}:{params.walletId ?? ''}
    </div>
  );
}

function renderWalletsScreen(
  props: Partial<React.ComponentProps<typeof Wallets>> = {},
) {
  return render(
    <ToastProvider position="above-nav">
      <NavigationProvider>
        <SheetProvider>
          <div id="app-root" className="app">
            <main className="view">
              <Wallets
                household={makeHousehold()}
                currentUserId={ADMIN_ID}
                db={db}
                today="2026-12-09"
                {...props}
              />
            </main>
          </div>
          <NavProbe />
        </SheetProvider>
      </NavigationProvider>
    </ToastProvider>,
  );
}

beforeEach(() => {
  db = createDatabase(`keuangan-wallets-test-${crypto.randomUUID()}`);
  mocks.getAppDatabase.mockReturnValue(db);
  mocks.notifySyncWrite.mockReset();
});

afterEach(async () => {
  cleanup();
  vi.restoreAllMocks();
  db.close();
  await db.delete();
});

describe('saveTransfer', () => {
  test('saves transfer + admin fee expense atomically, adjusts both balances, and includes fee in period spending', async () => {
    const { bca, tunai, adminFeeCat } = await seedWalletsAndCategories(db);

    await saveTransfer(db, {
      householdId: HOUSEHOLD_ID,
      fromId: bca.id,
      toId: tunai.id,
      amount: 500_000n,
      fee: 2_500n,
      date: '2026-12-09',
      userId: ADMIN_ID,
      note: 'Tarik ATM',
    });

    const txs = await db.transactions.toArray();
    expect(txs).toHaveLength(2);

    const transferTx = txs.find((t) => t.kind === 'transfer');
    const feeTx = txs.find((t) => t.kind === 'expense');

    expect(transferTx).toMatchObject({
      household_id: HOUSEHOLD_ID,
      kind: 'transfer',
      wallet_id: bca.id,
      to_wallet_id: tunai.id,
      amount: '500000',
      occurred_on: '2026-12-09',
      paid_by: ADMIN_ID,
      note: 'Tarik ATM',
      parent_id: null,
    });
    expect(feeTx).toMatchObject({
      household_id: HOUSEHOLD_ID,
      kind: 'expense',
      wallet_id: bca.id,
      to_wallet_id: null,
      amount: '2500',
      category_id: adminFeeCat.id,
      parent_id: transferTx!.id,
      occurred_on: '2026-12-09',
      paid_by: ADMIN_ID,
      note: 'Biaya admin bank',
    });

    expect(walletBalance(bca, txs)).toBe(497_500n);
    expect(walletBalance(tunai, txs)).toBe(600_000n);

    const period = periodFor(25, '2026-12-09');
    expect(spentInPeriod(txs, period)).toBe(2_500n);
    expect(inPeriod(feeTx!, period)).toBe(true);

    const outbox = await db.outbox.toArray();
    expect(outbox).toHaveLength(2);
    expect(mocks.notifySyncWrite).toHaveBeenCalledTimes(1);
  });

  test('saves only transfer row when fee is 0 and creates fallback admin fee category if missing', async () => {
    const { bca, tunai, adminFeeCat } = await seedWalletsAndCategories(db);

    await saveTransfer(db, {
      householdId: HOUSEHOLD_ID,
      fromId: bca.id,
      toId: tunai.id,
      amount: 100_000n,
      fee: 0n,
      date: '2026-12-09',
      userId: ADMIN_ID,
    });

    expect(await db.transactions.count()).toBe(1);
    expect(await db.outbox.count()).toBe(1);

    // Delete seeded admin fee category to test clean fallback creation inside transaction.
    await db.categories.delete(adminFeeCat.id);
    await db.outbox.clear();
    mocks.notifySyncWrite.mockClear();

    await saveTransfer(db, {
      householdId: HOUSEHOLD_ID,
      fromId: bca.id,
      toId: tunai.id,
      amount: 50_000n,
      fee: 6_500n,
      date: '2026-12-09',
      userId: ADMIN_ID,
    });

    const cats = await db.categories
      .filter((c) => c.deleted_at === null && c.name === 'Biaya admin bank')
      .toArray();
    expect(cats).toHaveLength(1);
    const feeTx = (await db.transactions.toArray()).find(
      (t) => t.kind === 'expense',
    );
    expect(feeTx?.category_id).toBe(cats[0].id);
    expect(mocks.notifySyncWrite).toHaveBeenCalledTimes(1);
  });

  test('rolls back transfer and outbox atomically if writing admin fee fails', async () => {
    const { bca, tunai } = await seedWalletsAndCategories(db);
    const originalAdd = db.outbox.add.bind(db.outbox);
    let calls = 0;
    vi.spyOn(db.outbox, 'add').mockImplementation((item) => {
      calls += 1;
      if (calls === 2) {
        return Dexie.Promise.reject(new Error('disk full'));
      }
      return originalAdd(item);
    });

    await expect(
      saveTransfer(db, {
        householdId: HOUSEHOLD_ID,
        fromId: bca.id,
        toId: tunai.id,
        amount: 200_000n,
        fee: 2_500n,
        date: '2026-12-09',
        userId: ADMIN_ID,
      }),
    ).rejects.toThrow('disk full');

    expect(await db.transactions.count()).toBe(0);
    expect(await db.outbox.count()).toBe(0);
    expect(mocks.notifySyncWrite).not.toHaveBeenCalled();
  });

  test('rejects invalid transfer inputs without writing rows', async () => {
    const { bca, tunai } = await seedWalletsAndCategories(db);

    await expect(
      saveTransfer(db, {
        householdId: HOUSEHOLD_ID,
        fromId: bca.id,
        toId: bca.id,
        amount: 50_000n,
        fee: 0n,
        date: '2026-12-09',
        userId: ADMIN_ID,
      }),
    ).rejects.toThrow();

    await expect(
      saveTransfer(db, {
        householdId: HOUSEHOLD_ID,
        fromId: bca.id,
        toId: tunai.id,
        amount: 0n,
        fee: 0n,
        date: '2026-12-09',
        userId: ADMIN_ID,
      }),
    ).rejects.toThrow();

    await expect(
      saveTransfer(db, {
        householdId: HOUSEHOLD_ID,
        fromId: bca.id,
        toId: tunai.id,
        amount: 50_000n,
        fee: -100n,
        date: '2026-12-09',
        userId: ADMIN_ID,
      }),
    ).rejects.toThrow();

    expect(await db.transactions.count()).toBe(0);
    expect(mocks.notifySyncWrite).not.toHaveBeenCalled();
  });
});

describe('saveReconcile', () => {
  test('updates reconciled_on only when diff is 0', async () => {
    const { tunai } = await seedWalletsAndCategories(db);

    await saveReconcile(db, {
      wallet: tunai,
      actual: 100_000n,
      current: 100_000n,
      date: '2026-12-09',
      userId: ADMIN_ID,
      householdId: HOUSEHOLD_ID,
    });

    expect(await db.transactions.count()).toBe(0);
    const updatedWallet = await db.wallets.get(tunai.id);
    expect(updatedWallet?.reconciled_on).toBe('2026-12-09');
    expect(await db.outbox.toArray()).toHaveLength(1);
    expect(mocks.notifySyncWrite).toHaveBeenCalledTimes(1);
  });

  test('creates expense for negative diff with reason forgot and category', async () => {
    const { tunai, jajan } = await seedWalletsAndCategories(db);
    const wallet120k: WalletRow = { ...tunai, opening_balance: '120000' };
    await db.wallets.put(wallet120k);

    await saveReconcile(db, {
      wallet: wallet120k,
      actual: 100_000n,
      current: 120_000n,
      reason: 'forgot',
      categoryId: jajan.id,
      date: '2026-12-09',
      userId: ADMIN_ID,
      householdId: HOUSEHOLD_ID,
    });

    const txs = await db.transactions.toArray();
    expect(txs).toHaveLength(1);
    expect(txs[0]).toMatchObject({
      kind: 'expense',
      amount: '20000',
      category_id: jajan.id,
      wallet_id: tunai.id,
      occurred_on: '2026-12-09',
    });
    expect(walletBalance(wallet120k, txs)).toBe(100_000n);
    expect((await db.wallets.get(tunai.id))?.reconciled_on).toBe('2026-12-09');
    expect(await db.outbox.toArray()).toHaveLength(2);
    expect(mocks.notifySyncWrite).toHaveBeenCalledTimes(1);
  });

  test('creates income with "Uang tak terduga" for positive diff with reason forgot', async () => {
    const { tunai, unexpectedCat } = await seedWalletsAndCategories(db);

    await saveReconcile(db, {
      wallet: tunai,
      actual: 150_000n,
      current: 100_000n,
      reason: 'forgot',
      date: '2026-12-09',
      userId: ADMIN_ID,
      householdId: HOUSEHOLD_ID,
    });

    const txs = await db.transactions.toArray();
    expect(txs).toHaveLength(1);
    expect(txs[0]).toMatchObject({
      kind: 'income',
      amount: '50000',
      category_id: unexpectedCat.id,
      wallet_id: tunai.id,
      occurred_on: '2026-12-09',
    });
    expect(walletBalance(tunai, txs)).toBe(150_000n);
    expect((await db.wallets.get(tunai.id))?.reconciled_on).toBe('2026-12-09');
  });

  test('creates signed adjustment for reason fix and rolls back atomically on failure', async () => {
    const { tunai } = await seedWalletsAndCategories(db);
    const wallet120k: WalletRow = { ...tunai, opening_balance: '120000' };
    await db.wallets.put(wallet120k);

    await saveReconcile(db, {
      wallet: wallet120k,
      actual: 100_000n,
      current: 120_000n,
      reason: 'fix',
      date: '2026-12-09',
      userId: ADMIN_ID,
      householdId: HOUSEHOLD_ID,
    });

    const txs = await db.transactions.toArray();
    expect(txs).toHaveLength(1);
    expect(txs[0]).toMatchObject({
      kind: 'adjustment',
      amount: '-20000',
      wallet_id: tunai.id,
    });
    expect(walletBalance(wallet120k, txs)).toBe(100_000n);
    expect((await db.wallets.get(tunai.id))?.reconciled_on).toBe('2026-12-09');

    // Simulate outbox failure on second write to confirm rollback of reconciled_on.
    await db.outbox.clear();
    mocks.notifySyncWrite.mockClear();
    const originalAdd = db.outbox.add.bind(db.outbox);
    let count = 0;
    vi.spyOn(db.outbox, 'add').mockImplementation((item) => {
      count += 1;
      if (count === 2) {
        return Dexie.Promise.reject(new Error('write failed'));
      }
      return originalAdd(item);
    });

    await expect(
      saveReconcile(db, {
        wallet: { ...wallet120k, reconciled_on: '2026-12-09' },
        actual: 130_000n,
        current: 100_000n,
        reason: 'fix',
        date: '2026-12-10',
        userId: ADMIN_ID,
        householdId: HOUSEHOLD_ID,
      }),
    ).rejects.toThrow('write failed');

    expect((await db.wallets.get(tunai.id))?.reconciled_on).toBe('2026-12-09');
    expect(await db.transactions.count()).toBe(1);
    expect(await db.outbox.count()).toBe(0);
    expect(mocks.notifySyncWrite).not.toHaveBeenCalled();
  });
});

describe('Wallets screen and sheets', () => {
  test('renders Wallets hero, daily & holding sections, reconciled status, transfer and reconcile flows', async () => {
    const { bca, tunai, jajan } = await seedWalletsAndCategories(db);
    await db.wallets.update(bca.id, { reconciled_on: '2026-12-08' });
    await db.wallets.update(tunai.id, {
      opening_balance: '120000',
      reconciled_on: '2026-11-20', // previous period -> counts as unreconciled in current period
    });
    await writeLocal(db, 'wallets', {
      id: 'w-hold',
      household_id: HOUSEHOLD_ID,
      name: 'Penampung Rina',
      kind: 'holding',
      owner_user_id: PARTNER_ID,
      currency: 'IDR',
      opening_balance: '2800000',
      reconciled_on: null,
      sort_order: 2,
      deleted_at: null,
      created_at: '2026-11-25T00:00:00.000Z',
    });
    await db.outbox.clear();
    mocks.notifySyncWrite.mockClear();

    renderWalletsScreen();

    await waitFor(() => {
      expect(screen.getByText('Rp1.120.000 siap pakai')).toBeTruthy();
    });
    expect(
      screen.getByText(
        'Jumlah 2 dompet harian. Tabungan dan penampung dihitung terpisah.',
      ),
    ).toBeTruthy();
    expect(screen.getByText('Dicocokkan 8 Des')).toBeTruthy();
    expect(screen.getByText('Belum dicocokkan periode ini')).toBeTruthy();
    expect(screen.getByText('Disimpan terpisah')).toBeTruthy();
    expect(screen.getByText('Penampung Rina')).toBeTruthy();
    expect(screen.getByText('Uang bulanan Rina diambil dari sini')).toBeTruthy();
    expect(screen.getByText('Rp2.800.000')).toBeTruthy();

    // 1) Transfer 500.000 with fee 2.500 from BCA to Tunai via TransferSheet
    fireEvent.click(screen.getByRole('button', { name: 'Pindah uang' }));
    let dialog = screen.getByRole('dialog');
    expect(
      within(dialog).getByRole('heading', { name: 'Pindah uang' }),
    ).toBeTruthy();

    await waitFor(() => {
      expect(
        within(dialog).getByRole('group', { name: 'Dari' }),
      ).toBeTruthy();
    });

    // Same wallet validation
    const fromGroup = within(dialog).getByRole('group', { name: 'Dari' });
    const toGroup = within(dialog).getByRole('group', { name: 'Ke' });
    fireEvent.click(within(fromGroup).getByRole('button', { name: 'BCA' }));
    fireEvent.click(within(toGroup).getByRole('button', { name: 'BCA' }));
    fireEvent.change(within(dialog).getByLabelText('Jumlah'), {
      target: { value: '500rb' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Pindahkan' }));
    expect(within(dialog).getByRole('alert').textContent).toBe(
      'Dompet asal dan tujuan tidak boleh sama.',
    );
    expect(await db.transactions.count()).toBe(0);

    // Fix destination to Tunai + add admin fee 2.500
    fireEvent.click(within(toGroup).getByRole('button', { name: 'Tunai' }));
    fireEvent.change(within(dialog).getByLabelText(/Biaya admin/i), {
      target: { value: '2.500' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Pindahkan' }));

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });

    // Total daily drops only by the 2.500 fee: 1.120.000 - 2.500 = 1.117.500
    await waitFor(() => {
      expect(screen.getByText('Rp1.117.500 siap pakai')).toBeTruthy();
      expect(screen.getByText('Rp497.500')).toBeTruthy();
      expect(screen.getByText('Rp620.000')).toBeTruthy();
    });

    // 2) Reconcile Tunai (currently 620.000) to 600.000 -> -Rp20.000
    fireEvent.click(screen.getByRole('button', { name: 'Cocokkan saldo' }));
    dialog = screen.getByRole('dialog');
    await waitFor(() => {
      expect(
        within(dialog).getByRole('group', { name: 'Dompet' }),
      ).toBeTruthy();
    });
    fireEvent.click(
      within(within(dialog).getByRole('group', { name: 'Dompet' })).getByRole(
        'button',
        { name: 'Tunai' },
      ),
    );
    expect(
      within(dialog).getByText(
        (_c, el) =>
          el?.tagName === 'P' &&
          (el.textContent ?? '').includes('Saldo di Pairwise Rp620.000.'),
      ),
    ).toBeTruthy();

    fireEvent.change(within(dialog).getByLabelText('Saldo sebenarnya'), {
      target: { value: '600rb' },
    });
    expect(
      within(dialog).getByText((_content, el) =>
        el?.tagName === 'P' &&
        el.textContent === 'Selisih -Rp20.000. Dari mana selisihnya?',
      ),
    ).toBeTruthy();

    // No reason -> error
    fireEvent.click(within(dialog).getByRole('button', { name: 'Simpan' }));
    expect(within(dialog).getByRole('alert').textContent).toBe(
      'Pilih asal selisihnya dulu.',
    );

    // Pick forgot without category -> error
    fireEvent.click(
      within(dialog).getByLabelText(/Ada belanja yang lupa dicatat/),
    );
    fireEvent.click(within(dialog).getByRole('button', { name: 'Simpan' }));
    expect(within(dialog).getByRole('alert').textContent).toBe(
      'Pilih kategori belanjanya dulu.',
    );

    // Pick Jajan and submit
    fireEvent.click(within(dialog).getByRole('button', { name: 'Jajan' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Simpan' }));

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });

    const txsAfterRec = await db.transactions.toArray();
    const forgotExpense = txsAfterRec.find(
      (t) => t.kind === 'expense' && t.category_id === jajan.id,
    );
    expect(forgotExpense).toMatchObject({
      amount: '20000',
      wallet_id: tunai.id,
    });
    await waitFor(() => {
      expect(screen.getByText('Dicocokkan 9 Des')).toBeTruthy();
      expect(screen.getByText('Rp600.000')).toBeTruthy();
    });
  });

  test('ReconcileSheet handles matching balance ("Saldo cocok.") and correction-only ("fix")', async () => {
    const { tunai } = await seedWalletsAndCategories(db);
    await db.wallets.update(tunai.id, { opening_balance: '120000' });

    renderWalletsScreen();
    await waitFor(() => {
      expect(screen.getByText('Rp1.120.000 siap pakai')).toBeTruthy();
    });

    // Matching balance on Tunai
    fireEvent.click(screen.getByRole('button', { name: 'Cocokkan saldo' }));
    let dialog = screen.getByRole('dialog');
    await waitFor(() => {
      expect(
        within(dialog).getByRole('group', { name: 'Dompet' }),
      ).toBeTruthy();
    });
    fireEvent.click(
      within(within(dialog).getByRole('group', { name: 'Dompet' })).getByRole(
        'button',
        { name: 'Tunai' },
      ),
    );
    fireEvent.change(within(dialog).getByLabelText('Saldo sebenarnya'), {
      target: { value: '120rb' },
    });
    expect(within(dialog).getByText('Saldo cocok.')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Simpan' }));

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(await db.transactions.count()).toBe(0);
    expect((await db.wallets.get(tunai.id))?.reconciled_on).toBe('2026-12-09');

    // Correction-only ("fix") to 100.000
    fireEvent.click(screen.getByRole('button', { name: 'Cocokkan saldo' }));
    dialog = screen.getByRole('dialog');
    await waitFor(() => {
      expect(
        within(dialog).getByRole('group', { name: 'Dompet' }),
      ).toBeTruthy();
    });
    fireEvent.click(
      within(within(dialog).getByRole('group', { name: 'Dompet' })).getByRole(
        'button',
        { name: 'Tunai' },
      ),
    );
    fireEvent.change(within(dialog).getByLabelText('Saldo sebenarnya'), {
      target: { value: '100rb' },
    });
    fireEvent.click(within(dialog).getByLabelText(/Koreksi saldo saja/));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Simpan' }));

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    const txs = await db.transactions.toArray();
    expect(txs).toHaveLength(1);
    expect(txs[0]).toMatchObject({
      kind: 'adjustment',
      amount: '-20000',
      wallet_id: tunai.id,
    });
    await waitFor(() => {
      expect(screen.getByText('Rp100.000')).toBeTruthy();
    });
  });

  test('WalletSheet creates wallet, protects opening balance when transactions exist, deletes 0-balance wallet, and refuses non-zero wallet delete', async () => {
    const { bca, tunai } = await seedWalletsAndCategories(db);
    await writeLocal(db, 'wallets', {
      id: 'w-empty',
      household_id: HOUSEHOLD_ID,
      name: 'Dompet Kosong',
      kind: 'ewallet',
      owner_user_id: null,
      currency: 'IDR',
      opening_balance: '0',
      reconciled_on: null,
      sort_order: 2,
      deleted_at: null,
      created_at: '2026-11-25T00:00:00.000Z',
    });
    // Add one transaction touching BCA so BCA's opening balance becomes read-only.
    await writeLocal(db, 'transactions', {
      id: 'tx-bca-only',
      household_id: HOUSEHOLD_ID,
      kind: 'expense',
      occurred_on: '2026-12-08',
      wallet_id: bca.id,
      to_wallet_id: null,
      amount: '50000',
      category_id: 'cat-jajan',
      paid_by: ADMIN_ID,
      note: 'Kopi',
      tags: [],
      parent_id: null,
      deleted_at: null,
      created_at: '2026-12-08T01:00:00.000Z',
    });

    renderWalletsScreen();
    await waitFor(() => {
      expect(screen.getByText('Dompet Kosong')).toBeTruthy();
    });

    // 1) Create new wallet "GoPay"
    fireEvent.click(screen.getByRole('button', { name: 'Tambah dompet' }));
    let dialog = screen.getByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Nama'), {
      target: { value: 'GoPay' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Dompet digital' }));
    fireEvent.change(within(dialog).getByLabelText('Saldo hari ini'), {
      target: { value: '75rb' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Tambah' }));

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    const allWallets = await db.wallets.toArray();
    const gopay = allWallets.find((w) => w.name === 'GoPay');
    expect(gopay).toMatchObject({
      kind: 'ewallet',
      opening_balance: '75000',
      reconciled_on: '2026-12-09',
    });

    // 2) Edit Tunai (no transactions): opening balance IS editable & kind can change
    fireEvent.click(screen.getByRole('button', { name: /Tunai/ }));
    dialog = screen.getByRole('dialog');
    await waitFor(() => {
      expect(within(dialog).getByLabelText('Saldo awal')).toBeTruthy();
    });
    const tunaiOpenInput = within(dialog).getByLabelText(
      'Saldo awal',
    ) as HTMLInputElement;
    expect(tunaiOpenInput.disabled).toBe(false);
    fireEvent.change(tunaiOpenInput, { target: { value: '150rb' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Simpan' }));

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect((await db.wallets.get(tunai.id))?.opening_balance).toBe('150000');

    // 3) Edit BCA (has transaction): opening balance is read-only & non-zero delete refused
    fireEvent.click(screen.getByRole('button', { name: /BCA/ }));
    dialog = screen.getByRole('dialog');
    await waitFor(() => {
      expect(within(dialog).getByLabelText('Saldo awal')).toBeTruthy();
    });
    const bcaOpenInput = within(dialog).getByLabelText(
      'Saldo awal',
    ) as HTMLInputElement;
    expect(bcaOpenInput.disabled || bcaOpenInput.readOnly).toBe(true);
    expect(
      within(dialog).getByText(/Saldo awal tidak bisa diubah/),
    ).toBeTruthy();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Hapus dompet' }));
    await waitFor(() => {
      expect(within(dialog).getByRole('alert').textContent).toBe(
        'Dompet ini masih punya catatan. Pindahkan saldonya dulu, lalu hapus.',
      );
    });
    expect((await db.wallets.get(bca.id))?.deleted_at).toBeNull();

    // "Lihat catatan dompet ini" navigates to history with walletId
    fireEvent.click(
      within(dialog).getByRole('button', { name: 'Lihat catatan dompet ini' }),
    );
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(screen.getByTestId('nav-probe').textContent).toBe(
      `home:history:${bca.id}`,
    );

    // 4) Delete Dompet Kosong (balance === 0n) -> Confirm -> softDelete
    fireEvent.click(screen.getByRole('button', { name: /Dompet Kosong/ }));
    dialog = screen.getByRole('dialog');
    await waitFor(() => {
      expect(within(dialog).getByLabelText('Saldo awal')).toBeTruthy();
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Hapus dompet' }));
    await waitFor(() => {
      expect(
        within(dialog).getByRole('heading', { name: 'Hapus dompet?' }),
      ).toBeTruthy();
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Hapus' }));

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect((await db.wallets.get('w-empty'))?.deleted_at).not.toBeNull();
  });

  test('wires Wallets into AppShell and navigates from Home -> Dompet -> History(walletId)', async () => {
    const { bca } = await seedWalletsAndCategories(db);
    await writeLocal(db, 'transactions', {
      id: 'tx-app-1',
      household_id: HOUSEHOLD_ID,
      kind: 'expense',
      occurred_on: '2026-12-09',
      wallet_id: bca.id,
      to_wallet_id: null,
      amount: '25000',
      category_id: 'cat-jajan',
      paid_by: ADMIN_ID,
      note: 'Bakso',
      tags: [],
      parent_id: null,
      deleted_at: null,
      created_at: '2026-12-09T01:00:00.000Z',
    });

    render(
      <AppShell
        household={makeHousehold()}
        currentUserId={ADMIN_ID}
        onHouseholdUpdated={() => {}}
        onSignedOut={() => {}}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText('Dompet harian')).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: /Dompet harian/ }));
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Dompet' })).toBeTruthy();
      expect(screen.getByText('Rp1.075.000 siap pakai')).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: /BCA/ }));
    const dialog = screen.getByRole('dialog');
    fireEvent.click(
      within(dialog).getByRole('button', { name: 'Lihat catatan dompet ini' }),
    );

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Riwayat' })).toBeTruthy();
      expect(screen.getByText('BCA ✕')).toBeTruthy();
    });
  });

  test('TransferSheet rejects invalid/zero amount and over-balance transfers', async () => {
    await seedWalletsAndCategories(db);

    render(
      <ToastProvider position="above-nav">
        <NavigationProvider>
          <SheetProvider>
            <div id="app-root" className="app">
              <TransferSheet
                household={makeHousehold()}
                userId={ADMIN_ID}
                db={db}
                today="2026-12-09"
                onClose={() => {}}
              />
            </div>
          </SheetProvider>
        </NavigationProvider>
      </ToastProvider>,
    );

    await waitFor(() => {
      expect(screen.getByRole('group', { name: 'Dari' })).toBeTruthy();
    });

    const submit = screen.getByRole('button', { name: 'Pindahkan' });
    fireEvent.click(submit);
    expect(screen.getByRole('alert').textContent).toBe('Tulis jumlahnya dulu.');

    fireEvent.change(screen.getByLabelText('Jumlah'), {
      target: { value: '0' },
    });
    fireEvent.click(submit);
    expect(screen.getByRole('alert').textContent).toBe('Tulis jumlahnya dulu.');

    fireEvent.change(screen.getByLabelText('Jumlah'), {
      target: { value: '100rb' },
    });
    fireEvent.change(screen.getByLabelText(/Biaya admin/i), {
      target: { value: 'abc' },
    });
    fireEvent.click(submit);
    expect(screen.getByRole('alert').textContent).toBe(
      'Biaya admin belum terbaca. Contoh: 2.500.',
    );

    fireEvent.change(screen.getByLabelText(/Biaya admin/i), {
      target: { value: '' },
    });
    fireEvent.change(screen.getByLabelText('Jumlah'), {
      target: { value: '2jt' },
    });
    fireEvent.click(submit);
    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toBe(
        'Saldo BCA hanya Rp1.000.000.',
      );
    });
    expect(await db.transactions.count()).toBe(0);
  });

  test('WalletSheet preserves holding kind on edit, and Wallets shows empty & error states', async () => {
    const holding = await writeLocal(db, 'wallets', {
      id: 'w-hold',
      household_id: HOUSEHOLD_ID,
      name: 'Penampung Rina',
      kind: 'holding',
      owner_user_id: PARTNER_ID,
      currency: 'IDR',
      opening_balance: '500000',
      reconciled_on: null,
      sort_order: 0,
      deleted_at: null,
      created_at: '2026-11-25T00:00:00.000Z',
    });

    const first = renderWalletsScreen();

    await waitFor(() => {
      expect(
        screen.getByText(
          'Belum ada dompet harian. Tambahkan rekening atau uang tunai yang dipakai belanja.',
        ),
      ).toBeTruthy();
    });
    expect(screen.getByText('Rp0 siap pakai')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Penampung Rina/ }));
    const dialog = screen.getByRole('dialog');
    await waitFor(() => {
      expect(
        within(dialog).getByText(
          'Jenis dompet: Penampung penghasilan tidak tetap.',
        ),
      ).toBeTruthy();
    });

    fireEvent.change(within(dialog).getByLabelText('Ganti nama'), {
      target: { value: 'Penampung Usaha' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Simpan' }));

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    const updatedHolding = await db.wallets.get(holding.id);
    expect(updatedHolding?.name).toBe('Penampung Usaha');
    expect(updatedHolding?.kind).toBe('holding');

    first.unmount();

    const brokenDb = {
      wallets: {
        where: () => ({
          equals: () => ({
            filter: () => ({
              toArray: () => Promise.reject(new Error('IDB failed')),
            }),
          }),
        }),
      },
      transactions: {
        where: () => ({
          equals: () => ({
            filter: () => ({
              toArray: () => Promise.reject(new Error('IDB failed')),
            }),
          }),
        }),
      },
    } as unknown as AppDatabase;

    renderWalletsScreen({ db: brokenDb });
    await waitFor(() => {
      expect(screen.getByText('Gagal memuat dompet')).toBeTruthy();
    });
  });

  test('ReconcileSheet handles positive diff with "Ada uang masuk yang lupa dicatat"', async () => {
    const { tunai, unexpectedCat } = await seedWalletsAndCategories(db);

    renderWalletsScreen();
    await waitFor(() => {
      expect(screen.getByText('Rp1.100.000 siap pakai')).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Cocokkan saldo' }));
    const dialog = screen.getByRole('dialog');
    await waitFor(() => {
      expect(
        within(dialog).getByRole('group', { name: 'Dompet' }),
      ).toBeTruthy();
    });
    fireEvent.click(
      within(within(dialog).getByRole('group', { name: 'Dompet' })).getByRole(
        'button',
        { name: 'Tunai' },
      ),
    );
    fireEvent.change(within(dialog).getByLabelText('Saldo sebenarnya'), {
      target: { value: '150rb' },
    });
    expect(
      within(dialog).getByText((_c, el) =>
        el?.tagName === 'P' &&
        el.textContent === 'Selisih +Rp50.000. Dari mana selisihnya?',
      ),
    ).toBeTruthy();
    fireEvent.click(
      within(dialog).getByLabelText(/Ada uang masuk yang lupa dicatat/),
    );
    fireEvent.click(within(dialog).getByRole('button', { name: 'Simpan' }));

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    const txs = await db.transactions.toArray();
    expect(txs).toHaveLength(1);
    expect(txs[0]).toMatchObject({
      kind: 'income',
      amount: '50000',
      category_id: unexpectedCat.id,
      wallet_id: tunai.id,
    });
  });

  test('renders savings wallet inside Disimpan terpisah with goal count and navigates to save tab', async () => {
    await seedWalletsAndCategories(db);
    const savingsWallet = await writeLocal(db, 'wallets', {
      id: 'w-savings',
      household_id: HOUSEHOLD_ID,
      name: 'Tabungan',
      kind: 'savings',
      owner_user_id: null,
      currency: 'IDR',
      opening_balance: '3000000',
      reconciled_on: null,
      sort_order: 2,
      deleted_at: null,
      created_at: '2026-11-25T00:00:00.000Z',
    });
    await writeLocal(db, 'goals', {
      id: 'g-1',
      household_id: HOUSEHOLD_ID,
      name: 'Dana darurat',
      kind: 'emergency',
      target_amount: null,
      target_months: 6,
      deadline: null,
      monthly_contribution: '1000000',
      opening_amount: '2000000',
      sort_order: 0,
      deleted_at: null,
      created_at: '2026-11-25T00:00:00.000Z',
    });
    await writeLocal(db, 'goals', {
      id: 'g-2',
      household_id: HOUSEHOLD_ID,
      name: 'Sekolah anak',
      kind: 'regular',
      target_amount: '5000000',
      target_months: null,
      deadline: '2027-06-01',
      monthly_contribution: '500000',
      opening_amount: '1000000',
      sort_order: 1,
      deleted_at: null,
      created_at: '2026-11-25T00:00:00.000Z',
    });

    expect(isSavingsWallet(savingsWallet)).toBe(true);
    expect(isDailyWallet(savingsWallet)).toBe(false);

    renderWalletsScreen();
    await waitFor(() => {
      expect(screen.getByText('Rp1.100.000 siap pakai')).toBeTruthy();
    });

    const separateHeading = screen.getByRole('heading', {
      level: 2,
      name: 'Disimpan terpisah',
    });
    const separateSection = separateHeading.closest('.section') as HTMLElement;
    expect(within(separateSection).getByText('Tabungan')).toBeTruthy();
    expect(within(separateSection).getByText('Rp3.000.000')).toBeTruthy();
    expect(
      within(separateSection).getByText('Dibagi ke 2 tujuan tabungan'),
    ).toBeTruthy();

    fireEvent.click(
      within(separateSection).getByRole('button', { name: /Tabungan/ }),
    );
    expect(screen.getByTestId('nav-probe').textContent).toBe('save::');
  });

  test('includes dana biaya tahunan in savings wallet meta when annual goals exist', async () => {
    await seedWalletsAndCategories(db);
    await writeLocal(db, 'wallets', {
      id: 'w-save',
      household_id: HOUSEHOLD_ID,
      name: 'Tabungan',
      kind: 'savings',
      owner_user_id: null,
      currency: 'IDR',
      opening_balance: '3000000',
      reconciled_on: null,
      sort_order: 2,
      deleted_at: null,
      created_at: '2026-11-25T00:00:00.000Z',
    });
    await writeLocal(db, 'goals', {
      id: 'g-1',
      household_id: HOUSEHOLD_ID,
      name: 'Dana darurat',
      kind: 'emergency',
      target_amount: null,
      target_months: 6,
      deadline: null,
      monthly_contribution: '1000000',
      opening_amount: '2000000',
      sort_order: 0,
      deleted_at: null,
      created_at: '2026-11-25T00:00:00.000Z',
    });
    await writeLocal(db, 'goals', {
      id: 'g-2',
      household_id: HOUSEHOLD_ID,
      name: 'Sekolah anak',
      kind: 'regular',
      target_amount: '5000000',
      target_months: null,
      deadline: '2027-06',
      monthly_contribution: '500000',
      opening_amount: '1000000',
      sort_order: 1,
      deleted_at: null,
      created_at: '2026-11-25T00:00:00.000Z',
    });
    await writeLocal(db, 'goals', {
      id: 'g-annual',
      household_id: HOUSEHOLD_ID,
      name: 'Pajak motor',
      kind: 'annual',
      target_amount: '450000',
      target_months: null,
      deadline: '2027-03',
      monthly_contribution: '0',
      opening_amount: '150000',
      sort_order: 2,
      deleted_at: null,
      created_at: '2026-11-25T00:00:00.000Z',
    });

    renderWalletsScreen();
    await waitFor(() => {
      expect(
        screen.getByText(
          'Dibagi ke 2 tujuan tabungan dan dana biaya tahunan',
        ),
      ).toBeTruthy();
    });
  });
});
