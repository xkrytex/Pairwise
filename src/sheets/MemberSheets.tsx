import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { getAppDatabase, signOut } from '../auth/session';
import type { AppDatabase } from '../db/database';
import type { HouseholdMember } from '../household/household';
import {
  createMember,
  removeMember,
  resetMemberPassword,
} from '../household/members';
import {
  DangerQuiet,
  PasswordField,
  SHEET_TITLE_ID,
  useToast,
} from '../ui/primitives';

const EMAIL_PATTERN = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const MIN_PASSWORD_LENGTH = 8;

export type MemberNewSheetProps = {
  householdId: string;
  onCreated?: () => Promise<void> | void;
  onClose: () => void;
};

export function MemberNewSheet({
  householdId,
  onCreated,
  onClose,
}: MemberNewSheetProps) {
  const { say } = useToast();
  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const submittingRef = useRef(false);
  const mountedRef = useRef(true);
  const nameRef = useRef<HTMLInputElement | null>(null);
  const emailRef = useRef<HTMLInputElement | null>(null);
  const passwordRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submittingRef.current) {
      return;
    }

    const trimmedName = displayName.trim();
    if (!trimmedName) {
      setError('Tulis namanya dulu.');
      nameRef.current?.focus();
      return;
    }

    const trimmedEmail = email.trim();
    if (!EMAIL_PATTERN.test(trimmedEmail)) {
      setError('Email belum benar. Contoh: nama@gmail.com.');
      emailRef.current?.focus();
      return;
    }

    if (password.length < MIN_PASSWORD_LENGTH) {
      setError('Kata sandi sementara minimal 8 karakter.');
      passwordRef.current?.focus();
      return;
    }

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setError(
        'Menambah anggota butuh internet. Coba lagi setelah tersambung.',
      );
      return;
    }

    submittingRef.current = true;
    setSubmitting(true);
    setError('');

    try {
      const result = await createMember(
        householdId,
        trimmedEmail,
        trimmedName,
        password,
      );

      if (!result.ok) {
        if (mountedRef.current) {
          setError(result.message);
        }
        return;
      }

      try {
        await onCreated?.();
      } catch {
        // Member creation succeeded; parent refresh error should not block closing.
      }

      if (mountedRef.current) {
        onClose();
      }
      say(
        `Akun ${trimmedName} dibuat. Berikan email dan kata sandi sementara langsung ke orangnya, jangan lewat grup chat.`,
      );
    } catch (err) {
      console.error(err);
      if (mountedRef.current) {
        setError('Gagal menyimpan. Coba lagi beberapa saat lagi.');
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
      <h2 id={SHEET_TITLE_ID}>Tambah anggota</h2>
      <p className="plain meta">
        Akun dibuat dari sini. Anggota masuk dengan email dan kata sandi
        sementara, lalu menggantinya sendiri.
      </p>

      <form id="uform" noValidate onSubmit={(event) => void handleSubmit(event)}>
        <div className="field">
          <label htmlFor="uname">Nama</label>
          <input
            ref={nameRef}
            id="uname"
            type="text"
            autoComplete="off"
            placeholder="Misalnya: Ibu"
            value={displayName}
            onChange={(event) => {
              setDisplayName(event.target.value);
              if (error) setError('');
            }}
            autoFocus
            data-autofocus=""
          />
        </div>

        <div className="field">
          <label htmlFor="uemail">Email</label>
          <input
            ref={emailRef}
            id="uemail"
            type="email"
            inputMode="email"
            autoComplete="off"
            value={email}
            onChange={(event) => {
              setEmail(event.target.value);
              if (error) setError('');
            }}
          />
        </div>

        <PasswordField
          id="upw"
          label="Kata sandi sementara"
          value={password}
          onChange={(next) => {
            setPassword(next);
            if (error) setError('');
          }}
          autoComplete="new-password"
          hint="Minimal 8 karakter."
          inputRef={passwordRef}
        />

        <p className="err" id="uerr" role={error ? 'alert' : undefined}>
          {error}
        </p>

        <div className="sheet-act">
          <button
            type="button"
            className="secondary"
            id="ucancel"
            onClick={onClose}
            disabled={submitting}
          >
            Batal
          </button>
          <button type="submit" className="primary" disabled={submitting}>
            Buat akun
          </button>
        </div>
      </form>
    </>
  );
}

