import 'fake-indexeddb/auto';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { NavigationProvider } from '../../src/app/navigation';
import { createDatabase, type AppDatabase } from '../../src/db/database';
import type { Household } from '../../src/household/household';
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

beforeEach(async () => {
  db = createDatabase(`keuangan-debt-sheets-${crypto.randomUUID()}`);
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
});

afterEach(async () => {
  cleanup();
  db.close();
  await db.delete();
});

describe('DebtNewSheet and DebtPaySheet via Savings', () => {
  test('validates empty name, records debt, blocks overpayment, and removes row with lunas toast when paid off', async () => {
    render(
      <NavigationProvider initialTab="save">
        <ToastProvider position="above-nav">
          <SheetProvider>
            <Savings
              household={makeHousehold()}
              currentUserId={ADMIN_ID}
              db={db}
              today={TODAY}
            />
          </SheetProvider>
        </ToastProvider>
      </NavigationProvider>,
    );

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Catat utang' })).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Catat utang' }));
    await waitFor(() => {
      expect(
        screen.getByRole('heading', { name: 'Catat utang' }),
      ).toBeTruthy();
    });

    // Empty name -> validation message
    fireEvent.click(screen.getByRole('button', { name: 'Simpan' }));
    expect(screen.getByRole('alert').textContent).toBe('Tulis namanya dulu.');

    // Save 1.000.000 debt to Kak Dewi
    fireEvent.change(screen.getByLabelText('Pinjam dari'), {
      target: { value: 'Kak Dewi' },
    });
    fireEvent.change(screen.getByLabelText('Jumlah'), {
      target: { value: '1jt' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Simpan' }));

    await waitFor(() => {
      expect(screen.getByText('Utang ke Kak Dewi')).toBeTruthy();
      expect(screen.getByRole('status').textContent).toBe(
        'Utang ke Kak Dewi Rp1.000.000 tercatat.',
      );
    });

    // Pay debt -> overpayment rejected -> full payment removes row with lunas toast
    fireEvent.click(screen.getByRole('button', { name: 'Bayar' }));
    await waitFor(() => {
      expect(
        screen.getByRole('heading', { name: 'Bayar utang ke Kak Dewi' }),
      ).toBeTruthy();
    });

    fireEvent.change(screen.getByLabelText('Jumlah'), {
      target: { value: '1,2jt' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Catat pembayaran' }));
    expect(screen.getByRole('alert').textContent).toBe(
      'Lebih besar dari sisa Rp1.000.000.',
    );

    fireEvent.change(screen.getByLabelText('Jumlah'), {
      target: { value: '1jt' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Catat pembayaran' }));

    await waitFor(() => {
      expect(screen.queryByText('Utang ke Kak Dewi')).toBeNull();
      expect(screen.getByRole('status').textContent).toBe(
        'Pembayaran Rp1.000.000 tercatat. Utang ke Kak Dewi lunas.',
      );
    });
  });
});
