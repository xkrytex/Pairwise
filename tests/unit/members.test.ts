import {
  FunctionsFetchError,
  FunctionsHttpError,
  FunctionsRelayError,
} from '@supabase/supabase-js';
import { describe, expect, test, vi } from 'vitest';
import {
  createMember,
  listMembers,
  removeMember,
  resetMemberPassword,
  type MemberSupabaseClient,
} from '../../src/household/members';

function makeMemberClient(opts: {
  invoke?: ReturnType<typeof vi.fn>;
  from?: ReturnType<typeof vi.fn>;
} = {}): MemberSupabaseClient {
  return {
    functions: {
      invoke:
        opts.invoke ??
        vi.fn().mockResolvedValue({ data: { ok: true }, error: null }),
    },
    from:
      opts.from ??
      vi.fn(() => ({
        select: vi.fn(() => ({
          eq: vi.fn().mockResolvedValue({ data: [], error: null }),
        })),
      })),
  } as unknown as MemberSupabaseClient;
}

function makeHttpError(status: number, body: unknown): FunctionsHttpError {
  const response = new Response(
    typeof body === 'string' ? body : JSON.stringify(body),
    {
      status,
      headers: {
        'Content-Type':
          typeof body === 'string' ? 'text/plain' : 'application/json',
      },
    },
  );
  return new FunctionsHttpError(response);
}

