import 'fake-indexeddb/auto';
import { createElement, type ReactNode } from 'react';
import {
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { createDatabase, type AppDatabase } from '../../src/db/database';
import type { Household } from '../../src/household/household';
import { addDays, type LocalDate } from '../../src/lib/dates';
import { walletBalance } from '../../src/lib/ledger';
import { periodFor } from '../../src/lib/period';
import { budgetFor } from '../../src/lib/plan';
import { restoreTx } from '../../src/lib/recent';
import { goalBalance } from '../../src/lib/savings';
import { formatHlc } from '../../src/sync/hlc';
import { writeLocal } from '../../src/sync/local-write';
import type {
  BudgetRow,
  CategoryRow,
  GoalRow,
  RecurringRuleRow,
  TransactionRow,
  WalletRow,
} from '../../src/sync/tables';
import { SheetProvider, ToastProvider, useSheet } from '../../src/ui/primitives';

const mocks = vi.hoisted(() => ({
  notifySyncWrite: vi.fn(),
  getAppDatabase: vi.fn(),
}));

vi.mock('../../src/auth/session', () => ({
  notifySyncWrite: mocks.notifySyncWrite,
  getAppDatabase: mocks.getAppDatabase,
}));

import {
  closePeriod,
  deleteRule,
  ensureSavings,
  payBill,
  remapAndDeleteCategory,
  saveRule,
  saveToGoals,
  setBudget,
  undoBillPayment,
} from '../../src/plan/store';
import { computePlanData, usePlanData } from '../../src/plan/usePlan';
import { RecordSheet } from '../../src/sheets/RecordSheet';
import { TxInfoSheet } from '../../src/sheets/TxInfoSheet';

const HOUSEHOLD_ID = '22222222-2222-4222-8222-222222222222';
const ADMIN_ID = 'user-admin';
const PARTNER_ID = 'user-partner';
const NODE_A = 'a'.repeat(32);
const NODE_B = 'b'.repeat(32);

function makeHousehold(overrides: Partial<Household> = {}): Household {
  const adminMember: Household['members'][number] = {
    userId: ADMIN_ID,
    displayName: 'Budi',
    role: 'admin',
    incomeKind: 'fixed',
    monthlyAllowance: null,
    expectedIncome: 8_000_000n,
  };
  const partnerMember: Household['members'][number] = {
    userId: PARTNER_ID,
    displayName: 'Sari',
    role: 'member',
    incomeKind: 'irregular',
    monthlyAllowance: 1_500_000n,
    expectedIncome: null,
  };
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
    members: [adminMember, partnerMember],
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
    hlc: formatHlc({ wallMs: 1_700_000_000_000, counter: 0, nodeId: NODE_A }),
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

function makeCategory(
  id: string,
  name: string,
  sortOrder: number,
  overrides: Partial<CategoryRow> = {},
): CategoryRow {
  return {
    id,
    household_id: HOUSEHOLD_ID,
    hlc: formatHlc({ wallMs: 1_700_000_000_000, counter: 0, nodeId: NODE_A }),
    updated_by: ADMIN_ID,
    deleted_at: null,
    server_seq: 1,
    created_at: '2026-11-25T00:00:00.000Z',
    name,
    kind: 'expense',
    parent_id: null,
    icon: null,
    group_kind: 'needs',
    sort_order: sortOrder,
    ...overrides,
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
    hlc: formatHlc({ wallMs: 1_700_000_000_000, counter: 0, nodeId: NODE_A }),
    updated_by: ADMIN_ID,
    deleted_at: null,
    server_seq: 1,
    created_at: '2026-11-25T00:00:00.000Z',
    name,
    kind,
    target_amount: kind === 'regular' ? '10000000' : null,
    target_months: kind === 'emergency' ? 6 : null,
    deadline: kind === 'regular' ? '2027-07' : null,
    monthly_contribution: '1000000',
    opening_amount: '0',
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
    hlc: formatHlc({ wallMs: 1_700_000_000_000, counter: 0, nodeId: NODE_A }),
    updated_by: ADMIN_ID,
    deleted_at: null,
    server_seq: 1,
    created_at: '2026-11-25T00:00:00.000Z',
    name,
    amount: '350000',
    day_of_month: 27,
    wallet_id: 'w-bca',
    category_id: 'cat-rumah',
    is_subscription: false,
    remaining_count: null,
    loan_principal: null,
    loan_total_count: null,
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
    hlc: formatHlc({ wallMs: 1_700_000_000_000, counter: 0, nodeId: NODE_A }),
    updated_by: ADMIN_ID,
    deleted_at: null,
    server_seq: 1,
    created_at: '2026-12-01T01:00:00.000Z',
    kind: 'expense',
    occurred_on: '2026-12-01',
    wallet_id: 'w-bca',
    to_wallet_id: null,
    amount: '50000',
    category_id: 'cat-dapur',
    paid_by: ADMIN_ID,
    note: null,
    tags: [],
    parent_id: null,
    splits: null,
    goal_id: null,
    rule_id: null,
    debt_id: null,
    ...overrides,
  };
}

function SheetTriggerHarness({
  renderSheet,
}: {
  renderSheet: (close: () => void) => ReactNode;
}) {
  const { openSheet, closeSheet } = useSheet();
  return createElement(
    'div',
    { id: 'app-root', className: 'app' },
    createElement(
      'button',
      {
        type: 'button',
        onClick: (e: React.MouseEvent<HTMLButtonElement>) =>
          openSheet(renderSheet(closeSheet), e.currentTarget),
      },
      'Buka Sheet',
    ),
  );
}

let db: AppDatabase;

beforeEach(() => {
  db = createDatabase(`keuangan-plan-store-test-${crypto.randomUUID()}`);
  mocks.getAppDatabase.mockReturnValue(db);
  mocks.notifySyncWrite.mockReset();
});

afterEach(async () => {
  cleanup();
  vi.restoreAllMocks();
  db.close();
  await db.delete();
});

describe('setBudget', () => {
  test('updates single row in same period, picks largest HLC on duplicates, and creates new row for next period without altering old period', async () => {
    const p1 = periodFor(25, '2026-12-01');
    const p2 = periodFor(25, '2026-12-26');
    const txSpy = vi.spyOn(db, 'transaction');

    await setBudget(db, HOUSEHOLD_ID, 'cat-dapur', p1, 1_500_000n);
    expect(txSpy).toHaveBeenCalledTimes(1);
    expect(mocks.notifySyncWrite).toHaveBeenCalledTimes(1);

    let rows = await db.budgets.toArray();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      household_id: HOUSEHOLD_ID,
      category_id: 'cat-dapur',
      period_start: p1.start,
      amount: '1500000',
      deleted_at: null,
    });
    const firstId = rows[0].id;
    const firstHlc = rows[0].hlc;

    // Second write in the same period updates the same row
    await setBudget(db, HOUSEHOLD_ID, 'cat-dapur', p1, 1_800_000n);
    expect(mocks.notifySyncWrite).toHaveBeenCalledTimes(2);
    rows = await db.budgets.toArray();
    expect(rows).toHaveLength(1);
    expect(rows[0].id).toBe(firstId);
    expect(rows[0].amount).toBe('1800000');
    expect(rows[0].hlc > firstHlc).toBe(true);

    // Next period creates a new row and leaves p1 unchanged
    await setBudget(db, HOUSEHOLD_ID, 'cat-dapur', p2, 2_100_000n);
    expect(mocks.notifySyncWrite).toHaveBeenCalledTimes(3);
    rows = await db.budgets.toArray();
    expect(rows).toHaveLength(2);
    expect(budgetFor(rows, 'cat-dapur', p1.start)).toBe(1_800_000n);
    expect(budgetFor(rows, 'cat-dapur', p2.start)).toBe(2_100_000n);

    const outbox = await db.outbox.toArray();
    expect(outbox).toHaveLength(3);
    expect(outbox.every((o) => o.table === 'budgets')).toBe(true);
  });

  test('picks highest-HLC row when duplicate active rows exist for same category and period_start', async () => {
    const p1 = periodFor(25, '2026-12-01');
    const olderRow: BudgetRow = {
      id: 'b-older',
      household_id: HOUSEHOLD_ID,
      hlc: formatHlc({ wallMs: 1_700_000_000_000, counter: 0, nodeId: NODE_A }),
      updated_by: ADMIN_ID,
      deleted_at: null,
      server_seq: 1,
      created_at: '2026-11-25T00:00:00.000Z',
      category_id: 'cat-jajan',
      period_start: p1.start,
      amount: '500000',
    };
    const newerRow: BudgetRow = {
      id: 'b-newer',
      household_id: HOUSEHOLD_ID,
      hlc: formatHlc({ wallMs: 1_700_000_050_000, counter: 0, nodeId: NODE_B }),
      updated_by: PARTNER_ID,
      deleted_at: null,
      server_seq: 2,
      created_at: '2026-11-25T00:01:00.000Z',
      category_id: 'cat-jajan',
      period_start: p1.start,
      amount: '650000',
    };
    await db.budgets.bulkAdd([olderRow, newerRow]);

    await setBudget(db, HOUSEHOLD_ID, 'cat-jajan', p1, 700_000n);

    const rows = await db.budgets.toArray();
    expect(rows.find((r) => r.id === 'b-older')?.amount).toBe('500000');
    expect(rows.find((r) => r.id === 'b-newer')?.amount).toBe('700000');
    const outbox = await db.outbox.toArray();
    expect(outbox).toEqual([{ seq: 1, table: 'budgets', rowId: 'b-newer' }]);
  });
});

