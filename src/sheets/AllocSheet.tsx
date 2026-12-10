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
import { activeMembers, type Household } from '../household/household';
import { todayIn, type LocalDate } from '../lib/dates';
import { formatRupiah, parseRupiah } from '../lib/money';
import { incomeTotal, saveTarget } from '../lib/plan';
import { splitToGoals } from '../lib/savings';
import { andList } from '../lib/weekly';
import { saveToGoals } from '../plan/store';
import { computePlanData, usePlanData } from '../plan/usePlan';
import { setAsideAnnual } from '../savings/store';
import {
  toAmount,
  type CategoryRow,
  type GoalRow,
  type TransactionRow,
  type WalletRow,
} from '../sync/tables';
import {
  AmountField,
  Card,
  Row,
  SHEET_TITLE_ID,
  useToast,
  type SheetContextValue,
} from '../ui/primitives';

export type AllocSheetProps = {
  incomeTxId: string;
  household: Household;
  currentUserId: string;
  db?: AppDatabase;
  today?: LocalDate;
  onClose: () => void;
};

export type OpenAllocSheetOptions = Omit<AllocSheetProps, 'onClose'> & {
  openSheet: SheetContextValue['openSheet'];
  closeSheet: SheetContextValue['closeSheet'];
  opener?: HTMLElement;
};

export function openAllocSheet({
  openSheet,
  closeSheet,
  opener,
  ...props
}: OpenAllocSheetOptions): void {
  openSheet(<AllocSheet {...props} onClose={closeSheet} />, opener);
}

type AllocQueryData =
  | {
      status: 'ready';
      incomeTx: TransactionRow | null;
      wallets: WalletRow[];
      categories: CategoryRow[];
      goals: GoalRow[];
      alreadyAllocated: boolean;
    }
  | { status: 'error' };

const WINDFALL_CATEGORY_NAME = normalizeCategoryName('Uang tak terduga');

function hasSavingsAllocation(
  wallets: WalletRow[],
  childTransfers: TransactionRow[],
): boolean {
  const savingsIds = new Set(
    wallets
      .filter((w) => w.deleted_at === null && w.kind === 'savings')
      .map((w) => w.id),
  );
  return childTransfers.some(
    (tx) =>
      tx.deleted_at === null &&
      tx.kind === 'transfer' &&
      tx.to_wallet_id !== null &&
      savingsIds.has(tx.to_wallet_id),
  );
}

async function fetchChildAllocationTransfers(
  db: AppDatabase,
  householdId: string,
  incomeTxId: string,
): Promise<TransactionRow[]> {
  return db.transactions
    .where('household_id')
    .equals(householdId)
    .filter(
      (tx) =>
        tx.deleted_at === null &&
        tx.kind === 'transfer' &&
        tx.parent_id === incomeTxId &&
        tx.to_wallet_id !== null,
    )
    .toArray();
}

function formatEditableAmount(amount: bigint): string {
  return amount > 0n ? formatRupiah(amount).replace(/^-?Rp/, '') : '';
}

function resolveHoldingOwnerLabel(
  wallet: WalletRow,
  household: Household,
  currentUserId: string,
): string {
  if (wallet.owner_user_id === currentUserId) {
    return 'kamu';
  }
  const currentMembers = activeMembers(household.members);
  if (wallet.owner_user_id) {
    const owner = currentMembers.find(
      (m) => m.userId === wallet.owner_user_id,
    );
    const ownerName = owner?.displayName.trim();
    if (ownerName) {
      return ownerName;
    }
  }
  const otherMember = currentMembers.find(
    (m) => m.userId !== currentUserId && m.displayName.trim().length > 0,
  );
  if (otherMember) {
    return otherMember.displayName.trim();
  }
  return currentMembers.length <= 1 ? 'kamu' : 'pasangan';
}

export function AllocSheet(props: AllocSheetProps) {
  return <AllocSheetContent key={props.incomeTxId} {...props} />;
}

