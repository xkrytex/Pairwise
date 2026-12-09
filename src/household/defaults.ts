import { notifySyncWrite } from '../auth/session';
import type { AppDatabase } from '../db/database';
import { writeLocal } from '../sync/local-write';
import type {
  CategoryGroupKind,
  CategoryKind,
  CategoryRow,
} from '../sync/tables';

export type DefaultCategory = {
  name: string;
  kind: CategoryKind;
  group_kind: CategoryGroupKind | null;
};

export const DEFAULT_CATEGORIES: ReadonlyArray<DefaultCategory> = [
  { name: 'Dapur', kind: 'expense', group_kind: 'needs' },
  { name: 'Jajan', kind: 'expense', group_kind: 'wants' },
  { name: 'Transportasi', kind: 'expense', group_kind: 'needs' },
  { name: 'Anak', kind: 'expense', group_kind: 'needs' },
  { name: 'Rumah', kind: 'expense', group_kind: 'needs' },
  { name: 'Kesehatan', kind: 'expense', group_kind: 'needs' },
  { name: 'Orang tua dan keluarga', kind: 'expense', group_kind: 'needs' },
  { name: 'Sosial dan sumbangan', kind: 'expense', group_kind: 'wants' },
  { name: 'Biaya admin bank', kind: 'expense', group_kind: 'needs' },
  { name: 'Lain-lain', kind: 'expense', group_kind: 'wants' },
  { name: 'Gaji', kind: 'income', group_kind: null },
  { name: 'Penghasilan usaha atau lepas', kind: 'income', group_kind: null },
  { name: 'Uang tak terduga', kind: 'income', group_kind: null },
];

export function normalizeCategoryName(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, ' ');
}

export async function seedCategories(
  db: AppDatabase,
  householdId: string,
  existing: CategoryRow[],
): Promise<number> {
  const existingNames = new Set<string>();
  let maxSortOrder = -1;

  for (const row of existing) {
    if (row.sort_order > maxSortOrder) {
      maxSortOrder = row.sort_order;
    }
    if (row.deleted_at === null) {
      existingNames.add(normalizeCategoryName(row.name));
    }
  }

  let nextSortOrder = maxSortOrder + 1;
  let added = 0;

  for (const item of DEFAULT_CATEGORIES) {
    const normalized = normalizeCategoryName(item.name);
    if (existingNames.has(normalized)) {
      continue;
    }

    existingNames.add(normalized);
    await writeLocal(db, 'categories', {
      id: crypto.randomUUID(),
      household_id: householdId,
      name: item.name,
      kind: item.kind,
      parent_id: null,
      icon: null,
      group_kind: item.group_kind,
      sort_order: nextSortOrder,
      deleted_at: null,
      created_at: new Date().toISOString(),
    });
    nextSortOrder += 1;
    added += 1;
  }

  if (added > 0) {
    notifySyncWrite();
  }

  return added;
}

export async function findOrCreateSystemCategory(
  db: AppDatabase,
  householdId: string,
  name: string,
  kind: CategoryKind,
  groupKind: CategoryGroupKind | null,
  nowMs = Date.now(),
): Promise<CategoryRow> {
  const target = normalizeCategoryName(name);
  const rows = await db.categories
    .where('household_id')
    .equals(householdId)
    .toArray();

  const existing = rows.find(
    (row) =>
      row.deleted_at === null &&
      row.kind === kind &&
      normalizeCategoryName(row.name) === target,
  );
  if (existing) {
    return existing;
  }

  let maxSortOrder = -1;
  for (const row of rows) {
    if (row.sort_order > maxSortOrder) {
      maxSortOrder = row.sort_order;
    }
  }

  return writeLocal(
    db,
    'categories',
    {
      id: crypto.randomUUID(),
      household_id: householdId,
      name,
      kind,
      parent_id: null,
      icon: null,
      group_kind: groupKind,
      sort_order: maxSortOrder + 1,
      deleted_at: null,
      created_at: new Date(nowMs).toISOString(),
    },
    nowMs,
  );
}
