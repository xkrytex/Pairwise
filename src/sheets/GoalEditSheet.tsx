import { useEffect, useRef, useState, type FormEvent } from 'react';
import { getAppDatabase } from '../auth/session';
import type { AppDatabase } from '../db/database';
import type { Household } from '../household/household';
import { todayIn, type LocalDate } from '../lib/dates';
import { formatRupiah, parseRupiah } from '../lib/money';
import { monthOf } from '../lib/months';
import { incomeTotal } from '../lib/plan';
import { deleteGoal, saveGoal } from '../savings/store';
import type { SavingsGoalItem } from '../savings/useSavings';
import { toAmount, type GoalRow } from '../sync/tables';
import {
  Chips,
  Confirm,
  DangerQuiet,
  SHEET_TITLE_ID,
  useSheet,
  useToast,
} from '../ui/primitives';

function formatEditableAmount(value: bigint): string {
  return value > 0n ? formatRupiah(value).replace(/^-?Rp/, '') : '';
}

function parseStrictInt(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    return null;
  }
  const n = Number(trimmed);
  return Number.isSafeInteger(n) ? n : null;
}

type DeleteGoalConfirmProps = {
  item: SavingsGoalItem;
  otherGoals: GoalRow[];
  db: AppDatabase;
  onCancel: () => void;
  onDeleted: () => void;
};

