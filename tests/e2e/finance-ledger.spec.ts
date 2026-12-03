import { test, expect, type Page } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { staffPermissionsFor } from '../../packages/shared/src/index';

// Finance > Wallets and ledger, and the P&L export, against the real staff
// API on a throwaway database. Only the sign-in answers are synthetic.
test.describe.configure({ mode: 'serial' });
const staffUrl = process.env.STAFF_BROWSER_URL ?? 'http://localhost:3301';
const shots = process.env.FINANCE_LEDGER_SCREENSHOTS;
type Role = 'admin' | 'finance';
type Session = { token: string; device: string; id: string };
const names: Record<Role, string> = {
  admin: 'Olumide Sanni',
  finance: 'Ngozi Eze',
};
let backend: ChildProcess;
let api = '';
let sessions: Record<Role, Session>;

test.beforeAll(async () => {
  test.setTimeout(240_000);
  backend = spawn(
    process.execPath,
    ['scripts/batches-test-server.mjs', 'tests/finance-overview-server.ts'],
    { cwd: process.cwd(), stdio: ['ignore', 'ignore', 'inherit', 'ipc'] },
  );
  await new Promise<void>((resolve, reject) => {
    backend.once('exit', () => reject(new Error('Finance API exited.')));
    backend.on('message', (message) => {
      const m = message as {
        ready?: boolean;
        url: string;
        sessions: typeof sessions;
      };
      if (!m.ready) return;
      api = m.url;
      sessions = m.sessions;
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
const ledgerPath = '/?section=finance&tab=ledger';
const rows = (page: Page) => page.locator('.lv-led-item');

test('finance reads the wallet float and every ledger movement, read-only', async ({
  page,
}) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1280, height: 900 });
  const problems = await open(page, ledgerPath, 'finance');
  await expect(
    page.getByRole('heading', { name: 'Wallets and ledger' }),
  ).toBeVisible({ timeout: 60_000 });
  await expect(
    page.locator('.lv-batch-kpi').filter({ hasText: 'Customer money we hold' }),
  ).toContainText('₦3,016');
  await expect(rows(page).first()).toBeVisible();
  // Nothing on the page can change the ledger.
  await expect(
    page.getByRole('button', { name: /edit|delete|reverse/i }),
  ).toHaveCount(0);
  const first = rows(page).first();
  await first.getByRole('button', { name: 'Show entries' }).click();
  await expect(first.locator('.lv-led-lines')).toContainText('Debit');
  await expect(first.locator('.lv-led-lines tbody tr')).not.toHaveCount(0);
  await shot(page, 'ledger-1280');

  await page.getByLabel('Type').selectOption('topup');
  await page.getByRole('button', { name: 'Show results' }).click();
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page).first()).toContainText('Wallet top-up');
  await expect(rows(page).first()).toContainText('₦5,000');

  await page.getByRole('button', { name: 'Clear filters' }).click();
  await page.getByLabel('Buyer number').fill('B-111111');
  await page.getByRole('button', { name: 'Show results' }).click();
  await expect(
    page.getByText('No buyer with that number. Check it and try again.'),
  ).toBeVisible();
  await expect(
    page.getByText('Nothing matches these filters.', { exact: false }),
  ).toBeVisible();
  await shot(page, 'ledger-empty-1280');
  expect(problems).toEqual([]);
});

for (const width of [360, 768]) {
  test(`the ledger fits a ${width} px screen`, async ({ page }) => {
    test.setTimeout(240_000);
    await page.setViewportSize({ width, height: 900 });
    await open(page, ledgerPath, 'finance');
    await expect(
      page.getByRole('heading', { name: 'Wallets and ledger' }),
    ).toBeVisible({ timeout: 60_000 });
    await expect(rows(page).first()).toBeVisible();
    await rows(page)
      .first()
      .getByRole('button', { name: 'Show entries' })
      .click();
    expect(await wide(page)).toEqual([]);
    await shot(page, `ledger-${width}`);
  });
}

test('the P&L downloads as CSV for the chosen months', async ({ page }) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1280, height: 900 });
  const problems = await open(
    page,
    '/?section=finance&tab=overview',
    'finance',
  );
  await expect(
    page.locator('.lv-fin-pnl tbody tr').filter({ hasText: 'Net sales' }),
  ).toContainText('₦1,820', { timeout: 60_000 });
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export P&L (CSV)' }).click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/^pnl-\d{4}-\d{2}\.csv$/);
  const text = await (await file.createReadStream()).toArray();
  const csv = Buffer.concat(text as Buffer[]).toString('utf8');
  expect(csv).toContain('Net sales,1820.00,1820.00,660.00');
  await page.locator('.lv-fin-pnl').scrollIntoViewIfNeeded();
  if (shots) {
    await mkdir(shots, { recursive: true });
    await page
      .locator('.lv-fin-pnl')
      .screenshot({ path: `${shots}/pnl-export-1280.png` });
  }
  expect(problems).toEqual([]);
});
