import fs from 'node:fs';
import path from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Browser, type Page } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { seedCategories } from '../../src/household/defaults';
import {
  createHousehold,
  updateHouseholdSetup,
} from '../../src/household/household';
import { addDays, todayIn } from '../../src/lib/dates';
import { periodFor } from '../../src/lib/period';
import { writeLocal } from '../../src/sync/local-write';
import {
  createAdminClient,
  createDeviceForUser,
  createTestUser,
  disposeDevice,
  type TestUser,
} from '../helpers/local-supabase';

const SCREENSHOT_DIR = path.resolve(process.cwd(), 'test-results', 'visual');

type MatrixCase = {
  width: 360 | 1280;
  height: number;
  theme: 'light' | 'dark';
  fontScale: '100%' | '200%';
  label: string;
};

const MATRIX: ReadonlyArray<MatrixCase> = [
  { width: 360, height: 800, theme: 'light', fontScale: '100%', label: 'm360-light' },
  { width: 360, height: 800, theme: 'dark', fontScale: '100%', label: 'm360-dark' },
  { width: 360, height: 800, theme: 'light', fontScale: '200%', label: 'm360-light-big' },
  { width: 360, height: 800, theme: 'dark', fontScale: '200%', label: 'm360-dark-big' },
  { width: 1280, height: 960, theme: 'light', fontScale: '100%', label: 'd1280-light' },
  { width: 1280, height: 960, theme: 'dark', fontScale: '100%', label: 'd1280-dark' },
  { width: 1280, height: 960, theme: 'light', fontScale: '200%', label: 'd1280-light-big' },
  { width: 1280, height: 960, theme: 'dark', fontScale: '200%', label: 'd1280-dark-big' },
];

type StorageState = Awaited<
  ReturnType<Awaited<ReturnType<Browser['newContext']>>['storageState']>
>;

async function applyFontScale(
  page: Page,
  fontScale: '100%' | '200%',
): Promise<void> {
  await page.evaluate(async (scale) => {
    document.documentElement.style.fontSize = scale;
    await document.fonts.ready;
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
  }, fontScale);
}

async function verifyView(
  page: Page,
  options: {
    combo: MatrixCase;
    viewName: string;
    hasHero: boolean;
    fullPage: boolean;
    checkSheetOverflow?: boolean;
  },
): Promise<void> {
  const { combo, viewName, hasHero, fullPage, checkSheetOverflow } = options;

  const fontLoaded = await page.evaluate(() =>
    document.fonts.check('700 16px "Golos Text"'),
  );
  expect(fontLoaded).toBe(true);

  const docTheme = await page.evaluate(
    () => document.documentElement.dataset.theme,
  );
  expect(docTheme).toBe(combo.theme);

  const overflow = await page.evaluate(() => {
    const nav = document.querySelector<HTMLElement>('.nav');
    const sheet = document.querySelector<HTMLElement>('.sheet.on');
    return {
      docScrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
      navOverflow: nav ? nav.scrollWidth > nav.clientWidth + 1 : false,
      sheetOverflow: sheet ? sheet.scrollWidth > sheet.clientWidth + 1 : false,
    };
  });
  expect(overflow.docScrollWidth).toBeLessThanOrEqual(overflow.innerWidth);
  expect(overflow.navOverflow).toBe(false);
  if (checkSheetOverflow) {
    expect(overflow.sheetOverflow).toBe(false);
  }

  if (combo.theme === 'dark' && hasHero) {
    const colors = await page.evaluate(() => {
      const hero = document.querySelector<HTMLElement>('.hero');
      return {
        heroBg: hero ? getComputedStyle(hero).backgroundColor : null,
        bodyBg: getComputedStyle(document.body).backgroundColor,
      };
    });
    expect(colors.heroBg).not.toBeNull();
    expect(colors.heroBg).not.toBe(colors.bodyBg);
  }

  const axeResults = await new AxeBuilder({ page }).analyze();
  expect(
    axeResults.violations,
    `Axe violations on ${combo.label}-${viewName}: ${JSON.stringify(axeResults.violations.map((v) => v.id))}`,
  ).toEqual([]);

  await page.screenshot({
    path: path.join(SCREENSHOT_DIR, `${combo.label}-${viewName}.png`),
    fullPage,
  });
}

