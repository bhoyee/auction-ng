import { test, expect, type Page } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { STAFF_PERMISSIONS } from '../../packages/shared/src/staff-permissions';

// Engineering › System logs and Database backups (2026-12-15). Synthetic
// staff responses only.
const staffUrl = process.env.STAFF_BROWSER_URL ?? 'http://localhost:3301';
// Fixed, so a row keeps its time from one refresh to the next.
const started = Date.now();
const at = (minutesAgo: number) =>
  new Date(started - minutesAgo * 60_000).toISOString();
const entry = (id: string, over: object = {}) => ({
  id,
  service: 'api',
  level: 'error',
  message: 'Request error: GET /staff/me (TypeError)',
  count: 1,
  firstAt: at(30),
  lastAt: at(30),
  ...over,
});
const logs = (items: object[], over: object = {}) => ({
  state: 'ok',
  collectedAt: at(0),
  complete: true,
  items,
  nextCursor: null,
  ...over,
});
const backup = (hours: number, over: object = {}) => ({
  id: 'b' + hours,
  at: at(hours * 60),
  kind: 'daily',
  label: 'daily',
  bytes: 4_369_546,
  checksum: true,
  offsite: 'yes',
  ...over,
});
const backups = (over: object = {}, summary: object = {}) => ({
  state: 'ok',
  collectedAt: at(0),
  summary: {
    problems: [],
    running: false,
    lastDaily: backup(5),
    nextDailyAt: at(-19 * 60),
    restoreTest: { at: at(48 * 60), ok: true, backup: 'x.dump' },
    nextRestoreTestAt: at(-120 * 60),
    usedBytes: 638_417_716,
    keepDays: 14,
    ...summary,
  },
  items: [
    backup(1, { kind: 'pre-deploy', label: 'pre-deploy' }),
    backup(5),
    backup(8, { kind: 'manual', label: 'before-bid-fix', offsite: 'unknown' }),
  ],
  nextCursor: null,
  ...over,
});

type Reply = { status?: number; body: unknown };
async function staff(page: Page, answer: (url: URL) => Reply | undefined) {
  await page.route(/http:\/\/localhost:(4000|4400)\//, async (route) => {
    const url = new URL(route.request().url());
    const special = answer(url);
    let body: unknown = special?.body ?? { items: [], nextCursor: null };
    if (['/auth/refresh', '/auth/staff/refresh'].includes(url.pathname))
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
          twoFactorEnabled: true,
        },
      };
    else if (url.pathname === '/staff/me')
      body = {
        name: 'Adaeze Okafor',
        roleName: 'Admin',
        permissions: STAFF_PERMISSIONS,
      };
    else if (url.pathname === '/staff/preferences')
      body = { compactTables: false, reduceMotion: false };
    else if (url.pathname === '/staff/activity')
      body = {
        id: '10000000-0000-4000-8000-000000000998',
        message: 'Recorded',
      };
    else if (url.pathname === '/staff/notifications')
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
async function shots(
  page: Page,
  name: string,
  fullPage = true,
  folder = 'docs/design/admin-engineering-records',
) {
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
    await page.screenshot({
      path: `${folder}/${name}-${width}.png`,
      fullPage,
    });
  }
}

