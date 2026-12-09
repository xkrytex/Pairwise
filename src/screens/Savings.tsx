import { useNavigation } from '../app/navigation';
import { getAppDatabase } from '../auth/session';
import type { AppDatabase } from '../db/database';
import type { Household } from '../household/household';
import { formatDecimal, todayIn, type LocalDate } from '../lib/dates';
import { ratioLevel } from '../lib/loans';
import { formatRupiah } from '../lib/money';
import { monthLabel } from '../lib/months';
import { andList } from '../lib/weekly';
import { saveGoal } from '../savings/store';
import {
  useSavingsData,
  type SavingsDebtItem,
  type SavingsGoalItem,
} from '../savings/useSavings';
import { BillSheet } from '../sheets/BillSheet';
import { DebtNewSheet, DebtPaySheet } from '../sheets/DebtSheets';
import { GoalEditSheet } from '../sheets/GoalEditSheet';
import { GoalSheet } from '../sheets/GoalSheet';
import { toAmount, type DebtDirection, type RecurringRuleRow } from '../sync/tables';
import { Icon } from '../ui/icons';
import { Card, Hero, Row, useSheet, useToast } from '../ui/primitives';

export type SavingsProps = {
  household: Household;
  currentUserId: string;
  db?: AppDatabase;
  today?: LocalDate;
};

function ceil1kBigInt(value: bigint): bigint {
  if (value <= 0n) {
    return 0n;
  }
  return ((value + 999n) / 1000n) * 1000n;
}

function formatPromise(promise: string | null): string {
  if (!promise || !promise.trim()) {
    return 'Tanpa jadwal.';
  }
  const trimmed = promise.trim();
  const base = /^janji/i.test(trimmed) ? trimmed : `Janji bayar ${trimmed}`;
  return base.endsWith('.') ? base : `${base}.`;
}

function Blocks({
  count,
  filled,
  hold = false,
}: {
  count: number;
  filled: number;
  hold?: boolean;
}) {
  return (
    <span
      className={hold ? 'blocks hold' : 'blocks'}
      style={{ gridTemplateColumns: `repeat(${count}, 1fr)` }}
      aria-hidden="true"
    >
      {Array.from({ length: count }, (_, idx) => {
        const frac = Math.max(0, Math.min(1, filled - idx));
        return (
          <i key={idx}>
            {frac > 0 ? (
              <b style={{ width: `${(frac * 100).toFixed(1)}%` }} />
            ) : null}
          </i>
        );
      })}
    </span>
  );
}

