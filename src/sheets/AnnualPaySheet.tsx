import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { useConnection } from '../app/connection';
import { getAppDatabase } from '../auth/session';
import type { AppDatabase } from '../db/database';
import type { Household } from '../household/household';
import { todayIn, type LocalDate } from '../lib/dates';
import { isDailyWallet, sortWallets } from '../lib/ledger';
import { formatRupiah, parseRupiah } from '../lib/money';
import { monthLabel } from '../lib/months';
import { goalBalance } from '../lib/savings';
import { payAnnual } from '../savings/store';
import { syncStatusStore } from '../sync/status';
import { toAmount, type GoalRow, type WalletRow } from '../sync/tables';
import {
  AmountField,
  Chips,
  SHEET_TITLE_ID,
  useToast,
  type SheetContextValue,
} from '../ui/primitives';

export type AnnualPaySheetProps = {
  goalId: string;
  household: Household;
  currentUserId: string;
  db?: AppDatabase;
  today?: LocalDate;
  onClose: () => void;
};

export type OpenAnnualPaySheetOptions = Omit<AnnualPaySheetProps, 'onClose'> & {
  openSheet: SheetContextValue['openSheet'];
  closeSheet: SheetContextValue['closeSheet'];
  opener?: HTMLElement;
};

export function openAnnualPaySheet({
  openSheet,
  closeSheet,
  opener,
  ...props
}: OpenAnnualPaySheetOptions): void {
  openSheet(<AnnualPaySheet {...props} onClose={closeSheet} />, opener);
}

type QueryState =
  | {
      status: 'ready';
      goal: GoalRow | null;
      balance: bigint;
      savingsWalletName: string;
      dailyWallets: WalletRow[];
    }
  | { status: 'error' };

function formatEditableAmount(amount: bigint): string {
  return amount > 0n ? formatRupiah(amount).replace(/^-?Rp/, '') : '';
}

export function AnnualPaySheet(props: AnnualPaySheetProps) {
  return <AnnualPaySheetContent key={props.goalId} {...props} />;
}

