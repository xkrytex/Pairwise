import { useState, type FormEvent } from 'react';
import { signIn } from '../auth/session';

export type LoginScreenProps = {
  onSignedIn?: () => Promise<void> | void;
};

export function LoginScreen({ onSignedIn }: LoginScreenProps) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);

    const trimmedEmail = email.trim();
    if (!trimmedEmail || !password) {
      setError('Email dan kata sandi wajib diisi.');
      return;
    }

    setSubmitting(true);
    try {
      const result = await signIn(trimmedEmail, password);
      if (!result.ok) {
        setError(result.message);
        return;
      }
      await onSignedIn?.();
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main>
      <h1>Masuk</h1>
      <form onSubmit={(event) => void handleSubmit(event)}>
        <div>
          <label htmlFor="login-email">Email</label>
          <input
            id="login-email"
            type="email"
            autoComplete="email"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            required
          />
        </div>
        <div>
          <label htmlFor="login-password">Kata sandi</label>
          <input
            id="login-password"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            required
          />
        </div>
        <button type="submit" disabled={submitting}>
          {submitting ? 'Memproses...' : 'Masuk'}
        </button>
      </form>
      {error ? <p role="alert">{error}</p> : null}
      <p>Lupa kata sandi? Minta admin rumah tangga mengatur ulang.</p>
    </main>
  );
}
