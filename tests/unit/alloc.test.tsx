import 'fake-indexeddb/auto';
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
import { goalBalance, splitToGoals } from '../../src/lib/savings';
import { writeLocal } from '../../src/sync/local-write';
import { createSyncStatusStore, type SyncStatusStore } from '../../src/sync/status';
import { SheetProvider, ToastProvider, useSheet } from '../../src/ui/primitives';

const mocks = vi.hoisted(() => ({
  notifySyncWrite: vi.fn(),
  getAppDatabase: vi.fn(),
}));

vi.mock('../../src/auth/session', () => ({
  notifySyncWrite: mocks.notifySyncWrite,
  getAppDatabase: mocks.getAppDatabase,
}));

import { NavigationProvider } from '../../src/app/navigation';
import { Home } from '../../src/screens/Home';
import { AllocSheet, openAllocSheet } from '../../src/sheets/AllocSheet';
import { RecordSheet } from '../../src/sheets/RecordSheet';

const HOUSEHOLD_ID = '22222222-2222-4222-8222-222222222222';
const ADMIN_ID = 'user-admin';
const PARTNER_ID = 'user-rina';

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
        expectedIncome: 8_000_000n,
      },
      {
        userId: PARTNER_ID,
        displayName: 'Rina',
        role: 'member',
        incomeKind: 'irregular',
        monthlyAllowance: 1_500_000n,
        expectedIncome: null,
      },
    ],
    ...overrides,
  };
}

let db: AppDatabase;
let syncStore: SyncStatusStore;

