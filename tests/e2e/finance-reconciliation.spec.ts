import { test, expect, type Page } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { staffPermissionsFor } from '../../packages/shared/src/index';

// Finance > Reconciliation (owner mockup admin-recon.png, 2026-12-05) against
// the real staff API on a throwaway database, with a fake Paystack. Only the
// sign-in answers are synthetic.
test.describe.configure({ mode: 'serial' });
const staffUrl = process.env.STAFF_BROWSER_URL ?? 'http://localhost:3301';
const shots = process.env.RECONCILIATION_SCREENSHOTS;
type Role = 'admin' | 'finance';
type Session = { token: string; device: string; id: string };
const names: Record<Role, string> = {
  admin: 'Olumide Sanni',
  finance: 'Ngozi Eze',
};
let backend: ChildProcess;
let api = '';
let sessions: Record<Role, Session>;
let days: { problemDay: string; matchedDay: string; closedDay: string };

test.beforeAll(async () => {
  test.setTimeout(240_000);
  backend = spawn(
    process.execPath,
    ['scripts/batches-test-server.mjs', 'tests/reconciliation-server.ts'],
    { cwd: process.cwd(), stdio: ['ignore', 'ignore', 'inherit', 'ipc'] },
  );
  await new Promise<void>((resolve, reject) => {
    backend.once('exit', () => reject(new Error('Reconciliation API exited.')));
    backend.on('message', (message) => {
      const m = message as {
        ready?: boolean;
        url: string;
        sessions: typeof sessions;
        days: typeof days;
      };
      if (!m.ready) return;
      api = m.url;
      sessions = m.sessions;
      days = m.days;
      resolve();
    });
  });
});
test.afterAll(() => {
  backend?.send({ command: 'stop' });
});

async function open(page: Page, path: string, role: Role = 'admin') {
  const session = sessions[role];
  const problems: string[] = [];
  await page.route(/http:\/\/localhost:(4000|4400)\//, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const json = (body: unknown) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(body),
      });
    if (/^\/auth\/(staff\/)?refresh$/.test(url.pathname))
      return json({
        accessToken: session.token,
        expiresInSeconds: 900,
        user: {
          id: session.id,
          name: names[role],
          role,
          status: 'active',
          email: 'staff@example.test',
          emailVerified: true,
          phone: null,
          phoneVerified: false,
          twoFactorEnabled: false,
        },
      });
    if (url.pathname === '/staff/me')
      return json({
        name: names[role],
        roleName: role,
        permissions: staffPermissionsFor(role),
      });
    if (request.method() === 'OPTIONS')
      return route.fulfill({
        status: 204,
        headers: {
          'Access-Control-Allow-Origin': new URL(staffUrl).origin,
          'Access-Control-Allow-Credentials': 'true',
          'Access-Control-Allow-Headers': '*, authorization, x-device-id',
          'Access-Control-Allow-Methods': 'GET, POST, PATCH',
        },
      });
    const { host, origin, ...headers } = request.headers();
    void host;
    void origin;
    const send = () =>
      fetch(api + url.pathname + url.search, {
        method: request.method(),
        headers: {
          ...headers,
          authorization: `Bearer ${session.token}`,
          'x-device-id': session.device,
        },
        body: request.postData() ?? undefined,
      });
    // A reused local connection can drop; every write has its own retry key.
    const response = await send()
      .catch(send)
      .catch(() => null);
    // The page can still be polling while the test ends.
    if (!response) return route.abort().catch(() => undefined);
    if (response.status >= 500)
      problems.push(`${url.pathname} ${response.status}`);
    await route
      .fulfill({
        status: response.status,
        headers: {
          'content-type': response.headers.get('content-type') ?? '',
          'Access-Control-Allow-Origin': new URL(staffUrl).origin,
          'Access-Control-Allow-Credentials': 'true',
        },
        body: Buffer.from(await response.arrayBuffer()),
      })
      .catch(() => undefined);
  });
  await page.goto(staffUrl + path);
  return problems;
}
const shot = async (page: Page, name: string) => {
  if (!shots) return;
  await mkdir(shots, { recursive: true });
  await page.screenshot({ path: `${shots}/${name}.png` });
};
/** What sticks out past the screen, so a failure names it. */
const wide = (page: Page) =>
  page.evaluate(() =>
    document.documentElement.scrollWidth <= window.innerWidth
      ? []
      : Array.from(document.querySelectorAll('main *'))
          .filter((e) => e.getBoundingClientRect().right > window.innerWidth)
          .map((e) => `${e.tagName}.${e.className}`)
          .slice(0, 20),
  );
