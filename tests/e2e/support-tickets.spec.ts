import { test, expect, type Page } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { staffPermissionsFor } from '../../packages/shared/src/index';

// Support › Inbox and All tickets against the real staff API on a throwaway
// database seeded like the owner mockups. Only the sign-in answers are
// synthetic.
test.describe.configure({ mode: 'serial' });
const staffUrl = process.env.STAFF_BROWSER_URL ?? 'http://localhost:3301';
const shots = process.env.SUPPORT_SCREENSHOTS;
type Role = 'admin' | 'support' | 'chika';
type Session = { token: string; device: string; id: string };
const people: Record<Role, { name: string; role: string }> = {
  admin: { name: 'Olumide Sanni', role: 'admin' },
  support: { name: 'Tunde Adeyemi', role: 'support' },
  chika: { name: 'Chika Nwosu', role: 'support' },
};
let backend: ChildProcess;
let api = '';
let sessions: Record<Role, Session>;
let tickets: { kelechi: string; aisha: string; funmi: string };

test.beforeAll(async () => {
  test.setTimeout(240_000);
  backend = spawn(
    process.execPath,
    ['scripts/batches-test-server.mjs', 'tests/support-server.ts'],
    { cwd: process.cwd(), stdio: ['ignore', 'ignore', 'inherit', 'ipc'] },
  );
  await new Promise<void>((resolve, reject) => {
    backend.once('exit', () => reject(new Error('Support API exited.')));
    backend.on('message', (message) => {
      const m = message as {
        ready?: boolean;
        url: string;
        sessions: typeof sessions;
        tickets: typeof tickets;
      };
      if (!m.ready) return;
      api = m.url;
      sessions = m.sessions;
      tickets = m.tickets;
      resolve();
    });
  });
});
test.afterAll(() => {
  backend?.send({ command: 'stop' });
});

