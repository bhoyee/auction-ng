import { test, expect, type Page } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import {
  STAFF_PERMISSIONS,
  staffPermissionsFor,
} from '../../packages/shared/src/staff-permissions';

// Staff and roles part 1 (2026-12-11): the role form lists every permission
// in plain words, grouped, and only an admin can tick the two admin-only ones.
const url = process.env.STAFF_BROWSER_URL ?? 'http://localhost:3301';
async function fixture(page: Page, role: 'admin' | 'manager') {
  const id = 'bc222441-9957-4550-a0a9-deddbde5f997';
  const now = new Date().toISOString();
  const permissions =
    role === 'admin'
      ? [...STAFF_PERMISSIONS]
      : [...staffPermissionsFor('manager'), 'staff.manage'];
  await page.route('http://localhost:4000/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    let body: unknown = { items: [], nextCursor: null };
    if (path === '/auth/staff/refresh')
      body = {
        accessToken: 'x'.repeat(43),
        expiresInSeconds: 900,
        user: {
          id,
          name: 'Kemi Adeyemi',
          role,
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
        roleName: role === 'admin' ? 'Admin' : 'Staff lead',
        permissions,
      };
    else if (path === '/staff/preferences')
      body = { compactTables: false, reduceMotion: false };
    else if (path === '/staff/activity')
      body = { id, message: 'Activity recorded.' };
    else if (path === '/staff/notifications')
      body = {
        items: [],
        nextCursor: null,
        unreadCount: 0,
        serverTime: now,
        emailMode: 'preview',
      };
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(body),
    });
  });
  await page.goto(url + '/?section=staff');
  await page.getByRole('button', { name: 'Create role', exact: true }).click();
  return page.getByRole('dialog');
}

for (const width of [360, 768, 1280, 1440])
  test(`role form groups every permission in plain words at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 960 });
    const dialog = await fixture(page, 'admin');
    await expect(
      dialog.getByText(`Allowed functions (0 of ${STAFF_PERMISSIONS.length})`),
    ).toBeVisible();
    for (const group of ['Items and stock', 'Money', 'Administration'])
      await expect(dialog.getByText(group, { exact: true })).toBeVisible();
    const manage = dialog.getByRole('checkbox', {
      name: /Manage staff and roles/,
    });
    await expect(manage).toBeEnabled();
    await manage.check();
    await dialog.getByRole('checkbox', { name: /Control one item/ }).check();
    await expect(
      dialog.getByText(`Allowed functions (2 of ${STAFF_PERMISSIONS.length})`),
    ).toBeVisible();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await mkdir('docs/design/admin-staff-roles', { recursive: true });
    await page.screenshot({
      path: `docs/design/admin-staff-roles/role-form-${width}.png`,
      fullPage: true,
    });
  });

test('a delegated staff manager cannot tick the admin-only permissions', async ({
  page,
}) => {
  const dialog = await fixture(page, 'manager');
  for (const name of [/Manage staff and roles/, /Delete for good/])
    await expect(dialog.getByRole('checkbox', { name })).toBeDisabled();
  await expect(
    dialog.getByRole('checkbox', { name: /Pause all bidding/ }),
  ).toBeEnabled();
});
