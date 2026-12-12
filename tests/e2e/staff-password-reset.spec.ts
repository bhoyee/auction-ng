import { expect, test, type Page } from '@playwright/test';
import { mkdir } from 'node:fs/promises';

// Staff "Forgot password?" and the reset page (2026-12-12). Synthetic
// responses only; the API side is covered by staff-sign-in-security.test.ts.
const url = process.env.STAFF_BROWSER_URL ?? 'http://localhost:3301';
const shots = 'docs/design/staff-password-reset';
const token = 'a'.repeat(43);

async function mockApi(page: Page, twoFactor: boolean) {
  const calls: { path: string; body: unknown }[] = [];
  await page.route(/http:\/\/localhost:(4000|4400)\//, async (route) => {
    const path = new URL(route.request().url()).pathname;
    const body = route.request().postDataJSON() as unknown;
    calls.push({ path, body });
    if (path === '/auth/staff/refresh')
      return route.fulfill({ status: 401, body: '{}' });
    if (path === '/auth/staff/password-reset/request')
      return route.fulfill({ status: 202, body: '{"message":"ok"}' });
    if (path === '/auth/staff/password-reset/check')
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          twoFactor,
          expiresAt: new Date(Date.now() + 1800000).toISOString(),
        }),
      });
    if (path === '/auth/staff/password-reset/finish')
      return route.fulfill({ status: 204 });
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: '{}',
    });
  });
  return calls;
}

test('forgot password sends a link and says the same thing for any address', async ({
  page,
}) => {
  const calls = await mockApi(page, false);
  await page.goto(url + '/?forgot=1');
  const dialog = page.getByRole('dialog', {
    name: 'Reset your staff password',
  });
  await expect(dialog).toBeVisible({ timeout: 60_000 });
  // The email link's ?forgot=1 is removed once the window opens.
  expect(new URL(page.url()).search).toBe('');
  await dialog.getByLabel('Staff email').fill('halima@giddydeal.ng');
  await mkdir(shots, { recursive: true });
  for (const width of [360, 768, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await page.screenshot({ path: `${shots}/forgot-${width}.png` });
  }
  await dialog.getByRole('button', { name: 'Send reset link' }).click();
  await expect(dialog.getByRole('status')).toContainText(
    'If halima@giddydeal.ng belongs to a staff account',
  );
  expect(
    calls.find((c) => c.path === '/auth/staff/password-reset/request')?.body,
  ).toEqual({ email: 'halima@giddydeal.ng', client: 'web' });
});

test('reset page asks for the authenticator when it is on and confirms the change', async ({
  page,
}) => {
  const calls = await mockApi(page, true);
  await page.goto(url + '/reset-password#' + token);
  await expect(
    page.getByRole('heading', { name: 'Choose a new password' }),
  ).toBeVisible({ timeout: 60_000 });
  // The link is removed from the address bar after it's read.
  expect(new URL(page.url()).hash).toBe('');
  const password = 'A brand new staff passphrase 2026';
  await page.getByLabel('New password', { exact: true }).fill(password);
  await page.getByLabel('Confirm new password', { exact: true }).fill(password);
  await expect(page.getByLabel('Authenticator code')).toBeVisible();
  for (const width of [360, 768, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await page.screenshot({ path: `${shots}/reset-${width}.png` });
  }
  await page.getByLabel('Authenticator code').pressSequentially('123456');
  await page.getByRole('button', { name: 'Save new password' }).click();
  await expect(
    page.getByRole('heading', { name: 'Your password has been changed' }),
  ).toBeVisible();
  await page.screenshot({ path: `${shots}/done-1280.png` });
  expect(
    calls.find((c) => c.path === '/auth/staff/password-reset/finish')?.body,
  ).toEqual({
    token,
    newPassword: password,
    factor: { method: 'authenticator', code: '123456' },
  });
});

test('an expired link explains what to do next', async ({ page }) => {
  await page.route(/http:\/\/localhost:(4000|4400)\//, (route) =>
    route.fulfill({ status: 400, body: '{}' }),
  );
  await page.goto(url + '/reset-password#' + token);
  await expect(
    page.getByRole('heading', { name: 'This reset link can’t be used' }),
  ).toBeVisible({ timeout: 60_000 });
  await expect(
    page.getByRole('link', { name: 'Ask for a new link' }),
  ).toHaveAttribute('href', '/?forgot=1');
  await page.setViewportSize({ width: 360, height: 800 });
  await page.screenshot({ path: `${shots}/expired-360.png` });
});