async function open(page: Page, path: string, who: Role = 'support') {
  const session = sessions[who];
  const person = people[who];
  const problems: string[] = [];
  // No live socket in this test: the page must work on refreshes alone.
  await page.route(/http:\/\/localhost:4001\//, (route) => route.abort());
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
          name: person.name,
          role: person.role,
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
        name: person.name,
        roleName: person.role,
        permissions: staffPermissionsFor(person.role),
      });
    if (request.method() === 'OPTIONS')
      return route.fulfill({
        status: 204,
        headers: {
          'Access-Control-Allow-Origin': new URL(staffUrl).origin,
          'Access-Control-Allow-Credentials': 'true',
          'Access-Control-Allow-Headers': '*, authorization, x-device-id',
          'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH',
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
    const response = await send()
      .catch(send)
      .catch(() => null);
    if (!response) return route.abort().catch(() => undefined);
    if (response.status >= 500)
      problems.push(`${url.pathname} ${response.status}`);
    await route
      .fulfill({
        status: response.status,
        headers: {
          'content-type':
            response.headers.get('content-type') ?? 'application/json',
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
async function shot(page: Page, name: string) {
  if (!shots) return;
  await mkdir(shots, { recursive: true });
  await page.screenshot({ path: `${shots}/${name}.png`, fullPage: true });
}

test('All tickets shows the figures, the queue and the team', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  const problems = await open(page, '/?section=support&view=tickets', 'admin');
  await expect(
    page.getByRole('heading', { name: 'All tickets' }),
  ).toBeVisible();
  const figures = page.locator('.lv-sp-kpis');
  await expect(figures.getByText('Open tickets')).toBeVisible();
  await expect(figures.getByText('Waiting for a person')).toBeVisible();
  await expect(figures.getByText('Past SLA')).toBeVisible();
  const table = page.locator('.lv-sp-table');
  await expect(
    table.getByText('Transferred ₦100,000 last night, not in wallet'),
  ).toBeVisible();
  await expect(table.getByText(/Past by 4\dm/)).toBeVisible();
  await expect(table.getByText(/\d+m waiting/)).toBeVisible();
  await expect(table.getByText('paused')).toBeVisible();
  const team = page.getByRole('complementary', { name: 'Team right now' });
  await expect(team.getByText('Tunde Adeyemi')).toBeVisible();
  await expect(
    team.getByText('Support hours 8am–8pm, every day.', { exact: false }),
  ).toBeVisible();
  // Past SLA tab.
  await page.getByRole('tab', { name: /Past SLA/ }).click();
  await expect(table.getByText('When will my refund arrive?')).toBeVisible();
  await expect(table.getByText('Can my brother collect for me?')).toHaveCount(
    0,
  );
  await page.getByRole('tab', { name: /All open/ }).click();
  await expect(table.locator('tbody tr')).toHaveCount(6);
  await shot(page, 'admin-tickets-1440');
  await page.setViewportSize({ width: 390, height: 900 });
  await shot(page, 'admin-tickets-390');
  expect(problems).toEqual([]);
});

test('an agent takes a waiting chat, replies, leaves a note and sets priority', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  const problems = await open(page, '/?section=support');
  await expect(
    page.getByRole('heading', { name: 'Inbox', exact: true }),
  ).toBeVisible();
  await expect(page.getByText(/You’re online · \d of 4 chats/)).toBeVisible();
  const list = page.getByRole('region', { name: 'Tickets' });
  await expect(list.getByText('Waiting for a person · 1')).toBeVisible();
  await list.getByRole('button', { name: /Aisha Lawal/ }).click();
  const main = page.getByRole('region', { name: 'Conversation' });
  await expect(
    main.getByText('Can my brother collect for me? I’m travelling on Friday.'),
  ).toBeVisible();
  await expect(main.getByRole('tab', { name: 'Reply' })).toBeDisabled();
  await main.getByRole('button', { name: 'Take ticket' }).click();
  await expect(
    main.getByText(/Tunde Adeyemi joined at \d\d:\d\d · waited/),
  ).toBeVisible();
  await expect(main.getByRole('tab', { name: 'Reply' })).toBeEnabled();
  const box = main.getByRole('textbox', { name: 'Reply to Aisha Lawal' });
  await box.fill(
    'Yes. Send me his full name and he should bring his ID and your pickup pass.',
  );
  await box.press('Enter');
  await expect(
    main
      .locator('.lv-sp-bubble')
      .getByText('Yes. Send me his full name', { exact: false }),
  ).toBeVisible();
  await expect(box).toHaveValue('');
  await main.getByRole('tab', { name: 'Internal note' }).click();
  const note = main.getByRole('textbox', { name: 'Internal note' });
  await note.fill('Checked: pickup pass is valid until Saturday.');
  await main.getByRole('button', { name: 'Add note' }).click();
  await expect(
    main.getByText('Internal note · only staff see this').last(),
  ).toBeVisible();
  const side = page.getByRole('complementary', { name: 'Buyer and ticket' });
  await side.getByLabel('Priority').selectOption('high');
  await expect(side.getByLabel('Priority')).toHaveValue('high');
  await expect(
    side.locator('output', { hasText: 'Tunde Adeyemi' }),
  ).toBeVisible();
  // It's no longer waiting.
  await expect(list.getByText('Waiting for a person · 1')).toHaveCount(0);
  expect(problems).toEqual([]);
});

// 2026-12-07: a disputed order shows on its ticket, with the way to a
// refund request that names the ticket.
test('a disputed ticket shows the order and links to a refund request', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  const problems = await open(page, '/?section=support');
  const list = page.getByRole('region', { name: 'Tickets' });
  await list.getByRole('button', { name: /Chiamaka Obi/ }).click();
  const side = page.getByRole('complementary', { name: 'Buyer and ticket' });
  const dispute = side.locator('.lv-sp-dispute');
  await expect(
    dispute.getByRole('heading', { name: /^Dispute · INV-/ }),
  ).toBeVisible();
  await expect(dispute.getByText('Invoice: Paid')).toBeVisible();
  await expect(dispute.getByText('No refund requested yet.')).toBeVisible();
  const ticketNo = (
    await side.getByRole('heading', { name: /^Ticket T-/ }).textContent()
  )?.replace('Ticket ', '');
  await expect(
    dispute.getByRole('link', { name: 'Request refund' }),
  ).toHaveAttribute(
    'href',
    new RegExp(`^/orders/invoices/INV-[A-Z0-9-]+[?]refund=${ticketNo}$`),
  );
  await expect(
    dispute.getByRole('link', { name: 'Open invoice' }),
  ).toHaveAttribute('href', /^\/orders\/invoices\/INV-/);
  await dispute.scrollIntoViewIfNeeded();
  await shot(page, 'admin-support-dispute-1440');
  expect(problems).toEqual([]);
});

test('the Inbox matches the mockup at 1440 and 390 px', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  const problems = await open(
    page,
    '/?section=support&conversation=' + tickets.kelechi,
  );
  const main = page.getByRole('region', { name: 'Conversation' });
  await expect(
    main.getByText('Will my bid on the Tecno still count?', { exact: false }),
  ).toBeVisible();
  await expect(
    main.getByText('Internal note · only staff see this'),
  ).toBeVisible();
  const side = page.getByRole('complementary', { name: 'Buyer and ticket' });
  await expect(side.getByText(/SLA \d+m left/)).toBeVisible();
  await expect(side.getByText('missed-webhook')).toBeVisible();
  await shot(page, 'admin-support-inbox-1440');
  await page.setViewportSize({ width: 390, height: 900 });
  await shot(page, 'admin-support-inbox-390');
  // On a phone the list comes back with the back button.
  await main.getByRole('button', { name: 'Tickets' }).click();
  await expect(page.getByRole('region', { name: 'Tickets' })).toBeVisible();
  await shot(page, 'admin-support-list-390');
  expect(problems).toEqual([]);
});

test('only team leads assign; agents cannot transfer someone else’s ticket', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  const problems = await open(
    page,
    '/?section=support&conversation=' + tickets.funmi,
    'support',
  );
  const side = page.getByRole('complementary', { name: 'Buyer and ticket' });
  await expect(side.getByRole('status', { name: 'Assigned to' })).toHaveText(
    'Chika Nwosu',
  );
  await expect(
    side.locator('select').filter({ hasText: 'Nobody yet' }),
  ).toHaveCount(0);
  const main = page.getByRole('region', { name: 'Conversation' });
  await expect(main.getByRole('button', { name: 'Resolve' })).toHaveCount(0);
  expect(problems).toEqual([]);
});

// Part 2a (2026-12-06): typing dots, online dots, "Seen", the typing pings
// the composer sends, and the J/K/R/N keys. The socket server is simulated
// here; the real relay is covered by the realtime integration test.
test('shows the buyer typing and seeing replies, and tells them when staff type', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  let push: (event: string, body: unknown) => void = () => undefined;
  const pings: { conversationId: string; typing: boolean; note: boolean }[] =
    [];
  let watched: string[] = [];
  const offline = new Set<string>();
  await page.routeWebSocket(/localhost:4001\/socket\.io\//, (socket) => {
    socket.send(
      '0' +
        JSON.stringify({
          sid: 'synthetic',
          upgrades: [],
          pingInterval: 25000,
          pingTimeout: 20000,
          maxPayload: 1000000,
        }),
    );
    push = (event, body) => socket.send('42' + JSON.stringify([event, body]));
    socket.onMessage((message) => {
      if (typeof message !== 'string') return;
      if (message.startsWith('40')) {
        socket.send('40' + JSON.stringify({ sid: 'synthetic-support' }));
        return;
      }
      const match = /^42(\d*)(\[.*)$/.exec(message);
      if (!match?.[2]) return;
      const [event, body] = JSON.parse(match[2]) as [string, unknown];
      if (event === 'support:typing')
        pings.push(body as (typeof pings)[number]);
      if (event === 'support:presence:watch' && match[1]) {
        watched = (body as { buyerIds: string[] }).buyerIds;
        // Everyone on screen is online until they leave.
        const online = watched.filter((id) => !offline.has(id));
        socket.send('43' + match[1] + JSON.stringify([{ ok: true, online }]));
      }
    });
  });
  const problems = await open(
    page,
    '/?section=support&conversation=' + tickets.kelechi,
  );
  const main = page.getByRole('region', { name: 'Conversation' });
  const list = page.getByRole('region', { name: 'Tickets' });
  await expect(
    main.getByText('Will my bid on the Tecno still count?', { exact: false }),
  ).toBeVisible();
  await expect.poll(() => watched.length).toBeGreaterThan(0);
  await expect(
    main.locator('.lv-sp-main-head').getByLabel('Online'),
  ).toBeVisible();

  // The buyer types: dots in the chat, green "typing…" in the list.
  const buyerTyping = (typing: boolean) =>
    push('support:typing', {
      conversationId: tickets.kelechi,
      by: 'buyer',
      userId: '00000000-0000-4000-8000-000000000001',
      name: 'Kelechi',
      typing,
      note: false,
    });
  buyerTyping(true);
  await expect(main.getByText('Kelechi is typing…')).toBeVisible();
  const row = list.getByRole('button', { name: /Kelechi Uba/ });
  await expect(row.getByText('typing…')).toBeVisible();
  await shot(page, 'admin-support-typing-1440');
  buyerTyping(false);
  await expect(main.getByText('Kelechi is typing…')).toHaveCount(0);
  await expect(row.getByText('typing…')).toHaveCount(0);

  // A colleague writing a note shows as a note, never as a reply.
  push('support:typing', {
    conversationId: tickets.kelechi,
    by: 'staff',
    userId: '00000000-0000-4000-8000-000000000002',
    name: 'Chika',
    typing: true,
    note: true,
  });
  await expect(main.getByText('Chika is writing a note…')).toBeVisible();

  // Our reply shows "Sent" until the buyer sees it.
  const box = main.getByRole('textbox', { name: 'Reply to Kelechi Uba' });
  await box.fill('I’m checking your transfer now.');
  await expect
    .poll(() => pings.at(-1))
    .toEqual({ conversationId: tickets.kelechi, typing: true, note: false });
  await box.press('Enter');
  await expect(
    main.locator('.lv-sp-bubble').getByText('I’m checking your transfer now.'),
  ).toBeVisible();
  await expect.poll(() => pings.at(-1)?.typing).toBe(false);
  await expect(main.getByText(/· Sent$/)).toBeVisible();
  push('support:seen', {
    conversationId: tickets.kelechi,
    by: 'buyer',
    sequence: 100000,
    at: new Date().toISOString(),
  });
  await expect(
    main.locator('.lv-sp-seen', { hasText: /^Seen \d\d:\d\d$/ }),
  ).toBeVisible();

  // The buyer leaves.
  const leaving = watched[0] ?? '';
  offline.add(leaving);
  push('support:presence', { buyerId: leaving, online: false });
  await expect(
    page.locator('.lv-sp-dot[data-presence="offline"]').first(),
  ).toBeVisible();

  // Keys: N opens a note, J moves to the next conversation.
  await main.locator('.lv-sp-messages').click();
  await page.keyboard.press('n');
  await expect(
    main.getByRole('tab', { name: 'Internal note' }),
  ).toHaveAttribute('aria-selected', 'true');
  await expect(
    main.getByRole('textbox', { name: 'Internal note' }),
  ).toBeFocused();
  await main.getByRole('textbox', { name: 'Internal note' }).blur();
  const before = page.url();
  await page.keyboard.press('j');
  await expect.poll(() => page.url()).not.toBe(before);
  expect(problems).toEqual([]);
});

