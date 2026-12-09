import {
  toAmount,
  type CategoryRow,
  type TransactionRow,
  type WalletRow,
} from '../sync/tables';
import { formatRupiah } from './money';
import type { Period } from './period';
import { categoriesLabel } from './splits';

export type TxView = {
  title: string;
  meta: string;
  amount: string;
  sign: '+' | '-' | '';
};

export type TxContext = {
  wallets: Map<string, WalletRow>;
  categories: Map<string, CategoryRow>;
  members: Map<string, string>;
  meId: string;
};

export type TxFilter = {
  q: string;
  type: 'all' | 'out' | 'in' | 'move';
  walletId: string | null;
};

export function walletBalance(w: WalletRow, txs: TransactionRow[]): bigint {
  let balance = toAmount(w.opening_balance);
  for (const tx of txs) {
    if (tx.deleted_at !== null) {
      continue;
    }
    switch (tx.kind) {
      case 'income':
        if (tx.wallet_id === w.id) {
          balance += toAmount(tx.amount);
        }
        break;
      case 'expense':
        if (tx.wallet_id === w.id) {
          balance -= toAmount(tx.amount);
        }
        break;
      case 'transfer': {
        const amt = toAmount(tx.amount);
        if (tx.wallet_id === w.id) {
          balance -= amt;
        }
        if (tx.to_wallet_id === w.id) {
          balance += amt;
        }
        break;
      }
      case 'adjustment':
        if (tx.wallet_id === w.id) {
          balance += toAmount(tx.amount);
        }
        break;
    }
  }
  return balance;
}

export function isDailyWallet(w: WalletRow): boolean {
  return w.kind === 'cash' || w.kind === 'bank' || w.kind === 'ewallet';
}

export function isSavingsWallet(w: WalletRow): boolean {
  return w.kind === 'savings';
}

export function isMovableWallet(w: WalletRow): boolean {
  return isDailyWallet(w) || w.kind === 'holding';
}

export function sortWallets(wallets: WalletRow[]): WalletRow[] {
  return [...wallets].sort(
    (a, b) =>
      a.sort_order - b.sort_order || a.created_at.localeCompare(b.created_at),
  );
}

export function inPeriod(tx: TransactionRow, p: Period): boolean {
  return (
    tx.deleted_at === null &&
    tx.occurred_on >= p.start &&
    tx.occurred_on <= p.end
  );
}

export function spentInPeriod(txs: TransactionRow[], p: Period): bigint {
  let total = 0n;
  for (const tx of txs) {
    if (tx.kind === 'expense' && inPeriod(tx, p)) {
      total += toAmount(tx.amount);
    }
  }
  return total;
}

function walletName(wallets: Map<string, WalletRow>, id: string | null): string {
  if (!id) {
    return 'dompet terhapus';
  }
  const wallet = wallets.get(id);
  return wallet && wallet.deleted_at === null ? wallet.name : 'dompet terhapus';
}

function activeCategoryName(
  categories: Map<string, CategoryRow>,
  id: string | null,
): string | null {
  if (!id) {
    return null;
  }
  const category = categories.get(id);
  return category && category.deleted_at === null ? category.name : null;
}

function formatWho(
  paidBy: string | null,
  members: Map<string, string>,
  meId: string,
): string | null {
  if (paidBy === null) {
    return null;
  }
  if (paidBy === meId) {
    return 'Kamu';
  }
  return members.get(paidBy) ?? 'Pasangan';
}

function joinMeta(parts: Array<string | null>): string {
  return parts
    .filter((part): part is string => part !== null && part.length > 0)
    .join(', ');
}

export function describeTx(tx: TransactionRow, ctx: TxContext): TxView {
  const note = tx.note?.trim() ?? '';
  const amt = toAmount(tx.amount);
  const who = formatWho(tx.paid_by, ctx.members, ctx.meId);
  const fromWallet = walletName(ctx.wallets, tx.wallet_id);
  const tagsLabel =
    tx.tags.length > 0 ? tx.tags.map((tag) => `#${tag}`).join(' ') : null;

  switch (tx.kind) {
    case 'expense': {
      if (tx.goal_id !== null) {
        return {
          title: note || 'Biaya tahunan',
          meta: joinMeta(['Biaya tahunan', `dari ${fromWallet}`, who, tagsLabel]),
          amount: formatRupiah(amt),
          sign: '-',
        };
      }
      const catLabel =
        tx.rule_id !== null
          ? 'Tagihan'
          : tx.splits !== null && tx.splits.length >= 2
            ? categoriesLabel(
                tx.splits.map(
                  (part) =>
                    activeCategoryName(ctx.categories, part.category_id) ??
                    'Tanpa kategori',
                ),
              )
            : (activeCategoryName(ctx.categories, tx.category_id) ??
              'Tanpa kategori');
      return {
        title: note || catLabel,
        meta: joinMeta([catLabel, fromWallet, who, tagsLabel]),
        amount: formatRupiah(amt),
        sign: '-',
      };
    }
    case 'income': {
      const catName = activeCategoryName(ctx.categories, tx.category_id);
      return {
        title: note || catName || 'Uang masuk',
        meta: joinMeta([`Uang masuk ke ${fromWallet}`, who, tagsLabel]),
        amount: `+${formatRupiah(amt)}`,
        sign: '+',
      };
    }
    case 'transfer': {
      const toWallet = walletName(ctx.wallets, tx.to_wallet_id);
      return {
        title: note || 'Pindah uang',
        meta: joinMeta([`${fromWallet} ke ${toWallet}`, who, tagsLabel]),
        amount: formatRupiah(amt),
        sign: '',
      };
    }
    case 'adjustment': {
      const sign = amt > 0n ? '+' : amt < 0n ? '-' : '';
      return {
        title: note || 'Koreksi saldo',
        meta: joinMeta([fromWallet, who, tagsLabel]),
        amount: amt > 0n ? `+${formatRupiah(amt)}` : formatRupiah(amt),
        sign,
      };
    }
  }
}

export function matchesFilter(
  tx: TransactionRow,
  view: TxView,
  f: TxFilter,
): boolean {
  if (f.type === 'out' && tx.kind !== 'expense') {
    return false;
  }
  if (f.type === 'in' && tx.kind !== 'income') {
    return false;
  }
  if (f.type === 'move' && tx.kind !== 'transfer' && tx.kind !== 'adjustment') {
    return false;
  }

  if (
    f.walletId !== null &&
    tx.wallet_id !== f.walletId &&
    tx.to_wallet_id !== f.walletId
  ) {
    return false;
  }

  const q = f.q.trim().toLowerCase();
  if (q.length > 0) {
    if (q.startsWith('#')) {
      const prefix = q.replace(/^#+/, '');
      if (prefix.length === 0) {
        return tx.tags.length > 0;
      }
      return tx.tags.some((tag) => tag.toLowerCase().startsWith(prefix));
    }
    const haystack =
      `${view.title} ${view.meta} ${view.amount} ${tx.note ?? ''}`.toLowerCase();
    if (!haystack.includes(q)) {
      return false;
    }
  }

  return true;
}
