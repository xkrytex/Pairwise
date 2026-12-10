import fs from 'node:fs';
import path from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Browser, type Page } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createDebt } from '../../src/debts/store';
import { seedCategories } from '../../src/household/defaults';
import {
  createHousehold,
  setMemberIncome,
  updateHouseholdSetup,
} from '../../src/household/household';
import { addDays, todayIn } from '../../src/lib/dates';
import { addMonths, monthOf } from '../../src/lib/months';
import { periodFor } from '../../src/lib/period';
import { ensureSavings, saveRule, setBudget } from '../../src/plan/store';
import { saveAnnual, saveGoal } from '../../src/savings/store';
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
  label: string;
};

const MATRIX: ReadonlyArray<MatrixCase> = [
  { width: 360, height: 800, theme: 'light', label: 'm360-light' },
  { width: 360, height: 800, theme: 'dark', label: 'm360-dark' },
  { width: 1280, height: 960, theme: 'light', label: 'd1280-light' },
  { width: 1280, height: 960, theme: 'dark', label: 'd1280-dark' },
];

type StorageState = Awaited<
  ReturnType<Awaited<ReturnType<Browser['newContext']>>['storageState']>
>;

async function waitForFontsAndPaint(page: Page): Promise<void> {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
  });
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

test.describe.serial('Stage 2b visual, accessibility, and keyboard verification', () => {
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

    // 1. Seed unfinished-setup household for 5-step Setup screen screenshots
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

    // 2. Seed completed household with Stage 2a data (payday = tomorrow so both ClosePeriod and EarlySalarySheet are reachable with zero writes)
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

      await setMemberIncome(
        mainDevice.client,
        {
          householdId: mainHhId,
          userId: mainAdminUser.id,
          incomeKind: 'fixed',
          monthlyAllowance: null,
          expectedIncome: 8_000_000n,
        },
        mainDevice.db,
      );

      await setMemberIncome(
        mainDevice.client,
        {
          householdId: mainHhId,
          userId: mainPartnerUser.id,
          incomeKind: 'irregular',
          monthlyAllowance: 1_500_000n,
          expectedIncome: null,
        },
        mainDevice.db,
      );

      const today = todayIn('Asia/Jakarta');
      const tomorrowPayday = Number(addDays(today, 1).slice(8, 10));
      const todayDom = Number(today.slice(8, 10));
      const period = periodFor(tomorrowPayday, today);
      const prevDay = today > period.start ? addDays(today, -1) : today;
      const baseMs = Date.now() - 120_000;

      await updateHouseholdSetup(
        mainDevice.client,
        mainHhId,
        {
          payday: tomorrowPayday,
          settings: {
            setupDone: true,
            savePct: 20,
            windfallPct: 50,
            periodMode: 'payday',
            leftoverAction: 'save',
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
      const anak = findCat('Anak');
      const gaji = findCat('Gaji');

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

      await ensureSavings(mainDevice.db, mainHhId, {
        monthlyContribution: 1_900_000n,
        openingAmount: 5_000_000n,
      });

      await setBudget(mainDevice.db, mainHhId, dapur.id, period, 1_500_000n);
      await setBudget(mainDevice.db, mainHhId, jajan.id, period, 500_000n);
      await setBudget(mainDevice.db, mainHhId, transport.id, period, 400_000n);
      await setBudget(mainDevice.db, mainHhId, anak.id, period, 600_000n);

      await saveRule(mainDevice.db, mainHhId, {
        name: 'Listrik',
        amount: 350_000n,
        dayOfMonth: todayDom,
        walletId: bca.id,
        isSubscription: false,
        remainingCount: null,
      });
      await saveRule(mainDevice.db, mainHhId, {
        name: 'Cicilan motor',
        amount: 850_000n,
        dayOfMonth: 18,
        walletId: bca.id,
        isSubscription: false,
        remainingCount: 14,
        loanPrincipal: 16_000_000n,
        loanTotalCount: 24,
      });
      await saveRule(mainDevice.db, mainHhId, {
        name: 'Cicilan HP',
        amount: 450_000n,
        dayOfMonth: Number(addDays(today, -3).slice(8, 10)),
        walletId: bca.id,
        isSubscription: false,
        remainingCount: 5,
        loanPrincipal: 4_500_000n,
        loanTotalCount: 12,
      });
      await saveRule(mainDevice.db, mainHhId, {
        name: 'Netflix',
        amount: 186_000n,
        dayOfMonth: 5,
        walletId: bca.id,
        isSubscription: true,
        remainingCount: null,
      });

      // Regular goal + annual goals (one due this month with shortfall) + personal debts for Stage 2b
      await saveGoal(mainDevice.db, mainHhId, {
        kind: 'regular',
        name: 'Mudik Lebaran',
        targetAmount: 4_000_000n,
        deadline: addMonths(monthOf(today), 6),
        monthlyContribution: 0n,
      });
      await saveAnnual(mainDevice.db, mainHhId, {
        name: 'Pajak motor',
        amount: 450_000n,
        deadline: monthOf(today),
        collected: 300_000n,
      });
      await saveAnnual(mainDevice.db, mainHhId, {
        name: 'Daftar ulang sekolah',
        amount: 1_200_000n,
        deadline: addMonths(monthOf(today), 7),
        collected: 300_000n,
      });
      await createDebt(mainDevice.db, mainHhId, {
        direction: 'owe',
        name: 'Kak Dewi',
        amount: 1_000_000n,
        walletId: bca.id,
        promise: null,
        paidBy: mainAdminUser.id,
        occurredOn: prevDay,
      });
      await createDebt(mainDevice.db, mainHhId, {
        direction: 'lent',
        name: 'Budi',
        amount: 500_000n,
        walletId: bca.id,
        promise: 'Janji dikembalikan Jan 2027.',
        paidBy: mainAdminUser.id,
        occurredOn: prevDay,
      });

      // Previous-week expense relative to an in-month Monday so home-weekly never flakes at month boundaries
      const todayDow =
        (new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7;
      const thisMon = addDays(today, -todayDow);
      const mondayInMonth =
        monthOf(thisMon) === monthOf(today) ? thisMon : addDays(thisMon, 7);
      const lastWeekDay = addDays(mondayInMonth, -3);
      await writeLocal(
        mainDevice.db,
        'transactions',
        {
          id: crypto.randomUUID(),
          household_id: mainHhId,
          kind: 'expense',
          occurred_on: lastWeekDay,
          wallet_id: bca.id,
          to_wallet_id: null,
          amount: '320000',
          category_id: dapur.id,
          paid_by: mainAdminUser.id,
          note: 'Belanja mingguan',
          tags: [],
          parent_id: null,
          splits: null,
          goal_id: null,
          rule_id: null,
          debt_id: null,
          deleted_at: null,
          created_at: new Date(baseMs + 500).toISOString(),
        },
        baseMs + 500,
      );

      // Unallocated salary inside period -> triggers pending allocation notice so AllocSheet opens without writes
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
          splits: null,
          goal_id: null,
          rule_id: null,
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
          splits: null,
          goal_id: null,
          rule_id: null,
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
          tags: ['akhirpekan'],
          parent_id: null,
          splits: null,
          goal_id: null,
          rule_id: null,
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
          splits: null,
          goal_id: null,
          rule_id: null,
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
          category_id: null,
          paid_by: mainPartnerUser.id,
          note: 'Belanja sayur dan lauk',
          tags: ['bulanan'],
          parent_id: null,
          splits: [
            { category_id: dapur.id, amount: '100000' },
            { category_id: anak.id, amount: '45000' },
          ],
          goal_id: null,
          rule_id: null,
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
      'Langkah 1 dari 5',
    );
    mainStorageState = await signInAndCaptureState(
      browser,
      mainAdminUser.email,
      mainAdminUser.password,
      'Belanja sayur dan lauk',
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
    test(`all Stage 1 + 2a + 2b screens and sheets pass axe, overflow, dark hero, and screenshots at ${combo.label}`, async ({
      browser,
    }) => {
      test.setTimeout(180_000);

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
        await waitForFontsAndPaint(page);
        await verifyView(page, {
          combo,
          viewName: 'login',
          hasHero: true,
          fullPage: true,
        });
      } finally {
        await loginContext.close();
      }

      // 2. Setup screen (5 steps)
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
        await expect(page.getByText('Langkah 1 dari 5')).toBeVisible();
        await waitForFontsAndPaint(page);
        await verifyView(page, {
          combo,
          viewName: 'setup',
          hasHero: true,
          fullPage: true,
        });
      } finally {
        await setupContext.close();
      }

      // 3-15. Authenticated screens & sheets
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
        await expect(page.getByText('Belanja sayur dan lauk')).toBeVisible();
        await expect(
          page.getByText(/^Tersinkron \d{2}\.\d{2}$/),
        ).toBeVisible();

        // 3. Home (with Road, bill/pending/last-day notices, category bars)
        await waitForFontsAndPaint(page);
        await verifyView(page, {
          combo,
          viewName: 'home',
          hasHero: true,
          fullPage: true,
        });

        const dialog = page.getByRole('dialog');

        // 4. AllocSheet (from pending income notice)
        await page
          .getByRole('button', { name: 'Sisihkan sekarang', exact: true })
          .click();
        await expect(dialog).toBeVisible();
        await expect(
          dialog.getByRole('heading', {
            name: 'Sisihkan ke tabungan',
            exact: true,
          }),
        ).toBeVisible();
        await page.waitForTimeout(350);
        await waitForFontsAndPaint(page);
        await verifyView(page, {
          combo,
          viewName: 'alloc-sheet',
          hasHero: true,
          fullPage: false,
          checkSheetOverflow: true,
        });
        await page.keyboard.press('Escape');
        await expect(dialog).toBeHidden();

        // 5. PaySheet (from bill due notice)
        await page
          .locator('.notice')
          .filter({ hasText: 'Listrik' })
          .getByRole('button', { name: 'Sudah dibayar', exact: true })
          .click();
        await expect(dialog).toBeVisible();
        await expect(
          dialog.getByRole('button', { name: 'Tandai dibayar', exact: true }),
        ).toBeVisible();
        await page.waitForTimeout(350);
        await waitForFontsAndPaint(page);
        await verifyView(page, {
          combo,
          viewName: 'pay-sheet',
          hasHero: true,
          fullPage: false,
          checkSheetOverflow: true,
        });
        await page.keyboard.press('Escape');
        await expect(dialog).toBeHidden();

        // 5b. AnnualPaySheet (from Pajak motor due notice)
        await page
          .locator('.notice')
          .filter({ hasText: 'Pajak motor jatuh tempo bulan ini' })
          .getByRole('button', { name: 'Sudah dibayar', exact: true })
          .click();
        await expect(dialog).toBeVisible();
        await expect(
          dialog.getByRole('heading', { name: 'Bayar Pajak motor', exact: true }),
        ).toBeVisible();
        await page.waitForTimeout(350);
        await waitForFontsAndPaint(page);
        await verifyView(page, {
          combo,
          viewName: 'annual-pay-sheet',
          hasHero: true,
          fullPage: false,
          checkSheetOverflow: true,
        });
        await page.keyboard.press('Escape');
        await expect(dialog).toBeHidden();

        // 6. ClosePeriod screen (from last-day notice)
        await page
          .getByRole('button', { name: 'Tutup bulan', exact: true })
          .click();
        await expect(
          page.getByRole('heading', { name: 'Tutup bulan', exact: true }),
        ).toBeVisible();
        await waitForFontsAndPaint(page);
        await verifyView(page, {
          combo,
          viewName: 'close-period',
          hasHero: true,
          fullPage: true,
        });
        await page.getByRole('button', { name: 'Kembali', exact: true }).click();
        await expect(
          page.getByRole('heading', { name: 'Pairwise', exact: true }),
        ).toBeVisible();

        // 7. Plan screen (Rencana)
        await page.getByRole('button', { name: 'Rencana', exact: true }).click();
        await expect(
          page.getByRole('heading', { name: 'Rencana', exact: true }),
        ).toBeVisible();
        await expect(page.getByText('Listrik')).toBeVisible();
        await waitForFontsAndPaint(page);
        await verifyView(page, {
          combo,
          viewName: 'plan',
          hasHero: true,
          fullPage: true,
        });

        // 8. BillSheet
        await page
          .getByRole('button', { name: 'Tambah tagihan', exact: true })
          .click();
        await expect(dialog).toBeVisible();
        await expect(dialog.locator('#bname')).toBeVisible();
        await page.waitForTimeout(350);
        await waitForFontsAndPaint(page);
        await verifyView(page, {
          combo,
          viewName: 'bill-sheet',
          hasHero: true,
          fullPage: false,
          checkSheetOverflow: true,
        });
        await page.keyboard.press('Escape');
        await expect(dialog).toBeHidden();

        // 9. CategorySheet
        await page
          .locator('.view')
          .getByRole('button', { name: /Dapur/ })
          .click();
        await expect(dialog).toBeVisible();
        await expect(
          dialog.getByLabel('Rencana per periode', { exact: true }),
        ).toBeVisible();
        await page.waitForTimeout(350);
        await waitForFontsAndPaint(page);
        await verifyView(page, {
          combo,
          viewName: 'category-sheet',
          hasHero: true,
          fullPage: false,
          checkSheetOverflow: true,
        });
        await page.keyboard.press('Escape');
        await expect(dialog).toBeHidden();

        // 9b. AnnualSheet (from Tambah biaya tahunan on Plan)
        await page
          .getByRole('button', { name: 'Tambah biaya tahunan', exact: true })
          .click();
        await expect(dialog).toBeVisible();
        await expect(
          dialog.getByRole('heading', {
            name: 'Tambah biaya tahunan',
            exact: true,
          }),
        ).toBeVisible();
        await page.waitForTimeout(350);
        await waitForFontsAndPaint(page);
        await verifyView(page, {
          combo,
          viewName: 'annual-sheet',
          hasHero: true,
          fullPage: false,
          checkSheetOverflow: true,
        });
        await page.keyboard.press('Escape');
        await expect(dialog).toBeHidden();

        // 9c. Savings screen (Tabungan with goals, annual fund, holding, debts, installments)
        await page
          .getByRole('button', { name: 'Tabungan', exact: true })
          .click();
        await expect(
          page.getByRole('heading', { name: 'Tabungan', exact: true }),
        ).toBeVisible();
        await expect(page.getByText('Utang ke Kak Dewi')).toBeVisible();
        await waitForFontsAndPaint(page);
        await verifyView(page, {
          combo,
          viewName: 'savings',
          hasHero: true,
          fullPage: true,
        });

        // 9d. GoalEditSheet (Tambah tujuan)
        await page
          .getByRole('button', { name: 'Tambah tujuan', exact: true })
          .click();
        await expect(dialog).toBeVisible();
        await expect(
          dialog.getByRole('heading', { name: 'Tambah tujuan', exact: true }),
        ).toBeVisible();
        await page.waitForTimeout(350);
        await waitForFontsAndPaint(page);
        await verifyView(page, {
          combo,
          viewName: 'goal-edit-sheet',
          hasHero: true,
          fullPage: false,
          checkSheetOverflow: true,
        });
        await page.keyboard.press('Escape');
        await expect(dialog).toBeHidden();

        // 9e. DebtNewSheet (Catat utang)
        await page
          .getByRole('button', { name: 'Catat utang', exact: true })
          .click();
        await expect(dialog).toBeVisible();
        await expect(
          dialog.getByRole('heading', { name: 'Catat utang', exact: true }),
        ).toBeVisible();
        await page.waitForTimeout(350);
        await waitForFontsAndPaint(page);
        await verifyView(page, {
          combo,
          viewName: 'debt-new-sheet',
          hasHero: true,
          fullPage: false,
          checkSheetOverflow: true,
        });
        await page.keyboard.press('Escape');
        await expect(dialog).toBeHidden();

        // 9f. Payoff screen (Rencana pelunasan)
        await page
          .getByRole('button', { name: 'Rencana pelunasan', exact: true })
          .click();
        await expect(
          page.getByRole('heading', { name: 'Rencana pelunasan', exact: true }),
        ).toBeVisible();
        await expect(
          page.getByRole('heading', { name: 'Bunga tertinggi dulu' }),
        ).toBeVisible();
        await waitForFontsAndPaint(page);
        await verifyView(page, {
          combo,
          viewName: 'payoff',
          hasHero: true,
          fullPage: true,
        });
        await page.getByRole('button', { name: 'Kembali', exact: true }).click();
        await expect(
          page.getByRole('heading', { name: 'Tabungan', exact: true }),
        ).toBeVisible();

        // Back to Home -> 10. History
        await page.getByRole('button', { name: 'Beranda', exact: true }).click();
        await page.getByRole('button', { name: /Riwayat lengkap/ }).click();
        await expect(
          page.getByRole('heading', { name: 'Riwayat', exact: true }),
        ).toBeVisible();
        await expect(page.getByText('Belanja sayur dan lauk')).toBeVisible();
        await waitForFontsAndPaint(page);
        await verifyView(page, {
          combo,
          viewName: 'history',
          hasHero: true,
          fullPage: true,
        });

        // Back to Beranda -> 11. Wallets
        await page.getByRole('button', { name: 'Kembali', exact: true }).click();
        await page.getByRole('button', { name: /Dompet harian/ }).click();
        await expect(
          page.getByRole('heading', { name: 'Dompet', exact: true }),
        ).toBeVisible();
        await expect(page.getByText('BCA Kamu')).toBeVisible();
        await expect(page.getByText('Disimpan terpisah')).toBeVisible();
        await waitForFontsAndPaint(page);
        await verifyView(page, {
          combo,
          viewName: 'wallets',
          hasHero: true,
          fullPage: true,
        });

        // Back to Beranda -> 12. Settings (no .hero, with Tabungan bawaan)
        await page.getByRole('button', { name: 'Kembali', exact: true }).click();
        await page.getByRole('button', { name: 'Atur', exact: true }).click();
        await expect(
          page.getByRole('heading', { name: 'Atur', exact: true }),
        ).toBeVisible();
        await expect(page.getByText('Tabungan bawaan')).toBeVisible();
        await waitForFontsAndPaint(page);
        await verifyView(page, {
          combo,
          viewName: 'settings',
          hasHero: false,
          fullPage: true,
        });

        // Back to Beranda -> 13. RecordSheet + 14. RecordSheet with splits & tags open
        await page.getByRole('button', { name: 'Kembali', exact: true }).click();
        await page.locator('#catatBtn').click();
        await expect(dialog).toBeVisible();
        await expect(
          dialog.getByRole('button', { name: 'Dapur', exact: true }),
        ).toBeVisible();
        await page.waitForTimeout(350);
        await waitForFontsAndPaint(page);
        await verifyView(page, {
          combo,
          viewName: 'record-sheet',
          hasHero: true,
          fullPage: false,
          checkSheetOverflow: true,
        });

        await dialog.getByLabel('Jumlah', { exact: true }).fill('412rb');
        await dialog
          .getByRole('button', {
            name: 'Pecah ke beberapa kategori',
            exact: true,
          })
          .click();
        await dialog.locator('#sc0').selectOption({ label: 'Dapur' });
        await dialog.locator('#sa0').fill('300rb');
        await dialog.locator('#sc1').selectOption({ label: 'Anak' });
        await dialog
          .getByRole('button', { name: 'Tambah label', exact: true })
          .click();
        await page.waitForTimeout(200);
        await waitForFontsAndPaint(page);
        await verifyView(page, {
          combo,
          viewName: 'record-split-sheet',
          hasHero: true,
          fullPage: false,
          checkSheetOverflow: true,
        });
        await page.keyboard.press('Escape');
        await expect(dialog).toBeHidden();

        // 15. EarlySalarySheet (triggers without writing because payday is tomorrow, 1 day away)
        await page.locator('#catatBtn').click();
        await expect(dialog).toBeVisible();
        await dialog
          .getByRole('button', { name: 'Uang masuk', exact: true })
          .click();
        await dialog.getByLabel('Jumlah', { exact: true }).fill('8jt');
        await dialog.getByRole('button', { name: 'Gaji', exact: true }).click();
        await dialog
          .getByRole('button', { name: 'Simpan', exact: true })
          .click();
        await expect(
          dialog.getByRole('heading', {
            name: 'Gaji ini untuk periode baru?',
            exact: true,
          }),
        ).toBeVisible();
        await page.waitForTimeout(350);
        await waitForFontsAndPaint(page);
        await verifyView(page, {
          combo,
          viewName: 'early-salary-sheet',
          hasHero: true,
          fullPage: false,
          checkSheetOverflow: true,
        });
        await page.keyboard.press('Escape');
        await expect(dialog).toBeHidden();
      } finally {
        await mainContext.close();
      }

      // 16. Home on mocked in-month Monday showing BOTH annual cost due reminder and weekly summary
      const todayNow = todayIn('Asia/Jakarta');
      const dowNow =
        (new Date(`${todayNow}T00:00:00Z`).getUTCDay() + 6) % 7;
      const rawMonday = addDays(todayNow, -dowNow);
      const thisMonday =
        monthOf(rawMonday) === monthOf(todayNow)
          ? rawMonday
          : addDays(rawMonday, 7);
      const weeklyContext = await browser.newContext({
        viewport: { width: combo.width, height: combo.height },
        colorScheme: combo.theme,
        storageState: mainStorageState,
      });
      await weeklyContext.addInitScript((theme) => {
        window.localStorage.setItem('pairwise.theme', theme);
      }, combo.theme);
      try {
        const page = await weeklyContext.newPage();
        await page.clock.install({
          time: new Date(`${thisMonday}T09:00:00+07:00`),
        });
        await page.goto('/');
        await expect(
          page.getByText('Pajak motor jatuh tempo bulan ini'),
        ).toBeVisible({ timeout: 15_000 });
        await expect(page.getByText(/Ringkasan minggu lalu,/)).toBeVisible({
          timeout: 15_000,
        });
        await waitForFontsAndPaint(page);
        await verifyView(page, {
          combo,
          viewName: 'home-weekly',
          hasHero: true,
          fullPage: true,
        });
      } finally {
        await weeklyContext.close();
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
      await expect(page.getByText('Belanja sayur dan lauk')).toBeVisible();
      await expect(page.locator('#catatBtn')).toBeVisible();

      // Tab from document start until #catatBtn receives focus
      let reachedCatat = false;
      for (let i = 0; i < 60; i += 1) {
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
          if (
            !(el instanceof HTMLButtonElement) ||
            !el.classList.contains('chip')
          ) {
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

      const toast = page.locator('.toast[role="status"]');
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

  test('keyboard-only flow on Rencana adds a bill via Tab + Enter and restores focus to Tambah tagihan', async ({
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
      await expect(page.getByText('Belanja sayur dan lauk')).toBeVisible();
      await page.getByRole('button', { name: 'Rencana', exact: true }).click();
      await expect(
        page.getByRole('heading', { name: 'Rencana', exact: true }),
      ).toBeVisible();

      const addBillBtn = page.getByRole('button', {
        name: 'Tambah tagihan',
        exact: true,
      });
      await expect(addBillBtn).toBeVisible();

      // Tab until "Tambah tagihan" receives focus
      let reachedAddBill = false;
      for (let i = 0; i < 40; i += 1) {
        await page.keyboard.press('Tab');
        const label = await page.evaluate(
          () => document.activeElement?.textContent?.trim() ?? '',
        );
        if (label === 'Tambah tagihan') {
          reachedAddBill = true;
          break;
        }
      }
      expect(reachedAddBill).toBe(true);
      await expect(addBillBtn).toBeFocused();

      // Enter opens BillSheet and focuses #bname
      await page.keyboard.press('Enter');
      const dialog = page.getByRole('dialog');
      await expect(dialog).toBeVisible();
      await expect(dialog.locator('#bname')).toBeFocused();

      await page.keyboard.type('Air PDAM');
      await page.keyboard.press('Tab');
      await expect(dialog.locator('#bamt')).toBeFocused();
      await page.keyboard.type('120rb');
      await page.keyboard.press('Tab');
      await expect(dialog.locator('#bdom')).toBeFocused();
      await page.keyboard.type('18');

      // Press Enter inside form input to submit
      await page.keyboard.press('Enter');
      await expect(dialog).toBeHidden();

      const toast = page.locator('.toast[role="status"]');
      await expect(toast).toBeVisible();
      await expect(toast).toContainText('Air PDAM');

      // Focus returns to "Tambah tagihan" button
      await expect(addBillBtn).toBeFocused();
    } finally {
      await context.close();
    }
  });
});
