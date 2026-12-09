import 'fake-indexeddb/auto';
import { renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { createDatabase, type AppDatabase } from '../../src/db/database';
import type { Household } from '../../src/household/household';
import { goalBalance } from '../../src/lib/savings';
import { computePlanData } from '../../src/plan/usePlan';
import { writeLocal } from '../../src/sync/local-write';
import type { TransactionRow, WalletRow } from '../../src/sync/tables';

const mocks = vi.hoisted(() => ({
  notifySyncWrite: vi.fn(),
  getAppDatabase: vi.fn(),
}));

vi.mock('../../src/auth/session', () => ({
  notifySyncWrite: mocks.notifySyncWrite,
  getAppDatabase: mocks.getAppDatabase,
}));

import { createDebt, payDebt } from '../../src/debts/store';
import {
  deleteAnnual,
  deleteGoal,
  moveGoalMoney,
  payAnnual,
  saveAnnual,
  saveGoal,
  setAsideAnnual,
} from '../../src/savings/store';
import { useSavingsData } from '../../src/savings/useSavings';

const HOUSEHOLD_ID = '22222222-2222-4222-8222-222222222222';
const ADMIN_ID = '11111111-1111-4111-8111-111111111101';
const PARTNER_ID = '11111111-1111-4111-8111-111111111102';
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
      {
        userId: PARTNER_ID,
        displayName: 'Rina',
        role: 'member',
        incomeKind: 'irregular',
        monthlyAllowance: 1_500_000n,
        expectedIncome: null,
      },
    ],
  };
}

let db: AppDatabase;
let bcaWallet: WalletRow;

beforeEach(async () => {
  mocks.notifySyncWrite.mockReset();
  db = createDatabase(`keuangan-savings-store-${crypto.randomUUID()}`);
  mocks.getAppDatabase.mockReturnValue(db);

  bcaWallet = await writeLocal(
    db,
    'wallets',
    {
      id: '33333333-3333-4333-8333-333333333301',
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
    },
    1765000000000,
  );
  await db.outbox.clear();
});

afterEach(async () => {
  await db.delete();
});

async function loadPlan(household: Household) {
  const [
    wallets,
    categories,
    goals,
    recurringRules,
    transactions,
    budgets,
    periodCloses,
  ] = await Promise.all([
    db.wallets.toArray(),
    db.categories.toArray(),
    db.goals.toArray(),
    db.recurring_rules.toArray(),
    db.transactions.toArray(),
    db.budgets.toArray(),
    db.period_closes.toArray(),
  ]);
  return computePlanData({
    household,
    today: TODAY,
    wallets,
    categories,
    goals,
    recurringRules,
    transactions,
    budgets,
    periodCloses,
  });
}

