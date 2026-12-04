import { test, expect, type Page } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { staffPermissionsFor } from '../../packages/shared/src/index';

// Finance › Wallets and ledger, one buyer's wallet (owner mockups
// admin-ledger.png and admin-wallet.png, 2026-12-03) and the P&L export,
// against the real staff API on a throwaway database. Only the sign-in
// answers are synthetic.
test.describe.configure({ mode: 'serial' });
const staffUrl = process.env.STAFF_BROWSER_URL ?? 'http://localhost:3301';
const shots = process.env.FINANCE_LEDGER_SCREENSHOTS;
type Role = 'admin' | 'finance' | 'support';
type Session = { token: string; device: string; id: string };
const names: Record<Role, string> = {
  admin: 'Olumide Sanni',
  finance: 'Ngozi Eze',
  support: 'Chiamaka Obi',
};
let backend: ChildProcess;
let api = '';
let sessions: Record<Role, Session>;
let walletId = '';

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
        walletId: string;
      };
      if (!m.ready) return;
      api = m.url;
      sessions = m.sessions;
      walletId = m.walletId;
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
const rows = (page: Page) => page.locator('.lv-led-table tbody tr');
const card = (page: Page, label: string) =>
  page.locator('.lv-batch-kpi').filter({
    has: page.locator('span').getByText(label, { exact: true }),
  });

test('finance filters the ledger, opens an entry and the buyer’s wallet', async ({
  page,
}) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1440, height: 1000 });
  const problems = await open(page, ledgerPath, 'finance');
  await expect(
    page.getByRole('heading', { name: 'Wallets and ledger' }),
  ).toBeVisible({ timeout: 60_000 });
  await expect(card(page, 'Wallet float')).toContainText('₦');
  await expect(rows(page).first()).toBeVisible();
  // Read-only: nothing here edits or deletes an entry.
  await expect(
    page.getByRole('button', { name: /edit|delete|reverse/i }),
  ).toHaveCount(0);
  await shot(page, 'admin-ledger-1440');

  // Hold + Release chips together.
  const chips = page.getByRole('group', { name: 'Entry types' });
  await chips.getByRole('button', { name: 'Hold', exact: true }).click();
  await chips.getByRole('button', { name: 'Release', exact: true }).click();
  await expect(
    chips.getByRole('button', { name: 'Hold', exact: true }),
  ).toHaveAttribute('aria-pressed', 'true');
  await expect(rows(page).first()).toBeVisible();
  // Wait for the filtered list, not the one already on screen.
  await expect
    .poll(async () =>
      [
        ...new Set(
          await page.locator('.lv-led-table .lv-led-type').allTextContents(),
        ),
      ].sort(),
    )
    .toEqual(['Hold', 'Release']);

  await page.getByLabel('Search entries').fill('Kelechi');
  await expect(rows(page)).toHaveCount(5);
  await expect(page.locator('.lv-led-pager')).toContainText(
    'Showing 5 of 5 entries',
  );

  // A row opens the buyer's wallet with that entry picked, as in the mockup.
  await rows(page).first().locator('.lv-led-entry').click();
  await expect(page.getByRole('heading', { name: 'Kelechi Uba' })).toBeVisible({
    timeout: 30_000,
  });
  await expect(page).toHaveURL(
    new RegExp(`/finance/wallets/${walletId}[?]entry=`),
  );
  const side = page.locator('.lv-wal-side');
  await expect(side.getByText('Both sides of the entry')).toBeVisible();
  const total = side.locator('.lv-led-sides tfoot td');
  await expect(total.first()).toHaveText(/₦/);
  expect(await total.nth(0).textContent()).toBe(
    await total.nth(1).textContent(),
  );
  await expect(side).toContainText('Kelechi Uba wallet, held for bids');
  await expect(side).toContainText('Release');
  await expect(
    page.locator('.lv-led-table tbody tr[aria-selected="true"]'),
  ).toContainText('Release');
  await expect(card(page, 'Available')).toContainText('₦262,400.00');
  await expect(card(page, 'Held for bids')).toContainText('₦110,499.25');
  await expect(card(page, 'Total balance')).toContainText('₦372,899.25');
  const holds = page.locator('section[aria-labelledby="lv-wal-holds-title"]');
  await expect(holds.locator('.lv-wal-total')).toContainText('₦110,499.25');
  await expect(holds).toContainText('15% premium');
  await expect(holds).toContainText('Tecno Camon 30');
  await expect(holds).toContainText(/leading/i);
  await expect(
    page
      .getByRole('link', { name: 'Wallets and ledger', exact: true })
      .or(page.getByRole('button', { name: 'Wallets and ledger', exact: true }))
      .first(),
  ).toHaveAttribute('aria-current', 'page');
  await shot(page, 'admin-wallet-entry-1440');

  // The newest entry is a Paystack top-up with how the money came in.
  await page.goto(staffUrl + `/finance/wallets/${walletId}`);
  await expect(
    page.locator('.lv-led-table tbody tr[aria-selected="true"]'),
  ).toContainText('PSK-7Y3A01', { timeout: 30_000 });
  await expect(side).toContainText('Paystack ref');
  await expect(side).toContainText('PSK-7Y3A01');
  await shot(page, 'admin-wallet-1440');
  expect(problems).toEqual([]);
});

