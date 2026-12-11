import { test, expect, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import {
  riskAccountActionSchema,
  riskFlagResolveSchema,
  riskRuleUpdateSchema,
  RISK_RULE_INFO,
  RISK_RULE_KEYS,
  riskRuleParams,
  type RiskRule,
} from '../../packages/shared/src/index';

// Fraud and risk page (owner decisions 2026-11-30) against synthetic staff
// responses only.
const staffUrl = process.env.STAFF_BROWSER_URL ?? 'http://localhost:3301';
const now = new Date().toISOString();
const buyer = {
  id: randomUUID(),
  name: 'Chinedu Eze',
  email: 'ch***@example.test',
  status: 'active',
  updatedAt: now,
};

async function open(page: Page) {
  const flag = {
    id: randomUUID(),
    buyer,
    ruleKey: 'money_in_out',
    severity: 'high',
    status: 'open',
    autoAction: 'held',
    related: [],
    evidence: [
      { label: 'Unspent top-up money', value: '₦100,000' },
      { label: 'Topped up (last 30 days)', value: '₦100,000' },
      { label: 'Items bought since the top-up', value: '₦0' },
      { label: 'This withdrawal', value: '₦100,000' },
    ],
    withdrawalId: randomUUID(),
    createdAt: now,
    resolvedAt: null,
    resolvedBy: null,
    note: null,
  };
  const low = {
    ...flag,
    id: randomUUID(),
    ruleKey: 'money_in_out',
    severity: 'low',
    autoAction: 'none',
    buyer: { ...buyer, id: randomUUID(), name: 'Funmi Adebayo' },
  };
  const state = {
    flags: [flag, low],
    resolved: [] as unknown[],
    actions: [] as unknown[],
    rules: RISK_RULE_KEYS.map((key): RiskRule => ({
      key,
      enabled: true,
      severity:
        key.startsWith('bid') || key.startsWith('refund')
          ? 'low'
          : key === 'many_accounts_device'
            ? 'medium'
            : 'high',
      action:
        key === 'account_takeover' || key === 'money_in_out'
          ? 'hold_withdrawals'
          : key === 'linked_suspended'
            ? 'suspend'
            : 'flag',
      params: riskRuleParams(key, {}),
      revision: 1,
      updatedAt: now,
      updatedBy: null as string | null,
    })),
    saved: [] as unknown[],
    revoked: 0,
  };
  const strikeId = randomUUID();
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
      body = {
        name: 'Adaeze Okafor',
        roleName: 'Admin',
        permissions: [
          'dashboard.view',
          'buyers.read',
          'buyers.manage',
          'risk.read',
          'risk.manage',
          'risk.rules',
        ],
      };
    else if (path === '/staff/preferences')
      body = { compactTables: false, reduceMotion: false };
    else if (path === '/staff/notifications')
      body = { items: [], nextCursor: null, unreadCount: 0 };
    else if (path === '/staff/activity')
      body = { id: randomUUID(), message: 'Recorded' };
    else if (path === '/admin/risk/counts')
      body = {
        openFlags: state.flags.length,
        openHigh: state.flags.filter(
          (f) => (f as { severity: string }).severity === 'high',
        ).length,
        watched: state.actions.length ? 1 : 0,
        suspended: 0,
        held: 1,
      };
    else if (path === '/admin/risk/flags') {
      const q = (url.searchParams.get('q') ?? '').toLowerCase();
      const list =
        url.searchParams.get('status') === 'dismissed'
          ? state.resolved
          : state.flags;
      body = {
        items: list.filter(
          (f) =>
            !q ||
            (f as { buyer: { name: string } }).buyer.name
              .toLowerCase()
              .includes(q),
        ),
        nextCursor: null,
      };
    } else if (path === '/admin/risk/flags/resolve') {
      const input = riskFlagResolveSchema.parse(route.request().postDataJSON());
      const found = state.flags.find(
        (f) => (f as { id: string }).id === input.id,
      );
      state.flags = state.flags.filter((f) => f !== found);
      if (found)
        state.resolved.push({
          ...found,
          status: input.decision,
          resolvedAt: new Date().toISOString(),
          resolvedBy: 'Adaeze Okafor',
          note: input.note,
        });
      body = { id: input.id, message: 'Flag dismissed.' };
    } else if (path === '/admin/risk/accounts/action') {
      const input = riskAccountActionSchema.parse(
        route.request().postDataJSON(),
      );
      state.actions.push(input);
      body = { id: input.userId, message: 'Account added to Watched.' };
    } else if (path === '/admin/risk/accounts')
      body = {
        items:
          url.searchParams.get('view') === 'held'
            ? [
                {
                  buyer,
                  watchedAt: null,
                  watchedBy: null,
                  watchNote: null,
                  withdrawalsHeldAt: now,
                  withdrawalsHeldReason: 'Account takeover pattern',
                  suspendedByRule: null,
                  activeStrikes: 0,
                  openFlags: 1,
                  lastFlagAt: now,
                },
              ]
            : [],
        nextCursor: null,
      };
    else if (path.startsWith('/admin/risk/accounts/'))
      body = {
        buyer,
        watchedAt: state.actions.some(
          (a) => (a as { operation: string }).operation === 'watch',
        )
          ? now
          : null,
        watchedBy: null,
        watchNote: null,
        withdrawalsHeldAt: now,
        withdrawalsHeldReason: 'Account takeover pattern',
        suspendedByRule: null,
        activeStrikes: 0,
        openFlags: 1,
        lastFlagAt: now,
        linked: [
          {
            id: randomUUID(),
            name: 'Tunde Bakare',
            email: 'tu***@example.test',
            status: 'active',
          },
          {
            id: randomUUID(),
            name: 'Ngozi Obi',
            email: 'ng***@example.test',
            status: 'suspended',
          },
        ],
        flags: Array.from({ length: 8 }, (_, i) => ({
          ...flag,
          id: randomUUID(),
          severity: i % 3 === 0 ? 'high' : i % 3 === 1 ? 'medium' : 'low',
        })),
        strikes: [],
      };
    else if (path === '/admin/risk/strikes/revoke') {
      state.revoked += 1;
      body = { id: randomUUID(), message: 'Strike revoked.' };
    } else if (path === '/admin/risk/strikes')
      body = {
        items: [
          {
            id: strikeId,
            buyer: { id: buyer.id, name: buyer.name, email: buyer.email },
            reason: 'Abusive messages to pickup staff',
            issuedBy: 'Adaeze Okafor',
            createdAt: now,
            revokedAt: state.revoked ? now : null,
          },
        ],
        nextCursor: null,
      };
    else if (path === '/admin/risk/rules' && route.request().method() === 'GET')
      body = { items: state.rules };
    else if (path === '/admin/risk/rules') {
      const input = riskRuleUpdateSchema.parse(route.request().postDataJSON());
      state.saved.push(input);
      state.rules = state.rules.map((r) =>
        r.key === input.key
          ? {
              ...r,
              enabled: input.enabled,
              severity: input.severity,
              action: input.action,
              params: input.params,
              revision: r.revision + 1,
              updatedBy: 'Adaeze Okafor',
            }
          : r,
      );
      body = { id: input.idempotencyKey, message: 'Rule saved.' };
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(body),
    });
  });
  await page.goto(staffUrl + '/?section=fraud');
  await expect(
    page.getByRole('heading', { name: 'Fraud and risk', exact: true }).last(),
  ).toBeVisible({ timeout: 60_000 });
  return state;
}

