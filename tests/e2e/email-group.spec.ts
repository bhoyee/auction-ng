import { test, expect, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import {
  groupCampaignRowSchema,
  groupCountInputSchema,
  groupDecisionSchema,
  groupDraftSchema,
  groupPreviewInputSchema,
  groupSubmitSchema,
  renderBuyerEmail,
  type GroupCampaign,
} from '../../packages/shared/src/index';

// Email a group (owner brief, 2026-12-01) against synthetic staff responses.
const staffUrl = process.env.STAFF_BROWSER_URL ?? 'http://localhost:3301';
const brand = JSON.parse(
  readFileSync('apps/api/src/email/brand.generated.json', 'utf8'),
) as {
  colors: Parameters<typeof renderBuyerEmail>[1]['colors'];
  radius: Parameters<typeof renderBuyerEmail>[1]['radius'];
  logo: { contentType: string; base64: string };
};
const theme = {
  colors: brand.colors,
  radius: brand.radius,
  logoSrc: `data:${brand.logo.contentType};base64,${brand.logo.base64}`,
};
const ikeja = randomUUID();
const phones = randomUUID();
const campaignId = randomUUID();
const ago = (days: number) =>
  new Date(Date.now() - days * 86_400_000).toISOString();

function campaign(over: Partial<GroupCampaign> = {}): GroupCampaign {
  return {
    id: campaignId,
    subject: '200+ phones go live tonight at 8pm',
    kind: 'news',
    status: 'waiting_approval',
    recipientCount: 1166,
    scheduledFor: new Date(Date.now() + 3_600_000).toISOString(),
    finishedAt: null,
    createdAt: ago(0),
    createdBy: 'Olumide Sanni',
    sent: 0,
    delivered: 0,
    opened: 0,
    clicked: 0,
    bounced: 0,
    message: 'Over **200 phones** go live tonight.',
    lotIds: [],
    lots: [],
    button: { label: 'See tonight’s phones', path: '/search?q=phones' },
    filters: { segments: ['reseller'], locationId: ikeja },
    excluded: { noNews: 26, suspended: 9, notReachable: 3 },
    revision: 3,
    createdById: randomUUID(),
    approvedBy: null,
    approvedAt: null,
    approvalNote: null,
    startedAt: null,
    canDecide: true,
    ...over,
  };
}

async function open(page: Page, permissions: string[], path: string) {
  const state = {
    counts: [] as unknown[],
    drafts: [] as unknown[],
    submits: [] as unknown[],
    decisions: [] as unknown[],
    searches: [] as string[],
    recipientSearches: [] as string[],
  };
  await page.route(/http:\/\/localhost:(4000|4400)\//, async (route) => {
    const url = new URL(route.request().url());
    const p = url.pathname;
    const method = route.request().method();
    let body: unknown = { items: [], nextCursor: null };
    if (p === '/auth/refresh' || p === '/auth/staff/refresh')
      body = {
        accessToken: 'x'.repeat(43),
        expiresInSeconds: 900,
        user: {
          id: randomUUID(),
          name: 'Olumide Sanni',
          role: 'admin',
          status: 'active',
          email: 'olumide@example.test',
          emailVerified: true,
          phone: null,
          phoneVerified: false,
          twoFactorEnabled: false,
        },
      };
    else if (p === '/staff/me')
      body = { name: 'Olumide Sanni', roleName: 'Admin', permissions };
    else if (p === '/staff/preferences')
      body = { compactTables: false, reduceMotion: false };
    else if (p === '/staff/notifications')
      body = { items: [], nextCursor: null, unreadCount: 0 };
    else if (p === '/staff/activity')
      body = { id: randomUUID(), message: 'Recorded' };
    else if (p === '/admin/lot-setup/options')
      body = {
        categories: [
          {
            id: phones,
            parentId: null,
            name: 'Phones',
            path: 'Phones',
            runTimeMinutes: null,
            minStartPriceKobo: null,
            minPhotos: null,
            conditions: [],
            fields: [],
          },
        ],
        locations: [
          {
            id: ikeja,
            name: 'Ikeja hub',
            code: 'IKJ',
            binRequiredToPublish: false,
            bins: [],
          },
        ],
        brands: [],
        suppliers: [],
      };
    else if (p === '/admin/email-groups/count') {
      const input = groupCountInputSchema.parse(route.request().postDataJSON());
      state.counts.push(input);
      const any = Object.keys(input.filters).length > 0;
      body = {
        matches: any ? 1204 : 28412,
        recipients: any ? (input.kind === 'news' ? 1166 : 1192) : 27000,
        excluded: {
          noNews: input.kind === 'news' ? 26 : 0,
          suspended: 9,
          notReachable: 3,
        },
        approvalOver: 500,
      };
    } else if (p === '/admin/email-groups/preview') {
      const input = groupPreviewInputSchema.parse(
        route.request().postDataJSON(),
      );
      body = {
        subject: input.subject,
        html: renderBuyerEmail(
          {
            kind: input.kind,
            subject: input.subject,
            firstName: 'Kelechi',
            message: input.message.replaceAll('{{firstName}}', 'Kelechi'),
            ...(input.button
              ? {
                  button: {
                    label: input.button.label,
                    url: 'https://giddydeal.ng' + input.button.path,
                  },
                }
              : {}),
            ...(input.kind === 'news'
              ? { unsubscribeUrl: 'https://giddydeal.ng/unsubscribe' }
              : {}),
            companyAddress: 'GiddyDeal Ltd · 14 Oba Akran Avenue, Ikeja, Lagos',
          },
          theme,
        ).HTML,
      };
    } else if (p === '/admin/buyers/email-templates' && method === 'GET')
      body = {
        items: [
          {
            id: randomUUID(),
            name: 'New phones tonight',
            subject: 'Phones go live tonight',
            body: 'Over **200 phones** go live tonight.',
            revision: 1,
            updatedAt: ago(1),
            updatedBy: 'Olumide Sanni',
            forGroups: true,
            kind: 'news',
          },
        ],
      };
    else if (p === '/admin/email-groups/saved' && method === 'GET')
      body = { items: [] };
    else if (p === '/admin/email-groups/campaigns' && method === 'POST') {
      state.drafts.push(groupDraftSchema.parse(route.request().postDataJSON()));
      body = { id: campaignId, revision: 1, message: 'Draft saved.' };
    } else if (p === '/admin/email-groups/campaigns' && method === 'GET') {
      const q = url.searchParams.get('q') ?? '';
      if (q) state.searches.push(q);
      body = {
        items: [
          {
            ...campaign({
              id: randomUUID(),
              subject: 'New Lekki pickup hours',
              kind: 'service',
              status: 'sent',
              recipientCount: 3410,
              finishedAt: ago(2),
              sent: 3410,
              delivered: 3388,
              opened: 1965,
              clicked: 0,
            }),
          },
        ].map((c) =>
          Object.fromEntries(
            Object.keys(groupCampaignRowSchema.shape).map((k) => [
              k,
              c[k as keyof typeof c],
            ]),
          ),
        ),
        nextCursor: q ? null : 'page-2',
      };
      if (q && !'new lekki pickup hours'.includes(q.toLowerCase()))
        body = { items: [], nextCursor: null };
    } else if (p === '/admin/email-groups/campaigns/submit') {
      state.submits.push(
        groupSubmitSchema.parse(route.request().postDataJSON()),
      );
      body = {
        id: campaignId,
        revision: 2,
        message:
          'This goes to 1,166 buyers, so an admin must approve it before it sends.',
      };
    } else if (p === '/admin/email-groups/campaigns/decide') {
      state.decisions.push(
        groupDecisionSchema.parse(route.request().postDataJSON()),
      );
      body = { id: campaignId, revision: 4, message: 'Approved.' };
    } else if (p === `/admin/email-groups/campaigns/${campaignId}`)
      body = campaign();
    else if (p.endsWith('/recipients')) {
      const q = url.searchParams.get('q') ?? '';
      if (q) state.recipientSearches.push(q);
      const everyone = [
        {
          id: randomUUID(),
          name: 'Kelechi Uba',
          buyerNumber: 'B-10021',
          status: 'delivered',
        },
        {
          id: randomUUID(),
          name: 'Aisha Lawal',
          buyerNumber: 'B-10022',
          status: 'opened',
        },
      ];
      body = {
        items: everyone.filter(
          (r) => !q || r.name.toLowerCase().includes(q.toLowerCase()),
        ),
        nextCursor: null,
      };
    } else if (p === '/admin/buyers/overview')
      body = {
        registered: 28412,
        newThisMonth: 612,
        activeBidders30d: 4918,
        resellers: 386,
        resellerWins: 10,
        repeatPercent: 61,
        suspended: 41,
      };
    else if (p === '/admin/buyers/preferences') body = { hidden: [] };
    else if (p === '/admin/buyers')
      body = {
        items: [],
        counts: {
          all: 0,
          active: 0,
          resellers: 0,
          new: 0,
          not_verified: 0,
          flagged: 0,
          suspended: 0,
        },
        nextCursor: null,
        statsReady: true,
      };
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(body),
    });
  });
  await page.goto(staffUrl + path);
  return state;
}