test('an admin runs the integrity checks and every one passes', async ({
  page,
}) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1440, height: 1000 });
  const problems = await open(page, ledgerPath, 'admin');
  const checks = page.locator('section.lv-led-checks');
  await expect(checks.getByRole('button', { name: 'Run now' })).toBeVisible({
    timeout: 60_000,
  });
  await checks.getByRole('button', { name: 'Run now' }).click();
  await expect(checks.locator('.lv-led-check-list li')).toHaveCount(6, {
    timeout: 120_000,
  });
  await expect(
    checks.locator('.lv-led-check-list li[data-ok="true"]'),
  ).toHaveCount(6);
  await expect(card(page, 'Ledger balanced')).toContainText('Yes');
  await checks.scrollIntoViewIfNeeded();
  await shot(page, 'admin-ledger-checks-1440');
  expect(problems).toEqual([]);
});

test('support reads one wallet but not the ledger', async ({ page }) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1440, height: 1000 });
  const problems = await open(page, `/finance/wallets/${walletId}`, 'support');
  await expect(page.getByRole('heading', { name: 'Kelechi Uba' })).toBeVisible({
    timeout: 60_000,
  });
  await expect(card(page, 'Available')).toContainText('₦262,400.00');
  await expect(
    page.getByRole('button', { name: /export|freeze|post correction/i }),
  ).toHaveCount(0);
  expect(problems).toEqual([]);
});

