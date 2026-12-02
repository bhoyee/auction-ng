import { expect, test } from '@playwright/test';

// After a deploy, an open staff tab must not break (2026-12-02): unknown
// permissions from a newer API are ignored, and a newer build offers a
// reload. Synthetic responses only.
const url = process.env.STAFF_BROWSER_URL ?? 'http://localhost:3301';
const id = '12345678-1234-4234-8234-123456789012';

test('ignores permissions it does not know and offers a reload after a deploy', async ({
  page,
}) => {
  let deployed = false;
  await page.route('**/api/version', async (route) => {
    if (!deployed) return route.continue();
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ version: 'a-newer-build' }),
    });
  });
  await page.route(/http:\/\/localhost:(4000|4400)\//, async (route) => {
    const path = new URL(route.request().url()).pathname;
    let body: unknown = { items: [], nextCursor: null };
    if (path === '/auth/staff/refresh')
      body = {
        accessToken: 'x'.repeat(43),
        expiresInSeconds: 900,
        user: {
          id,
          name: 'Synthetic staff',
          role: 'admin',
          status: 'active',
          email: 'staff@example.test',
          emailVerified: true,
          phone: null,
          phoneVerified: false,
          twoFactorEnabled: false,
        },
      };
    else if (path === '/staff/me')
      body = {
        name: 'Synthetic staff',
        roleName: 'Admin',
        // A permission added by a newer deploy.
        permissions: ['dashboard.view', 'buyers.read', 'something.new_later'],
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
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(body),
    });
  });
  await page.goto(url + '/?section=profile');
  // Signed in normally despite the unknown permission.
  await expect(page.getByLabel('Open account menu')).toBeVisible({
    timeout: 60_000,
  });
  await expect(page.getByText(/could not be confirmed/)).toHaveCount(0);
  await expect(
    page
      .getByRole('navigation', { name: 'Staff navigation' })
      .getByRole('button', { name: 'Buyers', exact: true }),
  ).toBeVisible();
  await expect(page.getByText(/A new version of the staff portal/)).toHaveCount(
    0,
  );

  // A deploy happens; the next check (on focus here) offers a reload.
  deployed = true;
  await page.waitForTimeout(10_500);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(
    page.getByText('A new version of the staff portal is ready.'),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: 'Reload now' })).toBeVisible();
});
