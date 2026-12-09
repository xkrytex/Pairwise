import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { useNavigation } from '../app/navigation';
import { getAppDatabase, notifySyncWrite } from '../auth/session';
import type { AppDatabase } from '../db/database';
import type { Household } from '../household/household';
import { todayIn, type LocalDate } from '../lib/dates';
import { isDailyWallet, walletBalance } from '../lib/ledger';
import { formatRupiah, parseRupiah } from '../lib/money';
import { softDelete, writeLocal } from '../sync/local-write';
import {
  toAmount,
  type TransactionRow,
  type WalletKind,
  type WalletRow,
} from '../sync/tables';
import {
  AmountField,
  Chips,
  Confirm,
  DangerQuiet,
  SHEET_TITLE_ID,
  useSheet,
  useToast,
} from '../ui/primitives';
import { ReconcileSheet } from './ReconcileSheet';

type DailyWalletKind = 'cash' | 'bank' | 'ewallet';

const DAILY_KIND_OPTIONS: ReadonlyArray<{
  value: DailyWalletKind;
  label: string;
}> = [
  { value: 'cash', label: 'Tunai' },
  { value: 'bank', label: 'Rekening bank' },
  { value: 'ewallet', label: 'Dompet digital' },
];

const NON_ZERO_DELETE_MESSAGE =
  'Dompet ini masih punya catatan. Pindahkan saldonya dulu, lalu hapus.';

function formatEditableAmount(amountStr: string): string {
  try {
    return formatRupiah(toAmount(amountStr)).replace(/^-?Rp/, '');
  } catch {
    return '';
  }
}

type DeleteWalletConfirmProps = {
  walletId: string;
  walletName: string;
  db: AppDatabase;
  onCancel: () => void;
  onDeleted: () => void;
};

function DeleteWalletConfirm({
  walletId,
  walletName,
  db,
  onCancel,
  onDeleted,
}: DeleteWalletConfirmProps) {
  const { say } = useToast();
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  const deletingRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  async function handleConfirm() {
    if (deletingRef.current) {
      return;
    }
    deletingRef.current = true;
    setDeleting(true);
    setDeleteError('');

    try {
      await softDelete(db, 'wallets', walletId);
      notifySyncWrite();
      if (mountedRef.current) {
        onDeleted();
      }
      say(`${walletName} dihapus.`);
    } catch (err) {
      console.error(err);
      if (mountedRef.current) {
        deletingRef.current = false;
        setDeleting(false);
        setDeleteError('Belum bisa menghapus. Coba lagi.');
      }
    }
  }

  return (
    <>
      <Confirm
        title="Hapus dompet?"
        body={`Hapus ${walletName}? Catatan lamanya tetap ada di Riwayat.`}
        confirmLabel="Hapus"
        onConfirm={() => void handleConfirm()}
        onCancel={onCancel}
        confirmDisabled={deleting}
      />
      {deleteError ? (
        <p className="err" role="alert" style={{ marginTop: '.75rem' }}>
          {deleteError}
        </p>
      ) : null}
    </>
  );
}

export type WalletSheetProps = {
  mode: 'new' | { edit: WalletRow };
  household: Household;
  userId: string;
  db?: AppDatabase;
  today?: LocalDate;
  onClose: () => void;
};

type WalletQueryData =
  | {
      status: 'ready';
      latestWallet: WalletRow | null;
      transactions: TransactionRow[];
    }
  | { status: 'error' };