const path = '/?section=finance&tab=reconciliation';
const longDay = (day: string) =>
  new Intl.DateTimeFormat('en-GB', {
    timeZone: 'UTC',
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  }).format(new Date(day));
const item = (page: Page, text: string) =>
  page.locator('.lv-rec-items li').filter({ hasText: text });
const calendarDay = (page: Page, day: string) =>
  page.getByRole('button', { name: new RegExp(`^${longDay(day)}:`) });
const status = (page: Page) =>
  page.locator('p.lv-setup-inline-note[role="status"]');
// Each money action waits for the server (ledger write, audit, re-check):
// allow a slow CI machine the same 30 s the test gives its other server steps.
const confirmed = (page: Page, text: string) =>
  expect(status(page)).toContainText(text, { timeout: 30_000 });

test('yesterday opens with the calendar, both totals and three exceptions', async ({
  page,
}) => {
  test.setTimeout(240_000);
  const problems = await open(page, path, 'admin');
  await expect(
    page.getByRole('heading', {
      name: `Reconciliation · ${longDay(days.problemDay)}`,
    }),
  ).toBeVisible({ timeout: 60_000 });
  await expect(
    page.getByRole('button', { name: 'Reconciliation', exact: true }),
  ).toHaveAttribute('aria-current', 'page');
  await expect(calendarDay(page, days.problemDay)).toHaveAttribute(
    'data-tone',
    'open',
  );
  await expect(calendarDay(page, days.problemDay)).toHaveAttribute(
    'aria-current',
    'date',
  );
  const money = page.locator('.lv-rec-side').first();
  await expect(money).toContainText('3 open');
  await expect(money).toContainText('₦227,500');
  await expect(money).toContainText('+₦142,500');
  await expect(money).toContainText('5 payments · 2 matched');
  await expect(page.locator('.lv-rec-items li')).toHaveCount(3);
  await expect(item(page, 'Kelechi Uba')).toContainText(
    'In Paystack, not in ledger',
  );
  await expect(item(page, 'Kelechi Uba')).toContainText('₦100,000');
  await expect(
    item(page, 'Kelechi Uba').getByRole('button', { name: 'Credit ₦100,000' }),
  ).toBeVisible();
  await expect(item(page, 'Halima Sani')).toContainText('Amount mismatch');
  await expect(item(page, 'Halima Sani')).toContainText(
    'Post a correction of +₦5,000',
  );
  await expect(item(page, '₦37,500')).toContainText('In Paystack, no wallet');
  await expect(
    item(page, '₦37,500').getByRole('button', { name: 'Refund to sender' }),
  ).toBeVisible();
  await expect(
    item(page, 'Kelechi Uba').getByRole('link', { name: /Open in Paystack/ }),
  ).toHaveAttribute('href', /dashboard\.paystack\.com/);
  await expect(
    page.getByRole('button', { name: 'Close the day' }),
  ).toBeDisabled();
  for (const width of [360, 768, 1280, 1440]) {
    await page.setViewportSize({ width, height: 1100 });
    expect(await wide(page)).toEqual([]);
    await page.evaluate(() => window.scrollTo(0, 0));
    await shot(page, `day-${width}`);
    if (width === 1440 && process.env.RECONCILIATION_MOCKUP_SHOT)
      await page.screenshot({
        path: process.env.RECONCILIATION_MOCKUP_SHOT,
        fullPage: true,
      });
  }
  // The days either side open from the calendar.
  await calendarDay(page, days.matchedDay).click();
  await expect(
    page.getByRole('heading', {
      name: `Reconciliation · ${longDay(days.matchedDay)}`,
    }),
  ).toBeVisible();
  await expect(page.getByText('Nothing open. Every Paystack')).toBeVisible();
  await calendarDay(page, days.closedDay).click();
  await expect(page.locator('.lv-rec-callout')).toContainText(
    'Closed by Olumide Sanni',
  );
  expect(problems).toEqual([]);
});

test('finance can look but not change anything', async ({ page }) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1280, height: 900 });
  const problems = await open(page, path, 'finance');
  await expect(page.locator('.lv-rec-items li')).toHaveCount(3, {
    timeout: 60_000,
  });
  await expect(page.getByRole('button', { name: 'Run again' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Close the day' })).toHaveCount(
    0,
  );
  await expect(
    page
      .locator('.lv-rec-items')
      .getByRole('button', { name: /Credit|Post correction|Refund/ }),
  ).toHaveCount(0);
  await expect(
    page.getByRole('button', { name: 'Explain and close' }),
  ).toHaveCount(0);
  await expect(
    page.getByRole('link', { name: /Open in Paystack/ }),
  ).toHaveCount(3);
  expect(problems).toEqual([]);
});

