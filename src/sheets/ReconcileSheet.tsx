import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { getAppDatabase, notifySyncWrite } from '../auth/session';
import type { AppDatabase } from '../db/database';
import { findOrCreateSystemCategory } from '../household/defaults';
import type { Household } from '../household/household';
import { todayIn, type LocalDate } from '../lib/dates';
import { isMovableWallet, sortWallets, walletBalance } from '../lib/ledger';
import { formatRupiah, parseRupiah } from '../lib/money';
import { rankCategories } from '../lib/recent';
import { writeLocal } from '../sync/local-write';
import type {
  CategoryRow,
  TransactionRow,
  WalletRow,
} from '../sync/tables';
import {
  AmountField,
  Chips,
  SHEET_TITLE_ID,
  useToast,
} from '../ui/primitives';

export type SaveReconcileInput = {
  wallet: WalletRow;
  actual: bigint;
  current: bigint;
  reason?: 'forgot' | 'fix';
  categoryId?: string;
  date: LocalDate;
  userId: string;
  householdId: string;
};

export async function saveReconcile(
  db: AppDatabase,
  input: SaveReconcileInput,
): Promise<void> {
  const diff = input.actual - input.current;

  if (diff !== 0n) {
    if (!input.reason) {
      throw new Error('Pilih asal selisihnya dulu.');
    }
    if (diff < 0n && input.reason === 'forgot' && !input.categoryId) {
      throw new Error('Pilih kategori belanjanya dulu.');
    }
  }

  const nowMs = Date.now();
  const createdAt = new Date(nowMs).toISOString();

  await db.transaction(
    'rw',
    [db.wallets, db.categories, db.transactions, db.outbox, db.meta],
    async () => {
      const latestWallet =
        (await db.wallets.get(input.wallet.id)) ?? input.wallet;

      await writeLocal(
        db,
        'wallets',
        {
          ...latestWallet,
          reconciled_on: input.date,
        },
        nowMs,
      );

      if (diff === 0n) {
        return;
      }

      if (input.reason === 'forgot' && diff < 0n) {
        await writeLocal(
          db,
          'transactions',
          {
            id: crypto.randomUUID(),
            household_id: input.householdId,
            kind: 'expense',
            occurred_on: input.date,
            wallet_id: input.wallet.id,
            to_wallet_id: null,
            amount: (-diff).toString(),
            category_id: input.categoryId!,
            paid_by: input.userId,
            note: 'Belanja lupa dicatat',
            tags: [],
            parent_id: null,
            deleted_at: null,
            created_at: createdAt,
          },
          nowMs,
        );
      } else if (input.reason === 'forgot' && diff > 0n) {
        const unexpectedCategory = await findOrCreateSystemCategory(
          db,
          input.householdId,
          'Uang tak terduga',
          'income',
          null,
          nowMs,
        );

        await writeLocal(
          db,
          'transactions',
          {
            id: crypto.randomUUID(),
            household_id: input.householdId,
            kind: 'income',
            occurred_on: input.date,
            wallet_id: input.wallet.id,
            to_wallet_id: null,
            amount: diff.toString(),
            category_id: unexpectedCategory.id,
            paid_by: input.userId,
            note: 'Uang masuk lupa dicatat',
            tags: [],
            parent_id: null,
            deleted_at: null,
            created_at: createdAt,
          },
          nowMs,
        );
      } else {
        await writeLocal(
          db,
          'transactions',
          {
            id: crypto.randomUUID(),
            household_id: input.householdId,
            kind: 'adjustment',
            occurred_on: input.date,
            wallet_id: input.wallet.id,
            to_wallet_id: null,
            amount: diff.toString(),
            category_id: null,
            paid_by: input.userId,
            note: 'Koreksi saldo',
            tags: [],
            parent_id: null,
            deleted_at: null,
            created_at: createdAt,
          },
          nowMs,
        );
      }
    },
  );

  notifySyncWrite();
}

export type ReconcileSheetProps = {
  household: Household;
  userId: string;
  db?: AppDatabase;
  today?: LocalDate;
  defaultWalletId?: string;
  initialWalletId?: string;
  onClose: () => void;
};

type ReconcileQueryData =
  | {
      status: 'ready';
      wallets: WalletRow[];
      categories: CategoryRow[];
      transactions: TransactionRow[];
    }
  | { status: 'error' };

export function ReconcileSheet(props: ReconcileSheetProps) {
  const walletKey = props.initialWalletId ?? props.defaultWalletId ?? 'default';
  return <ReconcileSheetContent key={walletKey} {...props} />;
}