describe('saveRule, deleteRule, payBill, undoBillPayment, restoreTx, DeleteTxConfirm', () => {
  test('saveRule creates and updates atomically and deleteRule soft-deletes', async () => {
    const created = await saveRule(db, HOUSEHOLD_ID, {
      name: 'Internet',
      amount: 350_000n,
      dayOfMonth: 27,
      walletId: 'w-bca',
      isSubscription: false,
      remainingCount: null,
    });
    expect(created).toMatchObject({
      household_id: HOUSEHOLD_ID,
      name: 'Internet',
      amount: '350000',
      day_of_month: 27,
      wallet_id: 'w-bca',
      is_subscription: false,
      remaining_count: null,
      deleted_at: null,
    });
    expect(mocks.notifySyncWrite).toHaveBeenCalledTimes(1);

    const updated = await saveRule(db, HOUSEHOLD_ID, {
      id: created.id,
      name: 'Internet Rumah',
      amount: 385_000n,
      dayOfMonth: 28,
      walletId: 'w-bri',
      isSubscription: true,
      remainingCount: 6,
    });
    expect(updated.id).toBe(created.id);
    expect(updated.created_at).toBe(created.created_at);
    expect(updated.name).toBe('Internet Rumah');
    expect(updated.amount).toBe('385000');
    expect(updated.is_subscription).toBe(true);
    expect(updated.remaining_count).toBe(6);
    expect(mocks.notifySyncWrite).toHaveBeenCalledTimes(2);

    await deleteRule(db, created.id);
    const afterDel = await db.recurring_rules.get(created.id);
    expect(afterDel?.deleted_at).not.toBeNull();
    expect(mocks.notifySyncWrite).toHaveBeenCalledTimes(3);

    const outbox = await db.outbox.toArray();
    expect(outbox).toHaveLength(3);
    expect(outbox.every((o) => o.table === 'recurring_rules' && o.rowId === created.id)).toBe(true);
  });

  test('payBill decrements remaining_count 2 -> 1 and updates wallet_id; undoBillPayment restores 1 -> 2 and marks unpaid; restoreTx decrements 2 -> 1 again', async () => {
    const rule = await saveRule(db, HOUSEHOLD_ID, {
      name: 'Cicilan',
      amount: 450_000n,
      dayOfMonth: 20,
      walletId: 'w-bca',
      categoryId: 'cat-rumah',
      isSubscription: false,
      remainingCount: 2,
    });
    await db.outbox.clear();
    mocks.notifySyncWrite.mockReset();

    const txSpy = vi.spyOn(db, 'transaction');
    const payRes = await payBill(db, HOUSEHOLD_ID, {
      rule,
      amount: 450_000n,
      walletId: 'w-bri',
      occurredOn: '2026-12-09',
      paidBy: ADMIN_ID,
    });

    expect(txSpy).toHaveBeenCalledTimes(1);
    expect(mocks.notifySyncWrite).toHaveBeenCalledTimes(1);
    expect(payRes.remaining).toBe(1);
    expect(payRes.tx).toMatchObject({
      household_id: HOUSEHOLD_ID,
      kind: 'expense',
      rule_id: rule.id,
      category_id: 'cat-rumah',
      note: 'Cicilan',
      wallet_id: 'w-bri',
      amount: '450000',
      occurred_on: '2026-12-09',
      paid_by: ADMIN_ID,
      deleted_at: null,
    });

    const liveAfterPay = await db.recurring_rules.get(rule.id);
    expect(liveAfterPay?.remaining_count).toBe(1);
    expect(liveAfterPay?.wallet_id).toBe('w-bri');

    const outboxAfterPay = await db.outbox.toArray();
    expect(outboxAfterPay.map((o) => [o.table, o.rowId])).toEqual([
      ['transactions', payRes.tx.id],
      ['recurring_rules', rule.id],
    ]);

    // Verify usePlanData shows rule as paid
    const { result } = renderHook(() =>
      usePlanData(makeHousehold(), '2026-12-09', db),
    );
    await waitFor(() => {
      expect(result.current?.rules).toHaveLength(1);
    });
    expect(result.current?.rules[0].paid).toBe(true);

    // undoBillPayment -> soft-deletes tx and increments remaining_count 1 -> 2 in ONE transaction
    await db.outbox.clear();
    mocks.notifySyncWrite.mockReset();
    txSpy.mockClear();

    await undoBillPayment(db, payRes.tx.id);
    expect(txSpy).toHaveBeenCalledTimes(1);
    expect(mocks.notifySyncWrite).toHaveBeenCalledTimes(1);

    expect((await db.transactions.get(payRes.tx.id))?.deleted_at).not.toBeNull();
    expect((await db.recurring_rules.get(rule.id))?.remaining_count).toBe(2);

    const outboxAfterUndo = await db.outbox.toArray();
    expect(outboxAfterUndo.map((o) => [o.table, o.rowId])).toEqual([
      ['transactions', payRes.tx.id],
      ['recurring_rules', rule.id],
    ]);

    await waitFor(() => {
      expect(result.current?.rules[0].paid).toBe(false);
    });

    // Idempotent guard: second undoBillPayment on already-deleted tx does NOT increment again
    await undoBillPayment(db, payRes.tx.id);
    expect((await db.recurring_rules.get(rule.id))?.remaining_count).toBe(2);

    // restoreTx -> restores tx and decrements remaining_count 2 -> 1 in ONE transaction
    await db.outbox.clear();
    mocks.notifySyncWrite.mockReset();
    txSpy.mockClear();

    await restoreTx(db, payRes.tx.id);
    expect(txSpy).toHaveBeenCalledTimes(1);
    expect(mocks.notifySyncWrite).toHaveBeenCalledTimes(1);
    expect((await db.transactions.get(payRes.tx.id))?.deleted_at).toBeNull();
    expect((await db.recurring_rules.get(rule.id))?.remaining_count).toBe(1);
  });

  test('payBill last installment sets remaining_count to 0 and undoBillPayment brings it back to 1', async () => {
    const rule = await saveRule(db, HOUSEHOLD_ID, {
      name: 'Cicilan Terakhir',
      amount: 300_000n,
      dayOfMonth: 15,
      walletId: 'w-bca',
      isSubscription: false,
      remainingCount: 1,
    });

    const { tx, remaining } = await payBill(db, HOUSEHOLD_ID, {
      rule,
      amount: 300_000n,
      walletId: 'w-bca',
      occurredOn: '2026-12-09',
      paidBy: ADMIN_ID,
    });
    expect(remaining).toBe(0);
    expect((await db.recurring_rules.get(rule.id))?.remaining_count).toBe(0);
    expect((await db.recurring_rules.get(rule.id))?.deleted_at).toBeNull();

    await undoBillPayment(db, tx.id);
    expect((await db.recurring_rules.get(rule.id))?.remaining_count).toBe(1);
  });

  test('DeleteTxConfirm (via RecordSheet and TxInfoSheet) uses undoBillPayment for rule_id transactions and Batalkan restores via restoreTx', async () => {
    await db.wallets.add(makeWallet('w-bca', 'BCA', 'bank', '1000000'));
    await db.categories.add(makeCategory('cat-rumah', 'Rumah', 0));
    const rule = await saveRule(db, HOUSEHOLD_ID, {
      name: 'Cicilan HP',
      amount: 450_000n,
      dayOfMonth: 20,
      walletId: 'w-bca',
      categoryId: 'cat-rumah',
      isSubscription: false,
      remainingCount: 3,
    });
    const { tx } = await payBill(db, HOUSEHOLD_ID, {
      rule,
      amount: 450_000n,
      walletId: 'w-bca',
      occurredOn: '2026-12-09',
      paidBy: ADMIN_ID,
    });
    expect((await db.recurring_rules.get(rule.id))?.remaining_count).toBe(2);

    // 1. Delete via TxInfoSheet -> DeleteTxConfirm -> undoBillPayment (2 -> 3), then Batalkan -> restoreTx (3 -> 2)
    const infoRender = render(
      createElement(ToastProvider, {
        position: 'above-nav',
        children: createElement(SheetProvider, {
          children: createElement(SheetTriggerHarness, {
            renderSheet: (close) =>
              createElement(TxInfoSheet, {
                tx,
                household: makeHousehold(),
                userId: ADMIN_ID,
                db,
                today: '2026-12-09',
                onClose: close,
              }),
          }),
        }),
      }),
    );

    fireEvent.click(screen.getByRole('button', { name: 'Buka Sheet' }));
    const dialog1 = screen.getByRole('dialog');
    await waitFor(() => {
      expect(within(dialog1).getByRole('button', { name: 'Hapus' })).toBeTruthy();
    });

    fireEvent.click(within(dialog1).getByRole('button', { name: 'Hapus' }));
    fireEvent.click(within(dialog1).getByRole('button', { name: 'Hapus' }));

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect((await db.transactions.get(tx.id))?.deleted_at).not.toBeNull();
    expect((await db.recurring_rules.get(rule.id))?.remaining_count).toBe(3);

    const status1 = screen.getByRole('status');
    fireEvent.click(within(status1).getByRole('button', { name: 'Batalkan' }));
    await waitFor(async () => {
      expect((await db.transactions.get(tx.id))?.deleted_at).toBeNull();
      expect((await db.recurring_rules.get(rule.id))?.remaining_count).toBe(2);
    });

    infoRender.unmount();
    cleanup();

    // 2. Delete via RecordSheet edit -> DeleteTxConfirm -> undoBillPayment (2 -> 3)
    const latestTx = (await db.transactions.get(tx.id))!;
    render(
      createElement(ToastProvider, {
        position: 'above-nav',
        children: createElement(SheetProvider, {
          children: createElement(SheetTriggerHarness, {
            renderSheet: (close) =>
              createElement(RecordSheet, {
                mode: { edit: latestTx },
                household: makeHousehold(),
                userId: ADMIN_ID,
                db,
                today: '2026-12-09',
                onClose: close,
              }),
          }),
        }),
      }),
    );

    fireEvent.click(screen.getByRole('button', { name: 'Buka Sheet' }));
    const dialog2 = screen.getByRole('dialog');
    await waitFor(() => {
      expect(
        within(dialog2).getByRole('button', { name: 'Hapus catatan' }),
      ).toBeTruthy();
    });

    fireEvent.click(
      within(dialog2).getByRole('button', { name: 'Hapus catatan' }),
    );
    fireEvent.click(within(dialog2).getByRole('button', { name: 'Hapus' }));

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect((await db.transactions.get(tx.id))?.deleted_at).not.toBeNull();
    expect((await db.recurring_rules.get(rule.id))?.remaining_count).toBe(3);
  });
});

