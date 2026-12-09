import type { SupabaseClient } from '@supabase/supabase-js';
import { getAppDatabase } from '../auth/session';
import type { AppDatabase } from '../db/database';
import { getSupabase } from '../lib/supabase';

export type HouseholdRole = 'admin' | 'member';

export type IncomeKind = 'fixed' | 'irregular';

export type HouseholdSettings = {
  setupDone: boolean;
  savePct: number;
  windfallPct: number;
  periodMode: 'payday' | 'start_day';
  leftoverAction: 'save' | 'keep';
};

export const DEFAULT_HOUSEHOLD_SETTINGS: HouseholdSettings = {
  setupDone: false,
  savePct: 20,
  windfallPct: 50,
  periodMode: 'payday',
  leftoverAction: 'save',
};

export type HouseholdMember = {
  userId: string;
  displayName: string;
  role: HouseholdRole;
  incomeKind: IncomeKind;
  monthlyAllowance: bigint | null;
  expectedIncome: bigint | null;
  removedAt?: string | null;
};

export type Household = {
  id: string;
  name: string;
  payday: number;
  timezone: string;
  role: HouseholdRole;
  settings: HouseholdSettings;
  members: HouseholdMember[];
};

export type RemovedHousehold = {
  kind: 'removed';
};

export type LoadHouseholdResult = Household | RemovedHousehold | null;

export function isRemovedHousehold(
  value: LoadHouseholdResult,
): value is RemovedHousehold {
  return value !== null && 'kind' in value && value.kind === 'removed';
}

export function isActiveMember(
  member: Pick<HouseholdMember, 'removedAt'>,
): boolean {
  return (member.removedAt ?? null) === null;
}

export function activeMembers<T extends Pick<HouseholdMember, 'removedAt'>>(
  members: readonly T[],
): T[] {
  return members.filter(isActiveMember);
}

export type HouseholdSupabaseClient = Pick<
  SupabaseClient,
  'auth' | 'from' | 'rpc'
>;

export type HouseholdSetupPatch = {
  payday?: number;
  settings?: Partial<HouseholdSettings>;
};

export type HouseholdMemberRow = {
  user_id: string;
  display_name: string;
  role: string;
  income_kind?: string | null;
  monthly_allowance?: string | number | bigint | null;
  expected_income?: string | number | bigint | null;
  removed_at?: string | null;
};

export type SetMemberIncomeArgs = {
  householdId: string;
  userId: string;
  incomeKind: IncomeKind;
  monthlyAllowance: bigint | null;
  expectedIncome: bigint | null;
};

type MembershipRow = {
  household_id: string;
  role: string;
  removed_at?: string | null;
};

type HouseholdRow = {
  id: string;
  name: string;
  payday: number;
  timezone: string;
  settings?: unknown;
};

type CachedHouseholdMember = {
  userId: string;
  displayName: string;
  role: HouseholdRole;
  incomeKind: IncomeKind;
  // Money fields are stored as decimal strings because IndexedDB structured cloning may drop bigint.
  monthlyAllowance: string | null;
  expectedIncome: string | null;
  removedAt: string | null;
};

type CachedHousehold = {
  id: string;
  name: string;
  payday: number;
  timezone: string;
  role: HouseholdRole;
  settings: HouseholdSettings;
  members: CachedHouseholdMember[];
};

const HOUSEHOLD_META_KEY = 'household';
const AMOUNT_PATTERN = /^-?\d+$/;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function toHouseholdRole(value: string): HouseholdRole {
  return value === 'admin' ? 'admin' : 'member';
}

function toIncomeKind(value: unknown): IncomeKind {
  return value === 'irregular' ? 'irregular' : 'fixed';
}

function parseOptionalAmount(value: unknown): bigint | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value === 'bigint') {
    return value;
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? BigInt(Math.trunc(value)) : null;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return AMOUNT_PATTERN.test(trimmed) ? BigInt(trimmed) : null;
  }
  return null;
}

export function parseHouseholdSettings(raw: unknown): HouseholdSettings {
  if (!isPlainObject(raw)) {
    return { ...DEFAULT_HOUSEHOLD_SETTINGS };
  }
  return {
    setupDone:
      typeof raw.setupDone === 'boolean'
        ? raw.setupDone
        : DEFAULT_HOUSEHOLD_SETTINGS.setupDone,
    savePct:
      typeof raw.savePct === 'number' && Number.isFinite(raw.savePct)
        ? raw.savePct
        : DEFAULT_HOUSEHOLD_SETTINGS.savePct,
    windfallPct:
      typeof raw.windfallPct === 'number' && Number.isFinite(raw.windfallPct)
        ? raw.windfallPct
        : DEFAULT_HOUSEHOLD_SETTINGS.windfallPct,
    periodMode:
      raw.periodMode === 'start_day' || raw.periodMode === 'payday'
        ? raw.periodMode
        : DEFAULT_HOUSEHOLD_SETTINGS.periodMode,
    leftoverAction:
      raw.leftoverAction === 'keep' || raw.leftoverAction === 'save'
        ? raw.leftoverAction
        : DEFAULT_HOUSEHOLD_SETTINGS.leftoverAction,
  };
}