function AllocSheetContent({
  incomeTxId,
  household,
  currentUserId,
  db,
  today,
  onClose,
}: AllocSheetProps) {
  const activeDb = db ?? getAppDatabase();
  const { say } = useToast();
  const currentToday = today ?? todayIn(household.timezone);
  const planData = usePlanData(household, currentToday, activeDb);

  const [isEditingAmount, setIsEditingAmount] = useState(false);
  const [amountInput, setAmountInput] = useState('');
  const [customAmount, setCustomAmount] = useState<bigint | null>(null);
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const submittingRef = useRef(false);
  const mountedRef = useRef(true);
  const focusRequestedRef = useRef(false);
  const initialFocusDoneRef = useRef(false);
  const amountRef = useRef<HTMLInputElement | null>(null);
  const submitBtnRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (isEditingAmount && focusRequestedRef.current) {
      focusRequestedRef.current = false;
      amountRef.current?.focus();
      amountRef.current?.select();
    }
  }, [isEditingAmount]);

  const queryData = useLiveQuery(async (): Promise<AllocQueryData> => {
    try {
      const [incomeTx, wallets, categories, goals, childTransfers] =
        await Promise.all([
          activeDb.transactions.get(incomeTxId),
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
          activeDb.goals
            .where('household_id')
            .equals(household.id)
            .filter((g) => g.deleted_at === null)
            .toArray(),
          fetchChildAllocationTransfers(activeDb, household.id, incomeTxId),
        ]);

      const validIncomeTx =
        incomeTx &&
        incomeTx.household_id === household.id &&
        incomeTx.deleted_at === null &&
        incomeTx.kind === 'income'
          ? incomeTx
          : null;

      return {
        status: 'ready',
        incomeTx: validIncomeTx,
        wallets,
        categories,
        goals,
        alreadyAllocated: hasSavingsAllocation(wallets, childTransfers),
      };
    } catch {
      return { status: 'error' };
    }
  }, [activeDb, household.id, incomeTxId]);

  const validIncomeTx =
    queryData?.status === 'ready' ? queryData.incomeTx : null;
  const alreadyAllocated =
    queryData?.status === 'ready' ? queryData.alreadyAllocated : false;

  useLayoutEffect(() => {
    if (
      validIncomeTx &&
      planData !== undefined &&
      !alreadyAllocated &&
      !initialFocusDoneRef.current &&
      !isEditingAmount
    ) {
      initialFocusDoneRef.current = true;
      submitBtnRef.current?.focus({ preventScroll: true });
    }
  }, [validIncomeTx, planData, alreadyAllocated, isEditingAmount]);
  const wallets = useMemo(
    () => (queryData?.status === 'ready' ? queryData.wallets : []),
    [queryData],
  );
  const categories = useMemo(
    () => (queryData?.status === 'ready' ? queryData.categories : []),
    [queryData],
  );
  const goals = useMemo(
    () => (queryData?.status === 'ready' ? queryData.goals : []),
    [queryData],
  );

  const incomeAmount = validIncomeTx ? toAmount(validIncomeTx.amount) : 0n;
  const wallet = validIncomeTx
    ? (wallets.find((w) => w.id === validIncomeTx.wallet_id) ?? null)
    : null;
  const category = validIncomeTx?.category_id
    ? (categories.find((c) => c.id === validIncomeTx.category_id) ?? null)
    : null;

  const incomeLabel =
    validIncomeTx?.note?.trim() ||
    (category ? category.name : null) ||
    'Uang masuk';
  const isHolding = wallet?.kind === 'holding';
  const isWindfall =
    category !== null &&
    normalizeCategoryName(category.name) === WINDFALL_CATEGORY_NAME;
  const pct = isWindfall
    ? household.settings.windfallPct
    : household.settings.savePct;

  const defaultSaveAmount = useMemo(() => {
    const pctBigInt = BigInt(Math.round(pct));
    if (incomeAmount <= 0n || pctBigInt <= 0n) {
      return 0n;
    }
    return (incomeAmount * pctBigInt + 50n) / 100n;
  }, [incomeAmount, pct]);

  const selectedAmount = customAmount ?? defaultSaveAmount;

  const breakdownItems = useMemo(() => {
    if (selectedAmount <= 0n) {
      return [];
    }
    const nonAnnualGoals = goals.filter((g) => g.kind !== 'annual');
    if (nonAnnualGoals.length === 0) {
      return [
        {
          id: 'preview-darurat',
          name: 'Dana darurat',
          amount: selectedAmount,
        },
      ];
    }
    return splitToGoals(selectedAmount, nonAnnualGoals).map((part) => ({
      id: part.goal.id,
      name: part.goal.name,
      amount: part.amount,
    }));
  }, [selectedAmount, goals]);

  const activeAnnualItems = useMemo(
    () => (planData ? planData.annual.filter((item) => item.monthly > 0n) : []),
    [planData],
  );
  const annualAmount =
    !isWindfall &&
    !isHolding &&
    planData !== undefined &&
    !planData.annualSetThisPeriod &&
    planData.annualTotal > 0n
      ? planData.annualTotal
      : 0n;
  const annualNames = activeAnnualItems.map((item) => item.goal.name);

  if (queryData === undefined || planData === undefined) {
    return (
      <>
        <h2 id={SHEET_TITLE_ID}>Sisihkan ke tabungan</h2>
        <p className="plain meta">Memuat pilihan...</p>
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

  if (queryData.status === 'error') {
    return (
      <>
        <h2 id={SHEET_TITLE_ID}>Sisihkan ke tabungan</h2>
        <p className="err" role="alert">
          Belum bisa memuat catatan uang masuk. Coba lagi.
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

  if (!validIncomeTx) {
    return (
      <>
        <h2 id={SHEET_TITLE_ID}>Sisihkan ke tabungan</h2>
        <p className="plain meta">Catatan uang masuk tidak ditemukan.</p>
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

  if (alreadyAllocated && !submitting) {
    return (
      <>
        <h2 id={SHEET_TITLE_ID}>Sisihkan ke tabungan</h2>
        <p className="plain meta">
          Uang masuk ini sudah disisihkan ke tabungan.
        </p>
        <div
          className="sheet-act"
          style={{ marginTop: '1rem', gridTemplateColumns: '1fr' }}
        >
          <button
            type="button"
            className="secondary"
            data-autofocus=""
            onClick={onClose}
          >
            Tutup
          </button>
        </div>
      </>
    );
  }

  const incomeTitle = `${incomeLabel} ${formatRupiah(incomeAmount)}`;
  const holdingOwner =
    isHolding && wallet
      ? resolveHoldingOwnerLabel(wallet, household, currentUserId)
      : '';
  const introText = isHolding
    ? `${incomeTitle} masuk ke penampung. Sisihkan ${pct}% ke tabungan, sisanya tinggal di penampung untuk uang bulanan ${holdingOwner}.`
    : isWindfall
      ? `${incomeTitle} masuk. Uang tak terduga paling cepat habis, jadi sisihkan ${household.settings.windfallPct}% sekarang.`
      : `${incomeTitle} masuk. Sisihkan dulu ke tabungan sebelum dipakai.`;

  function handleOpenEditAmount() {
    if (submittingRef.current) {
      return;
    }
    if (!isEditingAmount) {
      setIsEditingAmount(true);
      setAmountInput(formatEditableAmount(selectedAmount));
      setError('');
      focusRequestedRef.current = true;
    } else {
      amountRef.current?.focus();
      amountRef.current?.select();
    }
  }

  function handleAmountChange(next: string) {
    setAmountInput(next);
    const parsed = parseRupiah(next);
    if (parsed !== null && parsed > incomeAmount) {
      setError('Lebih besar dari uang yang masuk.');
      return;
    }
    setError('');
    if (parsed !== null && parsed > 0n) {
      setCustomAmount(parsed);
    }
  }

  function handleLater() {
    if (submittingRef.current) {
      return;
    }
    onClose();
    say(
      'Uang masuk tercatat. Belum ada yang disisihkan. Pengingatnya ada di Beranda.',
    );
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submittingRef.current || !validIncomeTx) {
      return;
    }

    let amountToSave: bigint | null;
    if (isEditingAmount) {
      amountToSave = parseRupiah(amountInput);
      if (amountToSave === null || amountToSave <= 0n) {
        setError('Tulis jumlahnya dulu.');
        amountRef.current?.focus();
        return;
      }
      if (amountToSave > incomeAmount) {
        setError('Lebih besar dari uang yang masuk.');
        amountRef.current?.focus();
        return;
      }
    } else {
      if (selectedAmount <= 0n) {
        setError('Tulis jumlahnya dulu.');
        setIsEditingAmount(true);
        setAmountInput('');
        focusRequestedRef.current = true;
        return;
      }
      if (selectedAmount > incomeAmount) {
        setError('Lebih besar dari uang yang masuk.');
        return;
      }
      amountToSave = selectedAmount;
    }

    submittingRef.current = true;
    setSubmitting(true);
    setError('');

    try {
      const [liveSavingsWallets, liveChildTransfers] = await Promise.all([
        activeDb.wallets
          .where('household_id')
          .equals(household.id)
          .filter((w) => w.deleted_at === null && w.kind === 'savings')
          .toArray(),
        fetchChildAllocationTransfers(activeDb, household.id, validIncomeTx.id),
      ]);
      if (hasSavingsAllocation(liveSavingsWallets, liveChildTransfers)) {
        if (mountedRef.current) {
          onClose();
        }
        say('Uang masuk ini sudah disisihkan ke tabungan.');
        return;
      }

      const monthlyContribution = saveTarget(
        incomeTotal(household.members),
        household.settings.savePct,
        [],
      );

      let savedAnnual = 0n;
      await activeDb.transaction(
        'rw',
        [
          activeDb.wallets,
          activeDb.goals,
          activeDb.transactions,
          activeDb.outbox,
          activeDb.meta,
        ],
        async () => {
          await saveToGoals(activeDb, household.id, {
            incomeTx: validIncomeTx,
            amount: amountToSave,
            label: incomeLabel,
            paidBy: currentUserId,
            monthlyContribution,
          });

          if (annualAmount > 0n) {
            savedAnnual = await setAsideAnnual(activeDb, household.id, {
              incomeTx: validIncomeTx,
              today: currentToday,
              paidBy: currentUserId,
            });
          }
        },
      );
      notifySyncWrite();

      const [
        freshWallets,
        freshCategories,
        freshGoals,
        freshRules,
        freshTransactions,
        freshBudgets,
        freshCloses,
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
        activeDb.period_closes
          .where('household_id')
          .equals(household.id)
          .toArray(),
      ]);

      const updatedPlan = computePlanData({
        household,
        today: currentToday,
        wallets: freshWallets,
        categories: freshCategories,
        goals: freshGoals,
        recurringRules: freshRules,
        transactions: freshTransactions,
        budgets: freshBudgets,
        periodCloses: freshCloses,
      });

      const totalSavedNow = amountToSave + savedAnnual;
      let toastText =
        savedAnnual > 0n
          ? `${formatRupiah(totalSavedNow)} masuk ke tabungan, termasuk ${formatRupiah(savedAnnual)} untuk biaya tahunan.`
          : `${formatRupiah(amountToSave)} masuk ke tabungan.`;
      if (updatedPlan.emergency && updatedPlan.emergencyMonths !== null) {
        toastText += ` ${updatedPlan.emergency.name} sekarang cukup untuk ${updatedPlan.emergencyMonths} bulan.`;
      }
      if (isHolding) {
        toastText += ` Penampung bertambah ${formatRupiah(incomeAmount - amountToSave)}.`;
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

  return (
    <>
      <h2 id={SHEET_TITLE_ID}>Sisihkan ke tabungan</h2>
      <p className="num">{introText}</p>

      <Card className="alloc-list" id="allocList">
        {breakdownItems.length > 0 || annualAmount > 0n ? (
          <>
            {breakdownItems.map((item) => (
              <Row
                key={item.id}
                title={item.name}
                right={formatRupiah(item.amount)}
              />
            ))}
            {annualAmount > 0n ? (
              <Row
                key="annual-total"
                title="Biaya tahunan"
                right={formatRupiah(annualAmount)}
                meta={andList(annualNames)}
              />
            ) : null}
          </>
        ) : (
          <p className="empty">Tulis jumlah yang ingin disisihkan.</p>
        )}
      </Card>

      <form id="aform" noValidate onSubmit={(event) => void handleSubmit(event)}>
        {isEditingAmount ? (
          <AmountField
            id="aamt"
            label="Jumlah yang disisihkan"
            value={amountInput}
            onChange={handleAmountChange}
            inputRef={amountRef}
          />
        ) : null}

        <p className="err" id="aerr" role={error ? 'alert' : undefined}>
          {error}
        </p>

        {annualAmount > 0n ? (
          <p className="plain meta num">
            {`Biaya tahunan ${formatRupiah(annualAmount)} ikut disisihkan supaya tidak mendadak di bulan jatuh temponya.`}
          </p>
        ) : null}

        <button
          ref={submitBtnRef}
          type="submit"
          className="primary"
          id="doAlloc"
          data-autofocus={isEditingAmount ? undefined : ''}
          disabled={submitting}
        >
          {`Sisihkan ${formatRupiah(selectedAmount + annualAmount)}`}
        </button>

        <div className="btn-row">
          <button
            type="button"
            className="secondary"
            id="editAlloc"
            onClick={handleOpenEditAmount}
            disabled={submitting}
          >
            Ubah jumlah
          </button>
          <button
            type="button"
            className="secondary"
            id="later"
            onClick={handleLater}
            disabled={submitting}
          >
            Nanti saja
          </button>
        </div>
      </form>
    </>
  );
}
