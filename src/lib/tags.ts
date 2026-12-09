import { toAmount, type TransactionRow } from '../sync/tables';

export const TAG_PATTERN = /^[a-z0-9-]{1,30}$/;

export function parseTags(input: string): string[] | null {
  const tokens = input
    .split(/[\s,]+/)
    .map((part) => part.replace(/^#+/, '').toLowerCase())
    .filter(Boolean);

  if (tokens.some((tag) => !TAG_PATTERN.test(tag))) {
    return null;
  }

  return [...new Set(tokens)];
}

function compareDesc(a: TransactionRow, b: TransactionRow): number {
  if (a.created_at !== b.created_at) {
    return b.created_at > a.created_at ? 1 : -1;
  }
  if (a.hlc !== b.hlc) {
    return b.hlc > a.hlc ? 1 : -1;
  }
  if (a.id !== b.id) {
    return b.id > a.id ? 1 : -1;
  }
  return 0;
}

export function recentTags(txs: TransactionRow[], limit = 5): string[] {
  if (limit <= 0) {
    return [];
  }

  const ordered = txs
    .filter((tx) => tx.deleted_at === null && tx.tags.length > 0)
    .sort(compareDesc);

  const seen = new Set<string>();
  const result: string[] = [];

  for (const tx of ordered) {
    for (const tag of tx.tags) {
      if (!seen.has(tag)) {
        seen.add(tag);
        result.push(tag);
        if (result.length >= limit) {
          return result;
        }
      }
    }
  }

  return result;
}

export function tagTotal(txs: TransactionRow[], tag: string): bigint {
  let total = 0n;
  for (const tx of txs) {
    if (
      tx.deleted_at === null &&
      tx.kind === 'expense' &&
      tx.tags.includes(tag)
    ) {
      total += toAmount(tx.amount);
    }
  }
  return total;
}
