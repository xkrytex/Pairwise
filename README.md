English | [Bahasa Indonesia](README.id.md)

# Pairwise

Pairwise is a local-first household personal finance Progressive Web App for two partners to track wallets and daily transactions across their own phones and laptops. Every screen reads from IndexedDB on the device so it opens instantly without waiting on a server, while background sync keeps both partners updated through your own free-tier Supabase project.

Status: Stage 1 (core recording) complete. Budgets, recurring bills, savings goals, monthly reports, and Google Sheets export and backup are planned in upcoming stages.

## Stage 1 features

- **Two-partner realtime sync**: Local-first IndexedDB storage backed by Supabase Realtime and an HLC-ordered outbox so offline entries are queued safely and converged without duplicates when reconnected.
- **Pairwise UI and dark theme**: Custom light theme and dark theme ("Ikuti HP", "Terang", "Gelap") with self-hosted Golos Text typography and zero third-party requests.
- **3-step onboarding setup**: Configure fixed payday or irregular start day (with a separate holding wallet), daily wallets with opening balances, and default savings percentage.
- **Quick recording (`Catat`)**: Record expenses or income with Indonesian rupiah shorthand (`25rb`, `1,5jt`, `Rp 150.000`), ranked recent and frequent categories, remembered last wallet, edit support, and soft delete with an undo toast (`Batalkan`).
- **Searchable history (`Riwayat`)**: Search across notes, categories, wallets, and partner names, filter by type or wallet, view day groups with edited and unsent markers, and load previous periods.
- **Wallets (`Dompet`)**: Track daily and holding wallets, move money atomically between wallets with optional bank admin fees (`Pindah uang`), and reconcile actual balances (`Cocokkan saldo`).
- **Settings (`Atur`)**: Admin-managed household members via the `manage-members` Edge Function (create accounts and reset temporary passwords), theme selector, sync status with admin recovery guide, Add to Home Screen instructions, and guarded sign-out when unsent local entries remain.

## Add to Home Screen

Installing Pairwise to your Home Screen is recommended on both phones and laptops, and is especially important on iPhone:

- **iPhone (Safari)**: Safari may clear IndexedDB and local site data if a regular browser tab is not opened for 7 days. Open Pairwise in Safari, tap **Share**, then tap **Add to Home Screen** (`Tambah ke Layar Utama`) and launch Pairwise from the Home Screen icon.
- **Android / Desktop**: Use your browser's install prompt or menu (**Install app** / **Add to Home Screen**) for standalone full-screen use.

## Development and testing

```bash
npm install
npx supabase start
npm run dev
```

Available verification commands:

```bash
npm run typecheck
npm run lint
npm test
npm run test:db
npm run test:int
npm run test:e2e
npm run build
```

## Setup your own instance

Each household runs its own Supabase project and GitHub Pages deployment so your financial data never passes through anyone else's infrastructure.

1. **Create a Supabase project.** Sign up for a free-tier Supabase account (no credit card required) and create a new project. Keep the project URL and the **publishable key** (`sb_publishable_...`) from **Project Settings -> API Keys**. Older projects show a legacy `anon` key instead; either works. Never use the secret key (`sb_secret_...`) or `service_role` key here.
2. **Disable public sign-ups.** In the Supabase dashboard, open **Authentication -> Sign In / Providers** and turn off **Allow new users to sign up**.
3. **Create the first admin account.** Go to **Authentication -> Users -> Add user -> Create new user**, enter the admin's email and password, and check **Auto Confirm User** before saving. You only need to do this once for the first admin account.
4. **Push the database schema and deploy the Edge Function.** Install dependencies (`npm install`), log in to the Supabase CLI, link your remote project, push the migrations, and deploy `manage-members`:

   ```bash
   npx supabase login
   npx supabase link --project-ref <your-project-ref>
   npx supabase db push
   npx supabase functions deploy manage-members
   ```

   No secrets need to be configured manually for `manage-members` because Supabase automatically injects the secret keys for Edge Functions.

5. **Configure GitHub repository variables.** Fork or push this repository to your own GitHub repository, then open **Settings -> Secrets and variables -> Actions -> Variables** and add:
   - `VITE_SUPABASE_URL`: your Supabase project URL
   - `VITE_SUPABASE_ANON_KEY`: your Supabase publishable key (or legacy `anon` key)

   > **Security warning:** NEVER add the Supabase secret key (`sb_secret_...`) or `service_role` key to repository variables, secrets used by the frontend build, or any frontend code. Those keys bypass Row Level Security and belong only in server-side tools.

6. **Enable GitHub Pages.** Open **Settings -> Pages** in your GitHub repository and set **Source** to **GitHub Actions**. Pushing to `main` (or triggering the deploy workflow manually) will build and publish the app.
7. **Add household members and reset passwords inside the app.** Sign in with the admin account, create your household, and finish the 3-step setup. Other household members are added by the admin from **Atur -> Tambah anggota**, and forgotten member passwords are reset by the admin from **Atur**.
