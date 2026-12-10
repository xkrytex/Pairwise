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
import { AppShell } from '../../src/app/AppShell';
import {
  NavigationProvider,
  useNavigation,
} from '../../src/app/navigation';
import { createDatabase, type AppDatabase } from '../../src/db/database';
import type { Household } from '../../src/household/household';
import { todayIn } from '../../src/lib/dates';
import { History } from '../../src/screens/History';
import type { CategoryRow, TransactionRow, WalletRow } from '../../src/sync/tables';
import { SheetProvider, ToastProvider } from '../../src/ui/primitives';

const appMocks = vi.hoisted(() => ({
  getAppDatabase: vi.fn(),
}));

vi.mock('../../src/auth/session', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/auth/session')>();
  return {
    ...actual,
    getAppDatabase: appMocks.getAppDatabase,
    notifySyncWrite: vi.fn(),
  };
});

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
        incomeKind: 'fixed',
        monthlyAllowance: null,
        expectedIncome: null,
      },
    ],
    ...overrides,
  };
}

function makeWallet(
  id: string,
  name: string,
  kind: WalletRow['kind'] = 'bank',
  openingBalance = '0',
  overrides: Partial<WalletRow> = {},
): WalletRow {
  return {
    id,
    household_id: HOUSEHOLD_ID,
    hlc: '000000000000001-00000-00000000000000000000000000000000',
    updated_by: ADMIN_ID,
    deleted_at: null,
    server_seq: 1,
    created_at: '2026-11-25T00:00:00.000Z',
    name,
    kind,
    owner_user_id: null,
    currency: 'IDR',
    opening_balance: openingBalance,
    reconciled_on: null,
    sort_order: 0,
    ...overrides,
  };
}

function makeCategory(
  id: string,
  name: string,
  kind: CategoryRow['kind'] = 'expense',
): CategoryRow {
  return {
    id,
    household_id: HOUSEHOLD_ID,
    hlc: '000000000000001-00000-00000000000000000000000000000000',
    updated_by: ADMIN_ID,
    deleted_at: null,
    server_seq: 1,
    created_at: '2026-11-25T00:00:00.000Z',
    name,
    kind,
    parent_id: null,
    icon: null,
    group_kind: kind === 'expense' ? 'needs' : null,
    sort_order: 0,
  };
}

function makeTx(
  id: string,
  overrides: Partial<TransactionRow> = {},
): TransactionRow {
  return {
    id,
    household_id: HOUSEHOLD_ID,
    hlc: '000000000000001-00000-00000000000000000000000000000000',
    updated_by: ADMIN_ID,
    deleted_at: null,
    server_seq: 1,
    created_at: '2026-12-09T01:00:00.000Z',
    kind: 'expense',
    occurred_on: '2026-12-09',
    wallet_id: 'w-bca',
    to_wallet_id: null,
    amount: '50000',
    category_id: 'cat-dapur',
    paid_by: ADMIN_ID,
    note: 'Sayur bayam',
    tags: [],
    parent_id: null,
    splits: null,
    goal_id: null,
    rule_id: null,
    debt_id: null,
    ...overrides,
  };
}

let db: AppDatabase;

function renderHistory(
  props: Partial<React.ComponentProps<typeof History>> = {},
) {
  return render(
    <ToastProvider position="above-nav">
      <NavigationProvider>
        <SheetProvider>
          <div id="app-root" className="app">
            <main className="view">
              <History
                household={makeHousehold()}
                currentUserId={ADMIN_ID}
                db={db}
                today="2026-12-09"
                {...props}
              />
            </main>
          </div>
        </SheetProvider>
      </NavigationProvider>
    </ToastProvider>,
  );
}

beforeEach(() => {
  db = createDatabase(`keuangan-history-test-${crypto.randomUUID()}`);
  appMocks.getAppDatabase.mockReturnValue(db);
});

afterEach(async () => {
  cleanup();
  vi.restoreAllMocks();
  db.close();
  await db.delete();
});

