import 'fake-indexeddb/auto';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { createDatabase, type AppDatabase } from '../../src/db/database';
import type { Household } from '../../src/household/household';
import { writeLocal } from '../../src/sync/local-write';
import { ToastProvider } from '../../src/ui/primitives';

const mocks = vi.hoisted(() => ({
  createHousehold: vi.fn(),
  updateHouseholdSetup: vi.fn(),
  setMemberIncome: vi.fn(),
  rpc: vi.fn(),
  signOut: vi.fn(),
  notifySyncWrite: vi.fn(),
  getAppDatabase: vi.fn(),
}));

vi.mock('../../src/household/household', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../../src/household/household')>();
  return {
    ...actual,
    createHousehold: mocks.createHousehold,
    updateHouseholdSetup: mocks.updateHouseholdSetup,
    setMemberIncome: mocks.setMemberIncome,
  };
});

vi.mock('../../src/lib/supabase', () => ({
  getSupabase: () => ({
    rpc: mocks.rpc,
    auth: {
      getSession: vi.fn().mockResolvedValue({
        data: { session: { user: { id: 'admin-1' } } },
        error: null,
      }),
    },
  }),
}));

vi.mock('../../src/auth/session', () => ({
  getAppDatabase: mocks.getAppDatabase,
  notifySyncWrite: mocks.notifySyncWrite,
  signOut: mocks.signOut,
}));

import { CreateHousehold } from '../../src/screens/CreateHousehold';
import { Setup } from '../../src/screens/Setup';
import { WaitForAdmin } from '../../src/screens/WaitForAdmin';

function makeHousehold(overrides: Partial<Household> = {}): Household {
  return {
    id: '22222222-2222-4222-8222-222222222222',
    name: 'Keluarga Harmoni',
    payday: 25,
    timezone: 'Asia/Jakarta',
    role: 'admin',
    settings: {
      setupDone: false,
      savePct: 20,
      windfallPct: 50,
      periodMode: 'payday',
      leftoverAction: 'save',
    },
    members: [
      {
        userId: 'admin-1',
        displayName: 'Budi',
        role: 'admin',
        incomeKind: 'fixed',
        monthlyAllowance: null,
        expectedIncome: null,
      },
    ],
    ...overrides,
  };
}

let db: AppDatabase;

function setOnline(online: boolean) {
  Object.defineProperty(navigator, 'onLine', {
    configurable: true,
    value: online,
  });
}

function renderWithToast(ui: React.ReactNode) {
  return render(
    <ToastProvider position="top">
      <div id="app-root" className="app">
        <main className="view">{ui}</main>
      </div>
    </ToastProvider>,
  );
}

beforeEach(() => {
  db = createDatabase(`keuangan-setup-test-${crypto.randomUUID()}`);
  setOnline(true);
  mocks.getAppDatabase.mockReturnValue(db);
  mocks.createHousehold.mockReset().mockResolvedValue('hh-new-1');
  mocks.updateHouseholdSetup.mockReset().mockResolvedValue(undefined);
  mocks.setMemberIncome.mockReset().mockResolvedValue(undefined);
  mocks.rpc.mockReset().mockResolvedValue({ data: null, error: null });
  mocks.signOut.mockReset().mockResolvedValue({ ok: true });
  mocks.notifySyncWrite.mockReset();
});

afterEach(async () => {
  cleanup();
  vi.restoreAllMocks();
  setOnline(true);
  db.close();
  await db.delete();
});