test('system logs filter, scroll, refresh by themselves and keep rows on failure', async ({
  page,
}) => {
  test.setTimeout(180_000);
  await page.clock.install();
  let mode: 'ok' | 'fail' = 'ok';
  let newest = 'Queue unavailable.';
  // Older rows fail once, so the pages above are seen before they load.
  let olderFails = true;
  const seen: URLSearchParams[] = [];
  await staff(page, (url) => {
    if (url.pathname !== '/admin/system-logs') return;
    seen.push(url.searchParams);
    if (mode === 'fail') return { status: 500, body: { statusCode: 500 } };
    if (url.searchParams.get('cursor') === 'next') {
      if (olderFails) return { status: 500, body: { statusCode: 500 } };
      return {
        body: logs(
          Array.from({ length: 50 }, (_, i) =>
            entry('old' + i, {
              message: `Older problem ${i + 1}`,
              lastAt: at(60 + i),
            }),
          ),
          { nextCursor: 'last' },
        ),
      };
    }
    if (url.searchParams.get('cursor') === 'last')
      return {
        body: logs([
          entry('end', { message: 'The oldest problem', lastAt: at(600) }),
        ]),
      };
    if (url.searchParams.get('search') === 'nothing') return { body: logs([]) };
    return {
      body: logs(
        [
          entry('1', {
            service: 'worker',
            level: 'warning',
            message: newest,
            count: 21,
            firstAt: at(200),
          }),
          entry('2', {
            message:
              'TypeError: cannot read the lot\n    at close (/workspace/apps/api/src/closing.ts:20:4)',
          }),
          entry('3', {
            service: 'caddy',
            level: 'warning',
            message:
              'GET api.giddydeal.ng/staff/live-monitor/summary answered 503',
            count: 68,
            firstAt: at(240),
            slowestMs: 3403,
          }),
        ],
        { nextCursor: 'next' },
      ),
    };
  });
  await page.goto(staffUrl + '/?section=system-logs');
  await expect(
    page.getByRole('heading', { name: 'System logs', level: 1 }),
  ).toBeVisible({ timeout: 90_000 });
  await expect(page.getByText('Queue unavailable.')).toBeVisible();
  await expect(page.getByText('Slowest 3.4 seconds')).toBeVisible();
  await page.getByText('TypeError: cannot read the lot').first().click();
  await expect(page.getByText(/closing\.ts:20:4/)).toBeVisible();
  await shots(page, 'system-logs');

  // A silent refresh brings new rows in without a loading state.
  newest = 'Email queue unavailable.';
  await page.clock.fastForward(31_000);
  await expect(page.getByText('Email queue unavailable.')).toBeVisible();

  mode = 'fail';
  await page.getByRole('button', { name: 'Refresh now' }).click();
  await expect(page.getByText(/the latest refresh failed/)).toBeVisible();
  await expect(page.getByText('Email queue unavailable.')).toBeVisible();
  mode = 'ok';
  await page.getByRole('button', { name: 'Refresh now' }).click();
  await expect(page.getByText(/the latest refresh failed/)).toHaveCount(0);

  // A failed load waits for the button; it never repeats by itself.
  const rows = page.getByRole('region', { name: 'Warnings and errors' });
  await expect(rows.getByText('could not be loaded')).toBeVisible();
  expect(seen.filter((q) => q.get('cursor')).length).toBe(1);
  olderFails = false;
  await rows.getByRole('button', { name: 'Try again' }).click();
  await expect(
    rows.getByText('Older problem 1', { exact: true }),
  ).toBeVisible();
  expect(seen.some((q) => q.get('cursor') === 'last')).toBe(false);
  await shots(page, 'system-logs-scrolled', false);

  // Scrolling to the end loads the rest; a silent refresh keeps all of it.
  await rows.getByText('Older problem 50').scrollIntoViewIfNeeded();
  await expect(rows.getByText('The oldest problem')).toBeVisible();
  await expect(rows.getByText(/deleted after 30 days/)).toBeVisible();
  const scrolled = await rows.evaluate((e) => e.scrollTop);
  expect(scrolled).toBeGreaterThan(0);
  newest = 'Search is slow.';
  await page.clock.fastForward(31_000);
  await expect(rows.getByText('Search is slow.')).toHaveCount(1);
  await expect(rows.getByText('The oldest problem')).toHaveCount(1);
  expect(await rows.evaluate((e) => e.scrollTop)).toBe(scrolled);

  await page.getByLabel('Service').selectOption('worker');
  await expect.poll(() => seen.some((q) => q.get('service'))).toBe(true);
  await expect(rows.getByText('The oldest problem')).toHaveCount(0);
  const first = seen.find((q) => q.get('service'));
  expect(first?.get('service')).toBe('worker');
  expect(first?.get('cursor')).toBeNull();
  await page.getByLabel('Search messages').fill('nothing');
  await page.clock.fastForward(1000);
  await expect(page.getByText('No messages match these filters')).toBeVisible();
  await shots(page, 'system-logs-empty');
});

test('engineering pages explain a missing, late or refused report', async ({
  page,
}) => {
  test.setTimeout(180_000);
  let reply: Reply = {
    body: logs([], { state: 'not-set-up', collectedAt: null, complete: false }),
  };
  await staff(page, (url) =>
    url.pathname === '/admin/system-logs' ? reply : undefined,
  );
  await page.goto(staffUrl + '/?section=system-logs');
  await expect(page.getByText('Log collection is not set up here')).toBeVisible(
    { timeout: 90_000 },
  );
  const refresh = page.getByRole('button', { name: 'Refresh now' });
  reply = { body: logs([entry('1')], { state: 'stale', collectedAt: at(90) }) };
  await refresh.click();
  await expect(page.getByText(/The server last sent logs on/)).toBeVisible();
  reply = { body: logs([entry('1')], { complete: false }) };
  await refresh.click();
  await expect(page.getByText(/Some logs could not be read/)).toBeVisible();
  reply = { status: 403, body: { statusCode: 403, message: 'No' } };
  await page.reload();
  await expect(
    page.getByText(/do not have permission to see system logs/),
  ).toBeVisible({ timeout: 60_000 });
});

