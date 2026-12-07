import 'fake-indexeddb/auto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { createDatabase, type AppDatabase } from '../../src/db/database';
import { createHousehold } from '../../src/household/household';
import { createSyncEngine } from '../../src/sync/engine';
import { createSyncStatusStore } from '../../src/sync/status';
import {
  createSupabaseTransport,
  SyncError,
  type SyncTransport,
} from '../../src/sync/transport';

export type LocalSupabaseEnv = {
  supabaseUrl: string;
  supabaseAnonKey: string;
  serviceRoleKey: string;
};

export type TestUser = {
  id: string;
  email: string;
  password: string;
};

export type Device = {
  client: SupabaseClient;
  db: AppDatabase;
  engine: ReturnType<typeof createSyncEngine>;
  userId: string;
  email: string;
  password: string;
  statusStore: ReturnType<typeof createSyncStatusStore>;
  transport: SyncTransport;
  setOffline: (offline: boolean) => void;
  dropNextApplyResponse: () => void;
};

export type HouseholdSetup = {
  husband: Device;
  wife: Device;
  outsider: Device;
  householdId: string;
  admin: SupabaseClient;
  cleanup: () => Promise<void>;
};

export type HouseholdSetupWithoutOutsider = Omit<HouseholdSetup, 'outsider'>;

function stripSurroundingQuotes(raw: string): string {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function parseEnvFile(filePath: string): Record<string, string> {
  if (!existsSync(filePath)) {
    return {};
  }

  const vars: Record<string, string> = {};
  const content = readFileSync(filePath, 'utf8');

  for (const rawLine of content.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) {
      continue;
    }

    const line = trimmed.startsWith('export ')
      ? trimmed.slice('export '.length).trim()
      : trimmed;
    const eqIndex = line.indexOf('=');
    if (eqIndex <= 0) {
      continue;
    }

    const key = line.slice(0, eqIndex).trim();
    const value = stripSurroundingQuotes(line.slice(eqIndex + 1));
    if (key.length > 0 && value.length > 0) {
      vars[key] = value;
    }
  }

  return vars;
}

function resolveEnvValue(
  keys: readonly string[],
  fileVars: Record<string, string>,
): string | undefined {
  for (const key of keys) {
    const fileVal = fileVars[key];
    if (fileVal && fileVal.length > 0) {
      return fileVal;
    }
  }
  for (const key of keys) {
    const envVal = process.env[key];
    if (envVal && envVal.trim().length > 0) {
      return stripSurroundingQuotes(envVal);
    }
  }
  return undefined;
}

export function loadLocalSupabaseEnv(): LocalSupabaseEnv {
  const envPath = path.resolve(process.cwd(), '.env.test.local');
  const fileVars = parseEnvFile(envPath);

  const supabaseUrl = resolveEnvValue(['SUPABASE_URL', 'API_URL'], fileVars);
  const supabaseAnonKey = resolveEnvValue(
    ['SUPABASE_ANON_KEY', 'ANON_KEY'],
    fileVars,
  );
  const serviceRoleKey = resolveEnvValue(
    ['SUPABASE_SERVICE_ROLE_KEY', 'SERVICE_ROLE_KEY'],
    fileVars,
  );

  const missing: string[] = [];
  if (!supabaseUrl) {
    missing.push('SUPABASE_URL / API_URL');
  }
  if (!supabaseAnonKey) {
    missing.push('SUPABASE_ANON_KEY / ANON_KEY');
  }
  if (!serviceRoleKey) {
    missing.push('SUPABASE_SERVICE_ROLE_KEY / SERVICE_ROLE_KEY');
  }

  if (missing.length > 0) {
    throw new Error(
      `Missing local Supabase environment value(s): ${missing.join(', ')}. Generate .env.test.local via "npx supabase status -o env > .env.test.local" or set process.env.`,
    );
  }

  return {
    supabaseUrl: supabaseUrl!,
    supabaseAnonKey: supabaseAnonKey!,
    serviceRoleKey: serviceRoleKey!,
  };
}

export function createAdminClient(): SupabaseClient {
  const { supabaseUrl, serviceRoleKey } = loadLocalSupabaseEnv();
  return createClient(supabaseUrl, serviceRoleKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
}

export async function invokeManageMembers(
  accessToken: string | null,
  body: unknown,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const { supabaseUrl, supabaseAnonKey } = loadLocalSupabaseEnv();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    apikey: supabaseAnonKey,
  };
  if (accessToken !== null) {
    headers.Authorization = `Bearer ${accessToken}`;
  }

  const response = await fetch(`${supabaseUrl}/functions/v1/manage-members`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });

  const text = await response.text();
  let parsed: Record<string, unknown> = {};
  if (text.length > 0) {
    try {
      const json: unknown = JSON.parse(text);
      if (typeof json === 'object' && json !== null && !Array.isArray(json)) {
        parsed = json as Record<string, unknown>;
      } else {
        parsed = { raw: json };
      }
    } catch {
      parsed = { raw: text };
    }
  }

  return {
    status: response.status,
    body: parsed,
  };
}

export async function createTestUser(
  adminClient: SupabaseClient,
  email: string,
  password: string,
): Promise<TestUser> {
  const { data, error } = await adminClient.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
  });

  if (error || !data.user) {
    throw new Error(
      `Failed to create test user "${email}": ${error?.message ?? 'missing user'}`,
    );
  }

  return {
    id: data.user.id,
    email: data.user.email ?? email,
    password,
  };
}

