import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { getAppDatabase, notifySyncWrite } from '../auth/session';
import type { AppDatabase } from '../db/database';
import type { Household } from '../household/household';
import { formatDateShort, todayIn, type LocalDate } from '../lib/dates';
import { formatRupiah, parseRupiah } from '../lib/money';
import { resolvePeriod } from '../lib/period';
import { budgetFor } from '../lib/plan';
import { remapAndDeleteCategory, setBudget } from '../plan/store';
import { computePlanData } from '../plan/usePlan';
import { writeLocal } from '../sync/local-write';
import type { CategoryRow, TransactionRow } from '../sync/tables';
import {
  AmountField,
  Chips,
  Confirm,
  DangerQuiet,
  SHEET_TITLE_ID,
  useSheet,
  useToast,
} from '../ui/primitives';

function formatEditableBigint(amount: bigint): string {
  return amount > 0n ? formatRupiah(amount).replace(/^-?Rp/, '') : '';
}

function countCategoryUsage(
  transactions: TransactionRow[],
  categoryId: string,
): number {
  let count = 0;
  for (const tx of transactions) {
    if (tx.deleted_at !== null) {
      continue;
    }
    if (
      tx.category_id === categoryId ||
      (tx.splits !== null &&
        tx.splits.some((part) => part.category_id === categoryId))
    ) {
      count += 1;
    }
  }
  return count;
}

type DeleteCategoryConfirmProps = {
  category: CategoryRow;
  usedCount: number;
  others: CategoryRow[];
  db: AppDatabase;
  onCancel: () => void;
  onDeleted: () => void;
};

function DeleteCategoryConfirm({
  category,
  usedCount,
  others,
  db,
  onCancel,
  onDeleted,
}: DeleteCategoryConfirmProps) {
  const { say } = useToast();
  const [moveTo, setMoveTo] = useState<string | null>(null);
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

    if (usedCount > 0 && !moveTo) {
      setDeleteError(`Pilih kategori tujuan untuk ${usedCount} catatan.`);
      return;
    }

    deletingRef.current = true;
    setDeleting(true);
    setDeleteError('');

    try {
      const targetName =
        moveTo !== null
          ? (others.find((o) => o.id === moveTo)?.name ?? '')
          : '';
      const movedCount = await remapAndDeleteCategory(
        db,
        category.id,
        usedCount > 0 ? moveTo : null,
      );
      if (mountedRef.current) {
        onDeleted();
      }
      say(
        `${category.name} dihapus.${
          movedCount > 0 && targetName
            ? ` ${movedCount} catatan dipindah ke ${targetName}.`
            : ''
        }`,
      );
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
    <Confirm
      title={`Hapus ${category.name}?`}
      body={
        usedCount > 0
          ? `${usedCount} catatan memakai ${category.name}. Pindahkan catatannya ke kategori lain dulu.`
          : `Hapus ${category.name}?`
      }
      confirmLabel="Hapus"
      onConfirm={() => void handleConfirm()}
      onCancel={onCancel}
      confirmDisabled={deleting}
    >
      {usedCount > 0 ? (
        <Chips
          legend="Pindahkan ke"
          options={others.map((o) => ({ value: o.id, label: o.name }))}
          value={moveTo}
          onChange={(next) => {
            setMoveTo(next);
            if (deleteError) setDeleteError('');
          }}
        />
      ) : null}
      {deleteError ? (
        <p className="err" role="alert">
          {deleteError}
        </p>
      ) : null}
    </Confirm>
  );
}

export type CategorySheetProps = {
  mode: 'new' | { edit: CategoryRow };
  household: Household;
  initialPlan?: bigint;
  db?: AppDatabase;
  today?: LocalDate;
  onClose: () => void;
};

type CategoryQueryData =
  | {
      status: 'ready';
      categories: CategoryRow[];
      currentPlan: bigint;
    }
  | { status: 'error' };