describe('savings/store annual costs', () => {
  test('saveAnnual creates annual goal with collected opening_amount and rejects reducing collected below set-aside transfers', async () => {
    const stnk = await saveAnnual(db, HOUSEHOLD_ID, {
      name: 'Pajak motor',
      amount: 450_000n,
      deadline: '2027-03',
      collected: 150_000n,
    });
    expect(stnk.kind).toBe('annual');
    expect(stnk.opening_amount).toBe('150000');
    expect(stnk.target_amount).toBe('450000');
    expect(stnk.deadline).toBe('2027-03');

    const incomeTx: TransactionRow = await writeLocal(
      db,
      'transactions',
      {
        id: crypto.randomUUID(),
        household_id: HOUSEHOLD_ID,
        kind: 'income',
        occurred_on: '2026-12-01',
        wallet_id: bcaWallet.id,
        to_wallet_id: null,
        amount: '8000000',
        category_id: null,
        paid_by: ADMIN_ID,
        note: 'Gaji',
        tags: [],
        parent_id: null,
        deleted_at: null,
        created_at: '2026-12-01T00:00:00.000Z',
      },
      1765000005000,
    );

    const setTotal = await setAsideAnnual(db, HOUSEHOLD_ID, {
      incomeTx,
      today: TODAY,
      paidBy: ADMIN_ID,
    });
    expect(setTotal).toBe(100_000n);

    // Already set aside 100.000 via transfers, so collected cannot be reduced below 100.000.
    await expect(
      saveAnnual(db, HOUSEHOLD_ID, {
        id: stnk.id,
        name: 'Pajak motor',
        amount: 450_000n,
        deadline: '2027-03',
        collected: 50_000n,
      }),
    ).rejects.toThrow(
      'Yang terkumpul tidak boleh lebih kecil dari yang sudah disisihkan, Rp100.000.',
    );

    // Editing collected to 200.000 reduces opening_amount to 100.000 (100k transfer + 100k opening = 200k).
    const updated = await saveAnnual(db, HOUSEHOLD_ID, {
      id: stnk.id,
      name: 'Pajak motor',
      amount: 450_000n,
      deadline: '2027-03',
      collected: 200_000n,
    });
    expect(updated.opening_amount).toBe('100000');
  });

  test('setAsideAnnual creates one transfer per annual goal with parent_id and keeps pace.left invariant (Focus 2)', async () => {
    const household = makeHousehold();
    // Add one expense category + budget so pace has positive remaining budget.
    const dapur = await writeLocal(
      db,
      'categories',
      {
        id: '44444444-4444-4444-8444-444444444401',
        household_id: HOUSEHOLD_ID,
        name: 'Dapur',
        kind: 'expense',
        parent_id: null,
        icon: null,
        group_kind: 'needs',
        sort_order: 0,
        deleted_at: null,
        created_at: '2026-11-25T00:00:00.000Z',
      },
      1765000001000,
    );
    await writeLocal(
      db,
      'budgets',
      {
        id: crypto.randomUUID(),
        household_id: HOUSEHOLD_ID,
        category_id: dapur.id,
        period_start: '2026-11-25',
        amount: '1500000',
        deleted_at: null,
        created_at: '2026-11-25T00:00:00.000Z',
      },
      1765000002000,
    );

    const stnk = await saveAnnual(db, HOUSEHOLD_ID, {
      name: 'Pajak motor',
      amount: 450_000n,
      deadline: '2027-03',
      collected: 150_000n,
    });
    const spp = await saveAnnual(db, HOUSEHOLD_ID, {
      name: 'Daftar ulang sekolah',
      amount: 1_200_000n,
      deadline: '2027-07',
      collected: 300_000n,
    });
    const pbb = await saveAnnual(db, HOUSEHOLD_ID, {
      name: 'PBB rumah',
      amount: 380_000n,
      deadline: '2027-08',
      collected: 0n,
    });

    const incomeTx = await writeLocal(
      db,
      'transactions',
      {
        id: crypto.randomUUID(),
        household_id: HOUSEHOLD_ID,
        kind: 'income',
        occurred_on: '2026-12-01',
        wallet_id: bcaWallet.id,
        to_wallet_id: null,
        amount: '8000000',
        category_id: null,
        paid_by: ADMIN_ID,
        note: 'Gaji',
        tags: [],
        parent_id: null,
        deleted_at: null,
        created_at: '2026-12-01T00:00:00.000Z',
      },
      1765000003000,
    );

    const planBefore = await loadPlan(household);
    expect(planBefore.annualTotal).toBe(277_000n);
    expect(planBefore.annualSetThisPeriod).toBe(false);
    expect(planBefore.pendingIncome?.annualAmount).toBe(277_000n);

    await db.outbox.clear();
    const total = await setAsideAnnual(db, HOUSEHOLD_ID, {
      incomeTx,
      today: TODAY,
      paidBy: ADMIN_ID,
    });
    expect(total).toBe(277_000n);
    const setAsideOutbox = await db.outbox.toArray();
    expect(
      setAsideOutbox.filter((e) => e.table === 'transactions'),
    ).toHaveLength(3);

    const transfers = (await db.transactions.toArray()).filter(
      (tx) => tx.kind === 'transfer' && tx.parent_id === incomeTx.id,
    );
    expect(transfers).toHaveLength(3);
    expect(new Map(transfers.map((t) => [t.goal_id, t.amount]))).toEqual(
      new Map([
        [stnk.id, '100000'],
        [spp.id, '129000'],
        [pbb.id, '48000'],
      ]),
    );

    const planAfterSetAside = await loadPlan(household);
    expect(planAfterSetAside.annualSetThisPeriod).toBe(true);
    expect(planAfterSetAside.pace.left).toBe(planBefore.pace.left);

    // Pay Pajak motor (currently has 150k opening + 100k transfer = 250k; add 50k opening via edit to test 300k/150k split).
    const stnkWith300 = await saveAnnual(db, HOUSEHOLD_ID, {
      id: stnk.id,
      name: 'Pajak motor',
      amount: 450_000n,
      deadline: '2027-03',
      collected: 300_000n,
    });
    await db.outbox.clear();
    const payRes = await payAnnual(db, HOUSEHOLD_ID, {
      goal: stnkWith300,
      amount: 450_000n,
      shortfallWalletId: bcaWallet.id,
      paidBy: ADMIN_ID,
      occurredOn: TODAY,
    });

    expect(payRes).toEqual({
      fromFund: 300_000n,
      shortfall: 150_000n,
      nextDeadline: '2028-03',
    });
    const payOutbox = await db.outbox.toArray();
    expect(payOutbox.map((e) => e.table)).toEqual([
      'transactions',
      'transactions',
      'goals',
    ]);

    const refreshedStnk = (await db.goals.get(stnk.id))!;
    expect(refreshedStnk.deadline).toBe('2028-03');
    const wallets = await db.wallets.toArray();
    const saveIds = new Set(
      wallets.filter((w) => w.kind === 'savings').map((w) => w.id),
    );
    expect(goalBalance(refreshedStnk, await db.transactions.toArray(), saveIds)).toBe(
      0n,
    );

    // Focus 2: pace.left unchanged by fromFund (300k) and decreases by exact shortfall (150k).
    const planAfterPay = await loadPlan(household);
    expect(planAfterPay.pace.left).toBe(planBefore.pace.left - 150_000n);
  });

  test('deleteAnnual creates Dana darurat via ensureSavings when no other goal exists', async () => {
    const annual = await saveAnnual(db, HOUSEHOLD_ID, {
      name: 'Pajak motor',
      amount: 450_000n,
      deadline: '2027-03',
      collected: 150_000n,
    });

    const result = await deleteAnnual(db, annual.id);
    expect(result.amount).toBe(150_000n);
    expect(result.movedTo).not.toBeNull();
    expect(result.movedTo?.kind).toBe('emergency');
    expect(result.movedTo?.name).toBe('Dana darurat');

    const deletedAnnual = await db.goals.get(annual.id);
    expect(deletedAnnual?.deleted_at).not.toBeNull();

    const emergency = (await db.goals.get(result.movedTo!.id))!;
    const wallets = await db.wallets.toArray();
    const saveIds = new Set(
      wallets.filter((w) => w.kind === 'savings').map((w) => w.id),
    );
    expect(goalBalance(emergency, await db.transactions.toArray(), saveIds)).toBe(
      150_000n,
    );
  });
});

