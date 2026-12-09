import { createElement } from 'react';
import { act, cleanup, render, renderHook, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { SyncChip } from '../../src/app/SyncChip';
import {
  deriveConnection,
  useConnection,
} from '../../src/app/connection';
import {
  createSyncStatusStore,
  type SyncStatus,
} from '../../src/sync/status';

function makeStatus(overrides: Partial<SyncStatus> = {}): SyncStatus {
  return {
    state: 'local',
    pending: 0,
    lastSyncedAt: null,
    error: null,
    failingSince: null,
    ...overrides,
  };
}

function setNavigatorOnline(online: boolean): void {
  Object.defineProperty(window.navigator, 'onLine', {
    configurable: true,
    get: () => online,
  });
}

describe('deriveConnection', () => {
  const nowMs = Date.UTC(2026, 11, 9, 10, 0, 0);

  test('returns online when failingSince is 9 minutes ago and navigator is online', () => {
    const nineMinAgo = new Date(nowMs - 9 * 60 * 1000).toISOString();
    expect(
      deriveConnection(makeStatus({ failingSince: nineMinAgo }), true, nowMs),
    ).toBe('online');
  });

  test('returns online at exactly 10 minutes and stalled at 11 minutes', () => {
    const tenMinAgo = new Date(nowMs - 10 * 60 * 1000).toISOString();
    const elevenMinAgo = new Date(nowMs - 11 * 60 * 1000).toISOString();

    expect(
      deriveConnection(makeStatus({ failingSince: tenMinAgo }), true, nowMs),
    ).toBe('online');
    expect(
      deriveConnection(makeStatus({ failingSince: elevenMinAgo }), true, nowMs),
    ).toBe('stalled');
  });

  test('returns offline whenever navigatorOnline is false', () => {
    const elevenMinAgo = new Date(nowMs - 11 * 60 * 1000).toISOString();
    expect(
      deriveConnection(makeStatus({ failingSince: elevenMinAgo }), false, nowMs),
    ).toBe('offline');
    expect(deriveConnection(makeStatus(), false, nowMs)).toBe('offline');
  });
});

describe('useConnection', () => {
  const baseMs = Date.UTC(2026, 11, 9, 10, 0, 0);

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(baseMs);
    setNavigatorOnline(true);
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    setNavigatorOnline(true);
  });

  test('listens to online/offline events and rechecks every 30s for stalled threshold', () => {
    const store = createSyncStatusStore({
      state: 'error',
      pending: 1,
      lastSyncedAt: null,
      error: 'NETWORK',
      failingSince: new Date(baseMs - 9 * 60 * 1000).toISOString(),
    });

    const { result } = renderHook(() => useConnection(store));
    expect(result.current).toBe('online');

    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(result.current).toBe('online');

    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(result.current).toBe('stalled');

    act(() => {
      setNavigatorOnline(false);
      window.dispatchEvent(new Event('offline'));
    });
    expect(result.current).toBe('offline');

    act(() => {
      setNavigatorOnline(true);
      window.dispatchEvent(new Event('online'));
    });
    expect(result.current).toBe('stalled');

    act(() => {
      store.set({
        state: 'synced',
        pending: 0,
        lastSyncedAt: new Date(Date.now()).toISOString(),
        error: null,
        failingSince: null,
      });
    });
    expect(result.current).toBe('online');
  });
});

describe('SyncChip', () => {
  const baseMs = Date.UTC(2026, 11, 9, 0, 41, 0); // 07.41 Asia/Jakarta

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(baseMs);
    setNavigatorOnline(true);
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    setNavigatorOnline(true);
  });

  test('renders Tersinkron HH.MM, Offline/Offline, N menunggu, and Belum tersinkron', () => {
    const store = createSyncStatusStore({
      state: 'synced',
      pending: 0,
      lastSyncedAt: new Date(baseMs).toISOString(),
      error: null,
      failingSince: null,
    });

    const { container } = render(
      createElement(SyncChip, { timeZone: 'Asia/Jakarta', store }),
    );
    expect(screen.getByText('Tersinkron 07.41')).toBeTruthy();
    expect(container.querySelector('.sync')).not.toBeNull();

    act(() => {
      setNavigatorOnline(false);
      store.set({
        state: 'local',
        pending: 2,
        lastSyncedAt: new Date(baseMs).toISOString(),
        error: null,
        failingSince: null,
      });
      window.dispatchEvent(new Event('offline'));
    });
    expect(screen.getByText('Offline, 2 menunggu')).toBeTruthy();
    expect(container.querySelector('.sync.off')).not.toBeNull();

    act(() => {
      store.set({
        state: 'local',
        pending: 0,
        lastSyncedAt: new Date(baseMs).toISOString(),
        error: null,
        failingSince: null,
      });
    });
    expect(screen.getByText('Offline')).toBeTruthy();

    act(() => {
      setNavigatorOnline(true);
      store.set({
        state: 'error',
        pending: 1,
        lastSyncedAt: null,
        error: 'NETWORK',
        failingSince: new Date(baseMs - 11 * 60 * 1000).toISOString(),
      });
      window.dispatchEvent(new Event('online'));
    });
    expect(screen.getByText('Belum tersinkron')).toBeTruthy();
    expect(container.querySelector('.sync.paused')).not.toBeNull();
  });
});
