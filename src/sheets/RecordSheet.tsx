import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { getAppDatabase, notifySyncWrite } from '../auth/session';
import type { AppDatabase } from '../db/database';
import type { Household } from '../household/household';
import { formatDateLong, todayIn, type LocalDate } from '../lib/dates';
import { inPeriod, isDailyWallet } from '../lib/ledger';
import { formatRupiah, parseRupiah } from '../lib/money';
import { periodFor } from '../lib/period';
import {
  getLastWalletId,
  rankCategories,
  restoreTx,
  setLastWalletId,
} from '../lib/recent';
import { undoBillPayment } from '../plan/store';
import { softDelete, writeLocal } from '../sync/local-write';
import {
  toAmount,
  type CategoryRow,
  type TransactionRow,
  type WalletRow,
} from '../sync/tables';
import {
  AmountField,
  Chips,
  Confirm,
  DangerQuiet,
  SHEET_TITLE_ID,
  SegmentedControl,
  useSheet,
  useToast,
} from '../ui/primitives';
import { openAllocSheet } from './AllocSheet';

export type RecordSheetProps = {
  mode: 'new' | { edit: TransactionRow };
  household: Household;
  userId: string;
  db?: AppDatabase;
  today?: LocalDate;
  initialKind?: 'expense' | 'income';
  initialAmount?: string;
  initialCategoryId?: string | null;
  onClose: () => void;
};

export type DeleteTxConfirmProps = {
  txId: string;
  title: string;
  body: string;
  db: AppDatabase;
  onCancel: () => void;
  onDeleted: () => void;
};

export function DeleteTxConfirm({
  txId,
  title,
  body,
  db,
  onCancel,
  onDeleted,
}: DeleteTxConfirmProps) {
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
      const targetTx = await db.transactions.get(txId);
      let toastMessage = 'Catatan dihapus.';

      if (targetTx && targetTx.kind === 'income') {
        const [childTransfers, savingsWallets] = await Promise.all([
          db.transactions
            .where('household_id')
            .equals(targetTx.household_id)
            .filter(
              (row) =>
                row.deleted_at === null &&
                row.kind === 'transfer' &&
                row.parent_id === txId &&
                row.to_wallet_id !== null,
            )
            .toArray(),
          db.wallets
            .where('household_id')
            .equals(targetTx.household_id)
            .filter((w) => w.deleted_at === null && w.kind === 'savings')
            .toArray(),
        ]);
        const savingsIds = new Set(savingsWallets.map((w) => w.id));
        if (
          childTransfers.some(
            (row) =>
              row.to_wallet_id !== null && savingsIds.has(row.to_wallet_id),
          )
        ) {
          toastMessage =
            'Catatan dihapus. Uang yang sudah disisihkan tetap di tabungan.';
        }
      }

      if (targetTx && targetTx.rule_id !== null) {
        await undoBillPayment(db, txId);
      } else {
        await softDelete(db, 'transactions', txId);
        notifySyncWrite();
      }
      if (mountedRef.current) {
        onDeleted();
      }
      say(toastMessage, {
        label: 'Batalkan',
        run: () => {
          void restoreTx(db, txId).catch((err) => {
            console.error(err);
            say('Belum bisa membatalkan. Coba lagi.');
          });
        },
      });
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
        title={title}
        body={body}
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

type RecordKind = 'expense' | 'income';

type RecordQueryData =
  | {
      status: 'ready';
      wallets: WalletRow[];
      categories: CategoryRow[];
      transactions: TransactionRow[];
      lastWalletId: string | null;
    }
  | { status: 'error' };

function isValidLocalDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }
  const [y, m, d] = value.split('-').map(Number);
  const utc = new Date(Date.UTC(y, m - 1, d));
  return (
    utc.getUTCFullYear() === y &&
    utc.getUTCMonth() === m - 1 &&
    utc.getUTCDate() === d
  );
}

function sortWallets(rows: WalletRow[]): WalletRow[] {
  return [...rows].sort(
    (a, b) => a.sort_order - b.sort_order || a.created_at.localeCompare(b.created_at),
  );
}

function formatEditableAmount(amountStr: string): string {
  try {
    return formatRupiah(toAmount(amountStr)).replace(/^-?Rp/, '');
  } catch {
    return '';
  }
}

