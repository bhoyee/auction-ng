import { test, expect, type Page } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { STAFF_PERMISSIONS } from '../../packages/shared/src/staff-permissions';

// Deleted items (owner 2026-12-12): admins choose 30 or 60 days before
// deleted items are removed permanently. Synthetic responses only; the API
// side is covered by apps/api/tests/record-retention.test.ts.
const url = process.env.STAFF_BROWSER_URL ?? 'http://localhost:3301';
const shots = 'docs/design/admin-record-retention';
const me = 'bc222441-9957-4550-a0a9-deddbde5f997';

async function fixture(page: Page) {
  const calls: { path: string; body: unknown }[] = [];
  let setting = {
    days: 60,
    revision: 2,
    updatedAt: new Date().toISOString(),
    updatedBy: 'Kemi Adeyemi',
    dueAt30: 4,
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
    else if (path === '/staff/record-retention') {
      if (request.method() === 'POST') {
        const sent = request.postDataJSON() as { days: number };
        setting = { ...setting, days: sent.days, revision: 3 };
      }
      body = setting;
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
  test(`deleted-item retention can be changed at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 960 });
    const calls = await fixture(page);
    await page.goto(url + '/?section=trash');
    const card = page.locator('section', {
      has: page.getByRole('heading', { name: 'Deleted items' }),
    });
    await expect(card.locator('strong', { hasText: '60 days' })).toBeVisible({
      timeout: 60_000,
    });
    await card.getByLabel('Remove deleted items after').selectOption('30');
    // Shortening warns how many go tonight.
    await expect(
      card.getByText(/4 deleted items are already 30 days old/),
    ).toBeVisible();
    await card
      .getByLabel('Why are you changing it?')
      .fill('Owner wants a shorter window');
    await mkdir(shots, { recursive: true });
    await card.screenshot({
      path: `${shots}/setting-${width}.png`,
      style: 'a[href="#staff-main"] { display: none !important; }',
    });
    await card.getByRole('button', { name: 'Save' }).click();
    await expect(
      card.getByText('Saved. Deleted items are now removed after 30 days.'),
    ).toBeVisible();
    expect(
      calls.find((c) => c.path === '/staff/record-retention')?.body,
    ).toMatchObject({ days: 30, expectedRevision: 2 });
  });
