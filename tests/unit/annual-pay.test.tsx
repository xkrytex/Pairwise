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
import { saveAnnual } from '../../src/savings/store';
import { writeLocal } from '../../src/sync/local-write';
import { SheetProvider, ToastProvider, useSheet } from '../../src/ui/primitives';

const mocks = vi.hoisted(() => ({
  getAppDatabase: vi.fn(),
  notifySyncWrite: vi.fn(),
}));

vi.mock('../../src/auth/session', () => ({
  getAppDatabase: mocks.getAppDatabase,
  notifySyncWrite: mocks.notifySyncWrite,
}));

import {
  AnnualPaySheet,
  openAnnualPaySheet,
} from '../../src/sheets/AnnualPaySheet';

const HOUSEHOLD_ID = '22222222-2222-4222-8222-222222222222';
const ADMIN_ID = 'user-admin';
const TODAY = '2026-12-08';

function makeHousehold(): Household {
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
    ],
  };
}

let db: AppDatabase;

async function seedWallets() {
  await writeLocal(db, 'wallets', {
    id: 'w-bca',
    household_id: HOUSEHOLD_ID,
    name: 'BCA Kamu',
    kind: 'bank',
    owner_user_id: ADMIN_ID,
    currency: 'IDR',
    opening_balance: '3000000',
    reconciled_on: null,
    sort_order: 0,
    deleted_at: null,
    created_at: '2026-11-25T00:00:00.000Z',
  });
  await writeLocal(db, 'wallets', {
    id: 'w-jago',
    household_id: HOUSEHOLD_ID,
    name: 'Tabungan Jago',
    kind: 'savings',
    owner_user_id: null,
    currency: 'IDR',
    opening_balance: '0',
    reconciled_on: null,
    sort_order: 1,
    deleted_at: null,
    created_at: '2026-11-25T00:00:00.000Z',
  });
}

function renderAnnualPay(goalId: string) {
  function Launcher() {
    const { openSheet, closeSheet } = useSheet();
    return (
      <button
        type="button"
        onClick={(event) =>
          openAnnualPaySheet({
            openSheet,
            closeSheet,
            goalId,
            household: makeHousehold(),
            currentUserId: ADMIN_ID,
            db,
            today: TODAY,
            opener: event.currentTarget,
          })
        }
      >
        Buka bayar tahunan
      </button>
    );
  }

  return render(
    <ToastProvider position="above-nav">
      <SheetProvider>
        <Launcher />
      </SheetProvider>
    </ToastProvider>,
  );
}

