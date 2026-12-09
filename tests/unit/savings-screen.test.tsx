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
import { NavigationProvider, useNavigation } from '../../src/app/navigation';
import { createDatabase, type AppDatabase } from '../../src/db/database';
import type { Household } from '../../src/household/household';
import { createDebt } from '../../src/debts/store';
import { saveAnnual, saveGoal } from '../../src/savings/store';
import { writeLocal } from '../../src/sync/local-write';
import { SheetProvider, ToastProvider } from '../../src/ui/primitives';

const mocks = vi.hoisted(() => ({
  getAppDatabase: vi.fn(),
  notifySyncWrite: vi.fn(),
}));

vi.mock('../../src/auth/session', () => ({
  getAppDatabase: mocks.getAppDatabase,
  notifySyncWrite: mocks.notifySyncWrite,
}));

import { Savings } from '../../src/screens/Savings';

const HOUSEHOLD_ID = '22222222-2222-4222-8222-222222222222';
const ADMIN_ID = 'user-admin';
const PARTNER_ID = 'user-partner';
const TODAY = '2026-12-08';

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

function renderSavings(household: Household = makeHousehold()) {
  function NavProbe() {
    const { state } = useNavigation();
    return (
      <span data-testid="nav-top">
        {state.stack[state.stack.length - 1] ?? state.tab}
      </span>
    );
  }
  return render(
    <NavigationProvider initialTab="save">
      <ToastProvider position="above-nav">
        <SheetProvider>
          <NavProbe />
          <Savings
            household={household}
            currentUserId={ADMIN_ID}
            db={db}
            today={TODAY}
          />
        </SheetProvider>
      </ToastProvider>
    </NavigationProvider>,
  );
}

beforeEach(async () => {
  db = createDatabase(`keuangan-savings-screen-${crypto.randomUUID()}`);
  mocks.getAppDatabase.mockReturnValue(db);
  mocks.notifySyncWrite.mockReset();

  await writeLocal(db, 'wallets', {
    id: 'w-bca',
    household_id: HOUSEHOLD_ID,
    name: 'BCA Kamu',
    kind: 'bank',
    owner_user_id: null,
    currency: 'IDR',
    opening_balance: '5000000',
    reconciled_on: null,
    sort_order: 0,
    deleted_at: null,
    created_at: '2026-11-25T00:00:00.000Z',
  });
  await writeLocal(db, 'wallets', {
    id: 'w-save',
    household_id: HOUSEHOLD_ID,
    name: 'Tabungan Jago',
    kind: 'savings',
    owner_user_id: null,
    currency: 'IDR',
    opening_balance: '0',
    reconciled_on: null,
    sort_order: 1,
    deleted_at: null,
    created_at: '2026-11-25T00:00:01.000Z',
  });
});

afterEach(async () => {
  cleanup();
  db.close();
  await db.delete();
});

