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
import { resetInstallPromptForTest } from '../../src/app/install';
import {
  NavigationProvider,
  useNavigation,
} from '../../src/app/navigation';
import { createDatabase, type AppDatabase } from '../../src/db/database';
import type { Household } from '../../src/household/household';
import { Home } from '../../src/screens/Home';
import { InstallSheet } from '../../src/sheets/InstallSheet';
import { PaySheet } from '../../src/sheets/PaySheet';
import { writeLocal } from '../../src/sync/local-write';
import { createSyncStatusStore, type SyncStatusStore } from '../../src/sync/status';
import type {
  CategoryRow,
  GoalRow,
  RecurringRuleRow,
  TransactionRow,
  WalletRow,
} from '../../src/sync/tables';
import { SheetProvider, ToastProvider } from '../../src/ui/primitives';

const HOUSEHOLD_ID = '22222222-2222-4222-8222-222222222222';
const ADMIN_ID = 'user-admin';
const MEMBER_ID = 'user-member';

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
        userId: MEMBER_ID,
        displayName: 'Sari',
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
  kind: WalletRow['kind'],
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
    note: 'Sayur',
    tags: [],
    parent_id: null,
    splits: null,
    goal_id: null,
    rule_id: null,
    debt_id: null,
    ...overrides,
  };
}

function setOnline(online: boolean): void {
  Object.defineProperty(window.navigator, 'onLine', {
    configurable: true,
    get: () => online,
  });
}

function setStandalone(standalone: boolean): void {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: query === '(display-mode: standalone)' ? standalone : false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
  Object.defineProperty(window.navigator, 'standalone', {
    configurable: true,
    value: standalone,
  });
}

function NavProbe() {
  const { state } = useNavigation();
  return (
    <div data-testid="nav-state">
      {state.tab}:{state.stack.join('>')}
    </div>
  );
}

let db: AppDatabase;
let syncStore: SyncStatusStore;
const originalMatchMedia = window.matchMedia;

function renderHome(
  props: Partial<React.ComponentProps<typeof Home>> = {},
) {
  return render(
    <ToastProvider position="above-nav">
      <NavigationProvider>
        <SheetProvider>
          <div id="app-root" className="app">
            <main className="view">
              <Home
                household={makeHousehold()}
                currentUserId={ADMIN_ID}
                db={db}
                syncStore={syncStore}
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
  db = createDatabase(`keuangan-home-test-${crypto.randomUUID()}`);
  syncStore = createSyncStatusStore({
    state: 'synced',
    pending: 0,
    lastSyncedAt: '2026-12-09T00:41:00.000Z',
    error: null,
    failingSince: null,
  });
  resetInstallPromptForTest();
  window.localStorage.clear();
  setOnline(true);
  setStandalone(true);
});

afterEach(async () => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  resetInstallPromptForTest();
  setOnline(true);
  window.localStorage.clear();
  if (originalMatchMedia) {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: originalMatchMedia,
    });
  }
  db.close();
  await db.delete();
});