// Part 2b (2026-12-06): saved replies with "/", insert link (card), emoji,
// a PDF, "Send and set Waiting on buyer", a five-minute edit and delete, and
// the Saved replies page.
test('the composer: saved reply, link card, emoji, PDF, send and wait, edit and delete', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  const session = sessions.support;
  const saved = await fetch(api + '/admin/support/saved-replies', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${session.token}`,
      'x-device-id': session.device,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      title: 'Transfer received',
      body: 'Hi {first_name}, we found your transfer. Your pickup slot is {pickup_slot}.',
      categoryKey: 'topup',
    }),
  });
  expect(saved.status).toBe(200);
  const problems = await open(
    page,
    '/?section=support&conversation=' + tickets.kelechi,
  );
  const main = page.getByRole('region', { name: 'Conversation' });
  await expect(
    main.getByText('Will my bid on the Tecno still count?', { exact: false }),
  ).toBeVisible();
  const box = main.getByRole('textbox', { name: 'Reply to Kelechi Uba' });

  // "/" finds the saved reply and fills in the buyer's name.
  await box.fill('/trans');
  const options = main.getByRole('listbox', { name: 'Saved replies' });
  await expect(
    options.getByRole('option', { name: /Transfer received/ }),
  ).toBeVisible();
  await box.press('Enter');
  await expect(box).toHaveValue(
    'Hi Kelechi, we found your transfer. Your pickup slot is {pickup_slot}.',
  );
  // What the ticket doesn't know must be filled in before sending.
  await expect(
    main.getByText('Fill in {pickup_slot} before sending.'),
  ).toBeVisible();
  await expect(
    main.getByRole('button', { name: 'Send', exact: true }),
  ).toBeDisabled();
  await box.fill(
    'Hi Kelechi, we found your transfer. Your pickup slot is Saturday 10:00. ',
  );

  // Insert a link to the buyer's wallet: it shows as a card.
  await main.getByRole('button', { name: /Insert a link/ }).click();
  const links = main.getByRole('dialog', { name: 'Insert link' });
  await links.getByRole('button', { name: /^Wallet Wallet ·/ }).click();
  await expect(box).toHaveValue(/http:\/\/localhost:3300\/wallet $/);
  await main.getByRole('button', { name: 'Insert emoji' }).click();
  await main
    .getByRole('dialog', { name: 'Emoji' })
    .getByRole('button', { name: '👍' })
    .click();
  await expect(box).toHaveValue(/👍$/);

  // A PDF goes with it.
  await main.locator('input[type=file]').setInputFiles({
    name: 'receipt.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from(
      '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[]/Count 0>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n',
      'latin1',
    ),
  });
  await expect(main.getByRole('list', { name: 'Files to send' })).toContainText(
    'receipt.pdf',
  );
  await shot(page, 'admin-support-composer-1440');

  await main.getByRole('button', { name: 'More ways to send' }).click();
  await main
    .getByRole('menuitem', { name: 'Send and set Waiting on buyer' })
    .click();
  const sent = main.locator('.lv-sp-msg[data-side="out"]').last();
  await expect(sent.getByText(/we found your transfer/)).toBeVisible();
  await expect(sent.getByText('Buyer’s wallet')).toBeVisible();
  await expect(
    sent.getByRole('button', { name: /receipt\.pdf/ }),
  ).toBeVisible();
  await expect(box).toHaveValue('');
  const side = page.getByRole('complementary', { name: 'Buyer and ticket' });
  await expect(side.getByRole('combobox', { name: 'Status' })).toHaveValue(
    'waiting_buyer',
  );
  await shot(page, 'admin-support-card-1440');

  // Five minutes to fix it, then remove it.
  await sent.getByRole('button', { name: 'Edit' }).click();
  const edit = main.getByRole('textbox', { name: 'Change your message' });
  await edit.fill(
    'Hi Kelechi, we found your transfer. Your pickup slot is Saturday 11:00.',
  );
  await main.getByRole('button', { name: 'Save change' }).click();
  await expect(sent.getByText(/Saturday 11:00/)).toBeVisible();
  await expect(sent.getByText(/· edited/)).toBeVisible();
  await sent.getByRole('button', { name: 'Delete' }).click();
  await main.getByRole('button', { name: 'Delete message' }).click();
  await expect(sent.getByText('Message deleted')).toBeVisible();
  await expect(sent.getByText('Buyer’s wallet')).toHaveCount(0);

  await page.setViewportSize({ width: 390, height: 900 });
  await shot(page, 'admin-support-composer-390');
  await page.setViewportSize({ width: 1440, height: 1000 });

  // The Saved replies page.
  await page.goto(staffUrl + '/?section=support&view=replies');
  await expect(
    page.getByRole('heading', { name: 'Saved replies', level: 1 }),
  ).toBeVisible();
  const list = page.locator('.lv-sp-reply-list');
  await expect(list.getByText('Transfer received')).toBeVisible();
  await expect(list.getByText(/Only me · Top-up/)).toBeVisible();
  await page.getByRole('button', { name: 'New saved reply' }).click();
  const form = page.getByRole('dialog', { name: 'New saved reply' });
  await form.getByLabel('Title').fill('Pickup hours');
  await form
    .getByLabel('Reply')
    .fill('Hi {first_name}, pickup is open 9am to 5pm.');
  await expect(
    form.getByText('Hi Adaeze, pickup is open 9am to 5pm.'),
  ).toBeVisible();
  // Agents can't share with the team; that's for leads.
  await expect(form.getByText('Share with the support team')).toHaveCount(0);
  await form.getByRole('button', { name: 'Save reply' }).click();
  await expect(list.getByText('Pickup hours')).toBeVisible();
  await shot(page, 'admin-saved-replies-1440');
  await page.setViewportSize({ width: 390, height: 900 });
  await shot(page, 'admin-saved-replies-390');
  expect(problems).toEqual([]);
});

// Part 3a: Support › Assistant and Support › Help articles.
test('agents read the assistant and help articles; only leads change them', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  const problems = await open(page, '/?section=support&view=assistant');
  await expect(
    page.getByRole('heading', { name: 'Assistant', level: 1 }),
  ).toBeVisible();
  const flows = page.getByRole('region', { name: 'Assistant settings' });
  await expect(flows.getByText('Top-up not showing')).toBeVisible();
  await expect(
    flows.getByText('Team leads can change these settings.'),
  ).toBeVisible();
  await expect(flows.getByRole('button', { name: 'Edit words' })).toHaveCount(
    0,
  );
  await page.goto(staffUrl + '/?section=support&view=articles');
  const articles = page.getByRole('region', { name: 'Help articles list' });
  // Filled from the website's help centre on first use.
  await expect(articles.locator('.lv-sp-reply-list li').first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'New article' })).toHaveCount(
    0,
  );
  expect(problems).toEqual([]);
});

test('a team lead changes the assistant and writes, publishes and archives a help article', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  const problems = await open(
    page,
    '/?section=support&view=assistant',
    'admin',
  );
  const flows = page.getByRole('region', { name: 'Assistant settings' });
  const pickup = flows
    .locator('li')
    .filter({ has: page.locator('b', { hasText: /^Pickup\s/ }) });
  await pickup.getByRole('button', { name: 'Turn off' }).click();
  await expect(page.getByText(/Pickup is off/)).toBeVisible();
  await expect(pickup.getByText('Off', { exact: true })).toBeVisible();
  const greeting = flows.locator('li', { hasText: 'Greeting and topics' });
  await greeting.getByRole('button', { name: 'Edit words' }).click();
  const words = page.getByRole('dialog', { name: /Words: Greeting/ });
  await words
    .getByLabel('Text', { exact: true })
    .fill('Good day {first_name}. How can we help today?');
  await words.getByRole('button', { name: 'Save words' }).click();
  await expect(page.getByText('Assistant words saved.')).toBeVisible();
  await expect(
    greeting.getByText('Good day {first_name}. How can we help today?'),
  ).toBeVisible();
  await shot(page, 'admin-support-assistant-1440');
  await page.setViewportSize({ width: 390, height: 900 });
  await shot(page, 'admin-support-assistant-390');
  // Put pickup back for the other tests.
  await pickup.getByRole('button', { name: 'Turn on' }).click();
  await expect(page.getByText(/Pickup is on/)).toBeVisible();

  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto(staffUrl + '/?section=support&view=articles');
  await page.getByRole('button', { name: 'New article' }).click();
  const form = page.getByRole('dialog', { name: 'New help article' });
  await form.getByLabel('Question').fill('Can I collect on a Sunday?');
  await expect(form.getByLabel('Web address')).toHaveValue(
    'can-i-collect-on-a-sunday',
  );
  await form.getByLabel('Topic').selectOption({ label: 'Winning and pickup' });
  await form
    .getByLabel('Short answer')
    .fill('No. Hubs open Monday to Saturday, 9am to 5pm.');
  await form
    .getByLabel('Text')
    .fill('Our hubs open Monday to Saturday, 9am to 5pm.');
  await form.getByRole('button', { name: 'Add a part' }).click();
  await form.getByLabel('Part 2', { exact: true }).selectOption('table');
  await form
    .getByLabel('Rows')
    .fill('Monday to Saturday | 9am to 5pm\nSunday | Closed');
  await expect(form.getByRole('cell', { name: 'Closed' })).toBeVisible();
  await shot(page, 'admin-help-article-editor-1440');
  await form.getByRole('button', { name: 'Save article' }).click();
  await expect(page.getByText('Help article added.')).toBeVisible();
  const articles = page.getByRole('region', { name: 'Help articles list' });
  await articles.getByRole('tab', { name: 'Drafts' }).click();
  const row = articles.locator('li', { hasText: 'Can I collect on a Sunday?' });
  await expect(row.getByText('Draft')).toBeVisible();
  // Buyers can't read a draft.
  expect(
    (await fetch(api + '/help/articles/can-i-collect-on-a-sunday')).status,
  ).toBe(404);
  await row.getByRole('button', { name: 'Publish' }).click();
  await expect(page.getByText('Article published.')).toBeVisible();
  await articles.getByRole('tab', { name: 'Published' }).click();
  await expect(
    articles.locator('li', { hasText: 'Can I collect on a Sunday?' }),
  ).toBeVisible();
  const published = await fetch(
    api + '/help/articles/can-i-collect-on-a-sunday',
  );
  expect(published.status).toBe(200);
  expect((await published.json()).body[1].rows[1]).toEqual([
    'Sunday',
    'Closed',
  ]);
  await shot(page, 'admin-help-articles-1440');
  await page.setViewportSize({ width: 390, height: 900 });
  await shot(page, 'admin-help-articles-390');
  await page.setViewportSize({ width: 1440, height: 1000 });
  await articles
    .locator('li', { hasText: 'Can I collect on a Sunday?' })
    .getByRole('button', { name: 'Archive' })
    .click();
  await expect(page.getByText('Article archived.')).toBeVisible();
  expect(
    (await fetch(api + '/help/articles/can-i-collect-on-a-sunday')).status,
  ).toBe(404);
  expect(problems).toEqual([]);
});

// Playbook and ticket check (owner-approved 2026-12-17).
test('the playbook searches, opens a guide by its address and goes back', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 1000 });
  const problems = await open(page, '/?section=support&view=playbook');
  await expect(
    page.getByRole('heading', { name: 'Playbook', level: 1 }),
  ).toBeVisible();
  const book = page.getByRole('region', { name: 'Playbook' });
  await expect(book.getByText('Choose a guide')).toBeVisible();
  await shot(page, 'admin-playbook-1280');
  await book
    .getByRole('textbox', { name: 'Search the playbook' })
    .fill('locked');
  await book.getByRole('button', { name: /Sign-in is locked/ }).click();
  await expect(page).toHaveURL(/view=playbook&guide=sign-in-locked/);
  const guide = book.getByRole('article', { name: 'Sign-in is locked' });
  await expect(
    guide.getByText('5 wrong passwords', { exact: false }),
  ).toBeVisible();
  await expect(
    guide.getByText('Never ask for the password or the 6-digit code.'),
  ).toBeVisible();
  await shot(page, 'admin-playbook-guide-1280');
  await book.getByRole('textbox', { name: 'Search the playbook' }).fill('zzzz');
  await expect(
    book.getByText('No guide matches “zzzz”.', { exact: false }),
  ).toBeVisible();
  // On a phone the list and the guide take turns.
  await page.setViewportSize({ width: 360, height: 800 });
  await page.reload();
  await expect(guide).toBeVisible();
  await expect(
    book.getByRole('textbox', { name: 'Search the playbook' }),
  ).toBeHidden();
  await shot(page, 'admin-playbook-guide-360');
  await book.getByRole('button', { name: 'All guides' }).click();
  await expect(
    book.getByRole('textbox', { name: 'Search the playbook' }),
  ).toBeVisible();
  await shot(page, 'admin-playbook-360');
  await page.setViewportSize({ width: 768, height: 1000 });
  await book.getByRole('button', { name: /Withdrawal hasn’t arrived/ }).click();
  await shot(page, 'admin-playbook-guide-768');
  expect(problems).toEqual([]);
});

test('the ticket check shows the records, adds one staff note and opens the guide', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  // Chika, not Tunde: earlier tests use up Tunde's 30 changes a minute.
  const problems = await open(
    page,
    '/?section=support&conversation=' + tickets.kelechi,
    'chika',
  );
  const side = page.getByRole('complementary', { name: 'Buyer and ticket' });
  const box = side.getByRole('region', { name: 'Ticket check' });
  const line = box.getByText(
    /^Top-up of ₦100,000 started on .+ but not confirmed by Paystack\.$/,
  );
  await expect(line).toBeVisible();
  await expect(
    box.getByText('It suggests; you decide.', { exact: false }),
  ).toBeVisible();
  await shot(page, 'admin-ticket-check-1440');
  for (const width of [1280, 768, 360]) {
    await page.setViewportSize({ width, height: 1000 });
    await box.scrollIntoViewIfNeeded();
    await shot(page, `admin-ticket-check-${width}`);
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
  const add = box.getByRole('button', { name: 'Add as staff note' });
  await add.click();
  await expect(
    box.getByRole('button', { name: 'Added as a staff note' }),
  ).toBeDisabled();
  const main = page.getByRole('region', { name: 'Conversation' });
  await expect(
    main.getByText('Ticket check (from our records):', { exact: false }),
  ).toHaveCount(1);
  await box.getByRole('link', { name: 'Open guide' }).first().click();
  await expect(page).toHaveURL(/view=playbook&guide=top-up-missing/);
  await expect(
    page.getByRole('article', { name: 'Top-up not showing in the wallet' }),
  ).toBeVisible();
  expect(problems).toEqual([]);
});

test('a team lead shows a status message to buyers and takes it down; agents only read it', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 1000 });
  const problems = await open(page, '/?section=support&view=status', 'admin');
  await expect(
    page.getByRole('heading', { name: 'Status message', level: 1 }),
  ).toBeVisible();
  const area = page.getByRole('region', { name: 'Status message' });
  await expect(area.getByText('No message is showing.')).toBeVisible();
  const form = area.getByRole('form', { name: 'New status message' });
  const box = form.getByRole('textbox', { name: 'Message' });
  // Links and markup are refused before anything is sent.
  await box.fill('Read more at https://example.test now');
  await expect(
    form.getByText('Links can’t be added.', { exact: false }),
  ).toBeVisible();
  await expect(
    form.getByRole('button', { name: 'Review and show' }),
  ).toBeDisabled();
  await form.getByRole('button', { name: 'Bidding paused' }).click();
  await expect(box).toHaveValue(/^Bidding is paused for a short while/);
  await form.getByLabel('Show for').selectOption('6');
  await expect(form.getByText('Preview')).toBeVisible();
  await shot(page, 'admin-status-message-1280');
  await form.getByRole('button', { name: 'Review and show' }).click();
  const dialog = page.getByRole('dialog', {
    name: 'Show this to every buyer?',
  });
  await expect(dialog.getByText('for 6 hours', { exact: false })).toBeVisible();
  await dialog.getByRole('button', { name: 'Show to buyers' }).click();
  await expect(
    page.getByText('Status message is showing to buyers.'),
  ).toBeVisible();
  await expect(area.getByText(/^Until .+ WAT\.$/)).toBeVisible();
  const live = await (await fetch(api + '/service-notice')).json();
  expect(live.notice.message).toMatch(/^Bidding is paused/);
  for (const width of [768, 360]) {
    await page.setViewportSize({ width, height: 1000 });
    await shot(page, `admin-status-message-${width}`);
  }
  await page.setViewportSize({ width: 1280, height: 1000 });

  // An agent sees it but can't change it.
  const agentPage = await page.context().newPage();
  await open(agentPage, '/?section=support&view=status', 'support');
  const agentArea = agentPage.getByRole('region', { name: 'Status message' });
  await expect(agentArea.getByText(/^Bidding is paused/)).toBeVisible();
  await expect(
    agentArea.getByText(
      'Support team leads and admins can change the status message.',
    ),
  ).toBeVisible();
  await expect(
    agentArea.getByRole('button', { name: 'Take it down now' }),
  ).toHaveCount(0);
  await agentPage.close();

  await area.getByRole('button', { name: 'Take it down now' }).click();
  await page
    .getByRole('dialog', { name: 'Take the status message down?' })
    .getByRole('button', { name: 'Take it down' })
    .click();
  await expect(area.getByText('No message is showing.')).toBeVisible();
  expect(
    (await (await fetch(api + '/service-notice')).json()).notice,
  ).toBeNull();
  expect(problems).toEqual([]);
});