function resolveWalletOptions(
  wallets: WalletRow[],
  kind: RecordKind,
  editTx: TransactionRow | null,
): WalletRow[] {
  const daily = wallets.filter(isDailyWallet);
  const base =
    kind === 'expense'
      ? daily.length > 0
        ? daily
        : wallets
      : (() => {
          const dailyAndHolding = wallets.filter(
            (w) => isDailyWallet(w) || w.kind === 'holding',
          );
          return dailyAndHolding.length > 0 ? dailyAndHolding : wallets;
        })();

  if (editTx && !base.some((w) => w.id === editTx.wallet_id)) {
    const current = wallets.find((w) => w.id === editTx.wallet_id);
    if (current) {
      return [...base, current];
    }
  }
  return base;
}

function resolveDefaultWalletId(params: {
  walletOptions: WalletRow[];
  kind: RecordKind;
  editTx: TransactionRow | null;
  incomeKind: 'fixed' | 'irregular' | undefined;
  userId: string;
  lastWalletId: string | null;
}): string {
  const { walletOptions, kind, editTx, incomeKind, userId, lastWalletId } =
    params;

  if (editTx && walletOptions.some((w) => w.id === editTx.wallet_id)) {
    return editTx.wallet_id;
  }
  if (kind === 'income' && incomeKind === 'irregular') {
    const holdingWallets = walletOptions.filter((w) => w.kind === 'holding');
    const ownedHolding =
      holdingWallets.find((w) => w.owner_user_id === userId) ??
      holdingWallets[0];
    if (ownedHolding) {
      return ownedHolding.id;
    }
  }
  if (lastWalletId && walletOptions.some((w) => w.id === lastWalletId)) {
    return lastWalletId;
  }
  const firstDaily = walletOptions.find(isDailyWallet);
  return firstDaily?.id ?? walletOptions[0]?.id ?? '';
}

function resolveEffectiveCategoryId(
  categories: CategoryRow[],
  pickedCategoryId: string | null,
  editTx: TransactionRow | null,
): string | null {
  if (pickedCategoryId && categories.some((c) => c.id === pickedCategoryId)) {
    return pickedCategoryId;
  }
  if (
    editTx?.category_id &&
    categories.some((c) => c.id === editTx.category_id)
  ) {
    return editTx.category_id;
  }
  return null;
}

