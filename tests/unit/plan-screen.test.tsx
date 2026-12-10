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
import { periodFor } from '../../src/lib/period';
import { writeLocal } from '../../src/sync/local-write';
import { SheetProvider, ToastProvider } from '../../src/ui/primitives';

const mocks = vi.hoisted(() => ({
  getAppDatabase: vi.fn(),
  notifySyncWrite: vi.fn(),
  getSupabase: vi.fn(() => ({ auth: {}, from: vi.fn(), rpc: vi.fn() })),
  updateHouseholdSetup: vi.fn(),
  setMemberIncome: vi.fn(),
}));

vi.mock('../../src/auth/session', () => ({
  getAppDatabase: mocks.getAppDatabase,
  notifySyncWrite: mocks.notifySyncWrite,
}));

vi.mock('../../src/lib/supabase', () => ({
  getSupabase: mocks.getSupabase,
}));

vi.mock('../../src/household/household', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../../src/household/household')>();
  return {
    ...actual,
    updateHouseholdSetup: mocks.updateHouseholdSetup,
    setMemberIncome: mocks.setMemberIncome,
  };
});

import { Plan } from '../../src/screens/Plan';
import { BillSheet } from '../../src/sheets/BillSheet';
import { CategorySheet } from '../../src/sheets/CategorySheet';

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