describe('createMember', () => {
  test('rejects passwords shorter than 8 characters without calling invoke', async () => {
    const invoke = vi.fn();
    const client = makeMemberClient({ invoke });

    const result = await createMember(
      'hh-1',
      'istri@example.com',
      'Istri',
      '1234567',
      client,
    );

    expect(result).toEqual({
      ok: false,
      message: 'Kata sandi minimal 8 karakter.',
    });
    expect(invoke).not.toHaveBeenCalled();
  });

  test('accepts an 8-character password and invokes manage-members', async () => {
    const invoke = vi.fn().mockResolvedValue({
      data: { ok: true, userId: 'user-8' },
      error: null,
    });
    const client = makeMemberClient({ invoke });

    const result = await createMember(
      'hh-1',
      'istri@example.com',
      'Istri',
      '12345678',
      client,
    );

    expect(result).toEqual({ ok: true, userId: 'user-8' });
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  test('calls manage-members with create_member payload and returns userId on 200', async () => {
    const invoke = vi.fn().mockResolvedValue({
      data: { ok: true, userId: 'user-2' },
      error: null,
    });
    const client = makeMemberClient({ invoke });

    const result = await createMember(
      'hh-1',
      'istri@example.com',
      'Istri',
      'SandiKuat123',
      client,
    );

    expect(result).toEqual({ ok: true, userId: 'user-2' });
    expect(invoke).toHaveBeenCalledWith('manage-members', {
      body: {
        action: 'create_member',
        householdId: 'hh-1',
        email: 'istri@example.com',
        displayName: 'Istri',
        password: 'SandiKuat123',
      },
    });
  });

  test.each([
    [
      403,
      'NOT_ADMIN',
      'Hanya admin rumah tangga yang bisa mengelola anggota.',
    ],
    [
      409,
      'EMAIL_TAKEN',
      'Email ini sudah dipakai akun lain. Pakai email lain.',
    ],
    [400, 'WEAK_PASSWORD', 'Kata sandi minimal 8 karakter.'],
    [
      403,
      'NOT_IN_HOUSEHOLD',
      'Orang ini bukan anggota rumah tangga Anda.',
    ],
    [401, 'UNAUTHENTICATED', 'Sesi Anda berakhir. Silakan masuk lagi.'],
    [
      400,
      'BAD_REQUEST',
      'Data belum lengkap. Periksa nama, email, dan kata sandi.',
    ],
    [
      500,
      'INTERNAL',
      'Gagal menyimpan. Coba lagi beberapa saat lagi.',
    ],
  ])(
    'maps HTTP %i code %s to exact Indonesian message',
    async (status, code, expectedMessage) => {
      const invoke = vi.fn().mockResolvedValue({
        data: null,
        error: makeHttpError(status, { ok: false, code }),
      });
      const client = makeMemberClient({ invoke });

      const result = await createMember(
        'hh-1',
        'istri@example.com',
        'Istri',
        'SandiKuat123',
        client,
      );

      expect(result).toEqual({ ok: false, message: expectedMessage });
    },
  );

  test('maps HTTP 404 from function to missing edge function setup message', async () => {
    const invoke = vi.fn().mockResolvedValue({
      data: null,
      error: makeHttpError(404, { message: 'Function not found' }),
    });
    const client = makeMemberClient({ invoke });

    const result = await createMember(
      'hh-1',
      'istri@example.com',
      'Istri',
      'SandiKuat123',
      client,
    );

    expect(result).toEqual({
      ok: false,
      message:
        'Fitur kelola anggota belum dipasang di Supabase. Lihat panduan penyiapan.',
    });
  });

  test('maps FunctionsFetchError to offline Indonesian message', async () => {
    const invoke = vi.fn().mockResolvedValue({
      data: null,
      error: new FunctionsFetchError(new TypeError('Failed to fetch')),
    });
    const client = makeMemberClient({ invoke });

    const result = await createMember(
      'hh-1',
      'istri@example.com',
      'Istri',
      'SandiKuat123',
      client,
    );

    expect(result).toEqual({
      ok: false,
      message: 'Belum tersambung ke internet.',
    });
  });

  test('maps FunctionsRelayError, unknown codes, and non-JSON errors to generic fallback', async () => {
    const relayClient = makeMemberClient({
      invoke: vi.fn().mockResolvedValue({
        data: null,
        error: new FunctionsRelayError({ status: 502 }),
      }),
    });
    await expect(
      createMember(
        'hh-1',
        'istri@example.com',
        'Istri',
        'SandiKuat123',
        relayClient,
      ),
    ).resolves.toEqual({
      ok: false,
      message: 'Gagal menyimpan. Coba lagi beberapa saat lagi.',
    });

    const unknownCodeClient = makeMemberClient({
      invoke: vi.fn().mockResolvedValue({
        data: null,
        error: makeHttpError(500, { ok: false, code: 'SOMETHING_NEW' }),
      }),
    });
    await expect(
      createMember(
        'hh-1',
        'istri@example.com',
        'Istri',
        'SandiKuat123',
        unknownCodeClient,
      ),
    ).resolves.toEqual({
      ok: false,
      message: 'Gagal menyimpan. Coba lagi beberapa saat lagi.',
    });

    const htmlErrorClient = makeMemberClient({
      invoke: vi.fn().mockResolvedValue({
        data: null,
        error: makeHttpError(502, '<html>Bad Gateway</html>'),
      }),
    });
    await expect(
      createMember(
        'hh-1',
        'istri@example.com',
        'Istri',
        'SandiKuat123',
        htmlErrorClient,
      ),
    ).resolves.toEqual({
      ok: false,
      message: 'Gagal menyimpan. Coba lagi beberapa saat lagi.',
    });
  });

  test('returns generic fallback when 200 payload is missing userId', async () => {
    const invoke = vi.fn().mockResolvedValue({
      data: { ok: true },
      error: null,
    });
    const client = makeMemberClient({ invoke });

    const result = await createMember(
      'hh-1',
      'istri@example.com',
      'Istri',
      'SandiKuat123',
      client,
    );

    expect(result).toEqual({
      ok: false,
      message: 'Gagal menyimpan. Coba lagi beberapa saat lagi.',
    });
  });

  test('maps error code inside 200 payload when ok is false', async () => {
    const invoke = vi.fn().mockResolvedValue({
      data: { ok: false, code: 'EMAIL_TAKEN' },
      error: null,
    });
    const client = makeMemberClient({ invoke });

    const result = await createMember(
      'hh-1',
      'istri@example.com',
      'Istri',
      'SandiKuat123',
      client,
    );

    expect(result).toEqual({
      ok: false,
      message: 'Email ini sudah dipakai akun lain. Pakai email lain.',
    });
  });
});

describe('resetMemberPassword', () => {
  test('rejects passwords shorter than 8 characters without calling invoke', async () => {
    const invoke = vi.fn();
    const client = makeMemberClient({ invoke });

    const result = await resetMemberPassword(
      'hh-1',
      'user-2',
      'short77',
      client,
    );

    expect(result).toEqual({
      ok: false,
      message: 'Kata sandi minimal 8 karakter.',
    });
    expect(invoke).not.toHaveBeenCalled();
  });

  test('accepts an 8-character password and invokes manage-members', async () => {
    const invoke = vi.fn().mockResolvedValue({
      data: { ok: true },
      error: null,
    });
    const client = makeMemberClient({ invoke });

    const result = await resetMemberPassword(
      'hh-1',
      'user-2',
      '12345678',
      client,
    );

    expect(result).toEqual({ ok: true });
    expect(invoke).toHaveBeenCalledWith('manage-members', {
      body: {
        action: 'reset_password',
        householdId: 'hh-1',
        userId: 'user-2',
        password: '12345678',
      },
    });
  });

  test('calls manage-members with reset_password payload and returns ok: true on 200', async () => {
    const invoke = vi.fn().mockResolvedValue({
      data: { ok: true },
      error: null,
    });
    const client = makeMemberClient({ invoke });

    const result = await resetMemberPassword(
      'hh-1',
      'user-2',
      'SandiBaru123',
      client,
    );

    expect(result).toEqual({ ok: true });
    expect(invoke).toHaveBeenCalledWith('manage-members', {
      body: {
        action: 'reset_password',
        householdId: 'hh-1',
        userId: 'user-2',
        password: 'SandiBaru123',
      },
    });
  });

  test('maps NOT_IN_HOUSEHOLD and FunctionsFetchError on resetMemberPassword', async () => {
    const notMemberClient = makeMemberClient({
      invoke: vi.fn().mockResolvedValue({
        data: null,
        error: makeHttpError(403, { ok: false, code: 'NOT_IN_HOUSEHOLD' }),
      }),
    });
    await expect(
      resetMemberPassword('hh-1', 'user-99', 'SandiBaru123', notMemberClient),
    ).resolves.toEqual({
      ok: false,
      message: 'Orang ini bukan anggota rumah tangga Anda.',
    });

    const offlineClient = makeMemberClient({
      invoke: vi.fn().mockRejectedValue(new TypeError('Failed to fetch')),
    });
    await expect(
      resetMemberPassword('hh-1', 'user-2', 'SandiBaru123', offlineClient),
    ).resolves.toEqual({
      ok: false,
      message: 'Belum tersambung ke internet.',
    });
  });
});

describe('listMembers', () => {
  test('queries household_members and maps rows to HouseholdMember objects', async () => {
    const eq = vi.fn().mockResolvedValue({
      data: [
        {
          user_id: 'user-1',
          display_name: 'Suami',
          role: 'admin',
          income_kind: 'fixed',
          monthly_allowance: null,
        },
        {
          user_id: 'user-2',
          display_name: 'Istri',
          role: 'member',
          income_kind: 'irregular',
          monthly_allowance: '3500000',
          removed_at: '2026-12-09T10:00:00.000Z',
        },
      ],
      error: null,
    });
    const select = vi.fn(() => ({ eq }));
    const from = vi.fn(() => ({ select }));
    const client = makeMemberClient({ from });

    const members = await listMembers('hh-1', client);

    expect(from).toHaveBeenCalledWith('household_members');
    expect(select).toHaveBeenCalledWith(
      'user_id, display_name, role, income_kind, monthly_allowance, expected_income, removed_at',
    );
    expect(eq).toHaveBeenCalledWith('household_id', 'hh-1');
    expect(members).toEqual([
      {
        userId: 'user-1',
        displayName: 'Suami',
        role: 'admin',
        incomeKind: 'fixed',
        monthlyAllowance: null,
        expectedIncome: null,
        removedAt: null,
      },
      {
        userId: 'user-2',
        displayName: 'Istri',
        role: 'member',
        incomeKind: 'irregular',
        monthlyAllowance: 3500000n,
        expectedIncome: null,
        removedAt: '2026-12-09T10:00:00.000Z',
      },
    ]);
  });

  test('throws Error when Supabase query fails', async () => {
    const eq = vi.fn().mockResolvedValue({
      data: null,
      error: { message: 'permission denied' },
    });
    const select = vi.fn(() => ({ eq }));
    const from = vi.fn(() => ({ select }));
    const client = makeMemberClient({ from });

    await expect(listMembers('hh-1', client)).rejects.toThrow(
      'permission denied',
    );
  });
});

describe('removeMember', () => {
  test('invokes manage-members with remove_member action and returns ok on 200', async () => {
    const invoke = vi.fn().mockResolvedValue({
      data: { ok: true },
      error: null,
    });
    const client = makeMemberClient({ invoke });

    const result = await removeMember('hh-1', 'user-2', client);
    expect(result).toEqual({ ok: true });
    expect(invoke).toHaveBeenCalledWith('manage-members', {
      body: {
        action: 'remove_member',
        householdId: 'hh-1',
        userId: 'user-2',
      },
    });
  });

  test.each([
    [400, 'CANNOT_REMOVE_SELF', 'Kamu tidak bisa menghapus akunmu sendiri.'],
    [409, 'LAST_ADMIN', 'Rumah tangga harus punya setidaknya satu admin.'],
    [403, 'NOT_ADMIN', 'Hanya admin rumah tangga yang bisa mengelola anggota.'],
    [403, 'NOT_IN_HOUSEHOLD', 'Orang ini bukan anggota rumah tangga Anda.'],
  ] as const)(
    'maps HTTP %s %s to exact Indonesian message',
    async (status, code, expectedMessage) => {
      const invoke = vi.fn().mockResolvedValue({
        data: null,
        error: makeHttpError(status, { ok: false, code }),
      });
      const client = makeMemberClient({ invoke });

      expect(await removeMember('hh-1', 'user-2', client)).toEqual({
        ok: false,
        message: expectedMessage,
      });
    },
  );

  test('maps network failures to Menghapus anggota butuh internet.', async () => {
    const invoke = vi.fn().mockResolvedValue({
      data: null,
      error: new FunctionsFetchError(new Error('Failed to fetch')),
    });
    const client = makeMemberClient({ invoke });

    expect(await removeMember('hh-1', 'user-2', client)).toEqual({
      ok: false,
      message: 'Menghapus anggota butuh internet.',
    });
  });
});
