import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createHousehold } from '../../src/household/household';
import {
  createAdminClient,
  createDeviceForUser,
  createTestUser,
  disposeDevice,
  invokeManageMembers,
  loadLocalSupabaseEnv,
  setupHousehold,
  type Device,
  type HouseholdSetupWithoutOutsider,
} from '../helpers/local-supabase';

function createAnonClient(): SupabaseClient {
  const { supabaseUrl, supabaseAnonKey } = loadLocalSupabaseEnv();
  return createClient(supabaseUrl, supabaseAnonKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
}

async function getAccessToken(client: SupabaseClient): Promise<string> {
  const { data, error } = await client.auth.getSession();
  if (error || !data.session?.access_token) {
    throw new Error(
      `Missing access token for test session: ${error?.message ?? 'no session'}`,
    );
  }
  return data.session.access_token;
}

async function signInWithFreshClient(email: string, password: string) {
  const client = createAnonClient();
  return client.auth.signInWithPassword({ email, password });
}

async function listAllAuthEmails(admin: SupabaseClient): Promise<string[]> {
  const emails: string[] = [];
  let page = 1;
  const perPage = 200;

  while (true) {
    const { data, error } = await admin.auth.admin.listUsers({
      page,
      perPage,
    });
    if (error) {
      throw new Error(`Failed to list auth users: ${error.message}`);
    }
    const users = data.users ?? [];
    for (const user of users) {
      if (user.email) {
        emails.push(user.email.toLowerCase());
      }
    }
    if (users.length < perPage) {
      break;
    }
    page += 1;
  }

  return emails;
}

describe('manage-members edge function integration against local Supabase', () => {
  // Share one clean household across scenarios to stay well below GoTrue's local sign-in rate limit.
  let shared: HouseholdSetupWithoutOutsider;
  const extraDevices: Device[] = [];
  const extraHouseholdIds: string[] = [];
  const extraUserIds: string[] = [];

  beforeAll(async () => {
    shared = await setupHousehold({ withOutsider: false });
  });

  afterAll(async () => {
    await Promise.allSettled(extraDevices.map((device) => disposeDevice(device)));

    const admin = shared?.admin ?? createAdminClient();
    for (const householdId of extraHouseholdIds) {
      await admin.from('households').delete().eq('id', householdId);
    }

    if (shared) {
      await shared.cleanup();
    }

    await Promise.allSettled(
      extraUserIds.map((userId) => admin.auth.admin.deleteUser(userId)),
    );
  });

  test('admin creates new member -> 200, member signs in, household_members role=member, and audit_log member_added without password', async () => {
    const suffix = crypto.randomUUID().slice(0, 8);
    const email = `baru-${suffix}@contoh.test`;
    const password = `MemberPass-${suffix}!`;
    const displayName = 'Anggota Baru';
    const husbandToken = await getAccessToken(shared.husband.client);

    const res = await invokeManageMembers(husbandToken, {
      action: 'create_member',
      householdId: shared.householdId,
      email,
      displayName,
      password,
    });

    if (typeof res.body.userId === 'string') {
      extraUserIds.push(res.body.userId);
    }

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      ok: true,
      userId: expect.any(String),
    });

    const createdUserId = res.body.userId as string;

    const signInRes = await signInWithFreshClient(email, password);
    expect(signInRes.error).toBeNull();
    expect(signInRes.data.session).not.toBeNull();
    expect(signInRes.data.user?.id).toBe(createdUserId);

    const { data: memberRow, error: memberErr } = await shared.husband.client
      .from('household_members')
      .select('household_id, user_id, role, display_name')
      .eq('household_id', shared.householdId)
      .eq('user_id', createdUserId)
      .single();

    expect(memberErr).toBeNull();
    expect(memberRow).toEqual({
      household_id: shared.householdId,
      user_id: createdUserId,
      role: 'member',
      display_name: displayName,
    });

    const { data: auditRows, error: auditErr } = await shared.husband.client
      .from('audit_log')
      .select('*')
      .eq('household_id', shared.householdId)
      .eq('table_name', 'household_members')
      .eq('row_id', createdUserId)
      .eq('action', 'member_added');

    expect(auditErr).toBeNull();
    expect(auditRows).toHaveLength(1);

    const auditRow = auditRows![0]!;
    expect(auditRow.changed_by).toBe(shared.husband.userId);
    expect(auditRow.old_data).toBeNull();
    expect(auditRow.new_data).toEqual({ display_name: displayName });

    const serializedAudit = JSON.stringify(auditRow);
    expect(serializedAudit).not.toContain(password);
    expect(serializedAudit.toLowerCase()).not.toContain('password');
  });

  test('regular member calls create_member -> 403 NOT_ADMIN and auth user is not created (Fokus tinjauan 1)', async () => {
    const suffix = crypto.randomUUID().slice(0, 8);
    const attemptedEmail = `ditolak-${suffix}@contoh.test`;
    const wifeToken = await getAccessToken(shared.wife.client);

    const res = await invokeManageMembers(wifeToken, {
      action: 'create_member',
      householdId: shared.householdId,
      email: attemptedEmail,
      displayName: 'Tidak Boleh',
      password: `RejectedPass-${suffix}!`,
    });

    expect(res.status).toBe(403);
    expect(res.body).toEqual({ ok: false, code: 'NOT_ADMIN' });

    const emails = await listAllAuthEmails(shared.admin);
    expect(emails).not.toContain(attemptedEmail.toLowerCase());
  });

  test('admin of household A calls reset_password for member of household B -> 403 NOT_IN_HOUSEHOLD and old password still works (Fokus tinjauan 2)', async () => {
    const suffix = crypto.randomUUID().slice(0, 8);
    const adminBPassword = `AdminB-${suffix}!`;
    const memberBOldPassword = `MemberB-${suffix}!`;

    const adminBUser = await createTestUser(
      shared.admin,
      `admin-b-${suffix}@contoh.test`,
      adminBPassword,
    );
    extraUserIds.push(adminBUser.id);

    const memberBUser = await createTestUser(
      shared.admin,
      `member-b-${suffix}@contoh.test`,
      memberBOldPassword,
    );
    extraUserIds.push(memberBUser.id);

    const adminBDevice = await createDeviceForUser(adminBUser, `admin-b-${suffix}`);
    extraDevices.push(adminBDevice);

    const householdBId = await createHousehold(
      `Keluarga B ${suffix}`,
      'Admin B',
      adminBDevice.client,
    );
    extraHouseholdIds.push(householdBId);

    const { error: addBError } = await adminBDevice.client.rpc('add_member', {
      p_household_id: householdBId,
      p_email: memberBUser.email,
      p_display_name: 'Anggota B',
    });
    expect(addBError).toBeNull();

    const husbandToken = await getAccessToken(shared.husband.client);
    const res = await invokeManageMembers(husbandToken, {
      action: 'reset_password',
      householdId: shared.householdId,
      userId: memberBUser.id,
      password: `HijackPass-${suffix}!`,
    });

    expect(res.status).toBe(403);
    expect(res.body).toEqual({ ok: false, code: 'NOT_IN_HOUSEHOLD' });

    const signInRes = await signInWithFreshClient(
      memberBUser.email,
      memberBOldPassword,
    );
    expect(signInRes.error).toBeNull();
    expect(signInRes.data.session).not.toBeNull();
    expect(signInRes.data.user?.id).toBe(memberBUser.id);
  });

  test('admin calls create_member with already registered email -> 409 EMAIL_TAKEN (Fokus tinjauan 3)', async () => {
    const suffix = crypto.randomUUID().slice(0, 8);
    const husbandToken = await getAccessToken(shared.husband.client);

    const res = await invokeManageMembers(husbandToken, {
      action: 'create_member',
      householdId: shared.householdId,
      email: shared.wife.email,
      displayName: 'Duplikat',
      password: `DupPass-${suffix}!`,
    });

    expect(res.status).toBe(409);
    expect(res.body).toEqual({ ok: false, code: 'EMAIL_TAKEN' });
  });

  test('admin resets password for household member -> 200, old password fails, new password succeeds, and audit_log password_reset has no passwords', async () => {
    const suffix = crypto.randomUUID().slice(0, 8);
    const oldPassword = shared.wife.password;
    const newPassword = `WifeReset-${suffix}!`;
    const husbandToken = await getAccessToken(shared.husband.client);

    const res = await invokeManageMembers(husbandToken, {
      action: 'reset_password',
      householdId: shared.householdId,
      userId: shared.wife.userId,
      password: newPassword,
    });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });

    const oldSignIn = await signInWithFreshClient(shared.wife.email, oldPassword);
    expect(oldSignIn.error).not.toBeNull();
    expect(oldSignIn.data.session).toBeNull();

    const newSignIn = await signInWithFreshClient(shared.wife.email, newPassword);
    expect(newSignIn.error).toBeNull();
    expect(newSignIn.data.session).not.toBeNull();
    expect(newSignIn.data.user?.id).toBe(shared.wife.userId);

    const { data: auditRows, error: auditErr } = await shared.husband.client
      .from('audit_log')
      .select('*')
      .eq('household_id', shared.householdId)
      .eq('table_name', 'household_members')
      .eq('row_id', shared.wife.userId)
      .eq('action', 'password_reset');

    expect(auditErr).toBeNull();
    expect(auditRows).toHaveLength(1);

    const auditRow = auditRows![0]!;
    expect(auditRow.changed_by).toBe(shared.husband.userId);
    expect(auditRow.old_data).toBeNull();
    expect(auditRow.new_data).toBeNull();

    const serializedAudit = JSON.stringify(auditRow);
    expect(serializedAudit).not.toContain(oldPassword);
    expect(serializedAudit).not.toContain(newPassword);
  });

  test('missing Authorization header -> 401 UNAUTHENTICATED', async () => {
    const suffix = crypto.randomUUID().slice(0, 8);
    const res = await invokeManageMembers(null, {
      action: 'create_member',
      householdId: shared.householdId,
      email: `noauth-${suffix}@contoh.test`,
      displayName: 'Tanpa Token',
      password: `NoAuthPass-${suffix}!`,
    });

    expect(res.status).toBe(401);
    expect(res.body).toEqual({ ok: false, code: 'UNAUTHENTICATED' });
  });
});
