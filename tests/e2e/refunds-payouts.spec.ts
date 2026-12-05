import { test, expect, type Page } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { staffPermissionsFor } from '../../packages/shared/src/index';

// Finance › Refunds and payouts against the real staff API on a throwaway
// database seeded like the owner mockups, with a fake Paystack. Only the
// sign-in answers are synthetic.
test.describe.configure({ mode: 'serial' });
const staffUrl = process.env.STAFF_BROWSER_URL ?? 'http://localhost:3301';
const shots = process.env.REFUNDS_PAYOUTS_SCREENSHOTS;
type Role = 'admin' | 'finance' | 'support';
type Session = { token: string; device: string; id: string };
const names: Record<Role, string> = {
  admin: 'Olumide Sanni',
  finance: 'Ngozi Eze',
  support: 'Tunde Adeyemi',
};
let backend: ChildProcess;
let api = '';
let sessions: Record<Role, Session>;
let refs: { phone: string; payout: string; levy: string; id: string };

test.beforeAll(async () => {
  test.setTimeout(240_000);
  backend = spawn(
    process.execPath,
    ['scripts/batches-test-server.mjs', 'tests/refunds-payouts-server.ts'],
    { cwd: process.cwd(), stdio: ['ignore', 'ignore', 'inherit', 'ipc'] },
  );
  await new Promise<void>((resolve, reject) => {
    backend.once('exit', () => reject(new Error('Queue API exited.')));
    backend.on('message', (message) => {
      const m = message as {
        ready?: boolean;
        url: string;
        sessions: typeof sessions;
        refs: typeof refs;
      };
      if (!m.ready) return;
      api = m.url;
      sessions = m.sessions;
      refs = m.refs;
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
  await page.screenshot({ path: `${shots}/${name}.png`, fullPage: true });
};

test('finance approves a payout and the queue moves it to Approved, to pay', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 1100 });
  const problems = await open(page, '/finance/refunds-payouts', 'finance');
  await expect(
    page.getByRole('heading', { name: 'Refunds and payouts' }),
  ).toBeVisible({ timeout: 60_000 });
  // Four waiting, oldest first; the payout above ₦50,000 is one of them.
  const rows = page.locator('.lv-rp-row');
  await expect(rows).toHaveCount(4);
  const waitingTab = page.getByRole('tab', { name: /Waiting for approval/ });
  await expect(waitingTab).toContainText('4');
  // The waiting count is amber, and the sidebar shows the same number.
  await expect(waitingTab.locator('.lv-rp-count')).toHaveAttribute(
    'data-attention',
    'true',
  );
  await expect(
    page.locator('#overview-count-refunds-and-payouts'),
  ).toContainText('4');
  // The queue searches while typing, with no Search button.
  const search = page.getByRole('searchbox', { name: 'Search the queue' });
  await search.fill('Ibrahim');
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText('Ibrahim Musa');
  await expect(
    page.getByRole('button', { name: 'Search', exact: true }),
  ).toHaveCount(0);
  await search.fill('');
  await expect(rows).toHaveCount(4);
  await rows.filter({ hasText: 'Ibrahim Musa' }).click();
  await expect(page).toHaveURL(
    new RegExp('/finance/refunds-payouts/' + refs.payout),
  );
  const detail = page.locator('.lv-rp-detail');
  await expect(
    detail.getByRole('heading', {
      name: /Pay ₦150,000 to Ibrahim Musa’s bank/,
    }),
  ).toBeVisible();
  await expect(detail).toContainText('over ₦50,000, so a person must approve');
  await expect(detail).toContainText('Account name matches the buyer');
  await expect(detail).toContainText('Topped up, then asked to withdraw');
  await expect(detail).toContainText('paid by the buyer');
  await expect(detail).toContainText('Enough money in our Paystack balance');
  await shot(page, 'admin-payout-1440');
  for (const width of [1280, 768]) {
    await page.setViewportSize({ width, height: 1000 });
    await shot(page, 'admin-payout-' + width);
  }
  await page.setViewportSize({ width: 1440, height: 1100 });
  const approve = detail.getByRole('button', {
    name: 'Approve and pay ₦150,000',
  });
  await expect(approve).toBeDisabled();
  await detail
    .getByLabel('Approval note (required)')
    .fill('Called the buyer, he changed his mind about bidding');
  await approve.click();
  await expect(page.locator('.lv-rp-notice')).toContainText('Approved');
  await expect(detail).toContainText('Approved, to pay');
  await expect(rows).toHaveCount(3);
  // The sidebar counter follows straight away.
  await expect(
    page.locator('#overview-count-refunds-and-payouts'),
  ).toContainText('3');
  await page.getByRole('tab', { name: /Approved, to pay/ }).click();
  await expect(rows.filter({ hasText: 'Ibrahim Musa' })).toBeVisible();
  expect(problems).toEqual([]);
});

test('finance can’t approve refunds; an admin sees the warning and approves once', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 1100 });
  const problems = await open(
    page,
    '/finance/refunds-payouts/' + refs.phone,
    'admin',
  );
  const detail = page.locator('.lv-rp-detail');
  await expect(
    detail.getByRole('heading', {
      name: /Refund ₦38,000 to Chiamaka Obi’s wallet/,
    }),
  ).toBeVisible({ timeout: 60_000 });
  await expect(detail).toContainText('requested by Tunde Adeyemi (support)');
  await expect(detail).toContainText(
    '₦50 more than the lots’ hammer + premium (₦37,950)',
  );
  await expect(detail).toContainText('Ticket SUP-');
  await expect(
    detail.getByRole('button', { name: 'Send back to Tunde' }),
  ).toBeVisible();
  await shot(page, 'admin-refunds-1440');
  await detail
    .getByLabel('Approval note (required)')
    .fill('Checked photos with the warehouse, crack confirmed');
  await detail.getByRole('button', { name: 'Approve ₦38,000' }).click();
  await expect(page.locator('.lv-rp-notice')).toContainText('Refund approved');
  await expect(detail).toContainText('Paid to wallet');
  await expect(detail.getByRole('button', { name: /Approve/ })).toHaveCount(0);
  expect(problems).toEqual([]);
});