function ReconcileSheetContent({
  household,
  userId,
  db,
  today,
  defaultWalletId,
  initialWalletId,
  onClose,
}: ReconcileSheetProps) {
  const activeDb = db ?? getAppDatabase();
  const { say } = useToast();
  const currentToday = today ?? todayIn(household.timezone);

  const [pickedWalletId, setPickedWalletId] = useState<string | null>(
    initialWalletId ?? defaultWalletId ?? null,
  );
  const [actualInput, setActualInput] = useState('');
  const [reason, setReason] = useState<'forgot' | 'fix' | null>(null);
  const [pickedCategoryId, setPickedCategoryId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const submittingRef = useRef(false);
  const mountedRef = useRef(true);
  const amountRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const queryData = useLiveQuery(
    async (): Promise<ReconcileQueryData> => {
      try {
        const [wallets, categories, transactions] = await Promise.all([
          activeDb.wallets
            .where('household_id')
            .equals(household.id)
            .filter((w) => w.deleted_at === null)
            .toArray(),
          activeDb.categories
            .where('household_id')
            .equals(household.id)
            .filter((c) => c.deleted_at === null)
            .toArray(),
          activeDb.transactions
            .where('household_id')
            .equals(household.id)
            .filter((t) => t.deleted_at === null)
            .toArray(),
        ]);
        return {
          status: 'ready',
          wallets: sortWallets(wallets),
          categories,
          transactions,
        };
      } catch {
        return { status: 'error' };
      }
    },
    [activeDb, household.id],
  );

  const isLoading = queryData === undefined;
  const isReady = queryData?.status === 'ready';
  const loadError = queryData?.status === 'error';

  const movableWallets = useMemo(
    () => (isReady ? queryData.wallets.filter(isMovableWallet) : []),
    [isReady, queryData],
  );
  const categories = useMemo(
    () => (isReady ? queryData.categories : []),
    [isReady, queryData],
  );
  const transactions = useMemo(
    () => (isReady ? queryData.transactions : []),
    [isReady, queryData],
  );

  const expenseCategories = useMemo(
    () => rankCategories(categories, transactions, 'expense', currentToday),
    [categories, transactions, currentToday],
  );

  const selectedWallet =
    movableWallets.find((w) => w.id === pickedWalletId) ??
    movableWallets[0] ??
    null;

  const currentBalance = useMemo(
    () =>
      selectedWallet ? walletBalance(selectedWallet, transactions) : 0n,
    [selectedWallet, transactions],
  );

  const parsedActual = parseRupiah(actualInput);
  const hasActual = parsedActual !== null;
  const diff = hasActual ? parsedActual - currentBalance : 0n;
  const isNeg = diff < 0n;
  const diffText = isNeg ? formatRupiah(diff) : `+${formatRupiah(diff)}`;

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submittingRef.current) {
      return;
    }

    if (loadError) {
      setError('Belum bisa memuat data dompet. Coba lagi.');
      return;
    }

    const parsed = parseRupiah(actualInput);
    if (parsed === null || parsed < 0n) {
      setError('Tulis saldo sebenarnya dulu.');
      amountRef.current?.focus();
      return;
    }

    submittingRef.current = true;
    setSubmitting(true);
    setError('');

    try {
      let resolvedWallets = movableWallets;
      let resolvedCategories = categories;
      let resolvedTxs = transactions;
      if (!isReady) {
        const [fetchedWallets, fetchedCategories, fetchedTxs] =
          await Promise.all([
            activeDb.wallets
              .where('household_id')
              .equals(household.id)
              .filter((w) => w.deleted_at === null)
              .toArray(),
            activeDb.categories
              .where('household_id')
              .equals(household.id)
              .filter((c) => c.deleted_at === null)
              .toArray(),
            activeDb.transactions
              .where('household_id')
              .equals(household.id)
              .filter((t) => t.deleted_at === null)
              .toArray(),
          ]);
        resolvedWallets = sortWallets(fetchedWallets).filter(isMovableWallet);
        resolvedCategories = fetchedCategories;
        resolvedTxs = fetchedTxs;
      }

      const wallet =
        resolvedWallets.find((w) => w.id === pickedWalletId) ??
        resolvedWallets[0];
      if (!wallet) {
        if (mountedRef.current) {
          setError('Belum ada dompet yang bisa dicocokkan.');
        }
        return;
      }

      const liveCurrent = walletBalance(wallet, resolvedTxs);
      const liveDiff = parsed - liveCurrent;

      if (liveDiff !== 0n) {
        if (!reason) {
          if (mountedRef.current) {
            setError('Pilih asal selisihnya dulu.');
          }
          return;
        }
        const activeExpenseCats = resolvedCategories.filter(
          (c) => c.deleted_at === null && c.kind === 'expense',
        );
        const validCategory =
          pickedCategoryId &&
          activeExpenseCats.some((c) => c.id === pickedCategoryId)
            ? pickedCategoryId
            : null;
        if (reason === 'forgot' && liveDiff < 0n && !validCategory) {
          if (mountedRef.current) {
            setError('Pilih kategori belanjanya dulu.');
          }
          return;
        }
      }

      await saveReconcile(activeDb, {
        wallet,
        actual: parsed,
        current: liveCurrent,
        reason: liveDiff === 0n ? undefined : (reason ?? undefined),
        categoryId:
          reason === 'forgot' && liveDiff < 0n
            ? (pickedCategoryId ?? undefined)
            : undefined,
        date: currentToday,
        userId,
        householdId: household.id,
      });

      if (mountedRef.current) {
        onClose();
      }
      say(
        liveDiff !== 0n
          ? `Saldo ${wallet.name} sekarang ${formatRupiah(parsed)}, sama dengan saldo sebenarnya.`
          : `Saldo ${wallet.name} cocok.`,
      );
    } catch (err) {
      console.error(err);
      if (mountedRef.current) {
        setError('Belum bisa disimpan. Coba lagi.');
      }
    } finally {
      submittingRef.current = false;
      if (mountedRef.current) {
        setSubmitting(false);
      }
    }
  }

  return (
    <>
      <h2 id={SHEET_TITLE_ID}>Cocokkan saldo</h2>

      <form id="rform" noValidate onSubmit={(event) => void handleSubmit(event)}>
        {loadError ? (
          <p className="plain meta">Gagal memuat daftar dompet.</p>
        ) : isLoading ? (
          <p className="plain meta">Memuat pilihan...</p>
        ) : movableWallets.length === 0 ? (
          <p className="plain meta">Belum ada dompet yang bisa dicocokkan.</p>
        ) : (
          <>
            <Chips
              legend="Dompet"
              options={movableWallets.map((w) => ({
                value: w.id,
                label: w.name,
              }))}
              value={selectedWallet?.id ?? null}
              onChange={(next) => {
                setPickedWalletId(next);
                if (error) setError('');
              }}
            />

            <p className="num" id="rnow">
              Saldo di Pairwise <strong>{formatRupiah(currentBalance)}</strong>.
              Buka aplikasi bank atau hitung uang tunai, lalu tulis saldo
              sebenarnya.
            </p>
          </>
        )}

        <AmountField
          id="reconcile-amt"
          label="Saldo sebenarnya"
          value={actualInput}
          onChange={(next) => {
            setActualInput(next);
            if (error) setError('');
          }}
          placeholder="1,2jt"
          autoFocus
          inputRef={amountRef}
        />

        {hasActual && selectedWallet ? (
          diff === 0n ? (
            <p className="plain ok" style={{ marginBottom: '.75rem' }}>
              Saldo cocok.
            </p>
          ) : (
            <div>
              <p className="plain" style={{ marginBottom: '.5rem' }}>
                <strong className="num">{`Selisih ${diffText}`}</strong>. Dari
                mana selisihnya?
              </p>

              <div
                className="card"
                role="radiogroup"
                aria-label="Asal selisih"
                style={{ marginBottom: '.75rem' }}
              >
                <label className="radio">
                  <input
                    type="radio"
                    name="rwhy"
                    value="forgot"
                    checked={reason === 'forgot'}
                    onChange={() => {
                      setReason('forgot');
                      if (error) setError('');
                    }}
                  />
                  <span>
                    <span className="name">
                      {isNeg
                        ? 'Ada belanja yang lupa dicatat'
                        : 'Ada uang masuk yang lupa dicatat'}
                    </span>
                    <span className="meta">
                      {isNeg
                        ? 'Dihitung sebagai belanja di kategori yang dipilih.'
                        : 'Dihitung sebagai uang masuk.'}
                    </span>
                  </span>
                </label>

                <label className="radio">
                  <input
                    type="radio"
                    name="rwhy"
                    value="fix"
                    checked={reason === 'fix'}
                    onChange={() => {
                      setReason('fix');
                      if (error) setError('');
                    }}
                  />
                  <span>
                    <span className="name">Koreksi saldo saja</span>
                    <span className="meta">
                      Tidak dihitung sebagai belanja atau uang masuk.
                    </span>
                  </span>
                </label>
              </div>

              {reason === 'forgot' && isNeg ? (
                expenseCategories.length > 0 ? (
                  <Chips
                    legend="Kategori"
                    options={expenseCategories.map((c) => ({
                      value: c.id,
                      label: c.name,
                    }))}
                    value={pickedCategoryId}
                    onChange={(next) => {
                      setPickedCategoryId(next);
                      if (error) setError('');
                    }}
                  />
                ) : (
                  <p className="plain meta">Belum ada kategori pengeluaran.</p>
                )
              ) : null}
            </div>
          )
        ) : null}

        <p className="err" role={error ? 'alert' : undefined}>
          {error}
        </p>

        <div className="sheet-act">
          <button
            type="button"
            className="secondary"
            onClick={onClose}
            disabled={submitting}
          >
            Batal
          </button>
          <button type="submit" className="primary" disabled={submitting}>
            Simpan
          </button>
        </div>
      </form>
    </>
  );
}
