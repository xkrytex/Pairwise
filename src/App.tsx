import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { AppShell } from './app/AppShell';
import {
  getAppDatabase,
  signOut,
  startSession,
  type SessionUser,
} from './auth/session';
import {
  activeMembers,
  isActiveMember,
  isRemovedHousehold,
  loadCachedHousehold,
  loadHousehold,
  type Household,
} from './household/household';
import { getSupabase } from './lib/supabase';
import { CreateHousehold } from './screens/CreateHousehold';
import { Login } from './screens/Login';
import { Setup } from './screens/Setup';
import { WaitForAdmin } from './screens/WaitForAdmin';
import { SheetProvider, ToastProvider } from './ui/primitives';

type HouseholdState = {
  userId: string | null;
  household: Household | null;
  error: string | null;
};

const INITIAL_HOUSEHOLD_STATE: HouseholdState = {
  userId: null,
  household: null,
  error: null,
};

type SignOutSectionProps = {
  onSignedOut: () => void;
};

function SignOutSection({ onSignedOut }: SignOutSectionProps) {
  const [signingOut, setSigningOut] = useState(false);
  const [pendingConfirm, setPendingConfirm] = useState<number | null>(null);
  const [signOutError, setSignOutError] = useState<string | null>(null);

  async function handleSignOut() {
    setSignOutError(null);
    setSigningOut(true);
    try {
      const result = await signOut();
      if (result.ok) {
        onSignedOut();
        return;
      }
      setPendingConfirm(result.pending);
    } catch {
      setSignOutError('Gagal keluar dari akun. Coba lagi.');
    } finally {
      setSigningOut(false);
    }
  }

  async function handleForceSignOut() {
    setSignOutError(null);
    setSigningOut(true);
    try {
      await signOut({ force: true });
      setPendingConfirm(null);
      onSignedOut();
    } catch {
      setSignOutError('Gagal keluar dari akun. Coba lagi.');
    } finally {
      setSigningOut(false);
    }
  }

  return (
    <section aria-label="Akun">
      <button
        type="button"
        className="secondary"
        onClick={() => void handleSignOut()}
        disabled={signingOut}
      >
        Keluar
      </button>
      {pendingConfirm !== null ? (
        <div className="confirm" role="region" aria-label="Konfirmasi keluar">
          <p className="plain" role="alert">
            Ada {pendingConfirm} catatan yang belum terkirim. Keluar tetap?
          </p>
          <div className="btn-row">
            <button
              type="button"
              className="danger"
              onClick={() => void handleForceSignOut()}
              disabled={signingOut}
            >
              Keluar tetap
            </button>
            <button
              type="button"
              className="secondary"
              onClick={() => {
                setPendingConfirm(null);
                setSignOutError(null);
              }}
              disabled={signingOut}
            >
              Batal
            </button>
          </div>
        </div>
      ) : null}
      {signOutError ? <p role="alert">{signOutError}</p> : null}
    </section>
  );
}