describe('ensureSavings', () => {
  test('is idempotent when called twice: creates one Tabungan wallet and one Dana darurat goal', async () => {
    const first = await ensureSavings(db, HOUSEHOLD_ID, {
      monthlyContribution: 1_900_000n,
      openingAmount: 5_000_000n,
    });
    expect(first.wallet).toMatchObject({
      household_id: HOUSEHOLD_ID,
      name: 'Tabungan',
      kind: 'savings',
      currency: 'IDR',
      opening_balance: '5000000',
      deleted_at: null,
    });
    expect(first.emergency).toMatchObject({
      household_id: HOUSEHOLD_ID,
      name: 'Dana darurat',
      kind: 'emergency',
      target_months: 6,
      target_amount: null,
      deadline: null,
      monthly_contribution: '1900000',
      opening_amount: '5000000',
      sort_order: 0,
      deleted_at: null,
    });
    expect(mocks.notifySyncWrite).toHaveBeenCalledTimes(1);
    expect(await db.outbox.count()).toBe(2);

    const second = await ensureSavings(db, HOUSEHOLD_ID, {
      monthlyContribution: 2_500_000n,
    });
    expect(second.wallet.id).toBe(first.wallet.id);
    expect(second.emergency.id).toBe(first.emergency.id);
    expect(await db.wallets.count()).toBe(1);
    expect(await db.goals.count()).toBe(1);
    expect(await db.outbox.count()).toBe(2);
    expect(mocks.notifySyncWrite).toHaveBeenCalledTimes(1);
  });

  test('handles two offline-created savings wallets and emergency goals: picks oldest, soft-deletes unreferenced extras, keeps extras with transactions', async () => {
    const olderWallet = makeWallet('w-sav-a', 'Tabungan', 'savings', '0', {
      created_at: '2026-12-01T01:00:00.000Z',
    });
    const unreferencedExtraWallet = makeWallet('w-sav-b', 'Tabungan', 'savings', '0', {
      created_at: '2026-12-01T02:00:00.000Z',
    });
    const referencedExtraWallet = makeWallet('w-sav-c', 'Tabungan', 'savings', '0', {
      created_at: '2026-12-01T03:00:00.000Z',
    });
    await db.wallets.bulkAdd([
      unreferencedExtraWallet,
      referencedExtraWallet,
      olderWallet,
    ]);

    const olderGoal = makeGoal('g-em-a', 'Dana darurat', 'emergency', {
      created_at: '2026-12-01T01:00:00.000Z',
    });
    const unreferencedExtraGoal = makeGoal('g-em-b', 'Dana darurat', 'emergency', {
      created_at: '2026-12-01T01:00:00.000Z',
    });
    const referencedExtraGoal = makeGoal('g-em-c', 'Dana darurat', 'emergency', {
      created_at: '2026-12-01T04:00:00.000Z',
    });
    await db.goals.bulkAdd([
      unreferencedExtraGoal,
      referencedExtraGoal,
      olderGoal,
    ]);

    // Soft-deleted transaction still counts as referencing w-sav-c and g-em-c
    await db.transactions.add(
      makeTx('tx-ref', {
        kind: 'transfer',
        wallet_id: 'w-bca',
        to_wallet_id: 'w-sav-c',
        goal_id: 'g-em-c',
        amount: '100000',
        deleted_at: '2026-12-02T00:00:00.000Z',
      }),
    );

    const res = await ensureSavings(db, HOUSEHOLD_ID, {
      monthlyContribution: 1_500_000n,
    });

    expect(res.wallet.id).toBe('w-sav-a');
    expect(res.emergency.id).toBe('g-em-a');

    expect((await db.wallets.get('w-sav-b'))?.deleted_at).not.toBeNull();
    expect((await db.wallets.get('w-sav-c'))?.deleted_at).toBeNull();

    expect((await db.goals.get('g-em-b'))?.deleted_at).not.toBeNull();
    expect((await db.goals.get('g-em-c'))?.deleted_at).toBeNull();

    const outbox = await db.outbox.toArray();
    expect(outbox.map((o) => [o.table, o.rowId]).sort()).toEqual([
      ['goals', 'g-em-b'],
      ['wallets', 'w-sav-b'],
    ]);
    expect(mocks.notifySyncWrite).toHaveBeenCalledTimes(1);
  });
});

