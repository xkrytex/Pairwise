import type { LocalDate } from '../lib/dates';

export const SYNCED_TABLES = [
  'wallets',
  'categories',
  'goals',
  'recurring_rules',
  'debts',
  'transactions',
  'budgets',
  'period_closes',
] as const;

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
  | 'holding'
  | 'savings';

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

export type GoalKind = 'emergency' | 'regular' | 'annual';

export type GoalRow = SyncMetaColumns & {
  name: string;
  kind: GoalKind;
  target_amount: string | null;
  target_months: number | null;
  deadline: string | null;
  monthly_contribution: string;
  opening_amount: string;
  sort_order: number;
};

export type RecurringRuleRow = SyncMetaColumns & {
  name: string;
  amount: string;
  day_of_month: number;
  wallet_id: string | null;
  category_id: string | null;
  is_subscription: boolean;
  remaining_count: number | null;
  loan_principal: string | null;
  loan_total_count: number | null;
  sort_order: number;
};

export type DebtDirection = 'owe' | 'lent';

export type DebtRow = SyncMetaColumns & {
  name: string;
  direction: DebtDirection;
  promise: string | null;
  sort_order: number;
};

export type TransactionKind = 'income' | 'expense' | 'transfer' | 'adjustment';

export type SplitPart = {
  category_id: string;
  amount: string;
};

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
  splits: SplitPart[] | null;
  goal_id: string | null;
  rule_id: string | null;
  debt_id: string | null;
};

export type BudgetRow = SyncMetaColumns & {
  category_id: string;
  period_start: LocalDate;
  amount: string;
};

export type PeriodCloseRow = SyncMetaColumns & {
  period_start: LocalDate;
  leftover_moved: string;
  goal_id: string | null;
};

export type TableRowMap = {
  wallets: WalletRow;
  categories: CategoryRow;
  goals: GoalRow;
  recurring_rules: RecurringRuleRow;
  debts: DebtRow;
  transactions: TransactionRow;
  budgets: BudgetRow;
  period_closes: PeriodCloseRow;
};

export type RowFor<T extends SyncedTable> = TableRowMap[T];

export type SyncRow =
  | WalletRow
  | CategoryRow
  | GoalRow
  | RecurringRuleRow
  | DebtRow
  | TransactionRow
  | BudgetRow
  | PeriodCloseRow;

const AMOUNT_PATTERN = /^-?\d+$/;

export function toAmount(s: string): bigint {
  if (!AMOUNT_PATTERN.test(s)) {
    throw new RangeError(`Invalid integer amount string: ${s}`);
  }
  return BigInt(s);
}
