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

    husbandContext = await browser.newContext({
      viewport: { width: 360, height: 800 },
    });
    wifeContext = await browser.newContext({
      viewport: { width: 360, height: 800 },
    });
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

  test('admin signs in, completes setup, and adds wife via Atur; wife signs in to Beranda', async () => {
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
      .getByLabel('Namamu', { exact: true })
      .fill('Suami');
    await husbandPage
      .getByRole('button', { name: 'Buat rumah tangga', exact: true })
      .click();

    // Setup step 1: Uang masuk
    await expect(
      husbandPage.getByRole('heading', { name: 'Penyiapan awal', exact: true }),
    ).toBeVisible();
    await expect(husbandPage.getByText('Langkah 1 dari 3')).toBeVisible();
    await husbandPage
      .getByLabel('Gaji per bulan', { exact: true })
      .fill('8jt');
    await husbandPage
      .getByRole('button', { name: 'Lanjut', exact: true })
      .click();

    // Setup step 2: Dompet
    await expect(husbandPage.getByText('Langkah 2 dari 3')).toBeVisible();
    await expect(husbandPage.locator('#su-an-0')).toBeVisible();
    await husbandPage.locator('#su-ab-0').fill('1jt');
    await husbandPage.locator('#su-ab-1').fill('300rb');
    await husbandPage
      .getByRole('button', { name: 'Lanjut', exact: true })
      .click();

    // Setup step 3: Tabungan
    await expect(husbandPage.getByText('Langkah 3 dari 3')).toBeVisible();
    await husbandPage
      .getByRole('button', { name: 'Mulai pakai Pairwise', exact: true })
      .click();

    await expect(
      husbandPage.getByRole('heading', { name: 'Pairwise', exact: true }),
    ).toBeVisible();
    await expect(husbandPage.getByText('Uang keluar Rp0')).toBeVisible();
    await expect(
      husbandPage.getByText(/^Tersinkron \d{2}\.\d{2}$/),
    ).toBeVisible();
    await husbandRealtimeReady;

    // Admin adds wife in Atur -> Tambah anggota
    await husbandPage
      .getByRole('button', { name: 'Atur', exact: true })
      .click();
    await expect(
      husbandPage.getByRole('heading', { name: 'Atur', exact: true }),
    ).toBeVisible();
    await husbandPage
      .getByRole('button', { name: 'Tambah anggota', exact: true })
      .click();

    const addDialog = husbandPage.getByRole('dialog');
    await expect(addDialog).toBeVisible();
    await addDialog.getByLabel('Nama', { exact: true }).fill('Istri');
    await addDialog.getByLabel('Email', { exact: true }).fill(wifeEmail);
    await addDialog
      .getByLabel('Kata sandi sementara', { exact: true })
      .fill(wifePassword);
    await addDialog
      .getByRole('button', { name: 'Buat akun', exact: true })
      .click();

    await expect(addDialog).toBeHidden();
    await expect(
      husbandPage.getByText('Istri', { exact: true }),
    ).toBeVisible();

    await husbandPage
      .getByRole('button', { name: 'Beranda', exact: true })
      .click();
    await expect(husbandPage.getByText('Uang keluar Rp0')).toBeVisible();

    // Wife signs in on second browser and arrives on Beranda
    const wifeRealtimeReady = watchRealtimeSubscription(wifePage);
    await wifePage.goto('/');
    await wifePage.getByLabel('Email', { exact: true }).fill(wifeEmail);
    await wifePage
      .getByLabel('Kata sandi', { exact: true })
      .fill(wifePassword);
    await wifePage
      .getByRole('button', { name: 'Masuk', exact: true })
      .click();

    await expect(
      wifePage.getByRole('heading', { name: 'Pairwise', exact: true }),
    ).toBeVisible();
    await expect(wifePage.getByText('Uang keluar Rp0')).toBeVisible();
    await expect(
      wifePage.getByText('2 dompet, bisa dipakai belanja'),
    ).toBeVisible();
    await expect(
      wifePage.getByText(/^Tersinkron \d{2}\.\d{2}$/),
    ).toBeVisible();
    await wifeRealtimeReady;
  });

  test('admin records "bakso 25rb" via Catat -> wife sees it on Beranda and in Riwayat', async () => {
    await husbandPage.locator('#catatBtn').click();

    const dialog = husbandPage.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(
      dialog.getByRole('button', { name: 'Dapur', exact: true }),
    ).toBeVisible();

    await dialog.getByLabel('Jumlah', { exact: true }).fill('25rb');
    await expect(dialog.getByText('Terbaca Rp25.000')).toBeVisible();
    await dialog.getByRole('button', { name: 'Dapur', exact: true }).click();
    await dialog.locator('#catat-note').fill('bakso');
    await dialog.getByRole('button', { name: 'Simpan', exact: true }).click();

    await expect(dialog).toBeHidden();
    await expect(husbandPage.getByText('Uang keluar Rp25.000')).toBeVisible();
    await expect(
      husbandPage.locator('.view').getByRole('button', { name: /bakso/ }),
    ).toContainText('Rp25.000');

    // Wife receives it via realtime on Beranda
    await expect(wifePage.getByText('Uang keluar Rp25.000')).toBeVisible({
      timeout: 10_000,
    });
    const wifeHomeRow = wifePage
      .locator('.view')
      .getByRole('button', { name: /bakso/ });
    await expect(wifeHomeRow).toBeVisible({ timeout: 10_000 });
    await expect(wifeHomeRow).toContainText('Rp25.000');

    // Wife opens Riwayat lengkap and sees it there too
    await wifePage.getByRole('button', { name: /Riwayat lengkap/ }).click();
    await expect(
      wifePage.getByRole('heading', { name: 'Riwayat', exact: true }),
    ).toBeVisible();
    const wifeHistoryRow = wifePage
      .locator('.view')
      .getByRole('button', { name: /bakso/ });
    await expect(wifeHistoryRow).toBeVisible();
    await expect(wifeHistoryRow).toContainText('Rp25.000');

    await wifePage.getByRole('button', { name: 'Kembali', exact: true }).click();
    await expect(wifePage.getByText('Uang keluar Rp25.000')).toBeVisible();
  });

  test('wife goes offline, records "sayur 18rb" -> shows local/offline; goes online -> admin sees it within 10s', async () => {
    expect(wifeContext).not.toBeNull();

    await wifeContext!.setOffline(true);
    await expect(
      wifePage.getByText('HP ini tidak tersambung internet'),
    ).toBeVisible();

    await wifePage.locator('#catatBtn').click();
    const dialog = wifePage.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(
      dialog.getByRole('button', { name: 'Dapur', exact: true }),
    ).toBeVisible();

    await dialog.getByLabel('Jumlah', { exact: true }).fill('18rb');
    await dialog.getByRole('button', { name: 'Dapur', exact: true }).click();
    await dialog.locator('#catat-note').fill('sayur');
    await dialog.getByRole('button', { name: 'Simpan', exact: true }).click();

    await expect(dialog).toBeHidden();

    const wifeSayurRow = wifePage
      .locator('.view')
      .getByRole('button', { name: /sayur/ });
    await expect(wifeSayurRow).toBeVisible();
    await expect(wifeSayurRow).toContainText('Rp18.000');
    await expect(wifeSayurRow).toContainText('belum terkirim');
    await expect(wifePage.getByText(/Offline, \d+ menunggu/)).toBeVisible();
    await expect(wifePage.getByText('Uang keluar Rp43.000')).toBeVisible();

    await wifeContext!.setOffline(false);

    await expect(
      wifePage.getByText(/^Tersinkron \d{2}\.\d{2}$/),
    ).toBeVisible({ timeout: 10_000 });
    await expect(wifeSayurRow).not.toContainText('belum terkirim', {
      timeout: 10_000,
    });

    const adminSayurRow = husbandPage
      .locator('.view')
      .getByRole('button', { name: /sayur/ });
    await expect(adminSayurRow).toBeVisible({ timeout: 10_000 });
    await expect(adminSayurRow).toContainText('Rp18.000');
    await expect(husbandPage.getByText('Uang keluar Rp43.000')).toBeVisible({
      timeout: 10_000,
    });
  });

  test('wife deletes transaction then clicks "Batalkan" on undo toast -> remains visible in both browsers', async () => {
    await wifePage
      .locator('.view')
      .getByRole('button', { name: /sayur/ })
      .click();

    const dialog = wifePage.getByRole('dialog');
    await expect(
      dialog.getByRole('heading', { name: 'sayur', exact: true }),
    ).toBeVisible();
    await dialog.getByRole('button', { name: 'Hapus', exact: true }).click();

    await expect(
      dialog.getByRole('heading', { name: 'Hapus catatan?' }),
    ).toBeVisible();
    await dialog.getByRole('button', { name: 'Hapus', exact: true }).click();

    const toast = wifePage.getByRole('status');
    await expect(toast).toContainText('Catatan dihapus.');
    await toast.getByRole('button', { name: 'Batalkan', exact: true }).click();

    await expect(
      wifePage.getByText(/^Tersinkron \d{2}\.\d{2}$/),
    ).toBeVisible({ timeout: 10_000 });

    const wifeSayurRow = wifePage
      .locator('.view')
      .getByRole('button', { name: /sayur/ });
    await expect(wifeSayurRow).toBeVisible();
    await expect(wifeSayurRow).toContainText('Rp18.000');
    await expect(wifePage.getByText('Uang keluar Rp43.000')).toBeVisible();

    const adminSayurRow = husbandPage
      .locator('.view')
      .getByRole('button', { name: /sayur/ });
    await expect(adminSayurRow).toBeVisible({ timeout: 10_000 });
    await expect(adminSayurRow).toContainText('Rp18.000');
    await expect(husbandPage.getByText('Uang keluar Rp43.000')).toBeVisible({
      timeout: 10_000,
    });
  });
});
