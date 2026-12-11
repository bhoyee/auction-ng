import { expect, test, type Page } from '@playwright/test';

const url = process.env.BUYER_BROWSER_URL ?? 'http://localhost:3310';
const id = '12565678-1234-4234-8234-123456789012';
const HINT = 'giddydeal-signed-in';

/** Answers the session check with the given status, or a real sign-in at 200. */
async function fixture(page: Page) {
  let status = 429;
  await page.route(/^http:\/\/localhost:(4000|4400)\//, async (route) => {
    const path = new URL(route.request().url()).pathname;
    let body: unknown = { items: [], nextCursor: null };
    if (path === '/auth/refresh') {
      if (status !== 200) return route.fulfill({ status, body: '{}' });
      body = {
        accessToken: 'x'.repeat(43),
        expiresInSeconds: 900,
        user: {
          id,
          name: 'Synthetic Buyer',
          role: 'buyer',
          status: 'active',
          email: 'buyer@example.test',
          emailVerified: true,
          phone: null,
          phoneVerified: false,
          address: null,
          passwordSet: true,
          twoFactorEnabled: false,
        },
      };
    } else if (path === '/auth/session' || path === '/auth/activity')
      body = {
        serverTime: new Date().toISOString(),
        idleExpiresAt: new Date(Date.now() + 900_000).toISOString(),
        expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
      };
    else if (path.endsWith('/watchlist/count')) body = { count: 0 };
    else if (path.endsWith('/notifications/summary'))
      body = { unread: 0, awaitingPickup: 0 };
    else if (path.endsWith('/savings')) body = { savedKobo: 0, paidItems: 0 };
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(body),
    });
  });
  return (next: number) => {
    status = next;
  };
}

for (const width of [360, 768, 1280])
  test(`a busy server offers another try instead of signing the buyer out at ${width}`, async ({
    page,
  }, info) => {
    await page.setViewportSize({ width, height: 900 });
    const answer = await fixture(page);
    await page.addInitScript((key) => localStorage.setItem(key, '1'), HINT);
    await page.goto(`${url}/account`);
    const alert = page.getByRole('alert').filter({
      hasText: 'We could not check your sign-in',
    });
    await expect(alert).toBeVisible();
    await expect(page).toHaveURL(`${url}/account`);
    expect(await page.evaluate((key) => localStorage.getItem(key), HINT)).toBe(
      '1',
    );
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await page.screenshot({ path: info.outputPath(`busy-${width}.png`) });
    answer(200);
    await alert.getByRole('button', { name: 'Try again' }).click();
    await expect(page.getByLabel('Full name', { exact: true })).toBeVisible();
    await expect(page).toHaveURL(`${url}/account`);
  });

test('a refused session still goes to sign-in', async ({ page }) => {
  const answer = await fixture(page);
  answer(401);
  await page.goto(`${url}/account`);
  await expect(page).toHaveURL(`${url}/sign-in?next=%2Faccount`);
});

test('the page opens by itself when the connection returns', async ({
  page,
}) => {
  const answer = await fixture(page);
  await page.goto(`${url}/account`);
  await expect(page.getByText('We could not check your sign-in')).toBeVisible();
  answer(200);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(page.getByLabel('Full name', { exact: true })).toBeVisible();
});
