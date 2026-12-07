import AxeBuilder from '@axe-core/playwright';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  createAdminClient,
  createTestUser,
  type TestUser,
} from '../helpers/local-supabase';

function watchRealtimeSubscription(page: Page): Promise<void> {
  return new Promise((resolve) => {
    let settled = false;
    let fallbackTimer: ReturnType<typeof setTimeout> | null = null;

    const done = () => {
      if (settled) {
        return;
      }
      settled = true;
      if (fallbackTimer !== null) {
        clearTimeout(fallbackTimer);
        fallbackTimer = null;
      }
      resolve();
    };

    const handlePayload = (payload: string | Buffer) => {
      const text =
        typeof payload === 'string' ? payload : payload.toString('utf8');
      if (text.includes('Subscribed to PostgreSQL')) {
        done();
        return;
      }
      if (
        text.includes('"phx_reply"') &&
        text.includes('"status":"ok"') &&
        text.includes('"postgres_changes"')
      ) {
        // Wait briefly for Supabase Realtime's WAL listener ack before resolving.
        if (fallbackTimer === null) {
          fallbackTimer = setTimeout(done, 1_500);
        }
      }
    };

    page.on('websocket', (ws) => {
      if (!ws.url().includes('/realtime/')) {
        return;
      }
      ws.on('framereceived', (frame) => {
        handlePayload(frame.payload);
      });
    });
  });
}

test('LoginScreen has zero axe-core violations at 360px width', async ({
  browser,
}) => {
  const context = await browser.newContext({
    viewport: { width: 360, height: 800 },
  });
  const page = await context.newPage();

  try {
    await page.goto('/');
    await expect(
      page.getByRole('button', { name: 'Masuk', exact: true }),
    ).toBeVisible();
    await expect(
      page.getByText(
        'Lupa kata sandi? Minta admin rumah tangga mengatur ulang.',
      ),
    ).toBeVisible();

    const results = await new AxeBuilder({ page }).analyze();
    expect(results.violations).toEqual([]);
  } finally {
    await context.close();
  }
});

