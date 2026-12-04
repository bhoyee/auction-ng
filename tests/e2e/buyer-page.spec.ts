import { test, expect, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import {
  buyerDetailSchema,
  buyerNoteInputSchema,
  buyerTabPageSchemas,
  staffBuyerActionSchema,
  buyerEmailDraftSchema,
  buyerEmailSendSchema,
  emailTemplateSaveSchema,
  renderBuyerEmail,
  type BuyerDetail,
} from '../../packages/shared/src/index';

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

// Buyer page (owner decisions 2026-12-01) against synthetic staff
// responses only.
const staffUrl = process.env.STAFF_BROWSER_URL ?? 'http://localhost:3301';
const id = randomUUID();
const bisi = randomUUID();
const now = Date.now();
const ago = (ms: number) => new Date(now - ms).toISOString();
const DAY = 86_400_000;

const buyer: BuyerDetail = buyerDetailSchema.parse({
  id,
  buyerNumber: 'B-11502',
  name: 'Chiamaka Obi',
  initials: 'CO',
  status: 'active',
  suspendedUntil: null,
  walletFrozen: false,
  segment: 'regular',
  verified: { bvn: true, phone: true, email: true },
  phone: '0803 ••• 4417',
  email: 'chiamaka.o@•••.com',
  emailStatus: 'ok',
  newsAndOffers: true,
  bvn: '*******3381',
  topUpAccount: { bank: 'Wema Bank', number: '81•••2275' },
  usualHub: 'Ikeja hub',
  device: 'Mobile app',
  joinedAt: '2026-05-14T10:00:00.000Z',
  lastActiveAt: ago(3_600_000),
  updatedAt: '2026-11-30T10:00:00.000Z',
  activeStrikes: 0,
  cards: {
    walletAvailableKobo: 1_465_000,
    walletHeldKobo: 0,
    lotsWon: 64,
    lotsBidOn: 211,
    totalSpentKobo: 131_000_000,
    firstWinAt: '2026-05-20T10:00:00.000Z',
    averageWinKobo: 1_790_000,
    pickupsDue: 40,
    pickupsOnTime: 39,
  },
  counts: {
    bids: 211,
    invoices: 41,
    pickups: 40,
    tickets: 3,
    strikes: 0,
    emails: 12,
    notes: 1,
  },
  statsUpdatedAt: ago(60_000),
});
const months = [
  '2026-07',
  '2026-08',
  '2026-09',
  '2026-10',
  '2026-11',
  '2026-12',
];
const spend = [
  14_200_000, 21_800_000, 26_500_000, 30_100_000, 33_600_000, 4_000_000,
];
const invoices = [
  ['INV-88213', 4, 3_136_638, 'paid', 'booked', 1],
  ['INV-87940', 2, 1_874_550, 'paid', 'collected', 7],
  ['INV-87512', 1, 1_182_000, 'paid', 'collected', 14],
  ['INV-87203', 3, 4_210_875, 'paid', 'collected', 21],
  ['INV-86870', 2, 998_713, 'paid', 'collected', 28],
] as const;
const records = {
  invoices: {
    items: invoices.map(([number, lots, total, status, pickup, days]) => ({
      id: randomUUID(),
      number,
      lots,
      totalKobo: total,
      status,
      pickup,
      createdAt: ago(days * DAY),
    })),
    nextCursor: 'more',
  },
  wallet: {
    items: [
      ['debit', 'LE-5582910', -3_136_638, 0, 0.1],
      ['release', 'LE-5579004', 2_000_000, -2_000_000, 0.2],
      ['topup', 'PSK-7Y1Z55', 4_000_000, 0, 0.3],
      ['debit', 'LE-5410822', -1_874_550, 0, 7],
      ['topup', 'PSK-7X8Q12', 2_000_000, 0, 8],
    ].map(([type, reference, available, held, days]) => ({
      id: randomUUID(),
      createdAt: ago(Number(days) * DAY),
      type,
      reference,
      availableKobo: available,
      heldKobo: held,
    })),
    nextCursor: null,
  },
  notes: {
    items: [
      {
        id: randomUUID(),
        body: 'Prefers WhatsApp. Collects for her shop in Ikeja on Fridays.',
        author: 'Chika Nwosu',
        mentions: [],
        createdAt: ago(30 * DAY),
      },
    ],
    nextCursor: null,
  },
  tickets: {
    items: [
      {
        id: randomUUID(),
        number: 'T-1042',
        topic: 'condition',
        subject: 'Charger missing from INV-87940',
        status: 'open',
        assignee: 'Bisi Adeyemi',
        updatedAt: ago(DAY),
      },
    ],
    nextCursor: null,
  },
  strikes: { items: [], nextCursor: null },
  emails: {
    items: [
      {
        id: randomUUID(),
        createdAt: ago(DAY),
        subject: 'Your items are ready at Ikeja hub',
        kind: 'service',
        sentBy: 'Bisi Adeyemi',
        status: 'opened',
        isTest: false,
      },
    ],
    nextCursor: null,
  },
  bids: {
    items: [
      {
        lotId: randomUUID(),
        lotNumber: 'L-20391',
        title: 'Hisense 43" smart TV, open box',
        bids: 4,
        topBidKobo: 8_500_000,
        lastBidAt: ago(2 * DAY),
        result: 'won',
        hammerKobo: 8_500_000,
      },
    ],
    nextCursor: null,
  },
  pickups: { items: [], nextCursor: null },
  activity: { items: [], nextCursor: null },
};
for (const [tab, page] of Object.entries(records))
  buyerTabPageSchemas[tab as keyof typeof buyerTabPageSchemas].parse(page);

async function open(page: Page, permissions: string[], path = '') {
  const state = {
    actions: [] as unknown[],
    notes: [] as unknown[],
    reveals: 0,
    current: { ...buyer },
    sent: [] as { test: boolean; subject: string; link?: unknown }[],
    previews: 0,
    savedTemplates: [] as unknown[],
  };
  const invoiceId = randomUUID();
  const template = {
    id: randomUUID(),
    name: 'Ready for pickup',
    subject: 'Your items are ready at {{hub}}',
    body: 'Your items from invoice **{{invoiceNumber}}** are waiting at **{{hub}}**.',
    revision: 1,
    updatedAt: ago(DAY),
    updatedBy: 'Adaeze Okafor',
    forGroups: false,
    kind: 'service' as const,
  };
  await page.route(/http:\/\/localhost:(4000|4400)\//, async (route) => {
    const url = new URL(route.request().url());
    const p = url.pathname;
    const method = route.request().method();
    let body: unknown = { items: [], nextCursor: null };
    let status = 200;
    if (p === '/auth/refresh' || p === '/auth/staff/refresh')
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
    else if (p === '/staff/me')
      body = { name: 'Adaeze Okafor', roleName: 'Admin', permissions };
    else if (p === '/staff/preferences')
      body = { compactTables: false, reduceMotion: false };
    else if (p === '/staff/notifications')
      body = { items: [], nextCursor: null, unreadCount: 0 };
    else if (p === '/staff/activity')
      body = { id: randomUUID(), message: 'Recorded' };
    else if (p === '/admin/lot-setup/options')
      body = {
        categories: [],
        locations: [],
        conditions: [],
        brands: [],
        suppliers: [],
        bins: [],
      };
    else if (p === '/staff/buyer-action') {
      const input = staffBuyerActionSchema.parse(
        route.request().postDataJSON(),
      );
      state.actions.push(input);
      if (input.operation === 'suspend')
        state.current = {
          ...state.current,
          status: 'suspended',
          suspendedUntil: input.until ?? null,
        };
      if (input.operation === 'strike')
        state.current = {
          ...state.current,
          activeStrikes: state.current.activeStrikes + 1,
        };
      body = { id, message: 'Buyer account updated.' };
    } else if (p === '/admin/buyers/strike-reasons')
      body = {
        items: [
          { code: 'abusive_staff', label: 'Abusive to staff', archived: false },
          { code: 'fraud', label: 'Fraud suspicion', archived: false },
          { code: 'other', label: 'Other', archived: false },
        ],
      };
    else if (p === '/admin/buyers/email-templates' && method === 'GET')
      body = {
        items: [
          template,
          {
            ...template,
            id: randomUUID(),
            name: 'Bring your ID',
            subject: 'Bring your ID when you collect',
            body: 'Please bring a valid ID.',
          },
        ],
      };
    else if (p === '/admin/buyers/email-templates' && method === 'POST') {
      state.savedTemplates.push(
        emailTemplateSaveSchema.parse(route.request().postDataJSON()),
      );
      body = { id: randomUUID(), message: 'Template saved.' };
    } else if (p === `/admin/buyers/${id}/email-links`)
      body = {
        invoices: [{ id: invoiceId, label: 'Invoice INV-88213 · ₦31,366.38' }],
        lots: [],
      };
    else if (p === `/admin/buyers/${id}/emails/preview`) {
      const draft = buyerEmailDraftSchema.parse(route.request().postDataJSON());
      state.previews++;
      const linked = draft.link?.id === invoiceId;
      const fill = (t: string) =>
        linked
          ? t
              .replaceAll('{{hub}}', 'Ikeja hub')
              .replaceAll('{{invoiceNumber}}', 'INV-88213')
          : t;
      body = {
        subject: fill(draft.subject),
        html: renderBuyerEmail(
          {
            kind: 'service',
            subject: fill(draft.subject),
            firstName: 'Chiamaka',
            message: fill(draft.message),
            ...(linked
              ? {
                  button: {
                    label: 'View invoice INV-88213',
                    url: 'https://giddydeal.ng/invoices/1',
                  },
                }
              : {}),
            companyAddress: 'GiddyDeal Ltd · 14 Oba Akran Avenue, Ikeja, Lagos',
          },
          theme,
        ).HTML,
        missing: linked
          ? []
          : ['hub', 'invoiceNumber'].filter((m) =>
              (draft.subject + draft.message).includes(`{{${m}}}`),
            ),
        to: 'chiamaka.o@example.ng',
        reachable: true,
      };
    } else if (p === `/admin/buyers/${id}/emails` && method === 'POST') {
      const input = buyerEmailSendSchema.parse(route.request().postDataJSON());
      state.sent.push({
        test: input.test,
        subject: input.subject,
        link: input.link,
      });
      body = {
        id: randomUUID(),
        status: 'queued',
        message: input.test
          ? 'Test sent to your email.'
          : 'Email sent. A copy is on the Emails tab.',
      };
    } else if (p.startsWith(`/admin/buyers/${id}/emails/`))
      body = {
        id: p.split('/').at(-1),
        subject: 'Your items are ready at Ikeja hub',
        html: '<html><body><p>Your items are packed and waiting.</p></body></html>',
        kind: 'service',
        status: 'opened',
        sentBy: 'Bisi Adeyemi',
        createdAt: ago(DAY),
        deliveredAt: ago(DAY),
        openedAt: ago(DAY),
        clickedAt: null,
        bouncedAt: null,
      };
    else if (p === '/admin/buyers/mention-staff')
      body = { items: [{ id: bisi, name: 'Bisi Adeyemi' }] };
    else if (p === `/admin/buyers/${id}`) body = state.current;
    else if (p === `/admin/buyers/${id}/spend`)
      body = {
        months: months.map((month, i) => ({ month, totalKobo: spend[i] })),
      };
    else if (p === `/admin/buyers/${id}/reveal-phone`) {
      state.reveals++;
      body = { phone: '+2348031234417' };
    } else if (p === `/admin/buyers/${id}/notes` && method === 'POST') {
      state.notes.push(
        buyerNoteInputSchema.parse(route.request().postDataJSON()),
      );
      body = { id: randomUUID(), message: 'Note saved.' };
    } else if (p.startsWith(`/admin/buyers/${id}/records/`)) {
      const tab = p.split('/').at(-1) as keyof typeof records;
      body = records[tab] ?? { items: [], nextCursor: null };
    } else if (p.startsWith('/admin/buyers/')) status = 404;
    await route.fulfill({
      status,
      contentType: 'application/json',
      body: JSON.stringify(body),
    });
  });
  await page.goto(
    path.startsWith('/?') ? staffUrl + path : `${staffUrl}/buyers/${id}${path}`,
  );
  if (!path.startsWith('/?'))
    await expect(
      page.getByRole('heading', { name: 'Chiamaka Obi', level: 1 }),
    ).toBeVisible({ timeout: 60_000 });
  return state;
}