describe('AnnualPaySheet', () => {
  beforeEach(() => {
    db = createDatabase(
      `annual-pay-test-${Date.now()}-${Math.random().toString(16).slice(2)}`,
    );
    mocks.getAppDatabase.mockReturnValue(db);
    mocks.notifySyncWrite.mockReset();
  });

  afterEach(async () => {
    cleanup();
    db.close();
    await db.delete();
  });

  test('shows live split with shortfall, pays from savings + daily wallet, and advances deadline by 12 months', async () => {
    await seedWallets();
    const goal = await saveAnnual(db, HOUSEHOLD_ID, {
      name: 'Pajak motor',
      amount: 450_000n,
      deadline: '2026-12',
      collected: 300_000n,
    });

    renderAnnualPay(goal.id);
    fireEvent.click(screen.getByRole('button', { name: 'Buka bayar tahunan' }));

    const dialog = await screen.findByRole('dialog');
    await waitFor(() => {
      expect(within(dialog).getByText('Bayar Pajak motor')).toBeTruthy();
      expect(
        within(dialog).getByText(
          'Rp300.000 dari Tabungan Jago, kurang Rp150.000 dari dompet harian.',
        ),
      ).toBeTruthy();
    });

    expect(
      within(dialog).getByText('Kekurangannya dari dompet'),
    ).toBeTruthy();

    fireEvent.click(
      within(dialog).getByRole('button', { name: 'Tandai dibayar' }),
    );

    await waitFor(() => {
      expect(screen.getByRole('status').textContent).toBe(
        'Pajak motor Rp450.000 tercatat dibayar. Rp150.000 dari BCA Kamu. Jatuh tempo berikutnya Des 2027.',
      );
    });

    const updated = await db.goals.get(goal.id);
    expect(updated?.deadline).toBe('2027-12');
  });

  test('hides daily wallet picker when collected fund covers full payment and shows remaining fund', async () => {
    await seedWallets();
    const goal = await saveAnnual(db, HOUSEHOLD_ID, {
      name: 'Pajak motor',
      amount: 500_000n,
      deadline: '2026-12',
      collected: 500_000n,
    });

    const onClose = vi.fn();
    render(
      <ToastProvider position="above-nav">
        <AnnualPaySheet
          goalId={goal.id}
          household={makeHousehold()}
          currentUserId={ADMIN_ID}
          db={db}
          today={TODAY}
          onClose={onClose}
        />
      </ToastProvider>,
    );

    const amountInput = await screen.findByLabelText('Jumlah yang dibayar');
    fireEvent.change(amountInput, { target: { value: '450rb' } });

    await waitFor(() => {
      expect(
        screen.getByText(
          'Semuanya dari Tabungan Jago. Sisa Rp50.000 tetap di dana biaya tahunan.',
        ),
      ).toBeTruthy();
    });

    expect(screen.queryByText('Kekurangannya dari dompet')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Tandai dibayar' }));

    await waitFor(() => {
      expect(onClose).toHaveBeenCalledTimes(1);
    });
    expect(screen.getByRole('status').textContent).toBe(
      'Pajak motor Rp450.000 tercatat dibayar. Jatuh tempo berikutnya Des 2027.',
    );
  });

  test('validates empty amount before submitting', async () => {
    await seedWallets();
    const goal = await saveAnnual(db, HOUSEHOLD_ID, {
      name: 'Pajak motor',
      amount: 450_000n,
      deadline: '2026-12',
      collected: 300_000n,
    });

    render(
      <ToastProvider position="above-nav">
        <AnnualPaySheet
          goalId={goal.id}
          household={makeHousehold()}
          currentUserId={ADMIN_ID}
          db={db}
          today={TODAY}
          onClose={() => {}}
        />
      </ToastProvider>,
    );

    const amountInput = await screen.findByLabelText('Jumlah yang dibayar');
    fireEvent.change(amountInput, { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Tandai dibayar' }));

    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toBe(
        'Tulis jumlahnya dulu.',
      );
    });
  });

  test('lets user pick an alternate daily wallet for shortfall and shows alert if no daily wallet exists', async () => {
    await seedWallets();
    await writeLocal(db, 'wallets', {
      id: 'w-tunai',
      household_id: HOUSEHOLD_ID,
      name: 'Tunai',
      kind: 'cash',
      owner_user_id: ADMIN_ID,
      currency: 'IDR',
      opening_balance: '500000',
      reconciled_on: null,
      sort_order: 2,
      deleted_at: null,
      created_at: '2026-11-25T00:00:00.000Z',
    });
    const goal = await saveAnnual(db, HOUSEHOLD_ID, {
      name: 'Pajak motor',
      amount: 450_000n,
      deadline: '2026-12',
      collected: 300_000n,
    });

    const onClose = vi.fn();
    const first = render(
      <ToastProvider position="above-nav">
        <AnnualPaySheet
          goalId={goal.id}
          household={makeHousehold()}
          currentUserId={ADMIN_ID}
          db={db}
          today={TODAY}
          onClose={onClose}
        />
      </ToastProvider>,
    );

    const tunaiBtn = await screen.findByRole('button', { name: 'Tunai' });
    fireEvent.click(tunaiBtn);
    expect(tunaiBtn.getAttribute('aria-pressed')).toBe('true');

    fireEvent.click(screen.getByRole('button', { name: 'Tandai dibayar' }));
    await waitFor(() => {
      expect(onClose).toHaveBeenCalledTimes(1);
    });
    expect(screen.getByRole('status').textContent).toBe(
      'Pajak motor Rp450.000 tercatat dibayar. Rp150.000 dari Tunai. Jatuh tempo berikutnya Des 2027.',
    );

    const txs = await db.transactions.toArray();
    expect(txs).toContainEqual(
      expect.objectContaining({
        wallet_id: 'w-tunai',
        amount: '150000',
        note: 'Pajak motor, kekurangan dana',
      }),
    );
    first.unmount();

    // Missing daily wallet under shortfall shows validation alert
    await db.wallets.bulkDelete(['w-bca', 'w-tunai']);
    const goal2 = await saveAnnual(db, HOUSEHOLD_ID, {
      name: 'PBB rumah',
      amount: 380_000n,
      deadline: '2026-12',
      collected: 100_000n,
    });
    render(
      <ToastProvider position="above-nav">
        <AnnualPaySheet
          goalId={goal2.id}
          household={makeHousehold()}
          currentUserId={ADMIN_ID}
          db={db}
          today={TODAY}
          onClose={() => {}}
        />
      </ToastProvider>,
    );

    await screen.findByText('Bayar PBB rumah');
    fireEvent.click(screen.getByRole('button', { name: 'Tandai dibayar' }));
    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toBe(
        'Pilih dompet untuk kekurangannya.',
      );
    });
  });
});
