import { useEffect, useRef, useState } from 'react';
import { useNavigation } from '../app/navigation';
import { getAppDatabase } from '../auth/session';
import type { AppDatabase } from '../db/database';
import {
  activeMembers,
  updateHouseholdSetup,
  type Household,
  type HouseholdMember,
  type HouseholdSupabaseClient,
} from '../household/household';
import { formatDateShort, todayIn, type LocalDate } from '../lib/dates';
import { formatRupiah } from '../lib/money';
import { getSupabase } from '../lib/supabase';
import {
  usePlanData,
  type PlanCategoryItem,
  type PlanRuleItem,
} from '../plan/usePlan';
import { BillSheet } from '../sheets/BillSheet';
import { CategorySheet } from '../sheets/CategorySheet';
import { IncomeSheet } from '../sheets/IncomeSheet';
import { toAmount, type RecurringRuleRow } from '../sync/tables';
import { Card, Hero, Notice, Row, useSheet, useToast } from '../ui/primitives';

export type PlanProps = {
  household: Household;
  currentUserId: string;
  db?: AppDatabase;
  today?: LocalDate;
  client?: HouseholdSupabaseClient;
  onHouseholdUpdated?: () => Promise<void> | void;
};

function toFlexBasisPct(amount: bigint, total: bigint): string {
  if (total <= 0n || amount <= 0n) {
    return '0.00%';
  }
  const basisPoints = (amount * 10_000n + total / 2n) / total;
  return `${(Number(basisPoints) / 100).toFixed(2)}%`;
}

