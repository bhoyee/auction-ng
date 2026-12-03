import { test, expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';

// Owner request 2026-11-30: a dropped connection or a server restart must not
// paint every staff page red. Synthetic staff responses only.
const staffUrl = process.env.STAFF_BROWSER_URL ?? 'http://localhost:3301';

test('keeps the page calm through a dropped connection and recovers by itself', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.clock.install();
  const staffId = randomUUID();
  let offline = false;
  let expiredOnce = false;
  let slowRenewal = false;
  await page.route(/http:\/\/localhost:(4000|4400)\//, async (route) => {
    const path = new URL(route.request().url()).pathname;
    // A dropped connection: the request never gets an answer.
    if (offline && path === '/staff/me') return route.abort('failed');
    // The short-lived pass expired just before its silent renewal.
    if (expiredOnce && path.startsWith('/staff/')) {
      return route.fulfill({
        status: 401,
        contentType: 'application/json',
        body: JSON.stringify({ statusCode: 401, message: 'Expired' }),
      });
    }
    let body: unknown = { items: [], nextCursor: null };
    if (path === '/auth/refresh' || path === '/auth/staff/refresh') {
      // A renewal on a slow connection.
      if (slowRenewal) {
        await new Promise((done) => setTimeout(done, 1500));
        expiredOnce = false;
      }
      body = {
        accessToken: 'x'.repeat(43),
        expiresInSeconds: 900,
        user: {
          id: staffId,
          name: 'Adaeze Okafor',
          role: 'admin',
          status: 'active',
          email: 'adaeze@example.test',
          emailVerified: true,
          phone: null,
          phoneVerified: false,
          twoFactorEnabled: false,
        },
      };
    } else if (path === '/staff/me')
      body = {
        name: 'Adaeze Okafor',
        roleName: 'Admin',
        permissions: ['dashboard.view', 'risk.read'],
      };
    else if (path === '/staff/preferences')
      body = { compactTables: false, reduceMotion: false };
    else if (path === '/staff/notifications')
      body = {
        items: [],
        nextCursor: null,
        unreadCount: 0,
        serverTime: new Date().toISOString(),
      };
    else if (path === '/staff/activity')
      body = { id: randomUUID(), message: 'Recorded' };
    else if (path === '/admin/risk/counts')
      body = { openFlags: 0, openHigh: 0, watched: 0, suspended: 0, held: 0 };
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(body),
    });
  });
  await page.goto(staffUrl + '/?section=fraud');
  await expect(
    page.getByRole('heading', { name: 'Fraud and risk', exact: true }),
  ).toBeVisible({ timeout: 60_000 });

  offline = true;
  // One missed refresh: nothing changes on screen.
  await page.clock.fastForward(6_000);
  await expect(page.getByText(/could not be confirmed/)).toHaveCount(0);
  await expect(
    page.getByText(/Reconnecting… showing your last update/),
  ).toHaveCount(0);
  // A few misses in a row: a calm line, never the red error.
  await page.clock.fastForward(6_000);
  await page.clock.fastForward(6_000);
  await expect(
    page.getByText(/Reconnecting… showing your last update/),
  ).toBeVisible();
  await expect(page.getByText(/could not be confirmed/)).toHaveCount(0);
  await expect(
    page.getByRole('heading', { name: 'Fraud and risk', exact: true }),
  ).toBeVisible();

  offline = false;
  await page.clock.fastForward(6_000);
  await expect(
    page.getByText(/Reconnecting… showing your last update/),
  ).toHaveCount(0);

  // A "not signed in" answer while the pass renews shows no red banner.
  // Record the banner even if it only flashes for a moment.
  await page.evaluate(() => {
    const w = window as Window & { sawExpired?: boolean };
    w.sawExpired = false;
    new MutationObserver(() => {
      if (document.body.innerText.includes('Your staff session expired'))
        w.sawExpired = true;
    }).observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
    });
  });
  expiredOnce = true;
  slowRenewal = true;
  await page.clock.fastForward(6_000);
  await page.clock.fastForward(6_000);
  await page.waitForTimeout(2500);
  expect(
    await page.evaluate(
      () => (window as Window & { sawExpired?: boolean }).sawExpired,
    ),
  ).toBe(false);
  await expect(
    page.getByRole('heading', { name: 'Fraud and risk', exact: true }),
  ).toBeVisible();
});
