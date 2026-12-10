import 'fake-indexeddb/auto';
import {
  act,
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
import { createSyncStatusStore, type SyncStatusStore } from '../../src/sync/status';
import { setThemePref } from '../../src/ui/theme';
import { SheetProvider, ToastProvider } from '../../src/ui/primitives';

const mocks = vi.hoisted(() => ({
  listMembers: vi.fn(),
  createMember: vi.fn(),
  resetMemberPassword: vi.fn(),
  removeMember: vi.fn(),
  updateHouseholdSetup: vi.fn(),
  signOut: vi.fn(),
  getAppDatabase: vi.fn(),
}));

vi.mock('../../src/household/household', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../../src/household/household')>();
  return {
    ...actual,
    updateHouseholdSetup: mocks.updateHouseholdSetup,
  };
});

vi.mock('../../src/lib/supabase', () => ({
  getSupabase: () => ({}),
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
}));

import {
  NavigationProvider,
  useNavigation,
} from '../../src/app/navigation';
import { resetInstallPromptForTest } from '../../src/app/install';
import { Settings } from '../../src/screens/Settings';

const HOUSEHOLD_ID = '22222222-2222-4222-8222-222222222222';
const ADMIN_ID = 'user-admin';
const PARTNER_ID = 'user-partner';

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
    ...overrides,
  };
}

function setOnline(online: boolean): void {
  Object.defineProperty(window.navigator, 'onLine', {
    configurable: true,
    get: () => online,
  });
}

function setStandalone(standalone: boolean): void {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: query === '(display-mode: standalone)' ? standalone : false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
  Object.defineProperty(window.navigator, 'standalone', {
    configurable: true,
    value: standalone,
  });
}

function NavProbe() {
  const { state } = useNavigation();
  return (
    <div data-testid="nav-state">
      {state.tab}:{state.stack.join('>')}
    </div>
  );
}

let db: AppDatabase;
let syncStore: SyncStatusStore;
const originalMatchMedia = window.matchMedia;

function renderSettings(
  props: Partial<React.ComponentProps<typeof Settings>> = {},
) {
  const onSignedOut = props.onSignedOut ?? vi.fn();
  const onHouseholdUpdated = props.onHouseholdUpdated ?? vi.fn();
  return {
    onSignedOut,
    onHouseholdUpdated,
    ...render(
      <ToastProvider position="above-nav">
        <NavigationProvider>
          <SheetProvider>
            <div id="app-root" className="app">
              <main className="view">
                <Settings
                  household={makeHousehold()}
                  currentUserId={ADMIN_ID}
                  userEmail="budi@contoh.id"
                  db={db}
                  syncStore={syncStore}
                  onHouseholdUpdated={onHouseholdUpdated}
                  onSignedOut={onSignedOut}
                  {...props}
                />
              </main>
            </div>
            <NavProbe />
          </SheetProvider>
        </NavigationProvider>
      </ToastProvider>,
    ),
  };
}

beforeEach(() => {
  db = createDatabase(`keuangan-settings-test-${crypto.randomUUID()}`);
  syncStore = createSyncStatusStore({
    state: 'synced',
    pending: 0,
    lastSyncedAt: '2026-12-09T00:41:00.000Z',
    error: null,
    failingSince: null,
  });
  mocks.getAppDatabase.mockReset().mockReturnValue(db);
  mocks.listMembers.mockReset().mockResolvedValue(makeHousehold().members);
  mocks.createMember.mockReset().mockResolvedValue({
    ok: true,
    userId: 'user-3',
  });
  mocks.resetMemberPassword.mockReset().mockResolvedValue({ ok: true });
  mocks.removeMember.mockReset().mockResolvedValue({ ok: true });
  mocks.updateHouseholdSetup.mockReset().mockResolvedValue(undefined);
  mocks.signOut.mockReset().mockResolvedValue({ ok: true });
  window.localStorage.clear();
  delete document.documentElement.dataset.theme;
  document.documentElement.style.colorScheme = '';
  setThemePref('auto');
  resetInstallPromptForTest();
  setOnline(true);
  setStandalone(true);
});

