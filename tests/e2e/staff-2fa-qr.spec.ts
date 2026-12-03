import { expect, test } from '@playwright/test';
import { mkdir } from 'node:fs/promises';

// Staff authenticator setup shows a QR code to scan, with the setup key kept
// as a fallback (owner request, 2026-12-02). Synthetic responses only.
const url = process.env.STAFF_BROWSER_URL ?? 'http://localhost:3301';
const id = '12345678-1234-4234-8234-123456789012';
const secret = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';

test('staff 2FA setup shows a QR code and the setup key', async ({ page }) => {
  await page.route(/http:\/\/localhost:(4000|4400)\//, async (route) => {
    const path = new URL(route.request().url()).pathname;
    let body: unknown = { items: [], nextCursor: null };
    if (path === '/auth/staff/refresh')
      body = {
        accessToken: 'x'.repeat(43),
        expiresInSeconds: 900,
        user: {
          id,
          name: 'Synthetic staff',
          role: 'admin',
          status: 'active',
          email: 'staff@example.test',
          emailVerified: true,
          phone: null,
          phoneVerified: false,
          twoFactorEnabled: false,
        },
      };
    else if (path === '/staff/me')
      body = {
        name: 'Synthetic staff',
        roleName: 'Admin',
        permissions: ['dashboard.view'],
      };
    else if (path === '/staff/activity')
      body = { id, message: 'Activity recorded.' };
    else if (path === '/staff/preferences')
      body = { compactTables: false, reduceMotion: false };
    else if (path === '/staff/notifications')
      body = {
        items: [],
        nextCursor: null,
        unreadCount: 0,
        serverTime: new Date().toISOString(),
        emailMode: 'preview',
      };
    else if (path === '/auth/security')
      body = { enabled: false, mandatory: false, recoveryCodesRemaining: 0 };
    else if (path === '/auth/security/start')
      body = { id, expiresAt: new Date(Date.now() + 300000).toISOString() };
    else if (path === '/auth/security/email')
      body = {
        verified: true,
        secret,
        uri: `otpauth://totp/GiddyDeal%3Astaff%40example.test?secret=${secret}&issuer=GiddyDeal&algorithm=SHA1&digits=6&period=30`,
      };
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(body),
    });
  });
  await page.goto(url + '/?section=profile');
  await page.getByLabel('Open account menu').click({ timeout: 60_000 });
  await page
    .getByRole('button', { name: 'Account security', exact: true })
    .click();
  await page
    .getByRole('button', { name: 'Enable two-factor authentication' })
    .click();
  const setup = page.getByRole('dialog', { name: 'Protect your account' });
  await setup
    .getByLabel('Current password', { exact: true })
    .fill('Synthetic password 1');
  await setup.getByRole('button', { name: 'Continue securely' }).click();
  await setup.getByLabel('Email security code', { exact: true }).fill('123456');
  await setup.getByRole('button', { name: 'Continue securely' }).click();
  const qr = setup.getByRole('img', {
    name: 'Scan with your authenticator app',
  });
  await expect(qr).toBeVisible();
  expect(await qr.getAttribute('src')).toMatch(/^data:image\/png;base64,/);
  await expect(setup.getByText(secret)).toBeVisible();
  await expect(
    setup.getByText(/by scanning this code or entering the setup key/),
  ).toBeVisible();
  await mkdir('docs/screenshots', { recursive: true });
  await page.setViewportSize({ width: 1280, height: 960 });
  await page.screenshot({ path: 'docs/screenshots/staff-2fa-qr-1280.png' });
});
