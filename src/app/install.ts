import { useCallback, useSyncExternalStore } from 'react';

export const INSTALL_LATER_KEY = 'pairwise.installLater';
export const INSTALL_DISMISS_MS = 7 * 86_400_000;

export type BeforeInstallPromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform?: string }>;
};

let memoryDismissedUntil: number | null = null;
let deferredPrompt: BeforeInstallPromptEvent | null = null;
const promptListeners = new Set<() => void>();
let boundWindowListeners = false;

function emitPromptChange(): void {
  for (const listener of Array.from(promptListeners)) {
    listener();
  }
}

function handleBeforeInstallPrompt(event: Event): void {
  event.preventDefault();
  deferredPrompt = event as BeforeInstallPromptEvent;
  emitPromptChange();
}

function handleAppInstalled(): void {
  if (deferredPrompt !== null) {
    deferredPrompt = null;
    emitPromptChange();
  }
}

function syncWindowPromptListeners(): void {
  if (typeof window === 'undefined') {
    return;
  }
  if (promptListeners.size > 0 && !boundWindowListeners) {
    window.addEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
    window.addEventListener('appinstalled', handleAppInstalled);
    boundWindowListeners = true;
  } else if (promptListeners.size === 0 && boundWindowListeners) {
    window.removeEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
    window.removeEventListener('appinstalled', handleAppInstalled);
    boundWindowListeners = false;
    // Clear captured prompt once all subscribers unmount so state stays isolated across mounts.
    deferredPrompt = null;
  }
}

function subscribeInstallPrompt(listener: () => void): () => void {
  promptListeners.add(listener);
  syncWindowPromptListeners();
  return () => {
    promptListeners.delete(listener);
    syncWindowPromptListeners();
  };
}

function getCanPrompt(): boolean {
  return deferredPrompt !== null;
}

export function isStandalone(): boolean {
  if (typeof window === 'undefined') {
    return false;
  }
  if (
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(display-mode: standalone)').matches
  ) {
    return true;
  }
  return (
    (window.navigator as { standalone?: boolean } | undefined)?.standalone ===
    true
  );
}

export function isInstallDismissed(nowMs = Date.now()): boolean {
  try {
    const raw = window.localStorage.getItem(INSTALL_LATER_KEY);
    if (raw !== null) {
      const until = Number(raw);
      return Number.isFinite(until) && nowMs < until;
    }
  } catch {
    // Fall through to in-memory fallback when localStorage is blocked.
  }
  return memoryDismissedUntil !== null && nowMs < memoryDismissedUntil;
}

export function dismissInstallLater(nowMs = Date.now()): void {
  const until = nowMs + INSTALL_DISMISS_MS;
  try {
    window.localStorage.setItem(INSTALL_LATER_KEY, String(until));
    memoryDismissedUntil = null;
  } catch {
    memoryDismissedUntil = until;
  }
}

export function useInstallPrompt(): {
  canPrompt: boolean;
  prompt: () => Promise<void>;
} {
  const canPrompt = useSyncExternalStore(
    subscribeInstallPrompt,
    getCanPrompt,
    () => false,
  );

  const prompt = useCallback(async () => {
    const ev = deferredPrompt;
    if (!ev) {
      return;
    }
    deferredPrompt = null;
    emitPromptChange();
    if (typeof ev.prompt === 'function') {
      await ev.prompt();
    }
    await ev.userChoice;
  }, []);

  return { canPrompt, prompt };
}