export type MemberResetSheetProps = {
  householdId: string;
  member: HouseholdMember;
  currentUserId?: string;
  isAdmin?: boolean;
  subtitle?: string;
  onReset?: () => Promise<void> | void;
  onRemoved?: () => Promise<void> | void;
  onClose: () => void;
};

export function MemberResetSheet({
  householdId,
  member,
  currentUserId,
  isAdmin = false,
  subtitle,
  onReset,
  onRemoved,
  onClose,
}: MemberResetSheetProps) {
  const { say } = useToast();
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [removeError, setRemoveError] = useState('');
  const [removing, setRemoving] = useState(false);

  const submittingRef = useRef(false);
  const mountedRef = useRef(true);
  const passwordRef = useRef<HTMLInputElement | null>(null);
  const delAskRef = useRef<HTMLButtonElement | null>(null);
  const delNoRef = useRef<HTMLButtonElement | null>(null);
  const confirmToggledRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!confirmToggledRef.current) {
      return;
    }
    if (confirmRemove) {
      delNoRef.current?.focus();
    } else {
      delAskRef.current?.focus();
    }
  }, [confirmRemove]);

  const memberName = member.displayName.trim() || 'Anggota';
  const canRemove = Boolean(
    isAdmin && currentUserId && member.userId !== currentUserId,
  );
  const busy = submitting || removing;

  async function handleRemove() {
    if (!canRemove || submittingRef.current) {
      return;
    }

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setRemoveError('Menghapus anggota butuh internet.');
      return;
    }

    submittingRef.current = true;
    setRemoving(true);
    setRemoveError('');

    try {
      const result = await removeMember(householdId, member.userId);
      if (!result.ok) {
        if (mountedRef.current) {
          setRemoveError(result.message);
        }
        return;
      }

      try {
        await onRemoved?.();
      } catch {
        // Member removal succeeded; parent refresh error should not block closing.
      }

      if (mountedRef.current) {
        onClose();
      }
      say(`${memberName} dihapus dari rumah tangga.`);
    } catch (err) {
      console.error(err);
      if (mountedRef.current) {
        setRemoveError('Gagal menghapus anggota. Coba lagi beberapa saat lagi.');
      }
    } finally {
      submittingRef.current = false;
      if (mountedRef.current) {
        setRemoving(false);
      }
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submittingRef.current) {
      return;
    }
    setRemoveError('');

    if (password.length < MIN_PASSWORD_LENGTH) {
      setError('Kata sandi sementara minimal 8 karakter.');
      passwordRef.current?.focus();
      return;
    }

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setError('Mengatur ulang kata sandi butuh internet.');
      return;
    }

    submittingRef.current = true;
    setSubmitting(true);
    setError('');

    try {
      const result = await resetMemberPassword(
        householdId,
        member.userId,
        password,
      );

      if (!result.ok) {
        if (mountedRef.current) {
          setError(result.message);
        }
        return;
      }

      try {
        await onReset?.();
      } catch {
        // Password reset succeeded; callback error should not block closing.
      }

      if (mountedRef.current) {
        onClose();
      }
      say(
        `Kata sandi ${memberName} diatur ulang. Berikan kata sandi sementara langsung ke ${memberName}.`,
      );
    } catch (err) {
      console.error(err);
      if (mountedRef.current) {
        setError('Gagal menyimpan. Coba lagi beberapa saat lagi.');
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
      <h2 id={SHEET_TITLE_ID}>{memberName}</h2>
      {subtitle ? <p className="meta">{subtitle}</p> : null}

      <form
        id="rpform"
        noValidate
        onSubmit={(event) => void handleSubmit(event)}
      >
        <PasswordField
          id="rpw"
          label="Kata sandi sementara baru"
          value={password}
          onChange={(next) => {
            setPassword(next);
            if (error) setError('');
          }}
          autoComplete="new-password"
          hint="Minimal 8 karakter."
          autoFocus
          inputRef={passwordRef}
        />

        <p className="err" id="rperr" role={error ? 'alert' : undefined}>
          {error}
        </p>

        <div className="sheet-act">
          <button
            type="button"
            className="secondary"
            id="rpcancel"
            onClick={onClose}
            disabled={busy}
          >
            Batal
          </button>
          <button type="submit" className="primary" disabled={busy}>
            Atur ulang kata sandi
          </button>
        </div>
      </form>

      {canRemove ? (
        confirmRemove ? (
          <div className="confirm" id="delBox">
            <p className="plain">
              {`${memberName} tidak bisa masuk lagi. Catatan yang pernah dibuat tetap tersimpan.`}
            </p>
            {removeError ? (
              <p className="err" role="alert">
                {removeError}
              </p>
            ) : null}
            <div className="sheet-act" style={{ marginTop: '.75rem' }}>
              <button
                ref={delNoRef}
                type="button"
                className="secondary"
                id="delNo"
                onClick={() => {
                  confirmToggledRef.current = true;
                  setRemoveError('');
                  setConfirmRemove(false);
                }}
                disabled={busy}
              >
                Batal
              </button>
              <button
                type="button"
                className="danger"
                id="delYes"
                onClick={() => void handleRemove()}
                disabled={busy}
              >
                Hapus anggota
              </button>
            </div>
          </div>
        ) : (
          <DangerQuiet
            id="delAsk"
            buttonRef={delAskRef}
            label="Hapus dari rumah tangga"
            onClick={() => {
              confirmToggledRef.current = true;
              setError('');
              setRemoveError('');
              setConfirmRemove(true);
            }}
            disabled={busy}
          />
        )
      ) : null}
    </>
  );
}