export function CategorySheet({
  mode,
  household,
  initialPlan,
  db,
  today,
  onClose,
}: CategorySheetProps) {
  const activeDb = db ?? getAppDatabase();
  const { openSheet } = useSheet();
  const { say } = useToast();

  const editCategory = mode === 'new' ? null : mode.edit;
  const isEdit = editCategory !== null;
  const currentToday = today ?? todayIn(household.timezone);

  const [nameInput, setNameInput] = useState(() => editCategory?.name ?? '');
  const [planInput, setPlanInput] = useState<string | null>(() =>
    initialPlan !== undefined ? formatEditableBigint(initialPlan) : null,
  );
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const submittingRef = useRef(false);
  const mountedRef = useRef(true);
  const nameRef = useRef<HTMLInputElement | null>(null);
  const planRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const queryData = useLiveQuery(async (): Promise<CategoryQueryData> => {
    try {
      const [categories, budgets, periodCloses] = await Promise.all([
        activeDb.categories
          .where('household_id')
          .equals(household.id)
          .filter((c) => c.deleted_at === null && c.kind === 'expense')
          .toArray(),
        editCategory
          ? activeDb.budgets
              .where('household_id')
              .equals(household.id)
              .filter((b) => b.deleted_at === null)
              .toArray()
          : Promise.resolve([]),
        editCategory
          ? activeDb.period_closes
              .where('household_id')
              .equals(household.id)
              .filter((p) => p.deleted_at === null)
              .toArray()
          : Promise.resolve([]),
      ]);

      const sortedCategories = [...categories].sort(
        (a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name),
      );

      let currentPlan = 0n;
      if (editCategory) {
        const period = resolvePeriod(
          household.payday,
          periodCloses.map((row) => row.period_start),
          currentToday,
        );
        currentPlan = budgetFor(budgets, editCategory.id, period.start);
      }

      return {
        status: 'ready',
        categories: sortedCategories,
        currentPlan,
      };
    } catch {
      return { status: 'error' };
    }
  }, [activeDb, household.id, household.payday, editCategory, currentToday]);

  const isReady = queryData?.status === 'ready';
  const resolvedPlanInput =
    planInput ?? (isReady ? formatEditableBigint(queryData.currentPlan) : '');
  const others = useMemo(
    () =>
      isReady && editCategory
        ? queryData.categories.filter((c) => c.id !== editCategory.id)
        : [],
    [isReady, queryData, editCategory],
  );

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submittingRef.current) {
      return;
    }

    const trimmedName = nameInput.trim();
    if (!trimmedName) {
      setError('Tulis nama kategorinya dulu.');
      nameRef.current?.focus();
      return;
    }
    if (trimmedName.length > 60) {
      setError('Nama kategori maksimal 60 karakter.');
      nameRef.current?.focus();
      return;
    }

    const needsLivePlanLookup =
      editCategory !== null &&
      planInput === null &&
      initialPlan === undefined &&
      !isReady;

    const trimmedPlan = resolvedPlanInput.trim();
    let planAmount = 0n;
    if (!needsLivePlanLookup && trimmedPlan.length > 0) {
      const parsed = parseRupiah(trimmedPlan);
      if (parsed === null || parsed < 0n) {
        setError('Jumlah belum terbaca. Contoh: 300rb.');
        planRef.current?.focus();
        return;
      }
      planAmount = parsed;
    }

    if (isReady) {
      const normalized = trimmedName.toLowerCase();
      const cachedDuplicate = queryData.categories.some(
        (c) =>
          c.id !== editCategory?.id &&
          c.name.trim().toLowerCase() === normalized,
      );
      if (cachedDuplicate) {
        setError(`Kategori ${trimmedName} sudah ada.`);
        nameRef.current?.focus();
        return;
      }
    }

    submittingRef.current = true;
    setSubmitting(true);
    setError('');

    try {
      const allCategories = await activeDb.categories
        .where('household_id')
        .equals(household.id)
        .toArray();
      const normalizedTarget = trimmedName.toLowerCase();
      const duplicate = allCategories.some(
        (c) =>
          c.deleted_at === null &&
          c.kind === 'expense' &&
          c.id !== editCategory?.id &&
          c.name.trim().toLowerCase() === normalizedTarget,
      );
      if (duplicate) {
        if (mountedRef.current) {
          setError(`Kategori ${trimmedName} sudah ada.`);
          nameRef.current?.focus();
        }
        return;
      }

      let targetCategoryId: string;
      let categoryWritten = false;
      if (!editCategory) {
        const maxSortOrder = allCategories.reduce(
          (max, row) => Math.max(max, row.sort_order),
          -1,
        );
        targetCategoryId = crypto.randomUUID();
        await writeLocal(activeDb, 'categories', {
          id: targetCategoryId,
          household_id: household.id,
          name: trimmedName,
          kind: 'expense',
          parent_id: null,
          icon: null,
          group_kind: null,
          sort_order: maxSortOrder + 1,
          deleted_at: null,
          created_at: new Date().toISOString(),
        });
        categoryWritten = true;
      } else {
        targetCategoryId = editCategory.id;
        const latestCategory =
          allCategories.find((c) => c.id === editCategory.id) ?? editCategory;
        if (latestCategory.name !== trimmedName) {
          await writeLocal(activeDb, 'categories', {
            ...latestCategory,
            name: trimmedName,
          });
          categoryWritten = true;
        }
      }

      const periodCloses = await activeDb.period_closes
        .where('household_id')
        .equals(household.id)
        .filter((row) => row.deleted_at === null)
        .toArray();
      const period = resolvePeriod(
        household.payday,
        periodCloses.map((row) => row.period_start),
        currentToday,
      );

      if (needsLivePlanLookup && editCategory) {
        const liveBudgets = await activeDb.budgets
          .where('household_id')
          .equals(household.id)
          .filter((row) => row.deleted_at === null)
          .toArray();
        planAmount = budgetFor(liveBudgets, editCategory.id, period.start);
      }

      await setBudget(
        activeDb,
        household.id,
        targetCategoryId,
        period,
        planAmount,
      );
      if (categoryWritten) {
        notifySyncWrite();
      }

      const [
        wallets,
        categories,
        goals,
        recurringRules,
        transactions,
        budgets,
      ] = await Promise.all([
        activeDb.wallets.where('household_id').equals(household.id).toArray(),
        activeDb.categories.where('household_id').equals(household.id).toArray(),
        activeDb.goals.where('household_id').equals(household.id).toArray(),
        activeDb.recurring_rules
          .where('household_id')
          .equals(household.id)
          .toArray(),
        activeDb.transactions
          .where('household_id')
          .equals(household.id)
          .toArray(),
        activeDb.budgets.where('household_id').equals(household.id).toArray(),
      ]);

      const nextPlan = computePlanData({
        household,
        today: currentToday,
        wallets,
        categories,
        goals,
        recurringRules,
        transactions,
        budgets,
        periodCloses,
      });

      const head = isEdit
        ? `Rencana ${trimmedName} ${formatRupiah(planAmount)}.`
        : `Kategori ${trimmedName} ditambahkan.`;
      const paceSentence =
        nextPlan.pace.uncovered > 0 && nextPlan.pace.outDate !== null
          ? `Rencana belanja habis ${formatDateShort(nextPlan.pace.outDate)}.`
          : 'Rencana cukup sampai gajian.';
      const overSentence =
        nextPlan.reserve < 0n ? ' Rencana melebihi uang masuk.' : '';

      if (mountedRef.current) {
        onClose();
      }
      say(`${head} ${paceSentence}${overSentence}`);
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
    if (!editCategory || submittingRef.current) {
      return;
    }

    submittingRef.current = true;
    setSubmitting(true);
    setError('');

    try {
      const [categories, transactions] = await Promise.all([
        activeDb.categories
          .where('household_id')
          .equals(household.id)
          .filter((c) => c.deleted_at === null && c.kind === 'expense')
          .toArray(),
        activeDb.transactions
          .where('household_id')
          .equals(household.id)
          .filter((t) => t.deleted_at === null)
          .toArray(),
      ]);

      const liveOthers = categories
        .filter((c) => c.id !== editCategory.id)
        .sort(
          (a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name),
        );

      if (liveOthers.length === 0) {
        if (mountedRef.current) {
          setError('Kategori terakhir tidak bisa dihapus.');
        }
        return;
      }

      const liveUsed = countCategoryUsage(transactions, editCategory.id);
      const latestCategory =
        categories.find((c) => c.id === editCategory.id) ?? editCategory;

      if (mountedRef.current) {
        openSheet(
          <DeleteCategoryConfirm
            category={latestCategory}
            usedCount={liveUsed}
            others={liveOthers}
            db={activeDb}
            onCancel={() =>
              openSheet(
                <CategorySheet
                  mode={{ edit: latestCategory }}
                  household={household}
                  initialPlan={initialPlan}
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
        setError('Belum bisa memeriksa kategori. Coba lagi.');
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
      <h2 id={SHEET_TITLE_ID}>
        {isEdit ? `Ubah kategori ${editCategory.name}` : 'Tambah kategori'}
      </h2>

      <form id="kform" noValidate onSubmit={(event) => void handleSubmit(event)}>
        <div className="field">
          <label htmlFor="kname">Nama kategori</label>
          <input
            ref={nameRef}
            id="kname"
            type="text"
            autoComplete="off"
            maxLength={60}
            placeholder="Misalnya: Kesehatan"
            value={nameInput}
            onChange={(event) => {
              setNameInput(event.target.value);
              if (error) setError('');
            }}
            autoFocus
            data-autofocus=""
          />
        </div>

        <AmountField
          id="kplan"
          label="Rencana per periode"
          value={resolvedPlanInput}
          onChange={(next) => {
            setPlanInput(next);
            if (error) setError('');
          }}
          placeholder="300rb"
          inputRef={planRef}
        />

        <p className="err" id="kerr" role={error ? 'alert' : undefined}>
          {error}
        </p>

        <div className="sheet-act">
          <button
            type="button"
            className="secondary"
            id="kcancel"
            onClick={onClose}
            disabled={submitting}
          >
            Batal
          </button>
          <button type="submit" className="primary" disabled={submitting}>
            {isEdit ? 'Simpan perubahan' : 'Tambah'}
          </button>
        </div>
      </form>

      {isEdit ? (
        isReady && others.length === 0 ? (
          <p className="plain meta" style={{ marginTop: '1rem' }}>
            Kategori terakhir tidak bisa dihapus.
          </p>
        ) : (
          <DangerQuiet
            label="Hapus kategori"
            onClick={() => void handleAskDelete()}
            disabled={submitting}
          />
        )
      ) : null}
    </>
  );
}
