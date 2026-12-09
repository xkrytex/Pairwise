import { useEffect, useRef, useState, type FormEvent } from 'react';
import { getAppDatabase } from '../auth/session';
import type { AppDatabase } from '../db/database';
import { createDebt, payDebt } from '../debts/store';
import type { Household } from '../household/household';
import { todayIn, type LocalDate } from '../lib/dates';
import { formatRupiah, parseRupiah } from '../lib/money';
import type { DebtDirection, DebtRow, WalletRow } from '../sync/tables';
import {
  AmountField,
  Chips,
  SHEET_TITLE_ID,
  useToast,
} from '../ui/primitives';

export type DebtNewSheetProps = {
  direction: DebtDirection;
  household: Household;
  currentUserId: string;
  dailyWallets: WalletRow[];
  db?: AppDatabase;
  today?: LocalDate;
  onClose: () => void;
};

export function DebtNewSheet({
  direction,
  household,
  currentUserId,
  dailyWallets,
  db,
  today,
  onClose,
}: DebtNewSheetProps) {
  const activeDb = db ?? getAppDatabase();
  const { say } = useToast();
  const owe = direction === 'owe';
  const currentToday = today ?? todayIn(household.timezone);

  const [nameInput, setNameInput] = useState('');
  const [amountInput, setAmountInput] = useState('');
  const [pickedWalletId, setPickedWalletId] = useState<string | null>(
    () => dailyWallets[0]?.id ?? null,
  );
  const [promiseInput, setPromiseInput] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const submittingRef = useRef(false);
  const mountedRef = useRef(true);
  const nameRef = useRef<HTMLInputElement | null>(null);
  const amountRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const effectiveWalletId =
    pickedWalletId && dailyWallets.some((w) => w.id === pickedWalletId)
      ? pickedWalletId
      : (dailyWallets[0]?.id ?? null);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submittingRef.current) {
      return;
    }

    const trimmedName = nameInput.trim();
    if (!trimmedName) {
      setError('Tulis namanya dulu.');
      nameRef.current?.focus();
      return;
    }
    if (trimmedName.length > 60) {
      setError('Nama maksimal 60 karakter.');
      nameRef.current?.focus();
      return;
    }

    const parsedAmount = parseRupiah(amountInput);
    if (parsedAmount === null || parsedAmount <= 0n) {
      setError('Tulis jumlahnya dulu.');
      amountRef.current?.focus();
      return;
    }

    if (!effectiveWalletId) {
      setError('Pilih dompetnya dulu.');
      return;
    }

    const trimmedPromise = promiseInput.trim();
    if (trimmedPromise.length > 60) {
      setError('Janji bayar maksimal 60 karakter.');
      return;
    }

    submittingRef.current = true;
    setSubmitting(true);
    setError('');

    try {
      await createDebt(activeDb, household.id, {
        direction,
        name: trimmedName,
        amount: parsedAmount,
        walletId: effectiveWalletId,
        promise: trimmedPromise.length > 0 ? trimmedPromise : null,
        paidBy: currentUserId,
        occurredOn: currentToday,
      });

      if (mountedRef.current) {
        onClose();
      }
      say(
        `${owe ? 'Utang ke ' : 'Piutang dari '}${trimmedName} ${formatRupiah(parsedAmount)} tercatat.`,
      );
    } catch (err) {
      console.error(err);
      if (mountedRef.current) {
        setError('Belum bisa disimpan. Coba lagi.');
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
      <h2 id={SHEET_TITLE_ID}>{owe ? 'Catat utang' : 'Catat piutang'}</h2>
      <p className="plain meta">
        {owe
          ? 'Uang yang kita pinjam dari orang lain.'
          : 'Uang kita yang dipinjam orang lain.'}{' '}
        Tidak dihitung sebagai uang masuk atau belanja.
      </p>
      <form id="nform" noValidate onSubmit={(event) => void handleSubmit(event)}>
        <div className="field">
          <label htmlFor="nname">{owe ? 'Pinjam dari' : 'Dipinjam oleh'}</label>
          <input
            ref={nameRef}
            id="nname"
            type="text"
            autoComplete="off"
            maxLength={60}
            placeholder="Nama orang atau tempat"
            value={nameInput}
            onChange={(event) => {
              setNameInput(event.target.value);
              if (error) setError('');
            }}
            autoFocus
            data-autofocus=""
          />
        </div>

        <AmountField
          id="namt"
          label="Jumlah"
          value={amountInput}
          onChange={(next) => {
            setAmountInput(next);
            if (error) setError('');
          }}
          placeholder="1jt"
          inputRef={amountRef}
        />

        {dailyWallets.length > 0 ? (
          <Chips
            legend={owe ? 'Uangnya masuk ke' : 'Uangnya keluar dari'}
            options={dailyWallets.map((w) => ({ value: w.id, label: w.name }))}
            value={effectiveWalletId}
            onChange={(next) => {
              setPickedWalletId(next);
              if (error) setError('');
            }}
          />
        ) : null}

        <div className="field">
          <label htmlFor="nnote">
            Janji bayar{' '}
            <span className="meta" style={{ display: 'inline' }}>
              (boleh kosong)
            </span>
          </label>
          <input
            id="nnote"
            type="text"
            autoComplete="off"
            maxLength={60}
            placeholder="Misalnya: Maret 2027"
            value={promiseInput}
            onChange={(event) => {
              setPromiseInput(event.target.value);
              if (error) setError('');
            }}
          />
        </div>

        <p className="err" id="nerr" role={error ? 'alert' : undefined}>
          {error}
        </p>

        <div className="sheet-act">
          <button
            type="button"
            className="secondary"
            id="ncancel"
            onClick={onClose}
            disabled={submitting}
          >
            Batal
          </button>
          <button type="submit" className="primary" disabled={submitting}>
            Simpan
          </button>
        </div>
      </form>
    </>
  );
}

