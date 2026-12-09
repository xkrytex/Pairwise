import type { SupabaseClient } from '@supabase/supabase-js';
import type { SyncRow, SyncedTable } from './tables';

export type SyncErrorCode =
  | 'CLOCK_AHEAD'
  | 'NOT_MEMBER'
  | 'UNKNOWN_TABLE'
  | 'NETWORK'
  | 'UNKNOWN';

export class SyncError extends Error {
  readonly code: SyncErrorCode;

  constructor(code: SyncErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'SyncError';
    this.code = code;
  }
}

export interface SyncTransport {
  applyChanges(
    table: SyncedTable,
    rows: unknown[],
  ): Promise<{ applied: string[]; rejected: string[] }>;
  fetchChanges(
    table: SyncedTable,
    afterSeq: number,
    limit: number,
  ): Promise<SyncRow[]>;
}

export const MONEY_COLUMNS_BY_TABLE: Record<SyncedTable, readonly string[]> = {
  wallets: ['opening_balance'],
  categories: [],
  goals: ['target_amount', 'monthly_contribution', 'opening_amount'],
  recurring_rules: ['amount', 'loan_principal'],
  debts: [],
  transactions: ['amount'],
  budgets: ['amount'],
  period_closes: ['leftover_moved'],
};

const NETWORK_ERROR_PATTERN =
  /^(typeerror|fetcherror|aborterror|timeouterror):|\b(fetch|network|offline|connection|econnrefused|enotfound|etimedout|err_network|load failed|failed to fetch)\b/i;

export function extractErrorMessage(err: unknown): string {
  if (err instanceof Error) {
    return err.message || err.name;
  }
  if (typeof err === 'object' && err !== null) {
    const record = err as Record<string, unknown>;
    const parts = [record.message, record.details, record.hint]
      .filter((part): part is string => typeof part === 'string' && part.length > 0);
    if (parts.length > 0) {
      return parts.join(' ');
    }
  }
  return String(err);
}

export function isNetworkError(err: unknown, message: string): boolean {
  if (err instanceof TypeError) {
    return true;
  }
  if (
    err instanceof Error &&
    (err.name === 'AbortError' ||
      err.name === 'TimeoutError' ||
      err.name === 'FetchError' ||
      err.name === 'AuthRetryableFetchError')
  ) {
    return true;
  }
  return NETWORK_ERROR_PATTERN.test(message);
}

function mapSyncError(err: unknown): SyncError {
  if (err instanceof SyncError) {
    return err;
  }

  const message = extractErrorMessage(err);

  if (message.includes('CLOCK_AHEAD')) {
    return new SyncError('CLOCK_AHEAD', message, { cause: err });
  }
  if (message.includes('NOT_MEMBER')) {
    return new SyncError('NOT_MEMBER', message, { cause: err });
  }
  if (message.includes('UNKNOWN_TABLE')) {
    return new SyncError('UNKNOWN_TABLE', message, { cause: err });
  }
  if (isNetworkError(err, message)) {
    return new SyncError('NETWORK', message, { cause: err });
  }

  return new SyncError('UNKNOWN', message, { cause: err });
}

export function serializeRowForApply(table: SyncedTable, row: unknown): unknown {
  if (typeof row !== 'object' || row === null) {
    return row;
  }
  const copy: Record<string, unknown> = { ...(row as Record<string, unknown>) };
  for (const column of MONEY_COLUMNS_BY_TABLE[table]) {
    if (copy[column] !== undefined && copy[column] !== null) {
      copy[column] = String(copy[column]);
    }
  }
  return copy;
}

export function normalizeFetchedRow(table: SyncedTable, row: unknown): SyncRow {
  const record: Record<string, unknown> = { ...(row as Record<string, unknown>) };
  for (const column of MONEY_COLUMNS_BY_TABLE[table]) {
    if (record[column] !== undefined && record[column] !== null) {
      record[column] = String(record[column]);
    }
  }
  record.server_seq = Number(record.server_seq);
  return record as SyncRow;
}

export function createSupabaseTransport(client: SupabaseClient): SyncTransport {
  return {
    async applyChanges(table, rows) {
      try {
        const serializedRows = rows.map((row) => serializeRowForApply(table, row));
        const { data, error } = await client.rpc('apply_changes', {
          p_table: table,
          p_rows: serializedRows,
        });

        if (error) {
          throw mapSyncError(error);
        }

        const payload = (data ?? {}) as { applied?: unknown; rejected?: unknown };
        return {
          applied: Array.isArray(payload.applied)
            ? payload.applied.map(String)
            : [],
          rejected: Array.isArray(payload.rejected)
            ? payload.rejected.map(String)
            : [],
        };
      } catch (err) {
        throw mapSyncError(err);
      }
    },

    async fetchChanges(table, afterSeq, limit) {
      try {
        const { data, error } = await client
          .from(table)
          .select('*')
          .gt('server_seq', afterSeq)
          .order('server_seq', { ascending: true })
          .limit(limit);

        if (error) {
          throw mapSyncError(error);
        }

        const rows = Array.isArray(data) ? data : [];
        return rows.map((row) => normalizeFetchedRow(table, row));
      } catch (err) {
        throw mapSyncError(err);
      }
    },
  };
}