describe('saveToGoals', () => {
  test('ensures savings, splits amount across goals, writes child transfers with parent_id, updates wallet and goal balances', async () => {
    const bca = makeWallet('w-bca', 'BCA', 'bank', '10000000');
    const emergency = makeGoal('g-darurat', 'Dana darurat', 'emergency', {
      sort_order: 0,
      monthly_contribution: '1000000',
      opening_amount: '2000000',
    });
    const school = makeGoal('g-sekolah', 'Sekolah anak', 'regular', {
      sort_order: 1,
      monthly_contribution: '500000',
      opening_amount: '1000000',
    });
    await db.wallets.add(bca);
    await db.goals.bulkAdd([emergency, school]);

    const incomeTx = await writeLocal(db, 'transactions', {
      id: 'tx-gaji-1',
      household_id: HOUSEHOLD_ID,
      kind: 'income',
      occurred_on: '2026-12-01',
      wallet_id: 'w-bca',
      to_wallet_id: null,
      amount: '8000000',
      category_id: 'cat-gaji',
      paid_by: ADMIN_ID,
      note: 'Gaji',
      tags: [],
      parent_id: null,
      deleted_at: null,
      created_at: '2026-12-01T01:00:00.000Z',
    });
    await db.outbox.clear();
    mocks.notifySyncWrite.mockReset();

    const txSpy = vi.spyOn(db, 'transaction');
    const res = await saveToGoals(db, HOUSEHOLD_ID, {
      incomeTx,
      amount: 1_600_000n,
      label: 'Gaji',
      paidBy: ADMIN_ID,
      monthlyContribution: 1_600_000n,
    });

    expect(txSpy).toHaveBeenCalledTimes(1);
    expect(mocks.notifySyncWrite).toHaveBeenCalledTimes(1);
    expect(res.parts).toEqual([
      { goal: expect.objectContaining({ id: 'g-darurat' }), amount: 1_050_000n },
      { goal: expect.objectContaining({ id: 'g-sekolah' }), amount: 550_000n },
    ]);

    const savingsWallets = await db.wallets
      .where('household_id')
      .equals(HOUSEHOLD_ID)
      .filter((w) => w.kind === 'savings' && w.deleted_at === null)
      .toArray();
    expect(savingsWallets).toHaveLength(1);
    const savWallet = savingsWallets[0];

    const allTxs = await db.transactions.toArray();
    const childTransfers = allTxs.filter((t) => t.parent_id === incomeTx.id);
    expect(childTransfers).toHaveLength(2);
    for (const tr of childTransfers) {
      expect(tr).toMatchObject({
        kind: 'transfer',
        wallet_id: 'w-bca',
        to_wallet_id: savWallet.id,
        parent_id: incomeTx.id,
        occurred_on: '2026-12-01',
        paid_by: ADMIN_ID,
        note: 'Disisihkan dari gaji',
      });
    }

    // BCA = 10jt + 8jt - 1.6jt = 16.4jt
    expect(walletBalance(bca, allTxs)).toBe(16_400_000n);
    expect(walletBalance(savWallet, allTxs)).toBe(1_600_000n);

    const savIds = new Set([savWallet.id]);
    expect(goalBalance(emergency, allTxs, savIds)).toBe(3_050_000n);
    expect(goalBalance(school, allTxs, savIds)).toBe(1_550_000n);

    const outbox = await db.outbox.toArray();
    // 1 created savings wallet + 2 transfer transactions
    expect(outbox).toHaveLength(3);
  });
});

