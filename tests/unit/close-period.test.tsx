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
import { periodFor } from '../../src/lib/period';
import { closePeriod } from '../../src/plan/store';
import { formatHlc } from '../../src/sync/hlc';
import { writeLocal } from '../../src/sync/local-write';
import type {
  CategoryRow,
  GoalRow,
  RecurringRuleRow,
  WalletRow,
} from '../../src/sync/tables';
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
  type StackScreen,
} from '../../src/app/navigation';
import { ClosePeriod } from '../../src/screens/ClosePeriod';
import { History } from '../../src/screens/History';
import { Wallets } from '../../src/screens/Wallets';

const HOUSEHOLD_ID = '22222222-2222-4222-8222-222222222222';
const ADMIN_ID = 'user-admin';
const PARTNER_ID = 'user-partner';
const NODE_ID = 'a'.repeat(32);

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

function makeWallet(
  id: string,
  name: string,
  kind: WalletRow['kind'],
  openingBalance: string,
  sortOrder = 0,
  overrides: Partial<WalletRow> = {},
): WalletRow {
  return {
    id,
    household_id: HOUSEHOLD_ID,
    hlc: formatHlc({ wallMs: 1_700_000_000_000, counter: 0, nodeId: NODE_ID }),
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
    sort_order: sortOrder,
    ...overrides,
  };
}

function makeCategory(
  id: string,
  name: string,
  kind: CategoryRow['kind'],
  sortOrder: number,
): CategoryRow {
  return {
    id,
    household_id: HOUSEHOLD_ID,
    hlc: formatHlc({ wallMs: 1_700_000_000_000, counter: 0, nodeId: NODE_ID }),
    updated_by: ADMIN_ID,
    deleted_at: null,
    server_seq: 1,
    created_at: '2026-11-25T00:00:00.000Z',
    name,
    kind,
    parent_id: null,
    icon: null,
    group_kind: kind === 'expense' ? 'needs' : null,
    sort_order: sortOrder,
  };
}

function makeGoal(
  id: string,
  name: string,
  kind: GoalRow['kind'],
  overrides: Partial<GoalRow> = {},
): GoalRow {
  return {
    id,
    household_id: HOUSEHOLD_ID,
    hlc: formatHlc({ wallMs: 1_700_000_000_000, counter: 0, nodeId: NODE_ID }),
    updated_by: ADMIN_ID,
    deleted_at: null,
    server_seq: 1,
    created_at: '2026-11-25T00:00:00.000Z',
    name,
    kind,
    target_amount: kind === 'regular' ? '10000000' : null,
    target_months: kind === 'emergency' ? 6 : null,
    deadline: kind === 'regular' ? '2027-07' : null,
    monthly_contribution: '1600000',
    opening_amount: '5000000',
    sort_order: 0,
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
    hlc: formatHlc({ wallMs: 1_700_000_000_000, counter: 0, nodeId: NODE_ID }),
    updated_by: ADMIN_ID,
    deleted_at: null,
    server_seq: 1,
    created_at: '2026-11-25T00:00:00.000Z',
    name,
    amount: '420000',
    day_of_month: 15,
    wallet_id: 'w-bca',
    category_id: 'cat-dapur',
    is_subscription: false,
    remaining_count: null,
    loan_principal: null,
    loan_total_count: null,
    sort_order: 0,
    ...overrides,
  };
}

let db: AppDatabase;

async function seedStandardData(database: AppDatabase) {
  await database.wallets.bulkAdd([
    makeWallet('w-bca', 'BCA', 'bank', '1200000', 0),
    makeWallet('w-tunai', 'Tunai', 'cash', '300000', 1),
    makeWallet('w-sav', 'Tabungan', 'savings', '0', 2),
  ]);
  await database.categories.bulkAdd([
    makeCategory('cat-dapur', 'Dapur', 'expense', 0),
    makeCategory('cat-gaji', 'Gaji', 'income', 1),
    makeCategory('cat-lain', 'Uang tak terduga', 'income', 2),
  ]);
  await database.goals.add(makeGoal('g-darurat', 'Dana darurat', 'emergency'));
  await database.budgets.add({
    id: 'b-dapur',
    household_id: HOUSEHOLD_ID,
    hlc: formatHlc({ wallMs: 1_700_000_000_000, counter: 0, nodeId: NODE_ID }),
    updated_by: ADMIN_ID,
    deleted_at: null,
    server_seq: 1,
    created_at: '2026-11-25T00:00:00.000Z',
    category_id: 'cat-dapur',
    period_start: '2026-11-25',
    amount: '1500000',
  });
}

