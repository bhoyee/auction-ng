import { test, expect, type Page } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';

// The buyer's Help home and chat (support part 3b) against the real support
// API on a throwaway database. Kelechi's ₦100,000 transfer arrived but isn't
// in the wallet, as in docs/design/buyer-support-chat.png. Only sign-in is
// synthetic; there is no live socket, so the page works on refreshes alone.
test.describe.configure({ mode: 'serial' });
const origin = process.env.BUYER_BROWSER_URL ?? 'http://localhost:3310';
const shots = process.env.SUPPORT_SCREENSHOTS;
type Session = { token: string; device: string; id: string };
let backend: ChildProcess;
let api = '';
let sessions: Record<'buyer' | 'support' | 'chika', Session>;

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

async function open(page: Page, path: string) {
  const session = sessions.buyer;
  const problems: string[] = [];
  await page.route(/http:\/\/localhost:(4001|4401)\//, (route) =>
    route.abort(),
  );
  await page.route(/http:\/\/localhost:(4000|4400)\//, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname === '/auth/refresh')
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          accessToken: session.token,
          expiresInSeconds: 900,
          user: {
            id: session.id,
            name: 'Kelechi Uba',
            role: 'buyer',
            status: 'active',
            email: 'kelechi@example.test',
            emailVerified: true,
            phone: null,
            phoneVerified: false,
            twoFactorEnabled: false,
          },
        }),
      });
    // The idle-session check, answered as an active session.
    if (url.pathname === '/auth/session' || url.pathname === '/auth/activity')
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          serverTime: new Date().toISOString(),
          idleExpiresAt: new Date(Date.now() + 900_000).toISOString(),
          expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
        }),
      });
    if (request.method() === 'OPTIONS')
      return route.fulfill({
        status: 204,
        headers: {
          'Access-Control-Allow-Origin': origin,
          'Access-Control-Allow-Credentials': 'true',
          'Access-Control-Allow-Headers':
            '*, authorization, x-device-id, content-type',
          'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH',
        },
      });
    const { host, origin: _o, ...headers } = request.headers();
    void host;
    void _o;
    const response = await fetch(api + url.pathname + url.search, {
      method: request.method(),
      headers: {
        ...headers,
        authorization: `Bearer ${session.token}`,
        'x-device-id': session.device,
      },
      body: request.postData() ?? undefined,
    }).catch(() => null);
    if (!response) return route.abort().catch(() => undefined);
    if (response.status >= 500)
      problems.push(`${url.pathname} ${response.status}`);
    await route
      .fulfill({
        status: response.status,
        headers: {
          'content-type':
            response.headers.get('content-type') ?? 'application/json',
          'Access-Control-Allow-Origin': origin,
          'Access-Control-Allow-Credentials': 'true',
        },
        body: Buffer.from(await response.arrayBuffer()),
      })
      .catch(() => undefined);
  });
  await page.goto(origin + path);
  return problems;
}
async function shot(page: Page, name: string) {
  if (!shots) return;
  await mkdir(shots, { recursive: true });
  await page.screenshot({ path: `${shots}/${name}.png`, fullPage: false });
}
/** Staff do things through the real API, as the admin page would. */
async function staff(
  path: string,
  body?: unknown,
  who: 'support' | 'chika' = 'support',
) {
  const s = sessions[who];
  const response = await fetch(api + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      authorization: `Bearer ${s.token}`,
      'x-device-id': s.device,
      'content-type': 'application/json',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  expect(response.status, path).toBeLessThan(300);
  return response.json() as Promise<Record<string, unknown>>;
}

test('Help home, assistant, a person joins, solved and rated', async ({
  page,
}) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 390, height: 844 });
  const problems = await open(page, '/customer-service');
  await page.getByRole('button', { name: 'Use necessary cookies' }).click();
  const chat = page.locator('.agn-help-page');
  // 1 · Help home
  await expect(chat.getByRole('heading', { name: 'Hi Kelechi' })).toBeVisible();
  const popular = chat.getByRole('region', { name: 'Popular' });
  await expect(
    popular.getByRole('button', { name: /Top-up not showing/ }),
  ).toBeVisible();
  const mine = chat.getByRole('region', { name: 'Your conversations' });
  await expect(mine.getByText(/Transferred ₦100,000 last night/)).toBeVisible();
  await expect(mine.getByLabel(/new repl/)).toBeVisible();
  await expect(
    chat.getByRole('button', { name: 'Chat with us' }),
  ).toBeVisible();
  await shot(page, 'buyer-help-home-390');

  // Search finds a help article.
  await chat.getByLabel('Search help articles').fill('bid');
  await expect(
    chat
      .getByRole('region', { name: 'Help articles found' })
      .getByRole('link')
      .first(),
  ).toBeVisible();
  await chat.getByLabel('Search help articles').fill('');

  // 2 · Assistant first: the top-up is found but not credited.
  await popular.getByRole('button', { name: /Top-up not showing/ }).click();
  await expect(
    chat.getByRole('heading', { name: 'GiddyDeal assistant' }),
  ).toBeVisible();
  await expect(chat.getByText('Transfer found')).toBeVisible({
    timeout: 20_000,
  });
  await expect(chat.getByText('₦100,000', { exact: true })).toBeVisible();
  await expect(chat.getByText('Not credited yet')).toBeVisible();
  const person = chat.getByRole('button', { name: 'Talk to a person' });
  await expect(person).toBeVisible();
  await shot(page, 'buyer-help-assistant-390');

  // 3 · Handed to a person: place in line, then Tunde joins and replies.
  // Nobody is taking new chats, so the buyer waits in line.
  for (const who of ['support', 'chika'] as const)
    await staff('/admin/support/me', { presence: 'away' }, who);
  await person.click();
  await expect(
    chat.getByRole('heading', { name: 'Waiting for a person' }),
  ).toBeVisible({
    timeout: 20_000,
  });
  await expect(chat.getByText(/in line/)).toBeVisible();
  await expect(
    chat.getByRole('button', { name: 'Talk to a person' }),
  ).toHaveCount(0);
  const list = (await staff('/support/conversations?status=all&limit=50')) as {
    items: { id: string; buyerName: string; mode: string; createdAt: string }[];
  };
  const mineNow = list.items
    .filter((c) => c.buyerName === 'Kelechi Uba' && c.mode === 'human')
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  if (!mineNow) throw Error('No handed-over chat');
  const id = mineNow.id;
  const version = async () =>
    ((await staff('/support/conversations/' + id)) as { version: number })
      .version;
  await staff(`/admin/support/tickets/${id}/actions`, {
    action: 'take',
    expectedVersion: await version(),
    idempotencyKey: randomUUID(),
  });
  await staff(`/support/conversations/${id}/messages`, {
    text: 'Good morning Kelechi, I’m Tunde. I can see your ₦100,000. It’ll be in your wallet within 30 minutes.',
    idempotencyKey: randomUUID(),
  });
  await expect(
    chat.getByRole('heading', { name: 'Tunde · Support' }),
  ).toBeVisible({
    timeout: 20_000,
  });
  await expect(chat.getByText(/Tunde Adeyemi joined at/)).toBeVisible();
  await expect(chat.getByText(/I can see your ₦100,000/)).toBeVisible();
  await chat
    .getByLabel('Your message')
    .fill('Will my bid on the Tecno still count?');
  await chat.getByRole('button', { name: 'Send message' }).click();
  await expect(
    chat.getByText('Will my bid on the Tecno still count?'),
  ).toBeVisible();
  await expect(chat.getByText('Sending…')).toHaveCount(0, {
    timeout: 20_000,
  });
  await expect(chat.locator('.agn-help-tick')).toHaveCount(1);
  await expect(
    chat
      .locator('.agn-help-msg[data-side="me"]')
      .last()
      .locator('.agn-help-tick'),
  ).toHaveText(/Sent|Seen/);
  await shot(page, 'buyer-help-person-390');

  // Solved: the buyer rates it once.
  await staff(`/admin/support/tickets/${id}/actions`, {
    action: 'state',
    state: 'solved',
    expectedVersion: await version(),
    idempotencyKey: randomUUID(),
  });
  await expect(chat.getByText('How did we do?').first()).toBeVisible({
    timeout: 20_000,
  });
  await chat.getByRole('radio', { name: '5 out of 5' }).click();
  await chat
    .getByPlaceholder('Anything to add? (optional)')
    .fill('Quick and clear, thanks');
  await chat.getByRole('button', { name: 'Send rating' }).click();
  await expect(
    chat.getByText('Thanks for rating us 5 out of 5.'),
  ).toBeVisible();
  await shot(page, 'buyer-help-rated-390');
  await page.setViewportSize({ width: 1280, height: 900 });
  await chat.evaluate((el) => el.scrollIntoView({ block: 'end' }));
  await shot(page, 'buyer-help-rated-1280');
  expect(problems).toEqual([]);
});

