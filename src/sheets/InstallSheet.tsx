import { useEffect, useRef, useState } from 'react';
import { useInstallPrompt } from '../app/install';
import { SHEET_TITLE_ID } from '../ui/primitives';

export type InstallSheetProps = {
  onClose: () => void;
  canPrompt?: boolean;
  onPrompt?: () => Promise<void> | void;
};

export function InstallSheet({
  onClose,
  canPrompt: canPromptProp,
  onPrompt: onPromptProp,
}: InstallSheetProps) {
  const installPrompt = useInstallPrompt();
  const [installing, setInstalling] = useState(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const canPrompt = canPromptProp ?? installPrompt.canPrompt;
  const runPrompt = onPromptProp ?? installPrompt.prompt;

  async function handleInstallNow() {
    if (installing) {
      return;
    }
    setInstalling(true);
    try {
      await runPrompt();
    } catch {
      // Browser install prompt rejections or cancellations should close cleanly without unhandled errors.
    } finally {
      if (mountedRef.current) {
        setInstalling(false);
        onClose();
      }
    }
  }

  return (
    <>
      <h2 id={SHEET_TITLE_ID}>Pasang di Layar Utama iPhone</h2>
      <p>Buka Pairwise di Safari, lalu:</p>
      <ol className="olist">
        <li>
          <span>
            Tekan tombol <strong>Bagikan</strong>, ikon kotak dengan panah ke
            atas, di bagian bawah layar.
          </span>
        </li>
        <li>
          <span>
            Gulir ke bawah, pilih <strong>Tambah ke Layar Utama</strong>.
          </span>
        </li>
        <li>
          <span>
            Tekan <strong>Tambah</strong>. Setelah itu buka Pairwise dari ikon
            baru di Layar Utama, bukan dari Safari.
          </span>
        </li>
      </ol>
      <p className="plain meta" style={{ marginTop: '.5rem' }}>
        Di Android, buka menu titik tiga di Chrome, lalu pilih Instal aplikasi.
      </p>
      <div
        className="sheet-act"
        style={{
          marginTop: '1rem',
          ...(canPrompt ? {} : { gridTemplateColumns: '1fr' }),
        }}
      >
        <button type="button" className="secondary" onClick={onClose}>
          Tutup
        </button>
        {canPrompt ? (
          <button
            type="button"
            className="primary"
            disabled={installing}
            onClick={() => void handleInstallNow()}
          >
            Pasang sekarang
          </button>
        ) : null}
      </div>
    </>
  );
}
