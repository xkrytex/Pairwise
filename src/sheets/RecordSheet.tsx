import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { getAppDatabase, notifySyncWrite } from '../auth/session';
import type { AppDatabase } from '../db/database';
import { normalizeCategoryName } from '../household/defaults';
import type { Household } from '../household/household';
import { formatDateLong, todayIn, type LocalDate } from '../lib/dates';
import { isDailyWallet } from '../lib/ledger';
import { formatRupiah, parseRupiah } from '../lib/money';
import { earlySalaryDays, periodFor, resolvePeriod } from '../lib/period';
import { budgetFor } from '../lib/plan';
import {
  getLastWalletId,
  rankCategories,
  restoreTx,
  setLastWalletId,
} from '../lib/recent';
import {
  categoriesLabel,
  resolveSplit,
  spentByCategory,
  splitReading,
  type SplitInputRow,
} from '../lib/splits';
import { parseTags, recentTags, tagTotal } from '../lib/tags';
import { undoBillPayment } from '../plan/store';
import { softDelete, writeLocal } from '../sync/local-write';
import {
  toAmount,
  type BudgetRow,
  type CategoryRow,
  type SplitPart,
  type TransactionRow,
  type WalletRow,
} from '../sync/tables';
import { Icon } from '../ui/icons';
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
import { openEarlySalarySheet } from './EarlySalarySheet';

const SALARY_CATEGORY_KEY = normalizeCategoryName('Gaji');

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

type SplitDraftRow = {
  key: string;
  categoryId: string;
  amountInput: string;
};

type PendingFocus =
  | { kind: 'splitSelect'; index: number }
  | { kind: 'splitAmount'; index: number }
  | { kind: 'splitAdd' }
  | { kind: 'splitOn' }
  | { kind: 'tag' };

function toSplitInputRows(rows: SplitDraftRow[]): SplitInputRow[] {
  return rows.map((row) => {
    const trimmed = row.amountInput.trim();
    if (trimmed.length === 0) {
      return { categoryId: row.categoryId || null, amount: null };
    }
    const parsed = parseRupiah(trimmed);
    return {
      categoryId: row.categoryId || null,
      amount: parsed ?? 0n,
    };
  });
}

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
  allowEditFallback = true,
): string | null {
  if (pickedCategoryId && categories.some((c) => c.id === pickedCategoryId)) {
    return pickedCategoryId;
  }
  if (
    allowEditFallback &&
    editTx?.category_id &&
    categories.some((c) => c.id === editTx.category_id)
  ) {
    return editTx.category_id;
  }
  return null;
}

