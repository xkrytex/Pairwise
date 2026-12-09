import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  getAppDatabase,
  getSessionUser,
  notifySyncWrite,
  signIn,
  signOut,
  startSession,
  type SessionSupabaseClient,
} from '../../src/auth/session';
import { createDatabase, type AppDatabase } from '../../src/db/database';
import type { Household } from '../../src/household/household';
import type { SyncEngine } from '../../src/sync/engine';
import { pendingCount, writeLocal } from '../../src/sync/local-write';
import { createSyncStatusStore, syncStatusStore } from '../../src/sync/status';

const HOUSEHOLD: Household = {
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
    {
      userId: 'user-2',
      displayName: 'Istri',
      role: 'member',
      incomeKind: 'fixed',
      monthlyAllowance: null,
      expectedIncome: null,
    },
  ],
};

let db: AppDatabase;
let dbName: string;

function makeWalletInput(id: string) {
  return {
    id,
    household_id: HOUSEHOLD.id,
    deleted_at: null,
    created_at: '2026-12-07T00:00:00.000Z',
    name: `Dompet ${id}`,
    kind: 'cash' as const,
    owner_user_id: null,
    currency: 'IDR',
    opening_balance: '100000',
    reconciled_on: null,
    sort_order: 0,
  };
}

function makeFakeClient(overrides: Partial<SessionSupabaseClient['auth']> = {}): SessionSupabaseClient {
  return {
    auth: {
      signInWithPassword: vi.fn().mockResolvedValue({ data: { user: null, session: null }, error: null }),
      signOut: vi.fn().mockResolvedValue({ error: null }),
      getSession: vi.fn().mockResolvedValue({ data: { session: null }, error: null }),
      ...overrides,
    },
  };
}

function makeFakeEngine(): SyncEngine & {
  start: ReturnType<typeof vi.fn<() => void>>;
  stop: ReturnType<typeof vi.fn<() => void>>;
  syncNow: ReturnType<typeof vi.fn<() => Promise<void>>>;
  notifyLocalWrite: ReturnType<typeof vi.fn<() => void>>;
} {
  return {
    start: vi.fn<() => void>(),
    stop: vi.fn<() => void>(),
    syncNow: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
    notifyLocalWrite: vi.fn<() => void>(),
    getStatus: () => syncStatusStore.get(),
  };
}

beforeEach(() => {
  dbName = `keuangan-session-test-${crypto.randomUUID()}`;
  db = createDatabase(dbName);
  syncStatusStore.set({
    state: 'local',
    pending: 0,
    lastSyncedAt: null,
    error: null,
    failingSince: null,
  });
});

afterEach(async () => {
  vi.restoreAllMocks();
  db.close();
  await db.delete();
});

