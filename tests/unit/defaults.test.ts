import 'fake-indexeddb/auto';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { createDatabase, type AppDatabase } from '../../src/db/database';
import { writeLocal } from '../../src/sync/local-write';

const mocks = vi.hoisted(() => ({
  notifySyncWrite: vi.fn(),
}));

vi.mock('../../src/auth/session', () => ({
  notifySyncWrite: mocks.notifySyncWrite,
}));

import {
  DEFAULT_CATEGORIES,
  seedCategories,
} from '../../src/household/defaults';

const HOUSEHOLD_ID = '22222222-2222-4222-8222-222222222222';
const openedDbs: AppDatabase[] = [];

function makeDb(): AppDatabase {
  const db = createDatabase(`keuangan-defaults-test-${crypto.randomUUID()}`);
  openedDbs.push(db);
  return db;
}

afterEach(async () => {
  mocks.notifySyncWrite.mockReset();
  while (openedDbs.length > 0) {
    const db = openedDbs.pop()!;
    db.close();
    await db.delete();
  }
});

describe('DEFAULT_CATEGORIES', () => {
  test('contains the 10 expense and 3 income categories from the specification', () => {
    expect(DEFAULT_CATEGORIES).toHaveLength(13);

    const expenses = DEFAULT_CATEGORIES.filter((c) => c.kind === 'expense');
    const incomes = DEFAULT_CATEGORIES.filter((c) => c.kind === 'income');

    expect(expenses.map((c) => c.name)).toEqual([
      'Dapur',
      'Jajan',
      'Transportasi',
      'Anak',
      'Rumah',
      'Kesehatan',
      'Orang tua dan keluarga',
      'Sosial dan sumbangan',
      'Biaya admin bank',
      'Lain-lain',
    ]);
    expect(incomes.map((c) => c.name)).toEqual([
      'Gaji',
      'Penghasilan usaha atau lepas',
      'Uang tak terduga',
    ]);
    expect(incomes.every((c) => c.group_kind === null)).toBe(true);
    expect(
      expenses.every(
        (c) => c.group_kind === 'needs' || c.group_kind === 'wants',
      ),
    ).toBe(true);
  });
});

describe('seedCategories', () => {
  test('adds only missing categories (case-insensitive and whitespace-insensitive) and returns 0 on second call', async () => {
    const db = makeDb();

    const dapur = await writeLocal(db, 'categories', {
      id: crypto.randomUUID(),
      household_id: HOUSEHOLD_ID,
      name: '  dapur  ',
      kind: 'expense',
      parent_id: null,
      icon: null,
      group_kind: 'needs',
      sort_order: 0,
      deleted_at: null,
      created_at: '2026-12-01T00:00:00.000Z',
    });
    const gaji = await writeLocal(db, 'categories', {
      id: crypto.randomUUID(),
      household_id: HOUSEHOLD_ID,
      name: 'Gaji',
      kind: 'income',
      parent_id: null,
      icon: null,
      group_kind: null,
      sort_order: 1,
      deleted_at: null,
      created_at: '2026-12-01T00:00:00.000Z',
    });
    const outboxBefore = await db.outbox.count();

    const addedFirst = await seedCategories(db, HOUSEHOLD_ID, [dapur, gaji]);
    expect(addedFirst).toBe(11);
    expect(mocks.notifySyncWrite).toHaveBeenCalledTimes(1);

    const allCategories = await db.categories.toArray();
    expect(allCategories).toHaveLength(13);
    expect(await db.outbox.count()).toBe(outboxBefore + 11);

    const addedCategories = allCategories
      .filter((c) => c.id !== dapur.id && c.id !== gaji.id)
      .sort((a, b) => a.sort_order - b.sort_order);
    expect(addedCategories.map((c) => c.sort_order)).toEqual([
      2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12,
    ]);
    expect(addedCategories.every((c) => c.hlc.length > 0)).toBe(true);

    mocks.notifySyncWrite.mockClear();
    const addedSecond = await seedCategories(db, HOUSEHOLD_ID, allCategories);
    expect(addedSecond).toBe(0);
    expect(mocks.notifySyncWrite).not.toHaveBeenCalled();
    expect(await db.categories.count()).toBe(13);
  });

  test('ignores whitespace differences and soft-deleted rows when checking existing names', async () => {
    const db = makeDb();

    const spaced = await writeLocal(db, 'categories', {
      id: crypto.randomUUID(),
      household_id: HOUSEHOLD_ID,
      name: 'Orang   tua  dan   keluarga',
      kind: 'expense',
      parent_id: null,
      icon: null,
      group_kind: 'needs',
      sort_order: 0,
      deleted_at: null,
      created_at: '2026-12-01T00:00:00.000Z',
    });
    const softDeleted = await writeLocal(db, 'categories', {
      id: crypto.randomUUID(),
      household_id: HOUSEHOLD_ID,
      name: 'Dapur',
      kind: 'expense',
      parent_id: null,
      icon: null,
      group_kind: 'needs',
      sort_order: 1,
      deleted_at: '2026-12-02T00:00:00.000Z',
      created_at: '2026-12-01T00:00:00.000Z',
    });

    const added = await seedCategories(db, HOUSEHOLD_ID, [
      spaced,
      softDeleted,
    ]);
    expect(added).toBe(12);
    const activeNames = (await db.categories.toArray())
      .filter((c) => c.deleted_at === null)
      .map((c) => c.name);
    expect(activeNames).toContain('Dapur');
  });
});
