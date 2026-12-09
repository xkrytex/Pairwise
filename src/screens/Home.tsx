import { useMemo, useState } from 'react';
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
import type { Household } from '../household/household';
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
  spentInPeriod,
  walletBalance,
  type TxContext,
} from '../lib/ledger';
import { formatRupiah } from '../lib/money';
import { dayIndex, periodFor } from '../lib/period';
import { InstallSheet } from '../sheets/InstallSheet';
import { RestoreSheet } from '../sheets/RestoreSheet';
import { TxInfoSheet } from '../sheets/TxInfoSheet';
import {
  syncStatusStore,
  useSyncStatus,
  type SyncStatusStore,
} from '../sync/status';
import type {
  CategoryRow,
  TransactionRow,
  WalletRow,
} from '../sync/tables';
import { Hero, Notice, Row, useSheet } from '../ui/primitives';

export type HomeProps = {
  household: Household;
  currentUserId: string;
  db?: AppDatabase;
  database?: AppDatabase;
  syncStore?: SyncStatusStore;
  now?: Date;
  today?: LocalDate;
  onSelectTx?: (tx: TransactionRow, opener: HTMLElement) => void;
};

type HomeQueryResult =
  | {
      status: 'ready';
      wallets: WalletRow[];
      categories: CategoryRow[];
      transactions: TransactionRow[];
      outbox: OutboxEntry[];
    }
  | { status: 'error' };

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

export function Home({
  household,
  currentUserId,
  db,
  database,
  syncStore = syncStatusStore,
  now,
  today,
  onSelectTx,
}: HomeProps) {
  const activeDb = db ?? database ?? getAppDatabase();
  const { push } = useNavigation();
  const { openSheet, closeSheet } = useSheet();
  const connection = useConnection(syncStore);
  const syncStatus = useSyncStatus(syncStore);

  // Keep beforeinstallprompt captured while Beranda is mounted so InstallSheet sees it immediately.
  useInstallPrompt();

  const [dismissedUntil, setDismissedUntil] = useState<number | null>(null);

  const queryResult = useLiveQuery(
    async (): Promise<HomeQueryResult> => {
      try {
        const [wallets, categories, transactions, outbox] = await Promise.all([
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
        ]);
        return {
          status: 'ready',
          wallets,
          categories,
          transactions,
          outbox,
        };
      } catch {
        return { status: 'error' };
      }
    },
    [activeDb, household.id],
  );

  const resolvedNow = now ?? new Date();
  const currentNowMs = resolvedNow.getTime();
  const currentToday = today ?? todayIn(household.timezone, resolvedNow);
  const period = useMemo(
    () => periodFor(household.payday, currentToday),
    [household.payday, currentToday],
  );
  const currentDayIndex = dayIndex(period, currentToday);
  const isPaydayMode = household.settings.periodMode === 'payday';

  const isAdmin = household.role === 'admin';
  const otherMember = household.members.find(
    (m) => m.userId !== currentUserId && m.displayName.trim().length > 0,
  );
  const adminMember = household.members.find(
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

  const isLoading = queryResult === undefined;
  const isReady = queryResult?.status === 'ready';
  const isError = queryResult?.status === 'error';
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

  const pendingCount = isReady ? outbox.length : syncStatus.pending;
  const unsentTxIds = useMemo(
    () =>
      new Set(
        outbox
          .filter((entry) => entry.table === 'transactions')
          .map((entry) => entry.rowId),
      ),
    [outbox],
  );

  const spent = useMemo(
    () => spentInPeriod(transactions, period),
    [transactions, period],
  );

  const dailyWallets = useMemo(
    () => wallets.filter(isDailyWallet),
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
    () => wallets.filter((w) => w.kind === 'holding'),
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

  const periodTxs = useMemo(
    () => transactions.filter((tx) => inPeriod(tx, period)),
    [transactions, period],
  );
  const recentTxs = useMemo(
    () => [...periodTxs].sort(compareRecentTx).slice(0, 3),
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

  const dateLine = `${dayName(currentToday)}, ${formatDateShort(currentToday)}, hari ke-${currentDayIndex} dari ${period.length}`;
  const subLine = isPaydayMode
    ? `sejak gajian ${formatDateShort(period.start)}. Gajian berikutnya ${formatDateShort(period.nextPayday)}.`
    : `sejak awal periode ${formatDateShort(period.start)}. Awal periode berikutnya ${formatDateShort(period.nextPayday)}.`;

  return (
    <>
      <Hero
        title="Pairwise"
        sync={<SyncChip timeZone={household.timezone} store={syncStore} />}
        onSettings={() => push('settings')}
      >
        <p className="date">{dateLine}</p>
        <p className="headline num" id="headline">
          {isReady ? `Uang keluar ${formatRupiah(spent)}` : 'Uang keluar …'}
        </p>
        <p className="lead num">{subLine}</p>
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

        {isError ? (
          <Notice tone="red" title="Gagal memuat catatan">
            Data di perangkat belum bisa dibaca. Muat ulang aplikasi lalu coba
            lagi.
          </Notice>
        ) : null}

        {!isError ? (
          <>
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
