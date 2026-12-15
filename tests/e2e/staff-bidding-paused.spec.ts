import { test, expect } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { STAFF_PERMISSIONS } from '../../packages/shared/src/staff-permissions';

// Owner report 2026-12-15: the email said bidding was paused while the staff
// pages only showed "Reconnecting". Synthetic staff responses only.
const staffUrl = process.env.STAFF_BROWSER_URL ?? 'http://localhost:3301';
const folder = 'docs/design/admin-bidding-paused';

test('says on every page when the bid engine paused itself, and clears by itself', async ({
  page,
}) => {
  test.setTimeout(120_000);
  let paused = true;
  await page.route(/http:\/\/localhost:(4000|4400)\//, async (route) => {
    const path = new URL(route.request().url()).pathname;
    let body: unknown = { items: [], nextCursor: null };
    if (path.startsWith('/staff/live-monitor/') && paused)
      return route.fulfill({
        status: 503,
        contentType: 'application/json',
        body: JSON.stringify({ statusCode: 503, message: 'Unavailable' }),
      });
    if (path === '/auth/refresh' || path === '/auth/staff/refresh')
      body = {
        accessToken: 'x'.repeat(43),
        expiresInSeconds: 900,
        user: {
          id: '10000000-0000-4000-8000-000000000999',
          name: 'Adaeze Okafor',
          role: 'admin',
          status: 'active',
          email: 'adaeze@example.test',
          emailVerified: true,
          phone: null,
          phoneVerified: false,
          twoFactorEnabled: true,
        },
      };
    else if (path === '/staff/me')
      body = {
        name: 'Adaeze Okafor',
        roleName: 'Admin',
        permissions: STAFF_PERMISSIONS,
        ...(paused ? { biddingPausedSince: '2026-12-15T02:31:44.000Z' } : {}),
      };
    else if (path === '/staff/preferences')
      body = { compactTables: false, reduceMotion: false };
    else if (path === '/staff/activity')
      body = {
        id: '10000000-0000-4000-8000-000000000998',
        message: 'Recorded',
      };
    else if (path === '/staff/notifications')
      body = {
        items: [],
        nextCursor: null,
        unreadCount: 0,
        serverTime: new Date().toISOString(),
      };
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(body),
    });
  });
  const banner = page.getByRole('alert').filter({
    hasText: 'Bidding is paused by the system',
  });
  await mkdir(folder, { recursive: true });
  await page.goto(staffUrl + '/?section=live-monitor');
  await expect(banner).toContainText('03:31', { timeout: 60_000 });
  await expect(page.locator('.lv-monitor-running')).toHaveText(
    'Bidding paused by the system',
  );
  await expect(
    page.getByRole('button', { name: 'Pause all bidding (emergency)' }),
  ).toHaveCount(0);
  await expect(
    page.getByText('Off while bidding is paused').first(),
  ).toBeVisible();
  await expect(page.getByText(/Check your connection/)).toHaveCount(0);
  for (const width of [360, 768, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    expect(
      await page.evaluate(
        () =>
          document.documentElement.scrollWidth -
          document.documentElement.clientWidth,
      ),
    ).toBeLessThanOrEqual(0);
    await page.screenshot({ path: `${folder}/live-monitor-${width}.png` });
  }
  await page.goto(staffUrl + '/?section=overview');
  await expect(banner).toBeVisible({ timeout: 60_000 });
  for (const width of [360, 768, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await page.screenshot({ path: `${folder}/overview-${width}.png` });
  }
  await expect(
    banner.getByRole('button', { name: 'Open System health' }),
  ).toBeVisible();
  paused = false;
  await expect(banner).toHaveCount(0, { timeout: 15_000 });
});
