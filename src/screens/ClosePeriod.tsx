import { useEffect, useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { useNavigation } from '../app/navigation';
import { getAppDatabase, notifySyncWrite } from '../auth/session';
import type { AppDatabase } from '../db/database';
import type { Household } from '../household/household';
import { formatDateShort, todayIn, type LocalDate } from '../lib/dates';
import { isDailyWallet, sortWallets, walletBalance } from '../lib/ledger';
import { formatRupiah } from '../lib/money';
import { resolvePeriod } from '../lib/period';
import { incomeTotal, saveTarget } from '../lib/plan';
import { setLastWalletId } from '../lib/recent';
import { closePeriod } from '../plan/store';
import { usePlanData, type PlanRuleItem } from '../plan/usePlan';
import { openAllocSheet } from '../sheets/AllocSheet';
import { PaySheet } from '../sheets/PaySheet';
import { ReconcileSheet } from '../sheets/ReconcileSheet';
import { writeLocal } from '../sync/local-write';
import { toAmount, type TransactionRow, type WalletRow } from '../sync/tables';
import { Hero, Notice, Row, useSheet, useToast } from '../ui/primitives';

export type ClosePeriodProps = {
  early: boolean;
  household: Household;
  currentUserId: string;
  db?: AppDatabase;
  today?: LocalDate;
};

type CloseQueryResult =
  | {
      status: 'ready';
      wallets: WalletRow[];
      transactions: TransactionRow[];
    }
  | { status: 'error' };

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

export function ClosePeriod({
  early,
  household,
  currentUserId,
  db,
  today,
}: ClosePeriodProps) {
  const activeDb = db ?? getAppDatabase();
  const {
    back,
    goTab,
    push,
    pendingEarlySalary,
    clearPendingEarlySalary,
  } = useNavigation();
  const { openSheet, closeSheet } = useSheet();
  const { say } = useToast();

  const currentToday = today ?? todayIn(household.timezone);
  const planData = usePlanData(household, currentToday, activeDb);

  const [leftoverAction, setLeftoverAction] = useState<'save' | 'keep'>(
    household.settings.leftoverAction,
  );
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState('');
  const submittingRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const queryResult = useLiveQuery(
    async (): Promise<CloseQueryResult> => {
      try {
        const [wallets, transactions] = await Promise.all([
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
        return {
          status: 'ready',
          wallets: sortWallets(wallets),
          transactions,
        };
      } catch {
        return { status: 'error' };
      }
    },
    [activeDb, household.id],
  );

  const isError = queryResult?.status === 'error';
  const isReady = queryResult?.status === 'ready' && planData !== undefined;

  const wallets = useMemo(
    () => (queryResult?.status === 'ready' ? queryResult.wallets : []),
    [queryResult],
  );
  const transactions = useMemo(
    () => (queryResult?.status === 'ready' ? queryResult.transactions : []),
    [queryResult],
  );

  const dailyWallets = useMemo(
    () => wallets.filter(isDailyWallet),
    [wallets],
  );
  const dailyTotal = useMemo(
    () =>
      dailyWallets.reduce((sum, wallet) => {
        const balance = walletBalance(wallet, transactions);
        return balance > 0n ? sum + balance : sum;
      }, 0n),
    [dailyWallets, transactions],
  );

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

  if (isError) {
    return (
      <>
        <Hero
          title="Tutup bulan"
          back
          onBack={back}
          onSettings={() => push('settings')}
        />
        <div className="pad">
          <Notice tone="red" title="Gagal memuat data">
            Data di perangkat belum bisa dibaca. Muat ulang aplikasi lalu coba
            lagi.
          </Notice>
        </div>
      </>
    );
  }

  if (!isReady || !planData) {
    return (
      <>
        <Hero
          title="Tutup bulan"
          back
          onBack={back}
          onSettings={() => push('settings')}
        />
        <div className="pad">
          <p className="empty">Memuat tutup bulan...</p>
        </div>
      </>
    );
  }

  const effectiveEarly = early && pendingEarlySalary !== null;
  const period = planData.period;
  const closes = planData.closes;
  const emergencyName = planData.emergency?.name ?? 'Dana darurat';
  const isPaydayMode = household.settings.periodMode === 'payday';

  const newStart = effectiveEarly ? currentToday : period.nextPayday;
  const newEnd = resolvePeriod(
    household.payday,
    [...closes, newStart],
    newStart,
  ).end;

  async function handleClosePeriod() {
    if (submittingRef.current || !planData) {
      return;
    }
    submittingRef.current = true;
    setSubmitting(true);
    setSubmitError('');

    const pendingSalary = effectiveEarly ? pendingEarlySalary : null;

    try {
      const monthlyContribution = saveTarget(
        incomeTotal(household.members),
        household.settings.savePct,
        [],
      );

      const closeResult = await closePeriod(activeDb, household.id, {
        period,
        today: currentToday,
        early: pendingSalary !== null,
        moveLeftover: leftoverAction === 'save',
        paidBy: currentUserId,
        monthlyContribution,
      });

      const nextPeriod = resolvePeriod(
        household.payday,
        [...closes, closeResult.newStart],
        closeResult.newStart,
      );
      const rangeText = `${formatDateShort(closeResult.newStart)} sampai ${formatDateShort(nextPeriod.end)}`;
      const movedText =
        closeResult.moved > 0n && closeResult.goalName
          ? ` Sisa ${formatRupiah(closeResult.moved)} pindah ke ${closeResult.goalName}.`
          : '';

      if (pendingSalary) {
        const savedSalaryTx = await writeLocal(activeDb, 'transactions', {
          id: crypto.randomUUID(),
          household_id: household.id,
          kind: 'income',
          occurred_on: currentToday,
          wallet_id: pendingSalary.walletId,
          to_wallet_id: null,
          amount: pendingSalary.amount.toString(),
          category_id: pendingSalary.categoryId,
          paid_by: pendingSalary.paidBy,
          note: pendingSalary.note,
          tags: [],
          parent_id: null,
          splits: null,
          goal_id: null,
          rule_id: null,
          deleted_at: null,
          created_at: new Date().toISOString(),
        });

        const wallet = await activeDb.wallets.get(pendingSalary.walletId);
        if (wallet && wallet.kind !== 'holding') {
          await setLastWalletId(
            activeDb,
            pendingSalary.paidBy,
            pendingSalary.walletId,
          );
        }

        notifySyncWrite();
        clearPendingEarlySalary();
        goTab('home');
        say(
          `Periode ${rangeText} dimulai.${movedText} Gaji ${formatRupiah(pendingSalary.amount)} tercatat.`,
        );

        if (mountedRef.current) {
          openAllocSheet({
            openSheet,
            closeSheet,
            incomeTxId: savedSalaryTx.id,
            household,
            currentUserId,
            db: activeDb,
            today: currentToday,
          });
        }
        return;
      }

      goTab('home');
      say(
        `Periode ${rangeText} dimulai.${movedText} Catat gaji saat sudah masuk.`,
      );
    } catch (err) {
      console.error(err);
      if (mountedRef.current) {
        setSubmitError('Belum bisa menutup periode. Coba lagi.');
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
      <Hero
        title="Tutup bulan"
        back
        onBack={back}
        onSettings={() => push('settings')}
      >
        <p className="headline md">
          {`Tutup periode ${formatDateShort(period.start)} sampai ${formatDateShort(period.end)}`}
        </p>
        <p className="lead">
          {effectiveEarly && pendingEarlySalary
            ? `Gaji ${formatRupiah(pendingEarlySalary.amount)} sudah masuk hari ini. Selesaikan langkah ini dulu, lalu gaji dicatat di periode baru.`
            : isPaydayMode
              ? `Gajian ${formatDateShort(period.nextPayday)}. Selesaikan langkah ini sebelum gaji dicatat.`
              : `Periode baru ${formatDateShort(period.nextPayday)}. Selesaikan langkah ini sebelum gaji dicatat.`}
        </p>
      </Hero>

      <div className="pad">
        <ol className="olist section">
          <li>
            <div>
              <p className="stephead">Tagihan yang belum dibayar</p>
              {unpaidBills.length > 0 ? (
                <>
                  <div className="flat">
                    {unpaidBills.map((item) => (
                      <Row
                        key={item.row.id}
                        title={item.row.name}
                        right={formatRupiah(toAmount(item.row.amount))}
                        meta={`Tanggal ${item.row.day_of_month}`}
                        extra={
                          <button
                            type="button"
                            className="secondary sm"
                            onClick={(event) =>
                              openSheet(
                                <PaySheet
                                  ruleId={item.row.id}
                                  rule={item.row}
                                  due={item.due}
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
                            Tandai dibayar
                          </button>
                        }
                      />
                    ))}
                  </div>
                  <p className="plain meta">
                    Tagihan yang tidak ditandai tetap dianggap belum dibayar di
                    periode baru.
                  </p>
                </>
              ) : (
                <p className="plain ok">Semua tagihan sudah dibayar.</p>
              )}
            </div>
          </li>

          <li>
            <div>
              <p className="stephead">Cocokkan saldo dompet</p>
              <p className="plain meta">
                Samakan saldo di Pairwise dengan aplikasi bank dan uang tunai di
                tangan.
              </p>
              {dailyWallets.length > 0 ? (
                <div className="flat" style={{ marginTop: '.5rem' }}>
                  {dailyWallets.map((wallet) => {
                    const isChecked =
                      wallet.reconciled_on !== null &&
                      wallet.reconciled_on >= period.start;
                    return (
                      <Row
                        key={wallet.id}
                        title={wallet.name}
                        right={formatRupiah(
                          walletBalance(wallet, transactions),
                        )}
                        meta={
                          isChecked ? (
                            <span className="ok">Sudah dicocokkan</span>
                          ) : (
                            'Belum dicocokkan'
                          )
                        }
                        extra={
                          isChecked ? undefined : (
                            <button
                              type="button"
                              className="secondary sm"
                              onClick={(event) =>
                                openSheet(
                                  <ReconcileSheet
                                    household={household}
                                    userId={currentUserId}
                                    db={activeDb}
                                    today={currentToday}
                                    initialWalletId={wallet.id}
                                    onClose={closeSheet}
                                  />,
                                  event.currentTarget,
                                )
                              }
                            >
                              {`Cocokkan ${wallet.name}`}
                            </button>
                          )
                        }
                      />
                    );
                  })}
                </div>
              ) : (
                <p className="empty">Belum ada dompet harian.</p>
              )}
            </div>
          </li>

          <li>
            <div>
              <p className="stephead">Sisa uang di dompet harian</p>
              <p className="big num">{formatRupiah(dailyTotal)}</p>
              <div
                className="card"
                role="radiogroup"
                aria-label="Sisa uang"
                style={{ marginTop: '.5rem' }}
              >
                <label className="radio">
                  <input
                    type="radio"
                    name="lf2"
                    value="save"
                    checked={leftoverAction === 'save'}
                    disabled={submitting}
                    onChange={() => setLeftoverAction('save')}
                  />
                  <span>
                    <span className="name">{`Pindah ke ${emergencyName}`}</span>
                    <span className="meta">
                      Saldo dompet harian menjadi Rp0 sebelum gaji masuk.
                    </span>
                  </span>
                </label>
                <label className="radio">
                  <input
                    type="radio"
                    name="lf2"
                    value="keep"
                    checked={leftoverAction === 'keep'}
                    disabled={submitting}
                    onChange={() => setLeftoverAction('keep')}
                  />
                  <span>
                    <span className="name">Biarkan di dompet</span>
                    <span className="meta">
                      Sisa ikut terpakai di periode berikutnya.
                    </span>
                  </span>
                </label>
              </div>
            </div>
          </li>

          <li>
            <div>
              <p className="stephead">Mulai periode baru</p>
              <p className="plain">
                {`Rencana kategori, tagihan, dan langganan disalin ke ${formatDateShort(newStart)} sampai ${formatDateShort(newEnd)}. Ubah di Rencana kalau perlu.`}
              </p>
              {submitError ? (
                <p className="err" role="alert" style={{ marginTop: '.5rem' }}>
                  {submitError}
                </p>
              ) : null}
              <div className="btn-row">
                <button
                  type="button"
                  className="primary"
                  disabled={submitting}
                  onClick={() => void handleClosePeriod()}
                >
                  {effectiveEarly
                    ? 'Tutup, lalu catat gaji'
                    : 'Tutup dan mulai periode baru'}
                </button>
              </div>
            </div>
          </li>
        </ol>
      </div>
    </>
  );
}