function createControllableTransport(base: SyncTransport): {
  transport: SyncTransport;
  setOffline: (offline: boolean) => void;
  dropNextApplyResponse: () => void;
} {
  let offline = false;
  let dropNextApply = false;

  const transport: SyncTransport = {
    async applyChanges(table, rows) {
      if (offline) {
        throw new SyncError('NETWORK', 'Simulated offline transport');
      }

      const shouldDrop = dropNextApply;
      if (shouldDrop) {
        dropNextApply = false;
        await base.applyChanges(table, rows);
        throw new SyncError('NETWORK', 'Simulated dropped apply_changes response');
      }

      return base.applyChanges(table, rows);
    },

    async fetchChanges(table, afterSeq, limit) {
      if (offline) {
        throw new SyncError('NETWORK', 'Simulated offline transport');
      }
      return base.fetchChanges(table, afterSeq, limit);
    },
  };

  return {
    transport,
    setOffline(nextOffline: boolean) {
      offline = nextOffline;
    },
    dropNextApplyResponse() {
      dropNextApply = true;
    },
  };
}

export async function createDeviceForUser(
  user: TestUser,
  label = 'device',
): Promise<Device> {
  const { supabaseUrl, supabaseAnonKey } = loadLocalSupabaseEnv();
  const client = createClient(supabaseUrl, supabaseAnonKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });

  const { data, error } = await client.auth.signInWithPassword({
    email: user.email,
    password: user.password,
  });

  if (error || !data.session) {
    throw new Error(
      `Failed to sign in test user "${user.email}": ${error?.message ?? 'no session'}`,
    );
  }

  const db = createDatabase(`keuangan-int-${label}-${crypto.randomUUID()}`);
  const statusStore = createSyncStatusStore();
  const controllable = createControllableTransport(createSupabaseTransport(client));
  const engine = createSyncEngine({
    db,
    transport: controllable.transport,
    statusStore,
  });

  return {
    client,
    db,
    engine,
    userId: user.id,
    email: user.email,
    password: user.password,
    statusStore,
    transport: controllable.transport,
    setOffline: controllable.setOffline,
    dropNextApplyResponse: controllable.dropNextApplyResponse,
  };
}

export async function disposeDevice(device: Device): Promise<void> {
  device.engine.stop();
  device.db.close();
  await device.db.delete();
}

export async function setupHousehold(): Promise<HouseholdSetup>;
export async function setupHousehold(options: {
  withOutsider: false;
}): Promise<HouseholdSetupWithoutOutsider>;
export async function setupHousehold(options?: {
  withOutsider?: boolean;
}): Promise<HouseholdSetup>;
export async function setupHousehold(
  options: { withOutsider?: boolean } = {},
): Promise<HouseholdSetup | HouseholdSetupWithoutOutsider> {
  const withOutsider = options.withOutsider ?? true;
  const admin = createAdminClient();
  const suffix = crypto.randomUUID().slice(0, 8);
  const password = `TestPass-${suffix}!`;

  const createdUserIds: string[] = [];
  const createdDevices: Device[] = [];
  let householdId: string | null = null;

  const cleanup = async (): Promise<void> => {
    await Promise.allSettled(createdDevices.map((device) => disposeDevice(device)));

    if (householdId) {
      await admin.from('households').delete().eq('id', householdId);
    }

    await Promise.allSettled(
      createdUserIds.map((userId) => admin.auth.admin.deleteUser(userId)),
    );
  };

  try {
    const husbandUser = await createTestUser(
      admin,
      `husband-${suffix}@example.com`,
      password,
    );
    createdUserIds.push(husbandUser.id);

    const wifeUser = await createTestUser(
      admin,
      `wife-${suffix}@example.com`,
      password,
    );
    createdUserIds.push(wifeUser.id);

    let outsiderUser: TestUser | null = null;
    if (withOutsider) {
      outsiderUser = await createTestUser(
        admin,
        `outsider-${suffix}@example.com`,
        password,
      );
      createdUserIds.push(outsiderUser.id);
    }

    const husband = await createDeviceForUser(husbandUser, 'husband');
    createdDevices.push(husband);

    const wife = await createDeviceForUser(wifeUser, 'wife');
    createdDevices.push(wife);

    const outsider = outsiderUser
      ? await createDeviceForUser(outsiderUser, 'outsider')
      : undefined;
    if (outsider) {
      createdDevices.push(outsider);
    }

    householdId = await createHousehold(
      `Keluarga ${suffix}`,
      'Suami',
      husband.client,
    );

    const { error: addWifeError } = await husband.client.rpc('add_member', {
      p_household_id: householdId,
      p_email: wife.email,
      p_display_name: 'Istri',
    });
    if (addWifeError) {
      throw new Error(
        `Failed to add wife to household: ${addWifeError.message}`,
      );
    }

    if (outsider) {
      return {
        husband,
        wife,
        outsider,
        householdId,
        admin,
        cleanup,
      };
    }

    return {
      husband,
      wife,
      householdId,
      admin,
      cleanup,
    };
  } catch (err) {
    await cleanup();
    throw err;
  }
}
