export const SYNCED_TABLES = ['wallets', 'categories', 'transactions'] as const;

export type SyncedTable = (typeof SYNCED_TABLES)[number];

type SyncMetaColumns = {
  id: string;
  household_id: string;
  hlc: string;
  updated_by: string | null;
  deleted_at: string | null;
  server_seq: number;
  created_at: string;
};

export type WalletKind =
  | 'cash'
  | 'bank'
  | 'ewallet'
  | 'credit_card'
  | 'paylater'
  | 'investment'
  | 'gold'
  | 'receivable'
  | 'debt'
  | 'arisan'
  | 'holding';

export type WalletRow = SyncMetaColumns & {
  name: string;
  kind: WalletKind;
  owner_user_id: string | null;
  currency: string;
  // Money fields are stored as decimal integer strings because IndexedDB structured cloning may not preserve bigint consistently.
  opening_balance: string;
  reconciled_on: string | null;
  sort_order: number;
};

export type CategoryKind = 'income' | 'expense';

export type CategoryGroupKind = 'needs' | 'wants' | 'savings';

export type CategoryRow = SyncMetaColumns & {
  name: string;
  kind: CategoryKind;
  parent_id: string | null;
  icon: string | null;
  group_kind: CategoryGroupKind | null;
  sort_order: number;
};

export type TransactionKind = 'income' | 'expense' | 'transfer' | 'adjustment';

export type TransactionRow = SyncMetaColumns & {
  kind: TransactionKind;
  occurred_on: string;
  wallet_id: string;
  to_wallet_id: string | null;
  amount: string;
  category_id: string | null;
  paid_by: string | null;
  note: string | null;
  tags: string[];
  parent_id: string | null;
};

export type TableRowMap = {
  wallets: WalletRow;
  categories: CategoryRow;
  transactions: TransactionRow;
};

export type RowFor<T extends SyncedTable> = TableRowMap[T];

export type SyncRow = WalletRow | CategoryRow | TransactionRow;

const AMOUNT_PATTERN = /^-?\d+$/;

export function toAmount(s: string): bigint {
  if (!AMOUNT_PATTERN.test(s)) {
    throw new RangeError(`Invalid integer amount string: ${s}`);
  }
  return BigInt(s);
}