afterEach(async () => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  resetInstallPromptForTest();
  setOnline(true);
  window.localStorage.clear();
  delete document.documentElement.dataset.theme;
  document.documentElement.style.colorScheme = '';
  if (originalMatchMedia) {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: originalMatchMedia,
    });
  }
  db.close();
  await db.delete();
});

describe('Settings (Atur)', () => {
  test('uses topbar without large hero and renders sections in exact order with member details', async () => {
    const { container } = renderSettings();

    expect(container.querySelector('.hero')).toBeNull();
    const header = container.querySelector('header.topbar');
    expect(header).not.toBeNull();
    expect(
      within(header as HTMLElement).getByRole('heading', {
        level: 1,
        name: 'Atur',
      }),
    ).toBeTruthy();
    expect(
      within(header as HTMLElement).getByRole('button', { name: 'Kembali' }),
    ).toBeTruthy();

    const headings = Array.from(container.querySelectorAll('.pad h2')).map(
      (el) => el.textContent,
    );
    expect(headings).toEqual([
      'Rumah tangga',
      'Tabungan bawaan',
      'Pengingat',
      'Tampilan',
      'Data',
    ]);

    expect(screen.getByText('Budi, admin')).toBeTruthy();
    expect(screen.getByText('Budi, admin').closest('button')).toBeNull();
    expect(
      screen.getByText('budi@contoh.id. Gaji tetap, gajian tanggal 25.'),
    ).toBeTruthy();
    expect(screen.getByText('Rina')).toBeTruthy();
    expect(
      screen.getByText(
        'Penghasilan tidak tetap. Uang bulanan Rp1.500.000.',
      ),
    ).toBeTruthy();
    expect(screen.getByText('Sinkron antar HP')).toBeTruthy();
    expect(
      screen.getByText('Tersinkron dengan HP Rina pukul 07.41.'),
    ).toBeTruthy();
    expect(screen.getByText('Pasang di Layar Utama')).toBeTruthy();
    expect(screen.getByText('Sudah terpasang.')).toBeTruthy();
    expect(
      screen.getByRole('button', { name: 'Keluar dari akun' }),
    ).toBeTruthy();

    await waitFor(() => {
      expect(mocks.listMembers).toHaveBeenCalledWith(HOUSEHOLD_ID);
    });
  });

  test('non-admin member does not see Tambah anggota and member rows are not clickable', async () => {
    const memberHousehold = makeHousehold({ role: 'member' });
    mocks.listMembers.mockResolvedValueOnce(memberHousehold.members);

    const { container } = renderSettings({
      household: memberHousehold,
      currentUserId: PARTNER_ID,
      userEmail: 'rina@contoh.id',
    });

    await waitFor(() => {
      expect(mocks.listMembers).toHaveBeenCalledWith(HOUSEHOLD_ID);
    });

    expect(
      screen.queryByRole('button', { name: 'Tambah anggota' }),
    ).toBeNull();

    const rumahTanggaSection = Array.from(
      container.querySelectorAll('.section'),
    ).find((sec) => sec.querySelector('h2')?.textContent === 'Rumah tangga');
    expect(rumahTanggaSection).toBeTruthy();
    expect(
      within(rumahTanggaSection as HTMLElement).queryAllByRole('button'),
    ).toHaveLength(0);

    expect(screen.getByText('Budi, admin')).toBeTruthy();
    expect(
      screen.getByText(
        'rina@contoh.id. Penghasilan tidak tetap. Uang bulanan Rp1.500.000.',
      ),
    ).toBeTruthy();
  });

  test('admin validates 7-char password without calling createMember, then succeeds with 8-char password and refreshes list', async () => {
    const initialMembers = makeHousehold().members;
    const updatedMembers = [
      ...initialMembers,
      {
        userId: 'user-3',
        displayName: 'Ibu',
        role: 'member' as const,
        incomeKind: 'fixed' as const,
        monthlyAllowance: null,
        expectedIncome: null,
      },
    ];
    mocks.listMembers
      .mockResolvedValueOnce(initialMembers)
      .mockResolvedValueOnce(updatedMembers);

    const onHouseholdUpdated = vi.fn();
    renderSettings({ onHouseholdUpdated });

    fireEvent.click(screen.getByRole('button', { name: 'Tambah anggota' }));
    const dialog = screen.getByRole('dialog');
    expect(
      within(dialog).getByRole('heading', { name: 'Tambah anggota' }),
    ).toBeTruthy();

    fireEvent.change(within(dialog).getByLabelText('Nama'), {
      target: { value: 'Ibu' },
    });
    fireEvent.change(within(dialog).getByLabelText('Email'), {
      target: { value: 'ibu@contoh.id' },
    });
    fireEvent.change(within(dialog).getByLabelText('Kata sandi sementara'), {
      target: { value: '1234567' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Buat akun' }));

    expect(within(dialog).getByRole('alert').textContent).toContain(
      'minimal 8 karakter',
    );
    expect(mocks.createMember).not.toHaveBeenCalled();

    fireEvent.change(within(dialog).getByLabelText('Kata sandi sementara'), {
      target: { value: '12345678' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Buat akun' }));

    await waitFor(() => {
      expect(mocks.createMember).toHaveBeenCalledWith(
        HOUSEHOLD_ID,
        'ibu@contoh.id',
        'Ibu',
        '12345678',
      );
    });

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(onHouseholdUpdated).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Ibu')).toBeTruthy();
    expect(document.querySelector('.toast[role="status"]')?.textContent).toContain(
      'Akun Ibu dibuat. Berikan email dan kata sandi sementara langsung ke orangnya, jangan lewat grup chat.',
    );
  });

  test('shows exact EMAIL_TAKEN mapped message from members.ts when createMember fails', async () => {
    mocks.createMember.mockResolvedValueOnce({
      ok: false,
      message: 'Email ini sudah dipakai akun lain. Pakai email lain.',
    });

    renderSettings();

    fireEvent.click(screen.getByRole('button', { name: 'Tambah anggota' }));
    const dialog = screen.getByRole('dialog');

    fireEvent.change(within(dialog).getByLabelText('Nama'), {
      target: { value: 'Ibu' },
    });
    fireEvent.change(within(dialog).getByLabelText('Email'), {
      target: { value: 'rina@contoh.id' },
    });
    fireEvent.change(within(dialog).getByLabelText('Kata sandi sementara'), {
      target: { value: 'SandiKuat123' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Buat akun' }));

    await waitFor(() => {
      expect(within(dialog).getByRole('alert').textContent).toBe(
        'Email ini sudah dipakai akun lain. Pakai email lain.',
      );
    });
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  test('admin taps member row to open member sheet with reset-password and remove options', async () => {
    renderSettings();

    const rinaButton = screen.getByRole('button', { name: /Rina/ });
    fireEvent.click(rinaButton);

    const dialog = screen.getByRole('dialog');
    expect(
      within(dialog).getByRole('heading', { name: 'Rina' }),
    ).toBeTruthy();
    expect(
      within(dialog).getByRole('button', { name: 'Hapus dari rumah tangga' }),
    ).toBeTruthy();

    // Rejects 7-char password before invoking resetMemberPassword.
    fireEvent.change(
      within(dialog).getByLabelText('Kata sandi sementara baru'),
      { target: { value: '1234567' } },
    );
    fireEvent.click(
      within(dialog).getByRole('button', { name: 'Atur ulang kata sandi' }),
    );
    expect(within(dialog).getByRole('alert').textContent).toContain(
      'minimal 8 karakter',
    );
    expect(mocks.resetMemberPassword).not.toHaveBeenCalled();

    fireEvent.change(
      within(dialog).getByLabelText('Kata sandi sementara baru'),
      { target: { value: 'SandiBaru123' } },
    );
    fireEvent.click(
      within(dialog).getByRole('button', { name: 'Atur ulang kata sandi' }),
    );

    await waitFor(() => {
      expect(mocks.resetMemberPassword).toHaveBeenCalledWith(
        HOUSEHOLD_ID,
        PARTNER_ID,
        'SandiBaru123',
      );
    });
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(document.querySelector('.toast[role="status"]')?.textContent).toContain(
      'Kata sandi Rina diatur ulang. Berikan kata sandi sementara langsung ke Rina.',
    );
  });

  test('selecting Gelap applies data-theme="dark" and persists pairwise.theme in localStorage', () => {
    renderSettings();

    const themeGroup = screen.getByRole('group', { name: 'Tampilan' });
    const gelapBtn = within(themeGroup).getByRole('button', { name: 'Gelap' });
    expect(
      within(themeGroup)
        .getByRole('button', { name: 'Ikuti HP' })
        .getAttribute('aria-pressed'),
    ).toBe('true');

    fireEvent.click(gelapBtn);

    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(window.localStorage.getItem('pairwise.theme')).toBe('dark');
    expect(gelapBtn.getAttribute('aria-pressed')).toBe('true');

    fireEvent.click(
      within(themeGroup).getByRole('button', { name: 'Terang' }),
    );
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(window.localStorage.getItem('pairwise.theme')).toBe('light');
  });

  test('handles offline and stalled sync rows (RestoreSheet only for admin; plain text for member)', async () => {
    await db.outbox.bulkAdd([
      { table: 'transactions', rowId: 't-1' },
      { table: 'transactions', rowId: 't-2' },
    ]);

    setOnline(false);
    const { unmount } = renderSettings();

    await waitFor(() => {
      expect(
        screen.getByText('Tidak tersambung. 2 catatan menunggu dikirim.'),
      ).toBeTruthy();
    });
    unmount();

    // Stalled (> 10 minutes failing while online)
    setOnline(true);
    syncStore.set({
      state: 'error',
      pending: 2,
      lastSyncedAt: '2026-12-09T00:00:00.000Z',
      error: 'NETWORK',
      failingSince: new Date(Date.now() - 15 * 60 * 1000).toISOString(),
    });

    // Non-admin member: non-technical copy, non-clickable row
    const { unmount: unmountMember } = renderSettings({
      household: makeHousehold({ role: 'member' }),
      currentUserId: PARTNER_ID,
    });

    await waitFor(() => {
      expect(
        screen.getByText(
          'Belum tersinkron. 2 catatan menunggu dikirim. Admin rumah tangga perlu memperbaikinya.',
        ),
      ).toBeTruthy();
    });
    const stalledRowText = screen.getByText('Sinkron antar HP');
    expect(stalledRowText.closest('button')).toBeNull();
    expect(document.body.textContent).not.toMatch(
      /Supabase|server|Restore|dijeda/i,
    );
    unmountMember();

    // Admin: clickable row opens RestoreSheet
    renderSettings({ household: makeHousehold({ role: 'admin' }) });
    await waitFor(() => {
      expect(
        screen.getByText(
          'Belum tersinkron. 2 catatan menunggu dikirim. Tekan untuk melihat cara memperbaikinya.',
        ),
      ).toBeTruthy();
    });

    fireEvent.click(
      screen.getByRole('button', { name: /Sinkron antar HP/ }),
    );
    const dialog = screen.getByRole('dialog');
    expect(
      within(dialog).getByRole('heading', { name: 'Menyalakan sinkron lagi' }),
    ).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Tutup' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  test('renders install status and opens InstallSheet when tapped', () => {
    setStandalone(false);
    renderSettings();

    expect(screen.getByText(/Belum terpasang\./)).toBeTruthy();
    fireEvent.click(
      screen.getByRole('button', { name: /Pasang di Layar Utama/ }),
    );

    const dialog = screen.getByRole('dialog');
    expect(
      within(dialog).getByRole('heading', {
        name: 'Pasang di Layar Utama iPhone',
      }),
    ).toBeTruthy();
  });

  test('signing out with 3 pending outbox entries mentions 3, uses "Keluar tetap", and calls signOut({ force: true })', async () => {
    await db.outbox.bulkAdd([
      { table: 'transactions', rowId: 't-1' },
      { table: 'transactions', rowId: 't-2' },
      { table: 'transactions', rowId: 't-3' },
    ]);

    const onSignedOut = vi.fn();
    renderSettings({ onSignedOut });

    await waitFor(async () => {
      expect(await db.outbox.count()).toBe(3);
    });

    fireEvent.click(screen.getByRole('button', { name: 'Keluar dari akun' }));

    const dialog = screen.getByRole('dialog');
    expect(
      within(dialog).getByRole('heading', { name: 'Keluar dari akun?' }),
    ).toBeTruthy();
    await waitFor(() => {
      expect(within(dialog).getByText(/3 catatan belum terkirim/)).toBeTruthy();
    });

    const confirmBtn = within(dialog).getByRole('button', {
      name: 'Keluar tetap',
    });
    await act(async () => {
      fireEvent.click(confirmBtn);
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(mocks.signOut).toHaveBeenCalledWith({ force: true });
      expect(onSignedOut).toHaveBeenCalledTimes(1);
    });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  test('signing out with 0 pending entries calls signOut() without force and runs onSignedOut', async () => {
    const onSignedOut = vi.fn();
    renderSettings({ onSignedOut });

    fireEvent.click(screen.getByRole('button', { name: 'Keluar dari akun' }));
    const dialog = screen.getByRole('dialog');
    expect(
      within(dialog).getByText(
        'Catatan yang sudah terkirim tetap tersimpan. Masuk lagi dengan email dan kata sandi yang sama.',
      ),
    ).toBeTruthy();
    expect(dialog.textContent).not.toMatch(/Supabase|Google Sheets/i);

    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'Keluar' }));
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(mocks.signOut).toHaveBeenCalledWith();
      expect(onSignedOut).toHaveBeenCalledTimes(1);
    });
  });

  test('falls back cleanly to household.members when listMembers rejects', async () => {
    mocks.listMembers.mockRejectedValueOnce(new Error('network error'));
    renderSettings();

    await waitFor(() => {
      expect(mocks.listMembers).toHaveBeenCalledTimes(1);
    });
    expect(screen.getByText('Budi, admin')).toBeTruthy();
    expect(screen.getByText('Rina')).toBeTruthy();
  });

  test('validates empty name, invalid email, double-submit, and offline submission in MemberNewSheet', async () => {
    let resolveCreate!: (value: { ok: true; userId: string }) => void;
    mocks.createMember.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveCreate = resolve;
        }),
    );

    renderSettings({ userEmail: null });
    expect(screen.getByText('Gaji tetap, gajian tanggal 25.')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Tambah anggota' }));
    const dialog = screen.getByRole('dialog');

    fireEvent.click(within(dialog).getByRole('button', { name: 'Buat akun' }));
    expect(within(dialog).getByRole('alert').textContent).toBe(
      'Tulis namanya dulu.',
    );

    fireEvent.change(within(dialog).getByLabelText('Nama'), {
      target: { value: 'Ibu' },
    });
    fireEvent.change(within(dialog).getByLabelText('Email'), {
      target: { value: 'ibu@' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Buat akun' }));
    expect(within(dialog).getByRole('alert').textContent).toBe(
      'Email belum benar. Contoh: nama@gmail.com.',
    );

    fireEvent.change(within(dialog).getByLabelText('Email'), {
      target: { value: 'ibu@contoh.id' },
    });
    fireEvent.change(within(dialog).getByLabelText('Kata sandi sementara'), {
      target: { value: '12345678' },
    });

    setOnline(false);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Buat akun' }));
    expect(within(dialog).getByRole('alert').textContent).toBe(
      'Menambah anggota butuh internet. Coba lagi setelah tersambung.',
    );
    expect(mocks.createMember).not.toHaveBeenCalled();

    setOnline(true);
    const submitBtn = within(dialog).getByRole('button', {
      name: 'Buat akun',
    }) as HTMLButtonElement;
    fireEvent.click(submitBtn);
    fireEvent.click(submitBtn);
    expect(submitBtn.disabled).toBe(true);
    expect(mocks.createMember).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveCreate({ ok: true, userId: 'user-3' });
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
  });

  test('shows error alert when signOut rejects and navigates back via Kembali button', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.signOut.mockRejectedValueOnce(new Error('signout failed'));

    function NavWrapped() {
      const { push } = useNavigation();
      return (
        <>
          <button type="button" onClick={() => push('settings')}>
            Buka Atur
          </button>
          <Settings
            household={makeHousehold()}
            currentUserId={ADMIN_ID}
            userEmail="budi@contoh.id"
            db={db}
            syncStore={syncStore}
            onSignedOut={vi.fn()}
          />
          <NavProbe />
        </>
      );
    }

    render(
      <ToastProvider position="above-nav">
        <NavigationProvider>
          <SheetProvider>
            <div id="app-root" className="app">
              <main className="view">
                <NavWrapped />
              </main>
            </div>
          </SheetProvider>
        </NavigationProvider>
      </ToastProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Buka Atur' }));
    expect(screen.getByTestId('nav-state').textContent).toBe('home:settings');

    fireEvent.click(screen.getByRole('button', { name: 'Keluar dari akun' }));
    const dialog = screen.getByRole('dialog');
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'Keluar' }));
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(within(dialog).getByRole('alert').textContent).toBe(
        'Gagal keluar dari akun. Coba lagi.',
      );
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Batal' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Kembali' }));
    await waitFor(() => {
      expect(screen.getByTestId('nav-state').textContent).toBe('home:');
    });
  });

  test('admin edits routine and windfall saving shares with 5% steppers and persists via updateHouseholdSetup', async () => {
    const onHouseholdUpdated = vi.fn();
    renderSettings({ onHouseholdUpdated });

    const routineGroup = screen.getByRole('group', {
      name: 'Porsi dari uang masuk rutin',
    });
    const windfallGroup = screen.getByRole('group', {
      name: 'Porsi dari uang tak terduga',
    });

    expect(within(routineGroup).getByText('20%')).toBeTruthy();
    expect(within(windfallGroup).getByText('50%')).toBeTruthy();

    const routinePlus = within(routineGroup).getByRole('button', {
      name: 'Tambah Porsi dari uang masuk rutin 5%',
    });
    routinePlus.focus();
    fireEvent.click(routinePlus);

    await waitFor(() => {
      expect(mocks.updateHouseholdSetup).toHaveBeenCalledWith(
        expect.anything(),
        HOUSEHOLD_ID,
        { settings: { savePct: 25 } },
        db,
      );
      expect(onHouseholdUpdated).toHaveBeenCalledTimes(1);
    });
    expect(within(routineGroup).getByText('25%')).toBeTruthy();
    expect(document.activeElement).toBe(routinePlus);

    const windfallMinus = within(windfallGroup).getByRole('button', {
      name: 'Kurangi Porsi dari uang tak terduga 5%',
    });
    windfallMinus.focus();
    fireEvent.click(windfallMinus);

    await waitFor(() => {
      expect(mocks.updateHouseholdSetup).toHaveBeenLastCalledWith(
        expect.anything(),
        HOUSEHOLD_ID,
        { settings: { windfallPct: 45 } },
        db,
      );
      expect(onHouseholdUpdated).toHaveBeenCalledTimes(2);
    });
    expect(within(windfallGroup).getByText('45%')).toBeTruthy();
    expect(document.activeElement).toBe(windfallMinus);
  });

  test('clamps routine share to 5-50% and windfall share to 5-100%, and reverts on error', async () => {
    const { rerender } = renderSettings({
      household: makeHousehold({
        settings: {
          setupDone: true,
          savePct: 50,
          windfallPct: 100,
          periodMode: 'payday',
          leftoverAction: 'save',
        },
      }),
    });

    const routinePlus = screen.getByRole('button', {
      name: 'Tambah Porsi dari uang masuk rutin 5%',
    }) as HTMLButtonElement;
    const windfallPlus = screen.getByRole('button', {
      name: 'Tambah Porsi dari uang tak terduga 5%',
    }) as HTMLButtonElement;
    expect(routinePlus.disabled).toBe(true);
    expect(windfallPlus.disabled).toBe(true);

    mocks.updateHouseholdSetup.mockRejectedValueOnce(new Error('network fail'));
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Kurangi Porsi dari uang masuk rutin 5%',
      }),
    );

    await waitFor(() => {
      expect(screen.getByText('50%')).toBeTruthy();
      const toastText =
        document.querySelector('.toast[role="status"]')?.textContent ?? '';
      expect(toastText.length).toBeGreaterThan(0);
      expect(toastText).not.toMatch(/network fail|supabase/i);
    });

    rerender(
      <ToastProvider position="above-nav">
        <NavigationProvider>
          <SheetProvider>
            <div id="app-root" className="app">
              <main className="view">
                <Settings
                  household={makeHousehold({
                    settings: {
                      setupDone: true,
                      savePct: 5,
                      windfallPct: 5,
                      periodMode: 'payday',
                      leftoverAction: 'save',
                    },
                  })}
                  currentUserId={ADMIN_ID}
                  userEmail="budi@contoh.id"
                  db={db}
                  syncStore={syncStore}
                  onSignedOut={vi.fn()}
                />
              </main>
            </div>
            <NavProbe />
          </SheetProvider>
        </NavigationProvider>
      </ToastProvider>,
    );

    expect(
      (
        screen.getByRole('button', {
          name: 'Kurangi Porsi dari uang masuk rutin 5%',
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    expect(
      (
        screen.getByRole('button', {
          name: 'Kurangi Porsi dari uang tak terduga 5%',
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
  });

  test('non-admin member sees plain text for default saving shares without steppers', async () => {
    const memberHousehold = makeHousehold({ role: 'member' });
    mocks.listMembers.mockResolvedValueOnce(memberHousehold.members);

    renderSettings({
      household: memberHousehold,
      currentUserId: PARTNER_ID,
      userEmail: 'rina@contoh.id',
    });

    expect(
      screen.getByText(
        'Porsi dari uang masuk rutin 20%. Porsi dari uang tak terduga 50%. Hanya admin yang bisa mengubahnya.',
      ),
    ).toBeTruthy();
    expect(
      screen.queryByRole('group', { name: 'Porsi dari uang masuk rutin' }),
    ).toBeNull();
    expect(
      screen.queryByRole('group', { name: 'Porsi dari uang tak terduga' }),
    ).toBeNull();
  });

  test('hides removed members from Rumah tangga list and partner sync meta', async () => {
    const householdWithRemoved = makeHousehold({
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
          removedAt: '2026-12-09T10:00:00.000Z',
        },
      ],
    });
    mocks.listMembers.mockResolvedValueOnce(householdWithRemoved.members);

    renderSettings({ household: householdWithRemoved });

    await waitFor(() => {
      expect(screen.getByText('Budi, admin')).toBeTruthy();
    });
    expect(screen.queryByText('Rina')).toBeNull();
    expect(screen.queryByText(/HP Rina/)).toBeNull();
  });

  test('renders Ringkasan mingguan switch under Pengingat without iPhone warning and persists to meta', async () => {
    setStandalone(false);
    mocks.listMembers.mockResolvedValueOnce(makeHousehold().members);

    renderSettings();

    expect(
      screen.getByRole('heading', { level: 2, name: 'Pengingat' }),
    ).toBeTruthy();
    expect(screen.getByText('Di Beranda, Senin sampai Rabu.')).toBeTruthy();
    expect(screen.queryByText(/Pengingat belum bisa muncul/)).toBeNull();

    const toggle = screen.getByRole('switch', { name: 'Ringkasan mingguan' });
    await waitFor(() => {
      expect(toggle.getAttribute('aria-checked')).toBe('true');
    });

    fireEvent.click(toggle);
    await waitFor(async () => {
      expect(toggle.getAttribute('aria-checked')).toBe('false');
      expect((await db.meta.get('weekly:on'))?.value).toBe('0');
    });

    fireEvent.click(toggle);
    await waitFor(async () => {
      expect(toggle.getAttribute('aria-checked')).toBe('true');
      expect((await db.meta.get('weekly:on'))?.value).toBe('1');
    });
  });
});
