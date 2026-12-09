import type { SupabaseClient } from '@supabase/supabase-js';
import { createDatabase, type AppDatabase } from '../db/database';
import type { Household } from '../household/household';
import { getSupabase } from '../lib/supabase';
import {
  createSupabaseRealtimeSubscriber,
  createSyncEngine,
  type SyncEngine,
} from '../sync/engine';
import { pendingCount } from '../sync/local-write';
import { syncStatusStore, type SyncStatusStore } from '../sync/status';
import {
  createSupabaseTransport,
  extractErrorMessage,
  isNetworkError,
  type SyncTransport,
} from '../sync/transport';

export type SessionUser = {
  id: string;
  email?: string;
};

export type SessionSupabaseClient = {
  auth: {
    signInWithPassword(credentials: {
      email: string;
      password: string;
    }): Promise<{ error: unknown | null }>;
    signOut(): Promise<{ error: unknown | null }>;
    getSession(): Promise<{
      data: { session: { user: SessionUser } | null };
      error: unknown | null;
    }>;
  };
};

export type SignInDeps = {
  client?: SessionSupabaseClient;
};

export type SignOutOptions = {
  force?: boolean;
  client?: SessionSupabaseClient;
  db?: AppDatabase;
  statusStore?: SyncStatusStore;
};

export type StartSessionDeps = {
  client?: SupabaseClient;
  db?: AppDatabase;
  statusStore?: SyncStatusStore;
  transport?: SyncTransport;
  subscribeRealtime?: (onChange: () => void) => () => void;
  createEngine?: typeof createSyncEngine;
};

let defaultDb: AppDatabase | null = null;
let activeEngine: SyncEngine | null = null;

export function getAppDatabase(): AppDatabase {
  if (!defaultDb) {
    defaultDb = createDatabase();
  }
  return defaultDb;
}

export function notifySyncWrite(): void {
  activeEngine?.notifyLocalWrite();
}

function mapSignInError(err: unknown): string {
  const message = extractErrorMessage(err);
  if (message.toLowerCase().includes('invalid login credentials')) {
    return 'Email atau kata sandi salah.';
  }
  if (isNetworkError(err, message)) {
    return 'Belum tersambung ke internet.';
  }
  return 'Gagal masuk ke akun. Coba lagi beberapa saat lagi.';
}

export async function signIn(
  email: string,
  password: string,
  deps?: SignInDeps,
): Promise<{ ok: true } | { ok: false; message: string }> {
  const client = deps?.client ?? getSupabase();

  try {
    const { error } = await client.auth.signInWithPassword({
      email,
      password,
    });

    if (error) {
      return { ok: false, message: mapSignInError(error) };
    }

    return { ok: true };
  } catch (err) {
    return { ok: false, message: mapSignInError(err) };
  }
}

export async function signOut(
  opts?: SignOutOptions,
): Promise<{ ok: true } | { ok: false; pending: number }> {
  const db = opts?.db ?? getAppDatabase();
  const pending = await pendingCount(db);

  if (pending > 0 && !opts?.force) {
    return { ok: false, pending };
  }

  if (activeEngine) {
    activeEngine.stop();
    activeEngine = null;
  }

  const client = opts?.client ?? getSupabase();
  await client.auth.signOut();
  await db.delete();

  if (db === defaultDb) {
    defaultDb = null;
  }

  (opts?.statusStore ?? syncStatusStore).set({
    state: 'local',
    pending: 0,
    lastSyncedAt: null,
    error: null,
    failingSince: null,
  });

  return { ok: true };
}

export async function getSessionUser(
  deps?: SignInDeps,
): Promise<SessionUser | null> {
  const client = deps?.client ?? getSupabase();
  const { data, error } = await client.auth.getSession();
  if (error) {
    return null;
  }
  return data.session?.user ?? null;
}

export function startSession(
  household: Household,
  deps?: StartSessionDeps,
): () => void {
  if (activeEngine) {
    activeEngine.stop();
    activeEngine = null;
  }

  const db = deps?.db ?? getAppDatabase();
  const getClient = (): SupabaseClient => deps?.client ?? getSupabase();
  const transport = deps?.transport ?? createSupabaseTransport(getClient());
  const subscribeRealtime =
    deps?.subscribeRealtime ??
    createSupabaseRealtimeSubscriber(getClient(), household.id);

  const engine = (deps?.createEngine ?? createSyncEngine)({
    db,
    transport,
    subscribeRealtime,
    statusStore: deps?.statusStore,
  });

  activeEngine = engine;
  engine.start();

  return () => {
    engine.stop();
    if (activeEngine === engine) {
      activeEngine = null;
    }
  };
}
