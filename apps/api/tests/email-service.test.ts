import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createApi } from '../src/app';
import { LedgerService } from '../src/ledger/ledger-service';
import { AuthService } from '../src/auth/auth-service';
import {
  EmailDeliveryError,
  type EmailMessage,
  type MailDelivery,
  type SendOptions,
} from '../src/email/mail-delivery';
import {
  EmailSender,
  companyFooter,
  emailTag,
  queueEmail,
  renderEmail,
  sendLogged,
  unsubscribeToken,
  verifyUnsubscribeToken,
} from '../src/email/email-service';
import { encryptPii, hashPii } from '../src/security/pii';
import {
  fillPlaceholders,
  renderMessageMarkup,
} from '../../../packages/shared/src/email-layout';

// Email service (2026-12-01): layout, unsubscribe without sign-in, Brevo
// webhooks, suppression of unreachable addresses and the send queue.

let app: Awaited<ReturnType<typeof createApi>>;
let ledger: LedgerService;
let url: string;
const webhookToken = 'w'.repeat(40);

class FakeMail implements MailDelivery {
  sent: { to: string; message: EmailMessage; options?: SendOptions }[] = [];
  fail: 'temporary' | 'permanent' | undefined;
  async send(
    to: string,
    message: EmailMessage,
    _key?: string,
    options?: SendOptions,
  ) {
    if (this.fail)
      throw new EmailDeliveryError('down', this.fail === 'temporary');
    this.sent.push({ to, message, options });
    return { messageId: options?.messageId };
  }
}

async function buyer(overrides: { marketingOptIn?: boolean } = {}) {
  const email = `${randomUUID()}@example.com`;
  const user = await ledger.db.user.create({
    data: {
      name: 'Chiamaka Obi',
      emailHash: hashPii(email, 'email'),
      emailCiphertext: encryptPii(email, 'email'),
      emailVerifiedAt: new Date(),
      ...overrides,
    },
  });
  return { ...user, email };
}
const content = (subject = 'Your items are ready at Ikeja hub') =>
  renderEmail({
    kind: 'service',
    subject,
    firstName: 'Chiamaka',
    message: 'Your items are packed.',
  });

beforeAll(async () => {
  const databaseUrl = process.env.LEDGER_TEST_DATABASE_URL;
  if (
    process.env.NODE_ENV !== 'test' ||
    !databaseUrl ||
    !/^\/auction_ng_test_[a-f0-9]{16}$/.test(new URL(databaseUrl).pathname)
  )
    throw new Error('Isolated email database required.');
  process.env.BREVO_WEBHOOK_TOKEN = webhookToken;
  app = await createApi({ databaseUrl, mode: 'local' });
  await app.listen(0, '127.0.0.1');
  url = await app.getUrl();
  ledger = new LedgerService(databaseUrl);
});
afterAll(async () => {
  await app?.close();
  await ledger?.db.$disconnect();
});