function DeleteGoalConfirm({
  item,
  otherGoals,
  db,
  onCancel,
  onDeleted,
}: DeleteGoalConfirmProps) {
  const { say } = useToast();
  const [moveToId, setMoveToId] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState('');
  const [deleting, setDeleting] = useState(false);
  const deletingRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const hasBalance = item.balance > 0n;

  async function handleConfirm() {
    if (deletingRef.current) {
      return;
    }
    if (hasBalance && !moveToId) {
      setDeleteError('Pilih tujuan untuk memindahkan saldo.');
      return;
    }

    deletingRef.current = true;
    setDeleting(true);
    setDeleteError('');

    try {
      await deleteGoal(db, item.goal.id, hasBalance ? moveToId : null);
      const targetName =
        hasBalance && moveToId
          ? otherGoals.find((g) => g.id === moveToId)?.name ?? null
          : null;
      if (mountedRef.current) {
        onDeleted();
      }
      say(
        `${item.goal.name} dihapus.${targetName ? ` Saldonya dipindah ke ${targetName}.` : ''}`,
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
      title="Hapus tujuan?"
      body={
        hasBalance
          ? `Saldo ${formatRupiah(item.balance)} harus dipindah ke tujuan lain dulu.`
          : `Hapus ${item.goal.name}?`
      }
      confirmLabel={hasBalance ? 'Pindahkan dan hapus' : 'Hapus'}
      onConfirm={() => void handleConfirm()}
      onCancel={onCancel}
      confirmDisabled={deleting}
    >
      {hasBalance ? (
        <Chips
          legend="Pindahkan saldo ke"
          options={otherGoals.map((g) => ({ value: g.id, label: g.name }))}
          value={moveToId}
          onChange={(next) => {
            setMoveToId(next);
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

export type GoalEditSheetProps = {
  mode: 'new' | { edit: SavingsGoalItem };
  allGoals: GoalRow[];
  household: Household;
  db?: AppDatabase;
  today?: LocalDate;
  onClose: () => void;
};

export function GoalEditSheet({
  mode,
  allGoals,
  household,
  db,
  today,
  onClose,
}: GoalEditSheetProps) {
  const activeDb = db ?? getAppDatabase();
  const { openSheet } = useSheet();
  const { say } = useToast();

  const editItem = mode === 'new' ? null : mode.edit;
  const editGoal = editItem?.goal ?? null;
  const isEdit = editGoal !== null;
  const isEmergency = editGoal?.kind === 'emergency';
  const currentToday = today ?? todayIn(household.timezone);

  const [nameInput, setNameInput] = useState(() => editGoal?.name ?? '');
  const [targetMonthsInput, setTargetMonthsInput] = useState(() =>
    editGoal?.target_months ? String(editGoal.target_months) : '6',
  );
  const [monthlySpendInput, setMonthlySpendInput] = useState(() =>
    editItem && isEmergency
      ? formatEditableAmount(editItem.monthlyExpense)
      : '',
  );
  const [targetAmountInput, setTargetAmountInput] = useState(() =>
    editGoal && !isEmergency && editGoal.target_amount
      ? formatEditableAmount(toAmount(editGoal.target_amount))
      : '',
  );
  const [deadlineInput, setDeadlineInput] = useState(
    () => editGoal?.deadline ?? '',
  );
  const [routineInput, setRoutineInput] = useState(() =>
    editGoal ? formatEditableAmount(toAmount(editGoal.monthly_contribution)) : '',
  );
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const submittingRef = useRef(false);
  const mountedRef = useRef(true);
  const nameRef = useRef<HTMLInputElement | null>(null);
  const monthsRef = useRef<HTMLInputElement | null>(null);
  const spendRef = useRef<HTMLInputElement | null>(null);
  const targetRef = useRef<HTMLInputElement | null>(null);
  const deadlineRef = useRef<HTMLInputElement | null>(null);
  const routineRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const otherGoals = editGoal
    ? allGoals.filter(
        (g) => g.deleted_at === null && g.kind !== 'annual' && g.id !== editGoal.id,
      )
    : [];

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submittingRef.current) {
      return;
    }

    const trimmedName = nameInput.trim();
    if (!trimmedName) {
      setError('Tulis nama tujuannya dulu.');
      nameRef.current?.focus();
      return;
    }
    if (trimmedName.length > 60) {
      setError('Nama tujuan maksimal 60 karakter.');
      nameRef.current?.focus();
      return;
    }

    const routineTrimmed = routineInput.trim();
    let parsedRoutine = 0n;
    if (routineTrimmed.length > 0) {
      const parsed = parseRupiah(routineTrimmed);
      if (parsed === null || parsed < 0n) {
        setError('Setoran rutin belum terbaca. Contoh: 500rb.');
        routineRef.current?.focus();
        return;
      }
      parsedRoutine = parsed;
    }

    let parsedTargetAmount: bigint;
    let parsedTargetMonths: number | null = null;
    let parsedDeadline: string | null = null;

    if (isEmergency) {
      const m = parseStrictInt(targetMonthsInput);
      if (m === null || m < 1 || m > 24) {
        setError('Target bulan harus 1 sampai 24.');
        monthsRef.current?.focus();
        return;
      }
      const sp = parseRupiah(monthlySpendInput);
      if (sp === null || sp <= 0n) {
        setError('Tulis pengeluaran per bulan.');
        spendRef.current?.focus();
        return;
      }
      parsedTargetMonths = m;
      parsedTargetAmount = sp;
    } else {
      const t = parseRupiah(targetAmountInput);
      if (t === null || t <= 0n) {
        setError('Tulis targetnya dulu. Contoh: 5jt.');
        targetRef.current?.focus();
        return;
      }
      if (!deadlineInput || !/^\d{4}-(0[1-9]|1[0-2])$/.test(deadlineInput)) {
        setError('Pilih bulan target tercapai.');
        deadlineRef.current?.focus();
        return;
      }
      parsedTargetAmount = t;
      parsedDeadline = deadlineInput;
    }

    submittingRef.current = true;
    setSubmitting(true);
    setError('');

    try {
      await saveGoal(activeDb, household.id, {
        id: editGoal?.id,
        kind: isEmergency ? 'emergency' : 'regular',
        name: trimmedName,
        targetAmount: parsedTargetAmount,
        targetMonths: parsedTargetMonths,
        deadline: parsedDeadline,
        monthlyContribution: parsedRoutine,
      });

      const freshGoals = await activeDb.goals
        .where('household_id')
        .equals(household.id)
        .filter((g) => g.deleted_at === null && g.kind !== 'annual')
        .toArray();
      const totalRoutine = freshGoals.reduce(
        (acc, g) => acc + toAmount(g.monthly_contribution),
        0n,
      );
      const inc = incomeTotal(household.members);
      const pctBigInt = BigInt(Math.round(household.settings.savePct));
      const pctTarget =
        inc * pctBigInt <= 0n ? 0n : (inc * pctBigInt + 50n) / 100n;

      const prefix = isEdit
        ? `${trimmedName} diubah.`
        : `Tujuan ${trimmedName} ditambahkan.`;
      const extra =
        totalRoutine > pctTarget
          ? ` Setoran rutin semua tujuan ${formatRupiah(totalRoutine)}, lebih besar dari porsi ${household.settings.savePct}%. Rencana tabungan ikut naik.`
          : '';

      if (mountedRef.current) {
        onClose();
      }
      say(`${prefix}${extra}`);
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
    if (!editItem || submittingRef.current) {
      return;
    }
    openSheet(
      <DeleteGoalConfirm
        item={editItem}
        otherGoals={otherGoals}
        db={activeDb}
        onCancel={() =>
          openSheet(
            <GoalEditSheet
              mode={{ edit: editItem }}
              allGoals={allGoals}
              household={household}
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
      <h2 id={SHEET_TITLE_ID}>
        {isEdit ? `Ubah ${editGoal.name}` : 'Tambah tujuan'}
      </h2>
      <form id="oform" noValidate onSubmit={(event) => void handleSubmit(event)}>
        <div className="field">
          <label htmlFor="oname">Nama tujuan</label>
          <input
            ref={nameRef}
            id="oname"
            type="text"
            autoComplete="off"
            maxLength={60}
            placeholder="Misalnya: Servis motor"
            value={nameInput}
            onChange={(event) => {
              setNameInput(event.target.value);
              if (error) setError('');
            }}
            autoFocus
            data-autofocus=""
          />
        </div>

        {isEmergency ? (
          <div className="two-col">
            <div className="field">
              <label htmlFor="omon">Target, dalam bulan</label>
              <input
                ref={monthsRef}
                id="omon"
                inputMode="numeric"
                autoComplete="off"
                value={targetMonthsInput}
                onChange={(event) => {
                  setTargetMonthsInput(event.target.value);
                  if (error) setError('');
                }}
              />
            </div>
            <div className="field">
              <label htmlFor="ospend">Pengeluaran per bulan</label>
              <input
                ref={spendRef}
                id="ospend"
                className="num"
                inputMode="decimal"
                autoComplete="off"
                value={monthlySpendInput}
                onChange={(event) => {
                  setMonthlySpendInput(event.target.value);
                  if (error) setError('');
                }}
              />
            </div>
          </div>
        ) : (
          <div className="two-col">
            <div className="field">
              <label htmlFor="otarget">Target</label>
              <input
                ref={targetRef}
                id="otarget"
                className="num"
                inputMode="decimal"
                autoComplete="off"
                placeholder="5jt"
                value={targetAmountInput}
                onChange={(event) => {
                  setTargetAmountInput(event.target.value);
                  if (error) setError('');
                }}
              />
            </div>
            <div className="field">
              <label htmlFor="odue">Tercapai pada</label>
              <input
                ref={deadlineRef}
                id="odue"
                type="month"
                min={monthOf(currentToday)}
                value={deadlineInput}
                onChange={(event) => {
                  setDeadlineInput(event.target.value);
                  if (error) setError('');
                }}
              />
            </div>
          </div>
        )}

        <div className="field">
          <label htmlFor="orutin">Setoran rutin per gajian</label>
          <input
            ref={routineRef}
            id="orutin"
            className="num"
            inputMode="decimal"
            autoComplete="off"
            placeholder="0"
            value={routineInput}
            onChange={(event) => {
              setRoutineInput(event.target.value);
              if (error) setError('');
            }}
            aria-describedby="orutinH"
          />
          <p className="hint" id="orutinH">
            Ikut disisihkan setiap gaji dicatat.
          </p>
        </div>

        <p className="err" id="oerr" role={error ? 'alert' : undefined}>
          {error}
        </p>

        <div className="sheet-act">
          <button
            type="button"
            className="secondary"
            id="ocancel"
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

      {editItem ? (
        editItem.balance > 0n && otherGoals.length === 0 ? (
          <p className="plain meta" style={{ marginTop: '.75rem' }}>
            Ambil dulu saldonya sebelum menghapus tujuan terakhir.
          </p>
        ) : (
          <DangerQuiet
            label="Hapus tujuan"
            onClick={handleAskDelete}
            disabled={submitting}
          />
        )
      ) : null}
    </>
  );
}
