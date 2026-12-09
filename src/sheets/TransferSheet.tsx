import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { getAppDatabase, notifySyncWrite } from '../auth/session';
import type { AppDatabase } from '../db/database';
import { findOrCreateSystemCategory } from '../household/defaults';
import type { Household } from '../household/household';
import { todayIn, type LocalDate } from '../lib/dates';
import { isMovableWallet, sortWallets, walletBalance } from '../lib/ledger';
import { formatRupiah, parseRupiah } from '../lib/money';
import { writeLocal } from '../sync/local-write';
import type { TransactionRow, WalletRow } from '../sync/tables';
import {
  AmountField,
  Chips,
  SHEET_TITLE_ID,
  useToast,
} from '../ui/primitives';

export type SaveTransferInput = {
  householdId: string;
  fromId: string;
  toId: string;
  amount: bigint;
  fee: bigint;
  date: LocalDate;
  userId: string;
  note?: string;
};

export async function saveTransfer(
  db: AppDatabase,
  input: SaveTransferInput,
): Promise<void> {
  if (!input.fromId || !input.toId) {
    throw new Error('Pilih dompet asal dan tujuan dulu.');
  }
  if (input.fromId === input.toId) {
    throw new Error('Dompet asal dan tujuan tidak boleh sama.');
  }
  if (input.amount <= 0n) {
    throw new RangeError('Transfer amount must be positive.');
  }
  if (input.fee < 0n) {
    throw new RangeError('Transfer fee cannot be negative.');
  }

  const nowMs = Date.now();
  const createdAt = new Date(nowMs).toISOString();
  const transferId = crypto.randomUUID();
  const trimmedNote = input.note?.trim() ?? '';

  await db.transaction(
    'rw',
    [db.categories, db.transactions, db.outbox, db.meta],
    async () => {
      await writeLocal(
        db,
        'transactions',
        {
          id: transferId,
          household_id: input.householdId,
          kind: 'transfer',
          occurred_on: input.date,
          wallet_id: input.fromId,
          to_wallet_id: input.toId,
          amount: input.amount.toString(),
          category_id: null,
          paid_by: input.userId,
          note: trimmedNote.length > 0 ? trimmedNote : null,
          tags: [],
          parent_id: null,
          deleted_at: null,
          created_at: createdAt,
        },
        nowMs,
      );

      if (input.fee > 0n) {
        const feeCategory = await findOrCreateSystemCategory(
          db,
          input.householdId,
          'Biaya admin bank',
          'expense',
          'needs',
          nowMs,
        );

        await writeLocal(
          db,
          'transactions',
          {
            id: crypto.randomUUID(),
            household_id: input.householdId,
            kind: 'expense',
            occurred_on: input.date,
            wallet_id: input.fromId,
            to_wallet_id: null,
            amount: input.fee.toString(),
            category_id: feeCategory.id,
            paid_by: input.userId,
            note: 'Biaya admin bank',
            tags: [],
            parent_id: transferId,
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

export type TransferSheetProps = {
  household: Household;
  userId: string;
  db?: AppDatabase;
  today?: LocalDate;
  defaultFromId?: string;
  onClose: () => void;
};

type TransferQueryData =
  | { status: 'ready'; wallets: WalletRow[]; transactions: TransactionRow[] }
  | { status: 'error' };

export function TransferSheet({
  household,
  userId,
  db,
  today,
  defaultFromId,
  onClose,
}: TransferSheetProps) {
  const activeDb = db ?? getAppDatabase();
  const { say } = useToast();
  const currentToday = today ?? todayIn(household.timezone);

  const [pickedFromId, setPickedFromId] = useState<string | null>(
    defaultFromId ?? null,
  );
  const [pickedToId, setPickedToId] = useState<string | null>(null);
  const [amountInput, setAmountInput] = useState('');
  const [feeInput, setFeeInput] = useState('');
  const [noteInput, setNoteInput] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const submittingRef = useRef(false);
  const mountedRef = useRef(true);
  const amountRef = useRef<HTMLInputElement | null>(null);
  const feeRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const queryData = useLiveQuery(
    async (): Promise<TransferQueryData> => {
      try {
        const [wallets, transactions] = await Promise.all([
          activeDb.wallets
            .where('household_id')
            .equals(household.id)
            .filter((w) => w.deleted_at === null)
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
  const transactions = useMemo(
    () => (isReady ? queryData.transactions : []),
    [isReady, queryData],
  );

  const effectiveFromId =
    pickedFromId && movableWallets.some((w) => w.id === pickedFromId)
      ? pickedFromId
      : (movableWallets[0]?.id ?? '');

  const effectiveToId =
    pickedToId && movableWallets.some((w) => w.id === pickedToId)
      ? pickedToId
      : (movableWallets.find((w) => w.id !== effectiveFromId)?.id ??
        movableWallets[0]?.id ??
        '');

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submittingRef.current) {
      return;
    }

    if (loadError) {
      setError('Belum bisa memuat daftar dompet. Coba lagi.');
      return;
    }

    submittingRef.current = true;
    setSubmitting(true);
    setError('');

    try {
      let resolvedWallets = movableWallets;
      let resolvedTxs = transactions;
      if (!isReady) {
        const [fetchedWallets, fetchedTxs] = await Promise.all([
          activeDb.wallets
            .where('household_id')
            .equals(household.id)
            .filter((w) => w.deleted_at === null)
            .toArray(),
          activeDb.transactions
            .where('household_id')
            .equals(household.id)
            .filter((t) => t.deleted_at === null)
            .toArray(),
        ]);
        resolvedWallets = sortWallets(fetchedWallets).filter(isMovableWallet);
        resolvedTxs = fetchedTxs;
      }

      if (resolvedWallets.length < 2) {
        if (mountedRef.current) {
          setError('Butuh minimal dua dompet untuk memindahkan uang.');
        }
        return;
      }

      const fromId =
        pickedFromId && resolvedWallets.some((w) => w.id === pickedFromId)
          ? pickedFromId
          : resolvedWallets[0].id;
      const toId =
        pickedToId && resolvedWallets.some((w) => w.id === pickedToId)
          ? pickedToId
          : (resolvedWallets.find((w) => w.id !== fromId)?.id ??
            resolvedWallets[0].id);

      if (fromId === toId) {
        if (mountedRef.current) {
          setError('Dompet asal dan tujuan tidak boleh sama.');
        }
        return;
      }

      const parsedAmount = parseRupiah(amountInput);
      if (parsedAmount === null || parsedAmount <= 0n) {
        if (mountedRef.current) {
          setError('Tulis jumlahnya dulu.');
          amountRef.current?.focus();
        }
        return;
      }

      const trimmedFee = feeInput.trim();
      const parsedFee = trimmedFee.length === 0 ? 0n : parseRupiah(trimmedFee);
      if (parsedFee === null || parsedFee < 0n) {
        if (mountedRef.current) {
          setError('Biaya admin belum terbaca. Contoh: 2.500.');
          feeRef.current?.focus();
        }
        return;
      }

      const trimmedNote = noteInput.trim();
      if (trimmedNote.length > 500) {
        if (mountedRef.current) {
          setError('Catatan maksimal 500 karakter.');
        }
        return;
      }

      const fromWallet = resolvedWallets.find((w) => w.id === fromId);
      const toWallet = resolvedWallets.find((w) => w.id === toId);
      if (!fromWallet || !toWallet) {
        if (mountedRef.current) {
          setError('Pilih dompet asal dan tujuan dulu.');
        }
        return;
      }

      const fromBalance = walletBalance(fromWallet, resolvedTxs);
      if (parsedAmount + parsedFee > fromBalance) {
        if (mountedRef.current) {
          setError(
            `Saldo ${fromWallet.name} hanya ${formatRupiah(fromBalance)}.`,
          );
        }
        return;
      }

      await saveTransfer(activeDb, {
        householdId: household.id,
        fromId,
        toId,
        amount: parsedAmount,
        fee: parsedFee,
        date: currentToday,
        userId,
        note: trimmedNote,
      });

      if (mountedRef.current) {
        onClose();
      }
      say(
        `${formatRupiah(parsedAmount)} dipindah dari ${fromWallet.name} ke ${toWallet.name}.${parsedFee > 0n ? ` Biaya admin ${formatRupiah(parsedFee)} dicatat.` : ''}`,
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

  const walletOptions = movableWallets.map((w) => ({
    value: w.id,
    label: w.name,
  }));

  return (
    <>
      <h2 id={SHEET_TITLE_ID}>Pindah uang</h2>
      <p className="plain meta">
        Tidak dihitung sebagai uang masuk atau keluar. Untuk menabung, pakai
        Sisihkan di halaman Tabungan.
      </p>

      <form id="mform" noValidate onSubmit={(event) => void handleSubmit(event)}>
        {loadError ? (
          <p className="plain meta">Gagal memuat daftar dompet.</p>
        ) : isLoading ? (
          <p className="plain meta">Memuat pilihan...</p>
        ) : movableWallets.length < 2 ? (
          <p className="plain meta">
            Butuh minimal dua dompet untuk memindahkan uang.
          </p>
        ) : (
          <>
            <Chips
              legend="Dari"
              options={walletOptions}
              value={effectiveFromId || null}
              onChange={(next) => {
                setPickedFromId(next);
                if (error) setError('');
              }}
            />
            <Chips
              legend="Ke"
              options={walletOptions}
              value={effectiveToId || null}
              onChange={(next) => {
                setPickedToId(next);
                if (error) setError('');
              }}
            />
          </>
        )}

        <AmountField
          id="trf-amt"
          label="Jumlah"
          value={amountInput}
          onChange={(next) => {
            setAmountInput(next);
            if (error) setError('');
          }}
          placeholder="500rb"
          autoFocus
          inputRef={amountRef}
        />

        <AmountField
          id="trf-fee"
          label="Biaya admin (boleh kosong)"
          value={feeInput}
          onChange={(next) => {
            setFeeInput(next);
            if (error) setError('');
          }}
          placeholder="0"
          inputRef={feeRef}
        />

        <div className="field">
          <label htmlFor="trf-note">
            Catatan{' '}
            <span className="meta" style={{ display: 'inline' }}>
              (boleh kosong)
            </span>
          </label>
          <input
            id="trf-note"
            type="text"
            autoComplete="off"
            maxLength={500}
            placeholder="Misalnya: tarik tunai"
            value={noteInput}
            onChange={(event) => {
              setNoteInput(event.target.value);
              if (error) setError('');
            }}
          />
        </div>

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
            Pindahkan
          </button>
        </div>
      </form>
    </>
  );
}