describe('CreateHousehold', () => {
  test('renders login-styled hero, fields, primary button, and no nested main', () => {
    const { container } = renderWithToast(<CreateHousehold />);

    expect(container.querySelectorAll('main')).toHaveLength(1);
    expect(container.querySelector('.hero.login-hero')).not.toBeNull();
    expect(screen.getByLabelText('Nama rumah tangga')).toBeTruthy();
    expect(screen.getByLabelText('Namamu')).toBeTruthy();
    const submitBtn = screen.getByRole('button', { name: 'Buat rumah tangga' });
    expect(submitBtn.classList.contains('primary')).toBe(true);
  });

  test('validates required inputs, calls createHousehold, and maps server errors to plain Indonesian', async () => {
    const onCreated = vi.fn();
    renderWithToast(<CreateHousehold onCreated={onCreated} />);

    fireEvent.click(screen.getByRole('button', { name: 'Buat rumah tangga' }));
    expect(screen.getByRole('alert').textContent).toBeTruthy();
    expect(document.activeElement).toBe(
      screen.getByLabelText('Nama rumah tangga'),
    );
    expect(mocks.createHousehold).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('Nama rumah tangga'), {
      target: { value: 'Keluarga Budi' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Buat rumah tangga' }));
    expect(screen.getByRole('alert').textContent).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByLabelText('Namamu'));
    expect(mocks.createHousehold).not.toHaveBeenCalled();

    mocks.createHousehold.mockRejectedValueOnce(
      new Error('JWT expired: Supabase error 401'),
    );
    fireEvent.change(screen.getByLabelText('Namamu'), {
      target: { value: 'Budi' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Buat rumah tangga' }));

    await waitFor(() => {
      const alertText = screen.getByRole('alert').textContent ?? '';
      expect(alertText.length).toBeGreaterThan(0);
      expect(alertText).not.toMatch(/supabase|jwt|401/i);
    });

    mocks.createHousehold.mockResolvedValueOnce('hh-created-99');
    fireEvent.click(screen.getByRole('button', { name: 'Buat rumah tangga' }));

    await waitFor(() => {
      expect(mocks.createHousehold).toHaveBeenLastCalledWith(
        'Keluarga Budi',
        'Budi',
      );
      expect(onCreated).toHaveBeenCalledWith('hh-created-99');
    });
  });

  test('ignores re-entrant form submits while createHousehold is pending', async () => {
    let resolveCreate!: (id: string) => void;
    mocks.createHousehold.mockImplementationOnce(
      () =>
        new Promise<string>((res) => {
          resolveCreate = res;
        }),
    );

    const onCreated = vi.fn();
    renderWithToast(<CreateHousehold onCreated={onCreated} />);

    fireEvent.change(screen.getByLabelText('Nama rumah tangga'), {
      target: { value: 'Keluarga Budi' },
    });
    fireEvent.change(screen.getByLabelText('Namamu'), {
      target: { value: 'Budi' },
    });

    const form = screen
      .getByRole('button', { name: 'Buat rumah tangga' })
      .closest('form')!;
    fireEvent.submit(form);
    fireEvent.submit(form);

    expect(mocks.createHousehold).toHaveBeenCalledTimes(1);

    resolveCreate('hh-once');
    await waitFor(() => {
      expect(onCreated).toHaveBeenCalledWith('hh-once');
    });
  });

  test('trims inputs, validates max lengths, and maps already_in_household, unauthenticated, and offline errors', async () => {
    const onCreated = vi.fn();
    renderWithToast(<CreateHousehold onCreated={onCreated} />);

    const householdInput = screen.getByLabelText('Nama rumah tangga');
    const nameInput = screen.getByLabelText('Namamu');
    const submitBtn = screen.getByRole('button', { name: 'Buat rumah tangga' });

    fireEvent.change(householdInput, { target: { value: 'A'.repeat(61) } });
    fireEvent.change(nameInput, { target: { value: 'Budi' } });
    fireEvent.click(submitBtn);
    expect(screen.getByRole('alert').textContent).toBe(
      'Nama rumah tangga maksimal 60 karakter.',
    );
    expect(document.activeElement).toBe(householdInput);

    fireEvent.change(householdInput, { target: { value: '  Keluarga Budi  ' } });
    fireEvent.change(nameInput, { target: { value: 'B'.repeat(61) } });
    fireEvent.click(submitBtn);
    expect(screen.getByRole('alert').textContent).toBe(
      'Namamu maksimal 60 karakter.',
    );
    expect(document.activeElement).toBe(nameInput);

    fireEvent.change(nameInput, { target: { value: '  Budi  ' } });
    setOnline(false);
    fireEvent.click(submitBtn);
    expect(screen.getByRole('alert').textContent).toBe(
      'Belum tersambung ke internet.',
    );
    expect(mocks.createHousehold).not.toHaveBeenCalled();

    setOnline(true);
    mocks.createHousehold.mockRejectedValueOnce(new Error('ALREADY_IN_HOUSEHOLD'));
    fireEvent.click(submitBtn);
    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toBe(
        'Akun ini sudah tergabung di rumah tangga.',
      );
    });

    mocks.createHousehold.mockRejectedValueOnce(new Error('UNAUTHENTICATED'));
    fireEvent.click(submitBtn);
    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toBe(
        'Sesi masuk sudah berakhir. Masuk ulang lalu coba lagi.',
      );
    });

    mocks.createHousehold.mockResolvedValueOnce('hh-trimmed');
    fireEvent.click(submitBtn);
    await waitFor(() => {
      expect(mocks.createHousehold).toHaveBeenLastCalledWith(
        'Keluarga Budi',
        'Budi',
      );
      expect(onCreated).toHaveBeenCalledWith('hh-trimmed');
    });
  });
});

describe('WaitForAdmin', () => {
  test('renders Pairwise hero, admin name sentence, and Keluar dari akun button calling signOut', async () => {
    const onSignedOut = vi.fn();
    const { container } = renderWithToast(
      <WaitForAdmin adminName="Budi" onSignedOut={onSignedOut} />,
    );

    expect(container.querySelectorAll('main')).toHaveLength(1);
    expect(
      screen.getByRole('heading', { level: 1, name: 'Pairwise' }),
    ).toBeTruthy();
    expect(
      screen.getByText(
        'Admin rumah tangga belum menyelesaikan penyiapan awal. Minta Budi membuka Pairwise.',
      ),
    ).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Keluar dari akun' }));

    await waitFor(() => {
      expect(mocks.signOut).toHaveBeenCalledTimes(1);
      expect(onSignedOut).toHaveBeenCalledTimes(1);
    });
  });
});

