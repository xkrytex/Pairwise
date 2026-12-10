import { useMemo } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { getAppDatabase } from '../auth/session';
import type { AppDatabase } from '../db/database';
import type { Household } from '../household/household';
import { formatDateLong, formatTime, type LocalDate } from '../lib/dates';
import { describeTx, type TxContext } from '../lib/ledger';
import { formatRupiah } from '../lib/money';
import { isTxEdited } from '../lib/recent';
import { categoriesLabel } from '../lib/splits';
import {
  toAmount,
  type CategoryRow,
  type TransactionRow,
  type WalletRow,
} from '../sync/tables';
import {
  Card,
  DangerQuiet,
  Row,
  SHEET_TITLE_ID,
  useSheet,
} from '../ui/primitives';
import { DeleteTxConfirm, RecordSheet } from './RecordSheet';

export type TxInfoSheetProps = {
  tx: TransactionRow;
  household: Household;
  userId: string;
  db?: AppDatabase;
  today?: LocalDate;
  onClose: () => void;
};

type TxInfoData =
  | {
      status: 'ready';
      currentTx: TransactionRow;
      wallets: WalletRow[];
      categories: CategoryRow[];
      isUnsent: boolean;
    }
  | { status: 'error' };

const KIND_LABELS: Record<TransactionRow['kind'], string> = {
  expense: 'Uang keluar',
  income: 'Uang masuk',
  transfer: 'Pindah uang',
  adjustment: 'Koreksi saldo',
};

function safeFormatTime(iso: string, timeZone: string): string | null {
  try {
    return formatTime(iso, timeZone);
  } catch {
    return null;
  }
}