describe('Savings screen', () => {
  test('renders empty state when no goals and hides Rencana pelunasan when no debts', async () => {
    renderSavings();

    await waitFor(() => {
      expect(
        screen.getByText(
          'Belum ada tujuan tabungan. Mulai dari dana darurat: target 3 sampai 6 bulan pengeluaran.',
        ),
      ).toBeTruthy();
    });
    expect(screen.getByText('Tidak ada utang atau piutang.')).toBeTruthy();
    expect(
      screen.queryByRole('button', { name: 'Rencana pelunasan' }),
    ).toBeNull();
    expect(screen.queryByText('Dana biaya tahunan')).toBeNull();
  });

  test('renders hero excluding annual goals, emergency and regular goal cards, raise routine button, holding, annual fund, installments, and payoff CTA', async () => {
    await writeLocal(db, 'wallets', {
      id: 'w-hold',
      household_id: HOUSEHOLD_ID,
      name: 'Penampung Rina',
      kind: 'holding',
      owner_user_id: PARTNER_ID,
      currency: 'IDR',
      opening_balance: '4300000',
      reconciled_on: null,
      sort_order: 2,
      deleted_at: null,
      created_at: '2026-11-25T00:00:02.000Z',
    });

    const emergency = await saveGoal(db, HOUSEHOLD_ID, {
      kind: 'emergency',
      name: 'Dana darurat',
      targetMonths: 6,
      targetAmount: 6_000_000n,
      monthlyContribution: 1_000_000n,
    });
    await db.goals.update(emergency.id, { opening_amount: '21200000' });

    const school = await saveGoal(db, HOUSEHOLD_ID, {
      kind: 'regular',
      name: 'Sekolah anak',
      targetAmount: 15_000_000n,
      deadline: '2027-07',
      monthlyContribution: 900_000n,
    });
    await db.goals.update(school.id, { opening_amount: '6500000' });

    await saveAnnual(db, HOUSEHOLD_ID, {
      name: 'Pajak motor',
      amount: 450_000n,
      deadline: '2027-03',
      collected: 150_000n,
    });

    await writeLocal(db, 'recurring_rules', {
      id: 'r-motor',
      household_id: HOUSEHOLD_ID,
      name: 'Cicilan motor',
      amount: '850000',
      day_of_month: 18,
      wallet_id: 'w-bca',
      category_id: null,
      is_subscription: false,
      remaining_count: 14,
      loan_principal: '16000000',
      loan_total_count: 24,
      sort_order: 0,
      deleted_at: null,
      created_at: '2026-11-25T00:00:00.000Z',
    });

    await createDebt(db, HOUSEHOLD_ID, {
      direction: 'owe',
      name: 'Kak Dewi',
      amount: 1_000_000n,
      walletId: 'w-bca',
      promise: null,
      paidBy: ADMIN_ID,
      occurredOn: TODAY,
    });

    renderSavings();

    await waitFor(() => {
      // 21.200.000 + 6.500.000 = 27.700.000 in 2 goals (annual Pajak motor excluded!)
      expect(screen.getByText('Rp27.700.000')).toBeTruthy();
      expect(
        screen.getByText('di 2 tujuan. Periode ini sudah disisihkan Rp0.'),
      ).toBeTruthy();
    });

    expect(screen.getByText('Cukup untuk 3,5 bulan')).toBeTruthy();
    expect(
      screen.getByRole('button', {
        name: 'Setor rutin Rp1.215.000 per gajian',
      }),
    ).toBeTruthy();
    expect(
      screen.getByRole('heading', { name: 'Dana biaya tahunan' }),
    ).toBeTruthy();
    expect(
      screen.getByRole('heading', { name: 'Penampung penghasilan Rina' }),
    ).toBeTruthy();
    expect(screen.getByText('Cicilan motor')).toBeTruthy();
    expect(
      screen.getByText(
        'Sisa 14 kali Rp850.000, lunas Jan 2028. Sisa pokok sekitar Rp10.260.000.',
      ),
    ).toBeTruthy();
    expect(screen.getByText('Utang ke Kak Dewi')).toBeTruthy();

    fireEvent.click(
      screen.getByRole('button', { name: 'Rencana pelunasan' }),
    );
    expect(screen.getByTestId('nav-top').textContent).toBe('payoff');
  });

  test('GoalSheet requires reason on Ambil, blocks over-withdrawal, allows Sisihkan, and GoalEditSheet requires target when deleting goal with balance', async () => {
    const emergency = await saveGoal(db, HOUSEHOLD_ID, {
      kind: 'emergency',
      name: 'Dana darurat',
      targetMonths: 6,
      targetAmount: 6_000_000n,
      monthlyContribution: 1_000_000n,
    });
    await db.goals.update(emergency.id, { opening_amount: '1000000' });
    await saveGoal(db, HOUSEHOLD_ID, {
      kind: 'regular',
      name: 'Sekolah anak',
      targetAmount: 5_000_000n,
      deadline: '2027-07',
      monthlyContribution: 500_000n,
    });

    renderSavings();

    await waitFor(() => {
      expect(screen.getByText('Dana darurat')).toBeTruthy();
    });

    // Open Ambil on Dana darurat
    const ambilButtons = screen.getAllByRole('button', { name: 'Ambil' });
    fireEvent.click(ambilButtons[0]);

    await waitFor(() => {
      expect(
        screen.getByRole('heading', { name: 'Ambil dari Dana darurat' }),
      ).toBeTruthy();
    });

    // Over balance -> error
    const ambilDialog = screen.getByRole('dialog');
    fireEvent.change(within(ambilDialog).getByLabelText('Jumlah'), {
      target: { value: '2jt' },
    });
    fireEvent.click(
      within(ambilDialog).getByRole('button', { name: 'Ambil' }),
    );
    expect(within(ambilDialog).getByRole('alert').textContent).toBe(
      'Lebih besar dari saldo Dana darurat.',
    );

    // Missing reason -> error
    fireEvent.change(within(ambilDialog).getByLabelText('Jumlah'), {
      target: { value: '200rb' },
    });
    fireEvent.click(within(ambilDialog).getByRole('button', { name: 'Ambil' }));
    expect(within(ambilDialog).getByRole('alert').textContent).toBe(
      'Tulis alasannya dulu. Alasan ikut tercatat dan terlihat oleh Rina.',
    );
    fireEvent.click(within(ambilDialog).getByRole('button', { name: 'Batal' }));

    // Sisihkan 500rb into Dana darurat -> balance increases to 1.500.000
    const sisihkanButtons = screen.getAllByRole('button', { name: 'Sisihkan' });
    fireEvent.click(sisihkanButtons[0]);
    await waitFor(() => {
      expect(
        screen.getByRole('heading', { name: 'Sisihkan ke Dana darurat' }),
      ).toBeTruthy();
    });
    const sisihkanDialog = screen.getByRole('dialog');
    fireEvent.change(within(sisihkanDialog).getByLabelText('Jumlah'), {
      target: { value: '500rb' },
    });
    fireEvent.click(
      within(sisihkanDialog).getByRole('button', { name: 'Sisihkan' }),
    );

    await waitFor(() => {
      expect(screen.getByRole('status').textContent).toContain(
        'Rp500.000 masuk ke Dana darurat.',
      );
    });

    // Edit Dana darurat -> Hapus tujuan without picking target -> error
    fireEvent.click(
      screen.getByRole('button', { name: 'Ubah tujuan Dana darurat' }),
    );
    await waitFor(() => {
      expect(
        screen.getByRole('heading', { name: 'Ubah Dana darurat' }),
      ).toBeTruthy();
    });
    fireEvent.click(screen.getByRole('button', { name: 'Hapus tujuan' }));
    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: 'Pindahkan dan hapus' }),
      ).toBeTruthy();
    });
    fireEvent.click(
      screen.getByRole('button', { name: 'Pindahkan dan hapus' }),
    );
    expect(screen.getByRole('alert').textContent).toBe(
      'Pilih tujuan untuk memindahkan saldo.',
    );
  });
});
