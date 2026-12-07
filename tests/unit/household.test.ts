import { describe, expect, test, vi } from 'vitest';
import {
  addMember,
  createHousehold,
  loadHousehold,
  type HouseholdSupabaseClient,
} from '../../src/household/household';

type TableMockMap = {
  membership?: { data: unknown; error: { message: string } | null };
  household?: { data: unknown; error: { message: string } | null };
  members?: { data: unknown; error: { message: string } | null };
};

function makeHouseholdClient(opts: {
  user?: { id: string } | null;
  tables?: TableMockMap;
  rpc?: ReturnType<typeof vi.fn>;
} = {}): HouseholdSupabaseClient {
  const user = opts.user === undefined ? { id: 'user-1' } : opts.user;
  const tables = opts.tables ?? {};

  const from = vi.fn((table: string) => {
    if (table === 'household_members') {
      return {
        select: vi.fn((columns: string) => {
          if (columns.includes('display_name')) {
            return {
              eq: vi.fn().mockResolvedValue(
                tables.members ?? { data: [], error: null },
              ),
            };
          }
          return {
            eq: vi.fn(() => ({
              maybeSingle: vi.fn().mockResolvedValue(
                tables.membership ?? { data: null, error: null },
              ),
            })),
          };
        }),
      };
    }

    if (table === 'households') {
      return {
        select: vi.fn(() => ({
          eq: vi.fn(() => ({
            single: vi.fn().mockResolvedValue(
              tables.household ?? { data: null, error: null },
            ),
          })),
        })),
      };
    }

    throw new Error(`Unexpected table ${table}`);
  });

  return {
    auth: {
      getSession: vi.fn().mockResolvedValue({
        data: { session: user ? { user } : null },
        error: null,
      }),
      getUser: vi.fn().mockResolvedValue({
        data: { user },
        error: null,
      }),
    },
    from,
    rpc: opts.rpc ?? vi.fn().mockResolvedValue({ data: null, error: null }),
  } as unknown as HouseholdSupabaseClient;
}

describe('loadHousehold', () => {
  test('returns null when user is not signed in', async () => {
    const client = makeHouseholdClient({ user: null });
    await expect(loadHousehold(client)).resolves.toBeNull();
  });

  test('returns null when signed-in user does not belong to any household', async () => {
    const client = makeHouseholdClient({
      user: { id: 'user-1' },
      tables: {
        membership: { data: null, error: null },
      },
    });

    await expect(loadHousehold(client)).resolves.toBeNull();
  });

  test('returns populated Household with members and caller role', async () => {
    const client = makeHouseholdClient({
      user: { id: 'user-1' },
      tables: {
        membership: {
          data: { household_id: 'hh-1', role: 'admin' },
          error: null,
        },
        household: {
          data: {
            id: 'hh-1',
            name: 'Keluarga Harmoni',
            payday: 25,
            timezone: 'Asia/Jakarta',
          },
          error: null,
        },
        members: {
          data: [
            { user_id: 'user-1', display_name: 'Suami', role: 'admin' },
            { user_id: 'user-2', display_name: 'Istri', role: 'member' },
          ],
          error: null,
        },
      },
    });

    const household = await loadHousehold(client);

    expect(household).toEqual({
      id: 'hh-1',
      name: 'Keluarga Harmoni',
      payday: 25,
      timezone: 'Asia/Jakarta',
      role: 'admin',
      members: [
        { userId: 'user-1', displayName: 'Suami', role: 'admin' },
        { userId: 'user-2', displayName: 'Istri', role: 'member' },
      ],
    });
  });

  test('throws on Supabase query error', async () => {
    const client = makeHouseholdClient({
      user: { id: 'user-1' },
      tables: {
        membership: {
          data: null,
          error: { message: 'connection refused' },
        },
      },
    });

    await expect(loadHousehold(client)).rejects.toThrow('connection refused');
  });
});

describe('createHousehold', () => {
  test('calls create_household RPC with p_name and p_display_name and returns UUID', async () => {
    const rpc = vi.fn().mockResolvedValue({
      data: '22222222-2222-4222-8222-222222222222',
      error: null,
    });
    const client = makeHouseholdClient({ rpc });

    const id = await createHousehold('Keluarga Harmoni', 'Suami', client);

    expect(id).toBe('22222222-2222-4222-8222-222222222222');
    expect(rpc).toHaveBeenCalledWith('create_household', {
      p_name: 'Keluarga Harmoni',
      p_display_name: 'Suami',
    });
  });

  test('throws clear Error when RPC fails', async () => {
    const rpc = vi.fn().mockResolvedValue({
      data: null,
      error: { message: 'ALREADY_IN_HOUSEHOLD' },
    });
    const client = makeHouseholdClient({ rpc });

    await expect(
      createHousehold('Keluarga Harmoni', 'Suami', client),
    ).rejects.toThrow('ALREADY_IN_HOUSEHOLD');
  });
});

describe('addMember', () => {
  test('calls add_member RPC with p_household_id, p_email, p_display_name and returns ok: true', async () => {
    const rpc = vi.fn().mockResolvedValue({
      data: '33333333-3333-4333-8333-333333333333',
      error: null,
    });
    const client = makeHouseholdClient({ rpc });

    const result = await addMember('hh-1', 'istri@example.com', 'Istri', client);

    expect(result).toEqual({ ok: true });
    expect(rpc).toHaveBeenCalledWith('add_member', {
      p_household_id: 'hh-1',
      p_email: 'istri@example.com',
      p_display_name: 'Istri',
    });
  });

  test.each([
    [
      'USER_NOT_FOUND',
      'Akun dengan email ini belum dibuat. Buat dulu di dashboard Supabase.',
    ],
    [
      'NOT_ADMIN',
      'Hanya admin rumah tangga yang bisa menambah anggota.',
    ],
    [
      'ALREADY_IN_HOUSEHOLD',
      'Akun ini sudah terdaftar di rumah tangga lain.',
    ],
  ])('maps RPC error %s to exact Indonesian message', async (code, expectedMessage) => {
    const rpc = vi.fn().mockResolvedValue({
      data: null,
      error: { message: code },
    });
    const client = makeHouseholdClient({ rpc });

    const result = await addMember('hh-1', 'istri@example.com', 'Istri', client);

    expect(result).toEqual({ ok: false, message: expectedMessage });
  });

  test('maps network error from add_member RPC to offline Indonesian message', async () => {
    const rpc = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));
    const client = makeHouseholdClient({ rpc });

    const result = await addMember('hh-1', 'istri@example.com', 'Istri', client);

    expect(result).toEqual({
      ok: false,
      message: 'Belum tersambung ke internet.',
    });
  });

  test('maps unexpected add_member error to Indonesian fallback without em-dashes', async () => {
    const rpc = vi.fn().mockResolvedValue({
      data: null,
      error: { message: 'UNEXPECTED_DB_ERROR' },
    });
    const client = makeHouseholdClient({ rpc });

    const result = await addMember('hh-1', 'istri@example.com', 'Istri', client);

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.message.length).toBeGreaterThan(0);
      expect(result.message).not.toContain('—');
    }
  });
});