function buildExpenseToast(params: {
  isEdit: boolean;
  parsedAmount: bigint;
  parts: SplitPart[] | null;
  selectedCategory: CategoryRow | undefined;
  categoriesById: Map<string, CategoryRow>;
  spentMap: Map<string, bigint>;
  budgets: BudgetRow[];
  periodStart: LocalDate;
  tags: string[];
  activeTxs: TransactionRow[];
}): string {
  const {
    isEdit,
    parsedAmount,
    parts,
    selectedCategory,
    categoriesById,
    spentMap,
    budgets,
    periodStart,
    tags,
    activeTxs,
  } = params;

  if (isEdit) {
    if (parts) {
      return `Catatan diubah. Dibagi ke ${parts.length} kategori.`;
    }
    if (selectedCategory) {
      const catSpent = spentMap.get(selectedCategory.id) ?? 0n;
      return `Catatan diubah. ${selectedCategory.name} periode ini ${formatRupiah(catSpent)}.`;
    }
    return 'Catatan diubah.';
  }

  const tagSuffix =
    tags.length > 0
      ? ` Total ${tags.map((tag) => `#${tag} ${formatRupiah(tagTotal(activeTxs, tag))}`).join(', ')}.`
      : '';

  if (parts) {
    const names = parts.map(
      (part) => categoriesById.get(part.category_id)?.name ?? 'Tanpa kategori',
    );
    const overMessages: string[] = [];
    for (const part of parts) {
      const plan = budgetFor(budgets, part.category_id, periodStart);
      const spent = spentMap.get(part.category_id) ?? 0n;
      if (plan > 0n && spent > plan) {
        const name =
          categoriesById.get(part.category_id)?.name ?? 'Tanpa kategori';
        overMessages.push(`${name} lewat ${formatRupiah(spent - plan)}`);
      }
    }
    return (
      `Tercatat ${formatRupiah(parsedAmount)}, dibagi ke ${categoriesLabel(names)}.` +
      (overMessages.length > 0
        ? ` ${overMessages.join(', ')} dari rencana.`
        : '') +
      tagSuffix
    );
  }

  if (selectedCategory) {
    const catSpent = spentMap.get(selectedCategory.id) ?? 0n;
    const catBudget = budgetFor(budgets, selectedCategory.id, periodStart);
    const planSuffix =
      catBudget > 0n
        ? catSpent > catBudget
          ? `, lewat ${formatRupiah(catSpent - catBudget)} dari rencana.`
          : ` dari rencana ${formatRupiah(catBudget)}.`
        : '.';
    return (
      `Tercatat ${formatRupiah(parsedAmount)} untuk ${selectedCategory.name}. ${selectedCategory.name} bulan ini ${formatRupiah(catSpent)}${planSuffix}` +
      tagSuffix
    );
  }

  return 'Catatan disimpan.';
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
  const hasInitialSplits =
    editTx !== null &&
    editTx.kind === 'expense' &&
    editTx.splits !== null &&
    editTx.splits.length >= 2;
  const hasInitialTags =
    editTx !== null && editTx.kind === 'expense' && editTx.tags.length > 0;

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
  const [splitRows, setSplitRows] = useState<SplitDraftRow[] | null>(() => {
    if (!hasInitialSplits || !editTx.splits) {
      return null;
    }
    return editTx.splits.map((part, idx) => ({
      key: `init-${idx}`,
      categoryId: part.category_id,
      amountInput: formatEditableAmount(part.amount),
    }));
  });
  const [collapsedFromSplit, setCollapsedFromSplit] = useState(false);
  const [pickedWalletId, setPickedWalletId] = useState<string | null>(null);
  const [noteInput, setNoteInput] = useState(() => editTx?.note ?? '');
  const [tagOpen, setTagOpen] = useState<boolean>(hasInitialTags);
  const [tagInput, setTagInput] = useState<string>(() =>
    hasInitialTags ? editTx.tags.map((tag) => `#${tag}`).join(' ') : '',
  );
  const [occurredOn, setOccurredOn] = useState(
    () => editTx?.occurred_on ?? currentToday,
  );
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const submittingRef = useRef(false);
  const mountedRef = useRef(true);
  const amountRef = useRef<HTMLInputElement | null>(null);
  const dateRef = useRef<HTMLInputElement | null>(null);
  const splitOnRef = useRef<HTMLButtonElement | null>(null);
  const splitAddRef = useRef<HTMLButtonElement | null>(null);
  const splitSelectRefs = useRef<Array<HTMLSelectElement | null>>([]);
  const splitAmountRefs = useRef<Array<HTMLInputElement | null>>([]);
  const tagInputRef = useRef<HTMLInputElement | null>(null);
  const pendingFocusRef = useRef<PendingFocus | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useLayoutEffect(() => {
    const next = pendingFocusRef.current;
    if (!next) {
      return;
    }
    pendingFocusRef.current = null;
    let target: HTMLElement | null = null;
    if (next.kind === 'splitSelect') {
      target = splitSelectRefs.current[next.index] ?? null;
    } else if (next.kind === 'splitAmount') {
      target = splitAmountRefs.current[next.index] ?? null;
    } else if (next.kind === 'splitAdd') {
      target = splitAddRef.current;
    } else if (next.kind === 'splitOn') {
      target = splitOnRef.current;
    } else if (next.kind === 'tag') {
      target = tagInputRef.current;
    }
    target?.focus();
  });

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
      resolveEffectiveCategoryId(
        rankedCategories,
        pickedCategoryId,
        editTx,
        !collapsedFromSplit,
      ),
    [rankedCategories, pickedCategoryId, editTx, collapsedFromSplit],
  );

  const recentTagList = useMemo(
    () => recentTags(transactions, 5),
    [transactions],
  );

  const parsedTotalAmount = parseRupiah(amountInput);
  const splitLiveReading = useMemo(() => {
    if (splitRows === null) {
      return '';
    }
    return splitReading(parsedTotalAmount, toSplitInputRows(splitRows));
  }, [parsedTotalAmount, splitRows]);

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
    setSplitRows(null);
    setCollapsedFromSplit(false);
    setTagOpen(false);
    setTagInput('');
    setError('');
  }

  function handleEnableSplit() {
    const firstCat = effectiveCategoryId ?? '';
    setPickedCategoryId(null);
    setSplitRows([
      { key: crypto.randomUUID(), categoryId: firstCat, amountInput: '' },
      { key: crypto.randomUUID(), categoryId: '', amountInput: '' },
    ]);
    setError('');
    pendingFocusRef.current = firstCat
      ? { kind: 'splitAmount', index: 0 }
      : { kind: 'splitSelect', index: 0 };
  }

  function handleCollapseSplit() {
    if (!splitRows) {
      return;
    }
    const firstCat = splitRows[0]?.categoryId || null;
    setPickedCategoryId(firstCat);
    setCollapsedFromSplit(true);
    setSplitRows(null);
    setError('');
    pendingFocusRef.current = { kind: 'splitOn' };
  }

  function handleAddSplitRow() {
    if (!splitRows) {
      return;
    }
    pendingFocusRef.current = { kind: 'splitSelect', index: splitRows.length };
    setSplitRows((prev) =>
      prev
        ? [
            ...prev,
            { key: crypto.randomUUID(), categoryId: '', amountInput: '' },
          ]
        : prev,
    );
    if (error) {
      setError('');
    }
  }

  function handleRemoveSplitRow(index: number) {
    setSplitRows((prev) => {
      if (!prev || prev.length <= 2) {
        return prev;
      }
      return prev.filter((_, idx) => idx !== index);
    });
    pendingFocusRef.current = { kind: 'splitAdd' };
    if (error) {
      setError('');
    }
  }

  function handleOpenTags() {
    setTagOpen(true);
    pendingFocusRef.current = { kind: 'tag' };
  }

  function handlePickRecentTag(tag: string) {
    const current = parseTags(tagInput) ?? [];
    if (!current.includes(tag)) {
      setTagInput([...current, tag].map((item) => `#${item}`).join(' '));
    }
    if (error) {
      setError('');
    }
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
      const categoriesById = new Map(
        activeKindCategories.map((c) => [c.id, c]),
      );

      let partsToSave: SplitPart[] | null = null;
      let categoryIdToSave: string | null = null;

      if (kind === 'expense' && splitRows !== null) {
        const splitInput = toSplitInputRows(splitRows);
        const splitRes = resolveSplit(
          parsedAmount,
          splitInput,
          (id) => categoriesById.get(id)?.name ?? 'Tanpa kategori',
        );
        if (!splitRes.ok) {
          if (mountedRef.current) {
            setError(splitRes.message);
            if (splitRes.focusIndex !== null) {
              const idx = splitRes.focusIndex;
              const offending = splitInput[idx];
              const isDuplicateCat =
                offending?.categoryId !== null &&
                splitInput
                  .slice(0, idx)
                  .some((prev) => prev.categoryId === offending.categoryId);
              if (!offending?.categoryId || isDuplicateCat) {
                splitSelectRefs.current[idx]?.focus();
              } else {
                splitAmountRefs.current[idx]?.focus();
              }
            }
          }
          return;
        }
        partsToSave = splitRes.parts;
        categoryIdToSave = splitRes.parts[0].category_id;
      } else {
        categoryIdToSave = resolveEffectiveCategoryId(
          activeKindCategories,
          pickedCategoryId,
          editTx,
          !collapsedFromSplit,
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

      let tagsToSave: string[] = editTx?.tags ?? [];
      if (kind === 'expense') {
        if (tagOpen) {
          const parsedTags = parseTags(tagInput);
          if (parsedTags === null) {
            if (mountedRef.current) {
              setError(
                'Label hanya boleh huruf, angka, dan tanda minus, tanpa spasi di tengah. Contoh: mudik2027.',
              );
              tagInputRef.current?.focus();
            }
            return;
          }
          tagsToSave = parsedTags;
        } else {
          tagsToSave = [];
        }
      }

      const selectedWallet = resolvedWalletOptions.find(
        (w) => w.id === walletIdToSave,
      );
      const selectedCategory =
        partsToSave === null && categoryIdToSave
          ? categoriesById.get(categoryIdToSave)
          : undefined;

      const noteToSave =
        trimmedNote.length > 0
          ? trimmedNote
          : partsToSave !== null
            ? 'Belanja beberapa kategori'
            : null;

      if (
        !isEdit &&
        kind === 'income' &&
        occurredOn === currentToday &&
        selectedCategory &&
        normalizeCategoryName(selectedCategory.name) === SALARY_CATEGORY_KEY
      ) {
        const periodCloses = await activeDb.period_closes
          .where('household_id')
          .equals(household.id)
          .filter((row) => row.deleted_at === null)
          .toArray();
        const closes = periodCloses.map((row) => row.period_start);
        const period = resolvePeriod(household.payday, closes, currentToday);
        const basePeriod = periodFor(household.payday, currentToday);
        const days = earlySalaryDays(currentToday, period);
        if (
          days !== null &&
          period.start === basePeriod.start &&
          !closes.includes(period.nextPayday)
        ) {
          if (mountedRef.current) {
            openEarlySalarySheet({
              openSheet,
              closeSheet: onClose,
              pending: {
                amount: parsedAmount,
                walletId: walletIdToSave,
                categoryId: categoryIdToSave!,
                note: noteToSave,
                paidBy: userId,
              },
              nextPayday: period.nextPayday,
              days,
              household,
              currentUserId: userId,
              db: activeDb,
              today: currentToday,
            });
          }
          return;
        }
      }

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
        note: noteToSave,
        tags: tagsToSave,
        parent_id: editTx?.parent_id ?? null,
        splits: partsToSave,
        goal_id: editTx?.goal_id ?? null,
        rule_id: editTx?.rule_id ?? null,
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
      if (kind === 'expense' && (partsToSave !== null || selectedCategory)) {
        const [freshTxs, freshBudgets, freshCloses] = await Promise.all([
          activeDb.transactions
            .where('household_id')
            .equals(household.id)
            .filter((tx) => tx.deleted_at === null)
            .toArray(),
          activeDb.budgets
            .where('household_id')
            .equals(household.id)
            .filter((b) => b.deleted_at === null)
            .toArray(),
          activeDb.period_closes
            .where('household_id')
            .equals(household.id)
            .filter((pc) => pc.deleted_at === null)
            .toArray(),
        ]);

        const period = resolvePeriod(
          household.payday,
          freshCloses.map((row) => row.period_start),
          currentToday,
        );
        const spentMap = spentByCategory(freshTxs, period);

        toastText = buildExpenseToast({
          isEdit,
          parsedAmount,
          parts: partsToSave,
          selectedCategory,
          categoriesById,
          spentMap,
          budgets: freshBudgets,
          periodStart: period.start,
          tags: tagsToSave,
          activeTxs: freshTxs,
        });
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
        ? editTx.splits && editTx.splits.length >= 2
          ? categoriesLabel(
              editTx.splits.map(
                (part) =>
                  categories.find((c) => c.id === part.category_id)?.name ??
                  'Tanpa kategori',
              ),
            )
          : (categories.find((c) => c.id === editTx.category_id)?.name ??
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
              splitRows !== null ? (
                <fieldset className="splitbox" id="splitBox">
                  <legend>Dibagi ke beberapa kategori</legend>
                  {splitRows.map((row, index) => (
                    <div className="srow" key={row.key}>
                      <select
                        ref={(el) => {
                          splitSelectRefs.current[index] = el;
                        }}
                        id={`sc${index}`}
                        aria-label={`Kategori bagian ${index + 1}`}
                        value={row.categoryId}
                        onChange={(event) => {
                          const nextVal = event.target.value;
                          setSplitRows((prev) =>
                            prev
                              ? prev.map((item, idx) =>
                                  idx === index
                                    ? { ...item, categoryId: nextVal }
                                    : item,
                                )
                              : prev,
                          );
                          if (error) setError('');
                        }}
                      >
                        <option value="">Pilih kategori</option>
                        {rankedCategories.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.name}
                          </option>
                        ))}
                      </select>
                      <input
                        ref={(el) => {
                          splitAmountRefs.current[index] = el;
                        }}
                        id={`sa${index}`}
                        className="num"
                        type="text"
                        inputMode="decimal"
                        autoComplete="off"
                        placeholder="Sisanya"
                        aria-label={`Jumlah bagian ${index + 1}`}
                        value={row.amountInput}
                        onChange={(event) => {
                          const nextVal = event.target.value;
                          setSplitRows((prev) =>
                            prev
                              ? prev.map((item, idx) =>
                                  idx === index
                                    ? { ...item, amountInput: nextVal }
                                    : item,
                                )
                              : prev,
                          );
                          if (error) setError('');
                        }}
                      />
                      {splitRows.length > 2 ? (
                        <button
                          type="button"
                          className="sdel"
                          aria-label={`Hapus bagian ${index + 1}`}
                          onClick={() => handleRemoveSplitRow(index)}
                        >
                          <Icon name="trash" />
                        </button>
                      ) : null}
                    </div>
                  ))}
                  <p className="read num" id="splitR" aria-live="polite">
                    {splitLiveReading}
                  </p>
                  <div className="btn-row">
                    <button
                      ref={splitAddRef}
                      type="button"
                      className="secondary sm"
                      id="splitAdd"
                      onClick={handleAddSplitRow}
                    >
                      Tambah bagian
                    </button>
                    <button
                      type="button"
                      className="secondary sm"
                      id="splitOff"
                      onClick={handleCollapseSplit}
                    >
                      Satu kategori saja
                    </button>
                  </div>
                </fieldset>
              ) : (
                <>
                  {rankedCategories.length > 0 ? (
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
                    <p className="plain meta">
                      Belum ada kategori pengeluaran.
                    </p>
                  )}
                  <button
                    ref={splitOnRef}
                    type="button"
                    className="linkbtn"
                    id="splitOn"
                    onClick={handleEnableSplit}
                  >
                    Pecah ke beberapa kategori
                  </button>
                </>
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

        {kind === 'expense' ? (
          tagOpen ? (
            <>
              <div className="field">
                <label htmlFor="catat-tag">
                  Label{' '}
                  <span className="meta" style={{ display: 'inline' }}>
                    (boleh kosong)
                  </span>
                </label>
                <input
                  ref={tagInputRef}
                  id="catat-tag"
                  type="text"
                  autoComplete="off"
                  autoCapitalize="off"
                  placeholder="Misalnya: mudik2027"
                  aria-describedby="catat-tag-hint"
                  value={tagInput}
                  onChange={(event) => {
                    setTagInput(event.target.value);
                    if (error) setError('');
                  }}
                />
                <p className="hint" id="catat-tag-hint">
                  Untuk melacak satu acara lintas kategori, misalnya mudik atau
                  renovasi. Pisahkan dengan spasi.
                </p>
              </div>
              {recentTagList.length > 0 ? (
                <div
                  className="chips"
                  id="tagRec"
                  role="group"
                  aria-label="Label terakhir"
                >
                  {recentTagList.map((tag) => (
                    <button
                      key={tag}
                      type="button"
                      className="chip"
                      onClick={() => handlePickRecentTag(tag)}
                    >
                      {`#${tag}`}
                    </button>
                  ))}
                </div>
              ) : null}
            </>
          ) : (
            <button
              type="button"
              className="linkbtn"
              id="tagOn"
              onClick={handleOpenTags}
            >
              Tambah label
            </button>
          )
        ) : null}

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
