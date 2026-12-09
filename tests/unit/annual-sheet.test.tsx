import 'fake-indexeddb/auto';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { createDatabase, type AppDatabase } from '../../src/db/database';
import type { Household } from '../../src/household/household';
import { saveAnnual, saveGoal, setAsideAnnual } from '../../src/savings/store';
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

import { AnnualSheet } from '../../src/sheets/AnnualSheet';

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

beforeEach(() => {
  db = createDatabase(`keuangan-annual-sheet-${crypto.randomUUID()}`);
  mocks.getAppDatabase.mockReturnValue(db);
  mocks.notifySyncWrite.mockReset();
});

afterEach(async () => {
  cleanup();
  db.close();
  await db.delete();
});

describe('AnnualSheet', () => {
  test('creates annual cost with live monthly reading and exact toast', async () => {
    const onClose = vi.fn();
    render(
      <ToastProvider position="above-nav">
        <SheetProvider>
          <AnnualSheet
            mode="new"
            household={makeHousehold()}
            db={db}
            today={TODAY}
            onClose={onClose}
          />
        </SheetProvider>
      </ToastProvider>,
    );

    fireEvent.change(screen.getByLabelText('Nama'), {
      target: { value: 'Asuransi motor' },
    });
    fireEvent.change(screen.getByLabelText('Jumlah per tahun'), {
      target: { value: '600rb' },
    });
    fireEvent.change(screen.getByLabelText('Bulan jatuh tempo'), {
      target: { value: '6' },
    });
    fireEvent.change(screen.getByLabelText('Tahun'), {
      target: { value: '2027' },
    });

    expect(
      screen.getByText('Disisihkan Rp100.000 per bulan sampai Jun 2027.'),
    ).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Tambah' }));

    await waitFor(() => {
      expect(onClose).toHaveBeenCalledTimes(1);
    });
    expect(screen.getByRole('status').textContent).toBe(
      'Asuransi motor ditambahkan. Disisihkan Rp100.000 per bulan.',
    );

    const saved = await db.goals.toArray();
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({
      name: 'Asuransi motor',
      kind: 'annual',
      target_amount: '600000',
      deadline: '2027-06',
      opening_amount: '0',
    });
  });

  test('validates past deadline, collected > amount, and saveAnnual negative opening_amount error', async () => {
    const onClose = vi.fn();
    render(
      <ToastProvider position="above-nav">
        <SheetProvider>
          <AnnualSheet
            mode="new"
            household={makeHousehold()}
            db={db}
            today={TODAY}
            onClose={onClose}
          />
        </SheetProvider>
      </ToastProvider>,
    );

    fireEvent.change(screen.getByLabelText('Nama'), {
      target: { value: 'Pajak motor' },
    });
    fireEvent.change(screen.getByLabelText('Jumlah per tahun'), {
      target: { value: '450rb' },
    });
    fireEvent.change(screen.getByLabelText('Bulan jatuh tempo'), {
      target: { value: '11' },
    });
    fireEvent.change(screen.getByLabelText('Tahun'), {
      target: { value: '2026' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Tambah' }));
    expect(screen.getByRole('alert').textContent).toBe(
      'Bulan jatuh tempo sudah lewat. Pilih jatuh tempo berikutnya.',
    );
    expect(document.activeElement).toBe(
      screen.getByLabelText('Bulan jatuh tempo'),
    );

    fireEvent.change(screen.getByLabelText('Tahun'), {
      target: { value: '2027' },
    });
    fireEvent.change(screen.getByLabelText('Sudah terkumpul (boleh kosong)'), {
      target: { value: '500rb' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Tambah' }));
    expect(screen.getByRole('alert').textContent).toBe(
      'Yang terkumpul lebih besar dari jumlahnya.',
    );
    expect(document.activeElement).toBe(
      screen.getByLabelText('Sudah terkumpul (boleh kosong)'),
    );
    expect(onClose).not.toHaveBeenCalled();

    cleanup();

    // Test edit mode error from saveAnnual when collected < already set aside
    const bca = await writeLocal(db, 'wallets', {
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
    });
    const stnk = await saveAnnual(db, HOUSEHOLD_ID, {
      name: 'Pajak motor',
      amount: 450_000n,
      deadline: '2027-03',
      collected: 150_000n,
    });
    const incomeTx = await writeLocal(db, 'transactions', {
      id: crypto.randomUUID(),
      household_id: HOUSEHOLD_ID,
      kind: 'income',
      occurred_on: '2026-12-01',
      wallet_id: bca.id,
      to_wallet_id: null,
      amount: '8000000',
      category_id: null,
      paid_by: ADMIN_ID,
      note: 'Gaji',
      tags: [],
      parent_id: null,
      deleted_at: null,
      created_at: '2026-12-01T00:00:00.000Z',
    });
    await setAsideAnnual(db, HOUSEHOLD_ID, {
      incomeTx,
      today: TODAY,
      paidBy: ADMIN_ID,
    });

    render(
      <ToastProvider position="above-nav">
        <SheetProvider>
          <AnnualSheet
            mode={{ edit: stnk }}
            initialBalance={250_000n}
            household={makeHousehold()}
            db={db}
            today={TODAY}
            onClose={onClose}
          />
        </SheetProvider>
      </ToastProvider>,
    );

    fireEvent.change(screen.getByLabelText('Sudah terkumpul (boleh kosong)'), {
      target: { value: '50rb' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Simpan perubahan' }));

    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toBe(
        'Yang terkumpul tidak boleh lebih kecil dari yang sudah disisihkan, Rp100.000.',
      );
    });
  });

  test('deletes annual cost with balance and toasts receiving goal name', async () => {
    await saveGoal(db, HOUSEHOLD_ID, {
      kind: 'emergency',
      name: 'Dana darurat',
      targetMonths: 6,
      monthlyContribution: 1_000_000n,
    });
    const stnk = await saveAnnual(db, HOUSEHOLD_ID, {
      name: 'Pajak motor',
      amount: 450_000n,
      deadline: '2027-03',
      collected: 150_000n,
    });
    const onClose = vi.fn();

    render(
      <ToastProvider position="above-nav">
        <SheetProvider>
          <AnnualSheet
            mode={{ edit: stnk }}
            initialBalance={150_000n}
            household={makeHousehold()}
            db={db}
            today={TODAY}
            onClose={onClose}
          />
        </SheetProvider>
      </ToastProvider>,
    );

    fireEvent.click(
      screen.getByRole('button', { name: 'Hapus biaya tahunan' }),
    );
    await waitFor(() => {
      expect(
        screen.getByText(
          'Hapus Pajak motor? Rp150.000 yang sudah terkumpul pindah ke tujuan tabungan pertama.',
        ),
      ).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Hapus' }));
    await waitFor(() => {
      expect(onClose).toHaveBeenCalledTimes(1);
    });
    expect(screen.getByRole('status').textContent).toBe(
      'Pajak motor dihapus. Rp150.000 pindah ke Dana darurat.',
    );
  });
});
