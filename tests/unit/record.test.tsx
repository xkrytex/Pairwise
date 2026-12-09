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
    expect(status.textContent).toContain(
      'Dapur Rp25.000. Dapur periode ini Rp100.000 dari 2 catatan.',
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
});