describe('signIn', () => {
  test('returns ok: true on valid credentials', async () => {
    const signInWithPassword = vi.fn().mockResolvedValue({
      data: { user: { id: 'user-1', email: 'suami@example.com' }, session: {} },
      error: null,
    });
    const client = makeFakeClient({ signInWithPassword });

    const result = await signIn('suami@example.com', 'rahasia123', { client });

    expect(result).toEqual({ ok: true });
    expect(signInWithPassword).toHaveBeenCalledWith({
      email: 'suami@example.com',
      password: 'rahasia123',
    });
  });

  test.each([
    'Invalid login credentials',
    'invalid login credentials',
  ])('maps %s to Indonesian invalid credentials message', async (message) => {
    const client = makeFakeClient({
      signInWithPassword: vi.fn().mockResolvedValue({
        data: { user: null, session: null },
        error: { message },
      }),
    });

    const result = await signIn('suami@example.com', 'salah', { client });

    expect(result).toEqual({
      ok: false,
      message: 'Email atau kata sandi salah.',
    });
  });

  test('maps returned fetch/network error to offline Indonesian message', async () => {
    const err = new Error('Failed to fetch');
    err.name = 'AuthRetryableFetchError';
    const client = makeFakeClient({
      signInWithPassword: vi.fn().mockResolvedValue({
        data: { user: null, session: null },
        error: err,
      }),
    });

    const result = await signIn('suami@example.com', 'rahasia123', { client });

    expect(result).toEqual({
      ok: false,
      message: 'Belum tersambung ke internet.',
    });
  });

  test('maps rejected TypeError from fetch to offline Indonesian message', async () => {
    const client = makeFakeClient({
      signInWithPassword: vi.fn().mockRejectedValue(new TypeError('Failed to fetch')),
    });

    const result = await signIn('suami@example.com', 'rahasia123', { client });

    expect(result).toEqual({
      ok: false,
      message: 'Belum tersambung ke internet.',
    });
  });

  test('maps unexpected auth errors to plain Indonesian fallback without em-dashes', async () => {
    const client = makeFakeClient({
      signInWithPassword: vi.fn().mockResolvedValue({
        data: { user: null, session: null },
        error: { message: 'Email not confirmed' },
      }),
    });

    const result = await signIn('suami@example.com', 'rahasia123', { client });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.message.length).toBeGreaterThan(0);
      expect(result.message).not.toContain('—');
    }
  });
});

describe('signOut', () => {
  test('blocks signOut when 3 pending entries exist and leaves auth, engine, and DB intact', async () => {
    await writeLocal(db, 'wallets', makeWalletInput('w-1'), 1765100000001);
    await writeLocal(db, 'wallets', makeWalletInput('w-2'), 1765100000002);
    await writeLocal(db, 'wallets', makeWalletInput('w-3'), 1765100000003);

    const engine = makeFakeEngine();
    const stopSession = startSession(HOUSEHOLD, {
      db,
      transport: {
        applyChanges: vi.fn(),
        fetchChanges: vi.fn().mockResolvedValue([]),
      },
      subscribeRealtime: () => () => {},
      createEngine: () => engine,
    });

    const authSignOut = vi.fn().mockResolvedValue({ error: null });
    const client = makeFakeClient({ signOut: authSignOut });
    const deleteSpy = vi.spyOn(db, 'delete');

    const result = await signOut({ client, db });

    expect(result).toEqual({ ok: false, pending: 3 });
    expect(authSignOut).not.toHaveBeenCalled();
    expect(engine.stop).not.toHaveBeenCalled();
    expect(deleteSpy).not.toHaveBeenCalled();
    expect(await pendingCount(db)).toBe(3);
    expect(await db.wallets.count()).toBe(3);

    stopSession();
  });

  test('signOut({ force: true }) stops active engine, calls auth.signOut, deletes DB, and resets syncStatusStore', async () => {
    await writeLocal(db, 'wallets', makeWalletInput('w-1'), 1765100000001);
    await writeLocal(db, 'wallets', makeWalletInput('w-2'), 1765100000002);
    await writeLocal(db, 'wallets', makeWalletInput('w-3'), 1765100000003);

    syncStatusStore.set({
      state: 'error',
      pending: 3,
      lastSyncedAt: '2026-12-07T00:00:00.000Z',
      error: 'NETWORK',
      failingSince: '2026-12-07T00:00:00.000Z',
    });

    const engine = makeFakeEngine();
    startSession(HOUSEHOLD, {
      db,
      transport: {
        applyChanges: vi.fn(),
        fetchChanges: vi.fn().mockResolvedValue([]),
      },
      subscribeRealtime: () => () => {},
      createEngine: () => engine,
    });

    const authSignOut = vi.fn().mockResolvedValue({ error: null });
    const client = makeFakeClient({ signOut: authSignOut });
    const deleteSpy = vi.spyOn(db, 'delete');

    const result = await signOut({ force: true, client, db });

    expect(result).toEqual({ ok: true });
    expect(engine.stop).toHaveBeenCalledTimes(1);
    expect(authSignOut).toHaveBeenCalledTimes(1);
    expect(deleteSpy).toHaveBeenCalledTimes(1);
    expect(syncStatusStore.get()).toEqual({
      state: 'local',
      pending: 0,
      lastSyncedAt: null,
      error: null,
      failingSince: null,
    });

    const reopened = createDatabase(dbName);
    expect(await reopened.wallets.count()).toBe(0);
    expect(await reopened.outbox.count()).toBe(0);
    reopened.close();
  });

  test('signOut without pending entries signs out and deletes DB without force', async () => {
    const authSignOut = vi.fn().mockResolvedValue({ error: null });
    const client = makeFakeClient({ signOut: authSignOut });
    const deleteSpy = vi.spyOn(db, 'delete');

    const result = await signOut({ client, db });

    expect(result).toEqual({ ok: true });
    expect(authSignOut).toHaveBeenCalledTimes(1);
    expect(deleteSpy).toHaveBeenCalledTimes(1);
  });

  test('signOut resets default getAppDatabase singleton so next call gets a fresh instance', async () => {
    const firstDb = getAppDatabase();
    const secondRef = getAppDatabase();
    expect(secondRef).toBe(firstDb);

    const client = makeFakeClient();
    const result = await signOut({ force: true, client });
    expect(result).toEqual({ ok: true });

    const freshDb = getAppDatabase();
    expect(freshDb).not.toBe(firstDb);

    await signOut({ force: true, client });
  });
});

