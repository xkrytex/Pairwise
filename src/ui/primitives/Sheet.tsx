import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from 'react';
import { Icon } from '../icons';
import { cx } from './cx';

export const SHEET_TITLE_ID = 'sheetTitle';

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([type="hidden"]):not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

function setInert(element: HTMLElement | null, inert: boolean): void {
  if (!element) {
    return;
  }
  (element as HTMLElement & { inert?: boolean }).inert = inert;
  if (inert) {
    element.setAttribute('inert', '');
  } else {
    element.removeAttribute('inert');
  }
}

function isElementFocusable(element: HTMLElement): boolean {
  if (
    element.hasAttribute('disabled') ||
    element.getAttribute('aria-disabled') === 'true'
  ) {
    return false;
  }
  if (element.closest('[hidden], [inert]')) {
    return false;
  }
  if (
    typeof window !== 'undefined' &&
    typeof window.getComputedStyle === 'function'
  ) {
    const style = window.getComputedStyle(element);
    if (style.display === 'none' || style.visibility === 'hidden') {
      return false;
    }
  }
  return true;
}

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(
    container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
  ).filter(isElementFocusable);
}

function escapeAttributeValue(value: string): string {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
    return CSS.escape(value);
  }
  return value.replace(/["\\]/g, '\\$&');
}

function findRestoreTarget(
  opener: HTMLElement | null,
  restoreKey: string | null,
): HTMLElement | null {
  if (opener && document.body.contains(opener)) {
    return opener;
  }
  if (restoreKey) {
    const match = document.querySelector<HTMLElement>(
      `[data-restore="${escapeAttributeValue(restoreKey)}"]`,
    );
    if (match) {
      return match;
    }
  }
  return (
    document.getElementById('catatBtn') ??
    document.querySelector<HTMLElement>('.screen-title')
  );
}

const SheetCloseContext = createContext<(() => void) | null>(null);

export type SheetProps = {
  open: boolean;
  titleId: string;
  onClose: () => void;
  children: ReactNode;
  opener?: HTMLElement | null;
  restoreKey?: string | null;
  focusKey?: number;
  className?: string;
};

export function Sheet({
  open,
  titleId,
  onClose,
  children,
  opener,
  restoreKey,
  focusKey = 0,
  className,
}: SheetProps) {
  const sheetRef = useRef<HTMLDivElement | null>(null);
  const wasOpenRef = useRef(false);
  const prevFocusKeyRef = useRef(focusKey);
  const activeOpenerRef = useRef<HTMLElement | null>(null);
  const activeRestoreKeyRef = useRef<string | null>(null);
  const lastOutsideFocusRef = useRef<HTMLElement | null>(null);
  const lastRestoreKeyRef = useRef<string | null>(null);

  // Track the last focused control outside the sheet so autoFocus children cannot clobber opener capture.
  useEffect(() => {
    if (open) {
      return;
    }
    const captureOutsideFocus = (target: EventTarget | null) => {
      if (!(target instanceof HTMLElement)) {
        return;
      }
      if (
        target === document.body ||
        target === document.documentElement ||
        sheetRef.current?.contains(target)
      ) {
        return;
      }
      lastOutsideFocusRef.current = target;
      lastRestoreKeyRef.current = target.dataset.restore ?? null;
    };

    captureOutsideFocus(document.activeElement);
    const onFocusIn = (event: FocusEvent) => {
      captureOutsideFocus(event.target);
    };
    document.addEventListener('focusin', onFocusIn);
    return () => document.removeEventListener('focusin', onFocusIn);
  }, [open]);

  useLayoutEffect(() => {
    const sheetEl = sheetRef.current;
    const appRoot = document.getElementById('app-root');

    if (!open) {
      setInert(sheetEl, true);
      if (wasOpenRef.current) {
        wasOpenRef.current = false;
        // Remove inert from #app-root before restoring focus so the browser accepts .focus().
        setInert(appRoot, false);
        const target = findRestoreTarget(
          activeOpenerRef.current,
          activeRestoreKeyRef.current,
        );
        activeOpenerRef.current = null;
        activeRestoreKeyRef.current = null;
        target?.focus({ preventScroll: true });
      }
      return;
    }

    if (!sheetEl) {
      return;
    }

    if (!wasOpenRef.current) {
      wasOpenRef.current = true;
      const active = document.activeElement;
      const outsideActive =
        active instanceof HTMLElement &&
        active !== document.body &&
        active !== document.documentElement &&
        !sheetEl.contains(active)
          ? active
          : null;
      const resolvedOpener =
        opener ?? outsideActive ?? lastOutsideFocusRef.current;
      activeOpenerRef.current = resolvedOpener;
      activeRestoreKeyRef.current =
        restoreKey ??
        resolvedOpener?.dataset.restore ??
        lastRestoreKeyRef.current;
    } else if (prevFocusKeyRef.current === focusKey) {
      if (opener) {
        activeOpenerRef.current = opener;
        activeRestoreKeyRef.current =
          restoreKey ?? opener.dataset.restore ?? activeRestoreKeyRef.current;
      }
      setInert(sheetEl, false);
      setInert(appRoot, true);
      return;
    }

    prevFocusKeyRef.current = focusKey;
    setInert(sheetEl, false);
    setInert(appRoot, true);
    sheetEl.scrollTop = 0;

    const autoFocusCandidate = sheetEl.querySelector<HTMLElement>(
      '[data-autofocus]',
    );
    const focusables = getFocusableElements(sheetEl);
    const titleEl = document.getElementById(titleId);
    let focusTarget: HTMLElement;
    if (autoFocusCandidate && isElementFocusable(autoFocusCandidate)) {
      focusTarget = autoFocusCandidate;
    } else if (focusables.length > 0) {
      focusTarget = focusables[0];
    } else if (titleEl && sheetEl.contains(titleEl)) {
      if (titleEl.getAttribute('tabindex') === null) {
        titleEl.tabIndex = -1;
      }
      focusTarget = titleEl;
    } else {
      focusTarget = sheetEl;
    }

    focusTarget.focus({ preventScroll: true });
  }, [open, opener, restoreKey, focusKey, titleId]);

  useEffect(() => {
    return () => {
      if (wasOpenRef.current) {
        wasOpenRef.current = false;
        setInert(document.getElementById('app-root'), false);
      }
    };
  }, []);

  useEffect(() => {
    if (!open) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      const sheetEl = sheetRef.current;
      if (!sheetEl) {
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onClose();
        return;
      }
      if (event.key === 'Tab') {
        const focusables = getFocusableElements(sheetEl);
        if (focusables.length === 0) {
          event.preventDefault();
          sheetEl.focus({ preventScroll: true });
          return;
        }
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const active = document.activeElement;

        if (!sheetEl.contains(active)) {
          event.preventDefault();
          (event.shiftKey ? last : first).focus();
          return;
        }
        if (event.shiftKey && (active === first || active === sheetEl)) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && active === last) {
          event.preventDefault();
          first.focus();
        }
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [open, onClose]);

  return (
    <SheetCloseContext.Provider value={onClose}>
      <div
        className={cx('veil', open && 'on')}
        aria-hidden="true"
        onClick={open ? onClose : undefined}
      />
      <div
        ref={sheetRef}
        className={cx('sheet', open && 'on', className)}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-hidden={!open}
        tabIndex={-1}
      >
        {children}
      </div>
    </SheetCloseContext.Provider>
  );
}

export type SheetContextValue = {
  openSheet: (node: ReactNode, opener?: HTMLElement, titleId?: string) => void;
  closeSheet: () => void;
  isOpen: boolean;
};

type ActiveSheetState = {
  content: ReactNode;
  titleId: string;
  renderKey: number;
  opener: HTMLElement | null;
  restoreKey: string | null;
};

const SheetContext = createContext<SheetContextValue | null>(null);

export type SheetProviderProps = {
  children: ReactNode;
};

export function SheetProvider({ children }: SheetProviderProps) {
  const [state, setState] = useState<ActiveSheetState | null>(null);
  const sheetTokenRef = useRef(0);
  const renderKeyRef = useRef(0);
  const activeTokenRef = useRef<number | null>(null);
  const pendingBackCancelRef = useRef<(() => void) | null>(null);
  const pendingBacksRef = useRef(0);

  const closeInternal = useCallback((fromPopstate: boolean) => {
    const closingToken = activeTokenRef.current;
    if (closingToken === null) {
      return;
    }
    activeTokenRef.current = null;
    setState(null);

    if (fromPopstate || pendingBackCancelRef.current !== null) {
      return;
    }

    // Defer history.back() by a microtask so synchronous closeSheet(); openSheet() reuses the entry.
    let cancelled = false;
    pendingBackCancelRef.current = () => {
      cancelled = true;
    };
    queueMicrotask(() => {
      if (cancelled) {
        return;
      }
      pendingBackCancelRef.current = null;
      const currentHistoryState = window.history.state;
      const isSameSheetEntry =
        currentHistoryState !== null &&
        typeof currentHistoryState === 'object' &&
        'pairwiseSheet' in currentHistoryState &&
        (currentHistoryState as { pairwiseSheet?: unknown }).pairwiseSheet ===
          closingToken;
      if (!isSameSheetEntry) {
        return;
      }
      pendingBacksRef.current += 1;
      window.history.back();
    });
  }, []);

  const closeSheet = useCallback(() => {
    closeInternal(false);
  }, [closeInternal]);

  const openSheet = useCallback(
    (node: ReactNode, opener?: HTMLElement, titleId = SHEET_TITLE_ID) => {
      const nextRenderKey = ++renderKeyRef.current;

      if (activeTokenRef.current === null) {
        const active =
          opener ??
          (document.activeElement instanceof HTMLElement &&
          document.activeElement !== document.body &&
          document.activeElement !== document.documentElement
            ? document.activeElement
            : null);
        const token = ++sheetTokenRef.current;

        if (pendingBackCancelRef.current !== null) {
          pendingBackCancelRef.current();
          pendingBackCancelRef.current = null;
          window.history.replaceState({ pairwiseSheet: token }, '');
        } else {
          window.history.pushState({ pairwiseSheet: token }, '');
        }

        activeTokenRef.current = token;
        setState({
          content: node,
          titleId,
          renderKey: nextRenderKey,
          opener: active,
          restoreKey: active?.dataset.restore ?? null,
        });
        return;
      }

      setState((prev) =>
        prev
          ? {
              ...prev,
              content: node,
              titleId,
              renderKey: nextRenderKey,
            }
          : null,
      );
    },
    [],
  );

  useEffect(() => {
    const onPopState = (event: PopStateEvent) => {
      const activeToken = activeTokenRef.current;
      const eventToken =
        event.state &&
        typeof event.state === 'object' &&
        'pairwiseSheet' in event.state
          ? (event.state as { pairwiseSheet?: unknown }).pairwiseSheet
          : undefined;

      if (activeToken !== null && eventToken === activeToken) {
        return;
      }
      if (pendingBacksRef.current > 0) {
        pendingBacksRef.current -= 1;
        return;
      }
      if (activeToken !== null) {
        closeInternal(true);
      }
    };
    window.addEventListener('popstate', onPopState);
    return () => {
      window.removeEventListener('popstate', onPopState);
      pendingBackCancelRef.current?.();
      pendingBackCancelRef.current = null;
      pendingBacksRef.current = 0;
      activeTokenRef.current = null;
    };
  }, [closeInternal]);

  const isOpen = state !== null;

  const contextValue = useMemo<SheetContextValue>(
    () => ({
      openSheet,
      closeSheet,
      isOpen,
    }),
    [openSheet, closeSheet, isOpen],
  );

  return (
    <SheetContext.Provider value={contextValue}>
      {children}
      <Sheet
        open={state !== null}
        titleId={state?.titleId ?? SHEET_TITLE_ID}
        onClose={closeSheet}
        opener={state?.opener}
        restoreKey={state?.restoreKey}
        focusKey={state?.renderKey ?? 0}
      >
        {state?.content}
      </Sheet>
    </SheetContext.Provider>
  );
}

export function useSheet(): SheetContextValue {
  const ctx = useContext(SheetContext);
  if (!ctx) {
    throw new Error('useSheet must be used within SheetProvider');
  }
  return ctx;
}

export type DangerQuietProps = {
  id?: string;
  label: string;
  onClick: () => void;
  disabled?: boolean;
  className?: string;
  buttonRef?: Ref<HTMLButtonElement>;
};

export function DangerQuiet({
  id,
  label,
  onClick,
  disabled,
  className,
  buttonRef,
}: DangerQuietProps) {
  return (
    <button
      ref={buttonRef}
      id={id}
      type="button"
      className={cx('danger-quiet', className)}
      onClick={onClick}
      disabled={disabled}
    >
      <Icon name="trash" />
      <span>{label}</span>
    </button>
  );
}

export type ConfirmProps = {
  title: string;
  titleId?: string;
  body: ReactNode;
  children?: ReactNode;
  confirmLabel: string;
  onConfirm: () => void;
  onCancel?: () => void;
  confirmDisabled?: boolean;
};

export function Confirm({
  title,
  titleId = SHEET_TITLE_ID,
  body,
  children,
  confirmLabel,
  onConfirm,
  onCancel,
  confirmDisabled,
}: ConfirmProps) {
  const sheetCtx = useContext(SheetContext);
  const closeCtx = useContext(SheetCloseContext);
  const handleCancel = onCancel ?? sheetCtx?.closeSheet ?? closeCtx ?? undefined;

  return (
    <>
      <h2 id={titleId}>{title}</h2>
      <p className="plain">{body}</p>
      {children}
      <div className="sheet-act" style={{ marginTop: '.75rem' }}>
        <button type="button" className="secondary" onClick={handleCancel}>
          Batal
        </button>
        <button
          type="button"
          className="danger"
          onClick={onConfirm}
          disabled={confirmDisabled}
        >
          {confirmLabel}
        </button>
      </div>
    </>
  );
}