test('an admin credits, corrects and refunds once each, then closes the day', async ({
  page,
}) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1280, height: 900 });
  const problems = await open(page, path, 'admin');
  await expect(page.locator('.lv-rec-items li')).toHaveCount(3, {
    timeout: 60_000,
  });
  const dialog = page.getByRole('dialog');

  await item(page, 'Kelechi Uba')
    .getByRole('button', { name: 'Credit ₦100,000' })
    .click();
  await expect(dialog).toContainText('can never be credited twice');
  await shot(page, 'credit-dialog-1280');
  await dialog.getByRole('button', { name: 'Credit ₦100,000' }).click();
  await confirmed(page, 'Credited.');
  await expect(page.locator('.lv-rec-items li')).toHaveCount(2);

  await item(page, 'Halima Sani')
    .getByRole('button', { name: 'Post correction' })
    .click();
  await expect(dialog).toContainText('Post a correction of +₦5,000');
  await dialog
    .getByLabel('Why is this correction right?')
    .fill('Paystack received ₦25,000; only ₦20,000 was recorded.');
  await dialog.getByLabel(/Open a support ticket/).uncheck();
  await shot(page, 'correct-dialog-1280');
  await dialog.getByRole('button', { name: 'Post +₦5,000' }).click();
  await confirmed(page, 'Correction of +₦5,000 posted to the buyer’s wallet.');

  await item(page, '₦37,500')
    .getByRole('button', { name: 'Refund to sender' })
    .click();
  await dialog
    .getByLabel('Why is it refunded?')
    .fill('The top-up account belongs to no wallet any more.');
  await shot(page, 'refund-dialog-1280');
  await dialog.getByRole('button', { name: 'Refund to sender' }).click();
  await confirmed(page, 'Refund asked for.');
  await expect(item(page, '₦37,500')).toContainText('Refund requested');
  await expect(
    page.getByRole('button', { name: 'Close the day' }),
  ).toBeDisabled();
  await item(page, '₦37,500')
    .getByRole('button', { name: 'Check refund' })
    .click();
  await confirmed(page, 'Refunded.');
  await expect(page.locator('.lv-rec-items li')).toHaveCount(0);
  await expect(calendarDay(page, days.problemDay)).toHaveAttribute(
    'data-tone',
    'matched',
  );
  await expect(page.locator('.lv-rec-side').first()).toContainText(
    'the difference is resolved below',
  );

  await page.getByRole('tab', { name: /Resolved on this day/ }).click();
  await expect(page.locator('.lv-rec-items li')).toHaveCount(3);
  await expect(item(page, 'Halima Sani')).toContainText('Corrected');
  await expect(
    item(page, 'Halima Sani').getByRole('link', { name: /Ledger entry/ }),
  ).toBeVisible();
  await expect(item(page, '₦37,500')).toContainText('Refunded to sender');
  await shot(page, 'resolved-1280');

  await page.getByRole('button', { name: 'Close the day' }).click();
  await dialog.getByRole('button', { name: 'Close the day' }).click();
  await confirmed(page, 'Day closed.');
  await expect(calendarDay(page, days.problemDay)).toHaveAttribute(
    'data-tone',
    'closed',
  );
  await expect(
    page.getByRole('button', { name: 'Reopen the day' }),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: 'Run again' })).toHaveCount(0);
  await shot(page, 'closed-1280');
  expect(problems).toEqual([]);
});

test('the Finance overview shows the last days and nothing left open', async ({
  page,
}) => {
  test.setTimeout(240_000);
  const problems = await open(page, '/?section=finance&tab=overview', 'admin');
  const card = page.locator('.lv-fin-card').filter({
    has: page.getByRole('heading', { name: 'Reconciliation with Paystack' }),
  });
  await expect(card.locator('.lv-rec-mini li')).toHaveCount(3, {
    timeout: 60_000,
  });
  await expect(card).not.toContainText('open ·');
  for (const width of [360, 768, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await card.scrollIntoViewIfNeeded();
    expect(await wide(page)).toEqual([]);
    await shot(page, `overview-card-${width}`);
  }
  await card.getByRole('button', { name: 'Open reconciliation' }).click();
  await expect(
    page.getByRole('heading', { name: /^Reconciliation · /, level: 1 }),
  ).toBeVisible();
  expect(problems).toEqual([]);
});
