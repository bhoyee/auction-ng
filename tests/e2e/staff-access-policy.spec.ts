import { test, expect, type Page } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { STAFF_PERMISSIONS } from '../../packages/shared/src/staff-permissions';

// Staff access policy (2026-12-15): confirm it's you, the seven-day two-step
// countdown and the set-up screen. Synthetic staff responses only.
const staffUrl = process.env.STAFF_BROWSER_URL ?? 'http://localhost:3301';
const day = 86_400_000;
const challenge = '10000000-0000-4000-8000-000000000777';
const status = (over: object = {}) => ({
  state: 'ok',
  reasons: [],
  authenticator: true,
  twoStepDueAt: null,
  confirmedUntil: null,
  serverTime: new Date().toISOString(),
  ...over,
});
type Reply = { status?: number; body: unknown };
async function staff(
  page: Page,
  answer: (path: string, body: unknown) => Reply | undefined,
) {
  await page.route(/http:\/\/localhost:(4000|4400)\//, async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const special = answer(
      path,
      request.method() === 'POST' ? request.postDataJSON() : undefined,
    );
    let body: unknown = special?.body ?? { items: [], nextCursor: null };
    if (special) {
      // Answered by the test.
    } else if (path === '/auth/staff/refresh')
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
        },
      };
    else if (path === '/staff/me')
      body = {
        name: 'Adaeze Okafor',
        roleName: 'Admin',
        permissions: STAFF_PERMISSIONS,
      };
    else if (path === '/staff/preferences')
      body = { compactTables: false, reduceMotion: false };
    else if (path === '/staff/activity')
      body = { id: challenge, message: 'Recorded' };
    else if (path === '/staff/notifications')
      body = {
        items: [],
        nextCursor: null,
        unreadCount: 0,
        serverTime: new Date().toISOString(),
      };
    await route.fulfill({
      status: special?.status ?? 200,
      contentType: 'application/json',
      body: JSON.stringify(body),
    });
  });
}
async function shots(page: Page, name: string) {
  const folder = 'docs/design/staff-access-policy';
  await mkdir(folder, { recursive: true });
  for (const width of [360, 768, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    expect(
      await page.evaluate(
        () =>
          document.documentElement.scrollWidth -
          document.documentElement.clientWidth,
      ),
    ).toBeLessThanOrEqual(0);
    await page.screenshot({ path: `${folder}/${name}-${width}.png` });
  }
}
const refusal = {
  status: 403,
  body: { code: 'STAFF_CONFIRM_REQUIRED', message: 'Confirm it’s you.' },
};
/** A sensitive request made the way every page's API client makes it. */
const sensitive = (page: Page) =>
  page.evaluate(async () => {
    const api = performance
      .getEntriesByType('resource')
      .map((entry) => new URL(entry.name))
      .find((url) => /^(4000|4400)$/.test(url.port));
    const response = await fetch(api?.origin + '/admin/invoices/export', {
      headers: { Authorization: 'Bearer old' },
      signal: AbortSignal.timeout(15_000),
    });
    return { status: response.status, body: await response.json() };
  });

test('an unusual sign-in is confirmed by password and email before the portal opens', async ({
  page,
}) => {
  let confirmed = false;
  const opened: string[] = [];
  await staff(page, (path, body) => {
    if (path === '/auth/staff/confirm')
      return {
        body: status({
          authenticator: false,
          twoStepDueAt: new Date(Date.now() + 6 * day).toISOString(),
          ...(confirmed
            ? {}
            : { state: 'confirm', reasons: ['new-device', 'new-country'] }),
        }),
      };
    if (path === '/auth/staff/confirm/start')
      return (body as { password: string }).password === 'right password'
        ? {
            body: {
              id: challenge,
              expiresAt: new Date(Date.now() + 300_000).toISOString(),
            },
          }
        : {
            status: 400,
            body: {
              code: 'FIELD_ERROR',
              field: 'password',
              message: 'That password isn’t right. Check it and try again.',
            },
          };
    if (path === '/auth/staff/confirm/finish') {
      confirmed = true;
      return {
        body: status({
          authenticator: false,
          twoStepDueAt: new Date(Date.now() + 6 * day).toISOString(),
        }),
      };
    }
    if (path.startsWith('/admin/')) opened.push(path);
    return undefined;
  });
  await page.goto(staffUrl + '/');
  await expect(
    page.getByRole('heading', { name: 'Confirm it’s you' }),
  ).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText(/country you haven’t worked from/)).toBeVisible();
  await shots(page, 'confirm-sign-in');
  // Nothing behind the check has been asked for.
  expect(opened).toEqual([]);
  const password = page.getByRole('textbox', {
    name: 'Your staff password',
  });
  await password.fill('wrong');
  await page.getByRole('button', { name: 'Send code' }).click();
  await expect(page.getByText(/That password isn’t right/)).toBeVisible();
  await password.fill('right password');
  await page.getByRole('button', { name: 'Send code' }).click();
  await page.getByLabel('Code from your email').fill('123456');
  await page.getByRole('button', { name: 'Confirm', exact: true }).click();
  const countdown = page.getByRole('complementary', {
    name: 'Two-step sign-in deadline',
  });
  await expect(countdown).toContainText('6 days left');
  await shots(page, 'countdown');
  await countdown
    .getByRole('button', { name: 'Turn on two-step sign-in' })
    .click();
  await expect(
    page.getByRole('dialog', { name: 'Account security' }),
  ).toBeVisible();
});

