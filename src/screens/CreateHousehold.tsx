import { useRef, useState, type FormEvent } from 'react';
import { createHousehold } from '../household/household';
import { extractErrorMessage, isNetworkError } from '../sync/transport';
import { Hero } from '../ui/primitives';

export type CreateHouseholdProps = {
  onCreated?: (householdId: string) => Promise<void> | void;
};

const OFFLINE_ERROR_TEXT = 'Belum tersambung ke internet.';

function toPlainCreateError(err: unknown): string {
  const raw = extractErrorMessage(err);
  if (isNetworkError(err, raw)) {
    return OFFLINE_ERROR_TEXT;
  }
  const lower = raw.toLowerCase();
  if (lower.includes('already_in_household')) {
    return 'Akun ini sudah tergabung di rumah tangga.';
  }
  if (lower.includes('unauthenticated')) {
    return 'Sesi masuk sudah berakhir. Masuk ulang lalu coba lagi.';
  }
  return 'Gagal membuat rumah tangga. Coba lagi beberapa saat lagi.';
}

export function CreateHousehold({ onCreated }: CreateHouseholdProps) {
  const [householdName, setHouseholdName] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const householdRef = useRef<HTMLInputElement | null>(null);
  const displayRef = useRef<HTMLInputElement | null>(null);
  const submittingRef = useRef(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting || submittingRef.current) {
      return;
    }
    setError('');

    const trimmedHousehold = householdName.trim();
    if (!trimmedHousehold) {
      setError('Tulis nama rumah tangga dulu.');
      householdRef.current?.focus();
      return;
    }
    if (trimmedHousehold.length > 60) {
      setError('Nama rumah tangga maksimal 60 karakter.');
      householdRef.current?.focus();
      return;
    }

    const trimmedDisplay = displayName.trim();
    if (!trimmedDisplay) {
      setError('Tulis namamu dulu.');
      displayRef.current?.focus();
      return;
    }
    if (trimmedDisplay.length > 60) {
      setError('Namamu maksimal 60 karakter.');
      displayRef.current?.focus();
      return;
    }

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setError(OFFLINE_ERROR_TEXT);
      return;
    }

    submittingRef.current = true;
    setSubmitting(true);
    try {
      const householdId = await createHousehold(
        trimmedHousehold,
        trimmedDisplay,
      );
      await onCreated?.(householdId);
    } catch (err) {
      setError(toPlainCreateError(err));
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  }

  return (
    <>
      <Hero tone="login" title="Buat rumah tangga">
        <p className="lead">Mulai dengan memberi nama rumah tangga dan namamu.</p>
      </Hero>
      <div className="pad">
        <form
          className="section"
          noValidate
          onSubmit={(event) => void handleSubmit(event)}
        >
          <div className="field">
            <label htmlFor="ch-name">Nama rumah tangga</label>
            <input
              ref={householdRef}
              id="ch-name"
              type="text"
              autoComplete="organization"
              value={householdName}
              onChange={(event) => {
                setHouseholdName(event.target.value);
                if (error) setError('');
              }}
            />
          </div>
          <div className="field">
            <label htmlFor="ch-display">Namamu</label>
            <input
              ref={displayRef}
              id="ch-display"
              type="text"
              autoComplete="name"
              value={displayName}
              onChange={(event) => {
                setDisplayName(event.target.value);
                if (error) setError('');
              }}
            />
          </div>
          <p className="err" role={error ? 'alert' : undefined}>
            {error}
          </p>
          <button type="submit" className="primary" disabled={submitting}>
            Buat rumah tangga
          </button>
        </form>
      </div>
    </>
  );
}