export function WalletSheet({
  mode,
  household,
  userId,
  db,
  today,
  onClose,
}: WalletSheetProps) {
  const activeDb = db ?? getAppDatabase();
  const { push } = useNavigation();
  const { openSheet } = useSheet();
  const { say } = useToast();

  const editWallet = mode === 'new' ? null : mode.edit;
  const isEdit = editWallet !== null;
  const currentToday = today ?? todayIn(household.timezone);

  const [nameInput, setNameInput] = useState(() => editWallet?.name ?? '');
  const [kind, setKind] = useState<WalletKind>(() =>
    editWallet ? editWallet.kind : 'cash',
  );
  const [balanceInput, setBalanceInput] = useState(() =>
    editWallet ? formatEditableAmount(editWallet.opening_balance) : '',
  );
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const submittingRef = useRef(false);
  const mountedRef = useRef(true);
  const nameRef = useRef<HTMLInputElement | null>(null);
  const balanceRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const queryData = useLiveQuery(
    async (): Promise<WalletQueryData> => {
      if (!editWallet) {
        return { status: 'ready', latestWallet: null, transactions: [] };
      }
      try {
        const [latestWallet, transactions] = await Promise.all([
          activeDb.wallets.get(editWallet.id),
          activeDb.transactions
            .where('household_id')
            .equals(household.id)
            .filter((t) => t.deleted_at === null)
            .toArray(),
        ]);
        return {
          status: 'ready',
          latestWallet: latestWallet ?? editWallet,
          transactions,
        };
      } catch {
        return { status: 'error' };
      }
    },
    [activeDb, household.id, editWallet],
  );

  const isLoading = isEdit && queryData === undefined;
  const isReady = queryData?.status === 'ready';
  const loadError = queryData?.status === 'error';

  const latestWallet =
    isReady && queryData.latestWallet ? queryData.latestWallet : editWallet;
  const transactions = useMemo(
    () => (isReady ? queryData.transactions : []),
    [isReady, queryData],
  );

  const hasTransactions = useMemo(() => {
    if (!latestWallet) {
      return false;
    }
    return transactions.some(
      (tx) =>
        tx.deleted_at === null &&
        (tx.wallet_id === latestWallet.id || tx.to_wallet_id === latestWallet.id),
    );
  }, [latestWallet, transactions]);

  const currentBalance = useMemo(
    () =>
      latestWallet ? walletBalance(latestWallet, transactions) : 0n,
    [latestWallet, transactions],
  );

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submittingRef.current) {
      return;
    }

    const trimmedName = nameInput.trim();
    if (!trimmedName) {
      setError(
        isEdit ? 'Tulis namanya dulu.' : 'Tulis nama dompetnya dulu.',
      );
      nameRef.current?.focus();
      return;
    }
    if (trimmedName.length > 60) {
      setError('Nama dompet maksimal 60 karakter.');
      nameRef.current?.focus();
      return;
    }

    if (loadError) {
      setError('Belum bisa memuat data dompet. Coba lagi.');
      return;
    }

    submittingRef.current = true;
    setSubmitting(true);
    setError('');

    try {
      if (!editWallet) {
        const rawBalance = balanceInput.trim();
        const parsedBalance = rawBalance.length === 0 ? 0n : parseRupiah(rawBalance);
        if (parsedBalance === null || parsedBalance < 0n) {
          if (mountedRef.current) {
            setError('Saldo belum terbaca. Contoh: 250rb.');
            balanceRef.current?.focus();
          }
          return;
        }

        const existingWallets = await activeDb.wallets
          .where('household_id')
          .equals(household.id)
          .toArray();
        let maxSortOrder = -1;
        for (const w of existingWallets) {
          if (w.sort_order > maxSortOrder) {
            maxSortOrder = w.sort_order;
          }
        }

        await writeLocal(activeDb, 'wallets', {
          id: crypto.randomUUID(),
          household_id: household.id,
          name: trimmedName,
          kind,
          owner_user_id: null,
          currency: 'IDR',
          opening_balance: parsedBalance.toString(),
          reconciled_on: currentToday,
          sort_order: maxSortOrder + 1,
          deleted_at: null,
          created_at: new Date().toISOString(),
        });

        notifySyncWrite();
        if (mountedRef.current) {
          onClose();
        }
        say(
          `${trimmedName} ditambahkan dengan saldo ${formatRupiah(parsedBalance)}.`,
        );
        return;
      }

      const [freshWallet, freshTxs] = await Promise.all([
        activeDb.wallets.get(editWallet.id),
        activeDb.transactions
          .where('household_id')
          .equals(household.id)
          .filter((t) => t.deleted_at === null)
          .toArray(),
      ]);
      const baseWallet = freshWallet ?? editWallet;
      const liveHasTransactions = freshTxs.some(
        (tx) =>
          tx.deleted_at === null &&
          (tx.wallet_id === baseWallet.id || tx.to_wallet_id === baseWallet.id),
      );

      let nextOpeningBalance = baseWallet.opening_balance;
      if (!liveHasTransactions) {
        const rawBalance = balanceInput.trim();
        const parsedBalance =
          rawBalance.length === 0 ? 0n : parseRupiah(rawBalance);
        if (parsedBalance === null || parsedBalance < 0n) {
          if (mountedRef.current) {
            setError('Saldo belum terbaca. Contoh: 250rb.');
            balanceRef.current?.focus();
          }
          return;
        }
        nextOpeningBalance = parsedBalance.toString();
      }

      const nextKind: WalletKind = isDailyWallet(baseWallet)
        ? kind
        : baseWallet.kind;

      await writeLocal(activeDb, 'wallets', {
        ...baseWallet,
        name: trimmedName,
        kind: nextKind,
        opening_balance: nextOpeningBalance,
      });

      notifySyncWrite();
      if (mountedRef.current) {
        onClose();
      }
      say(
        baseWallet.name !== trimmedName
          ? `Nama dompet diganti menjadi ${trimmedName}.`
          : `${trimmedName} diperbarui.`,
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

  async function handleAskDelete() {
    if (!latestWallet || submittingRef.current) {
      return;
    }

    if (loadError) {
      setError('Belum bisa memuat saldo dompet. Coba lagi.');
      return;
    }

    submittingRef.current = true;
    setSubmitting(true);
    setError('');

    try {
      const [freshWallet, freshTxs] = await Promise.all([
        activeDb.wallets.get(latestWallet.id),
        activeDb.transactions
          .where('household_id')
          .equals(household.id)
          .filter((t) => t.deleted_at === null)
          .toArray(),
      ]);
      const targetWallet = freshWallet ?? latestWallet;
      const liveBalance = walletBalance(targetWallet, freshTxs);

      if (liveBalance !== 0n) {
        if (mountedRef.current) {
          setError(NON_ZERO_DELETE_MESSAGE);
        }
        return;
      }

      if (mountedRef.current) {
        openSheet(
          <DeleteWalletConfirm
            walletId={targetWallet.id}
            walletName={targetWallet.name}
            db={activeDb}
            onCancel={() =>
              openSheet(
                <WalletSheet
                  mode={{ edit: targetWallet }}
                  household={household}
                  userId={userId}
                  db={activeDb}
                  today={currentToday}
                  onClose={onClose}
                />,
              )
            }
            onDeleted={onClose}
          />,
        );
      }
    } catch (err) {
      console.error(err);
      if (mountedRef.current) {
        setError('Belum bisa memeriksa saldo dompet. Coba lagi.');
      }
    } finally {
      submittingRef.current = false;
      if (mountedRef.current) {
        setSubmitting(false);
      }
    }
  }

  if (!isEdit) {
    return (
      <>
        <h2 id={SHEET_TITLE_ID}>Tambah dompet</h2>
        <p className="plain meta">
          Rekening bank, e-wallet, atau uang tunai yang dipakai belanja.
        </p>

        <form
          id="wform"
          noValidate
          onSubmit={(event) => void handleSubmit(event)}
        >
          <div className="field">
            <label htmlFor="wallet-name">Nama</label>
            <input
              ref={nameRef}
              id="wallet-name"
              type="text"
              autoComplete="off"
              maxLength={60}
              placeholder="Misalnya: GoPay"
              value={nameInput}
              onChange={(event) => {
                setNameInput(event.target.value);
                if (error) setError('');
              }}
              autoFocus
              data-autofocus=""
            />
          </div>

          <Chips
            legend="Jenis dompet"
            options={DAILY_KIND_OPTIONS}
            value={isDailyWallet({ kind } as WalletRow) ? (kind as DailyWalletKind) : 'cash'}
            onChange={(next) => {
              setKind(next);
              if (error) setError('');
            }}
          />

          <AmountField
            id="wallet-bal"
            label="Saldo hari ini"
            value={balanceInput}
            onChange={(next) => {
              setBalanceInput(next);
              if (error) setError('');
            }}
            placeholder="0"
            inputRef={balanceRef}
          />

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
              Tambah
            </button>
          </div>
        </form>
      </>
    );
  }

  const wallet = latestWallet!;

  return (
    <>
      <h2 id={SHEET_TITLE_ID}>{wallet.name}</h2>
      <p className="num">
        {isReady ? `Saldo ${formatRupiah(currentBalance)}.` : 'Saldo …'}
      </p>

      <div className="btn-row" style={{ marginTop: 0 }}>
        <button
          type="button"
          className="secondary"
          onClick={() => {
            onClose();
            push('history', { walletId: wallet.id });
          }}
        >
          Lihat catatan dompet ini
        </button>
        <button
          type="button"
          className="secondary"
          onClick={() =>
            openSheet(
              <ReconcileSheet
                household={household}
                userId={userId}
                db={activeDb}
                today={currentToday}
                defaultWalletId={wallet.id}
                onClose={onClose}
              />,
            )
          }
        >
          Cocokkan saldo
        </button>
      </div>

      <form
        id="aform"
        noValidate
        style={{ marginTop: '1rem' }}
        onSubmit={(event) => void handleSubmit(event)}
      >
        <div className="field">
          <label htmlFor="wallet-name">Ganti nama</label>
          <input
            ref={nameRef}
            id="wallet-name"
            type="text"
            autoComplete="off"
            maxLength={60}
            value={nameInput}
            onChange={(event) => {
              setNameInput(event.target.value);
              if (error) setError('');
            }}
          />
        </div>

        {isDailyWallet(wallet) ? (
          <Chips
            legend="Jenis dompet"
            options={DAILY_KIND_OPTIONS}
            value={
              isDailyWallet({ kind } as WalletRow)
                ? (kind as DailyWalletKind)
                : (wallet.kind as DailyWalletKind)
            }
            onChange={(next) => {
              setKind(next);
              if (error) setError('');
            }}
          />
        ) : (
          <p className="plain meta">
            Jenis dompet: Penampung penghasilan tidak tetap.
          </p>
        )}

        {loadError ? (
          <p className="plain meta">Gagal memuat rincian saldo awal.</p>
        ) : isLoading ? (
          <p className="plain meta">Memuat saldo awal...</p>
        ) : hasTransactions ? (
          <div className="field">
            <label htmlFor="wallet-open-bal">Saldo awal</label>
            <input
              id="wallet-open-bal"
              type="text"
              className="amount num"
              value={formatRupiah(toAmount(wallet.opening_balance))}
              readOnly
              disabled
              aria-describedby="wallet-open-bal-hint"
            />
            <p id="wallet-open-bal-hint" className="hint">
              Saldo awal tidak bisa diubah karena dompet sudah punya catatan,
              supaya saldo lama tidak bergeser.
            </p>
          </div>
        ) : (
          <AmountField
            id="wallet-open-bal"
            label="Saldo awal"
            value={balanceInput}
            onChange={(next) => {
              setBalanceInput(next);
              if (error) setError('');
            }}
            placeholder="0"
            inputRef={balanceRef}
          />
        )}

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

      <DangerQuiet
        label="Hapus dompet"
        onClick={() => void handleAskDelete()}
        disabled={submitting || isLoading}
      />
    </>
  );
}
