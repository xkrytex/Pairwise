import { expect, test, type Browser, type Page } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createDebt } from '../../src/debts/store';
import { seedCategories } from '../../src/household/defaults';
import {
  createHousehold,
  setMemberIncome,
  updateHouseholdSetup,
} from '../../src/household/household';
import { addDays, todayIn, type LocalDate } from '../../src/lib/dates';
import { addMonths, monthLabel, monthOf } from '../../src/lib/months';
import { periodFor } from '../../src/lib/period';
import { ensureSavings, saveRule, setBudget } from '../../src/plan/store';
import { saveAnnual } from '../../src/savings/store';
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

async function openFreshPage(
  browser: Browser,
  user: TestUser,
  options?: { clockIso?: string },
): Promise<{ page: Page; close: () => Promise<void> }> {
  const context = await browser.newContext({
    viewport: { width: 360, height: 800 },
  });
  const page = await context.newPage();
  if (options?.clockIso) {
    await page.clock.install({ time: new Date(options.clockIso) });
  }
  await signInOnPage(page, user.email, user.password);
  return {
    page,
    close: () => context.close(),
  };
}

test.describe.serial('Stage 2b end-to-end flows', () => {
  const suffix = crypto.randomUUID().slice(0, 8);
  const today = todayIn('Asia/Jakarta');
  const midPayday = Math.min(28, Math.max(1, dayOf(addDays(today, -10))));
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

  test('loan details validations, >40% installment ratio, annual cost create/alloc/pay, debt and payoff plan', async ({
    browser,
  }) => {
    const password = `Stage2b-${suffix}!`;
    const user = await createTestUser(
      admin,
      `e2e-2b-main-${suffix}@example.com`,
      password,
    );
    createdUserIds.push(user.id);

    const device = await createDeviceForUser(user, 's2b-main');
    try {
      const hhId = await createHousehold(
        `Rumah 2b ${suffix}`,
        'Budi',
        device.client,
      );
      createdHouseholdIds.push(hhId);

      await setMemberIncome(
        device.client,
        {
          householdId: hhId,
          userId: user.id,
          incomeKind: 'fixed',
          monthlyAllowance: null,
          expectedIncome: 9_500_000n,
        },
        device.db,
      );
      await updateHouseholdSetup(
        device.client,
        hhId,
        {
          payday: midPayday,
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

      await seedCategories(device.db, hhId, []);
      const cats = await device.db.categories.toArray();
      const dapur = cats.find((c) => c.name === 'Dapur')!;

      const bca = await writeLocal(device.db, 'wallets', {
        id: crypto.randomUUID(),
        household_id: hhId,
        name: 'BCA',
        kind: 'bank',
        owner_user_id: user.id,
        currency: 'IDR',
        opening_balance: '5000000',
        reconciled_on: null,
        sort_order: 0,
        deleted_at: null,
        created_at: new Date().toISOString(),
      });

      const period = periodFor(midPayday, today);
      await setBudget(device.db, hhId, dapur.id, period, 1_500_000n);
      await ensureSavings(device.db, hhId, {
        monthlyContribution: 1_600_000n,
        openingAmount: 5_000_000n,
      });

      await saveRule(device.db, hhId, {
        name: 'Cicilan motor',
        amount: 850_000n,
        dayOfMonth: 18,
        walletId: bca.id,
        isSubscription: false,
        remainingCount: 14,
        loanPrincipal: 16_000_000n,
        loanTotalCount: 24,
      });
      await saveRule(device.db, hhId, {
        name: 'Cicilan HP',
        amount: 450_000n,
        dayOfMonth: 20,
        walletId: bca.id,
        isSubscription: false,
        remainingCount: 5,
        loanPrincipal: 4_500_000n,
        loanTotalCount: 12,
      });
      await saveAnnual(device.db, hhId, {
        name: 'Pajak motor',
        amount: 450_000n,
        deadline: monthOf(today),
        collected: 300_000n,
      });

      await device.engine.syncNow();
      expect(device.statusStore.get().state).toBe('synced');
    } finally {
      await disposeDevice(device);
    }

    const { page, close } = await openFreshPage(browser, user);
    try {
      // 1. Plan: loan details live reading + all 3 validations + >40% ratio
      await page.getByRole('button', { name: 'Rencana', exact: true }).click();
      await expect(
        page.getByText(
          'Cicilan Rp1.300.000 per bulan, 14% dari uang masuk. Batas yang disarankan 30%.',
        ),
      ).toBeVisible();

      await page.getByRole('button', { name: /Cicilan motor/ }).click();
      const dialog = page.getByRole('dialog');
      await expect(dialog.locator('#loanR')).toContainText(
        'Total dibayar Rp20.400.000 untuk pinjaman Rp16.000.000. Bunga dan biaya Rp4.400.000, sekitar 28% dari pinjaman.',
      );

      // Validation 1: total < remaining
      await dialog.locator('#ltot').fill('10');
      await dialog.getByRole('button', { name: 'Simpan perubahan' }).click();
      await expect(dialog.locator('#berr')).toContainText(
        'Jumlah kali seluruhnya tidak boleh lebih kecil dari sisa 14 kali.',
      );

      // Validation 2: only one of principal/total filled
      await dialog.locator('#ltot').fill('');
      await dialog.getByRole('button', { name: 'Simpan perubahan' }).click();
      await expect(dialog.locator('#berr')).toContainText(
        'Isi pinjaman awal dan jumlah kali seluruhnya, atau kosongkan keduanya.',
      );

      // Validation 3: principal > total payments
      await dialog.locator('#ltot').fill('24');
      await dialog.locator('#lprin').fill('25jt');
      await dialog.getByRole('button', { name: 'Simpan perubahan' }).click();
      await expect(dialog.locator('#berr')).toContainText(
        'Pinjaman awal lebih besar dari total cicilan Rp20.400.000.',
      );

      await dialog.getByRole('button', { name: 'Batal' }).click();
      await expect(dialog).toBeHidden();

      // Add large installment to exceed 40% ratio
      await page.getByRole('button', { name: 'Tambah tagihan' }).click();
      await expect(dialog).toBeVisible();
      await dialog.locator('#bname').fill('Pinjaman bank');
      await dialog.locator('#bamt').fill('2,65jt');
      await dialog.locator('#bdom').fill('5');
      await dialog.getByRole('button', { name: 'Beberapa kali' }).click();
      await dialog.locator('#bleft').fill('30');
      await dialog.locator('#lprin').fill('60jt');
      await dialog.locator('#ltot').fill('30');
      await dialog.getByRole('button', { name: 'Tambah', exact: true }).click();
      await expect(dialog).toBeHidden();

      await expect(page.locator('.notice.red')).toContainText(
        'Cicilan memakai 42% uang masuk',
      );
      await expect(page.locator('.notice.red')).toContainText(
        'Batas aman 40%.',
      );

      // 2. Add annual cost with live monthly reading
      const due6 = addMonths(monthOf(today), 6);
      const [due6Year, due6Month] = due6.split('-').map(Number);
      await page.getByRole('button', { name: 'Tambah biaya tahunan' }).click();
      await expect(dialog).toBeVisible();
      await dialog.locator('#yname').fill('Asuransi motor');
      await dialog.locator('#yamt').fill('600rb');
      await dialog.locator('#ym').selectOption(String(due6Month));
      await dialog.locator('#yy').selectOption(String(due6Year));
      await expect(dialog.locator('#yplan')).toContainText(
        `Disisihkan Rp100.000 per bulan sampai ${monthLabel(due6)}.`,
      );
      await dialog.getByRole('button', { name: 'Tambah', exact: true }).click();
      await expect(dialog).toBeHidden();
      await expect(page.locator('.toast[role="status"]')).toContainText(
        'Asuransi motor ditambahkan. Disisihkan Rp100.000 per bulan.',
      );

      // 3. Record salary -> AllocSheet includes Biaya tahunan row & toast
      await page.locator('#catatBtn').click();
      await expect(dialog).toBeVisible();
      await dialog.getByRole('button', { name: 'Uang masuk' }).click();
      await dialog.locator('#catat-amt').fill('8jt');
      await dialog.getByRole('button', { name: 'Gaji', exact: true }).click();
      await dialog.getByRole('button', { name: 'Simpan', exact: true }).click();

      await expect(
        dialog.getByRole('heading', { name: 'Sisihkan ke tabungan' }),
      ).toBeVisible();
      await expect(dialog).toContainText('Biaya tahunan');
      await expect(dialog).toContainText(
        'Biaya tahunan Rp250.000 ikut disisihkan supaya tidak mendadak di bulan jatuh temponya.',
      );
      await dialog
        .getByRole('button', { name: 'Sisihkan Rp1.850.000' })
        .click();
      await expect(dialog).toBeHidden();
      await expect(page.locator('.toast[role="status"]')).toContainText(
        'Rp1.850.000 masuk ke tabungan, termasuk Rp250.000 untuk biaya tahunan.',
      );

      // 4. Beranda: pay due annual cost (Pajak motor now has 300k + 150k = 450k -> edit to 500k to verify shortfall!)
      await page.getByRole('button', { name: 'Beranda', exact: true }).click();
      await expect(
        page.getByText('Pajak motor jatuh tempo bulan ini'),
      ).toBeVisible();
      await page
        .locator('.notice', { hasText: 'Pajak motor jatuh tempo bulan ini' })
        .getByRole('button', { name: 'Sudah dibayar' })
        .click();
      await expect(dialog).toBeVisible();
      await dialog.locator('#ypamt').fill('500rb');
      await expect(dialog.locator('#ypsplit')).toContainText(
        'Rp450.000 dari Tabungan, kurang Rp50.000 dari dompet harian.',
      );
      await dialog.getByRole('button', { name: 'Tandai dibayar' }).click();
      await expect(dialog).toBeHidden();
      const nextAnnualLabel = monthLabel(addMonths(monthOf(today), 12));
      await expect(page.locator('.toast[role="status"]')).toContainText(
        `Pajak motor Rp500.000 tercatat dibayar. Rp50.000 dari BCA. Jatuh tempo berikutnya ${nextAnnualLabel}.`,
      );

      // 5. Tabungan: record debt, open Rencana pelunasan with Rp1.000.000 chip, then pay off debt
      await page.getByRole('button', { name: 'Tabungan', exact: true }).click();
      await page.getByRole('button', { name: 'Catat utang' }).click();
      await expect(dialog).toBeVisible();
      await dialog.locator('#nname').fill('Kak Dewi');
      await dialog.locator('#namt').fill('1jt');
      await dialog.getByRole('button', { name: 'Simpan', exact: true }).click();
      await expect(dialog).toBeHidden();
      await expect(
        page.getByText('Utang ke Kak Dewi', { exact: true }),
      ).toBeVisible();

      // Open Payoff screen via keyboard Tab/Enter and toggle Rp1.000.000 chip via keyboard
      const payoffBtn = page.getByRole('button', {
        name: 'Rencana pelunasan',
        exact: true,
      });
      await payoffBtn.focus();
      await page.keyboard.press('Enter');
      await expect(
        page.getByRole('heading', { name: 'Rencana pelunasan', exact: true }),
      ).toBeVisible();
      await expect(
        page.getByRole('heading', { name: 'Bunga tertinggi dulu' }),
      ).toBeVisible();
      await expect(
        page.getByRole('heading', { name: 'Utang terkecil dulu' }),
      ).toBeVisible();

      const heroBefore = await page.locator('.hero .headline').textContent();
      const chip1jt = page.getByRole('button', { name: 'Rp1.000.000' });
      await chip1jt.focus();
      await page.keyboard.press('Space');
      await expect(chip1jt).toHaveAttribute('aria-pressed', 'true');
      const heroAfter = await page.locator('.hero .headline').textContent();
      expect(heroAfter).not.toBe(heroBefore);

      // Back to Tabungan via keyboard
      const backBtn = page.getByRole('button', { name: 'Kembali' });
      await backBtn.focus();
      await page.keyboard.press('Enter');
      await expect(
        page.getByRole('heading', { name: 'Tabungan', exact: true }),
      ).toBeVisible();

      // Pay off Utang ke Kak Dewi
      await page
        .locator('.row', { hasText: 'Utang ke Kak Dewi' })
        .getByRole('button', { name: 'Bayar', exact: true })
        .click();
      await expect(dialog).toBeVisible();
      await dialog.locator('#damt').fill('1jt');
      await dialog.getByRole('button', { name: 'Catat pembayaran' }).click();
      await expect(dialog).toBeHidden();
      await expect(page.locator('.toast[role="status"]')).toContainText(
        'Utang ke Kak Dewi lunas.',
      );
      await expect(
        page.getByText('Utang ke Kak Dewi', { exact: true }),
      ).toBeHidden();
    } finally {
      await close();
    }
  });

  test('weekly summary appears on mocked Monday and hides when marked read', async ({
    browser,
  }) => {
    const password = `Stage2bWk-${suffix}!`;
    const user = await createTestUser(
      admin,
      `e2e-2b-wk-${suffix}@example.com`,
      password,
    );
    createdUserIds.push(user.id);

    const device = await createDeviceForUser(user, 's2b-wk');
    try {
      const hhId = await createHousehold(
        `Rumah Wk ${suffix}`,
        'Budi',
        device.client,
      );
      createdHouseholdIds.push(hhId);

      await setMemberIncome(
        device.client,
        {
          householdId: hhId,
          userId: user.id,
          incomeKind: 'fixed',
          monthlyAllowance: null,
          expectedIncome: 8_000_000n,
        },
        device.db,
      );
      await updateHouseholdSetup(
        device.client,
        hhId,
        {
          payday: 25,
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

      await seedCategories(device.db, hhId, []);
      const cats = await device.db.categories.toArray();
      const dapur = cats.find((c) => c.name === 'Dapur')!;
      const bca = await writeLocal(device.db, 'wallets', {
        id: crypto.randomUUID(),
        household_id: hhId,
        name: 'BCA',
        kind: 'bank',
        owner_user_id: user.id,
        currency: 'IDR',
        opening_balance: '3000000',
        reconciled_on: null,
        sort_order: 0,
        deleted_at: null,
        created_at: new Date().toISOString(),
      });
      await setBudget(
        device.db,
        hhId,
        dapur.id,
        periodFor(25, '2026-12-07'),
        1_500_000n,
      );
      await writeLocal(device.db, 'transactions', {
        id: crypto.randomUUID(),
        household_id: hhId,
        kind: 'expense',
        occurred_on: '2026-12-02',
        wallet_id: bca.id,
        to_wallet_id: null,
        amount: '250000',
        category_id: dapur.id,
        paid_by: user.id,
        note: 'Belanja pasar',
        tags: [],
        parent_id: null,
        splits: null,
        goal_id: null,
        rule_id: null,
        debt_id: null,
        deleted_at: null,
        created_at: '2026-12-02T03:00:00.000Z',
      });

      await device.engine.syncNow();
      expect(device.statusStore.get().state).toBe('synced');
    } finally {
      await disposeDevice(device);
    }

    const { page, close } = await openFreshPage(browser, user, {
      clockIso: '2026-12-07T09:00:00+07:00',
    });
    try {
      await expect(
        page.getByText('Ringkasan minggu lalu, 30 Nov sampai 6 Des'),
      ).toBeVisible();
      await expect(page.getByText(/Terbesar: Dapur Rp250\.000\./)).toBeVisible();

      await page.getByRole('button', { name: 'Sudah dibaca' }).click();
      await expect(
        page.getByText('Ringkasan minggu lalu, 30 Nov sampai 6 Des'),
      ).toBeHidden();
      await expect(page.locator('.toast[role="status"]')).toContainText(
        'Ringkasan minggu lalu disembunyikan. Muncul lagi Senin depan.',
      );
    } finally {
      await close();
    }
  });

  test('admin removes partner from Atur and partner disappears while history keeps name', async ({
    browser,
  }) => {
    const password = `Stage2bRm-${suffix}!`;
    const adminUser = await createTestUser(
      admin,
      `e2e-2b-rm-admin-${suffix}@example.com`,
      password,
    );
    const partnerUser = await createTestUser(
      admin,
      `e2e-2b-rm-partner-${suffix}@example.com`,
      password,
    );
    createdUserIds.push(adminUser.id, partnerUser.id);

    let hhId = '';
    const device = await createDeviceForUser(adminUser, 's2b-rm');
    try {
      hhId = await createHousehold(
        `Rumah Rm ${suffix}`,
        'Budi',
        device.client,
      );
      createdHouseholdIds.push(hhId);

      const { error: addErr } = await device.client.rpc('add_member', {
        p_household_id: hhId,
        p_email: partnerUser.email,
        p_display_name: 'Rina',
      });
      if (addErr) throw new Error(`add_member failed: ${addErr.message}`);

      await updateHouseholdSetup(
        device.client,
        hhId,
        {
          payday: midPayday,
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
      await seedCategories(device.db, hhId, []);
      const cats = await device.db.categories.toArray();
      const dapur = cats.find((c) => c.name === 'Dapur')!;
      const bca = await writeLocal(device.db, 'wallets', {
        id: crypto.randomUUID(),
        household_id: hhId,
        name: 'BCA',
        kind: 'bank',
        owner_user_id: adminUser.id,
        currency: 'IDR',
        opening_balance: '3000000',
        reconciled_on: null,
        sort_order: 0,
        deleted_at: null,
        created_at: new Date().toISOString(),
      });
      await createDebt(device.db, hhId, {
        direction: 'owe',
        name: 'Pak RT',
        amount: 200_000n,
        walletId: bca.id,
        promise: null,
        paidBy: partnerUser.id,
        occurredOn: today,
      });
      await writeLocal(device.db, 'transactions', {
        id: crypto.randomUUID(),
        household_id: hhId,
        kind: 'expense',
        occurred_on: today,
        wallet_id: bca.id,
        to_wallet_id: null,
        amount: '45000',
        category_id: dapur.id,
        paid_by: partnerUser.id,
        note: 'Beli buah Rina',
        tags: [],
        parent_id: null,
        splits: null,
        goal_id: null,
        rule_id: null,
        debt_id: null,
        deleted_at: null,
        created_at: new Date().toISOString(),
      });

      await device.engine.syncNow();
    } finally {
      await disposeDevice(device);
    }

    const { page, close } = await openFreshPage(browser, adminUser);
    try {
      await page.route('**/functions/v1/manage-members', async (route) => {
        const body = route.request().postDataJSON() as {
          action?: string;
          householdId?: string;
          userId?: string;
        };
        if (body.action === 'remove_member' && body.householdId && body.userId) {
          const { error } = await admin.rpc('remove_member', {
            p_household_id: body.householdId,
            p_user_id: body.userId,
          });
          if (error) {
            await route.fulfill({
              status: 400,
              contentType: 'application/json',
              body: JSON.stringify({ code: 'REMOVE_FAILED', error: error.message }),
            });
            return;
          }
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({ ok: true }),
          });
          return;
        }
        await route.continue();
      });

      await page.getByRole('button', { name: 'Atur', exact: true }).click();
      await expect(
        page.getByRole('heading', { name: 'Atur', exact: true }),
      ).toBeVisible();

      await page
        .getByRole('button', { name: /Rina.*atur ulang kata sandi atau hapus/ })
        .click();
      const dialog = page.getByRole('dialog');
      await dialog
        .getByRole('button', { name: 'Hapus dari rumah tangga' })
        .click();
      await dialog.getByRole('button', { name: 'Hapus anggota' }).click();

      await expect(dialog).toBeHidden();
      await expect(page.locator('.toast[role="status"]')).toContainText(
        'Rina dihapus dari rumah tangga.',
      );
      await expect(
        page.getByRole('button', { name: /Rina/ }),
      ).toBeHidden();

      // Historical transaction recorded by Rina still shows "Rina" in Riwayat
      await page.getByRole('button', { name: 'Kembali' }).click();
      await page.getByRole('button', { name: /Riwayat lengkap/ }).click();
      await expect(page.getByText('Beli buah Rina')).toBeVisible();
      await expect(page.getByText(/Dapur, BCA, Rina/)).toBeVisible();
    } finally {
      await close();
    }
  });
});
