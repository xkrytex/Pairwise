import { useMemo } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { useNavigation } from '../app/navigation';
import { getAppDatabase } from '../auth/session';
import type { AppDatabase } from '../db/database';
import type { Household } from '../household/household';
import { formatDateShort, todayIn, type LocalDate } from '../lib/dates';
import {
  isDailyWallet,
  isSavingsWallet,
  sortWallets,
  walletBalance,
} from '../lib/ledger';
import { formatRupiah } from '../lib/money';
import { resolvePeriod } from '../lib/period';
import { ReconcileSheet } from '../sheets/ReconcileSheet';
import { TransferSheet } from '../sheets/TransferSheet';
import { WalletSheet } from '../sheets/WalletSheet';
import type { TransactionRow, WalletRow } from '../sync/tables';
import { Card, Hero, Notice, Row, useSheet } from '../ui/primitives';

export type WalletsProps = {
  household: Household;
  currentUserId: string;
  db?: AppDatabase;
  today?: LocalDate;
};

type WalletsQueryResult =
  | {
      status: 'ready';
      wallets: WalletRow[];
      transactions: TransactionRow[];
      closes: LocalDate[];
      goalCount: number;
      hasAnnualGoals: boolean;
    }
  | { status: 'error' };

function resolveHoldingMeta(
  wallet: WalletRow,
  household: Household,
  currentUserId: string,
): string {
  if (wallet.owner_user_id === currentUserId) {
    return 'Uang bulanan kamu diambil dari sini';
  }
  const owner = wallet.owner_user_id
    ? household.members.find((m) => m.userId === wallet.owner_user_id)
    : undefined;
  const ownerName = owner?.displayName.trim();
  if (ownerName) {
    return `Uang bulanan ${ownerName} diambil dari sini`;
  }
  return 'Disimpan terpisah dari dompet harian';
}

