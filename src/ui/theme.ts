import { useEffect, useSyncExternalStore } from 'react';

export type ThemePref = 'auto' | 'light' | 'dark';
export type ResolvedTheme = 'light' | 'dark';

const THEME_STORAGE_KEY = 'pairwise.theme';
const LIGHT_THEME_COLOR = '#3D1E5E';
const DARK_THEME_COLOR = '#241638';
const DARK_MEDIA_QUERY = '(prefers-color-scheme: dark)';
const LIGHT_MEDIA_QUERY = '(prefers-color-scheme: light)';

const listeners = new Set<() => void>();
let memoryPref: ThemePref | null = null;
let unbindMediaListener: (() => void) | null = null;

function parseThemePref(value: string | null): ThemePref {
  return value === 'light' || value === 'dark' || value === 'auto'
    ? value
    : 'auto';
}

function getPrefersDark(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia(DARK_MEDIA_QUERY).matches;
}

function subscribeMediaQuery(onChange: (matches: boolean) => void): () => void {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return () => {};
  }
  const mql = window.matchMedia(DARK_MEDIA_QUERY);
  const handler = (event: MediaQueryListEvent) => {
    onChange(event.matches);
  };
  if (typeof mql.addEventListener === 'function') {
    mql.addEventListener('change', handler);
    return () => mql.removeEventListener('change', handler);
  }
  mql.addListener(handler);
  return () => mql.removeListener(handler);
}

export function getThemePref(): ThemePref {
  try {
    return parseThemePref(window.localStorage.getItem(THEME_STORAGE_KEY));
  } catch {
    return memoryPref ?? 'auto';
  }
}

export function resolveTheme(
  pref: ThemePref,
  prefersDark: boolean,
): ResolvedTheme {
  if (pref === 'light') {
    return 'light';
  }
  if (pref === 'dark') {
    return 'dark';
  }
  return prefersDark ? 'dark' : 'light';
}

export function applyTheme(theme: ResolvedTheme, manual?: boolean): void {
  if (typeof document === 'undefined') {
    return;
  }
  const root = document.documentElement;
  root.dataset.theme = theme;
  root.style.colorScheme = theme;

  const color = theme === 'dark' ? DARK_THEME_COLOR : LIGHT_THEME_COLOR;
  const metas = Array.from(
    document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]'),
  );

  if (metas.length === 0) {
    const meta = document.createElement('meta');
    meta.name = 'theme-color';
    meta.content = color;
    document.head.appendChild(meta);
    return;
  }

  if (manual === false && metas.length >= 2) {
    metas[0].setAttribute('media', LIGHT_MEDIA_QUERY);
    metas[0].setAttribute('content', LIGHT_THEME_COLOR);
    metas[1].setAttribute('media', DARK_MEDIA_QUERY);
    metas[1].setAttribute('content', DARK_THEME_COLOR);
    return;
  }

  for (const meta of metas) {
    if (manual) {
      meta.removeAttribute('media');
    }
    meta.setAttribute('content', color);
  }
}

export function setThemePref(pref: ThemePref): void {
  memoryPref = pref;
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, pref);
  } catch {
    // Storage can be blocked in private browsing; memoryPref keeps the session consistent.
  }
  applyTheme(resolveTheme(pref, getPrefersDark()), pref !== 'auto');
  for (const listener of listeners) {
    listener();
  }
}

export function initTheme(): void {
  const pref = getThemePref();
  applyTheme(resolveTheme(pref, getPrefersDark()), pref !== 'auto');
  unbindMediaListener?.();
  unbindMediaListener = subscribeMediaQuery((matches) => {
    if (getThemePref() === 'auto') {
      applyTheme(resolveTheme('auto', matches), false);
    }
  });
}

function subscribePref(listener: () => void): () => void {
  listeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key === THEME_STORAGE_KEY) {
      const next = getThemePref();
      applyTheme(resolveTheme(next, getPrefersDark()), next !== 'auto');
      listener();
    }
  };
  window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', onStorage);
  };
}

export function useThemePref(): [ThemePref, (pref: ThemePref) => void] {
  const pref = useSyncExternalStore(
    subscribePref,
    getThemePref,
    () => 'auto' as ThemePref,
  );

  useEffect(() => {
    return subscribeMediaQuery((matches) => {
      if (getThemePref() === 'auto') {
        applyTheme(resolveTheme('auto', matches), false);
      }
    });
  }, []);

  return [pref, setThemePref];
}
