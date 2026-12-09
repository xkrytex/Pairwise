import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { useEffect } from 'react';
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

import { Payoff } from '../../src/screens/Payoff';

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

const NOW_ISO = '2026-12-08T00:00:00.000Z';

async function seedWallets() {
  await writeLocal(db, 'wallets', {
    id: 'w-bca',
    household_id: HOUSEHOLD_ID,
    name: 'BCA Kamu',
    kind: 'bank',
    owner_user_id: ADMIN_ID,
    currency: 'IDR',
    opening_balance: '5000000',
    reconciled_on: null,
    sort_order: 1,
    created_at: NOW_ISO,
    deleted_at: null,
  });
}

async function seedReferenceDebts() {
  await seedWallets();
  await writeLocal(db, 'recurring_rules', {
    id: 'rule-motor',
    household_id: HOUSEHOLD_ID,
    name: 'Cicilan motor',
    amount: '850000',
    category_id: null,
    wallet_id: 'w-bca',
    day_of_month: 18,
    is_subscription: false,
    remaining_count: 14,
    loan_principal: '16000000',
    loan_total_count: 24,
    sort_order: 1,
    created_at: NOW_ISO,
    deleted_at: null,
  });
  await writeLocal(db, 'recurring_rules', {
    id: 'rule-hp',
    household_id: HOUSEHOLD_ID,
    name: 'Cicilan HP',
    amount: '450000',
    category_id: null,
    wallet_id: 'w-bca',
    day_of_month: 20,
    is_subscription: false,
    remaining_count: 5,
    loan_principal: '4500000',
    loan_total_count: 12,
    sort_order: 2,
    created_at: NOW_ISO,
    deleted_at: null,
  });
  await createDebt(db, HOUSEHOLD_ID, {
    name: 'Kak Dewi',
    direction: 'owe',
    amount: 1_000_000n,
    walletId: 'w-bca',
    promise: null,
    paidBy: ADMIN_ID,
    occurredOn: TODAY,
  });
}