export function RecordSheet({
  mode,
  household,
  userId,
  db,
  today,
  initialKind,
  initialAmount,
  initialCategoryId,
  onClose,
}: RecordSheetProps) {
  const activeDb = db ?? getAppDatabase();
  const { openSheet } = useSheet();
  const { say } = useToast();

  const editTx = mode === 'new' ? null : mode.edit;
  const isEdit = editTx !== null;
  const isUnsupportedEdit =
    editTx !== null && editTx.kind !== 'expense' && editTx.kind !== 'income';

  const currentToday = today ?? todayIn(household.timezone);
  const resolvedInitialKind: RecordKind = editTx
    ? editTx.kind === 'income'
      ? 'income'
      : 'expense'
    : (initialKind ?? 'expense');

  const [kind, setKind] = useState<RecordKind>(resolvedInitialKind);
  const [amountInput, setAmountInput] = useState(() =>
    editTx ? formatEditableAmount(editTx.amount) : (initialAmount ?? ''),
  );
  const [pickedCategoryId, setPickedCategoryId] = useState<string | null>(() =>
    editTx ? null : (initialCategoryId ?? null),
  );
  const [pickedWalletId, setPickedWalletId] = useState<string | null>(null);
  const [noteInput, setNoteInput] = useState(() => editTx?.note ?? '');
  const [occurredOn, setOccurredOn] = useState(
    () => editTx?.occurred_on ?? currentToday,
  );
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const submittingRef = useRef(false);
  const mountedRef = useRef(true);
  const amountRef = useRef<HTMLInputElement | null>(null);
  const dateRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const queryData = useLiveQuery(
    async (): Promise<RecordQueryData> => {
      try {
        const [wallets, categories, transactions, lastWalletId] =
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
            getLastWalletId(activeDb, userId),
          ]);
        return {
          status: 'ready',
          wallets: sortWallets(wallets),
          categories,
          transactions,
          lastWalletId,
        };
      } catch {
        return { status: 'error' };
      }
    },
    [activeDb, household.id, userId],
  );

  const isLoading = queryData === undefined;
  const isReady = queryData?.status === 'ready';
  const loadError = queryData?.status === 'error';

  const wallets = useMemo(
    () => (isReady ? queryData.wallets : []),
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
  const lastWalletId = isReady ? queryData.lastWalletId : null;

  const rankedCategories = useMemo(
    () => rankCategories(categories, transactions, kind, currentToday),
    [categories, transactions, kind, currentToday],
  );

  const walletOptions = useMemo(
    () => resolveWalletOptions(wallets, kind, editTx),
    [wallets, kind, editTx],
  );

  const currentMember = useMemo(
    () => household.members.find((m) => m.userId === userId),
    [household.members, userId],
  );

  const defaultWalletId = useMemo(
    () =>
      resolveDefaultWalletId({
        walletOptions,
        kind,
        editTx,
        incomeKind: currentMember?.incomeKind,
        userId,
        lastWalletId,
      }),
    [walletOptions, kind, editTx, currentMember, userId, lastWalletId],
  );

  const effectiveWalletId =
    pickedWalletId && walletOptions.some((w) => w.id === pickedWalletId)
      ? pickedWalletId
      : defaultWalletId;

  const effectiveCategoryId = useMemo(
    () =>
      resolveEffectiveCategoryId(rankedCategories, pickedCategoryId, editTx),
    [rankedCategories, pickedCategoryId, editTx],
  );

  const dateReading = isValidLocalDate(occurredOn)
    ? formatDateLong(occurredOn)
    : 'Pilih tanggal.';

  if (isUnsupportedEdit) {
    return (
      <>
        <h2 id={SHEET_TITLE_ID}>Ubah catatan</h2>
        <p className="plain meta">
          Catatan ini tidak bisa diubah dari sini.
        </p>
        <div
          className="sheet-act"
          style={{ marginTop: '1rem', gridTemplateColumns: '1fr' }}
        >
          <button type="button" className="secondary" onClick={onClose}>
            Tutup
          </button>
        </div>
      </>
    );
  }

  function handleKindChange(nextKind: RecordKind) {
    if (isEdit || nextKind === kind) {
      return;
    }
    setKind(nextKind);
    setPickedCategoryId(null);
    setPickedWalletId(null);
    setError('');
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submittingRef.current) {
      return;
    }

    const parsedAmount = parseRupiah(amountInput);
    if (parsedAmount === null || parsedAmount <= 0n) {
      setError('Tulis jumlahnya dulu. Contoh: 38rb.');
      amountRef.current?.focus();
      return;
    }

    if (loadError) {
      setError('Belum bisa memuat daftar dompet dan kategori. Coba lagi.');
      return;
    }

    const trimmedNote = noteInput.trim();
    if (trimmedNote.length > 500) {
      setError('Catatan maksimal 500 karakter.');
      return;
    }

    if (!isValidLocalDate(occurredOn)) {
      setError('Pilih tanggal dulu.');
      dateRef.current?.focus();
      return;
    }

    submittingRef.current = true;
    setSubmitting(true);
    setError('');

    try {
      let resolvedWallets = wallets;
      let resolvedCategories = categories;
      let resolvedLastWalletId = lastWalletId;

      if (!isReady) {
        const [fetchedWallets, fetchedCategories, fetchedLastWalletId] =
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
            getLastWalletId(activeDb, userId),
          ]);
        resolvedWallets = sortWallets(fetchedWallets);
        resolvedCategories = fetchedCategories;
        resolvedLastWalletId = fetchedLastWalletId;
      }

      const activeKindCategories = resolvedCategories.filter(
        (c) => c.deleted_at === null && c.kind === kind,
      );
      const categoryIdToSave = resolveEffectiveCategoryId(
        activeKindCategories,
        pickedCategoryId,
        editTx,
      );

      if (kind === 'expense' && !categoryIdToSave) {
        if (mountedRef.current) {
          setError('Pilih kategori dulu.');
        }
        return;
      }

      if (
        kind === 'income' &&
        !isEdit &&
        activeKindCategories.length > 0 &&
        !categoryIdToSave
      ) {
        if (mountedRef.current) {
          setError('Pilih jenis uang masuk dulu.');
        }
        return;
      }

      const resolvedWalletOptions = resolveWalletOptions(
        resolvedWallets,
        kind,
        editTx,
      );

      if (resolvedWalletOptions.length === 0) {
        if (mountedRef.current) {
          setError('Belum ada dompet. Tambahkan dompet dulu.');
        }
        return;
      }

      const walletIdToSave =
        pickedWalletId &&
        resolvedWalletOptions.some((w) => w.id === pickedWalletId)
          ? pickedWalletId
          : resolveDefaultWalletId({
              walletOptions: resolvedWalletOptions,
              kind,
              editTx,
              incomeKind: currentMember?.incomeKind,
              userId,
              lastWalletId: resolvedLastWalletId,
            });

      if (!walletIdToSave) {
        if (mountedRef.current) {
          setError('Pilih dompetnya dulu.');
        }
        return;
      }

      const selectedWallet = resolvedWalletOptions.find(
        (w) => w.id === walletIdToSave,
      );
      const selectedCategory = activeKindCategories.find(
        (c) => c.id === categoryIdToSave,
      );

      const savedTx = await writeLocal(activeDb, 'transactions', {
        id: editTx?.id ?? crypto.randomUUID(),
        household_id: household.id,
        kind,
        occurred_on: occurredOn,
        wallet_id: walletIdToSave,
        to_wallet_id: null,
        amount: parsedAmount.toString(),
        category_id: categoryIdToSave,
        paid_by: editTx ? (editTx.paid_by ?? userId) : userId,
        note: trimmedNote.length > 0 ? trimmedNote : null,
        tags: editTx?.tags ?? [],
        parent_id: editTx?.parent_id ?? null,
        deleted_at: null,
        created_at: editTx?.created_at ?? new Date().toISOString(),
      });

      if (selectedWallet && selectedWallet.kind !== 'holding') {
        await setLastWalletId(activeDb, userId, selectedWallet.id);
      }

      notifySyncWrite();

      if (!isEdit && kind === 'income') {
        if (mountedRef.current) {
          openAllocSheet({
            openSheet,
            closeSheet: onClose,
            incomeTxId: savedTx.id,
            household,
            currentUserId: userId,
            db: activeDb,
            today: currentToday,
          });
        }
        return;
      }

      let toastText: string;
      if (kind === 'expense' && selectedCategory) {
        const period = periodFor(household.payday, currentToday);
        const catPeriodTxs = await activeDb.transactions
          .where('household_id')
          .equals(household.id)
          .filter(
            (tx) =>
              tx.kind === 'expense' &&
              tx.category_id === selectedCategory.id &&
              inPeriod(tx, period),
          )
          .toArray();

        const catTotal = catPeriodTxs.reduce(
          (sum, tx) => sum + toAmount(tx.amount),
          0n,
        );
        const catCount = catPeriodTxs.length;
        const itemLabel = trimmedNote || selectedCategory.name;

        toastText = isEdit
          ? `Catatan diubah. ${selectedCategory.name} periode ini ${formatRupiah(catTotal)} dari ${catCount} catatan.`
          : `${itemLabel} ${formatRupiah(parsedAmount)}. ${selectedCategory.name} periode ini ${formatRupiah(catTotal)} dari ${catCount} catatan.`;
      } else {
        toastText = 'Catatan diubah.';
      }

      if (mountedRef.current) {
        onClose();
      }
      say(toastText);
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

  function handleAskDelete() {
    if (!editTx || submitting) {
      return;
    }
    const walletName =
      wallets.find((w) => w.id === editTx.wallet_id)?.name ?? 'dompet';
    const categoryName =
      editTx.kind === 'expense'
        ? (categories.find((c) => c.id === editTx.category_id)?.name ??
          'Tanpa kategori')
        : null;
    const itemLabel =
      editTx.note?.trim() ||
      categoryName ||
      (editTx.kind === 'income' ? 'Uang masuk' : 'Catatan');
    const amountLabel = formatRupiah(toAmount(editTx.amount));
    const body = `Hapus ${itemLabel} ${amountLabel}? Saldo ${walletName}${categoryName ? ` dan total ${categoryName}` : ''} ikut berubah.`;

    openSheet(
      <DeleteTxConfirm
        txId={editTx.id}
        title="Hapus catatan?"
        body={body}
        db={activeDb}
        onCancel={() =>
          openSheet(
            <RecordSheet
              mode={mode}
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

  return (
    <>
      <h2 id={SHEET_TITLE_ID}>{isEdit ? 'Ubah catatan' : 'Catat'}</h2>

      {!isEdit ? (
        <div style={{ marginBottom: '1rem' }}>
          <SegmentedControl
            label="Jenis catatan"
            options={[
              { value: 'expense', label: 'Uang keluar' },
              { value: 'income', label: 'Uang masuk' },
            ]}
            value={kind}
            onChange={handleKindChange}
          />
        </div>
      ) : null}

      <form id="cform" noValidate onSubmit={(event) => void handleSubmit(event)}>
        <AmountField
          id="catat-amt"
          label="Jumlah"
          value={amountInput}
          onChange={(next) => {
            setAmountInput(next);
            if (error) setError('');
          }}
          placeholder="38rb atau 1,5jt"
          autoFocus
          inputRef={amountRef}
        />

        {loadError ? (
          <p className="plain meta">
            Gagal memuat daftar dompet dan kategori.
          </p>
        ) : isLoading ? (
          <p className="plain meta">Memuat pilihan...</p>
        ) : (
          <>
            {kind === 'expense' ? (
              rankedCategories.length > 0 ? (
                <Chips
                  legend="Kategori"
                  options={rankedCategories.map((c) => ({
                    value: c.id,
                    label: c.name,
                  }))}
                  value={effectiveCategoryId}
                  onChange={(next) => {
                    setPickedCategoryId(next);
                    if (error) setError('');
                  }}
                />
              ) : (
                <p className="plain meta">Belum ada kategori pengeluaran.</p>
              )
            ) : rankedCategories.length > 0 ? (
              <Chips
                legend="Jenis uang masuk"
                options={rankedCategories.map((c) => ({
                  value: c.id,
                  label: c.name,
                }))}
                value={effectiveCategoryId}
                onChange={(next) => {
                  setPickedCategoryId(next);
                  if (error) setError('');
                }}
              />
            ) : null}

            {walletOptions.length > 0 ? (
              <Chips
                legend={kind === 'expense' ? 'Dari dompet' : 'Masuk ke dompet'}
                options={walletOptions.map((w) => ({
                  value: w.id,
                  label: w.name,
                }))}
                value={effectiveWalletId || null}
                onChange={(next) => {
                  setPickedWalletId(next);
                  if (error) setError('');
                }}
              />
            ) : (
              <p className="plain meta">Belum ada dompet.</p>
            )}
          </>
        )}

        <div className="field">
          <label htmlFor="catat-note">
            Catatan{' '}
            <span className="meta" style={{ display: 'inline' }}>
              (boleh kosong)
            </span>
          </label>
          <input
            id="catat-note"
            type="text"
            autoComplete="off"
            maxLength={500}
            placeholder={kind === 'expense' ? 'Misalnya: sayur' : ''}
            value={noteInput}
            onChange={(event) => {
              setNoteInput(event.target.value);
              if (error) setError('');
            }}
          />
        </div>

        <div className="field">
          <label htmlFor="catat-date">Tanggal</label>
          <input
            ref={dateRef}
            id="catat-date"
            type="date"
            value={occurredOn}
            onChange={(event) => {
              setOccurredOn(event.target.value);
              if (error) setError('');
            }}
            aria-describedby="catat-date-read"
          />
          <p id="catat-date-read" className="read" aria-live="polite">
            {dateReading}
          </p>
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
            {isEdit ? 'Simpan perubahan' : 'Simpan'}
          </button>
        </div>
      </form>

      {isEdit ? (
        <DangerQuiet
          label="Hapus catatan"
          onClick={handleAskDelete}
          disabled={submitting}
        />
      ) : null}
    </>
  );
}