describe('Home stage 1', () => {
  test('renders noPlan hero when no budgets exist and stage 2a spending + road when budgets exist, for current period only', async () => {
    await db.wallets.bulkAdd([
      makeWallet('w-bca', 'BCA', 'bank', '500000'),
      makeWallet('w-tunai', 'Tunai', 'cash', '100000'),
    ]);
    await db.categories.add({
      id: 'cat-dapur',
      household_id: HOUSEHOLD_ID,
      hlc: '000000000000001-00000-00000000000000000000000000000000',
      updated_by: ADMIN_ID,
      deleted_at: null,
      server_seq: 1,
      created_at: '2026-11-25T00:00:00.000Z',
      name: 'Dapur',
      kind: 'expense',
      parent_id: null,
      icon: null,
      group_kind: 'needs',
      sort_order: 0,
    });
    await db.transactions.bulkAdd([
      makeTx('tx-1', { occurred_on: '2026-11-25', amount: '150000', note: 'Beras' }),
      makeTx('tx-2', { occurred_on: '2026-12-09', amount: '50000', note: 'Sayur' }),
      // Prior period expense: excluded from hero spent.
      makeTx('tx-prev', { occurred_on: '2026-11-24', amount: '30000', note: 'Kopi lalu' }),
      // Income in period: excluded from hero spent.
      makeTx('tx-in', {
        kind: 'income',
        occurred_on: '2026-11-25',
        amount: '8000000',
        category_id: null,
        note: 'Gaji',
      }),
      // Soft-deleted expense: excluded.
      makeTx('tx-del', {
        occurred_on: '2026-12-08',
        amount: '99000',
        deleted_at: '2026-12-08T10:00:00.000Z',
      }),
    ]);

    const { rerender } = renderHome();

    await waitFor(() => {
      expect(screen.getByText('Rencana belum diisi.')).toBeTruthy();
    });

    expect(screen.getByText('Rabu, 9 Des, hari ke-15 dari 30')).toBeTruthy();
    expect(
      screen.getByText(
        'Gajian 25 Des. Isi rencana per kategori supaya tanggal habis bisa dihitung.',
      ),
    ).toBeTruthy();
    expect(screen.getByText('Tersinkron 07.41')).toBeTruthy();
    expect(screen.getByText(/Rp200\.000/)).toBeTruthy();

    // Add a budget so Road and plan summary appear
    await db.budgets.add({
      id: 'bud-dapur',
      household_id: HOUSEHOLD_ID,
      hlc: '000000000000001-00000-00000000000000000000000000000000',
      updated_by: ADMIN_ID,
      deleted_at: null,
      server_seq: 1,
      created_at: '2026-11-25T00:00:00.000Z',
      category_id: 'cat-dapur',
      period_start: '2026-11-25',
      amount: '1500000',
    });

    await waitFor(() => {
      expect(
        screen.getByText('Dengan laju sekarang, rencana cukup sampai gajian.'),
      ).toBeTruthy();
    });
    expect(
      screen.getByText(
        (_, el) =>
          el?.tagName === 'P' &&
          el.textContent === 'Uang keluar Rp200.000 dari rencana Rp1.500.000.',
      ),
    ).toBeTruthy();

    // 31-day period (25 Dec 2026 -> 24 Jan 2027) and start_day mode with no budget in that period yet -> check start_day copy
    await db.budgets.clear();
    rerender(
      <ToastProvider position="above-nav">
        <NavigationProvider>
          <SheetProvider>
            <div id="app-root" className="app">
              <main className="view">
                <Home
                  household={makeHousehold({
                    settings: {
                      setupDone: true,
                      savePct: 20,
                      windfallPct: 50,
                      periodMode: 'start_day',
                      leftoverAction: 'save',
                    },
                  })}
                  currentUserId={ADMIN_ID}
                  db={db}
                  syncStore={syncStore}
                  today="2027-01-08"
                />
              </main>
            </div>
            <NavProbe />
          </SheetProvider>
        </NavigationProvider>
      </ToastProvider>,
    );

    await waitFor(() => {
      expect(
        screen.getByText(
          'Awal periode berikutnya 25 Jan. Isi rencana per kategori supaya tanggal habis bisa dihitung.',
        ),
      ).toBeTruthy();
    });
    expect(screen.getByText('Jumat, 8 Jan, hari ke-15 dari 31')).toBeTruthy();
  });

  test('stalled notice for member shows admin name, no repair button, and zero technical terms anywhere', async () => {
    const nowMs = Date.UTC(2026, 11, 9, 10, 0, 0);
    vi.useFakeTimers();
    vi.setSystemTime(nowMs);

    syncStore = createSyncStatusStore({
      state: 'error',
      pending: 1,
      lastSyncedAt: null,
      error: 'NETWORK',
      failingSince: new Date(nowMs - 11 * 60 * 1000).toISOString(),
    });

    const { container } = renderHome({
      household: makeHousehold({ role: 'member' }),
      currentUserId: MEMBER_ID,
    });

    await act(async () => {
      await Promise.resolve();
    });

    expect(
      screen.getByText('Catatan belum bisa dikirim ke HP Budi'),
    ).toBeTruthy();
    expect(
      screen.getByText(/kabari admin rumah tangga\./),
    ).toBeTruthy();
    expect(
      screen.queryByRole('button', { name: 'Cara memperbaiki' }),
    ).toBeNull();

    const fullText = container.textContent ?? '';
    expect(fullText).not.toMatch(/supabase|server|restore|dijeda/i);
  });

  test('stalled notice for admin shows Cara memperbaiki and opens RestoreSheet with verbatim steps', async () => {
    const nowMs = Date.UTC(2026, 11, 9, 10, 0, 0);
    vi.useFakeTimers();
    vi.setSystemTime(nowMs);

    syncStore = createSyncStatusStore({
      state: 'error',
      pending: 1,
      lastSyncedAt: null,
      error: 'NETWORK',
      failingSince: new Date(nowMs - 11 * 60 * 1000).toISOString(),
    });

    renderHome({
      household: makeHousehold({ role: 'admin' }),
      currentUserId: ADMIN_ID,
    });

    await act(async () => {
      await Promise.resolve();
    });

    expect(
      screen.getByText('Catatan belum bisa dikirim ke HP Sari'),
    ).toBeTruthy();

    const repairBtn = screen.getByRole('button', { name: 'Cara memperbaiki' });
    fireEvent.click(repairBtn);

    const dialog = screen.getByRole('dialog');
    expect(
      within(dialog).getByRole('heading', { name: 'Menyalakan sinkron lagi' }),
    ).toBeTruthy();
    expect(within(dialog).getByText(/supabase\.com/)).toBeTruthy();
    expect(within(dialog).getByText(/Restore project/)).toBeTruthy();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Tutup' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  test('offline notice displays pending outbox count from Dexie and sits before install notice', async () => {
    setOnline(false);
    setStandalone(false);

    await writeLocal(db, 'wallets', {
      id: 'w-bca',
      household_id: HOUSEHOLD_ID,
      name: 'BCA',
      kind: 'bank',
      owner_user_id: null,
      currency: 'IDR',
      opening_balance: '100000',
      reconciled_on: null,
      sort_order: 0,
      deleted_at: null,
      created_at: '2026-12-09T00:00:00.000Z',
    });
    await writeLocal(db, 'transactions', {
      id: 'tx-unsent-1',
      household_id: HOUSEHOLD_ID,
      kind: 'expense',
      occurred_on: '2026-12-09',
      wallet_id: 'w-bca',
      to_wallet_id: null,
      amount: '25000',
      category_id: null,
      paid_by: ADMIN_ID,
      note: 'Parkir',
      tags: [],
      parent_id: null,
      deleted_at: null,
      created_at: '2026-12-09T01:00:00.000Z',
    });

    await db.categories.add(makeCategory('cat-dapur', 'Dapur', 0));
    await db.budgets.add({
      id: 'bud-offline-check',
      household_id: HOUSEHOLD_ID,
      hlc: '000000000000001-00000-00000000000000000000000000000000',
      updated_by: ADMIN_ID,
      deleted_at: null,
      server_seq: 1,
      created_at: '2026-11-25T00:00:00.000Z',
      category_id: 'cat-dapur',
      period_start: '2026-11-25',
      amount: '1000000',
    });

    const { container } = renderHome();

    await waitFor(() => {
      expect(
        screen.getByText(/2 catatan menunggu dikirim\./),
      ).toBeTruthy();
    });

    expect(
      screen.getByText('HP ini tidak tersambung internet'),
    ).toBeTruthy();
    expect(
      screen.getByText('Pasang Pairwise di Layar Utama'),
    ).toBeTruthy();

    const noticeTitles = Array.from(
      container.querySelectorAll('.notice .nt'),
    ).map((el) => el.textContent);
    expect(noticeTitles).toEqual([
      'HP ini tidak tersambung internet',
      'Pasang Pairwise di Layar Utama',
    ]);
  });

  test('install notice shows when not standalone, opens InstallSheet with optional beforeinstallprompt CTA, and Nanti hides for 7 days', async () => {
    const startMs = Date.UTC(2026, 11, 9, 9, 0, 0);
    vi.useFakeTimers();
    vi.setSystemTime(startMs);
    setStandalone(false);

    const { rerender } = renderHome({ now: new Date(startMs) });

    expect(
      screen.getByText('Pasang Pairwise di Layar Utama'),
    ).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Lihat caranya' }));
    let dialog = screen.getByRole('dialog');
    expect(
      within(dialog).getByRole('heading', {
        name: 'Pasang di Layar Utama iPhone',
      }),
    ).toBeTruthy();
    expect(within(dialog).getByText(/Tambah ke Layar Utama/)).toBeTruthy();
    expect(
      within(dialog).queryByRole('button', { name: 'Pasang sekarang' }),
    ).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Tutup' }));

    // Trigger beforeinstallprompt -> Pasang sekarang button should appear and invoke prompt().
    const promptSpy = vi.fn().mockResolvedValue(undefined);
    const installEvent = new Event('beforeinstallprompt', { cancelable: true });
    Object.assign(installEvent, {
      prompt: promptSpy,
      userChoice: Promise.resolve({ outcome: 'accepted' }),
    });
    act(() => {
      window.dispatchEvent(installEvent);
    });

    fireEvent.click(screen.getByRole('button', { name: 'Lihat caranya' }));
    dialog = screen.getByRole('dialog');
    const installNowBtn = within(dialog).getByRole('button', {
      name: 'Pasang sekarang',
    });
    await act(async () => {
      fireEvent.click(installNowBtn);
      await Promise.resolve();
    });
    expect(promptSpy).toHaveBeenCalledTimes(1);

    // Dismiss with Nanti -> hidden immediately and across rerenders for 7 days.
    fireEvent.click(screen.getByRole('button', { name: 'Nanti' }));
    expect(
      screen.queryByText('Pasang Pairwise di Layar Utama'),
    ).toBeNull();

    const day6Ms = startMs + 6 * 86_400_000;
    vi.setSystemTime(day6Ms);
    rerender(
      <ToastProvider position="above-nav">
        <NavigationProvider>
          <SheetProvider>
            <div id="app-root" className="app">
              <main className="view">
                <Home
                  household={makeHousehold()}
                  currentUserId={ADMIN_ID}
                  db={db}
                  syncStore={syncStore}
                  now={new Date(day6Ms)}
                />
              </main>
            </div>
            <NavProbe />
          </SheetProvider>
        </NavigationProvider>
      </ToastProvider>,
    );
    expect(
      screen.queryByText('Pasang Pairwise di Layar Utama'),
    ).toBeNull();

    const day7Ms = startMs + 7 * 86_400_000;
    vi.setSystemTime(day7Ms);
    rerender(
      <ToastProvider position="above-nav">
        <NavigationProvider>
          <SheetProvider>
            <div id="app-root" className="app">
              <main className="view">
                <Home
                  household={makeHousehold()}
                  currentUserId={ADMIN_ID}
                  db={db}
                  syncStore={syncStore}
                  now={new Date(day7Ms)}
                />
              </main>
            </div>
            <NavProbe />
          </SheetProvider>
        </NavigationProvider>
      </ToastProvider>,
    );
    expect(
      screen.getByText('Pasang Pairwise di Layar Utama'),
    ).toBeTruthy();
  });

  test('renders Uang kita with daily wallets + optional holding wallet, recent 3 transactions, empty state, and navigation', async () => {
    await db.wallets.bulkAdd([
      makeWallet('w-bca', 'BCA', 'bank', '300000'),
      makeWallet('w-tunai', 'Tunai', 'cash', '200000'),
      makeWallet('w-hold', 'Penampung Sari', 'holding', '1500000'),
    ]);
    // Transaction in previous period only -> current period is empty.
    await db.transactions.add(
      makeTx('tx-old', { occurred_on: '2026-11-24', amount: '30000' }),
    );

    renderHome();

    await waitFor(() => {
      expect(
        screen.getByText(
          'Belum ada catatan di periode ini. Tekan Catat setiap kali uang keluar atau masuk.',
        ),
      ).toBeTruthy();
    });

    // Daily total = 300k + 200k - 30k = 470k; holding = 1.500k
    expect(screen.getByText('Rp470.000')).toBeTruthy();
    expect(screen.getByText('2 dompet, bisa dipakai belanja')).toBeTruthy();
    expect(screen.getByText('Penampung')).toBeTruthy();
    expect(screen.getByText('Rp1.500.000')).toBeTruthy();

    // Add 4 transactions in current period -> shows top 3 newest only.
    await db.transactions.bulkAdd([
      makeTx('tx-p1', {
        occurred_on: '2026-12-01',
        created_at: '2026-12-01T01:00:00.000Z',
        amount: '10000',
        note: 'Catatan Satu',
      }),
      makeTx('tx-p2', {
        occurred_on: '2026-12-05',
        created_at: '2026-12-05T01:00:00.000Z',
        amount: '20000',
        note: 'Catatan Dua',
      }),
      makeTx('tx-p3', {
        occurred_on: '2026-12-08',
        created_at: '2026-12-08T01:00:00.000Z',
        amount: '30000',
        note: 'Catatan Tiga',
      }),
      makeTx('tx-p4', {
        occurred_on: '2026-12-09',
        created_at: '2026-12-09T02:30:00.000Z',
        amount: '40000',
        note: 'Catatan Empat',
      }),
    ]);

    await waitFor(() => {
      expect(screen.getByText('Catatan Empat')).toBeTruthy();
    });
    expect(screen.getByText('Catatan Tiga')).toBeTruthy();
    expect(screen.getByText('Catatan Dua')).toBeTruthy();
    expect(screen.queryByText('Catatan Satu')).toBeNull();
    expect(
      screen.getByText('4 catatan periode ini. Cari, ubah, atau hapus di sana.'),
    ).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Dompet harian/ }));
    expect(screen.getByTestId('nav-state').textContent).toBe('home:wallets');

    fireEvent.click(screen.getByRole('button', { name: /Riwayat lengkap/ }));
    expect(screen.getByTestId('nav-state').textContent).toBe('home:wallets>history');

    fireEvent.click(screen.getByRole('button', { name: 'Atur' }));
    expect(screen.getByTestId('nav-state').textContent).toBe(
      'home:wallets>history>settings',
    );
  });

  test('formats whenLabel, unsent outbox marker, transaction click callback/toast, and solo household partner fallback', async () => {
    const onSelectTx = vi.fn();
    await db.wallets.add(makeWallet('w-bca', 'BCA', 'bank', '500000'));
    await db.transactions.bulkAdd([
      makeTx('tx-today', {
        occurred_on: '2026-12-09',
        created_at: '2026-12-09T02:45:00.000Z', // 09.45 WIB
        note: 'Kopi pagi',
        amount: '25000',
      }),
      makeTx('tx-yest', {
        occurred_on: '2026-12-08',
        created_at: '2026-12-08T01:00:00.000Z',
        note: 'Parkir',
        amount: '5000',
      }),
      makeTx('tx-older', {
        occurred_on: '2026-12-05',
        created_at: '2026-12-05T01:00:00.000Z',
        note: 'Pulsa',
        amount: '50000',
      }),
    ]);
    await db.outbox.add({ table: 'transactions', rowId: 'tx-today' });

    const { rerender } = renderHome({ onSelectTx });

    await waitFor(() => {
      expect(screen.getByText('Kopi pagi')).toBeTruthy();
    });

    expect(screen.getByText('Tanpa kategori, BCA, Kamu, 09.45, belum terkirim')).toBeTruthy();
    expect(screen.getByText('Tanpa kategori, BCA, Kamu, kemarin')).toBeTruthy();
    expect(screen.getByText('Tanpa kategori, BCA, Kamu, 5 Des')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Kopi pagi/ }));
    expect(onSelectTx).toHaveBeenCalledTimes(1);
    expect(onSelectTx.mock.calls[0][0].id).toBe('tx-today');

    // Without onSelectTx, clicking shows feedback toast (no dead control); solo admin stalled falls back to "pasangan".
    const nowMs = Date.UTC(2026, 11, 9, 10, 0, 0);
    vi.useFakeTimers();
    vi.setSystemTime(nowMs);
    act(() => {
      syncStore.set({
        state: 'error',
        pending: 1,
        lastSyncedAt: null,
        error: 'NETWORK',
        failingSince: new Date(nowMs - 11 * 60 * 1000).toISOString(),
      });
    });

    rerender(
      <ToastProvider position="above-nav">
        <NavigationProvider>
          <SheetProvider>
            <div id="app-root" className="app">
              <main className="view">
                <Home
                  household={makeHousehold({
                    members: [
                      {
                        userId: ADMIN_ID,
                        displayName: 'Budi',
                        role: 'admin',
                        incomeKind: 'fixed',
                        monthlyAllowance: null,
                        expectedIncome: null,
                      },
                    ],
                  })}
                  currentUserId={ADMIN_ID}
                  db={db}
                  syncStore={syncStore}
                  today="2026-12-09"
                />
              </main>
            </div>
            <NavProbe />
          </SheetProvider>
        </NavigationProvider>
      </ToastProvider>,
    );

    expect(
      screen.getByText('Catatan belum bisa dikirim ke HP pasangan'),
    ).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Kopi pagi/ }));
    const txDialog = screen.getByRole('dialog');
    expect(
      within(txDialog).getByRole('heading', { name: 'Kopi pagi' }),
    ).toBeTruthy();
  });

  test('InstallSheet catches rejected prompt() without unhandled rejection and guards against unmount', async () => {
    const onClose = vi.fn();
    const rejectingPrompt = vi.fn().mockRejectedValue(new Error('Install dismissed'));

    const { unmount } = render(
      <InstallSheet
        onClose={onClose}
        canPrompt
        onPrompt={rejectingPrompt}
      />,
    );

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Pasang sekarang' }));
      await Promise.resolve();
    });

    expect(rejectingPrompt).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
    unmount();

    // Unmount while prompt is pending -> onClose must not fire after unmount.
    let rejectPending!: (reason?: unknown) => void;
    const pendingPrompt = vi.fn(
      () =>
        new Promise<void>((_resolve, reject) => {
          rejectPending = reject;
        }),
    );
    const onCloseUnmounted = vi.fn();

    const second = render(
      <InstallSheet
        onClose={onCloseUnmounted}
        canPrompt
        onPrompt={pendingPrompt}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Pasang sekarang' }));
    second.unmount();

    await act(async () => {
      rejectPending(new Error('Aborted'));
      await Promise.resolve();
    });
    expect(onCloseUnmounted).not.toHaveBeenCalled();
  });

  test('Home error state shows red notice without Memuat dompet/catatan loading text', async () => {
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
      categories: {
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
      outbox: {
        toArray: () => Promise.reject(new Error('IDB failed')),
      },
    } as unknown as AppDatabase;

    renderHome({ db: brokenDb });

    await waitFor(() => {
      expect(screen.getByText('Gagal memuat catatan')).toBeTruthy();
    });
    expect(screen.queryByText('Memuat dompet...')).toBeNull();
    expect(screen.queryByText('Memuat catatan...')).toBeNull();
  });
});