function setClock(isoDate: string) {
  vi.setSystemTime(new Date(`${isoDate}T03:00:00.000Z`));
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  db = createDatabase(`keuangan-close-test-${crypto.randomUUID()}`);
  mocks.getAppDatabase.mockReturnValue(db);
  mocks.notifySyncWrite.mockReset();
  window.localStorage.clear();
  window.history.replaceState(null, '');
  document.title = 'Pairwise';
});

afterEach(async () => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  window.localStorage.clear();
  window.history.replaceState(null, '');
  db.close();
  await db.delete();
});

describe('Task 10: ClosePeriod and early salary', () => {
  test('navigation supports stack screen "close" with title "Tutup bulan", holds pendingEarlySalary in memory only, and clears it when leaving close', () => {
    const closeScreen: StackScreen = 'close';
    expect(closeScreen).toBe('close');

    function NavHarness() {
      const {
        state,
        params,
        pendingEarlySalary,
        setPendingEarlySalary,
        push,
        back,
        goTab,
      } = useNavigation();

      return (
        <div>
          <div data-testid="nav">
            {`${state.tab}:${state.stack.join(',')}:${params.early ?? ''}:${pendingEarlySalary ? pendingEarlySalary.amount.toString() : 'none'}`}
          </div>
          <button
            type="button"
            onClick={() => {
              setPendingEarlySalary({
                amount: 8_000_000n,
                walletId: 'w-bca',
                categoryId: 'cat-gaji',
                note: null,
                paidBy: ADMIN_ID,
              });
              push('close', { early: '1' });
            }}
          >
            StartEarly
          </button>
          <button type="button" onClick={back}>
            Back
          </button>
          <button type="button" onClick={() => goTab('plan')}>
            Plan
          </button>
        </div>
      );
    }

    render(
      <NavigationProvider>
        <NavHarness />
      </NavigationProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'StartEarly' }));
    expect(screen.getByTestId('nav').textContent).toBe('home:close:1:8000000');
    expect(document.title).toBe('Tutup bulan · Pairwise');
    expect(window.localStorage.length).toBe(0);

    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(screen.getByTestId('nav').textContent).toBe('home:::none');

    fireEvent.click(screen.getByRole('button', { name: 'StartEarly' }));
    expect(screen.getByTestId('nav').textContent).toBe('home:close:1:8000000');

    fireEvent.click(screen.getByRole('button', { name: 'Plan' }));
    expect(screen.getByTestId('nav').textContent).toBe('plan:::none');
  });

  test('24 Dec normal close: last-day notice -> ClosePeriod -> pay bill + reconcile -> move leftover -> toast & notice gone', async () => {
    setClock('2026-12-24');
    await seedStandardData(db);
    await db.wallets.update('w-tunai', { reconciled_on: '2026-12-10' });
    await db.recurring_rules.add(makeRule('r-listrik', 'Listrik'));

    const household = makeHousehold();
    render(
      <AppShell
        household={household}
        currentUserId={ADMIN_ID}
        onHouseholdUpdated={() => {}}
        onSignedOut={() => {}}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText('Hari terakhir periode ini')).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Tutup bulan' }));

    await waitFor(() => {
      expect(
        screen.getByText('Tutup periode 25 Nov sampai 24 Des'),
      ).toBeTruthy();
    });
    expect(
      screen.getByRole('heading', { name: 'Tutup bulan' }),
    ).toBeTruthy();
    expect(
      screen.getByText(
        'Gajian 25 Des. Selesaikan langkah ini sebelum gaji dicatat.',
      ),
    ).toBeTruthy();
    expect(
      screen.getByText(
        'Rencana kategori, tagihan, dan langganan disalin ke 25 Des sampai 24 Jan. Ubah di Rencana kalau perlu.',
      ),
    ).toBeTruthy();
    expect(screen.getByText('Listrik')).toBeTruthy();
    expect(screen.getByText('Sudah dicocokkan')).toBeTruthy();
    expect(screen.getByText('Belum dicocokkan')).toBeTruthy();
    expect(screen.getByText('Rp1.500.000')).toBeTruthy();

    // Pay unpaid bill from Step 1
    fireEvent.click(screen.getByRole('button', { name: 'Tandai dibayar' }));
    let dialog = screen.getByRole('dialog');
    await waitFor(() => {
      expect(
        within(dialog).getByRole('heading', { name: 'Bayar Listrik' }),
      ).toBeTruthy();
    });
    fireEvent.click(
      within(dialog).getByRole('button', { name: 'Tandai dibayar' }),
    );
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    await waitFor(() => {
      expect(screen.getByText('Semua tagihan sudah dibayar.')).toBeTruthy();
    });

    // Reconcile BCA from Step 2 (1.200.000 - 420.000 Listrik = 780.000)
    fireEvent.click(screen.getByRole('button', { name: 'Cocokkan BCA' }));
    dialog = screen.getByRole('dialog');
    await waitFor(() => {
      expect(
        within(dialog)
          .getByRole('button', { name: 'BCA' })
          .getAttribute('aria-pressed'),
      ).toBe('true');
    });
    fireEvent.change(within(dialog).getByLabelText('Saldo sebenarnya'), {
      target: { value: '780rb' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Simpan' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: 'Cocokkan BCA' })).toBeNull();
    });

    // Remaining daily total: 780.000 (BCA) + 300.000 (Tunai) = 1.080.000
    expect(screen.getByText('Rp1.080.000')).toBeTruthy();
    const moveRadio = screen.getByLabelText(
      /Pindah ke Dana darurat/,
    ) as HTMLInputElement;
    expect(moveRadio.checked).toBe(true);

    fireEvent.click(
      screen.getByRole('button', { name: 'Tutup dan mulai periode baru' }),
    );

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Pairwise' })).toBeTruthy();
    });
    expect(screen.getByRole('status').textContent).toBe(
      'Periode 25 Des sampai 24 Jan dimulai. Sisa Rp1.080.000 pindah ke Dana darurat. Catat gaji saat sudah masuk.',
    );
    expect(screen.queryByText('Hari terakhir periode ini')).toBeNull();

    const closes = await db.period_closes.toArray();
    expect(closes).toHaveLength(1);
    expect(closes[0]).toMatchObject({
      period_start: '2026-12-25',
      leftover_moved: '1080000',
    });
  });

  test('24 Dec normal close respects "Biarkan di dompet" radio choice', async () => {
    setClock('2026-12-24');
    await seedStandardData(db);

    render(
      <ToastProvider position="above-nav">
        <NavigationProvider>
          <SheetProvider>
            <div id="app-root" className="app">
              <main className="view">
                <ClosePeriod
                  early={false}
                  household={makeHousehold()}
                  currentUserId={ADMIN_ID}
                  db={db}
                  today="2026-12-24"
                />
              </main>
            </div>
          </SheetProvider>
        </NavigationProvider>
      </ToastProvider>,
    );

    await waitFor(() => {
      expect(
        screen.getByText('Tutup periode 25 Nov sampai 24 Des'),
      ).toBeTruthy();
    });

    fireEvent.click(screen.getByLabelText(/Biarkan di dompet/));
    fireEvent.click(
      screen.getByRole('button', { name: 'Tutup dan mulai periode baru' }),
    );

    await waitFor(() => {
      expect(screen.getByRole('status').textContent).toBe(
        'Periode 25 Des sampai 24 Jan dimulai. Catat gaji saat sudah masuk.',
      );
    });

    const closes = await db.period_closes.toArray();
    expect(closes[0]).toMatchObject({
      period_start: '2026-12-25',
      leftover_moved: '0',
      goal_id: null,
    });
    expect(await db.transactions.count()).toBe(0);
  });

  test('22 Dec early salary -> "Ya" -> early ClosePeriod -> records period 22 Dec-24 Jan, leftover on 21 Dec, salary once on 22 Dec, and opens AllocSheet', async () => {
    setClock('2026-12-22');
    await seedStandardData(db);

    const household = makeHousehold();
    render(
      <AppShell
        household={household}
        currentUserId={ADMIN_ID}
        onHouseholdUpdated={() => {}}
        onSignedOut={() => {}}
      />,
    );

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Pairwise' })).toBeTruthy();
    });

    // Record 8jt Gaji via Catat
    fireEvent.click(screen.getByRole('button', { name: 'Catat' }));
    let dialog = screen.getByRole('dialog');
    await waitFor(() => {
      expect(
        within(dialog).getByRole('button', { name: 'Uang masuk' }),
      ).toBeTruthy();
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Uang masuk' }));
    await waitFor(() => {
      expect(within(dialog).getByRole('button', { name: 'Gaji' })).toBeTruthy();
    });
    fireEvent.change(within(dialog).getByLabelText('Jumlah'), {
      target: { value: '8jt' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Gaji' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'BCA' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Simpan' }));

    // EarlySalarySheet opens without saving tx yet
    await waitFor(() => {
      expect(
        within(screen.getByRole('dialog')).getByRole('heading', {
          name: 'Gaji ini untuk periode baru?',
        }),
      ).toBeTruthy();
    });
    dialog = screen.getByRole('dialog');
    expect(
      within(dialog).getByText(
        'Gajian biasanya 25 Des, 3 hari lagi. Kalau gaji Rp8.000.000 ini untuk bulan depan, periode sekarang ditutup dulu dan periode baru dimulai hari ini.',
      ),
    ).toBeTruthy();
    const yesBtn = within(dialog).getByRole('button', {
      name: 'Ya, mulai periode baru hari ini',
    });
    expect(yesBtn.hasAttribute('data-autofocus')).toBe(true);
    expect(document.activeElement).toBe(yesBtn);
    expect(await db.transactions.count()).toBe(0);
    expect(await db.period_closes.count()).toBe(0);

    // Confirm "Ya" -> closes sheet and goes to ClosePeriod in early mode
    fireEvent.click(yesBtn);

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(
        screen.getByText(
          'Gaji Rp8.000.000 sudah masuk hari ini. Selesaikan langkah ini dulu, lalu gaji dicatat di periode baru.',
        ),
      ).toBeTruthy();
    });
    expect(
      screen.getByRole('heading', { name: 'Tutup bulan' }),
    ).toBeTruthy();
    expect(
      screen.getByText(
        'Rencana kategori, tagihan, dan langganan disalin ke 22 Des sampai 24 Jan. Ubah di Rencana kalau perlu.',
      ),
    ).toBeTruthy();
    expect(await db.transactions.count()).toBe(0);

    // Close and record salary
    fireEvent.click(
      screen.getByRole('button', { name: 'Tutup, lalu catat gaji' }),
    );

    await waitFor(() => {
      const allocDialog = screen.getByRole('dialog');
      expect(
        within(allocDialog).getByRole('heading', {
          name: 'Sisihkan ke tabungan',
        }),
      ).toBeTruthy();
      expect(
        within(allocDialog).getByRole('button', {
          name: 'Sisihkan Rp1.600.000',
        }),
      ).toBeTruthy();
    });

    expect(screen.getByRole('status').textContent).toBe(
      'Periode 22 Des sampai 24 Jan dimulai. Sisa Rp1.500.000 pindah ke Dana darurat. Gaji Rp8.000.000 tercatat.',
    );
    expect(document.activeElement).toBe(
      within(screen.getByRole('dialog')).getByRole('button', {
        name: 'Sisihkan Rp1.600.000',
      }),
    );

    // Dismiss AllocSheet and check Beranda period
    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', {
        name: 'Nanti saja',
      }),
    );
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(screen.getByText(/Selasa, 22 Des, hari ke-1 dari 34/)).toBeTruthy();
    expect(screen.queryByText('Gaji biasanya masuk hari ini')).toBeNull();

    // Check DB: 1 period_close on 22 Dec, 2 leftover transfers on 21 Dec, 1 salary tx on 22 Dec
    const closes = await db.period_closes.toArray();
    expect(closes).toHaveLength(1);
    expect(closes[0].period_start).toBe('2026-12-22');

    const txs = await db.transactions.toArray();
    const salaries = txs.filter((tx) => tx.kind === 'income');
    expect(salaries).toHaveLength(1);
    expect(salaries[0]).toMatchObject({
      occurred_on: '2026-12-22',
      amount: '8000000',
      wallet_id: 'w-bca',
      category_id: 'cat-gaji',
    });

    const leftovers = txs.filter((tx) => tx.kind === 'transfer');
    expect(leftovers).toHaveLength(2);
    expect(leftovers.every((tx) => tx.occurred_on === '2026-12-21')).toBe(true);
  });

  test('22 Dec early salary -> "Bukan, ini uang periode sekarang" saves salary in current period without period_closes and opens AllocSheet', async () => {
    setClock('2026-12-22');
    await seedStandardData(db);

    render(
      <AppShell
        household={makeHousehold()}
        currentUserId={ADMIN_ID}
        onHouseholdUpdated={() => {}}
        onSignedOut={() => {}}
      />,
    );

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Pairwise' })).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Catat' }));
    const catatDialog = screen.getByRole('dialog');
    await waitFor(() => {
      expect(
        within(catatDialog).getByRole('button', { name: 'Uang masuk' }),
      ).toBeTruthy();
    });
    fireEvent.click(
      within(catatDialog).getByRole('button', { name: 'Uang masuk' }),
    );
    await waitFor(() => {
      expect(
        within(catatDialog).getByRole('button', { name: 'Gaji' }),
      ).toBeTruthy();
    });
    fireEvent.change(within(catatDialog).getByLabelText('Jumlah'), {
      target: { value: '8jt' },
    });
    fireEvent.click(within(catatDialog).getByRole('button', { name: 'Gaji' }));
    fireEvent.click(within(catatDialog).getByRole('button', { name: 'Simpan' }));

    await waitFor(() => {
      expect(
        within(screen.getByRole('dialog')).getByRole('heading', {
          name: 'Gaji ini untuk periode baru?',
        }),
      ).toBeTruthy();
    });

    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', {
        name: 'Bukan, ini uang periode sekarang',
      }),
    );

    await waitFor(() => {
      expect(
        within(screen.getByRole('dialog')).getByRole('heading', {
          name: 'Sisihkan ke tabungan',
        }),
      ).toBeTruthy();
    });

    expect(await db.period_closes.count()).toBe(0);
    const txs = await db.transactions.toArray();
    expect(txs).toHaveLength(1);
    expect(txs[0]).toMatchObject({
      kind: 'income',
      occurred_on: '2026-12-22',
      amount: '8000000',
    });
  });

  test('19 Dec (outside 1-5 day window) saves Gaji directly to AllocSheet without EarlySalarySheet', async () => {
    setClock('2026-12-19');
    await seedStandardData(db);

    render(
      <AppShell
        household={makeHousehold()}
        currentUserId={ADMIN_ID}
        onHouseholdUpdated={() => {}}
        onSignedOut={() => {}}
      />,
    );

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Pairwise' })).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Catat' }));
    const catatDialog = screen.getByRole('dialog');
    await waitFor(() => {
      expect(
        within(catatDialog).getByRole('button', { name: 'Uang masuk' }),
      ).toBeTruthy();
    });
    fireEvent.click(
      within(catatDialog).getByRole('button', { name: 'Uang masuk' }),
    );
    await waitFor(() => {
      expect(
        within(catatDialog).getByRole('button', { name: 'Gaji' }),
      ).toBeTruthy();
    });
    fireEvent.change(within(catatDialog).getByLabelText('Jumlah'), {
      target: { value: '8jt' },
    });
    fireEvent.click(within(catatDialog).getByRole('button', { name: 'Gaji' }));
    fireEvent.click(within(catatDialog).getByRole('button', { name: 'Simpan' }));

    await waitFor(() => {
      expect(
        within(screen.getByRole('dialog')).getByRole('heading', {
          name: 'Sisihkan ke tabungan',
        }),
      ).toBeTruthy();
    });
    expect(
      screen.queryByRole('heading', { name: 'Gaji ini untuk periode baru?' }),
    ).toBeNull();
    expect(await db.transactions.count()).toBe(1);
  });

  test('abandoning early ClosePeriod drops pending salary and Beranda shows salary reminder on 25 Dec', async () => {
    setClock('2026-12-22');
    await seedStandardData(db);

    const firstMount = render(
      <AppShell
        household={makeHousehold()}
        currentUserId={ADMIN_ID}
        onHouseholdUpdated={() => {}}
        onSignedOut={() => {}}
      />,
    );

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Pairwise' })).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Catat' }));
    const catatDialog = screen.getByRole('dialog');
    await waitFor(() => {
      expect(
        within(catatDialog).getByRole('button', { name: 'Uang masuk' }),
      ).toBeTruthy();
    });
    fireEvent.click(
      within(catatDialog).getByRole('button', { name: 'Uang masuk' }),
    );
    await waitFor(() => {
      expect(
        within(catatDialog).getByRole('button', { name: 'Gaji' }),
      ).toBeTruthy();
    });
    fireEvent.change(within(catatDialog).getByLabelText('Jumlah'), {
      target: { value: '8jt' },
    });
    fireEvent.click(within(catatDialog).getByRole('button', { name: 'Gaji' }));
    fireEvent.click(within(catatDialog).getByRole('button', { name: 'Simpan' }));

    await waitFor(() => {
      expect(
        within(screen.getByRole('dialog')).getByRole('button', {
          name: 'Ya, mulai periode baru hari ini',
        }),
      ).toBeTruthy();
    });
    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', {
        name: 'Ya, mulai periode baru hari ini',
      }),
    );

    await waitFor(() => {
      expect(
        screen.getByRole('heading', { name: 'Tutup bulan' }),
      ).toBeTruthy();
    });

    // Simulate closing app before submitting Tutup bulan
    firstMount.unmount();
    cleanup();

    expect(window.localStorage.length).toBe(0);
    expect(await db.transactions.count()).toBe(0);
    expect(await db.period_closes.count()).toBe(0);

    // Reopen app on payday (25 Dec)
    setClock('2026-12-25');
    render(
      <AppShell
        household={makeHousehold()}
        currentUserId={ADMIN_ID}
        onHouseholdUpdated={() => {}}
        onSignedOut={() => {}}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText('Gaji biasanya masuk hari ini')).toBeTruthy();
    });
  });

  test('History shows "25 Nov sampai 21 Des" for Periode sebelumnya after early close on 22 Dec, and Wallets uses resolved period start for reconciled_on', async () => {
    setClock('2026-12-22');
    await seedStandardData(db);
    await db.wallets.update('w-bca', { reconciled_on: '2026-12-21' });
    await db.wallets.update('w-tunai', { reconciled_on: '2026-12-22' });

    await writeLocal(db, 'period_closes', {
      id: 'pc-early-dec',
      household_id: HOUSEHOLD_ID,
      period_start: '2026-12-22',
      leftover_moved: '0',
      goal_id: null,
      deleted_at: null,
      created_at: '2026-12-22T01:00:00.000Z',
    });

    await writeLocal(db, 'transactions', {
      id: 'tx-nov-dec',
      household_id: HOUSEHOLD_ID,
      kind: 'expense',
      occurred_on: '2026-12-10',
      wallet_id: 'w-bca',
      to_wallet_id: null,
      amount: '75000',
      category_id: 'cat-dapur',
      paid_by: ADMIN_ID,
      note: 'Belanja Desember',
      tags: [],
      parent_id: null,
      splits: null,
      goal_id: null,
      rule_id: null,
      deleted_at: null,
      created_at: '2026-12-10T02:00:00.000Z',
    });

    await writeLocal(db, 'transactions', {
      id: 'tx-early-gaji',
      household_id: HOUSEHOLD_ID,
      kind: 'income',
      occurred_on: '2026-12-22',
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
      created_at: '2026-12-22T02:00:00.000Z',
    });

    const historyRender = render(
      <ToastProvider position="above-nav">
        <NavigationProvider>
          <SheetProvider>
            <div id="app-root" className="app">
              <main className="view">
                <History
                  household={makeHousehold()}
                  currentUserId={ADMIN_ID}
                  db={db}
                  today="2026-12-26"
                />
              </main>
            </div>
          </SheetProvider>
        </NavigationProvider>
      </ToastProvider>,
    );

    await waitFor(() => {
      expect(
        screen.getByText('dari 0 catatan, 22 Des sampai hari ini.'),
      ).toBeTruthy();
    });
    expect(screen.getByText('+Rp8.000.000')).toBeTruthy();
    expect(screen.queryByText('Belanja Desember')).toBeNull();

    fireEvent.click(
      screen.getByRole('button', { name: 'Periode sebelumnya' }),
    );

    await waitFor(() => {
      expect(screen.getByText('25 Nov sampai 21 Des')).toBeTruthy();
    });
    expect(screen.getByText('Belanja Desember')).toBeTruthy();

    historyRender.unmount();
    cleanup();

    // Wallets on 26 Dec with early close on 22 Dec: 21 Dec is unreconciled, 22 Dec IS reconciled in current period
    render(
      <ToastProvider position="above-nav">
        <NavigationProvider>
          <SheetProvider>
            <div id="app-root" className="app">
              <main className="view">
                <Wallets
                  household={makeHousehold()}
                  currentUserId={ADMIN_ID}
                  db={db}
                  today="2026-12-26"
                />
              </main>
            </div>
          </SheetProvider>
        </NavigationProvider>
      </ToastProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText('Belum dicocokkan periode ini')).toBeTruthy();
      expect(screen.getByText('Dicocokkan 22 Des')).toBeTruthy();
    });
  });

  test('ClosePeriod early mode -> push("settings") -> back() preserves pendingEarlySalary and early submit flow', async () => {
    setClock('2026-12-22');
    await seedStandardData(db);

    function NavFromCloseHarness() {
      const { push, back } = useNavigation();
      return (
        <div>
          <button type="button" onClick={() => push('settings')}>
            Buka Atur Uji
          </button>
          <button type="button" onClick={back}>
            Kembali Uji
          </button>
          <AppShell
            household={makeHousehold()}
            currentUserId={ADMIN_ID}
            onHouseholdUpdated={() => {}}
            onSignedOut={() => {}}
          />
        </div>
      );
    }

    render(
      <NavigationProvider>
        <NavFromCloseHarness />
      </NavigationProvider>,
    );

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Pairwise' })).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Catat' }));
    const catatDialog = screen.getByRole('dialog');
    await waitFor(() => {
      expect(
        within(catatDialog).getByRole('button', { name: 'Uang masuk' }),
      ).toBeTruthy();
    });
    fireEvent.click(
      within(catatDialog).getByRole('button', { name: 'Uang masuk' }),
    );
    await waitFor(() => {
      expect(
        within(catatDialog).getByRole('button', { name: 'Gaji' }),
      ).toBeTruthy();
    });
    fireEvent.change(within(catatDialog).getByLabelText('Jumlah'), {
      target: { value: '8jt' },
    });
    fireEvent.click(within(catatDialog).getByRole('button', { name: 'Gaji' }));
    fireEvent.click(within(catatDialog).getByRole('button', { name: 'Simpan' }));

    await waitFor(() => {
      expect(
        within(screen.getByRole('dialog')).getByRole('button', {
          name: 'Ya, mulai periode baru hari ini',
        }),
      ).toBeTruthy();
    });
    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', {
        name: 'Ya, mulai periode baru hari ini',
      }),
    );

    await waitFor(() => {
      expect(
        screen.getByText(
          'Gaji Rp8.000.000 sudah masuk hari ini. Selesaikan langkah ini dulu, lalu gaji dicatat di periode baru.',
        ),
      ).toBeTruthy();
    });

    // Push settings on top of close, then return via Back: early salary mode MUST remain active
    fireEvent.click(screen.getByRole('button', { name: 'Buka Atur Uji' }));
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Atur' })).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Kembali Uji' }));
    await waitFor(() => {
      expect(
        screen.getByText(
          'Gaji Rp8.000.000 sudah masuk hari ini. Selesaikan langkah ini dulu, lalu gaji dicatat di periode baru.',
        ),
      ).toBeTruthy();
    });
    expect(
      screen.getByRole('button', { name: 'Tutup, lalu catat gaji' }),
    ).toBeTruthy();

    fireEvent.click(
      screen.getByRole('button', { name: 'Tutup, lalu catat gaji' }),
    );

    await waitFor(() => {
      expect(
        within(screen.getByRole('dialog')).getByRole('heading', {
          name: 'Sisihkan ke tabungan',
        }),
      ).toBeTruthy();
    });
    expect(screen.getByRole('status').textContent).toContain(
      'Gaji Rp8.000.000 tercatat.',
    );
    expect(
      await db.transactions.filter((tx) => tx.kind === 'income').count(),
    ).toBe(1);
  });

  test('recording Gaji on last day after normal close does not prompt EarlySalarySheet', async () => {
    setClock('2026-12-24');
    await seedStandardData(db);
    await writeLocal(db, 'period_closes', {
      id: 'pc-normal-dec25',
      household_id: HOUSEHOLD_ID,
      period_start: '2026-12-25',
      leftover_moved: '0',
      goal_id: null,
      deleted_at: null,
      created_at: '2026-12-24T01:00:00.000Z',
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
      expect(screen.getByRole('heading', { name: 'Pairwise' })).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Catat' }));
    const catatDialog = screen.getByRole('dialog');
    await waitFor(() => {
      expect(
        within(catatDialog).getByRole('button', { name: 'Uang masuk' }),
      ).toBeTruthy();
    });
    fireEvent.click(
      within(catatDialog).getByRole('button', { name: 'Uang masuk' }),
    );
    await waitFor(() => {
      expect(
        within(catatDialog).getByRole('button', { name: 'Gaji' }),
      ).toBeTruthy();
    });
    fireEvent.change(within(catatDialog).getByLabelText('Jumlah'), {
      target: { value: '8jt' },
    });
    fireEvent.click(within(catatDialog).getByRole('button', { name: 'Gaji' }));
    fireEvent.click(within(catatDialog).getByRole('button', { name: 'Simpan' }));

    await waitFor(() => {
      expect(
        within(screen.getByRole('dialog')).getByRole('heading', {
          name: 'Sisihkan ke tabungan',
        }),
      ).toBeTruthy();
    });
    expect(
      screen.queryByRole('heading', { name: 'Gaji ini untuk periode baru?' }),
    ).toBeNull();
    expect(await db.transactions.count()).toBe(1);
    expect(await db.period_closes.count()).toBe(1);
  });

  test('closePeriod rolls back leftover transfers, period_closes, and outbox atomically if earlySalary write fails', async () => {
    await seedStandardData(db);
    await db.outbox.clear();
    mocks.notifySyncWrite.mockReset();

    const originalAdd = db.outbox.add.bind(db.outbox);
    let txOutboxCalls = 0;
    vi.spyOn(db.outbox, 'add').mockImplementation((item) => {
      if (item.table === 'transactions') {
        txOutboxCalls += 1;
        if (txOutboxCalls === 3) {
          return Dexie.Promise.reject(new Error('salary write failed'));
        }
      }
      return originalAdd(item);
    });

    const period = periodFor(25, '2026-12-22');
    await expect(
      closePeriod(db, HOUSEHOLD_ID, {
        period,
        today: '2026-12-22',
        early: true,
        moveLeftover: true,
        paidBy: ADMIN_ID,
        monthlyContribution: 1_600_000n,
        earlySalary: {
          amount: 8_000_000n,
          walletId: 'w-bca',
          categoryId: 'cat-gaji',
          note: null,
          paidBy: ADMIN_ID,
        },
      }),
    ).rejects.toThrow('salary write failed');

    expect(await db.transactions.count()).toBe(0);
    expect(await db.period_closes.count()).toBe(0);
    expect(await db.outbox.count()).toBe(0);
    expect(mocks.notifySyncWrite).not.toHaveBeenCalled();
  });

  test('early-mode ClosePeriod dates bill payment and reconciliation on addDays(today, -1) inside closing period', async () => {
    await seedStandardData(db);
    await writeLocal(db, 'recurring_rules', {
      id: 'rule-listrik',
      household_id: HOUSEHOLD_ID,
      name: 'Listrik',
      amount: '350000',
      day_of_month: 10,
      wallet_id: 'w-bca',
      category_id: 'cat-dapur',
      is_subscription: false,
      remaining_count: null,
      sort_order: 0,
      deleted_at: null,
      created_at: '2026-11-25T00:00:00.000Z',
    });

    function EarlyCloseHarness() {
      const { setPendingEarlySalary } = useNavigation();
      return (
        <>
          <button
            type="button"
            onClick={() =>
              setPendingEarlySalary({
                amount: 8_000_000n,
                walletId: 'w-bca',
                categoryId: 'cat-gaji',
                note: 'Gaji awal',
                paidBy: ADMIN_ID,
              })
            }
          >
            Set Early
          </button>
          <ClosePeriod
            household={makeHousehold()}
            currentUserId={ADMIN_ID}
            early
            db={db}
            today="2026-12-22"
          />
        </>
      );
    }

    render(
      <ToastProvider position="above-nav">
        <NavigationProvider>
          <SheetProvider>
            <div id="app-root" className="app">
              <main className="view">
                <EarlyCloseHarness />
              </main>
            </div>
          </SheetProvider>
        </NavigationProvider>
      </ToastProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Set Early' }));
    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: 'Tandai dibayar' }),
      ).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Tandai dibayar' }));
    const payDialog = screen.getByRole('dialog');
    await waitFor(() => {
      expect(
        within(payDialog).getByRole('button', { name: 'Tandai dibayar' }),
      ).toBeTruthy();
    });
    fireEvent.click(
      within(payDialog).getByRole('button', { name: 'Tandai dibayar' }),
    );
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });

    const billTx = (await db.transactions.toArray()).find(
      (t) => t.rule_id === 'rule-listrik',
    );
    expect(billTx?.occurred_on).toBe('2026-12-21');

    fireEvent.click(screen.getByRole('button', { name: 'Cocokkan BCA' }));
    const recDialog = screen.getByRole('dialog');
    await waitFor(() => {
      expect(
        within(recDialog).getByLabelText('Saldo sebenarnya'),
      ).toBeTruthy();
    });
    fireEvent.change(within(recDialog).getByLabelText('Saldo sebenarnya'), {
      target: { value: '850.000' },
    });
    fireEvent.click(within(recDialog).getByRole('button', { name: 'Simpan' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });

    const bcaAfter = await db.wallets.get('w-bca');
    expect(bcaAfter?.reconciled_on).toBe('2026-12-21');
  });
});
