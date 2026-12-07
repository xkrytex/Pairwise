import { useCallback, useEffect, useRef, useState } from 'react';
import { signOut, startSession, type SessionUser } from './auth/session';
import { HouseholdSetup } from './dev/HouseholdSetup';
import { LoginScreen } from './dev/LoginScreen';
import { SyncBadge } from './dev/SyncBadge';
import { TestLedger } from './dev/TestLedger';
import { loadHousehold, type Household } from './household/household';
import { getSupabase } from './lib/supabase';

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
        onClick={() => void handleSignOut()}
        disabled={signingOut}
      >
        Keluar
      </button>
      {pendingConfirm !== null ? (
        <div role="region" aria-label="Konfirmasi keluar">
          <p role="alert">
            Ada {pendingConfirm} catatan yang belum terkirim. Keluar tetap?
          </p>
          <button
            type="button"
            onClick={() => void handleForceSignOut()}
            disabled={signingOut}
          >
            Keluar tetap
          </button>
          <button
            type="button"
            onClick={() => {
              setPendingConfirm(null);
              setSignOutError(null);
            }}
            disabled={signingOut}
          >
            Batal
          </button>
        </div>
      ) : null}
      {signOutError ? <p role="alert">{signOutError}</p> : null}
    </section>
  );
}

export function App() {
  const [user, setUser] = useState<SessionUser | null>(null);
  const [authReady, setAuthReady] = useState(false);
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
      try {
        const loaded = await loadHousehold();
        if (loadRequestRef.current !== requestId) {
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
        setHouseholdState((prev) => ({
          userId: targetUserId,
          household: prev.userId === targetUserId ? prev.household : null,
          error:
            'Gagal memuat data rumah tangga. Periksa koneksi lalu coba lagi.',
        }));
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

  if (!authReady) {
    return (
      <main>
        <h1>Keuangan Rumah Tangga</h1>
        <p>Memuat sesi...</p>
      </main>
    );
  }

  if (!user) {
    return <LoginScreen />;
  }

  const isWaitingForHousehold =
    householdState.userId !== user.id ||
    (householdLoading && !activeHousehold);

  if (isWaitingForHousehold) {
    return (
      <main>
        <h1>Keuangan Rumah Tangga</h1>
        <p>Memuat rumah tangga...</p>
      </main>
    );
  }

  if (activeHouseholdError && !activeHousehold) {
    return (
      <main>
        <h1>Keuangan Rumah Tangga</h1>
        <p role="alert">{activeHouseholdError}</p>
        <button type="button" onClick={() => void refreshHousehold()}>
          Coba lagi
        </button>
        <SignOutSection key="error-signout" onSignedOut={handleSignedOut} />
      </main>
    );
  }

  if (!activeHousehold) {
    return (
      <main>
        <h1>Siapkan Rumah Tangga</h1>
        <HouseholdSetup
          household={null}
          onHouseholdUpdated={refreshHousehold}
        />
        <SignOutSection key="setup-signout" onSignedOut={handleSignedOut} />
      </main>
    );
  }

  return (
    <main>
      <h1>{activeHousehold.name}</h1>
      <SyncBadge />
      <HouseholdSetup
        household={activeHousehold}
        onHouseholdUpdated={refreshHousehold}
      />
      <TestLedger
        household={activeHousehold}
        currentUserId={user.id}
        onSignedOut={handleSignedOut}
      />
    </main>
  );
}
