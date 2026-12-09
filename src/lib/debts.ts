import { toAmount, type DebtRow, type TransactionRow } from '../sync/tables';

export function debtRemaining(debt: DebtRow, txs: TransactionRow[]): bigint {
  let sum = 0n;
  for (const tx of txs) {
    if (tx.deleted_at !== null || tx.debt_id !== debt.id) {
      continue;
    }
    sum += toAmount(tx.amount);
  }
  return debt.direction === 'lent' ? -sum : sum;
}