export function mapHouseholdMemberRow(
  row: HouseholdMemberRow,
): HouseholdMember {
  return {
    userId: row.user_id,
    displayName: row.display_name,
    role: toHouseholdRole(row.role),
    incomeKind: toIncomeKind(row.income_kind),
    monthlyAllowance: parseOptionalAmount(row.monthly_allowance),
    expectedIncome: parseOptionalAmount(row.expected_income),
    removedAt: row.removed_at ?? null,
  };
}

function resolveCacheDb(db?: AppDatabase): AppDatabase | null {
  if (db) {
    return db;
  }
  if (typeof indexedDB === 'undefined') {
    return null;
  }
  try {
    return getAppDatabase();
  } catch {
    return null;
  }
}

async function cacheHousehold(
  targetDb: AppDatabase,
  household: Household,
): Promise<void> {
  const value: CachedHousehold = {
    id: household.id,
    name: household.name,
    payday: household.payday,
    timezone: household.timezone,
    role: household.role,
    settings: household.settings,
    members: household.members.map((member) => ({
      userId: member.userId,
      displayName: member.displayName,
      role: member.role,
      incomeKind: member.incomeKind,
      monthlyAllowance:
        member.monthlyAllowance === null
          ? null
          : member.monthlyAllowance.toString(),
      expectedIncome:
        member.expectedIncome === null
          ? null
          : member.expectedIncome.toString(),
      removedAt: member.removedAt ?? null,
    })),
  };

  await targetDb.meta.put({ key: HOUSEHOLD_META_KEY, value });
}

function compactDefinedEntries(
  obj: Partial<HouseholdSettings>,
): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(obj)) {
    if (value !== undefined) {
      result[key] = value;
    }
  }
  return result;
}

async function getCurrentUserId(
  client: HouseholdSupabaseClient,
): Promise<string | null> {
  const sessionRes = await client.auth.getSession();
  const sessionUser = sessionRes.data.session?.user;
  if (sessionUser) {
    return sessionUser.id;
  }
  if (typeof client.auth.getUser === 'function') {
    const userRes = await client.auth.getUser();
    return userRes.data.user?.id ?? null;
  }
  return null;
}

export async function loadHousehold(
  client: HouseholdSupabaseClient = getSupabase(),
  db?: AppDatabase,
): Promise<LoadHouseholdResult> {
  const userId = await getCurrentUserId(client);
  if (!userId) {
    return null;
  }

  const { data: membershipData, error: memberError } = await client
    .from('household_members')
    .select('household_id, role, removed_at')
    .eq('user_id', userId)
    .maybeSingle();

  if (memberError) {
    throw new Error(memberError.message);
  }
  const membership = membershipData as MembershipRow | null;
  if (!membership) {
    return null;
  }
  if (membership.removed_at !== null && membership.removed_at !== undefined) {
    return { kind: 'removed' };
  }

  const [householdRes, membersRes] = await Promise.all([
    client
      .from('households')
      .select('id, name, payday, timezone, settings')
      .eq('id', membership.household_id)
      .single(),
    client
      .from('household_members')
      .select(
        'user_id, display_name, role, income_kind, monthly_allowance, expected_income, removed_at',
      )
      .eq('household_id', membership.household_id),
  ]);

  if (householdRes.error) {
    throw new Error(householdRes.error.message);
  }
  const householdRow = householdRes.data as HouseholdRow | null;
  if (!householdRow) {
    return null;
  }
  if (membersRes.error) {
    throw new Error(membersRes.error.message);
  }

  const memberRows = Array.isArray(membersRes.data)
    ? (membersRes.data as HouseholdMemberRow[])
    : [];
  const household: Household = {
    id: householdRow.id,
    name: householdRow.name,
    payday: householdRow.payday,
    timezone: householdRow.timezone,
    role: toHouseholdRole(membership.role),
    settings: parseHouseholdSettings(householdRow.settings),
    members: memberRows.map(mapHouseholdMemberRow),
  };

  const targetDb = resolveCacheDb(db);
  if (targetDb) {
    try {
      await cacheHousehold(targetDb, household);
    } catch {
      // Offline caching is best-effort so IndexedDB limits do not break online login.
    }
  }

  return household;
}

