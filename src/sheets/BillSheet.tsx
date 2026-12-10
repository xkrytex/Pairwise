import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { getAppDatabase } from '../auth/session';
import type { AppDatabase } from '../db/database';
import type { Household } from '../household/household';
import { todayIn, type LocalDate } from '../lib/dates';
import { isDailyWallet, sortWallets } from '../lib/ledger';
import { installmentMonthly, loanReading } from '../lib/loans';
import { formatRupiah, parseRupiah } from '../lib/money';
import { billDueDate, resolvePeriod } from '../lib/period';
import { incomeTotal } from '../lib/plan';
import { deleteRule, saveRule } from '../plan/store';
import { toAmount, type RecurringRuleRow, type WalletRow } from '../sync/tables';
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

type BillGroup = 'bill' | 'sub';
type BillRepeat = 'monthly' | 'n';

function formatEditableAmount(amountStr: string): string {
  try {
    const value = toAmount(amountStr);
    return value > 0n ? formatRupiah(value).replace(/^-?Rp/, '') : '';
  } catch {
    return '';
  }
}

function parseStrictInt(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    return null;
  }
  const n = Number(trimmed);
  return Number.isSafeInteger(n) ? n : null;
}

type DeleteBillConfirmProps = {
  rule: RecurringRuleRow;
  db: AppDatabase;
  onCancel: () => void;
  onDeleted: () => void;
};