function AnnualPaySheetContent({
  goalId,
  household,
  currentUserId,
  db,
  today,
  onClose,
}: AnnualPaySheetProps) {
  const activeDb = db ?? getAppDatabase();
  const connection = useConnection(syncStatusStore);
  const { say } = useToast();
  const currentToday = today ?? todayIn(household.timezone);

  const query = useLiveQuery(async (): Promise<QueryState> => {
    try {
      const [goal, wallets, transactions] = await Promise.all([
        activeDb.goals.get(goalId),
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

      const activeGoal =
        goal && goal.household_id === household.id && goal.deleted_at === null
          ? goal
          : null;
      const sorted = sortWallets(wallets);
      const savingsWallets = sorted.filter((w) => w.kind === 'savings');
      const savingsIds = new Set(savingsWallets.map((w) => w.id));
      const dailyWallets = sorted.filter(isDailyWallet);
      const balance = activeGoal
        ? goalBalance(activeGoal, transactions, savingsIds)
        : 0n;

      return {
        status: 'ready',
        goal: activeGoal,
        balance,
        savingsWalletName: savingsWallets[0]?.name ?? 'Tabungan',
        dailyWallets,
      };
    } catch {
      return { status: 'error' };
    }
  }, [activeDb, household.id, goalId]);

  const [draftAmount, setDraftAmount] = useState<string | null>(null);
  const [pickedWalletId, setPickedWalletId] = useState<string | null>(null);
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

  if (query === undefined) {
    return (
      <>
        <h2 id={SHEET_TITLE_ID}>Bayar biaya tahunan</h2>
        <p className="plain meta">Memuat data...</p>
      </>
    );
  }

  if (query.status === 'error') {
    return (
      <>
        <h2 id={SHEET_TITLE_ID}>Bayar biaya tahunan</h2>
        <p className="err" role="alert">
          Belum bisa memuat data biaya tahunan. Coba lagi.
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

  if (!query.goal) {
    return (
      <>
        <h2 id={SHEET_TITLE_ID}>Bayar biaya tahunan</h2>
        <p className="plain meta">Biaya tahunan tidak ditemukan.</p>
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

  const goal = query.goal;
  const targetAmount =
    goal.target_amount !== null ? toAmount(goal.target_amount) : 0n;
  const amountInput = draftAmount ?? formatEditableAmount(targetAmount);
  const parsedAmount = parseRupiah(amountInput);
  const available = query.balance > 0n ? query.balance : 0n;
  const fromFund =
    parsedAmount !== null && parsedAmount > 0n
      ? parsedAmount <= available
        ? parsedAmount
        : available
      : 0n;
  const shortfall =
    parsedAmount !== null && parsedAmount > 0n ? parsedAmount - fromFund : 0n;

  const selectedWalletId =
    pickedWalletId && query.dailyWallets.some((w) => w.id === pickedWalletId)
      ? pickedWalletId
      : (query.dailyWallets[0]?.id ?? '');

  let splitReading = '';
  if (parsedAmount !== null && parsedAmount > 0n) {
    if (shortfall > 0n) {
      splitReading = `${formatRupiah(fromFund)} dari ${query.savingsWalletName}, kurang ${formatRupiah(shortfall)} dari dompet harian.`;
    } else {
      splitReading = `Semuanya dari ${query.savingsWalletName}.${
        available > parsedAmount
          ? ` Sisa ${formatRupiah(available - parsedAmount)} tetap di dana biaya tahunan.`
          : ''
      }`;
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submittingRef.current) {
      return;
    }

    if (parsedAmount === null || parsedAmount <= 0n) {
      setError('Tulis jumlahnya dulu.');
      amountRef.current?.focus();
      return;
    }

    if (shortfall > 0n && !selectedWalletId) {
      setError('Pilih dompet untuk kekurangannya.');
      return;
    }

    submittingRef.current = true;
    setSubmitting(true);
    setError('');

    try {
      const result = await payAnnual(activeDb, household.id, {
        goal,
        amount: parsedAmount,
        shortfallWalletId: shortfall > 0n ? selectedWalletId : null,
        paidBy: currentUserId,
        occurredOn: currentToday,
      });

      const shortfallWallet =
        query?.status === 'ready'
          ? query.dailyWallets.find((w) => w.id === selectedWalletId)
          : undefined;
      const offlineSuffix =
        connection === 'offline'
          ? ' Tersimpan di HP ini, dikirim saat tersambung.'
          : '';
      const shortfallPart =
        result.shortfall > 0n
          ? ` ${formatRupiah(result.shortfall)} dari ${shortfallWallet?.name ?? 'dompet harian'}.`
          : '';

      if (mountedRef.current) {
        onClose();
      }
      say(
        `${goal.name} ${formatRupiah(parsedAmount)} tercatat dibayar.${shortfallPart} Jatuh tempo berikutnya ${monthLabel(result.nextDeadline)}.${offlineSuffix}`,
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
      <h2 id={SHEET_TITLE_ID}>{`Bayar ${goal.name}`}</h2>
      <form id="yp" noValidate onSubmit={(event) => void handleSubmit(event)}>
        <AmountField
          id="ypamt"
          label="Jumlah yang dibayar"
          value={amountInput}
          onChange={(next) => {
            setDraftAmount(next);
            if (error) {
              setError('');
            }
          }}
          autoFocus
          inputRef={amountRef}
        />

        <p className="read num" id="ypsplit" aria-live="polite">
          {splitReading}
        </p>

        {shortfall > 0n ? (
          <div id="ypfrom">
            <Chips
              legend="Kekurangannya dari dompet"
              options={query.dailyWallets.map((w) => ({
                value: w.id,
                label: w.name,
              }))}
              value={selectedWalletId}
              onChange={(walletId) => {
                setPickedWalletId(walletId);
                if (error) {
                  setError('');
                }
              }}
            />
          </div>
        ) : null}

        <p className="err" id="yperr" role={error ? 'alert' : undefined}>
          {error}
        </p>

        <div className="sheet-act">
          <button
            type="button"
            className="secondary"
            id="ypcancel"
            onClick={onClose}
            disabled={submitting}
          >
            Batal
          </button>
          <button type="submit" className="primary" disabled={submitting}>
            Tandai dibayar
          </button>
        </div>
      </form>
    </>
  );
}
