import { afterEach, describe, expect, test, vi } from 'vitest';
import { requestPersistentStorage } from '../../src/lib/storage';

describe('requestPersistentStorage', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test('returns unsupported when navigator.storage is missing', async () => {
    vi.stubGlobal('navigator', {});
    expect(await requestPersistentStorage()).toBe('unsupported');
  });

  test('returns unsupported when navigator.storage lacks persisted or persist', async () => {
    vi.stubGlobal('navigator', { storage: {} });
    expect(await requestPersistentStorage()).toBe('unsupported');

    vi.stubGlobal('navigator', { storage: { persisted: async () => false } });
    expect(await requestPersistentStorage()).toBe('unsupported');
  });

  test('returns granted without asking again when already persisted', async () => {
    const persist = vi.fn();
    vi.stubGlobal('navigator', { storage: { persisted: async () => true, persist } });
    expect(await requestPersistentStorage()).toBe('granted');
    expect(persist).not.toHaveBeenCalled();
  });

  test('returns granted when browser grants persistence', async () => {
    const persist = vi.fn(async () => true);
    vi.stubGlobal('navigator', { storage: { persisted: async () => false, persist } });
    expect(await requestPersistentStorage()).toBe('granted');
    expect(persist).toHaveBeenCalledTimes(1);
  });

  test('returns denied when the browser refuses', async () => {
    vi.stubGlobal('navigator', { storage: { persisted: async () => false, persist: async () => false } });
    expect(await requestPersistentStorage()).toBe('denied');
  });

  test('returns denied when storage API throws', async () => {
    vi.stubGlobal('navigator', {
      storage: {
        persisted: async () => {
          throw new Error('SecurityError');
        },
        persist: async () => true,
      },
    });
    expect(await requestPersistentStorage()).toBe('denied');
  });
});
