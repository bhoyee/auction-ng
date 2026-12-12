import { test, expect, type Page } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { STAFF_PERMISSIONS } from '../../packages/shared/src/staff-permissions';

// Fees and rules › Withdrawal approval (owner 2026-12-12): the daily
// withdrawal limit per buyer sits under the approval amount and saves on its
// own. Synthetic responses only; the API side is covered by
// apps/api/tests/withdrawals.test.ts.
const url = process.env.STAFF_BROWSER_URL ?? 'http://localhost:3301';
const shots = 'docs/design/admin-payout-rules';
const me = 'bc222441-9957-4550-a0a9-deddbde5f997';

async function fixture(page: Page) {
  const calls: { path: string; body: unknown }[] = [];
  let rules = {
    approvalAboveKobo: 5_000_000,
    dailyLimitKobo: 50_000_000,
    revision: 3,
    updatedAt: new Date().toISOString(),
    updatedBy: 'Kemi Adeyemi',
  };
  await page.route('http://localhost:4000/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    const request = route.request();
    if (request.method() === 'POST')
      calls.push({ path, body: request.postDataJSON() as unknown });
    let body: unknown = { items: [], nextCursor: null };
    if (path === '/auth/staff/refresh')
      body = {
        accessToken: 'x'.repeat(43),
        expiresInSeconds: 900,
        user: {
          id: me,
          name: 'Kemi Adeyemi',
          role: 'admin',
          status: 'active',
          email: 'staff@example.test',
          emailVerified: true,
          phone: null,
          phoneVerified: false,
          twoFactorEnabled: true,
        },
      };
    else if (path === '/staff/me')
      body = {
        name: 'Kemi Adeyemi',
        roleName: 'Admin',
        permissions: [...STAFF_PERMISSIONS],
      };
    else if (path === '/staff/preferences')
      body = { compactTables: false, reduceMotion: false };
    else if (path === '/staff/activity')
      body = { id: me, message: 'Activity recorded.' };
    else if (path === '/staff/notifications')
      body = {
        items: [],
        nextCursor: null,
        unreadCount: 0,
        serverTime: new Date().toISOString(),
        emailMode: 'preview',
      };
    else if (path.endsWith('/refunds-payouts/rules')) {
      if (request.method() === 'POST') {
        const sent = request.postDataJSON() as { dailyLimitKobo?: number };
        rules = {
          ...rules,
          dailyLimitKobo: sent.dailyLimitKobo ?? rules.dailyLimitKobo,
          revision: rules.revision + 1,
        };
      }
      body = rules;
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(body),
    });
  });
  return calls;
}

for (const width of [360, 768, 1280])
  test(`daily withdrawal limit can be changed at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 960 });
    const calls = await fixture(page);
    await page.goto(url + '/?section=finance&tab=settings');
    const card = page.locator('section', {
      has: page.getByRole('heading', { name: 'Withdrawal approval' }),
    });
    await expect(card.getByText('₦500,000')).toBeVisible({ timeout: 60_000 });
    const form = card.getByRole('form', { name: 'daily limit' });
    const save = form.getByRole('button', { name: 'Save daily limit' });
    await expect(save).toBeDisabled();
    await form.getByLabel('New amount (₦)').fill('750,000');
    await form
      .getByLabel('Why are you changing it?')
      .fill('Owner raised the limit for resellers');
    await save.click();
    await expect(
      form.getByText('Each buyer can now withdraw up to ₦750,000 a day.'),
    ).toBeVisible();
    const sent = calls.find((c) => c.path.endsWith('/refunds-payouts/rules'));
    expect(sent?.body).toMatchObject({
      dailyLimitKobo: 75_000_000,
      expectedRevision: 3,
    });
    // Only the limit is sent; the approval amount is left alone.
    expect(sent?.body).not.toHaveProperty('approvalAboveKobo');
    await mkdir(shots, { recursive: true });
    // The skip link sits over the card when it scrolls to the top.
    await card.screenshot({
      path: `${shots}/daily-limit-${width}.png`,
      style: 'a[href="#staff-main"] { display: none !important; }',
    });
  });
