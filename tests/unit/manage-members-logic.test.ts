import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  handleManageMembers,
  type ManageMembersDeps,
} from '../../supabase/functions/manage-members/logic';

const CALLER_ID = '11111111-1111-4111-8111-111111111111';
const HOUSEHOLD_ID = '22222222-2222-4222-8222-222222222222';
const CREATED_USER_ID = '33333333-3333-4333-8333-333333333333';
const TARGET_USER_ID = '44444444-4444-4444-8444-444444444444';

function createDeps(overrides: Partial<ManageMembersDeps> = {}) {
  const deps: ManageMembersDeps = {
    callerId: CALLER_ID,
    isAdmin: vi.fn().mockResolvedValue(true),
    isMember: vi.fn().mockResolvedValue(true),
    createAuthUser: vi.fn().mockResolvedValue({ userId: CREATED_USER_ID }),
    deleteAuthUser: vi.fn().mockResolvedValue(undefined),
    addMember: vi.fn().mockResolvedValue({ ok: true }),
    updatePassword: vi.fn().mockResolvedValue({ ok: true }),
    removeMember: vi.fn().mockResolvedValue({ ok: true }),
    banAuthUser: vi.fn().mockResolvedValue(undefined),
    writeAudit: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };

  return deps;
}

function expectNoDependencyCalls(deps: ManageMembersDeps): void {
  expect(deps.isAdmin).not.toHaveBeenCalled();
  expect(deps.isMember).not.toHaveBeenCalled();
  expect(deps.createAuthUser).not.toHaveBeenCalled();
  expect(deps.deleteAuthUser).not.toHaveBeenCalled();
  expect(deps.addMember).not.toHaveBeenCalled();
  expect(deps.updatePassword).not.toHaveBeenCalled();
  expect(deps.removeMember).not.toHaveBeenCalled();
  expect(deps.banAuthUser).not.toHaveBeenCalled();
  expect(deps.writeAudit).not.toHaveBeenCalled();
}