test('a sensitive action asks for the authenticator, then carries on', async ({
  page,
}) => {
  let confirmed = false;
  let finishes = 0;
  await staff(page, (path) => {
    if (path === '/auth/staff/confirm') return { body: status() };
    if (path === '/auth/staff/confirm/finish') {
      finishes++;
      if (finishes === 1)
        return { status: 422, body: { code: 'TWO_FACTOR_INVALID' } };
      confirmed = true;
      return { body: status() };
    }
    if (path === '/admin/invoices/export')
      return confirmed ? { body: { csv: 'ready' } } : refusal;
    return undefined;
  });
  await page.goto(staffUrl + '/');
  await expect(page.getByRole('navigation').first()).toBeVisible({
    timeout: 60_000,
  });
  // Cancelled: nothing is sent again, and the page says so.
  const first = sensitive(page);
  const box = page.getByRole('dialog', { name: 'Confirm it’s you' });
  await expect(box).toBeVisible();
  await expect(box.getByLabel('Authenticator code')).toBeVisible();
  await shots(page, 'confirm-action');
  await box.getByRole('button', { name: 'Close dialog' }).click();
  expect((await first).status).toBe(403);
  await expect(page.getByText(/Nothing was done/)).toBeVisible();

  const second = sensitive(page);
  await box.getByLabel('Authenticator code').fill('111111');
  await box.getByRole('button', { name: 'Confirm', exact: true }).click();
  await expect(box.getByText(/already used/)).toBeVisible();
  await box.getByLabel('Authenticator code').fill('222222');
  await box.getByRole('button', { name: 'Confirm', exact: true }).click();
  expect(await second).toEqual({ status: 200, body: { csv: 'ready' } });
  await expect(box).toBeHidden();
});

test('after seven days only the set-up screen opens', async ({ page }) => {
  let on = false;
  await staff(page, (path) => {
    if (path === '/auth/staff/confirm')
      return {
        body: on
          ? status()
          : status({
              state: 'setup',
              authenticator: false,
              twoStepDueAt: new Date(Date.now() - day).toISOString(),
            }),
      };
    if (path === '/auth/security')
      return {
        body: { enabled: on, mandatory: true, recoveryCodesRemaining: 0 },
      };
    if (path === '/auth/security/start')
      return {
        body: {
          id: challenge,
          expiresAt: new Date(Date.now() + 300_000).toISOString(),
        },
      };
    if (path === '/auth/security/email')
      return {
        body: {
          verified: true,
          secret: 'A'.repeat(32),
          uri: 'otpauth://totp/GiddyDeal:test?secret=' + 'A'.repeat(32),
        },
      };
    if (path === '/auth/security/finish') {
      on = true;
      return {
        body: {
          enabled: true,
          recoveryCodes: Array.from({ length: 10 }, (_, i) =>
            Array.from({ length: 6 }, () => `000${i}`).join('-'),
          ),
        },
      };
    }
    return undefined;
  });
  await page.goto(staffUrl + '/');
  await expect(
    page.getByRole('heading', { name: 'Turn on two-step sign-in' }),
  ).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole('navigation')).toHaveCount(0);
  await shots(page, 'set-up');
  await page
    .getByRole('button', { name: 'Enable two-factor authentication' })
    .click();
  await page
    .getByRole('textbox', { name: 'Current password' })
    .fill('right password');
  await page.getByRole('button', { name: 'Continue securely' }).click();
  await page.getByLabel('Email security code').fill('123456');
  await page.getByRole('button', { name: 'Continue securely' }).click();
  await page.getByLabel('Code from the new authenticator').fill('123456');
  await page.getByRole('button', { name: 'Continue securely' }).click();
  // The recovery codes stay on screen until they are saved.
  await page.getByLabel(/I have saved my recovery codes/).check();
  await page.getByRole('button', { name: 'Done' }).click();
  await page.getByRole('button', { name: 'Open the staff portal' }).click();
  await expect(page.getByRole('navigation').first()).toBeVisible();
});