test.setTimeout(120_000);

test('reviews a held withdrawal flag: evidence, watch and dismiss, with screenshots', async ({
  page,
}, testInfo) => {
  const state = await open(page);
  await expect(page.locator('#overview-count-fraud-and-risk b')).toHaveText(
    '1',
  );
  const row = page.getByRole('button', { name: /Money in and out/ }).first();
  await expect(row).toContainText('Withdrawal held');
  for (const width of [360, 768, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await page.screenshot({
      path: testInfo.outputPath(`flags-${width}.png`),
      fullPage: true,
    });
  }
  await mkdir('docs/design/fraud-risk', { recursive: true });
  await page.setViewportSize({ width: 360, height: 800 });
  await page.screenshot({ path: 'docs/design/fraud-risk/flags-360.png' });
  await row.click();
  const sheet = page.getByRole('dialog', {
    name: 'Money in and out without buying',
  });
  await expect(sheet.getByText('This withdrawal')).toBeVisible();
  await expect(sheet.getByText('₦100,000').first()).toBeVisible();
  // The account is already held: offer release, never a second hold.
  await expect(
    sheet.getByRole('button', { name: 'Release withdrawal hold' }),
  ).toBeVisible();
  await expect(
    sheet.getByRole('button', { name: 'Hold withdrawals' }),
  ).toHaveCount(0);
  await expect(sheet.getByText('On hold', { exact: true })).toBeVisible();
  // No white buttons in the pop-up (owner, 2026-12-03).
  await expect(sheet.locator('.agn-button--secondary')).toHaveCount(0);
  await page.screenshot({ path: 'docs/design/fraud-risk/flag-sheet-360.png' });
  for (const width of [768, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await page.screenshot({
      path: `docs/design/fraud-risk/flag-sheet-${width}.png`,
    });
  }
  await page.setViewportSize({ width: 360, height: 800 });

  await sheet.getByRole('button', { name: 'Watch account' }).click();
  const confirm = sheet.getByRole('button', { name: 'Watch account' });
  await expect(confirm).toBeDisabled();
  await sheet.getByLabel(/Why\?/).fill('Watching after held withdrawal');
  await confirm.click();
  await expect(page.getByText('Account added to Watched.')).toBeVisible();
  expect(state.actions).toHaveLength(1);

  await page
    .getByRole('button', { name: /Money in and out/ })
    .first()
    .click();
  // Now watched: the pop-up offers to stop, not to watch again.
  await expect(
    sheet.getByRole('button', { name: 'Stop watching' }),
  ).toBeVisible();
  await expect(
    sheet.getByRole('button', { name: 'Watch account' }),
  ).toHaveCount(0);
  await sheet.getByRole('button', { name: 'Dismiss as false alarm' }).click();
  await sheet.getByLabel(/Why\?/).fill('Buyer changed their mind');
  await sheet.getByRole('button', { name: 'Dismiss flag' }).click();
  await expect(page.getByText('Flag dismissed.')).toBeVisible();
  expect(state.resolved).toHaveLength(1);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.screenshot({ path: 'docs/design/fraud-risk/flags-1280.png' });
});

test('lists held accounts and saves a rule change with a reason', async ({
  page,
}) => {
  const state = await open(page);
  await page.getByRole('button', { name: /Withdrawals held/ }).click();
  await expect(page.getByText(/Withdrawals held since/)).toBeVisible();
  await page.getByRole('button', { name: /Chinedu Eze/ }).click();
  const account = page.getByRole('dialog', { name: 'Buyer risk' });
  await expect(
    account.getByRole('button', { name: 'Release withdrawal hold' }),
  ).toBeVisible();
  await expect(account.locator('.agn-button--secondary')).toHaveCount(0);
  // Long lists scroll inside the pop-up instead of stretching it.
  const flagsList = account.getByRole('list', { name: 'Flags' });
  await expect(flagsList.getByRole('listitem')).toHaveCount(8);
  expect(await flagsList.evaluate((el) => getComputedStyle(el).overflowY)).toBe(
    'auto',
  );
  for (const width of [360, 768, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await page.screenshot({
      path: `docs/design/fraud-risk/buyer-risk-${width}.png`,
    });
  }
  await account.getByRole('button', { name: 'Close dialog' }).click();

  await page.getByRole('button', { name: 'Rules', exact: true }).click();
  const card = page.locator('.lv-risk-rule', {
    hasText: RISK_RULE_INFO.money_in_out.label,
  });
  await card.getByLabel(/Top-up counts as unspent for/).fill('7');
  await card
    .getByLabel('Why are you changing this rule?')
    .fill('Tuning after first week');
  await card.getByRole('button', { name: 'Save rule' }).click();
  await expect(
    page.getByText('Money in and out without buying saved.'),
  ).toBeVisible();
  expect(state.saved).toHaveLength(1);
  await expect(card.getByText(/Last changed by Adaeze Okafor/)).toBeVisible();
  await page.setViewportSize({ width: 768, height: 1000 });
  await page.screenshot({
    path: 'docs/design/fraud-risk/rules-768.png',
    fullPage: true,
  });
});

test('revokes a strike with a reason', async ({ page }) => {
  const state = await open(page);
  await page.getByRole('button', { name: 'Strikes', exact: true }).click();
  await expect(
    page.getByText('Abusive messages to pickup staff'),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Revoke strike' }).click();
  await page.getByLabel(/Why\?/).fill('Issued to the wrong buyer');
  await page.getByRole('button', { name: 'Revoke strike' }).click();
  await expect(page.getByText('Strike revoked.')).toBeVisible();
  expect(state.revoked).toBe(1);
});

test('searches buyers live on the Flags tab', async ({ page }) => {
  await open(page);
  const rows = page.getByRole('button', { name: /Money in and out/ });
  await expect(rows).toHaveCount(2);
  await page.getByLabel('Search buyers').fill('funmi');
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText('Funmi Adebayo');
  await expect(page.getByText('Showing results for “funmi”.')).toBeVisible();
  await page.getByLabel('Search buyers').fill('nobody here');
  await expect(
    page.getByText('No flags for buyers matching “nobody here”.'),
  ).toBeVisible();
});
