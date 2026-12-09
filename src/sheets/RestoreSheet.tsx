import { SHEET_TITLE_ID } from '../ui/primitives';

export type RestoreSheetProps = {
  onClose: () => void;
};

export function RestoreSheet({ onClose }: RestoreSheetProps) {
  return (
    <>
      <h2 id={SHEET_TITLE_ID}>Menyalakan sinkron lagi</h2>
      <p>
        Pairwise menyimpan data bersama di Supabase, layanan database gratis
        milikmu. Kalau seminggu tidak ada yang membuka Pairwise, Supabase
        menghentikan project-nya sementara. Data tidak hilang.
      </p>
      <ol className="olist">
        <li>
          <span>
            Buka <strong>supabase.com</strong> di browser, lalu masuk dengan
            akun yang dipakai saat menyiapkan Pairwise.
          </span>
        </li>
        <li>
          <span>Pilih project Pairwise.</span>
        </li>
        <li>
          <span>
            Tekan <strong>Restore project</strong>, lalu tunggu beberapa menit
            sampai statusnya aktif.
          </span>
        </li>
      </ol>
      <p className="plain meta" style={{ marginTop: '.5rem' }}>
        Setelah itu buka Pairwise lagi. Catatan yang menunggu dikirim otomatis.
        Hanya admin yang melihat petunjuk ini.
      </p>
      <div
        className="sheet-act"
        style={{ marginTop: '1rem', gridTemplateColumns: '1fr' }}
      >
        <button type="button" className="secondary" onClick={onClose}>
          Tutup
        </button>
      </div>
    </>
  );
}
