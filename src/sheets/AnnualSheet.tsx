import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { getAppDatabase } from '../auth/session';
import type { AppDatabase } from '../db/database';
import type { Household } from '../household/household';
import { annualMonthly } from '../lib/annual';
import { todayIn, type LocalDate } from '../lib/dates';
import { formatRupiah, parseRupiah } from '../lib/money';
import {
  MONTHS_LONG,
  monthLabel,
  monthOf,
  type YearMonth,
} from '../lib/months';
import { deleteAnnual, saveAnnual } from '../savings/store';
import { toAmount, type GoalRow } from '../sync/tables';
import {
  AmountField,
  Confirm,
  DangerQuiet,
  SHEET_TITLE_ID,
  useSheet,
  useToast,
} from '../ui/primitives';

function formatEditableAmount(value: bigint): string {
  return value > 0n ? formatRupiah(value).replace(/^-?Rp/, '') : '';
}

function parseDeadlineParts(
  deadline: string | null | undefined,
  today: LocalDate,
): [number, number] {
  if (deadline && /^\d{4}-(0[1-9]|1[0-2])$/.test(deadline)) {
    const [y, m] = deadline.split('-').map(Number);
    return [y, m];
  }
  const [y, m] = monthOf(today).split('-').map(Number);
  return [y + 1, m];
}