describe('layout', () => {
  const lot = {
    title: 'Samsung 55" Crystal UHD TV',
    priceLabel: 'Starting price ₦45,000',
    url: 'https://giddydeal.ng/lots/gd-1001',
    imageUrl: 'https://images.giddydeal.ng/1001.webp',
  };
  it('renders greeting, body, lots, button and service footer, with plain text', () => {
    const mail = renderEmail({
      kind: 'service',
      subject: 'Your items are ready',
      firstName: 'Chiamaka',
      message:
        'Your **4 items** are packed.\n\n- Bring your ID\n- Show code *4417-82*',
      lots: [lot],
      button: {
        label: 'View invoice INV-88213',
        url: 'https://giddydeal.ng/invoices/1',
      },
    });
    expect(mail.HTML).toContain('Hi Chiamaka,');
    expect(mail.HTML).toContain('<strong>4 items</strong>');
    expect(mail.HTML).toContain('<li style');
    expect(mail.HTML).toContain('<em>4417-82</em>');
    expect(mail.HTML).toContain('Samsung 55&quot; Crystal UHD TV');
    expect(mail.HTML).toContain('View invoice INV-88213');
    expect(mail.HTML).toContain('always sent');
    expect(mail.HTML).not.toContain('Unsubscribe');
    expect(mail.Text).toContain('Your 4 items are packed.');
    expect(mail.Text).toContain(
      'View invoice INV-88213: https://giddydeal.ng/invoices/1',
    );
    expect(mail.Text).toContain(lot.url);
  });
  it('renders without lots or button, and news emails carry an unsubscribe link', () => {
    const mail = renderEmail({
      kind: 'news',
      subject: 'New stock this week',
      message: 'Fresh deals land on Friday.',
      unsubscribeUrl: 'https://giddydeal.ng/unsubscribe?t=abc',
    });
    expect(mail.HTML).toContain('Hello,');
    expect(mail.HTML).not.toContain('<ul');
    expect(mail.HTML).not.toContain(
      'role="presentation" cellpadding="0" cellspacing="0" style="margin:8px 0 8px"',
    );
    expect(mail.HTML).toContain('https://giddydeal.ng/unsubscribe?t=abc');
    expect(mail.HTML).toContain('said yes to news and offers');
    expect(mail.Text).toContain(
      'Unsubscribe: https://giddydeal.ng/unsubscribe?t=abc',
    );
  });
  it('escapes staff text and drops unsafe links', () => {
    const body = renderMessageMarkup(
      '<script>alert(1)</script> [click](javascript:alert(1)) [ok](https://giddydeal.ng)',
      { color: '#000', linkColor: '#00f' },
    );
    expect(body.html).not.toContain('<script>');
    expect(body.html).not.toContain('href="javascript');
    expect(body.html).toContain('href="https://giddydeal.ng"');
  });
  it('fills placeholders and reports the missing ones', () => {
    expect(
      fillPlaceholders(
        'Hi {{firstName}}, invoice {{ invoiceNumber }} at {{hub}} {{unknown}}',
        {
          firstName: 'Chiamaka',
          invoiceNumber: 'INV-88213',
        },
      ),
    ).toEqual({
      text: 'Hi Chiamaka, invoice INV-88213 at {{hub}} {{unknown}}',
      missing: ['hub'],
    });
  });
});

describe('unsubscribe', () => {
  it('signs links per buyer and rejects tampered tokens', () => {
    const id = randomUUID();
    const token = unsubscribeToken(id);
    expect(verifyUnsubscribeToken(token)).toBe(id);
    expect(
      verifyUnsubscribeToken(randomUUID() + '.' + token.split('.')[1]),
    ).toBeUndefined();
    expect(verifyUnsubscribeToken(token.slice(0, -1) + 'x')).toBeUndefined();
  });
  it('switches news and offers off without signing in', async () => {
    const person = await buyer({ marketingOptIn: true });
    const response = await fetch(new URL('/email/unsubscribe', url), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: unsubscribeToken(person.id) }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ newsAndOffers: false });
    const after = await ledger.db.user.findUniqueOrThrow({
      where: { id: person.id },
    });
    expect(after.marketingOptIn).toBe(false);
    expect(after.marketingOptInAt).not.toBeNull();
    const bad = await fetch(new URL('/email/unsubscribe', url), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: person.id + '.' + 'x'.repeat(40) }),
    });
    expect(bad.status).toBe(400);
  });
});