test.setTimeout(120_000);

test('builds a group, writes a news email and sends it for approval', async ({
  page,
}, testInfo) => {
  const state = await open(
    page,
    ['dashboard.view', 'buyers.read', 'buyers.email_group', 'setup.read'],
    '/buyers',
  );
  await page.getByRole('button', { name: 'Email a group' }).click({
    timeout: 60_000,
  });
  await expect(
    page.getByRole('heading', { name: 'Email a group of buyers' }),
  ).toBeVisible();
  await page.getByText('+ Add filter').click();
  await page.getByLabel('Segment').selectOption('reseller');
  await page.getByLabel('Usual hub').selectOption({ label: 'Ikeja hub' });
  await expect(page.getByText('Segment is')).toBeVisible();
  await page.getByText('News and offers', { exact: true }).click();
  await expect(page.getByText('1,166 buyers')).toBeVisible();
  await expect(
    page.getByText(/26 said no to news and offers · 9 suspended · 3 emails/),
  ).toBeVisible();
  await page.getByLabel('Subject').fill('200+ phones go live tonight at 8pm');
  await page
    .locator('#lv-group-message')
    .fill('Over **200 phones** go live tonight at 8pm, {{firstName}}.');
  await page.getByRole('button', { name: '+ Button' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add a button' });
  await dialog.getByLabel('Button text').fill('See tonight’s phones');
  await dialog.getByLabel('Page on the buyer site').fill('/search?q=phones');
  await dialog.getByRole('button', { name: 'Add button' }).click();
  const frame = page.frameLocator('iframe[title="Group email preview"]');
  await expect(frame.getByText('See tonight’s phones')).toBeVisible();
  await expect(frame.getByText('Hi Kelechi,')).toBeVisible();
  await expect(frame.getByText(/unsubscribe/i)).toBeVisible();
  await expect(page.getByText(/so an admin must approve it/)).toBeVisible();
  // Quiet hours are refused before anything is sent.
  await page.getByRole('button', { name: 'Schedule', exact: true }).click();
  await page.getByLabel('Time (Lagos)').fill('22:30');
  await expect(
    page.getByText('Pick a time between 7am and 9pm.'),
  ).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Send for approval' }),
  ).toBeDisabled();
  await page.getByRole('button', { name: 'Send now' }).click();
  for (const width of [360, 768, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await expect
      .poll(() =>
        page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth,
        ),
      )
      .toBe(true);
    await page.screenshot({
      path: testInfo.outputPath(`group-${width}.png`),
      fullPage: true,
    });
  }
  await mkdir('docs/screenshots', { recursive: true });
  await page.setViewportSize({ width: 1440, height: 1400 });
  await page.screenshot({
    path: 'docs/screenshots/admin-email-group-1440.png',
    fullPage: true,
  });
  await page.getByRole('button', { name: 'Send for approval' }).click();
  await expect(page).toHaveURL(
    new RegExp(`/buyers/email-group/${campaignId}$`),
  );
  expect(state.drafts[0]).toMatchObject({
    kind: 'news',
    filters: { segments: ['reseller'], locationId: ikeja },
    button: { label: 'See tonight’s phones', path: '/search?q=phones' },
  });
  expect(state.submits[0]).toEqual({ id: campaignId, expectedRevision: 1 });
});

test('another admin approves from the report page', async ({ page }) => {
  const state = await open(
    page,
    [
      'dashboard.view',
      'buyers.read',
      'buyers.email_group',
      'buyers.email_approve',
    ],
    `/buyers/email-group/${campaignId}`,
  );
  await expect(page.getByText('Waiting for your approval')).toBeVisible({
    timeout: 60_000,
  });
  await expect(
    page.getByText(/Olumide Sanni wants to send this to 1,166/),
  ).toBeVisible();
  const approve = page.getByRole('button', { name: 'Approve and send' });
  await expect(approve).toBeDisabled();
  await page.getByLabel('Note').fill('Checked the wording');
  await approve.click();
  await expect.poll(() => state.decisions.length).toBe(1);
  expect(state.decisions[0]).toMatchObject({
    id: campaignId,
    decision: 'approve',
    note: 'Checked the wording',
    expectedRevision: 3,
  });
});

test('hides Email a group without the permission', async ({ page }) => {
  await open(page, ['dashboard.view', 'buyers.read'], '/buyers');
  await expect(
    page.getByRole('heading', { name: 'Buyers', exact: true }).last(),
  ).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole('button', { name: 'Email a group' })).toHaveCount(
    0,
  );
});

