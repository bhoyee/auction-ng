import { test, expect, type Page } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { staffPermissionsFor } from '../../packages/shared/src/index';

// Finance > Overview against the real staff API on a throwaway database.
// Only the sign-in answers are synthetic.
test.describe.configure({ mode: 'serial' });
const staffUrl = process.env.STAFF_BROWSER_URL ?? 'http://localhost:3301';
const shots = process.env.FINANCE_SCREENSHOTS;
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
const path = '/?section=finance&tab=overview';
// The card's own title, not the definitions read to screen readers.
const kpi = (page: Page, label: string) =>
  page.locator('.lv-fin-kpi').filter({
    has: page.locator(
      `xpath=./span[starts-with(normalize-space(.), "${label}")]`,
    ),
  });
const approvalRows = (page: Page) => page.locator('.lv-fin-queue li');
const pnlRow = (page: Page, label: string) =>
  page.locator('.lv-fin-pnl tbody tr').filter({ hasText: label });

test('finance sees the P&L, wallets and budgets from real records', async ({
  page,
}) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1280, height: 900 });
  const problems = await open(page, path, 'finance');
  await expect(
    page.getByRole('heading', { name: 'Finance overview' }),
  ).toBeVisible({ timeout: 60_000 });
  await expect(kpi(page, 'Net revenue')).toContainText('₦480');
  await expect(kpi(page, 'Gross profit')).toContainText('₦1,220');
  await expect(kpi(page, 'Operating profit')).toContainText('₦970');
  await expect(kpi(page, 'Expenses')).toContainText('25% of ₦1,000 budget');
  await expect(kpi(page, 'Refunds')).toContainText('₦710');
  await expect(kpi(page, 'Unreconciled')).toContainText(
    'Every checked day matches Paystack',
  );
  await expect(pnlRow(page, 'Net sales')).toContainText('₦1,820');
  await expect(pnlRow(page, 'Cost of stock sold')).toContainText('(₦600)');
  await expect(pnlRow(page, 'Cancellation charges')).toContainText('₦50');
  await expect(pnlRow(page, 'Operating expenses')).toContainText('(₦250)');
  await expect(
    page.getByText(/1 of 2 sold lots have no recorded/),
  ).toBeVisible();
  await expect(page.locator('.lv-fin-float')).toContainText('₦3,016');
  await expect(
    page.locator('.lv-fin-budget li').filter({ hasText: 'Rent' }),
  ).toContainText('₦250 of ₦1,000');
  await expect(page.locator('.lv-fin-chart')).toBeVisible();
  await shot(page, 'overview-1280');

  await page.getByRole('button', { name: 'View as table' }).click();
  await expect(page.locator('.lv-fin-chart-wrap table tbody tr')).toHaveCount(
    12,
  );
  await page.getByRole('button', { name: 'View chart' }).click();

  await page.getByRole('button', { name: 'Last month' }).click();
  await expect(pnlRow(page, 'Net sales')).toContainText('₦660');
  await expect(kpi(page, 'Operating profit')).toContainText('₦210');

  await page.getByRole('button', { name: 'Custom' }).click();
  await page.getByLabel('From').fill('2020-01');
  await expect(page.getByText('Choose 36 months or fewer.')).toBeVisible();
  await page.getByRole('button', { name: 'This month' }).click();

  await page.getByRole('button', { name: 'Record expense' }).click();
  await expect(
    page.getByRole('dialog', { name: 'Record expense' }).getByLabel('Amount'),
  ).toBeVisible();
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Cancel' })
    .click();

  await page.getByRole('button', { name: 'All expenses' }).click();
  await expect(page.getByRole('heading', { name: 'Expenses' })).toBeVisible();
  expect(problems).toEqual([]);
});

test('Finance opens on the overview, and reads well everywhere', async ({
  page,
}) => {
  test.setTimeout(240_000);
  const problems = await open(page, '/?section=finance', 'admin');
  await expect(
    page.getByRole('heading', { name: 'Finance overview' }),
  ).toBeVisible({ timeout: 60_000 });
  // No tab strip: the sidebar is the only way between finance pages.
  await expect(
    page.getByRole('tablist', { name: 'Finance records' }),
  ).toHaveCount(0);
  await expect(
    page.getByRole('button', { name: 'Finance overview', exact: true }),
  ).toHaveAttribute('aria-current', 'page');
  await expect(kpi(page, 'Net revenue')).toContainText('₦480');
  for (const width of [360, 768, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(pnlRow(page, 'Net sales')).toBeVisible();
    expect(await wide(page)).toEqual([]);
    await page.evaluate(() => window.scrollTo(0, 0));
    await shot(page, `overview-${width}-top`);
    await page.locator('.lv-fin-pnl').scrollIntoViewIfNeeded();
    await shot(page, `overview-${width}-pnl`);
    await expect(approvalRows(page)).toHaveCount(3);
    await page.locator('.lv-fin-approvals').scrollIntoViewIfNeeded();
    await shot(page, `overview-${width}-approvals`);
    await expect(
      page.getByText('No days checked yet. The first check runs tonight'),
    ).toBeVisible();
    await page
      .getByRole('heading', { name: 'Reconciliation with Paystack' })
      .scrollIntoViewIfNeeded();
    await shot(page, `overview-${width}-reconciliation`);
  }
  expect(problems).toEqual([]);
});

test('the requester can’t approve their own items', async ({ page }) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1280, height: 900 });
  const problems = await open(page, path, 'finance');
  const rows = approvalRows(page);
  await expect(rows).toHaveCount(3, { timeout: 60_000 });
  const refund = rows.filter({ hasText: 'Refund' });
  await expect(refund).toContainText('Requested by you');
  await expect(refund).toContainText('₦50');
  await expect(refund.getByRole('button')).toHaveCount(0);
  await expect(rows.filter({ hasText: 'Expense' })).toContainText(
    'Requested by you',
  );
  const payout = rows.filter({ hasText: 'Payout' });
  await expect(payout).toContainText('₦150');
  await expect(payout.getByRole('button', { name: /^Approve/ })).toBeVisible();
  expect(problems).toEqual([]);
});

// Last: it changes the fixtures the tests above read.
test('an admin approves an expense from the card', async ({ page }) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1280, height: 900 });
  const problems = await open(page, path, 'admin');
  await expect(kpi(page, 'Expenses')).toContainText('₦250', {
    timeout: 60_000,
  });
  const expense = approvalRows(page).filter({ hasText: 'Expense' });
  await expense.getByRole('button', { name: /^Approve/ }).click();
  const dialog = page.getByRole('dialog', { name: 'Approve this expense?' });
  await expect(dialog).toContainText('₦700');
  await dialog.getByRole('button', { name: 'Approve ₦700' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(approvalRows(page)).toHaveCount(2);
  await expect(kpi(page, 'Expenses')).toContainText('₦950');
  // A refund needs the typed confirmation, as on the invoice.
  await approvalRows(page)
    .filter({ hasText: 'Refund' })
    .getByRole('button', { name: /^Approve/ })
    .click();
  const refund = page.getByRole('dialog', { name: 'Approve this refund?' });
  await refund.getByLabel('Note').fill('Checked the photos');
  await expect(
    refund.getByRole('button', { name: 'Approve ₦50' }),
  ).toBeDisabled();
  await refund.getByRole('button', { name: 'Cancel' }).click();
  expect(problems).toEqual([]);
});
