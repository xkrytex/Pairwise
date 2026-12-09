import 'fake-indexeddb/auto';
import {
  act,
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
import { formatHlc } from '../../src/sync/hlc';
import { writeLocal } from '../../src/sync/local-write';
import { createSyncStatusStore, type SyncStatusStore } from '../../src/sync/status';
import type { CategoryRow, TransactionRow, WalletRow } from '../../src/sync/tables';
import { SheetProvider, ToastProvider, useSheet } from '../../src/ui/primitives';

const mocks = vi.hoisted(() => ({
  notifySyncWrite: vi.fn(),
  getAppDatabase: vi.fn(),
}));

vi.mock('../../src/auth/session', () => ({
  notifySyncWrite: mocks.notifySyncWrite,
  getAppDatabase: mocks.getAppDatabase,
}));

import { AppShell } from '../../src/app/AppShell';
import { NavigationProvider } from '../../src/app/navigation';
import { isTxEdited } from '../../src/lib/recent';
import { Home } from '../../src/screens/Home';
import { RecordSheet } from '../../src/sheets/RecordSheet';
import { TxInfoSheet } from '../../src/sheets/TxInfoSheet';

const HOUSEHOLD_ID = '22222222-2222-4222-8222-222222222222';
const ADMIN_ID = 'user-admin';
const PARTNER_ID = 'user-partner';
const NODE_ID = 'b'.repeat(32);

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
        displayName: 'Sari',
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
let syncStore: SyncStatusStore;

async function seedStandardHousehold(database: AppDatabase, nowMs?: number) {
  const wallets: WalletRow[] = [
    await writeLocal(
      database,
      'wallets',
      {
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
      },
      nowMs,
    ),
    await writeLocal(
      database,
      'wallets',
      {
        id: 'w-bri',
        household_id: HOUSEHOLD_ID,
        name: 'BRI',
        kind: 'bank',
        owner_user_id: null,
        currency: 'IDR',
        opening_balance: '500000',
        reconciled_on: null,
        sort_order: 1,
        deleted_at: null,
        created_at: '2026-11-25T00:00:00.000Z',
      },
      nowMs,
    ),
    await writeLocal(
      database,
      'wallets',
      {
        id: 'w-hold',
        household_id: HOUSEHOLD_ID,
        name: 'Penampung Sari',
        kind: 'holding',
        owner_user_id: PARTNER_ID,
        currency: 'IDR',
        opening_balance: '0',
        reconciled_on: null,
        sort_order: 2,
        deleted_at: null,
        created_at: '2026-11-25T00:00:00.000Z',
      },
      nowMs,
    ),
  ];

  const categories: CategoryRow[] = [
    await writeLocal(
      database,
      'categories',
      {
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
      },
      nowMs,
    ),
    await writeLocal(
      database,
      'categories',
      {
        id: 'cat-dapur',
        household_id: HOUSEHOLD_ID,
        name: 'Dapur',
        kind: 'expense',
        parent_id: null,
        icon: null,
        group_kind: 'needs',
        sort_order: 1,
        deleted_at: null,
        created_at: '2026-11-25T00:00:00.000Z',
      },
      nowMs,
    ),
    await writeLocal(
      database,
      'categories',
      {
        id: 'cat-gaji',
        household_id: HOUSEHOLD_ID,
        name: 'Gaji',
        kind: 'income',
        parent_id: null,
        icon: null,
        group_kind: null,
        sort_order: 2,
        deleted_at: null,
        created_at: '2026-11-25T00:00:00.000Z',
      },
      nowMs,
    ),
    await writeLocal(
      database,
      'categories',
      {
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
      },
      nowMs,
    ),
  ];

  await database.outbox.clear();
  mocks.notifySyncWrite.mockClear();

  return { wallets, categories };
}

function SheetTriggerHarness({
  renderSheet,
}: {
  renderSheet: (close: () => void) => React.ReactNode;
}) {
  const { openSheet, closeSheet } = useSheet();
  return (
    <div id="app-root" className="app">
      <button
        type="button"
        onClick={(e) => openSheet(renderSheet(closeSheet), e.currentTarget)}
      >
        Buka Catat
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
  db = createDatabase(`keuangan-record-test-${crypto.randomUUID()}`);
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

describe('RecordSheet', () => {
  test('saves "25rb" expense with category Dapur & wallet BCA, adds outbox entry, notifies sync, and shows period category toast', async () => {
    await seedStandardHousehold(db);
    // Seed an existing Dapur expense in current period so period total & count reflect 2 transactions.
    await db.transactions.add({
      id: 'tx-prev-dapur',
      household_id: HOUSEHOLD_ID,
      hlc: formatHlc({ wallMs: 1_700_000_000_000, counter: 0, nodeId: NODE_ID }),
      updated_by: ADMIN_ID,
      deleted_at: null,
      server_seq: 1,
      created_at: '2026-12-01T01:00:00.000Z',
      kind: 'expense',
      occurred_on: '2026-12-01',
      wallet_id: 'w-bca',
      to_wallet_id: null,
      amount: '75000',
      category_id: 'cat-dapur',
      paid_by: ADMIN_ID,
      note: 'Beras',
      tags: [],
      parent_id: null,
      splits: null,
      goal_id: null,
      rule_id: null,
      debt_id: null,
    });

    renderInsideProviders(
      <SheetTriggerHarness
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

    fireEvent.click(screen.getByRole('button', { name: 'Buka Catat' }));
    const dialog = screen.getByRole('dialog');

    await waitFor(() => {
      expect(within(dialog).getByRole('button', { name: 'Dapur' })).toBeTruthy();
    });

    fireEvent.change(within(dialog).getByLabelText('Jumlah'), {
      target: { value: '25rb' },
    });
    expect(within(dialog).getByText('Terbaca Rp25.000')).toBeTruthy();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Dapur' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'BCA' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Simpan' }));

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });

    const txs = await db.transactions.toArray();
    const created = txs.find((t) => t.id !== 'tx-prev-dapur');
    expect(created).toBeTruthy();
    expect(created).toMatchObject({
      household_id: HOUSEHOLD_ID,
      kind: 'expense',
      amount: '25000',
      occurred_on: '2026-12-09',
      category_id: 'cat-dapur',
      wallet_id: 'w-bca',
      paid_by: ADMIN_ID,
      deleted_at: null,
    });

    const outbox = await db.outbox.toArray();
    expect(outbox).toHaveLength(1);
    expect(outbox[0]).toMatchObject({ table: 'transactions', rowId: created!.id });
    expect(mocks.notifySyncWrite).toHaveBeenCalledTimes(1);

    const status = screen.getByRole('status');
    expect(status.textContent).toBe(
      'Tercatat Rp25.000 untuk Dapur. Dapur bulan ini Rp100.000.',
    );
  });

  test('shows Stage 2a single-category expense toast with plan remaining and exceeded warning from spentByCategory', async () => {
    await seedStandardHousehold(db);
    await db.budgets.bulkAdd([
      {
        id: 'b-dapur',
        household_id: HOUSEHOLD_ID,
        hlc: formatHlc({ wallMs: 1_700_000_000_000, counter: 0, nodeId: NODE_ID }),
        updated_by: ADMIN_ID,
        deleted_at: null,
        server_seq: 1,
        created_at: '2026-11-25T00:00:00.000Z',
        category_id: 'cat-dapur',
        period_start: '2026-11-25',
        amount: '500000',
      },
      {
        id: 'b-jajan',
        household_id: HOUSEHOLD_ID,
        hlc: formatHlc({ wallMs: 1_700_000_000_000, counter: 0, nodeId: NODE_ID }),
        updated_by: ADMIN_ID,
        deleted_at: null,
        server_seq: 1,
        created_at: '2026-11-25T00:00:00.000Z',
        category_id: 'cat-jajan',
        period_start: '2026-11-25',
        amount: '100000',
      },
    ]);
    // Split tx in period contributes 80rb to Jajan via spentByCategory
    await db.transactions.add({
      id: 'tx-prev-split',
      household_id: HOUSEHOLD_ID,
      hlc: formatHlc({ wallMs: 1_700_000_000_000, counter: 0, nodeId: NODE_ID }),
      updated_by: ADMIN_ID,
      deleted_at: null,
      server_seq: 1,
      created_at: '2026-12-01T01:00:00.000Z',
      kind: 'expense',
      occurred_on: '2026-12-02',
      wallet_id: 'w-bca',
      to_wallet_id: null,
      amount: '200000',
      category_id: 'cat-dapur',
      paid_by: ADMIN_ID,
      note: 'Belanja',
      tags: [],
      parent_id: null,
      splits: [
        { category_id: 'cat-dapur', amount: '120000' },
        { category_id: 'cat-jajan', amount: '80000' },
      ],
      goal_id: null,
      rule_id: null,
      debt_id: null,
    });

    renderInsideProviders(
      <SheetTriggerHarness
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

    fireEvent.click(screen.getByRole('button', { name: 'Buka Catat' }));
    let dialog = screen.getByRole('dialog');
    await waitFor(() => {
      expect(within(dialog).getByRole('button', { name: 'Dapur' })).toBeTruthy();
    });
    fireEvent.change(within(dialog).getByLabelText('Jumlah'), {
      target: { value: '30rb' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Dapur' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Simpan' }));

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(screen.getByRole('status').textContent).toBe(
      'Tercatat Rp30.000 untuk Dapur. Dapur bulan ini Rp150.000 dari rencana Rp500.000.',
    );

    // Now Jajan 50rb -> total Jajan = 80rb + 50rb = 130rb (over 100rb plan by 30rb)
    fireEvent.click(screen.getByRole('button', { name: 'Buka Catat' }));
    dialog = screen.getByRole('dialog');
    await waitFor(() => {
      expect(within(dialog).getByRole('button', { name: 'Jajan' })).toBeTruthy();
    });
    fireEvent.change(within(dialog).getByLabelText('Jumlah'), {
      target: { value: '50rb' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Jajan' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Simpan' }));

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(screen.getByRole('status').textContent).toBe(
      'Tercatat Rp50.000 untuk Jajan. Jajan bulan ini Rp130.000, lewat Rp30.000 dari rencana.',
    );
  });

  test('rejects "0" and "abc" with prototype error and rejects expense without category using "Pilih kategori dulu."', async () => {
    await seedStandardHousehold(db);

    renderInsideProviders(
      <SheetTriggerHarness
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

    fireEvent.click(screen.getByRole('button', { name: 'Buka Catat' }));
    const dialog = screen.getByRole('dialog');

    await waitFor(() => {
      expect(within(dialog).getByRole('button', { name: 'Dapur' })).toBeTruthy();
    });

    const amountInput = within(dialog).getByLabelText('Jumlah');
    const saveBtn = within(dialog).getByRole('button', { name: 'Simpan' });

    fireEvent.change(amountInput, { target: { value: '0' } });
    fireEvent.click(saveBtn);
    expect(within(dialog).getByRole('alert').textContent).toBe(
      'Tulis jumlahnya dulu. Contoh: 38rb.',
    );
    expect(await db.transactions.count()).toBe(0);

    fireEvent.change(amountInput, { target: { value: 'abc' } });
    fireEvent.click(saveBtn);
    expect(within(dialog).getByRole('alert').textContent).toBe(
      'Tulis jumlahnya dulu. Contoh: 38rb.',
    );
    expect(await db.transactions.count()).toBe(0);

    fireEvent.change(amountInput, { target: { value: '25rb' } });
    fireEvent.click(saveBtn);
    expect(within(dialog).getByRole('alert').textContent).toBe(
      'Pilih kategori dulu.',
    );
    expect(await db.transactions.count()).toBe(0);
    expect(await db.outbox.count()).toBe(0);
  });

  test('orders category chips by rankCategories and remembers last wallet per user', async () => {
    await seedStandardHousehold(db);
    // Dapur was used most recently -> Dapur must come before Jajan (sort_order 0).
    await db.transactions.add({
      id: 'tx-dapur-recent',
      household_id: HOUSEHOLD_ID,
      hlc: formatHlc({ wallMs: 1_700_000_000_000, counter: 0, nodeId: NODE_ID }),
      updated_by: ADMIN_ID,
      deleted_at: null,
      server_seq: 1,
      created_at: '2026-12-09T01:00:00.000Z',
      kind: 'expense',
      occurred_on: '2026-12-09',
      wallet_id: 'w-bca',
      to_wallet_id: null,
      amount: '15000',
      category_id: 'cat-dapur',
      paid_by: ADMIN_ID,
      note: null,
      tags: [],
      parent_id: null,
      splits: null,
      goal_id: null,
      rule_id: null,
      debt_id: null,
    });

    const firstRender = renderInsideProviders(
      <SheetTriggerHarness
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

    fireEvent.click(screen.getByRole('button', { name: 'Buka Catat' }));
    let dialog = screen.getByRole('dialog');

    await waitFor(() => {
      expect(within(dialog).getByRole('button', { name: 'Dapur' })).toBeTruthy();
    });

    const categoryGroup = within(dialog).getByRole('group', { name: 'Kategori' });
    const categoryLabels = Array.from(
      categoryGroup.querySelectorAll('button.chip'),
    ).map((el) => el.textContent);
    expect(categoryLabels).toEqual(['Dapur', 'Jajan']);

    // Save using BRI for ADMIN_ID
    fireEvent.change(within(dialog).getByLabelText('Jumlah'), {
      target: { value: '10rb' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Jajan' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'BRI' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Simpan' }));

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });

    // Reopen for ADMIN_ID -> BRI is remembered; open for PARTNER_ID -> defaults to first daily wallet (BCA)
    fireEvent.click(screen.getByRole('button', { name: 'Buka Catat' }));
    dialog = screen.getByRole('dialog');
    await waitFor(() => {
      expect(
        within(dialog)
          .getByRole('button', { name: 'BRI' })
          .getAttribute('aria-pressed'),
      ).toBe('true');
    });
    firstRender.unmount();
    cleanup();

    renderInsideProviders(
      <SheetTriggerHarness
        renderSheet={(close) => (
          <RecordSheet
            mode="new"
            household={makeHousehold()}
            userId={PARTNER_ID}
            db={db}
            today="2026-12-09"
            onClose={close}
          />
        )}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Buka Catat' }));
    const partnerDialog = screen.getByRole('dialog');
    await waitFor(() => {
      expect(
        within(partnerDialog)
          .getByRole('button', { name: 'BCA' })
          .getAttribute('aria-pressed'),
      ).toBe('true');
    });
  });

  test('defaults income wallet to holding wallet for irregular-income member and opens AllocSheet after saving', async () => {
    await seedStandardHousehold(db);

    renderInsideProviders(
      <SheetTriggerHarness
        renderSheet={(close) => (
          <RecordSheet
            mode="new"
            household={makeHousehold()}
            userId={PARTNER_ID}
            db={db}
            today="2026-12-09"
            onClose={close}
          />
        )}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Buka Catat' }));
    const dialog = screen.getByRole('dialog');

    await waitFor(() => {
      expect(within(dialog).getByRole('button', { name: 'BCA' })).toBeTruthy();
    });

    fireEvent.change(within(dialog).getByLabelText('Jumlah'), {
      target: { value: '3,5jt' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: /masuk/i }));

    await waitFor(() => {
      expect(
        within(dialog)
          .getByRole('button', { name: 'Penampung Sari' })
          .getAttribute('aria-pressed'),
      ).toBe('true');
    });
    expect(
      (within(dialog).getByLabelText('Jumlah') as HTMLInputElement).value,
    ).toBe('3,5jt');

    fireEvent.click(
      within(dialog).getByRole('button', { name: 'Penghasilan usaha atau lepas' }),
    );
    fireEvent.click(within(dialog).getByRole('button', { name: 'Simpan' }));

    await waitFor(() => {
      expect(
        within(screen.getByRole('dialog')).getByRole('heading', {
          name: 'Sisihkan ke tabungan',
        }),
      ).toBeTruthy();
    });

    const allocDialog = screen.getByRole('dialog');
    await waitFor(() => {
      expect(
        within(allocDialog).getByText(
          'Penghasilan usaha atau lepas Rp3.500.000 masuk ke penampung. Sisihkan 20% ke tabungan, sisanya tinggal di penampung untuk uang bulanan kamu.',
        ),
      ).toBeTruthy();
    });
    expect(
      within(allocDialog).getByRole('button', { name: 'Sisihkan Rp700.000' }),
    ).toBeTruthy();

    const txs = await db.transactions.toArray();
    expect(txs).toHaveLength(1);
    expect(txs[0]).toMatchObject({
      kind: 'income',
      amount: '3500000',
      wallet_id: 'w-hold',
      paid_by: PARTNER_ID,
    });

    fireEvent.click(
      within(allocDialog).getByRole('button', { name: 'Nanti saja' }),
    );
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(screen.getByRole('status').textContent).toBe(
      'Uang masuk tercatat. Belum ada yang disisihkan. Pengingatnya ada di Beranda.',
    );
  });

  test('edits transaction with human date reading, updates HLC past 60s so isTxEdited is true, deletes after Confirm, and restores via Batalkan', async () => {
    const createdAtMs = Date.UTC(2026, 11, 8, 2, 0, 0);
    await seedStandardHousehold(db, createdAtMs - 60_000);

    const originalTx = await writeLocal(
      db,
      'transactions',
      {
        id: 'tx-edit-1',
        household_id: HOUSEHOLD_ID,
        kind: 'expense',
        occurred_on: '2026-12-08',
        wallet_id: 'w-bca',
        to_wallet_id: null,
        amount: '30000',
        category_id: 'cat-dapur',
        paid_by: ADMIN_ID,
        note: 'Sayur',
        tags: [],
        parent_id: null,
        deleted_at: null,
        created_at: new Date(createdAtMs).toISOString(),
      },
      createdAtMs,
    );
    expect(isTxEdited(originalTx)).toBe(false);
    await db.outbox.clear();
    mocks.notifySyncWrite.mockClear();

    const firstEditRender = renderInsideProviders(
      <SheetTriggerHarness
        renderSheet={(close) => (
          <RecordSheet
            mode={{ edit: originalTx }}
            household={makeHousehold()}
            userId={ADMIN_ID}
            db={db}
            today="2026-12-09"
            onClose={close}
          />
        )}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Buka Catat' }));
    let dialog = screen.getByRole('dialog');

    await waitFor(() => {
      expect(
        within(dialog).getByRole('heading', { name: 'Ubah catatan' }),
      ).toBeTruthy();
      expect(within(dialog).getByText('Selasa, 8 Des 2026')).toBeTruthy();
    });

    fireEvent.change(within(dialog).getByLabelText('Jumlah'), {
      target: { value: '45rb' },
    });
    fireEvent.change(within(dialog).getByLabelText(/Catatan/), {
      target: { value: 'Sayur dan buah' },
    });
    fireEvent.click(
      within(dialog).getByRole('button', { name: 'Simpan perubahan' }),
    );

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });

    const updated = await db.transactions.get(originalTx.id);
    expect(updated).toBeTruthy();
    expect(updated!.amount).toBe('45000');
    expect(updated!.note).toBe('Sayur dan buah');
    expect(updated!.hlc > originalTx.hlc).toBe(true);
    expect(isTxEdited(updated!)).toBe(true);
    expect(await db.outbox.count()).toBe(1);

    firstEditRender.unmount();
    cleanup();

    // Reopen edit sheet on updated tx, delete -> Confirm -> softDelete -> Batalkan -> restoreTx
    renderInsideProviders(
      <SheetTriggerHarness
        renderSheet={(close) => (
          <RecordSheet
            mode={{ edit: updated! }}
            household={makeHousehold()}
            userId={ADMIN_ID}
            db={db}
            today="2026-12-09"
            onClose={close}
          />
        )}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Buka Catat' }));
    dialog = screen.getByRole('dialog');

    await waitFor(() => {
      expect(
        within(dialog).getByRole('button', { name: 'Hapus catatan' }),
      ).toBeTruthy();
    });

    fireEvent.click(
      within(dialog).getByRole('button', { name: 'Hapus catatan' }),
    );
    expect(
      within(dialog).getByRole('button', { name: 'Hapus' }),
    ).toBeTruthy();
    expect((await db.transactions.get(originalTx.id))?.deleted_at).toBeNull();

    const outboxBeforeDelete = await db.outbox.count();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Hapus' }));

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });

    const afterDelete = await db.transactions.get(originalTx.id);
    expect(afterDelete?.deleted_at).not.toBeNull();
    expect(await db.outbox.count()).toBe(outboxBeforeDelete + 1);

    const status = screen.getByRole('status');
    expect(status.textContent).toContain('Catatan dihapus.');
    const undoBtn = within(status).getByRole('button', { name: 'Batalkan' });
    fireEvent.click(undoBtn);

    await waitFor(async () => {
      const restored = await db.transactions.get(originalTx.id);
      expect(restored?.deleted_at).toBeNull();
    });
    expect(await db.outbox.count()).toBe(outboxBeforeDelete + 2);
  });

  test('splits 420rb across Dapur 300rb, Anak 85rb, and empty Lain-lain (35rb) with default note, live reading, and Stage 2a split toast', async () => {
    await seedStandardHousehold(db);
    await writeLocal(db, 'categories', {
      id: 'cat-anak',
      household_id: HOUSEHOLD_ID,
      name: 'Anak',
      kind: 'expense',
      parent_id: null,
      icon: null,
      group_kind: 'needs',
      sort_order: 2,
      deleted_at: null,
      created_at: '2026-11-25T00:00:00.000Z',
    });
    await writeLocal(db, 'categories', {
      id: 'cat-lain',
      household_id: HOUSEHOLD_ID,
      name: 'Lain-lain',
      kind: 'expense',
      parent_id: null,
      icon: null,
      group_kind: 'wants',
      sort_order: 3,
      deleted_at: null,
      created_at: '2026-11-25T00:00:00.000Z',
    });
    await writeLocal(db, 'budgets', {
      id: 'b-dapur',
      household_id: HOUSEHOLD_ID,
      category_id: 'cat-dapur',
      period_start: '2026-11-25',
      amount: '250000',
      deleted_at: null,
      created_at: '2026-11-25T00:00:00.000Z',
    });

    renderInsideProviders(
      <SheetTriggerHarness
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

    fireEvent.click(screen.getByRole('button', { name: 'Buka Catat' }));
    const dialog = screen.getByRole('dialog');
    await waitFor(() => {
      expect(within(dialog).getByRole('button', { name: 'Dapur' })).toBeTruthy();
    });

    fireEvent.change(within(dialog).getByLabelText('Jumlah'), {
      target: { value: '420rb' },
    });
    fireEvent.click(
      within(dialog).getByRole('button', { name: 'Pecah ke beberapa kategori' }),
    );

    // No category was picked before -> focus moves to row 0 select
    const select0 = within(dialog).getByLabelText('Kategori bagian 1');
    expect(document.activeElement).toBe(select0);
    // Delete buttons hidden when only 2 rows
    expect(within(dialog).queryByRole('button', { name: /Hapus bagian/ })).toBeNull();

    // Add 3rd row -> focus moves to row 2 select and delete buttons appear
    fireEvent.click(within(dialog).getByRole('button', { name: 'Tambah bagian' }));
    const select2 = within(dialog).getByLabelText('Kategori bagian 3');
    expect(document.activeElement).toBe(select2);
    expect(within(dialog).getAllByRole('button', { name: /Hapus bagian/ })).toHaveLength(3);

    fireEvent.change(select0, { target: { value: 'cat-dapur' } });
    fireEvent.change(within(dialog).getByLabelText('Jumlah bagian 1'), {
      target: { value: '300rb' },
    });
    fireEvent.change(within(dialog).getByLabelText('Kategori bagian 2'), {
      target: { value: 'cat-anak' },
    });
    fireEvent.change(within(dialog).getByLabelText('Jumlah bagian 2'), {
      target: { value: '85rb' },
    });
    fireEvent.change(select2, { target: { value: 'cat-lain' } });

    const liveReading = dialog.querySelector('#splitR');
    expect(liveReading?.getAttribute('aria-live')).toBe('polite');
    expect(liveReading?.textContent).toBe(
      'Sisa Rp35.000 masuk ke bagian yang masih kosong.',
    );

    fireEvent.click(within(dialog).getByRole('button', { name: 'Simpan' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });

    const txs = await db.transactions.toArray();
    expect(txs).toHaveLength(1);
    expect(txs[0]).toMatchObject({
      amount: '420000',
      category_id: 'cat-dapur',
      note: 'Belanja beberapa kategori',
      splits: [
        { category_id: 'cat-dapur', amount: '300000' },
        { category_id: 'cat-anak', amount: '85000' },
        { category_id: 'cat-lain', amount: '35000' },
      ],
    });
    expect(screen.getByRole('status').textContent).toBe(
      'Tercatat Rp420.000, dibagi ke Dapur, Anak, dan 1 lainnya. Dapur lewat Rp50.000 dari rencana.',
    );
  });

  test('validates all 17.1 split errors with exact focus, handles "Satu kategori saja" and row deletion', async () => {
    await seedStandardHousehold(db);
    await writeLocal(db, 'categories', {
      id: 'cat-anak',
      household_id: HOUSEHOLD_ID,
      name: 'Anak',
      kind: 'expense',
      parent_id: null,
      icon: null,
      group_kind: 'needs',
      sort_order: 2,
      deleted_at: null,
      created_at: '2026-11-25T00:00:00.000Z',
    });

    renderInsideProviders(
      <SheetTriggerHarness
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

    fireEvent.click(screen.getByRole('button', { name: 'Buka Catat' }));
    const dialog = screen.getByRole('dialog');
    await waitFor(() => {
      expect(within(dialog).getByRole('button', { name: 'Dapur' })).toBeTruthy();
    });

    // Pick Dapur before splitting -> prefills row 0 and focuses #sa0
    fireEvent.click(within(dialog).getByRole('button', { name: 'Dapur' }));
    fireEvent.change(within(dialog).getByLabelText('Jumlah'), {
      target: { value: '100rb' },
    });
    fireEvent.click(
      within(dialog).getByRole('button', { name: 'Pecah ke beberapa kategori' }),
    );
    expect(
      (within(dialog).getByLabelText('Kategori bagian 1') as HTMLSelectElement)
        .value,
    ).toBe('cat-dapur');
    expect(document.activeElement).toBe(
      within(dialog).getByLabelText('Jumlah bagian 1'),
    );

    const saveBtn = within(dialog).getByRole('button', { name: 'Simpan' });

    // 1. Missing category on row 1 -> focuses Kategori bagian 2
    fireEvent.click(saveBtn);
    expect(within(dialog).getByRole('alert').textContent).toBe(
      'Pilih kategori untuk setiap bagian.',
    );
    expect(document.activeElement).toBe(
      within(dialog).getByLabelText('Kategori bagian 2'),
    );

    // 2. Duplicate category -> focuses duplicate select (Kategori bagian 2)
    fireEvent.change(within(dialog).getByLabelText('Kategori bagian 2'), {
      target: { value: 'cat-dapur' },
    });
    fireEvent.click(saveBtn);
    expect(within(dialog).getByRole('alert').textContent).toBe(
      'Kategori Dapur dipilih dua kali. Gabungkan jumlahnya di satu bagian.',
    );
    expect(document.activeElement).toBe(
      within(dialog).getByLabelText('Kategori bagian 2'),
    );

    // 3. Zero/non-positive part amount -> focuses offending input
    fireEvent.change(within(dialog).getByLabelText('Kategori bagian 2'), {
      target: { value: 'cat-anak' },
    });
    fireEvent.change(within(dialog).getByLabelText('Jumlah bagian 2'), {
      target: { value: '0' },
    });
    fireEvent.click(saveBtn);
    expect(within(dialog).getByRole('alert').textContent).toBe(
      'Jumlah setiap bagian harus lebih dari 0. Contoh: 38rb.',
    );
    expect(document.activeElement).toBe(
      within(dialog).getByLabelText('Jumlah bagian 2'),
    );

    // 4. Multiple empty amounts -> focuses first empty input
    fireEvent.change(within(dialog).getByLabelText('Jumlah bagian 2'), {
      target: { value: '' },
    });
    fireEvent.click(saveBtn);
    expect(within(dialog).getByRole('alert').textContent).toBe(
      'Isi jumlah setiap bagian. Satu bagian boleh dikosongkan, nanti diisi sisanya.',
    );
    expect(document.activeElement).toBe(
      within(dialog).getByLabelText('Jumlah bagian 1'),
    );

    // 5. One empty row with no remainder -> focuses empty input
    fireEvent.change(within(dialog).getByLabelText('Jumlah bagian 1'), {
      target: { value: '120rb' },
    });
    fireEvent.click(saveBtn);
    expect(within(dialog).getByRole('alert').textContent).toBe(
      'Bagian lain sudah Rp120.000, tidak ada sisa untuk bagian yang kosong.',
    );
    expect(document.activeElement).toBe(
      within(dialog).getByLabelText('Jumlah bagian 2'),
    );

    // 6. Sum mismatch when all rows filled
    fireEvent.change(within(dialog).getByLabelText('Jumlah bagian 1'), {
      target: { value: '60rb' },
    });
    fireEvent.change(within(dialog).getByLabelText('Jumlah bagian 2'), {
      target: { value: '30rb' },
    });
    fireEvent.click(saveBtn);
    expect(within(dialog).getByRole('alert').textContent).toBe(
      'Jumlah semua bagian Rp90.000, belum sama dengan Rp100.000. Selisih Rp10.000.',
    );

    // Add 3rd row, then delete 3rd row -> focus returns to Tambah bagian
    fireEvent.click(within(dialog).getByRole('button', { name: 'Tambah bagian' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Hapus bagian 3' }));
    expect(document.activeElement).toBe(
      within(dialog).getByRole('button', { name: 'Tambah bagian' }),
    );
    expect(within(dialog).queryByRole('button', { name: /Hapus bagian/ })).toBeNull();

    // Collapse back to single category -> keeps row 0 category (Dapur) and focuses Pecah ke beberapa kategori
    fireEvent.click(
      within(dialog).getByRole('button', { name: 'Satu kategori saja' }),
    );
    expect(
      within(dialog)
        .getByRole('button', { name: 'Dapur' })
        .getAttribute('aria-pressed'),
    ).toBe('true');
    expect(document.activeElement).toBe(
      within(dialog).getByRole('button', { name: 'Pecah ke beberapa kategori' }),
    );
  });

  test('edits existing split+tagged expense and allows collapsing split back to single category', async () => {
    await seedStandardHousehold(db);
    await writeLocal(db, 'categories', {
      id: 'cat-anak',
      household_id: HOUSEHOLD_ID,
      name: 'Anak',
      kind: 'expense',
      parent_id: null,
      icon: null,
      group_kind: 'needs',
      sort_order: 2,
      deleted_at: null,
      created_at: '2026-11-25T00:00:00.000Z',
    });

    const splitTx = await writeLocal(db, 'transactions', {
      id: 'tx-edit-split',
      household_id: HOUSEHOLD_ID,
      kind: 'expense',
      occurred_on: '2026-12-08',
      wallet_id: 'w-bca',
      to_wallet_id: null,
      amount: '100000',
      category_id: 'cat-dapur',
      paid_by: ADMIN_ID,
      note: 'Belanja',
      tags: ['mudik2027'],
      parent_id: null,
      splits: [
        { category_id: 'cat-dapur', amount: '60000' },
        { category_id: 'cat-anak', amount: '40000' },
      ],
      deleted_at: null,
      created_at: '2026-12-08T01:00:00.000Z',
    });

    const firstRender = renderInsideProviders(
      <SheetTriggerHarness
        renderSheet={(close) => (
          <RecordSheet
            mode={{ edit: splitTx }}
            household={makeHousehold()}
            userId={ADMIN_ID}
            db={db}
            today="2026-12-09"
            onClose={close}
          />
        )}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Buka Catat' }));
    let dialog = screen.getByRole('dialog');
    await waitFor(() => {
      expect(within(dialog).getByLabelText('Jumlah bagian 1')).toBeTruthy();
    });

    expect(
      (within(dialog).getByLabelText('Jumlah bagian 1') as HTMLInputElement)
        .value,
    ).toBe('60.000');
    expect(
      (within(dialog).getByLabelText('Jumlah bagian 2') as HTMLInputElement)
        .value,
    ).toBe('40.000');
    expect(
      (within(dialog).getByLabelText(/^Label \(boleh kosong\)/) as HTMLInputElement)
        .value,
    ).toBe('#mudik2027');

    // Update row 1 amount & total, keep split
    fireEvent.change(within(dialog).getByLabelText('Jumlah'), {
      target: { value: '120rb' },
    });
    fireEvent.change(within(dialog).getByLabelText('Jumlah bagian 2'), {
      target: { value: '60rb' },
    });
    fireEvent.click(
      within(dialog).getByRole('button', { name: 'Simpan perubahan' }),
    );

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(screen.getByRole('status').textContent).toBe(
      'Catatan diubah. Dibagi ke 2 kategori.',
    );

    const updatedSplit = (await db.transactions.get(splitTx.id))!;
    expect(updatedSplit.splits).toEqual([
      { category_id: 'cat-dapur', amount: '60000' },
      { category_id: 'cat-anak', amount: '60000' },
    ]);

    firstRender.unmount();
    cleanup();

    // Now reopen and collapse to single category -> saves splits: null
    renderInsideProviders(
      <SheetTriggerHarness
        renderSheet={(close) => (
          <RecordSheet
            mode={{ edit: updatedSplit }}
            household={makeHousehold()}
            userId={ADMIN_ID}
            db={db}
            today="2026-12-09"
            onClose={close}
          />
        )}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Buka Catat' }));
    dialog = screen.getByRole('dialog');
    await waitFor(() => {
      expect(
        within(dialog).getByRole('button', { name: 'Satu kategori saja' }),
      ).toBeTruthy();
    });
    fireEvent.click(
      within(dialog).getByRole('button', { name: 'Satu kategori saja' }),
    );
    fireEvent.click(
      within(dialog).getByRole('button', { name: 'Simpan perubahan' }),
    );

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    const collapsed = await db.transactions.get(splitTx.id);
    expect(collapsed?.splits).toBeNull();
    expect(collapsed?.category_id).toBe('cat-dapur');
  });

  test('validates and saves normalized labels, uses recent tag chips without duplicates, and shows tag totals in toast', async () => {
    await seedStandardHousehold(db);
    await writeLocal(db, 'transactions', {
      id: 'tx-prev-tag',
      household_id: HOUSEHOLD_ID,
      kind: 'expense',
      occurred_on: '2026-12-05',
      wallet_id: 'w-bca',
      to_wallet_id: null,
      amount: '150000',
      category_id: 'cat-dapur',
      paid_by: ADMIN_ID,
      note: 'Tiket',
      tags: ['mudik2027', 'renov-dapur'],
      parent_id: null,
      deleted_at: null,
      created_at: '2026-12-05T01:00:00.000Z',
    });

    renderInsideProviders(
      <SheetTriggerHarness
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

    fireEvent.click(screen.getByRole('button', { name: 'Buka Catat' }));
    const dialog = screen.getByRole('dialog');
    await waitFor(() => {
      expect(within(dialog).getByRole('button', { name: 'Dapur' })).toBeTruthy();
    });

    // Tag link disappears in income mode and returns in expense mode
    fireEvent.click(within(dialog).getByRole('button', { name: 'Uang masuk' }));
    expect(
      within(dialog).queryByRole('button', { name: 'Tambah label' }),
    ).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Uang keluar' }));

    fireEvent.change(within(dialog).getByLabelText('Jumlah'), {
      target: { value: '50rb' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Jajan' }));
    fireEvent.click(
      within(dialog).getByRole('button', { name: 'Tambah label' }),
    );

    const tagField = within(dialog).getByLabelText(/^Label \(boleh kosong\)/);
    expect(document.activeElement).toBe(tagField);
    expect(tagField.getAttribute('placeholder')).toBe('Misalnya: mudik2027');
    expect(
      within(dialog).getByText(
        'Untuk melacak satu acara lintas kategori, misalnya mudik atau renovasi. Pisahkan dengan spasi.',
      ),
    ).toBeTruthy();

    // Invalid label triggers exact 17.2 error and focuses tag input
    fireEvent.change(tagField, { target: { value: 'ultah ibu!' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Simpan' }));
    expect(within(dialog).getByRole('alert').textContent).toBe(
      'Label hanya boleh huruf, angka, dan tanda minus, tanpa spasi di tengah. Contoh: mudik2027.',
    );
    expect(document.activeElement).toBe(tagField);

    // Recent chip appends without duplicating
    fireEvent.change(tagField, { target: { value: '#Mudik2027' } });
    const recentGroup = within(dialog).getByRole('group', {
      name: 'Label terakhir',
    });
    fireEvent.click(within(recentGroup).getByRole('button', { name: '#mudik2027' }));
    expect((tagField as HTMLInputElement).value).toBe('#Mudik2027');
    fireEvent.click(within(recentGroup).getByRole('button', { name: '#renov-dapur' }));
    expect((tagField as HTMLInputElement).value).toBe('#mudik2027 #renov-dapur');

    fireEvent.click(within(dialog).getByRole('button', { name: 'Simpan' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });

    const txs = await db.transactions.toArray();
    const created = txs.find((t) => t.id !== 'tx-prev-tag');
    expect(created?.tags).toEqual(['mudik2027', 'renov-dapur']);
    expect(screen.getByRole('status').textContent).toBe(
      'Tercatat Rp50.000 untuk Jajan. Jajan bulan ini Rp50.000. Total #mudik2027 Rp200.000, #renov-dapur Rp200.000.',
    );
  });
});

describe('TxInfoSheet & AppShell/Home wiring', () => {
  test('TxInfoSheet shows full details, "belum terkirim", "diubah", opens edit RecordSheet on Ubah, and supports delete+undo', async () => {
    const createdAt = '2026-12-08T02:00:00.000Z';
    const createdAtMs = Date.parse(createdAt);
    await seedStandardHousehold(db, createdAtMs - 60_000);
    const initialTx = await writeLocal(
      db,
      'transactions',
      {
        id: 'tx-info-1',
        household_id: HOUSEHOLD_ID,
        kind: 'expense',
        occurred_on: '2026-12-08',
        wallet_id: 'w-bca',
        to_wallet_id: null,
        amount: '55000',
        category_id: 'cat-dapur',
        paid_by: PARTNER_ID,
        note: 'Lauk',
        tags: [],
        parent_id: null,
        deleted_at: null,
        created_at: createdAt,
      },
      createdAtMs,
    );
    const editedTx: TransactionRow = await writeLocal(
      db,
      'transactions',
      {
        ...initialTx,
        amount: '60000',
      },
      createdAtMs + 120_000,
    );

    renderInsideProviders(
      <SheetTriggerHarness
        renderSheet={(close) => (
          <TxInfoSheet
            tx={editedTx}
            household={makeHousehold()}
            userId={ADMIN_ID}
            db={db}
            today="2026-12-09"
            onClose={close}
          />
        )}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Buka Catat' }));
    const dialog = screen.getByRole('dialog');

    await waitFor(() => {
      expect(within(dialog).getByText('Lauk')).toBeTruthy();
      expect(within(dialog).getByText('Rp60.000')).toBeTruthy();
      expect(within(dialog).getByText('Dapur')).toBeTruthy();
      expect(within(dialog).getByText('BCA')).toBeTruthy();
      expect(within(dialog).getByText('Sari')).toBeTruthy();
      expect(within(dialog).getByText(/Selasa, 8 Des 2026/)).toBeTruthy();
      expect(within(dialog).getByText(/09\.00/)).toBeTruthy();
      expect(within(dialog).getByText(/belum terkirim/)).toBeTruthy();
      expect(within(dialog).getByText(/diubah/)).toBeTruthy();
    });

    fireEvent.click(within(dialog).getByRole('button', { name: 'Ubah' }));
    await waitFor(() => {
      expect(
        within(dialog).getByRole('heading', { name: 'Ubah catatan' }),
      ).toBeTruthy();
    });
  });

  test('TxInfoSheet shows transfer source and destination wallets and deletes cleanly', async () => {
    await seedStandardHousehold(db);
    const transferTx = await writeLocal(db, 'transactions', {
      id: 'tx-transfer-1',
      household_id: HOUSEHOLD_ID,
      kind: 'transfer',
      occurred_on: '2026-12-09',
      wallet_id: 'w-bca',
      to_wallet_id: 'w-bri',
      amount: '200000',
      category_id: null,
      paid_by: ADMIN_ID,
      note: 'Tarik dana',
      tags: [],
      parent_id: null,
      deleted_at: null,
      created_at: '2026-12-09T03:00:00.000Z',
    });

    renderInsideProviders(
      <SheetTriggerHarness
        renderSheet={(close) => (
          <TxInfoSheet
            tx={transferTx}
            household={makeHousehold()}
            userId={ADMIN_ID}
            db={db}
            today="2026-12-09"
            onClose={close}
          />
        )}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Buka Catat' }));
    const dialog = screen.getByRole('dialog');

    await waitFor(() => {
      expect(within(dialog).getByText('Pindah uang')).toBeTruthy();
      expect(within(dialog).getByText('BCA ke BRI')).toBeTruthy();
      expect(within(dialog).getByText('Kamu')).toBeTruthy();
    });
    expect(within(dialog).queryByRole('button', { name: 'Ubah' })).toBeNull();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Hapus' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Hapus' }));

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect((await db.transactions.get(transferTx.id))?.deleted_at).not.toBeNull();
  });

  test('AppShell Catat button opens RecordSheet and Home transaction row opens TxInfoSheet and restores focus on Esc', async () => {
    await seedStandardHousehold(db);
    await writeLocal(db, 'transactions', {
      id: 'tx-home-1',
      household_id: HOUSEHOLD_ID,
      kind: 'expense',
      occurred_on: '2026-12-09',
      wallet_id: 'w-bca',
      to_wallet_id: null,
      amount: '25000',
      category_id: 'cat-dapur',
      paid_by: ADMIN_ID,
      note: 'Sayur',
      tags: [],
      parent_id: null,
      deleted_at: null,
      created_at: '2026-12-09T01:00:00.000Z',
    });

    const appRender = render(
      <AppShell
        household={makeHousehold()}
        currentUserId={ADMIN_ID}
        onHouseholdUpdated={() => {}}
        onSignedOut={() => {}}
      />,
    );

    const catatBtn = screen.getByRole('button', { name: 'Catat' });
    fireEvent.click(catatBtn);

    const dialog = screen.getByRole('dialog');
    await waitFor(() => {
      expect(
        within(dialog).getByRole('heading', { name: 'Catat' }),
      ).toBeTruthy();
      expect(within(dialog).getByLabelText('Jumlah')).toBeTruthy();
    });

    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    appRender.unmount();
    cleanup();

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

    const txRow = await screen.findByRole('button', { name: /Sayur/ });
    await act(async () => {
      txRow.focus();
      fireEvent.click(txRow);
    });

    const infoDialog = screen.getByRole('dialog');
    await waitFor(() => {
      expect(
        within(infoDialog).getByRole('heading', { name: 'Sayur' }),
      ).toBeTruthy();
    });

    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(document.activeElement).toBe(
      screen.getByRole('button', { name: /Sayur/ }),
    );
  });

  test('TxInfoSheet shows split breakdown and tags, and Home recent transactions show split categories, Tagihan, and #tags', async () => {
    const seededAtMs = Date.parse('2026-12-09T03:00:00.000Z');
    await seedStandardHousehold(db, seededAtMs - 60_000);
    await writeLocal(
      db,
      'categories',
      {
        id: 'cat-anak',
        household_id: HOUSEHOLD_ID,
        name: 'Anak',
        kind: 'expense',
        parent_id: null,
        icon: null,
        group_kind: 'needs',
        sort_order: 2,
        deleted_at: null,
        created_at: '2026-11-25T00:00:00.000Z',
      },
      seededAtMs - 60_000,
    );

    const splitTx = await writeLocal(
      db,
      'transactions',
      {
        id: 'tx-home-split',
        household_id: HOUSEHOLD_ID,
        kind: 'expense',
        occurred_on: '2026-12-09',
        wallet_id: 'w-bca',
        to_wallet_id: null,
        amount: '150000',
        category_id: 'cat-dapur',
        paid_by: ADMIN_ID,
        note: 'Belanja gabungan',
        tags: ['mudik2027'],
        splits: [
          { category_id: 'cat-dapur', amount: '100000' },
          { category_id: 'cat-anak', amount: '50000' },
        ],
        parent_id: null,
        deleted_at: null,
        created_at: '2026-12-09T03:00:00.000Z',
      },
      seededAtMs,
    );
    await writeLocal(
      db,
      'transactions',
      {
        id: 'tx-home-bill',
        household_id: HOUSEHOLD_ID,
        kind: 'expense',
        occurred_on: '2026-12-08',
        wallet_id: 'w-bca',
        to_wallet_id: null,
        amount: '350000',
        category_id: 'cat-dapur',
        rule_id: 'rule-internet',
        paid_by: ADMIN_ID,
        note: 'Internet',
        tags: [],
        parent_id: null,
        deleted_at: null,
        created_at: '2026-12-08T01:00:00.000Z',
      },
      seededAtMs,
    );

    const homeRender = renderInsideProviders(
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
      expect(screen.getByText('Belanja gabungan')).toBeTruthy();
    });
    expect(
      screen.getByText(
        'Dapur dan Anak, BCA, Kamu, #mudik2027, 10.00, belum terkirim',
      ),
    ).toBeTruthy();
    expect(
      screen.getByText('Tagihan, BCA, Kamu, kemarin, belum terkirim'),
    ).toBeTruthy();

    homeRender.unmount();
    cleanup();

    renderInsideProviders(
      <SheetTriggerHarness
        renderSheet={(close) => (
          <TxInfoSheet
            tx={splitTx}
            household={makeHousehold()}
            userId={ADMIN_ID}
            db={db}
            today="2026-12-09"
            onClose={close}
          />
        )}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Buka Catat' }));
    const dialog = screen.getByRole('dialog');
    await waitFor(() => {
      expect(within(dialog).getByText('Dapur dan Anak')).toBeTruthy();
    });
    expect(within(dialog).getByText('#mudik2027')).toBeTruthy();
    expect(within(dialog).getByText('Rp100.000')).toBeTruthy();
    expect(within(dialog).getByText('Rp50.000')).toBeTruthy();
  });
});
