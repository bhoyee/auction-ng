import { test, expect, type Page } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { staffPermissionsFor } from '../../packages/shared/src/index';

// Finance > Expenses against the real staff API on a throwaway database.
// Only the sign-in answers are synthetic.
test.describe.configure({ mode: 'serial' });
const staffUrl = process.env.STAFF_BROWSER_URL ?? 'http://localhost:3301';
const shots = process.env.EXPENSE_SCREENSHOTS;
type Role = 'admin' | 'manager' | 'finance';
type Session = { token: string; device: string; id: string };
const names: Record<Role, string> = {
  admin: 'Olumide Sanni',
  manager: 'Funke Bello',
  finance: 'Ngozi Eze',
};
let backend: ChildProcess;
let api = '';
let sessions: Record<Role, Session>;

test.beforeAll(async () => {
  test.setTimeout(240_000);
  backend = spawn(
    process.execPath,
    ['scripts/batches-test-server.mjs', 'tests/expenses-server.ts'],
    { cwd: process.cwd(), stdio: ['ignore', 'ignore', 'inherit', 'ipc'] },
  );
  await new Promise<void>((resolve, reject) => {
    backend.once('exit', () => reject(new Error('Expenses API exited.')));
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
const path = '/?section=finance&tab=expenses';
const pdf = {
  name: 'diesel-receipt.pdf',
  mimeType: 'application/pdf',
  buffer: Buffer.from('%PDF-1.4\n% receipt\n'),
};

async function record(
  page: Page,
  values: { amount: string; vendor: string; what: string },
) {
  await page.getByRole('button', { name: 'Record expense' }).click();
  const dialog = page.getByRole('dialog', { name: 'Record expense' });
  await dialog.getByLabel('Amount').fill(values.amount);
  await dialog
    .getByLabel('Category')
    .selectOption({ label: 'Utilities and diesel' });
  await dialog
    .getByLabel('Location (optional)')
    .selectOption({ label: 'Ikeja hub' });
  await dialog.getByLabel('Vendor').fill(values.vendor);
  await dialog.getByLabel('What was it for?').fill(values.what);
  await dialog.getByLabel('Paid from').selectOption('bank_transfer');
  return dialog;
}

test('finance records expenses; large ones wait for someone else', async ({
  page,
}) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1280, height: 900 });
  const problems = await open(page, path, 'finance');
  await expect(
    page.getByRole('heading', { name: 'Expenses', exact: true }),
  ).toBeVisible({
    timeout: 60_000,
  });
  await expect(page.getByText(/No expenses recorded in/)).toBeVisible();
  await shot(page, 'empty-1280');

  let dialog = await record(page, {
    amount: '8000',
    vendor: 'Ikeja Electric',
    what: 'Prepaid meter top-up',
  });
  await expect(dialog.getByText(/recorded straight away/)).toBeVisible();
  await dialog.getByRole('button', { name: 'Record expense' }).click();
  await expect(page.getByText('Expense of ₦8,000 recorded.')).toBeVisible();

  dialog = await record(page, {
    amount: '60000',
    vendor: 'Ardova filling station, Ikeja',
    what: 'Diesel for the warehouse generator',
  });
  // A receipt is needed over ₦10,000; the approver is named.
  await expect(
    dialog.getByRole('button', { name: 'Send for approval' }),
  ).toBeDisabled();
  await expect(
    dialog.getByText(/goes to Olumide Sanni for approval/),
  ).toBeVisible();
  await dialog.locator('input[type=file]').setInputFiles(pdf);
  await shot(page, 'record-1280');
  await dialog.getByRole('button', { name: 'Send for approval' }).click();
  await expect(page.getByText('Sent for approval.')).toBeVisible();

  // Stock isn't an expense.
  dialog = await record(page, {
    amount: '5000',
    vendor: 'Jumia returns',
    what: 'Pallet of returns stock',
  });
  await expect(dialog.getByRole('button', { name: 'Add batch' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Cancel' }).click();

  const rows = page.locator('.lv-exp-table tbody tr');
  await expect(rows).toHaveCount(2);
  await rows.filter({ hasText: 'Ardova' }).click();
  const sheet = page.getByRole('dialog');
  await expect(
    sheet.getByText(
      'You recorded this expense, so someone else must approve it.',
    ),
  ).toBeVisible();
  await expect(sheet.getByRole('button', { name: 'Approve' })).toHaveCount(0);
  await expect(
    sheet.getByRole('button', { name: /Download PDF/ }),
  ).toBeVisible();
  expect(problems).toEqual([]);
});

test('an admin approves it, and budgets show what is left', async ({
  page,
}) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1280, height: 900 });
  const problems = await open(page, path, 'admin');
  const rows = page.locator('.lv-exp-table tbody tr');
  await expect(rows).toHaveCount(2, { timeout: 60_000 });
  await expect(
    page.locator('.lv-batch-kpi').filter({ hasText: 'Waiting for approval' }),
  ).toContainText('1');
  await rows.filter({ hasText: 'Ardova' }).click();
  const sheet = page.getByRole('dialog');
  await sheet.getByRole('button', { name: 'Approve' }).click();
  await sheet.getByRole('button', { name: 'Approve ₦60,000.00' }).click();
  await expect(page.getByText('Approved. ₦60,000 is recorded.')).toBeVisible();
  await expect(sheet.getByText('Approved by')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(rows.filter({ hasText: 'Ardova' })).toContainText('Recorded');

  await page.getByRole('tab', { name: 'Budgets' }).click();
  await page.getByRole('button', { name: 'Edit budgets' }).click();
  await page.getByLabel('Utilities and diesel budget in Naira').fill('500000');
  await page.getByRole('button', { name: 'Save budgets' }).click();
  await expect(page.getByText('Budgets saved.')).toBeVisible();
  const line = page
    .locator('.lv-exp-budget-table tr')
    .filter({ hasText: 'Utilities and diesel' });
  await expect(line).toContainText('₦500,000.00');
  await expect(line).toContainText('₦68,000.00');
  await expect(line).toContainText('14% used');
  await shot(page, 'budgets-1280');

  await page.getByRole('tab', { name: 'Rules' }).click();
  await expect(page.getByLabel('Needs approval over')).toHaveValue('50000');
  expect(problems).toEqual([]);
});

test('reads well on phone, tablet and desktop', async ({ page }) => {
  test.setTimeout(240_000);
  const problems = await open(page, path, 'admin');
  await expect(page.locator('.lv-exp-table tbody tr')).toHaveCount(2, {
    timeout: 60_000,
  });
  for (const width of [360, 768, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await page.getByRole('tab', { name: 'All expenses' }).click();
    expect(await wide(page)).toEqual([]);
    await shot(page, `list-${width}`);
    await page.getByRole('button', { name: 'Record expense' }).click();
    await expect(
      page.getByRole('dialog', { name: 'Record expense' }).getByLabel('Amount'),
    ).toBeVisible();
    await shot(page, `record-${width}`);
    await page
      .getByRole('dialog')
      .getByRole('button', { name: 'Cancel' })
      .click();
    await page.getByRole('tab', { name: 'Budgets' }).click();
    expect(await wide(page)).toEqual([]);
    await shot(page, `budgets-${width}`);
  }
  expect(problems).toEqual([]);
});
