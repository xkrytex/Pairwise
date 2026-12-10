[English](README.md) | Bahasa Indonesia

# Pairwise

Pairwise adalah Progressive Web App pencatatan keuangan rumah tangga untuk dua pasangan agar dompet dan transaksi harian tercatat rapi di HP dan laptop masing-masing. Semua layar membaca data langsung dari IndexedDB di perangkat sehingga terbuka cepat tanpa menunggu server, sementara sinkronisasi di belakang menjaga data kedua HP tetap sama melalui project Supabase gratis milik sendiri.

Status: Tahap 2b (rincian pinjaman dan porsi cicilan, rencana pelunasan utang, biaya tahunan, ringkasan mingguan, halaman tabungan, utang dan piutang ke orang, serta hapus anggota) selesai. Laporan bulanan serta ekspor dan cadangan Google Sheets hadir di tahap berikutnya.

## Fitur

- **Sinkronisasi dua perangkat secara langsung**: Penyimpanan IndexedDB di perangkat dengan Supabase Realtime dan antrean keluar berurutan HLC sehingga catatan saat luring tetap aman dan menyatu tanpa duplikat saat tersambung kembali.
- **Tampilan Pairwise terang dan gelap**: Tema terang dan gelap ("Ikuti HP", "Terang", "Gelap") dengan huruf Golos Text yang di-host sendiri, ikon aplikasi PWA Pairwise lengkap (termasuk ikon maskable), tanpa permintaan ke layanan pihak ketiga.
- **Penyiapan awal 5 langkah**: Atur tanggal gajian tetap atau tanggal mulai periode untuk penghasilan tidak tetap (dengan dompet penampung terpisah), dompet harian beserta saldo awalnya, tagihan rutin dan langganan, rencana belanja per kategori, serta porsi tabungan bawaan dan tabungan yang sudah ada.
- **Beranda (`Beranda`) dengan jalur rencana, pengingat, dan ringkasan mingguan**: Indikator laju belanja untuk melihat apakah rencana cukup sampai gajian, jalur visual periode dengan penanda tagihan, pengingat di perangkat untuk hari gajian, tagihan jatuh tempo (lengkap dengan pintasan pindah uang saat saldo kurang), dan biaya tahunan jatuh tempo (dengan pembayaran dari dana tabungan ditambah kekurangan dari dompet harian), kartu ringkasan pengeluaran minggu lalu (Senin sampai Rabu), batang laju per kategori, serta catat bayar tagihan cepat (`PaySheet`).
- **Rencana (`Rencana`)**: Ringkasan uang masuk periode dengan batang pembagian 4 bagian (tabungan, tagihan dan biaya tahunan, belanja harian, cadangan), indikator porsi cicilan terhadap uang masuk (dengan peringatan di atas 30% dan 40%), ubah perkiraan uang masuk anggota, kelola tagihan bulanan, langganan, dan cicilan beserta rincian pinjaman awal opsional (`BillSheet`), kelola biaya tahunan yang disisihkan tiap bulan (`AnnualSheet`), atur rencana per kategori dengan hapus kategori aman disertai pemindahan transaksi (`CategorySheet`), dan pilihan perlakuan sisa akhir bulan.
- **Tabungan, utang ke orang, dan rencana pelunasan (`Tabungan` & `Rencana pelunasan`)**: Pantau Dana darurat (dalam hitungan bulan pengeluaran), tujuan tabungan rutin dengan pengambilan yang wajib mencantumkan alasan, ringkasan dana biaya tahunan, dompet penampung penghasilan tidak tetap, daftar cicilan aktif, utang dan piutang ke orang, serta simulasi pelunasan utang dua cara (bunga tertinggi dulu dibanding utang terkecil dulu) dengan tambahan bayar per bulan yang bisa diubah.
- **Sisihkan tabungan otomatis (`Sisihkan ke tabungan`)**: Tawaran langsung untuk menyisihkan porsi rutin atau uang tak terduga setiap uang masuk dicatat (dengan pengingat di Beranda kalau ditunda), dibagi ke tujuan tabungan aktif dan dana biaya tahunan ke dompet tabungan terpisah.
- **Catat cepat (`Catat`) dengan pecahan kategori dan label acara**: Catat uang keluar atau masuk dengan singkatan rupiah (`25rb`, `1,5jt`, `Rp 150.000`), pecah satu belanja ke beberapa kategori dengan pengisian sisa otomatis, tambahkan label `#acara` lintas kategori, ingat dompet terakhir, ubah catatan, dan hapus dengan tombol `Batalkan` di toast.
- **Riwayat dengan pencarian (`Riwayat`)**: Cari berdasarkan catatan, kategori, dompet, nama pasangan, atau awalan `#label` (menampilkan kartu total khusus label dari semua kategori), saring per jenis atau dompet, lihat pengelompokan per hari lengkap dengan tanda diubah dan belum terkirim, serta muat periode sebelumnya.
- **Tutup bulan (`Tutup bulan`) dan gaji masuk lebih awal**: Alur terpandu di akhir periode untuk mengecek tagihan yang belum dibayar, mencocokkan saldo dompet harian, memindahkan sisa ke Dana darurat (atau membiarkannya di dompet), dan memulai periode baru. Mencatat gaji 1 sampai 5 hari sebelum tanggal gajian menawarkan menutup periode berjalan lebih dulu agar gaji tercatat sekali di hari pertama periode baru.
- **Dompet (`Dompet`)**: Pantau dompet harian terpisah dari dompet tabungan dan penampung, pindah uang antar dompet beserta biaya admin bank opsional (`Pindah uang`), dan cocokkan saldo dengan saldo sebenarnya (`Cocokkan saldo`).
- **Pengaturan (`Atur`)**: Pengelolaan anggota oleh admin lewat Edge Function `manage-members` (tambah anggota, atur ulang kata sandi sementara, dan hapus anggota sambil tetap menjaga nama pada catatan lama), ubah porsi tabungan rutin dan tak terduga bawaan (hanya baca untuk anggota biasa), sakelar ringkasan mingguan, pilihan tampilan, status sinkronisasi beserta panduan pemulihan untuk admin, panduan pasang di Layar Utama, dan konfirmasi aman saat keluar jika masih ada catatan yang belum terkirim.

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
7. **Tambah anggota dan atur ulang kata sandi dari dalam aplikasi.** Masuk dengan akun admin, buat rumah tangga, lalu selesaikan penyiapan awal 5 langkah. Anggota lain ditambahkan oleh admin langsung dari menu **Atur -> Tambah anggota**, dan kata sandi anggota yang lupa juga diatur ulang oleh admin dari menu **Atur**.
