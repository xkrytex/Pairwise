import { useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { useNavigation } from '../app/navigation';
import { getAppDatabase } from '../auth/session';
import type { AppDatabase } from '../db/database';
import type { Household } from '../household/household';
import { todayIn, type LocalDate } from '../lib/dates';
import { formatRupiah, parseRupiah } from '../lib/money';
import { addMonths, monthLabel, monthOf, type YearMonth } from '../lib/months';
import {
  payoffDebts,
  payoffPlan,
  payoffVerdict,
  type PayoffResult,
} from '../lib/payoff';
import { andList } from '../lib/weekly';
import { usePlanData } from '../plan/usePlan';
import { AmountField, Hero, Notice } from '../ui/primitives';

export type PayoffProps = {
  household: Household;
  currentUserId?: string;
  db?: AppDatabase;
  today?: LocalDate;
};

const PAYOFF_EXTRA_KEY = 'payoff:extra';
const DEFAULT_EXTRA = 500_000n;
const EXTRA_PRESETS = [0n, 250_000n, 500_000n, 1_000_000n] as const;

function parseStoredExtra(raw: unknown): bigint {
  if (typeof raw === 'string' && /^\d+$/.test(raw.trim())) {
    return BigInt(raw.trim());
  }
  if (typeof raw === 'number' && Number.isInteger(raw) && raw >= 0) {
    return BigInt(raw);
  }
  return DEFAULT_EXTRA;
}

function formatInputAmount(amount: bigint): string {
  return formatRupiah(amount).replace(/^-?Rp/, '');
}

function PayCard({
  id,
  title,
  plan,
  baseMonth,
}: {
  id: string;
  title: string;
  plan: PayoffResult;
  baseMonth: YearMonth;
}) {
  return (
    <section className="card p" aria-labelledby={id}>
      <h3 id={id} className="cmp-h">
        {title}
      </h3>
      <p className="big num">
        {plan.months !== null
          ? `Lunas ${monthLabel(addMonths(baseMonth, plan.months - 1))}`
          : 'Belum bisa lunas'}
      </p>
      <p className="plain meta num">
        Total bunga dan biaya {formatRupiah(plan.interest)}
      </p>
      <ol className="olist num">
        {plan.order.map((item, idx) => (
          <li key={`${item.name}-${idx}`}>
            <span>
              {item.name},{' '}
              {item.doneMonth !== null
                ? monthLabel(addMonths(baseMonth, item.doneMonth - 1))
                : 'belum lunas'}
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}

export function Payoff({ household, db, today }: PayoffProps) {
  const activeDb = db ?? getAppDatabase();
  const { back, push } = useNavigation();
  const currentToday = today ?? todayIn(household.timezone);
  const baseMonth = monthOf(currentToday);

  const planData = usePlanData(household, currentToday, activeDb);
  const query = useLiveQuery(async () => {
    try {
      const [debts, transactions, extraRow] = await Promise.all([
        activeDb.debts.where('household_id').equals(household.id).toArray(),
        activeDb.transactions
          .where('household_id')
          .equals(household.id)
          .toArray(),
        activeDb.meta.get(PAYOFF_EXTRA_KEY),
      ]);
      return {
        status: 'ready' as const,
        debts,
        transactions,
        storedExtra: parseStoredExtra(extraRow?.value),
      };
    } catch {
      return { status: 'error' as const };
    }
  }, [activeDb, household.id]);

  const [draft, setDraft] = useState<{
    db: AppDatabase;
    householdId: string;
    text: string;
  } | null>(null);
  const [optimistic, setOptimistic] = useState<{
    db: AppDatabase;
    householdId: string;
    value: bigint;
  } | null>(null);

  if (query?.status === 'error') {
    return (
      <>
        <Hero
          title="Rencana pelunasan"
          back
          onBack={back}
          onSettings={() => push('settings')}
        />
        <div className="pad">
          <Notice tone="red" title="Gagal memuat rencana pelunasan">
            Data di perangkat belum bisa dibaca. Muat ulang aplikasi lalu coba
            lagi.
          </Notice>
        </div>
      </>
    );
  }

  if (!planData || !query) {
    return (
      <>
        <Hero
          title="Rencana pelunasan"
          back
          onBack={back}
          onSettings={() => push('settings')}
        />
        <div className="pad">
          <p className="empty">Memuat rencana pelunasan...</p>
        </div>
      </>
    );
  }

  const draftText =
    draft && draft.db === activeDb && draft.householdId === household.id
      ? draft.text
      : null;
  const optimisticExtra =
    optimistic &&
    optimistic.db === activeDb &&
    optimistic.householdId === household.id
      ? optimistic.value
      : null;

  const persistedExtra = query.storedExtra;
  const extra =
    draftText !== null
      ? (parseRupiah(draftText) ?? 0n)
      : (optimisticExtra ?? persistedExtra);
  const inputValue = draftText ?? formatInputAmount(extra);

  function handleInputChange(next: string) {
    setDraft({ db: activeDb, householdId: household.id, text: next });
    const parsed = parseRupiah(next);
    const nextExtra = parsed !== null && parsed >= 0n ? parsed : 0n;
    setOptimistic({ db: activeDb, householdId: household.id, value: nextExtra });
    void activeDb.meta
      .put({
        key: PAYOFF_EXTRA_KEY,
        value: nextExtra.toString(),
      })
      .catch(console.error);
  }

  function handlePreset(value: bigint) {
    setDraft(null);
    setOptimistic({ db: activeDb, householdId: household.id, value });
    void activeDb.meta
      .put({
        key: PAYOFF_EXTRA_KEY,
        value: value.toString(),
      })
      .catch(console.error);
  }

  const rules = planData.rules.map((item) => item.row);
  const paidRuleIds = new Set(
    planData.rules.filter((item) => item.paid).map((item) => item.row.id),
  );
  const debts = payoffDebts(
    rules,
    paidRuleIds,
    query.debts,
    query.transactions,
    currentToday,
  );
  const planRate = payoffPlan(debts, 'rate', extra);
  const planSmall = payoffPlan(debts, 'small', extra);

  if (!planRate || !planSmall) {
    return (
      <>
        <Hero
          title="Rencana pelunasan"
          back
          onBack={back}
          onSettings={() => push('settings')}
        >
          <p className="headline md">Tidak ada utang.</p>
          <p className="lead">
            Cicilan dan utang ke orang yang dicatat akan muncul di sini.
          </p>
        </Hero>
        <div className="pad" />
      </>
    );
  }

  const best =
    planSmall.months === null ||
    (planRate.months !== null &&
      (planRate.months < planSmall.months ||
        (planRate.months === planSmall.months &&
          planRate.interestExact <= planSmall.interestExact)))
      ? planRate
      : planSmall;

  const verdict = payoffVerdict(planRate, planSmall);

  return (
    <>
      <Hero
        title="Rencana pelunasan"
        back
        onBack={back}
        onSettings={() => push('settings')}
      >
        <p className="headline md num">
          {best.months !== null
            ? `Bebas utang ${monthLabel(addMonths(baseMonth, best.months - 1))}.`
            : 'Belum bisa bebas utang.'}
        </p>
        <p className="lead num">
          {extra > 0n
            ? `Dengan cicilan sekarang ditambah ${formatRupiah(extra)} per bulan.`
            : 'Dengan cicilan sekarang, tanpa tambahan bayar.'}
        </p>
      </Hero>

      <div className="pad">
        <div className="section">
          <AmountField
            id="xamt"
            label="Tambahan bayar per bulan"
            value={inputValue}
            onChange={handleInputChange}
          />
          <div
            className="chips"
            role="group"
            aria-label="Pilihan tambahan bayar"
          >
            {EXTRA_PRESETS.map((preset) => (
              <button
                key={preset.toString()}
                type="button"
                className="chip"
                aria-pressed={extra === preset}
                onClick={() => handlePreset(preset)}
              >
                {preset > 0n ? formatRupiah(preset) : 'Tanpa tambahan'}
              </button>
            ))}
          </div>
          <p className="plain meta">
            Tambahan dibayarkan ke satu utang dulu sampai lunas, lalu pindah ke
            utang berikutnya bersama cicilan yang sudah selesai.
          </p>
        </div>

        <div className="section">
          <h2>Dua cara melunasi</h2>
          <div className="cmp">
            <PayCard
              id="pc-rate"
              title="Bunga tertinggi dulu"
              plan={planRate}
              baseMonth={baseMonth}
            />
            <PayCard
              id="pc-small"
              title="Utang terkecil dulu"
              plan={planSmall}
              baseMonth={baseMonth}
            />
          </div>
          {verdict ? (
            <p className="plain" style={{ marginTop: '.75rem' }}>
              {verdict}
            </p>
          ) : null}
          {planRate.stuck.length > 0 ? (
            <p className="plain meta" style={{ marginTop: '.5rem' }}>
              {andList(planRate.stuck)} tidak punya jadwal bayar, jadi baru
              lunas kalau ada tambahan bayar.
            </p>
          ) : null}
        </div>

        <div className="section">
          <p className="plain meta">
            Ini perkiraan. Bunga dihitung dari pinjaman awal dan jumlah kali
            seluruhnya; cicilan tanpa data itu dianggap tanpa bunga. Sebelum
            melunasi lebih cepat, tanya bank atau leasing apakah boleh dan
            berapa biayanya.
          </p>
        </div>
      </div>
    </>
  );
}