describe('Setup', () => {
  test('validates day "32" with focus move and shows day 31 February hint', async () => {
    renderWithToast(<Setup household={makeHousehold()} />);

    expect(screen.getByText('Langkah 1 dari 5')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Kembali' })).toBeNull();
    expect(
      screen.getByText(/Thaler dan Benartzi, Journal of Political Economy, 2004/),
    ).toBeTruthy();

    const dayInput = screen.getByLabelText('Tanggal gajian') as HTMLInputElement;
    fireEvent.change(dayInput, { target: { value: '31' } });
    expect(
      screen.getByText(
        'Bulan yang tidak punya tanggal 31 memakai hari terakhirnya, misalnya 28 Februari.',
      ),
    ).toBeTruthy();

    fireEvent.change(dayInput, { target: { value: '32' } });
    expect(
      screen.queryByText(
        'Bulan yang tidak punya tanggal 31 memakai hari terakhirnya, misalnya 28 Februari.',
      ),
    ).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Lanjut' }));
    expect(screen.getByRole('alert').textContent).toBe(
      'Tanggal gajian harus angka 1 sampai 31.',
    );
    expect(document.activeElement).toBe(dayInput);
  });

  test('hides fact box across all steps in irregular mode, requires nominal, creates holding wallet, and calls setMemberIncome', async () => {
    const user = userEvent.setup();
    const household = makeHousehold();
    const onCompleted = vi.fn();

    renderWithToast(
      <Setup
        household={household}
        currentUserId="admin-1"
        onCompleted={onCompleted}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Tidak tentu' }));
    expect(screen.queryByText(/Thaler dan Benartzi/)).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Lanjut' }));
    expect(screen.getByRole('alert').textContent).toBe(
      'Tulis penghasilan terkecil sebulan. Contoh: 4jt.',
    );
    const allowanceInput = screen.getByLabelText(
      'Penghasilan terkecil sebulan, 6 bulan terakhir',
    );
    expect(document.activeElement).toBe(allowanceInput);

    await user.clear(screen.getByLabelText('Periode mulai setiap tanggal'));
    await user.type(screen.getByLabelText('Periode mulai setiap tanggal'), '1');
    await user.type(allowanceInput, '4jt');
    expect(screen.getByText('Terbaca Rp4.000.000')).toBeTruthy();

    // Step 2: Dompet (no fact box in irregular mode)
    await user.click(screen.getByRole('button', { name: 'Lanjut' }));
    expect(screen.getByText('Langkah 2 dari 5')).toBeTruthy();
    expect(document.activeElement?.textContent).toBe('Dompet');
    expect(document.activeElement?.getAttribute('tabindex')).toBe('-1');
    expect(document.activeElement?.classList.contains('screen-title')).toBe(
      true,
    );
    expect(screen.queryByText(/Prelec dan Simester/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Kembali' })).toBeTruthy();

    // Step 3: Tagihan rutin (skip)
    await user.click(screen.getByRole('button', { name: 'Lanjut' }));
    expect(screen.getByText('Langkah 3 dari 5')).toBeTruthy();
    expect(document.activeElement?.textContent).toBe('Tagihan rutin');
    await user.click(
      screen.getByRole('button', {
        name: 'Tidak ada tagihan? Lewati langkah ini.',
      }),
    );

    // Step 4: Rencana belanja
    expect(screen.getByText('Langkah 4 dari 5')).toBeTruthy();
    expect(document.activeElement?.textContent).toBe('Rencana belanja');
    expect(screen.queryByText(/Soman dan Cheema/)).toBeNull();
    await user.type(screen.getByLabelText('Dapur'), '1jt');
    await user.click(screen.getByRole('button', { name: 'Lanjut' }));

    // Step 5: Tabungan
    expect(screen.getByText('Langkah 5 dari 5')).toBeTruthy();
    expect(document.activeElement?.textContent).toBe('Tabungan');
    expect(screen.queryByText(/Madrian dan Shea/)).toBeNull();
    expect(screen.getByLabelText('Tabungan yang sudah ada')).toBeTruthy();

    await user.click(
      screen.getByRole('button', { name: 'Mulai pakai Pairwise' }),
    );

    await waitFor(() => {
      expect(onCompleted).toHaveBeenCalledTimes(1);
    });

    const wallets = await db.wallets.toArray();
    const holdingWallets = wallets.filter((w) => w.kind === 'holding');
    expect(holdingWallets).toHaveLength(1);
    expect(holdingWallets[0].name).toBe('Penampung Budi');
    expect(holdingWallets[0].opening_balance).toBe('0');

    expect(mocks.setMemberIncome).toHaveBeenCalledWith(
      expect.anything(),
      {
        householdId: household.id,
        userId: 'admin-1',
        incomeKind: 'irregular',
        monthlyAllowance: 4_000_000n,
        expectedIncome: null,
      },
      db,
    );
    expect(mocks.updateHouseholdSetup).toHaveBeenCalledWith(
      expect.anything(),
      household.id,
      {
        payday: 1,
        settings: {
          setupDone: true,
          savePct: 20,
          periodMode: 'start_day',
        },
      },
      db,
    );
  });

  test('displays existing Dexie wallets pre-filled read-only and preserves them without duplicating', async () => {
    const user = userEvent.setup();
    const household = makeHousehold();

    await writeLocal(db, 'wallets', {
      id: crypto.randomUUID(),
      household_id: household.id,
      name: 'BCA Kamu',
      kind: 'bank',
      owner_user_id: null,
      currency: 'IDR',
      opening_balance: '350000',
      reconciled_on: null,
      sort_order: 0,
      deleted_at: null,
      created_at: '2026-12-01T00:00:00.000Z',
    });
    await writeLocal(db, 'wallets', {
      id: crypto.randomUUID(),
      household_id: household.id,
      name: 'Tunai',
      kind: 'cash',
      owner_user_id: null,
      currency: 'IDR',
      opening_balance: '280000',
      reconciled_on: null,
      sort_order: 1,
      deleted_at: null,
      created_at: '2026-12-01T00:00:00.000Z',
    });

    const onCompleted = vi.fn();
    renderWithToast(
      <Setup
        household={household}
        currentUserId="admin-1"
        onCompleted={onCompleted}
      />,
    );

    await user.type(screen.getByLabelText('Gaji per bulan'), '8jt');
    await user.click(screen.getByRole('button', { name: 'Lanjut' }));

    await waitFor(() => {
      expect(screen.getByDisplayValue('BCA Kamu')).toBeTruthy();
      expect(screen.getByDisplayValue('Tunai')).toBeTruthy();
    });

    const existingNameInput = screen.getByDisplayValue(
      'BCA Kamu',
    ) as HTMLInputElement;
    expect(existingNameInput.readOnly).toBe(true);
    expect(screen.getByDisplayValue('Rp350.000')).toBeTruthy();
    expect(screen.getByDisplayValue('Rp280.000')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /hapus/i })).toBeNull();

    // Step 3: Tagihan -> skip
    await user.click(screen.getByRole('button', { name: 'Lanjut' }));
    await user.click(screen.getByRole('button', { name: 'Lanjut' }));

    // Step 4: Rencana
    await user.type(screen.getByLabelText('Dapur'), '1,5jt');
    await user.click(screen.getByRole('button', { name: 'Lanjut' }));

    // Step 5: Tabungan
    expect(screen.getByText('20%')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Tambah porsi 5%' }));
    expect(screen.getByText('25%')).toBeTruthy();

    await user.click(
      screen.getByRole('button', { name: 'Mulai pakai Pairwise' }),
    );

    await waitFor(() => {
      expect(onCompleted).toHaveBeenCalledTimes(1);
    });

    const dailyWallets = (await db.wallets.toArray()).filter(
      (w) => w.kind !== 'savings' && w.deleted_at === null,
    );
    expect(dailyWallets).toHaveLength(2);
    expect(await db.categories.count()).toBe(13);
    expect(mocks.setMemberIncome).toHaveBeenCalledWith(
      expect.anything(),
      {
        householdId: household.id,
        userId: 'admin-1',
        incomeKind: 'fixed',
        monthlyAllowance: null,
        expectedIncome: 8_000_000n,
      },
      db,
    );
    expect(mocks.updateHouseholdSetup).toHaveBeenCalledWith(
      expect.anything(),
      household.id,
      {
        payday: 25,
        settings: {
          setupDone: true,
          savePct: 25,
          periodMode: 'payday',
        },
      },
      db,
    );
  });

  test('validates bills and plan steps, saves 2 rules, Dapur budget, savings wallet/goal, and expectedIncome across 5 steps', async () => {
    const user = userEvent.setup();
    const household = makeHousehold();
    const onCompleted = vi.fn();

    renderWithToast(
      <Setup
        household={household}
        currentUserId="admin-1"
        onCompleted={onCompleted}
      />,
    );

    // Step 1: Uang masuk (fixed 6jt)
    expect(screen.getByText('Langkah 1 dari 5')).toBeTruthy();
    await user.type(screen.getByLabelText('Gaji per bulan'), '6jt');
    await user.click(screen.getByRole('button', { name: 'Lanjut' }));

    // Step 2: Dompet (Prelec-Simester fact shown in fixed mode)
    expect(screen.getByText('Langkah 2 dari 5')).toBeTruthy();
    expect(
      screen.getByText(/Prelec dan Simester, Marketing Letters, 2001/),
    ).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Lanjut' }));

    // Step 3: Tagihan rutin (no fact box!)
    expect(screen.getByText('Langkah 3 dari 5')).toBeTruthy();
    expect(screen.getByRole('heading', { level: 2, name: 'Tagihan rutin' })).toBeTruthy();
    expect(screen.queryByText(/Sumber:/)).toBeNull();
    expect(
      screen.getByRole('button', {
        name: 'Tidak ada tagihan? Lewati langkah ini.',
      }),
    ).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Listrik' }));
    await user.click(screen.getByRole('button', { name: 'Lanjut' }));
    expect(screen.getByRole('alert').textContent).toBe(
      'Tulis jumlah Listrik. Contoh: 300rb.',
    );

    await user.type(screen.getByLabelText('Listrik, jumlah'), '250rb');
    const listrikDay = screen.getByLabelText('Tanggal');
    await user.clear(listrikDay);
    await user.type(listrikDay, '40');
    await user.click(screen.getByRole('button', { name: 'Lanjut' }));
    expect(screen.getByRole('alert').textContent).toBe(
      'Tanggal Listrik harus angka 1 sampai 31.',
    );

    await user.clear(listrikDay);
    await user.type(listrikDay, '10');

    // Add a subscription bill ("Langganan")
    await user.click(screen.getByRole('button', { name: 'Langganan' }));
    await user.type(screen.getByLabelText('Langganan, jumlah'), '150rb');
    await user.click(screen.getByRole('button', { name: 'Lanjut' }));

    // Step 4: Rencana belanja (Soman-Cheema fact shown in fixed mode)
    // Remaining = 6jt - 20% (1,2jt) - 400rb = 4,4jt
    expect(screen.getByText('Langkah 4 dari 5')).toBeTruthy();
    expect(
      screen.getByText(/Soman dan Cheema, Journal of Marketing Research, 2011/),
    ).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Lanjut' }));
    expect(screen.getByRole('alert').textContent).toBe(
      'Isi rencana minimal satu kategori.',
    );

    await user.type(screen.getByLabelText('Dapur'), '5jt');
    await user.click(screen.getByRole('button', { name: 'Lanjut' }));
    expect(screen.getByRole('alert').textContent).toBe(
      'Rencana Rp5.000.000 melebihi sisa Rp4.400.000. Kurangi dulu.',
    );

    await user.clear(screen.getByLabelText('Dapur'));
    await user.type(screen.getByLabelText('Dapur'), '1,5jt');
    await user.type(screen.getByLabelText('Jajan'), '400rb');
    await user.click(screen.getByRole('button', { name: 'Lanjut' }));

    // Step 5: Tabungan (Madrian-Shea fact shown in fixed mode + existing savings)
    expect(screen.getByText('Langkah 5 dari 5')).toBeTruthy();
    expect(
      screen.getByText(
        /Madrian dan Shea, Quarterly Journal of Economics, 2001/,
      ),
    ).toBeTruthy();
    await user.type(screen.getByLabelText('Tabungan yang sudah ada'), '1jt');
    await user.click(
      screen.getByRole('button', { name: 'Mulai pakai Pairwise' }),
    );

    await waitFor(() => {
      expect(onCompleted).toHaveBeenCalledTimes(1);
    });

    const rules = (await db.recurring_rules.toArray()).filter(
      (r) => r.deleted_at === null,
    );
    expect(rules).toHaveLength(2);
    const listrik = rules.find((r) => r.name === 'Listrik');
    const langganan = rules.find((r) => r.name === 'Langganan');
    expect(listrik?.amount).toBe('250000');
    expect(listrik?.day_of_month).toBe(10);
    expect(listrik?.is_subscription).toBe(false);
    expect(langganan?.amount).toBe('150000');
    expect(langganan?.is_subscription).toBe(true);

    const categories = await db.categories.toArray();
    const dapurCat = categories.find((c) => c.name === 'Dapur');
    expect(dapurCat).toBeTruthy();
    const budgets = (await db.budgets.toArray()).filter(
      (b) => b.deleted_at === null,
    );
    expect(budgets.find((b) => b.category_id === dapurCat!.id)?.amount).toBe(
      '1500000',
    );

    const savingsWallet = (await db.wallets.toArray()).find(
      (w) => w.kind === 'savings' && w.deleted_at === null,
    );
    expect(savingsWallet?.name).toBe('Tabungan');
    expect(savingsWallet?.opening_balance).toBe('1000000');

    const emergencyGoal = (await db.goals.toArray()).find(
      (g) => g.kind === 'emergency' && g.deleted_at === null,
    );
    expect(emergencyGoal?.name).toBe('Dana darurat');
    expect(emergencyGoal?.opening_amount).toBe('1000000');
    expect(emergencyGoal?.monthly_contribution).toBe('1200000');

    expect(mocks.setMemberIncome).toHaveBeenCalledWith(
      expect.anything(),
      {
        householdId: household.id,
        userId: 'admin-1',
        incomeKind: 'fixed',
        monthlyAllowance: null,
        expectedIncome: 6_000_000n,
      },
      db,
    );
  });

  test('infers bank, ewallet, and cash kinds for newly added wallets', async () => {
    const user = userEvent.setup();
    const household = makeHousehold();
    const onCompleted = vi.fn();

    renderWithToast(
      <Setup
        household={household}
        currentUserId="admin-1"
        onCompleted={onCompleted}
      />,
    );

    await user.type(screen.getByLabelText('Gaji per bulan'), '8jt');
    await user.click(screen.getByRole('button', { name: 'Lanjut' }));

    const firstName = screen.getByLabelText('Nama dompet 1');
    await user.clear(firstName);
    await user.type(firstName, 'BCA Utama');
    await user.type(screen.getAllByLabelText('Saldo hari ini')[0], '1jt');

    await user.click(screen.getByRole('button', { name: 'Tambah dompet' }));
    await user.type(screen.getByLabelText('Nama dompet 3'), 'GoPay');
    await user.type(screen.getAllByLabelText('Saldo hari ini')[2], '250rb');

    await user.click(screen.getByRole('button', { name: 'Lanjut' }));
    await user.click(screen.getByRole('button', { name: 'Lanjut' }));
    await user.type(screen.getByLabelText('Dapur'), '1jt');
    await user.click(screen.getByRole('button', { name: 'Lanjut' }));
    await user.click(
      screen.getByRole('button', { name: 'Mulai pakai Pairwise' }),
    );

    await waitFor(() => {
      expect(onCompleted).toHaveBeenCalledTimes(1);
    });

    const wallets = await db.wallets.toArray();
    expect(wallets.find((w) => w.name === 'BCA Utama')?.kind).toBe('bank');
    expect(wallets.find((w) => w.name === 'BCA Utama')?.opening_balance).toBe(
      '1000000',
    );
    expect(wallets.find((w) => w.name === 'GoPay')?.kind).toBe('ewallet');
    expect(wallets.find((w) => w.name === 'GoPay')?.opening_balance).toBe(
      '250000',
    );
    expect(wallets.find((w) => w.name === 'Tunai')?.kind).toBe('cash');
  });

  test('clamps savePct stepper between 0% and 50%', async () => {
    const user = userEvent.setup();
    renderWithToast(<Setup household={makeHousehold()} />);

    await user.type(screen.getByLabelText('Gaji per bulan'), '8jt');
    await user.click(screen.getByRole('button', { name: 'Lanjut' }));
    await user.click(screen.getByRole('button', { name: 'Lanjut' }));
    await user.click(screen.getByRole('button', { name: 'Lanjut' }));
    await user.type(screen.getByLabelText('Dapur'), '1jt');
    await user.click(screen.getByRole('button', { name: 'Lanjut' }));

    const minusBtn = screen.getByRole('button', {
      name: 'Kurangi porsi 5%',
    }) as HTMLButtonElement;
    const plusBtn = screen.getByRole('button', {
      name: 'Tambah porsi 5%',
    }) as HTMLButtonElement;

    for (let i = 0; i < 6; i++) {
      await user.click(plusBtn);
    }
    expect(screen.getByText('50%')).toBeTruthy();
    expect(plusBtn.disabled).toBe(true);

    for (let i = 0; i < 10; i++) {
      await user.click(minusBtn);
    }
    expect(screen.getByText('0%')).toBeTruthy();
    expect(minusBtn.disabled).toBe(true);
  });

  test('shows offline message and preserves form values without duplicating data on retry', async () => {
    const user = userEvent.setup();
    const household = makeHousehold();
    const onCompleted = vi.fn();

    renderWithToast(
      <Setup
        household={household}
        currentUserId="admin-1"
        onCompleted={onCompleted}
      />,
    );

    await user.type(screen.getByLabelText('Gaji per bulan'), '9jt');
    await user.click(screen.getByRole('button', { name: 'Lanjut' }));
    await user.click(screen.getByRole('button', { name: 'Lanjut' }));
    await user.click(screen.getByRole('button', { name: 'Listrik' }));
    await user.type(screen.getByLabelText('Listrik, jumlah'), '300rb');
    await user.click(screen.getByRole('button', { name: 'Lanjut' }));
    await user.type(screen.getByLabelText('Dapur'), '2jt');
    await user.click(screen.getByRole('button', { name: 'Lanjut' }));
    await user.click(screen.getByRole('button', { name: 'Tambah porsi 5%' }));
    expect(screen.getByText('25%')).toBeTruthy();

    setOnline(false);
    await user.click(
      screen.getByRole('button', { name: 'Mulai pakai Pairwise' }),
    );

    expect(screen.getByRole('alert').textContent).toBe(
      'Penyiapan awal butuh internet sekali. Sambungkan HP lalu tekan lagi.',
    );
    expect(mocks.updateHouseholdSetup).not.toHaveBeenCalled();
    expect(screen.getByText('25%')).toBeTruthy();

    setOnline(true);
    mocks.updateHouseholdSetup.mockRejectedValueOnce(
      new TypeError('Failed to fetch'),
    );
    await user.click(
      screen.getByRole('button', { name: 'Mulai pakai Pairwise' }),
    );

    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toBe(
        'Penyiapan awal butuh internet sekali. Sambungkan HP lalu tekan lagi.',
      );
    });

    mocks.updateHouseholdSetup.mockResolvedValueOnce(undefined);
    await user.click(
      screen.getByRole('button', { name: 'Mulai pakai Pairwise' }),
    );

    await waitFor(() => {
      expect(onCompleted).toHaveBeenCalledTimes(1);
    });

    expect(await db.categories.count()).toBe(13);
    expect(
      (await db.wallets.toArray()).filter(
        (w) => w.kind !== 'savings' && w.deleted_at === null,
      ),
    ).toHaveLength(2);
    expect(
      (await db.wallets.toArray()).filter(
        (w) => w.kind === 'savings' && w.deleted_at === null,
      ),
    ).toHaveLength(1);
    expect(
      (await db.goals.toArray()).filter((g) => g.deleted_at === null),
    ).toHaveLength(1);
    expect(
      (await db.recurring_rules.toArray()).filter((r) => r.deleted_at === null),
    ).toHaveLength(1);
    expect(
      (await db.budgets.toArray()).filter((b) => b.deleted_at === null),
    ).toHaveLength(1);
  });

  test('soft-deletes holding and cleared draft wallets on retry after switching irregular to fixed', async () => {
    const user = userEvent.setup();
    const household = makeHousehold();
    const onCompleted = vi.fn();

    renderWithToast(
      <Setup
        household={household}
        currentUserId="admin-1"
        onCompleted={onCompleted}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Tidak tentu' }));
    await user.clear(screen.getByLabelText('Periode mulai setiap tanggal'));
    await user.type(screen.getByLabelText('Periode mulai setiap tanggal'), '1');
    await user.type(
      screen.getByLabelText('Penghasilan terkecil sebulan, 6 bulan terakhir'),
      '4jt',
    );
    await user.click(screen.getByRole('button', { name: 'Lanjut' }));
    await user.click(screen.getByRole('button', { name: 'Lanjut' }));
    await user.click(screen.getByRole('button', { name: 'Lanjut' }));
    await user.type(screen.getByLabelText('Dapur'), '1jt');
    await user.click(screen.getByRole('button', { name: 'Lanjut' }));

    mocks.updateHouseholdSetup.mockRejectedValueOnce(
      new TypeError('Failed to fetch'),
    );
    await user.click(
      screen.getByRole('button', { name: 'Mulai pakai Pairwise' }),
    );

    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toBe(
        'Penyiapan awal butuh internet sekali. Sambungkan HP lalu tekan lagi.',
      );
    });

    const walletsAfterFail = await db.wallets.toArray();
    expect(
      walletsAfterFail.filter(
        (w) => w.kind === 'holding' && w.deleted_at === null,
      ),
    ).toHaveLength(1);

    // Go back to Step 2 and clear the second draft wallet ("Tunai"), then back to Step 1 and switch to fixed.
    await user.click(screen.getByRole('button', { name: 'Kembali' }));
    await user.click(screen.getByRole('button', { name: 'Kembali' }));
    await user.click(screen.getByRole('button', { name: 'Kembali' }));
    await user.clear(screen.getByLabelText('Nama dompet 2'));

    await user.click(screen.getByRole('button', { name: 'Kembali' }));
    await user.click(screen.getByRole('button', { name: 'Gaji tetap' }));
    const salaryInput = screen.getByLabelText('Gaji per bulan');
    await user.clear(salaryInput);
    await user.type(salaryInput, '8jt');

    await user.click(screen.getByRole('button', { name: 'Lanjut' }));
    await user.click(screen.getByRole('button', { name: 'Lanjut' }));
    await user.click(screen.getByRole('button', { name: 'Lanjut' }));
    await user.click(screen.getByRole('button', { name: 'Lanjut' }));

    mocks.updateHouseholdSetup.mockResolvedValueOnce(undefined);
    await user.click(
      screen.getByRole('button', { name: 'Mulai pakai Pairwise' }),
    );

    await waitFor(() => {
      expect(onCompleted).toHaveBeenCalledTimes(1);
    });

    const finalWallets = await db.wallets.toArray();
    const holding = finalWallets.find((w) => w.kind === 'holding');
    const tunai = finalWallets.find((w) => w.name === 'Tunai');
    const primary = finalWallets.find((w) => w.name === 'Rekening utama');

    expect(holding?.deleted_at).not.toBeNull();
    expect(tunai?.deleted_at).not.toBeNull();
    expect(primary?.deleted_at).toBeNull();

    expect(mocks.setMemberIncome).toHaveBeenLastCalledWith(
      expect.anything(),
      {
        householdId: household.id,
        userId: 'admin-1',
        incomeKind: 'fixed',
        monthlyAllowance: null,
        expectedIncome: 8_000_000n,
      },
      db,
    );
  });

  test('disables Step 2 submit while wallets load and handles Dexie read failure cleanly', async () => {
    const user = userEvent.setup();
    let rejectLoad!: (err: unknown) => void;
    const pendingLoad = new Promise<never>((_res, rej) => {
      rejectLoad = rej;
    });

    const spy = vi.spyOn(db.wallets, 'where').mockReturnValue({
      equals: () => ({
        filter: () => ({
          toArray: () => pendingLoad,
        }),
      }),
    } as unknown as ReturnType<typeof db.wallets.where>);

    renderWithToast(<Setup household={makeHousehold()} />);

    await user.type(screen.getByLabelText('Gaji per bulan'), '8jt');
    await user.click(screen.getByRole('button', { name: 'Lanjut' }));

    expect(screen.getByText('Memuat dompet...')).toBeTruthy();
    const nextBtn = screen.getByRole('button', {
      name: 'Lanjut',
    }) as HTMLButtonElement;
    expect(nextBtn.disabled).toBe(true);

    rejectLoad(new Error('IndexedDB broken'));

    await waitFor(() => {
      expect(screen.queryByText('Memuat dompet...')).toBeNull();
      const alertText = screen.getByRole('alert').textContent ?? '';
      expect(alertText.length).toBeGreaterThan(0);
      expect(alertText).not.toContain('IndexedDB broken');
    });

    spy.mockRestore();
  });

  test('reactively updates Step 2 when synced wallets arrive after Setup mounts', async () => {
    const user = userEvent.setup();
    const household = makeHousehold();
    const onCompleted = vi.fn();

    renderWithToast(
      <Setup
        household={household}
        currentUserId="admin-1"
        onCompleted={onCompleted}
      />,
    );

    // Let initial empty query settle while filling Step 1, then simulate async pullChanges arrival.
    await user.type(screen.getByLabelText('Gaji per bulan'), '8jt');
    await waitFor(async () => {
      expect(await db.wallets.count()).toBe(0);
    });

    await db.wallets.bulkPut([
      {
        id: crypto.randomUUID(),
        household_id: household.id,
        name: 'BCA Keluarga',
        kind: 'bank',
        owner_user_id: null,
        currency: 'IDR',
        opening_balance: '1500000',
        reconciled_on: null,
        sort_order: 0,
        hlc: '2026-12-01T00:00:00.000Z:0000:node-1',
        updated_by: 'admin-1',
        deleted_at: null,
        server_seq: 1,
        created_at: '2026-12-01T00:00:00.000Z',
      },
      {
        id: crypto.randomUUID(),
        household_id: household.id,
        name: 'Dompet Tunai',
        kind: 'cash',
        owner_user_id: null,
        currency: 'IDR',
        opening_balance: '300000',
        reconciled_on: null,
        sort_order: 1,
        hlc: '2026-12-01T00:00:01.000Z:0000:node-1',
        updated_by: 'admin-1',
        deleted_at: null,
        server_seq: 2,
        created_at: '2026-12-01T00:00:01.000Z',
      },
    ]);

    await user.click(screen.getByRole('button', { name: 'Lanjut' }));

    await waitFor(() => {
      expect(screen.getByDisplayValue('BCA Keluarga')).toBeTruthy();
      expect(screen.getByDisplayValue('Dompet Tunai')).toBeTruthy();
    });

    const syncedPrimary = screen.getByDisplayValue(
      'BCA Keluarga',
    ) as HTMLInputElement;
    const syncedCash = screen.getByDisplayValue(
      'Dompet Tunai',
    ) as HTMLInputElement;
    expect(syncedPrimary.readOnly).toBe(true);
    expect(syncedCash.readOnly).toBe(true);
    expect(screen.getByDisplayValue('Rp1.500.000')).toBeTruthy();
    expect(screen.getByDisplayValue('Rp300.000')).toBeTruthy();

    expect(screen.queryByDisplayValue('Rekening utama')).toBeNull();
    expect(screen.queryByDisplayValue('Tunai')).toBeNull();

    const extraNameInput = screen.getByLabelText(
      'Nama dompet 3',
    ) as HTMLInputElement;
    expect(extraNameInput.value).toBe('');
    expect(extraNameInput.readOnly).toBe(false);

    await user.click(screen.getByRole('button', { name: 'Lanjut' }));
    await user.click(screen.getByRole('button', { name: 'Lanjut' }));
    await user.type(screen.getByLabelText('Dapur'), '1jt');
    await user.click(screen.getByRole('button', { name: 'Lanjut' }));
    await user.click(
      screen.getByRole('button', { name: 'Mulai pakai Pairwise' }),
    );

    await waitFor(() => {
      expect(onCompleted).toHaveBeenCalledTimes(1);
    });

    const dailyAfterSync = (await db.wallets.toArray()).filter(
      (w) => w.kind !== 'savings' && w.deleted_at === null,
    );
    expect(dailyAfterSync).toHaveLength(2);
  });

  test('preserves manually edited drafts if synced wallets arrive after user edits Step 2', async () => {
    const user = userEvent.setup();
    const household = makeHousehold();

    renderWithToast(<Setup household={household} currentUserId="admin-1" />);

    await user.type(screen.getByLabelText('Gaji per bulan'), '8jt');
    await user.click(screen.getByRole('button', { name: 'Lanjut' }));

    await waitFor(() => {
      expect(screen.getByDisplayValue('Rekening utama')).toBeTruthy();
    });

    const firstDraft = screen.getByLabelText('Nama dompet 1');
    await user.clear(firstDraft);
    await user.type(firstDraft, 'Mandiri Pribadi');

    await db.wallets.bulkPut([
      {
        id: crypto.randomUUID(),
        household_id: household.id,
        name: 'BCA Bersama',
        kind: 'bank',
        owner_user_id: null,
        currency: 'IDR',
        opening_balance: '900000',
        reconciled_on: null,
        sort_order: 0,
        hlc: '2026-12-01T00:00:00.000Z:0000:node-1',
        updated_by: 'partner-1',
        deleted_at: null,
        server_seq: 1,
        created_at: '2026-12-01T00:00:00.000Z',
      },
    ]);

    await waitFor(() => {
      expect(screen.getByDisplayValue('BCA Bersama')).toBeTruthy();
    });
    expect(screen.getByDisplayValue('Mandiri Pribadi')).toBeTruthy();
    expect(screen.getByDisplayValue('Tunai')).toBeTruthy();
  });
});
