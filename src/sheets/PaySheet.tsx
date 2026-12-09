import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { getAppDatabase } from '../auth/session';
import type { AppDatabase } from '../db/database';
import type { Household } from '../household/household';
import { formatDateShort, todayIn, type LocalDate } from '../lib/dates';
import { isDailyWallet, sortWallets } from '../lib/ledger';
import { formatRupiah, parseRupiah } from '../lib/money';
import { billDueDate, resolvePeriod } from '../lib/period';
import { payBill, undoBillPayment } from '../plan/store';
import {
  toAmount,
  type RecurringRuleRow,
  type WalletRow,
} from '../sync/tables';
import {
  AmountField,
  Chips,
  SHEET_TITLE_ID,
  useToast,
} from '../ui/primitives';

export type PaySheetProps = {
  ruleId: string;
  rule?: RecurringRuleRow;
  due?: LocalDate | null;
  household: Household;
  userId: string;
  db?: AppDatabase;
  today?: LocalDate;
  onClose: () => void;
};

type PayQueryData =
  | {
      status: 'ready';
      rule: RecurringRuleRow | null;
      wallets: WalletRow[];
      computedDue: LocalDate | null;
    }
  | { status: 'error' };

function formatEditableAmount(amountStr: string): string {
  try {
    const value = toAmount(amountStr);
    return value > 0n ? formatRupiah(value).replace(/^-?Rp/, '') : '';
  } catch {
    return '';
  }
}

