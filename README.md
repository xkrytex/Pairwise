English | [Bahasa Indonesia](README.id.md)

# Pairwise

Pairwise is a local-first household personal finance Progressive Web App for two partners to track wallets and daily transactions across their own phones and laptops. Every screen reads from IndexedDB on the device so it opens instantly without waiting on a server, while background sync keeps both partners updated through your own free-tier Supabase project.

Status: Stage 2b (installment loan details and debt ratio, debt payoff planner, annual costs, weekly spending summary, savings goals, personal debts/receivables, and admin member removal) complete. Monthly reports and Google Sheets export and backup follow in upcoming stages.

## Features

- **Two-partner realtime sync**: Local-first IndexedDB storage backed by Supabase Realtime and an HLC-ordered outbox so offline entries are queued safely and converged without duplicates when reconnected.
- **Pairwise UI and dark theme**: Custom light theme and dark theme ("Ikuti HP", "Terang", "Gelap") with self-hosted Golos Text typography, custom Pairwise PWA app icons (including maskable icon), and zero third-party requests.
- **5-step onboarding setup**: Configure fixed payday or irregular start day (with a separate holding wallet), daily wallets with opening balances, recurring bills and subscriptions, category spending plans, and default savings share plus existing emergency savings.
- **Home (`Beranda`) with plan road, reminders, and weekly summary**: Live pace indicator showing whether spending stays within plan until payday, visual timeline road with bill markers, local on-device reminders for payday salary, due/overdue bills (with shortfall transfer shortcut), and due annual costs (with partial savings + daily shortfall payment), a Monday-to-Wednesday weekly spending summary card, per-category pace bars, and quick bill payment (`PaySheet`).
- **Plan (`Rencana`)**: Period income overview with 4-part stacked bar (savings, bills and annual costs, daily spending, reserve), installment debt-to-income ratio indicator (with >30% and >40% alerts), editable household income expectations, monthly bills, subscriptions, and installments with optional principal and total-term details (`BillSheet`), annual costs saved monthly (`AnnualSheet`), category plans with safe category deletion and transaction remapping (`CategorySheet`), and end-of-period leftover preference.
- **Savings, debts, and payoff planner (`Tabungan` & `Rencana pelunasan`)**: Track emergency fund (in months of expenses), regular savings goals with routine contributions and reason-required withdrawals, annual cost fund summary, irregular-income holding buffer, active installments, personal debts and receivables (`Utang dan piutang`), and a two-strategy debt payoff simulator comparing highest-interest-first vs. smallest-balance-first with customizable monthly extra payment.
- **Automatic savings share (`Sisihkan ke tabungan`)**: Prompts to set aside the routine or windfall share immediately after recording income (with pending reminder on Home if deferred), splitting across active savings goals and monthly annual-cost funds into the separate savings wallet.
- **Quick recording (`Catat`) with splits and event labels**: Record expenses or income with Indonesian rupiah shorthand (`25rb`, `1,5jt`, `Rp 150.000`), split a single expense across multiple categories with automatic remainder calculation, attach `#event` labels across categories, remember last wallet, edit entries, and soft delete with an undo toast (`Batalkan`).
- **Searchable history (`Riwayat`)**: Search across notes, categories, wallets, partner names, or `#label` prefixes (showing a dedicated label total card across all categories), filter by type or wallet, view day groups with edited and unsent markers, and load previous periods.
- **Close period (`Tutup bulan`) and early salary handling**: Guided end-of-period flow to check unpaid bills, reconcile daily wallets, move remaining daily balances to Dana darurat (or keep in wallets), and start the next period. Recording salary 1 to 5 days before payday offers closing the current period first so salary lands once on day 1 of the new period.
- **Wallets (`Dompet`)**: Track daily wallets separately from savings and holding wallets, move money atomically between wallets with optional bank admin fees (`Pindah uang`), and reconcile actual balances (`Cocokkan saldo`).
- **Settings (`Atur`)**: Admin-managed household members via the `manage-members` Edge Function (create accounts, reset temporary passwords, and remove members while preserving historical transaction names), editable default routine and windfall saving shares (read-only for non-admin members), weekly summary toggle, theme selector, sync status with admin recovery guide, Add to Home Screen instructions, and guarded sign-out when unsent local entries remain.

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
7. **Add household members and reset passwords inside the app.** Sign in with the admin account, create your household, and finish the 5-step setup. Other household members are added by the admin from **Atur -> Tambah anggota**, and forgotten member passwords are reset by the admin from **Atur**.