describe('Brevo webhook and suppression', () => {
  const post = (body: unknown, auth = 'Bearer ' + webhookToken) =>
    fetch(new URL('/webhooks/brevo/email', url), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: auth },
      body: JSON.stringify(body),
    });

  it('refuses events without the webhook token', async () => {
    expect((await post({ event: 'delivered' }, 'Bearer nope')).status).toBe(
      401,
    );
    expect((await post({ event: 'delivered' }, '')).status).toBe(401);
  });

  it('tracks delivered, opened and clicked, never moving backwards', async () => {
    const person = await buyer();
    const mail = new FakeMail();
    await ledger.db.$transaction((tx) =>
      sendLogged(tx, mail, {
        userId: person.id,
        to: person.email,
        kind: 'service',
        content: content(),
        idempotencyKey: 'test/' + randomUUID(),
      }),
    );
    const row = await ledger.db.email.findFirstOrThrow({
      where: { userId: person.id },
    });
    expect(row.status).toBe('sent');
    expect(mail.sent[0]?.options?.tag).toBe(emailTag(row.id));
    expect(
      (await post({ event: 'click', tags: [emailTag(row.id)] })).status,
    ).toBe(200);
    // A late "delivered" does not move a clicked email back.
    await post([
      { event: 'delivered', 'message-id': row.providerMessageId },
      { event: 'opened', tags: [emailTag(row.id)] },
    ]);
    const after = await ledger.db.email.findUniqueOrThrow({
      where: { id: row.id },
    });
    expect(after.status).toBe('clicked');
    expect(after.deliveredAt).not.toBeNull();
    expect(after.openedAt).not.toBeNull();
    expect(after.clickedAt).not.toBeNull();
  });

  it('a hard bounce marks the address not reachable and blocks the next send', async () => {
    const person = await buyer();
    const mail = new FakeMail();
    await ledger.db.$transaction((tx) =>
      sendLogged(tx, mail, {
        userId: person.id,
        to: person.email,
        kind: 'service',
        content: content(),
        idempotencyKey: 'test/' + randomUUID(),
      }),
    );
    const row = await ledger.db.email.findFirstOrThrow({
      where: { userId: person.id },
    });
    await post({ event: 'hard_bounce', tag: emailTag(row.id) });
    expect(
      (await ledger.db.user.findUniqueOrThrow({ where: { id: person.id } }))
        .emailStatus,
    ).toBe('bounced');
    expect(
      (await ledger.db.email.findUniqueOrThrow({ where: { id: row.id } }))
        .status,
    ).toBe('bounced');
    const sent = await ledger.db.$transaction((tx) =>
      sendLogged(tx, mail, {
        userId: person.id,
        to: person.email,
        kind: 'service',
        content: content('Second email'),
        idempotencyKey: 'test/' + randomUUID(),
      }),
    );
    expect(sent).toBe(false);
    expect(mail.sent).toHaveLength(1);
    const blocked = await ledger.db.email.findFirstOrThrow({
      where: { userId: person.id, status: 'suppressed' },
    });
    expect(blocked.suppressedReason).toBe('not_reachable');
  });

  it('a spam complaint marks the address and switches news off', async () => {
    const person = await buyer({ marketingOptIn: true });
    const mail = new FakeMail();
    await ledger.db.$transaction((tx) =>
      sendLogged(tx, mail, {
        userId: person.id,
        to: person.email,
        kind: 'news',
        content: content(),
        idempotencyKey: 'test/' + randomUUID(),
      }),
    );
    expect(mail.sent[0]?.options?.listUnsubscribe).toContain(
      '/api/unsubscribe?t=',
    );
    const row = await ledger.db.email.findFirstOrThrow({
      where: { userId: person.id },
    });
    await post({ event: 'spam', tags: [emailTag(row.id)] });
    const user = await ledger.db.user.findUniqueOrThrow({
      where: { id: person.id },
    });
    expect(user.emailStatus).toBe('complained');
    expect(user.marketingOptIn).toBe(false);
  });
});

describe('send queue', () => {
  it('sends queued emails once, skips news for buyers who said no, and retries temporary errors', async () => {
    const yes = await buyer({ marketingOptIn: true });
    const no = await buyer();
    const key = 'test/' + randomUUID();
    const first = await ledger.db.$transaction((tx) =>
      queueEmail(tx, {
        userId: yes.id,
        to: yes.email,
        kind: 'news',
        content: content(),
        idempotencyKey: key,
      }),
    );
    const again = await ledger.db.$transaction((tx) =>
      queueEmail(tx, {
        userId: yes.id,
        to: yes.email,
        kind: 'news',
        content: content(),
        idempotencyKey: key,
      }),
    );
    expect(again).toMatchObject({ id: first.id, created: false });
    const skipped = await ledger.db.$transaction((tx) =>
      queueEmail(tx, {
        userId: no.id,
        to: no.email,
        kind: 'news',
        content: content(),
        idempotencyKey: 'test/' + randomUUID(),
      }),
    );
    expect(skipped.status).toBe('suppressed');

    const mail = new FakeMail();
    mail.fail = 'temporary';
    const sender = new EmailSender(ledger.db, mail, 50);
    await sender.run();
    let row = await ledger.db.email.findUniqueOrThrow({
      where: { id: first.id },
    });
    expect(row.status).toBe('queued');
    expect(row.attempts).toBe(1);
    expect(row.nextAttemptAt.getTime()).toBeGreaterThan(Date.now());

    // Due again now; this time it goes, once.
    await ledger.db.email.update({
      where: { id: first.id },
      data: { nextAttemptAt: new Date(Date.now() - 1000) },
    });
    mail.fail = undefined;
    await Promise.all([sender.run(), sender.run()]);
    row = await ledger.db.email.findUniqueOrThrow({ where: { id: first.id } });
    expect(row.status).toBe('sent');
    expect(mail.sent.filter((s) => s.to === yes.email)).toHaveLength(1);
    expect(mail.sent.some((s) => s.to === no.email)).toBe(false);
  });

  it('stops after a permanent refusal', async () => {
    const person = await buyer();
    const queued = await ledger.db.$transaction((tx) =>
      queueEmail(tx, {
        userId: person.id,
        to: person.email,
        kind: 'service',
        content: content(),
        idempotencyKey: 'test/' + randomUUID(),
      }),
    );
    const mail = new FakeMail();
    mail.fail = 'permanent';
    await new EmailSender(ledger.db, mail, 50).run();
    expect(
      (await ledger.db.email.findUniqueOrThrow({ where: { id: queued.id } }))
        .status,
    ).toBe('failed');
  });
});

