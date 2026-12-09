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

type AuthListener = (
  event: string,
  session: { user: { id: string; email?: string } } | null,
) => void;

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  onAuthStateChange: vi.fn(),
  loadHousehold: vi.fn(),
  loadCachedHousehold: vi.fn(),
  createHousehold: vi.fn(),
  updateHouseholdSetup: vi.fn(),
  setMemberIncome: vi.fn(),
  createMember: vi.fn(),
  resetMemberPassword: vi.fn(),
  listMembers: vi.fn(),
  signOut: vi.fn(),
  startSession: vi.fn(),
  signIn: vi.fn(),
  notifySyncWrite: vi.fn(),
  getAppDatabase: vi.fn(),
}));

vi.mock('../../src/lib/supabase', () => ({
  getSupabase: () => ({
    auth: {
      getSession: mocks.getSession,
      onAuthStateChange: mocks.onAuthStateChange,
    },
  }),
}));

vi.mock('../../src/household/household', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../../src/household/household')>();
  return {
    ...actual,
    loadHousehold: mocks.loadHousehold,
    loadCachedHousehold: mocks.loadCachedHousehold,
    createHousehold: mocks.createHousehold,
    updateHouseholdSetup: mocks.updateHouseholdSetup,
    setMemberIncome: mocks.setMemberIncome,
  };
});

vi.mock('../../src/household/members', () => ({
  createMember: mocks.createMember,
  resetMemberPassword: mocks.resetMemberPassword,
  listMembers: mocks.listMembers,
}));

vi.mock('../../src/auth/session', () => ({
  getAppDatabase: mocks.getAppDatabase,
  notifySyncWrite: mocks.notifySyncWrite,
  signIn: mocks.signIn,
  signOut: mocks.signOut,
  startSession: mocks.startSession,
}));

vi.mock('../../src/lib/storage', () => ({
  requestPersistentStorage: vi.fn().mockResolvedValue('unsupported'),
}));

import { App } from '../../src/App';

function createDeferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeHousehold(overrides: Partial<Household> = {}): Household {
  return {
    id: '22222222-2222-4222-8222-222222222222',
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
        userId: 'user-1',
        displayName: 'Suami',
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
let authListener: AuthListener | null = null;
let stopSessionSpy: ReturnType<typeof vi.fn<() => void>>;

beforeEach(() => {
  db = createDatabase(`keuangan-app-test-${crypto.randomUUID()}`);
  authListener = null;
  stopSessionSpy = vi.fn<() => void>();

  mocks.getAppDatabase.mockReturnValue(db);
  mocks.getSession.mockReset().mockResolvedValue({
    data: { session: null },
    error: null,
  });
  mocks.onAuthStateChange
    .mockReset()
    .mockImplementation((listener: AuthListener) => {
      authListener = listener;
      return {
        data: {
          subscription: {
            unsubscribe: vi.fn(),
          },
        },
      };
    });
  mocks.loadHousehold.mockReset().mockResolvedValue(null);
  mocks.loadCachedHousehold.mockReset().mockResolvedValue(null);
  mocks.createHousehold.mockReset().mockResolvedValue('hh-1');
  mocks.updateHouseholdSetup.mockReset().mockResolvedValue(undefined);
  mocks.setMemberIncome.mockReset().mockResolvedValue(undefined);
  mocks.createMember.mockReset().mockResolvedValue({
    ok: true,
    userId: 'user-2',
  });
  mocks.resetMemberPassword.mockReset().mockResolvedValue({ ok: true });
  mocks.listMembers.mockReset().mockResolvedValue([]);
  mocks.signOut.mockReset().mockResolvedValue({ ok: true });
  mocks.startSession.mockReset().mockImplementation(() => stopSessionSpy);
  mocks.signIn.mockReset().mockResolvedValue({ ok: true });
  mocks.notifySyncWrite.mockReset();
});

afterEach(async () => {
  cleanup();
  vi.restoreAllMocks();
  db.close();
  await db.delete();
});

describe('App', () => {
  test('never flashes Buat rumah tangga before initial loadHousehold resolves on reload', async () => {
    const getSessionDeferred = createDeferred<{
      data: { session: { user: { id: string; email?: string } } | null };
      error: null;
    }>();
    const householdDeferred = createDeferred<Household | null>();
    const headingsAtLoadStart: Array<string | null | undefined> = [];

    mocks.getSession.mockReturnValue(getSessionDeferred.promise);
    mocks.loadHousehold.mockImplementation(() => {
      headingsAtLoadStart.push(document.querySelector('h1')?.textContent);
      return householdDeferred.promise;
    });

    render(<App />);
    expect(screen.getByText('Memuat sesi...')).toBeTruthy();

    await act(async () => {
      getSessionDeferred.resolve({
        data: { session: { user: { id: 'user-1', email: 'suami@example.com' } } },
        error: null,
      });
      await Promise.resolve();
    });

    expect(headingsAtLoadStart).toEqual(['Keuangan Rumah Tangga']);
    expect(
      screen.queryByRole('heading', { name: 'Buat rumah tangga' }),
    ).toBeNull();
    expect(screen.getByText('Memuat rumah tangga...')).toBeTruthy();

    await act(async () => {
      householdDeferred.resolve(makeHousehold());
      await Promise.resolve();
    });

    expect(
      screen.getByRole('navigation', { name: 'Menu utama' }),
    ).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Pairwise' })).toBeTruthy();
    await waitFor(() => {
      expect(screen.getByText('Rencana belum diisi.')).toBeTruthy();
    });
  });

  test('never flashes Buat rumah tangga right after sign-in before loadHousehold settles', async () => {
    const householdDeferred = createDeferred<Household | null>();
    const headingsAtLoadStart: Array<string | null | undefined> = [];

    mocks.loadHousehold.mockImplementation(() => {
      headingsAtLoadStart.push(document.querySelector('h1')?.textContent);
      return householdDeferred.promise;
    });

    render(<App />);
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Pairwise' })).toBeTruthy();
    });

    await act(async () => {
      authListener?.('SIGNED_IN', {
        user: { id: 'user-1', email: 'suami@example.com' },
      });
      await Promise.resolve();
    });

    expect(headingsAtLoadStart).toEqual(['Keuangan Rumah Tangga']);
    expect(
      screen.queryByRole('heading', { name: 'Buat rumah tangga' }),
    ).toBeNull();
    expect(screen.getByText('Memuat rumah tangga...')).toBeTruthy();

    await act(async () => {
      householdDeferred.resolve(null);
      await Promise.resolve();
    });

    expect(
      screen.getByRole('heading', { name: 'Buat rumah tangga' }),
    ).toBeTruthy();
  });

  test('shows loading screen and stops prior session immediately when user switches without sign-out', async () => {
    const user2Deferred = createDeferred<Household | null>();
    const headingsAtLoadStart: Array<string | null | undefined> = [];

    mocks.getSession.mockResolvedValue({
      data: { session: { user: { id: 'user-1', email: 'suami@example.com' } } },
      error: null,
    });
    mocks.loadHousehold
      .mockResolvedValueOnce(makeHousehold({ id: 'hh-1', name: 'Keluarga Satu' }))
      .mockImplementationOnce(() => {
        headingsAtLoadStart.push(document.querySelector('h1')?.textContent);
        return user2Deferred.promise;
      });

    render(<App />);

    await waitFor(() => {
      expect(
        screen.getByRole('navigation', { name: 'Menu utama' }),
      ).toBeTruthy();
      expect(screen.getByText(/gajian/i)).toBeTruthy();
    });
    expect(mocks.startSession).toHaveBeenCalledTimes(1);
    expect(mocks.startSession).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: 'hh-1', name: 'Keluarga Satu' }),
    );

    await act(async () => {
      authListener?.('SIGNED_IN', {
        user: { id: 'user-2', email: 'istri@example.com' },
      });
      await Promise.resolve();
    });

    expect(headingsAtLoadStart).toEqual(['Keuangan Rumah Tangga']);
    expect(screen.getByText('Memuat rumah tangga...')).toBeTruthy();
    expect(mocks.startSession).toHaveBeenCalledTimes(1);
    expect(stopSessionSpy).toHaveBeenCalledTimes(1);

    await act(async () => {
      user2Deferred.resolve(
        makeHousehold({
          id: 'hh-2',
          name: 'Keluarga Dua',
          payday: 10,
          settings: {
            setupDone: true,
            savePct: 20,
            windfallPct: 50,
            periodMode: 'start_day',
            leftoverAction: 'save',
          },
        }),
      );
      await Promise.resolve();
    });

    expect(screen.getByText(/awal periode/i)).toBeTruthy();
    expect(mocks.startSession).toHaveBeenCalledTimes(2);
    expect(mocks.startSession).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: 'hh-2', name: 'Keluarga Dua' }),
    );
  });

  test('does not restart SyncEngine or Realtime channel when household members refresh', async () => {
    const initialHousehold = makeHousehold();
    const updatedHousehold = makeHousehold({
      members: [
        {
          userId: 'user-1',
          displayName: 'Suami',
          role: 'admin',
          incomeKind: 'fixed',
          monthlyAllowance: null,
          expectedIncome: null,
        },
        {
          userId: 'user-2',
          displayName: 'Istri',
          role: 'member',
          incomeKind: 'fixed',
          monthlyAllowance: null,
          expectedIncome: null,
        },
      ],
    });

    mocks.getSession.mockResolvedValue({
      data: { session: { user: { id: 'user-1', email: 'suami@example.com' } } },
      error: null,
    });
    mocks.loadHousehold
      .mockResolvedValueOnce(initialHousehold)
      .mockResolvedValueOnce(updatedHousehold);

    render(<App />);

    await waitFor(() => {
      expect(
        screen.getByRole('navigation', { name: 'Menu utama' }),
      ).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Atur' })).toBeTruthy();
    });

    expect(mocks.startSession).toHaveBeenCalledTimes(1);
    expect(stopSessionSpy).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Atur' }));
    fireEvent.click(screen.getByRole('button', { name: 'Tambah anggota' }));

    const dialog = screen.getByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Nama'), {
      target: { value: 'Istri' },
    });
    fireEvent.change(within(dialog).getByLabelText('Email'), {
      target: { value: 'istri@example.com' },
    });
    fireEvent.change(within(dialog).getByLabelText('Kata sandi sementara'), {
      target: { value: 'SandiKuat123' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Buat akun' }));

    await waitFor(() => {
      expect(screen.getByText('Istri')).toBeTruthy();
    });

    // Flush passive effects so any unintended startSession restart runs before asserting.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(mocks.startSession).toHaveBeenCalledTimes(1);
    expect(stopSessionSpy).not.toHaveBeenCalled();
  });

  test('uses guarded signOut with confirmation and cancel on householdError screen', async () => {
    mocks.getSession.mockResolvedValue({
      data: { session: { user: { id: 'user-1', email: 'suami@example.com' } } },
      error: null,
    });
    mocks.loadHousehold.mockRejectedValue(new Error('network down'));
    mocks.signOut.mockResolvedValueOnce({ ok: false, pending: 2 });

    render(<App />);

    await waitFor(() => {
      expect(
        screen.getByText(
          'Gagal memuat data rumah tangga. Periksa koneksi lalu coba lagi.',
        ),
      ).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Keluar' }));

    await waitFor(() => {
      expect(
        screen.getByText(
          'Ada 2 catatan yang belum terkirim. Keluar tetap?',
        ),
      ).toBeTruthy();
    });

    expect(mocks.signOut).toHaveBeenCalledTimes(1);
    expect(mocks.signOut).toHaveBeenNthCalledWith(1);

    fireEvent.click(screen.getByRole('button', { name: 'Batal' }));
    expect(
      screen.queryByText(
        'Ada 2 catatan yang belum terkirim. Keluar tetap?',
      ),
    ).toBeNull();

    mocks.signOut.mockResolvedValueOnce({ ok: false, pending: 2 });
    fireEvent.click(screen.getByRole('button', { name: 'Keluar' }));
    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: 'Keluar tetap' }),
      ).toBeTruthy();
    });

    mocks.signOut.mockResolvedValueOnce({ ok: true });
    fireEvent.click(screen.getByRole('button', { name: 'Keluar tetap' }));

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Pairwise' })).toBeTruthy();
    });
    expect(mocks.signOut).toHaveBeenNthCalledWith(3, { force: true });
  });

  test('disables sign-out button while pending and shows role="alert" error on householdError signOut failure', async () => {
    mocks.getSession.mockResolvedValue({
      data: { session: { user: { id: 'user-1', email: 'suami@example.com' } } },
      error: null,
    });
    mocks.loadHousehold.mockRejectedValue(new Error('network down'));

    const signOutDeferred = createDeferred<{ ok: true }>();
    mocks.signOut.mockReturnValueOnce(signOutDeferred.promise);

    render(<App />);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Keluar' })).toBeTruthy();
    });

    const signOutButton = screen.getByRole('button', {
      name: 'Keluar',
    }) as HTMLButtonElement;
    fireEvent.click(signOutButton);
    expect(signOutButton.disabled).toBe(true);

    await act(async () => {
      signOutDeferred.reject(new Error('signOut failed'));
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(signOutButton.disabled).toBe(false);
    });

    const alerts = screen.getAllByRole('alert');
    expect(alerts.length).toBeGreaterThanOrEqual(2);
    expect(
      alerts.some((el) => el.textContent?.includes('Gagal keluar dari akun')),
    ).toBe(true);
  });

  test('disables sign-out button while pending and shows role="alert" error on CreateHousehold signOut failure', async () => {
    mocks.getSession.mockResolvedValue({
      data: { session: { user: { id: 'user-1', email: 'suami@example.com' } } },
      error: null,
    });
    mocks.loadHousehold.mockResolvedValue(null);

    const signOutDeferred = createDeferred<{ ok: true }>();
    mocks.signOut.mockReturnValueOnce(signOutDeferred.promise);

    render(<App />);

    await waitFor(() => {
      expect(
        screen.getByRole('heading', { name: 'Buat rumah tangga' }),
      ).toBeTruthy();
    });

    const signOutButton = screen.getByRole('button', {
      name: 'Keluar',
    }) as HTMLButtonElement;
    fireEvent.click(signOutButton);
    expect(signOutButton.disabled).toBe(true);

    await act(async () => {
      signOutDeferred.reject(new Error('signOut failed'));
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(signOutButton.disabled).toBe(false);
    });

    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('Gagal keluar dari akun');

    mocks.signOut.mockResolvedValueOnce({ ok: false, pending: 1 });
    fireEvent.click(signOutButton);
    await waitFor(() => {
      expect(
        screen.getByText(
          'Ada 1 catatan yang belum terkirim. Keluar tetap?',
        ),
      ).toBeTruthy();
    });

    const forceDeferred = createDeferred<{ ok: true }>();
    mocks.signOut.mockReturnValueOnce(forceDeferred.promise);
    const forceButton = screen.getByRole('button', {
      name: 'Keluar tetap',
    }) as HTMLButtonElement;
    const cancelButton = screen.getByRole('button', {
      name: 'Batal',
    }) as HTMLButtonElement;
    fireEvent.click(forceButton);
    expect(forceButton.disabled).toBe(true);
    expect(cancelButton.disabled).toBe(true);
    expect(signOutButton.disabled).toBe(true);

    await act(async () => {
      forceDeferred.reject(new Error('force signOut failed'));
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(forceButton.disabled).toBe(false);
    });
    expect(screen.getAllByRole('alert').some((el) => el.textContent?.includes('Gagal keluar dari akun'))).toBe(true);

    mocks.signOut.mockResolvedValueOnce({ ok: true });
    fireEvent.click(forceButton);

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Pairwise' })).toBeTruthy();
    });
  });

  test('shows error alert and re-enables buttons when force sign-out fails on householdError screen', async () => {
    mocks.getSession.mockResolvedValue({
      data: { session: { user: { id: 'user-1', email: 'suami@example.com' } } },
      error: null,
    });
    mocks.loadHousehold.mockRejectedValue(new Error('network down'));
    mocks.signOut.mockResolvedValueOnce({ ok: false, pending: 3 });

    render(<App />);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Keluar' })).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Keluar' }));

    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: 'Keluar tetap' }),
      ).toBeTruthy();
    });

    const forceDeferred = createDeferred<{ ok: true }>();
    mocks.signOut.mockReturnValueOnce(forceDeferred.promise);
    const forceButton = screen.getByRole('button', {
      name: 'Keluar tetap',
    }) as HTMLButtonElement;
    fireEvent.click(forceButton);
    expect(forceButton.disabled).toBe(true);

    await act(async () => {
      forceDeferred.reject(new Error('signOut error'));
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(forceButton.disabled).toBe(false);
    });
    expect(
      screen
        .getAllByRole('alert')
        .some((el) => el.textContent?.includes('Gagal keluar dari akun')),
    ).toBe(true);
  });

  test('retries loading household when clicking Coba lagi on householdError screen', async () => {
    mocks.getSession.mockResolvedValue({
      data: { session: { user: { id: 'user-1', email: 'suami@example.com' } } },
      error: null,
    });
    mocks.loadHousehold
      .mockRejectedValueOnce(new Error('network down'))
      .mockResolvedValueOnce(makeHousehold({ name: 'Keluarga Pulih' }));

    render(<App />);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Coba lagi' })).toBeTruthy();
    });

    expect(
      screen.getByRole('button', { name: 'Coba lagi' }).classList.contains('secondary'),
    ).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: 'Coba lagi' }));

    await waitFor(() => {
      expect(
        screen.getByRole('navigation', { name: 'Menu utama' }),
      ).toBeTruthy();
      expect(screen.getByRole('heading', { name: 'Pairwise' })).toBeTruthy();
    });
    expect(mocks.startSession).toHaveBeenCalledTimes(1);
    expect(mocks.startSession).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'Keluarga Pulih' }),
    );
  });

  test('renders 5-button BottomNav with aria-current="page" on Beranda immediately from cached household with setupDone=true', async () => {
    const pendingRemote = createDeferred<Household | null>();
    mocks.getSession.mockResolvedValue({
      data: { session: { user: { id: 'user-1', email: 'suami@example.com' } } },
      error: null,
    });
    mocks.loadCachedHousehold.mockResolvedValue(
      makeHousehold({
        settings: {
          setupDone: true,
          savePct: 20,
          windfallPct: 50,
          periodMode: 'payday',
          leftoverAction: 'save',
        },
      }),
    );
    mocks.loadHousehold.mockReturnValue(pendingRemote.promise);

    const { container } = render(<App />);

    await waitFor(() => {
      expect(
        screen.getByRole('navigation', { name: 'Menu utama' }),
      ).toBeTruthy();
    });

    const nav = screen.getByRole('navigation', { name: 'Menu utama' });
    const navButtons = Array.from(nav.querySelectorAll('button'));
    expect(
      navButtons.map((btn) => btn.getAttribute('aria-label') ?? btn.textContent),
    ).toEqual(['Beranda', 'Rencana', 'Catat', 'Tabungan', 'Laporan']);

    const berandaBtn = screen.getByRole('button', { name: 'Beranda' });
    expect(berandaBtn.getAttribute('aria-current')).toBe('page');
    expect(screen.getByRole('button', { name: 'Rencana' }).hasAttribute('aria-current')).toBe(false);
    expect(screen.getByRole('button', { name: 'Catat' }).id).toBe('catatBtn');

    // Sheet and Toast overlays must render outside #app-root.
    const appRoot = document.getElementById('app-root');
    expect(appRoot).not.toBeNull();
    expect(appRoot?.classList.contains('app')).toBe(true);
    const toast = container.querySelector('.toast');
    const sheet = container.querySelector('.sheet');
    expect(toast).not.toBeNull();
    expect(sheet).not.toBeNull();
    expect(appRoot?.contains(toast)).toBe(false);
    expect(appRoot?.contains(sheet)).toBe(false);

    // Rencana renders Plan screen; stage 1 placeholders remain for Tabungan and Laporan.
    fireEvent.click(screen.getByRole('button', { name: 'Rencana' }));
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Rencana' })).toBeTruthy();
      expect(screen.getByText('Tagihan bulanan')).toBeTruthy();
    });
    expect(screen.getByRole('button', { name: 'Rencana' }).getAttribute('aria-current')).toBe('page');
    expect(document.title).toBe('Rencana · Pairwise');

    fireEvent.click(screen.getByRole('button', { name: 'Tabungan' }));
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Tabungan' })).toBeTruthy();
      expect(screen.getByText('Utang dan piutang')).toBeTruthy();
    });
    expect(document.title).toBe('Tabungan · Pairwise');

    fireEvent.click(screen.getByRole('button', { name: 'Laporan' }));
    expect(
      screen.getByText('Laporan bulanan hadir di pembaruan berikutnya.'),
    ).toBeTruthy();
    expect(document.title).toBe('Laporan · Pairwise');

    // Gear opens stack screen Atur, clearing tab aria-current; pressing Beranda clears stack.
    fireEvent.click(screen.getByRole('button', { name: 'Atur' }));
    expect(screen.getByRole('heading', { name: 'Atur' })).toBeTruthy();
    expect(document.title).toBe('Atur · Pairwise');
    expect(
      screen.getByRole('button', { name: 'Laporan' }).hasAttribute('aria-current'),
    ).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: 'Beranda' }));
    expect(document.title).toBe('Beranda · Pairwise');
    expect(
      screen.getByRole('button', { name: 'Beranda' }).getAttribute('aria-current'),
    ).toBe('page');

    // Catat opens sheet outside #app-root while setting inert on #app-root.
    fireEvent.click(screen.getByRole('button', { name: 'Catat' }));
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(appRoot?.hasAttribute('inert')).toBe(true);
  });

  test('renders Masuk without BottomNav when user has no session', async () => {
    mocks.getSession.mockResolvedValue({
      data: { session: null },
      error: null,
    });

    render(<App />);

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Pairwise' })).toBeTruthy();
    });
    expect(screen.getByRole('button', { name: 'Masuk' })).toBeTruthy();
    expect(screen.queryByRole('navigation')).toBeNull();
  });

  test('gates setupDone=false to Setup for admin and WaitForAdmin for member without BottomNav', async () => {
    mocks.getSession.mockResolvedValue({
      data: { session: { user: { id: 'user-1', email: 'suami@example.com' } } },
      error: null,
    });
    mocks.loadHousehold.mockResolvedValueOnce(
      makeHousehold({
        role: 'admin',
        settings: {
          setupDone: false,
          savePct: 20,
          windfallPct: 50,
          periodMode: 'payday',
          leftoverAction: 'save',
        },
      }),
    );

    const { unmount } = render(<App />);

    await waitFor(() => {
      expect(
        screen.getByRole('heading', { name: 'Penyiapan awal' }),
      ).toBeTruthy();
    });
    expect(screen.queryByRole('navigation')).toBeNull();
    unmount();

    mocks.getSession.mockResolvedValue({
      data: { session: { user: { id: 'user-2', email: 'istri@example.com' } } },
      error: null,
    });
    mocks.loadHousehold.mockResolvedValueOnce(
      makeHousehold({
        role: 'member',
        settings: {
          setupDone: false,
          savePct: 20,
          windfallPct: 50,
          periodMode: 'payday',
          leftoverAction: 'save',
        },
        members: [
          {
            userId: 'user-1',
            displayName: 'Budi',
            role: 'admin',
            incomeKind: 'fixed',
            monthlyAllowance: null,
            expectedIncome: null,
          },
          {
            userId: 'user-2',
            displayName: 'Sari',
            role: 'member',
            incomeKind: 'fixed',
            monthlyAllowance: null,
            expectedIncome: null,
          },
        ],
      }),
    );

    render(<App />);

    await waitFor(() => {
      expect(
        screen.getByText(/Admin rumah tangga belum menyelesaikan penyiapan awal.*Budi/),
      ).toBeTruthy();
    });
    expect(screen.getByRole('heading', { name: 'Pairwise' })).toBeTruthy();
    expect(
      screen.getByRole('button', { name: 'Keluar dari akun' }),
    ).toBeTruthy();
    expect(screen.queryByRole('navigation')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Keluar dari akun' }));
    await waitFor(() => {
      expect(mocks.signOut).toHaveBeenCalledTimes(1);
    });
  });

  test('renders cached AppShell when loadHousehold rejects faster than loadCachedHousehold resolves', async () => {
    const cacheDeferred = createDeferred<Household | null>();
    mocks.getSession.mockResolvedValue({
      data: { session: { user: { id: 'user-1', email: 'suami@example.com' } } },
      error: null,
    });
    mocks.loadCachedHousehold.mockReturnValue(cacheDeferred.promise);
    mocks.loadHousehold.mockRejectedValue(new Error('offline'));

    render(<App />);

    await act(async () => {
      await Promise.resolve();
    });

    await act(async () => {
      cacheDeferred.resolve(
        makeHousehold({
          name: 'Keluarga Offline',
          settings: {
            setupDone: true,
            savePct: 20,
            windfallPct: 50,
            periodMode: 'start_day',
            leftoverAction: 'save',
          },
        }),
      );
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(
        screen.getByRole('navigation', { name: 'Menu utama' }),
      ).toBeTruthy();
      expect(screen.getByText(/awal periode/i)).toBeTruthy();
    });
    expect(mocks.startSession).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'Keluarga Offline' }),
    );
    expect(
      screen.queryByText(
        'Gagal memuat data rumah tangga. Periksa koneksi lalu coba lagi.',
      ),
    ).toBeNull();
  });

  test('ignores cached household that does not list current user in members', async () => {
    mocks.getSession.mockResolvedValue({
      data: { session: { user: { id: 'user-1', email: 'suami@example.com' } } },
      error: null,
    });
    mocks.loadCachedHousehold.mockResolvedValue(
      makeHousehold({
        name: 'Keluarga Orang Lain',
        members: [],
      }),
    );
    mocks.loadHousehold.mockRejectedValue(new Error('offline'));

    render(<App />);

    await waitFor(() => {
      expect(
        screen.getByText(
          'Gagal memuat data rumah tangga. Periksa koneksi lalu coba lagi.',
        ),
      ).toBeTruthy();
    });
    expect(screen.queryByText('Keluarga Orang Lain')).toBeNull();
  });

  test('signs out and shows removed notice on Login when loadHousehold returns { kind: removed }', async () => {
    mocks.getSession.mockResolvedValue({
      data: { session: { user: { id: 'user-2', email: 'rina@example.com' } } },
      error: null,
    });
    mocks.loadHousehold.mockResolvedValueOnce({ kind: 'removed' });

    render(<App />);

    await waitFor(() => {
      expect(
        screen.getByText(
          'Akunmu sudah dihapus dari rumah tangga ini. Hubungi admin kalau ini keliru.',
        ),
      ).toBeTruthy();
    });
    expect(mocks.signOut).toHaveBeenCalledWith({ force: true });
    expect(screen.getByRole('button', { name: 'Masuk' })).toBeTruthy();

    // Signing in again clears the removed notice on Login.
    mocks.signIn.mockResolvedValueOnce({ ok: true });
    mocks.getSession.mockResolvedValueOnce({
      data: { session: { user: { id: 'user-1', email: 'suami@example.com' } } },
      error: null,
    });
    mocks.loadHousehold.mockResolvedValueOnce(makeHousehold());
    fireEvent.change(screen.getByLabelText('Email'), {
      target: { value: 'suami@example.com' },
    });
    fireEvent.change(screen.getByLabelText('Kata sandi'), {
      target: { value: 'Password123' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Masuk' }));

    await waitFor(() => {
      expect(
        screen.queryByText(
          'Akunmu sudah dihapus dari rumah tangga ini. Hubungi admin kalau ini keliru.',
        ),
      ).toBeNull();
    });
  });

  test('rejects cached household offline when current user has removedAt set', async () => {
    mocks.getSession.mockResolvedValue({
      data: { session: { user: { id: 'user-2', email: 'rina@example.com' } } },
      error: null,
    });
    mocks.loadCachedHousehold.mockResolvedValue(
      makeHousehold({
        members: [
          {
            userId: 'user-1',
            displayName: 'Suami',
            role: 'admin',
            incomeKind: 'fixed',
            monthlyAllowance: null,
            expectedIncome: 8_000_000n,
            removedAt: null,
          },
          {
            userId: 'user-2',
            displayName: 'Rina',
            role: 'member',
            incomeKind: 'irregular',
            monthlyAllowance: 1_500_000n,
            expectedIncome: null,
            removedAt: '2026-12-09T10:00:00.000Z',
          },
        ],
      }),
    );
    mocks.loadHousehold.mockRejectedValue(new Error('offline'));

    render(<App />);

    await waitFor(() => {
      expect(
        screen.getByText(
          'Gagal memuat data rumah tangga. Periksa koneksi lalu coba lagi.',
        ),
      ).toBeTruthy();
    });
    expect(screen.queryByRole('navigation', { name: 'Menu utama' })).toBeNull();
  });
});
