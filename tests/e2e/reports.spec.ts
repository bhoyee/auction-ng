import { test, expect, type Page } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdir, readFile } from 'node:fs/promises';
import { staffPermissionsFor } from '../../packages/shared/src/index';

// Insights › Reports against the real staff API on a throwaway database
// seeded with the owner's Sales mockup history. Only sign-in is synthetic.
test.describe.configure({ mode: 'serial' });
const staffUrl = process.env.STAFF_BROWSER_URL ?? 'http://localhost:3301';
const shots = process.env.REPORTS_SCREENSHOTS;
type Role = 'admin' | 'manager' | 'finance';
type Session = { token: string; device: string; id: string };
const names: Record<Role, string> = {
  admin: 'Ada Okafor',
  manager: 'Olumide Sanni',
  finance: 'Ngozi Eze',
};
let backend: ChildProcess;
let api = '';
let sessions: Record<Role, Session>;

test.beforeAll(async () => {
  // Seeding a year of history (about 94,000 lots) takes a few minutes.
  test.setTimeout(600_000);
  backend = spawn(
    process.execPath,
    ['scripts/batches-test-server.mjs', 'tests/reports-server.ts'],
    { cwd: process.cwd(), stdio: ['ignore', 'ignore', 'inherit', 'ipc'] },
  );
  await new Promise<void>((resolve, reject) => {
    backend.once('exit', () => reject(new Error('Reports API exited.')));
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
          // Export files arrive as downloads.
          ...(response.headers.get('content-disposition')
            ? {
                'content-disposition':
                  response.headers.get('content-disposition') ?? '',
              }
            : {}),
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
const kpi = (page: Page, label: string) =>
  page.locator('.lv-rep-kpi').filter({
    has: page.locator(
      `xpath=./span[starts-with(normalize-space(.), "${label}")]`,
    ),
  });

test('Reports → Sales: mockup numbers, quarter vs period before, table, drill-down, export', async ({
  page,
}) => {
  test.setTimeout(300_000);
  await page.setViewportSize({ width: 1440, height: 1100 });
  const problems = await open(page, '/reports');
  await expect(
    page.getByRole('heading', { name: 'Reports', level: 1 }),
  ).toBeVisible({
    timeout: 90_000,
  });
  const salesCard = page
    .locator('.lv-rep-report-card')
    .filter({ hasText: 'Sales' });
  await expect(salesCard).toContainText('₦783.5M');
  await expect(salesCard).toContainText('GMV, last 12 months');
  await shot(page, 'admin-reports-1440');

  await salesCard.click();
  await expect(page).toHaveURL(/\/reports\/sales/);
  await expect(
    page.getByRole('heading', { name: 'Sales', level: 1 }),
  ).toBeVisible();
  await expect(kpi(page, 'GMV')).toContainText('₦783.5M');
  await expect(kpi(page, 'GMV')).toContainText('vs year before');
  await expect(kpi(page, 'Lots sold')).toContainText('51,781');
  await expect(kpi(page, 'Lots sold')).toContainText('86.1% sell-through');
  await expect(kpi(page, 'Average hammer')).toContainText('₦15,131');
  await expect(kpi(page, 'Recovery rate')).toContainText('41.8%');
  await expect(page.locator('.lv-rep-desc')).toContainText(
    'by month · all locations · vs the year before · a sale counts on the day its lot closed (WAT)',
  );
  const categories = page
    .locator('.lv-rep-card')
    .filter({ hasText: 'By category' });
  await expect(categories.locator('tbody tr')).toHaveCount(8);
  await expect(categories.locator('tfoot')).toContainText('₦783.5M');
  await expect(categories.locator('tfoot')).toContainText('51,781');
  await expect(page.locator('.lv-rep-heat td').first()).toBeVisible();
  await shot(page, 'admin-reports-sales-1440');

  // Quarter compared with the period before: dashed comparison bars.
  await page
    .getByRole('group', { name: 'Period' })
    .getByRole('button', { name: 'Quarter' })
    .click();
  await page
    .locator('.lv-rep-pick')
    .filter({ hasText: 'Compare' })
    .locator('select')
    .selectOption('prev_period');
  await expect(page).toHaveURL(/period=quarter/);
  await expect(page).toHaveURL(/compare=prev_period/);
  await expect(page.locator('.lv-rep-desc')).toContainText('by week');
  await expect(page.locator('.lv-rep-desc')).toContainText(
    'vs the period before',
  );
  await expect(
    page.locator('.lv-rep-plot path[stroke-dasharray]').first(),
  ).toBeAttached();

  // The same numbers as a table.
  await page.getByRole('button', { name: 'View as table' }).first().click();
  const chartTable = page.locator('.lv-rep-chart table');
  await expect(chartTable).toBeVisible();
  await expect(chartTable.locator('thead')).toContainText('Period before');
  await page.getByRole('button', { name: 'View as chart' }).first().click();

  // Drill into Phones: its own trend and top lots.
  await categories.getByRole('button', { name: 'Phones', exact: true }).click();
  const drill = page.locator('.lv-rep-drill');
  await expect(drill).toContainText('Phones · GMV by week');
  await expect(drill.locator('tbody tr')).toHaveCount(10);

  // Export the category table as CSV.
  const download = page.waitForEvent('download');
  await categories.getByRole('button', { name: 'Export table' }).click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(
    /^giddydeal-sales-categories-.*\.csv$/,
  );
  const csv = await readFile((await file.path()) ?? '', 'utf8');
  expect(csv).toContain('Phones');
  expect(csv.split('\r\n')[0]).toContain('GMV (₦)');

  // A shared link opens the same view.
  const link = page.url();
  await page.goto(link);
  await expect(page.locator('.lv-rep-desc')).toContainText(
    'vs the period before',
  );
  expect(problems).toEqual([]);
});

test('managers do not see the Finance report; layouts fit every width', async ({
  page,
}) => {
  test.setTimeout(240_000);
  const problems = await open(page, '/reports', 'manager');
  await expect(
    page.getByRole('heading', { name: 'Reports', level: 1 }),
  ).toBeVisible({
    timeout: 90_000,
  });
  const nav = page.getByRole('navigation', { name: 'Reports' });
  await expect(nav.getByRole('link', { name: 'Sales' })).toBeVisible();
  await expect(nav.getByRole('link', { name: 'Finance' })).toHaveCount(0);
  await page.goto(staffUrl + '/reports/finance');
  await expect(page.getByText('You can’t open this report')).toBeVisible({
    timeout: 60_000,
  });
  for (const width of [360, 768, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(staffUrl + '/reports');
    await expect(page.locator('.lv-rep-report-card').first()).toContainText(
      '₦783.5M',
      {
        timeout: 60_000,
      },
    );
    expect(await wide(page)).toEqual([]);
    await shot(page, `admin-reports-${width}`);
    await page.goto(staffUrl + '/reports/sales');
    await expect(kpi(page, 'GMV')).toContainText('₦783.5M', {
      timeout: 60_000,
    });
    expect(await wide(page)).toEqual([]);
    await shot(page, `admin-reports-sales-${width}`);
  }
  expect(problems).toEqual([]);
});

// Reports part 2 (2026-12-10): the other six reports.
const others: [string, string, string][] = [
  ['auctions', 'Auctions', 'By run time'],
  ['inventory', 'Inventory', 'Stock age by category'],
  ['buyers', 'Buyers', 'Retention by first-bid month'],
  ['finance', 'Finance', 'Profit and loss by month'],
  ['operations', 'Operations', 'By pickup location'],
  ['support', 'Support', 'By agent'],
];
test('the other six reports open with their own cards, filters and tables', async ({
  page,
}) => {
  test.setTimeout(420_000);
  await page.setViewportSize({ width: 1440, height: 1100 });
  const problems = await open(page, '/reports');
  const cards = page.locator('.lv-rep-report-card');
  await expect(cards).toHaveCount(7, { timeout: 90_000 });
  await expect(cards.filter({ hasText: 'Auctions' })).toContainText('%');
  await expect(cards.filter({ hasText: 'Support' })).toContainText(
    'Tickets, last 12 months',
  );
  for (const [id, name, tableTitle] of others) {
    for (const width of [1440, 1280, 768, 360]) {
      await page.setViewportSize({ width, height: 1000 });
      await page.goto(staffUrl + '/reports/' + id);
      await expect(page.getByRole('heading', { name, level: 1 })).toBeVisible({
        timeout: 60_000,
      });
      await expect(page.locator('.lv-rep-kpi')).toHaveCount(4, {
        timeout: 60_000,
      });
      await expect(
        page.locator('.lv-rep-card h2').filter({ hasText: tableTitle }),
      ).toBeVisible();
      expect(await wide(page), `${id} at ${width}`).toEqual([]);
      await shot(page, `admin-reports-${id}-${width}`);
    }
  }
  // Each report shows only the filters it uses.
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto(staffUrl + '/reports/finance');
  await expect(kpi(page, 'Net revenue')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole('group', { name: 'Group by' })).toHaveCount(0);
  await expect(page.locator('.lv-rep-pick')).toHaveCount(1);
  await page.goto(staffUrl + '/reports/buyers');
  await expect(kpi(page, 'Active bidders')).toBeVisible({ timeout: 60_000 });
  await expect(
    page.locator('.lv-rep-pick').filter({ hasText: 'Location' }),
  ).toHaveCount(0);
  const top = page.locator('.lv-rep-card').filter({ hasText: 'Top buyers' });
  await expect(top.locator('tbody tr')).toHaveCount(10);
  await page.goto(staffUrl + '/reports/support');
  const agents = page.locator('.lv-rep-card').filter({ hasText: 'By agent' });
  await expect(agents).toContainText('Ada Okafor', { timeout: 60_000 });
  await page.goto(staffUrl + '/reports/inventory');
  await expect(kpi(page, 'Stock on hand')).toBeVisible({ timeout: 60_000 });
  await expect(
    page
      .locator('.lv-rep-card')
      .filter({ hasText: 'Batch recovery' })
      .locator('tbody tr'),
  ).toHaveCount(3);
  expect(problems).toEqual([]);
});

// Reports part 3 (2026-12-11): report files in the background and the
// custom export builder.
test('Export Excel from Sales, then build a custom CSV export', async ({
  page,
}) => {
  test.setTimeout(300_000);
  await page.setViewportSize({ width: 1440, height: 1100 });
  const problems = await open(page, '/reports/sales');
  await expect(kpi(page, 'GMV')).toContainText('₦783.5M', { timeout: 90_000 });
  const exportButton = page.getByRole('button', {
    name: 'Export',
    exact: true,
  });
  await exportButton.click();
  const menu = page.getByRole('menu', { name: 'Export' });
  await expect(menu.getByRole('menuitem')).toHaveCount(2 + 1 + 2);
  await shot(page, 'admin-reports-export-menu-1440');
  // In CI the admin dev server compiles pages for the other worker and can
  // reload this one (ChunkLoadError) or drop the request mid-click, so ask
  // again until an answer shows. A fast worker can finish before the
  // "Preparing" toast is seen.
  await expect(async () => {
    if (!(await menu.isVisible())) await exportButton.click();
    await menu.getByRole('menuitem', { name: /Excel/ }).click();
    await expect(
      page.getByText(
        /Preparing Sales report · Excel|Sales report · Excel is ready\./,
      ),
    ).toBeVisible({ timeout: 15_000 });
  }).toPass({ timeout: 90_000 });
  await expect(page.getByText('Sales report · Excel is ready.')).toBeVisible({
    timeout: 60_000,
  });
  await shot(page, 'admin-reports-export-ready-1440');
  const excel = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download', exact: true }).click();
  const workbook = await excel;
  expect(workbook.suggestedFilename()).toMatch(
    /^sales-report-\d{4}-\d{2}-\d{2}-to-\d{4}-\d{2}-\d{2}\.xlsx$/,
  );
  const bytes = await readFile((await workbook.path()) ?? '');
  // An .xlsx is a zip file.
  expect(bytes.subarray(0, 2).toString()).toBe('PK');

  // The overview lists it, and opens the builder.
  await page.goto(staffUrl + '/reports');
  const list = page.locator('.lv-rep-card').filter({ hasText: 'Your exports' });
  await expect(list.locator('tbody tr').first()).toContainText(
    'Sales report · Excel',
    { timeout: 60_000 },
  );
  await expect(list.locator('tbody tr').first()).toContainText('Ready');
  await expect(page.locator('.lv-rep-custom-card')).toBeVisible();
  await page.getByRole('button', { name: 'Build an export' }).first().click();
  await expect(page).toHaveURL(/\/reports\/export$/);
  await expect(
    page.getByRole('heading', { name: 'Custom export', level: 1 }),
  ).toBeVisible({ timeout: 60_000 });
  await page.getByRole('combobox', { name: /^Data/ }).selectOption('lots');
  await page.getByRole('button', { name: 'Preview first 50 rows' }).click();
  const preview = page.locator('section[aria-labelledby="lv-rep-preview"]');
  await expect(preview.locator('tbody tr')).toHaveCount(50, {
    timeout: 60_000,
  });
  await expect(preview).toContainText('the file has more');
  await shot(page, 'admin-reports-builder-1440');
  await page.getByRole('button', { name: 'Download CSV' }).click();
  await expect(page.getByText(/^Lots .* · CSV is ready\./)).toBeVisible({
    timeout: 120_000,
  });
  const csvDownload = page.waitForEvent('download');
  await page
    .getByRole('button', { name: 'Download', exact: true })
    .first()
    .click();
  const csvFile = await csvDownload;
  expect(csvFile.suggestedFilename()).toMatch(/^lots-.*\.csv$/);
  const csv = await readFile((await csvFile.path()) ?? '', 'utf8');
  expect(csv.trimStart().split('\n')[0]).toBe(
    'Lot,Title,Category,Location,Status,Hammer (₦),Ends',
  );
  for (const width of [1280, 768, 360]) {
    await page.setViewportSize({ width, height: 1000 });
    await page.goto(staffUrl + '/reports/export');
    await expect(page.getByRole('combobox', { name: /^Data/ })).toBeVisible({
      timeout: 60_000,
    });
    await shot(page, `admin-reports-builder-${width}`);
    expect(await wide(page), `builder at ${width}`).toEqual([]);
    await page.goto(staffUrl + '/reports/sales');
    await expect(kpi(page, 'GMV')).toBeVisible({ timeout: 60_000 });
    await page.getByRole('button', { name: 'Export', exact: true }).click();
    await expect(page.getByRole('menu', { name: 'Export' })).toBeVisible();
    expect(await wide(page), `export menu at ${width}`).toEqual([]);
    await shot(page, `admin-reports-export-menu-${width}`);
  }
  expect(problems).toEqual([]);
});

test('without reports.manage there is no builder', async ({ page }) => {
  test.setTimeout(120_000);
  const problems = await open(page, '/reports', 'manager');
  await expect(
    page.getByRole('heading', { name: 'Reports', level: 1 }),
  ).toBeVisible({ timeout: 90_000 });
  await expect(page.locator('.lv-rep-report-card').first()).toBeVisible({
    timeout: 60_000,
  });
  await expect(
    page.getByRole('button', { name: 'Build an export' }),
  ).toHaveCount(0);
  await expect(page.locator('.lv-rep-custom-card')).toHaveCount(0);
  await expect(
    page.getByRole('heading', { name: 'Scheduled reports' }),
  ).toHaveCount(0);
  await page.goto(staffUrl + '/reports/export');
  await expect(page.getByText('You can’t build exports')).toBeVisible({
    timeout: 60_000,
  });
  expect(problems).toEqual([]);
});

test('Schedule a weekly Sales email, test it, pause it and delete it', async ({
  page,
}) => {
  test.setTimeout(300_000);
  await page.setViewportSize({ width: 1440, height: 1100 });
  const problems = await open(page, '/reports/sales');
  await expect(kpi(page, 'GMV')).toContainText('₦783.5M', { timeout: 90_000 });
  await page.getByRole('button', { name: 'Schedule', exact: true }).click();
  const drawer = page.getByRole('dialog', { name: 'Schedule this report' });
  await expect(drawer).toBeVisible();
  await expect(drawer.getByText('Weekly Sales report')).toBeVisible();
  await drawer.getByRole('combobox', { name: /^Day/ }).selectOption('1');
  await drawer.getByRole('combobox', { name: /^Time/ }).selectOption('7');
  await expect(drawer.getByText('Weekly on Monday at 7:00 am')).toBeVisible();
  await drawer.getByRole('checkbox', { name: 'Excel' }).check();
  await drawer.getByRole('checkbox', { name: 'Ada Okafor' }).check();
  await drawer.getByLabel('Email address to add').fill('Accounts@Example.com');
  await drawer.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(drawer.getByText('accounts@example.com')).toBeVisible();
  await shot(page, 'admin-reports-schedule-1440');
  await drawer.getByRole('button', { name: 'Schedule report' }).click();
  await expect(page.getByText(/^Weekly Sales report scheduled\./)).toBeVisible({
    timeout: 30_000,
  });

  await page.goto(staffUrl + '/reports');
  const list = page
    .locator('.lv-rep-card')
    .filter({ hasText: 'Scheduled reports' });
  const row = list
    .locator('tbody tr')
    .filter({ hasText: 'Weekly Sales report' });
  await expect(row).toContainText(
    'Weekly on Monday at 7:00 am · PDF and Excel',
    {
      timeout: 60_000,
    },
  );
  await expect(row).toContainText('1 admin');
  await expect(row).toContainText('+ 1 added address');
  await expect(row).toContainText('Not sent yet');
  await shot(page, 'admin-reports-schedules-1440');
  await row.getByRole('button', { name: /Send a test/ }).click();
  await expect(page.getByText('Test sent to ada@example.test.')).toBeVisible({
    timeout: 60_000,
  });
  await row.getByRole('button', { name: /^History of/ }).click();
  const history = page.getByRole('dialog', { name: /history$/ });
  await expect(history.locator('tbody tr')).toHaveCount(1, { timeout: 30_000 });
  await expect(history).toContainText('Test');
  await history.getByRole('button', { name: 'Close dialog' }).click();
  await row.getByRole('button', { name: /^Pause/ }).click();
  await expect(row).toContainText('Paused', { timeout: 30_000 });
  await row.getByRole('button', { name: /^Resume/ }).click();
  await expect(row).not.toContainText('Paused', { timeout: 30_000 });

  for (const width of [1280, 768, 360]) {
    await page.setViewportSize({ width, height: 1000 });
    await page.goto(staffUrl + '/reports/schedules');
    await expect(
      page.locator('tbody tr').filter({ hasText: 'Weekly Sales report' }),
    ).toBeVisible({ timeout: 60_000 });
    expect(await wide(page), `schedules at ${width}`).toEqual([]);
    await shot(page, `admin-reports-schedules-${width}`);
    await page
      .locator('tbody tr')
      .filter({ hasText: 'Weekly Sales report' })
      .getByRole('button', { name: /^Edit/ })
      .click();
    const edit = page.getByRole('dialog', {
      name: /^Edit Weekly Sales report/,
    });
    await expect(edit.getByText('accounts@example.com')).toBeVisible();
    await expect(edit.locator('.lv-rep-shimmer')).toHaveCount(0, {
      timeout: 30_000,
    });
    await shot(page, `admin-reports-schedule-${width}`);
    await edit.getByRole('button', { name: 'Cancel' }).click();
  }

  await page.setViewportSize({ width: 1440, height: 1100 });
  await page.goto(staffUrl + '/reports/schedules');
  const again = page
    .locator('tbody tr')
    .filter({ hasText: 'Weekly Sales report' });
  await again.getByRole('button', { name: /^Delete/ }).click();
  await page.getByRole('button', { name: 'Delete schedule' }).click();
  await expect(page.getByText('Weekly Sales report deleted.')).toBeVisible({
    timeout: 30_000,
  });
  await expect(again).toHaveCount(0);
  expect(problems).toEqual([]);
});
