[English](README.md) | Bahasa Indonesia

# Keuangan Rumah Tangga

Aplikasi web progresif untuk pencatatan keuangan rumah tangga bersama antara dua pasangan agar dompet, transaksi, anggaran, tagihan, dan tabungan tercatat rapi di ponsel dan laptop masing-masing. Data tersimpan di perangkat menggunakan IndexedDB, tersinkronisasi lewat project Supabase gratis milik sendiri, dan memiliki cadangan laporan di Google Sheets milik sendiri.

Status: dalam pengembangan (in development).

## Development

```bash
npm install
supabase start
npm run dev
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

   > **Peringatan keamanan:** JANGAN PERNAH memasukkan kunci `service_role` Supabase ke variabel repositori, secret untuk build frontend, atau kode frontend apa pun. Kunci `service_role` melewati Row Level Security dan hanya boleh disimpan di sisi server seperti Script Properties pada Apps Script.

6. **Aktifkan GitHub Pages.** Buka **Settings -> Pages** di repositori GitHub Anda dan pilih **GitHub Actions** pada bagian **Source**. Setiap push ke branch `main` (atau saat workflow deploy dijalankan manual) akan membangun dan menayangkan aplikasi.
7. **Tambah anggota dan atur ulang kata sandi dari dalam aplikasi.** Masuk dengan akun admin lalu buat rumah tangga Anda. Anggota rumah tangga lain ditambahkan oleh admin langsung dari dalam aplikasi (tanpa perlu membuka dashboard Supabase), dan kata sandi anggota yang lupa juga diatur ulang oleh admin dari dalam aplikasi.
