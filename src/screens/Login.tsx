import {
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type MouseEvent,
} from 'react';
import { signIn } from '../auth/session';
import { extractErrorMessage, isNetworkError } from '../sync/transport';
import {
  Hero,
  PasswordField,
  SHEET_TITLE_ID,
  useSheet,
  useToast,
} from '../ui/primitives';

export type LoginProps = {
  onSignedIn?: () => Promise<void> | void;
  notice?: string | null;
};

const EMAIL_PATTERN = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const INVALID_CREDENTIALS_TEXT =
  'Email atau kata sandi salah. Periksa huruf besar dan kecil, lalu coba lagi.';
const OFFLINE_TEXT = 'Belum tersambung ke internet.';
const FALLBACK_ERROR_TEXT = 'Gagal masuk ke akun. Coba lagi beberapa saat lagi.';

function toPlainSignInError(err: unknown): {
  message: string;
  isCredentials: boolean;
} {
  const raw = extractErrorMessage(err);
  const lower = raw.toLowerCase();

  if (
    lower.includes('invalid login credentials') ||
    lower.includes('invalid_credentials') ||
    lower.includes('email atau kata sandi salah')
  ) {
    return {
      message: raw.includes('Email atau kata sandi salah')
        ? raw
        : INVALID_CREDENTIALS_TEXT,
      isCredentials: true,
    };
  }

  if (isNetworkError(err, raw)) {
    return { message: OFFLINE_TEXT, isCredentials: false };
  }

  if (
    lower.includes('supabase') ||
    lower.includes('error') ||
    lower.includes('exception') ||
    lower.includes('email not confirmed') ||
    lower.includes('http')
  ) {
    return { message: FALLBACK_ERROR_TEXT, isCredentials: false };
  }

  return {
    message: raw || FALLBACK_ERROR_TEXT,
    isCredentials: false,
  };
}

export function Login({ onSignedIn, notice }: LoginProps) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const emailRef = useRef<HTMLInputElement | null>(null);
  const passwordRef = useRef<HTMLInputElement | null>(null);
  const { openSheet, closeSheet } = useSheet();
  const { say, setPosition } = useToast();

  useEffect(() => {
    setPosition('top');
    return () => setPosition('above-nav');
  }, [setPosition]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError('');

    const trimmedEmail = email.trim();
    if (!EMAIL_PATTERN.test(trimmedEmail)) {
      setError('Tulis email dengan benar. Contoh: nama@gmail.com.');
      emailRef.current?.focus();
      return;
    }

    if (password.length < 8) {
      setError('Kata sandi minimal 8 karakter.');
      passwordRef.current?.focus();
      return;
    }

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setError(OFFLINE_TEXT);
      return;
    }

    setSubmitting(true);
    try {
      const result = await signIn(trimmedEmail, password);
      if (!result.ok) {
        const mapped = toPlainSignInError(result.message);
        setError(mapped.message);
        if (mapped.isCredentials) {
          passwordRef.current?.focus();
        }
        return;
      }

      say('Kamu sudah masuk.');
      await onSignedIn?.();
    } catch (err) {
      const mapped = toPlainSignInError(err);
      setError(mapped.message);
      if (mapped.isCredentials) {
        passwordRef.current?.focus();
      }
    } finally {
      setSubmitting(false);
    }
  }

  function handleOpenForgot(event: MouseEvent<HTMLButtonElement>) {
    openSheet(
      <>
        <h2 id={SHEET_TITLE_ID}>Lupa kata sandi</h2>
        <p>
          Kata sandi anggota diatur ulang oleh admin rumah tangga dari menu
          Atur. Minta admin membuatkan kata sandi sementara.
        </p>
        <div className="btn-row">
          <button type="button" className="secondary" onClick={closeSheet}>
            Tutup
          </button>
        </div>
      </>,
      event.currentTarget,
    );
  }

  return (
    <>
      <Hero tone="login" title="Pairwise">
        <p className="lead">
          Catatan uang rumah tangga untuk kamu dan pasangan.
        </p>
      </Hero>
      <div className="pad">
        {notice ? (
          <div className="section notice red" role="alert">
            <p className="plain">{notice}</p>
          </div>
        ) : null}
        <form
          id="lform"
          className="section"
          noValidate
          onSubmit={(event) => void handleSubmit(event)}
        >
          <div className="field">
            <label htmlFor="lemail">Email</label>
            <input
              ref={emailRef}
              id="lemail"
              type="email"
              autoComplete="email"
              inputMode="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
            />
          </div>
          <PasswordField
            id="lpw"
            label="Kata sandi"
            value={password}
            onChange={setPassword}
            autoComplete="current-password"
            inputRef={passwordRef}
          />
          <p className="err" id="lerr" role={error ? 'alert' : undefined}>
            {error}
          </p>
          <button type="submit" className="primary" disabled={submitting}>
            Masuk
          </button>
        </form>
        <button type="button" className="textlink" onClick={handleOpenForgot}>
          Lupa kata sandi?
        </button>
        <p className="plain meta">
          Akun dibuat oleh admin rumah tangga. Belum punya akun? Minta admin
          menambahkanmu dari menu Atur.
        </p>
      </div>
    </>
  );
}
