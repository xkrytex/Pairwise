import { notifySyncWrite } from '../auth/session';
import type { AppDatabase } from '../db/database';
import { addDays, todayIn, type LocalDate } from './dates';
import { parseHlc } from '../sync/hlc';
import { writeLocal } from '../sync/local-write';
import type {
  CategoryKind,
  CategoryRow,
  TransactionRow,
} from '../sync/tables';

const RECENT_USAGE_WINDOW_DAYS = 60;
const EDITED_THRESHOLD_MS = 60_000;

function compareRecentTx(a: TransactionRow, b: TransactionRow): number {
  return (
    b.occurred_on.localeCompare(a.occurred_on) ||
    b.created_at.localeCompare(a.created_at) ||
    b.hlc.localeCompare(a.hlc) ||
    b.id.localeCompare(a.id)
  );
}

export function rankCategories(
  categories: CategoryRow[],
  txs: TransactionRow[],
  kind: CategoryKind,
  now?: LocalDate,
): CategoryRow[] {
  const active = categories.filter(
    (category) => category.deleted_at === null && category.kind === kind,
  );
  const activeIds = new Set(active.map((category) => category.id));

  const matchingTxs = txs.filter(
    (tx) =>
      tx.deleted_at === null &&
      tx.kind === kind &&
      tx.category_id !== null &&
      activeIds.has(tx.category_id),
  );

  let lastUsedCategoryId: string | null = null;
  if (matchingTxs.length > 0) {
    const sorted = [...matchingTxs].sort(compareRecentTx);
    lastUsedCategoryId = sorted[0]?.category_id ?? null;
  }

  const refDate = now ?? todayIn('Asia/Jakarta');
  const cutoff = addDays(refDate, -RECENT_USAGE_WINDOW_DAYS);
  const counts = new Map<string, number>();

  for (const tx of matchingTxs) {
    if (tx.occurred_on >= cutoff && tx.category_id !== null) {
      counts.set(tx.category_id, (counts.get(tx.category_id) ?? 0) + 1);
    }
  }

  return [...active].sort((a, b) => {
    if (a.id === lastUsedCategoryId && b.id !== lastUsedCategoryId) {
      return -1;
    }
    if (b.id === lastUsedCategoryId && a.id !== lastUsedCategoryId) {
      return 1;
    }

    const countDiff = (counts.get(b.id) ?? 0) - (counts.get(a.id) ?? 0);
    if (countDiff !== 0) {
      return countDiff;
    }

    const sortDiff = a.sort_order - b.sort_order;
    if (sortDiff !== 0) {
      return sortDiff;
    }

    return a.name.localeCompare(b.name);
  });
}

function lastWalletMetaKey(userId: string): string {
  return `lastWallet:${userId}`;
}

export async function getLastWalletId(
  db: AppDatabase,
  userId: string,
): Promise<string | null> {
  const row = await db.meta.get(lastWalletMetaKey(userId));
  return typeof row?.value === 'string' && row.value.length > 0
    ? row.value
    : null;
}

export async function setLastWalletId(
  db: AppDatabase,
  userId: string,
  walletId: string,
): Promise<void> {
  await db.meta.put({ key: lastWalletMetaKey(userId), value: walletId });
}

export async function restoreTx(db: AppDatabase, id: string): Promise<void> {
  const nowMs = Date.now();
  await db.transaction(
    'rw',
    [db.transactions, db.recurring_rules, db.outbox, db.meta],
    async () => {
      const existing = await db.transactions.get(id);
      if (!existing) {
        throw new Error(`Row ${id} not found in transactions`);
      }

      await writeLocal(
        db,
        'transactions',
        {
          ...existing,
          deleted_at: null,
        },
        nowMs,
      );

      if (existing.deleted_at !== null && existing.rule_id !== null) {
        const rule = await db.recurring_rules.get(existing.rule_id);
        if (
          rule &&
          rule.deleted_at === null &&
          rule.remaining_count !== null
        ) {
          await writeLocal(
            db,
            'recurring_rules',
            {
              ...rule,
              remaining_count: Math.max(0, rule.remaining_count - 1),
            },
            nowMs,
          );
        }
      }
    },
  );
  notifySyncWrite();
}

export function isTxEdited(tx: TransactionRow): boolean {
  const createdMs = Date.parse(tx.created_at);
  if (!Number.isFinite(createdMs)) {
    return false;
  }
  try {
    return parseHlc(tx.hlc).wallMs - createdMs > EDITED_THRESHOLD_MS;
  } catch {
    return false;
  }
}