test.describe.serial('two-browser household sync', () => {
  const suffix = crypto.randomUUID().slice(0, 8);
  const householdName = `Keluarga Uji ${suffix}`;
  const password = `TestPass-${suffix}!`;
  const wifeEmail = `e2e-wife-${suffix}@example.com`;
  const wifePassword = `WifePass-${suffix}!`;

  let admin: SupabaseClient | null = null;
  let husbandUser: TestUser | null = null;
  let husbandContext: BrowserContext | null = null;
  let wifeContext: BrowserContext | null = null;
  let husbandPage: Page;
  let wifePage: Page;

  test.beforeAll(async ({ browser }) => {
    admin = createAdminClient();
    husbandUser = await createTestUser(
      admin,
      `e2e-husband-${suffix}@example.com`,
      password,
    );

    husbandContext = await browser.newContext();
    wifeContext = await browser.newContext();
    husbandPage = await husbandContext.newPage();
    wifePage = await wifeContext.newPage();
  });

  test.afterAll(async () => {
    await Promise.allSettled([
      husbandContext?.close(),
      wifeContext?.close(),
    ]);

    if (admin && husbandUser) {
      const userIdsToDelete = new Set<string>([husbandUser.id]);
      const { data: membership } = await admin
        .from('household_members')
        .select('household_id')
        .eq('user_id', husbandUser.id)
        .maybeSingle();

      if (membership?.household_id) {
        const { data: members } = await admin
          .from('household_members')
          .select('user_id')
          .eq('household_id', membership.household_id);

        for (const member of members ?? []) {
          if (typeof member.user_id === 'string' && member.user_id.length > 0) {
            userIdsToDelete.add(member.user_id);
          }
        }

        await admin
          .from('households')
          .delete()
          .eq('id', membership.household_id);
      }

      await Promise.allSettled(
        Array.from(userIdsToDelete).map((id) =>
          admin!.auth.admin.deleteUser(id),
        ),
      );
    }
  });

  test('husband signs in, creates household, adds wife; wife signs in and sees household name', async () => {
    expect(husbandUser).not.toBeNull();

    const husbandRealtimeReady = watchRealtimeSubscription(husbandPage);
    await husbandPage.goto('/');
    await husbandPage
      .getByLabel('Email', { exact: true })
      .fill(husbandUser!.email);
    await husbandPage
      .getByLabel('Kata sandi', { exact: true })
      .fill(husbandUser!.password);
    await husbandPage
      .getByRole('button', { name: 'Masuk', exact: true })
      .click();

    await expect(
      husbandPage.getByLabel('Nama rumah tangga', { exact: true }),
    ).toBeVisible();
    await husbandPage
      .getByLabel('Nama rumah tangga', { exact: true })
      .fill(householdName);
    await husbandPage
      .getByLabel('Nama tampilan', { exact: true })
      .fill('Suami');
    await husbandPage
      .getByRole('button', { name: 'Buat rumah tangga', exact: true })
      .click();

    await expect(
      husbandPage.getByRole('heading', { name: householdName }),
    ).toBeVisible();
    await expect(husbandPage.getByText('Tersinkron')).toBeVisible();

    await husbandPage
      .getByLabel('Nama tampilan anggota', { exact: true })
      .fill('Istri');
    await husbandPage
      .getByLabel('Email anggota', { exact: true })
      .fill(wifeEmail);
    await husbandPage
      .getByLabel('Kata sandi awal', { exact: true })
      .fill(wifePassword);
    await husbandPage
      .getByRole('button', { name: 'Buat akun', exact: true })
      .click();

    await expect(
      husbandPage.getByText(
        'Akun dibuat. Masukkan email dan kata sandi ini di HP anggota.',
      ),
    ).toBeVisible();
    await expect(
      husbandPage.getByRole('listitem').filter({ hasText: 'Istri' }),
    ).toBeVisible();

    const wifeRealtimeReady = watchRealtimeSubscription(wifePage);
    await wifePage.goto('/');
    await wifePage.getByLabel('Email', { exact: true }).fill(wifeEmail);
    await wifePage
      .getByLabel('Kata sandi', { exact: true })
      .fill(wifePassword);
    await wifePage.getByRole('button', { name: 'Masuk', exact: true }).click();

    await expect(
      wifePage.getByRole('heading', { name: householdName }),
    ).toBeVisible();
    await expect(wifePage.getByText('Tersinkron')).toBeVisible();
    await Promise.all([husbandRealtimeReady, wifeRealtimeReady]);
  });

  test('husband adds wallet and Rp25.000 expense -> appears on wife page within 5s via realtime', async () => {
    await husbandPage
      .getByLabel('Nama dompet', { exact: true })
      .fill('Dompet Utama');
    await husbandPage
      .getByRole('button', { name: 'Tambah dompet', exact: true })
      .click();
    await expect(
      husbandPage.getByLabel('Dompet', { exact: true }).locator('option'),
    ).toContainText(['Dompet Utama']);

    await husbandPage
      .getByLabel('Dompet', { exact: true })
      .selectOption({ label: 'Dompet Utama' });
    await husbandPage.getByLabel('Nominal', { exact: true }).fill('25000');
    await husbandPage
      .getByLabel('Catatan', { exact: true })
      .fill('Beli kopi');
    await husbandPage
      .getByRole('button', { name: 'Tambah pengeluaran', exact: true })
      .click();

    await expect(wifePage.getByText('Rp25.000')).toBeVisible({
      timeout: 5_000,
    });
    await expect(wifePage.getByText('Beli kopi')).toBeVisible({
      timeout: 5_000,
    });

    await expect(husbandPage.getByText('Tersinkron')).toBeVisible();
    await expect(wifePage.getByText('Tersinkron')).toBeVisible();
    await expect(
      wifePage.getByLabel('Dompet', { exact: true }).locator('option'),
    ).toContainText(['Dompet Utama']);
  });

  test('wife goes offline, adds expense -> Tersimpan di perangkat; goes online -> appears on husband page within 10s', async () => {
    expect(wifeContext).not.toBeNull();

    await wifeContext!.setOffline(true);

    await wifePage
      .getByLabel('Dompet', { exact: true })
      .selectOption({ label: 'Dompet Utama' });
    await wifePage.getByLabel('Nominal', { exact: true }).fill('18000');
    await wifePage
      .getByLabel('Catatan', { exact: true })
      .fill('Belanja sayur');
    await wifePage
      .getByRole('button', { name: 'Tambah pengeluaran', exact: true })
      .click();

    await expect(wifePage.getByText('Belanja sayur')).toBeVisible();
    await expect(wifePage.getByText('Rp18.000')).toBeVisible();
    await expect(wifePage.getByText('Tersimpan di perangkat')).toBeVisible();

    await wifeContext!.setOffline(false);

    await expect(husbandPage.getByText('Belanja sayur')).toBeVisible({
      timeout: 10_000,
    });
    await expect(husbandPage.getByText('Rp18.000')).toBeVisible({
      timeout: 10_000,
    });
    await expect(wifePage.getByText('Tersinkron')).toBeVisible({
      timeout: 10_000,
    });
  });

  test('wife clicks Keluar while offline with 1 pending entry -> shows pending warning and stays signed in', async () => {
    expect(wifeContext).not.toBeNull();

    await wifeContext!.setOffline(true);

    await wifePage
      .getByLabel('Dompet', { exact: true })
      .selectOption({ label: 'Dompet Utama' });
    await wifePage.getByLabel('Nominal', { exact: true }).fill('5000');
    await wifePage
      .getByLabel('Catatan', { exact: true })
      .fill('Parkir pasar');
    await wifePage
      .getByRole('button', { name: 'Tambah pengeluaran', exact: true })
      .click();

    await expect(wifePage.getByText('Parkir pasar')).toBeVisible();
    await wifePage
      .getByRole('button', { name: 'Keluar', exact: true })
      .click();

    await expect(
      wifePage.getByText(/Ada 1 catatan yang belum terkirim/),
    ).toBeVisible();
    await expect(
      wifePage.getByRole('heading', { name: householdName }),
    ).toBeVisible();
    await expect(
      wifePage.getByRole('button', { name: 'Masuk', exact: true }),
    ).toHaveCount(0);

    await wifePage
      .getByRole('button', { name: 'Batal', exact: true })
      .click();
    await wifeContext!.setOffline(false);
    await expect(wifePage.getByText('Tersinkron')).toBeVisible({
      timeout: 10_000,
    });

    const row = wifePage
      .getByRole('listitem')
      .filter({ hasText: 'Parkir pasar' });
    await row.getByRole('button', { name: 'Hapus', exact: true }).click();
    await expect(wifePage.getByText('Parkir pasar')).toHaveCount(0);
    await expect(husbandPage.getByText('Parkir pasar')).toHaveCount(0, {
      timeout: 10_000,
    });
  });
});
