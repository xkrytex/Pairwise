import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  INSTALL_LATER_KEY,
  dismissInstallLater,
  isInstallDismissed,
  isStandalone,
  resetInstallPromptForTest,
  useInstallPrompt,
} from '../../src/app/install';

const originalMatchMedia = window.matchMedia;
const originalStandaloneDescriptor = Object.getOwnPropertyDescriptor(
  window.navigator,
  'standalone',
);

function mockMatchMedia(matches: boolean): void {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: query === '(display-mode: standalone)' ? matches : false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
}

function mockNavigatorStandalone(value: boolean | undefined): void {
  Object.defineProperty(window.navigator, 'standalone', {
    configurable: true,
    value,
  });
}

describe('install helpers', () => {
  beforeEach(() => {
    window.localStorage.clear();
    resetInstallPromptForTest();
    mockMatchMedia(false);
    mockNavigatorStandalone(undefined);
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    resetInstallPromptForTest();
    window.localStorage.clear();
    if (originalMatchMedia) {
      Object.defineProperty(window, 'matchMedia', {
        configurable: true,
        writable: true,
        value: originalMatchMedia,
      });
    } else {
      delete (window as { matchMedia?: unknown }).matchMedia;
    }
    if (originalStandaloneDescriptor) {
      Object.defineProperty(
        window.navigator,
        'standalone',
        originalStandaloneDescriptor,
      );
    } else {
      delete (window.navigator as { standalone?: boolean }).standalone;
    }
  });

  test('isStandalone detects display-mode standalone, navigator.standalone, and safe missing matchMedia', () => {
    expect(isStandalone()).toBe(false);

    mockMatchMedia(true);
    expect(isStandalone()).toBe(true);

    mockMatchMedia(false);
    mockNavigatorStandalone(true);
    expect(isStandalone()).toBe(true);

    mockNavigatorStandalone(false);
    delete (window as { matchMedia?: unknown }).matchMedia;
    expect(isStandalone()).toBe(false);
  });

  test('dismissInstallLater stores 7-day deadline and isInstallDismissed respects 7-day expiry', () => {
    const baseMs = Date.UTC(2026, 11, 9, 8, 0, 0);
    const sevenDaysMs = 7 * 86_400_000;

    expect(isInstallDismissed(baseMs)).toBe(false);

    dismissInstallLater(baseMs);
    expect(window.localStorage.getItem(INSTALL_LATER_KEY)).toBe(
      String(baseMs + sevenDaysMs),
    );

    expect(isInstallDismissed(baseMs)).toBe(true);
    expect(isInstallDismissed(baseMs + sevenDaysMs - 1)).toBe(true);
    expect(isInstallDismissed(baseMs + sevenDaysMs)).toBe(false);
  });

  test('isInstallDismissed handles corrupt values and storage errors safely', () => {
    const nowMs = Date.UTC(2026, 11, 9, 8, 0, 0);
    window.localStorage.setItem(INSTALL_LATER_KEY, 'not-a-number');
    expect(isInstallDismissed(nowMs)).toBe(false);

    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError');
    });
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('SecurityError');
    });

    expect(() => dismissInstallLater(nowMs)).not.toThrow();
    expect(isInstallDismissed(nowMs + 1000)).toBe(true);
    expect(isInstallDismissed(nowMs + 7 * 86_400_000)).toBe(false);
  });

  test('useInstallPrompt captures beforeinstallprompt, prevents default, and clears after prompt()', async () => {
    const { result } = renderHook(() => useInstallPrompt());
    expect(result.current.canPrompt).toBe(false);

    const promptSpy = vi.fn().mockResolvedValue(undefined);
    let resolveChoice!: (value: { outcome: 'accepted' | 'dismissed' }) => void;
    const userChoice = new Promise<{ outcome: 'accepted' | 'dismissed' }>(
      (resolve) => {
        resolveChoice = resolve;
      },
    );

    const event = new Event('beforeinstallprompt', { cancelable: true });
    Object.assign(event, {
      prompt: promptSpy,
      userChoice,
    });

    act(() => {
      window.dispatchEvent(event);
    });

    expect(event.defaultPrevented).toBe(true);
    expect(result.current.canPrompt).toBe(true);

    let promptPromise!: Promise<void>;
    act(() => {
      promptPromise = result.current.prompt();
    });

    expect(promptSpy).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveChoice({ outcome: 'accepted' });
      await promptPromise;
    });

    expect(result.current.canPrompt).toBe(false);

    await act(async () => {
      await result.current.prompt();
    });
    expect(promptSpy).toHaveBeenCalledTimes(1);
  });

  test('useInstallPrompt preserves beforeinstallprompt fired before mount and across unmount/remount until appinstalled', () => {
    const earlyEvent = new Event('beforeinstallprompt', { cancelable: true });
    Object.assign(earlyEvent, {
      prompt: vi.fn().mockResolvedValue(undefined),
      userChoice: Promise.resolve({ outcome: 'accepted' as const }),
    });

    window.dispatchEvent(earlyEvent);
    expect(earlyEvent.defaultPrevented).toBe(true);

    const first = renderHook(() => useInstallPrompt());
    expect(first.result.current.canPrompt).toBe(true);
    first.unmount();

    const second = renderHook(() => useInstallPrompt());
    expect(second.result.current.canPrompt).toBe(true);

    act(() => {
      window.dispatchEvent(new Event('appinstalled'));
    });
    expect(second.result.current.canPrompt).toBe(false);
  });
});
