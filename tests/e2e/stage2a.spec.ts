import { expect, test, type Browser, type Page } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { seedCategories } from '../../src/household/defaults';
import {
  createHousehold,
  setMemberIncome,
  updateHouseholdSetup,
} from '../../src/household/household';
import { addDays, todayIn, type LocalDate } from '../../src/lib/dates';
import { periodFor } from '../../src/lib/period';
import { ensureSavings, saveRule, setBudget } from '../../src/plan/store';
import { writeLocal } from '../../src/sync/local-write';
import {
  createAdminClient,
  createDeviceForUser,
  createTestUser,
  disposeDevice,
  type TestUser,
} from '../helpers/local-supabase';

function dayOf(date: LocalDate): number {
  return Number(date.slice(8, 10));
}

async function signInOnPage(
  page: Page,
  email: string,
  password: string,
): Promise<void> {
  await page.goto('/');
  await page.getByLabel('Email', { exact: true }).fill(email);
  await page.getByLabel('Kata sandi', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Masuk', exact: true }).click();
  await expect(
    page.getByRole('heading', { name: 'Pairwise', exact: true }),
  ).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText(/^Tersinkron \d{2}\.\d{2}$/)).toBeVisible({
    timeout: 15_000,
  });
}

type SeedResult = {
  user: TestUser;
  householdId: string;
};

async function seedStage2aHousehold(
  admin: SupabaseClient,
  suffix: string,
  tag: string,
  options: {
    payday: number;
    expectedIncome?: bigint;
    wallets: Array<{
      name: string;
      kind: 'bank' | 'cash' | 'ewallet';
      opening: bigint;
    }>;
    budgets?: Array<{ catName: string; amount: bigint }>;
    rules?: Array<{
      name: string;
      amount: bigint;
      dayOfMonth: number;
      walletName: string;
      isSubscription?: boolean;
      remainingCount?: number | null;
    }>;
    withSavings?: boolean;
    withSalaryTx?: boolean;
  },
): Promise<SeedResult> {
  const password = `Stage2a-${suffix}!`;
  const user = await createTestUser(
    admin,
    `e2e-2a-${tag}-${suffix}@example.com`,
    password,
  );
  const device = await createDeviceForUser(user, `s2a-${tag}`);
  try {
    const householdId = await createHousehold(
      `Rumah ${tag} ${suffix}`,
      'Budi',
      device.client,
    );
    await setMemberIncome(
      device.client,
      {
        householdId,
        userId: user.id,
        incomeKind: 'fixed',
        monthlyAllowance: null,
        expectedIncome: options.expectedIncome ?? 8_000_000n,
      },
      device.db,
    );
    await updateHouseholdSetup(
      device.client,
      householdId,
      {
        payday: options.payday,
        settings: {
          setupDone: true,
          savePct: 20,
          windfallPct: 50,
          periodMode: 'payday',
          leftoverAction: 'save',
        },
      },
      device.db,
    );

    await seedCategories(device.db, householdId, []);
    const cats = await device.db.categories.toArray();
    const catByName = new Map(cats.map((c) => [c.name, c]));

    const walletByName = new Map<string, string>();
    for (let i = 0; i < options.wallets.length; i += 1) {
      const spec = options.wallets[i]!;
      const row = await writeLocal(device.db, 'wallets', {
        id: crypto.randomUUID(),
        household_id: householdId,
        name: spec.name,
        kind: spec.kind,
        owner_user_id: null,
        currency: 'IDR',
        opening_balance: spec.opening.toString(),
        reconciled_on: null,
        sort_order: i,
        deleted_at: null,
        created_at: new Date().toISOString(),
      });
      walletByName.set(spec.name, row.id);
    }

    const today = todayIn('Asia/Jakarta');
    const period = periodFor(options.payday, today);

    for (const b of options.budgets ?? []) {
      const cat = catByName.get(b.catName);
      if (cat) {
        await setBudget(device.db, householdId, cat.id, period, b.amount);
      }
    }

    for (const r of options.rules ?? []) {
      await saveRule(device.db, householdId, {
        name: r.name,
        amount: r.amount,
        dayOfMonth: r.dayOfMonth,
        walletId: walletByName.get(r.walletName) ?? null,
        isSubscription: r.isSubscription ?? false,
        remainingCount: r.remainingCount ?? null,
      });
    }

    if (options.withSavings) {
      await ensureSavings(device.db, householdId, {
        monthlyContribution: 1_600_000n,
        openingAmount: 5_000_000n,
      });
    }

    if (options.withSalaryTx) {
      const gaji = catByName.get('Gaji');
      const firstWalletId = options.wallets[0]
        ? walletByName.get(options.wallets[0].name)!
        : '';
      if (gaji && firstWalletId) {
        await writeLocal(device.db, 'transactions', {
          id: crypto.randomUUID(),
          household_id: householdId,
          kind: 'income',
          occurred_on: period.start,
          wallet_id: firstWalletId,
          to_wallet_id: null,
          amount: (options.expectedIncome ?? 8_000_000n).toString(),
          category_id: gaji.id,
          paid_by: user.id,
          note: 'Gaji periode ini',
          tags: [],
          parent_id: null,
          splits: null,
          goal_id: null,
          rule_id: null,
          deleted_at: null,
          created_at: new Date().toISOString(),
        });
      }
    }

    await device.engine.syncNow();
    expect(device.statusStore.get().state).toBe('synced');
    return { user, householdId };
  } finally {
    await disposeDevice(device);
  }
}