test('the floating button opens Help, and the help centre reads published articles', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const problems = await open(page, '/privacy-policy');
  await page.getByRole('button', { name: 'Use necessary cookies' }).click();
  await page.getByRole('button', { name: /^Open support chat/ }).click();
  const panel = page.getByRole('dialog', { name: 'GiddyDeal support chat' });
  await expect(
    panel.getByRole('heading', { name: 'Hi Kelechi' }),
  ).toBeVisible();
  await panel.getByRole('button', { name: 'Chat with us' }).click();
  await expect(
    panel.getByRole('button', { name: 'Top-up not showing' }),
  ).toBeVisible();
  await shot(page, 'buyer-help-popup-1280');
  await page.setViewportSize({ width: 768, height: 1000 });
  await shot(page, 'buyer-help-popup-768');
  await panel.getByRole('button', { name: 'Close chat' }).click();
  await expect(panel).toBeHidden();
  expect(problems).toEqual([]);
});

// 2026-12-07: a reply while the buyer is on another page shows a red count
// on "Need help?", and reading the chat clears it.
test('a staff reply shows a red count on Need help until it is read', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1280, height: 900 });
  const problems = await open(page, '/privacy-policy');
  await page.getByRole('button', { name: 'Use necessary cookies' }).click();
  const launcher = page.locator('.agn-support-launcher');
  const count = launcher.locator('.agn-notification-count');
  await expect(launcher).toBeVisible();
  // The real unread total, then wait for the badge to show it: reading the
  // badge straight away could see 0 before its first refresh landed.
  const unread = await fetch(api + '/support/unread', {
    headers: {
      authorization: `Bearer ${sessions.buyer.token}`,
      'x-device-id': sessions.buyer.device,
    },
  });
  expect(unread.status).toBe(200);
  const before = ((await unread.json()) as { total: number }).total;
  if (before > 0) await expect(count).toHaveText(String(before));
  else await expect(count).toHaveCount(0);
  const list = (await staff('/support/conversations?status=all&limit=50')) as {
    items: { id: string; subject: string }[];
  };
  const open1 = list.items.find((c) =>
    c.subject.startsWith('Transferred ₦100,000 last night'),
  );
  if (!open1) throw Error('Missing fixture');
  await staff(`/support/conversations/${open1.id}/messages`, {
    text: 'Kelechi, the ₦100,000 is now in your wallet.',
    idempotencyKey: randomUUID(),
  });
  // The badge checks when the page comes back into focus.
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(count).toHaveText(String(before + 1), { timeout: 30_000 });
  await expect(launcher).toHaveAccessibleName(
    `Open support chat, ${before + 1} new ${before + 1 === 1 ? 'reply' : 'replies'}`,
  );
  await shot(page, 'buyer-help-unread-1280');
  await page.setViewportSize({ width: 360, height: 780 });
  await shot(page, 'buyer-help-unread-360');
  await page.setViewportSize({ width: 768, height: 1000 });
  await shot(page, 'buyer-help-unread-768');
  // Opening that chat reads it: the count drops by its replies.
  await launcher.click();
  const panel = page.getByRole('dialog', { name: 'GiddyDeal support chat' });
  await panel
    .getByRole('region', { name: 'Your conversations' })
    .getByText(/Transferred ₦100,000 last night/)
    .click();
  await expect(
    panel.getByText('Kelechi, the ₦100,000 is now in your wallet.'),
  ).toBeVisible({ timeout: 20_000 });
  await panel.getByRole('button', { name: 'Close chat' }).click();
  await expect(count).toHaveCount(0, { timeout: 20_000 });
  expect(problems).toEqual([]);
});