export function Savings({
  household,
  currentUserId,
  db,
  today,
}: SavingsProps) {
  const activeDb = db ?? getAppDatabase();
  const { goTab, push } = useNavigation();
  const { openSheet, closeSheet } = useSheet();
  const { say } = useToast();

  const currentToday = today ?? todayIn(household.timezone);
  const data = useSavingsData(household, currentToday, activeDb);

  if (!data) {
    return (
      <>
        <Hero title="Tabungan" tone="save" onSettings={() => push('settings')} />
        <div className="pad">
          <p className="empty">Memuat tabungan...</p>
        </div>
      </>
    );
  }

  const allNonAnnualGoals = data.goals.map((item) => item.goal);

  function openGoalSheet(
    item: SavingsGoalItem,
    mode: 'in' | 'out',
    opener: HTMLElement,
  ) {
    openSheet(
      <GoalSheet
        item={item}
        mode={mode}
        household={household}
        currentUserId={currentUserId}
        dailyWallets={data?.dailyWallets ?? []}
        db={activeDb}
        today={currentToday}
        onClose={closeSheet}
      />,
      opener,
    );
  }

  function openGoalEditSheet(
    item: SavingsGoalItem | undefined,
    opener: HTMLElement,
  ) {
    openSheet(
      <GoalEditSheet
        mode={item ? { edit: item } : 'new'}
        allGoals={allNonAnnualGoals}
        household={household}
        db={activeDb}
        today={currentToday}
        onClose={closeSheet}
      />,
      opener,
    );
  }

  function openBillEditSheet(rule: RecurringRuleRow, opener: HTMLElement) {
    openSheet(
      <BillSheet
        mode={{ edit: rule }}
        household={household}
        db={activeDb}
        today={currentToday}
        onClose={closeSheet}
      />,
      opener,
    );
  }

  function openDebtNewSheet(direction: DebtDirection, opener: HTMLElement) {
    openSheet(
      <DebtNewSheet
        direction={direction}
        household={household}
        currentUserId={currentUserId}
        dailyWallets={data?.dailyWallets ?? []}
        db={activeDb}
        today={currentToday}
        onClose={closeSheet}
      />,
      opener,
    );
  }

  function openDebtPaySheet(item: SavingsDebtItem, opener: HTMLElement) {
    openSheet(
      <DebtPaySheet
        debt={item.debt}
        remaining={item.remaining}
        household={household}
        currentUserId={currentUserId}
        dailyWallets={data?.dailyWallets ?? []}
        db={activeDb}
        today={currentToday}
        onClose={closeSheet}
      />,
      opener,
    );
  }

  async function handleRaiseRoutine(item: SavingsGoalItem) {
    if (!data || item.goal.kind !== 'regular') {
      return;
    }
    try {
      await saveGoal(activeDb, household.id, {
        id: item.goal.id,
        kind: 'regular',
        name: item.goal.name,
        targetAmount: item.goal.target_amount
          ? toAmount(item.goal.target_amount)
          : null,
        deadline: item.goal.deadline,
        monthlyContribution: item.needPerMonth,
      });

      const oldRoutine = toAmount(item.goal.monthly_contribution);
      const currentRoutineSum = data.goals.reduce(
        (acc, g) => acc + toAmount(g.goal.monthly_contribution),
        0n,
      );
      const nextRoutineSum = currentRoutineSum - oldRoutine + item.needPerMonth;
      const pctBigInt = BigInt(Math.round(household.settings.savePct));
      const pctTarget =
        data.income * pctBigInt <= 0n
          ? 0n
          : (data.income * pctBigInt + 50n) / 100n;

      say(
        `Setoran rutin ${item.goal.name} sekarang ${formatRupiah(item.needPerMonth)} per gajian. Total setoran rutin ${formatRupiah(nextRoutineSum)}${
          nextRoutineSum > pctTarget
            ? `, lebih besar dari porsi ${household.settings.savePct}%. Rencana tabungan ikut naik dan cadangan berkurang.`
            : '.'
        }`,
      );
    } catch (err) {
      console.error(err);
      say('Belum bisa mengubah setoran rutin. Coba lagi.');
    }
  }

  const hasPayableDebt =
    data.installments.length > 0 ||
    data.debts.some((item) => item.debt.direction === 'owe');
  const ratioPct = data.installmentRatio;
  const ratioLvl = ratioLevel(ratioPct);

  return (
    <>
      <Hero title="Tabungan" tone="save" onSettings={() => push('settings')}>
        <p className="headline md num">{formatRupiah(data.totalSaved)}</p>
        <p className="lead num">
          {`di ${data.goals.length} tujuan. Periode ini sudah disisihkan ${formatRupiah(data.savedThisPeriod)}.`}
        </p>
      </Hero>

      <div className="pad">
        {data.goals.length > 0 ? (
          data.goals.map((item) => {
            const routine = toAmount(item.goal.monthly_contribution);
            const headingId = `g-${item.goal.id}`;
            const isEmergency = item.goal.kind === 'emergency';
            const target = toAmount(item.goal.target_amount ?? '0');
            const targetMonths = item.goal.target_months ?? 6;

            return (
              <section
                key={item.goal.id}
                className="section card p"
                aria-labelledby={headingId}
              >
                <div className="sh-row">
                  <h2 id={headingId}>{item.goal.name}</h2>
                  <button
                    type="button"
                    className="edit-btn"
                    data-restore={`goal-edit-${item.goal.id}`}
                    aria-label={`Ubah tujuan ${item.goal.name}`}
                    onClick={(event) =>
                      openGoalEditSheet(item, event.currentTarget)
                    }
                  >
                    <Icon name="pencil" />
                  </button>
                </div>

                {isEmergency ? (
                  <>
                    <p className="big num">
                      {item.monthlyExpense > 0n
                        ? `Cukup untuk ${formatDecimal(item.monthsCovered, 1)} bulan`
                        : formatRupiah(item.balance)}
                    </p>
                    <Blocks count={targetMonths} filled={item.monthsCovered} />
                    <p className="plain meta num">
                      {item.monthlyExpense > 0n
                        ? `${formatRupiah(item.balance)} dari target ${targetMonths} bulan pengeluaran (${formatRupiah(item.monthlyExpense * BigInt(targetMonths))}). Satu kotak satu bulan.`
                        : `${formatRupiah(item.balance)}. Target ${targetMonths} bulan pengeluaran.`}
                    </p>
                    <dl className="kv num">
                      <dt>Setoran rutin per gajian</dt>
                      <dd>{routine > 0n ? formatRupiah(routine) : 'belum ada'}</dd>
                    </dl>
                  </>
                ) : (
                  <>
                    <p className="big num">{formatRupiah(item.balance)}</p>
                    <Blocks
                      count={10}
                      filled={
                        target > 0n
                          ? Math.min(
                              10,
                              (Number(item.balance) / Number(target)) * 10,
                            )
                          : 0
                      }
                    />
                    <p className="plain meta num">
                      {`Dari ${formatRupiah(target)}${
                        item.goal.deadline
                          ? `, untuk ${monthLabel(item.goal.deadline)}, ${item.monthsLeft} bulan lagi`
                          : ''
                      }. Satu kotak ${formatRupiah(target / 10n)}.`}
                    </p>
                    {item.balance >= target ? (
                      <p className="plain ok" style={{ marginTop: '.5rem' }}>
                        Target tercapai.
                      </p>
                    ) : (
                      <>
                        <dl className="kv num">
                          <dt>Perlu per bulan</dt>
                          <dd>{formatRupiah(item.needPerMonth)}</dd>
                          <dt>Setoran rutin per gajian</dt>
                          <dd>
                            {routine > 0n ? formatRupiah(routine) : 'belum ada'}
                          </dd>
                          {item.shortfall > 0n ? (
                            <>
                              <dt className="warn">
                                {routine > 0n
                                  ? 'Kurang per bulan'
                                  : 'Belum ada setoran rutin'}
                              </dt>
                              <dd className="warn">
                                {formatRupiah(item.shortfall)}
                              </dd>
                            </>
                          ) : null}
                        </dl>
                        {item.shortfall > 0n ? (
                          <div className="btn-row">
                            <button
                              type="button"
                              className="secondary"
                              onClick={() => void handleRaiseRoutine(item)}
                            >
                              {`Setor rutin ${formatRupiah(item.needPerMonth)} per gajian`}
                            </button>
                          </div>
                        ) : null}
                      </>
                    )}
                  </>
                )}

                <div className="btn-row">
                  <button
                    type="button"
                    className="secondary"
                    data-restore={`goal-in-${item.goal.id}`}
                    onClick={(event) =>
                      openGoalSheet(item, 'in', event.currentTarget)
                    }
                  >
                    Sisihkan
                  </button>
                  <button
                    type="button"
                    className="secondary"
                    data-restore={`goal-out-${item.goal.id}`}
                    onClick={(event) =>
                      openGoalSheet(item, 'out', event.currentTarget)
                    }
                  >
                    Ambil
                  </button>
                </div>
              </section>
            );
          })
        ) : (
          <p className="empty">
            Belum ada tujuan tabungan. Mulai dari dana darurat: target 3 sampai
            6 bulan pengeluaran.
          </p>
        )}

        <div className="btn-row">
          <button
            type="button"
            className="secondary"
            onClick={(event) =>
              openGoalEditSheet(undefined, event.currentTarget)
            }
          >
            Tambah tujuan
          </button>
        </div>

        {data.annualGoals.length > 0 ? (
          <div className="section">
            <h2>Dana biaya tahunan</h2>
            <Card>
              <Row
                title="Terkumpul"
                right={formatRupiah(data.annualFund)}
                meta={`Untuk ${andList(data.annualGoals.map((x) => x.goal.name))}. Ikut disisihkan setiap gaji masuk. Atur jumlahnya di Rencana.`}
                onClick={() => goTab('plan')}
              />
            </Card>
          </div>
        ) : null}

        {data.holding ? (
          <div className="section">
            <h2>{`Penampung penghasilan ${data.holding.ownerName}`}</h2>
            <div className="card p">
              <p className="big num">
                {`Cukup untuk ${formatDecimal(data.holding.monthsCovered, 1)} bulan`}
              </p>
              <Blocks
                count={data.holding.targetMonths}
                filled={data.holding.monthsCovered}
                hold
              />
              <p className="plain meta num">
                {`${formatRupiah(data.holding.balance)}. Uang bulanan ${data.holding.ownerName} ${formatRupiah(data.holding.monthlyAllowance)} diambil dari sini setiap gajian. Target ${data.holding.targetMonths} bulan (${formatRupiah(data.holding.monthlyAllowance * BigInt(data.holding.targetMonths))}).`}
              </p>
              <p className="plain meta">
                {`Penampung bukan tabungan. Penghasilan ${data.holding.ownerName} tidak tetap, jadi uang masuknya ditampung dulu di sini.`}
              </p>
            </div>
          </div>
        ) : null}

        <div className="section">
          <h2>Utang dan piutang</h2>
          {data.installments.length > 0 ? (
            <p className="plain meta num" style={{ marginBottom: '.5rem' }}>
              {`Cicilan ${formatRupiah(data.installmentMonthly)} per bulan, ${ratioPct}% dari uang masuk. `}
              {ratioLvl === 'over' ? (
                <span className="warn">Di atas batas aman 40%.</span>
              ) : ratioLvl === 'warn' ? (
                <span className="warn">
                  Di atas batas yang disarankan 30%.
                </span>
              ) : (
                'Batas yang disarankan 30%.'
              )}
            </p>
          ) : null}
          <Card>
            {data.installments.map((item) => (
              <Row
                key={item.rule.id}
                title={item.rule.name}
                right={formatRupiah(item.info.remainingPay)}
                meta={`Sisa ${item.rule.remaining_count} kali ${formatRupiah(toAmount(item.rule.amount))}, lunas ${monthLabel(item.info.lastMonth)}. ${
                  item.info.known
                    ? `Sisa pokok sekitar ${formatRupiah(ceil1kBigInt(item.info.remainingPrincipal))}.`
                    : 'Isi pinjaman awal untuk melihat sisa pokok.'
                }`}
                restoreKey={`inst-${item.rule.id}`}
                onClick={(event) =>
                  openBillEditSheet(item.rule, event.currentTarget)
                }
              />
            ))}

            {data.debts.map((item) => {
              const owe = item.debt.direction === 'owe';
              return (
                <Row
                  key={item.debt.id}
                  title={
                    owe
                      ? `Utang ke ${item.debt.name}`
                      : `Dipinjam ${item.debt.name}`
                  }
                  right={formatRupiah(item.remaining)}
                  meta={`${owe ? 'Kita berutang. ' : `${item.debt.name} berutang ke kita. `}${formatPromise(item.debt.promise)}`}
                  extra={
                    <button
                      type="button"
                      className="secondary sm"
                      data-restore={`debt-pay-${item.debt.id}`}
                      onClick={(event) =>
                        openDebtPaySheet(item, event.currentTarget)
                      }
                    >
                      {owe ? 'Bayar' : 'Terima pembayaran'}
                    </button>
                  }
                />
              );
            })}

            {data.installments.length === 0 && data.debts.length === 0 ? (
              <p className="empty">Tidak ada utang atau piutang.</p>
            ) : null}
          </Card>

          <div className="btn-row">
            <button
              type="button"
              className="secondary"
              onClick={(event) => openDebtNewSheet('owe', event.currentTarget)}
            >
              Catat utang
            </button>
            <button
              type="button"
              className="secondary"
              onClick={(event) => openDebtNewSheet('lent', event.currentTarget)}
            >
              Catat piutang
            </button>
          </div>

          {hasPayableDebt ? (
            <div className="btn-row">
              <button
                type="button"
                className="secondary"
                onClick={() => push('payoff')}
              >
                Rencana pelunasan
              </button>
            </div>
          ) : null}
        </div>
      </div>
    </>
  );
}