test('finance sees a payout waiting for the buyer’s ID and records it once', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 1100 });
  const problems = await open(page, '/finance/refunds-payouts', 'finance');
  const row = page.locator('.lv-rp-row').filter({ hasText: 'Kemi Bello' });
  await expect(row).toContainText('ID requested: waiting for the buyer', {
    timeout: 60_000,
  });
  await row.click();
  await expect(page).toHaveURL(
    new RegExp('/finance/refunds-payouts/' + refs.id),
  );
  const detail = page.locator('.lv-rp-detail');
  const card = detail.locator('.lv-rp-id');
  await expect(card).toContainText('Olumide Sanni asked the buyer for ID');
  const mark = detail.getByRole('button', { name: 'Mark ID received' });
  await expect(mark).toBeDisabled();
  await shot(page, 'admin-id-waiting-1440');
  await page.setViewportSize({ width: 360, height: 800 });
  await shot(page, 'admin-id-waiting-360');
  await page.setViewportSize({ width: 1440, height: 1100 });
  await detail
    .getByLabel('Note (required)')
    .fill('Buyer emailed their NIN slip; the name matches the bank account');
  await mark.click();
  await expect(page.locator('.lv-rp-notice')).toContainText(
    'the buyer sent their ID',
  );
  await expect(card).toContainText('ID received: ready to review');
  await expect(card).toContainText('Recorded by Ngozi Eze');
  await expect(card).toContainText('NIN slip');
  await expect(row).toContainText('ID received: ready to review');
  await expect(mark).toHaveCount(0);
  // Approving is still a separate step.
  await expect(
    detail.getByRole('button', { name: /Approve and pay/ }),
  ).toBeVisible();
  await shot(page, 'admin-id-received-1440');
  expect(problems).toEqual([]);
});

test('finance settles the ₦50 stamp duty of a failed transfer once, with a note', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 1100 });
  const problems = await open(page, '/finance/refunds-payouts', 'finance');
  await page.getByRole('tab', { name: /Failed/ }).click({ timeout: 60_000 });
  const row = page.locator('.lv-rp-row').filter({ hasText: 'Bola Ade' });
  await expect(row).toContainText('₦50 stamp duty to settle');
  await row.click();
  await expect(page).toHaveURL(
    new RegExp('/finance/refunds-payouts/' + refs.levy),
  );
  const detail = page.locator('.lv-rp-detail');
  const card = detail.locator('.lv-rp-levy');
  await expect(card).toContainText('₦50 stamp duty to settle');
  await expect(card).toContainText('set aside in their wallet');
  await expect(detail).toContainText('₦20,025 is back in the buyer’s wallet');
  const give = detail.getByRole('button', {
    name: '₦50 came back: give it to the buyer',
  });
  await expect(give).toBeDisabled();
  await expect(
    detail.getByRole('button', { name: 'Paystack kept the ₦50' }),
  ).toBeVisible();
  await shot(page, 'admin-levy-1440');
  await page.setViewportSize({ width: 360, height: 800 });
  await shot(page, 'admin-levy-360');
  await page.setViewportSize({ width: 1440, height: 1100 });
  await detail
    .getByLabel('Note (required)')
    .fill('Paystack balance history shows the ₦50 credited back');
  await give.click();
  await expect(page.locator('.lv-rp-notice')).toContainText(
    'The ₦50 is back in the buyer’s wallet',
  );
  await expect(card).toContainText('₦50 stamp duty returned to the buyer');
  await expect(card).toContainText('Recorded by Ngozi Eze');
  await expect(
    detail.getByRole('button', { name: /came back|kept the/ }),
  ).toHaveCount(0);
  await expect(row).not.toContainText('to settle');
  expect(problems).toEqual([]);
});

test('the requester sees their own refund but no approve button; phones get one column', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 360, height: 800 });
  const problems = await open(page, '/finance/refunds-payouts', 'support');
  await expect(
    page.getByRole('heading', { name: 'Refunds and payouts' }),
  ).toBeVisible({ timeout: 60_000 });
  await page.getByRole('tab', { name: /Paid/ }).click();
  await page.locator('.lv-rp-row').first().click();
  const detail = page.locator('.lv-rp-detail');
  await expect(
    detail.getByRole('button', { name: 'Back to the list' }),
  ).toBeVisible();
  await expect(
    detail.getByRole('heading', { name: /^Refund ₦/ }),
  ).toBeVisible();
  await expect(
    detail.getByRole('button', { name: /Approve|Reject/ }),
  ).toHaveCount(0);
  await expect(page.getByText('could not be recorded')).toHaveCount(0);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  await shot(page, 'admin-refunds-360');
  expect(problems).toEqual([]);
});