function StandaloneFrame({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  useEffect(() => {
    document.title = title;
  }, [title]);

  return (
    <ToastProvider position="top">
      <SheetProvider>
        <div id="app-root" className="app">
          <main className="view">{children}</main>
        </div>
      </SheetProvider>
    </ToastProvider>
  );
}

const REMOVED_NOTICE_TEXT =
  'Akunmu sudah dihapus dari rumah tangga ini. Hubungi admin kalau ini keliru.';

export function App() {
  const [user, setUser] = useState<SessionUser | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [removedNotice, setRemovedNotice] = useState<string | null>(null);
  const [householdState, setHouseholdState] = useState<HouseholdState>(
    INITIAL_HOUSEHOLD_STATE,
  );
  const [householdLoading, setHouseholdLoading] = useState(false);
  const loadRequestRef = useRef(0);

  const applySessionUser = useCallback(
    (rawUser: { id: string; email?: string } | null | undefined) => {
      const nextUser: SessionUser | null = rawUser
        ? { id: rawUser.id, email: rawUser.email }
        : null;
      if (!nextUser) {
        loadRequestRef.current += 1;
        setHouseholdState(INITIAL_HOUSEHOLD_STATE);
        setHouseholdLoading(false);
      }
      setUser((prev) => {
        if (prev?.id === nextUser?.id && prev?.email === nextUser?.email) {
          return prev;
        }
        return nextUser;
      });
      setAuthReady(true);
    },
    [],
  );

  useEffect(() => {
    let active = true;
    const supabase = getSupabase();

    void supabase.auth
      .getSession()
      .then(({ data, error }) => {
        if (!active) {
          return;
        }
        applySessionUser(error ? null : data.session?.user);
      })
      .catch(() => {
        if (active) {
          applySessionUser(null);
        }
      });

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, session) => {
      if (!active) {
        return;
      }
      applySessionUser(session?.user);
    });

    return () => {
      active = false;
      subscription.unsubscribe();
    };
  }, [applySessionUser]);

  const userId = user?.id ?? null;

  const fetchAndApplyHousehold = useCallback(
    async (targetUserId: string, requestId: number) => {
      let hasCached = false;
      let remoteSucceeded = false;

      const cachePromise = (async () => {
        try {
          const cached = await loadCachedHousehold(getAppDatabase());
          if (loadRequestRef.current !== requestId || remoteSucceeded) {
            return;
          }
          if (
            cached &&
            cached.members.some(
              (member) =>
                member.userId === targetUserId && isActiveMember(member),
            )
          ) {
            hasCached = true;
            setHouseholdState({
              userId: targetUserId,
              household: cached,
              error: null,
            });
            setHouseholdLoading(false);
          }
        } catch {
          // Offline cache read is best-effort; network load resolves state.
        }
      })();

      try {
        const loaded = await loadHousehold();
        remoteSucceeded = true;
        if (loadRequestRef.current !== requestId) {
          return;
        }
        if (isRemovedHousehold(loaded)) {
          setRemovedNotice(REMOVED_NOTICE_TEXT);
          setHouseholdState(INITIAL_HOUSEHOLD_STATE);
          setHouseholdLoading(false);
          try {
            await signOut({ force: true });
          } catch {
            // Even if remote signOut fails, clear local UI session so the removed user cannot stay signed in.
          }
          setUser(null);
          return;
        }
        setHouseholdState({
          userId: targetUserId,
          household: loaded,
          error: null,
        });
      } catch {
        if (loadRequestRef.current !== requestId) {
          return;
        }
        await cachePromise;
        if (loadRequestRef.current !== requestId) {
          return;
        }
        if (!hasCached) {
          setHouseholdState((prev) => ({
            userId: targetUserId,
            household: prev.userId === targetUserId ? prev.household : null,
            error:
              'Gagal memuat data rumah tangga. Periksa koneksi lalu coba lagi.',
          }));
        }
      } finally {
        if (loadRequestRef.current === requestId) {
          setHouseholdLoading(false);
        }
      }
    },
    [],
  );

  const refreshHousehold = useCallback(async () => {
    if (!userId) {
      return;
    }
    const requestId = ++loadRequestRef.current;
    setHouseholdLoading(true);
    setHouseholdState((prev) =>
      prev.userId === userId
        ? { ...prev, error: null }
        : INITIAL_HOUSEHOLD_STATE,
    );
    await fetchAndApplyHousehold(userId, requestId);
  }, [fetchAndApplyHousehold, userId]);

  useEffect(() => {
    if (!userId) {
      return;
    }
    const requestId = ++loadRequestRef.current;
    void fetchAndApplyHousehold(userId, requestId);
    return () => {
      loadRequestRef.current += 1;
    };
  }, [fetchAndApplyHousehold, userId]);

  const activeHousehold =
    userId !== null && householdState.userId === userId
      ? householdState.household
      : null;
  const activeHouseholdId = activeHousehold?.id ?? null;
  const activeHouseholdError =
    userId !== null && householdState.userId === userId
      ? householdState.error
      : null;

  // Snapshot latest household object so refreshing member lists does not restart sync.
  const householdSnapshotRef = useRef<Household | null>(null);
  useEffect(() => {
    householdSnapshotRef.current = activeHousehold;
  }, [activeHousehold]);

  useEffect(() => {
    if (!userId || !activeHouseholdId || !householdSnapshotRef.current) {
      return;
    }
    return startSession(householdSnapshotRef.current);
  }, [userId, activeHouseholdId]);

  const handleSignedOut = useCallback(() => {
    loadRequestRef.current += 1;
    setHouseholdState(INITIAL_HOUSEHOLD_STATE);
    setHouseholdLoading(false);
    setUser(null);
  }, []);

  const handleSignedIn = useCallback(() => {
    setRemovedNotice(null);
    void getSupabase()
      .auth.getSession()
      .then(({ data, error }) => {
        if (!error && data.session?.user) {
          applySessionUser(data.session.user);
        }
      })
      .catch(() => {
        // Auth listener handles session updates if getSession rejects.
      });
  }, [applySessionUser]);

  if (!authReady) {
    return (
      <StandaloneFrame title="Pairwise">
        <div className="pad">
          <h1>Keuangan Rumah Tangga</h1>
          <p>Memuat sesi...</p>
        </div>
      </StandaloneFrame>
    );
  }

  if (!user) {
    return (
      <StandaloneFrame title="Masuk · Pairwise">
        <Login onSignedIn={handleSignedIn} notice={removedNotice} />
      </StandaloneFrame>
    );
  }

  const isWaitingForHousehold =
    householdState.userId !== user.id ||
    (householdLoading && !activeHousehold);

  if (isWaitingForHousehold) {
    return (
      <StandaloneFrame title="Pairwise">
        <div className="pad">
          <h1>Keuangan Rumah Tangga</h1>
          <p>Memuat rumah tangga...</p>
        </div>
      </StandaloneFrame>
    );
  }

  if (activeHouseholdError && !activeHousehold) {
    return (
      <StandaloneFrame title="Pairwise">
        <div className="pad">
          <h1>Keuangan Rumah Tangga</h1>
          <p role="alert">{activeHouseholdError}</p>
          <div className="btn-row">
            <button
              type="button"
              className="secondary"
              onClick={() => void refreshHousehold()}
            >
              Coba lagi
            </button>
          </div>
          <div className="section">
            <SignOutSection key="error-signout" onSignedOut={handleSignedOut} />
          </div>
        </div>
      </StandaloneFrame>
    );
  }

  if (!activeHousehold) {
    return (
      <StandaloneFrame title="Buat rumah tangga · Pairwise">
        <CreateHousehold onCreated={refreshHousehold} />
        <div className="pad">
          <SignOutSection key="setup-signout" onSignedOut={handleSignedOut} />
        </div>
      </StandaloneFrame>
    );
  }

  if (!activeHousehold.settings.setupDone) {
    if (activeHousehold.role === 'admin') {
      return (
        <StandaloneFrame title="Penyiapan awal · Pairwise">
          <Setup
            key={activeHousehold.id}
            household={activeHousehold}
            currentUserId={user.id}
            onCompleted={refreshHousehold}
          />
          <div className="pad">
            <SignOutSection
              key="onboarding-signout"
              onSignedOut={handleSignedOut}
            />
          </div>
        </StandaloneFrame>
      );
    }

    const adminName =
      activeMembers(activeHousehold.members).find(
        (member) => member.role === 'admin',
      )?.displayName || 'admin';

    return (
      <StandaloneFrame title="Pairwise">
        <WaitForAdmin adminName={adminName} onSignedOut={handleSignedOut} />
      </StandaloneFrame>
    );
  }

  return (
    <AppShell
      household={activeHousehold}
      currentUserId={user.id}
      userEmail={user.email ?? null}
      onHouseholdUpdated={refreshHousehold}
      onSignedOut={handleSignedOut}
    />
  );
}