export function Wallets({
  household,
  currentUserId,
  db,
  today,
}: WalletsProps) {
  const activeDb = db ?? getAppDatabase();
  const { back, goTab, push } = useNavigation();
  const { openSheet, closeSheet } = useSheet();

  const queryResult = useLiveQuery(
    async (): Promise<WalletsQueryResult> => {
      try {
        const [wallets, transactions, periodCloses, goals] =
          await Promise.all([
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
            activeDb.period_closes
              .where('household_id')
              .equals(household.id)
              .filter((pc) => pc.deleted_at === null)
              .toArray(),
            activeDb.goals
              .where('household_id')
              .equals(household.id)
              .filter((g) => g.deleted_at === null)
              .toArray(),
          ]);
        const goalCount = goals.filter((g) => g.kind !== 'annual').length;
        const hasAnnualGoals = goals.some((g) => g.kind === 'annual');
        return {
          status: 'ready',
          wallets: sortWallets(wallets),
          transactions,
          closes: periodCloses.map((pc) => pc.period_start),
          goalCount,
          hasAnnualGoals,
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
  const period = useMemo(
    () => resolvePeriod(household.payday, closes, currentToday),
    [household.payday, closes, currentToday],
  );

  const wallets = useMemo(
    () => (isReady ? queryResult.wallets : []),
    [isReady, queryResult],
  );
  const transactions = useMemo(
    () => (isReady ? queryResult.transactions : []),
    [isReady, queryResult],
  );

  const dailyWallets = useMemo(
    () => wallets.filter(isDailyWallet),
    [wallets],
  );
  const separateWallets = useMemo(
    () => wallets.filter((w) => isSavingsWallet(w) || w.kind === 'holding'),
    [wallets],
  );
  const goalCount = isReady ? queryResult.goalCount : 0;
  const hasAnnualGoals = isReady ? queryResult.hasAnnualGoals : false;
  const dailyTotal = useMemo(
    () =>
      dailyWallets.reduce(
        (sum, wallet) => sum + walletBalance(wallet, transactions),
        0n,
      ),
    [dailyWallets, transactions],
  );

  return (
    <>
      <Hero
        title="Dompet"
        back
        onBack={back}
        onSettings={() => push('settings')}
      >
        <p className="headline md num">
          {isReady ? `${formatRupiah(dailyTotal)} siap pakai` : '… siap pakai'}
        </p>
        <p className="lead">
          {isReady
            ? `Jumlah ${dailyWallets.length} dompet harian. Tabungan dan penampung dihitung terpisah.`
            : 'Tabungan dan penampung dihitung terpisah.'}
        </p>
      </Hero>

      <div className="pad">
        {isError ? (
          <Notice tone="red" title="Gagal memuat dompet">
            Data di perangkat belum bisa dibaca. Muat ulang aplikasi lalu coba
            lagi.
          </Notice>
        ) : isLoading ? (
          <p className="empty">Memuat dompet...</p>
        ) : (
          <>
            <div className="btn-row">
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
              <button
                type="button"
                className="secondary"
                onClick={(event) =>
                  openSheet(
                    <ReconcileSheet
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
                Cocokkan saldo
              </button>
            </div>

            <div className="section">
              <h2>Dompet harian</h2>
              <Card>
                {dailyWallets.length > 0 ? (
                  dailyWallets.map((wallet) => {
                    const isChecked =
                      wallet.reconciled_on !== null &&
                      wallet.reconciled_on >= period.start &&
                      wallet.reconciled_on <= period.end;
                    const meta = isChecked
                      ? `Dicocokkan ${formatDateShort(wallet.reconciled_on!)}`
                      : 'Belum dicocokkan periode ini';

                    return (
                      <Row
                        key={wallet.id}
                        title={wallet.name}
                        right={formatRupiah(walletBalance(wallet, transactions))}
                        meta={meta}
                        restoreKey={`wallet-${wallet.id}`}
                        onClick={(event) =>
                          openSheet(
                            <WalletSheet
                              mode={{ edit: wallet }}
                              household={household}
                              userId={currentUserId}
                              db={activeDb}
                              today={currentToday}
                              onClose={closeSheet}
                            />,
                            event.currentTarget,
                          )
                        }
                      />
                    );
                  })
                ) : (
                  <p className="empty">
                    Belum ada dompet harian. Tambahkan rekening atau uang tunai
                    yang dipakai belanja.
                  </p>
                )}
              </Card>
            </div>

            {separateWallets.length > 0 ? (
              <div className="section">
                <h2>Disimpan terpisah</h2>
                <Card>
                  {separateWallets.map((wallet) =>
                    isSavingsWallet(wallet) ? (
                      <Row
                        key={wallet.id}
                        title={wallet.name}
                        right={formatRupiah(
                          walletBalance(wallet, transactions),
                        )}
                        meta={
                          hasAnnualGoals
                            ? `Dibagi ke ${goalCount} tujuan tabungan dan dana biaya tahunan`
                            : `Dibagi ke ${goalCount} tujuan tabungan`
                        }
                        restoreKey={`wallet-${wallet.id}`}
                        onClick={() => goTab('save')}
                      />
                    ) : (
                      <Row
                        key={wallet.id}
                        title={wallet.name}
                        right={formatRupiah(
                          walletBalance(wallet, transactions),
                        )}
                        meta={resolveHoldingMeta(
                          wallet,
                          household,
                          currentUserId,
                        )}
                        restoreKey={`wallet-${wallet.id}`}
                        onClick={(event) =>
                          openSheet(
                            <WalletSheet
                              mode={{ edit: wallet }}
                              household={household}
                              userId={currentUserId}
                              db={activeDb}
                              today={currentToday}
                              onClose={closeSheet}
                            />,
                            event.currentTarget,
                          )
                        }
                      />
                    ),
                  )}
                </Card>
              </div>
            ) : null}

            <div className="btn-row">
              <button
                type="button"
                className="secondary"
                onClick={(event) =>
                  openSheet(
                    <WalletSheet
                      mode="new"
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
                Tambah dompet
              </button>
            </div>
          </>
        )}
      </div>
    </>
  );
}
