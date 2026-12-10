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
import { NavigationProvider } from '../../src/app/navigation';
import { createDatabase, type AppDatabase } from '../../src/db/database';
import type { Household } from '../../src/household/household';
import { writeLocal } from '../../src/sync/local-write';
import {
  createSyncStatusStore,
  type SyncStatusStore,
} from '../../src/sync/status';
import { SheetProvider, ToastProvider } from '../../src/ui/primitives';

const mocks = vi.hoisted(() => ({
  listMembers: vi.fn(),
  createMember: vi.fn(),
  resetMemberPassword: vi.fn(),
  removeMember: vi.fn(),
  signOut: vi.fn(),
  getAppDatabase: vi.fn(),
  notifySyncWrite: vi.fn(),
}));

vi.mock('../../src/household/members', () => ({
  listMembers: mocks.listMembers,
  createMember: mocks.createMember,
  resetMemberPassword: mocks.resetMemberPassword,
  removeMember: mocks.removeMember,
}));

vi.mock('../../src/auth/session', () => ({
  signOut: mocks.signOut,
  getAppDatabase: mocks.getAppDatabase,
  notifySyncWrite: mocks.notifySyncWrite,
}));

import { History } from '../../src/screens/History';
import { Settings } from '../../src/screens/Settings';
import { MemberResetSheet } from '../../src/sheets/MemberSheets';

const HOUSEHOLD_ID = '22222222-2222-4222-8222-222222222222';
const ADMIN_ID = 'user-admin';
const PARTNER_ID = 'user-rina';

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
        removedAt: null,
      },
      {
        userId: PARTNER_ID,
        displayName: 'Rina',
        role: 'member',
        incomeKind: 'irregular',
        monthlyAllowance: 1_500_000n,
        expectedIncome: null,
        removedAt: null,
      },
    ],
    ...overrides,
  };
}

function setOnline(online: boolean): void {
  Object.defineProperty(window.navigator, 'onLine', {
    configurable: true,
    get: () => online,
  });
}

let db: AppDatabase;
let syncStore: SyncStatusStore;

beforeEach(() => {
  db = createDatabase(`member-sheets-test-${crypto.randomUUID()}`);
  syncStore = createSyncStatusStore({
    state: 'synced',
    pending: 0,
    lastSyncedAt: '2026-12-09T00:41:00.000Z',
    error: null,
    failingSince: null,
  });
  mocks.getAppDatabase.mockReset().mockReturnValue(db);
  mocks.listMembers.mockReset().mockResolvedValue(makeHousehold().members);
  mocks.createMember.mockReset().mockResolvedValue({ ok: true, userId: 'u-3' });
  mocks.resetMemberPassword.mockReset().mockResolvedValue({ ok: true });
  mocks.removeMember.mockReset().mockResolvedValue({ ok: true });
  mocks.signOut.mockReset().mockResolvedValue({ ok: true });
  setOnline(true);
});

afterEach(async () => {
  cleanup();
  setOnline(true);
  db.close();
  await db.delete();
});