export function PaySheet({
  ruleId,
  rule,
  due,
  household,
  userId,
  db,
  today,
  onClose,
}: PaySheetProps) {
  const activeDb = db ?? getAppDatabase();
  const { say } = useToast();
  const currentToday = today ?? todayIn(household.timezone);

  const [amountInput, setAmountInput] = useState(() =>
    rule ? formatEditableAmount(rule.amount) : '',
  );
  const [pickedWalletId, setPickedWalletId] = useState<string | null>(
    () => rule?.wallet_id ?? null,
  );
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const amountEditedRef = useRef(false);
  const submittingRef = useRef(false);
  const mountedRef = useRef(true);
  const amountRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const queryData = useLiveQuery(async (): Promise<PayQueryData> => {
    try {
      const [liveRule, walletRows, closeRows] = await Promise.all([
        activeDb.recurring_rules.get(ruleId),
        activeDb.wallets
          .where('household_id')
          .equals(household.id)
          .filter((w) => w.deleted_at === null)
          .toArray(),
        due === undefined
          ? activeDb.period_closes
              .where('household_id')
              .equals(household.id)
              .filter((row) => row.deleted_at === null)
              .toArray()
          : Promise.resolve([]),
      ]);

      const resolvedRule =
        liveRule && liveRule.deleted_at === null ? liveRule : (rule ?? null);
      const period = resolvePeriod(
        household.payday,
        closeRows.map((c) => c.period_start),
        currentToday,
      );
      const computedDue =
        due !== undefined
          ? due
          : resolvedRule
            ? billDueDate(resolvedRule.day_of_month, period)
            : null;

      return {
        status: 'ready',
        rule: resolvedRule,
        wallets: sortWallets(walletRows),
        computedDue,
      };
    } catch {
      return { status: 'error' };
    }
  }, [activeDb, household.id, household.payday, ruleId, rule, due, currentToday]);

  const activeRule =
    queryData?.status === 'ready' ? (queryData.rule ?? rule ?? null) : (rule ?? null);

  useEffect(() => {
    if (!rule && activeRule && !amountEditedRef.current) {
      setAmountInput(formatEditableAmount(activeRule.amount));
    }
  }, [rule, activeRule]);

  const dailyWallets = useMemo(
    () =>
      queryData?.status === 'ready'
        ? queryData.wallets.filter(isDailyWallet)
        : [],
    [queryData],
  );

  const effectiveWalletId = useMemo(() => {
    if (
      pickedWalletId &&
      dailyWallets.some((wallet) => wallet.id === pickedWalletId)
    ) {
      return pickedWalletId;
    }
    if (
      activeRule?.wallet_id &&
      dailyWallets.some((wallet) => wallet.id === activeRule.wallet_id)
    ) {
      return activeRule.wallet_id;
    }
    return dailyWallets[0]?.id ?? null;
  }, [pickedWalletId, dailyWallets, activeRule]);

  const resolvedDue =
    due !== undefined
      ? due
      : queryData?.status === 'ready'
        ? queryData.computedDue
        : null;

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

    if (queryData?.status === 'error') {
      setError('Belum bisa memuat dompet. Coba lagi.');
      return;
    }

    submittingRef.current = true;
    setSubmitting(true);
    setError('');

    try {
      let resolvedRule = activeRule;
      let resolvedDaily = dailyWallets;

      if (queryData === undefined) {
        const [liveRule, walletRows] = await Promise.all([
          activeDb.recurring_rules.get(ruleId),
          activeDb.wallets
            .where('household_id')
            .equals(household.id)
            .filter((w) => w.deleted_at === null)
            .toArray(),
        ]);
        resolvedRule =
          liveRule && liveRule.deleted_at === null ? liveRule : (rule ?? null);
        resolvedDaily = sortWallets(walletRows).filter(isDailyWallet);
      }

      if (!resolvedRule) {
        if (mountedRef.current) {
          setError('Tagihan tidak ditemukan.');
        }
        return;
      }

      if (resolvedDaily.length === 0) {
        if (mountedRef.current) {
          setError('Belum ada dompet harian. Tambahkan dompet dulu.');
        }
        return;
      }

      const walletIdToUse =
        pickedWalletId && resolvedDaily.some((w) => w.id === pickedWalletId)
          ? pickedWalletId
          : resolvedRule.wallet_id &&
              resolvedDaily.some((w) => w.id === resolvedRule.wallet_id)
            ? resolvedRule.wallet_id
            : resolvedDaily[0].id;

      const selectedWallet = resolvedDaily.find((w) => w.id === walletIdToUse);
      const walletName = selectedWallet?.name ?? 'Dompet';

      const { tx, remaining } = await payBill(activeDb, household.id, {
        rule: resolvedRule,
        amount: parsedAmount,
        walletId: walletIdToUse,
        occurredOn: currentToday,
        paidBy: userId,
      });

      let extra = '';
      if (remaining !== null) {
        extra =
          remaining === 0
            ? ` ${resolvedRule.name} lunas dan dihapus dari tagihan.`
            : ` Sisa ${remaining} kali.`;
      }

      if (mountedRef.current) {
        onClose();
      }
      say(
        `${resolvedRule.name} ${formatRupiah(parsedAmount)} tercatat dibayar dari ${walletName}.${extra}`,
        {
          label: 'Batalkan',
          run: () => {
            void undoBillPayment(activeDb, tx.id).catch((err) => {
              console.error(err);
              say('Belum bisa membatalkan. Coba lagi.');
            });
          },
        },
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
      <h2 id={SHEET_TITLE_ID}>
        {activeRule ? `Bayar ${activeRule.name}` : 'Bayar tagihan'}
      </h2>

      {resolvedDue ? (
        <p className="plain meta">Jatuh tempo {formatDateShort(resolvedDue)}.</p>
      ) : activeRule ? (
        <p className="plain meta">
          Jatuh tempo tanggal {activeRule.day_of_month}.
        </p>
      ) : null}

      <form id="pform" noValidate onSubmit={(event) => void handleSubmit(event)}>
        <AmountField
          id="pamt"
          label="Jumlah yang dibayar"
          value={amountInput}
          onChange={(next) => {
            amountEditedRef.current = true;
            setAmountInput(next);
            if (error) setError('');
          }}
          placeholder="150rb"
          autoFocus
          inputRef={amountRef}
        />

        <p className="plain meta" style={{ marginTop: '-.25rem' }}>
          Ubah kalau tagihan bulan ini berbeda, misalnya listrik.
        </p>

        {queryData?.status === 'error' ? (
          <p className="plain meta">Gagal memuat daftar dompet.</p>
        ) : queryData === undefined ? (
          <p className="plain meta">Memuat pilihan...</p>
        ) : dailyWallets.length > 0 ? (
          <Chips
            legend="Dibayar dari"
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
        ) : (
          <p className="plain meta">Belum ada dompet harian.</p>
        )}

        <p className="err" id="perr" role={error ? 'alert' : undefined}>
          {error}
        </p>

        <div className="sheet-act">
          <button
            type="button"
            className="secondary"
            id="pcancel"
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