test('database backups show the last backup, problems and no risky buttons', async ({
  page,
}) => {
  test.setTimeout(180_000);
  let body = backups();
  await staff(page, (url) =>
    url.pathname === '/admin/database-backups' ? { body } : undefined,
  );
  await page.goto(staffUrl + '/?section=database-backups');
  await expect(
    page.getByRole('heading', { name: 'Database backups', level: 1 }),
  ).toBeVisible({ timeout: 90_000 });
  await expect(page.getByText('On time')).toBeVisible();
  await expect(page.getByText('Passed')).toBeVisible();
  await expect(page.getByText('608.8 MB')).toBeVisible();
  await expect(page.getByText('before-bid-fix')).toBeVisible();
  await expect(
    page.getByRole('button', { name: /restore|delete|download/i }),
  ).toHaveCount(0);
  await shots(page, 'database-backups');
  body = backups(
    {},
    {
      problems: ['late', 'restore-failed'],
      lastDaily: backup(30, { offsite: 'failed' }),
      restoreTest: { at: at(60), ok: false, backup: 'x.dump' },
    },
  );
  await page.getByRole('button', { name: 'Refresh now' }).click();
  await expect(page.locator('.lv-staff-message')).toContainText(
    'No daily backup has finished in the last 26 hours.',
  );
  await expect(page.getByText('Late', { exact: true })).toBeVisible();
  await shots(page, 'database-backups-problem');
});

test('mobile logs list app errors, open the details and explain a missing token', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const crash = {
    id: '101',
    title: 'TypeError: cannot read the bid amount',
    place: 'PlaceBid(screens/lot)',
    status: 'unresolved',
    crash: true,
    count: 12,
    people: 4,
    firstAt: at(3000),
    lastAt: at(20),
  };
  const list = (over: object = {}) => ({
    state: 'ok',
    checkedAt: at(0),
    items: [
      crash,
      {
        ...crash,
        id: '102',
        title: 'Network request failed',
        place: '',
        crash: false,
        count: 1,
        people: 1,
      },
    ],
    nextCursor: null,
    ...over,
  });
  let body: unknown = list();
  let detailFails = true;
  await staff(page, (url) => {
    if (url.pathname === '/admin/mobile-logs')
      return url.searchParams.get('status') === 'resolved'
        ? { body: list({ items: [] }) }
        : { body };
    if (url.pathname !== '/admin/mobile-logs/101') return;
    if (detailFails) return { status: 503, body: { statusCode: 503 } };
    return {
      body: {
        ...crash,
        latest: {
          at: at(20),
          appVersion: '1.2.0',
          phone: 'TECNO KG5j',
          system: 'Android 13',
          steps: [
            {
              where: 'placeBid',
              file: 'app:///screens/lot.tsx',
              line: 42,
              ours: true,
            },
            {
              where: 'run',
              file: 'node_modules/react-native/index.js',
              line: 8,
              ours: false,
            },
          ],
        },
        link: 'https://example.sentry.io/issues/101/',
      },
    };
  });
  await page.goto(staffUrl + '/?section=mobile-logs');
  await expect(
    page.getByRole('heading', { name: 'Mobile logs', level: 1 }),
  ).toBeVisible({ timeout: 90_000 });
  await expect(page.getByText('Network request failed')).toBeVisible();
  await shots(page, 'mobile-logs');
  await page
    .getByRole('button', { name: 'View details: TypeError' })
    .first()
    .click();
  const drawer = page.getByRole('dialog', { name: 'App error' });
  await expect(drawer.getByText('could not be loaded')).toBeVisible();
  detailFails = false;
  await drawer.getByRole('button', { name: 'Try again' }).click();
  await expect(drawer.getByText('TECNO KG5j')).toBeVisible();
  await expect(drawer.getByText('placeBid', { exact: true })).toBeVisible();
  await expect(
    drawer.getByRole('link', { name: 'Open in Sentry' }),
  ).toHaveAttribute('href', 'https://example.sentry.io/issues/101/');
  await shots(page, 'mobile-logs-detail');
  await page.keyboard.press('Escape');
  await expect(drawer).toHaveCount(0);
  await page.getByLabel('Status').selectOption('resolved');
  await expect(page.getByText('No resolved app errors')).toBeVisible();
  body = list({ state: 'refused', checkedAt: null, items: [] });
  await page.getByLabel('Status').selectOption('unresolved');
  await page.getByRole('button', { name: 'Refresh now' }).click();
  await expect(page.getByText(/no longer accepts/)).toBeVisible();
  body = list({ state: 'not-set-up', checkedAt: null, items: [] });
  await page.getByRole('button', { name: 'Refresh now' }).click();
  await expect(page.getByText('Mobile logs are not connected')).toBeVisible();
});