export function TxInfoSheet({
  tx,
  household,
  userId,
  db,
  today,
  onClose,
}: TxInfoSheetProps) {
  const activeDb = db ?? getAppDatabase();
  const { openSheet } = useSheet();

  const queryData = useLiveQuery(
    async (): Promise<TxInfoData> => {
      try {
        const [latestTx, wallets, categories, outboxCount] = await Promise.all([
          activeDb.transactions.get(tx.id),
          activeDb.wallets
            .where('household_id')
            .equals(household.id)
            .toArray(),
          activeDb.categories
            .where('household_id')
            .equals(household.id)
            .toArray(),
          activeDb.outbox
            .where('[table+rowId]')
            .equals(['transactions', tx.id])
            .count(),
        ]);

        return {
          status: 'ready',
          currentTx: latestTx ?? tx,
          wallets,
          categories,
          isUnsent: outboxCount > 0,
        };
      } catch {
        return { status: 'error' };
      }
    },
    [activeDb, household.id, tx],
  );

  const isReady = queryData?.status === 'ready';
  const currentTx = isReady ? queryData.currentTx : tx;
  const wallets = useMemo(
    () => (isReady ? queryData.wallets : []),
    [isReady, queryData],
  );
  const categories = useMemo(
    () => (isReady ? queryData.categories : []),
    [isReady, queryData],
  );
  const isUnsent = isReady ? queryData.isUnsent : false;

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
      meId: userId,
    }),
    [walletMap, categoryMap, memberMap, userId],
  );

  const view = describeTx(currentTx, txContext);

  function resolveWalletLabel(walletId: string | null): string {
    if (!walletId) {
      return 'dompet terhapus';
    }
    const wallet = walletMap.get(walletId);
    return wallet && wallet.deleted_at === null
      ? wallet.name
      : 'dompet terhapus';
  }

  const splitItems = useMemo(() => {
    if (
      currentTx.kind !== 'expense' ||
      currentTx.splits === null ||
      currentTx.splits.length < 2
    ) {
      return [];
    }
    return currentTx.splits.map((part) => {
      const cat = categoryMap.get(part.category_id);
      return {
        categoryId: part.category_id,
        name: cat && cat.deleted_at === null ? cat.name : 'Tanpa kategori',
        amount: toAmount(part.amount),
      };
    });
  }, [currentTx, categoryMap]);

  const isDebtTx = currentTx.debt_id !== null;
  const isAnnualExpense =
    currentTx.kind === 'expense' && currentTx.goal_id !== null;

  const kindLabel = isDebtTx
    ? 'Utang dan piutang'
    : isAnnualExpense
      ? 'Biaya tahunan'
      : KIND_LABELS[currentTx.kind];

  const category = currentTx.category_id
    ? categoryMap.get(currentTx.category_id)
    : undefined;
  const categoryLabel =
    splitItems.length > 0
      ? categoriesLabel(splitItems.map((item) => item.name))
      : currentTx.kind === 'expense'
        ? currentTx.rule_id !== null
          ? 'Tagihan'
          : isAnnualExpense
            ? 'Biaya tahunan'
            : category && category.deleted_at === null
              ? category.name
              : 'Tanpa kategori'
        : category && category.deleted_at === null
          ? category.name
          : null;

  const walletLabel =
    currentTx.kind === 'transfer'
      ? `${resolveWalletLabel(currentTx.wallet_id)} ke ${resolveWalletLabel(currentTx.to_wallet_id)}`
      : resolveWalletLabel(currentTx.wallet_id);

  const whoLabel =
    currentTx.paid_by === null
      ? null
      : currentTx.paid_by === userId
        ? 'Kamu'
        : (memberMap.get(currentTx.paid_by) ?? 'Pasangan');

  const timeStr = safeFormatTime(currentTx.created_at, household.timezone);
  const whenText = `${formatDateLong(currentTx.occurred_on)}${timeStr ? `, pukul ${timeStr}` : ''}`;

  const edited = isTxEdited(currentTx);
  const statusParts = [
    isUnsent ? 'belum terkirim' : null,
    edited ? 'diubah' : null,
  ].filter((part): part is string => part !== null);

  const canEdit =
    !isAnnualExpense &&
    (currentTx.kind === 'expense' || currentTx.kind === 'income');
  const canDelete =
    !isAnnualExpense &&
    (currentTx.kind === 'expense' ||
      currentTx.kind === 'income' ||
      currentTx.kind === 'transfer');

  const sourcePageNotice = isDebtTx
    ? 'Catatan ini dibuat dari halaman Tabungan, bagian Utang dan piutang. Ubah dari halaman itu supaya saldonya tetap benar.'
    : isAnnualExpense
      ? 'Catatan ini dibuat dari halaman Tabungan. Ubah dari halaman itu supaya saldonya tetap benar.'
      : currentTx.kind === 'adjustment'
        ? 'Catatan ini dibuat dari halaman Dompet. Ubah dari halaman itu supaya saldonya tetap benar.'
        : null;

  function handleEdit() {
    openSheet(
      <RecordSheet
        mode={{ edit: currentTx }}
        household={household}
        userId={userId}
        db={activeDb}
        today={today}
        onClose={onClose}
      />,
    );
  }

  function handleAskDelete() {
    const amountText = formatRupiah(toAmount(currentTx.amount));
    const fromName = resolveWalletLabel(currentTx.wallet_id);
    const body =
      currentTx.kind === 'transfer'
        ? `Hapus pindah uang ${amountText}? Saldo kedua dompet kembali seperti sebelumnya.`
        : `Hapus ${view.title} ${amountText}? Saldo ${fromName}${categoryLabel && currentTx.kind === 'expense' ? ` dan total ${categoryLabel}` : ''} ikut berubah.`;

    openSheet(
      <DeleteTxConfirm
        txId={currentTx.id}
        title="Hapus catatan?"
        body={body}
        db={activeDb}
        onCancel={() =>
          openSheet(
            <TxInfoSheet
              tx={currentTx}
              household={household}
              userId={userId}
              db={activeDb}
              today={today}
              onClose={onClose}
            />,
          )
        }
        onDeleted={onClose}
      />,
    );
  }

  return (
    <>
      <h2 id={SHEET_TITLE_ID}>{view.title}</h2>
      <p className="big num">{view.amount}</p>

      {queryData?.status === 'error' ? (
        <p className="err" role="alert">
          Gagal memuat rincian catatan.
        </p>
      ) : (
        <dl className="kv num" style={{ marginTop: '.75rem' }}>
          <dt>Jenis</dt>
          <dd>{kindLabel}</dd>
          {categoryLabel ? (
            <>
              <dt>Kategori</dt>
              <dd>{categoryLabel}</dd>
            </>
          ) : null}
          <dt>Dompet</dt>
          <dd>{walletLabel}</dd>
          {whoLabel ? (
            <>
              <dt>Siapa</dt>
              <dd>{whoLabel}</dd>
            </>
          ) : null}
          <dt>Waktu</dt>
          <dd>{whenText}</dd>
          {currentTx.tags.length > 0 ? (
            <>
              <dt>Label</dt>
              <dd>{currentTx.tags.map((tag) => `#${tag}`).join(' ')}</dd>
            </>
          ) : null}
          {statusParts.length > 0 ? (
            <>
              <dt>Status</dt>
              <dd>{statusParts.join(', ')}</dd>
            </>
          ) : null}
        </dl>
      )}

      {queryData?.status !== 'error' && splitItems.length > 0 ? (
        <Card style={{ marginTop: '.75rem' }}>
          {splitItems.map((item, idx) => (
            <Row
              key={`${item.categoryId}-${idx}`}
              title={item.name}
              right={formatRupiah(item.amount)}
            />
          ))}
        </Card>
      ) : null}

      {sourcePageNotice ? (
        <p className="plain meta" style={{ marginTop: '.75rem' }}>
          {sourcePageNotice}
        </p>
      ) : null}

      <div
        className="sheet-act"
        style={{
          marginTop: '1rem',
          ...(canEdit ? {} : { gridTemplateColumns: '1fr' }),
        }}
      >
        <button type="button" className="secondary" onClick={onClose}>
          Tutup
        </button>
        {canEdit ? (
          <button type="button" className="primary" onClick={handleEdit}>
            Ubah
          </button>
        ) : null}
      </div>

      {canDelete ? (
        <DangerQuiet label="Hapus" onClick={handleAskDelete} />
      ) : null}
    </>
  );
}