test('searches recent group emails and who a send went to', async ({
  page,
}) => {
  const state = await open(
    page,
    ['dashboard.view', 'buyers.read', 'buyers.email_group'],
    '/buyers/email-group',
  );
  await expect(page.getByText('New Lekki pickup hours')).toBeVisible({
    timeout: 60_000,
  });
  // More than one page: Next is offered.
  await expect(
    page.getByRole('navigation', { name: 'Recent group email pages' }),
  ).toBeVisible();
  await page.getByLabel('Search group emails').fill('black friday');
  await expect.poll(() => state.searches.at(-1)).toBe('black friday');
  await expect(
    page.getByText('No group emails match that search.'),
  ).toBeVisible();
  await page.getByLabel('Search group emails').fill('lekki');
  await expect(page.getByText('New Lekki pickup hours')).toBeVisible();

  await page.goto(staffUrl + `/buyers/email-group/${campaignId}`);
  await expect(page.getByText('Kelechi Uba')).toBeVisible({ timeout: 60_000 });
  await page.getByLabel('Search who it went to').fill('aisha');
  await expect.poll(() => state.recipientSearches.at(-1)).toBe('aisha');
  await expect(page.getByText('Kelechi Uba')).toBeHidden();
  await expect(page.getByText('Aisha Lawal')).toBeVisible();
});

test('starts a group email from a saved template', async ({ page }) => {
  await open(
    page,
    ['dashboard.view', 'buyers.read', 'buyers.email_group'],
    '/buyers/email-group',
  );
  await page.getByRole('button', { name: 'Templates' }).click({
    timeout: 60_000,
  });
  await page.getByRole('button', { name: /New phones tonight/ }).click();
  await expect(page.getByLabel('Subject')).toHaveValue(
    'Phones go live tonight',
  );
  await expect(page.locator('#lv-group-message')).toHaveValue(
    'Over **200 phones** go live tonight.',
  );
  await expect(
    page.getByRole('radio', { name: /News and offers/ }),
  ).toBeChecked();
  // Saving templates needs email.templates.
  await expect(page.getByText('Save as a template')).toHaveCount(0);
});
