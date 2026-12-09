import { useState } from 'react';
import { signOut } from '../auth/session';
import { Hero } from '../ui/primitives';

export type WaitForAdminProps = {
  adminName: string;
  onSignedOut?: () => void;
};

export function WaitForAdmin({ adminName, onSignedOut }: WaitForAdminProps) {
  const [signingOut, setSigningOut] = useState(false);
  const [pendingConfirm, setPendingConfirm] = useState<number | null>(null);
  const [error, setError] = useState('');

  const resolvedAdminName = adminName.trim() || 'admin';

  async function handleSignOut() {
    setError('');
    setSigningOut(true);
    try {
      const result = await signOut();
      if (result && !result.ok) {
        setPendingConfirm(result.pending);
        return;
      }
      onSignedOut?.();
    } catch {
      setError('Gagal keluar dari akun. Coba lagi.');
    } finally {
      setSigningOut(false);
    }
  }

  async function handleForceSignOut() {
    setError('');
    setSigningOut(true);
    try {
      await signOut({ force: true });
      setPendingConfirm(null);
      onSignedOut?.();
    } catch {
      setError('Gagal keluar dari akun. Coba lagi.');
    } finally {
      setSigningOut(false);
    }
  }

  return (
    <>
      <Hero title="Pairwise">
        <p className="lead">
          Admin rumah tangga belum menyelesaikan penyiapan awal. Minta{' '}
          {resolvedAdminName} membuka Pairwise.
        </p>
      </Hero>
      <div className="pad">
        <div className="section">
          <button
            type="button"
            className="secondary"
            disabled={signingOut}
            onClick={() => void handleSignOut()}
          >
            Keluar dari akun
          </button>
          {pendingConfirm !== null ? (
            <div className="confirm" role="region" aria-label="Konfirmasi keluar">
              <p className="plain" role="alert">
                Ada {pendingConfirm} catatan yang belum terkirim. Keluar tetap?
              </p>
              <div className="btn-row">
                <button
                  type="button"
                  className="danger"
                  disabled={signingOut}
                  onClick={() => void handleForceSignOut()}
                >
                  Keluar tetap
                </button>
                <button
                  type="button"
                  className="secondary"
                  disabled={signingOut}
                  onClick={() => {
                    setPendingConfirm(null);
                    setError('');
                  }}
                >
                  Batal
                </button>
              </div>
            </div>
          ) : null}
          {error ? (
            <p className="err" role="alert">
              {error}
            </p>
          ) : null}
        </div>
      </div>
    </>
  );
}
