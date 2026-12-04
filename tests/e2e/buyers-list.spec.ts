import { test, expect, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import {
  buyerListQuerySchema,
  type BuyerRow,
} from '../../packages/shared/src/index';

// Buyers list (owner decisions 2026-12-01) against synthetic staff
// responses only.
const staffUrl = process.env.STAFF_BROWSER_URL ?? 'http://localhost:3301';
const now = Date.now();
const ago = (ms: number) => new Date(now - ms).toISOString();
const row = (name: string, over: Partial<BuyerRow> = {}): BuyerRow => ({
  id: randomUUID(),
  buyerNumber: 'B-' + (10000 + Math.floor(Math.random() * 9000)),
  name,
  initials: name
    .split(' ')
    .map((p) => p[0])
    .join(''),
  phone: '0803 ••• 4417',
  hub: 'Ikeja hub',
  segment: 'regular',
  verified: 'bvn',
  walletKobo: 1_465_000,
  lotsWon: 64,
  totalSpentKobo: 131_000_000,
  activeStrikes: 0,
  lastActiveAt: ago(3_600_000 * 5),
  joinedAt: '2026-05-04T10:00:00.000Z',
  status: 'active',
  emailReachable: true,
  walletFrozen: false,
  ...over,
});
const rows: BuyerRow[] = [
  row('Kelechi Uba', {
    segment: 'reseller',
    walletKobo: 21_240_000,
    lotsWon: 486,
    totalSpentKobo: 982_000_000,
    lastActiveAt: ago(120_000),
    joinedAt: '2026-03-02T10:00:00.000Z',
  }),
  row('Aisha Lawal', {
    segment: 'reseller',
    hub: 'Wuse hub',
    lotsWon: 312,
    totalSpentKobo: 714_000_000,
  }),
  row('Chiamaka Obi'),
  row('Ibrahim Musa', {
    activeStrikes: 1,
    lastActiveAt: ago(86_400_000),
    walletFrozen: true,
  }),
  row('Tobi Olatunji', {
    activeStrikes: 2,
    status: 'flagged',
    walletKobo: 0,
    lastActiveAt: ago(8 * 86_400_000),
  }),
  row('Zainab Bello', {
    segment: 'new',
    verified: 'email',
    lotsWon: 3,
    totalSpentKobo: 4_000_000,
    activeStrikes: 1,
  }),
  row('Samuel Ade', {
    activeStrikes: 3,
    status: 'suspended',
    walletKobo: 0,
  }),
  row('Blessing George', {
    segment: 'new',
    verified: 'phone',
    lotsWon: 0,
    totalSpentKobo: 0,
    walletKobo: 0,
    joinedAt: ago(86_400_000 * 2),
  }),
];
const counts = {
  all: 28_412,
  active: 4_918,
  resellers: 386,
  new: 612,
  not_verified: 9_204,
  flagged: 4,
  suspended: 41,
};

async function open(page: Page, permissions: string[]) {
  const seen: Record<string, string>[] = [];
  const saved: unknown[] = [];
  let exported = 0;
  await page.route(/http:\/\/localhost:(4000|4400)\//, async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    let body: unknown = { items: [], nextCursor: null };
    if (path === '/auth/refresh' || path === '/auth/staff/refresh')
      body = {
        accessToken: 'x'.repeat(43),
        expiresInSeconds: 900,
        user: {
          id: randomUUID(),
          name: 'Adaeze Okafor',
          role: 'admin',
          status: 'active',
          email: 'adaeze@example.test',
          emailVerified: true,
          phone: null,
          phoneVerified: false,
          twoFactorEnabled: false,
        },
      };
    else if (path === '/staff/me')
      body = { name: 'Adaeze Okafor', roleName: 'Admin', permissions };
    else if (path === '/staff/preferences')
      body = { compactTables: false, reduceMotion: false };
    else if (path === '/staff/notifications')
      body = { items: [], nextCursor: null, unreadCount: 0 };
    else if (path === '/staff/activity')
      body = { id: randomUUID(), message: 'Recorded' };
    else if (path === '/admin/lot-setup/options')
      body = {
        categories: [],
        locations: [
          { id: randomUUID(), name: 'Ikeja hub' },
          { id: randomUUID(), name: 'Wuse hub' },
        ],
        conditions: [],
        brands: [],
        suppliers: [],
        bins: [],
      };
    else if (path === '/staff/analytics/overview/live')
      body = {
        widget: 'live',
        mode: 'aggregate',
        updatedAt: new Date().toISOString(),
        data: {
          rows: [
            { label: 'Lots live', value: 3412 },
            { label: 'End in the next hour', value: 186 },
          ],
        },
      };
    else if (path === '/admin/buyers/overview')
      body = {
        registered: 28_412,
        newThisMonth: 612,
        activeBidders30d: 4_918,
        resellers: 386,
        resellerWins: 10,
        repeatPercent: 61,
        suspended: 41,
      };
    else if (path === '/admin/buyers/preferences') {
      if (route.request().method() === 'PUT') {
        saved.push(route.request().postDataJSON());
        body = route.request().postDataJSON();
      } else body = { hidden: [] };
    } else if (path === '/admin/buyers/export') {
      exported++;
      body = { filename: 'buyers.csv', csv: 'Buyer ID,Name\n', rows: 1 };
    } else if (path === '/admin/buyers') {
      const query = Object.fromEntries(url.searchParams);
      // The admin only ever sends filters the API accepts.
      buyerListQuerySchema.parse(query);
      seen.push(query);
      const q = (query.q ?? '').toLowerCase();
      const tab = query.tab ?? 'all';
      const items = rows.filter(
        (r) =>
          (!q || r.name.toLowerCase().includes(q)) &&
          (tab !== 'suspended' || r.status === 'suspended'),
      );
      body = {
        items,
        counts: q ? { ...counts, all: items.length } : counts,
        nextCursor: q || tab !== 'all' ? null : 'next-page',
        statsReady: true,
      };
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(body),
    });
  });
  await page.goto(staffUrl + '/buyers');
  await expect(
    page.getByRole('heading', { name: 'Buyers', exact: true }).last(),
  ).toBeVisible({ timeout: 60_000 });
  return { seen, saved, exported: () => exported };
}

