import 'fake-indexeddb/auto';
import { setImmediate as nextImmediate } from 'node:timers';
import type { SupabaseClient } from '@supabase/supabase-js';
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { createDatabase, type AppDatabase } from '../../src/db/database';
import {
  createSupabaseRealtimeSubscriber,
  createSyncEngine,
  type SyncEngine,
} from '../../src/sync/engine';
import { formatHlc } from '../../src/sync/hlc';
import { pendingCount, writeLocal } from '../../src/sync/local-write';
import {
  createSyncStatusStore,
  syncErrorMessage,
  syncStatusStore,
  useSyncStatus,
  type SyncStatusStore,
} from '../../src/sync/status';
import { SYNCED_TABLES, type WalletRow } from '../../src/sync/tables';
import {
  SyncError,
  type SyncErrorCode,
} from '../../src/sync/transport';
import { FakeTransport } from '../helpers/fake-transport';

const HOUSEHOLD_ID = '22222222-2222-4222-8222-222222222222';
const REMOTE_NODE = 'f'.repeat(32);
const BASE_NOW_MS = 1765100000000;

let db: AppDatabase;
let transport: FakeTransport;
let statusStore: SyncStatusStore;
let engine: SyncEngine | null;

function makeWalletInput(
  overrides: Partial<Parameters<typeof writeLocal<'wallets'>>[2]> = {},
) {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    household_id: HOUSEHOLD_ID,
    deleted_at: null,
    created_at: '2026-12-07T00:00:00.000Z',
    name: 'Dompet Tunai',
    kind: 'cash' as const,
    owner_user_id: null,
    currency: 'IDR',
    opening_balance: '1000000',
    reconciled_on: null,
    sort_order: 0,
    ...overrides,
  };
}

function makeRemoteWallet(
  index: number,
  overrides: Partial<WalletRow> = {},
): WalletRow {
  const padded = String(index).padStart(12, '0');
  return {
    id: `11111111-1111-4111-8111-${padded}`,
    household_id: HOUSEHOLD_ID,
    hlc: formatHlc({
      wallMs: BASE_NOW_MS + index,
      counter: 0,
      nodeId: REMOTE_NODE,
    }),
    updated_by: '99999999-9999-4999-8999-999999999999',
    deleted_at: null,
    server_seq: index,
    created_at: '2026-12-07T00:00:00.000Z',
    name: `Dompet Remote ${index}`,
    kind: 'cash',
    owner_user_id: null,
    currency: 'IDR',
    opening_balance: String(index * 1000),
    reconciled_on: null,
    sort_order: index,
    ...overrides,
  };
}

function createDeferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function setOnlineState(online: boolean): void {
  Object.defineProperty(window.navigator, 'onLine', {
    configurable: true,
    get: () => online,
  });
}

function setVisibilityState(state: DocumentVisibilityState): void {
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => state,
  });
}

async function flushMicrotasks(): Promise<void> {
  await vi.advanceTimersByTimeAsync(0);
  for (let i = 0; i < 20; i += 1) {
    await new Promise<void>((resolve) => {
      nextImmediate(resolve);
    });
  }
}

async function settleSync(): Promise<void> {
  await flushMicrotasks();
  for (let i = 0; i < 100 && statusStore.get().state === 'syncing'; i += 1) {
    await new Promise<void>((resolve) => {
      nextImmediate(resolve);
    });
  }
}

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
  });
  vi.setSystemTime(BASE_NOW_MS);
  setOnlineState(true);
  setVisibilityState('visible');

  db = createDatabase(`keuangan-engine-test-${crypto.randomUUID()}`);
  transport = new FakeTransport();
  statusStore = createSyncStatusStore();
  engine = null;
});

afterEach(async () => {
  engine?.stop();
  engine = null;
  vi.useRealTimers();
  vi.restoreAllMocks();
  setOnlineState(true);
  setVisibilityState('visible');
  syncStatusStore.set({
    state: 'local',
    pending: 0,
    lastSyncedAt: null,
    error: null,
    failingSince: null,
  });
  db.close();
  await db.delete();
});

