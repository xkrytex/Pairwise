import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { cx } from './cx';

export type ToastPosition = 'above-nav' | 'top';

export type ToastAction = {
  label: string;
  run: () => void;
};

type ToastState = {
  text: string;
  action?: ToastAction;
};

export type ToastContextValue = {
  say: (text: string, action?: ToastAction) => void;
  dismiss: () => void;
  setPosition: (position: ToastPosition) => void;
};

const TOAST_DURATION_MS = 5500;

const ToastContext = createContext<ToastContextValue | null>(null);

export type ToastProviderProps = {
  position?: ToastPosition;
  children: ReactNode;
};

export function ToastProvider({ position, children }: ToastProviderProps) {
  const [toast, setToast] = useState<ToastState | null>(null);
  const [internalPosition, setInternalPosition] =
    useState<ToastPosition>('above-nav');
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const dismiss = useCallback(() => {
    clearTimer();
    setToast(null);
  }, [clearTimer]);

  const say = useCallback(
    (text: string, action?: ToastAction) => {
      clearTimer();
      setToast({ text, action });
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        setToast(null);
      }, TOAST_DURATION_MS);
    },
    [clearTimer],
  );

  useEffect(() => {
    return () => clearTimer();
  }, [clearTimer]);

  const resolvedPosition = position ?? internalPosition;

  const value = useMemo<ToastContextValue>(
    () => ({
      say,
      dismiss,
      setPosition: setInternalPosition,
    }),
    [say, dismiss],
  );

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div
        className={cx(
          'toast',
          toast !== null && 'on',
          resolvedPosition === 'top' && 'low',
        )}
        role="status"
        aria-live="polite"
      >
        {toast ? (
          <div className="toast-row">
            <span className="toast-msg">{toast.text}</span>
            {toast.action ? (
              <button
                type="button"
                className="toast-act"
                onClick={() => {
                  const runAction = toast.action?.run;
                  dismiss();
                  runAction?.();
                }}
              >
                {toast.action.label}
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast(): ToastContextValue {
  const ctx = useContext(ToastContext);
  if (!ctx) {
    throw new Error('useToast must be used within ToastProvider');
  }
  return ctx;
}
