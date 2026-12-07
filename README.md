English | [Bahasa Indonesia](README.id.md)

# Household Personal Finance

A shared household personal finance Progressive Web App for two partners to track accounts, transactions, budgets, bills, and savings across their own phones and laptops. Data stays local-first in IndexedDB, syncs through your own free-tier Supabase project, and backs up to your own Google Sheets workbook.

Status: in development.

## Development

```bash
npm install
supabase start
npm run dev
```

## Setup your own instance

Each household runs its own Supabase project and GitHub Pages deployment so your financial data never passes through anyone else's infrastructure.

1. **Create a Supabase project.** Sign up for a free-tier Supabase account (no credit card required) and create a new project. Keep the project URL and the **publishable key** (`sb_publishable_...`) from **Project Settings -> API Keys**. Older projects show a legacy `anon` key instead; either works. Never use the secret key (`sb_secret_...`) or `service_role` key here.
2. **Lock down public sign-ups.** In the Supabase dashboard, open **Authentication -> Sign In / Providers** (or **Auth Settings**) and disable **Allow new users to sign up** and **Confirm email**.
3. **Create household user accounts.** Go to **Authentication -> Users -> Add user -> Create new user**, enter each partner's email and password, and check **Auto Confirm User** before saving.
4. **Push the database schema.** Install the Supabase CLI, log in, link your remote project, and apply the migrations:

   ```bash
   supabase login
   supabase link --project-ref <your-project-ref>
   supabase db push
   ```

5. **Configure GitHub repository variables.** Fork or push this repository to your own GitHub repository, then open **Settings -> Secrets and variables -> Actions -> Variables** and add:
   - `VITE_SUPABASE_URL`: your Supabase project URL
   - `VITE_SUPABASE_ANON_KEY`: your Supabase publishable key (or legacy `anon` key)

   > **Security warning:** NEVER add the Supabase `service_role` key to repository variables, secrets used by the frontend build, or any frontend code. The `service_role` key bypasses Row Level Security and belongs only in server-side tools such as Apps Script Script Properties.

6. **Enable GitHub Pages.** Open **Settings -> Pages** in your GitHub repository and set **Source** to **GitHub Actions**. Pushing to `main` (or triggering the deploy workflow manually) will build and publish the app.
7. **Password resets.** Because public sign-ups and email confirmation are disabled, password resets are handled directly by the household admin from **Authentication -> Users** in the Supabase dashboard.
