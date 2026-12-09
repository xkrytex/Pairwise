import 'fake-indexeddb/auto';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { createDatabase, type AppDatabase } from '../../src/db/database';
import {
  activeMembers,
  createHousehold,
  DEFAULT_HOUSEHOLD_SETTINGS,
  isRemovedHousehold,
  loadCachedHousehold,
  loadHousehold,
  parseHouseholdSettings,
  setMemberIncome,
  updateHouseholdSetup,
  type HouseholdSupabaseClient,
} from '../../src/household/household';
import { incomeTotal } from '../../src/lib/plan';

type TableMockMap = {
  membership?: { data: unknown; error: { message: string } | null };
  household?: { data: unknown; error: { message: string } | null };
  householdSettings?: { data: unknown; error: { message: string } | null };
  householdUpdate?: { error: { message: string } | null };
  members?: { data: unknown; error: { message: string } | null };
};

function makeHouseholdClient(opts: {
  user?: { id: string } | null;
  tables?: TableMockMap;
  rpc?: ReturnType<typeof vi.fn>;
  onHouseholdUpdate?: (payload: unknown, column: string, value: string) => void;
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
        select: vi.fn((columns: string) => ({
          eq: vi.fn(() => ({
            single: vi.fn().mockResolvedValue(
              columns.trim() === 'settings' && tables.householdSettings
                ? tables.householdSettings
                : (tables.household ?? { data: null, error: null }),
            ),
          })),
        })),
        update: vi.fn((payload: unknown) => ({
          eq: vi.fn(async (column: string, value: string) => {
            opts.onHouseholdUpdate?.(payload, column, value);
            return tables.householdUpdate ?? { error: null };
          }),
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

const openedDbs: AppDatabase[] = [];

function makeTestDb(): AppDatabase {
  const db = createDatabase(`keuangan-hh-test-${crypto.randomUUID()}`);
  openedDbs.push(db);
  return db;
}

afterEach(async () => {
  while (openedDbs.length > 0) {
    const db = openedDbs.pop()!;
    db.close();
    await db.delete();
  }
});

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

  test('returns populated Household with default settings and income fields when DB values are missing', async () => {
    const db = makeTestDb();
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
            settings: {},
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

    const household = await loadHousehold(client, db);

    expect(household).toEqual({
      id: 'hh-1',
      name: 'Keluarga Harmoni',
      payday: 25,
      timezone: 'Asia/Jakarta',
      role: 'admin',
      settings: DEFAULT_HOUSEHOLD_SETTINGS,
      members: [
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
          incomeKind: 'fixed',
          monthlyAllowance: null,
          expectedIncome: null,
          removedAt: null,
        },
      ],
    });
  });

  test('caches household in db.meta with stringified monthlyAllowance and restores bigint via loadCachedHousehold', async () => {
    const db = makeTestDb();
    await expect(loadCachedHousehold(db)).resolves.toBeNull();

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
            settings: {
              setupDone: true,
              savePct: 30,
            },
          },
          error: null,
        },
        members: {
          data: [
            {
              user_id: 'user-1',
              display_name: 'Suami',
              role: 'admin',
              income_kind: 'fixed',
              monthly_allowance: null,
              expected_income: '8000000',
            },
            {
              user_id: 'user-2',
              display_name: 'Rina',
              role: 'member',
              income_kind: 'irregular',
              monthly_allowance: '5000000',
              expected_income: null,
            },
          ],
          error: null,
        },
      },
    });

    const loaded = await loadHousehold(client, db);
    expect(loaded && !isRemovedHousehold(loaded)).toBe(true);
    if (!loaded || isRemovedHousehold(loaded)) {
      return;
    }
    expect(loaded.settings).toEqual({
      setupDone: true,
      savePct: 30,
      windfallPct: 50,
      periodMode: 'payday',
      leftoverAction: 'save',
    });
    expect(loaded.members[0]).toEqual({
      userId: 'user-1',
      displayName: 'Suami',
      role: 'admin',
      incomeKind: 'fixed',
      monthlyAllowance: null,
      expectedIncome: 8000000n,
      removedAt: null,
    });
    expect(loaded.members[1]).toEqual({
      userId: 'user-2',
      displayName: 'Rina',
      role: 'member',
      incomeKind: 'irregular',
      monthlyAllowance: 5000000n,
      expectedIncome: null,
      removedAt: null,
    });

    const rawCached = await db.meta.get('household');
    expect(rawCached).toBeDefined();
    const rawValue = rawCached?.value as {
      members: Array<{ monthlyAllowance: unknown; expectedIncome: unknown }>;
    };
    expect(rawValue.members[0].expectedIncome).toBe('8000000');
    expect(rawValue.members[1].monthlyAllowance).toBe('5000000');
    expect(rawValue.members[1].expectedIncome).toBeNull();

    const restored = await loadCachedHousehold(db);
    expect(restored).toEqual(loaded);
    expect(typeof restored?.members[0].expectedIncome).toBe('bigint');
    expect(typeof restored?.members[1].monthlyAllowance).toBe('bigint');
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

describe('loadCachedHousehold', () => {
  test('returns null when empty or malformed and fills missing settings defaults', async () => {
    const db = makeTestDb();
    await expect(loadCachedHousehold(db)).resolves.toBeNull();

    await db.meta.put({ key: 'household', value: { bad: true } });
    await expect(loadCachedHousehold(db)).resolves.toBeNull();

    await db.meta.put({
      key: 'household',
      value: {
        id: 'hh-1',
        name: 'Keluarga Harmoni',
        payday: 1,
        timezone: 'Asia/Jakarta',
        role: 'member',
        settings: { periodMode: 'start_day' },
        members: [
          {
            userId: 'user-2',
            displayName: 'Rina',
            role: 'member',
            incomeKind: 'irregular',
            monthlyAllowance: 4500000,
          },
        ],
      },
    });

    await expect(loadCachedHousehold(db)).resolves.toEqual({
      id: 'hh-1',
      name: 'Keluarga Harmoni',
      payday: 1,
      timezone: 'Asia/Jakarta',
      role: 'member',
      settings: {
        setupDone: false,
        savePct: 20,
        windfallPct: 50,
        periodMode: 'start_day',
        leftoverAction: 'save',
      },
      members: [
        {
          userId: 'user-2',
          displayName: 'Rina',
          role: 'member',
          incomeKind: 'irregular',
          monthlyAllowance: 4500000n,
          expectedIncome: null,
          removedAt: null,
        },
      ],
    });
  });
});

describe('updateHouseholdSetup', () => {
  test('merges settings patch with existing settings without overwriting unrelated keys', async () => {
    const db = makeTestDb();
    await db.meta.put({
      key: 'household',
      value: {
        id: 'hh-1',
        name: 'Keluarga Harmoni',
        payday: 25,
        timezone: 'Asia/Jakarta',
        role: 'admin',
        settings: {
          setupDone: false,
          savePct: 25,
          windfallPct: 50,
          periodMode: 'payday',
        },
        members: [],
      },
    });

    const updateSpy = vi.fn();
    const client = makeHouseholdClient({
      tables: {
        householdSettings: {
          data: {
            settings: {
              savePct: 25,
              extraFlag: 'preserve-me',
            },
          },
          error: null,
        },
      },
      onHouseholdUpdate: updateSpy,
    });

    await updateHouseholdSetup(
      client,
      'hh-1',
      {
        payday: 1,
        settings: { setupDone: true },
      },
      db,
    );

    expect(updateSpy).toHaveBeenCalledWith(
      {
        payday: 1,
        settings: {
          savePct: 25,
          extraFlag: 'preserve-me',
          setupDone: true,
        },
      },
      'id',
      'hh-1',
    );

    const cached = await loadCachedHousehold(db);
    expect(cached?.payday).toBe(1);
    expect(cached?.settings).toEqual({
      setupDone: true,
      savePct: 25,
      windfallPct: 50,
      periodMode: 'payday',
      leftoverAction: 'save',
    });
  });

  test('throws when Supabase update fails', async () => {
    const client = makeHouseholdClient({
      tables: {
        householdSettings: {
          data: { settings: {} },
          error: null,
        },
        householdUpdate: {
          error: { message: 'permission denied' },
        },
      },
    });

    await expect(
      updateHouseholdSetup(client, 'hh-1', { settings: { setupDone: true } }),
    ).rejects.toThrow('permission denied');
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

describe('parseHouseholdSettings', () => {
  test('defaults leftoverAction to save for legacy settings without the key', () => {
    expect(parseHouseholdSettings({ setupDone: true, savePct: 20 })).toEqual({
      setupDone: true,
      savePct: 20,
      windfallPct: 50,
      periodMode: 'payday',
      leftoverAction: 'save',
    });
    expect(
      parseHouseholdSettings({
        setupDone: true,
        savePct: 25,
        leftoverAction: 'keep',
      }),
    ).toEqual({
      setupDone: true,
      savePct: 25,
      windfallPct: 50,
      periodMode: 'payday',
      leftoverAction: 'keep',
    });
  });
});

describe('updateHouseholdSetup leftoverAction', () => {
  test('updates leftoverAction without clobbering other settings keys', async () => {
    const db = makeTestDb();
    await db.meta.put({
      key: 'household',
      value: {
        id: 'hh-1',
        name: 'Keluarga Harmoni',
        payday: 25,
        timezone: 'Asia/Jakarta',
        role: 'admin',
        settings: {
          setupDone: true,
          savePct: 25,
          windfallPct: 50,
          periodMode: 'payday',
          leftoverAction: 'save',
        },
        members: [],
      },
    });

    const updateSpy = vi.fn();
    const client = makeHouseholdClient({
      tables: {
        householdSettings: {
          data: {
            settings: {
              setupDone: true,
              savePct: 25,
              windfallPct: 50,
              periodMode: 'payday',
              extraFlag: 'keep-me',
            },
          },
          error: null,
        },
      },
      onHouseholdUpdate: updateSpy,
    });

    await updateHouseholdSetup(
      client,
      'hh-1',
      { settings: { leftoverAction: 'keep' } },
      db,
    );

    expect(updateSpy).toHaveBeenCalledWith(
      {
        settings: {
          setupDone: true,
          savePct: 25,
          windfallPct: 50,
          periodMode: 'payday',
          extraFlag: 'keep-me',
          leftoverAction: 'keep',
        },
      },
      'id',
      'hh-1',
    );

    const cached = await loadCachedHousehold(db);
    expect(cached?.settings).toEqual({
      setupDone: true,
      savePct: 25,
      windfallPct: 50,
      periodMode: 'payday',
      leftoverAction: 'keep',
    });
  });
});

describe('setMemberIncome', () => {
  test('calls 5-arg set_member_income RPC with stringified amounts and updates cached member', async () => {
    const db = makeTestDb();
    await db.meta.put({
      key: 'household',
      value: {
        id: 'hh-1',
        name: 'Keluarga Harmoni',
        payday: 25,
        timezone: 'Asia/Jakarta',
        role: 'admin',
        settings: DEFAULT_HOUSEHOLD_SETTINGS,
        members: [
          {
            userId: 'user-1',
            displayName: 'Suami',
            role: 'admin',
            incomeKind: 'irregular',
            monthlyAllowance: '2000000',
            expectedIncome: null,
          },
          {
            userId: 'user-2',
            displayName: 'Istri',
            role: 'member',
            incomeKind: 'irregular',
            monthlyAllowance: '1500000',
            expectedIncome: null,
          },
        ],
      },
    });

    const rpc = vi.fn().mockResolvedValue({ data: null, error: null });
    const client = makeHouseholdClient({ rpc });

    await setMemberIncome(
      client,
      {
        householdId: 'hh-1',
        userId: 'user-1',
        incomeKind: 'fixed',
        monthlyAllowance: null,
        expectedIncome: 8000000n,
      },
      db,
    );

    expect(rpc).toHaveBeenCalledWith('set_member_income', {
      p_household_id: 'hh-1',
      p_user_id: 'user-1',
      p_income_kind: 'fixed',
      p_monthly_allowance: null,
      p_expected_income: '8000000',
    });

    const cached = await loadCachedHousehold(db);
    expect(cached?.members).toEqual([
      {
        userId: 'user-1',
        displayName: 'Suami',
        role: 'admin',
        incomeKind: 'fixed',
        monthlyAllowance: null,
        expectedIncome: 8000000n,
        removedAt: null,
      },
      {
        userId: 'user-2',
        displayName: 'Istri',
        role: 'member',
        incomeKind: 'irregular',
        monthlyAllowance: 1500000n,
        expectedIncome: null,
        removedAt: null,
      },
    ]);
  });

  test('throws Error when set_member_income RPC fails and does not mutate cache', async () => {
    const db = makeTestDb();
    await db.meta.put({
      key: 'household',
      value: {
        id: 'hh-1',
        name: 'Keluarga Harmoni',
        payday: 25,
        timezone: 'Asia/Jakarta',
        role: 'admin',
        settings: DEFAULT_HOUSEHOLD_SETTINGS,
        members: [
          {
            userId: 'user-1',
            displayName: 'Suami',
            role: 'admin',
            incomeKind: 'fixed',
            monthlyAllowance: null,
            expectedIncome: '5000000',
          },
        ],
      },
    });

    const rpc = vi.fn().mockResolvedValue({
      data: null,
      error: { message: 'INVALID_EXPECTED_INCOME' },
    });
    const client = makeHouseholdClient({ rpc });

    await expect(
      setMemberIncome(
        client,
        {
          householdId: 'hh-1',
          userId: 'user-1',
          incomeKind: 'fixed',
          monthlyAllowance: null,
          expectedIncome: 0n,
        },
        db,
      ),
    ).rejects.toThrow('INVALID_EXPECTED_INCOME');

    const cached = await loadCachedHousehold(db);
    expect(cached?.members[0].expectedIncome).toBe(5000000n);
  });

  test('loadHousehold returns { kind: removed } when caller membership has removed_at', async () => {
    const client = makeHouseholdClient({
      user: { id: 'user-2' },
      tables: {
        membership: {
          data: {
            household_id: 'hh-1',
            role: 'member',
            removed_at: '2026-12-09T10:00:00.000Z',
          },
          error: null,
        },
      },
    });

    const result = await loadHousehold(client);
    expect(result).toEqual({ kind: 'removed' });
    expect(isRemovedHousehold(result)).toBe(true);
  });

  test('loadHousehold preserves removedAt on members and activeMembers/incomeTotal exclude removed members', async () => {
    const db = makeTestDb();
    const client = makeHouseholdClient({
      user: { id: 'user-1' },
      tables: {
        membership: {
          data: { household_id: 'hh-1', role: 'admin', removed_at: null },
          error: null,
        },
        household: {
          data: {
            id: 'hh-1',
            name: 'Keluarga Harmoni',
            payday: 25,
            timezone: 'Asia/Jakarta',
            settings: DEFAULT_HOUSEHOLD_SETTINGS,
          },
          error: null,
        },
        members: {
          data: [
            {
              user_id: 'user-1',
              display_name: 'Suami',
              role: 'admin',
              income_kind: 'fixed',
              monthly_allowance: null,
              expected_income: '8000000',
              removed_at: null,
            },
            {
              user_id: 'user-2',
              display_name: 'Istri',
              role: 'member',
              income_kind: 'irregular',
              monthly_allowance: '1500000',
              expected_income: null,
              removed_at: '2026-12-09T10:00:00.000Z',
            },
          ],
          error: null,
        },
      },
    });

    const loaded = await loadHousehold(client, db);
    expect(loaded).not.toBeNull();
    expect(isRemovedHousehold(loaded)).toBe(false);
    if (!loaded || isRemovedHousehold(loaded)) {
      return;
    }

    expect(loaded.members).toHaveLength(2);
    expect(loaded.members[0].removedAt).toBeNull();
    expect(loaded.members[1].removedAt).toBe('2026-12-09T10:00:00.000Z');
    expect(activeMembers(loaded.members).map((m) => m.userId)).toEqual([
      'user-1',
    ]);
    expect(incomeTotal(loaded.members)).toBe(8_000_000n);

    const cached = await loadCachedHousehold(db);
    expect(cached?.members[1].removedAt).toBe('2026-12-09T10:00:00.000Z');
  });
});