describe('History', () => {
  test('renders hero spending summary, day groupings newest first, time, unsent and edited markers', async () => {
    await db.wallets.bulkAdd([
      makeWallet('w-bca', 'BCA', 'bank', '500000'),
      makeWallet('w-tunai', 'Tunai', 'cash', '100000'),
    ]);
    await db.categories.add(makeCategory('cat-dapur', 'Dapur'));

    const createdMs = Date.parse('2026-12-09T02:30:00.000Z');
    const editedHlc = `${String(createdMs + 120_000).padStart(15, '0')}-00000-00000000000000000000000000000000`;

    await db.transactions.bulkAdd([
      makeTx('tx-1', {
        occurred_on: '2026-12-09',
        created_at: '2026-12-09T02:30:00.000Z', // 09.30 WIB
        hlc: editedHlc,
        amount: '35000',
        note: 'Sayur sop',
      }),
      makeTx('tx-2', {
        occurred_on: '2026-12-08',
        created_at: '2026-12-08T01:15:00.000Z', // 08.15 WIB
        amount: '15000',
        wallet_id: 'w-tunai',
        note: 'Parkir pasar',
      }),
      makeTx('tx-in', {
        kind: 'income',
        occurred_on: '2026-12-08',
        created_at: '2026-12-08T00:30:00.000Z',
        amount: '8000000',
        category_id: null,
        note: 'Gaji',
      }),
    ]);
    await db.outbox.add({ table: 'transactions', rowId: 'tx-1' });

    const { container } = renderHistory();

    await waitFor(() => {
      expect(screen.getByText('Uang keluar Rp50.000')).toBeTruthy();
    });
    expect(
      screen.getByText('dari 2 catatan, 25 Nov sampai hari ini.'),
    ).toBeTruthy();

    const searchInput = screen.getByLabelText('Cari catatan');
    expect(searchInput.getAttribute('placeholder')).toBe(
      'Cari: sayur, bensin, Rina',
    );

    const dayHeadings = Array.from(container.querySelectorAll('h3.daylbl')).map(
      (el) => el.textContent,
    );
    expect(dayHeadings).toEqual(['Rabu, 9 Des', 'Selasa, 8 Des']);

    expect(
      screen.getByText('Dapur, BCA, Kamu, 09.30, belum terkirim, diubah'),
    ).toBeTruthy();
    expect(
      screen.getByText('Dapur, Tunai, Kamu, 08.15'),
    ).toBeTruthy();
  });

  test('search "sayur" shows only transactions matching sayur, and search with partner name shows partner transactions', async () => {
    await db.wallets.add(makeWallet('w-bca', 'BCA', 'bank', '500000'));
    await db.categories.add(makeCategory('cat-dapur', 'Dapur'));
    await db.transactions.bulkAdd([
      makeTx('tx-sayur', {
        occurred_on: '2026-12-09',
        note: 'Beli sayur pagi',
        paid_by: ADMIN_ID,
      }),
      makeTx('tx-bensin', {
        occurred_on: '2026-12-09',
        note: 'Bensin motor',
        paid_by: PARTNER_ID,
      }),
      makeTx('tx-kopi', {
        occurred_on: '2026-12-08',
        note: 'Es kopi',
        paid_by: ADMIN_ID,
      }),
    ]);

    renderHistory();

    await waitFor(() => {
      expect(screen.getByText('Beli sayur pagi')).toBeTruthy();
    });

    const searchInput = screen.getByLabelText('Cari catatan');
    fireEvent.change(searchInput, { target: { value: 'sayur' } });

    expect(screen.getByText('Beli sayur pagi')).toBeTruthy();
    expect(screen.queryByText('Bensin motor')).toBeNull();
    expect(screen.queryByText('Es kopi')).toBeNull();

    fireEvent.change(searchInput, { target: { value: 'Rina' } });

    expect(screen.getByText('Bensin motor')).toBeTruthy();
    expect(screen.queryByText('Beli sayur pagi')).toBeNull();
    expect(screen.queryByText('Es kopi')).toBeNull();
  });

  test('chip "Pindah" shows both transfer and adjustment transactions', async () => {
    await db.wallets.bulkAdd([
      makeWallet('w-bca', 'BCA', 'bank', '500000'),
      makeWallet('w-tunai', 'Tunai', 'cash', '100000'),
    ]);
    await db.transactions.bulkAdd([
      makeTx('tx-out', {
        kind: 'expense',
        note: 'Jajan',
        category_id: null,
      }),
      makeTx('tx-in', {
        kind: 'income',
        note: 'Bonus',
        category_id: null,
      }),
      makeTx('tx-trf', {
        kind: 'transfer',
        wallet_id: 'w-bca',
        to_wallet_id: 'w-tunai',
        category_id: null,
        note: 'Tarik tunai',
      }),
      makeTx('tx-adj', {
        kind: 'adjustment',
        wallet_id: 'w-tunai',
        category_id: null,
        amount: '-10000',
        note: 'Selisih dompet',
      }),
    ]);

    renderHistory();

    await waitFor(() => {
      expect(screen.getByText('Jajan')).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Pindah' }));

    expect(screen.getByText('Tarik tunai')).toBeTruthy();
    expect(screen.getByText('Selisih dompet')).toBeTruthy();
    expect(screen.queryByText('Jajan')).toBeNull();
    expect(screen.queryByText('Bonus')).toBeNull();
  });

  test('opened with walletId shows removable wallet chip and clicking it clears the filter', async () => {
    await db.wallets.bulkAdd([
      makeWallet('w-bca', 'BCA', 'bank', '500000'),
      makeWallet('w-tunai', 'Tunai', 'cash', '100000'),
    ]);
    await db.transactions.bulkAdd([
      makeTx('tx-bca', {
        wallet_id: 'w-bca',
        note: 'Transfer belanja',
        category_id: null,
      }),
      makeTx('tx-tunai', {
        wallet_id: 'w-tunai',
        note: 'Parkir tunai',
        category_id: null,
      }),
    ]);

    renderHistory({ walletId: 'w-bca' });

    await waitFor(() => {
      expect(screen.getByText('Transfer belanja')).toBeTruthy();
    });
    expect(screen.queryByText('Parkir tunai')).toBeNull();

    const walletChip = screen.getByText('BCA ✕');
    expect(walletChip).toBeTruthy();

    fireEvent.click(walletChip);

    expect(screen.queryByText('BCA ✕')).toBeNull();
    expect(screen.getByText('Transfer belanja')).toBeTruthy();
    expect(screen.getByText('Parkir tunai')).toBeTruthy();
  });

  test('zero matches with filter shows filter empty copy and "Hapus saringan" restores all transactions', async () => {
    await db.wallets.bulkAdd([
      makeWallet('w-bca', 'BCA', 'bank', '500000'),
      makeWallet('w-tunai', 'Tunai', 'cash', '100000'),
    ]);
    await db.transactions.bulkAdd([
      makeTx('tx-1', {
        wallet_id: 'w-bca',
        note: 'Sayur',
        category_id: null,
      }),
      makeTx('tx-2', {
        wallet_id: 'w-tunai',
        note: 'Bensin',
        category_id: null,
      }),
    ]);

    renderHistory({ walletId: 'w-bca' });

    await waitFor(() => {
      expect(screen.getByText('Sayur')).toBeTruthy();
    });

    fireEvent.change(screen.getByLabelText('Cari catatan'), {
      target: { value: 'martabak' },
    });

    expect(
      screen.getByText(
        'Tidak ada catatan yang cocok dengan "martabak". Coba kata lain atau hapus saringan.',
      ),
    ).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Hapus saringan' }));

    expect(screen.getByText('Sayur')).toBeTruthy();
    expect(screen.getByText('Bensin')).toBeTruthy();
    expect(screen.queryByText('BCA ✕')).toBeNull();
    expect(
      (screen.getByLabelText('Cari catatan') as HTMLInputElement).value,
    ).toBe('');
  });

  test('shows truly empty period message when no transactions exist in period', async () => {
    await db.wallets.add(makeWallet('w-bca', 'BCA', 'bank', '500000'));

    renderHistory();

    await waitFor(() => {
      expect(
        screen.getByText(
          'Belum ada catatan di periode ini. Tekan Catat setiap kali uang keluar atau masuk.',
        ),
      ).toBeTruthy();
    });
  });

  test('"Periode sebelumnya" loads previous period transactions with "{tgl} sampai {tgl}" heading', async () => {
    await db.wallets.add(makeWallet('w-bca', 'BCA', 'bank', '500000'));
    await db.transactions.bulkAdd([
      makeTx('tx-curr', {
        occurred_on: '2026-12-09',
        note: 'Belanja sekarang',
        category_id: null,
      }),
      makeTx('tx-prev-1', {
        occurred_on: '2026-11-10',
        note: 'Listrik bulan lalu',
        category_id: null,
      }),
      makeTx('tx-prev-2', {
        occurred_on: '2026-10-12',
        note: 'Dua periode lalu',
        category_id: null,
      }),
    ]);

    renderHistory();

    await waitFor(() => {
      expect(screen.getByText('Belanja sekarang')).toBeTruthy();
    });
    expect(screen.queryByText('Listrik bulan lalu')).toBeNull();
    expect(screen.queryByText('Dua periode lalu')).toBeNull();

    fireEvent.click(
      screen.getByRole('button', { name: 'Periode sebelumnya' }),
    );

    expect(screen.getByText('25 Okt sampai 24 Nov')).toBeTruthy();
    expect(screen.getByText('Listrik bulan lalu')).toBeTruthy();
    expect(screen.queryByText('Dua periode lalu')).toBeNull();

    fireEvent.click(
      screen.getByRole('button', { name: 'Periode sebelumnya' }),
    );

    expect(screen.getByText('25 Sep sampai 24 Okt')).toBeTruthy();
    expect(screen.getByText('Dua periode lalu')).toBeTruthy();
  });

  test('clicking a transaction opens TxInfoSheet and closing restores focus to row', async () => {
    await db.wallets.add(makeWallet('w-bca', 'BCA', 'bank', '500000'));
    await db.categories.add(makeCategory('cat-dapur', 'Dapur'));
    await db.transactions.add(
      makeTx('tx-open', {
        occurred_on: '2026-12-09',
        amount: '45000',
        note: 'Minyak goreng',
      }),
    );

    renderHistory();

    await waitFor(() => {
      expect(screen.getByText('Minyak goreng')).toBeTruthy();
    });

    const rowBtn = screen.getByRole('button', { name: /Minyak goreng/ });
    fireEvent.click(rowBtn);

    const dialog = screen.getByRole('dialog');
    expect(
      within(dialog).getByRole('heading', { name: 'Minyak goreng' }),
    ).toBeTruthy();
    expect(within(dialog).getByText('Rp45.000')).toBeTruthy();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Tutup' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(rowBtn);
  });

  test('wires into AppShell stack screen history with walletId param from navigation', async () => {
    await db.wallets.bulkAdd([
      makeWallet('w-bca', 'BCA', 'bank', '500000'),
      makeWallet('w-tunai', 'Tunai', 'cash', '100000'),
    ]);
    const realToday = todayIn('Asia/Jakarta');
    await db.transactions.bulkAdd([
      makeTx('tx-1', {
        occurred_on: realToday,
        wallet_id: 'w-bca',
        note: 'Belanja BCA',
        category_id: null,
      }),
      makeTx('tx-2', {
        occurred_on: realToday,
        wallet_id: 'w-tunai',
        note: 'Belanja Tunai',
        category_id: null,
      }),
    ]);

    function PushHistoryWithWallet() {
      const { push } = useNavigation();
      return (
        <button
          type="button"
          onClick={() => push('history', { walletId: 'w-bca' })}
        >
          Buka riwayat BCA
        </button>
      );
    }

    render(
      <NavigationProvider>
        <PushHistoryWithWallet />
        <AppShell
          household={makeHousehold()}
          currentUserId={ADMIN_ID}
          onHouseholdUpdated={() => {}}
          onSignedOut={() => {}}
        />
      </NavigationProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Buka riwayat BCA' }));

    await waitFor(() => {
      expect(screen.getByText('BCA ✕')).toBeTruthy();
    });
    expect(screen.getByText('Belanja BCA')).toBeTruthy();
    expect(screen.queryByText('Belanja Tunai')).toBeNull();
  });

  test('shows red notice when database read fails', async () => {
    const brokenDb = {
      wallets: {
        where: () => ({
          equals: () => ({
            toArray: () => Promise.reject(new Error('IDB failed')),
          }),
        }),
      },
      categories: {
        where: () => ({
          equals: () => ({
            toArray: () => Promise.reject(new Error('IDB failed')),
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
      outbox: {
        toArray: () => Promise.reject(new Error('IDB failed')),
      },
    } as unknown as AppDatabase;

    renderHistory({ db: brokenDb });

    await waitFor(() => {
      expect(screen.getByText('Gagal memuat catatan')).toBeTruthy();
    });
  });

  test('renders split categories, bill Tagihan, and #tags in rows, and #tag search filters by prefix with .tagsum summary card', async () => {
    await db.wallets.bulkAdd([
      makeWallet('w-bca', 'BCA', 'bank', '1000000'),
      makeWallet('w-tunai', 'Tunai', 'cash', '500000'),
    ]);
    await db.categories.bulkAdd([
      makeCategory('cat-dapur', 'Dapur'),
      makeCategory('cat-anak', 'Anak'),
      makeCategory('cat-lain', 'Lain-lain'),
    ]);
    await db.transactions.bulkAdd([
      makeTx('tx-split-mudik', {
        occurred_on: '2026-12-09',
        created_at: '2026-12-09T03:00:00.000Z',
        amount: '420000',
        note: 'Belanja perjalanan',
        splits: [
          { category_id: 'cat-dapur', amount: '300000' },
          { category_id: 'cat-anak', amount: '85000' },
          { category_id: 'cat-lain', amount: '35000' },
        ],
        tags: ['mudik2027'],
      }),
      makeTx('tx-bill-mudik', {
        occurred_on: '2026-12-08',
        created_at: '2026-12-08T02:00:00.000Z',
        amount: '150000',
        category_id: 'cat-lain',
        rule_id: 'rule-tol',
        note: 'Kartu tol',
        tags: ['mudik2027', 'tol'],
      }),
      makeTx('tx-text-hash-only', {
        occurred_on: '2026-12-07',
        created_at: '2026-12-07T02:00:00.000Z',
        amount: '25000',
        note: 'Catatan #mudik tanpa label',
        tags: [],
      }),
    ]);

    const { container } = renderHistory();

    await waitFor(() => {
      expect(screen.getByText('Belanja perjalanan')).toBeTruthy();
    });

    expect(
      screen.getByText(
        'Dapur, Anak, dan 1 lainnya, BCA, Kamu, #mudik2027, 10.00',
      ),
    ).toBeTruthy();
    expect(
      screen.getByText('Tagihan, BCA, Kamu, #mudik2027 #tol, 09.00'),
    ).toBeTruthy();
    expect(container.querySelector('.tagsum')).toBeNull();

    fireEvent.change(screen.getByLabelText('Cari catatan'), {
      target: { value: '#mudik' },
    });

    const summaryCard = container.querySelector('.tagsum');
    expect(summaryCard).not.toBeNull();
    expect(
      within(summaryCard as HTMLElement).getByText('Rp570.000'),
    ).toBeTruthy();
    expect(
      within(summaryCard as HTMLElement).getByText(
        'Total label #mudik dari 2 catatan, semua kategori.',
      ),
    ).toBeTruthy();
    expect(screen.getByText('Belanja perjalanan')).toBeTruthy();
    expect(screen.getByText('Kartu tol')).toBeTruthy();
    expect(screen.queryByText('Catatan #mudik tanpa label')).toBeNull();

    // Non-matching tag query hides .tagsum and shows empty filter copy
    fireEvent.change(screen.getByLabelText('Cari catatan'), {
      target: { value: '#tidakada' },
    });
    expect(container.querySelector('.tagsum')).toBeNull();
    expect(
      screen.getByText(
        'Tidak ada catatan yang cocok dengan "#tidakada". Coba kata lain atau hapus saringan.',
      ),
    ).toBeTruthy();
  });

  test('TxInfoSheet labels debt and annual cost transactions and prevents unsafe edit/delete', async () => {
    await db.wallets.bulkAdd([
      makeWallet('w-bca', 'BCA', 'bank', '1000000'),
      makeWallet('w-save', 'Tabungan', 'savings', '500000'),
    ]);
    await db.transactions.bulkAdd([
      makeTx('tx-debt-1', {
        kind: 'adjustment',
        occurred_on: '2026-12-09',
        created_at: '2026-12-09T03:00:00.000Z',
        wallet_id: 'w-bca',
        amount: '1000000',
        category_id: null,
        debt_id: 'debt-1',
        note: 'Utang ke Kak Dewi',
      }),
      makeTx('tx-annual-1', {
        kind: 'expense',
        occurred_on: '2026-12-09',
        created_at: '2026-12-09T04:00:00.000Z',
        wallet_id: 'w-save',
        amount: '300000',
        category_id: null,
        goal_id: 'goal-annual-1',
        note: 'Pajak motor',
      }),
    ]);

    renderHistory();

    await waitFor(() => {
      expect(screen.getByText('Utang ke Kak Dewi')).toBeTruthy();
      expect(screen.getByText('Pajak motor')).toBeTruthy();
    });

    // Debt transaction points to Tabungan, bagian Utang dan piutang, and is read-only
    fireEvent.click(screen.getByRole('button', { name: /Utang ke Kak Dewi/ }));
    const debtDialog = screen.getByRole('dialog');
    expect(within(debtDialog).getByText('Utang dan piutang')).toBeTruthy();
    expect(
      within(debtDialog).getByText(
        'Catatan ini dibuat dari halaman Tabungan, bagian Utang dan piutang. Ubah dari halaman itu supaya saldonya tetap benar.',
      ),
    ).toBeTruthy();
    expect(within(debtDialog).queryByRole('button', { name: 'Ubah' })).toBeNull();
    expect(
      within(debtDialog).queryByRole('button', { name: /Hapus/ }),
    ).toBeNull();
    fireEvent.click(within(debtDialog).getByRole('button', { name: 'Tutup' }));

    // Annual cost payment shows Biaya tahunan (not Tanpa kategori) and disables edit/delete
    fireEvent.click(screen.getByRole('button', { name: /Pajak motor/ }));
    const annualDialog = screen.getByRole('dialog');
    expect(within(annualDialog).getAllByText('Biaya tahunan').length).toBeGreaterThanOrEqual(1);
    expect(within(annualDialog).queryByText('Tanpa kategori')).toBeNull();
    expect(
      within(annualDialog).getByText(
        'Catatan ini dibuat dari halaman Tabungan. Ubah dari halaman itu supaya saldonya tetap benar.',
      ),
    ).toBeTruthy();
    expect(
      within(annualDialog).queryByRole('button', { name: 'Ubah' }),
    ).toBeNull();
    expect(
      within(annualDialog).queryByRole('button', { name: /Hapus/ }),
    ).toBeNull();
  });
});