export type DebtPaySheetProps = {
  debt: DebtRow;
  remaining: bigint;
  household: Household;
  currentUserId: string;
  dailyWallets: WalletRow[];
  db?: AppDatabase;
  today?: LocalDate;
  onClose: () => void;
};

export function DebtPaySheet({
  debt,
  remaining,
  household,
  currentUserId,
  dailyWallets,
  db,
  today,
  onClose,
}: DebtPaySheetProps) {
  const activeDb = db ?? getAppDatabase();
  const { say } = useToast();
  const owe = debt.direction === 'owe';
  const currentToday = today ?? todayIn(household.timezone);

  const [amountInput, setAmountInput] = useState('');
  const [pickedWalletId, setPickedWalletId] = useState<string | null>(
    () => dailyWallets[0]?.id ?? null,
  );
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const submittingRef = useRef(false);
  const mountedRef = useRef(true);
  const amountRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const effectiveWalletId =
    pickedWalletId && dailyWallets.some((w) => w.id === pickedWalletId)
      ? pickedWalletId
      : (dailyWallets[0]?.id ?? null);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submittingRef.current) {
      return;
    }

    const parsedAmount = parseRupiah(amountInput);
    if (parsedAmount === null || parsedAmount <= 0n) {
      setError('Tulis jumlahnya dulu.');
      amountRef.current?.focus();
      return;
    }

    if (parsedAmount > remaining) {
      setError(`Lebih besar dari sisa ${formatRupiah(remaining)}.`);
      amountRef.current?.focus();
      return;
    }

    if (!effectiveWalletId) {
      setError('Pilih dompetnya dulu.');
      return;
    }

    submittingRef.current = true;
    setSubmitting(true);
    setError('');

    try {
      const result = await payDebt(activeDb, household.id, {
        debt,
        amount: parsedAmount,
        walletId: effectiveWalletId,
        paidBy: currentUserId,
        occurredOn: currentToday,
      });

      if (mountedRef.current) {
        onClose();
      }
      const suffix =
        result.remaining > 0n
          ? `Sisa ${formatRupiah(result.remaining)}.`
          : owe
            ? `Utang ke ${debt.name} lunas.`
            : `${debt.name} sudah melunasi.`;
      say(
        `${owe ? 'Pembayaran ' : 'Penerimaan '}${formatRupiah(parsedAmount)} tercatat. ${suffix}`,
      );
    } catch (err) {
      if (err instanceof RangeError && err.message.startsWith('Lebih besar')) {
        if (mountedRef.current) {
          setError(err.message);
          amountRef.current?.focus();
        }
      } else {
        console.error(err);
        if (mountedRef.current) {
          setError('Belum bisa disimpan. Coba lagi.');
        }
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
      <h2 id={SHEET_TITLE_ID}>
        {owe ? `Bayar utang ke ${debt.name}` : `Terima pembayaran dari ${debt.name}`}
      </h2>
      <p className="meta num">{`Sisa ${formatRupiah(remaining)}.`}</p>
      <form id="dform" noValidate onSubmit={(event) => void handleSubmit(event)}>
        <AmountField
          id="damt"
          label="Jumlah"
          value={amountInput}
          onChange={(next) => {
            setAmountInput(next);
            if (error) setError('');
          }}
          placeholder="250rb"
          autoFocus
          inputRef={amountRef}
        />

        {dailyWallets.length > 0 ? (
          <Chips
            legend={owe ? 'Dibayar dari' : 'Masuk ke'}
            options={dailyWallets.map((w) => ({ value: w.id, label: w.name }))}
            value={effectiveWalletId}
            onChange={(next) => {
              setPickedWalletId(next);
              if (error) setError('');
            }}
          />
        ) : null}

        <p className="err" id="derr" role={error ? 'alert' : undefined}>
          {error}
        </p>

        <div className="sheet-act">
          <button
            type="button"
            className="secondary"
            id="dcancel"
            onClick={onClose}
            disabled={submitting}
          >
            Batal
          </button>
          <button type="submit" className="primary" disabled={submitting}>
            {owe ? 'Catat pembayaran' : 'Catat penerimaan'}
          </button>
        </div>
      </form>
    </>
  );
}
