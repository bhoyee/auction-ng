import { test, expect, type Page } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { STAFF_PERMISSIONS } from '../../packages/shared/src/staff-permissions';

// Staff and roles part 3b (2026-12-12): the staff member page and the Active
// sessions tab. Synthetic responses only; the API side is covered by
// apps/api/tests/staff-members.test.ts.
const url = process.env.STAFF_BROWSER_URL ?? 'http://localhost:3301';
const shots = 'docs/design/admin-staff-member';
const me = 'bc222441-9957-4550-a0a9-deddbde5f997';
const halima = '5d7f3a1e-2b4c-4d8e-9f10-112233445566';
const laptop = '7a1b2c3d-4e5f-4a6b-8c9d-0e1f2a3b4c5d';
const phone = '8b2c3d4e-5f6a-4b7c-9d0e-1f2a3b4c5d6e';
const ikeja = '9c3d4e5f-6a7b-4c8d-8e9f-2a3b4c5d6e7f';
const lekki = 'ad4e5f6a-7b8c-4d9e-9f0a-3b4c5d6e7f80';
const hubs = [
  { id: ikeja, name: 'Ikeja hub', code: 'IKJ', closed: false },
  { id: lekki, name: 'Lekki hub', code: 'LKK', closed: false },
];

async function fixture(page: Page) {
  const now = Date.now();
  const iso = (ms: number) => new Date(now - ms).toISOString();
  const calls: { path: string; body: unknown }[] = [];
  const sessions = [
    {
      id: laptop,
      userId: halima,
      name: 'Halima Bello',
      device: 'Chrome on Windows',
      address: '102.89.x.x',
      signedInAt: iso(3 * 3600_000),
      lastActiveAt: iso(2 * 60_000),
      current: false,
    },
    {
      id: phone,
      userId: halima,
      name: 'Halima Bello',
      device: 'Safari on iPhone',
      address: '197.210.x.x',
      signedInAt: iso(26 * 3600_000),
      lastActiveAt: iso(9 * 60_000),
      current: false,
    },
  ];
  const member = {
    id: halima,
    name: 'Halima Bello',
    email: 'halima.bello@giddydeal.ng',
    status: 'active',
    role: { id: 'b1e2c3d4-0000-4000-8000-000000000001', name: 'Pickup desk' },
    accountRole: 'warehouse',
    permissions: ['pickup.manage', 'inventory.read'],
    joinedAt: iso(120 * 86400_000),
    updatedAt: iso(86400_000),
    invitedBy: 'Kemi Adeyemi',
    twoFactor: true,
    passwordChangedAt: iso(40 * 86400_000),
    lockedUntil: new Date(now + 11 * 60_000).toISOString(),
    failedSignIns30d: 5,
    lastSignIn: {
      at: iso(3 * 3600_000),
      device: 'Chrome on Windows',
      address: '102.89.x.x',
    },
    sessions,
    activity: [
      {
        id: 'a0000000-0000-4000-8000-000000000001',
        action: 'staff.locked',
        at: iso(4 * 60_000),
      },
      {
        id: 'a0000000-0000-4000-8000-000000000002',
        action: 'pickup.released',
        at: iso(3 * 3600_000),
      },
    ],
    handback: { supportChats: 2, storageJobs: 1 },
    canManage: true,
    hubs: [hubs[0]],
  };
  await page.route('http://localhost:4000/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    const request = route.request();
    if (request.method() === 'POST')
      calls.push({ path, body: request.postDataJSON() as unknown });
    let body: unknown = { items: [], nextCursor: null };
    if (path === '/auth/staff/refresh')
      body = {
        accessToken: 'x'.repeat(43),
        expiresInSeconds: 900,
        user: {
          id: me,
          name: 'Kemi Adeyemi',
          role: 'admin',
          status: 'active',
          email: 'staff@example.test',
          emailVerified: true,
          phone: null,
          phoneVerified: false,
          twoFactorEnabled: true,
        },
      };
    else if (path === '/staff/me')
      body = {
        name: 'Kemi Adeyemi',
        roleName: 'Admin',
        permissions: [...STAFF_PERMISSIONS],
      };
    else if (path === '/staff/preferences')
      body = { compactTables: false, reduceMotion: false };
    else if (path === '/staff/activity')
      body = { id: me, message: 'Activity recorded.' };
    else if (path === '/staff/notifications')
      body = {
        items: [],
        nextCursor: null,
        unreadCount: 0,
        serverTime: new Date(now).toISOString(),
        emailMode: 'preview',
      };
    else if (path === '/staff/records')
      body = {
        items: [
          {
            id: halima,
            title: 'Halima Bello',
            reference: 'Pickup desk',
            status: 'active',
            createdAt: member.joinedAt,
            updatedAt: member.updatedAt,
            detail: 'Pickup desk',
            email: member.email,
            twoFactor: true,
            lastSignInAt: member.lastSignIn.at,
            hubs: ['Ikeja hub'],
          },
        ],
        nextCursor: null,
      };
    else if (path === `/staff/members/${halima}`) body = member;
    else if (path === '/staff/sessions')
      body = {
        items: [
          {
            id: 'c0000000-0000-4000-8000-000000000001',
            userId: me,
            name: 'Kemi Adeyemi',
            device: 'Edge on Windows',
            address: '105.112.x.x',
            signedInAt: iso(60 * 60_000),
            lastActiveAt: iso(10_000),
            current: true,
          },
          ...sessions,
        ],
        nextCursor: null,
      };
    else if (path === '/staff/member-action')
      body = { id: halima, message: 'Signed out on that device.' };
    else if (path === '/staff/hub-options')
      body = { items: hubs, canGiveAllHubs: true };
    else if (path === '/staff/member-hubs')
      body = {
        id: halima,
        message:
          'Hubs saved. Halima has been signed out so the change applies now.',
      };
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(body),
    });
  });
  return calls;
}

