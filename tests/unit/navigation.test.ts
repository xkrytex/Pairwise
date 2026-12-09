import { createElement, type ReactNode } from 'react';
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
} from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  NavigationProvider,
  useNavigation,
  type StackScreen,
  type Tab,
} from '../../src/app/navigation';
import { SheetProvider, useSheet } from '../../src/ui/primitives';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.history.replaceState(null, '');
  document.title = 'Pairwise';
});

function wrapper({ children }: { children: ReactNode }) {
  return createElement(NavigationProvider, null, children);
}

describe('useNavigation', () => {
  test('push then goTab clears stack and back on empty stack is a no-op', () => {
    const backSpy = vi.spyOn(window.history, 'back');
    const { result } = renderHook(() => useNavigation(), { wrapper });

    expect(result.current.state).toEqual({ tab: 'home', stack: [] });
    expect(result.current.params).toEqual({});

    act(() => {
      result.current.back();
    });
    expect(backSpy).not.toHaveBeenCalled();
    expect(result.current.state).toEqual({ tab: 'home', stack: [] });

    act(() => {
      result.current.push('history');
    });
    expect(result.current.state).toEqual({ tab: 'home', stack: ['history'] });

    act(() => {
      result.current.goTab('plan');
    });
    expect(result.current.state).toEqual({ tab: 'plan', stack: [] });
    expect(result.current.params).toEqual({});
  });

  test('push and back sync with history.pushState and popstate while preserving stack params', () => {
    const pushStateSpy = vi.spyOn(window.history, 'pushState');
    const backSpy = vi.spyOn(window.history, 'back').mockImplementation(() => {});
    const { result } = renderHook(() => useNavigation(), { wrapper });

    act(() => {
      result.current.push('wallets');
    });
    expect(pushStateSpy).toHaveBeenCalledTimes(1);
    expect(result.current.state).toEqual({ tab: 'home', stack: ['wallets'] });
    expect(result.current.params).toEqual({});

    act(() => {
      result.current.push('history', { walletId: 'wallet-bca' });
    });
    expect(pushStateSpy).toHaveBeenCalledTimes(2);
    expect(result.current.state).toEqual({
      tab: 'home',
      stack: ['wallets', 'history'],
    });
    expect(result.current.params).toEqual({ walletId: 'wallet-bca' });

    act(() => {
      result.current.back();
    });
    expect(backSpy).toHaveBeenCalledTimes(1);
    expect(result.current.state).toEqual({ tab: 'home', stack: ['wallets'] });
    expect(result.current.params).toEqual({});

    act(() => {
      window.dispatchEvent(
        new PopStateEvent('popstate', {
          state: {
            pairwiseNav: {
              tab: 'home',
              stack: [],
              stackParams: [],
            },
          },
        }),
      );
    });
    expect(result.current.state).toEqual({ tab: 'home', stack: [] });
  });

  test('focuses .screen-title, scrolls .view to top, and updates document.title on screen transitions', () => {
    const titles: Record<Tab | StackScreen, string> = {
      home: 'Beranda · Pairwise',
      plan: 'Rencana · Pairwise',
      save: 'Tabungan · Pairwise',
      report: 'Laporan · Pairwise',
      history: 'Riwayat · Pairwise',
      wallets: 'Dompet · Pairwise',
      settings: 'Atur · Pairwise',
      close: 'Tutup bulan · Pairwise',
      payoff: 'Rencana pelunasan · Pairwise',
    };

    function ScreenHarness() {
      const { state, goTab, push, back } = useNavigation();
      const top = state.stack[state.stack.length - 1];
      const headingText = top ?? state.tab;

      return createElement(
        'div',
        { id: 'app-root', className: 'app' },
        createElement(
          'main',
          { className: 'view', 'data-testid': 'view' },
          createElement(
            'h1',
            { tabIndex: -1, className: 'screen-title' },
            headingText,
          ),
          createElement(
            'button',
            { type: 'button', onClick: () => goTab('plan') },
            'Ke Rencana',
          ),
          createElement(
            'button',
            { type: 'button', onClick: () => goTab('save') },
            'Ke Tabungan',
          ),
          createElement(
            'button',
            { type: 'button', onClick: () => goTab('report') },
            'Ke Laporan',
          ),
          createElement(
            'button',
            { type: 'button', onClick: () => goTab('home') },
            'Ke Beranda',
          ),
          createElement(
            'button',
            { type: 'button', onClick: () => push('history') },
            'Ke Riwayat',
          ),
          createElement(
            'button',
            { type: 'button', onClick: () => push('wallets') },
            'Ke Dompet',
          ),
          createElement(
            'button',
            { type: 'button', onClick: () => push('settings') },
            'Ke Atur',
          ),
          createElement(
            'button',
            { type: 'button', onClick: () => push('close') },
            'Ke Tutup bulan',
          ),
          createElement(
            'button',
            { type: 'button', onClick: () => back() },
            'Kembali',
          ),
        ),
      );
    }

    render(createElement(NavigationProvider, null, createElement(ScreenHarness)));

    expect(document.title).toBe(titles.home);

    const view = screen.getByTestId('view');
    view.scrollTop = 240;

    fireEvent.click(screen.getByRole('button', { name: 'Ke Rencana' }));
    expect(document.title).toBe(titles.plan);
    expect(view.scrollTop).toBe(0);
    expect(document.activeElement).toBe(document.querySelector('.screen-title'));

    fireEvent.click(screen.getByRole('button', { name: 'Ke Tabungan' }));
    expect(document.title).toBe(titles.save);

    fireEvent.click(screen.getByRole('button', { name: 'Ke Laporan' }));
    expect(document.title).toBe(titles.report);

    fireEvent.click(screen.getByRole('button', { name: 'Ke Riwayat' }));
    expect(document.title).toBe(titles.history);

    fireEvent.click(screen.getByRole('button', { name: 'Ke Dompet' }));
    expect(document.title).toBe(titles.wallets);

    fireEvent.click(screen.getByRole('button', { name: 'Ke Atur' }));
    expect(document.title).toBe(titles.settings);

    fireEvent.click(screen.getByRole('button', { name: 'Ke Tutup bulan' }));
    expect(document.title).toBe(titles.close);

    fireEvent.click(screen.getByRole('button', { name: 'Ke Beranda' }));
    expect(document.title).toBe(titles.home);
  });

  test('coexists with SheetProvider popstate so closing a sheet does not pop stack or steal focus', () => {
    function SheetNavHarness() {
      const { state, push } = useNavigation();
      const { openSheet, closeSheet } = useSheet();
      const top = state.stack[state.stack.length - 1] ?? state.tab;

      return createElement(
        'div',
        { id: 'app-root', className: 'app' },
        createElement(
          'main',
          { className: 'view' },
          createElement(
            'h1',
            { tabIndex: -1, className: 'screen-title' },
            top,
          ),
          createElement(
            'button',
            { type: 'button', onClick: () => push('wallets') },
            'Buka Dompet',
          ),
          createElement(
            'button',
            {
              type: 'button',
              onClick: (e: { currentTarget: HTMLElement }) =>
                openSheet(
                  createElement(
                    'div',
                    null,
                    createElement('h2', { id: 'sheetTitle' }, 'Info Dompet'),
                    createElement(
                      'button',
                      { type: 'button', onClick: closeSheet },
                      'Tutup',
                    ),
                  ),
                  e.currentTarget,
                ),
            },
            'Buka Sheet',
          ),
        ),
      );
    }

    render(
      createElement(
        NavigationProvider,
        null,
        createElement(SheetProvider, null, createElement(SheetNavHarness)),
      ),
    );

    fireEvent.click(screen.getByRole('button', { name: 'Buka Dompet' }));
    expect(screen.getByRole('heading', { level: 1, name: 'wallets' })).toBeTruthy();

    const sheetOpener = screen.getByRole('button', { name: 'Buka Sheet' });
    fireEvent.click(sheetOpener);
    expect(screen.getByRole('dialog')).toBeTruthy();

    act(() => {
      window.dispatchEvent(
        new PopStateEvent('popstate', {
          state: {
            pairwiseNav: {
              tab: 'home',
              stack: ['wallets'],
              stackParams: [undefined],
            },
          },
        }),
      );
    });

    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('heading', { level: 1, name: 'wallets' })).toBeTruthy();
    expect(document.activeElement).toBe(sheetOpener);
  });

  test('goTab -> push -> back uses rootSeq without popping back to stale pre-goTab stack entries', async () => {
    const pushStateSpy = vi.spyOn(window.history, 'pushState');
    const backSpy = vi.spyOn(window.history, 'back').mockImplementation(() => {});
    const { result } = renderHook(() => useNavigation(), { wrapper });

    act(() => {
      result.current.push('wallets');
    });
    const staleWalletsHistoryState = pushStateSpy.mock.calls[0]?.[0];

    act(() => {
      result.current.goTab('plan');
    });
    const planRootHistoryState = window.history.state;
    expect(result.current.state).toEqual({ tab: 'plan', stack: [] });

    act(() => {
      result.current.push('settings');
    });
    expect(result.current.state).toEqual({ tab: 'plan', stack: ['settings'] });

    // Programmatic back returns to plan root using rootSeq (and consumes its matching popstate).
    act(() => {
      result.current.back();
    });
    expect(backSpy).toHaveBeenCalledTimes(1);
    expect(result.current.state).toEqual({ tab: 'plan', stack: [] });

    act(() => {
      window.dispatchEvent(
        new PopStateEvent('popstate', { state: planRootHistoryState }),
      );
    });
    expect(result.current.state).toEqual({ tab: 'plan', stack: [] });

    // Stale pre-goTab stack entry in browser history must never resurrect 'wallets'.
    act(() => {
      window.dispatchEvent(
        new PopStateEvent('popstate', { state: staleWalletsHistoryState }),
      );
    });
    expect(result.current.state).toEqual({ tab: 'plan', stack: [] });
  });

  test('synchronous closeSheet(); push(...) replaces sheet history slot without calling history.back()', async () => {
    const backSpy = vi.spyOn(window.history, 'back').mockImplementation(() => {});
    const replaceStateSpy = vi.spyOn(window.history, 'replaceState');

    function SheetPushHarness() {
      const { state, params, push } = useNavigation();
      const { openSheet, closeSheet } = useSheet();

      return createElement(
        'div',
        { id: 'app-root', className: 'app' },
        createElement(
          'main',
          { className: 'view' },
          createElement(
            'div',
            { 'data-testid': 'nav-state' },
            `${state.tab}:${state.stack.join(',')}:${params.walletId ?? ''}`,
          ),
          createElement(
            'button',
            {
              type: 'button',
              onClick: (e: { currentTarget: HTMLElement }) =>
                openSheet(
                  createElement(
                    'div',
                    null,
                    createElement('h2', { id: 'sheetTitle' }, 'Dompet BCA'),
                    createElement(
                      'button',
                      {
                        type: 'button',
                        onClick: () => {
                          closeSheet();
                          push('history', { walletId: 'w1' });
                        },
                      },
                      'Lihat catatan',
                    ),
                  ),
                  e.currentTarget,
                ),
            },
            'Buka Dompet Sheet',
          ),
        ),
      );
    }

    render(
      createElement(
        NavigationProvider,
        null,
        createElement(SheetProvider, null, createElement(SheetPushHarness)),
      ),
    );

    fireEvent.click(screen.getByRole('button', { name: 'Buka Dompet Sheet' }));
    expect(screen.getByRole('dialog')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Lihat catatan' }));

    await act(async () => {
      await Promise.resolve();
    });

    expect(backSpy).not.toHaveBeenCalled();
    expect(replaceStateSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        pairwiseNav: expect.objectContaining({
          tab: 'home',
          stack: ['history'],
          stackParams: [{ walletId: 'w1' }],
        }),
      }),
      '',
    );
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByTestId('nav-state').textContent).toBe('home:history:w1');
  });
});