describe('handleManageMembers', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  test('create_member succeeds with normalized email, trimmed displayName, and member_added audit', async () => {
    const deps = createDeps();
    const secretPassword = 'SecretPassword123!';

    const result = await handleManageMembers(
      {
        action: 'create_member',
        householdId: HOUSEHOLD_ID,
        email: '  Baru@Contoh.Test  ',
        displayName: '  Istri  ',
        password: secretPassword,
      },
      deps,
    );

    expect(result).toEqual({
      status: 200,
      body: { ok: true, userId: CREATED_USER_ID },
    });
    expect(deps.isAdmin).toHaveBeenCalledTimes(1);
    expect(deps.isAdmin).toHaveBeenCalledWith(HOUSEHOLD_ID);
    expect(deps.createAuthUser).toHaveBeenCalledTimes(1);
    expect(deps.createAuthUser).toHaveBeenCalledWith(
      'baru@contoh.test',
      secretPassword,
    );
    expect(deps.addMember).toHaveBeenCalledTimes(1);
    expect(deps.addMember).toHaveBeenCalledWith(
      HOUSEHOLD_ID,
      'baru@contoh.test',
      'Istri',
    );
    expect(deps.deleteAuthUser).not.toHaveBeenCalled();
    expect(deps.writeAudit).toHaveBeenCalledTimes(1);
    expect(deps.writeAudit).toHaveBeenCalledWith({
      householdId: HOUSEHOLD_ID,
      action: 'member_added',
      userId: CREATED_USER_ID,
      displayName: 'Istri',
    });

    const writeAuditMock = vi.mocked(deps.writeAudit);
    const addMemberMock = vi.mocked(deps.addMember);
    expect(JSON.stringify(writeAuditMock.mock.calls)).not.toContain(
      secretPassword,
    );
    expect(JSON.stringify(addMemberMock.mock.calls)).not.toContain(
      secretPassword,
    );
    expect(JSON.stringify(result)).not.toContain(secretPassword);
  });

  test('returns 401 UNAUTHENTICATED when callerId is empty', async () => {
    const deps = createDeps({ callerId: '   ' });

    const result = await handleManageMembers(
      {
        action: 'create_member',
        householdId: HOUSEHOLD_ID,
        email: 'baru@contoh.test',
        displayName: 'Istri',
        password: 'Password123',
      },
      deps,
    );

    expect(result).toEqual({
      status: 401,
      body: { ok: false, code: 'UNAUTHENTICATED' },
    });
    expectNoDependencyCalls(deps);
  });

  test('returns 403 NOT_ADMIN and skips createAuthUser when caller is not admin on create_member', async () => {
    const deps = createDeps({
      isAdmin: vi.fn().mockResolvedValue(false),
    });

    const result = await handleManageMembers(
      {
        action: 'create_member',
        householdId: HOUSEHOLD_ID,
        email: 'baru@contoh.test',
        displayName: 'Istri',
        password: 'Password123',
      },
      deps,
    );

    expect(result).toEqual({
      status: 403,
      body: { ok: false, code: 'NOT_ADMIN' },
    });
    expect(deps.isAdmin).toHaveBeenCalledWith(HOUSEHOLD_ID);
    expect(deps.createAuthUser).not.toHaveBeenCalled();
    expect(deps.addMember).not.toHaveBeenCalled();
    expect(deps.deleteAuthUser).not.toHaveBeenCalled();
    expect(deps.writeAudit).not.toHaveBeenCalled();
  });

  test('returns 403 NOT_ADMIN and skips isMember/updatePassword when caller is not admin on reset_password', async () => {
    const deps = createDeps({
      isAdmin: vi.fn().mockResolvedValue(false),
    });

    const result = await handleManageMembers(
      {
        action: 'reset_password',
        householdId: HOUSEHOLD_ID,
        userId: TARGET_USER_ID,
        password: 'Password123',
      },
      deps,
    );

    expect(result).toEqual({
      status: 403,
      body: { ok: false, code: 'NOT_ADMIN' },
    });
    expect(deps.isAdmin).toHaveBeenCalledWith(HOUSEHOLD_ID);
    expect(deps.isMember).not.toHaveBeenCalled();
    expect(deps.updatePassword).not.toHaveBeenCalled();
    expect(deps.writeAudit).not.toHaveBeenCalled();
  });

  test.each([
    [
      'create_member',
      {
        action: 'create_member',
        householdId: HOUSEHOLD_ID,
        email: 'baru@contoh.test',
        displayName: 'Istri',
        password: '1234567',
      },
    ],
    [
      'reset_password',
      {
        action: 'reset_password',
        householdId: HOUSEHOLD_ID,
        userId: TARGET_USER_ID,
        password: '1234567',
      },
    ],
  ])(
    'returns 400 WEAK_PASSWORD for 7-character password on %s without calling dependencies',
    async (_label, payload) => {
      const deps = createDeps();

      const result = await handleManageMembers(payload, deps);

      expect(result).toEqual({
        status: 400,
        body: { ok: false, code: 'WEAK_PASSWORD' },
      });
      expectNoDependencyCalls(deps);
    },
  );

  test('accepts exactly 8-character password on create_member', async () => {
    const deps = createDeps();

    const result = await handleManageMembers(
      {
        action: 'create_member',
        householdId: HOUSEHOLD_ID,
        email: 'baru@contoh.test',
        displayName: 'Istri',
        password: '12345678',
      },
      deps,
    );

    expect(result).toEqual({
      status: 200,
      body: { ok: true, userId: CREATED_USER_ID },
    });
  });

  test.each<[string, unknown]>([
    ['null body', null],
    ['undefined body', undefined],
    ['string body', 'create_member'],
    ['array body', []],
    ['unknown action', { action: 'delete_member', householdId: HOUSEHOLD_ID }],
    [
      'remove_member missing userId',
      { action: 'remove_member', householdId: HOUSEHOLD_ID },
    ],
    [
      'remove_member non-UUID userId',
      { action: 'remove_member', householdId: HOUSEHOLD_ID, userId: 'bad-id' },
    ],
    [
      'non-UUID householdId',
      {
        action: 'create_member',
        householdId: 'not-a-uuid',
        email: 'baru@contoh.test',
        displayName: 'Istri',
        password: 'Password123',
      },
    ],
    [
      'email without @',
      {
        action: 'create_member',
        householdId: HOUSEHOLD_ID,
        email: 'invalid-email',
        displayName: 'Istri',
        password: 'Password123',
      },
    ],
    [
      'email without domain dot',
      {
        action: 'create_member',
        householdId: HOUSEHOLD_ID,
        email: 'user@localhost',
        displayName: 'Istri',
        password: 'Password123',
      },
    ],
    [
      'email without local part',
      {
        action: 'create_member',
        householdId: HOUSEHOLD_ID,
        email: '@contoh.test',
        displayName: 'Istri',
        password: 'Password123',
      },
    ],
    [
      'displayName empty after trim',
      {
        action: 'create_member',
        householdId: HOUSEHOLD_ID,
        email: 'baru@contoh.test',
        displayName: '   \t  ',
        password: 'Password123',
      },
    ],
    [
      'displayName over 100 chars',
      {
        action: 'create_member',
        householdId: HOUSEHOLD_ID,
        email: 'baru@contoh.test',
        displayName: 'a'.repeat(101),
        password: 'Password123',
      },
    ],
    [
      'non-string password on create_member',
      {
        action: 'create_member',
        householdId: HOUSEHOLD_ID,
        email: 'baru@contoh.test',
        displayName: 'Istri',
        password: 12345678,
      },
    ],
    [
      'non-UUID userId on reset_password',
      {
        action: 'reset_password',
        householdId: HOUSEHOLD_ID,
        userId: 'bad-user-id',
        password: 'Password123',
      },
    ],
    [
      'missing password on reset_password',
      {
        action: 'reset_password',
        householdId: HOUSEHOLD_ID,
        userId: TARGET_USER_ID,
      },
    ],
  ])('returns 400 BAD_REQUEST for %s without calling dependencies', async (_label, payload) => {
    const deps = createDeps();

    const result = await handleManageMembers(payload, deps);

    expect(result).toEqual({
      status: 400,
      body: { ok: false, code: 'BAD_REQUEST' },
    });
    expectNoDependencyCalls(deps);
  });

  test('returns 409 EMAIL_TAKEN and does not call addMember when createAuthUser reports EMAIL_TAKEN', async () => {
    const deps = createDeps({
      createAuthUser: vi.fn().mockResolvedValue({ error: 'EMAIL_TAKEN' }),
    });

    const result = await handleManageMembers(
      {
        action: 'create_member',
        householdId: HOUSEHOLD_ID,
        email: 'baru@contoh.test',
        displayName: 'Istri',
        password: 'Password123',
      },
      deps,
    );

    expect(result).toEqual({
      status: 409,
      body: { ok: false, code: 'EMAIL_TAKEN' },
    });
    expect(deps.addMember).not.toHaveBeenCalled();
    expect(deps.deleteAuthUser).not.toHaveBeenCalled();
    expect(deps.writeAudit).not.toHaveBeenCalled();
  });

  test('returns 400 WEAK_PASSWORD when createAuthUser rejects password policy', async () => {
    const deps = createDeps({
      createAuthUser: vi.fn().mockResolvedValue({ error: 'WEAK_PASSWORD' }),
    });

    const result = await handleManageMembers(
      {
        action: 'create_member',
        householdId: HOUSEHOLD_ID,
        email: 'baru@contoh.test',
        displayName: 'Istri',
        password: 'Password123',
      },
      deps,
    );

    expect(result).toEqual({
      status: 400,
      body: { ok: false, code: 'WEAK_PASSWORD' },
    });
    expect(deps.addMember).not.toHaveBeenCalled();
  });

  test('rolls back auth user and returns 500 INTERNAL when addMember returns ok: false', async () => {
    const deps = createDeps({
      addMember: vi.fn().mockResolvedValue({ ok: false }),
    });

    const result = await handleManageMembers(
      {
        action: 'create_member',
        householdId: HOUSEHOLD_ID,
        email: 'baru@contoh.test',
        displayName: 'Istri',
        password: 'Password123',
      },
      deps,
    );

    expect(result).toEqual({
      status: 500,
      body: { ok: false, code: 'INTERNAL' },
    });
    expect(deps.deleteAuthUser).toHaveBeenCalledTimes(1);
    expect(deps.deleteAuthUser).toHaveBeenCalledWith(CREATED_USER_ID);
    expect(deps.writeAudit).not.toHaveBeenCalled();
  });

  test('rolls back auth user and still returns 500 INTERNAL when addMember throws and deleteAuthUser throws', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const deps = createDeps({
      addMember: vi.fn().mockRejectedValue(new Error('rpc crashed')),
      deleteAuthUser: vi.fn().mockRejectedValue(new Error('cleanup crashed')),
    });

    const result = await handleManageMembers(
      {
        action: 'create_member',
        householdId: HOUSEHOLD_ID,
        email: 'baru@contoh.test',
        displayName: 'Istri',
        password: 'Password123',
      },
      deps,
    );

    expect(result).toEqual({
      status: 500,
      body: { ok: false, code: 'INTERNAL' },
    });
    expect(deps.deleteAuthUser).toHaveBeenCalledWith(CREATED_USER_ID);
    expect(deps.writeAudit).not.toHaveBeenCalled();
    expect(errorSpy).toHaveBeenCalled();
  });

  test('returns 403 NOT_IN_HOUSEHOLD and skips updatePassword when target user is not a member', async () => {
    const deps = createDeps({
      isMember: vi.fn().mockResolvedValue(false),
    });

    const result = await handleManageMembers(
      {
        action: 'reset_password',
        householdId: HOUSEHOLD_ID,
        userId: TARGET_USER_ID,
        password: 'NewPassword123!',
      },
      deps,
    );

    expect(result).toEqual({
      status: 403,
      body: { ok: false, code: 'NOT_IN_HOUSEHOLD' },
    });
    expect(deps.isAdmin).toHaveBeenCalledWith(HOUSEHOLD_ID);
    expect(deps.isMember).toHaveBeenCalledWith(HOUSEHOLD_ID, TARGET_USER_ID);
    expect(deps.updatePassword).not.toHaveBeenCalled();
    expect(deps.writeAudit).not.toHaveBeenCalled();
  });

  test('reset_password succeeds, writes password_reset audit, and never passes password to writeAudit or response', async () => {
    const deps = createDeps();
    const newPassword = 'ResetPassword999!';

    const result = await handleManageMembers(
      {
        action: 'reset_password',
        householdId: HOUSEHOLD_ID,
        userId: TARGET_USER_ID,
        password: newPassword,
      },
      deps,
    );

    expect(result).toEqual({
      status: 200,
      body: { ok: true },
    });
    expect(deps.isAdmin).toHaveBeenCalledWith(HOUSEHOLD_ID);
    expect(deps.isMember).toHaveBeenCalledWith(HOUSEHOLD_ID, TARGET_USER_ID);
    expect(deps.updatePassword).toHaveBeenCalledTimes(1);
    expect(deps.updatePassword).toHaveBeenCalledWith(
      TARGET_USER_ID,
      newPassword,
    );
    expect(deps.writeAudit).toHaveBeenCalledTimes(1);
    expect(deps.writeAudit).toHaveBeenCalledWith({
      householdId: HOUSEHOLD_ID,
      action: 'password_reset',
      userId: TARGET_USER_ID,
    });

    const writeAuditMock = vi.mocked(deps.writeAudit);
    expect(JSON.stringify(writeAuditMock.mock.calls)).not.toContain(
      newPassword,
    );
    expect(JSON.stringify(result)).not.toContain(newPassword);
  });

  test('maps updatePassword errors without writing audit', async () => {
    const weakDeps = createDeps({
      updatePassword: vi.fn().mockResolvedValue({ error: 'WEAK_PASSWORD' }),
    });
    const weakResult = await handleManageMembers(
      {
        action: 'reset_password',
        householdId: HOUSEHOLD_ID,
        userId: TARGET_USER_ID,
        password: 'NewPassword123!',
      },
      weakDeps,
    );
    expect(weakResult).toEqual({
      status: 400,
      body: { ok: false, code: 'WEAK_PASSWORD' },
    });
    expect(weakDeps.writeAudit).not.toHaveBeenCalled();

    const internalDeps = createDeps({
      updatePassword: vi.fn().mockResolvedValue({ error: 'INTERNAL' }),
    });
    const internalResult = await handleManageMembers(
      {
        action: 'reset_password',
        householdId: HOUSEHOLD_ID,
        userId: TARGET_USER_ID,
        password: 'NewPassword123!',
      },
      internalDeps,
    );
    expect(internalResult).toEqual({
      status: 500,
      body: { ok: false, code: 'INTERNAL' },
    });
    expect(internalDeps.writeAudit).not.toHaveBeenCalled();
  });

  test('logs without PII/password and still returns 200 when writeAudit rejects', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const secretPassword = 'TopSecretPassword123!';
    const deps = createDeps({
      writeAudit: vi
        .fn()
        .mockRejectedValue(new Error('audit_log insert failed')),
    });

    const result = await handleManageMembers(
      {
        action: 'create_member',
        householdId: HOUSEHOLD_ID,
        email: 'baru@contoh.test',
        displayName: 'Nama Rahasia',
        password: secretPassword,
      },
      deps,
    );

    expect(result).toEqual({
      status: 200,
      body: { ok: true, userId: CREATED_USER_ID },
    });
    expect(errorSpy).toHaveBeenCalledTimes(1);
    const loggedText = JSON.stringify(errorSpy.mock.calls);
    expect(loggedText).not.toContain(secretPassword);
    expect(loggedText).not.toContain('baru@contoh.test');
    expect(loggedText).not.toContain('Nama Rahasia');
  });

  test('remove_member enforces check order: NOT_ADMIN -> CANNOT_REMOVE_SELF -> removeMember -> banAuthUser -> audit', async () => {
    const callOrder: string[] = [];
    const deps = createDeps({
      isAdmin: vi.fn(async () => {
        callOrder.push('isAdmin');
        return true;
      }),
      removeMember: vi.fn(async () => {
        callOrder.push('removeMember');
        return { ok: true as const };
      }),
      banAuthUser: vi.fn(async () => {
        callOrder.push('banAuthUser');
      }),
      writeAudit: vi.fn(async () => {
        callOrder.push('writeAudit');
      }),
    });

    const okResult = await handleManageMembers(
      {
        action: 'remove_member',
        householdId: HOUSEHOLD_ID,
        userId: TARGET_USER_ID,
      },
      deps,
    );

    expect(okResult).toEqual({ status: 200, body: { ok: true } });
    expect(callOrder).toEqual([
      'isAdmin',
      'removeMember',
      'banAuthUser',
      'writeAudit',
    ]);
    expect(deps.removeMember).toHaveBeenCalledWith(HOUSEHOLD_ID, TARGET_USER_ID);
    expect(deps.banAuthUser).toHaveBeenCalledWith(TARGET_USER_ID);
    expect(deps.writeAudit).toHaveBeenCalledWith({
      householdId: HOUSEHOLD_ID,
      action: 'member_removed',
      userId: TARGET_USER_ID,
    });

    // Non-admin rejected before CANNOT_REMOVE_SELF
    const nonAdminDeps = createDeps({
      isAdmin: vi.fn().mockResolvedValue(false),
    });
    expect(
      await handleManageMembers(
        {
          action: 'remove_member',
          householdId: HOUSEHOLD_ID,
          userId: CALLER_ID,
        },
        nonAdminDeps,
      ),
    ).toEqual({ status: 403, body: { ok: false, code: 'NOT_ADMIN' } });
    expect(nonAdminDeps.removeMember).not.toHaveBeenCalled();

    // Admin removing self (even with uppercase UUID) -> 400 CANNOT_REMOVE_SELF before calling removeMember
    const selfDeps = createDeps();
    expect(
      await handleManageMembers(
        {
          action: 'remove_member',
          householdId: HOUSEHOLD_ID,
          userId: CALLER_ID.toUpperCase(),
        },
        selfDeps,
      ),
    ).toEqual({ status: 400, body: { ok: false, code: 'CANNOT_REMOVE_SELF' } });
    expect(selfDeps.removeMember).not.toHaveBeenCalled();

    // removeMember throwing unexpectedly returns 500 INTERNAL without ban or audit
    const throwSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const throwingDeps = createDeps({
      removeMember: vi.fn().mockRejectedValue(new Error('rpc timeout')),
    });
    expect(
      await handleManageMembers(
        {
          action: 'remove_member',
          householdId: HOUSEHOLD_ID,
          userId: TARGET_USER_ID,
        },
        throwingDeps,
      ),
    ).toEqual({ status: 500, body: { ok: false, code: 'INTERNAL' } });
    expect(throwSpy).toHaveBeenCalledTimes(1);
    expect(throwingDeps.banAuthUser).not.toHaveBeenCalled();
    expect(throwingDeps.writeAudit).not.toHaveBeenCalled();

    // removeMember error codes map to 403 / 409 / 500 and skip ban + audit
    for (const [errCode, status] of [
      ['NOT_IN_HOUSEHOLD', 403],
      ['LAST_ADMIN', 409],
      ['INTERNAL', 500],
    ] as const) {
      const errDeps = createDeps({
        removeMember: vi.fn().mockResolvedValue({ error: errCode }),
      });
      expect(
        await handleManageMembers(
          {
            action: 'remove_member',
            householdId: HOUSEHOLD_ID,
            userId: TARGET_USER_ID,
          },
          errDeps,
        ),
      ).toEqual({ status, body: { ok: false, code: errCode } });
      expect(errDeps.banAuthUser).not.toHaveBeenCalled();
      expect(errDeps.writeAudit).not.toHaveBeenCalled();
    }
  });

  test('remove_member still returns 200 and writes audit when banAuthUser throws', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const deps = createDeps({
      banAuthUser: vi.fn().mockRejectedValue(new Error('auth service timeout')),
    });

    const result = await handleManageMembers(
      {
        action: 'remove_member',
        householdId: HOUSEHOLD_ID,
        userId: TARGET_USER_ID,
      },
      deps,
    );

    expect(result).toEqual({ status: 200, body: { ok: true } });
    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(errorSpy.mock.calls)).not.toContain(TARGET_USER_ID);
    expect(deps.writeAudit).toHaveBeenCalledWith({
      householdId: HOUSEHOLD_ID,
      action: 'member_removed',
      userId: TARGET_USER_ID,
    });
  });
});