describe('savings/store goals and useSavingsData', () => {
  test('saveGoal, moveGoalMoney, and deleteGoal move balance and reject over-withdrawal', async () => {
    const emergency = await saveGoal(db, HOUSEHOLD_ID, {
      kind: 'emergency',
      name: 'Dana darurat',
      targetMonths: 6,
      monthlyContribution: 1_000_000n,
    });
    const school = await saveGoal(db, HOUSEHOLD_ID, {
      kind: 'regular',
      name: 'Sekolah anak',
      targetAmount: 15_000_000n,
      deadline: '2027-07',
      monthlyContribution: 900_000n,
    });

    await moveGoalMoney(db, HOUSEHOLD_ID, {
      goal: school,
      amount: 500_000n,
      walletId: bcaWallet.id,
      direction: 'in',
      reason: null,
      paidBy: ADMIN_ID,
      occurredOn: TODAY,
    });

    await expect(
      moveGoalMoney(db, HOUSEHOLD_ID, {
        goal: school,
        amount: 600_000n,
        walletId: bcaWallet.id,
        direction: 'out',
        reason: 'Darurat',
        paidBy: ADMIN_ID,
        occurredOn: TODAY,
      }),
    ).rejects.toThrow(/500\.000/);

    await moveGoalMoney(db, HOUSEHOLD_ID, {
      goal: school,
      amount: 100_000n,
      walletId: bcaWallet.id,
      direction: 'out',
      reason: 'Biaya buku',
      paidBy: ADMIN_ID,
      occurredOn: TODAY,
    });

    const txs = await db.transactions.toArray();
    expect(txs).toContainEqual(
      expect.objectContaining({
        kind: 'transfer',
        goal_id: school.id,
        amount: '100000',
        note: 'Ambil Sekolah anak: Biaya buku',
      }),
    );

    // Give school a non-zero opening_amount so deleteGoal must move both transactions AND opening_amount.
    await db.goals.update(school.id, { opening_amount: '250000' });
    await db.outbox.clear();

    // Deleting school with 650k balance (250k opening + 400k transfers) moves both into emergency.
    await expect(deleteGoal(db, school.id, null)).rejects.toThrow();
    await deleteGoal(db, school.id, emergency.id);

    const deleteOutbox = await db.outbox.toArray();
    expect(deleteOutbox.filter((e) => e.table === 'transactions')).toHaveLength(2);
    expect(deleteOutbox.filter((e) => e.table === 'goals')).toHaveLength(2);

    const wallets = await db.wallets.toArray();
    const saveIds = new Set(
      wallets.filter((w) => w.kind === 'savings').map((w) => w.id),
    );
    const updatedEmergency = (await db.goals.get(emergency.id))!;
    expect(updatedEmergency.opening_amount).toBe('250000');
    expect(
      goalBalance(updatedEmergency, await db.transactions.toArray(), saveIds),
    ).toBe(650_000n);
  });

  test('useSavingsData excludes annual goals from goals list and excludes paid-off debts', async () => {
    const household = makeHousehold();
    const emergency = await saveGoal(db, HOUSEHOLD_ID, {
      kind: 'emergency',
      name: 'Dana darurat',
      targetMonths: 6,
      monthlyContribution: 1_000_000n,
    });
    await saveAnnual(db, HOUSEHOLD_ID, {
      name: 'Pajak motor',
      amount: 450_000n,
      deadline: '2027-03',
      collected: 150_000n,
    });
    const activeDebt = await createDebt(db, HOUSEHOLD_ID, {
      direction: 'owe',
      name: 'Kak Dewi',
      amount: 1_000_000n,
      walletId: bcaWallet.id,
      promise: null,
      paidBy: ADMIN_ID,
      occurredOn: TODAY,
    });
    const paidOffDebt = await createDebt(db, HOUSEHOLD_ID, {
      direction: 'owe',
      name: 'Pak Joko',
      amount: 200_000n,
      walletId: bcaWallet.id,
      promise: null,
      paidBy: ADMIN_ID,
      occurredOn: TODAY,
    });
    await payDebt(db, HOUSEHOLD_ID, {
      debt: paidOffDebt,
      amount: 200_000n,
      walletId: bcaWallet.id,
      paidBy: ADMIN_ID,
      occurredOn: TODAY,
    });

    const { result } = renderHook(() => useSavingsData(household, TODAY, db));
    await waitFor(() => {
      expect(result.current).toBeDefined();
    });

    const data = result.current!;
    expect(data.goals.map((g) => g.goal.id)).toEqual([emergency.id]);
    expect(data.annualFund).toBe(150_000n);
    expect(data.debts.map((d) => d.debt.id)).toEqual([activeDebt.id]);
    expect(data.debts[0].remaining).toBe(1_000_000n);
  });

  test('useSavingsData excludes removed irregular member from holding summary', async () => {
    await writeLocal(
      db,
      'wallets',
      {
        id: '33333333-3333-4333-8333-333333333399',
        household_id: HOUSEHOLD_ID,
        name: 'Penampung Rina',
        kind: 'holding',
        owner_user_id: PARTNER_ID,
        currency: 'IDR',
        opening_balance: '4300000',
        reconciled_on: null,
        sort_order: 1,
        deleted_at: null,
        created_at: '2026-11-25T00:00:00.000Z',
      },
      1765000001000,
    );

    const householdWithRemoved = makeHousehold();
    householdWithRemoved.members[1] = {
      ...householdWithRemoved.members[1],
      removedAt: '2026-12-09T10:00:00.000Z',
    };

    const { result } = renderHook(() =>
      useSavingsData(householdWithRemoved, TODAY, db),
    );
    await waitFor(() => {
      expect(result.current).toBeDefined();
    });

    expect(result.current!.holding).toBeNull();
  });
});
