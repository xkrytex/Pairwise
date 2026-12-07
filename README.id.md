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
2. **Matikan pendaftaran umum.** Di dashboard Supabase, buka **Authentication -> Sign In / Providers** (atau **Auth Settings**), lalu matikan **Allow new users to sign up** dan **Confirm email**.
3. **Buat akun pengguna rumah tangga.** Buka **Authentication -> Users -> Add user -> Create new user**, masukkan email dan kata sandi masing-masing pasangan, dan centang **Auto Confirm User** sebelum menyimpan.
4. **Jalankan migrasi database.** Pasang Supabase CLI, masuk ke akun Supabase, tautkan project remote Anda, lalu kirim migrasi:

   ```bash
   supabase login
   supabase link --project-ref <project-ref-anda>
   supabase db push
   ```

5. **Isi variabel repositori GitHub.** Fork atau push repositori ini ke repositori GitHub Anda sendiri, lalu buka **Settings -> Secrets and variables -> Actions -> Variables** dan tambahkan:
   - `VITE_SUPABASE_URL`: URL project Supabase Anda
   - `VITE_SUPABASE_ANON_KEY`: publishable key Supabase Anda (atau kunci `anon` legacy)

   > **Peringatan keamanan:** JANGAN PERNAH memasukkan kunci `service_role` Supabase ke variabel repositori, secret untuk build frontend, atau kode frontend apa pun. Kunci `service_role` melewati Row Level Security dan hanya boleh disimpan di sisi server seperti Script Properties pada Apps Script.

6. **Aktifkan GitHub Pages.** Buka **Settings -> Pages** di repositori GitHub Anda dan pilih **GitHub Actions** pada bagian **Source**. Setiap push ke branch `main` (atau saat workflow deploy dijalankan manual) akan membangun dan menayangkan aplikasi.
7. **Reset kata sandi.** Karena pendaftaran umum dan konfirmasi email dimatikan, reset kata sandi dilakukan langsung oleh admin rumah tangga dari menu **Authentication -> Users** di dashboard Supabase.
