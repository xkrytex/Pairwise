import { useEffect, useRef, useState } from 'react';
import { useNavigation, type PendingEarlySalary } from '../app/navigation';
import { getAppDatabase, notifySyncWrite } from '../auth/session';
import type { AppDatabase } from '../db/database';
import type { Household } from '../household/household';
import { formatDateShort, todayIn, type LocalDate } from '../lib/dates';
import { formatRupiah } from '../lib/money';
import { setLastWalletId } from '../lib/recent';
import { writeLocal } from '../sync/local-write';
import {
  SHEET_TITLE_ID,
  useSheet,
  type SheetContextValue,
} from '../ui/primitives';
import { openAllocSheet } from './AllocSheet';

export type EarlySalarySheetProps = {
  pending: PendingEarlySalary;
  nextPayday: LocalDate;
  days: number;
  household: Household;
  currentUserId: string;
  db?: AppDatabase;
  today?: LocalDate;
  onClose: () => void;
};

export type OpenEarlySalarySheetOptions = Omit<
  EarlySalarySheetProps,
  'onClose'
> & {
  openSheet: SheetContextValue['openSheet'];
  closeSheet: SheetContextValue['closeSheet'];
  opener?: HTMLElement;
};

export function openEarlySalarySheet({
  openSheet,
  closeSheet,
  opener,
  ...props
}: OpenEarlySalarySheetOptions): void {
  openSheet(<EarlySalarySheet {...props} onClose={closeSheet} />, opener);
}

export function EarlySalarySheet({
  pending,
  nextPayday,
  days,
  household,
  currentUserId,
  db,
  today,
  onClose,
}: EarlySalarySheetProps) {
  const activeDb = db ?? getAppDatabase();
  const { push, setPendingEarlySalary } = useNavigation();
  const { openSheet } = useSheet();
  const currentToday = today ?? todayIn(household.timezone);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const submittingRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  function handleYes() {
    if (submittingRef.current) {
      return;
    }
    submittingRef.current = true;
    setPendingEarlySalary(pending);
    onClose();
    push('close', { early: '1' });
  }

  async function handleNo() {
    if (submittingRef.current) {
      return;
    }
    submittingRef.current = true;
    setSubmitting(true);
    setError('');

    try {
      const savedTx = await writeLocal(activeDb, 'transactions', {
        id: crypto.randomUUID(),
        household_id: household.id,
        kind: 'income',
        occurred_on: currentToday,
        wallet_id: pending.walletId,
        to_wallet_id: null,
        amount: pending.amount.toString(),
        category_id: pending.categoryId,
        paid_by: pending.paidBy,
        note: pending.note,
        tags: [],
        parent_id: null,
        splits: null,
        goal_id: null,
        rule_id: null,
        deleted_at: null,
        created_at: new Date().toISOString(),
      });

      const wallet = await activeDb.wallets.get(pending.walletId);
      if (wallet && wallet.kind !== 'holding') {
        await setLastWalletId(activeDb, pending.paidBy, pending.walletId);
      }

      notifySyncWrite();

      if (mountedRef.current) {
        openAllocSheet({
          openSheet,
          closeSheet: onClose,
          incomeTxId: savedTx.id,
          household,
          currentUserId,
          db: activeDb,
          today: currentToday,
        });
      }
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
      <h2 id={SHEET_TITLE_ID}>Gaji ini untuk periode baru?</h2>
      <p className="num">
        {`Gajian biasanya ${formatDateShort(nextPayday)}, ${days} hari lagi. Kalau gaji ${formatRupiah(pending.amount)} ini untuk bulan depan, periode sekarang ditutup dulu dan periode baru dimulai hari ini.`}
      </p>
      {error ? (
        <p className="err" role="alert">
          {error}
        </p>
      ) : null}
      <div className="stack-act">
        <button
          type="button"
          className="primary"
          id="eYes"
          data-autofocus=""
          disabled={submitting}
          onClick={handleYes}
        >
          Ya, mulai periode baru hari ini
        </button>
        <button
          type="button"
          className="secondary"
          id="eNo"
          disabled={submitting}
          onClick={() => void handleNo()}
        >
          Bukan, ini uang periode sekarang
        </button>
      </div>
    </>
  );
}
