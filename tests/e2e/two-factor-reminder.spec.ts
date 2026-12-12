import { expect, test, type Page } from '@playwright/test';
import { mkdir } from 'node:fs/promises';

// Two-step sign-in reminder (owner request 2026-12-11): calm, hidden for a
// week when closed, gone once 2FA is on. Synthetic responses only.
const buyerOrigin = process.env.BUYER_BROWSER_URL ?? 'http://localhost:3310';
const staffOrigin = process.env.STAFF_BROWSER_URL ?? 'http://localhost:3301';
const id = '12345678-1234-4234-8234-123456789012';
const shots = 'docs/design/two-factor-reminder';

function user(role: 'buyer' | 'admin', twoFactorEnabled: boolean) {
  return {
    id,
    name: role === 'buyer' ? 'Ada Okafor' : 'Tunde Bello',
    role,
    status: 'active',
    email: role + '@example.test',
    emailVerified: true,
    phone: null,
    phoneVerified: false,
    twoFactorEnabled,
  };
}

async function mockApi(
  page: Page,
  role: 'buyer' | 'admin',
  enabled: { value: boolean },
) {
  await page.route(/^http:\/\/localhost:(4000|4400)\//, async (route) => {
    const path = new URL(route.request().url()).pathname;
    let body: unknown = { items: [], nextCursor: null };
    if (path === '/auth/refresh' || path === '/auth/staff/refresh')
      body = {
        accessToken: 'x'.repeat(43),
        expiresInSeconds: 900,
        user: user(role, enabled.value),
      };
    else if (path === '/auth/security')
      body = {
        enabled: enabled.value,
        mandatory: false,
        recoveryCodesRemaining: enabled.value ? 10 : 0,
      };
    else if (path === '/staff/me')
      body = {
        name: 'Tunde Bello',
        roleName: 'Admin',
        permissions: ['dashboard.view'],
      };
    else if (path === '/staff/activity')
      body = { id, message: 'Activity recorded.' };
    else if (path === '/staff/preferences')
      body = { compactTables: false, reduceMotion: false };
    else if (path === '/staff/notifications')
      body = {
        items: [],
        nextCursor: null,
        unreadCount: 0,
        serverTime: new Date().toISOString(),
        emailMode: 'preview',
      };
    else if (path === '/buyers/notifications/summary')
      body = { unread: 0, awaitingPickup: 0 };
    else if (path === '/buyers/watchlist/count') body = { count: 0 };
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(body),
    });
  });
}

test('buyer sees the reminder, can hide it for a week, and it links to the setting', async ({
  page,
}) => {
  await mockApi(page, 'buyer', { value: false });
  await page.goto(buyerOrigin + '/privacy-policy');
  const reminder = page.getByRole('complementary', {
    name: 'Two-step sign-in reminder',
  });
  await expect(reminder).toBeVisible({ timeout: 60_000 });
  await expect(
    reminder.getByRole('link', { name: 'Turn on two-step sign-in' }),
  ).toHaveAttribute('href', '/account#two-factor');
  await mkdir(shots, { recursive: true });
  for (const width of [360, 768, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({ path: `${shots}/buyer-${width}.png` });
  }
  await reminder
    .getByRole('button', { name: 'Hide this reminder for 7 days' })
    .click();
  await expect(reminder).toBeHidden();
  const saved = await page.evaluate(
    (key) => Number(localStorage.getItem(key)),
    `agn.two-factor-reminder.v1.${id}`,
  );
  expect(saved - Date.now()).toBeGreaterThan(6.9 * 24 * 60 * 60 * 1000);
  await page.reload();
  await page.waitForLoadState('networkidle');
  await expect(reminder).toBeHidden();
});

test('buyer with two-step sign-in on sees no reminder', async ({ page }) => {
  await mockApi(page, 'buyer', { value: true });
  const signedIn = page.waitForResponse((r) =>
    r.url().endsWith('/auth/refresh'),
  );
  await page.goto(buyerOrigin + '/privacy-policy');
  await signedIn;
  await page.waitForLoadState('networkidle');
  await expect(
    page.getByRole('complementary', { name: 'Two-step sign-in reminder' }),
  ).toHaveCount(0);
});

test('staff reminder opens Account security and goes once 2FA is on', async ({
  page,
}) => {
  const enabled = { value: false };
  await mockApi(page, 'admin', enabled);
  await page.goto(staffOrigin + '/');
  const reminder = page.getByRole('complementary', {
    name: 'Two-step sign-in reminder',
  });
  await expect(reminder).toBeVisible({ timeout: 60_000 });
  await mkdir(shots, { recursive: true });
  for (const width of [360, 768, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await page.screenshot({ path: `${shots}/staff-${width}.png` });
  }
  await reminder
    .getByRole('button', { name: 'Turn on two-step sign-in' })
    .click();
  const security = page.getByRole('dialog', { name: 'Account security' });
  await expect(security).toBeVisible();
  // Pretend setup finished, then close: the status is read again.
  enabled.value = true;
  await security.getByRole('button', { name: /close/i }).first().click();
  await expect(reminder).toBeHidden();
});