async function signInAndCaptureState(
  browser: Browser,
  email: string,
  password: string,
  readySelectorText: string,
): Promise<StorageState> {
  const context = await browser.newContext({
    viewport: { width: 360, height: 800 },
  });
  const page = await context.newPage();
  try {
    await page.goto('/');
    await page.getByLabel('Email', { exact: true }).fill(email);
    await page.getByLabel('Kata sandi', { exact: true }).fill(password);
    await page.getByRole('button', { name: 'Masuk', exact: true }).click();
    await expect(page.getByText(readySelectorText)).toBeVisible({
      timeout: 15_000,
    });
    return await context.storageState();
  } finally {
    await context.close();
  }
}

test.describe.serial('Stage 1 visual, accessibility, and keyboard verification', () => {
  const suffix = crypto.randomUUID().slice(0, 8);
  const password = `VisualPass-${suffix}!`;

  let admin: SupabaseClient | null = null;
  const createdUserIds: string[] = [];
  const createdHouseholdIds: string[] = [];

  let setupUser: TestUser;
  let mainAdminUser: TestUser;
  let mainPartnerUser: TestUser;
  let setupStorageState: StorageState;
  let mainStorageState: StorageState;

  test.beforeAll(async ({ browser }) => {
    fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
    admin = createAdminClient();

    setupUser = await createTestUser(
      admin,
      `visual-setup-${suffix}@example.com`,
      password,
    );
    createdUserIds.push(setupUser.id);

    mainAdminUser = await createTestUser(
      admin,
      `visual-admin-${suffix}@example.com`,
      password,
    );
    createdUserIds.push(mainAdminUser.id);

    mainPartnerUser = await createTestUser(
      admin,
      `visual-partner-${suffix}@example.com`,
      password,
    );
    createdUserIds.push(mainPartnerUser.id);

    // 1. Seed unfinished-setup household for Setup screen screenshots
    const setupDevice = await createDeviceForUser(setupUser, 'visual-setup');
    try {
      const setupHhId = await createHousehold(
        'Keluarga Awal',
        'Andi',
        setupDevice.client,
      );
      createdHouseholdIds.push(setupHhId);
    } finally {
      await disposeDevice(setupDevice);
    }

    // 2. Seed completed household with realistic Indonesian sample data
    const mainDevice = await createDeviceForUser(mainAdminUser, 'visual-main');
    try {
      const mainHhId = await createHousehold(
        'Keluarga Harmoni',
        'Budi',
        mainDevice.client,
      );
      createdHouseholdIds.push(mainHhId);

      const { error: addErr } = await mainDevice.client.rpc('add_member', {
        p_household_id: mainHhId,
        p_email: mainPartnerUser.email,
        p_display_name: 'Rina',
      });
      if (addErr) {
        throw new Error(`add_member failed: ${addErr.message}`);
      }

      const { error: incomeErr } = await mainDevice.client.rpc(
        'set_member_income',
        {
          p_household_id: mainHhId,
          p_user_id: mainPartnerUser.id,
          p_income_kind: 'irregular',
          p_monthly_allowance: '1500000',
        },
      );
      if (incomeErr) {
        throw new Error(`set_member_income failed: ${incomeErr.message}`);
      }

      await updateHouseholdSetup(
        mainDevice.client,
        mainHhId,
        {
          payday: 25,
          settings: {
            setupDone: true,
            savePct: 20,
            periodMode: 'payday',
          },
        },
        mainDevice.db,
      );

      await seedCategories(mainDevice.db, mainHhId, []);
      const cats = await mainDevice.db.categories.toArray();
      const findCat = (name: string) => {
        const match = cats.find((c) => c.name === name);
        if (!match) {
          throw new Error(`Missing seeded category: ${name}`);
        }
        return match;
      };

      const dapur = findCat('Dapur');
      const jajan = findCat('Jajan');
      const transport = findCat('Transportasi');
      const gaji = findCat('Gaji');

      const today = todayIn('Asia/Jakarta');
      const period = periodFor(25, today);
      const prevDay = today > period.start ? addDays(today, -1) : today;
      const baseMs = Date.now() - 120_000;

      const bca = await writeLocal(
        mainDevice.db,
        'wallets',
        {
          id: crypto.randomUUID(),
          household_id: mainHhId,
          name: 'BCA Kamu',
          kind: 'bank',
          owner_user_id: null,
          currency: 'IDR',
          opening_balance: '4850000',
          reconciled_on: today,
          sort_order: 0,
          deleted_at: null,
          created_at: new Date(baseMs).toISOString(),
        },
        baseMs,
      );

      const tunai = await writeLocal(
        mainDevice.db,
        'wallets',
        {
          id: crypto.randomUUID(),
          household_id: mainHhId,
          name: 'Tunai',
          kind: 'cash',
          owner_user_id: null,
          currency: 'IDR',
          opening_balance: '350000',
          reconciled_on: null,
          sort_order: 1,
          deleted_at: null,
          created_at: new Date(baseMs + 100).toISOString(),
        },
        baseMs + 100,
      );

      const gopay = await writeLocal(
        mainDevice.db,
        'wallets',
        {
          id: crypto.randomUUID(),
          household_id: mainHhId,
          name: 'GoPay',
          kind: 'ewallet',
          owner_user_id: null,
          currency: 'IDR',
          opening_balance: '275000',
          reconciled_on: null,
          sort_order: 2,
          deleted_at: null,
          created_at: new Date(baseMs + 200).toISOString(),
        },
        baseMs + 200,
      );

      await writeLocal(
        mainDevice.db,
        'wallets',
        {
          id: crypto.randomUUID(),
          household_id: mainHhId,
          name: 'Penampung Rina',
          kind: 'holding',
          owner_user_id: mainPartnerUser.id,
          currency: 'IDR',
          opening_balance: '1500000',
          reconciled_on: null,
          sort_order: 3,
          deleted_at: null,
          created_at: new Date(baseMs + 300).toISOString(),
        },
        baseMs + 300,
      );

      await writeLocal(
        mainDevice.db,
        'transactions',
        {
          id: crypto.randomUUID(),
          household_id: mainHhId,
          kind: 'income',
          occurred_on: period.start,
          wallet_id: bca.id,
          to_wallet_id: null,
          amount: '8000000',
          category_id: gaji.id,
          paid_by: mainAdminUser.id,
          note: 'Gaji bulan ini',
          tags: [],
          parent_id: null,
          deleted_at: null,
          created_at: new Date(baseMs + 1_000).toISOString(),
        },
        baseMs + 1_000,
      );

      await writeLocal(
        mainDevice.db,
        'transactions',
        {
          id: crypto.randomUUID(),
          household_id: mainHhId,
          kind: 'transfer',
          occurred_on: prevDay,
          wallet_id: bca.id,
          to_wallet_id: tunai.id,
          amount: '200000',
          category_id: null,
          paid_by: mainAdminUser.id,
          note: 'Tarik tunai',
          tags: [],
          parent_id: null,
          deleted_at: null,
          created_at: new Date(baseMs + 2_000).toISOString(),
        },
        baseMs + 2_000,
      );

      await writeLocal(
        mainDevice.db,
        'transactions',
        {
          id: crypto.randomUUID(),
          household_id: mainHhId,
          kind: 'expense',
          occurred_on: prevDay,
          wallet_id: tunai.id,
          to_wallet_id: null,
          amount: '45000',
          category_id: jajan.id,
          paid_by: mainPartnerUser.id,
          note: 'Kopi dan jajanan',
          tags: [],
          parent_id: null,
          deleted_at: null,
          created_at: new Date(baseMs + 3_000).toISOString(),
        },
        baseMs + 3_000,
      );

      await writeLocal(
        mainDevice.db,
        'transactions',
        {
          id: crypto.randomUUID(),
          household_id: mainHhId,
          kind: 'expense',
          occurred_on: prevDay,
          wallet_id: gopay.id,
          to_wallet_id: null,
          amount: '38000',
          category_id: transport.id,
          paid_by: mainAdminUser.id,
          note: 'Bensin motor',
          tags: [],
          parent_id: null,
          deleted_at: null,
          created_at: new Date(baseMs + 4_000).toISOString(),
        },
        baseMs + 4_000,
      );

      await writeLocal(
        mainDevice.db,
        'transactions',
        {
          id: crypto.randomUUID(),
          household_id: mainHhId,
          kind: 'expense',
          occurred_on: today,
          wallet_id: bca.id,
          to_wallet_id: null,
          amount: '145000',
          category_id: dapur.id,
          paid_by: mainPartnerUser.id,
          note: 'Belanja sayur dan lauk',
          tags: [],
          parent_id: null,
          deleted_at: null,
          created_at: new Date(baseMs + 5_000).toISOString(),
        },
        baseMs + 5_000,
      );

      await mainDevice.engine.syncNow();
      expect(mainDevice.statusStore.get().state).toBe('synced');
    } finally {
      await disposeDevice(mainDevice);
    }

    setupStorageState = await signInAndCaptureState(
      browser,
      setupUser.email,
      setupUser.password,
      'Langkah 1 dari 3',
    );
    mainStorageState = await signInAndCaptureState(
      browser,
      mainAdminUser.email,
      mainAdminUser.password,
      'Uang keluar Rp228.000',
    );
  });

  test.afterAll(async () => {
    if (!admin) {
      return;
    }
    for (const householdId of createdHouseholdIds) {
      await admin.from('households').delete().eq('id', householdId);
    }
    await Promise.allSettled(
      createdUserIds.map((userId) => admin!.auth.admin.deleteUser(userId)),
    );
  });

  for (const combo of MATRIX) {
    test(`all 7 views pass axe, overflow, dark hero, and screenshots at ${combo.label}`, async ({
      browser,
    }) => {
      test.setTimeout(120_000);

      // 1. Login screen
      const loginContext = await browser.newContext({
        viewport: { width: combo.width, height: combo.height },
        colorScheme: combo.theme,
      });
      await loginContext.addInitScript((theme) => {
        window.localStorage.setItem('pairwise.theme', theme);
      }, combo.theme);
      try {
        const page = await loginContext.newPage();
        await page.goto('/');
        await expect(
          page.getByRole('button', { name: 'Masuk', exact: true }),
        ).toBeVisible();
        await applyFontScale(page, combo.fontScale);
        await verifyView(page, {
          combo,
          viewName: 'login',
          hasHero: true,
          fullPage: true,
        });
      } finally {
        await loginContext.close();
      }

      // 2. Setup screen
      const setupContext = await browser.newContext({
        viewport: { width: combo.width, height: combo.height },
        colorScheme: combo.theme,
        storageState: setupStorageState,
      });
      await setupContext.addInitScript((theme) => {
        window.localStorage.setItem('pairwise.theme', theme);
      }, combo.theme);
      try {
        const page = await setupContext.newPage();
        await page.goto('/');
        await expect(
          page.getByRole('heading', { name: 'Penyiapan awal', exact: true }),
        ).toBeVisible();
        await expect(page.getByText(/Thaler dan Benartzi/)).toBeVisible();
        await applyFontScale(page, combo.fontScale);
        await verifyView(page, {
          combo,
          viewName: 'setup',
          hasHero: true,
          fullPage: true,
        });
      } finally {
        await setupContext.close();
      }

      // 3-7. Home, History, Wallets, Settings, and RecordSheet
      const mainContext = await browser.newContext({
        viewport: { width: combo.width, height: combo.height },
        colorScheme: combo.theme,
        storageState: mainStorageState,
      });
      await mainContext.addInitScript((theme) => {
        window.localStorage.setItem('pairwise.theme', theme);
      }, combo.theme);
      try {
        const page = await mainContext.newPage();
        await page.goto('/');
        await expect(
          page.getByRole('heading', { name: 'Pairwise', exact: true }),
        ).toBeVisible();
        await expect(page.getByText('Uang keluar Rp228.000')).toBeVisible();
        await expect(page.getByText('Belanja sayur dan lauk')).toBeVisible();
        await expect(
          page.getByText(/^Tersinkron \d{2}\.\d{2}$/),
        ).toBeVisible();

        await applyFontScale(page, combo.fontScale);
        await verifyView(page, {
          combo,
          viewName: 'home',
          hasHero: true,
          fullPage: true,
        });

        // 4. History
        await page.getByRole('button', { name: /Riwayat lengkap/ }).click();
        await expect(
          page.getByRole('heading', { name: 'Riwayat', exact: true }),
        ).toBeVisible();
        await expect(page.getByText('Belanja sayur dan lauk')).toBeVisible();
        await applyFontScale(page, combo.fontScale);
        await verifyView(page, {
          combo,
          viewName: 'history',
          hasHero: true,
          fullPage: true,
        });

        // Back to Beranda -> 5. Wallets
        await page.getByRole('button', { name: 'Kembali', exact: true }).click();
        await expect(
          page.getByRole('button', { name: /Dompet harian/ }),
        ).toBeVisible();
        await page.getByRole('button', { name: /Dompet harian/ }).click();
        await expect(
          page.getByRole('heading', { name: 'Dompet', exact: true }),
        ).toBeVisible();
        await expect(page.getByText('BCA Kamu')).toBeVisible();
        await applyFontScale(page, combo.fontScale);
        await verifyView(page, {
          combo,
          viewName: 'wallets',
          hasHero: true,
          fullPage: true,
        });

        // Back to Beranda -> 6. Settings (no .hero)
        await page.getByRole('button', { name: 'Kembali', exact: true }).click();
        await expect(
          page.getByRole('button', { name: 'Atur', exact: true }),
        ).toBeVisible();
        await page.getByRole('button', { name: 'Atur', exact: true }).click();
        await expect(
          page.getByRole('heading', { name: 'Atur', exact: true }),
        ).toBeVisible();
        await expect(page.getByText('Budi, admin')).toBeVisible();
        await applyFontScale(page, combo.fontScale);
        await verifyView(page, {
          combo,
          viewName: 'settings',
          hasHero: false,
          fullPage: true,
        });

        // Back to Beranda -> 7. RecordSheet open
        await page.getByRole('button', { name: 'Kembali', exact: true }).click();
        await expect(page.locator('#catatBtn')).toBeVisible();
        await page.locator('#catatBtn').click();

        const dialog = page.getByRole('dialog');
        await expect(dialog).toBeVisible();
        await expect(
          dialog.getByRole('button', { name: 'Dapur', exact: true }),
        ).toBeVisible();
        await page.waitForTimeout(350);

        await applyFontScale(page, combo.fontScale);
        await verifyView(page, {
          combo,
          viewName: 'record-sheet',
          hasHero: true,
          fullPage: false,
          checkSheetOverflow: true,
        });

        await page.keyboard.press('Escape');
        await expect(dialog).toBeHidden();
      } finally {
        await mainContext.close();
      }
    });
  }

  test('keyboard-only flow records transaction via Tab, Enter, Space, and restores focus on Escape', async ({
    browser,
  }) => {
    const context = await browser.newContext({
      viewport: { width: 360, height: 800 },
      colorScheme: 'light',
      storageState: mainStorageState,
    });
    const page = await context.newPage();

    try {
      await page.goto('/');
      await expect(page.getByText('Uang keluar Rp228.000')).toBeVisible();
      await expect(page.locator('#catatBtn')).toBeVisible();

      // Tab from document start until #catatBtn receives focus
      let reachedCatat = false;
      for (let i = 0; i < 40; i += 1) {
        await page.keyboard.press('Tab');
        const activeId = await page.evaluate(
          () => document.activeElement?.id ?? '',
        );
        if (activeId === 'catatBtn') {
          reachedCatat = true;
          break;
        }
      }
      expect(reachedCatat).toBe(true);
      await expect(page.locator('#catatBtn')).toBeFocused();

      // Enter opens Catat sheet and focuses nominal input
      await page.keyboard.press('Enter');
      const dialog = page.getByRole('dialog');
      await expect(dialog).toBeVisible();
      await expect(dialog.locator('#catat-amt')).toBeFocused();
      await expect(
        dialog.locator('fieldset.chips button.chip').first(),
      ).toBeVisible();

      await page.keyboard.type('25rb');
      await expect(dialog.getByText('Terbaca Rp25.000')).toBeVisible();

      // Tab to first category chip inside Kategori fieldset and press Space
      let reachedCategoryChip = false;
      for (let i = 0; i < 15; i += 1) {
        await page.keyboard.press('Tab');
        const isCatChip = await page.evaluate(() => {
          const el = document.activeElement;
          if (!(el instanceof HTMLButtonElement) || !el.classList.contains('chip')) {
            return false;
          }
          const legend = el.closest('fieldset')?.querySelector('legend');
          return legend?.textContent === 'Kategori';
        });
        if (isCatChip) {
          reachedCategoryChip = true;
          break;
        }
      }
      expect(reachedCategoryChip).toBe(true);

      await page.keyboard.press('Space');
      const pressedState = await page.evaluate(() =>
        document.activeElement?.getAttribute('aria-pressed'),
      );
      expect(pressedState).toBe('true');

      // Tab to Simpan submit button and press Enter to save
      let reachedSubmit = false;
      for (let i = 0; i < 30; i += 1) {
        await page.keyboard.press('Tab');
        const isSubmit = await page.evaluate(() => {
          const el = document.activeElement;
          return (
            el instanceof HTMLButtonElement &&
            el.type === 'submit' &&
            el.closest('[role="dialog"]') !== null
          );
        });
        if (isSubmit) {
          reachedSubmit = true;
          break;
        }
      }
      expect(reachedSubmit).toBe(true);

      await page.keyboard.press('Enter');
      await expect(dialog).toBeHidden();

      const toast = page.getByRole('status');
      await expect(toast).toBeVisible();
      await expect(toast).toContainText('Rp25.000');

      // Focus returns to #catatBtn after save
      await expect(page.locator('#catatBtn')).toBeFocused();

      // Reopen via keyboard Enter, then press Escape -> sheet closes and focus returns to #catatBtn
      await page.keyboard.press('Enter');
      await expect(dialog).toBeVisible();
      await page.waitForTimeout(350);

      await page.keyboard.press('Escape');
      await expect(dialog).toBeHidden();
      await expect(page.locator('#catatBtn')).toBeFocused();
    } finally {
      await context.close();
    }
  });
});
