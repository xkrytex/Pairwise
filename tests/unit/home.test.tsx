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
import { writeLocal } from '../../src/sync/local-write';
import { createSyncStatusStore, type SyncStatusStore } from '../../src/sync/status';
import type { TransactionRow, WalletRow } from '../../src/sync/tables';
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
  test('renders hero spending for current period only, period day count, and payday/start_day sublines', async () => {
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
      expect(screen.getByText('Uang keluar Rp200.000')).toBeTruthy();
    });

    expect(screen.getByText('Rabu, 9 Des, hari ke-15 dari 30')).toBeTruthy();
    expect(
      screen.getByText('sejak gajian 25 Nov. Gajian berikutnya 25 Des.'),
    ).toBeTruthy();
    expect(screen.getByText('Tersinkron 07.41')).toBeTruthy();

    // 31-day period (25 Dec 2026 -> 24 Jan 2027) and start_day mode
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

    expect(screen.getByText('Jumat, 8 Jan, hari ke-15 dari 31')).toBeTruthy();
    expect(
      screen.getByText(
        'sejak awal periode 25 Des. Awal periode berikutnya 25 Jan.',
      ),
    ).toBeTruthy();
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