test.setTimeout(120_000);

test('shows the buyer page with cards, overview and profile, with screenshots', async ({
  page,
}, testInfo) => {
  await open(page, [
    'dashboard.view',
    'buyers.read',
    'buyers.manage',
    'buyers.contact',
    'support.manage',
    'risk.read',
  ]);
  await expect(page.getByText('B-11502')).toBeVisible();
  await expect(page.getByText('BVN verified')).toBeVisible();
  await expect(page.getByText('₦14,650').first()).toBeVisible();
  await expect(page.getByText('of 211 bid on')).toBeVisible();
  await expect(page.getByText('97.5%')).toBeVisible();
  await expect(page.getByText('39 of 40')).toBeVisible();
  // No "Paid on time" card (owner, 2026-12-01).
  await expect(page.getByText('Paid on time')).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'INV-88213' })).toBeVisible();
  await expect(page.getByText('+₦40,000')).toBeVisible();
  await expect(page.getByText('*******3381')).toBeVisible();
  await expect(page.getByText('Wema Bank 81•••2275')).toBeVisible();
  await expect(
    page.getByText('Prefers WhatsApp. Collects for her shop'),
  ).toBeVisible();
  await expect(page.getByText('Charger missing from INV-87940')).toBeVisible();
  await expect(page.getByText('No active strikes.')).toBeVisible();
  await expect(
    page.getByRole('img', { name: /Spend per month: Jul ₦142,000/ }),
  ).toBeVisible();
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
      path: testInfo.outputPath(`buyer-${width}.png`),
      fullPage: true,
    });
  }
  await mkdir('docs/screenshots', { recursive: true });
  await page.setViewportSize({ width: 1440, height: 1300 });
  await page.screenshot({ path: 'docs/screenshots/admin-buyer-1440.png' });
});

