import { useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { SyncChip } from '../app/SyncChip';
import { useConnection } from '../app/connection';
import {
  INSTALL_DISMISS_MS,
  dismissInstallLater,
  isInstallDismissed,
  isStandalone,
  useInstallPrompt,
} from '../app/install';
import { useNavigation } from '../app/navigation';
import { getAppDatabase } from '../auth/session';
import type { AppDatabase, OutboxEntry } from '../db/database';
import { normalizeCategoryName } from '../household/defaults';
import { activeMembers, type Household } from '../household/household';
import {
  addDays,
  dayName,
  formatDateShort,
  formatTime,
  todayIn,
  type LocalDate,
} from '../lib/dates';
import {
  describeTx,
  inPeriod,
  isDailyWallet,
  sortWallets,
  walletBalance,
  type TxContext,
} from '../lib/ledger';
import { formatRupiah } from '../lib/money';
import { dayIndex, resolvePeriod } from '../lib/period';
import { billReminders, salaryReminder } from '../lib/reminders';
import { weeklySummary, weeklyText } from '../lib/weekly';
import { usePlanData, type PlanRuleItem } from '../plan/usePlan';
import { openAllocSheet } from '../sheets/AllocSheet';
import { openAnnualPaySheet } from '../sheets/AnnualPaySheet';
import { InstallSheet } from '../sheets/InstallSheet';
import { PaySheet } from '../sheets/PaySheet';
import { RecordSheet } from '../sheets/RecordSheet';
import { RestoreSheet } from '../sheets/RestoreSheet';
import { TransferSheet } from '../sheets/TransferSheet';
import { TxInfoSheet } from '../sheets/TxInfoSheet';
import {
  syncStatusStore,
  useSyncStatus,
  type SyncStatusStore,
} from '../sync/status';
import {
  toAmount,
  type CategoryRow,
  type GoalRow,
  type RecurringRuleRow,
  type TransactionRow,
  type WalletRow,
} from '../sync/tables';
import { Road } from '../ui/Road';
import { Card, Hero, Notice, Row, useSheet, useToast } from '../ui/primitives';
import { cx } from '../ui/primitives/cx';

export type HomeProps = {
  household: Household;
  currentUserId: string;
  db?: AppDatabase;
  database?: AppDatabase;
  syncStore?: SyncStatusStore;
  now?: Date;
  today?: LocalDate;
  onSelectTx?: (tx: TransactionRow, opener: HTMLElement) => void;
  onOpenAlloc?: (incomeTxId: string, opener?: HTMLElement) => void;
  onOpenClosePeriod?: () => void;
};

type HomeQueryResult =
  | {
      status: 'ready';
      wallets: WalletRow[];
      categories: CategoryRow[];
      transactions: TransactionRow[];
      outbox: OutboxEntry[];
      salarySnoozedOn: LocalDate | null;
      billSnoozed: Map<string, LocalDate>;
      annualSnoozed: Map<string, LocalDate>;
      weeklyOn: boolean;
      weeklyReadStart: LocalDate | null;
    }
  | { status: 'error' };

const SALARY_CATEGORY_KEY = normalizeCategoryName('Gaji');

function safeFormatTime(iso: string, timeZone: string): string | null {
  try {
    return formatTime(iso, timeZone);
  } catch {
    return null;
  }
}

function compareRecentTx(a: TransactionRow, b: TransactionRow): number {
  return (
    b.occurred_on.localeCompare(a.occurred_on) ||
    b.created_at.localeCompare(a.created_at) ||
    b.hlc.localeCompare(a.hlc) ||
    b.id.localeCompare(a.id)
  );
}

function compareUnpaidRule(
  a: PlanRuleItem & { due: LocalDate },
  b: PlanRuleItem & { due: LocalDate },
): number {
  if (a.due !== b.due) {
    return a.due < b.due ? -1 : 1;
  }
  if (a.row.sort_order !== b.row.sort_order) {
    return a.row.sort_order - b.row.sort_order;
  }
  return a.row.name.localeCompare(b.row.name);
}

function formatWhenLabel(
  tx: TransactionRow,
  currentToday: LocalDate,
  timeZone: string,
): string {
  if (tx.occurred_on === currentToday) {
    return safeFormatTime(tx.created_at, timeZone) ?? 'hari ini';
  }
  if (tx.occurred_on === addDays(currentToday, -1)) {
    return 'kemarin';
  }
  return formatDateShort(tx.occurred_on);
}

function formatEditableAmount(amount: bigint): string {
  return formatRupiah(amount).replace(/^-?Rp/, '');
}

export function Home({
  household,
  currentUserId,
  db,
  database,
  syncStore = syncStatusStore,
  now,
  today,
  onSelectTx,
  onOpenAlloc,
  onOpenClosePeriod,
}: HomeProps) {
  const activeDb = db ?? database ?? getAppDatabase();
  const { goTab, push } = useNavigation();
  const { openSheet, closeSheet } = useSheet();
  const { say } = useToast();
  const connection = useConnection(syncStore);
  const syncStatus = useSyncStatus(syncStore);

  // Keep beforeinstallprompt captured while Beranda is mounted so InstallSheet sees it immediately.
  useInstallPrompt();

  const [dismissedUntil, setDismissedUntil] = useState<number | null>(null);
  const headlineRef = useRef<HTMLParagraphElement | null>(null);

  const resolvedNow = now ?? new Date();
  const currentNowMs = resolvedNow.getTime();
  const currentToday = today ?? todayIn(household.timezone, resolvedNow);
  const fallbackPeriod = useMemo(
    () => resolvePeriod(household.payday, [], currentToday),
    [household.payday, currentToday],
  );
  const planData = usePlanData(household, currentToday, activeDb);

  const queryResult = useLiveQuery(
    async (): Promise<HomeQueryResult> => {
      try {
        const [wallets, categories, transactions, outbox, metaRows] =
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
            activeDb.outbox.toArray(),
            activeDb.meta ? activeDb.meta.toArray() : Promise.resolve([]),
          ]);

        let salarySnoozedOn: LocalDate | null = null;
        const billSnoozed = new Map<string, LocalDate>();
        const annualSnoozed = new Map<string, LocalDate>();
        let weeklyOn = true;
        let weeklyReadStart: LocalDate | null = null;
        for (const row of metaRows) {
          if (typeof row.value !== 'string') {
            continue;
          }
          if (row.key === 'snooze:salary') {
            salarySnoozedOn = row.value;
          } else if (row.key.startsWith('snooze:bill:')) {
            const ruleId = row.key.slice('snooze:bill:'.length);
            if (ruleId) {
              billSnoozed.set(ruleId, row.value);
            }
          } else if (row.key.startsWith('snooze:annual:')) {
            const goalId = row.key.slice('snooze:annual:'.length);
            if (goalId) {
              annualSnoozed.set(goalId, row.value);
            }
          } else if (row.key === 'weekly:on') {
            weeklyOn = row.value !== '0';
          } else if (row.key === 'weekly:read') {
            weeklyReadStart = row.value;
          }
        }

        return {
          status: 'ready',
          wallets,
          categories,
          transactions,
          outbox,
          salarySnoozedOn,
          billSnoozed,
          annualSnoozed,
          weeklyOn,
          weeklyReadStart,
        };
      } catch {
        return { status: 'error' };
      }
    },
    [activeDb, household.id],
  );

  const isError = queryResult?.status === 'error';
  const isDataReady = queryResult?.status === 'ready' && planData !== undefined;
  const isLoading = !isError && !isDataReady;
  const hasQueryRows = queryResult?.status === 'ready';

  const wallets = useMemo(
    () => (hasQueryRows ? queryResult.wallets : []),
    [hasQueryRows, queryResult],
  );
  const categories = useMemo(
    () => (hasQueryRows ? queryResult.categories : []),
    [hasQueryRows, queryResult],
  );
  const transactions = useMemo(
    () => (hasQueryRows ? queryResult.transactions : []),
    [hasQueryRows, queryResult],
  );
  const outbox = useMemo(
    () => (hasQueryRows ? queryResult.outbox : []),
    [hasQueryRows, queryResult],
  );
  const salarySnoozedOn = hasQueryRows ? queryResult.salarySnoozedOn : null;
  const billSnoozed = useMemo(
    () => (hasQueryRows ? queryResult.billSnoozed : new Map<string, LocalDate>()),
    [hasQueryRows, queryResult],
  );
  const annualSnoozed = useMemo(
    () =>
      hasQueryRows ? queryResult.annualSnoozed : new Map<string, LocalDate>(),
    [hasQueryRows, queryResult],
  );
  const weeklyOn = hasQueryRows ? queryResult.weeklyOn : true;
  const weeklyReadStart = hasQueryRows ? queryResult.weeklyReadStart : null;

  const period = planData?.period ?? fallbackPeriod;
  const currentDayIndex = planData?.idx ?? dayIndex(period, currentToday);
  const isPaydayMode = household.settings.periodMode === 'payday';

  const isAdmin = household.role === 'admin';
  const currentMembers = activeMembers(household.members);
  const otherMember = currentMembers.find(
    (m) => m.userId !== currentUserId && m.displayName.trim().length > 0,
  );
  const adminMember = currentMembers.find(
    (m) => m.role === 'admin' && m.displayName.trim().length > 0,
  );
  const partnerName = isAdmin
    ? otherMember?.displayName.trim() || 'pasangan'
    : adminMember?.displayName.trim() ||
      otherMember?.displayName.trim() ||
      'pasangan';

  const standalone = isStandalone();
  const installDismissed =
    isInstallDismissed(currentNowMs) ||
    (dismissedUntil !== null && currentNowMs < dismissedUntil);
  const showInstallNotice = !standalone && !installDismissed;

  const pendingCount = hasQueryRows ? outbox.length : syncStatus.pending;
  const unsentTxIds = useMemo(
    () =>
      new Set(
        outbox
          .filter((entry) => entry.table === 'transactions')
          .map((entry) => entry.rowId),
      ),
    [outbox],
  );

  const dailyWallets = useMemo(
    () => sortWallets(wallets.filter(isDailyWallet)),
    [wallets],
  );
  const dailyTotal = useMemo(
    () =>
      dailyWallets.reduce(
        (sum, wallet) => sum + walletBalance(wallet, transactions),
        0n,
      ),
    [dailyWallets, transactions],
  );

  const holdingWallets = useMemo(
    () => sortWallets(wallets.filter((w) => w.kind === 'holding')),
    [wallets],
  );
  const holdingTotal = useMemo(
    () =>
      holdingWallets.reduce(
        (sum, wallet) => sum + walletBalance(wallet, transactions),
        0n,
      ),
    [holdingWallets, transactions],
  );

  const walletBalances = useMemo(() => {
    const map = new Map<string, bigint>();
    for (const wallet of wallets) {
      map.set(wallet.id, walletBalance(wallet, transactions));
    }
    return map;
  }, [wallets, transactions]);

  const walletNames = useMemo(
    () => new Map(wallets.map((w) => [w.id, w.name])),
    [wallets],
  );

  const varSpent = useMemo(() => {
    let total = 0n;
    for (const tx of transactions) {
      if (
        tx.kind === 'expense' &&
        tx.rule_id === null &&
        tx.goal_id === null &&
        inPeriod(tx, period)
      ) {
        total += toAmount(tx.amount);
      }
    }
    return total;
  }, [transactions, period]);

  const periodTxs = useMemo(
    () => transactions.filter((tx) => inPeriod(tx, period)),
    [transactions, period],
  );
  const recentTxs = useMemo(
    () =>
      periodTxs
        .filter((tx) => tx.kind === 'expense' || tx.kind === 'income')
        .sort(compareRecentTx)
        .slice(0, 3),
    [periodTxs],
  );

  const txContext = useMemo<TxContext>(
    () => ({
      wallets: new Map(wallets.map((w) => [w.id, w])),
      categories: new Map(categories.map((c) => [c.id, c])),
      members: new Map(
        household.members.map((m) => [m.userId, m.displayName]),
      ),
      meId: currentUserId,
    }),
    [wallets, categories, household.members, currentUserId],
  );

  const salaryCategory = useMemo(
    () =>
      categories.find(
        (cat) =>
          cat.kind === 'income' &&
          normalizeCategoryName(cat.name) === SALARY_CATEGORY_KEY,
      ) ?? null,
    [categories],
  );

  const meMember = useMemo(
    () => household.members.find((m) => m.userId === currentUserId) ?? null,
    [household.members, currentUserId],
  );

  const activeSalaryReminder = useMemo(() => {
    if (!isDataReady || !planData || !meMember) {
      return null;
    }
    return salaryReminder({
      me: meMember,
      period: planData.period,
      today: currentToday,
      txs: transactions,
      salaryCategoryId: salaryCategory?.id ?? null,
      defaultWalletName: dailyWallets[0]?.name ?? 'Dompet',
      snoozedOn: salarySnoozedOn,
    });
  }, [
    isDataReady,
    planData,
    meMember,
    currentToday,
    transactions,
    salaryCategory,
    dailyWallets,
    salarySnoozedOn,
  ]);

  const activeBillReminders = useMemo(() => {
    if (!isDataReady || !planData) {
      return [];
    }
    const paidRuleIds = new Set(
      planData.rules.filter((item) => item.paid).map((item) => item.row.id),
    );
    return billReminders({
      rules: planData.rules.map((item) => item.row),
      period: planData.period,
      today: currentToday,
      paidRuleIds,
      balances: walletBalances,
      walletNames,
      fallbackWalletId: dailyWallets[0]?.id ?? null,
      snoozed: billSnoozed,
    });
  }, [
    isDataReady,
    planData,
    currentToday,
    walletBalances,
    walletNames,
    dailyWallets,
    billSnoozed,
  ]);

  const activeAnnualReminders = useMemo(() => {
    if (!isDataReady || !planData) {
      return [];
    }
    const savingsName = planData.savingsWallet?.name ?? 'Tabungan';
    return planData.annual
      .filter(
        (item) =>
          item.dueThisMonth &&
          annualSnoozed.get(item.goal.id) !== currentToday,
      )
      .map((item) => {
        const target =
          item.goal.target_amount !== null
            ? toAmount(item.goal.target_amount)
            : 0n;
        const shortfall = target > item.balance ? target - item.balance : 0n;
        return {
          ...item,
          target,
          shortfall,
          savingsName,
        };
      });
  }, [isDataReady, planData, annualSnoozed, currentToday]);

  const activeWeeklyNotice = useMemo(() => {
    if (!isDataReady || !planData || !weeklyOn) {
      return null;
    }
    let firstRecordOn: LocalDate | null = null;
    for (const tx of transactions) {
      if (firstRecordOn === null || tx.occurred_on < firstRecordOn) {
        firstRecordOn = tx.occurred_on;
      }
    }
    const savingsWalletIds = new Set(
      wallets.filter((w) => w.kind === 'savings').map((w) => w.id),
    );
    const paidRuleIds = new Set(
      planData.rules.filter((item) => item.paid).map((item) => item.row.id),
    );
    const summary = weeklySummary({
      today: currentToday,
      txs: transactions,
      rules: planData.rules.map((item) => item.row),
      paidRuleIds,
      period: planData.period,
      firstRecordOn,
      savingsWalletIds,
    });
    if (
      !summary.showToday ||
      summary.total <= 0n ||
      weeklyReadStart === summary.start
    ) {
      return null;
    }
    const categoryNames = new Map(categories.map((c) => [c.id, c.name]));
    const text = weeklyText(summary, {
      category: (id) => categoryNames.get(id) ?? 'Tanpa kategori',
      bill: (rule) => rule.name,
    });
    return {
      start: summary.start,
      title: text.title,
      body: text.body,
    };
  }, [
    isDataReady,
    planData,
    weeklyOn,
    weeklyReadStart,
    transactions,
    wallets,
    categories,
    currentToday,
  ]);

  const unpaidBills = useMemo(() => {
    if (!planData) {
      return [];
    }
    return planData.rules
      .filter(
        (item): item is PlanRuleItem & { due: LocalDate } =>
          !item.paid && item.due !== null,
      )
      .sort(compareUnpaidRule);
  }, [planData]);

  const sortedPlannedCategories = useMemo(() => {
    if (!planData) {
      return [];
    }
    return planData.categories
      .filter((item) => item.plan > 0n)
      .sort((a, b) => {
        if (b.status.sortKey !== a.status.sortKey) {
          return b.status.sortKey > a.status.sortKey ? 1 : -1;
        }
        return a.row.sort_order - b.row.sort_order;
      });
  }, [planData]);

  function openPaySheet(
    rule: RecurringRuleRow,
    due: LocalDate | null,
    opener: HTMLElement,
  ) {
    openSheet(
      <PaySheet
        ruleId={rule.id}
        rule={rule}
        due={due}
        household={household}
        userId={currentUserId}
        db={activeDb}
        today={currentToday}
        onClose={closeSheet}
      />,
      opener,
    );
  }

  async function handleSnoozeSalary() {
    try {
      await activeDb.meta.put({ key: 'snooze:salary', value: currentToday });
      headlineRef.current?.focus({ preventScroll: true });
      say('Diingatkan lagi besok. Catat gaji lewat tombol Catat begitu masuk.');
    } catch (err) {
      console.error(err);
      say('Belum bisa disimpan. Coba lagi.');
    }
  }

  async function handleSnoozeBill(rule: RecurringRuleRow) {
    try {
      await activeDb.meta.put({
        key: `snooze:bill:${rule.id}`,
        value: currentToday,
      });
      say(`Diingatkan lagi besok. ${rule.name} belum dibayar.`);
    } catch (err) {
      console.error(err);
      say('Belum bisa disimpan. Coba lagi.');
    }
  }

  async function handleSnoozeAnnual(goal: GoalRow) {
    try {
      await activeDb.meta.put({
        key: `snooze:annual:${goal.id}`,
        value: currentToday,
      });
      headlineRef.current?.focus({ preventScroll: true });
      say(`Diingatkan lagi besok. ${goal.name} belum dibayar.`);
    } catch (err) {
      console.error(err);
      say('Belum bisa disimpan. Coba lagi.');
    }
  }

  async function handleMarkWeeklyRead(weekStart: LocalDate) {
    try {
      await activeDb.meta.put({
        key: 'weekly:read',
        value: weekStart,
      });
      headlineRef.current?.focus({ preventScroll: true });
      say('Ringkasan minggu lalu disembunyikan. Muncul lagi Senin depan.');
    } catch (err) {
      console.error(err);
      say('Belum bisa disimpan. Coba lagi.');
    }
  }

  const dateLine = `${dayName(currentToday)}, ${formatDateShort(currentToday)}, hari ke-${currentDayIndex} dari ${period.length}`;
  const nextPaydayLabel = formatDateShort(period.nextPayday);

  let heroHeadline = 'Uang keluar …';
  let heroLead = isPaydayMode
    ? `sejak gajian ${formatDateShort(period.start)}. Gajian berikutnya ${nextPaydayLabel}.`
    : `sejak awal periode ${formatDateShort(period.start)}. Awal periode berikutnya ${nextPaydayLabel}.`;

  if (isError) {
    heroHeadline = 'Data belum terbaca.';
    heroLead = 'Muat ulang aplikasi lalu coba lagi.';
  } else if (isDataReady && planData) {
    const p = planData.pace;
    if (p.noPlan) {
      heroHeadline = 'Rencana belum diisi.';
      heroLead = isPaydayMode
        ? `Gajian ${nextPaydayLabel}. Isi rencana per kategori supaya tanggal habis bisa dihitung.`
        : `Awal periode berikutnya ${nextPaydayLabel}. Isi rencana per kategori supaya tanggal habis bisa dihitung.`;
    } else if (p.left <= 0n) {
      heroHeadline = 'Rencana belanja sudah habis.';
      heroLead = isPaydayMode
        ? `Gajian ${nextPaydayLabel}. Belanja berikutnya diambil dari cadangan.`
        : `Awal periode berikutnya ${nextPaydayLabel}. Belanja berikutnya diambil dari cadangan.`;
    } else if (varSpent === 0n) {
      heroHeadline = 'Belum ada uang keluar periode ini.';
      heroLead = isPaydayMode
        ? `Gajian ${nextPaydayLabel}. Catat setiap uang keluar supaya tanggal habis bisa dihitung.`
        : `Awal periode berikutnya ${nextPaydayLabel}. Catat setiap uang keluar supaya tanggal habis bisa dihitung.`;
    } else if (p.uncovered === 0) {
      heroHeadline = isPaydayMode
        ? 'Dengan laju sekarang, rencana cukup sampai gajian.'
        : 'Dengan laju sekarang, rencana cukup sampai akhir periode.';
      heroLead = isPaydayMode
        ? `Gajian ${nextPaydayLabel}.`
        : `Awal periode berikutnya ${nextPaydayLabel}.`;
    } else {
      heroHeadline = `Rencana belanja habis ${p.outDate ? formatDateShort(p.outDate) : nextPaydayLabel}.`;
      heroLead = isPaydayMode
        ? `Gajian ${nextPaydayLabel}. Ada ${p.uncovered} hari tanpa rencana.`
        : `Awal periode berikutnya ${nextPaydayLabel}. Ada ${p.uncovered} hari tanpa rencana.`;
    }
  }

  const pendingIncome = isDataReady && planData ? planData.pendingIncome : null;
  const pendingIncomeLabel = pendingIncome
    ? pendingIncome.tx.note?.trim() ||
      (pendingIncome.tx.category_id
        ? categories.find((c) => c.id === pendingIncome.tx.category_id)?.name
        : null) ||
      'Uang masuk'
    : '';
  const showLastDayNotice =
    isDataReady &&
    planData !== undefined &&
    planData.idx === planData.period.length &&
    !planData.closedThisPeriod;

  return (
    <>
      <Hero
        title="Pairwise"
        sync={<SyncChip timeZone={household.timezone} store={syncStore} />}
        onSettings={() => push('settings')}
      >
        <p className="date">{dateLine}</p>
        <p className="headline num" id="headline" ref={headlineRef} tabIndex={-1}>
          {heroHeadline}
        </p>
        <p className="lead num">{heroLead}</p>
        {isDataReady && planData && !planData.pace.noPlan ? (
          <Road
            period={planData.period}
            idx={planData.idx}
            pace={planData.pace}
            bills={planData.rules}
            periodMode={household.settings.periodMode}
            today={currentToday}
          />
        ) : null}
      </Hero>

      <div className="pad">
        {connection === 'stalled' ? (
          <Notice
            title={`Catatan belum bisa dikirim ke HP ${partnerName}`}
            actions={
              isAdmin ? (
                <button
                  type="button"
                  className="secondary"
                  onClick={(event) =>
                    openSheet(
                      <RestoreSheet onClose={closeSheet} />,
                      event.currentTarget,
                    )
                  }
                >
                  Cara memperbaiki
                </button>
              ) : undefined
            }
          >
            {`Catatan baru tetap tersimpan di HP ini dan dikirim otomatis begitu sinkron jalan lagi. Sementara itu, catatan dari ${partnerName} belum terlihat di sini.${
              isAdmin
                ? ''
                : ' Kalau berlangsung lebih dari sehari, kabari admin rumah tangga.'
            }`}
          </Notice>
        ) : null}

        {connection === 'offline' ? (
          <Notice title="HP ini tidak tersambung internet">
            {`Catatan tetap tersimpan di HP ini dan dikirim otomatis saat tersambung.${
              pendingCount > 0
                ? ` ${pendingCount} catatan menunggu dikirim.`
                : ''
            } Catatan dari ${partnerName} belum terlihat sampai tersambung.`}
          </Notice>
        ) : null}

        {showInstallNotice ? (
          <Notice
            title="Pasang Pairwise di Layar Utama"
            actions={
              <>
                <button
                  type="button"
                  className="secondary"
                  onClick={(event) =>
                    openSheet(
                      <InstallSheet onClose={closeSheet} />,
                      event.currentTarget,
                    )
                  }
                >
                  Lihat caranya
                </button>
                <button
                  type="button"
                  className="secondary"
                  onClick={() => {
                    dismissInstallLater(currentNowMs);
                    setDismissedUntil(currentNowMs + INSTALL_DISMISS_MS);
                  }}
                >
                  Nanti
                </button>
              </>
            }
          >
            Di Safari, data bisa terhapus kalau Pairwise tidak dibuka selama 7
            hari. Pengingat juga hanya muncul dari Layar Utama.
          </Notice>
        ) : null}

        {isDataReady && planData && planData.pace.noPlan ? (
          <Notice
            title="Rencana belanja belum diisi"
            actions={
              <button
                type="button"
                className="primary"
                onClick={() => goTab('plan')}
              >
                Isi rencana
              </button>
            }
          >
            Isi rencana per kategori dan tagihan supaya batas harian dan tanggal
            habis bisa dihitung.
          </Notice>
        ) : null}

        {activeSalaryReminder ? (
          <Notice
            title="Gaji biasanya masuk hari ini"
            actions={
              <>
                <button
                  type="button"
                  className="primary"
                  onClick={(event) =>
                    openSheet(
                      <RecordSheet
                        mode="new"
                        household={household}
                        userId={currentUserId}
                        db={activeDb}
                        today={currentToday}
                        initialKind="income"
                        initialAmount={formatEditableAmount(
                          activeSalaryReminder.amount,
                        )}
                        initialCategoryId={salaryCategory?.id ?? null}
                        onClose={closeSheet}
                      />,
                      event.currentTarget,
                    )
                  }
                >
                  Sudah masuk, catat
                </button>
                <button
                  type="button"
                  className="secondary"
                  onClick={() => void handleSnoozeSalary()}
                >
                  Belum masuk
                </button>
              </>
            }
          >
            {`${activeSalaryReminder.incomeName} ${formatRupiah(activeSalaryReminder.amount)} ke ${activeSalaryReminder.walletName}. Kalau sudah masuk, catat sekarang supaya bagian tabungan langsung disisihkan.`}
          </Notice>
        ) : null}

        {activeBillReminders.map((item) => (
          <Notice
            key={item.rule.id}
            tone={item.lateDays > 0 || item.shortfall > 0n ? 'red' : 'default'}
            title={
              item.lateDays > 0
                ? `${item.rule.name} lewat jatuh tempo ${item.lateDays} hari`
                : `${item.rule.name} jatuh tempo hari ini`
            }
            actions={
              <>
                <button
                  type="button"
                  className="primary"
                  onClick={(event) =>
                    openPaySheet(item.rule, item.due, event.currentTarget)
                  }
                >
                  Sudah dibayar
                </button>
                {item.shortfall > 0n ? (
                  <button
                    type="button"
                    className="secondary"
                    onClick={(event) =>
                      openSheet(
                        <TransferSheet
                          household={household}
                          userId={currentUserId}
                          db={activeDb}
                          today={currentToday}
                          onClose={closeSheet}
                        />,
                        event.currentTarget,
                      )
                    }
                  >
                    Pindah uang
                  </button>
                ) : null}
                <button
                  type="button"
                  className="secondary"
                  onClick={() => void handleSnoozeBill(item.rule)}
                >
                  Belum
                </button>
              </>
            }
          >
            {`${formatRupiah(toAmount(item.rule.amount))} dibayar dari ${item.walletName}. Saldo ${item.walletName} sekarang ${formatRupiah(item.balance)}.${
              item.shortfall > 0n
                ? ` Kurang ${formatRupiah(item.shortfall)}. Pindahkan uang dulu sebelum membayar.`
                : ''
            }`}
          </Notice>
        ))}

        {activeAnnualReminders.map((item) => (
          <Notice
            key={item.goal.id}
            tone={item.shortfall > 0n ? 'red' : 'default'}
            title={`${item.goal.name} jatuh tempo bulan ini`}
            actions={
              <>
                <button
                  type="button"
                  className="primary"
                  onClick={(event) =>
                    openAnnualPaySheet({
                      openSheet,
                      closeSheet,
                      goalId: item.goal.id,
                      household,
                      currentUserId,
                      db: activeDb,
                      today: currentToday,
                      opener: event.currentTarget,
                    })
                  }
                >
                  Sudah dibayar
                </button>
                <button
                  type="button"
                  className="secondary"
                  onClick={() => void handleSnoozeAnnual(item.goal)}
                >
                  Belum
                </button>
              </>
            }
          >
            {item.shortfall > 0n
              ? `${formatRupiah(item.target)}. Terkumpul ${formatRupiah(item.balance)} di ${item.savingsName}, kurang ${formatRupiah(item.shortfall)}. Kekurangannya dibayar dari dompet harian.`
              : `${formatRupiah(item.target)}. Sudah terkumpul ${formatRupiah(item.balance)} di ${item.savingsName}.`}
          </Notice>
        ))}

        {pendingIncome ? (
          <Notice
            tone="red"
            title={
              <span className="num">
                {`${formatRupiah(pendingIncome.saveAmount)} belum disisihkan`}
              </span>
            }
            actions={
              <button
                type="button"
                className="primary"
                onClick={(event) => {
                  if (onOpenAlloc) {
                    onOpenAlloc(pendingIncome.tx.id, event.currentTarget);
                  } else {
                    openAllocSheet({
                      openSheet,
                      closeSheet,
                      incomeTxId: pendingIncome.tx.id,
                      household,
                      currentUserId,
                      db: activeDb,
                      today: currentToday,
                      opener: event.currentTarget,
                    });
                  }
                }}
              >
                Sisihkan sekarang
              </button>
            }
          >
            {`${pendingIncomeLabel} ${formatRupiah(toAmount(pendingIncome.tx.amount))} sudah tercatat, tetapi belum ada yang masuk ke tabungan.`}
          </Notice>
        ) : null}

        {activeWeeklyNotice ? (
          <Notice
            title={activeWeeklyNotice.title}
            actions={
              <button
                type="button"
                className="secondary"
                onClick={() => void handleMarkWeeklyRead(activeWeeklyNotice.start)}
              >
                Sudah dibaca
              </button>
            }
          >
            {activeWeeklyNotice.body}
          </Notice>
        ) : null}

        {showLastDayNotice ? (
          <Notice
            title="Hari terakhir periode ini"
            actions={
              <button
                type="button"
                className="primary"
                onClick={() => {
                  if (onOpenClosePeriod) {
                    onOpenClosePeriod();
                  } else {
                    push('close');
                  }
                }}
              >
                Tutup bulan
              </button>
            }
          >
            {isPaydayMode
              ? `Gajian besok, ${nextPaydayLabel}. Tutup bulan dulu: cocokkan saldo dompet dan pindahkan sisa uang.`
              : `Periode baru besok, ${nextPaydayLabel}. Tutup bulan dulu: cocokkan saldo dompet dan pindahkan sisa uang.`}
          </Notice>
        ) : null}

        {isError ? (
          <Notice tone="red" title="Gagal memuat catatan">
            Data di perangkat belum bisa dibaca. Muat ulang aplikasi lalu coba
            lagi.
          </Notice>
        ) : null}

        {!isError ? (
          <>
            {isDataReady && planData ? (
              <>
                <div className="section">
                  <p className="plain num">
                    {planData.pace.noPlan ? (
                      <>
                        Uang keluar{' '}
                        <strong>{formatRupiah(planData.pace.spent)}</strong>{' '}
                        periode ini.
                      </>
                    ) : (
                      <>
                        Uang keluar{' '}
                        <strong>{formatRupiah(planData.pace.spent)}</strong>{' '}
                        dari rencana {formatRupiah(planData.planTotal)}.
                      </>
                    )}
                  </p>
                </div>

                <div className="section">
                  <h2>Tagihan sebelum gajian</h2>
                  <Card>
                    {unpaidBills.length > 0 ? (
                      unpaidBills.map((item) => (
                        <Row
                          key={item.row.id}
                          title={item.row.name}
                          right={formatRupiah(toAmount(item.row.amount))}
                          meta={
                            <>
                              {`${formatDateShort(item.due)}, `}
                              {item.late ? (
                                <span className="warn">
                                  setelah rencana habis
                                </span>
                              ) : (
                                'tertutup rencana'
                              )}
                            </>
                          }
                          extra={
                            <button
                              type="button"
                              className="secondary sm"
                              aria-label={`Tandai dibayar: ${item.row.name}`}
                              onClick={(event) =>
                                openPaySheet(
                                  item.row,
                                  item.due,
                                  event.currentTarget,
                                )
                              }
                            >
                              Tandai dibayar
                            </button>
                          }
                        />
                      ))
                    ) : (
                      <p className="empty">
                        Semua tagihan periode ini sudah dibayar.
                      </p>
                    )}
                  </Card>
                </div>

                <div className="section">
                  <h2>Per kategori, dari yang paling cepat</h2>
                  <Card>
                    {sortedPlannedCategories.length > 0 ? (
                      sortedPlannedCategories.map((catItem) => {
                        const fillPct =
                          catItem.plan > 0n
                            ? Math.min(
                                100,
                                Number((catItem.spent * 1000n) / catItem.plan) /
                                  10,
                              )
                            : 100;
                        const todayPct = Math.min(
                          100,
                          Math.max(
                            0,
                            (planData.idx / Math.max(1, planData.period.length)) *
                              100,
                          ),
                        );

                        return (
                          <Row
                            key={catItem.row.id}
                            title={catItem.row.name}
                            right={formatRupiah(catItem.spent)}
                            meta={`dari ${formatRupiah(catItem.plan)}`}
                            extra={
                              <>
                                <span
                                  className={cx(
                                    'cbar',
                                    catItem.spent > catItem.plan && 'over',
                                  )}
                                  aria-hidden="true"
                                >
                                  <b style={{ width: `${fillPct.toFixed(1)}%` }} />
                                  <s style={{ left: `${todayPct.toFixed(1)}%` }} />
                                </span>
                                <span
                                  className={cx(
                                    'cstat',
                                    catItem.status.kind !== 'ok' && 'warn',
                                  )}
                                >
                                  {catItem.status.text}
                                </span>
                              </>
                            }
                          />
                        );
                      })
                    ) : (
                      <p className="empty">
                        Belum ada kategori. Tambahkan di Rencana.
                      </p>
                    )}
                  </Card>
                  {sortedPlannedCategories.length > 0 ? (
                    <p className="plain meta" style={{ marginTop: '.5rem' }}>
                      Garis tegak: batas wajar belanja sampai hari ini.
                    </p>
                  ) : null}
                </div>
              </>
            ) : null}

            <div className="section">
              <h2>Uang kita</h2>
              <div className="flat">
                {isLoading ? (
                  <p className="empty">Memuat dompet...</p>
                ) : (
                  <>
                    <Row
                      title="Dompet harian"
                      right={formatRupiah(dailyTotal)}
                      meta={`${dailyWallets.length} dompet, bisa dipakai belanja`}
                      onClick={() => push('wallets')}
                    />
                    {planData && planData.savingsWallet !== null ? (
                      <Row
                        title="Tabungan"
                        right={formatRupiah(planData.savingsBalance)}
                        meta={
                          <>
                            <span className="good">
                              {`${formatRupiah(planData.savedThisPeriod)} disisihkan`}
                            </span>{' '}
                            periode ini
                          </>
                        }
                        onClick={() => goTab('save')}
                      />
                    ) : null}
                    {holdingWallets.length > 0 ? (
                      <Row
                        title="Penampung"
                        right={formatRupiah(holdingTotal)}
                        meta={
                          holdingWallets.length === 1
                            ? holdingWallets[0].name
                            : `${holdingWallets.length} dompet penampung`
                        }
                        onClick={() => push('wallets')}
                      />
                    ) : null}
                  </>
                )}
              </div>
            </div>

            <div className="section">
              <h2>Catatan terakhir</h2>
              <div className="flat">
                {isLoading ? (
                  <p className="empty">Memuat catatan...</p>
                ) : (
                  <>
                    {recentTxs.length > 0 ? (
                      recentTxs.map((tx) => {
                        const view = describeTx(tx, txContext);
                        const whenLabel = formatWhenLabel(
                          tx,
                          currentToday,
                          household.timezone,
                        );
                        const meta = [
                          view.meta,
                          whenLabel,
                          unsentTxIds.has(tx.id) ? 'belum terkirim' : null,
                        ]
                          .filter(Boolean)
                          .join(', ');

                        return (
                          <Row
                            key={tx.id}
                            title={view.title}
                            right={view.amount}
                            meta={meta}
                            restoreKey={`tx-${tx.id}`}
                            onClick={(event) => {
                              if (onSelectTx) {
                                onSelectTx(tx, event.currentTarget);
                              } else {
                                openSheet(
                                  <TxInfoSheet
                                    tx={tx}
                                    household={household}
                                    userId={currentUserId}
                                    db={activeDb}
                                    today={currentToday}
                                    onClose={closeSheet}
                                  />,
                                  event.currentTarget,
                                );
                              }
                            }}
                          />
                        );
                      })
                    ) : (
                      <p className="empty">
                        Belum ada catatan di periode ini. Tekan Catat setiap kali
                        uang keluar atau masuk.
                      </p>
                    )}
                    <Row
                      title="Riwayat lengkap"
                      meta={`${periodTxs.length} catatan periode ini. Cari, ubah, atau hapus di sana.`}
                      more
                      onClick={() => push('history')}
                    />
                  </>
                )}
              </div>
            </div>
          </>
        ) : null}
      </div>
    </>
  );
}