function renderPayoff(household: Household = makeHousehold()) {
  function NavProbe() {
    const { state, push } = useNavigation();
    useEffect(() => {
      push('payoff');
    }, [push]);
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
          <Payoff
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

describe('Payoff screen', () => {
  beforeEach(() => {
    db = createDatabase(
      `payoff-screen-test-${Date.now()}-${Math.random().toString(16).slice(2)}`,
    );
    mocks.getAppDatabase.mockReturnValue(db);
    mocks.notifySyncWrite.mockReset();
  });

  afterEach(async () => {
    cleanup();
    db.close();
    await db.delete();
  });

  test('renders exact reference payoff numbers with default Rp500.000 extra', async () => {
    await seedReferenceDebts();
    const { container } = renderPayoff();

    await waitFor(() => {
      expect(screen.getByText('Bebas utang Agu 2027.')).toBeTruthy();
    });

    expect(
      screen.getByText('Dengan cicilan sekarang ditambah Rp500.000 per bulan.'),
    ).toBeTruthy();

    const rateHeading = screen.getByRole('heading', {
      level: 3,
      name: 'Bunga tertinggi dulu',
    });
    const rateCard = rateHeading.closest('section');
    expect(rateCard).not.toBeNull();
    const rateScope = within(rateCard as HTMLElement);
    expect(rateScope.getByText('Lunas Agu 2027')).toBeTruthy();
    expect(
      rateScope.getByText('Total bunga dan biaya Rp1.127.000'),
    ).toBeTruthy();
    const rateItems = rateScope
      .getAllByRole('listitem')
      .map((item) => item.textContent?.trim());
    expect(rateItems).toEqual([
      'Cicilan HP, Feb 2027',
      'Cicilan motor, Jul 2027',
      'Utang ke Kak Dewi, Agu 2027',
    ]);

    const smallHeading = screen.getByRole('heading', {
      level: 3,
      name: 'Utang terkecil dulu',
    });
    const smallCard = smallHeading.closest('section');
    expect(smallCard).not.toBeNull();
    expect(
      within(smallCard as HTMLElement).getByText(
        'Total bunga dan biaya Rp1.290.000',
      ),
    ).toBeTruthy();

    expect(
      screen.getByText(
        'Bunga tertinggi dulu lebih murah Rp164.000. Utang terkecil dulu terasa lebih cepat karena satu utang cepat hilang, tetapi bunganya lebih mahal.',
      ),
    ).toBeTruthy();

    expect(
      screen.getByRole('button', { name: 'Rp500.000' }).getAttribute('aria-pressed'),
    ).toBe('true');

    // Comparison container uses .cmp grid class with responsive 2-column CSS rule at >= 34rem
    const cmp = container.querySelector('.cmp');
    expect(cmp).not.toBeNull();
    expect(cmp?.contains(rateCard)).toBe(true);
    expect(cmp?.contains(smallCard)).toBe(true);

    const css = readFileSync(
      resolve(process.cwd(), 'src/ui/theme.css'),
      'utf8',
    );
    expect(css).toMatch(/\.cmp\s*\{[^}]*display:\s*grid/);
    expect(css).toMatch(
      /@container\s*\(min-width:\s*34rem\)\s*\{\s*\.cmp\s*\{\s*grid-template-columns:\s*1fr 1fr;/,
    );
  });

  test('selecting Rp1.000.000 chip updates payoff date, persists to meta, and restores on remount', async () => {
    await seedReferenceDebts();
    const first = renderPayoff();

    await waitFor(() => {
      expect(screen.getByText('Bebas utang Agu 2027.')).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Rp1.000.000' }));

    await waitFor(() => {
      expect(screen.getByText('Bebas utang Jun 2027.')).toBeTruthy();
    });
    expect(
      screen.getByRole('button', { name: 'Rp1.000.000' }).getAttribute('aria-pressed'),
    ).toBe('true');

    await waitFor(async () => {
      const saved = await db.meta.get('payoff:extra');
      expect(saved?.value).toBe('1000000');
    });

    first.unmount();
    renderPayoff();

    await waitFor(() => {
      expect(screen.getByText('Bebas utang Jun 2027.')).toBeTruthy();
    });
    expect(
      screen.getByRole('button', { name: 'Rp1.000.000' }).getAttribute('aria-pressed'),
    ).toBe('true');

    const input = screen.getByLabelText('Tambahan bayar per bulan');
    fireEvent.change(input, { target: { value: '250rb' } });
    await waitFor(() => {
      expect(screen.getByText('Terbaca Rp250.000')).toBeTruthy();
      expect(
        screen.getByText(
          'Dengan cicilan sekarang ditambah Rp250.000 per bulan.',
        ),
      ).toBeTruthy();
    });
    await waitFor(async () => {
      const saved = await db.meta.get('payoff:extra');
      expect(saved?.value).toBe('250000');
    });
  });

  test('only personal debt with no extra payment shows stuck warning', async () => {
    await seedWallets();
    await createDebt(db, HOUSEHOLD_ID, {
      name: 'Kak Dewi',
      direction: 'owe',
      amount: 1_000_000n,
      walletId: 'w-bca',
      promise: null,
      paidBy: ADMIN_ID,
      occurredOn: TODAY,
    });
    await db.meta.put({ key: 'payoff:extra', value: '0' });

    renderPayoff();

    await waitFor(() => {
      expect(screen.getByText('Belum bisa bebas utang.')).toBeTruthy();
    });
    expect(
      screen.getByText('Dengan cicilan sekarang, tanpa tambahan bayar.'),
    ).toBeTruthy();
    expect(
      screen.getByText(
        'Utang ke Kak Dewi tidak punya jadwal bayar, jadi baru lunas kalau ada tambahan bayar.',
      ),
    ).toBeTruthy();
    expect(screen.getAllByText('Belum bisa lunas')).toHaveLength(2);
  });

  test('renders empty debt state and supports back navigation', async () => {
    await seedWallets();
    renderPayoff();

    await waitFor(() => {
      expect(screen.getByText('Tidak ada utang.')).toBeTruthy();
    });
    expect(
      screen.getByText(
        'Cicilan dan utang ke orang yang dicatat akan muncul di sini.',
      ),
    ).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Kembali' }));
    await waitFor(() => {
      expect(screen.getByTestId('nav-top').textContent).toBe('save');
    });
  });
});