async function openFreshPage(
  browser: Browser,
  user: TestUser,
): Promise<{ page: Page; close: () => Promise<void> }> {
  const context = await browser.newContext({
    viewport: { width: 360, height: 800 },
  });
  const page = await context.newPage();
  await signInOnPage(page, user.email, user.password);
  return {
    page,
    close: () => context.close(),
  };
}

test.describe.serial('Stage 2a end-to-end flows', () => {
  const suffix = crypto.randomUUID().slice(0, 8);
  const today = todayIn('Asia/Jakarta');
  let admin: SupabaseClient;
  const createdUserIds: string[] = [];
  const createdHouseholdIds: string[] = [];

  test.beforeAll(() => {
    admin = createAdminClient();
  });

  test.afterAll(async () => {
    for (const hhId of createdHouseholdIds) {
      await admin.from('households').delete().eq('id', hhId);
    }
    await Promise.allSettled(
      createdUserIds.map((id) => admin.auth.admin.deleteUser(id)),
    );
  });

  test('records a split expense, searches #label with total card in Riwayat', async ({
    browser,
  }) => {
    const midPayday = Math.min(28, Math.max(1, dayOf(addDays(today, -10))));
    const seeded = await seedStage2aHousehold(admin, suffix, 'split', {
      payday: midPayday,
      wallets: [
        { name: 'BCA', kind: 'bank', opening: 3_000_000n },
        { name: 'Tunai', kind: 'cash', opening: 500_000n },
      ],
      budgets: [
        { catName: 'Dapur', amount: 1_500_000n },
        { catName: 'Anak', amount: 500_000n },
        { catName: 'Jajan', amount: 400_000n },
      ],
      withSavings: true,
      withSalaryTx: true,
    });
    createdUserIds.push(seeded.user.id);
    createdHouseholdIds.push(seeded.householdId);

    const { page, close } = await openFreshPage(browser, seeded.user);
    try {
      // 1. Record split expense: 100rb -> Dapur 60rb + Anak (empty -> 40rb)
      await page.locator('#catatBtn').click();
      const dialog = page.getByRole('dialog');
      await expect(dialog).toBeVisible();

      await dialog.getByLabel('Jumlah', { exact: true }).fill('100rb');
      await dialog
        .getByRole('button', { name: 'Pecah ke beberapa kategori', exact: true })
        .click();

      await dialog.locator('#sc0').selectOption({ label: 'Dapur' });
      await dialog.locator('#sa0').fill('60rb');
      await dialog.locator('#sc1').selectOption({ label: 'Anak' });
      await expect(dialog.locator('#splitR')).toContainText(
        'Sisa Rp40.000 masuk ke bagian yang masih kosong.',
      );

      await dialog.locator('#catat-note').fill('Indomaret');
      await dialog
        .getByRole('button', { name: 'Simpan', exact: true })
        .click();
      await expect(dialog).toBeHidden();

      await expect(page.getByRole('status')).toContainText(
        'Tercatat Rp100.000, dibagi ke Dapur dan Anak.',
      );

      // Verify per-category spent in Rencana reflects the split amounts
      await page.getByRole('button', { name: 'Rencana', exact: true }).click();
      await expect(
        page.locator('.view').getByRole('button', { name: /Dapur/ }),
      ).toContainText('Sudah keluar Rp60.000');
      await expect(
        page.locator('.view').getByRole('button', { name: /Anak/ }),
      ).toContainText('Sudah keluar Rp40.000');

      // 2. Record labeled expense: 50rb Jajan #mudik2027
      await page.locator('#catatBtn').click();
      await expect(dialog).toBeVisible();
      await dialog.getByLabel('Jumlah', { exact: true }).fill('50rb');
      await dialog.getByRole('button', { name: 'Jajan', exact: true }).click();
      await dialog
        .getByRole('button', { name: 'Tambah label', exact: true })
        .click();
      await dialog.locator('#catat-tag').fill('#Mudik2027');
      await dialog.locator('#catat-note').fill('Oleh-oleh mudik');
      await dialog
        .getByRole('button', { name: 'Simpan', exact: true })
        .click();
      await expect(dialog).toBeHidden();

      await expect(page.getByRole('status')).toContainText(
        'Total #mudik2027 Rp50.000.',
      );

      // Search #mudik2027 in Riwayat and verify .tagsum card + filtering
      await page.getByRole('button', { name: 'Beranda', exact: true }).click();
      await page.getByRole('button', { name: /Riwayat lengkap/ }).click();
      await expect(
        page.getByRole('heading', { name: 'Riwayat', exact: true }),
      ).toBeVisible();

      await expect(page.locator('.view')).toContainText('Dapur dan Anak');

      await page
        .getByRole('searchbox', { name: 'Cari catatan', exact: true })
        .fill('#mudik2027');
      const tagsum = page.locator('.tagsum');
      await expect(tagsum).toBeVisible();
      await expect(tagsum).toContainText(
        'Total label #mudik2027 dari 1 catatan, semua kategori.',
      );
      await expect(tagsum).toContainText('Rp50.000');
      await expect(page.locator('.view')).toContainText('Oleh-oleh mudik');
      await expect(page.locator('.view')).not.toContainText('Indomaret');
    } finally {
      await close();
    }
  });

  test('payday salary reminder records salary and allocates savings; bill shortfall transfers then pays', async ({
    browser,
  }) => {
    const todayDom = dayOf(today);
    const seeded = await seedStage2aHousehold(admin, suffix, 'due', {
      payday: todayDom,
      expectedIncome: 8_000_000n,
      wallets: [
        { name: 'BCA', kind: 'bank', opening: 2_000_000n },
        { name: 'Tunai', kind: 'cash', opening: 150_000n },
      ],
      budgets: [{ catName: 'Dapur', amount: 1_500_000n }],
      rules: [
        {
          name: 'Listrik',
          amount: 400_000n,
          dayOfMonth: todayDom,
          walletName: 'Tunai',
        },
      ],
      withSavings: true,
      withSalaryTx: false,
    });
    createdUserIds.push(seeded.user.id);
    createdHouseholdIds.push(seeded.householdId);

    const { page, close } = await openFreshPage(browser, seeded.user);
    try {
      // 1. Salary reminder on payday -> Sudah masuk, catat -> Simpan -> AllocSheet -> Sisihkan
      await expect(
        page.getByText('Gaji biasanya masuk hari ini'),
      ).toBeVisible();
      await page
        .getByRole('button', { name: 'Sudah masuk, catat', exact: true })
        .click();

      const dialog = page.getByRole('dialog');
      await expect(dialog).toBeVisible();
      await expect(dialog.getByLabel('Jumlah', { exact: true })).toHaveValue(
        '8.000.000',
      );
      await dialog
        .getByRole('button', { name: 'Simpan', exact: true })
        .click();

      await expect(
        dialog.getByRole('heading', {
          name: 'Sisihkan ke tabungan',
          exact: true,
        }),
      ).toBeVisible();
      await expect(dialog).toContainText(
        'Gaji Rp8.000.000 masuk. Sisihkan dulu',
      );
      await dialog
        .getByRole('button', { name: 'Sisihkan Rp1.600.000', exact: true })
        .click();
      await expect(dialog).toBeHidden();

      await expect(page.getByRole('status')).toContainText(
        'Rp1.600.000 masuk ke tabungan.',
      );
      await expect(
        page.getByText('Gaji biasanya masuk hari ini'),
      ).toBeHidden();

      // 2. Bill reminder with shortfall -> Pindah uang -> Sudah dibayar
      const billNotice = page
        .locator('.notice')
        .filter({ hasText: 'Listrik jatuh tempo hari ini' });
      await expect(billNotice).toBeVisible();
      await expect(billNotice).toContainText(
        'Kurang Rp250.000. Pindahkan uang dulu sebelum membayar.',
      );

      await billNotice
        .getByRole('button', { name: 'Pindah uang', exact: true })
        .click();
      await expect(dialog).toBeVisible();
      await expect(
        dialog.getByRole('heading', { name: 'Pindah uang', exact: true }),
      ).toBeVisible();

      await dialog
        .locator('fieldset')
        .filter({ hasText: 'Dari' })
        .getByRole('button', { name: 'BCA', exact: true })
        .click();
      await dialog
        .locator('fieldset')
        .filter({ hasText: 'Ke' })
        .getByRole('button', { name: 'Tunai', exact: true })
        .click();
      await dialog.getByLabel('Jumlah', { exact: true }).fill('300rb');
      await dialog
        .getByRole('button', { name: 'Pindahkan', exact: true })
        .click();
      await expect(dialog).toBeHidden();

      // Shortfall cleared after transfer; now pay bill
      await expect(billNotice).not.toContainText('Pindahkan uang dulu');
      await billNotice
        .getByRole('button', { name: 'Sudah dibayar', exact: true })
        .click();
      await expect(dialog).toBeVisible();
      await dialog
        .getByRole('button', { name: 'Tandai dibayar', exact: true })
        .click();
      await expect(dialog).toBeHidden();

      await expect(page.getByRole('status')).toContainText(
        'Listrik Rp400.000 tercatat dibayar dari Tunai.',
      );
      await expect(
        page.getByText('Listrik jatuh tempo hari ini'),
      ).toBeHidden();
    } finally {
      await close();
    }
  });

  test('early salary "Ya" closes period and records salary exactly once in new period', async ({
    browser,
  }) => {
    const earlyPayday = dayOf(addDays(today, 2));
    const seeded = await seedStage2aHousehold(admin, suffix, 'early', {
      payday: earlyPayday,
      expectedIncome: 8_000_000n,
      wallets: [{ name: 'BCA', kind: 'bank', opening: 1_200_000n }],
      budgets: [{ catName: 'Dapur', amount: 1_500_000n }],
      withSavings: true,
      withSalaryTx: true,
    });
    createdUserIds.push(seeded.user.id);
    createdHouseholdIds.push(seeded.householdId);

    const { page, close } = await openFreshPage(browser, seeded.user);
    try {
      await page.locator('#catatBtn').click();
      const dialog = page.getByRole('dialog');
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
      await expect(dialog).toContainText('2 hari lagi');

      await dialog
        .getByRole('button', {
          name: 'Ya, mulai periode baru hari ini',
          exact: true,
        })
        .click();

      await expect(
        page.getByRole('heading', { name: 'Tutup bulan', exact: true }),
      ).toBeVisible();
      await expect(page.locator('.view')).toContainText(
        'Gaji Rp8.000.000 sudah masuk hari ini.',
      );

      await page
        .getByRole('button', { name: 'Tutup, lalu catat gaji', exact: true })
        .click();

      // AllocSheet opens for the newly recorded early salary
      await expect(
        dialog.getByRole('heading', {
          name: 'Sisihkan ke tabungan',
          exact: true,
        }),
      ).toBeVisible();
      await dialog
        .getByRole('button', { name: 'Nanti saja', exact: true })
        .click();
      await expect(dialog).toBeHidden();

      // Beranda is now day 1 of the new period
      await expect(page.locator('.view .date')).toContainText('hari ke-1 dari');

      // Check Riwayat -> Masuk: Gaji recorded exactly once in this new period
      await page.getByRole('button', { name: /Riwayat lengkap/ }).click();
      await expect(
        page.getByRole('heading', { name: 'Riwayat', exact: true }),
      ).toBeVisible();
      await page
        .getByRole('button', { name: 'Masuk', exact: true })
        .click();

      const incomeRows = page
        .locator('.view button.rowbtn')
        .filter({ hasText: '+Rp8.000.000' });
      await expect(incomeRows).toHaveCount(1);
    } finally {
      await close();
    }
  });

  test('normal ClosePeriod on last day moves leftover to Dana darurat and starts new period', async ({
    browser,
  }) => {
    const tomorrowPayday = dayOf(addDays(today, 1));
    const seeded = await seedStage2aHousehold(admin, suffix, 'close', {
      payday: tomorrowPayday,
      expectedIncome: 8_000_000n,
      wallets: [{ name: 'BCA', kind: 'bank', opening: 900_000n }],
      budgets: [{ catName: 'Dapur', amount: 1_500_000n }],
      withSavings: true,
      withSalaryTx: false,
    });
    createdUserIds.push(seeded.user.id);
    createdHouseholdIds.push(seeded.householdId);

    const { page, close } = await openFreshPage(browser, seeded.user);
    try {
      await expect(
        page.getByText('Hari terakhir periode ini'),
      ).toBeVisible();
      await page
        .getByRole('button', { name: 'Tutup bulan', exact: true })
        .click();

      await expect(
        page.getByRole('heading', { name: 'Tutup bulan', exact: true }),
      ).toBeVisible();
      await page
        .getByRole('button', {
          name: 'Tutup dan mulai periode baru',
          exact: true,
        })
        .click();

      await expect(page.getByRole('status')).toContainText(
        'Sisa Rp900.000 pindah ke Dana darurat.',
      );
      await expect(
        page.getByRole('heading', { name: 'Pairwise', exact: true }),
      ).toBeVisible();
      await expect(
        page.getByText('Hari terakhir periode ini'),
      ).toBeHidden();
      await expect(
        page.getByText('Belum ada uang keluar periode ini.'),
      ).toBeVisible();
    } finally {
      await close();
    }
  });
});