export type LogoutConfirmSheetProps = {
  db?: AppDatabase;
  initialPending?: number;
  onSignedOut: () => void;
  onClose: () => void;
};

export function LogoutConfirmSheet({
  db,
  initialPending = 0,
  onSignedOut,
  onClose,
}: LogoutConfirmSheetProps) {
  const activeDb = db ?? getAppDatabase();
  const [blockedPending, setBlockedPending] = useState<number | null>(null);
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const submittingRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const livePending = useLiveQuery(async () => {
    try {
      return await activeDb.outbox.count();
    } catch {
      return null;
    }
  }, [activeDb]);

  const pending =
    blockedPending !== null
      ? blockedPending
      : typeof livePending === 'number'
        ? livePending
        : initialPending;

  async function handleConfirm(force: boolean) {
    if (submittingRef.current) {
      return;
    }
    submittingRef.current = true;
    setSubmitting(true);
    setError('');

    try {
      const result = force ? await signOut({ force: true }) : await signOut();
      if (result && !result.ok) {
        if (mountedRef.current) {
          setBlockedPending(result.pending);
        }
        return;
      }

      if (mountedRef.current) {
        onClose();
      }
      onSignedOut();
    } catch (err) {
      console.error(err);
      if (mountedRef.current) {
        setError('Gagal keluar dari akun. Coba lagi.');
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
      <h2 id={SHEET_TITLE_ID}>Keluar dari akun?</h2>
      {pending > 0 ? (
        <p className="notice red">
          <span className="nt">{pending} catatan belum terkirim</span>
          Catatan itu hilang dari HP ini kalau kamu keluar sekarang. Sambungkan
          internet dulu.
        </p>
      ) : (
        <p>
          Catatan yang sudah terkirim tetap tersimpan. Masuk lagi dengan email
          dan kata sandi yang sama.
        </p>
      )}

      {error ? (
        <p className="err" role="alert">
          {error}
        </p>
      ) : null}

      <div className="sheet-act" style={{ marginTop: '.75rem' }}>
        <button
          type="button"
          className="secondary"
          id="lgNo"
          onClick={onClose}
          disabled={submitting}
        >
          Batal
        </button>
        <button
          type="button"
          className={pending > 0 ? 'danger' : 'primary'}
          id="lgYes"
          onClick={() => void handleConfirm(pending > 0)}
          disabled={submitting}
        >
          {pending > 0 ? 'Keluar tetap' : 'Keluar'}
        </button>
      </div>
    </>
  );
}
