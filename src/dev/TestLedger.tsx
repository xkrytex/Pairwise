import { useState, type FormEvent } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  getAppDatabase,
  notifySyncWrite,
  signOut,
} from '../auth/session';
import type { Household } from '../household/household';
import { formatRupiah } from '../lib/money';
import { softDelete, writeLocal } from '../sync/local-write';
import { toAmount } from '../sync/tables';

export type TestLedgerProps = {
  household: Household;
  currentUserId: string;
  onSignedOut: () => void;
};

function getLocalTodayYYYYMMDD(now = new Date()): string {
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function TestLedger({
  household,
  currentUserId,
  onSignedOut,
}: TestLedgerProps) {
  const db = getAppDatabase();

  const wallets = useLiveQuery(
    () =>
      db.wallets
        .filter((w) => w.household_id === household.id && w.deleted_at === null)
        .toArray(),
    [db, household.id],
  );

  const transactions = useLiveQuery(
    () =>
      db.transactions
        .filter((t) => t.household_id === household.id && t.deleted_at === null)
        .toArray(),
    [db, household.id],
  );

  const [walletName, setWalletName] = useState('');
  const [walletError, setWalletError] = useState<string | null>(null);
  const [savingWallet, setSavingWallet] = useState(false);

  const [selectedWalletId, setSelectedWalletId] = useState('');
  const [amountInput, setAmountInput] = useState('');
  const [noteInput, setNoteInput] = useState('');
  const [txError, setTxError] = useState<string | null>(null);
  const [savingTx, setSavingTx] = useState(false);

  const [pendingConfirm, setPendingConfirm] = useState<number | null>(null);
  const [signingOut, setSigningOut] = useState(false);

  const sortedWallets = [...(wallets ?? [])].sort((a, b) => {
    if (a.sort_order !== b.sort_order) {
      return a.sort_order - b.sort_order;
    }
    return a.created_at.localeCompare(b.created_at);
  });

  const sortedTransactions = [...(transactions ?? [])].sort((a, b) =>
    b.created_at.localeCompare(a.created_at),
  );

  const walletNameById = new Map(sortedWallets.map((w) => [w.id, w.name]));
  const activeWalletId = sortedWallets.some((w) => w.id === selectedWalletId)
    ? selectedWalletId
    : (sortedWallets[0]?.id ?? '');

  async function handleCreateWallet(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setWalletError(null);

    const trimmed = walletName.trim();
    if (!trimmed) {
      setWalletError('Nama dompet wajib diisi.');
      return;
    }
    if (trimmed.length > 60) {
      setWalletError('Nama dompet maksimal 60 karakter.');
      return;
    }

    setSavingWallet(true);
    try {
      await writeLocal(db, 'wallets', {
        id: crypto.randomUUID(),
        household_id: household.id,
        name: trimmed,
        kind: 'cash',
        owner_user_id: null,
        currency: 'IDR',
        opening_balance: '0',
        reconciled_on: null,
        sort_order: 0,
        deleted_at: null,
        created_at: new Date().toISOString(),
      });
      notifySyncWrite();
      setWalletName('');
    } catch {
      setWalletError('Gagal menyimpan dompet.');
    } finally {
      setSavingWallet(false);
    }
  }

  async function handleCreateExpense(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setTxError(null);

    if (!activeWalletId) {
      setTxError('Pilih dompet terlebih dahulu.');
      return;
    }

    const trimmedAmount = amountInput.trim();
    if (!/^\d+$/.test(trimmedAmount) || BigInt(trimmedAmount) <= 0n) {
      setTxError('Nominal harus berupa bilangan bulat lebih dari 0.');
      return;
    }

    const normalizedAmount = BigInt(trimmedAmount).toString();
    const trimmedNote = noteInput.trim();
    if (trimmedNote.length > 500) {
      setTxError('Catatan maksimal 500 karakter.');
      return;
    }

    setSavingTx(true);
    try {
      await writeLocal(db, 'transactions', {
        id: crypto.randomUUID(),
        household_id: household.id,
        kind: 'expense',
        occurred_on: getLocalTodayYYYYMMDD(),
        wallet_id: activeWalletId,
        to_wallet_id: null,
        amount: normalizedAmount,
        category_id: null,
        paid_by: currentUserId,
        note: trimmedNote.length > 0 ? trimmedNote : null,
        tags: [],
        parent_id: null,
        deleted_at: null,
        created_at: new Date().toISOString(),
      });
      notifySyncWrite();
      setAmountInput('');
      setNoteInput('');
    } catch {
      setTxError('Gagal menyimpan pengeluaran.');
    } finally {
      setSavingTx(false);
    }
  }

  async function handleDeleteTransaction(txId: string) {
    setTxError(null);
    try {
      await softDelete(db, 'transactions', txId);
      notifySyncWrite();
    } catch {
      setTxError('Gagal menghapus transaksi.');
    }
  }

  async function handleSignOut() {
    setSigningOut(true);
    try {
      const result = await signOut();
      if (result.ok) {
        onSignedOut();
        return;
      }
      setPendingConfirm(result.pending);
    } finally {
      setSigningOut(false);
    }
  }

  async function handleForceSignOut() {
    setSigningOut(true);
    try {
      await signOut({ force: true });
      setPendingConfirm(null);
      onSignedOut();
    } finally {
      setSigningOut(false);
    }
  }

  return (
    <div>
      <section aria-label="Daftar dompet">
        <h2>Dompet</h2>
        <form onSubmit={(event) => void handleCreateWallet(event)}>
          <div>
            <label htmlFor="wallet-name">Nama dompet</label>
            <input
              id="wallet-name"
              type="text"
              maxLength={60}
              value={walletName}
              onChange={(event) => setWalletName(event.target.value)}
              required
            />
          </div>
          <button type="submit" disabled={savingWallet}>
            Tambah dompet
          </button>
        </form>
        {walletError ? <p role="alert">{walletError}</p> : null}

        {wallets === undefined ? (
          <p>Memuat dompet...</p>
        ) : sortedWallets.length === 0 ? (
          <p>Belum ada dompet.</p>
        ) : (
          <ul>
            {sortedWallets.map((wallet) => (
              <li key={wallet.id}>{wallet.name}</li>
            ))}
          </ul>
        )}
      </section>

      <section aria-label="Catat pengeluaran">
        <h2>Catat Pengeluaran</h2>
        <form onSubmit={(event) => void handleCreateExpense(event)}>
          <div>
            <label htmlFor="tx-wallet">Dompet</label>
            <select
              id="tx-wallet"
              value={activeWalletId}
              onChange={(event) => setSelectedWalletId(event.target.value)}
              required
            >
              {sortedWallets.length === 0 ? (
                <option value="">Buat dompet lebih dulu</option>
              ) : (
                sortedWallets.map((wallet) => (
                  <option key={wallet.id} value={wallet.id}>
                    {wallet.name}
                  </option>
                ))
              )}
            </select>
          </div>
          <div>
            <label htmlFor="tx-amount">Nominal</label>
            <input
              id="tx-amount"
              type="number"
              min={1}
              step={1}
              inputMode="numeric"
              value={amountInput}
              onChange={(event) => setAmountInput(event.target.value)}
              required
            />
          </div>
          <div>
            <label htmlFor="tx-note">Catatan</label>
            <input
              id="tx-note"
              type="text"
              maxLength={500}
              value={noteInput}
              onChange={(event) => setNoteInput(event.target.value)}
            />
          </div>
          <button
            type="submit"
            disabled={savingTx || activeWalletId.length === 0}
          >
            Tambah pengeluaran
          </button>
        </form>
        {txError ? <p role="alert">{txError}</p> : null}
      </section>

      <section aria-label="Daftar transaksi">
        <h2>Daftar Transaksi</h2>
        {transactions === undefined ? (
          <p>Memuat transaksi...</p>
        ) : sortedTransactions.length === 0 ? (
          <p>Belum ada transaksi.</p>
        ) : (
          <ul>
            {sortedTransactions.map((tx) => (
              <li key={tx.id}>
                <span>{formatRupiah(toAmount(tx.amount))}</span>{' '}
                <span>({walletNameById.get(tx.wallet_id) ?? 'Dompet'})</span>
                {tx.note ? <span> {tx.note}</span> : null}{' '}
                <button
                  type="button"
                  onClick={() => void handleDeleteTransaction(tx.id)}
                >
                  Hapus
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-label="Akun">
        <h2>Akun</h2>
        <button
          type="button"
          onClick={() => void handleSignOut()}
          disabled={signingOut}
        >
          Keluar
        </button>
        {pendingConfirm !== null ? (
          <div role="region" aria-label="Konfirmasi keluar">
            <p role="alert">
              Ada {pendingConfirm} catatan yang belum terkirim. Keluar tetap?
            </p>
            <button
              type="button"
              onClick={() => void handleForceSignOut()}
              disabled={signingOut}
            >
              Keluar tetap
            </button>
            <button
              type="button"
              onClick={() => setPendingConfirm(null)}
              disabled={signingOut}
            >
              Batal
            </button>
          </div>
        ) : null}
      </section>
    </div>
  );
}