export function Plan({
  household,
  currentUserId,
  db,
  today,
  client,
  onHouseholdUpdated,
}: PlanProps) {
  const activeDb = db ?? getAppDatabase();
  const { push } = useNavigation();
  const { openSheet, closeSheet } = useSheet();
  const { say } = useToast();

  const currentToday = today ?? todayIn(household.timezone);
  const planData = usePlanData(household, currentToday, activeDb);

  const [leftoverOverride, setLeftoverOverride] = useState<{
    base: 'save' | 'keep';
    value: 'save' | 'keep';
  } | null>(null);
  const [savingLeftover, setSavingLeftover] = useState(false);
  const [leftoverError, setLeftoverError] = useState('');
  const savingLeftoverRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const isAdmin = household.role === 'admin';
  const leftoverAction =
    leftoverOverride &&
    leftoverOverride.base === household.settings.leftoverAction
      ? leftoverOverride.value
      : household.settings.leftoverAction;

  function openIncomeSheet(member: HouseholdMember, opener: HTMLElement) {
    openSheet(
      <IncomeSheet
        household={household}
        member={member}
        db={activeDb}
        client={client}
        onHouseholdUpdated={onHouseholdUpdated}
        onClose={closeSheet}
      />,
      opener,
    );
  }

  function openBillSheet(
    rule: RecurringRuleRow | undefined,
    isSubscription: boolean | undefined,
    opener: HTMLElement,
  ) {
    openSheet(
      <BillSheet
        mode={rule ? { edit: rule } : { new: { isSubscription } }}
        household={household}
        db={activeDb}
        today={currentToday}
        onClose={closeSheet}
      />,
      opener,
    );
  }

  function openCategorySheet(
    catItem: PlanCategoryItem | undefined,
    opener: HTMLElement,
  ) {
    openSheet(
      <CategorySheet
        mode={catItem ? { edit: catItem.row } : 'new'}
        household={household}
        initialPlan={catItem?.plan}
        db={activeDb}
        today={currentToday}
        onClose={closeSheet}
      />,
      opener,
    );
  }

  async function handleLeftoverChange(nextValue: 'save' | 'keep') {
    if (!isAdmin || savingLeftoverRef.current || nextValue === leftoverAction) {
      return;
    }

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setLeftoverError(
        'Mengubah pilihan ini butuh internet. Coba lagi setelah tersambung.',
      );
      return;
    }

    savingLeftoverRef.current = true;
    setSavingLeftover(true);
    setLeftoverError('');
    setLeftoverOverride({
      base: household.settings.leftoverAction,
      value: nextValue,
    });

    try {
      await updateHouseholdSetup(
        client ?? getSupabase(),
        household.id,
        { settings: { leftoverAction: nextValue } },
        activeDb,
      );

      try {
        await onHouseholdUpdated?.();
      } catch {
        // Setup update succeeded; parent household reload is best-effort.
      }

      say(
        nextValue === 'save'
          ? 'Sisa akhir bulan akan dipindah ke tabungan.'
          : 'Sisa akhir bulan akan dibiarkan di dompet.',
      );
    } catch (err) {
      console.error(err);
      if (mountedRef.current) {
        setLeftoverOverride(null);
        setLeftoverError('Belum bisa menyimpan pilihan. Coba lagi.');
      }
    } finally {
      savingLeftoverRef.current = false;
      if (mountedRef.current) {
        setSavingLeftover(false);
      }
    }
  }

  if (!planData) {
    return (
      <>
        <Hero title="Rencana" onSettings={() => push('settings')} />
        <div className="pad">
          <p className="empty">Memuat rencana...</p>
        </div>
      </>
    );
  }

  const inc = planData.income;
  const sv = planData.save;
  const bt = planData.billTotal;
  const day = planData.budgetTotal;
  const res = planData.reserve;

  const absRes = res >= 0n ? res : -res;
  const parts: ReadonlyArray<readonly [string, bigint]> = [
    ['c-save', sv],
    ['c-bill', bt],
    ['c-day', day],
    [res >= 0n ? 'c-res' : 'c-over', absRes],
  ];
  const totalParts = sv + bt + day + absRes;

  const pctBigInt = BigInt(Math.round(household.settings.savePct));
  const pctProduct = inc * pctBigInt;
  const pctTarget = pctProduct <= 0n ? 0n : (pctProduct + 50n) / 100n;
  const raisedByGoals = sv > pctTarget;

  const bills = planData.rules.filter((item) => !item.row.is_subscription);
  const subscriptions = planData.rules.filter(
    (item) => item.row.is_subscription,
  );

  function renderRuleSection(
    heading: string,
    list: PlanRuleItem[],
    isSubscription: boolean,
    addLabel: string,
  ) {
    return (
      <div className="section">
        <h2>{heading}</h2>
        <Card>
          {list.length > 0 ? (
            list.map((item) => (
              <Row
                key={item.row.id}
                title={item.row.name}
                right={formatRupiah(toAmount(item.row.amount))}
                rightMeta={item.paid ? 'sudah dibayar' : 'belum dibayar'}
                meta={`Tanggal ${item.row.day_of_month}, ${
                  item.row.remaining_count !== null
                    ? `sisa ${item.row.remaining_count} kali`
                    : 'setiap bulan'
                }`}
                restoreKey={`rule-${item.row.id}`}
                onClick={(event) =>
                  openBillSheet(item.row, undefined, event.currentTarget)
                }
              />
            ))
          ) : (
            <p className="empty">Belum ada.</p>
          )}
        </Card>
        <div className="btn-row">
          <button
            type="button"
            className="secondary"
            onClick={(event) =>
              openBillSheet(undefined, isSubscription, event.currentTarget)
            }
          >
            {addLabel}
          </button>
        </div>
      </div>
    );
  }

  return (
    <>
      <Hero title="Rencana" onSettings={() => push('settings')}>
        <p className="hsub" style={{ margin: '0 0 .25rem' }}>
          {`Uang masuk ${formatDateShort(planData.period.start)} sampai ${formatDateShort(planData.period.end)}`}
        </p>
        <p className="headline md num">{formatRupiah(inc)}</p>
        <div
          className="split"
          role="img"
          aria-label={`Uang masuk ${formatRupiah(inc)}: tabungan ${formatRupiah(sv)}, tagihan ${formatRupiah(bt)}, belanja harian ${formatRupiah(day)}, ${res >= 0n ? `cadangan ${formatRupiah(res)}` : `kurang ${formatRupiah(-res)}`}.`}
        >
          {parts.map(([cls, amount]) => (
            <i
              key={cls}
              className={cls}
              style={{ flexBasis: toFlexBasisPct(amount, totalParts) }}
            />
          ))}
        </div>
        <ul className="hkeys num">
          <li>
            <i className="sw c-save" aria-hidden="true" />
            <span>Tabungan</span>
            <b>{formatRupiah(sv)}</b>
          </li>
          <li>
            <i className="sw c-bill" aria-hidden="true" />
            <span>Tagihan</span>
            <b>{formatRupiah(bt)}</b>
          </li>
          <li>
            <i className="sw c-day" aria-hidden="true" />
            <span>Belanja harian</span>
            <b>{formatRupiah(day)}</b>
          </li>
          {res >= 0n ? (
            <li>
              <i className="sw c-res" aria-hidden="true" />
              <span>Cadangan</span>
              <b>{formatRupiah(res)}</b>
            </li>
          ) : (
            <li className="warnk">
              <i className="sw c-over" aria-hidden="true" />
              <span>Kurang</span>
              <b>{formatRupiah(-res)}</b>
            </li>
          )}
        </ul>
      </Hero>

      <div className="pad">
        {res < 0n ? (
          <Notice tone="red" title="Rencana melebihi uang masuk">
            {`Kurang ${formatRupiah(-res)}. Kurangi rencana belanja harian sampai angka ini habis.`}
          </Notice>
        ) : null}

        <div className="section">
          <p className="plain meta">
            {`Tabungan ${household.settings.savePct}% dari uang masuk${
              raisedByGoals
                ? ', dinaikkan mengikuti setoran rutin semua tujuan'
                : ''
            }. Cadangan untuk kebutuhan tak terduga dan tidak dihitung sebagai rencana belanja.`}
          </p>
        </div>

        <div className="section">
          <h2>Uang masuk</h2>
          <Card>
            {activeMembers(household.members).map((member) => {
              const isMe = member.userId === currentUserId;
              const displayName =
                member.displayName.trim() || (isMe ? 'Kamu' : 'Anggota');
              const whoLabel = isMe ? 'Kamu' : displayName;
              const isFixed = member.incomeKind === 'fixed';
              const missingFixed = isFixed && member.expectedIncome === null;
              const amount = isFixed
                ? member.expectedIncome
                : (member.monthlyAllowance ?? 0n);
              const title = isFixed
                ? isMe || !missingFixed
                  ? 'Gaji'
                  : `Gaji ${displayName}`
                : 'Uang bulanan dari penampung';
              const meta = missingFixed
                ? 'Gaji per bulan belum diisi'
                : `${whoLabel}, ${isFixed ? 'gaji tetap' : 'penghasilan tidak tetap'}`;
              const canEdit = isAdmin || isMe;

              return (
                <Row
                  key={member.userId}
                  title={title}
                  right={missingFixed ? undefined : formatRupiah(amount ?? 0n)}
                  meta={meta}
                  restoreKey={canEdit ? `income-${member.userId}` : undefined}
                  onClick={
                    canEdit
                      ? (event) => openIncomeSheet(member, event.currentTarget)
                      : undefined
                  }
                />
              );
            })}
          </Card>
        </div>

        {renderRuleSection(
          'Tagihan bulanan',
          bills,
          false,
          'Tambah tagihan',
        )}

        {renderRuleSection(
          'Langganan',
          subscriptions,
          true,
          'Tambah langganan',
        )}

        <div className="section">
          <h2>Belanja harian per kategori</h2>
          <Card>
            {planData.categories.length > 0 ? (
              planData.categories.map((catItem) => (
                <Row
                  key={catItem.row.id}
                  title={catItem.row.name}
                  right={formatRupiah(catItem.plan)}
                  rightMeta="rencana"
                  meta={
                    <>
                      {`Sudah keluar ${formatRupiah(catItem.spent)}`}
                      {catItem.spent > catItem.plan ? (
                        <>
                          {', '}
                          <span className="warn">
                            {`lewat ${formatRupiah(catItem.spent - catItem.plan)}`}
                          </span>
                        </>
                      ) : null}
                    </>
                  }
                  restoreKey={`cat-${catItem.row.id}`}
                  onClick={(event) =>
                    openCategorySheet(catItem, event.currentTarget)
                  }
                />
              ))
            ) : (
              <p className="empty">Belum ada kategori.</p>
            )}
          </Card>
          <div className="btn-row">
            <button
              type="button"
              className="secondary"
              onClick={(event) =>
                openCategorySheet(undefined, event.currentTarget)
              }
            >
              Tambah kategori
            </button>
          </div>
        </div>

        <div className="section">
          <h2 id="lfH">Kalau ada sisa di akhir bulan</h2>
          <Card role="radiogroup" aria-labelledby="lfH">
            <label className="radio">
              <input
                type="radio"
                name="lf"
                value="save"
                checked={leftoverAction === 'save'}
                disabled={!isAdmin || savingLeftover}
                onChange={() => void handleLeftoverChange('save')}
              />
              <span>
                <span className="name">Pindah ke tabungan</span>
                <span className="meta">
                  Bawaan. Sisa yang dibiarkan di dompet biasanya ikut terpakai.
                </span>
              </span>
            </label>
            <label className="radio">
              <input
                type="radio"
                name="lf"
                value="keep"
                checked={leftoverAction === 'keep'}
                disabled={!isAdmin || savingLeftover}
                onChange={() => void handleLeftoverChange('keep')}
              />
              <span>
                <span className="name">Biarkan di dompet</span>
                <span className="meta">Sisa ikut ke bulan depan.</span>
              </span>
            </label>
          </Card>
          {!isAdmin ? (
            <p className="plain meta" style={{ marginTop: '.5rem' }}>
              Hanya admin yang bisa mengubah ini.
            </p>
          ) : null}
          {leftoverError ? (
            <p className="err" role="alert" style={{ marginTop: '.5rem' }}>
              {leftoverError}
            </p>
          ) : null}
        </div>
      </div>
    </>
  );
}
