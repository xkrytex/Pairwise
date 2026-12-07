import type { SupabaseClient } from '@supabase/supabase-js';
import { getSupabase } from '../lib/supabase';

export type HouseholdRole = 'admin' | 'member';

export type HouseholdMember = {
  userId: string;
  displayName: string;
  role: HouseholdRole;
};

export type Household = {
  id: string;
  name: string;
  payday: number;
  timezone: string;
  role: HouseholdRole;
  members: HouseholdMember[];
};

export type HouseholdSupabaseClient = Pick<
  SupabaseClient,
  'auth' | 'from' | 'rpc'
>;

type MembershipRow = {
  household_id: string;
  role: string;
};

type HouseholdRow = {
  id: string;
  name: string;
  payday: number;
  timezone: string;
};

type MemberListRow = {
  user_id: string;
  display_name: string;
  role: string;
};

function toHouseholdRole(value: string): HouseholdRole {
  return value === 'admin' ? 'admin' : 'member';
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
): Promise<Household | null> {
  const userId = await getCurrentUserId(client);
  if (!userId) {
    return null;
  }

  const { data: membershipData, error: memberError } = await client
    .from('household_members')
    .select('household_id, role')
    .eq('user_id', userId)
    .maybeSingle();

  if (memberError) {
    throw new Error(memberError.message);
  }
  const membership = membershipData as MembershipRow | null;
  if (!membership) {
    return null;
  }

  const [householdRes, membersRes] = await Promise.all([
    client
      .from('households')
      .select('id, name, payday, timezone')
      .eq('id', membership.household_id)
      .single(),
    client
      .from('household_members')
      .select('user_id, display_name, role')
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
    ? (membersRes.data as MemberListRow[])
    : [];
  const members: HouseholdMember[] = memberRows.map((row) => ({
    userId: row.user_id,
    displayName: row.display_name,
    role: toHouseholdRole(row.role),
  }));

  return {
    id: householdRow.id,
    name: householdRow.name,
    payday: householdRow.payday,
    timezone: householdRow.timezone,
    role: toHouseholdRole(membership.role),
    members,
  };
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