describe('closePeriod', () => {
  test('normal close moves positive daily wallets on today, skips negative/zero/holding wallets, writes period_closes with nextPayday', async () => {
    const bca = makeWallet('w-bca', 'BCA', 'bank', '350000', { sort_order: 0 });
    const tunai = makeWallet('w-tunai', 'Tunai', 'cash', '120000', { sort_order: 1 });
    const briNeg = makeWallet('w-bri', 'BRI', 'bank', '-50000', { sort_order: 2 });
    const zero = makeWallet('w-zero', 'GoPay', 'ewallet', '0', { sort_order: 3 });
    const hold = makeWallet('w-hold', 'Penampung Sari', 'holding', '2000000', { sort_order: 4 });
    await db.wallets.bulkAdd([bca, tunai, briNeg, zero, hold]);

    const period = periodFor(25, '2026-12-24');
    const txSpy = vi.spyOn(db, 'transaction');

    const result = await closePeriod(db, HOUSEHOLD_ID, {
      period,
      today: '2026-12-24',
      early: false,
      moveLeftover: true,
      paidBy: ADMIN_ID,
      monthlyContribution: 1_900_000n,
    });

    expect(txSpy).toHaveBeenCalledTimes(1);
    expect(mocks.notifySyncWrite).toHaveBeenCalledTimes(1);
    expect(result).toEqual({
      newStart: '2026-12-25',
      moved: 470_000n,
      goalName: 'Dana darurat',
      salaryTx: null,
    });

    const txs = await db.transactions.toArray();
    const closes = await db.period_closes.toArray();
    const savings = (await db.wallets.toArray()).find((w) => w.kind === 'savings')!;
    const emergency = (await db.goals.toArray()).find((g) => g.kind === 'emergency')!;

    expect(txs).toHaveLength(2);
    expect(txs.every((t) => t.occurred_on === '2026-12-24')).toBe(true);
    expect(txs.every((t) => t.goal_id === emergency.id)).toBe(true);
    expect(txs.every((t) => t.to_wallet_id === savings.id)).toBe(true);
    expect(txs.every((t) => t.note === 'Sisa periode ke Dana darurat')).toBe(true);

    expect(walletBalance(bca, txs)).toBe(0n);
    expect(walletBalance(tunai, txs)).toBe(0n);
    expect(walletBalance(briNeg, txs)).toBe(-50_000n);
    expect(walletBalance(hold, txs)).toBe(2_000_000n);

    expect(closes).toHaveLength(1);
    expect(closes[0]).toMatchObject({
      household_id: HOUSEHOLD_ID,
      period_start: '2026-12-25',
      leftover_moved: '470000',
      goal_id: emergency.id,
      deleted_at: null,
    });

    const outbox = await db.outbox.toArray();
    // 1 savings wallet + 1 emergency goal + 2 transfers + 1 period_close = 5
    expect(outbox).toHaveLength(5);
  });

  test('early close writes leftover transfers on addDays(today, -1) and period_closes.period_start = today', async () => {
    const bca = makeWallet('w-bca', 'BCA', 'bank', '300000');
    await db.wallets.add(bca);

    const period = periodFor(25, '2026-12-22');
    const result = await closePeriod(db, HOUSEHOLD_ID, {
      period,
      today: '2026-12-22',
      early: true,
      moveLeftover: true,
      paidBy: ADMIN_ID,
      monthlyContribution: 1_600_000n,
    });

    expect(result).toEqual({
      newStart: '2026-12-22',
      moved: 300_000n,
      goalName: 'Dana darurat',
      salaryTx: null,
    });

    const txs = await db.transactions.toArray();
    expect(txs).toHaveLength(1);
    expect(txs[0].occurred_on).toBe(addDays('2026-12-22', -1));

    const closes = await db.period_closes.toArray();
    expect(closes).toHaveLength(1);
    expect(closes[0].period_start).toBe('2026-12-22');
  });

  test('moveLeftover=false creates no transfers and records leftover_moved 0 with null goal_id', async () => {
    await db.wallets.add(makeWallet('w-bca', 'BCA', 'bank', '300000'));
    const period = periodFor(25, '2026-12-24');

    const result = await closePeriod(db, HOUSEHOLD_ID, {
      period,
      today: '2026-12-24',
      early: false,
      moveLeftover: false,
      paidBy: ADMIN_ID,
      monthlyContribution: 1_600_000n,
    });

    expect(result).toEqual({
      newStart: '2026-12-25',
      moved: 0n,
      goalName: null,
      salaryTx: null,
    });
    expect(await db.transactions.count()).toBe(0);
    const closes = await db.period_closes.toArray();
    expect(closes[0]).toMatchObject({
      period_start: '2026-12-25',
      leftover_moved: '0',
      goal_id: null,
    });
  });
});

