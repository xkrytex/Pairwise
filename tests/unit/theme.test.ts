import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  applyTheme,
  getThemePref,
  initTheme,
  resolveTheme,
  setThemePref,
  useThemePref,
  type ThemePref,
} from '../../src/ui/theme';

type MatchMediaListener = (event: MediaQueryListEvent) => void;

function installMatchMedia(initialMatches: boolean) {
  let matches = initialMatches;
  const listeners = new Set<MatchMediaListener>();

  const mql = {
    get matches() {
      return matches;
    },
    media: '(prefers-color-scheme: dark)',
    onchange: null,
    addEventListener: vi.fn((type: string, listener: MatchMediaListener) => {
      if (type === 'change') {
        listeners.add(listener);
      }
    }),
    removeEventListener: vi.fn((type: string, listener: MatchMediaListener) => {
      if (type === 'change') {
        listeners.delete(listener);
      }
    }),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  };

  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: vi.fn().mockImplementation(() => mql),
  });

  return {
    mql,
    triggerChange(nextMatches: boolean) {
      matches = nextMatches;
      const event = {
        matches: nextMatches,
        media: '(prefers-color-scheme: dark)',
      } as MediaQueryListEvent;
      for (const listener of listeners) {
        listener(event);
      }
    },
  };
}

function seedTwoThemeColorMetas() {
  document.head.innerHTML = `
    <meta name="theme-color" content="#3D1E5E" media="(prefers-color-scheme: light)" />
    <meta name="theme-color" content="#241638" media="(prefers-color-scheme: dark)" />
  `;
}

function ThemeHarness() {
  const [pref, setPref] = useThemePref();
  return createElement(
    'div',
    null,
    createElement('span', { 'data-testid': 'pref' }, pref),
    createElement(
      'button',
      { type: 'button', onClick: () => setPref('dark') },
      'Gelap',
    ),
    createElement(
      'button',
      { type: 'button', onClick: () => setPref('light') },
      'Terang',
    ),
    createElement(
      'button',
      { type: 'button', onClick: () => setPref('auto') },
      'Ikuti HP',
    ),
  );
}

describe('theme management', () => {
  beforeEach(() => {
    localStorage.clear();
    document.head.innerHTML = '';
    delete document.documentElement.dataset.theme;
    document.documentElement.style.colorScheme = '';
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('resolves theme preference against system dark mode', () => {
    expect(resolveTheme('auto', true)).toBe('dark');
    expect(resolveTheme('auto', false)).toBe('light');
    expect(resolveTheme('light', true)).toBe('light');
    expect(resolveTheme('dark', false)).toBe('dark');
  });

  it('applies dark and light themes to documentElement and meta theme-color', () => {
    applyTheme('dark');
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(document.documentElement.style.colorScheme).toBe('dark');
    expect(
      document
        .querySelector('meta[name="theme-color"]')
        ?.getAttribute('content'),
    ).toBe('#241638');

    applyTheme('light');
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(document.documentElement.style.colorScheme).toBe('light');
    expect(
      document
        .querySelector('meta[name="theme-color"]')
        ?.getAttribute('content'),
    ).toBe('#3D1E5E');
  });

  it('persists theme preference in localStorage under pairwise.theme', () => {
    expect(getThemePref()).toBe('auto');

    localStorage.setItem('pairwise.theme', 'invalid-value');
    expect(getThemePref()).toBe('auto');

    setThemePref('dark');
    expect(localStorage.getItem('pairwise.theme')).toBe('dark');
    expect(getThemePref()).toBe('dark');
    expect(document.documentElement.dataset.theme).toBe('dark');
  });

  it('removes media attribute on manual theme and restores media tags on auto', () => {
    seedTwoThemeColorMetas();
    installMatchMedia(true);

    setThemePref('light');
    const manualMetas = Array.from(
      document.querySelectorAll('meta[name="theme-color"]'),
    );
    expect(manualMetas).toHaveLength(2);
    for (const meta of manualMetas) {
      expect(meta.hasAttribute('media')).toBe(false);
      expect(meta.getAttribute('content')).toBe('#3D1E5E');
    }

    setThemePref('auto');
    const autoMetas = Array.from(
      document.querySelectorAll('meta[name="theme-color"]'),
    );
    expect(autoMetas[0]?.getAttribute('media')).toBe(
      '(prefers-color-scheme: light)',
    );
    expect(autoMetas[0]?.getAttribute('content')).toBe('#3D1E5E');
    expect(autoMetas[1]?.getAttribute('media')).toBe(
      '(prefers-color-scheme: dark)',
    );
    expect(autoMetas[1]?.getAttribute('content')).toBe('#241638');
    expect(document.documentElement.dataset.theme).toBe('dark');
  });

  it('guards localStorage exceptions safely', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });

    expect(getThemePref()).toBe('auto');
    expect(() => setThemePref('dark')).not.toThrow();
    expect(document.documentElement.dataset.theme).toBe('dark');
  });

  it('updates React hook consumers and reacts to matchMedia changes when auto', () => {
    const media = installMatchMedia(false);
    render(createElement(ThemeHarness));

    expect(screen.getByTestId('pref').textContent).toBe('auto');

    act(() => {
      media.triggerChange(true);
    });
    expect(document.documentElement.dataset.theme).toBe('dark');

    act(() => {
      screen.getByRole('button', { name: 'Terang' }).click();
    });
    expect(screen.getByTestId('pref').textContent).toBe('light');
    expect(document.documentElement.dataset.theme).toBe('light');

    act(() => {
      media.triggerChange(true);
    });
    expect(document.documentElement.dataset.theme).toBe('light');

    act(() => {
      setThemePref('dark' satisfies ThemePref);
    });
    expect(screen.getByTestId('pref').textContent).toBe('dark');
  });

  it('initializes theme from saved preference and subscribes to OS changes', () => {
    seedTwoThemeColorMetas();
    const media = installMatchMedia(false);
    initTheme();
    expect(document.documentElement.dataset.theme).toBe('light');

    media.triggerChange(true);
    expect(document.documentElement.dataset.theme).toBe('dark');
  });
});

describe('index.html and theme.css guards', () => {
  it('configures Pairwise title, theme-color meta tags, and no-flash script without external fonts', () => {
    const html = readFileSync(resolve(process.cwd(), 'index.html'), 'utf8');

    expect(html).toContain('<title>Pairwise</title>');
    expect(html).toContain('content="#3D1E5E"');
    expect(html).toContain('content="#241638"');
    expect(html).toContain("localStorage.getItem('pairwise.theme')");
    expect(html).not.toContain('fonts.googleapis');
  });

  it('preserves required Pairwise CSS tokens, container queries, and motion rules', () => {
    const css = readFileSync(
      resolve(process.cwd(), 'src/ui/theme.css'),
      'utf8',
    );

    expect(css).toContain('--hero: #3D1E5E');
    expect(css).toContain('--hero: #241638');
    expect(css).toContain('--brand: #D4B6FF');
    expect(css).toContain('@container (max-width: 18rem)');
    expect(css).toContain('prefers-reduced-motion');
    expect(css).toContain('.app {');
    expect(css).toContain('max-width: 30rem');
    expect(css).toContain('container-type: inline-size');
    expect(css).toContain('cursor: pointer');
    expect(css).toContain('cursor: not-allowed');

    expect(css).not.toContain('.stage');
    expect(css).not.toContain('.aside');
    expect(css).not.toContain('.phone');
    expect(css).not.toContain('.pbtn');
  });
});
