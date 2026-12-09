[English](README.md) | Bahasa Indonesia

# Pairwise

Pairwise adalah Progressive Web App pencatatan keuangan rumah tangga untuk dua pasangan agar dompet dan transaksi harian tercatat rapi di HP dan laptop masing-masing. Semua layar membaca data langsung dari IndexedDB di perangkat sehingga terbuka cepat tanpa menunggu server, sementara sinkronisasi di belakang menjaga data kedua HP tetap sama melalui project Supabase gratis milik sendiri.

Status: Tahap 1 (pencatatan inti) selesai. Rencana belanja, tagihan berulang, tujuan tabungan, laporan bulanan, serta ekspor dan cadangan Google Sheets hadir di tahap berikutnya.

## Fitur Tahap 1

- **Sinkronisasi dua perangkat secara langsung**: Penyimpanan IndexedDB di perangkat dengan Supabase Realtime dan antrean keluar berurutan HLC sehingga catatan saat luring tetap aman dan menyatu tanpa duplikat saat tersambung kembali.
- **Tampilan Pairwise terang dan gelap**: Tema terang dan gelap ("Ikuti HP", "Terang", "Gelap") dengan huruf Golos Text yang di-host sendiri tanpa permintaan ke layanan pihak ketiga.
- **Penyiapan awal 3 langkah**: Atur tanggal gajian tetap atau tanggal mulai periode untuk penghasilan tidak tetap (dengan dompet penampung terpisah), dompet harian beserta saldo awalnya, serta porsi tabungan bawaan.
- **Catat cepat (`Catat`)**: Catat uang keluar atau masuk dengan singkatan rupiah (`25rb`, `1,5jt`, `Rp 150.000`), urutan kategori terbaru dan tersering, dompet terakhir yang diingat, ubah catatan, dan hapus dengan tombol `Batalkan` di toast.
- **Riwayat dengan pencarian (`Riwayat`)**: Cari berdasarkan catatan, kategori, dompet, atau nama pasangan, saring per jenis atau dompet, lihat pengelompokan per hari lengkap dengan tanda diubah dan belum terkirim, serta muat periode sebelumnya.
- **Dompet (`Dompet`)**: Pantau dompet harian dan penampung, pindah uang antar dompet beserta biaya admin bank opsional (`Pindah uang`), dan cocokkan saldo dengan saldo sebenarnya (`Cocokkan saldo`).
- **Pengaturan (`Atur`)**: Pengelolaan anggota oleh admin lewat Edge Function `manage-members` (tambah anggota dan atur ulang kata sandi sementara), pilihan tampilan, status sinkronisasi beserta panduan pemulihan untuk admin, panduan pasang di Layar Utama, dan konfirmasi aman saat keluar jika masih ada catatan yang belum terkirim.

## Pasang di Layar Utama

Memasang Pairwise ke Layar Utama disarankan di HP maupun laptop, dan sangat penting bagi pengguna iPhone:

- **iPhone (Safari)**: Di tab Safari biasa, data situs dan IndexedDB bisa terhapus otomatis kalau tidak dibuka selama 7 hari. Buka Pairwise di Safari, tekan **Bagikan**, lalu pilih **Tambah ke Layar Utama** dan buka Pairwise dari ikon tersebut.
- **Android / Laptop**: Gunakan ajakan pasang browser atau menu browser (**Pasang aplikasi** / **Tambah ke Layar Utama**) untuk memakai Pairwise seperti aplikasi mandiri.

## Pengembangan dan pengujian

```bash
npm install
npx supabase start
npm run dev
```

Perintah verifikasi yang tersedia:

```bash
npm run typecheck
npm run lint
npm test
npm run test:db
npm run test:int
npm run test:e2e
npm run build
```

## Menyiapkan instance sendiri

Setiap rumah tangga menjalankan project Supabase dan deployment GitHub Pages miliknya sendiri agar data keuangan tidak pernah melewati server pihak lain.

1. **Buat project Supabase.** Daftar akun Supabase paket gratis (tanpa kartu kredit) lalu buat project baru. Catat URL project dan **publishable key** (`sb_publishable_...`) dari menu **Project Settings -> API Keys**. Project lama menampilkan kunci `anon` (legacy); keduanya bisa dipakai. Jangan pernah memakai secret key (`sb_secret_...`) atau kunci `service_role` di sini.
2. **Matikan pendaftaran publik.** Di dashboard Supabase, buka **Authentication -> Sign In / Providers** lalu matikan **Allow new users to sign up**.
3. **Buat akun admin pertama.** Buka **Authentication -> Users -> Add user -> Create new user**, masukkan email dan kata sandi admin, lalu centang **Auto Confirm User** sebelum menyimpan. Langkah ini hanya perlu dilakukan sekali untuk akun admin pertama.
4. **Kirim skema database dan deploy Edge Function.** Pasang dependensi (`npm install`), masuk ke Supabase CLI, tautkan project remote Anda, kirim migrasi database, lalu deploy `manage-members`:

   ```bash
   npx supabase login
   npx supabase link --project-ref <project-ref-anda>
   npx supabase db push
   npx supabase functions deploy manage-members
   ```

   Tidak ada secret yang perlu diisi secara manual untuk `manage-members` karena Supabase menyediakan kunci rahasia untuk Edge Functions secara otomatis.

5. **Isi variabel repositori GitHub.** Fork atau push repositori ini ke repositori GitHub Anda sendiri, lalu buka **Settings -> Secrets and variables -> Actions -> Variables** dan tambahkan:
   - `VITE_SUPABASE_URL`: URL project Supabase Anda
   - `VITE_SUPABASE_ANON_KEY`: publishable key Supabase Anda (atau kunci `anon` legacy)

   > **Peringatan keamanan:** JANGAN PERNAH memasukkan secret key Supabase (`sb_secret_...`) atau kunci `service_role` ke variabel repositori, secret untuk build frontend, atau kode frontend apa pun. Kunci tersebut melewati Row Level Security dan hanya boleh disimpan di sisi server.

6. **Aktifkan GitHub Pages.** Buka **Settings -> Pages** di repositori GitHub Anda dan pilih **GitHub Actions** pada bagian **Source**. Setiap push ke branch `main` (atau saat workflow deploy dijalankan manual) akan membangun dan menayangkan aplikasi.
7. **Tambah anggota dan atur ulang kata sandi dari dalam aplikasi.** Masuk dengan akun admin, buat rumah tangga, lalu selesaikan penyiapan awal 3 langkah. Anggota lain ditambahkan oleh admin langsung dari menu **Atur -> Tambah anggota**, dan kata sandi anggota yang lupa juga diatur ulang oleh admin dari menu **Atur**.