describe('sync status store and error messages', () => {
  test('returns Indonesian user messages without em-dashes for all error codes', () => {
    expect(syncErrorMessage('CLOCK_AHEAD')).toBe(
      'Jam di perangkat ini tidak sesuai. Periksa pengaturan tanggal dan jam.',
    );
    expect(syncErrorMessage('NOT_MEMBER')).toBe(
      'Akun ini tidak lagi terdaftar di rumah tangga. Hubungi admin.',
    );
    expect(syncErrorMessage('NETWORK')).toBe(
      'Belum tersambung. Catatan tetap tersimpan di perangkat.',
    );

    const codes: SyncErrorCode[] = [
      'CLOCK_AHEAD',
      'NOT_MEMBER',
      'NETWORK',
      'UNKNOWN_TABLE',
      'UNKNOWN',
    ];
    for (const code of codes) {
      const message = syncErrorMessage(code);
      expect(message.length).toBeGreaterThan(10);
      expect(message).not.toContain('—');
    }
  });

  test('isolates separate stores and updates React components via useSyncStatus', () => {
    const storeA = createSyncStatusStore();
    const storeB = createSyncStatusStore();

    expect(storeA.get()).toEqual({
      state: 'local',
      pending: 0,
      lastSyncedAt: null,
      error: null,
      failingSince: null,
    });

    const { result } = renderHook(() => useSyncStatus(storeA));
    expect(result.current).toEqual(storeA.get());

    act(() => {
      storeA.set({
        state: 'synced',
        pending: 0,
        lastSyncedAt: '2026-12-07T00:00:00.000Z',
        error: null,
        failingSince: null,
      });
    });

    expect(result.current.state).toBe('synced');
    expect(result.current.lastSyncedAt).toBe('2026-12-07T00:00:00.000Z');
    expect(storeB.get().state).toBe('local');
  });
});