test('a page visit that could not be recorded never interrupts staff', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const keys: string[] = [];
  page.on('request', (request) => {
    if (
      new URL(request.url()).pathname === '/staff/activity' &&
      request.method() === 'POST'
    )
      keys.push(
        (request.postDataJSON() as { idempotencyKey: string }).idempotencyKey,
      );
  });
  await staff(page, (url) => {
    if (url.pathname === '/staff/activity')
      return { status: 500, body: { statusCode: 500 } };
    if (url.pathname === '/admin/system-logs')
      return { body: logs([entry('1')]) };
    return;
  });
  await page.goto(staffUrl + '/?section=system-logs');
  await expect(page.getByText(/GET \/staff\/me/)).toBeVisible({
    timeout: 90_000,
  });
  // Tried again by itself with the same key, and nothing is shown.
  await expect
    .poll(() => keys.length, { timeout: 15_000 })
    .toBeGreaterThanOrEqual(2);
  expect(new Set(keys).size).toBe(1);
  await expect(page.getByText(/could not be recorded/)).toHaveCount(0);
  await expect(page.locator('.lv-staff-message')).toHaveCount(0);
});

test('system health says which jobs work now, apart from old failures', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const job = (id: string, label: string, over: object = {}) => ({
    id,
    label,
    waiting: 0,
    active: 0,
    delayed: 1,
    failed: 0,
    failing: false,
    lastFailedAt: null,
    ...over,
  });
  // Fixed, so the day never changes between writing and reading it.
  const checkedAt = '2026-12-15T12:00:00.000Z';
  const health = (failing: boolean) => ({
    status: failing ? 'warning' : 'ok',
    checkedAt,
    checks: [
      { id: 'api', status: 'ok', summary: 'Running' },
      { id: 'worker', status: 'ok', summary: 'Running' },
    ],
    queues: [
      job('bids', 'Saving bids', {
        failed: 100,
        lastFailedAt: '2026-12-15T04:27:15.000Z',
      }),
      job('batches', 'Inventory batches', {
        failed: 20,
        failing,
        lastFailedAt: '2026-11-29T10:18:18.000Z',
      }),
      job('email', 'Email'),
    ],
    bids: {
      samples: 0,
      p50Ms: null,
      p95Ms: null,
      maxMs: null,
      targetMs: 50,
      windowMinutes: 60,
    },
    server: {
      cpus: 8,
      cpuBusyPercent: 36,
      load: [0.5, 0.8, 0.9],
      memoryTotalBytes: 24e9,
      memoryUsedPercent: 12,
      diskTotalBytes: 145e9,
      diskFreeBytes: 126e9,
      diskUsedPercent: 13,
      uptimeSeconds: 50_000,
      apiUptimeSeconds: 7200,
    },
  });
  let body = health(false);
  await staff(page, (url) =>
    url.pathname === '/admin/system-health' ? { body } : undefined,
  );
  await page.goto(staffUrl + '/?section=system-health');
  const row = (name: string) => page.getByRole('row', { name });
  await expect(row('Saving bids')).toContainText('Working', {
    timeout: 90_000,
  });
  await expect(row('Saving bids')).toContainText(/Last failed today, 5:27 am/i);
  await expect(row('Inventory batches')).toContainText(
    /Last failed 29 Nov, 11:18 am/i,
  );
  await expect(row('Email')).not.toContainText('Last failed');
  // CPU shows real use, not the load average (which counts disk waits).
  const cpu = page.locator('.lv-sh-meter').filter({ hasText: 'CPU' });
  await expect(cpu).toContainText('36%');
  await expect(cpu).toContainText('8 cores. Load 0.5, 0.8, 0.9');
  await shots(page, 'background-jobs', true, 'docs/design/admin-system-health');
  body = health(true);
  await page.getByRole('button', { name: /Refresh/ }).click();
  await expect(row('Inventory batches')).toContainText('Failing');
  await expect(row('Saving bids')).toContainText('Working');
});
