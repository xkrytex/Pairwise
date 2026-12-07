import { useCallback, useEffect, useState } from 'react';
import { signOut, startSession, type SessionUser } from './auth/session';
import { HouseholdSetup } from './dev/HouseholdSetup';
import { LoginScreen } from './dev/LoginScreen';
import { SyncBadge } from './dev/SyncBadge';
import { TestLedger } from './dev/TestLedger';
import { loadHousehold, type Household } from './household/household';
import { getSupabase } from './lib/supabase';

export function App() {
  const [user, setUser] = useState<SessionUser | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [household, setHousehold] = useState<Household | null>(null);
  const [householdLoading, setHouseholdLoading] = useState(false);
  const [householdError, setHouseholdError] = useState<string | null>(null);

  const applySessionUser = useCallback(
    (rawUser: { id: string; email?: string } | null | undefined) => {
      const nextUser: SessionUser | null = rawUser
        ? { id: rawUser.id, email: rawUser.email }
        : null;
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

  const refreshHousehold = useCallback(async () => {
    if (!user) {
      setHousehold(null);
      setHouseholdLoading(false);
      setHouseholdError(null);
      return;
    }

    setHouseholdLoading(true);
    setHouseholdError(null);
    try {
      const loaded = await loadHousehold();
      setHousehold(loaded);
    } catch {
      setHouseholdError(
        'Gagal memuat data rumah tangga. Periksa koneksi lalu coba lagi.',
      );
    } finally {
      setHouseholdLoading(false);
    }
  }, [user]);

  useEffect(() => {
    let active = true;

    async function syncHousehold() {
      if (!user) {
        if (active) {
          setHousehold(null);
          setHouseholdLoading(false);
          setHouseholdError(null);
        }
        return;
      }

      setHouseholdLoading(true);
      setHouseholdError(null);
      try {
        const loaded = await loadHousehold();
        if (active) {
          setHousehold(loaded);
        }
      } catch {
        if (active) {
          setHouseholdError(
            'Gagal memuat data rumah tangga. Periksa koneksi lalu coba lagi.',
          );
        }
      } finally {
        if (active) {
          setHouseholdLoading(false);
        }
      }
    }

    void syncHousehold();

    return () => {
      active = false;
    };
  }, [user]);

  useEffect(() => {
    if (!user || !household) {
      return;
    }
    return startSession(household);
  }, [user, household]);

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

  if (householdLoading && !household) {
    return (
      <main>
        <h1>Keuangan Rumah Tangga</h1>
        <p>Memuat rumah tangga...</p>
      </main>
    );
  }

  if (householdError && !household) {
    return (
      <main>
        <h1>Keuangan Rumah Tangga</h1>
        <p role="alert">{householdError}</p>
        <button type="button" onClick={() => void refreshHousehold()}>
          Coba lagi
        </button>
        <button
          type="button"
          onClick={() => {
            void signOut({ force: true }).then(() => {
              setHousehold(null);
              setUser(null);
            });
          }}
        >
          Keluar
        </button>
      </main>
    );
  }

  if (!household) {
    return (
      <main>
        <h1>Siapkan Rumah Tangga</h1>
        <HouseholdSetup
          household={null}
          onHouseholdUpdated={refreshHousehold}
        />
        <section aria-label="Akun">
          <button
            type="button"
            onClick={() => {
              void signOut({ force: true }).then(() => {
                setHousehold(null);
                setUser(null);
              });
            }}
          >
            Keluar
          </button>
        </section>
      </main>
    );
  }

  return (
    <main>
      <h1>{household.name}</h1>
      <SyncBadge />
      <HouseholdSetup
        household={household}
        onHouseholdUpdated={refreshHousehold}
      />
      <TestLedger
        household={household}
        currentUserId={user.id}
        onSignedOut={() => {
          setHousehold(null);
          setUser(null);
        }}
      />
    </main>
  );
}