function formatYearMonth(year: number, month: number): YearMonth {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}`;
}

type DeleteAnnualConfirmProps = {
  goal: GoalRow;
  balance: bigint;
  db: AppDatabase;
  onCancel: () => void;
  onDeleted: () => void;
};

function DeleteAnnualConfirm({
  goal,
  balance,
  db,
  onCancel,
  onDeleted,
}: DeleteAnnualConfirmProps) {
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
      const result = await deleteAnnual(db, goal.id);
      if (mountedRef.current) {
        onDeleted();
      }
      const movedText =
        result.amount > 0n && result.movedTo
          ? ` ${formatRupiah(result.amount)} pindah ke ${result.movedTo.name}.`
          : '';
      say(`${goal.name} dihapus.${movedText}`);
    } catch (err) {
      console.error(err);
      if (mountedRef.current) {
        deletingRef.current = false;
        setDeleting(false);
        setDeleteError('Belum bisa menghapus. Coba lagi.');
      }
    }
  }

  const body =
    balance > 0n
      ? `Hapus ${goal.name}? ${formatRupiah(balance)} yang sudah terkumpul pindah ke tujuan tabungan pertama.`
      : `Hapus ${goal.name}?`;

  return (
    <>
      <Confirm
        title="Hapus biaya tahunan?"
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

export type AnnualSheetProps = {
  mode: 'new' | { edit: GoalRow };
  household: Household;
  initialBalance?: bigint;
  db?: AppDatabase;
  today?: LocalDate;
  onClose: () => void;
};

export function AnnualSheet({
  mode,
  household,
  initialBalance,
  db,
  today,
  onClose,
}: AnnualSheetProps) {
  const activeDb = db ?? getAppDatabase();
  const { openSheet } = useSheet();
  const { say } = useToast();

  const editGoal = mode === 'new' ? null : mode.edit;
  const isEdit = editGoal !== null;
  const currentToday = today ?? todayIn(household.timezone);
  const currentYm = monthOf(currentToday);
  const currentYear = Number(currentYm.slice(0, 4));

  const [initialYear, initialMonth] = parseDeadlineParts(
    editGoal?.deadline,
    currentToday,
  );
  const resolvedInitialBalance =
    initialBalance ?? (editGoal ? toAmount(editGoal.opening_amount) : 0n);

  const [nameInput, setNameInput] = useState(() => editGoal?.name ?? '');
  const [amountInput, setAmountInput] = useState(() =>
    editGoal?.target_amount
      ? formatEditableAmount(toAmount(editGoal.target_amount))
      : '',
  );
  const [month, setMonth] = useState<number>(initialMonth);
  const [year, setYear] = useState<number>(initialYear);
  const [collectedInput, setCollectedInput] = useState(() =>
    formatEditableAmount(resolvedInitialBalance),
  );
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const submittingRef = useRef(false);
  const mountedRef = useRef(true);
  const nameRef = useRef<HTMLInputElement | null>(null);
  const amountRef = useRef<HTMLInputElement | null>(null);
  const monthRef = useRef<HTMLSelectElement | null>(null);
  const collectedRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const yearOptions = useMemo(() => {
    const base = [currentYear, currentYear + 1, currentYear + 2];
    if (!base.includes(initialYear)) {
      return [...base, initialYear].sort((a, b) => a - b);
    }
    return base;
  }, [currentYear, initialYear]);

  const due = formatYearMonth(year, month);

  const planReading = useMemo(() => {
    const parsedAmount = parseRupiah(amountInput);
    if (parsedAmount === null || parsedAmount <= 0n) {
      return '';
    }
    const parsedCollected = collectedInput.trim()
      ? (parseRupiah(collectedInput) ?? 0n)
      : 0n;
    if (parsedCollected >= parsedAmount) {
      return 'Sudah terkumpul semua.';
    }
    const per = annualMonthly(
      {
        id: 'preview',
        household_id: household.id,
        hlc: '',
        updated_by: null,
        deleted_at: null,
        server_seq: 0,
        created_at: '',
        name: '',
        kind: 'annual',
        target_amount: parsedAmount.toString(),
        target_months: null,
        deadline: due,
        monthly_contribution: '0',
        opening_amount: '0',
        sort_order: 0,
      },
      parsedCollected,
      currentToday,
    );
    return per > 0n
      ? `Disisihkan ${formatRupiah(per)} per bulan sampai ${monthLabel(due)}.`
      : 'Sudah terkumpul semua.';
  }, [amountInput, collectedInput, due, currentToday, household.id]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submittingRef.current) {
      return;
    }

    const trimmedName = nameInput.trim();
    if (!trimmedName) {
      setError('Tulis namanya dulu.');
      nameRef.current?.focus();
      return;
    }
    if (trimmedName.length > 60) {
      setError('Nama maksimal 60 karakter.');
      nameRef.current?.focus();
      return;
    }

    const parsedAmount = parseRupiah(amountInput);
    if (parsedAmount === null || parsedAmount <= 0n) {
      setError('Tulis jumlahnya dulu. Contoh: 450rb.');
      amountRef.current?.focus();
      return;
    }

    if (due < currentYm) {
      setError('Bulan jatuh tempo sudah lewat. Pilih jatuh tempo berikutnya.');
      monthRef.current?.focus();
      return;
    }

    const colTrimmed = collectedInput.trim();
    let parsedCollected = 0n;
    if (colTrimmed.length > 0) {
      const parsed = parseRupiah(colTrimmed);
      if (parsed === null || parsed < 0n) {
        setError('Jumlah terkumpul belum terbaca. Contoh: 150rb.');
        collectedRef.current?.focus();
        return;
      }
      parsedCollected = parsed;
    }

    if (parsedCollected > parsedAmount) {
      setError('Yang terkumpul lebih besar dari jumlahnya.');
      collectedRef.current?.focus();
      return;
    }

    submittingRef.current = true;
    setSubmitting(true);
    setError('');

    try {
      const saved = await saveAnnual(activeDb, household.id, {
        id: editGoal?.id,
        name: trimmedName,
        amount: parsedAmount,
        deadline: due,
        collected: parsedCollected,
      });

      const per = annualMonthly(saved, parsedCollected, currentToday);
      const prefix = isEdit
        ? `${trimmedName} diubah.`
        : `${trimmedName} ditambahkan.`;
      const suffix =
        per > 0n
          ? ` Disisihkan ${formatRupiah(per)} per bulan.`
          : ' Sudah terkumpul semua.';

      if (mountedRef.current) {
        onClose();
      }
      say(`${prefix}${suffix}`);
    } catch (err) {
      if (
        err instanceof RangeError &&
        err.message.startsWith('Yang terkumpul tidak boleh lebih kecil')
      ) {
        if (mountedRef.current) {
          setError(err.message);
          collectedRef.current?.focus();
        }
      } else {
        console.error(err);
        if (mountedRef.current) {
          setError('Belum bisa disimpan. Coba lagi.');
        }
      }
    } finally {
      submittingRef.current = false;
      if (mountedRef.current) {
        setSubmitting(false);
      }
    }
  }

  function handleAskDelete() {
    if (!editGoal || submittingRef.current) {
      return;
    }
    openSheet(
      <DeleteAnnualConfirm
        goal={editGoal}
        balance={resolvedInitialBalance}
        db={activeDb}
        onCancel={() =>
          openSheet(
            <AnnualSheet
              mode={{ edit: editGoal }}
              household={household}
              initialBalance={resolvedInitialBalance}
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
        {isEdit ? `Ubah ${editGoal.name}` : 'Tambah biaya tahunan'}
      </h2>
      <form id="yform" noValidate onSubmit={(event) => void handleSubmit(event)}>
        <div className="field">
          <label htmlFor="yname">Nama</label>
          <input
            ref={nameRef}
            id="yname"
            type="text"
            autoComplete="off"
            maxLength={60}
            placeholder="Misalnya: Pajak motor"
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
          id="yamt"
          label="Jumlah per tahun"
          value={amountInput}
          onChange={(next) => {
            setAmountInput(next);
            if (error) setError('');
          }}
          placeholder="450rb"
          inputRef={amountRef}
        />

        <div className="two-col">
          <div className="field">
            <label htmlFor="ym">Bulan jatuh tempo</label>
            <select
              ref={monthRef}
              id="ym"
              value={String(month)}
              onChange={(event) => {
                setMonth(Number(event.target.value));
                if (error) setError('');
              }}
            >
              {MONTHS_LONG.map((label, idx) => (
                <option key={label} value={String(idx + 1)}>
                  {label}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="yy">Tahun</label>
            <select
              id="yy"
              value={String(year)}
              onChange={(event) => {
                setYear(Number(event.target.value));
                if (error) setError('');
              }}
            >
              {yearOptions.map((y) => (
                <option key={y} value={String(y)}>
                  {y}
                </option>
              ))}
            </select>
          </div>
        </div>

        <AmountField
          id="ycol"
          label="Sudah terkumpul (boleh kosong)"
          value={collectedInput}
          onChange={(next) => {
            setCollectedInput(next);
            if (error) setError('');
          }}
          placeholder="0"
          inputRef={collectedRef}
        />

        <p className="read num" id="yplan" aria-live="polite">
          {planReading}
        </p>
        <p className="err" id="yerr" role={error ? 'alert' : undefined}>
          {error}
        </p>

        <div className="sheet-act">
          <button
            type="button"
            className="secondary"
            id="ycancel"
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
        <DangerQuiet
          label="Hapus biaya tahunan"
          onClick={handleAskDelete}
          disabled={submitting}
        />
      ) : null}
    </>
  );
}
