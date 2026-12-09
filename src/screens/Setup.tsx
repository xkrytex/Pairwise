import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { getAppDatabase, notifySyncWrite } from '../auth/session';
import type { AppDatabase } from '../db/database';
import { normalizeCategoryName, seedCategories } from '../household/defaults';
import {
  activeMembers,
  setMemberIncome,
  updateHouseholdSetup,
  type Household,
  type HouseholdSupabaseClient,
  type IncomeKind,
} from '../household/household';
import { todayIn } from '../lib/dates';
import { isDailyWallet, sortWallets } from '../lib/ledger';
import { formatRupiah, parseRupiah } from '../lib/money';
import { periodFor } from '../lib/period';
import { getSupabase } from '../lib/supabase';
import {
  deleteRule,
  ensureSavings,
  saveRule,
  setBudget,
} from '../plan/store';
import { softDelete, writeLocal } from '../sync/local-write';
import { toAmount, type WalletKind, type WalletRow } from '../sync/tables';
import { extractErrorMessage, isNetworkError } from '../sync/transport';
import {
  AmountField,
  Hero,
  SegmentedControl,
  useToast,
} from '../ui/primitives';

export type SetupProps = {
  household: Household;
  currentUserId?: string;
  onCompleted?: () => Promise<void> | void;
  db?: AppDatabase;
  client?: HouseholdSupabaseClient;
};

type SetupStepMeta = {
  title: string;
  lead: string;
  fact: readonly [string, string, string] | null;
};

type WalletDraft = {
  key: string;
  name: string;
  bal: string;
};

type BillDraft = {
  name: string;
  dom: string;
  amt: string;
  on: boolean;
};

type CatPlanDraft = {
  name: string;
  plan: string;
};

type SetupWalletsQueryResult =
  | { status: 'ready'; wallets: WalletRow[] }
  | { status: 'error' };

const SETUP_STEPS: ReadonlyArray<SetupStepMeta> = [
  {
    title: 'Uang masuk',
    lead: 'Dari sini Pairwise tahu kapan periode dimulai dan berapa yang bisa dibagi.',
    fact: [
      'Kenaikan gaji paling mudah habis tanpa terasa.',
      'Dalam satu penelitian, karyawan yang sejak awal berjanji menaikkan porsi tabungan setiap gaji naik, rata-rata tabungannya naik dari 3,5% menjadi 13,6% gaji dalam 40 bulan. Saat gajimu naik, naikkan juga porsi tabungan sebelum terbiasa dengan gaji baru.',
      'Thaler dan Benartzi, Journal of Political Economy, 2004.',
    ],
  },
  {
    title: 'Dompet',
    lead: 'Rekening, e-wallet, dan uang tunai yang dipakai belanja. Tulis saldonya hari ini.',
    fact: [
      'Bayar tanpa uang tunai terasa lebih ringan, padahal uangnya sama.',
      'Dalam satu penelitian, orang yang membayar dengan kartu kredit berani menawar hingga dua kali lipat dibanding yang membayar tunai. Masukkan e-wallet dan kartu ke daftar dompet, lalu catat juga belanja dari sana.',
      'Prelec dan Simester, Marketing Letters, 2001.',
    ],
  },
  {
    title: 'Tagihan rutin',
    lead: 'Tagihan dan langganan yang keluar setiap bulan.',
    fact: null,
  },
  {
    title: 'Rencana belanja',
    lead: 'Batas belanja harian per kategori untuk satu periode.',
    fact: [
      'Uang yang punya tujuan lebih sulit terpakai.',
      'Dalam penelitian pada keluarga pekerja di India, tabungan dalam amplop yang diberi foto anak 15% lebih banyak dibanding amplop polos selama 14 minggu. Membagi uang ke dua amplop juga menghasilkan tabungan lebih besar. Batas per kategori bekerja dengan cara yang sama.',
      'Soman dan Cheema, Journal of Marketing Research, 2011.',
    ],
  },
  {
    title: 'Tabungan',
    lead: 'Porsi yang disisihkan setiap uang masuk, sebelum dipakai.',
    fact: [
      'Tabungan yang disisihkan otomatis jauh lebih sering terjadi.',
      'Di satu perusahaan, setelah karyawan baru otomatis didaftarkan ke program tabungan, jumlah yang ikut menabung naik 48 poin persen, padahal aturan programnya sama. Pairwise menyisihkan porsi ini setiap uang masuk dicatat. Menurunkan porsi berarti memilih menabung lebih sedikit.',
      'Madrian dan Shea, Quarterly Journal of Economics, 2001.',
    ],
  },
];

const INITIAL_BILLS: ReadonlyArray<readonly [string, string]> = [
  ['Listrik', '10'],
  ['Internet', '5'],
  ['Air', '10'],
  ['BPJS', '10'],
  ['Cicilan', '20'],
  ['Langganan', '1'],
];

const INITIAL_PLAN_CATS: ReadonlyArray<string> = [
  'Dapur',
  'Jajan',
  'Transportasi',
  'Anak',
  'Lain-lain',
];

const OFFLINE_FINISH_ERROR =
  'Penyiapan awal butuh internet sekali. Sambungkan HP lalu tekan lagi.';