test('reveals the phone (logged), adds a note with a mention and opens tabs by address', async ({
  page,
}) => {
  const state = await open(page, [
    'dashboard.view',
    'buyers.read',
    'buyers.contact',
  ]);
  await page.getByRole('button', { name: 'Reveal' }).click();
  await expect(page.getByText('+2348031234417')).toBeVisible();
  expect(state.reveals).toBe(1);
  // Without buyers.manage there is no strike or suspend.
  await expect(page.getByRole('button', { name: 'Add strike' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Suspend' })).toHaveCount(0);

  const box = page.getByLabel('Add a note for the team');
  await box.fill('Ask @Bi');
  await page
    .getByRole('option')
    .getByRole('button', { name: 'Bisi Adeyemi' })
    .click();
  await box.press('End');
  await box.pressSequentially('to call her about the charger.');
  await page.getByRole('button', { name: 'Save note' }).click();
  await expect.poll(() => state.notes.length).toBe(1);
  expect(state.notes[0]).toMatchObject({
    body: 'Ask @Bisi Adeyemi to call her about the charger.',
    mentions: [bisi],
  });

  await page.getByRole('link', { name: /Emails/ }).click();
  await expect(page).toHaveURL(new RegExp(`/buyers/${id}/emails$`));
  await expect(
    page.getByText('Your items are ready at Ikeja hub'),
  ).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(new RegExp(`/buyers/${id}$`));
  await page.goto(`${staffUrl}/buyers/${id}/bids`);
  await expect(page.getByText('Hisense 43" smart TV, open box')).toBeVisible();
  await expect(page.getByText('Won · ₦85,000')).toBeVisible();
});

test('adds a strike with a reason and suspends until a date', async ({
  page,
}) => {
  const state = await open(page, [
    'dashboard.view',
    'buyers.read',
    'buyers.manage',
  ]);
  await page.getByRole('button', { name: 'Add strike' }).click();
  const strike = page.getByRole('dialog', { name: 'Add a strike' });
  await strike.getByLabel('Reason').selectOption('fraud');
  await expect(strike.getByText('This will be strike 1 of 3.')).toBeVisible();
  await strike.getByLabel('Note').fill('Tried to pay with a stolen card');
  await strike.getByRole('button', { name: 'Add strike' }).click();
  await expect(page.getByText('Strike added (1 of 3).')).toBeVisible();
  expect(state.actions[0]).toMatchObject({
    operation: 'strike',
    reasonCode: 'fraud',
    reason: 'Tried to pay with a stolen card',
  });

  await page.getByRole('button', { name: 'Suspend' }).click();
  const suspend = page.getByRole('dialog', { name: 'Suspend Chiamaka Obi' });
  const date = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Lagos',
  }).format(new Date(Date.now() + 7 * DAY));
  await suspend.getByLabel('Ends on (optional)').fill(date);
  await suspend.getByLabel('Why?').fill('Abusive to the pickup desk team');
  await suspend.getByRole('button', { name: 'Suspend account' }).click();
  await expect(
    page.getByText('Account suspended. We emailed the buyer'),
  ).toBeVisible();
  expect(state.actions[1]).toMatchObject({
    operation: 'suspend',
    until: `${date}T08:00:00.000Z`,
  });
  await expect(page.getByText(/Suspended until/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Reactivate' })).toBeVisible();
});

test('sends an email from a template linked to an invoice, with a test first', async ({
  page,
}) => {
  const state = await open(page, [
    'dashboard.view',
    'buyers.read',
    'buyers.email',
  ]);
  await page.getByRole('button', { name: 'Send email' }).click();
  const dialog = page.getByRole('dialog', { name: 'Email Chiamaka Obi' });
  await dialog.getByRole('button', { name: 'Ready for pickup' }).click();
  await expect(dialog.getByLabel('Subject')).toHaveValue(
    'Your items are ready at {{hub}}',
  );
  // Not linked yet: the details are missing and sending waits.
  await expect(dialog.getByText(/Still to fill/)).toBeVisible();
  await expect(
    dialog.getByRole('button', { name: 'Send email' }),
  ).toBeDisabled();
  await dialog
    .getByLabel('Link to')
    .selectOption({ label: 'Invoice INV-88213 · ₦31,366.38' });
  await expect(dialog.getByText(/Still to fill/)).toBeHidden();
  const frame = dialog.frameLocator('iframe[title="Email preview"]');
  await expect(frame.getByText('View invoice INV-88213')).toBeVisible();
  await expect(
    dialog.getByText('Your items are ready at Ikeja hub'),
  ).toBeVisible();
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.screenshot({
    path: 'docs/screenshots/admin-buyer-email-1440.png',
  });
  await dialog.getByRole('button', { name: 'Send test to me' }).click();
  await expect(dialog.getByText('Test sent to your email.')).toBeVisible();
  await dialog.getByRole('button', { name: 'Send email' }).click();
  await expect(
    page.getByText('Email sent. A copy is on the Emails tab.'),
  ).toBeVisible();
  expect(state.sent).toEqual([
    expect.objectContaining({ test: true }),
    expect.objectContaining({
      test: false,
      link: expect.objectContaining({ kind: 'invoice' }),
    }),
  ]);

  // The Emails tab opens a sent email exactly as the buyer got it.
  await page.getByRole('link', { name: /Emails/ }).click();
  await page
    .getByRole('button', { name: 'Your items are ready at Ikeja hub' })
    .click();
  const view = page.getByRole('dialog', {
    name: 'Your items are ready at Ikeja hub',
  });
  await expect(
    view
      .frameLocator('iframe[title="Email as sent"]')
      .getByText('Your items are packed and waiting.'),
  ).toBeVisible();
});

test('hides Send email without the permission', async ({ page }) => {
  await open(page, ['dashboard.view', 'buyers.read']);
  await expect(page.getByRole('button', { name: 'Send email' })).toHaveCount(0);
});

test('edits email templates in Settings', async ({ page }) => {
  const state = await open(
    page,
    ['dashboard.view', 'email.templates'],
    '/?section=finance&tab=email-templates',
  );
  await expect(
    page.getByRole('heading', { name: 'Email templates' }),
  ).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText('Ready for pickup')).toBeVisible();
  await page.getByRole('button', { name: 'Add template' }).click();
  await page.getByLabel('Name', { exact: true }).fill('Late pickup');
  await page
    .getByLabel('Subject', { exact: true })
    .fill('Your items are still at {{hub}}');
  await page
    .getByRole('textbox', { name: 'Message', exact: true })
    .fill('Please collect them this week.');
  await page.getByRole('button', { name: 'Add template' }).last().click();
  await expect(page.getByText('Template added.')).toBeVisible();
  expect(state.savedTemplates[0]).toMatchObject({ name: 'Late pickup' });
});
