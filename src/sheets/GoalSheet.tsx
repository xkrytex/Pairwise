import { useEffect, useRef, useState, type FormEvent } from 'react';
import { getAppDatabase } from '../auth/session';
import type { AppDatabase } from '../db/database';
import { activeMembers, type Household } from '../household/household';
import { formatDecimal, todayIn, type LocalDate } from '../lib/dates';
import { formatRupiah, parseRupiah } from '../lib/money';
import { moveGoalMoney } from '../savings/store';
import type { SavingsGoalItem } from '../savings/useSavings';
import { toAmount, type WalletRow } from '../sync/tables';
import {
  AmountField,
  Chips,
  SHEET_TITLE_ID,
  useToast,
} from '../ui/primitives';

export type GoalSheetProps = {
  item: SavingsGoalItem;
  mode: 'in' | 'out';
  household: Household;
  currentUserId: string;
  dailyWallets: WalletRow[];
  db?: AppDatabase;
  today?: LocalDate;
  onClose: () => void;
};

export function GoalSheet({
  item,
  mode,
  household,
  currentUserId,
  dailyWallets,
  db,
  today,
  onClose,
}: GoalSheetProps) {
  const activeDb = db ?? getAppDatabase();
  const { say } = useToast();
  const take = mode === 'out';
  const currentToday = today ?? todayIn(household.timezone);

  const [amountInput, setAmountInput] = useState('');
  const [pickedWalletId, setPickedWalletId] = useState<string | null>(
    () => dailyWallets[0]?.id ?? null,
  );
  const [reasonInput, setReasonInput] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const submittingRef = useRef(false);
  const mountedRef = useRef(true);
  const amountRef = useRef<HTMLInputElement | null>(null);
  const reasonRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const currentMembers = activeMembers(household.members);
  const otherMember = currentMembers.find(
    (m) => m.userId !== currentUserId && m.displayName.trim().length > 0,
  );
  const partnerName = otherMember?.displayName.trim() || 'pasangan';

  const effectiveWalletId =
    pickedWalletId && dailyWallets.some((w) => w.id === pickedWalletId)
      ? pickedWalletId
      : (dailyWallets[0]?.id ?? null);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submittingRef.current) {
      return;
    }

    const parsedAmount = parseRupiah(amountInput);
    if (parsedAmount === null || parsedAmount <= 0n) {
      setError('Tulis jumlahnya dulu.');
      amountRef.current?.focus();
      return;
    }

    if (take && parsedAmount > item.balance) {
      setError(`Lebih besar dari saldo ${item.goal.name}.`);
      amountRef.current?.focus();
      return;
    }

    const trimmedReason = reasonInput.trim();
    if (take && !trimmedReason) {
      setError(
        `Tulis alasannya dulu. Alasan ikut tercatat dan terlihat oleh ${partnerName}.`,
      );
      reasonRef.current?.focus();
      return;
    }

    if (!effectiveWalletId) {
      setError('Pilih dompetnya dulu.');
      return;
    }

    submittingRef.current = true;
    setSubmitting(true);
    setError('');

    try {
      await moveGoalMoney(activeDb, household.id, {
        goal: item.goal,
        amount: parsedAmount,
        walletId: effectiveWalletId,
        direction: mode,
        reason: take ? trimmedReason : null,
        paidBy: currentUserId,
        occurredOn: currentToday,
      });

      const nextBalance = take
        ? item.balance - parsedAmount
        : item.balance + parsedAmount;
      let rest: string;
      if (item.goal.kind === 'emergency' && item.monthlyExpense > 0n) {
        const nextMonths = Number(nextBalance) / Number(item.monthlyExpense);
        rest = `Sekarang cukup untuk ${formatDecimal(nextMonths, 1)} bulan.`;
      } else if (item.goal.target_amount !== null) {
        rest = `Sekarang ${formatRupiah(nextBalance)} dari ${formatRupiah(toAmount(item.goal.target_amount))}.`;
      } else {
        rest = `Sekarang ${formatRupiah(nextBalance)}.`;
      }

      if (mountedRef.current) {
        onClose();
      }
      say(
        `${take ? `Diambil ${formatRupiah(parsedAmount)} dari ` : `${formatRupiah(parsedAmount)} masuk ke `}${item.goal.name}. ${rest}`,
      );
    } catch (err) {
      if (err instanceof RangeError && err.message.startsWith('Lebih besar')) {
        if (mountedRef.current) {
          setError(`Lebih besar dari saldo ${item.goal.name}.`);
          amountRef.current?.focus();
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

  return (
    <>
      <h2 id={SHEET_TITLE_ID}>
        {take ? `Ambil dari ${item.goal.name}` : `Sisihkan ke ${item.goal.name}`}
      </h2>
      <p className="meta num">{`Saldo sekarang ${formatRupiah(item.balance)}.`}</p>
      <form id="gform" noValidate onSubmit={(event) => void handleSubmit(event)}>
        <AmountField
          id="gamt"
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

        {dailyWallets.length > 0 ? (
          <Chips
            legend={take ? 'Masuk ke dompet' : 'Diambil dari dompet'}
            options={dailyWallets.map((w) => ({ value: w.id, label: w.name }))}
            value={effectiveWalletId}
            onChange={(next) => {
              setPickedWalletId(next);
              if (error) setError('');
            }}
          />
        ) : null}

        {take ? (
          <div className="field">
            <label htmlFor="why">Alasan</label>
            <input
              ref={reasonRef}
              id="why"
              type="text"
              autoComplete="off"
              placeholder="Misalnya: biaya dokter"
              value={reasonInput}
              onChange={(event) => {
                setReasonInput(event.target.value);
                if (error) setError('');
              }}
            />
          </div>
        ) : null}

        <p className="err" id="gerr" role={error ? 'alert' : undefined}>
          {error}
        </p>

        <div className="sheet-act">
          <button
            type="button"
            className="secondary"
            id="gcancel"
            onClick={onClose}
            disabled={submitting}
          >
            Batal
          </button>
          <button type="submit" className="primary" disabled={submitting}>
            {take ? 'Ambil' : 'Sisihkan'}
          </button>
        </div>
      </form>
    </>
  );
}
