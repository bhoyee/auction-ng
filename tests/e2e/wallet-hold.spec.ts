import { expect, test } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { pauseFixture } from './buyer-pause-fixture';

// Frozen wallet notices (owner decision 2026-12-04): a buyer whose wallet
// finance has put on hold sees why they can't withdraw, never the staff
// reason. Other wallet calls are answered as missing (no API runs here).
const origin = process.env.BUYER_BROWSER_URL ?? 'http://localhost:3310';
const api = process.env.BUYER_API_URL ?? 'http://localhost:4400';

for (const frozen of [true, false])
  test(`wallet page ${frozen ? 'shows the hold notice' : 'has no hold notice'}`, async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await pauseFixture(page, api, { offline: true });
    await page.route(api + '/wallet/status', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ frozen }),
      }),
    );
    await page.goto(origin + '/wallet');
    await page
      .getByRole('button', { name: 'Use necessary cookies', exact: true })
      .click();
    const notice = page.getByRole('status').filter({
      hasText: 'Your wallet is on hold while our team reviews it.',
    });
    const withdraw = page.getByRole('button', { name: 'Withdraw to bank' });
    if (!frozen) {
      await expect(withdraw).toBeVisible({ timeout: 60_000 });
      await expect(notice).toHaveCount(0);
      return;
    }
    await expect(notice).toBeVisible({ timeout: 60_000 });
    await expect(notice).toContainText(
      'You can still add money and collect items you’ve paid for.',
    );
    await expect(
      notice.getByRole('link', { name: 'Contact support' }),
    ).toHaveAttribute('href', '/customer-service');
    await expect(withdraw).toBeDisabled();
    await mkdir('docs/screenshots', { recursive: true });
    for (const width of [360, 768, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      await expect
        .poll(() =>
          page.evaluate(
            () => document.documentElement.scrollWidth <= window.innerWidth,
          ),
        )
        .toBe(true);
      await page.screenshot({
        path: `docs/screenshots/web-wallet-on-hold-${width}.png`,
        animations: 'disabled',
      });
    }
  });
