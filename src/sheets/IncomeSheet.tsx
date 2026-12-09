import { useEffect, useRef, useState, type FormEvent } from 'react';
import { getAppDatabase, notifySyncWrite } from '../auth/session';
import type { AppDatabase } from '../db/database';
import {
  setMemberIncome,
  type Household,
  type HouseholdMember,
  type HouseholdSupabaseClient,
  type IncomeKind,
  type SetMemberIncomeArgs,
} from '../household/household';
import { formatRupiah, parseRupiah } from '../lib/money';
import { getSupabase } from '../lib/supabase';
import { writeLocal } from '../sync/local-write';
import { extractErrorMessage, isNetworkError } from '../sync/transport';
import {
  AmountField,
  SHEET_TITLE_ID,
  SegmentedControl,
  useToast,
} from '../ui/primitives';

function formatInitialAmount(member: HouseholdMember): string {
  const source =
    member.incomeKind === 'fixed'
      ? member.expectedIncome
      : member.monthlyAllowance;
  if (source === null || source <= 0n) {
    return '';
  }
  return formatRupiah(source).replace(/^-?Rp/, '');
}

export type IncomeSheetProps = {
  household: Household;
  member: HouseholdMember;
  db?: AppDatabase;
  client?: HouseholdSupabaseClient;
  onSaveIncome?: (args: SetMemberIncomeArgs) => Promise<void>;
  onHouseholdUpdated?: () => Promise<void> | void;
  onClose: () => void;
};

export function IncomeSheet({
  household,
  member,
  db,
  client,
  onSaveIncome,
  onHouseholdUpdated,
  onClose,
}: IncomeSheetProps) {
  const activeDb = db ?? getAppDatabase();
  const { say } = useToast();

  const [incomeKind, setIncomeKind] = useState<IncomeKind>(member.incomeKind);
  const [amountInput, setAmountInput] = useState(() =>
    formatInitialAmount(member),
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

  const memberName = member.displayName.trim() || 'Anggota';
  const isFixed = incomeKind === 'fixed';

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submittingRef.current) {
      return;
    }

    const parsedAmount = parseRupiah(amountInput);
    if (parsedAmount === null || parsedAmount <= 0n) {
      setError(
        isFixed
          ? 'Tulis gaji per bulan. Contoh: 8jt.'
          : 'Tulis penghasilan terkecil sebulan. Contoh: 4jt.',
      );
      amountRef.current?.focus();
      return;
    }

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setError(
        'Mengubah uang masuk butuh internet. Coba lagi setelah tersambung.',
      );
      return;
    }

    submittingRef.current = true;
    setSubmitting(true);
    setError('');

    try {
      const args: SetMemberIncomeArgs = {
        householdId: household.id,
        userId: member.userId,
        incomeKind,
        monthlyAllowance: isFixed ? null : parsedAmount,
        expectedIncome: isFixed ? parsedAmount : null,
      };

      if (onSaveIncome) {
        await onSaveIncome(args);
      } else {
        await setMemberIncome(client ?? getSupabase(), args, activeDb);
      }

      if (incomeKind === 'irregular') {
        const currentWallets = await activeDb.wallets
          .where('household_id')
          .equals(household.id)
          .filter((w) => w.deleted_at === null)
          .toArray();
        const hasHolding = currentWallets.some(
          (w) =>
            w.kind === 'holding' &&
            (w.owner_user_id === member.userId || w.owner_user_id === null),
        );
        if (!hasHolding) {
          const nextSortOrder =
            currentWallets.reduce(
              (max, row) => Math.max(max, row.sort_order),
              -1,
            ) + 1;
          const holdingName = `Penampung ${memberName}`.slice(0, 60);
          await writeLocal(activeDb, 'wallets', {
            id: crypto.randomUUID(),
            household_id: household.id,
            name: holdingName,
            kind: 'holding',
            owner_user_id: member.userId,
            currency: 'IDR',
            opening_balance: '0',
            reconciled_on: null,
            sort_order: nextSortOrder,
            deleted_at: null,
            created_at: new Date().toISOString(),
          });
          notifySyncWrite();
        }
      }

      try {
        await onHouseholdUpdated?.();
      } catch {
        // Income update succeeded; parent household reload is best-effort.
      }

      if (mountedRef.current) {
        onClose();
      }
      say('Uang masuk diperbarui.');
    } catch (err) {
      console.error(err);
      if (mountedRef.current) {
        const raw = extractErrorMessage(err);
        if (
          (typeof navigator !== 'undefined' && navigator.onLine === false) ||
          isNetworkError(err, raw)
        ) {
          setError(
            'Mengubah uang masuk butuh internet. Coba lagi setelah tersambung.',
          );
        } else {
          setError('Belum bisa menyimpan uang masuk. Coba lagi.');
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
      <h2 id={SHEET_TITLE_ID}>{`Uang masuk ${memberName}`}</h2>
      <form
        id="iform"
        noValidate
        onSubmit={(event) => void handleSubmit(event)}
      >
        <p className="flabel" id="inc-modeL">
          Penghasilan
        </p>
        <div style={{ marginBottom: '1rem' }}>
          <SegmentedControl
            labelledBy="inc-modeL"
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
            Untuk pekerja lepas, usaha sendiri, atau penghasilan yang berubah
            tiap bulan.
          </p>
        ) : null}

        <AmountField
          id="inc-amt"
          label={
            isFixed
              ? 'Gaji per bulan'
              : 'Penghasilan terkecil sebulan, 6 bulan terakhir'
          }
          value={amountInput}
          onChange={(next) => {
            setAmountInput(next);
            if (error) setError('');
          }}
          placeholder={isFixed ? '8jt' : '4jt'}
          hint={
            isFixed
              ? undefined
              : 'Rencana dibuat dari bulan tersepi supaya tetap cukup saat sepi. Semua uang masuk ditampung dulu di Penampung, lalu jumlah ini diambil setiap awal periode.'
          }
          autoFocus
          inputRef={amountRef}
        />

        <p className="err" id="ierr" role={error ? 'alert' : undefined}>
          {error}
        </p>

        <div className="sheet-act">
          <button
            type="button"
            className="secondary"
            onClick={onClose}
            disabled={submitting}
          >
            Batal
          </button>
          <button type="submit" className="primary" disabled={submitting}>
            Simpan perubahan
          </button>
        </div>
      </form>
    </>
  );
}