for (const width of [360, 768, 1280])
  test(`staff member page shows account, devices and activity at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 960 });
    await fixture(page);
    await page.goto(url + '/?section=staff');
    // The name is the way in; the old Manage button is gone.
    await page
      .getByRole('table')
      .getByRole('button', { name: /^Open / })
      .first()
      .click({ timeout: 60_000 });
    await expect(
      page.getByRole('heading', { level: 1, name: 'Halima Bello' }),
    ).toBeVisible();
    await expect(page.getByText('On · authenticator app')).toBeVisible();
    await expect(
      page.getByRole('button', { name: 'Manage', exact: true }),
    ).toHaveCount(0);
    const activity = page.getByRole('list', { name: 'Recent activity' });
    await expect(activity).toHaveCSS('overflow-y', 'auto');
    await expect(page.getByText(/Locked after 5 wrong attempts/)).toBeVisible();
    await expect(page.getByText('Safari on iPhone').first()).toBeVisible();
    await expect(page.getByText('Locked after wrong attempts')).toBeVisible();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await mkdir(shots, { recursive: true });
    await page.screenshot({
      path: `${shots}/member-${width}.png`,
      fullPage: true,
    });
  });

test('unlocking asks for a reason and sends it with the action', async ({
  page,
}) => {
  const calls = await fixture(page);
  await page.goto(url + '/?section=staff');
  await page
    .getByRole('table')
    .getByRole('button', { name: /^Open / })
    .first()
    .click({ timeout: 60_000 });
  await page.getByRole('button', { name: 'Unlock now' }).click();
  const dialog = page.getByRole('dialog', { name: 'Unlock Halima' });
  await dialog
    .getByLabel('Reason (saved in the activity log)')
    .fill('Confirmed by phone, she mistyped');
  await dialog.getByRole('button', { name: 'Unlock account' }).click();
  await expect(dialog).toBeHidden();
  expect(
    calls.find((c) => c.path === '/staff/member-action')?.body,
  ).toMatchObject({
    id: halima,
    action: 'unlock',
    reason: 'Confirmed by phone, she mistyped',
  });
});

for (const width of [360, 768, 1280])
  test(`active sessions tab lists every signed-in device at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    const calls = await fixture(page);
    await page.goto(url + '/?section=staff');
    await page
      .getByRole('tab', { name: 'Active sessions' })
      .click({ timeout: 60_000 });
    await expect(page.getByText('Safari on iPhone')).toBeVisible();
    await expect(page.getByText('Edge on Windows')).toBeVisible();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await mkdir(shots, { recursive: true });
    await page.screenshot({
      path: `${shots}/sessions-${width}.png`,
      fullPage: true,
    });
    if (width !== 1280) return;
    await page
      .getByRole('button', { name: /Sign out/ })
      .first()
      .click();
    const dialog = page.getByRole('dialog');
    await dialog
      .getByLabel(/Reason/)
      .fill('Lost laptop reported at the Ikeja desk');
    await dialog.getByRole('button', { name: 'Sign out device' }).click();
    await expect(dialog).toBeHidden();
    expect(
      calls.find((c) => c.path === '/staff/member-action')?.body,
    ).toMatchObject({ action: 'sign-out' });
  });

const hubShots = 'docs/design/admin-staff-hubs';
async function openMember(page: Page) {
  await page.goto(url + '/?section=staff');
  await page
    .getByRole('table')
    .getByRole('button', { name: /^Open / })
    .first()
    .click({ timeout: 60_000 });
}

for (const width of [360, 768, 1280])
  test(`hubs card and edit dialog at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 960 });
    const calls = await fixture(page);
    await openMember(page);
    await expect(page.getByRole('list', { name: 'Hubs' })).toContainText(
      'Ikeja hub',
    );
    await expect(page.getByText(/Ikeja hub · Two-step on/)).toHaveCount(0);
    await mkdir(hubShots, { recursive: true });
    await page.getByRole('button', { name: 'Edit hubs' }).click();
    const dialog = page.getByRole('dialog', { name: 'Hubs for Halima' });
    await expect(
      dialog.getByRole('checkbox', { name: 'Ikeja hub' }),
    ).toBeChecked();
    await dialog.getByRole('checkbox', { name: 'Lekki hub' }).check();
    await dialog
      .getByLabel('Reason (saved in the activity log)')
      .fill('Covering the Lekki desk from Monday');
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await page.screenshot({ path: `${hubShots}/edit-hubs-${width}.png` });
    await dialog.getByRole('button', { name: 'Save hubs' }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByText(/has been signed out/)).toBeVisible();
    expect(
      calls.find((c) => c.path === '/staff/member-hubs')?.body,
    ).toMatchObject({
      id: halima,
      locationIds: [ikeja, lekki],
      reason: 'Covering the Lekki desk from Monday',
    });
  });

for (const width of [360, 768, 1280])
  test(`invite form offers hub chips at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 960 });
    await fixture(page);
    await page.goto(url + '/?section=staff');
    await page
      .getByRole('button', { name: 'Invite staff' })
      .click({ timeout: 60_000 });
    const dialog = page.getByRole('dialog');
    await expect(
      dialog.getByRole('checkbox', { name: 'Lekki hub' }),
    ).toBeVisible();
    await dialog.getByRole('checkbox', { name: 'Lekki hub' }).check();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await mkdir(hubShots, { recursive: true });
    await page.screenshot({ path: `${hubShots}/invite-${width}.png` });
  });