test.setTimeout(120_000);

test('lists buyers with cards, tabs, masked phones, strikes and status, with screenshots', async ({
  page,
}, testInfo) => {
  const state = await open(page, [
    'dashboard.view',
    'buyers.read',
    'buyers.manage',
    'buyers.export',
    'risk.read',
  ]);
  const table = page.getByRole('table');
  await expect(table.getByText('Kelechi Uba')).toBeVisible();
  await expect(page.getByText('28,412').first()).toBeVisible();
  await expect(page.getByText('61%')).toBeVisible();
  await expect(table.getByText('0803 ••• 4417').first()).toBeVisible();
  await expect(
    table.getByRole('img', { name: '3 of 3 strikes' }),
  ).toBeVisible();
  await expect(table.getByText('Suspended')).toBeVisible();
  // Frozen wallet notices (2026-12-04): a sign every buyers.read user sees.
  await expect(table.getByText('Wallet frozen')).toHaveCount(1);
  await expect(
    table.getByRole('row').filter({ hasText: 'Ibrahim Musa' }),
  ).toContainText('Wallet frozen');
  await expect(table.getByText('Reseller').first()).toBeVisible();
  await expect(
    page.getByText('Showing 1–8 of 28,412 · sorted by total spent'),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: /^Export$/ })).toBeVisible();
  for (const width of [360, 768, 1280, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await expect
      .poll(() =>
        page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth,
        ),
      )
      .toBe(true);
    await page.screenshot({
      path: testInfo.outputPath(`buyers-${width}.png`),
      fullPage: true,
    });
  }
  await mkdir('docs/screenshots', { recursive: true });
  await page.setViewportSize({ width: 1440, height: 1100 });
  await page.screenshot({ path: 'docs/screenshots/admin-buyers-1440.png' });

  // Search, tabs, sort and filters go to the server.
  await page.getByPlaceholder('Name, phone, email or buyer ID').fill('aisha');
  await expect(table.getByText('Kelechi Uba')).toBeHidden();
  await expect(table.getByText('Aisha Lawal')).toBeVisible();
  await expect.poll(() => state.seen.at(-1)?.q).toBe('aisha');
  await page.getByPlaceholder('Name, phone, email or buyer ID').fill('');
  await page
    .getByRole('button', { name: /Suspended/ })
    .first()
    .click();
  await expect.poll(() => state.seen.at(-1)?.tab).toBe('suspended');
  await page.getByLabel('Strikes', { exact: true }).selectOption('3');
  await expect.poll(() => state.seen.at(-1)?.strikes).toBe('3');
  await page.getByLabel('Sort by').selectOption('won');
  await expect.poll(() => state.seen.at(-1)?.sort).toBe('won');

  // Columns are saved per staff member.
  await page.getByRole('button', { name: 'Columns' }).click();
  await page.getByRole('checkbox', { name: 'Joined' }).uncheck();
  await expect(page.getByRole('columnheader', { name: 'Joined' })).toBeHidden();
  await expect.poll(() => state.saved.length).toBe(1);
  expect(state.saved[0]).toEqual({ hidden: ['joined'] });

  // Export goes through the API (which logs it).
  await page.getByRole('button', { name: /^Export$/ }).click();
  await expect.poll(() => state.exported()).toBe(1);
});

test('hides Export without the export permission and opens the buyer page from a name', async ({
  page,
}) => {
  await open(page, ['dashboard.view', 'buyers.read', 'risk.read']);
  await expect(page.getByRole('button', { name: /^Export$/ })).toHaveCount(0);
  const kelechi = rows[0];
  await page
    .getByRole('table')
    .getByRole('link', { name: 'Kelechi Uba' })
    .click();
  await expect(page).toHaveURL(new RegExp(`/buyers/${kelechi?.id ?? 'x'}$`));
  await expect(
    page.getByRole('navigation', { name: 'Breadcrumb' }).getByRole('link', {
      name: 'Buyers',
    }),
  ).toBeVisible();
});

test('shows the same live status in the top bar as Overview', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page, ['dashboard.view', 'buyers.read', 'auctions.manage']);
  await expect(
    page.getByText('3,412 lots live · 186 end in the next hour'),
  ).toBeVisible({ timeout: 20_000 });
  // Shorter on medium screens; hidden on phones, where there's no room.
  await page.setViewportSize({ width: 1280, height: 900 });
  await expect(page.getByText('3,412 live · 186 in 1 h')).toBeVisible();
  await page.setViewportSize({ width: 360, height: 800 });
  await expect(page.getByText('3,412 live · 186 in 1 h')).toBeHidden();
});
