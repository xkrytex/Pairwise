import {
  createContext,
  createElement,
  useContext,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';

export type Tab = 'home' | 'plan' | 'save' | 'report';
export type StackScreen = 'history' | 'wallets' | 'settings' | 'close' | 'payoff';
export type NavState = { tab: Tab; stack: StackScreen[] };
export type NavParams = Record<string, string>;

export type PendingEarlySalary = {
  amount: bigint;
  walletId: string;
  categoryId: string;
  note: string | null;
  paidBy: string;
};

export type NavigationContextValue = {
  state: NavState;
  params: NavParams;
  pendingEarlySalary: PendingEarlySalary | null;
  setPendingEarlySalary: (pending: PendingEarlySalary | null) => void;
  clearPendingEarlySalary: () => void;
  goTab: (tab: Tab) => void;
  push: (screen: StackScreen, params?: NavParams) => void;
  back: () => void;
};

type NavEntry = {
  screen: StackScreen;
  params?: NavParams;
  seq: number;
};

type NavModel = {
  tab: Tab;
  entries: NavEntry[];
  seq: number;
  rootSeq: number;
};

type NavStoreSnapshot = {
  state: NavState;
  params: NavParams;
  pendingEarlySalary: PendingEarlySalary | null;
  navVersion: number;
};

type NavHistoryPayload = {
  tab: Tab;
  stack: StackScreen[];
  stackParams: Array<NavParams | undefined>;
  seq?: number;
  rootSeq?: number;
};

const TAB_TITLES: Record<Tab, string> = {
  home: 'Beranda',
  plan: 'Rencana',
  save: 'Tabungan',
  report: 'Laporan',
};

const STACK_TITLES: Record<StackScreen, string> = {
  history: 'Riwayat',
  wallets: 'Dompet',
  settings: 'Atur',
  close: 'Tutup bulan',
  payoff: 'Rencana pelunasan',
};

function isTab(value: unknown): value is Tab {
  return (
    value === 'home' ||
    value === 'plan' ||
    value === 'save' ||
    value === 'report'
  );
}

function isStackScreen(value: unknown): value is StackScreen {
  return (
    value === 'history' ||
    value === 'wallets' ||
    value === 'settings' ||
    value === 'close' ||
    value === 'payoff'
  );
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function cloneParams(params?: NavParams): NavParams | undefined {
  if (!params) {
    return undefined;
  }
  const copy: NavParams = {};
  for (const [key, value] of Object.entries(params)) {
    if (typeof value === 'string') {
      copy[key] = value;
    }
  }
  return Object.keys(copy).length > 0 ? copy : undefined;
}

function toHistoryPayload(model: NavModel): NavHistoryPayload {
  return {
    tab: model.tab,
    stack: model.entries.map((entry) => entry.screen),
    stackParams: model.entries.map((entry) => cloneParams(entry.params)),
    seq: model.seq,
    rootSeq: model.rootSeq,
  };
}

function fromHistoryState(
  raw: unknown,
): { model: NavModel; seq: number | null } | null {
  if (!isPlainObject(raw) || !isPlainObject(raw.pairwiseNav)) {
    return null;
  }
  const nav = raw.pairwiseNav;
  if (!isTab(nav.tab) || !Array.isArray(nav.stack)) {
    return null;
  }

  const snapshotSeq =
    typeof nav.seq === 'number' && Number.isInteger(nav.seq) ? nav.seq : null;
  const snapshotRootSeq =
    typeof nav.rootSeq === 'number' && Number.isInteger(nav.rootSeq)
      ? nav.rootSeq
      : 0;
  const rawParams = Array.isArray(nav.stackParams) ? nav.stackParams : [];
  const entries: NavEntry[] = [];
  for (let i = 0; i < nav.stack.length; i += 1) {
    const screen = nav.stack[i];
    if (!isStackScreen(screen)) {
      return null;
    }
    const candidate = rawParams[i];
    let parsedParams: NavParams | undefined;
    if (isPlainObject(candidate)) {
      const normalized: NavParams = {};
      for (const [k, v] of Object.entries(candidate)) {
        if (typeof v === 'string') {
          normalized[k] = v;
        }
      }
      if (Object.keys(normalized).length > 0) {
        parsedParams = normalized;
      }
    }
    entries.push(
      parsedParams
        ? { screen, params: parsedParams, seq: snapshotSeq ?? 0 }
        : { screen, seq: snapshotSeq ?? 0 },
    );
  }

  return {
    model: {
      tab: nav.tab,
      entries,
      seq: snapshotSeq ?? 0,
      rootSeq: snapshotRootSeq,
    },
    seq: snapshotSeq,
  };
}

function isSameParams(a?: NavParams, b?: NavParams): boolean {
  const keysA = a ? Object.keys(a) : [];
  const keysB = b ? Object.keys(b) : [];
  if (keysA.length !== keysB.length) {
    return false;
  }
  for (const key of keysA) {
    if (a?.[key] !== b?.[key]) {
      return false;
    }
  }
  return true;
}

function isSameModel(a: NavModel, b: NavModel): boolean {
  if (a.tab !== b.tab || a.entries.length !== b.entries.length) {
    return false;
  }
  for (let i = 0; i < a.entries.length; i += 1) {
    if (
      a.entries[i].screen !== b.entries[i].screen ||
      !isSameParams(a.entries[i].params, b.entries[i].params)
    ) {
      return false;
    }
  }
  return true;
}

function buildSnapshot(
  model: NavModel,
  pendingEarlySalary: PendingEarlySalary | null,
  navVersion: number,
): NavStoreSnapshot {
  const top = model.entries[model.entries.length - 1];
  return {
    state: {
      tab: model.tab,
      stack: model.entries.map((entry) => entry.screen),
    },
    params: top?.params ?? {},
    pendingEarlySalary,
    navVersion,
  };
}

function hasEarlyCloseEntry(model: NavModel): boolean {
  return model.entries.some(
    (entry) => entry.screen === 'close' && entry.params?.early === '1',
  );
}

function createNavController(initialTab: Tab) {
  let model: NavModel = { tab: initialTab, entries: [], seq: 0, rootSeq: 0 };
  let pendingEarlySalary: PendingEarlySalary | null = null;
  let navVersion = 0;
  let seqCounter = 0;
  let minValidSeq = 0;
  const pendingBackSeqs: number[] = [];
  let snapshot: NavStoreSnapshot = buildSnapshot(
    model,
    pendingEarlySalary,
    navVersion,
  );
  const listeners = new Set<() => void>();

  const emit = (nextModel: NavModel, bumpNavVersion = true) => {
    model = nextModel;
    if (bumpNavVersion) {
      navVersion += 1;
    }
    snapshot = buildSnapshot(model, pendingEarlySalary, navVersion);
    for (const listener of Array.from(listeners)) {
      listener();
    }
  };

  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };

  const getSnapshot = () => snapshot;

  const setPendingEarlySalary = (pending: PendingEarlySalary | null) => {
    pendingEarlySalary = pending;
    emit(model, false);
  };

  const clearPendingEarlySalary = () => {
    if (pendingEarlySalary === null) {
      return;
    }
    pendingEarlySalary = null;
    emit(model, false);
  };

  const goTab = (tab: Tab) => {
    const seq = ++seqCounter;
    minValidSeq = seq;
    pendingEarlySalary = null;
    const next: NavModel = { tab, entries: [], seq, rootSeq: seq };
    emit(next);
    window.history.replaceState({ pairwiseNav: toHistoryPayload(next) }, '');
  };

  const push = (screen: StackScreen, params?: NavParams) => {
    const seq = ++seqCounter;
    const cloned = cloneParams(params);
    const entry: NavEntry = cloned
      ? { screen, params: cloned, seq }
      : { screen, seq };
    const next: NavModel = {
      tab: model.tab,
      entries: [...model.entries, entry],
      seq,
      rootSeq: model.rootSeq,
    };
    if (
      !hasEarlyCloseEntry(next) ||
      (screen === 'close' && cloned?.early !== '1')
    ) {
      pendingEarlySalary = null;
    }
    emit(next);
    const payload = { pairwiseNav: toHistoryPayload(next) };
    if (
      isPlainObject(window.history.state) &&
      'pairwiseSheet' in window.history.state
    ) {
      window.history.replaceState(payload, '');
    } else {
      window.history.pushState(payload, '');
    }
  };

  const back = () => {
    if (model.entries.length === 0) {
      return;
    }
    const nextEntries = model.entries.slice(0, -1);
    const targetSeq =
      nextEntries.length > 0
        ? nextEntries[nextEntries.length - 1].seq
        : model.rootSeq;
    const next: NavModel = {
      tab: model.tab,
      entries: nextEntries,
      seq: targetSeq,
      rootSeq: model.rootSeq,
    };
    if (!hasEarlyCloseEntry(next)) {
      pendingEarlySalary = null;
    }
    pendingBackSeqs.push(targetSeq);
    emit(next);
    window.history.back();
  };

  const mount = () => {
    const existing = window.history.state;
    const isSheetEntry = isPlainObject(existing) && 'pairwiseSheet' in existing;
    if (!isSheetEntry) {
      const base = isPlainObject(existing) ? existing : {};
      window.history.replaceState(
        { ...base, pairwiseNav: toHistoryPayload(model) },
        '',
      );
    }

    const handlePopState = (event: PopStateEvent) => {
      const raw = event.state;
      if (
        isPlainObject(raw) &&
        'pairwiseSheet' in raw &&
        !('pairwiseNav' in raw)
      ) {
        return;
      }

      const parsed = fromHistoryState(raw);
      if (!parsed) {
        return;
      }

      if (parsed.seq !== null) {
        const idx = pendingBackSeqs.indexOf(parsed.seq);
        if (idx !== -1) {
          pendingBackSeqs.splice(idx, 1);
          return;
        }
        if (parsed.seq < minValidSeq) {
          const rootModel: NavModel = {
            tab: model.tab,
            entries: [],
            seq: model.rootSeq,
            rootSeq: model.rootSeq,
          };
          window.history.replaceState(
            { pairwiseNav: toHistoryPayload(rootModel) },
            '',
          );
          if (!isSameModel(rootModel, model)) {
            if (!hasEarlyCloseEntry(rootModel)) {
              pendingEarlySalary = null;
            }
            emit(rootModel);
          }
          return;
        }
      }

      if (isSameModel(parsed.model, model)) {
        return;
      }

      if (!hasEarlyCloseEntry(parsed.model)) {
        pendingEarlySalary = null;
      }
      emit(parsed.model);
    };

    window.addEventListener('popstate', handlePopState);
    return () => {
      window.removeEventListener('popstate', handlePopState);
      pendingBackSeqs.length = 0;
    };
  };

  return {
    subscribe,
    getSnapshot,
    setPendingEarlySalary,
    clearPendingEarlySalary,
    goTab,
    push,
    back,
    mount,
  };
}

export function getScreenTitle(state: NavState): string {
  const top = state.stack[state.stack.length - 1];
  return top ? STACK_TITLES[top] : TAB_TITLES[state.tab];
}

export const NavigationContext = createContext<NavigationContextValue | null>(
  null,
);

export type NavigationProviderProps = {
  initialTab?: Tab;
  children: ReactNode;
};

export function NavigationProvider({
  initialTab = 'home',
  children,
}: NavigationProviderProps) {
  const [controller] = useState(() => createNavController(initialTab));
  const snapshot = useSyncExternalStore(
    controller.subscribe,
    controller.getSnapshot,
    controller.getSnapshot,
  );

  useEffect(() => controller.mount(), [controller]);

  useEffect(() => {
    document.title = `${getScreenTitle(snapshot.state)} · Pairwise`;

    if (snapshot.navVersion === 0) {
      return;
    }

    const view = document.querySelector<HTMLElement>('.view');
    if (view) {
      view.scrollTop = 0;
    }
    document.documentElement.scrollTop = 0;

    const titleEl = document.querySelector<HTMLElement>('.screen-title');
    if (titleEl && !titleEl.closest('[inert]')) {
      titleEl.focus({ preventScroll: true });
    }
  }, [snapshot.state, snapshot.navVersion]);

  const value = useMemo<NavigationContextValue>(
    () => ({
      state: snapshot.state,
      params: snapshot.params,
      pendingEarlySalary: snapshot.pendingEarlySalary,
      setPendingEarlySalary: controller.setPendingEarlySalary,
      clearPendingEarlySalary: controller.clearPendingEarlySalary,
      goTab: controller.goTab,
      push: controller.push,
      back: controller.back,
    }),
    [
      snapshot.state,
      snapshot.params,
      snapshot.pendingEarlySalary,
      controller,
    ],
  );

  return createElement(NavigationContext.Provider, { value }, children);
}

export function useNavigation(): NavigationContextValue {
  const ctx = useContext(NavigationContext);
  if (!ctx) {
    throw new Error('useNavigation must be used within NavigationProvider');
  }
  return ctx;
}