export async function loadCachedHousehold(
  db: AppDatabase,
): Promise<Household | null> {
  try {
    const row = await db.meta.get(HOUSEHOLD_META_KEY);
    if (!row || !isPlainObject(row.value)) {
      return null;
    }

    const raw = row.value;
    if (
      typeof raw.id !== 'string' ||
      raw.id.length === 0 ||
      typeof raw.name !== 'string' ||
      typeof raw.payday !== 'number' ||
      !Number.isFinite(raw.payday) ||
      typeof raw.timezone !== 'string' ||
      (raw.role !== 'admin' && raw.role !== 'member') ||
      !Array.isArray(raw.members)
    ) {
      return null;
    }

    const members: HouseholdMember[] = [];
    for (const item of raw.members) {
      if (
        !isPlainObject(item) ||
        typeof item.userId !== 'string' ||
        typeof item.displayName !== 'string'
      ) {
        return null;
      }
      members.push({
        userId: item.userId,
        displayName: item.displayName,
        role: toHouseholdRole(typeof item.role === 'string' ? item.role : 'member'),
        incomeKind: toIncomeKind(item.incomeKind),
        monthlyAllowance: parseOptionalAmount(item.monthlyAllowance),
        expectedIncome: parseOptionalAmount(item.expectedIncome),
        removedAt: typeof item.removedAt === 'string' ? item.removedAt : null,
      });
    }

    return {
      id: raw.id,
      name: raw.name,
      payday: raw.payday,
      timezone: raw.timezone,
      role: raw.role,
      settings: parseHouseholdSettings(raw.settings),
      members,
    };
  } catch {
    return null;
  }
}

export async function updateHouseholdSetup(
  client: HouseholdSupabaseClient,
  householdId: string,
  patch: HouseholdSetupPatch,
  db?: AppDatabase,
): Promise<void> {
  if (patch.payday === undefined && patch.settings === undefined) {
    return;
  }

  let mergedSettings: Record<string, unknown> | undefined;
  if (patch.settings !== undefined) {
    const { data, error: readError } = await client
      .from('households')
      .select('settings')
      .eq('id', householdId)
      .single();

    if (readError) {
      throw new Error(readError.message);
    }

    const row = isPlainObject(data) ? data : null;
    const currentSettings =
      row && isPlainObject(row.settings) ? row.settings : {};
    mergedSettings = {
      ...currentSettings,
      ...compactDefinedEntries(patch.settings),
    };
  }

  const updatePayload: { payday?: number; settings?: Record<string, unknown> } =
    {};
  if (patch.payday !== undefined) {
    updatePayload.payday = patch.payday;
  }
  if (mergedSettings !== undefined) {
    updatePayload.settings = mergedSettings;
  }

  const { error: updateError } = await client
    .from('households')
    .update(updatePayload)
    .eq('id', householdId);

  if (updateError) {
    throw new Error(updateError.message);
  }

  const targetDb = resolveCacheDb(db);
  if (targetDb) {
    try {
      const cached = await loadCachedHousehold(targetDb);
      if (cached && cached.id === householdId) {
        const updatedHousehold: Household = {
          ...cached,
          payday: patch.payday ?? cached.payday,
          settings:
            mergedSettings !== undefined
              ? parseHouseholdSettings({
                  ...cached.settings,
                  ...mergedSettings,
                })
              : cached.settings,
        };
        await cacheHousehold(targetDb, updatedHousehold);
      }
    } catch {
      // Cache refresh is best-effort after Supabase has persisted the update.
    }
  }
}

export async function createHousehold(
  name: string,
  displayName: string,
  client: HouseholdSupabaseClient = getSupabase(),
): Promise<string> {
  const { data, error } = await client.rpc('create_household', {
    p_name: name,
    p_display_name: displayName,
  });

  if (error) {
    throw new Error(error.message);
  }
  if (typeof data !== 'string' || data.length === 0) {
    throw new Error('Gagal membuat rumah tangga: ID tidak valid.');
  }

  return data;
}

export async function setMemberIncome(
  client: HouseholdSupabaseClient,
  args: SetMemberIncomeArgs,
  db?: AppDatabase,
): Promise<void> {
  const { error } = await client.rpc('set_member_income', {
    p_household_id: args.householdId,
    p_user_id: args.userId,
    p_income_kind: args.incomeKind,
    p_monthly_allowance:
      args.monthlyAllowance !== null ? args.monthlyAllowance.toString() : null,
    p_expected_income:
      args.expectedIncome !== null ? args.expectedIncome.toString() : null,
  });

  if (error) {
    throw new Error(error.message);
  }

  const targetDb = resolveCacheDb(db);
  if (targetDb) {
    try {
      const cached = await loadCachedHousehold(targetDb);
      if (cached && cached.id === args.householdId) {
        const updatedMembers = cached.members.map((member) =>
          member.userId === args.userId
            ? {
                ...member,
                incomeKind: args.incomeKind,
                monthlyAllowance: args.monthlyAllowance,
                expectedIncome: args.expectedIncome,
              }
            : member,
        );
        await cacheHousehold(targetDb, {
          ...cached,
          members: updatedMembers,
        });
      }
    } catch {
      // Cache refresh is best-effort after Supabase has persisted the update.
    }
  }
}
