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

   > **Security warning:** NEVER add the Supabase `service_role` key to repository variables, secrets used by the frontend build, or any frontend code. The `service_role` key bypasses Row Level Security and belongs only in server-side tools such as Apps Script Script Properties.

6. **Enable GitHub Pages.** Open **Settings -> Pages** in your GitHub repository and set **Source** to **GitHub Actions**. Pushing to `main` (or triggering the deploy workflow manually) will build and publish the app.
7. **Add household members and reset passwords inside the app.** Sign in with the admin account and create your household. Other household members are added by the admin directly from inside the app (no Supabase dashboard needed), and forgotten member passwords are also reset by the admin from inside the app.