async function seedSamplePlanData(database: AppDatabase) {
  const period = periodFor(25, TODAY);

  await writeLocal(database, 'wallets', {
    id: 'w-bca',
    household_id: HOUSEHOLD_ID,
    name: 'BCA Kamu',
    kind: 'bank',
    owner_user_id: null,
    currency: 'IDR',
    opening_balance: '1000000',
    reconciled_on: null,
    sort_order: 0,
    deleted_at: null,
    created_at: '2026-11-25T00:00:00.000Z',
  });
  await writeLocal(database, 'wallets', {
    id: 'w-bri',
    household_id: HOUSEHOLD_ID,
    name: 'BRI Rina',
    kind: 'bank',
    owner_user_id: null,
    currency: 'IDR',
    opening_balance: '500000',
    reconciled_on: null,
    sort_order: 1,
    deleted_at: null,
    created_at: '2026-11-25T00:00:01.000Z',
  });
  await writeLocal(database, 'wallets', {
    id: 'w-hold-rina',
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

  await writeLocal(database, 'goals', {
    id: 'g-darurat',
    household_id: HOUSEHOLD_ID,
    name: 'Dana darurat',
    kind: 'emergency',
    target_amount: null,
    target_months: 6,
    deadline: null,
    monthly_contribution: '1000000',
    opening_amount: '21200000',
    sort_order: 0,
    deleted_at: null,
    created_at: '2026-11-25T00:00:00.000Z',
  });
  await writeLocal(database, 'goals', {
    id: 'g-sekolah',
    household_id: HOUSEHOLD_ID,
    name: 'Sekolah anak',
    kind: 'regular',
    target_amount: '15000000',
    target_months: null,
    deadline: '2027-07',
    monthly_contribution: '900000',
    opening_amount: '6500000',
    sort_order: 1,
    deleted_at: null,
    created_at: '2026-11-25T00:00:01.000Z',
  });

  const cats = [
    { id: 'cat-dapur', name: 'Dapur', plan: '1500000', sort: 0 },
    { id: 'cat-jajan', name: 'Jajan', plan: '600000', sort: 1 },
    { id: 'cat-trans', name: 'Transportasi', plan: '500000', sort: 2 },
    { id: 'cat-anak', name: 'Anak', plan: '450000', sort: 3 },
    { id: 'cat-lain', name: 'Lain-lain', plan: '280000', sort: 4 },
  ];

  for (const c of cats) {
    await writeLocal(database, 'categories', {
      id: c.id,
      household_id: HOUSEHOLD_ID,
      name: c.name,
      kind: 'expense',
      parent_id: null,
      icon: null,
      group_kind: null,
      sort_order: c.sort,
      deleted_at: null,
      created_at: '2026-11-25T00:00:00.000Z',
    });
    await writeLocal(database, 'budgets', {
      id: `bud-${c.id}`,
      household_id: HOUSEHOLD_ID,
      category_id: c.id,
      period_start: period.start,
      amount: c.plan,
      deleted_at: null,
      created_at: '2026-11-25T00:00:00.000Z',
    });
  }

  const rules = [
    { id: 'r-internet', name: 'Internet', amt: '350000', dom: 27, sub: false, rem: null, sort: 0 },
    { id: 'r-netflix', name: 'Netflix', amt: '65000', dom: 29, sub: true, rem: null, sort: 1 },
    { id: 'r-youtube', name: 'YouTube Premium', amt: '59000', dom: 3, sub: true, rem: null, sort: 2 },
    { id: 'r-spotify', name: 'Spotify', amt: '55000', dom: 6, sub: true, rem: null, sort: 3 },
    { id: 'r-listrik', name: 'Listrik', amt: '420000', dom: 11, sub: false, rem: null, sort: 4 },
    { id: 'r-bpjs', name: 'BPJS', amt: '150000', dom: 15, sub: false, rem: null, sort: 5 },
    { id: 'r-hp', name: 'Cicilan HP', amt: '450000', dom: 20, sub: false, rem: 5, sort: 6 },
  ];

  for (const r of rules) {
    await writeLocal(database, 'recurring_rules', {
      id: r.id,
      household_id: HOUSEHOLD_ID,
      name: r.name,
      amount: r.amt,
      day_of_month: r.dom,
      wallet_id: 'w-bca',
      category_id: null,
      is_subscription: r.sub,
      remaining_count: r.rem,
      sort_order: r.sort,
      deleted_at: null,
      created_at: '2026-11-25T00:00:00.000Z',
    });
  }

  // Mark Internet as paid this period, plus two transactions using Jajan (1 direct, 1 split).
  await writeLocal(database, 'transactions', {
    id: 'tx-bill-internet',
    household_id: HOUSEHOLD_ID,
    kind: 'expense',
    occurred_on: '2026-11-27',
    wallet_id: 'w-bca',
    to_wallet_id: null,
    amount: '350000',
    category_id: null,
    paid_by: ADMIN_ID,
    note: 'Internet',
    tags: [],
    parent_id: null,
    splits: null,
    goal_id: null,
    rule_id: 'r-internet',
    deleted_at: null,
    created_at: '2026-11-27T07:55:00.000Z',
  });

  await writeLocal(database, 'transactions', {
    id: 'tx-jajan-1',
    household_id: HOUSEHOLD_ID,
    kind: 'expense',
    occurred_on: '2026-12-02',
    wallet_id: 'w-bca',
    to_wallet_id: null,
    amount: '520000',
    category_id: 'cat-jajan',
    paid_by: ADMIN_ID,
    note: 'Makan di luar',
    tags: [],
    parent_id: null,
    splits: null,
    goal_id: null,
    rule_id: null,
    deleted_at: null,
    created_at: '2026-12-02T12:00:00.000Z',
  });

  await writeLocal(database, 'transactions', {
    id: 'tx-split-1',
    household_id: HOUSEHOLD_ID,
    kind: 'expense',
    occurred_on: '2026-12-05',
    wallet_id: 'w-bca',
    to_wallet_id: null,
    amount: '420000',
    category_id: 'cat-dapur',
    paid_by: PARTNER_ID,
    note: 'Belanja bulanan',
    tags: [],
    parent_id: null,
    splits: [
      { category_id: 'cat-dapur', amount: '300000' },
      { category_id: 'cat-jajan', amount: '120000' },
    ],
    goal_id: null,
    rule_id: null,
    deleted_at: null,
    created_at: '2026-12-05T16:30:00.000Z',
  });
}

function renderPlan(
  household: Household = makeHousehold(),
  currentUserId = ADMIN_ID,
  onHouseholdUpdated: () => Promise<void> | void = vi.fn(),
) {
  return render(
    <NavigationProvider>
      <ToastProvider position="above-nav">
        <SheetProvider>
          <Plan
            household={household}
            currentUserId={currentUserId}
            db={db}
            today={TODAY}
            onHouseholdUpdated={onHouseholdUpdated}
          />
        </SheetProvider>
      </ToastProvider>
    </NavigationProvider>,
  );
}

beforeEach(() => {
  db = createDatabase(`keuangan-plan-screen-test-${crypto.randomUUID()}`);
  mocks.getAppDatabase.mockReturnValue(db);
  mocks.notifySyncWrite.mockReset();
  mocks.updateHouseholdSetup.mockReset().mockResolvedValue(undefined);
  mocks.setMemberIncome.mockReset().mockResolvedValue(undefined);
});

afterEach(async () => {
  cleanup();
  vi.restoreAllMocks();
  db.close();
  await db.delete();
});

describe('Plan screen and sheets', () => {
  test('renders hero income, split chart, key amounts, bills, categories without steppers, and leftover radios for sample data', async () => {
    await seedSamplePlanData(db);
    renderPlan();

    await waitFor(() => {
      expect(screen.getByText('Uang masuk 25 Nov sampai 24 Des')).toBeTruthy();
      expect(screen.getByText('Rp9.500.000')).toBeTruthy();
    });

    const splitBar = screen.getByRole('img', {
      name: 'Uang masuk Rp9.500.000: tabungan Rp1.900.000, tagihan dan biaya tahunan Rp1.549.000, belanja harian Rp3.330.000, cadangan Rp2.721.000.',
    });
    expect(splitBar.classList.contains('split')).toBe(true);

    const hkeys = document.querySelector('.hkeys') as HTMLElement;
    expect(hkeys).not.toBeNull();
    expect(within(hkeys).getByText('Tabungan')).toBeTruthy();
    expect(within(hkeys).getByText('Rp1.900.000')).toBeTruthy();
    expect(within(hkeys).getByText('Tagihan dan biaya tahunan')).toBeTruthy();
    expect(within(hkeys).getByText('Rp1.549.000')).toBeTruthy();
    expect(within(hkeys).getByText('Belanja harian')).toBeTruthy();
    expect(within(hkeys).getByText('Rp3.330.000')).toBeTruthy();
    expect(within(hkeys).getByText('Cadangan')).toBeTruthy();
    expect(within(hkeys).getByText('Rp2.721.000')).toBeTruthy();

    expect(
      screen.queryByText('Rencana melebihi uang masuk'),
    ).toBeNull();
    expect(
      screen.getByText(/Tabungan 20% dari uang masuk\./),
    ).toBeTruthy();

    // Bills & subscriptions (and accessible name space between right and rightMeta)
    expect(screen.getByText('Tagihan bulanan')).toBeTruthy();
    expect(screen.getByText('Langganan')).toBeTruthy();
    expect(screen.getByText(/Tanggal 27, setiap bulan/)).toBeTruthy();
    expect(screen.getByText('sudah dibayar')).toBeTruthy();
    expect(screen.getByText(/Tanggal 20, sisa 5 kali/)).toBeTruthy();
    expect(
      screen.getByRole('button', {
        name: /Internet Tanggal 27, setiap bulan Rp350\.000 sudah dibayar/,
      }),
    ).toBeTruthy();

    // Categories are clickable rows without +/- steppers; Jajan spent 520k + 120k = 640k > 600k
    expect(screen.getByText('Belanja harian per kategori')).toBeTruthy();
    expect(screen.getByText(/Sudah keluar Rp640\.000/)).toBeTruthy();
    expect(screen.getByText(/lewat Rp40\.000/)).toBeTruthy();
    expect(
      screen.getByRole('button', {
        name: /Jajan .* Rp600\.000 rencana/,
      }),
    ).toBeTruthy();
    expect(document.querySelector('.stepper')).toBeNull();
    expect(screen.queryByRole('button', { name: '+' })).toBeNull();
    expect(screen.queryByRole('button', { name: '−' })).toBeNull();

    // Admin can click both income rows and radios are enabled
    expect(screen.getByRole('button', { name: /Kamu, gaji tetap/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Rina, penghasilan tidak tetap/ })).toBeTruthy();

    const saveRadio = screen.getByRole('radio', { name: /Pindah ke tabungan/ }) as HTMLInputElement;
    const keepRadio = screen.getByRole('radio', { name: /Biarkan di dompet/ }) as HTMLInputElement;
    expect(saveRadio.checked).toBe(true);
    expect(saveRadio.disabled).toBe(false);
    expect(keepRadio.disabled).toBe(false);
  });

  test('shows Kurang in hero and red deficit notice when plan exceeds income', async () => {
    await seedSamplePlanData(db);
    // Lower household income below save + bills + category budgets (e.g. 5.000.000 total)
    const household = makeHousehold({
      members: [
        {
          userId: ADMIN_ID,
          displayName: 'Budi',
          role: 'admin',
          incomeKind: 'fixed',
          monthlyAllowance: null,
          expectedIncome: 3_500_000n,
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
    });
    // Income = 5.000.000, saveTarget = max(1.000.000, 1.900.000 goals) = 1.900.000, plan = 4.879.000 -> reserve = -1.779.000
    renderPlan(household);

    await waitFor(() => {
      expect(screen.getByText('Rencana melebihi uang masuk')).toBeTruthy();
    });

    expect(
      screen.getByText(
        'Kurang Rp1.779.000. Kurangi rencana belanja harian sampai angka ini habis.',
      ),
    ).toBeTruthy();
    expect(
      screen.getByText(/dinaikkan mengikuti setoran rutin semua tujuan/),
    ).toBeTruthy();

    const warnItem = document.querySelector('.hkeys li.warnk') as HTMLElement;
    expect(warnItem).not.toBeNull();
    expect(within(warnItem).getByText('Kurang')).toBeTruthy();
    expect(within(warnItem).getByText('Rp1.779.000')).toBeTruthy();
  });

  test('validates empty amount and missing remaining count in BillSheet and saves new/edited/deleted rules', async () => {
    await seedSamplePlanData(db);
    renderPlan();

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Tambah tagihan' })).toBeTruthy();
    });

    // Empty name & invalid day validation in BillSheet
    fireEvent.click(screen.getByRole('button', { name: 'Tambah tagihan' }));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: 'Tambah tagihan' })).toBeTruthy();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Tambah' }));
    expect(within(dialog).getByRole('alert').textContent).toBe(
      'Tulis namanya dulu.',
    );

    // Name present, empty amount -> exact prototype error
    fireEvent.change(within(dialog).getByLabelText('Nama'), {
      target: { value: 'Air PDAM' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Tambah' }));
    expect(within(dialog).getByRole('alert').textContent).toBe(
      'Tulis jumlahnya dulu. Contoh: 150rb.',
    );

    // Invalid day (32) -> exact prototype error
    fireEvent.change(within(dialog).getByLabelText('Jumlah per bulan'), {
      target: { value: '150rb' },
    });
    fireEvent.change(within(dialog).getByLabelText('Tanggal jatuh tempo'), {
      target: { value: '32' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Tambah' }));
    expect(within(dialog).getByRole('alert').textContent).toBe(
      'Tanggal harus angka 1 sampai 31.',
    );

    // Valid day, select "Beberapa kali" without remaining count
    fireEvent.change(within(dialog).getByLabelText('Tanggal jatuh tempo'), {
      target: { value: '12' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Beberapa kali' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Tambah' }));
    expect(within(dialog).getByRole('alert').textContent).toBe(
      'Tulis sisa berapa kali, minimal 1.',
    );

    // Fill remaining count, switch to Langganan and save
    fireEvent.change(within(dialog).getByLabelText('Sisa berapa kali'), {
      target: { value: '4' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Langganan' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Tambah' }));

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });

    // Total bills was 1.549.000 + 150.000 = 1.699.000
    expect(screen.getByRole('status').textContent).toBe(
      'Air PDAM ditambahkan ke langganan. Rencana tagihan sekarang Rp1.699.000.',
    );

    const savedRules = await db.recurring_rules
      .filter((r) => r.deleted_at === null && r.name === 'Air PDAM')
      .toArray();
    expect(savedRules).toHaveLength(1);
    expect(savedRules[0].amount).toBe('150000');
    expect(savedRules[0].day_of_month).toBe(12);
    expect(savedRules[0].is_subscription).toBe(true);
    expect(savedRules[0].remaining_count).toBe(4);

    // Edit & delete the newly added subscription
    fireEvent.click(screen.getByRole('button', { name: /Air PDAM/ }));
    const editDialog = screen.getByRole('dialog');
    expect(within(editDialog).getByRole('heading', { name: 'Ubah Air PDAM' })).toBeTruthy();

    fireEvent.click(within(editDialog).getByRole('button', { name: 'Hapus langganan' }));
    const confirmDialog = screen.getByRole('dialog');
    fireEvent.click(within(confirmDialog).getByRole('button', { name: 'Hapus' }));

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(screen.getByRole('status').textContent).toBe(
      'Air PDAM dihapus dari tagihan.',
    );

    const afterDelete = await db.recurring_rules.get(savedRules[0].id);
    expect(afterDelete?.deleted_at).not.toBeNull();
  });

  test('edits Jajan plan with pace toast and creates new expense category with group_kind null', async () => {
    await seedSamplePlanData(db);
    renderPlan();

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Jajan/ })).toBeTruthy();
    });

    // Update Jajan plan from 600rb to 800rb; total spent so far = 520k+120k+300k (dapur) + 350k (bill) = 1.290k;
    // total plan = 1.549k + (1.500k + 800k + 500k + 450k + 280k) = 5.079k -> enough until payday
    fireEvent.click(screen.getByRole('button', { name: /Jajan/ }));
    const dialog = screen.getByRole('dialog');
    expect(
      within(dialog).getByRole('heading', { name: 'Ubah kategori Jajan' }),
    ).toBeTruthy();

    fireEvent.change(within(dialog).getByLabelText('Rencana per periode'), {
      target: { value: '800rb' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Simpan perubahan' }));

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });

    expect(screen.getByRole('status').textContent).toBe(
      'Rencana Jajan Rp800.000. Rencana cukup sampai gajian.',
    );

    // Reduce Dapur & Transportasi budgets so remaining budget runs out before payday:
    // total plan becomes 3.279.000, left = 790.000, rate = 940.000/14 => lastDay = 25 (< 30), outDate = 20 Des.
    fireEvent.click(screen.getByRole('button', { name: /Dapur/ }));
    const dapurDialog = screen.getByRole('dialog');
    fireEvent.change(within(dapurDialog).getByLabelText('Rencana per periode'), {
      target: { value: '100rb' },
    });
    fireEvent.click(within(dapurDialog).getByRole('button', { name: 'Simpan perubahan' }));

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });

    fireEvent.click(screen.getByRole('button', { name: /Transportasi/ }));
    const transDialog = screen.getByRole('dialog');
    fireEvent.change(within(transDialog).getByLabelText('Rencana per periode'), {
      target: { value: '100rb' },
    });
    fireEvent.click(within(transDialog).getByRole('button', { name: 'Simpan perubahan' }));

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });

    expect(screen.getByRole('status').textContent).toBe(
      'Rencana Transportasi Rp100.000. Rencana belanja habis 20 Des.',
    );

    // Adding a duplicate category name (trimmed, case-insensitive) fails; adding a fresh one creates kind='expense', group_kind=null
    fireEvent.click(screen.getByRole('button', { name: 'Tambah kategori' }));
    const addDialog = screen.getByRole('dialog');
    fireEvent.change(within(addDialog).getByLabelText('Nama kategori'), {
      target: { value: '  jajan  ' },
    });
    fireEvent.click(within(addDialog).getByRole('button', { name: 'Tambah' }));
    await waitFor(() => {
      expect(within(addDialog).getByRole('alert').textContent).toBe(
        'Kategori jajan sudah ada.',
      );
    });

    fireEvent.change(within(addDialog).getByLabelText('Nama kategori'), {
      target: { value: 'Kesehatan' },
    });
    fireEvent.change(within(addDialog).getByLabelText('Rencana per periode'), {
      target: { value: '300rb' },
    });
    fireEvent.click(within(addDialog).getByRole('button', { name: 'Tambah' }));

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });

    const newCats = await db.categories
      .filter((c) => c.deleted_at === null && c.name === 'Kesehatan')
      .toArray();
    expect(newCats).toHaveLength(1);
    expect(newCats[0].kind).toBe('expense');
    expect(newCats[0].group_kind).toBeNull();
  });

  test('requires target category when deleting a category used by 2 transactions (including splits) and remaps on confirm', async () => {
    await seedSamplePlanData(db);
    renderPlan();

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Jajan/ })).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: /Jajan/ }));
    const editDialog = screen.getByRole('dialog');
    fireEvent.click(within(editDialog).getByRole('button', { name: 'Hapus kategori' }));

    await waitFor(() => {
      expect(
        within(screen.getByRole('dialog')).getByText(
          '2 catatan memakai Jajan. Pindahkan catatannya ke kategori lain dulu.',
        ),
      ).toBeTruthy();
    });
    const confirmDialog = screen.getByRole('dialog');
    expect(within(confirmDialog).getByRole('group', { name: 'Pindahkan ke' })).toBeTruthy();

    // Deleting without selecting target shows exact prototype error
    fireEvent.click(within(confirmDialog).getByRole('button', { name: 'Hapus' }));
    expect(within(confirmDialog).getByRole('alert').textContent).toBe(
      'Pilih kategori tujuan untuk 2 catatan.',
    );

    // Select Dapur and confirm
    fireEvent.click(within(confirmDialog).getByRole('button', { name: 'Dapur' }));
    fireEvent.click(within(confirmDialog).getByRole('button', { name: 'Hapus' }));

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });

    expect(screen.getByRole('status').textContent).toBe(
      'Jajan dihapus. 2 catatan dipindah ke Dapur.',
    );

    const jajanRow = await db.categories.get('cat-jajan');
    expect(jajanRow?.deleted_at).not.toBeNull();

    const movedTx = await db.transactions.get('tx-jajan-1');
    expect(movedTx?.category_id).toBe('cat-dapur');

    // Split transaction {Dapur 300k, Jajan 120k} merged into single Dapur 420k (splits = null)
    const movedSplitTx = await db.transactions.get('tx-split-1');
    expect(movedSplitTx?.category_id).toBe('cat-dapur');
    expect(movedSplitTx?.splits).toBeNull();
  });

  test('disables leftover radios for non-admin member, restricts partner income row, and allows admin to toggle leftover', async () => {
    await seedSamplePlanData(db);
    const onHouseholdUpdated = vi.fn().mockResolvedValue(undefined);
    const memberHousehold = makeHousehold({ role: 'member' });

    const { unmount } = renderPlan(memberHousehold, PARTNER_ID, onHouseholdUpdated);

    await waitFor(() => {
      expect(screen.getByText('Kalau ada sisa di akhir bulan')).toBeTruthy();
    });

    const saveRadio = screen.getByRole('radio', { name: /Pindah ke tabungan/ }) as HTMLInputElement;
    const keepRadio = screen.getByRole('radio', { name: /Biarkan di dompet/ }) as HTMLInputElement;
    expect(saveRadio.disabled).toBe(true);
    expect(keepRadio.disabled).toBe(true);
    expect(screen.getByText('Hanya admin yang bisa mengubah ini.')).toBeTruthy();

    // Member can click their own row (Rina) but NOT Budi's row
    expect(screen.getByRole('button', { name: /Kamu, penghasilan tidak tetap/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Budi, gaji tetap/ })).toBeNull();
    expect(screen.getByText('Budi, gaji tetap')).toBeTruthy();

    unmount();

    // Admin can toggle leftoverAction -> calls updateHouseholdSetup, onHouseholdUpdated, and toast
    const adminHousehold = makeHousehold({ role: 'admin' });
    renderPlan(adminHousehold, ADMIN_ID, onHouseholdUpdated);

    await waitFor(() => {
      expect(screen.getByRole('radio', { name: /Biarkan di dompet/ })).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('radio', { name: /Biarkan di dompet/ }));

    await waitFor(() => {
      expect(mocks.updateHouseholdSetup).toHaveBeenCalledWith(
        expect.anything(),
        HOUSEHOLD_ID,
        { settings: { leftoverAction: 'keep' } },
        db,
      );
      expect(onHouseholdUpdated).toHaveBeenCalledTimes(1);
    });
    expect(screen.getByRole('status').textContent).toBeTruthy();
  });

  test('shows missing salary subtitle and updates member income via IncomeSheet including holding wallet creation', async () => {
    await seedSamplePlanData(db);
    const onHouseholdUpdated = vi.fn().mockResolvedValue(undefined);
    const household = makeHousehold({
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
          incomeKind: 'irregular',
          monthlyAllowance: 1_500_000n,
          expectedIncome: null,
        },
      ],
    });

    renderPlan(household, ADMIN_ID, onHouseholdUpdated);

    await waitFor(() => {
      expect(screen.getByText('Gaji per bulan belum diisi')).toBeTruthy();
    });

    fireEvent.click(
      screen.getByRole('button', { name: /Gaji per bulan belum diisi/ }),
    );
    const dialog = screen.getByRole('dialog');
    expect(
      within(dialog).getByRole('heading', { name: 'Uang masuk Budi' }),
    ).toBeTruthy();

    // Empty fixed salary triggers Step 0 validation message
    fireEvent.click(
      within(dialog).getByRole('button', { name: 'Simpan perubahan' }),
    );
    expect(within(dialog).getByRole('alert').textContent).toBe(
      'Tulis gaji per bulan. Contoh: 8jt.',
    );

    // Fill 8jt and save
    fireEvent.change(within(dialog).getByLabelText('Gaji per bulan'), {
      target: { value: '8jt' },
    });
    fireEvent.click(
      within(dialog).getByRole('button', { name: 'Simpan perubahan' }),
    );

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });

    expect(mocks.setMemberIncome).toHaveBeenCalledWith(
      expect.anything(),
      {
        householdId: HOUSEHOLD_ID,
        userId: ADMIN_ID,
        incomeKind: 'fixed',
        monthlyAllowance: null,
        expectedIncome: 8_000_000n,
      },
      db,
    );
    expect(onHouseholdUpdated).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('status').textContent).toBe(
      'Uang masuk diperbarui.',
    );

    // Reopen Budi's sheet and switch to Tidak tentu -> empty check, then save 4jt and verify Penampung Budi created
    fireEvent.click(
      screen.getByRole('button', { name: /Gaji per bulan belum diisi/ }),
    );
    const dialog2 = screen.getByRole('dialog');
    fireEvent.click(within(dialog2).getByRole('button', { name: 'Tidak tentu' }));

    fireEvent.click(
      within(dialog2).getByRole('button', { name: 'Simpan perubahan' }),
    );
    expect(within(dialog2).getByRole('alert').textContent).toBe(
      'Tulis penghasilan terkecil sebulan. Contoh: 4jt.',
    );

    fireEvent.change(
      within(dialog2).getByLabelText(
        'Penghasilan terkecil sebulan, 6 bulan terakhir',
      ),
      { target: { value: '4jt' } },
    );
    fireEvent.click(
      within(dialog2).getByRole('button', { name: 'Simpan perubahan' }),
    );

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });

    expect(mocks.setMemberIncome).toHaveBeenLastCalledWith(
      expect.anything(),
      {
        householdId: HOUSEHOLD_ID,
        userId: ADMIN_ID,
        incomeKind: 'irregular',
        monthlyAllowance: 4_000_000n,
        expectedIncome: null,
      },
      db,
    );

    const holdingWallets = await db.wallets
      .filter(
        (w) =>
          w.deleted_at === null &&
          w.kind === 'holding' &&
          w.owner_user_id === ADMIN_ID,
      )
      .toArray();
    expect(holdingWallets).toHaveLength(1);
    expect(holdingWallets[0].name).toBe('Penampung Budi');

    // Editing Rina (already irregular with Penampung Rina) does not duplicate holding wallet
    fireEvent.click(
      screen.getByRole('button', { name: /Rina, penghasilan tidak tetap/ }),
    );
    const dialog3 = screen.getByRole('dialog');
    expect(
      within(dialog3).getByRole('heading', { name: 'Uang masuk Rina' }),
    ).toBeTruthy();
    fireEvent.change(
      within(dialog3).getByLabelText(
        'Penghasilan terkecil sebulan, 6 bulan terakhir',
      ),
      { target: { value: '2jt' } },
    );
    fireEvent.click(
      within(dialog3).getByRole('button', { name: 'Simpan perubahan' }),
    );
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });

    const rinaHoldingWallets = await db.wallets
      .filter(
        (w) =>
          w.deleted_at === null &&
          w.kind === 'holding' &&
          w.owner_user_id === PARTNER_ID,
      )
      .toArray();
    expect(rinaHoldingWallets).toHaveLength(1);
  });

  test('deletes unused category without target chips and blocks deleting the last remaining category', async () => {
    await writeLocal(db, 'categories', {
      id: 'cat-1',
      household_id: HOUSEHOLD_ID,
      name: 'Dapur',
      kind: 'expense',
      parent_id: null,
      icon: null,
      group_kind: null,
      sort_order: 0,
      deleted_at: null,
      created_at: '2026-11-25T00:00:00.000Z',
    });
    await writeLocal(db, 'categories', {
      id: 'cat-2',
      household_id: HOUSEHOLD_ID,
      name: 'Jajan',
      kind: 'expense',
      parent_id: null,
      icon: null,
      group_kind: null,
      sort_order: 1,
      deleted_at: null,
      created_at: '2026-11-25T00:00:00.000Z',
    });

    renderPlan();

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Jajan/ })).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: /Jajan/ }));
    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', {
        name: 'Hapus kategori',
      }),
    );

    await waitFor(() => {
      expect(
        within(screen.getByRole('dialog')).getByRole('heading', {
          name: 'Hapus Jajan?',
        }),
      ).toBeTruthy();
    });

    const confirmDialog = screen.getByRole('dialog');
    expect(
      within(confirmDialog).queryByRole('group', { name: 'Pindahkan ke' }),
    ).toBeNull();
    fireEvent.click(within(confirmDialog).getByRole('button', { name: 'Hapus' }));

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(screen.getByRole('status').textContent).toBe('Jajan dihapus.');

    // Only Dapur remains -> last category cannot be deleted
    fireEvent.click(screen.getByRole('button', { name: /Dapur/ }));
    const lastDialog = screen.getByRole('dialog');
    await waitFor(() => {
      expect(
        within(lastDialog).getByText(
          'Kategori terakhir tidak bisa dihapus.',
        ),
      ).toBeTruthy();
    });
    expect(
      within(lastDialog).queryByRole('button', { name: 'Hapus kategori' }),
    ).toBeNull();
  });

  test('BillSheet resolves live daily wallet when submitted before walletsQuery settles and blocks save on query error', async () => {
    await seedSamplePlanData(db);
    const household = makeHousehold();
    const onClose = vi.fn();

    // 1. Submit immediately while walletsQuery is still undefined -> resolves w-bca instead of null
    const { unmount } = render(
      <ToastProvider position="above-nav">
        <SheetProvider>
          <BillSheet
            mode={{ new: { isSubscription: false } }}
            household={household}
            db={db}
            today={TODAY}
            onClose={onClose}
          />
        </SheetProvider>
      </ToastProvider>,
    );

    fireEvent.change(screen.getByLabelText('Nama'), {
      target: { value: 'PAM Cepat' },
    });
    fireEvent.change(screen.getByLabelText('Jumlah per bulan'), {
      target: { value: '120rb' },
    });
    fireEvent.change(screen.getByLabelText('Tanggal jatuh tempo'), {
      target: { value: '8' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Tambah' }));

    await waitFor(() => {
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    const createdRules = await db.recurring_rules
      .filter((r) => r.deleted_at === null && r.name === 'PAM Cepat')
      .toArray();
    expect(createdRules).toHaveLength(1);
    expect(createdRules[0].wallet_id).toBe('w-bca');
    unmount();

    // 2. When walletsQuery errors, submit shows error and does not save
    vi.spyOn(db.wallets, 'where').mockImplementation(() => {
      throw new Error('indexeddb failure');
    });
    const onCloseError = vi.fn();
    render(
      <ToastProvider position="above-nav">
        <SheetProvider>
          <BillSheet
            mode={{ new: { isSubscription: false } }}
            household={household}
            db={db}
            today={TODAY}
            onClose={onCloseError}
          />
        </SheetProvider>
      </ToastProvider>,
    );

    await waitFor(() => {
      expect(screen.getByLabelText('Nama')).toBeTruthy();
    });

    fireEvent.change(screen.getByLabelText('Nama'), {
      target: { value: 'Tagihan Gagal' },
    });
    fireEvent.change(screen.getByLabelText('Jumlah per bulan'), {
      target: { value: '50rb' },
    });
    fireEvent.change(screen.getByLabelText('Tanggal jatuh tempo'), {
      target: { value: '5' },
    });

    await waitFor(() => {
      fireEvent.click(screen.getByRole('button', { name: 'Tambah' }));
      expect(screen.getByRole('alert').textContent).toBe(
        'Belum bisa memuat dompet. Coba lagi.',
      );
    });

    expect(onCloseError).not.toHaveBeenCalled();
    const failedRules = await db.recurring_rules
      .filter((r) => r.deleted_at === null && r.name === 'Tagihan Gagal')
      .toArray();
    expect(failedRules).toHaveLength(0);
  });

  test('CategorySheet preserves existing budget when submitted before useLiveQuery resolves without initialPlan', async () => {
    await seedSamplePlanData(db);
    const household = makeHousehold();
    const jajanCat = await db.categories.get('cat-jajan');
    expect(jajanCat).toBeDefined();
    const onClose = vi.fn();

    render(
      <ToastProvider position="above-nav">
        <SheetProvider>
          <CategorySheet
            mode={{ edit: jajanCat! }}
            household={household}
            db={db}
            today={TODAY}
            onClose={onClose}
          />
        </SheetProvider>
      </ToastProvider>,
    );

    // Rename immediately before queryData settles without touching Rencana per periode
    fireEvent.change(screen.getByLabelText('Nama kategori'), {
      target: { value: 'Jajan Sore' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Simpan perubahan' }));

    await waitFor(() => {
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    expect(screen.getByRole('status').textContent).toMatch(
      /^Rencana Jajan Sore Rp600\.000\./,
    );
    const updatedBudgets = await db.budgets
      .filter((b) => b.deleted_at === null && b.category_id === 'cat-jajan')
      .toArray();
    expect(updatedBudgets).toHaveLength(1);
    expect(updatedBudgets[0].amount).toBe('600000');
  });

  test('shows installment ratio sentence, lunas month, >40% red notice opening payoff, and annual costs card', async () => {
    await seedSamplePlanData(db);
    // Add Cicilan motor (850k, 14 left, 16M / 24) and Cicilan HP (450k, 5 left, 4.5M / 12)
    await writeLocal(db, 'recurring_rules', {
      id: 'rule-motor',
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
      sort_order: 10,
      deleted_at: null,
      created_at: '2026-11-25T00:00:00.000Z',
    });
    await db.recurring_rules.update('r-hp', {
      loan_principal: '4500000',
      loan_total_count: 12,
    });
    await writeLocal(db, 'goals', {
      id: 'g-stnk',
      household_id: HOUSEHOLD_ID,
      name: 'Pajak motor',
      kind: 'annual',
      target_amount: '450000',
      target_months: null,
      deadline: '2027-03',
      monthly_contribution: '0',
      opening_amount: '150000',
      sort_order: 5,
      deleted_at: null,
      created_at: '2026-11-25T00:00:00.000Z',
    });

    function NavProbe() {
      const { state } = useNavigation();
      return <output data-testid="nav-top">{state.stack[state.stack.length - 1] ?? state.tab}</output>;
    }

    render(
      <NavigationProvider initialTab="plan">
        <ToastProvider position="above-nav">
          <SheetProvider>
            <NavProbe />
            <Plan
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
      expect(
        screen.getByText(
          'Cicilan Rp1.300.000 per bulan, 14% dari uang masuk. Batas yang disarankan 30%.',
        ),
      ).toBeTruthy();
    });
    expect(
      screen.getByText('Tanggal 18, sisa 14 kali, lunas Jan 2028'),
    ).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Biaya tahunan' })).toBeTruthy();
    expect(
      screen.getByText(
        'Mar 2027, terkumpul Rp150.000. Disisihkan Rp100.000 per bulan.',
      ),
    ).toBeTruthy();

    // Add a Rp2.650.000 installment (30 left) -> 3.950.000 / 9.500.000 = 42% -> red notice + payoff button
    await writeLocal(db, 'recurring_rules', {
      id: 'rule-bank',
      household_id: HOUSEHOLD_ID,
      name: 'Pinjaman bank',
      amount: '2650000',
      day_of_month: 22,
      wallet_id: 'w-bca',
      category_id: null,
      is_subscription: false,
      remaining_count: 30,
      loan_principal: null,
      loan_total_count: null,
      sort_order: 12,
      deleted_at: null,
      created_at: '2026-11-25T00:00:00.000Z',
    });

    await waitFor(() => {
      expect(screen.getByText('Cicilan memakai 42% uang masuk')).toBeTruthy();
    });
    const payoffBtn = screen.getByRole('button', { name: 'Rencana pelunasan' });
    fireEvent.click(payoffBtn);
    expect(screen.getByTestId('nav-top').textContent).toBe('payoff');
  });

  test('BillSheet displays live loan reading, validates 3 loan errors with focus, and clears loan on monthly switch', async () => {
    await seedSamplePlanData(db);
    const motor = await writeLocal(db, 'recurring_rules', {
      id: 'rule-motor',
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
      sort_order: 10,
      deleted_at: null,
      created_at: '2026-11-25T00:00:00.000Z',
    });
    const onClose = vi.fn();

    render(
      <ToastProvider position="above-nav">
        <SheetProvider>
          <BillSheet
            mode={{ edit: motor }}
            household={makeHousehold()}
            db={db}
            today={TODAY}
            onClose={onClose}
          />
        </SheetProvider>
      </ToastProvider>,
    );

    await waitFor(() => {
      expect(
        screen.getByText(
          /Total dibayar Rp20\.400\.000 untuk pinjaman Rp16\.000\.000\. Bunga dan biaya Rp4\.400\.000, sekitar 28% dari pinjaman\./,
        ),
      ).toBeTruthy();
    });

    const prinInput = screen.getByLabelText('Pinjaman awal, boleh kosong');
    const totInput = screen.getByLabelText(
      'Jumlah kali seluruhnya, boleh kosong',
    );

    // 1. total < remaining
    fireEvent.change(totInput, { target: { value: '10' } });
    fireEvent.click(screen.getByRole('button', { name: 'Simpan perubahan' }));
    expect(screen.getByRole('alert').textContent).toBe(
      'Jumlah kali seluruhnya tidak boleh lebih kecil dari sisa 14 kali.',
    );
    expect(document.activeElement).toBe(totInput);

    // 2. one filled, one empty
    fireEvent.change(totInput, { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Simpan perubahan' }));
    expect(screen.getByRole('alert').textContent).toBe(
      'Isi pinjaman awal dan jumlah kali seluruhnya, atau kosongkan keduanya.',
    );
    expect(document.activeElement).toBe(totInput);

    // 3. principal > amount * total
    fireEvent.change(totInput, { target: { value: '20' } });
    fireEvent.change(prinInput, { target: { value: '20jt' } });
    fireEvent.click(screen.getByRole('button', { name: 'Simpan perubahan' }));
    expect(screen.getByRole('alert').textContent).toBe(
      'Pinjaman awal lebih besar dari total cicilan Rp17.000.000. Periksa lagi angkanya.',
    );
    expect(document.activeElement).toBe(prinInput);

    // 4. unparseable/zero principal with empty total surfaces inline error instead of silently dropping
    fireEvent.change(totInput, { target: { value: '' } });
    fireEvent.change(prinInput, { target: { value: 'abc' } });
    fireEvent.click(screen.getByRole('button', { name: 'Simpan perubahan' }));
    expect(screen.getByRole('alert').textContent).toBe(
      'Pinjaman awal belum terbaca. Contoh: 16jt.',
    );
    expect(document.activeElement).toBe(prinInput);

    // Switch to Setiap bulan -> clears remaining_count, loan_principal, loan_total_count
    fireEvent.click(screen.getByRole('button', { name: 'Setiap bulan' }));
    fireEvent.click(screen.getByRole('button', { name: 'Simpan perubahan' }));

    await waitFor(() => {
      expect(onClose).toHaveBeenCalledTimes(1);
    });
    const updated = (await db.recurring_rules.get(motor.id))!;
    expect(updated.remaining_count).toBeNull();
    expect(updated.loan_principal).toBeNull();
    expect(updated.loan_total_count).toBeNull();
  });
});