describe('startSession, notifySyncWrite, and getSessionUser', () => {
  test('starts sync engine, routes notifySyncWrite, stops previous engine on restart, and cleans up on stop', () => {
    const firstEngine = makeFakeEngine();
    const secondEngine = makeFakeEngine();
    const statusStore = createSyncStatusStore();
    const createEngine = vi
      .fn()
      .mockReturnValueOnce(firstEngine)
      .mockReturnValueOnce(secondEngine);

    const transport = {
      applyChanges: vi.fn(),
      fetchChanges: vi.fn().mockResolvedValue([]),
    };
    const subscribeRealtime = vi.fn(() => () => {});

    notifySyncWrite();

    const stopFirst = startSession(HOUSEHOLD, {
      db,
      transport,
      subscribeRealtime,
      statusStore,
      createEngine,
    });

    expect(firstEngine.start).toHaveBeenCalledTimes(1);
    notifySyncWrite();
    expect(firstEngine.notifyLocalWrite).toHaveBeenCalledTimes(1);

    const stopSecond = startSession(HOUSEHOLD, {
      db,
      transport,
      subscribeRealtime,
      statusStore,
      createEngine,
    });

    expect(firstEngine.stop).toHaveBeenCalledTimes(1);
    expect(secondEngine.start).toHaveBeenCalledTimes(1);

    // Calling stale stopFirst must not clear the second active engine.
    stopFirst();
    notifySyncWrite();
    expect(secondEngine.notifyLocalWrite).toHaveBeenCalledTimes(1);

    stopSecond();
    expect(secondEngine.stop).toHaveBeenCalledTimes(1);

    notifySyncWrite();
    expect(secondEngine.notifyLocalWrite).toHaveBeenCalledTimes(1);
  });

  test('getSessionUser returns user from session or null when unauthenticated', async () => {
    const authedClient = makeFakeClient({
      getSession: vi.fn().mockResolvedValue({
        data: { session: { user: { id: 'user-1', email: 'suami@example.com' } } },
        error: null,
      }),
    });
    expect(await getSessionUser({ client: authedClient })).toEqual({
      id: 'user-1',
      email: 'suami@example.com',
    });

    const guestClient = makeFakeClient({
      getSession: vi.fn().mockResolvedValue({
        data: { session: null },
        error: null,
      }),
    });
    expect(await getSessionUser({ client: guestClient })).toBeNull();
  });
});