function makeCategory(
  id: string,
  name: string,
  sortOrder: number,
  overrides: Partial<CategoryRow> = {},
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
    kind: 'expense',
    parent_id: null,
    icon: null,
    group_kind: 'needs',
    sort_order: sortOrder,
    ...overrides,
  };
}

function makeRule(
  id: string,
  name: string,
  overrides: Partial<RecurringRuleRow> = {},
): RecurringRuleRow {
  return {
    id,
    household_id: HOUSEHOLD_ID,
    hlc: '000000000000001-00000-00000000000000000000000000000000',
    updated_by: ADMIN_ID,
    deleted_at: null,
    server_seq: 1,
    created_at: '2026-11-25T00:00:00.000Z',
    name,
    amount: '350000',
    day_of_month: 27,
    wallet_id: 'w-bca',
    category_id: null,
    is_subscription: false,
    remaining_count: null,
    loan_principal: null,
    loan_total_count: null,
    sort_order: 0,
    ...overrides,
  };
}

function makeGoal(
  id: string,
  name: string,
  overrides: Partial<GoalRow> = {},
): GoalRow {
  return {
    id,
    household_id: HOUSEHOLD_ID,
    hlc: '000000000000001-00000-00000000000000000000000000000000',
    updated_by: ADMIN_ID,
    deleted_at: null,
    server_seq: 1,
    created_at: '2026-11-25T00:00:00.000Z',
    name,
    kind: 'emergency',
    target_amount: null,
    target_months: 6,
    deadline: null,
    monthly_contribution: '1000000',
    opening_amount: '5000000',
    sort_order: 0,
    ...overrides,
  };
}