describe('remapAndDeleteCategory', () => {
  test('moves plain and split transactions, merges split duplicates, soft-deletes category, and guards null toId when used', async () => {
    await db.categories.bulkAdd([
      makeCategory('cat-jajan', 'Jajan', 0),
      makeCategory('cat-dapur', 'Dapur', 1),
      makeCategory('cat-lain', 'Lain-lain', 2),
      makeCategory('cat-unused', 'Hiburan', 3),
    ]);

    const txPlain = makeTx('tx-plain', {
      category_id: 'cat-jajan',
      amount: '25000',
      splits: null,
    });
    const txSplitCollapse = makeTx('tx-collapse', {
      category_id: 'cat-jajan',
      amount: '100000',
      splits: [
        { category_id: 'cat-jajan', amount: '60000' },
        { category_id: 'cat-lain', amount: '40000' },
      ],
    });
    const txSplitMulti = makeTx('tx-multi', {
      category_id: 'cat-jajan',
      amount: '420000',
      splits: [
        { category_id: 'cat-jajan', amount: '120000' },
        { category_id: 'cat-dapur', amount: '200000' },
        { category_id: 'cat-lain', amount: '100000' },
      ],
    });
    const txOther = makeTx('tx-other', {
      category_id: 'cat-dapur',
      amount: '50000',
    });
    await db.transactions.bulkAdd([
      txPlain,
      txSplitCollapse,
      txSplitMulti,
      txOther,
    ]);

    // Refuses null toId when transactions use the category, leaving DB and outbox untouched
    await expect(
      remapAndDeleteCategory(db, 'cat-jajan', null),
    ).rejects.toThrow();
    expect((await db.categories.get('cat-jajan'))?.deleted_at).toBeNull();
    expect(await db.outbox.count()).toBe(0);
    expect(mocks.notifySyncWrite).not.toHaveBeenCalled();

    // Moves all 3 matching transactions (plain + 2 split rows) to cat-lain
    const txSpy = vi.spyOn(db, 'transaction');
    const movedCount = await remapAndDeleteCategory(db, 'cat-jajan', 'cat-lain');
    expect(txSpy).toHaveBeenCalledTimes(1);
    expect(movedCount).toBe(3);
    expect(mocks.notifySyncWrite).toHaveBeenCalledTimes(1);

    expect((await db.categories.get('cat-jajan'))?.deleted_at).not.toBeNull();
    expect(await db.transactions.get('tx-plain')).toMatchObject({
      category_id: 'cat-lain',
      splits: null,
    });
    expect(await db.transactions.get('tx-collapse')).toMatchObject({
      category_id: 'cat-lain',
      splits: null,
    });
    expect(await db.transactions.get('tx-multi')).toMatchObject({
      category_id: 'cat-lain',
      splits: [
        { category_id: 'cat-lain', amount: '220000' },
        { category_id: 'cat-dapur', amount: '200000' },
      ],
    });
    expect(await db.transactions.get('tx-other')).toMatchObject({
      category_id: 'cat-dapur',
    });

    const outbox = await db.outbox.toArray();
    expect(outbox).toHaveLength(4);

    // Unused category can be deleted with toId = null
    const unusedMoved = await remapAndDeleteCategory(db, 'cat-unused', null);
    expect(unusedMoved).toBe(0);
    expect((await db.categories.get('cat-unused'))?.deleted_at).not.toBeNull();
  });
});