function DeleteBillConfirm({
  rule,
  db,
  onCancel,
  onDeleted,
}: DeleteBillConfirmProps) {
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
      await deleteRule(db, rule.id);
      if (mountedRef.current) {
        onDeleted();
      }
      say(`${rule.name} dihapus dari tagihan.`);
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
        title={rule.is_subscription ? 'Hapus langganan?' : 'Hapus tagihan?'}
        body={`Hapus ${rule.name} dari tagihan? Catatan pembayaran yang sudah ada tetap tersimpan di Riwayat.`}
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

export type BillSheetProps = {
  mode: { new: { isSubscription?: boolean } } | { edit: RecurringRuleRow };
  household: Household;
  db?: AppDatabase;
  today?: LocalDate;
  onClose: () => void;
};

type WalletsQueryData =
  | { status: 'ready'; wallets: WalletRow[] }
  | { status: 'error' };

export function BillSheet({
  mode,
  household,
  db,
  today,
  onClose,
}: BillSheetProps) {
  const activeDb = db ?? getAppDatabase();
  const { openSheet } = useSheet();
  const { say } = useToast();

  const editRule = 'edit' in mode ? mode.edit : null;
  const isEdit = editRule !== null;
  const initialSubscription = editRule
    ? editRule.is_subscription
    : Boolean('new' in mode && mode.new.isSubscription);
  const currentToday = today ?? todayIn(household.timezone);

  const [nameInput, setNameInput] = useState(() => editRule?.name ?? '');
  const [amountInput, setAmountInput] = useState(() =>
    editRule ? formatEditableAmount(editRule.amount) : '',
  );
  const [domInput, setDomInput] = useState(() =>
    editRule ? String(editRule.day_of_month) : '',
  );
  const [group, setGroup] = useState<BillGroup>(() =>
    initialSubscription ? 'sub' : 'bill',
  );
  const [repeat, setRepeat] = useState<BillRepeat>(() =>
    editRule?.remaining_count !== null && editRule?.remaining_count !== undefined
      ? 'n'
      : 'monthly',
  );
  const [leftInput, setLeftInput] = useState(() =>
    editRule?.remaining_count !== null && editRule?.remaining_count !== undefined
      ? String(editRule.remaining_count)
      : '',
  );
  const [principalInput, setPrincipalInput] = useState(() =>
    editRule?.loan_principal ? formatEditableAmount(editRule.loan_principal) : '',
  );
  const [totalCountInput, setTotalCountInput] = useState(() =>
    editRule?.loan_total_count !== null &&
    editRule?.loan_total_count !== undefined
      ? String(editRule.loan_total_count)
      : '',
  );
  const [pickedWalletId, setPickedWalletId] = useState<string | null>(
    () => editRule?.wallet_id ?? null,
  );
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const submittingRef = useRef(false);
  const mountedRef = useRef(true);
  const nameRef = useRef<HTMLInputElement | null>(null);
  const amountRef = useRef<HTMLInputElement | null>(null);
  const domRef = useRef<HTMLInputElement | null>(null);
  const leftRef = useRef<HTMLInputElement | null>(null);
  const principalRef = useRef<HTMLInputElement | null>(null);
  const totalCountRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const walletsQuery = useLiveQuery(async (): Promise<WalletsQueryData> => {
    try {
      const rows = await activeDb.wallets
        .where('household_id')
        .equals(household.id)
        .filter((w) => w.deleted_at === null)
        .toArray();
      return { status: 'ready', wallets: sortWallets(rows) };
    } catch {
      return { status: 'error' };
    }
  }, [activeDb, household.id]);

  const activeRules = useLiveQuery(async () => {
    try {
      return await activeDb.recurring_rules
        .where('household_id')
        .equals(household.id)
        .filter((r) => r.deleted_at === null)
        .toArray();
    } catch {
      return [];
    }
  }, [activeDb, household.id]);

  const editRuleId = editRule?.id ?? null;
  const otherInstallmentMonthly = activeRules
    ? installmentMonthly(
        editRuleId
          ? activeRules.filter((r) => r.id !== editRuleId)
          : activeRules,
      )
    : 0n;

  const householdIncome = incomeTotal(household.members);

  const loanReadings = loanReading({
    amount: parseRupiah(amountInput),
    principal: parseRupiah(principalInput),
    totalCount: parseStrictInt(totalCountInput),
    otherMonthly: otherInstallmentMonthly,
    income: householdIncome,
    installment: repeat === 'n',
  });

  const dailyWallets = useMemo(
    () =>
      walletsQuery?.status === 'ready'
        ? walletsQuery.wallets.filter(isDailyWallet)
        : [],
    [walletsQuery],
  );

  const effectiveWalletId = useMemo(() => {
    if (
      pickedWalletId &&
      dailyWallets.some((wallet) => wallet.id === pickedWalletId)
    ) {
      return pickedWalletId;
    }
    if (
      editRule?.wallet_id &&
      dailyWallets.some((wallet) => wallet.id === editRule.wallet_id)
    ) {
      return editRule.wallet_id;
    }
    return dailyWallets[0]?.id ?? null;
  }, [pickedWalletId, dailyWallets, editRule]);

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
      setError('Tulis jumlahnya dulu. Contoh: 150rb.');
      amountRef.current?.focus();
      return;
    }

    const parsedDom = parseStrictInt(domInput);
    if (parsedDom === null || parsedDom < 1 || parsedDom > 31) {
      setError('Tanggal harus angka 1 sampai 31.');
      domRef.current?.focus();
      return;
    }

    let parsedLeft: number | null = null;
    let parsedPrincipal: bigint | null = null;
    let parsedTotalCount: number | null = null;
    if (repeat === 'n') {
      parsedLeft = parseStrictInt(leftInput);
      if (parsedLeft === null || parsedLeft < 1) {
        setError('Tulis sisa berapa kali, minimal 1.');
        leftRef.current?.focus();
        return;
      }

      const prinTrimmed = principalInput.trim();
      const totTrimmed = totalCountInput.trim();
      const candidatePrin = prinTrimmed ? parseRupiah(prinTrimmed) : null;
      const candidateTot = totTrimmed ? parseStrictInt(totTrimmed) : null;

      if (
        prinTrimmed.length > 0 &&
        (candidatePrin === null || candidatePrin <= 0n)
      ) {
        setError('Pinjaman awal belum terbaca. Contoh: 16jt.');
        principalRef.current?.focus();
        return;
      }

      if (totTrimmed.length > 0 && (candidateTot === null || candidateTot < parsedLeft)) {
        setError(
          `Jumlah kali seluruhnya tidak boleh lebih kecil dari sisa ${parsedLeft} kali.`,
        );
        totalCountRef.current?.focus();
        return;
      }

      if (totTrimmed.length > 0 && candidateTot !== null && candidateTot > 600) {
        setError('Jumlah kali seluruhnya maksimal 600.');
        totalCountRef.current?.focus();
        return;
      }

      const hasPrin = candidatePrin !== null && candidatePrin > 0n;
      const hasTot = totTrimmed.length > 0;
      if (hasPrin !== hasTot) {
        setError(
          'Isi pinjaman awal dan jumlah kali seluruhnya, atau kosongkan keduanya.',
        );
        (hasPrin ? totalCountRef.current : principalRef.current)?.focus();
        return;
      }

      if (hasPrin && candidateTot !== null) {
        const totalPaid = parsedAmount * BigInt(candidateTot);
        if (totalPaid < candidatePrin) {
          setError(
            `Pinjaman awal lebih besar dari total cicilan ${formatRupiah(totalPaid)}. Periksa lagi angkanya.`,
          );
          principalRef.current?.focus();
          return;
        }
        parsedPrincipal = candidatePrin;
        parsedTotalCount = candidateTot;
      }
    }

    if (walletsQuery?.status === 'error') {
      setError('Belum bisa memuat dompet. Coba lagi.');
      return;
    }

    submittingRef.current = true;
    setSubmitting(true);
    setError('');

    try {
      let resolvedWalletId = effectiveWalletId;
      if (walletsQuery === undefined) {
        const walletRows = await activeDb.wallets
          .where('household_id')
          .equals(household.id)
          .filter((w) => w.deleted_at === null)
          .toArray();
        const liveDaily = sortWallets(walletRows).filter(isDailyWallet);
        if (
          pickedWalletId &&
          liveDaily.some((wallet) => wallet.id === pickedWalletId)
        ) {
          resolvedWalletId = pickedWalletId;
        } else if (
          editRule?.wallet_id &&
          liveDaily.some((wallet) => wallet.id === editRule.wallet_id)
        ) {
          resolvedWalletId = editRule.wallet_id;
        } else {
          resolvedWalletId = liveDaily[0]?.id ?? null;
        }
      }

      await saveRule(activeDb, household.id, {
        id: editRule?.id,
        name: trimmedName,
        amount: parsedAmount,
        dayOfMonth: parsedDom,
        walletId: resolvedWalletId,
        isSubscription: group === 'sub',
        remainingCount: parsedLeft,
        loanPrincipal: parsedPrincipal,
        loanTotalCount: parsedTotalCount,
      });

      const [freshRules, freshCloses] = await Promise.all([
        activeDb.recurring_rules
          .where('household_id')
          .equals(household.id)
          .filter(
            (r) =>
              r.deleted_at === null &&
              (r.remaining_count === null || r.remaining_count > 0),
          )
          .toArray(),
        activeDb.period_closes
          .where('household_id')
          .equals(household.id)
          .filter((row) => row.deleted_at === null)
          .toArray(),
      ]);

      const period = resolvePeriod(
        household.payday,
        freshCloses.map((c) => c.period_start),
        currentToday,
      );
      let nextBillTotal = 0n;
      for (const r of freshRules) {
        if (billDueDate(r.day_of_month, period) !== null) {
          nextBillTotal += toAmount(r.amount);
        }
      }

      const groupLabel = group === 'sub' ? 'langganan' : 'tagihan';
      const prefix = isEdit
        ? `${trimmedName} diubah.`
        : `${trimmedName} ditambahkan ke ${groupLabel}.`;

      if (mountedRef.current) {
        onClose();
      }
      say(`${prefix} Rencana tagihan sekarang ${formatRupiah(nextBillTotal)}.`);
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
    if (!editRule || submittingRef.current) {
      return;
    }
    openSheet(
      <DeleteBillConfirm
        rule={editRule}
        db={activeDb}
        onCancel={() =>
          openSheet(
            <BillSheet
              mode={{ edit: editRule }}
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

  const title = isEdit
    ? `Ubah ${editRule.name}`
    : initialSubscription
      ? 'Tambah langganan'
      : 'Tambah tagihan';

  return (
    <>
      <h2 id={SHEET_TITLE_ID}>{title}</h2>
      <form id="bform" noValidate onSubmit={(event) => void handleSubmit(event)}>
        <div className="field">
          <label htmlFor="bname">Nama</label>
          <input
            ref={nameRef}
            id="bname"
            type="text"
            autoComplete="off"
            maxLength={60}
            placeholder={
              initialSubscription ? 'Misalnya: Netflix' : 'Misalnya: Air PDAM'
            }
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
          id="bamt"
          label="Jumlah per bulan"
          value={amountInput}
          onChange={(next) => {
            setAmountInput(next);
            if (error) setError('');
          }}
          placeholder="150rb"
          inputRef={amountRef}
        />

        <div className="field">
          <label htmlFor="bdom">Tanggal jatuh tempo</label>
          <input
            ref={domRef}
            id="bdom"
            inputMode="numeric"
            autoComplete="off"
            placeholder="1 sampai 31"
            value={domInput}
            onChange={(event) => {
              setDomInput(event.target.value);
              if (error) setError('');
            }}
          />
        </div>

        <p className="flabel" id="bgL">
          Kelompok
        </p>
        <div style={{ marginBottom: '.75rem' }}>
          <SegmentedControl
            labelledBy="bgL"
            options={[
              { value: 'bill', label: 'Tagihan' },
              { value: 'sub', label: 'Langganan' },
            ]}
            value={group}
            onChange={(next) => {
              setGroup(next);
              if (error) setError('');
            }}
          />
        </div>

        <p className="flabel" id="brL">
          Berulang
        </p>
        <div style={{ marginBottom: '.75rem' }}>
          <SegmentedControl
            labelledBy="brL"
            options={[
              { value: 'monthly', label: 'Setiap bulan' },
              { value: 'n', label: 'Beberapa kali' },
            ]}
            value={repeat}
            onChange={(next) => {
              setRepeat(next);
              if (error) setError('');
            }}
          />
        </div>

        {repeat === 'n' ? (
          <>
            <div className="field" id="bleftBox">
              <label htmlFor="bleft">Sisa berapa kali</label>
              <input
                ref={leftRef}
                id="bleft"
                inputMode="numeric"
                autoComplete="off"
                placeholder="Misalnya: 5"
                value={leftInput}
                onChange={(event) => {
                  setLeftInput(event.target.value);
                  if (error) setError('');
                }}
                aria-describedby="bleftH"
              />
              <p className="hint" id="bleftH">
                Untuk cicilan. Setelah lunas, tagihan hilang sendiri.
              </p>
            </div>

            <div id="loanBox">
              <div className="field">
                <label htmlFor="lprin">Pinjaman awal, boleh kosong</label>
                <input
                  ref={principalRef}
                  id="lprin"
                  className="num"
                  inputMode="decimal"
                  autoComplete="off"
                  placeholder="16jt"
                  value={principalInput}
                  onChange={(event) => {
                    setPrincipalInput(event.target.value);
                    if (error) setError('');
                  }}
                />
              </div>
              <div className="field">
                <label htmlFor="ltot">
                  Jumlah kali seluruhnya, boleh kosong
                </label>
                <input
                  ref={totalCountRef}
                  id="ltot"
                  inputMode="numeric"
                  autoComplete="off"
                  placeholder="24"
                  value={totalCountInput}
                  onChange={(event) => {
                    setTotalCountInput(event.target.value);
                    if (error) setError('');
                  }}
                  aria-describedby="ltotH"
                />
                <p className="hint" id="ltotH">
                  Dua isian ini untuk menghitung bunga dan rencana pelunasan.
                </p>
              </div>
              <p className="read num" id="loanR" aria-live="polite">
                {loanReadings.map((item, idx) => (
                  <span
                    key={item.text}
                    className={item.warn ? 'warn' : undefined}
                  >
                    {idx > 0 ? ' ' : ''}
                    {item.text}
                  </span>
                ))}
              </p>
            </div>
          </>
        ) : null}

        {dailyWallets.length > 0 ? (
          <Chips
            legend="Biasanya dibayar dari"
            options={dailyWallets.map((w) => ({
              value: w.id,
              label: w.name,
            }))}
            value={effectiveWalletId}
            onChange={(next) => {
              setPickedWalletId(next);
              if (error) setError('');
            }}
          />
        ) : null}

        <p className="err" id="berr" role={error ? 'alert' : undefined}>
          {error}
        </p>

        <div className="sheet-act">
          <button
            type="button"
            className="secondary"
            id="bcancel"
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
          label={editRule.is_subscription ? 'Hapus langganan' : 'Hapus tagihan'}
          onClick={handleAskDelete}
          disabled={submitting}
        />
      ) : null}
    </>
  );
}