describe('Home stage 2a', () => {
  test('renders all 5 hero states: noPlan with Isi rencana CTA, zero varSpent, enough until payday, outDate with Road aria-label, and left <= 0', async () => {
    await db.wallets.add(makeWallet('w-bca', 'BCA Kamu', 'bank', '5000000'));
    await db.categories.bulkAdd([
      makeCategory('cat-dapur', 'Dapur', 0),
      makeCategory('cat-jajan', 'Jajan', 1),
    ]);

    // 1. noPlan -> no road, first notice has primary button "Isi rencana" -> goTab('plan')
    const { container } = renderHome({ today: '2026-12-08' });
    await waitFor(() => {
      expect(screen.getByText('Rencana belum diisi.')).toBeTruthy();
    });
    expect(
      screen.getByText(
        'Gajian 25 Des. Isi rencana per kategori supaya tanggal habis bisa dihitung.',
      ),
    ).toBeTruthy();
    expect(container.querySelector('.road')).toBeNull();

    const fillPlanBtn = screen.getByRole('button', { name: 'Isi rencana' });
    expect(fillPlanBtn.classList.contains('primary')).toBe(true);
    fireEvent.click(fillPlanBtn);
    expect(screen.getByTestId('nav-state').textContent).toBe('plan:');

    // Return to home tab for remaining states
    // 2. Plan set, zero variable spent -> "Belum ada uang keluar periode ini."
    await db.budgets.add({
      id: 'b-dapur',
      household_id: HOUSEHOLD_ID,
      hlc: '000000000000001-00000-00000000000000000000000000000000',
      updated_by: ADMIN_ID,
      deleted_at: null,
      server_seq: 1,
      created_at: '2026-11-25T00:00:00.000Z',
      category_id: 'cat-dapur',
      period_start: '2026-11-25',
      amount: '2500000',
    });
    await db.recurring_rules.add(
      makeRule('r-listrik', 'Listrik', { day_of_month: 21, amount: '300000' }),
    );

    const view2 = renderHome({ today: '2026-12-08' });
    await waitFor(() => {
      expect(
        within(view2.container).getByText('Belum ada uang keluar periode ini.'),
      ).toBeTruthy();
    });
    expect(
      within(view2.container).getByText(
        'Gajian 25 Des. Catat setiap uang keluar supaya tanggal habis bisa dihitung.',
      ),
    ).toBeTruthy();
    expect(view2.container.querySelector('.road')).not.toBeNull();
    view2.unmount();

    // 3. Moderate spending -> enough until payday
    await db.transactions.add(
      makeTx('tx-low', {
        occurred_on: '2026-12-05',
        category_id: 'cat-dapur',
        amount: '300000',
      }),
    );

    const view3 = renderHome({ today: '2026-12-08' });
    await waitFor(() => {
      expect(
        within(view3.container).getByText(
          'Dengan laju sekarang, rencana cukup sampai gajian.',
        ),
      ).toBeTruthy();
    });
    expect(within(view3.container).getByText('Gajian 25 Des.')).toBeTruthy();
    view3.unmount();

    // 4. Faster spending -> outDate 20 Des, Road aria-label has outDate and unpaid bill Listrik
    await db.transactions.add(
      makeTx('tx-fast', {
        occurred_on: '2026-12-07',
        category_id: 'cat-dapur',
        amount: '1100000',
      }),
    );
    // varSpent = 1.4jt, unpaidBills = 300k, planTotal = 2.8jt -> left = 1.1jt, rate = 100k/day -> lastDay = 25, outDate = 20 Des, uncovered = 5
    const view4 = renderHome({ today: '2026-12-08' });
    await waitFor(() => {
      expect(
        within(view4.container).getByText('Rencana belanja habis 20 Des.'),
      ).toBeTruthy();
    });
    expect(
      within(view4.container).getByText('Gajian 25 Des. Ada 5 hari tanpa rencana.'),
    ).toBeTruthy();

    const roadImg = within(view4.container).getByRole('img');
    const roadAria = roadImg.getAttribute('aria-label') ?? '';
    expect(roadAria).toContain('20 Des');
    expect(roadAria).toContain('Listrik');
    expect(
      within(view4.container).getByText('setelah rencana habis'),
    ).toBeTruthy();
    view4.unmount();

    // 5. Exhausted (left <= 0) -> "Rencana belanja sudah habis."
    await db.transactions.add(
      makeTx('tx-over', {
        occurred_on: '2026-12-08',
        category_id: 'cat-dapur',
        amount: '1500000',
      }),
    );
    const view5 = renderHome({ today: '2026-12-08' });
    await waitFor(() => {
      expect(
        within(view5.container).getByText('Rencana belanja sudah habis.'),
      ).toBeTruthy();
    });
    expect(
      within(view5.container).getByText(
        'Gajian 25 Des. Belanja berikutnya diambil dari cadangan.',
      ),
    ).toBeTruthy();
  });

  test('renders category progress sorted by sortKey descending (excluding 0-plan categories) and Uang kita Tabungan row', async () => {
    await db.wallets.bulkAdd([
      makeWallet('w-bca', 'BCA Kamu', 'bank', '4000000'),
      makeWallet('w-sav', 'Tabungan', 'savings', '5000000'),
    ]);
    await db.goals.add(makeGoal('g-darurat', 'Dana darurat'));
    await db.categories.bulkAdd([
      makeCategory('cat-dapur', 'Dapur', 0),
      makeCategory('cat-jajan', 'Jajan', 1),
      makeCategory('cat-anak', 'Anak', 2),
      makeCategory('cat-noplan', 'Tanpa Rencana', 3),
    ]);
    await db.budgets.bulkAdd([
      {
        id: 'b-dapur',
        household_id: HOUSEHOLD_ID,
        hlc: '000000000000001-00000-00000000000000000000000000000000',
        updated_by: ADMIN_ID,
        deleted_at: null,
        server_seq: 1,
        created_at: '2026-11-25T00:00:00.000Z',
        category_id: 'cat-dapur',
        period_start: '2026-11-25',
        amount: '1500000',
      },
      {
        id: 'b-jajan',
        household_id: HOUSEHOLD_ID,
        hlc: '000000000000001-00000-00000000000000000000000000000000',
        updated_by: ADMIN_ID,
        deleted_at: null,
        server_seq: 1,
        created_at: '2026-11-25T00:00:00.000Z',
        category_id: 'cat-jajan',
        period_start: '2026-11-25',
        amount: '600000',
      },
      {
        id: 'b-anak',
        household_id: HOUSEHOLD_ID,
        hlc: '000000000000001-00000-00000000000000000000000000000000',
        updated_by: ADMIN_ID,
        deleted_at: null,
        server_seq: 1,
        created_at: '2026-11-25T00:00:00.000Z',
        category_id: 'cat-anak',
        period_start: '2026-11-25',
        amount: '450000',
      },
    ]);
    await db.transactions.bulkAdd([
      makeTx('tx-jajan', {
        occurred_on: '2026-12-02',
        category_id: 'cat-jajan',
        amount: '648000',
      }),
      makeTx('tx-dapur', {
        occurred_on: '2026-12-03',
        category_id: 'cat-dapur',
        amount: '820000',
      }),
      makeTx('tx-anak', {
        occurred_on: '2026-12-04',
        category_id: 'cat-anak',
        amount: '100000',
      }),
      makeTx('tx-save', {
        kind: 'transfer',
        occurred_on: '2026-11-25',
        wallet_id: 'w-bca',
        to_wallet_id: 'w-sav',
        goal_id: 'g-darurat',
        category_id: null,
        amount: '1900000',
        note: 'Disisihkan dari gaji',
      }),
    ]);

    renderHome({ today: '2026-12-08' });

    await waitFor(() => {
      expect(screen.getByText('Per kategori, dari yang paling cepat')).toBeTruthy();
    });

    expect(screen.queryByText('Tanpa Rencana')).toBeNull();
    expect(screen.getByText('lewat Rp48.000')).toBeTruthy();
    expect(screen.getByText('Rp120.000 lebih cepat')).toBeTruthy();
    expect(screen.getByText('sesuai jadwal')).toBeTruthy();
    expect(
      screen.getByText('Garis tegak: batas wajar belanja sampai hari ini.'),
    ).toBeTruthy();

    const catSection = screen
      .getByText('Per kategori, dari yang paling cepat')
      .closest('.section')!;
    const catNames = Array.from(catSection.querySelectorAll('.row .name')).map(
      (el) => el.textContent,
    );
    expect(catNames).toEqual(['Jajan', 'Dapur', 'Anak']);
    expect(catSection.querySelectorAll('.cbar')).toHaveLength(3);
    expect(catSection.querySelectorAll('.cbar.over')).toHaveLength(1);

    // Tabungan row in Uang kita (5jt + 1.9jt = 6.9jt, 1.9jt saved this period)
    const tabunganBtn = screen.getByRole('button', { name: /Tabungan/ });
    expect(tabunganBtn.textContent).toContain('Rp6.900.000');
    expect(tabunganBtn.textContent).toContain('Rp1.900.000 disisihkan');
    fireEvent.click(tabunganBtn);
    expect(screen.getByTestId('nav-state').textContent).toBe('save:');
  });

  test('salary reminder opens prefilled income RecordSheet on Sudah masuk and snoozes locally on Belum masuk', async () => {
    await db.wallets.add(makeWallet('w-bca', 'BCA Kamu', 'bank', '500000'));
    await db.categories.bulkAdd([
      makeCategory('cat-dapur', 'Dapur', 0),
      makeCategory('cat-gaji', 'Gaji', 1, { kind: 'income', group_kind: null }),
    ]);

    const household = makeHousehold({
      members: [
        {
          userId: ADMIN_ID,
          displayName: 'Budi',
          role: 'admin',
          incomeKind: 'fixed',
          monthlyAllowance: null,
          expectedIncome: 8_000_000n,
        },
      ],
    });

    renderHome({ household, today: '2026-11-25' });

    await waitFor(() => {
      expect(screen.getByText('Gaji biasanya masuk hari ini')).toBeTruthy();
    });
    expect(
      screen.getByText(
        'Gaji Rp8.000.000 ke BCA Kamu. Kalau sudah masuk, catat sekarang supaya bagian tabungan langsung disisihkan.',
      ),
    ).toBeTruthy();

    // "Sudah masuk, catat" opens RecordSheet prefilled with income, Gaji, 8.000.000
    fireEvent.click(screen.getByRole('button', { name: 'Sudah masuk, catat' }));
    const dialog = screen.getByRole('dialog');
    await waitFor(() => {
      expect(
        within(dialog)
          .getByRole('button', { name: 'Uang masuk' })
          .getAttribute('aria-pressed'),
      ).toBe('true');
      expect(
        within(dialog)
          .getByRole('button', { name: 'Gaji' })
          .getAttribute('aria-pressed'),
      ).toBe('true');
    });
    expect(
      (within(dialog).getByLabelText('Jumlah') as HTMLInputElement).value,
    ).toBe('8.000.000');

    fireEvent.click(within(dialog).getByRole('button', { name: 'Batal' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });

    // "Belum masuk" snoozes per-phone without outbox and shows prototype toast
    const outboxBefore = await db.outbox.count();
    fireEvent.click(screen.getByRole('button', { name: 'Belum masuk' }));

    await waitFor(() => {
      expect(screen.queryByText('Gaji biasanya masuk hari ini')).toBeNull();
    });
    expect(screen.getByRole('status').textContent).toBe(
      'Diingatkan lagi besok. Catat gaji lewat tombol Catat begitu masuk.',
    );
    expect(await db.meta.get('snooze:salary')).toEqual({
      key: 'snooze:salary',
      value: '2026-11-25',
    });
    expect(await db.outbox.count()).toBe(outboxBefore);
  });

  test('bill reminder with shortfall shows Kurang Rp..., Pindah uang opens TransferSheet, and Belum snoozes until date changes', async () => {
    await db.wallets.bulkAdd([
      makeWallet('w-bca', 'BCA Kamu', 'bank', '200000'),
      makeWallet('w-bri', 'BRI Rina', 'bank', '500000'),
    ]);
    await db.recurring_rules.add(
      makeRule('r-listrik', 'Listrik', {
        day_of_month: 11,
        amount: '420000',
        wallet_id: 'w-bca',
      }),
    );

    const { rerender } = renderHome({ today: '2026-12-11' });

    await waitFor(() => {
      expect(screen.getByText('Listrik jatuh tempo hari ini')).toBeTruthy();
    });
    expect(
      screen.getByText(
        'Rp420.000 dibayar dari BCA Kamu. Saldo BCA Kamu sekarang Rp200.000. Kurang Rp220.000. Pindahkan uang dulu sebelum membayar.',
      ),
    ).toBeTruthy();

    // Pindah uang opens TransferSheet
    fireEvent.click(screen.getByRole('button', { name: 'Pindah uang' }));
    const transferDialog = screen.getByRole('dialog');
    expect(
      within(transferDialog).getByRole('heading', { name: 'Pindah uang' }),
    ).toBeTruthy();
    fireEvent.click(within(transferDialog).getByRole('button', { name: 'Batal' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });

    // Belum hides reminder for today without adding outbox entries
    const outboxBefore = await db.outbox.count();
    fireEvent.click(screen.getByRole('button', { name: 'Belum' }));

    await waitFor(() => {
      expect(screen.queryByText('Listrik jatuh tempo hari ini')).toBeNull();
    });
    expect(screen.getByRole('status').textContent).toBe(
      'Diingatkan lagi besok. Listrik belum dibayar.',
    );
    expect(await db.meta.get('snooze:bill:r-listrik')).toEqual({
      key: 'snooze:bill:r-listrik',
      value: '2026-12-11',
    });
    expect(await db.outbox.count()).toBe(outboxBefore);

    // Date advances to next day -> reminder reappears as overdue 1 day
    rerender(
      <ToastProvider position="above-nav">
        <NavigationProvider>
          <SheetProvider>
            <div id="app-root" className="app">
              <main className="view">
                <Home
                  household={makeHousehold()}
                  currentUserId={ADMIN_ID}
                  db={db}
                  syncStore={syncStore}
                  today="2026-12-12"
                />
              </main>
            </div>
            <NavProbe />
          </SheetProvider>
        </NavigationProvider>
      </ToastProvider>,
    );

    await waitFor(() => {
      expect(
        screen.getByText('Listrik lewat jatuh tempo 1 hari'),
      ).toBeTruthy();
    });
  });

  test('Tandai dibayar opens PaySheet, pays bill with remaining toast, Batalkan undoes payment, and last installment shows lunas toast', async () => {
    await db.wallets.bulkAdd([
      makeWallet('w-bca', 'BCA Kamu', 'bank', '2000000'),
      makeWallet('w-bri', 'BRI Rina', 'bank', '500000'),
    ]);
    await db.categories.add(makeCategory('cat-dapur', 'Dapur', 0));
    await db.budgets.add({
      id: 'b-dapur',
      household_id: HOUSEHOLD_ID,
      hlc: '000000000000001-00000-00000000000000000000000000000000',
      updated_by: ADMIN_ID,
      deleted_at: null,
      server_seq: 1,
      created_at: '2026-11-25T00:00:00.000Z',
      category_id: 'cat-dapur',
      period_start: '2026-11-25',
      amount: '1500000',
    });
    await db.recurring_rules.bulkAdd([
      makeRule('r-hp', 'Cicilan HP', {
        day_of_month: 20,
        amount: '450000',
        wallet_id: 'w-bca',
        remaining_count: 5,
      }),
      makeRule('r-last', 'Cicilan Terakhir', {
        day_of_month: 21,
        amount: '300000',
        wallet_id: 'w-bri',
        remaining_count: 1,
        sort_order: 1,
      }),
    ]);

    renderHome({ today: '2026-12-08' });

    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: 'Tandai dibayar: Cicilan HP' }),
      ).toBeTruthy();
    });

    fireEvent.click(
      screen.getByRole('button', { name: 'Tandai dibayar: Cicilan HP' }),
    );
    const dialog = screen.getByRole('dialog');
    await waitFor(() => {
      expect(
        within(dialog).getByRole('heading', { name: 'Bayar Cicilan HP' }),
      ).toBeTruthy();
      expect(
        within(dialog).getByRole('button', { name: 'BCA Kamu' }),
      ).toBeTruthy();
    });
    expect(within(dialog).getByText(/20 Des/)).toBeTruthy();
    expect(
      (within(dialog).getByLabelText('Jumlah yang dibayar') as HTMLInputElement)
        .value,
    ).toBe('450.000');
    expect(
      within(dialog)
        .getByRole('button', { name: 'BCA Kamu' })
        .getAttribute('aria-pressed'),
    ).toBe('true');

    // Empty amount shows prototype validation error
    fireEvent.change(within(dialog).getByLabelText('Jumlah yang dibayar'), {
      target: { value: '0' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Tandai dibayar' }));
    expect(within(dialog).getByRole('alert').textContent).toBe(
      'Tulis jumlahnya dulu.',
    );

    // Edit amount & submit
    fireEvent.change(within(dialog).getByLabelText('Jumlah yang dibayar'), {
      target: { value: '460rb' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Tandai dibayar' }));

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });

    const status = screen.getByRole('status');
    expect(status.textContent).toContain(
      'Cicilan HP Rp460.000 tercatat dibayar dari BCA Kamu. Sisa 4 kali.',
    );
    expect(
      screen.queryByRole('button', { name: 'Tandai dibayar: Cicilan HP' }),
    ).toBeNull();
    expect((await db.recurring_rules.get('r-hp'))?.remaining_count).toBe(4);

    // Batalkan restores bill to unpaid list and remaining_count back to 5
    fireEvent.click(within(status).getByRole('button', { name: 'Batalkan' }));
    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: 'Tandai dibayar: Cicilan HP' }),
      ).toBeTruthy();
    });
    expect((await db.recurring_rules.get('r-hp'))?.remaining_count).toBe(5);

    // Paying final installment (remaining_count = 1 -> 0) shows "lunas dan dihapus dari tagihan"
    fireEvent.click(
      screen.getByRole('button', { name: 'Tandai dibayar: Cicilan Terakhir' }),
    );
    const dialogLast = screen.getByRole('dialog');
    await waitFor(() => {
      expect(
        within(dialogLast).getByRole('heading', {
          name: 'Bayar Cicilan Terakhir',
        }),
      ).toBeTruthy();
    });
    fireEvent.click(
      within(dialogLast).getByRole('button', { name: 'Tandai dibayar' }),
    );

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(screen.getByRole('status').textContent).toContain(
      'Cicilan Terakhir lunas dan dihapus dari tagihan.',
    );
  });

  test('PaySheet loads rule and due date when opened with ruleId only and falls back to first daily wallet if rule wallet missing', async () => {
    await db.wallets.bulkAdd([
      makeWallet('w-tunai', 'Tunai', 'cash', '500000', { sort_order: 0 }),
      makeWallet('w-bca', 'BCA Kamu', 'bank', '1000000', { sort_order: 1 }),
    ]);
    await db.recurring_rules.add(
      makeRule('r-net', 'Internet', {
        day_of_month: 27,
        amount: '350000',
        wallet_id: 'w-deleted',
      }),
    );

    const onClose = vi.fn();
    render(
      <ToastProvider position="above-nav">
        <SheetProvider>
          <PaySheet
            ruleId="r-net"
            household={makeHousehold()}
            userId={ADMIN_ID}
            db={db}
            today="2026-12-08"
            onClose={onClose}
          />
        </SheetProvider>
      </ToastProvider>,
    );

    await waitFor(() => {
      expect(
        screen.getByRole('heading', { name: 'Bayar Internet' }),
      ).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Tunai' })).toBeTruthy();
    });
    expect(screen.getByText('Jatuh tempo 27 Nov.')).toBeTruthy();
    expect(
      (screen.getByLabelText('Jumlah yang dibayar') as HTMLInputElement).value,
    ).toBe('350.000');
    expect(
      screen.getByRole('button', { name: 'Tunai' }).getAttribute('aria-pressed'),
    ).toBe('true');

    fireEvent.click(screen.getByRole('button', { name: 'Tandai dibayar' }));
    await waitFor(() => {
      expect(onClose).toHaveBeenCalledTimes(1);
    });
    expect(screen.getByRole('status').textContent).toContain(
      'Internet Rp350.000 tercatat dibayar dari Tunai.',
    );
  });

  test('renders pending income notice with onOpenAlloc and last-day notice only on last day before period_closes', async () => {
    const onOpenAlloc = vi.fn();
    const onOpenClosePeriod = vi.fn();
    await db.wallets.add(makeWallet('w-bca', 'BCA Kamu', 'bank', '1000000'));
    await db.categories.add(
      makeCategory('cat-gaji', 'Gaji', 0, { kind: 'income', group_kind: null }),
    );
    await db.transactions.add(
      makeTx('tx-gaji-pending', {
        kind: 'income',
        occurred_on: '2026-12-01',
        amount: '8000000',
        category_id: 'cat-gaji',
        note: 'Gaji',
      }),
    );

    // Day 29 of 30 (2026-12-23): pending notice shown, last-day notice NOT shown
    const { rerender } = renderHome({
      today: '2026-12-23',
      onOpenAlloc,
      onOpenClosePeriod,
    });

    await waitFor(() => {
      expect(screen.getByText('Rp1.600.000 belum disisihkan')).toBeTruthy();
    });
    expect(screen.queryByText('Hari terakhir periode ini')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Sisihkan sekarang' }));
    expect(onOpenAlloc).toHaveBeenCalledWith(
      'tx-gaji-pending',
      expect.any(HTMLElement),
    );

    // Day 30 of 30 (2026-12-24): last-day notice shown
    rerender(
      <ToastProvider position="above-nav">
        <NavigationProvider>
          <SheetProvider>
            <div id="app-root" className="app">
              <main className="view">
                <Home
                  household={makeHousehold()}
                  currentUserId={ADMIN_ID}
                  db={db}
                  syncStore={syncStore}
                  today="2026-12-24"
                  onOpenAlloc={onOpenAlloc}
                  onOpenClosePeriod={onOpenClosePeriod}
                />
              </main>
            </div>
            <NavProbe />
          </SheetProvider>
        </NavigationProvider>
      </ToastProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText('Hari terakhir periode ini')).toBeTruthy();
    });
    fireEvent.click(screen.getByRole('button', { name: 'Tutup bulan' }));
    expect(onOpenClosePeriod).toHaveBeenCalledTimes(1);

    // Adding period_closes for nextPayday (2026-12-25) hides last-day notice
    await db.period_closes.add({
      id: 'pc-1',
      household_id: HOUSEHOLD_ID,
      hlc: '000000000000001-00000-00000000000000000000000000000000',
      updated_by: ADMIN_ID,
      deleted_at: null,
      server_seq: 1,
      created_at: '2026-12-24T23:00:00.000Z',
      period_start: '2026-12-25',
      leftover_moved: '0',
      goal_id: null,
    });

    await waitFor(() => {
      expect(screen.queryByText('Hari terakhir periode ini')).toBeNull();
    });
  });

  test('shows annual due notice with shortfall, snooze, and pay sheet flow', async () => {
    await db.wallets.bulkAdd([
      makeWallet('w-bca', 'BCA Kamu', 'bank', '3000000', { sort_order: 0 }),
      makeWallet('w-jago', 'Tabungan Jago', 'savings', '0', { sort_order: 1 }),
    ]);
    await db.goals.add({
      id: 'g-stnk',
      household_id: HOUSEHOLD_ID,
      hlc: '000000000000001-00000-00000000000000000000000000000000',
      updated_by: ADMIN_ID,
      deleted_at: null,
      server_seq: 1,
      created_at: '2026-11-25T00:00:00.000Z',
      name: 'Pajak motor',
      kind: 'annual',
      target_amount: '450000',
      target_months: null,
      deadline: '2026-12',
      monthly_contribution: '0',
      opening_amount: '300000',
      sort_order: 1,
    });

    const { container } = renderHome({ today: '2026-12-08' });

    await waitFor(() => {
      expect(screen.getByText('Pajak motor jatuh tempo bulan ini')).toBeTruthy();
    });

    const notice = screen
      .getByText('Pajak motor jatuh tempo bulan ini')
      .closest('.notice');
    expect(notice?.classList.contains('red')).toBe(true);
    expect(notice?.textContent).toContain(
      'Rp450.000. Terkumpul Rp300.000 di Tabungan Jago, kurang Rp150.000. Kekurangannya dibayar dari dompet harian.',
    );

    // Clicking "Sudah dibayar" opens AnnualPaySheet and records payment
    fireEvent.click(
      within(notice as HTMLElement).getByRole('button', {
        name: 'Sudah dibayar',
      }),
    );

    const dialog = await screen.findByRole('dialog');
    await waitFor(() => {
      expect(
        within(dialog).getByText(
          'Rp300.000 dari Tabungan Jago, kurang Rp150.000 dari dompet harian.',
        ),
      ).toBeTruthy();
    });

    fireEvent.click(
      within(dialog).getByRole('button', { name: 'Tandai dibayar' }),
    );

    await waitFor(() => {
      expect(screen.getByRole('status').textContent).toBe(
        'Pajak motor Rp450.000 tercatat dibayar. Rp150.000 dari BCA Kamu. Jatuh tempo berikutnya Des 2027.',
      );
    });
    expect(screen.queryByText('Pajak motor jatuh tempo bulan ini')).toBeNull();

    // Separate annual goal snooze hides notice until tomorrow
    await db.goals.add({
      id: 'g-pbb',
      household_id: HOUSEHOLD_ID,
      hlc: '000000000000002-00000-00000000000000000000000000000000',
      updated_by: ADMIN_ID,
      deleted_at: null,
      server_seq: 2,
      created_at: '2026-11-25T00:00:00.000Z',
      name: 'PBB rumah',
      kind: 'annual',
      target_amount: '380000',
      target_months: null,
      deadline: '2026-12',
      monthly_contribution: '0',
      opening_amount: '380000',
      sort_order: 2,
    });

    await waitFor(() => {
      expect(screen.getByText('PBB rumah jatuh tempo bulan ini')).toBeTruthy();
    });
    const pbbNotice = screen
      .getByText('PBB rumah jatuh tempo bulan ini')
      .closest('.notice') as HTMLElement;
    expect(pbbNotice.classList.contains('red')).toBe(false);
    fireEvent.click(within(pbbNotice).getByRole('button', { name: 'Belum' }));

    await waitFor(() => {
      expect(screen.queryByText('PBB rumah jatuh tempo bulan ini')).toBeNull();
    });
    expect(document.activeElement?.id).toBe('headline');
    expect(screen.getByRole('status').textContent).toBe(
      'Diingatkan lagi besok. PBB rumah belum dibayar.',
    );
    expect((await db.meta.get('snooze:annual:g-pbb'))?.value).toBe('2026-12-08');
    expect(container).toBeTruthy();
  });

  test('shows weekly summary on Monday, excludes savings-wallet annual expense, includes daily shortfall, and hides on Sudah dibaca, Thursday, or off', async () => {
    await db.wallets.bulkAdd([
      makeWallet('w-bca', 'BCA Kamu', 'bank', '3000000', { sort_order: 0 }),
      makeWallet('w-jago', 'Tabungan Jago', 'savings', '500000', {
        sort_order: 1,
      }),
    ]);
    await db.categories.add({
      id: 'cat-dapur',
      household_id: HOUSEHOLD_ID,
      hlc: '000000000000001-00000-00000000000000000000000000000000',
      updated_by: ADMIN_ID,
      deleted_at: null,
      server_seq: 1,
      created_at: '2026-11-25T00:00:00.000Z',
      name: 'Dapur',
      kind: 'expense',
      parent_id: null,
      icon: null,
      group_kind: 'needs',
      sort_order: 0,
    });
    await db.goals.add({
      id: 'g-stnk-wk',
      household_id: HOUSEHOLD_ID,
      hlc: '000000000000001-00000-00000000000000000000000000000000',
      updated_by: ADMIN_ID,
      deleted_at: null,
      server_seq: 1,
      created_at: '2026-11-25T00:00:00.000Z',
      name: 'Pajak motor',
      kind: 'annual',
      target_amount: '450000',
      target_months: null,
      deadline: '2027-12',
      monthly_contribution: '0',
      opening_amount: '300000',
      sort_order: 1,
    });
    await db.transactions.bulkAdd([
      makeTx('tx-prev-week', {
        occurred_on: '2026-12-02',
        wallet_id: 'w-bca',
        category_id: 'cat-dapur',
        amount: '250000',
        note: 'Belanja pasar',
      }),
      // Savings-wallet annual expense (must NOT count in weekly total)
      makeTx('tx-annual-fund', {
        occurred_on: '2026-12-03',
        wallet_id: 'w-jago',
        category_id: null,
        goal_id: 'g-stnk-wk',
        amount: '300000',
        note: 'Pajak motor',
      }),
      // Daily-wallet annual shortfall (MUST count in weekly total -> 250k + 150k = 400k)
      makeTx('tx-annual-shortfall', {
        occurred_on: '2026-12-03',
        wallet_id: 'w-bca',
        category_id: null,
        goal_id: 'g-stnk-wk',
        amount: '150000',
        note: 'Pajak motor, kekurangan dana',
      }),
    ]);

    // Monday 2026-12-07 -> shows weekly summary for 30 Nov .. 6 Des
    const first = renderHome({ today: '2026-12-07' });
    await waitFor(() => {
      expect(
        screen.getByText('Ringkasan minggu lalu, 30 Nov sampai 6 Des'),
      ).toBeTruthy();
    });
    expect(screen.getByText(/Uang keluar Rp400\.000\./)).toBeTruthy();
    expect(screen.getByText(/Terbesar: Dapur Rp250\.000\./)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Sudah dibaca' }));
    await waitFor(() => {
      expect(
        screen.queryByText('Ringkasan minggu lalu, 30 Nov sampai 6 Des'),
      ).toBeNull();
    });
    expect(document.activeElement?.id).toBe('headline');
    expect(screen.getByRole('status').textContent).toBe(
      'Ringkasan minggu lalu disembunyikan. Muncul lagi Senin depan.',
    );
    expect((await db.meta.get('weekly:read'))?.value).toBe('2026-11-30');
    first.unmount();

    // Clear read mark, test Thursday 2026-12-10 -> hidden
    await db.meta.delete('weekly:read');
    const second = renderHome({ today: '2026-12-10' });
    await waitFor(() => {
      expect(screen.getByText('Dompet harian')).toBeTruthy();
    });
    expect(screen.queryByText(/Ringkasan minggu lalu/)).toBeNull();
    second.unmount();

    // Monday with weekly:on = '0' -> hidden
    await db.meta.put({ key: 'weekly:on', value: '0' });
    renderHome({ today: '2026-12-07' });
    await waitFor(() => {
      expect(screen.getByText('Dompet harian')).toBeTruthy();
    });
    expect(screen.queryByText(/Ringkasan minggu lalu/)).toBeNull();
  });

  test('renders notices in spec order and excludes goal_id expenses from varSpent headline', async () => {
    // Choose payday = 10 -> period 2026-11-10 .. 2026-12-09 (Wednesday 2026-12-09 is BOTH last day AND Mon-Wed!)
    const wedLastDayHousehold = makeHousehold({ payday: 10 });
    await db.wallets.bulkAdd([
      makeWallet('w-bca', 'BCA Kamu', 'bank', '3000000', { sort_order: 0 }),
      makeWallet('w-jago', 'Tabungan Jago', 'savings', '500000', {
        sort_order: 1,
      }),
    ]);
    await db.categories.bulkAdd([
      {
        id: 'cat-dapur',
        household_id: HOUSEHOLD_ID,
        hlc: '000000000000001-00000-00000000000000000000000000000000',
        updated_by: ADMIN_ID,
        deleted_at: null,
        server_seq: 1,
        created_at: '2026-11-10T00:00:00.000Z',
        name: 'Dapur',
        kind: 'expense',
        parent_id: null,
        icon: null,
        group_kind: 'needs',
        sort_order: 0,
      },
      {
        id: 'cat-gaji',
        household_id: HOUSEHOLD_ID,
        hlc: '000000000000001-00000-00000000000000000000000000000000',
        updated_by: ADMIN_ID,
        deleted_at: null,
        server_seq: 1,
        created_at: '2026-11-10T00:00:00.000Z',
        name: 'Gaji',
        kind: 'income',
        parent_id: null,
        icon: null,
        group_kind: null,
        sort_order: 1,
      },
    ]);
    await db.budgets.add({
      id: 'b-dapur',
      household_id: HOUSEHOLD_ID,
      hlc: '000000000000001-00000-00000000000000000000000000000000',
      updated_by: ADMIN_ID,
      deleted_at: null,
      server_seq: 1,
      created_at: '2026-11-10T00:00:00.000Z',
      category_id: 'cat-dapur',
      period_start: '2026-11-10',
      amount: '1500000',
    });
    await db.recurring_rules.add({
      id: 'rule-listrik',
      household_id: HOUSEHOLD_ID,
      hlc: '000000000000001-00000-00000000000000000000000000000000',
      updated_by: ADMIN_ID,
      deleted_at: null,
      server_seq: 1,
      created_at: '2026-11-10T00:00:00.000Z',
      name: 'Listrik',
      amount: '400000',
      day_of_month: 9,
      wallet_id: 'w-bca',
      category_id: null,
      is_subscription: false,
      remaining_count: null,
      loan_principal: null,
      loan_total_count: null,
      sort_order: 0,
    });
    await db.goals.add({
      id: 'g-stnk-ord',
      household_id: HOUSEHOLD_ID,
      hlc: '000000000000001-00000-00000000000000000000000000000000',
      updated_by: ADMIN_ID,
      deleted_at: null,
      server_seq: 1,
      created_at: '2026-11-10T00:00:00.000Z',
      name: 'Pajak motor',
      kind: 'annual',
      target_amount: '450000',
      target_months: null,
      deadline: '2026-12',
      monthly_contribution: '0',
      opening_amount: '300000',
      sort_order: 0,
    });
    await db.transactions.bulkAdd([
      // Unallocated salary -> triggers pending income notice
      makeTx('tx-gaji-ord', {
        kind: 'income',
        occurred_on: '2026-11-10',
        wallet_id: 'w-bca',
        category_id: 'cat-gaji',
        amount: '8000000',
        note: 'Gaji',
      }),
      // Only expense in period is an annual shortfall (goal_id !== null) on 2026-12-03:
      // triggers weekly summary on Wed 2026-12-09 AND must NOT flip hero off "Belum ada uang keluar periode ini."
      makeTx('tx-annual-only', {
        occurred_on: '2026-12-03',
        wallet_id: 'w-bca',
        category_id: null,
        goal_id: 'g-stnk-ord',
        amount: '150000',
        note: 'Pajak motor, kekurangan dana',
      }),
    ]);

    const { container } = renderHome({
      household: wedLastDayHousehold,
      today: '2026-12-09',
    });

    await waitFor(() => {
      expect(screen.getByText('Hari terakhir periode ini')).toBeTruthy();
    });

    expect(screen.getByText('Belum ada uang keluar periode ini.')).toBeTruthy();

    const titles = Array.from(container.querySelectorAll('.notice .nt')).map(
      (el) => el.textContent,
    );
    expect(titles).toEqual([
      'Listrik jatuh tempo hari ini',
      'Pajak motor jatuh tempo bulan ini',
      'Rp1.600.000 belum disisihkan',
      'Ringkasan minggu lalu, 30 Nov sampai 6 Des',
      'Hari terakhir periode ini',
    ]);
  });
});