test('finance freezes the wallet with a reason, then unfreezes it', async ({
  page,
}) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1440, height: 1000 });
  const problems = await open(page, `/finance/wallets/${walletId}`, 'finance');
  await expect(page.getByRole('heading', { name: 'Kelechi Uba' })).toBeVisible({
    timeout: 60_000,
  });
  await expect(page.locator('.lv-wal-status')).toHaveText('Active');
  await page
    .getByRole('button', { name: 'Freeze wallet', exact: true })
    .click();
  const dialog = page.getByRole('dialog', {
    name: 'Freeze Kelechi Uba’s wallet',
  });
  await expect(dialog).toBeVisible();
  const submit = dialog.getByRole('button', {
    name: 'Freeze wallet',
    exact: true,
  });
  await expect(submit).toBeDisabled();
  await dialog.getByLabel('Why?').fill('Card issuer flagged the top-up');
  await shot(page, 'admin-wallet-freeze-dialog-1440');
  await submit.click();
  await expect(dialog).toBeHidden();
  await expect(
    page.getByRole('status').filter({ hasText: 'Wallet frozen.' }),
  ).toBeVisible();
  await expect(page.locator('.lv-wal-frozen')).toContainText(
    'by Ngozi Eze: Card issuer flagged the top-up',
    { timeout: 30_000 },
  );
  await expect(page.locator('.lv-wal-status')).toHaveText('Frozen');
  await expect(
    page.getByRole('button', { name: 'Freeze wallet', exact: true }),
  ).toHaveCount(0);
  await shot(page, 'admin-wallet-frozen-1440');
  for (const width of [360, 768]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(page.locator('.lv-wal-frozen')).toBeVisible();
    expect(await wide(page)).toEqual([]);
    await shot(page, `admin-wallet-frozen-${width}`);
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.getByRole('button', { name: 'Unfreeze wallet' }).click();
  const undo = page.getByRole('dialog', {
    name: 'Unfreeze Kelechi Uba’s wallet',
  });
  await undo.getByLabel('Why?').fill('Issuer confirmed the card owner');
  await undo.getByRole('button', { name: 'Unfreeze wallet' }).click();
  await expect(page.locator('.lv-wal-status')).toHaveText('Active', {
    timeout: 30_000,
  });
  await expect(page.locator('.lv-wal-frozen')).toHaveCount(0);
  expect(problems).toEqual([]);
});

test('an admin freezes and unfreezes the wallet from the buyer page', async ({
  page,
}) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1440, height: 1000 });
  const problems = await open(page, `/finance/wallets/${walletId}`, 'admin');
  await page.getByRole('button', { name: 'View buyer' }).click();
  const actions = page.locator('.lv-buyer-actions');
  await expect(page.getByRole('heading', { name: 'Kelechi Uba' })).toBeVisible({
    timeout: 60_000,
  });
  await expect(actions.getByRole('button', { name: 'Suspend' })).toBeVisible();
  await actions
    .getByRole('button', { name: 'Freeze wallet', exact: true })
    .click();
  const dialog = page.getByRole('dialog', {
    name: 'Freeze Kelechi Uba’s wallet',
  });
  await dialog.getByLabel('Why?').fill('Chargeback opened on a card top-up');
  await dialog
    .getByRole('button', { name: 'Freeze wallet', exact: true })
    .click();
  await expect(page.locator('.lv-buyer-facts')).toContainText('Wallet frozen', {
    timeout: 30_000,
  });
  await expect(
    actions.getByRole('button', { name: 'Unfreeze wallet' }),
  ).toBeVisible();
  await page.locator('.lv-buyer-head').scrollIntoViewIfNeeded();
  await shot(page, 'admin-buyer-wallet-frozen-1440');
  await actions.getByRole('button', { name: 'Unfreeze wallet' }).click();
  const undo = page.getByRole('dialog', {
    name: 'Unfreeze Kelechi Uba’s wallet',
  });
  await undo.getByLabel('Why?').fill('Chargeback withdrawn by the bank');
  await undo.getByRole('button', { name: 'Unfreeze wallet' }).click();
  await expect(page.locator('.lv-buyer-facts')).not.toContainText(
    'Wallet frozen',
    { timeout: 30_000 },
  );
  expect(problems).toEqual([]);
});

for (const width of [360, 768]) {
  test(`the ledger and wallet pages fit a ${width} px screen`, async ({
    page,
  }) => {
    test.setTimeout(240_000);
    await page.setViewportSize({ width, height: 900 });
    await open(page, ledgerPath, 'finance');
    await expect(
      page.getByRole('heading', { name: 'Wallets and ledger' }),
    ).toBeVisible({ timeout: 60_000 });
    await expect(rows(page).first()).toBeVisible();
    expect(await wide(page)).toEqual([]);
    await shot(page, `admin-ledger-${width}`);
    await rows(page).first().locator('.lv-led-entry').click();
    await expect(page.locator('.lv-wal-title')).toBeVisible({
      timeout: 30_000,
    });
    expect(await wide(page)).toEqual([]);
    await shot(page, `admin-wallet-${width}`);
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