async function seedWalletsAndCategories(database: AppDatabase) {
  const bca = await writeLocal(database, 'wallets', {
    id: 'w-bca',
    household_id: HOUSEHOLD_ID,
    name: 'BCA Kamu',
    kind: 'bank',
    owner_user_id: ADMIN_ID,
    currency: 'IDR',
    opening_balance: '1000000',
    reconciled_on: null,
    sort_order: 0,
    deleted_at: null,
    created_at: '2026-11-25T00:00:00.000Z',
  });
  const hold = await writeLocal(database, 'wallets', {
    id: 'w-hold',
    household_id: HOUSEHOLD_ID,
    name: 'Penampung Rina',
    kind: 'holding',
    owner_user_id: PARTNER_ID,
    currency: 'IDR',
    opening_balance: '0',
    reconciled_on: null,
    sort_order: 1,
    deleted_at: null,
    created_at: '2026-11-25T00:00:00.000Z',
  });

  const dapur = await writeLocal(database, 'categories', {
    id: 'cat-dapur',
    household_id: HOUSEHOLD_ID,
    name: 'Dapur',
    kind: 'expense',
    parent_id: null,
    icon: null,
    group_kind: 'needs',
    sort_order: 0,
    deleted_at: null,
    created_at: '2026-11-25T00:00:00.000Z',
  });
  const gaji = await writeLocal(database, 'categories', {
    id: 'cat-gaji',
    household_id: HOUSEHOLD_ID,
    name: 'Gaji',
    kind: 'income',
    parent_id: null,
    icon: null,
    group_kind: null,
    sort_order: 1,
    deleted_at: null,
    created_at: '2026-11-25T00:00:00.000Z',
  });
  const windfall = await writeLocal(database, 'categories', {
    id: 'cat-windfall',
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
  const usaha = await writeLocal(database, 'categories', {
    id: 'cat-usaha',
    household_id: HOUSEHOLD_ID,
    name: 'Penghasilan usaha atau lepas',
    kind: 'income',
    parent_id: null,
    icon: null,
    group_kind: null,
    sort_order: 3,
    deleted_at: null,
    created_at: '2026-11-25T00:00:00.000Z',
  });

  await database.outbox.clear();
  mocks.notifySyncWrite.mockClear();

  return { bca, hold, dapur, gaji, windfall, usaha };
}

async function seedSavingsAndPlan(database: AppDatabase) {
  const savings = await writeLocal(database, 'wallets', {
    id: 'w-sav',
    household_id: HOUSEHOLD_ID,
    name: 'Tabungan',
    kind: 'savings',
    owner_user_id: null,
    currency: 'IDR',
    opening_balance: '24200000',
    reconciled_on: null,
    sort_order: 2,
    deleted_at: null,
    created_at: '2026-11-25T00:00:00.000Z',
  });
  const emergency = await writeLocal(database, 'goals', {
    id: 'g-darurat',
    household_id: HOUSEHOLD_ID,
    name: 'Dana darurat',
    kind: 'emergency',
    target_amount: null,
    target_months: 6,
    deadline: null,
    monthly_contribution: '1000000',
    opening_amount: '24750000',
    sort_order: 0,
    deleted_at: null,
    created_at: '2026-11-25T00:00:00.000Z',
  });
  const school = await writeLocal(database, 'goals', {
    id: 'g-sekolah',
    household_id: HOUSEHOLD_ID,
    name: 'Sekolah anak',
    kind: 'regular',
    target_amount: '15000000',
    target_months: null,
    deadline: '2027-07',
    monthly_contribution: '500000',
    opening_amount: '0',
    sort_order: 1,
    deleted_at: null,
    created_at: '2026-11-25T00:00:00.000Z',
  });
  await writeLocal(database, 'budgets', {
    id: 'b-dapur',
    household_id: HOUSEHOLD_ID,
    category_id: 'cat-dapur',
    period_start: '2026-11-25',
    amount: '6000000',
    deleted_at: null,
    created_at: '2026-11-25T00:00:00.000Z',
  });

  await database.outbox.clear();
  mocks.notifySyncWrite.mockClear();

  return { savings, emergency, school };
}

function SheetTriggerHarness({
  renderSheet,
  buttonLabel = 'Buka Sheet',
}: {
  renderSheet: (close: () => void) => React.ReactNode;
  buttonLabel?: string;
}) {
  const { openSheet, closeSheet } = useSheet();
  return (
    <div id="app-root" className="app">
      <button
        type="button"
        onClick={(e) => openSheet(renderSheet(closeSheet), e.currentTarget)}
      >
        {buttonLabel}
      </button>
    </div>
  );
}

function AllocOpenHelperHarness({
  incomeTxId,
  household,
  currentUserId,
}: {
  incomeTxId: string;
  household: Household;
  currentUserId: string;
}) {
  const { openSheet, closeSheet } = useSheet();
  return (
    <div id="app-root" className="app">
      <button
        type="button"
        onClick={(e) =>
          openAllocSheet({
            openSheet,
            closeSheet,
            incomeTxId,
            household,
            currentUserId,
            db,
            today: '2026-12-09',
            opener: e.currentTarget,
          })
        }
      >
        Buka Sisihkan
      </button>
    </div>
  );
}

function renderInsideProviders(ui: React.ReactNode) {
  return render(
    <ToastProvider position="above-nav">
      <NavigationProvider>
        <SheetProvider>{ui}</SheetProvider>
      </NavigationProvider>
    </ToastProvider>,
  );
}

beforeEach(() => {
  db = createDatabase(`keuangan-alloc-test-${crypto.randomUUID()}`);
  mocks.getAppDatabase.mockReturnValue(db);
  mocks.notifySyncWrite.mockReset();
  syncStore = createSyncStatusStore({
    state: 'synced',
    pending: 0,
    lastSyncedAt: '2026-12-09T00:41:00.000Z',
    error: null,
    failingSince: null,
  });
});

afterEach(async () => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  db.close();
  await db.delete();
});

describe('AllocSheet', () => {
  test('regular salary 8.000.000 at 20% shows "Sisihkan Rp1.600.000", goal breakdown, and emergencyMonths toast', async () => {
    await seedWalletsAndCategories(db);
    const { savings, emergency, school } = await seedSavingsAndPlan(db);

    const salaryTx = await writeLocal(db, 'transactions', {
      id: 'tx-gaji-8jt',
      household_id: HOUSEHOLD_ID,
      kind: 'income',
      occurred_on: '2026-12-01',
      wallet_id: 'w-bca',
      to_wallet_id: null,
      amount: '8000000',
      category_id: 'cat-gaji',
      paid_by: ADMIN_ID,
      note: null,
      tags: [],
      parent_id: null,
      deleted_at: null,
      created_at: '2026-12-01T01:00:00.000Z',
    });

    renderInsideProviders(
      <AllocOpenHelperHarness
        incomeTxId={salaryTx.id}
        household={makeHousehold()}
        currentUserId={ADMIN_ID}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Buka Sisihkan' }));
    const dialog = screen.getByRole('dialog');

    await waitFor(() => {
      expect(
        within(dialog).getByRole('heading', { name: 'Sisihkan ke tabungan' }),
      ).toBeTruthy();
      expect(
        within(dialog).getByText(
          'Gaji Rp8.000.000 masuk. Sisihkan dulu ke tabungan sebelum dipakai.',
        ),
      ).toBeTruthy();
    });

    // Goal breakdown matches splitToGoals(1_600_000n, [emergency, school]) -> 1.050.000 & 550.000
    const expectedParts = splitToGoals(1_600_000n, [emergency, school]);
    expect(expectedParts).toHaveLength(2);
    const allocList = dialog.querySelector('.alloc-list');
    expect(allocList).not.toBeNull();
    expect(allocList!.textContent).toContain('Dana darurat');
    expect(allocList!.textContent).toContain('Rp1.050.000');
    expect(allocList!.textContent).toContain('Sekolah anak');
    expect(allocList!.textContent).toContain('Rp550.000');

    const submitBtn = within(dialog).getByRole('button', {
      name: 'Sisihkan Rp1.600.000',
    });
    expect(submitBtn).toBeTruthy();

    fireEvent.click(submitBtn);

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });

    // Emergency balance: 24.750.000 + 1.050.000 = 25.800.000 / 6.000.000 = 4,3 months
    const allTxs = await db.transactions.toArray();
    const childTransfers = allTxs.filter(
      (t) => t.kind === 'transfer' && t.parent_id === salaryTx.id,
    );
    expect(childTransfers).toHaveLength(2);
    expect(goalBalance(emergency, allTxs, new Set([savings.id]))).toBe(
      25_800_000n,
    );

    expect(screen.getByRole('status').textContent).toBe(
      'Rp1.600.000 masuk ke tabungan. Dana darurat sekarang cukup untuk 4,3 bulan.',
    );
  });

  test('category "Uang tak terduga" 2.000.000 at 50% shows Rp1.000.000 and windfall opening sentence', async () => {
    await seedWalletsAndCategories(db);
    await seedSavingsAndPlan(db);

    const windfallTx = await writeLocal(db, 'transactions', {
      id: 'tx-windfall-2jt',
      household_id: HOUSEHOLD_ID,
      kind: 'income',
      occurred_on: '2026-12-05',
      wallet_id: 'w-bca',
      to_wallet_id: null,
      amount: '2000000',
      category_id: 'cat-windfall',
      paid_by: ADMIN_ID,
      note: null,
      tags: [],
      parent_id: null,
      deleted_at: null,
      created_at: '2026-12-05T01:00:00.000Z',
    });

    renderInsideProviders(
      <SheetTriggerHarness
        renderSheet={(close) => (
          <AllocSheet
            incomeTxId={windfallTx.id}
            household={makeHousehold()}
            currentUserId={ADMIN_ID}
            db={db}
            today="2026-12-09"
            onClose={close}
          />
        )}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Buka Sheet' }));
    const dialog = screen.getByRole('dialog');

    await waitFor(() => {
      expect(
        within(dialog).getByText(
          'Uang tak terduga Rp2.000.000 masuk. Uang tak terduga paling cepat habis, jadi sisihkan 50% sekarang.',
        ),
      ).toBeTruthy();
    });

    expect(
      within(dialog).getByRole('button', { name: 'Sisihkan Rp1.000.000' }),
    ).toBeTruthy();
  });

  test('holding wallet income shows owner name in opening sentence and "Penampung bertambah Rp…" toast', async () => {
    await seedWalletsAndCategories(db);
    await seedSavingsAndPlan(db);

    const holdingTx = await writeLocal(db, 'transactions', {
      id: 'tx-hold-3500k',
      household_id: HOUSEHOLD_ID,
      kind: 'income',
      occurred_on: '2026-12-06',
      wallet_id: 'w-hold',
      to_wallet_id: null,
      amount: '3500000',
      category_id: 'cat-usaha',
      paid_by: ADMIN_ID,
      note: 'Proyek Rina',
      tags: [],
      parent_id: null,
      deleted_at: null,
      created_at: '2026-12-06T01:00:00.000Z',
    });

    const firstRender = renderInsideProviders(
      <SheetTriggerHarness
        renderSheet={(close) => (
          <AllocSheet
            incomeTxId={holdingTx.id}
            household={makeHousehold()}
            currentUserId={ADMIN_ID}
            db={db}
            today="2026-12-09"
            onClose={close}
          />
        )}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Buka Sheet' }));
    const dialog = screen.getByRole('dialog');

    await waitFor(() => {
      expect(
        within(dialog).getByText(
          'Proyek Rina Rp3.500.000 masuk ke penampung. Sisihkan 20% ke tabungan, sisanya tinggal di penampung untuk uang bulanan Rina.',
        ),
      ).toBeTruthy();
    });

    fireEvent.click(
      within(dialog).getByRole('button', { name: 'Sisihkan Rp700.000' }),
    );

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });

    const toastText = screen.getByRole('status').textContent ?? '';
    expect(toastText).toContain('Rp700.000 masuk ke tabungan.');
    expect(toastText).toContain('Dana darurat sekarang cukup untuk');
    expect(toastText).toContain('Penampung bertambah Rp2.800.000.');

    firstRender.unmount();
    cleanup();

    // When viewed by the holding wallet owner (PARTNER_ID) on an unallocated income, owner label maps to "kamu"
    const holdingTx2 = await writeLocal(db, 'transactions', {
      id: 'tx-hold-owner-view',
      household_id: HOUSEHOLD_ID,
      kind: 'income',
      occurred_on: '2026-12-07',
      wallet_id: 'w-hold',
      to_wallet_id: null,
      amount: '3500000',
      category_id: 'cat-usaha',
      paid_by: PARTNER_ID,
      note: 'Proyek Rina',
      tags: [],
      parent_id: null,
      deleted_at: null,
      created_at: '2026-12-07T01:00:00.000Z',
    });

    renderInsideProviders(
      <SheetTriggerHarness
        renderSheet={(close) => (
          <AllocSheet
            incomeTxId={holdingTx2.id}
            household={makeHousehold()}
            currentUserId={PARTNER_ID}
            db={db}
            today="2026-12-09"
            onClose={close}
          />
        )}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Buka Sheet' }));
    const ownerDialog = screen.getByRole('dialog');

    await waitFor(() => {
      expect(
        within(ownerDialog).getByText(
          'Proyek Rina Rp3.500.000 masuk ke penampung. Sisihkan 20% ke tabungan, sisanya tinggal di penampung untuk uang bulanan kamu.',
        ),
      ).toBeTruthy();
    });
  });

  test('Ubah jumlah shows Terbaca Rp…, live-updates button and breakdown, rejects > income and 0/empty', async () => {
    await seedWalletsAndCategories(db);
    await seedSavingsAndPlan(db);

    const salaryTx = await writeLocal(db, 'transactions', {
      id: 'tx-gaji-edit-amt',
      household_id: HOUSEHOLD_ID,
      kind: 'income',
      occurred_on: '2026-12-01',
      wallet_id: 'w-bca',
      to_wallet_id: null,
      amount: '8000000',
      category_id: 'cat-gaji',
      paid_by: ADMIN_ID,
      note: null,
      tags: [],
      parent_id: null,
      deleted_at: null,
      created_at: '2026-12-01T01:00:00.000Z',
    });

    renderInsideProviders(
      <SheetTriggerHarness
        renderSheet={(close) => (
          <AllocSheet
            incomeTxId={salaryTx.id}
            household={makeHousehold()}
            currentUserId={ADMIN_ID}
            db={db}
            today="2026-12-09"
            onClose={close}
          />
        )}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Buka Sheet' }));
    const dialog = screen.getByRole('dialog');

    await waitFor(() => {
      expect(
        within(dialog).getByRole('button', { name: 'Sisihkan Rp1.600.000' }),
      ).toBeTruthy();
    });

    fireEvent.click(within(dialog).getByRole('button', { name: 'Ubah jumlah' }));

    const amountInput = within(dialog).getByLabelText(
      'Jumlah yang disisihkan',
    ) as HTMLInputElement;
    expect(amountInput.value).toBe('1.600.000');
    expect(within(dialog).getByText('Terbaca Rp1.600.000')).toBeTruthy();

    // Above income -> immediate error & blocks submit
    fireEvent.change(amountInput, { target: { value: '9jt' } });
    expect(within(dialog).getByText('Terbaca Rp9.000.000')).toBeTruthy();
    expect(within(dialog).getByRole('alert').textContent).toBe(
      'Lebih besar dari uang yang masuk.',
    );

    fireEvent.click(
      within(dialog).getByRole('button', { name: 'Sisihkan Rp1.600.000' }),
    );
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(within(dialog).getByRole('alert').textContent).toBe(
      'Lebih besar dari uang yang masuk.',
    );

    // Zero / empty -> rejected on submit with "Tulis jumlahnya dulu."
    fireEvent.change(amountInput, { target: { value: '0' } });
    fireEvent.click(
      within(dialog).getByRole('button', { name: 'Sisihkan Rp1.600.000' }),
    );
    expect(within(dialog).getByRole('alert').textContent).toBe(
      'Tulis jumlahnya dulu.',
    );

    fireEvent.change(amountInput, { target: { value: '' } });
    fireEvent.click(
      within(dialog).getByRole('button', { name: 'Sisihkan Rp1.600.000' }),
    );
    expect(within(dialog).getByRole('alert').textContent).toBe(
      'Tulis jumlahnya dulu.',
    );

    // Valid custom amount -> live updates button and breakdown, then saves 2.000.000
    fireEvent.change(amountInput, { target: { value: '2jt' } });
    expect(within(dialog).getByText('Terbaca Rp2.000.000')).toBeTruthy();
    expect(within(dialog).queryByRole('alert')).toBeNull();
    const allocList = dialog.querySelector('.alloc-list');
    expect(allocList?.textContent).toContain('Rp1.350.000');
    expect(allocList?.textContent).toContain('Rp650.000');
    const updatedBtn = within(dialog).getByRole('button', {
      name: 'Sisihkan Rp2.000.000',
    });
    expect(updatedBtn).toBeTruthy();

    fireEvent.click(updatedBtn);

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    const transfers = (await db.transactions.toArray()).filter(
      (t) => t.kind === 'transfer' && t.parent_id === salaryTx.id,
    );
    const totalSaved = transfers.reduce((s, t) => s + BigInt(t.amount), 0n);
    expect(totalSaved).toBe(2_000_000n);
  });

  test('Nanti saja leaves pending notice "Rp1.600.000 belum disisihkan" on Home, Sisihkan sekarang opens AllocSheet, and notice disappears once saved', async () => {
    await seedWalletsAndCategories(db);
    await seedSavingsAndPlan(db);

    const recordRender = renderInsideProviders(
      <SheetTriggerHarness
        buttonLabel="Buka Catat"
        renderSheet={(close) => (
          <RecordSheet
            mode="new"
            household={makeHousehold()}
            userId={ADMIN_ID}
            db={db}
            today="2026-12-09"
            onClose={close}
          />
        )}
      />,
    );

    // Record new salary 8.000.000 -> RecordSheet swaps directly to AllocSheet
    fireEvent.click(screen.getByRole('button', { name: 'Buka Catat' }));
    const catatDialog = screen.getByRole('dialog');
    await waitFor(() => {
      expect(
        within(catatDialog).getByRole('button', { name: 'Uang masuk' }),
      ).toBeTruthy();
    });

    fireEvent.click(within(catatDialog).getByRole('button', { name: 'Uang masuk' }));
    await waitFor(() => {
      expect(within(catatDialog).getByRole('button', { name: 'Gaji' })).toBeTruthy();
      expect(
        within(catatDialog).getByRole('button', { name: 'BCA Kamu' }),
      ).toBeTruthy();
    });
    fireEvent.change(within(catatDialog).getByLabelText('Jumlah'), {
      target: { value: '8jt' },
    });
    fireEvent.click(within(catatDialog).getByRole('button', { name: 'Gaji' }));
    fireEvent.click(within(catatDialog).getByRole('button', { name: 'BCA Kamu' }));
    fireEvent.click(within(catatDialog).getByRole('button', { name: 'Simpan' }));

    await waitFor(() => {
      expect(
        within(screen.getByRole('dialog')).getByRole('button', {
          name: 'Nanti saja',
        }),
      ).toBeTruthy();
    });

    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', {
        name: 'Nanti saja',
      }),
    );

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(screen.getByRole('status').textContent).toBe(
      'Uang masuk tercatat. Belum ada yang disisihkan. Pengingatnya ada di Beranda.',
    );

    recordRender.unmount();
    cleanup();

    // Render Home without onOpenAlloc -> pending notice visible and opens AllocSheet directly
    renderInsideProviders(
      <div id="app-root" className="app">
        <main className="view">
          <Home
            household={makeHousehold()}
            currentUserId={ADMIN_ID}
            db={db}
            syncStore={syncStore}
            today="2026-12-09"
          />
        </main>
      </div>,
    );

    await waitFor(() => {
      expect(screen.getByText('Rp1.600.000 belum disisihkan')).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Sisihkan sekarang' }));

    const allocDialog = screen.getByRole('dialog');
    await waitFor(() => {
      expect(
        within(allocDialog).getByRole('heading', {
          name: 'Sisihkan ke tabungan',
        }),
      ).toBeTruthy();
      expect(
        within(allocDialog).getByRole('button', { name: 'Sisihkan Rp1.600.000' }),
      ).toBeTruthy();
    });

    fireEvent.click(
      within(allocDialog).getByRole('button', { name: 'Sisihkan Rp1.600.000' }),
    );

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(screen.queryByText('Rp1.600.000 belum disisihkan')).toBeNull();
    });
  });

  test('household without savings wallet previews Dana darurat and creates Tabungan wallet + Dana darurat goal once', async () => {
    await seedWalletsAndCategories(db);

    const salary1 = await writeLocal(db, 'transactions', {
      id: 'tx-gaji-nosav-1',
      household_id: HOUSEHOLD_ID,
      kind: 'income',
      occurred_on: '2026-12-01',
      wallet_id: 'w-bca',
      to_wallet_id: null,
      amount: '8000000',
      category_id: 'cat-gaji',
      paid_by: ADMIN_ID,
      note: null,
      tags: [],
      parent_id: null,
      deleted_at: null,
      created_at: '2026-12-01T01:00:00.000Z',
    });

    const first = renderInsideProviders(
      <SheetTriggerHarness
        renderSheet={(close) => (
          <AllocSheet
            incomeTxId={salary1.id}
            household={makeHousehold()}
            currentUserId={ADMIN_ID}
            db={db}
            today="2026-12-09"
            onClose={close}
          />
        )}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Buka Sheet' }));
    const dialog1 = screen.getByRole('dialog');

    await waitFor(() => {
      const allocList = dialog1.querySelector('.alloc-list');
      expect(allocList?.textContent).toContain('Dana darurat');
      expect(allocList?.textContent).toContain('Rp1.600.000');
    });

    fireEvent.click(
      within(dialog1).getByRole('button', { name: 'Sisihkan Rp1.600.000' }),
    );

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });

    // monthlyContribution = saveTarget(incomeTotal([8jt, 1.5jt]), 20, []) = saveTarget(9.5jt, 20, []) = 1.900.000
    const wallets1 = await db.wallets
      .filter((w) => w.kind === 'savings' && w.deleted_at === null)
      .toArray();
    const goals1 = await db.goals
      .filter((g) => g.deleted_at === null)
      .toArray();
    expect(wallets1).toHaveLength(1);
    expect(wallets1[0]).toMatchObject({ name: 'Tabungan', kind: 'savings' });
    expect(goals1).toHaveLength(1);
    expect(goals1[0]).toMatchObject({
      name: 'Dana darurat',
      kind: 'emergency',
      monthly_contribution: '1900000',
      target_months: 6,
    });
    // Without budgets, planTotal = 0 -> emergencyMonths is null -> no "cukup untuk" text
    expect(screen.getByRole('status').textContent).toBe(
      'Rp1.600.000 masuk ke tabungan.',
    );

    first.unmount();
    cleanup();

    // Second income does NOT create duplicate Tabungan or Dana darurat
    const salary2 = await writeLocal(db, 'transactions', {
      id: 'tx-gaji-nosav-2',
      household_id: HOUSEHOLD_ID,
      kind: 'income',
      occurred_on: '2026-12-05',
      wallet_id: 'w-bca',
      to_wallet_id: null,
      amount: '4000000',
      category_id: 'cat-gaji',
      paid_by: ADMIN_ID,
      note: null,
      tags: [],
      parent_id: null,
      deleted_at: null,
      created_at: '2026-12-05T01:00:00.000Z',
    });

    renderInsideProviders(
      <SheetTriggerHarness
        renderSheet={(close) => (
          <AllocSheet
            incomeTxId={salary2.id}
            household={makeHousehold()}
            currentUserId={ADMIN_ID}
            db={db}
            today="2026-12-09"
            onClose={close}
          />
        )}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Buka Sheet' }));
    await waitFor(() => {
      expect(
        within(screen.getByRole('dialog')).getByRole('button', {
          name: 'Sisihkan Rp800.000',
        }),
      ).toBeTruthy();
    });
    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', {
        name: 'Sisihkan Rp800.000',
      }),
    );

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });

    expect(
      await db.wallets
        .filter((w) => w.kind === 'savings' && w.deleted_at === null)
        .count(),
    ).toBe(1);
    expect(await db.goals.filter((g) => g.deleted_at === null).count()).toBe(1);
  });

  test('editing or deleting income keeps child allocation transfers untouched and delete toast warns "Uang yang sudah disisihkan tetap di tabungan."', async () => {
    await seedWalletsAndCategories(db);
    await seedSavingsAndPlan(db);

    const incomeTx = await writeLocal(db, 'transactions', {
      id: 'tx-income-parent',
      household_id: HOUSEHOLD_ID,
      kind: 'income',
      occurred_on: '2026-12-01',
      wallet_id: 'w-bca',
      to_wallet_id: null,
      amount: '8000000',
      category_id: 'cat-gaji',
      paid_by: ADMIN_ID,
      note: 'Gaji Des',
      tags: [],
      parent_id: null,
      deleted_at: null,
      created_at: '2026-12-01T01:00:00.000Z',
    });

    const childAlloc = await writeLocal(db, 'transactions', {
      id: 'tx-alloc-child',
      household_id: HOUSEHOLD_ID,
      kind: 'transfer',
      occurred_on: '2026-12-01',
      wallet_id: 'w-bca',
      to_wallet_id: 'w-sav',
      amount: '1600000',
      category_id: null,
      paid_by: ADMIN_ID,
      note: 'Disisihkan dari gaji',
      tags: [],
      parent_id: incomeTx.id,
      goal_id: 'g-darurat',
      deleted_at: null,
      created_at: '2026-12-01T01:01:00.000Z',
    });

    // 1. Edit income -> does NOT open AllocSheet and does NOT modify child allocation
    const editRender = renderInsideProviders(
      <SheetTriggerHarness
        renderSheet={(close) => (
          <RecordSheet
            mode={{ edit: incomeTx }}
            household={makeHousehold()}
            userId={ADMIN_ID}
            db={db}
            today="2026-12-09"
            onClose={close}
          />
        )}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Buka Sheet' }));
    const editDialog = screen.getByRole('dialog');
    await waitFor(() => {
      expect(
        within(editDialog).getByRole('heading', { name: 'Ubah catatan' }),
      ).toBeTruthy();
    });

    fireEvent.change(within(editDialog).getByLabelText('Jumlah'), {
      target: { value: '8,5jt' },
    });
    fireEvent.click(
      within(editDialog).getByRole('button', { name: 'Simpan perubahan' }),
    );

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(screen.getByRole('status').textContent).toBe('Catatan diubah.');
    expect((await db.transactions.get(childAlloc.id))?.amount).toBe('1600000');
    expect((await db.transactions.get(childAlloc.id))?.deleted_at).toBeNull();

    editRender.unmount();
    cleanup();

    // 2. Delete income -> keeps child allocation active, shows toast with savings warning, Batalkan restores
    const updatedIncome = (await db.transactions.get(incomeTx.id))!;
    renderInsideProviders(
      <SheetTriggerHarness
        renderSheet={(close) => (
          <RecordSheet
            mode={{ edit: updatedIncome }}
            household={makeHousehold()}
            userId={ADMIN_ID}
            db={db}
            today="2026-12-09"
            onClose={close}
          />
        )}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Buka Sheet' }));
    const delDialog = screen.getByRole('dialog');
    await waitFor(() => {
      expect(
        within(delDialog).getByRole('button', { name: 'Hapus catatan' }),
      ).toBeTruthy();
    });

    fireEvent.click(
      within(delDialog).getByRole('button', { name: 'Hapus catatan' }),
    );
    fireEvent.click(within(delDialog).getByRole('button', { name: 'Hapus' }));

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });

    expect((await db.transactions.get(incomeTx.id))?.deleted_at).not.toBeNull();
    expect((await db.transactions.get(childAlloc.id))?.deleted_at).toBeNull();

    const status = screen.getByRole('status');
    expect(status.textContent).toContain(
      'Catatan dihapus. Uang yang sudah disisihkan tetap di tabungan.',
    );

    fireEvent.click(within(status).getByRole('button', { name: 'Batalkan' }));
    await waitFor(async () => {
      expect((await db.transactions.get(incomeTx.id))?.deleted_at).toBeNull();
    });

    // 3. Delete an income WITHOUT child savings transfers -> plain "Catatan dihapus." toast
    const plainIncome = await writeLocal(db, 'transactions', {
      id: 'tx-income-plain',
      household_id: HOUSEHOLD_ID,
      kind: 'income',
      occurred_on: '2026-12-08',
      wallet_id: 'w-bca',
      to_wallet_id: null,
      amount: '500000',
      category_id: 'cat-gaji',
      paid_by: ADMIN_ID,
      note: 'Bonus kecil',
      tags: [],
      parent_id: null,
      deleted_at: null,
      created_at: '2026-12-08T01:00:00.000Z',
    });

    cleanup();
    renderInsideProviders(
      <SheetTriggerHarness
        renderSheet={(close) => (
          <RecordSheet
            mode={{ edit: plainIncome }}
            household={makeHousehold()}
            userId={ADMIN_ID}
            db={db}
            today="2026-12-09"
            onClose={close}
          />
        )}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Buka Sheet' }));
    const plainDialog = screen.getByRole('dialog');
    await waitFor(() => {
      expect(
        within(plainDialog).getByRole('button', { name: 'Hapus catatan' }),
      ).toBeTruthy();
    });
    fireEvent.click(
      within(plainDialog).getByRole('button', { name: 'Hapus catatan' }),
    );
    fireEvent.click(within(plainDialog).getByRole('button', { name: 'Hapus' }));

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(screen.getByRole('status').textContent).toBe(
      'Catatan dihapus.Batalkan',
    );
  });

  test('holding wallet without owner_user_id falls back to partner name and focus stays on primary button after load', async () => {
    await seedWalletsAndCategories(db);
    await db.wallets.update('w-hold', { owner_user_id: null });

    const holdingTx = await writeLocal(db, 'transactions', {
      id: 'tx-hold-no-owner',
      household_id: HOUSEHOLD_ID,
      kind: 'income',
      occurred_on: '2026-12-06',
      wallet_id: 'w-hold',
      to_wallet_id: null,
      amount: '2000000',
      category_id: 'cat-usaha',
      paid_by: ADMIN_ID,
      note: null,
      tags: [],
      parent_id: null,
      deleted_at: null,
      created_at: '2026-12-06T01:00:00.000Z',
    });

    renderInsideProviders(
      <SheetTriggerHarness
        renderSheet={(close) => (
          <AllocSheet
            incomeTxId={holdingTx.id}
            household={makeHousehold()}
            currentUserId={ADMIN_ID}
            db={db}
            today="2026-12-09"
            onClose={close}
          />
        )}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Buka Sheet' }));
    const dialog = screen.getByRole('dialog');

    await waitFor(() => {
      expect(
        within(dialog).getByText(
          'Penghasilan usaha atau lepas Rp2.000.000 masuk ke penampung. Sisihkan 20% ke tabungan, sisanya tinggal di penampung untuk uang bulanan Rina.',
        ),
      ).toBeTruthy();
    });

    const primaryBtn = within(dialog).getByRole('button', {
      name: 'Sisihkan Rp400.000',
    });
    expect(document.activeElement).toBe(primaryBtn);
  });

  test('handles missing income transaction cleanly', async () => {
    await seedWalletsAndCategories(db);

    renderInsideProviders(
      <SheetTriggerHarness
        renderSheet={(close) => (
          <AllocSheet
            incomeTxId="tx-missing"
            household={makeHousehold()}
            currentUserId={ADMIN_ID}
            db={db}
            today="2026-12-09"
            onClose={close}
          />
        )}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Buka Sheet' }));
    const dialog = screen.getByRole('dialog');

    await waitFor(() => {
      expect(
        within(dialog).getByText('Catatan uang masuk tidak ditemukan.'),
      ).toBeTruthy();
    });

    fireEvent.click(within(dialog).getByRole('button', { name: 'Tutup' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
  });

  test('already-allocated income shows informative message and handleSubmit blocks duplicate transfers on concurrent allocation', async () => {
    await seedWalletsAndCategories(db);
    const { savings, emergency } = await seedSavingsAndPlan(db);

    const alreadyAllocatedTx = await writeLocal(db, 'transactions', {
      id: 'tx-already-alloc',
      household_id: HOUSEHOLD_ID,
      kind: 'income',
      occurred_on: '2026-12-01',
      wallet_id: 'w-bca',
      to_wallet_id: null,
      amount: '8000000',
      category_id: 'cat-gaji',
      paid_by: ADMIN_ID,
      note: 'Gaji sudah disisihkan',
      tags: [],
      parent_id: null,
      deleted_at: null,
      created_at: '2026-12-01T01:00:00.000Z',
    });

    await writeLocal(db, 'transactions', {
      id: 'tx-already-alloc-child',
      household_id: HOUSEHOLD_ID,
      kind: 'transfer',
      occurred_on: '2026-12-01',
      wallet_id: 'w-bca',
      to_wallet_id: savings.id,
      amount: '1600000',
      category_id: null,
      paid_by: ADMIN_ID,
      note: 'Disisihkan dari gaji',
      tags: [],
      parent_id: alreadyAllocatedTx.id,
      goal_id: emergency.id,
      deleted_at: null,
      created_at: '2026-12-01T01:02:00.000Z',
    });

    // 1. Opening AllocSheet for already-allocated income renders informative state without form
    const first = renderInsideProviders(
      <SheetTriggerHarness
        renderSheet={(close) => (
          <AllocSheet
            incomeTxId={alreadyAllocatedTx.id}
            household={makeHousehold()}
            currentUserId={ADMIN_ID}
            db={db}
            today="2026-12-09"
            onClose={close}
          />
        )}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Buka Sheet' }));
    const dialog1 = screen.getByRole('dialog');

    await waitFor(() => {
      expect(
        within(dialog1).getByText(
          'Uang masuk ini sudah disisihkan ke tabungan.',
        ),
      ).toBeTruthy();
    });
    expect(within(dialog1).queryByRole('button', { name: /Sisihkan/ })).toBeNull();

    fireEvent.click(within(dialog1).getByRole('button', { name: 'Tutup' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    first.unmount();
    cleanup();

    // 2. Concurrent allocation race: sheet opens before transfer arrives, then transfer arrives before submit
    const raceTx = await writeLocal(db, 'transactions', {
      id: 'tx-race-alloc',
      household_id: HOUSEHOLD_ID,
      kind: 'income',
      occurred_on: '2026-12-02',
      wallet_id: 'w-bca',
      to_wallet_id: null,
      amount: '4000000',
      category_id: 'cat-gaji',
      paid_by: ADMIN_ID,
      note: 'Gaji race',
      tags: [],
      parent_id: null,
      deleted_at: null,
      created_at: '2026-12-02T01:00:00.000Z',
    });

    renderInsideProviders(
      <SheetTriggerHarness
        renderSheet={(close) => (
          <AllocSheet
            incomeTxId={raceTx.id}
            household={makeHousehold()}
            currentUserId={ADMIN_ID}
            db={db}
            today="2026-12-09"
            onClose={close}
          />
        )}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Buka Sheet' }));
    const dialog2 = screen.getByRole('dialog');

    await waitFor(() => {
      expect(
        within(dialog2).getByRole('button', { name: 'Sisihkan Rp800.000' }),
      ).toBeTruthy();
    });

    // Simulate concurrent transfer written to Dexie without waiting for liveQuery re-render before submit
    const submitBtn = within(dialog2).getByRole('button', {
      name: 'Sisihkan Rp800.000',
    });
    await db.transactions.add({
      id: 'tx-race-child',
      household_id: HOUSEHOLD_ID,
      hlc: '000000000000001-00000-00000000000000000000000000000000',
      updated_by: ADMIN_ID,
      deleted_at: null,
      server_seq: 1,
      created_at: '2026-12-02T01:02:00.000Z',
      kind: 'transfer',
      occurred_on: '2026-12-02',
      wallet_id: 'w-bca',
      to_wallet_id: savings.id,
      amount: '800000',
      category_id: null,
      paid_by: ADMIN_ID,
      note: 'Disisihkan dari gaji',
      tags: [],
      parent_id: raceTx.id,
      splits: null,
      goal_id: emergency.id,
      rule_id: null,
      debt_id: null,
    });

    fireEvent.click(submitBtn);

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });

    expect(screen.getByRole('status').textContent).toBe(
      'Uang masuk ini sudah disisihkan ke tabungan.',
    );
    const raceTransfers = (await db.transactions.toArray()).filter(
      (tx) => tx.kind === 'transfer' && tx.parent_id === raceTx.id,
    );
    expect(raceTransfers).toHaveLength(1);
  });

  test('does not show pending allocation notice on Home when savePct is 0', async () => {
    await seedWalletsAndCategories(db);
    await writeLocal(db, 'transactions', {
      id: 'tx-income-zero-pct',
      household_id: HOUSEHOLD_ID,
      kind: 'income',
      occurred_on: '2026-12-01',
      wallet_id: 'w-bca',
      to_wallet_id: null,
      amount: '8000000',
      category_id: 'cat-gaji',
      paid_by: ADMIN_ID,
      note: 'Gaji',
      tags: [],
      parent_id: null,
      splits: null,
      goal_id: null,
      rule_id: null,
      deleted_at: null,
      created_at: '2026-12-01T02:00:00.000Z',
    });

    const zeroPctHousehold = makeHousehold({
      settings: {
        setupDone: true,
        savePct: 0,
        windfallPct: 50,
        periodMode: 'payday',
        leftoverAction: 'save',
      },
    });

    renderInsideProviders(
      <Home
        household={zeroPctHousehold}
        currentUserId={ADMIN_ID}
        db={db}
        today="2026-12-09"
      />,
    );

    await waitFor(() => {
      expect(screen.getByText('Rencana belanja belum diisi')).toBeTruthy();
      expect(screen.getByText('Gaji')).toBeTruthy();
    });
    expect(screen.queryByText(/belum disisihkan/)).toBeNull();
  });

  test('includes annual cost row on regular salary, edits savings only, and skips on windfall or second salary', async () => {
    await seedWalletsAndCategories(db);
    await writeLocal(db, 'wallets', {
      id: 'w-jago',
      household_id: HOUSEHOLD_ID,
      name: 'Tabungan Jago',
      kind: 'savings',
      owner_user_id: null,
      currency: 'IDR',
      opening_balance: '0',
      reconciled_on: null,
      sort_order: 2,
      deleted_at: null,
      created_at: '2026-11-25T00:00:00.000Z',
    });
    await writeLocal(db, 'goals', {
      id: 'g-darurat',
      household_id: HOUSEHOLD_ID,
      name: 'Dana darurat',
      kind: 'emergency',
      target_amount: null,
      target_months: 6,
      deadline: null,
      monthly_contribution: '1600000',
      opening_amount: '10000000',
      sort_order: 0,
      deleted_at: null,
      created_at: '2026-11-25T00:00:00.000Z',
    });
    await writeLocal(db, 'goals', {
      id: 'g-stnk',
      household_id: HOUSEHOLD_ID,
      name: 'Pajak motor',
      kind: 'annual',
      target_amount: '450000',
      target_months: null,
      deadline: '2027-03',
      monthly_contribution: '0',
      opening_amount: '150000',
      sort_order: 1,
      deleted_at: null,
      created_at: '2026-11-25T00:00:00.000Z',
    });
    await writeLocal(db, 'goals', {
      id: 'g-spp',
      household_id: HOUSEHOLD_ID,
      name: 'Daftar ulang sekolah',
      kind: 'annual',
      target_amount: '1200000',
      target_months: null,
      deadline: '2027-07',
      monthly_contribution: '0',
      opening_amount: '300000',
      sort_order: 2,
      deleted_at: null,
      created_at: '2026-11-25T00:00:00.000Z',
    });
    await writeLocal(db, 'goals', {
      id: 'g-pbb',
      household_id: HOUSEHOLD_ID,
      name: 'PBB rumah',
      kind: 'annual',
      target_amount: '380000',
      target_months: null,
      deadline: '2027-08',
      monthly_contribution: '0',
      opening_amount: '0',
      sort_order: 3,
      deleted_at: null,
      created_at: '2026-11-25T00:00:00.000Z',
    });

    const gajiTx = await writeLocal(db, 'transactions', {
      id: 'tx-gaji-annual',
      household_id: HOUSEHOLD_ID,
      kind: 'income',
      occurred_on: '2026-12-08',
      wallet_id: 'w-bca',
      to_wallet_id: null,
      amount: '8000000',
      category_id: 'cat-gaji',
      paid_by: ADMIN_ID,
      note: 'Gaji',
      tags: [],
      parent_id: null,
      splits: null,
      goal_id: null,
      rule_id: null,
      debt_id: null,
      deleted_at: null,
      created_at: '2026-12-08T02:00:00.000Z',
    });

    const onClose = vi.fn();
    const first = renderInsideProviders(
      <AllocSheet
        incomeTxId={gajiTx.id}
        household={makeHousehold()}
        currentUserId={ADMIN_ID}
        db={db}
        today="2026-12-08"
        onClose={onClose}
      />,
    );

    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: 'Sisihkan Rp1.877.000' }),
      ).toBeTruthy();
    });
    expect(screen.getByText('Biaya tahunan')).toBeTruthy();
    expect(
      screen.getByText('Pajak motor, Daftar ulang sekolah, dan PBB rumah'),
    ).toBeTruthy();
    expect(
      screen.getByText(
        'Biaya tahunan Rp277.000 ikut disisihkan supaya tidak mendadak di bulan jatuh temponya.',
      ),
    ).toBeTruthy();

    // Editing amount changes only savings portion (1.600.000 -> 2.000.000, button = 2.277.000)
    fireEvent.click(screen.getByRole('button', { name: 'Ubah jumlah' }));
    fireEvent.change(screen.getByLabelText('Jumlah yang disisihkan'), {
      target: { value: '2000000' },
    });
    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: 'Sisihkan Rp2.277.000' }),
      ).toBeTruthy();
    });
    fireEvent.click(
      screen.getByRole('button', { name: 'Sisihkan Rp2.277.000' }),
    );

    await waitFor(() => {
      expect(onClose).toHaveBeenCalledTimes(1);
    });
    expect(screen.getByRole('status').textContent).toContain(
      'Rp2.277.000 masuk ke tabungan, termasuk Rp277.000 untuk biaya tahunan.',
    );

    const childTransfers = (await db.transactions.toArray()).filter(
      (tx) => tx.kind === 'transfer' && tx.parent_id === gajiTx.id,
    );
    const emergencyTransfer = childTransfers.find(
      (tx) => tx.goal_id === 'g-darurat',
    );
    expect(emergencyTransfer?.amount).toBe('2000000');
    const annualTransferTotal = childTransfers
      .filter((tx) => tx.goal_id !== 'g-darurat')
      .reduce((sum, tx) => sum + BigInt(tx.amount), 0n);
    expect(annualTransferTotal).toBe(277_000n);
    first.unmount();

    // Holding-wallet income in next period -> NO annual cost row
    const holdTx = await writeLocal(db, 'transactions', {
      id: 'tx-hold-next',
      household_id: HOUSEHOLD_ID,
      kind: 'income',
      occurred_on: '2026-12-26',
      wallet_id: 'w-hold',
      to_wallet_id: null,
      amount: '3500000',
      category_id: 'cat-gaji',
      paid_by: PARTNER_ID,
      note: 'Uang proyek Rina',
      tags: [],
      parent_id: null,
      splits: null,
      goal_id: null,
      rule_id: null,
      debt_id: null,
      deleted_at: null,
      created_at: '2026-12-26T02:00:00.000Z',
    });
    const holdView = renderInsideProviders(
      <AllocSheet
        incomeTxId={holdTx.id}
        household={makeHousehold()}
        currentUserId={ADMIN_ID}
        db={db}
        today="2026-12-26"
        onClose={() => {}}
      />,
    );
    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: 'Sisihkan Rp700.000' }),
      ).toBeTruthy();
    });
    expect(screen.queryByText('Biaya tahunan')).toBeNull();
    holdView.unmount();

    // Second salary in same period -> NO annual cost row
    const secondGajiTx = await writeLocal(db, 'transactions', {
      id: 'tx-gaji-second',
      household_id: HOUSEHOLD_ID,
      kind: 'income',
      occurred_on: '2026-12-10',
      wallet_id: 'w-bca',
      to_wallet_id: null,
      amount: '8000000',
      category_id: 'cat-gaji',
      paid_by: ADMIN_ID,
      note: 'Gaji kedua',
      tags: [],
      parent_id: null,
      splits: null,
      goal_id: null,
      rule_id: null,
      debt_id: null,
      deleted_at: null,
      created_at: '2026-12-10T02:00:00.000Z',
    });

    const second = renderInsideProviders(
      <AllocSheet
        incomeTxId={secondGajiTx.id}
        household={makeHousehold()}
        currentUserId={ADMIN_ID}
        db={db}
        today="2026-12-10"
        onClose={() => {}}
      />,
    );
    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: 'Sisihkan Rp1.600.000' }),
      ).toBeTruthy();
    });
    expect(screen.queryByText('Biaya tahunan')).toBeNull();
    second.unmount();

    // Windfall in next period -> NO annual cost row even though annual not yet set aside in that period
    const windfallCat = await writeLocal(db, 'categories', {
      id: 'cat-thr',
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
    const thrTx = await writeLocal(db, 'transactions', {
      id: 'tx-thr',
      household_id: HOUSEHOLD_ID,
      kind: 'income',
      occurred_on: '2026-12-26',
      wallet_id: 'w-bca',
      to_wallet_id: null,
      amount: '4000000',
      category_id: windfallCat.id,
      paid_by: ADMIN_ID,
      note: 'THR',
      tags: [],
      parent_id: null,
      splits: null,
      goal_id: null,
      rule_id: null,
      debt_id: null,
      deleted_at: null,
      created_at: '2026-12-26T02:00:00.000Z',
    });

    renderInsideProviders(
      <AllocSheet
        incomeTxId={thrTx.id}
        household={makeHousehold()}
        currentUserId={ADMIN_ID}
        db={db}
        today="2026-12-26"
        onClose={() => {}}
      />,
    );
    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: 'Sisihkan Rp2.000.000' }),
      ).toBeTruthy();
    });
    expect(screen.queryByText('Biaya tahunan')).toBeNull();
  });
});
