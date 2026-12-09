import { useId, useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { useNavigation } from '../app/navigation';
import { getAppDatabase } from '../auth/session';
import type { AppDatabase, OutboxEntry } from '../db/database';
import { activeMembers, type Household } from '../household/household';
import {
  dayName,
  formatDateShort,
  formatTime,
  todayIn,
  type LocalDate,
} from '../lib/dates';
import {
  describeTx,
  inPeriod,
  matchesFilter,
  spentInPeriod,
  type TxContext,
  type TxFilter,
  type TxView,
} from '../lib/ledger';
import { formatRupiah } from '../lib/money';
import {
  resolvePeriod,
  resolvePreviousPeriod,
  type Period,
} from '../lib/period';
import { isTxEdited } from '../lib/recent';
import { TxInfoSheet } from '../sheets/TxInfoSheet';
import {
  toAmount,
  type CategoryRow,
  type TransactionRow,
  type WalletRow,
} from '../sync/tables';
import { Card, Hero, Notice, Row, useSheet } from '../ui/primitives';

export type HistoryProps = {
  household: Household;
  currentUserId: string;
  walletId?: string;
  db?: AppDatabase;
  today?: LocalDate;
};

type HistoryQueryResult =
  | {
      status: 'ready';
      wallets: WalletRow[];
      categories: CategoryRow[];
      transactions: TransactionRow[];
      outbox: OutboxEntry[];
      closes: LocalDate[];
    }
  | { status: 'error' };

type TypeChipOption = {
  value: TxFilter['type'];
  label: string;
};

const TYPE_OPTIONS: ReadonlyArray<TypeChipOption> = [
  { value: 'all', label: 'Semua' },
  { value: 'out', label: 'Keluar' },
  { value: 'in', label: 'Masuk' },
  { value: 'move', label: 'Pindah' },
];

function safeFormatTime(iso: string, timeZone: string): string | null {
  try {
    return formatTime(iso, timeZone);
  } catch {
    return null;
  }
}

function compareTxDesc(a: TransactionRow, b: TransactionRow): number {
  return (
    b.occurred_on.localeCompare(a.occurred_on) ||
    b.created_at.localeCompare(a.created_at) ||
    b.hlc.localeCompare(a.hlc) ||
    b.id.localeCompare(a.id)
  );
}

function resolvePartnerName(
  household: Household,
  currentUserId: string,
): string {
  const isAdmin = household.role === 'admin';
  const currentMembers = activeMembers(household.members);
  const otherMember = currentMembers.find(
    (m) => m.userId !== currentUserId && m.displayName.trim().length > 0,
  );
  const adminMember = currentMembers.find(
    (m) => m.role === 'admin' && m.displayName.trim().length > 0,
  );
  return isAdmin
    ? otherMember?.displayName.trim() || 'pasangan'
    : adminMember?.displayName.trim() ||
        otherMember?.displayName.trim() ||
        'pasangan';
}

type TxItem = {
  tx: TransactionRow;
  view: TxView;
};

type DayGroup = {
  day: LocalDate;
  items: TxItem[];
};

function groupByDay(items: TxItem[]): DayGroup[] {
  const groups: DayGroup[] = [];
  for (const item of items) {
    const last = groups[groups.length - 1];
    if (last && last.day === item.tx.occurred_on) {
      last.items.push(item);
    } else {
      groups.push({ day: item.tx.occurred_on, items: [item] });
    }
  }
  return groups;
}

export function History({
  household,
  currentUserId,
  walletId,
  db,
  today,
}: HistoryProps) {
  const activeDb = db ?? getAppDatabase();
  const { params, back, push } = useNavigation();
  const { openSheet, closeSheet } = useSheet();
  const searchId = useId();
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const propWalletId = walletId ?? params.walletId ?? null;
  const [prevPropWalletId, setPrevPropWalletId] = useState<string | null>(
    propWalletId,
  );
  const [walletFilterId, setWalletFilterId] = useState<string | null>(
    propWalletId,
  );
  if (propWalletId !== prevPropWalletId) {
    setPrevPropWalletId(propWalletId);
    setWalletFilterId(propWalletId);
  }

  const [query, setQuery] = useState('');
  const [typeFilter, setTypeFilter] = useState<TxFilter['type']>('all');
  const [periodCount, setPeriodCount] = useState(1);

  const queryResult = useLiveQuery(
    async (): Promise<HistoryQueryResult> => {
      try {
        const [wallets, categories, transactions, outbox, periodCloses] =
          await Promise.all([
            activeDb.wallets
              .where('household_id')
              .equals(household.id)
              .toArray(),
            activeDb.categories
              .where('household_id')
              .equals(household.id)
              .toArray(),
            activeDb.transactions
              .where('household_id')
              .equals(household.id)
              .filter((t) => t.deleted_at === null)
              .toArray(),
            activeDb.outbox.toArray(),
            activeDb.period_closes
              .where('household_id')
              .equals(household.id)
              .filter((pc) => pc.deleted_at === null)
              .toArray(),
          ]);
        return {
          status: 'ready',
          wallets,
          categories,
          transactions,
          outbox,
          closes: periodCloses.map((pc) => pc.period_start),
        };
      } catch {
        return { status: 'error' };
      }
    },
    [activeDb, household.id],
  );

  const isLoading = queryResult === undefined;
  const isReady = queryResult?.status === 'ready';
  const isError = queryResult?.status === 'error';

  const closes = useMemo(
    () => (isReady ? queryResult.closes : []),
    [isReady, queryResult],
  );
  const currentToday = today ?? todayIn(household.timezone);
  const currentPeriod = useMemo(
    () => resolvePeriod(household.payday, closes, currentToday),
    [household.payday, closes, currentToday],
  );
  const loadedPeriods = useMemo(() => {
    const periods: Period[] = [currentPeriod];
    for (let i = 1; i < periodCount; i += 1) {
      periods.push(
        resolvePreviousPeriod(
          household.payday,
          closes,
          periods[periods.length - 1],
        ),
      );
    }
    return periods;
  }, [currentPeriod, periodCount, household.payday, closes]);

  const wallets = useMemo(
    () => (isReady ? queryResult.wallets : []),
    [isReady, queryResult],
  );
  const categories = useMemo(
    () => (isReady ? queryResult.categories : []),
    [isReady, queryResult],
  );
  const transactions = useMemo(
    () => (isReady ? queryResult.transactions : []),
    [isReady, queryResult],
  );
  const outbox = useMemo(
    () => (isReady ? queryResult.outbox : []),
    [isReady, queryResult],
  );

  const walletMap = useMemo(
    () => new Map(wallets.map((w) => [w.id, w])),
    [wallets],
  );
  const categoryMap = useMemo(
    () => new Map(categories.map((c) => [c.id, c])),
    [categories],
  );
  const memberMap = useMemo(
    () => new Map(household.members.map((m) => [m.userId, m.displayName])),
    [household.members],
  );
  const txContext = useMemo<TxContext>(
    () => ({
      wallets: walletMap,
      categories: categoryMap,
      members: memberMap,
      meId: currentUserId,
    }),
    [walletMap, categoryMap, memberMap, currentUserId],
  );

  const unsentTxIds = useMemo(
    () =>
      new Set(
        outbox
          .filter((entry) => entry.table === 'transactions')
          .map((entry) => entry.rowId),
      ),
    [outbox],
  );

  const currentPeriodSpent = useMemo(
    () => spentInPeriod(transactions, currentPeriod),
    [transactions, currentPeriod],
  );
  const currentPeriodExpenseCount = useMemo(
    () =>
      transactions.filter(
        (tx) => tx.kind === 'expense' && inPeriod(tx, currentPeriod),
      ).length,
    [transactions, currentPeriod],
  );

  const partnerName = resolvePartnerName(household, currentUserId);
  const activeWallet = walletFilterId
    ? walletMap.get(walletFilterId)
    : undefined;
  const activeWalletName =
    activeWallet && activeWallet.deleted_at === null ? activeWallet.name : null;

  const trimmedQuery = query.trim();
  const filter = useMemo<TxFilter>(
    () => ({
      q: trimmedQuery,
      type: typeFilter,
      walletId: walletFilterId,
    }),
    [trimmedQuery, typeFilter, walletFilterId],
  );
  const hasActiveFilter =
    filter.q.length > 0 || filter.type !== 'all' || filter.walletId !== null;

  const periodSections = useMemo(() => {
    return loadedPeriods.map((period) => {
      const inThisPeriod = transactions.filter((tx) => inPeriod(tx, period));
      const matching = [...inThisPeriod]
        .sort(compareTxDesc)
        .map((tx) => ({ tx, view: describeTx(tx, txContext) }))
        .filter(({ tx, view }) => matchesFilter(tx, view, filter));

      return {
        period,
        totalCount: inThisPeriod.length,
        dayGroups: groupByDay(matching),
      };
    });
  }, [loadedPeriods, transactions, txContext, filter]);

  const loadedTxCount = periodSections.reduce(
    (sum, section) => sum + section.totalCount,
    0,
  );
  const filteredTxCount = periodSections.reduce(
    (sum, section) =>
      sum +
      section.dayGroups.reduce((daySum, group) => daySum + group.items.length, 0),
    0,
  );
  const tagQuery = trimmedQuery.startsWith('#')
    ? trimmedQuery.slice(1).replace(/^#+/, '').toLowerCase()
    : '';
  const tagSummaryTotal = useMemo(() => {
    if (!tagQuery || filteredTxCount === 0) {
      return 0n;
    }
    let total = 0n;
    for (const section of periodSections) {
      for (const group of section.dayGroups) {
        for (const { tx } of group.items) {
          if (tx.kind === 'expense') {
            total += toAmount(tx.amount);
          }
        }
      }
    }
    return total;
  }, [tagQuery, filteredTxCount, periodSections]);

  function handleClearFilter() {
    setQuery('');
    setTypeFilter('all');
    setWalletFilterId(null);
    searchInputRef.current?.focus();
  }

  return (
    <>
      <Hero
        title="Riwayat"
        back
        onBack={back}
        onSettings={() => push('settings')}
      >
        <p className="headline md num">
          {isReady
            ? `Uang keluar ${formatRupiah(currentPeriodSpent)}`
            : 'Uang keluar …'}
        </p>
        <p className="lead num">
          {isReady
            ? `dari ${currentPeriodExpenseCount} catatan, ${formatDateShort(currentPeriod.start)} sampai hari ini.`
            : `dari … catatan, ${formatDateShort(currentPeriod.start)} sampai hari ini.`}
        </p>
      </Hero>

      <div className="pad">
        <div className="section">
          <label className="vh" htmlFor={searchId}>
            Cari catatan
          </label>
          <input
            ref={searchInputRef}
            id={searchId}
            className="search"
            type="search"
            autoComplete="off"
            placeholder={`Cari: sayur, bensin, ${partnerName}`}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </div>

        <div className="section" style={{ marginTop: '.75rem' }}>
          <div
            className="chips"
            role="group"
            aria-label="Saring jenis catatan"
            style={{ margin: 0 }}
          >
            {TYPE_OPTIONS.map((option) => (
              <button
                key={option.value}
                type="button"
                className="chip"
                aria-pressed={typeFilter === option.value}
                onClick={() => setTypeFilter(option.value)}
              >
                {option.label}
              </button>
            ))}
            {activeWalletName ? (
              <button
                type="button"
                className="chip x"
                aria-label={`Hapus saringan dompet ${activeWalletName}`}
                onClick={() => {
                  setWalletFilterId(null);
                  searchInputRef.current?.focus();
                }}
              >
                {`${activeWalletName} ✕`}
              </button>
            ) : null}
          </div>
        </div>

        <h2 className="vh">Daftar catatan</h2>

        {isError ? (
          <Notice tone="red" title="Gagal memuat catatan">
            Data di perangkat belum bisa dibaca. Muat ulang aplikasi lalu coba
            lagi.
          </Notice>
        ) : isLoading ? (
          <p className="empty">Memuat catatan...</p>
        ) : (
          <>
            {filteredTxCount === 0 ? (
              loadedTxCount === 0 && !hasActiveFilter ? (
                <p className="empty">
                  Belum ada catatan di periode ini. Tekan Catat setiap kali uang
                  keluar atau masuk.
                </p>
              ) : (
                <>
                  <p className="empty">
                    {`Tidak ada catatan yang cocok${trimmedQuery ? ` dengan "${trimmedQuery}"` : ''}. Coba kata lain atau hapus saringan.`}
                  </p>
                  <button
                    type="button"
                    className="secondary"
                    onClick={handleClearFilter}
                  >
                    Hapus saringan
                  </button>
                </>
              )
            ) : (
              <>
                {tagQuery ? (
                  <Card padded className="tagsum">
                    <p className="big num">{formatRupiah(tagSummaryTotal)}</p>
                    <p className="plain meta">
                      {`Total label #${tagQuery} dari ${filteredTxCount} catatan, semua kategori.`}
                    </p>
                  </Card>
                ) : null}
                {periodSections.map((section, periodIndex) => (
                <div key={section.period.start}>
                  {periodIndex > 0 ? (
                    <h2 className="sh" style={{ marginTop: '1.5rem' }}>
                      {`${formatDateShort(section.period.start)} sampai ${formatDateShort(section.period.end)}`}
                    </h2>
                  ) : null}

                  {section.dayGroups.length > 0 ? (
                    section.dayGroups.map((group) => (
                      <div key={group.day}>
                        <h3 className="daylbl">
                          {`${dayName(group.day)}, ${formatDateShort(group.day)}`}
                        </h3>
                        <Card>
                          {group.items.map(({ tx, view }) => {
                            const timeStr = safeFormatTime(
                              tx.created_at,
                              household.timezone,
                            );
                            const meta = [
                              view.meta,
                              timeStr,
                              unsentTxIds.has(tx.id) ? 'belum terkirim' : null,
                              isTxEdited(tx) ? 'diubah' : null,
                            ]
                              .filter((part): part is string =>
                                Boolean(part && part.length > 0),
                              )
                              .join(', ');

                            return (
                              <Row
                                key={tx.id}
                                title={view.title}
                                right={view.amount}
                                meta={meta}
                                restoreKey={`history-tx-${tx.id}`}
                                onClick={(event) => {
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
                                }}
                              />
                            );
                          })}
                        </Card>
                      </div>
                    ))
                  ) : periodIndex > 0 ? (
                    <p className="empty">
                      {hasActiveFilter
                        ? 'Tidak ada catatan yang cocok di periode ini.'
                        : 'Belum ada catatan di periode ini.'}
                    </p>
                  ) : null}
                </div>
              ))}
              </>
            )}

            <div className="btn-row" style={{ marginTop: '1.25rem' }}>
              <button
                type="button"
                className="secondary"
                onClick={() => setPeriodCount((count) => count + 1)}
              >
                Periode sebelumnya
              </button>
            </div>
          </>
        )}
      </div>
    </>
  );
}
