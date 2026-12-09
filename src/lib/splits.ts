import { toAmount, type SplitPart, type TransactionRow } from '../sync/tables';
import { inPeriod } from './ledger';
import { formatRupiah } from './money';
import type { Period } from './period';

export type SplitInputRow = {
  categoryId: string | null;
  amount: bigint | null;
};

export type SplitResult =
  | { ok: true; parts: SplitPart[] }
  | { ok: false; message: string; focusIndex: number | null };

export function resolveSplit(
  total: bigint,
  rows: SplitInputRow[],
  categoryName: (id: string) => string,
): SplitResult {
  if (rows.length < 2) {
    return {
      ok: false,
      message: 'Pilih minimal dua bagian kategori.',
      focusIndex: null,
    };
  }

  const missingCatIndex = rows.findIndex((row) => !row.categoryId);
  if (missingCatIndex >= 0) {
    return {
      ok: false,
      message: 'Pilih kategori untuk setiap bagian.',
      focusIndex: missingCatIndex,
    };
  }

  const seenCategories = new Set<string>();
  for (let i = 0; i < rows.length; i += 1) {
    const categoryId = rows[i].categoryId as string;
    if (seenCategories.has(categoryId)) {
      return {
        ok: false,
        message: `Kategori ${categoryName(categoryId)} dipilih dua kali. Gabungkan jumlahnya di satu bagian.`,
        focusIndex: i,
      };
    }
    seenCategories.add(categoryId);
  }

  const nonPositiveIndex = rows.findIndex(
    (row) => row.amount !== null && row.amount <= 0n,
  );
  if (nonPositiveIndex >= 0) {
    return {
      ok: false,
      message: 'Jumlah setiap bagian harus lebih dari 0. Contoh: 38rb.',
      focusIndex: nonPositiveIndex,
    };
  }

  const emptyIndices: number[] = [];
  let filledSum = 0n;
  for (let i = 0; i < rows.length; i += 1) {
    const amount = rows[i].amount;
    if (amount === null) {
      emptyIndices.push(i);
    } else {
      filledSum += amount;
    }
  }

  if (emptyIndices.length > 1) {
    return {
      ok: false,
      message:
        'Isi jumlah setiap bagian. Satu bagian boleh dikosongkan, nanti diisi sisanya.',
      focusIndex: emptyIndices[0],
    };
  }

  if (emptyIndices.length === 1) {
    const emptyIndex = emptyIndices[0];
    if (filledSum >= total) {
      return {
        ok: false,
        message: `Bagian lain sudah ${formatRupiah(filledSum)}, tidak ada sisa untuk bagian yang kosong.`,
        focusIndex: emptyIndex,
      };
    }

    const parts = rows.map((row, index) => ({
      category_id: row.categoryId as string,
      amount: (index === emptyIndex
        ? total - filledSum
        : (row.amount as bigint)
      ).toString(),
    }));
    return { ok: true, parts };
  }

  if (filledSum !== total) {
    const diff = filledSum > total ? filledSum - total : total - filledSum;
    return {
      ok: false,
      message: `Jumlah semua bagian ${formatRupiah(filledSum)}, belum sama dengan ${formatRupiah(total)}. Selisih ${formatRupiah(diff)}.`,
      focusIndex: null,
    };
  }

  return {
    ok: true,
    parts: rows.map((row) => ({
      category_id: row.categoryId as string,
      amount: (row.amount as bigint).toString(),
    })),
  };
}

export function splitReading(
  total: bigint | null,
  rows: SplitInputRow[],
): string {
  if (total === null || total <= 0n) {
    return 'Tulis jumlah total dulu di atas.';
  }

  let known = 0n;
  let emptyCount = 0;
  for (const row of rows) {
    if (row.amount === null) {
      emptyCount += 1;
    } else {
      known += row.amount;
    }
  }

  const rest = total - known;
  if (rest < 0n) {
    return `Bagiannya lebih ${formatRupiah(-rest)} dari jumlah total.`;
  }
  if (rest === 0n) {
    return 'Terbagi semua.';
  }
  if (emptyCount === 1) {
    return `Sisa ${formatRupiah(rest)} masuk ke bagian yang masih kosong.`;
  }
  return `Terbagi ${formatRupiah(known)} dari ${formatRupiah(total)}. Sisa ${formatRupiah(rest)} belum dibagi.`;
}

export function categoryPart(tx: TransactionRow, categoryId: string): bigint {
  if (
    tx.deleted_at !== null ||
    tx.kind !== 'expense' ||
    tx.goal_id !== null
  ) {
    return 0n;
  }
  if (tx.splits !== null && tx.splits.length > 0) {
    let total = 0n;
    for (const part of tx.splits) {
      if (part.category_id === categoryId) {
        total += toAmount(part.amount);
      }
    }
    return total;
  }
  return tx.category_id === categoryId ? toAmount(tx.amount) : 0n;
}

export function spentByCategory(
  txs: TransactionRow[],
  p: Period,
): Map<string, bigint> {
  const totals = new Map<string, bigint>();

  for (const tx of txs) {
    // Recurring bill and annual cost payments are budgeted separately from variable category plans.
    if (
      tx.kind !== 'expense' ||
      tx.rule_id !== null ||
      tx.goal_id !== null ||
      !inPeriod(tx, p)
    ) {
      continue;
    }

    if (tx.splits !== null && tx.splits.length > 0) {
      for (const part of tx.splits) {
        totals.set(
          part.category_id,
          (totals.get(part.category_id) ?? 0n) + toAmount(part.amount),
        );
      }
    } else if (tx.category_id !== null) {
      totals.set(
        tx.category_id,
        (totals.get(tx.category_id) ?? 0n) + toAmount(tx.amount),
      );
    }
  }

  return totals;
}

export function categoriesLabel(names: string[]): string {
  if (names.length === 0) {
    return '';
  }
  if (names.length === 1) {
    return names[0];
  }
  if (names.length === 2) {
    return `${names[0]} dan ${names[1]}`;
  }
  return `${names[0]}, ${names[1]}, dan ${names.length - 2} lainnya`;
}

export function remapCategory(
  tx: TransactionRow,
  fromId: string,
  toId: string,
): Pick<TransactionRow, 'category_id' | 'splits'> {
  if (tx.splits !== null && tx.splits.length > 0) {
    const merged = new Map<string, bigint>();
    for (const part of tx.splits) {
      const nextCategoryId =
        part.category_id === fromId ? toId : part.category_id;
      merged.set(
        nextCategoryId,
        (merged.get(nextCategoryId) ?? 0n) + toAmount(part.amount),
      );
    }

    const entries = [...merged.entries()];
    if (entries.length <= 1) {
      return {
        category_id: entries[0]?.[0] ?? null,
        splits: null,
      };
    }

    return {
      category_id: entries[0][0],
      splits: entries.map(([category_id, amount]) => ({
        category_id,
        amount: amount.toString(),
      })),
    };
  }

  return {
    category_id: tx.category_id === fromId ? toId : tx.category_id,
    splits: null,
  };
}