describe('news and offers at sign-up and in settings', () => {
  it('is off unless ticked at sign-up, and buyers can change it', async () => {
    const codes = new Map<string, string>();
    const databaseUrl = process.env.LEDGER_TEST_DATABASE_URL ?? '';
    const auth = new AuthService({
      databaseUrl,
      mode: 'local',
      emailProvider: {
        async sendCode(email, code) {
          codes.set(email, code);
        },
      },
    });
    try {
      const signUp = async (newsAndOffers?: boolean) => {
        const email = `${randomUUID()}@example.test`,
          deviceId = randomUUID();
        const challenge = await auth.requestCode(
          {
            purpose: 'signup',
            phone:
              '080' + String(30000000 + Math.floor(Math.random() * 9999999)),
            name: 'Chiamaka Obi',
            email,
            password: 'Synthetic buyer password 42',
            deviceId,
            client: 'web',
            ...(newsAndOffers === undefined ? {} : { newsAndOffers }),
          },
          randomUUID(),
        );
        const code = codes.get(email) ?? '';
        const tokens = await auth.verifyCode(
          { challengeId: challenge.challengeId, code, deviceId, client: 'web' },
          randomUUID(),
        );
        return { tokens, deviceId };
      };
      const ticked = await signUp(true);
      const unticked = await signUp();
      const read = (s: Awaited<ReturnType<typeof signUp>>) =>
        fetch(new URL('/buyers/email-preferences', url), {
          headers: {
            Authorization: 'Bearer ' + s.tokens.accessToken,
            'X-Device-Id': s.deviceId,
          },
        }).then((r) => r.json());
      expect(await read(ticked)).toEqual({ newsAndOffers: true });
      expect(await read(unticked)).toEqual({ newsAndOffers: false });
      const changed = await fetch(new URL('/buyers/email-preferences', url), {
        method: 'PATCH',
        headers: {
          Authorization: 'Bearer ' + unticked.tokens.accessToken,
          'X-Device-Id': unticked.deviceId,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ newsAndOffers: true }),
      });
      expect(await changed.json()).toEqual({ newsAndOffers: true });
      expect(await read(unticked)).toEqual({ newsAndOffers: true });
    } finally {
      await auth.close();
    }
  });
});

describe('company footer', () => {
  it('reads the footer from Settings › Company details', async () => {
    await ledger.db.companyDetails.upsert({
      where: { id: 1 },
      create: {
        id: 1,
        details: {
          name: 'GiddyDeal Ltd',
          rcNumber: '1234567',
          address: '14 Oba Akran Avenue,\nIkeja, Lagos',
        },
      },
      update: {
        details: {
          name: 'GiddyDeal Ltd',
          rcNumber: '1234567',
          address: '14 Oba Akran Avenue,\nIkeja, Lagos',
        },
      },
    });
    const footer = await companyFooter(ledger.db);
    expect(footer).toBe(
      'GiddyDeal Ltd · RC 1234567 · 14 Oba Akran Avenue, Ikeja, Lagos',
    );
    const mail = renderEmail({
      kind: 'service',
      subject: 'Hello',
      message: 'Hi',
      companyAddress: footer,
    });
    expect(mail.HTML).toContain('14 Oba Akran Avenue, Ikeja, Lagos');
    expect(mail.Text).toContain('GiddyDeal Ltd · RC 1234567');
  });
});
