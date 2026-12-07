import { defineConfig, devices } from '@playwright/test';
import { loadLocalSupabaseEnv } from './tests/helpers/local-supabase';

const { supabaseUrl, supabaseAnonKey } = loadLocalSupabaseEnv();

const serverEnv: Record<string, string> = {};
for (const [key, value] of Object.entries(process.env)) {
  if (typeof value === 'string') {
    serverEnv[key] = value;
  }
}
serverEnv.VITE_SUPABASE_URL = supabaseUrl;
serverEnv.VITE_SUPABASE_ANON_KEY = supabaseAnonKey;

export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 60_000,
  expect: {
    timeout: 10_000,
  },
  use: {
    baseURL: 'http://127.0.0.1:4173',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
  webServer: {
    command:
      'npm run build && npm run preview -- --host 127.0.0.1 --port 4173 --strictPort',
    url: 'http://127.0.0.1:4173',
    reuseExistingServer: false,
    timeout: 120_000,
    env: serverEnv,
  },
});