describe('Member removal in MemberResetSheet & Settings', () => {
  test('admin sees remove block for another member, not for self; non-admin never sees remove block', () => {
    const household = makeHousehold();
    const admin = household.members[0];
    const rina = household.members[1];

    // Admin viewing another member -> sees Hapus dari rumah tangga
    const view1 = render(
      <ToastProvider>
        <MemberResetSheet
          householdId={HOUSEHOLD_ID}
          member={rina}
          currentUserId={ADMIN_ID}
          isAdmin
          onClose={() => {}}
        />
      </ToastProvider>,
    );
    expect(
      screen.getByRole('button', { name: 'Hapus dari rumah tangga' }),
    ).toBeTruthy();
    view1.unmount();

    // Admin viewing self -> NO remove block
    const view2 = render(
      <ToastProvider>
        <MemberResetSheet
          householdId={HOUSEHOLD_ID}
          member={admin}
          currentUserId={ADMIN_ID}
          isAdmin
          onClose={() => {}}
        />
      </ToastProvider>,
    );
    expect(
      screen.queryByRole('button', { name: 'Hapus dari rumah tangga' }),
    ).toBeNull();
    view2.unmount();

    // Non-admin member -> NO remove block
    render(
      <ToastProvider>
        <MemberResetSheet
          householdId={HOUSEHOLD_ID}
          member={admin}
          currentUserId={PARTNER_ID}
          isAdmin={false}
          onClose={() => {}}
        />
      </ToastProvider>,
    );
    expect(
      screen.queryByRole('button', { name: 'Hapus dari rumah tangga' }),
    ).toBeNull();
  });

  test('shows offline alert without calling removeMember, surfaces LAST_ADMIN error, keeps sheet open, and manages cancel focus', async () => {
    const household = makeHousehold();
    const rina = household.members[1];
    const onClose = vi.fn();

    render(
      <ToastProvider>
        <MemberResetSheet
          householdId={HOUSEHOLD_ID}
          member={rina}
          currentUserId={ADMIN_ID}
          isAdmin
          onClose={onClose}
        />
      </ToastProvider>,
    );

    const askBtn = screen.getByRole('button', {
      name: 'Hapus dari rumah tangga',
    });
    fireEvent.click(askBtn);
    expect(
      screen.getByText(
        'Rina tidak bisa masuk lagi. Catatan yang pernah dibuat tetap tersimpan.',
      ),
    ).toBeTruthy();
    const delBox = document.getElementById('delBox');
    expect(delBox).not.toBeNull();
    expect(document.activeElement?.id).toBe('delNo');

    // Offline blocks RPC and keeps confirmation open
    setOnline(false);
    fireEvent.click(screen.getByRole('button', { name: 'Hapus anggota' }));
    expect(screen.getByRole('alert').textContent).toBe(
      'Menghapus anggota butuh internet.',
    );
    expect(mocks.removeMember).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(document.getElementById('delBox')).not.toBeNull();

    // Online + LAST_ADMIN mapped MemberResult error keeps confirmation open
    setOnline(true);
    mocks.removeMember.mockResolvedValueOnce({
      ok: false,
      message: 'Rumah tangga harus punya setidaknya satu admin.',
    });
    fireEvent.click(screen.getByRole('button', { name: 'Hapus anggota' }));
    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toBe(
        'Rumah tangga harus punya setidaknya satu admin.',
      );
    });
    expect(onClose).not.toHaveBeenCalled();
    expect(document.getElementById('delBox')).not.toBeNull();

    // Cancelling confirmation clears alert, hides #delBox, and restores focus to #delAsk
    fireEvent.click(document.getElementById('delNo')!);
    expect(document.getElementById('delBox')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(document.activeElement?.id).toBe('delAsk');
  });

  test('removes member from Settings, shows toast, hides them from active list, and preserves their name in History', async () => {
    const household = makeHousehold();
    const afterRemoval = [
      household.members[0],
      { ...household.members[1], removedAt: '2026-12-09T10:00:00.000Z' },
    ];
    mocks.listMembers
      .mockResolvedValueOnce(household.members)
      .mockResolvedValueOnce(afterRemoval);
    const onHouseholdUpdated = vi.fn();

    const settingsView = render(
      <ToastProvider position="above-nav">
        <NavigationProvider>
          <SheetProvider>
            <Settings
              household={household}
              currentUserId={ADMIN_ID}
              userEmail="budi@contoh.id"
              db={db}
              syncStore={syncStore}
              onHouseholdUpdated={onHouseholdUpdated}
              onSignedOut={() => {}}
            />
          </SheetProvider>
        </NavigationProvider>
      </ToastProvider>,
    );

    const rinaRow = await screen.findByRole('button', {
      name: /Rina.*atur ulang kata sandi atau hapus/,
    });
    fireEvent.click(rinaRow);

    const dialog = screen.getByRole('dialog');
    fireEvent.click(
      within(dialog).getByRole('button', { name: 'Hapus dari rumah tangga' }),
    );
    fireEvent.click(
      within(dialog).getByRole('button', { name: 'Hapus anggota' }),
    );

    await waitFor(() => {
      expect(mocks.removeMember).toHaveBeenCalledWith(HOUSEHOLD_ID, PARTNER_ID);
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(onHouseholdUpdated).toHaveBeenCalledTimes(1);
    expect(
      document.querySelector('.toast[role="status"]')?.textContent,
    ).toBe('Rina dihapus dari rumah tangga.');
    await waitFor(() => {
      expect(screen.queryByText('Rina')).toBeNull();
    });
    settingsView.unmount();

    // Historical transaction recorded by Rina still displays "Rina" in History
    await writeLocal(db, 'wallets', {
      id: 'w-bca',
      household_id: HOUSEHOLD_ID,
      name: 'BCA Kamu',
      kind: 'bank',
      owner_user_id: ADMIN_ID,
      currency: 'IDR',
      opening_balance: '1000000',
      reconciled_on: null,
      sort_order: 0,
      deleted_at: null,
      created_at: '2026-11-25T00:00:00.000Z',
    });
    await writeLocal(db, 'categories', {
      id: 'cat-dapur',
      household_id: HOUSEHOLD_ID,
      name: 'Dapur',
      kind: 'expense',
      parent_id: null,
      icon: null,
      group_kind: 'needs',
      sort_order: 0,
      deleted_at: null,
      created_at: '2026-11-25T00:00:00.000Z',
    });
    await writeLocal(db, 'transactions', {
      id: 'tx-rina-old',
      household_id: HOUSEHOLD_ID,
      kind: 'expense',
      occurred_on: '2026-12-08',
      wallet_id: 'w-bca',
      to_wallet_id: null,
      amount: '50000',
      category_id: 'cat-dapur',
      paid_by: PARTNER_ID,
      note: 'Beli buah',
      tags: [],
      parent_id: null,
      splits: null,
      goal_id: null,
      rule_id: null,
      debt_id: null,
      deleted_at: null,
      created_at: '2026-12-08T02:00:00.000Z',
    });

    render(
      <ToastProvider position="above-nav">
        <NavigationProvider>
          <SheetProvider>
            <History
              household={makeHousehold({ members: afterRemoval })}
              currentUserId={ADMIN_ID}
              db={db}
              today="2026-12-09"
            />
          </SheetProvider>
        </NavigationProvider>
      </ToastProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText('Beli buah')).toBeTruthy();
    });
    expect(screen.getByText(/Dapur, BCA Kamu, Rina/)).toBeTruthy();
  });
});