describe('usePlanData and computePlanData', () => {
  test('computes full PlanData, removes pendingIncome after saveToGoals, and flips closedThisPeriod after closePeriod', async () => {
    const today: LocalDate = '2026-12-24';
    const household = makeHousehold();
    const period = periodFor(household.payday, today);

    await db.wallets.bulkAdd([
      makeWallet('w-bca', 'BCA', 'bank', '1000000'),
      makeWallet('w-sav', 'Tabungan', 'savings', '0', {
        created_at: '2026-11-26T00:00:00.000Z',
      }),
    ]);
    await db.categories.bulkAdd([
      makeCategory('cat-dapur', 'Dapur', 0),
      makeCategory('cat-jajan', 'Jajan', 1),
      makeCategory('cat-gaji', 'Gaji', 2, { kind: 'income', group_kind: null }),
      makeCategory('cat-wind', '  uang   Tak Terduga ', 3, {
        kind: 'income',
        group_kind: null,
      }),
    ]);
    await db.goals.add(
      makeGoal('g-darurat', 'Dana darurat', 'emergency', {
        monthly_contribution: '1000000',
        opening_amount: '5000000',
      }),
    );

    await setBudget(db, HOUSEHOLD_ID, 'cat-dapur', period, 1_500_000n);
    await setBudget(db, HOUSEHOLD_ID, 'cat-jajan', period, 500_000n);

    const internet = await saveRule(db, HOUSEHOLD_ID, {
      name: 'Internet',
      amount: 350_000n,
      dayOfMonth: 27,
      walletId: 'w-bca',
      isSubscription: false,
      remainingCount: null,
    });
    const cicilanLunas = await saveRule(db, HOUSEHOLD_ID, {
      name: 'Cicilan Lunas',
      amount: 200_000n,
      dayOfMonth: 10,
      walletId: 'w-bca',
      isSubscription: false,
      remainingCount: 0,
    });
    expect(cicilanLunas.remaining_count).toBe(0);

    // Expense 1.2jt in Dapur (leaves fast pace / uncovered period so Internet unpaid might be checked)
    await db.transactions.add(
      makeTx('tx-dapur-1', {
        occurred_on: '2026-12-01',
        amount: '1200000',
        category_id: 'cat-dapur',
      }),
    );
    // Windfall income recorded in period
    const windfallTx = await writeLocal(db, 'transactions', {
      id: 'tx-windfall',
      household_id: HOUSEHOLD_ID,
      kind: 'income',
      occurred_on: '2026-12-10',
      wallet_id: 'w-bca',
      to_wallet_id: null,
      amount: '2000000',
      category_id: 'cat-wind',
      paid_by: ADMIN_ID,
      note: 'Bonus',
      tags: [],
      parent_id: null,
      deleted_at: null,
      created_at: '2026-12-10T02:00:00.000Z',
    });

    const { result } = renderHook(() => usePlanData(household, today, db));

    await waitFor(() => {
      expect(result.current).toBeDefined();
    });

    const initial = result.current!;
    expect(initial.period).toEqual(period);
    expect(initial.idx).toBe(30);
    expect(initial.closes).toEqual([]);
    expect(initial.categories.map((c) => c.row.id)).toEqual([
      'cat-dapur',
      'cat-jajan',
    ]);
    expect(initial.categories[0].plan).toBe(1_500_000n);
    expect(initial.categories[0].spent).toBe(1_200_000n);
    expect(initial.rules).toHaveLength(1);
    expect(initial.rules[0].row.id).toBe(internet.id);
    expect(initial.rules[0].paid).toBe(false);
    expect(initial.billTotal).toBe(350_000n);
    expect(initial.budgetTotal).toBe(2_000_000n);
    expect(initial.planTotal).toBe(2_350_000n);
    expect(initial.income).toBe(9_500_000n);
    expect(initial.save).toBe(1_900_000n);
    expect(initial.reserve).toBe(5_250_000n);
    expect(initial.savingsWallet?.id).toBe('w-sav');
    expect(initial.emergency?.id).toBe('g-darurat');
    expect(initial.savingsBalance).toBe(0n);
    expect(initial.savedThisPeriod).toBe(0n);
    expect(initial.emergencyMonths).toBe('2,1');
    expect(initial.closedThisPeriod).toBe(false);
    expect(initial.pendingIncome).toEqual({
      tx: expect.objectContaining({ id: windfallTx.id }),
      saveAmount: 1_000_000n,
      annualAmount: 0n,
      windfall: true,
    });

    // Save windfall share to goals -> pendingIncome clears, savedThisPeriod and savingsBalance become 1jt
    await saveToGoals(db, HOUSEHOLD_ID, {
      incomeTx: windfallTx,
      amount: 1_000_000n,
      label: 'Uang tak terduga',
      paidBy: ADMIN_ID,
      monthlyContribution: 1_900_000n,
    });

    await waitFor(() => {
      expect(result.current?.pendingIncome).toBeNull();
    });
    expect(result.current?.savedThisPeriod).toBe(1_000_000n);
    expect(result.current?.savingsBalance).toBe(1_000_000n);

    // Close period normally on last day -> closedThisPeriod becomes true
    await closePeriod(db, HOUSEHOLD_ID, {
      period,
      today,
      early: false,
      moveLeftover: true,
      paidBy: ADMIN_ID,
      monthlyContribution: 1_900_000n,
    });

    await waitFor(() => {
      expect(result.current?.closedThisPeriod).toBe(true);
    });
    expect(result.current?.closes).toEqual([period.nextPayday]);
  });

  test('computePlanData marks unpaid bill as late when due > pace.outDate and uncovered > 0, and counts paid bill in pace', () => {
    const household = makeHousehold();
    const today: LocalDate = '2026-12-08';
    const categories = [makeCategory('cat-dapur', 'Dapur', 0)];
    const budgets: BudgetRow[] = [
      {
        id: 'b-1',
        household_id: HOUSEHOLD_ID,
        hlc: formatHlc({ wallMs: 1_700_000_000_000, counter: 0, nodeId: NODE_A }),
        updated_by: ADMIN_ID,
        deleted_at: null,
        server_seq: 1,
        created_at: '2026-11-25T00:00:00.000Z',
        category_id: 'cat-dapur',
        period_start: '2026-11-25',
        amount: '1000000',
      },
    ];
    // High spending early in period causes uncovered > 0 with outDate around mid-month
    const transactions = [
      makeTx('tx-1', {
        occurred_on: '2026-12-05',
        category_id: 'cat-dapur',
        amount: '800000',
      }),
    ];
    const rules = [
      makeRule('r-late', 'BPJS', { day_of_month: 20, amount: '150000' }),
      makeRule('r-early', 'Internet', { day_of_month: 27, amount: '100000' }),
    ];

    const data = computePlanData({
      household,
      today,
      wallets: [makeWallet('w-bca', 'BCA', 'bank', '1000000')],
      categories,
      goals: [],
      recurringRules: rules,
      transactions,
      budgets,
      periodCloses: [],
    });

    expect(data.pace.uncovered).toBeGreaterThan(0);
    expect(data.pace.outDate).not.toBeNull();
    const bpjs = data.rules.find((r) => r.row.id === 'r-late')!;
    const internet = data.rules.find((r) => r.row.id === 'r-early')!;
    expect(bpjs.due).toBe('2026-12-20');
    expect(bpjs.late).toBe(bpjs.due! > data.pace.outDate!);
    expect(internet.due).toBe('2026-11-27');
    expect(internet.late).toBe(false);
  });

  test('computePlanData keeps older unallocated income pending when a newer income is already allocated, and handles non-installment payBill', async () => {
    const household = makeHousehold();
    const today: LocalDate = '2026-12-10';
    const wallets = [
      makeWallet('w-bca', 'BCA', 'bank', '1000000'),
      makeWallet('w-sav', 'Tabungan', 'savings', '0'),
    ];
    const categories = [
      makeCategory('cat-gaji', 'Gaji', 0, { kind: 'income', group_kind: null }),
    ];
    const olderIncome = makeTx('tx-in-1', {
      kind: 'income',
      occurred_on: '2026-12-01',
      amount: '8000000',
      category_id: 'cat-gaji',
    });
    const newerIncome = makeTx('tx-in-2', {
      kind: 'income',
      occurred_on: '2026-12-05',
      amount: '1000000',
      category_id: 'cat-gaji',
    });
    const newerAllocation = makeTx('tx-alloc-2', {
      kind: 'transfer',
      occurred_on: '2026-12-05',
      wallet_id: 'w-bca',
      to_wallet_id: 'w-sav',
      amount: '200000',
      category_id: null,
      parent_id: 'tx-in-2',
      goal_id: 'g-darurat',
    });

    const data = computePlanData({
      household,
      today,
      wallets,
      categories,
      goals: [makeGoal('g-darurat', 'Dana darurat', 'emergency')],
      recurringRules: [],
      transactions: [olderIncome, newerIncome, newerAllocation],
      budgets: [],
      periodCloses: [],
    });

    expect(data.pendingIncome).toEqual({
      tx: olderIncome,
      saveAmount: 1_600_000n,
      annualAmount: 0n,
      windfall: false,
    });

    // payBill on non-installment rule (remaining_count = null) writes tx only without touching rule
    const monthlyRule = await saveRule(db, HOUSEHOLD_ID, {
      name: 'Air PDAM',
      amount: 100_000n,
      dayOfMonth: 10,
      walletId: 'w-bca',
      isSubscription: false,
      remainingCount: null,
    });
    await db.outbox.clear();
    mocks.notifySyncWrite.mockReset();

    const payRes = await payBill(db, HOUSEHOLD_ID, {
      rule: monthlyRule,
      amount: 120_000n,
      walletId: 'w-bca',
      occurredOn: '2026-12-10',
      paidBy: ADMIN_ID,
    });
    expect(payRes.remaining).toBeNull();
    expect(payRes.tx.amount).toBe('120000');
    const outbox = await db.outbox.toArray();
    expect(outbox).toEqual([
      { seq: outbox[0].seq, table: 'transactions', rowId: payRes.tx.id },
    ]);
    expect(mocks.notifySyncWrite).toHaveBeenCalledTimes(1);
  });

  test('saveRule validates loan fields and computePlanData exposes installments and annualAmount rules', async () => {
    // Rejects loanTotalCount < remainingCount
    await expect(
      saveRule(db, HOUSEHOLD_ID, {
        name: 'Cicilan motor',
        amount: 850_000n,
        dayOfMonth: 18,
        walletId: 'w-bca',
        isSubscription: false,
        remainingCount: 14,
        loanPrincipal: 16_000_000n,
        loanTotalCount: 10,
      }),
    ).rejects.toThrow();

    // Rejects partial loan fields
    await expect(
      saveRule(db, HOUSEHOLD_ID, {
        name: 'Cicilan motor',
        amount: 850_000n,
        dayOfMonth: 18,
        walletId: 'w-bca',
        isSubscription: false,
        remainingCount: 14,
        loanPrincipal: 16_000_000n,
        loanTotalCount: null,
      }),
    ).rejects.toThrow();

    // Rejects loan details on non-installment rule
    await expect(
      saveRule(db, HOUSEHOLD_ID, {
        name: 'Listrik',
        amount: 420_000n,
        dayOfMonth: 11,
        walletId: 'w-bca',
        isSubscription: false,
        remainingCount: null,
        loanPrincipal: 16_000_000n,
        loanTotalCount: 24,
      }),
    ).rejects.toThrow();

    // Valid installment with loan details saves and can be cleared back to monthly
    const saved = await saveRule(db, HOUSEHOLD_ID, {
      name: 'Cicilan motor',
      amount: 850_000n,
      dayOfMonth: 18,
      walletId: 'w-bca',
      isSubscription: false,
      remainingCount: 14,
      loanPrincipal: 16_000_000n,
      loanTotalCount: 24,
    });
    expect(saved.loan_principal).toBe('16000000');
    expect(saved.loan_total_count).toBe(24);

    const cleared = await saveRule(db, HOUSEHOLD_ID, {
      id: saved.id,
      name: 'Cicilan motor',
      amount: 850_000n,
      dayOfMonth: 18,
      walletId: 'w-bca',
      isSubscription: false,
      remainingCount: null,
      loanPrincipal: null,
      loanTotalCount: null,
    });
    expect(cleared.remaining_count).toBeNull();
    expect(cleared.loan_principal).toBeNull();
    expect(cleared.loan_total_count).toBeNull();

    // Restore installment fields for computePlanData check below.
    const restored = await saveRule(db, HOUSEHOLD_ID, {
      id: saved.id,
      name: 'Cicilan motor',
      amount: 850_000n,
      dayOfMonth: 18,
      walletId: 'w-bca',
      isSubscription: false,
      remainingCount: 14,
      loanPrincipal: 16_000_000n,
      loanTotalCount: 24,
    });

    const household = makeHousehold();
    const holdingWallet = makeWallet('w-hold', 'Penampung Sari', 'holding');
    const bca = makeWallet('w-bca', 'BCA', 'bank');
    const windfallCat = makeCategory('cat-thr', 'Uang tak terduga', 9, {
      kind: 'income',
    });
    const annual = makeGoal('g-stnk', 'Pajak motor', 'annual', {
      target_amount: '450000',
      deadline: '2027-03',
      opening_amount: '150000',
      monthly_contribution: '0',
    });

    const holdingIncome = makeTx('tx-hold-in', {
      kind: 'income',
      occurred_on: '2026-12-06',
      wallet_id: 'w-hold',
      amount: '2000000',
      category_id: null,
    });
    const dataHolding = computePlanData({
      household,
      today: '2026-12-08',
      wallets: [bca, holdingWallet],
      categories: [windfallCat],
      goals: [annual],
      recurringRules: [restored],
      transactions: [holdingIncome],
      budgets: [],
      periodCloses: [],
    });
    expect(dataHolding.installments).toHaveLength(1);
    expect(dataHolding.installmentMonthly).toBe(850_000n);
    expect(dataHolding.installmentRatio).toBe(9);
    expect(dataHolding.pendingIncome?.annualAmount).toBe(0n);

    const windfallIncome = makeTx('tx-thr-in', {
      kind: 'income',
      occurred_on: '2026-12-07',
      wallet_id: 'w-bca',
      amount: '2000000',
      category_id: 'cat-thr',
    });
    const dataWindfall = computePlanData({
      household,
      today: '2026-12-08',
      wallets: [bca, holdingWallet],
      categories: [windfallCat],
      goals: [annual],
      recurringRules: [restored],
      transactions: [windfallIncome],
      budgets: [],
      periodCloses: [],
    });
    expect(dataWindfall.pendingIncome?.windfall).toBe(true);
    expect(dataWindfall.pendingIncome?.annualAmount).toBe(0n);
  });
});
