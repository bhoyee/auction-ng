import { test, expect, type Page } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { staffPermissionsFor } from '../../packages/shared/src/index';

// Finance > Reconciliation against the real staff API on a throwaway
// database, with a fake Paystack. Only the sign-in answers are synthetic.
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
const dayRow = (page: Page, day: string) =>
  page.locator('.lv-rec-table tbody tr').filter({
    has: page.locator('button', {
      hasText: new Intl.DateTimeFormat('en-GB', {
        timeZone: 'UTC',
        weekday: 'short',
        day: 'numeric',
        month: 'short',
        year: 'numeric',
      }).format(new Date(day)),
    }),
  });
const item = (page: Page, text: string) =>
  page.locator('.lv-rec-items li').filter({ hasText: text });

test('days show whether they match, and read well everywhere', async ({
  page,
}) => {
  test.setTimeout(240_000);
  const problems = await open(page, path, 'admin');
  await expect(
    page.getByRole('heading', { name: 'Reconciliation with Paystack' }),
  ).toBeVisible({ timeout: 60_000 });
  await expect(
    page.getByRole('button', { name: 'Reconciliation', exact: true }),
  ).toHaveAttribute('aria-current', 'page');
  await expect(dayRow(page, days.problemDay)).toContainText('3 not matched');
  await expect(dayRow(page, days.matchedDay)).toContainText('Matched');
  await expect(dayRow(page, days.closedDay)).toContainText('Closed');
  await expect(dayRow(page, days.closedDay)).toContainText('by Olumide Sanni');
  await expect(dayRow(page, days.matchedDay)).toContainText('₦55,000');
  await expect(page.locator('.lv-rec-kpis')).toContainText('3');
  for (const width of [360, 768, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(dayRow(page, days.problemDay)).toBeVisible();
    expect(await wide(page)).toEqual([]);
    await page.evaluate(() => window.scrollTo(0, 0));
    await shot(page, `days-${width}`);
  }
  expect(problems).toEqual([]);
});

test('staff credit a missing top-up once, explain the rest and close the day', async ({
  page,
}) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1280, height: 900 });
  const problems = await open(page, path, 'admin');
  await dayRow(page, days.problemDay)
    .getByRole('button')
    .click({ timeout: 60_000 });
  await expect(page.locator('.lv-rec-items li')).toHaveCount(3);
  const missing = item(page, 'Chinedu Eze');
  await expect(missing).toContainText('hasn’t been applied here yet');
  await expect(item(page, 'Amaka Obi')).toContainText(
    'no record of this payment',
  );
  await expect(item(page, 'Buy Now payment')).toContainText(
    'Not recorded here',
  );
  // Only money in that never reached us can be applied.
  await expect(
    item(page, 'Amaka Obi').getByRole('button', { name: /Credit|Apply/ }),
  ).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Close day' })).toBeDisabled();
  for (const width of [360, 768, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await wide(page)).toEqual([]);
    await page.evaluate(() => window.scrollTo(0, 0));
    await shot(page, `day-${width}`);
  }
  await page.setViewportSize({ width: 1280, height: 900 });

  await missing.getByRole('button', { name: 'Credit wallet now' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('It can only ever be applied once');
  await shot(page, 'credit-dialog-1280');
  await dialog.getByRole('button', { name: 'Credit wallet' }).click();
  await expect(
    page.locator('p.lv-setup-inline-note[role="status"]'),
  ).toContainText('The buyer’s wallet now has this payment');
  await expect(missing).toContainText('Applied');

  for (const who of ['Amaka Obi', 'Buy Now payment']) {
    await item(page, who)
      .getByRole('button', { name: 'Mark as explained' })
      .click();
    const explain = page.getByRole('dialog');
    await explain.getByLabel('What explains it?').fill('short');
    await expect(
      explain.getByRole('button', { name: 'Mark as explained' }),
    ).toBeDisabled();
    await explain
      .getByLabel('What explains it?')
      .fill('Checked against the Paystack dashboard with finance.');
    if (who === 'Amaka Obi') await shot(page, 'explain-dialog-1280');
    await explain.getByRole('button', { name: 'Mark as explained' }).click();
    await expect(
      page.locator('p.lv-setup-inline-note[role="status"]'),
    ).toContainText('Marked as explained.');
  }
  await page.getByRole('button', { name: 'Close day' }).click();
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Close day' })
    .click();
  await expect(
    page.locator('p.lv-setup-inline-note[role="status"]'),
  ).toContainText('Day closed.');
  await expect(page.locator('.lv-setup-head')).toContainText('Closed');
  await expect(page.getByRole('button', { name: 'Reopen day' })).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Mark as explained' }),
  ).toHaveCount(0);
  await shot(page, 'closed-1280');
  expect(problems).toEqual([]);
});

test('finance can look but not change anything', async ({ page }) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1280, height: 900 });
  const problems = await open(page, path, 'finance');
  await expect(dayRow(page, days.matchedDay)).toBeVisible({ timeout: 60_000 });
  await expect(page.getByLabel('Check a day')).toHaveCount(0);
  await dayRow(page, days.matchedDay).getByRole('button').click();
  await expect(page.getByText('Nothing. Every Paystack payment')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Check again' })).toHaveCount(
    0,
  );
  await expect(page.getByRole('button', { name: 'Close day' })).toHaveCount(0);
  await page.getByRole('button', { name: 'All days' }).click();
  await expect(dayRow(page, days.closedDay)).toBeVisible();
  expect(problems).toEqual([]);
});

test('the Finance overview shows the last days and what is still open', async ({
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
  for (const width of [360, 768, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await card.scrollIntoViewIfNeeded();
    expect(await wide(page)).toEqual([]);
    await shot(page, `overview-card-${width}`);
  }
  await card.getByRole('button', { name: 'Open reconciliation' }).click();
  await expect(
    page.getByRole('heading', {
      name: 'Reconciliation with Paystack',
      level: 2,
    }),
  ).toBeVisible();
  expect(problems).toEqual([]);
});