describe('createSyncEngine', () => {
  test('debounces three notifyLocalWrite calls within 500 ms into a single push after 1,000 ms', async () => {
    engine = createSyncEngine({
      db,
      transport,
      statusStore,
      now: () => Date.now(),
    });

    await writeLocal(
      db,
      'wallets',
      makeWalletInput({
        id: '11111111-1111-4111-8111-000000000001',
        name: 'Tunai 1',
      }),
      Date.now(),
    );
    engine.notifyLocalWrite();
    await flushMicrotasks();

    expect(statusStore.get().state).toBe('local');
    expect(statusStore.get().pending).toBe(1);

    await vi.advanceTimersByTimeAsync(200);
    await writeLocal(
      db,
      'wallets',
      makeWalletInput({
        id: '11111111-1111-4111-8111-000000000002',
        name: 'Tunai 2',
      }),
      Date.now(),
    );
    engine.notifyLocalWrite();

    await vi.advanceTimersByTimeAsync(250);
    await writeLocal(
      db,
      'wallets',
      makeWalletInput({
        id: '11111111-1111-4111-8111-000000000003',
        name: 'Tunai 3',
      }),
      Date.now(),
    );
    engine.notifyLocalWrite();

    await vi.advanceTimersByTimeAsync(999);
    await flushMicrotasks();
    expect(transport.getApplyCalls()).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(1);
    await settleSync();
    expect(transport.getApplyCalls()).toHaveLength(1);
    expect(transport.getApplyCalls()[0]?.rows).toHaveLength(3);
    expect(await pendingCount(db)).toBe(0);
    expect(statusStore.get().state).toBe('synced');
  });

  test('transitions status syncing -> synced with pending = 0 and lastSyncedAt populated', async () => {
    const observedStates: string[] = [];
    const unsubscribe = statusStore.subscribe(() => {
      observedStates.push(statusStore.get().state);
    });

    await writeLocal(db, 'wallets', makeWalletInput(), BASE_NOW_MS);

    engine = createSyncEngine({
      db,
      transport,
      statusStore,
      now: () => BASE_NOW_MS + 500,
    });

    await engine.syncNow();
    unsubscribe();

    expect(observedStates).toEqual(['syncing', 'synced']);
    expect(statusStore.get()).toEqual({
      state: 'synced',
      pending: 0,
      lastSyncedAt: new Date(BASE_NOW_MS + 500).toISOString(),
      error: null,
      failingSince: null,
    });
  });

  test('sets error CLOCK_AHEAD, keeps outbox intact, and does NOT auto-retry (Fokus tinjauan 1)', async () => {
    const skewedTransport = new FakeTransport({ nowMs: () => BASE_NOW_MS });
    await writeLocal(
      db,
      'wallets',
      makeWalletInput(),
      BASE_NOW_MS + 7_200_000,
    );

    engine = createSyncEngine({
      db,
      transport: skewedTransport,
      statusStore,
      now: () => BASE_NOW_MS,
    });

    engine.start();
    await settleSync();

    expect(statusStore.get()).toEqual({
      state: 'error',
      pending: 1,
      lastSyncedAt: null,
      error: 'CLOCK_AHEAD',
      failingSince: new Date(BASE_NOW_MS).toISOString(),
    });
    expect(await pendingCount(db)).toBe(1);
    expect(skewedTransport.getApplyCalls()).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(2_000);
    await vi.advanceTimersByTimeAsync(4_000);
    await vi.advanceTimersByTimeAsync(60_000);
    await vi.advanceTimersByTimeAsync(120_000);

    expect(skewedTransport.getApplyCalls()).toHaveLength(1);
    expect(await pendingCount(db)).toBe(1);
    expect(statusStore.get().state).toBe('error');
    expect(statusStore.get().error).toBe('CLOCK_AHEAD');

    // Explicit trigger retries when invoked after the clock issue is resolved.
    const fixedEngine = createSyncEngine({
      db,
      transport,
      statusStore,
      now: () => BASE_NOW_MS + 7_200_000,
    });
    engine.stop();
    engine = fixedEngine;
    await engine.syncNow();

    expect(statusStore.get().state).toBe('synced');
    expect(await pendingCount(db)).toBe(0);
  });

  test.each(['NOT_MEMBER', 'UNKNOWN_TABLE', 'UNKNOWN'] as const)(
    'does not auto-retry on non-network %s error',
    async (errorCode) => {
      await writeLocal(db, 'wallets', makeWalletInput(), BASE_NOW_MS);
      transport.failNext(errorCode, `${errorCode} error`);

      const applySpy = vi.spyOn(transport, 'applyChanges');

      engine = createSyncEngine({
        db,
        transport,
        statusStore,
        now: () => BASE_NOW_MS,
      });

      await engine.syncNow();

      expect(statusStore.get()).toEqual({
        state: 'error',
        pending: 1,
        lastSyncedAt: null,
        error: errorCode,
        failingSince: new Date(BASE_NOW_MS).toISOString(),
      });
      expect(applySpy).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(120_000);
      expect(applySpy).toHaveBeenCalledTimes(1);
    },
  );

  test('retries NETWORK errors with 2s then 4s exponential backoff and caps at 60s', async () => {
    await writeLocal(db, 'wallets', makeWalletInput(), BASE_NOW_MS);
    const applySpy = vi.spyOn(transport, 'applyChanges');

    engine = createSyncEngine({
      db,
      transport,
      statusStore,
      now: () => Date.now(),
    });

    transport.failNext('NETWORK', 'offline 1');
    await engine.syncNow();

    expect(statusStore.get()).toEqual({
      state: 'error',
      pending: 1,
      lastSyncedAt: null,
      error: 'NETWORK',
      failingSince: new Date(BASE_NOW_MS).toISOString(),
    });
    expect(applySpy).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1_999);
    await flushMicrotasks();
    expect(applySpy).toHaveBeenCalledTimes(1);

    transport.failNext('NETWORK', 'offline 2');
    await vi.advanceTimersByTimeAsync(1);
    await settleSync();
    expect(applySpy).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(3_999);
    await flushMicrotasks();
    expect(applySpy).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(1);
    await settleSync();
    expect(applySpy).toHaveBeenCalledTimes(3);
    expect(statusStore.get().state).toBe('synced');
    expect(await pendingCount(db)).toBe(0);

    // Confirm backoff reset to 2s after success, and test cap at 60s across failures.
    await writeLocal(db, 'wallets', makeWalletInput({ name: 'Lagi' }), Date.now());
    const expectedDelays = [2_000, 4_000, 8_000, 16_000, 32_000, 60_000, 60_000];
    const baseCallCount = applySpy.mock.calls.length;

    transport.failNext('NETWORK', 'down 0');
    await engine.syncNow();
    expect(applySpy).toHaveBeenCalledTimes(baseCallCount + 1);

    for (let i = 0; i < expectedDelays.length; i += 1) {
      const delay = expectedDelays[i];
      await vi.advanceTimersByTimeAsync(delay - 1);
      await flushMicrotasks();
      expect(applySpy).toHaveBeenCalledTimes(baseCallCount + 1 + i);

      transport.failNext('NETWORK', `down ${i + 1}`);
      await vi.advanceTimersByTimeAsync(1);
      await settleSync();
      expect(applySpy).toHaveBeenCalledTimes(baseCallCount + 2 + i);
    }
  });

  test('coalesces overlapping syncNow calls into active run plus one follow-up run', async () => {
    const firstFetchBlocker = createDeferred();
    let fetchAttempt = 0;

    transport.onBeforeFetch = async (table) => {
      if (table === 'wallets') {
        fetchAttempt += 1;
        if (fetchAttempt === 1) {
          await firstFetchBlocker.promise;
        }
      }
    };

    engine = createSyncEngine({
      db,
      transport,
      statusStore,
      now: () => BASE_NOW_MS,
    });

    const p1 = engine.syncNow();
    const p2 = engine.syncNow();
    const p3 = engine.syncNow();

    let p1Resolved = false;
    let p2Resolved = false;
    let p3Resolved = false;
    void p1.then(() => {
      p1Resolved = true;
    });
    void p2.then(() => {
      p2Resolved = true;
    });
    void p3.then(() => {
      p3Resolved = true;
    });

    await flushMicrotasks();
    expect(p1Resolved).toBe(false);
    expect(p2Resolved).toBe(false);
    expect(p3Resolved).toBe(false);

    firstFetchBlocker.resolve();
    await Promise.all([p1, p2, p3]);

    expect(p1Resolved).toBe(true);
    expect(p2Resolved).toBe(true);
    expect(p3Resolved).toBe(true);

    const walletFetches = transport
      .getFetchCalls()
      .filter((call) => call.table === 'wallets');
    expect(walletFetches).toHaveLength(2);
  });

  test('debounces realtime signal by 300 ms and pulls changes without pushing', async () => {
    let triggerRealtime: (() => void) | undefined;
    const unsubscribeSpy = vi.fn();

    engine = createSyncEngine({
      db,
      transport,
      statusStore,
      subscribeRealtime: (onChange) => {
        triggerRealtime = onChange;
        return unsubscribeSpy;
      },
      now: () => BASE_NOW_MS,
    });

    engine.start();
    await settleSync();
    const initialFetches = transport.getFetchCalls().length;
    expect(initialFetches).toBe(SYNCED_TABLES.length);

    transport.seed('wallets', [makeRemoteWallet(1)]);

    triggerRealtime?.();
    await vi.advanceTimersByTimeAsync(100);
    triggerRealtime?.();

    await vi.advanceTimersByTimeAsync(299);
    await flushMicrotasks();
    expect(transport.getFetchCalls()).toHaveLength(initialFetches);

    await vi.advanceTimersByTimeAsync(1);
    await settleSync();
    expect(transport.getFetchCalls()).toHaveLength(
      initialFetches + SYNCED_TABLES.length,
    );
    expect(transport.getApplyCalls()).toHaveLength(0);
    expect((await db.wallets.get('11111111-1111-4111-8111-000000000001'))?.name).toBe(
      'Dompet Remote 1',
    );
  });

  test('treats navigator.onLine === false as local state without calling transport and syncs on online event', async () => {
    setOnlineState(false);

    engine = createSyncEngine({
      db,
      transport,
      statusStore,
      now: () => BASE_NOW_MS,
    });

    engine.start();
    await settleSync();

    expect(transport.getFetchCalls()).toHaveLength(0);
    expect(statusStore.get()).toEqual({
      state: 'local',
      pending: 0,
      lastSyncedAt: null,
      error: null,
      failingSince: null,
    });

    await writeLocal(db, 'wallets', makeWalletInput(), BASE_NOW_MS);
    engine.notifyLocalWrite();
    await vi.advanceTimersByTimeAsync(1_000);
    await settleSync();

    expect(transport.getApplyCalls()).toHaveLength(0);
    expect(statusStore.get()).toEqual({
      state: 'local',
      pending: 1,
      lastSyncedAt: null,
      error: null,
      failingSince: null,
    });

    setOnlineState(true);
    window.dispatchEvent(new Event('online'));
    await settleSync();

    expect(transport.getApplyCalls()).toHaveLength(1);
    expect(await pendingCount(db)).toBe(0);
    expect(statusStore.get().state).toBe('synced');
  });

  test('start is idempotent, respects visibilitychange, runs 60s interval only when visible, and stop cleans up everything', async () => {
    let triggerRealtime: (() => void) | undefined;
    const unsubscribeSpy = vi.fn();
    const subscribeRealtime = vi.fn((onChange: () => void) => {
      triggerRealtime = onChange;
      return unsubscribeSpy;
    });

    engine = createSyncEngine({
      db,
      transport,
      statusStore,
      subscribeRealtime,
      now: () => Date.now(),
    });

    engine.start();
    engine.start();
    await settleSync();

    expect(subscribeRealtime).toHaveBeenCalledTimes(1);
    expect(transport.getFetchCalls()).toHaveLength(SYNCED_TABLES.length);

    setVisibilityState('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    await settleSync();
    expect(transport.getFetchCalls()).toHaveLength(SYNCED_TABLES.length);

    // 60s interval skips while page is hidden.
    await vi.advanceTimersByTimeAsync(60_000);
    await settleSync();
    expect(transport.getFetchCalls()).toHaveLength(SYNCED_TABLES.length);

    // Becoming visible triggers sync, and 60s interval runs while visible.
    setVisibilityState('visible');
    document.dispatchEvent(new Event('visibilitychange'));
    await settleSync();
    expect(transport.getFetchCalls()).toHaveLength(SYNCED_TABLES.length * 2);

    await vi.advanceTimersByTimeAsync(60_000);
    await settleSync();
    expect(transport.getFetchCalls()).toHaveLength(SYNCED_TABLES.length * 3);

    // Queue pending timers and a NETWORK retry before calling stop().
    await writeLocal(db, 'wallets', makeWalletInput(), Date.now());
    engine.notifyLocalWrite();
    triggerRealtime?.();
    transport.failNext('NETWORK', 'offline before stop');
    await engine.syncNow();

    const appliesAtStop = transport.getApplyCalls().length;
    const fetchesAtStop = transport.getFetchCalls().length;

    engine.stop();
    expect(unsubscribeSpy).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(180_000);
    window.dispatchEvent(new Event('online'));
    document.dispatchEvent(new Event('visibilitychange'));
    triggerRealtime?.();
    await vi.advanceTimersByTimeAsync(1_000);

    expect(transport.getApplyCalls()).toHaveLength(appliesAtStop);
    expect(transport.getFetchCalls()).toHaveLength(fetchesAtStop);
  });

  test('createSupabaseRealtimeSubscriber subscribes one household channel across all synced tables and removes on unsubscribe', () => {
    const subscribeMock = vi.fn();
    const handlers: Array<{ table: string; fn: () => void }> = [];

    const channelMock = {
      on: vi.fn(
        (
          _event: string,
          filter: { event: string; schema: string; table: string; filter: string },
          cb: () => void,
        ) => {
          handlers.push({ table: filter.table, fn: cb });
          return channelMock;
        },
      ),
      subscribe: subscribeMock,
    };
    subscribeMock.mockReturnValue(channelMock);

    const removeChannelMock = vi.fn().mockResolvedValue('ok');
    const client = {
      channel: vi.fn().mockReturnValue(channelMock),
      removeChannel: removeChannelMock,
    } as unknown as SupabaseClient;

    const onChange = vi.fn();
    const subscribe = createSupabaseRealtimeSubscriber(client, HOUSEHOLD_ID);
    const unsubscribe = subscribe(onChange);

    expect(client.channel).toHaveBeenCalledWith(`household:${HOUSEHOLD_ID}`);
    expect(channelMock.on).toHaveBeenCalledTimes(SYNCED_TABLES.length);
    for (const table of SYNCED_TABLES) {
      expect(channelMock.on).toHaveBeenCalledWith(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table,
          filter: `household_id=eq.${HOUSEHOLD_ID}`,
        },
        expect.any(Function),
      );
    }
    expect(subscribeMock).toHaveBeenCalledTimes(1);

    handlers[0]?.fn();
    handlers[1]?.fn();
    expect(onChange).toHaveBeenCalledTimes(2);

    unsubscribe();
    expect(removeChannelMock).toHaveBeenCalledWith(channelMock);
  });

  test('online event resets backoff to 2s and triggers immediate sync', async () => {
    await writeLocal(db, 'wallets', makeWalletInput(), BASE_NOW_MS);
    const applySpy = vi.spyOn(transport, 'applyChanges');

    engine = createSyncEngine({
      db,
      transport,
      statusStore,
      now: () => Date.now(),
    });

    // Fail twice to push backoff up to 4s (next wait after 2s failure would be 4s).
    transport.failNext('NETWORK', 'down 1');
    engine.start();
    await settleSync();
    expect(applySpy).toHaveBeenCalledTimes(1);

    transport.failNext('NETWORK', 'down 2');
    await vi.advanceTimersByTimeAsync(2_000);
    await settleSync();
    expect(applySpy).toHaveBeenCalledTimes(2);

    // Online event triggers immediately and resets backoff counter to 0 (2s next).
    transport.failNext('NETWORK', 'still flaky');
    window.dispatchEvent(new Event('online'));
    await settleSync();
    expect(applySpy).toHaveBeenCalledTimes(3);

    await vi.advanceTimersByTimeAsync(1_999);
    await flushMicrotasks();
    expect(applySpy).toHaveBeenCalledTimes(3);

    await vi.advanceTimersByTimeAsync(1);
    await settleSync();
    expect(applySpy).toHaveBeenCalledTimes(4);
    expect(statusStore.get().state).toBe('synced');
  });

  test('serializes realtime pull behind an active push and keeps in-flight syncing status on notifyLocalWrite', async () => {
    let triggerRealtime: (() => void) | undefined;
    const applyBlocker = createDeferred();
    const events: string[] = [];

    await writeLocal(
      db,
      'wallets',
      makeWalletInput({ id: '11111111-1111-4111-8111-000000000010', name: 'Awal' }),
      BASE_NOW_MS,
    );

    let firstApply = true;
    transport.onBeforeApply = async () => {
      events.push('apply:start');
      if (firstApply) {
        firstApply = false;
        await applyBlocker.promise;
      }
      events.push('apply:end');
    };
    transport.onBeforeFetch = (table) => {
      if (table === 'wallets') {
        events.push('fetch:wallets');
      }
    };

    engine = createSyncEngine({
      db,
      transport,
      statusStore,
      subscribeRealtime: (onChange) => {
        triggerRealtime = onChange;
        return () => {};
      },
      now: () => Date.now(),
    });

    engine.start();
    await flushMicrotasks();
    expect(events).toEqual(['apply:start']);
    expect(engine.getStatus().state).toBe('syncing');

    // Local write during active sync keeps state as 'syncing' and schedules follow-up push.
    await writeLocal(
      db,
      'wallets',
      makeWalletInput({ id: '11111111-1111-4111-8111-000000000011', name: 'Saat Sync' }),
      Date.now(),
    );
    engine.notifyLocalWrite();
    await flushMicrotasks();
    expect(engine.getStatus().state).toBe('syncing');

    // Realtime signal fires at 300ms while apply is still blocked; pull waits until run finishes.
    triggerRealtime?.();
    await vi.advanceTimersByTimeAsync(300);
    await flushMicrotasks();
    expect(events).toEqual(['apply:start']);

    applyBlocker.resolve();
    await settleSync();
    expect(events).toEqual([
      'apply:start',
      'apply:end',
      'fetch:wallets',
      'fetch:wallets',
    ]);

    // Debounced write from mid-flight write fires at 1,000ms after notifyLocalWrite.
    await vi.advanceTimersByTimeAsync(700);
    await settleSync();
    expect(await pendingCount(db)).toBe(0);
    expect(engine.getStatus().state).toBe('synced');
  });

  test('does not schedule network retry if stopped while syncNow is in flight', async () => {
    const applyBlocker = createDeferred();
    await writeLocal(db, 'wallets', makeWalletInput(), BASE_NOW_MS);

    transport.onBeforeApply = async () => {
      await applyBlocker.promise;
    };
    const applySpy = vi.spyOn(transport, 'applyChanges');

    engine = createSyncEngine({
      db,
      transport,
      now: () => BASE_NOW_MS,
    });

    const p = engine.syncNow();
    await flushMicrotasks();
    expect(engine.getStatus().state).toBe('syncing');

    engine.stop();
    applyBlocker.reject(new SyncError('NETWORK', 'network drop'));
    await p;

    expect(engine.getStatus().state).toBe('error');
    expect(engine.getStatus().error).toBe('NETWORK');

    await vi.advanceTimersByTimeAsync(10_000);
    expect(applySpy).toHaveBeenCalledTimes(1);
  });

  test('preserves CLOCK_AHEAD error state and keeps 60s polling paused across realtime pull', async () => {
    let triggerRealtime: (() => void) | undefined;
    const skewedTransport = new FakeTransport({ nowMs: () => BASE_NOW_MS });

    await writeLocal(
      db,
      'wallets',
      makeWalletInput({
        id: '11111111-1111-4111-8111-000000000021',
        name: 'Lokal Jam Maju',
      }),
      BASE_NOW_MS + 7_200_000,
    );

    engine = createSyncEngine({
      db,
      transport: skewedTransport,
      statusStore,
      subscribeRealtime: (onChange) => {
        triggerRealtime = onChange;
        return () => {};
      },
      now: () => BASE_NOW_MS,
    });

    engine.start();
    await settleSync();

    expect(statusStore.get()).toEqual({
      state: 'error',
      pending: 1,
      lastSyncedAt: null,
      error: 'CLOCK_AHEAD',
      failingSince: new Date(BASE_NOW_MS).toISOString(),
    });
    expect(skewedTransport.getApplyCalls()).toHaveLength(1);

    const remoteWallet = makeRemoteWallet(22, { name: 'Dari Pasangan' });
    skewedTransport.seed('wallets', [remoteWallet]);

    triggerRealtime?.();
    await vi.advanceTimersByTimeAsync(300);
    await settleSync();

    expect((await db.wallets.get(remoteWallet.id))?.name).toBe('Dari Pasangan');
    expect(statusStore.get()).toEqual({
      state: 'error',
      pending: 1,
      lastSyncedAt: null,
      error: 'CLOCK_AHEAD',
      failingSince: new Date(BASE_NOW_MS).toISOString(),
    });
    expect(await pendingCount(db)).toBe(1);

    await vi.advanceTimersByTimeAsync(120_000);
    await flushMicrotasks();
    expect(skewedTransport.getApplyCalls()).toHaveLength(1);
    expect(statusStore.get().error).toBe('CLOCK_AHEAD');
  });

  test('preserves pending NETWORK retry timer and error state across realtime pull', async () => {
    let triggerRealtime: (() => void) | undefined;
    await writeLocal(
      db,
      'wallets',
      makeWalletInput({
        id: '11111111-1111-4111-8111-000000000031',
        name: 'Menunggu Jaringan',
      }),
      BASE_NOW_MS,
    );
    const applySpy = vi.spyOn(transport, 'applyChanges');

    engine = createSyncEngine({
      db,
      transport,
      statusStore,
      subscribeRealtime: (onChange) => {
        triggerRealtime = onChange;
        return () => {};
      },
      now: () => Date.now(),
    });

    transport.failNext('NETWORK', 'push offline');
    engine.start();
    await settleSync();

    expect(applySpy).toHaveBeenCalledTimes(1);
    expect(statusStore.get()).toEqual({
      state: 'error',
      pending: 1,
      lastSyncedAt: null,
      error: 'NETWORK',
      failingSince: new Date(BASE_NOW_MS).toISOString(),
    });

    const remoteWallet = makeRemoteWallet(32, { name: 'Remote Baru' });
    transport.seed('wallets', [remoteWallet]);

    // Realtime pull succeeds at t = 800ms (2,000ms retry timer at t = 2,000ms must remain active).
    await vi.advanceTimersByTimeAsync(500);
    triggerRealtime?.();
    await vi.advanceTimersByTimeAsync(300);
    await settleSync();

    expect((await db.wallets.get(remoteWallet.id))?.name).toBe('Remote Baru');
    expect(applySpy).toHaveBeenCalledTimes(1);
    expect(statusStore.get()).toEqual({
      state: 'error',
      pending: 1,
      lastSyncedAt: null,
      error: 'NETWORK',
      failingSince: new Date(BASE_NOW_MS).toISOString(),
    });

    // If a second realtime pull itself fails with NETWORK, keep the earlier 2s timer intact.
    await vi.advanceTimersByTimeAsync(200);
    transport.failNext('NETWORK', 'pull blip');
    triggerRealtime?.();
    await vi.advanceTimersByTimeAsync(300);
    await settleSync();

    await vi.advanceTimersByTimeAsync(699);
    await flushMicrotasks();
    expect(applySpy).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1);
    await settleSync();
    expect(applySpy).toHaveBeenCalledTimes(2);
    expect(await pendingCount(db)).toBe(0);
    expect(statusStore.get().state).toBe('synced');
  });

  test('schedules network retry when full sync fails with NETWORK while only a realtime pull is queued', async () => {
    let triggerRealtime: (() => void) | undefined;
    const applyBlocker = createDeferred();

    await writeLocal(
      db,
      'wallets',
      makeWalletInput({
        id: '11111111-1111-4111-8111-000000000041',
        name: 'Tertunda Saat Realtime',
      }),
      BASE_NOW_MS,
    );

    let firstApply = true;
    transport.onBeforeApply = async () => {
      if (firstApply) {
        firstApply = false;
        await applyBlocker.promise;
      }
    };
    const applySpy = vi.spyOn(transport, 'applyChanges');

    engine = createSyncEngine({
      db,
      transport,
      statusStore,
      subscribeRealtime: (onChange) => {
        triggerRealtime = onChange;
        return () => {};
      },
      now: () => Date.now(),
    });

    engine.start();
    await flushMicrotasks();
    expect(applySpy).toHaveBeenCalledTimes(1);

    // Queue a realtime pull while the initial full push is blocked in flight.
    const remoteWallet = makeRemoteWallet(42, { name: 'Remote Saat Push Gagal' });
    transport.seed('wallets', [remoteWallet]);
    triggerRealtime?.();
    await vi.advanceTimersByTimeAsync(300);
    await flushMicrotasks();

    // Fail the active full run with NETWORK; queued realtime pull executes and succeeds.
    applyBlocker.reject(new SyncError('NETWORK', 'push dropped'));
    await settleSync();

    expect((await db.wallets.get(remoteWallet.id))?.name).toBe(
      'Remote Saat Push Gagal',
    );
    expect(applySpy).toHaveBeenCalledTimes(1);
    expect(await pendingCount(db)).toBe(1);
    expect(statusStore.get()).toEqual({
      state: 'error',
      pending: 1,
      lastSyncedAt: null,
      error: 'NETWORK',
      failingSince: new Date(BASE_NOW_MS + 300).toISOString(),
    });

    // The 2s backoff timer must still be scheduled and push the pending local write.
    await vi.advanceTimersByTimeAsync(1_999);
    await flushMicrotasks();
    expect(applySpy).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1);
    await settleSync();
    expect(applySpy).toHaveBeenCalledTimes(2);
    expect(await pendingCount(db)).toBe(0);
    expect(statusStore.get().state).toBe('synced');
  });

  test('sets failingSince on first failure, preserves it across subsequent failures, and clears it on success', async () => {
    await writeLocal(db, 'wallets', makeWalletInput(), BASE_NOW_MS);

    engine = createSyncEngine({
      db,
      transport,
      statusStore,
      now: () => Date.now(),
    });

    const firstFailureIso = new Date(BASE_NOW_MS).toISOString();
    transport.failNext('NETWORK', 'fail 1');
    await engine.syncNow();
    expect(statusStore.get().failingSince).toBe(firstFailureIso);

    transport.failNext('NETWORK', 'fail 2');
    await vi.advanceTimersByTimeAsync(2_000);
    await settleSync();
    expect(statusStore.get().failingSince).toBe(firstFailureIso);

    await vi.advanceTimersByTimeAsync(4_000);
    await settleSync();
    expect(statusStore.get().state).toBe('synced');
    expect(statusStore.get().failingSince).toBeNull();
  });
});