const WALLETS_LOAD_ERROR =
  'Gagal memuat dompet dari penyimpanan perangkat. Muat ulang lalu coba lagi.';
const DEFAULT_SAVE_PCT = 20;
const MIN_SAVE_PCT = 0;
const MAX_SAVE_PCT = 50;

export function inferWalletKind(name: string): WalletKind {
  if (/\b(bank|bca|bri|bni|mandiri|jago)\b/i.test(name)) {
    return 'bank';
  }
  if (/\b(gopay|ovo|dana|shopeepay)\b/i.test(name)) {
    return 'ewallet';
  }
  return 'cash';
}

function makeWalletDraft(name = '', bal = ''): WalletDraft {
  return {
    key: crypto.randomUUID(),
    name,
    bal,
  };
}

function parsePaydayDay(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    return null;
  }
  const day = Number(trimmed);
  return day >= 1 && day <= 31 ? day : null;
}

export function Setup({
  household,
  currentUserId,
  onCompleted,
  db: dbProp,
  client: clientProp,
}: SetupProps) {
  const activeDb = dbProp ?? getAppDatabase();
  const { say } = useToast();

  const [step, setStep] = useState(0);
  const [incomeKind, setIncomeKind] = useState<IncomeKind>('fixed');
  const [paydayInput, setPaydayInput] = useState(() =>
    String(household.payday || 25),
  );
  const [salaryInput, setSalaryInput] = useState('');

  const [blankDrafts] = useState<WalletDraft[]>(() => [makeWalletDraft()]);
  const [defaultDrafts] = useState<WalletDraft[]>(() => [
    makeWalletDraft('Rekening utama'),
    makeWalletDraft('Tunai'),
  ]);
  const [editedWallets, setEditedWallets] = useState<WalletDraft[] | null>(
    null,
  );
  const [ownWalletIds, setOwnWalletIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );

  const [bills, setBills] = useState<BillDraft[]>(() =>
    INITIAL_BILLS.map(([name, dom]) => ({ name, dom, amt: '', on: false })),
  );
  const [catPlans, setCatPlans] = useState<CatPlanDraft[]>(() =>
    INITIAL_PLAN_CATS.map((name) => ({ name, plan: '' })),
  );
  const [savePct, setSavePct] = useState(DEFAULT_SAVE_PCT);
  const [savedInput, setSavedInput] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);

  const stepTitleRef = useRef<HTMLHeadingElement | null>(null);
  const prevStepRef = useRef(0);
  const paydayRef = useRef<HTMLInputElement | null>(null);
  const salaryRef = useRef<HTMLInputElement | null>(null);
  const newWalletNameRefs = useRef<Array<HTMLInputElement | null>>([]);
  const newWalletBalRefs = useRef<Array<HTMLInputElement | null>>([]);
  const billAmtRefs = useRef<Array<HTMLInputElement | null>>([]);
  const billDomRefs = useRef<Array<HTMLInputElement | null>>([]);
  const catPlanRefs = useRef<Array<HTMLInputElement | null>>([]);
  const savedRef = useRef<HTMLInputElement | null>(null);
  const pendingFocusWalletIdxRef = useRef<number | null>(null);
  const minusBtnRef = useRef<HTMLButtonElement | null>(null);
  const plusBtnRef = useRef<HTMLButtonElement | null>(null);

  // Track rows created during a prior failed finish attempt so network retries stay idempotent.
  const writtenWalletIdsRef = useRef<Map<string, string>>(new Map());
  const holdingWalletIdRef = useRef<string | null>(null);
  const writtenRuleIdsRef = useRef<Map<string, string>>(new Map());
  const writtenBudgetCatIdsRef = useRef<Set<string>>(new Set());
  const writtenBudgetPeriodStartRef = useRef<string | null>(null);
  const createdSavingsWalletIdRef = useRef<string | null>(null);
  const createdEmergencyGoalIdRef = useRef<string | null>(null);

  const walletsQuery = useLiveQuery(
    async (): Promise<SetupWalletsQueryResult> => {
      try {
        const rows = await activeDb.wallets
          .where('household_id')
          .equals(household.id)
          .filter((w) => w.deleted_at === null)
          .toArray();
        return {
          status: 'ready',
          wallets: sortWallets(rows),
        };
      } catch {
        return { status: 'error' };
      }
    },
    [activeDb, household.id],
  );

  const walletsLoaded = walletsQuery !== undefined;
  const walletsLoadError = walletsQuery?.status === 'error';
  const existingWallets = useMemo(
    () =>
      walletsQuery?.status === 'ready'
        ? walletsQuery.wallets.filter(
            (w) => isDailyWallet(w) && !ownWalletIds.has(w.id),
          )
        : [],
    [walletsQuery, ownWalletIds],
  );

  useEffect(() => {
    if (prevStepRef.current !== step) {
      prevStepRef.current = step;
      const view = document.querySelector<HTMLElement>('.view');
      if (view) {
        view.scrollTop = 0;
      }
      stepTitleRef.current?.focus({ preventScroll: true });
    }
  }, [step]);

  useEffect(() => {
    const idx = pendingFocusWalletIdxRef.current;
    if (idx !== null) {
      pendingFocusWalletIdxRef.current = null;
      newWalletNameRefs.current[idx]?.focus();
    }
  }, [editedWallets]);

  const currentMeta = SETUP_STEPS[step];
  const isFixed = incomeKind === 'fixed';
  const parsedPayday = parsePaydayDay(paydayInput);
  const payEndHint =
    parsedPayday !== null && parsedPayday >= 29
      ? `Bulan yang tidak punya tanggal ${parsedPayday} memakai hari terakhirnya, misalnya 28 Februari.`
      : null;

  const activeNewWallets: WalletDraft[] =
    editedWallets !== null
      ? editedWallets
      : !walletsLoaded || walletsLoadError
        ? []
        : existingWallets.length > 0
          ? blankDrafts
          : defaultDrafts;

  const parsedSalaryForPlan = parseRupiah(salaryInput) ?? 0n;
  const plannedSaveShare =
    (parsedSalaryForPlan * BigInt(savePct) + 50n) / 100n;
  const selectedBillsSum = bills.reduce((acc, bill) => {
    if (!bill.on) {
      return acc;
    }
    const amt = parseRupiah(bill.amt);
    return amt && amt > 0n ? acc + amt : acc;
  }, 0n);
  const planRemaining =
    parsedSalaryForPlan - plannedSaveShare - selectedBillsSum;

  const showFact = isFixed && currentMeta.fact !== null;
  const displayedError =
    error || (step === 1 && walletsLoadError ? WALLETS_LOAD_ERROR : '');

  function validateStep(targetStep: number): boolean {
    if (targetStep === 0) {
      if (parsedPayday === null) {
        setError(
          isFixed
            ? 'Tanggal gajian harus angka 1 sampai 31.'
            : 'Tanggal mulai periode harus angka 1 sampai 31.',
        );
        paydayRef.current?.focus();
        return false;
      }
      const parsedSalary = parseRupiah(salaryInput);
      if (parsedSalary === null || parsedSalary <= 0n) {
        setError(
          isFixed
            ? 'Tulis gaji per bulan. Contoh: 8jt.'
            : 'Tulis penghasilan terkecil sebulan. Contoh: 4jt.',
        );
        salaryRef.current?.focus();
        return false;
      }
      return true;
    }

    if (targetStep === 1) {
      const hasAnyNamed =
        existingWallets.length > 0 ||
        activeNewWallets.some((w) => w.name.trim().length > 0);
      if (!hasAnyNamed) {
        setError('Isi minimal satu dompet.');
        newWalletNameRefs.current[0]?.focus();
        return false;
      }

      for (let i = 0; i < activeNewWallets.length; i += 1) {
        const row = activeNewWallets[i];
        const name = row.name.trim();
        const bal = row.bal.trim();

        if (!name && bal.length > 0) {
          setError('Ada saldo tanpa nama dompet.');
          newWalletNameRefs.current[i]?.focus();
          return false;
        }
        if (name.length > 60) {
          setError('Nama dompet maksimal 60 karakter.');
          newWalletNameRefs.current[i]?.focus();
          return false;
        }
        if (bal.length > 0) {
          const parsedBal = parseRupiah(bal);
          if (parsedBal === null || parsedBal < 0n) {
            setError('Saldo dompet belum terbaca. Contoh: 500rb.');
            newWalletBalRefs.current[i]?.focus();
            return false;
          }
        }
      }
      return true;
    }

    if (targetStep === 2) {
      for (let i = 0; i < bills.length; i += 1) {
        const bill = bills[i];
        if (!bill.on) {
          continue;
        }
        const parsedAmt = parseRupiah(bill.amt);
        if (parsedAmt === null || parsedAmt <= 0n) {
          setError(`Tulis jumlah ${bill.name}. Contoh: 300rb.`);
          billAmtRefs.current[i]?.focus();
          return false;
        }
        if (parsePaydayDay(bill.dom) === null) {
          setError(`Tanggal ${bill.name} harus angka 1 sampai 31.`);
          billDomRefs.current[i]?.focus();
          return false;
        }
      }
      return true;
    }

    if (targetStep === 3) {
      let total = 0n;
      let firstNonZeroIdx = -1;
      for (let i = 0; i < catPlans.length; i += 1) {
        const raw = catPlans[i].plan.trim();
        if (raw.length === 0) {
          continue;
        }
        const parsed = parseRupiah(raw);
        if (parsed === null || parsed < 0n) {
          setError('Rencana belanja belum terbaca. Contoh: 500rb.');
          catPlanRefs.current[i]?.focus();
          return false;
        }
        if (parsed > 0n && firstNonZeroIdx === -1) {
          firstNonZeroIdx = i;
        }
        total += parsed;
      }

      if (total <= 0n) {
        setError('Isi rencana minimal satu kategori.');
        catPlanRefs.current[0]?.focus();
        return false;
      }
      if (total > planRemaining) {
        setError(
          `Rencana ${formatRupiah(total)} melebihi sisa ${formatRupiah(planRemaining)}. Kurangi dulu.`,
        );
        catPlanRefs.current[firstNonZeroIdx >= 0 ? firstNonZeroIdx : 0]?.focus();
        return false;
      }
      return true;
    }

    if (targetStep === 4) {
      const rawSaved = savedInput.trim();
      if (rawSaved.length > 0) {
        const parsedSaved = parseRupiah(rawSaved);
        if (parsedSaved === null || parsedSaved < 0n) {
          setError('Jumlah tabungan belum terbaca. Contoh: 1jt.');
          savedRef.current?.focus();
          return false;
        }
      }
      return true;
    }

    return true;
  }

  function handleBack() {
    if (step === 0 || submitting) {
      return;
    }
    setError('');
    setStep((prev) => Math.max(0, prev - 1));
  }

  function handleAddWalletRow() {
    const nextIdx = activeNewWallets.length;
    pendingFocusWalletIdxRef.current = nextIdx;
    setError('');
    setEditedWallets([...activeNewWallets, makeWalletDraft()]);
  }

  function handleStepPct(delta: number) {
    const next = Math.max(MIN_SAVE_PCT, Math.min(MAX_SAVE_PCT, savePct + delta));
    setSavePct(next);
    if (next <= MIN_SAVE_PCT) {
      plusBtnRef.current?.focus();
    } else if (next >= MAX_SAVE_PCT) {
      minusBtnRef.current?.focus();
    }
  }

  async function resolveUserId(
    client: HouseholdSupabaseClient,
  ): Promise<string> {
    if (currentUserId) {
      return currentUserId;
    }
    const active = activeMembers(household.members);
    const adminMember = active.find((m) => m.role === 'admin');
    if (adminMember?.userId) {
      return adminMember.userId;
    }
    if (active[0]?.userId) {
      return active[0].userId;
    }
    const sessionRes = await client.auth.getSession();
    return sessionRes.data.session?.user.id ?? '';
  }

  async function finishSetup() {
    if (submitting || submittingRef.current) {
      return;
    }

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setError(OFFLINE_FINISH_ERROR);
      return;
    }

    const payday = parsePaydayDay(paydayInput);
    const parsedSalary = parseRupiah(salaryInput);
    if (payday === null || parsedSalary === null || parsedSalary <= 0n) {
      setStep(0);
      validateStep(0);
      return;
    }

    submittingRef.current = true;
    setSubmitting(true);
    setError('');

    try {
      const draftsToCommit = activeNewWallets;
      setEditedWallets((prev) => prev ?? draftsToCommit);

      const client = clientProp ?? getSupabase();
      const userId = await resolveUserId(client);
      const active = activeMembers(household.members);
      const adminMember =
        active.find((m) => m.userId === userId) ??
        active.find((m) => m.role === 'admin');
      const adminName = adminMember?.displayName.trim() || 'Kamu';

      // 1. Wallets + default categories
      const currentWallets = await activeDb.wallets
        .filter((w) => w.household_id === household.id && w.deleted_at === null)
        .toArray();
      let nextSortOrder =
        currentWallets.reduce((max, row) => Math.max(max, row.sort_order), -1) +
        1;
      let localWrites = 0;

      for (const draft of draftsToCommit) {
        const name = draft.name.trim();
        const existingId = writtenWalletIdsRef.current.get(draft.key);

        if (!name) {
          if (existingId) {
            if (currentWallets.some((w) => w.id === existingId)) {
              await softDelete(activeDb, 'wallets', existingId);
              localWrites += 1;
            }
            writtenWalletIdsRef.current.delete(draft.key);
          }
          continue;
        }
        const openingBalance = (
          draft.bal.trim().length > 0 ? (parseRupiah(draft.bal) ?? 0n) : 0n
        ).toString();
        const kind = inferWalletKind(name);

        if (existingId) {
          const prevRow = currentWallets.find((w) => w.id === existingId);
          if (
            prevRow &&
            prevRow.name === name &&
            prevRow.opening_balance === openingBalance &&
            prevRow.kind === kind
          ) {
            continue;
          }
          await writeLocal(activeDb, 'wallets', {
            id: existingId,
            household_id: household.id,
            name,
            kind,
            owner_user_id: prevRow?.owner_user_id ?? null,
            currency: prevRow?.currency ?? 'IDR',
            opening_balance: openingBalance,
            reconciled_on: prevRow?.reconciled_on ?? null,
            sort_order: prevRow?.sort_order ?? nextSortOrder,
            deleted_at: null,
            created_at: prevRow?.created_at ?? new Date().toISOString(),
          });
          localWrites += 1;
          continue;
        }

        const newId = crypto.randomUUID();
        writtenWalletIdsRef.current.set(draft.key, newId);
        setOwnWalletIds((prev) => {
          const next = new Set(prev);
          next.add(newId);
          return next;
        });
        await writeLocal(activeDb, 'wallets', {
          id: newId,
          household_id: household.id,
          name,
          kind,
          owner_user_id: null,
          currency: 'IDR',
          opening_balance: openingBalance,
          reconciled_on: null,
          sort_order: nextSortOrder,
          deleted_at: null,
          created_at: new Date().toISOString(),
        });
        nextSortOrder += 1;
        localWrites += 1;
      }

      if (incomeKind === 'irregular') {
        const hasHolding =
          holdingWalletIdRef.current !== null ||
          currentWallets.some((w) => w.kind === 'holding');
        if (!hasHolding) {
          const holdingId = crypto.randomUUID();
          const holdingName = `Penampung ${adminName}`.slice(0, 60);
          holdingWalletIdRef.current = holdingId;
          setOwnWalletIds((prev) => {
            const next = new Set(prev);
            next.add(holdingId);
            return next;
          });
          await writeLocal(activeDb, 'wallets', {
            id: holdingId,
            household_id: household.id,
            name: holdingName,
            kind: 'holding',
            owner_user_id: userId || null,
            currency: 'IDR',
            opening_balance: '0',
            reconciled_on: null,
            sort_order: nextSortOrder,
            deleted_at: null,
            created_at: new Date().toISOString(),
          });
          localWrites += 1;
        }
      } else if (holdingWalletIdRef.current !== null) {
        if (currentWallets.some((w) => w.id === holdingWalletIdRef.current)) {
          await softDelete(activeDb, 'wallets', holdingWalletIdRef.current);
          localWrites += 1;
        }
        holdingWalletIdRef.current = null;
      }

      const currentCategories = await activeDb.categories
        .filter((c) => c.household_id === household.id)
        .toArray();
      await seedCategories(activeDb, household.id, currentCategories);

      // 2. Selected bills -> recurring_rules (wallet = first daily wallet)
      const activeWalletsAfterStep1 = sortWallets(
        await activeDb.wallets
          .where('household_id')
          .equals(household.id)
          .filter((w) => w.deleted_at === null)
          .toArray(),
      );
      const firstDailyWallet = activeWalletsAfterStep1.find(isDailyWallet);
      const firstDailyWalletId = firstDailyWallet?.id ?? null;

      for (const bill of bills) {
        const existingRuleId = writtenRuleIdsRef.current.get(bill.name);
        if (bill.on) {
          const parsedAmt = parseRupiah(bill.amt);
          const parsedDom = parsePaydayDay(bill.dom);
          if (parsedAmt !== null && parsedAmt > 0n && parsedDom !== null) {
            const savedRule = await saveRule(activeDb, household.id, {
              id: existingRuleId,
              name: bill.name,
              amount: parsedAmt,
              dayOfMonth: parsedDom,
              walletId: firstDailyWalletId,
              isSubscription: bill.name === 'Langganan',
              remainingCount: null,
            });
            writtenRuleIdsRef.current.set(bill.name, savedRule.id);
          }
        } else if (existingRuleId) {
          await deleteRule(activeDb, existingRuleId);
          writtenRuleIdsRef.current.delete(bill.name);
        }
      }

      // 3. Category plans -> budgets for the first period
      const firstPeriod = periodFor(payday, todayIn(household.timezone));
      const allActiveCats = await activeDb.categories
        .where('household_id')
        .equals(household.id)
        .filter((c) => c.deleted_at === null && c.kind === 'expense')
        .toArray();
      const expenseCatByName = new Map(
        allActiveCats.map((c) => [normalizeCategoryName(c.name), c]),
      );

      if (
        writtenBudgetPeriodStartRef.current !== null &&
        writtenBudgetPeriodStartRef.current !== firstPeriod.start &&
        writtenBudgetCatIdsRef.current.size > 0
      ) {
        const prevStart = writtenBudgetPeriodStartRef.current;
        const staleBudgets = await activeDb.budgets
          .where('household_id')
          .equals(household.id)
          .filter(
            (b) =>
              b.deleted_at === null &&
              b.period_start === prevStart &&
              writtenBudgetCatIdsRef.current.has(b.category_id),
          )
          .toArray();
        for (const stale of staleBudgets) {
          await softDelete(activeDb, 'budgets', stale.id);
          localWrites += 1;
        }
        writtenBudgetCatIdsRef.current.clear();
      }

      for (const catDraft of catPlans) {
        const matchedCat = expenseCatByName.get(
          normalizeCategoryName(catDraft.name),
        );
        if (!matchedCat) {
          continue;
        }
        const parsedPlan =
          catDraft.plan.trim().length > 0
            ? (parseRupiah(catDraft.plan) ?? 0n)
            : 0n;
        if (parsedPlan > 0n) {
          await setBudget(
            activeDb,
            household.id,
            matchedCat.id,
            firstPeriod,
            parsedPlan,
          );
          writtenBudgetCatIdsRef.current.add(matchedCat.id);
        } else if (writtenBudgetCatIdsRef.current.has(matchedCat.id)) {
          const staleRows = await activeDb.budgets
            .where('household_id')
            .equals(household.id)
            .filter(
              (b) =>
                b.deleted_at === null &&
                b.category_id === matchedCat.id &&
                b.period_start === firstPeriod.start,
            )
            .toArray();
          for (const stale of staleRows) {
            await softDelete(activeDb, 'budgets', stale.id);
            localWrites += 1;
          }
          writtenBudgetCatIdsRef.current.delete(matchedCat.id);
        }
      }
      writtenBudgetPeriodStartRef.current = firstPeriod.start;

      // 4. Savings wallet + emergency goal
      const monthlyContribution =
        (parsedSalary * BigInt(savePct) + 50n) / 100n;
      const openingAmount =
        savedInput.trim().length > 0 ? (parseRupiah(savedInput) ?? 0n) : 0n;

      const preSavingsWallet = await activeDb.wallets
        .where('household_id')
        .equals(household.id)
        .filter((w) => w.deleted_at === null && w.kind === 'savings')
        .first();
      const preEmergencyGoal = await activeDb.goals
        .where('household_id')
        .equals(household.id)
        .filter((g) => g.deleted_at === null && g.kind === 'emergency')
        .first();

      const ensured = await ensureSavings(activeDb, household.id, {
        monthlyContribution,
        openingAmount,
      });

      if (!preSavingsWallet) {
        createdSavingsWalletIdRef.current = ensured.wallet.id;
        setOwnWalletIds((prev) => {
          const next = new Set(prev);
          next.add(ensured.wallet.id);
          return next;
        });
      } else if (
        createdSavingsWalletIdRef.current === ensured.wallet.id &&
        ensured.wallet.opening_balance !== openingAmount.toString()
      ) {
        await writeLocal(activeDb, 'wallets', {
          ...ensured.wallet,
          opening_balance: openingAmount.toString(),
        });
        localWrites += 1;
      }

      if (!preEmergencyGoal) {
        createdEmergencyGoalIdRef.current = ensured.emergency.id;
      } else if (
        createdEmergencyGoalIdRef.current === ensured.emergency.id &&
        (ensured.emergency.opening_amount !== openingAmount.toString() ||
          ensured.emergency.monthly_contribution !==
            monthlyContribution.toString())
      ) {
        await writeLocal(activeDb, 'goals', {
          ...ensured.emergency,
          opening_amount: openingAmount.toString(),
          monthly_contribution: monthlyContribution.toString(),
        });
        localWrites += 1;
      }

      if (localWrites > 0) {
        notifySyncWrite();
      }

      // 5. Member income (fixed -> expectedIncome, irregular -> monthlyAllowance)
      await setMemberIncome(
        client,
        {
          householdId: household.id,
          userId,
          incomeKind,
          monthlyAllowance: incomeKind === 'irregular' ? parsedSalary : null,
          expectedIncome: incomeKind === 'fixed' ? parsedSalary : null,
        },
        activeDb,
      );

      // 6. Mark setup complete last so any prior failure keeps the user on Setup.
      const periodMode = incomeKind === 'fixed' ? 'payday' : 'start_day';
      await updateHouseholdSetup(
        client,
        household.id,
        {
          payday,
          settings: {
            setupDone: true,
            savePct,
            periodMode,
          },
        },
        activeDb,
      );

      say('Penyiapan selesai. Catat setiap uang keluar mulai hari ini.');
      await onCompleted?.();
    } catch (err) {
      const raw = extractErrorMessage(err);
      if (
        (typeof navigator !== 'undefined' && navigator.onLine === false) ||
        isNetworkError(err, raw)
      ) {
        setError(OFFLINE_FINISH_ERROR);
      } else {
        setError('Penyiapan awal gagal disimpan. Coba lagi beberapa saat lagi.');
      }
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting || submittingRef.current) {
      return;
    }
    if (step === 1 && (!walletsLoaded || walletsLoadError)) {
      return;
    }
    setError('');

    if (!validateStep(step)) {
      return;
    }

    if (step < SETUP_STEPS.length - 1) {
      setStep(step + 1);
      return;
    }

    void finishSetup();
  }

  return (
    <>
      <Hero
        title="Penyiapan awal"
        sync={
          <span className="sync">{`Langkah ${step + 1} dari ${SETUP_STEPS.length}`}</span>
        }
      >
        <h2
          ref={stepTitleRef}
          tabIndex={-1}
          className="headline md screen-title"
        >
          {currentMeta.title}
        </h2>
        <p className="lead">{currentMeta.lead}</p>
        <div className="steps" aria-hidden="true">
          {SETUP_STEPS.map((item, idx) => (
            <i key={item.title} className={idx <= step ? 'done' : undefined} />
          ))}
        </div>
      </Hero>

      <div className="pad">
        {showFact && currentMeta.fact ? (
          <aside className="fact section" aria-labelledby="factT">
            <p className="fact-t" id="factT">
              {currentMeta.fact[0]}
            </p>
            <p className="plain">{currentMeta.fact[1]}</p>
            <p className="fact-s">Sumber: {currentMeta.fact[2]}</p>
          </aside>
        ) : null}

        <form
          id="suform"
          className="section"
          noValidate
          onSubmit={handleSubmit}
        >
          {step === 0 ? (
            <>
              <p className="flabel" id="su-modeL">
                Penghasilanmu
              </p>
              <div style={{ marginBottom: '1rem' }}>
                <SegmentedControl
                  labelledBy="su-modeL"
                  options={[
                    { value: 'fixed', label: 'Gaji tetap' },
                    { value: 'irregular', label: 'Tidak tentu' },
                  ]}
                  value={incomeKind}
                  onChange={(next) => {
                    setIncomeKind(next);
                    setError('');
                  }}
                />
              </div>
              {!isFixed ? (
                <p className="plain meta" style={{ margin: '-.25rem 0 1rem' }}>
                  Untuk pekerja lepas, usaha sendiri, atau penghasilan yang
                  berubah tiap bulan.
                </p>
              ) : null}

              <div className="field">
                <label htmlFor="su-pay">
                  {isFixed ? 'Tanggal gajian' : 'Periode mulai setiap tanggal'}
                </label>
                <input
                  ref={paydayRef}
                  id="su-pay"
                  inputMode="numeric"
                  value={paydayInput}
                  onChange={(event) => {
                    setPaydayInput(event.target.value);
                    if (error) setError('');
                  }}
                  aria-describedby={
                    payEndHint ? 'su-payH su-payEnd' : 'su-payH'
                  }
                />
                <p className="hint" id="su-payH">
                  {isFixed
                    ? 'Angka 1 sampai 31. Kalau gaji masuk lebih awal karena hari libur, catat saja saat masuk. Periode baru dimulai hari itu.'
                    : 'Biasanya tanggal 1.'}
                </p>
                {payEndHint ? (
                  <p className="hint" id="su-payEnd">
                    {payEndHint}
                  </p>
                ) : null}
              </div>

              <AmountField
                id="su-sal"
                label={
                  isFixed
                    ? 'Gaji per bulan'
                    : 'Penghasilan terkecil sebulan, 6 bulan terakhir'
                }
                value={salaryInput}
                onChange={(next) => {
                  setSalaryInput(next);
                  if (error) setError('');
                }}
                placeholder={isFixed ? '8jt' : '4jt'}
                hint={
                  isFixed
                    ? undefined
                    : 'Rencana dibuat dari bulan tersepi supaya tetap cukup saat sepi. Semua uang masuk ditampung dulu di Penampung, lalu jumlah ini diambil setiap awal periode.'
                }
                inputRef={salaryRef}
              />
            </>
          ) : null}

          {step === 1 ? (
            <>
              {!walletsLoaded ? (
                <p className="plain meta">Memuat dompet...</p>
              ) : walletsLoadError ? null : (
                <>
                  {existingWallets.map((wallet, idx) => (
                    <div key={wallet.id} className="two-col">
                      <div className="field">
                        <label htmlFor={`su-ex-n-${idx}`}>
                          {`Nama dompet ${idx + 1}`}
                        </label>
                        <input
                          id={`su-ex-n-${idx}`}
                          value={wallet.name}
                          readOnly
                        />
                      </div>
                      <div className="field">
                        <label htmlFor={`su-ex-b-${idx}`}>Saldo hari ini</label>
                        <input
                          id={`su-ex-b-${idx}`}
                          className="num"
                          value={formatRupiah(toAmount(wallet.opening_balance))}
                          readOnly
                        />
                      </div>
                    </div>
                  ))}
                  {activeNewWallets.map((draft, idx) => {
                    const displayNumber = existingWallets.length + idx + 1;
                    return (
                      <div key={draft.key} className="two-col">
                        <div className="field">
                          <label htmlFor={`su-an-${idx}`}>
                            {`Nama dompet ${displayNumber}`}
                          </label>
                          <input
                            ref={(el) => {
                              newWalletNameRefs.current[idx] = el;
                            }}
                            id={`su-an-${idx}`}
                            value={draft.name}
                            autoComplete="off"
                            onChange={(event) => {
                              const nextVal = event.target.value;
                              setEditedWallets((prev) =>
                                (prev ?? activeNewWallets).map((item, i) =>
                                  i === idx ? { ...item, name: nextVal } : item,
                                ),
                              );
                              if (error) setError('');
                            }}
                          />
                        </div>
                        <div className="field">
                          <label htmlFor={`su-ab-${idx}`}>Saldo hari ini</label>
                          <input
                            ref={(el) => {
                              newWalletBalRefs.current[idx] = el;
                            }}
                            id={`su-ab-${idx}`}
                            className="num"
                            inputMode="decimal"
                            autoComplete="off"
                            placeholder="500rb"
                            value={draft.bal}
                            onChange={(event) => {
                              const nextVal = event.target.value;
                              setEditedWallets((prev) =>
                                (prev ?? activeNewWallets).map((item, i) =>
                                  i === idx ? { ...item, bal: nextVal } : item,
                                ),
                              );
                              if (error) setError('');
                            }}
                          />
                        </div>
                      </div>
                    );
                  })}
                  <button
                    type="button"
                    className="secondary"
                    onClick={handleAddWalletRow}
                  >
                    Tambah dompet
                  </button>
                </>
              )}
            </>
          ) : null}

          {step === 2 ? (
            <>
              <fieldset className="chips" id="su-bills">
                <legend>Pilih yang kamu punya</legend>
                {bills.map((bill, idx) => (
                  <button
                    key={bill.name}
                    type="button"
                    className="chip"
                    aria-pressed={bill.on}
                    onClick={() => {
                      setBills((prev) =>
                        prev.map((item, i) =>
                          i === idx ? { ...item, on: !item.on } : item,
                        ),
                      );
                      if (error) setError('');
                    }}
                  >
                    {bill.name}
                  </button>
                ))}
              </fieldset>
              {bills.map((bill, idx) =>
                bill.on ? (
                  <div key={bill.name} className="two-col">
                    <div className="field">
                      <label htmlFor={`su-ba${idx}`}>
                        {`${bill.name}, jumlah`}
                      </label>
                      <input
                        ref={(el) => {
                          billAmtRefs.current[idx] = el;
                        }}
                        id={`su-ba${idx}`}
                        className="num"
                        inputMode="decimal"
                        autoComplete="off"
                        placeholder="300rb"
                        value={bill.amt}
                        onChange={(event) => {
                          const nextVal = event.target.value;
                          setBills((prev) =>
                            prev.map((item, i) =>
                              i === idx ? { ...item, amt: nextVal } : item,
                            ),
                          );
                          if (error) setError('');
                        }}
                      />
                    </div>
                    <div className="field">
                      <label htmlFor={`su-bd${idx}`}>Tanggal</label>
                      <input
                        ref={(el) => {
                          billDomRefs.current[idx] = el;
                        }}
                        id={`su-bd${idx}`}
                        inputMode="numeric"
                        value={bill.dom}
                        onChange={(event) => {
                          const nextVal = event.target.value;
                          setBills((prev) =>
                            prev.map((item, i) =>
                              i === idx ? { ...item, dom: nextVal } : item,
                            ),
                          );
                          if (error) setError('');
                        }}
                      />
                    </div>
                  </div>
                ) : null,
              )}
              {!bills.some((b) => b.on) ? (
                <p className="plain meta">
                  <button
                    type="button"
                    className="linkbtn"
                    onClick={() => {
                      setError('');
                      setStep(3);
                    }}
                  >
                    Tidak ada tagihan? Lewati langkah ini.
                  </button>
                </p>
              ) : null}
            </>
          ) : null}

          {step === 3 ? (
            <>
              <p className="plain num" id="su-left">
                {`Setelah tabungan ${savePct}% dan tagihan, tersisa `}
                <strong>{formatRupiah(planRemaining)}</strong>
                {' untuk dibagi.'}
              </p>
              {catPlans.map((cat, idx) => (
                <div
                  key={cat.name}
                  className="field"
                  style={{ marginTop: '.75rem' }}
                >
                  <label htmlFor={`su-c${idx}`}>{cat.name}</label>
                  <input
                    ref={(el) => {
                      catPlanRefs.current[idx] = el;
                    }}
                    id={`su-c${idx}`}
                    className="num"
                    inputMode="decimal"
                    autoComplete="off"
                    placeholder="0"
                    value={cat.plan}
                    onChange={(event) => {
                      const nextVal = event.target.value;
                      setCatPlans((prev) =>
                        prev.map((item, i) =>
                          i === idx ? { ...item, plan: nextVal } : item,
                        ),
                      );
                      if (error) setError('');
                    }}
                  />
                </div>
              ))}
            </>
          ) : null}

          {step === 4 ? (
            <>
              <div className="row num">
                <span className="lft full">
                  <span className="name" id="su-pctL">
                    Porsi dari uang masuk rutin
                  </span>
                  <span className="meta">
                    Disarankan 20%. Disisihkan otomatis setiap uang masuk dicatat.
                  </span>
                </span>
                <span
                  className="full stepper"
                  role="group"
                  aria-labelledby="su-pctL"
                >
                  <button
                    ref={minusBtnRef}
                    type="button"
                    aria-label="Kurangi porsi 5%"
                    disabled={savePct <= MIN_SAVE_PCT || submitting}
                    onClick={() => handleStepPct(-5)}
                  >
                    −
                  </button>
                  <output aria-live="polite">{savePct}%</output>
                  <button
                    ref={plusBtnRef}
                    type="button"
                    aria-label="Tambah porsi 5%"
                    disabled={savePct >= MAX_SAVE_PCT || submitting}
                    onClick={() => handleStepPct(5)}
                  >
                    +
                  </button>
                </span>
              </div>
              <div className="field" style={{ marginTop: '1rem' }}>
                <label htmlFor="su-sav">Tabungan yang sudah ada</label>
                <input
                  ref={savedRef}
                  id="su-sav"
                  className="num"
                  inputMode="decimal"
                  autoComplete="off"
                  placeholder="0"
                  value={savedInput}
                  aria-describedby="su-savH"
                  onChange={(event) => {
                    setSavedInput(event.target.value);
                    if (error) setError('');
                  }}
                />
                <p className="hint" id="su-savH">
                  Masuk ke tujuan Dana darurat. Tujuan lain bisa ditambah nanti.
                </p>
              </div>
            </>
          ) : null}

          <p
            className="err"
            id="su-err"
            role={displayedError ? 'alert' : undefined}
          >
            {displayedError}
          </p>

          <div
            className="sheet-act"
            style={{
              marginTop: '1rem',
              ...(step === 0 ? { gridTemplateColumns: '1fr' } : {}),
            }}
          >
            {step > 0 ? (
              <button
                type="button"
                className="secondary"
                disabled={submitting}
                onClick={handleBack}
              >
                Kembali
              </button>
            ) : null}
            <button
              type="submit"
              className="primary"
              disabled={submitting || (step === 1 && (!walletsLoaded || walletsLoadError))}
            >
              {step === SETUP_STEPS.length - 1 ? 'Mulai pakai Pairwise' : 'Lanjut'}
            </button>
          </div>
        </form>
      </div>
    </>
  );
}
