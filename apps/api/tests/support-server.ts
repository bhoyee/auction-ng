// Node IPC controls exist only in this isolated test process, never in the HTTP API.
// Support › Inbox and All tickets, seeded like the owner mockups
// (admin-support-inbox.png, admin-tickets.png). Conversations go through the
// real support services; only a few timestamps are moved for the demo.
import { randomBytes, randomUUID } from 'node:crypto';
import { createApi } from '../src/app';
import { AuthService } from '../src/auth/auth-service';
import { LedgerService } from '../src/ledger/ledger-service';
import { SupportService } from '../src/support/support-service';
import { SupportTicketService } from '../src/support/support-ticket-service';
import { encryptPii, hashPii } from '../src/security/pii';
import { confirmStaffFixture } from './confirmed-staff';

async function main() {
  const url = process.env.DATABASE_URL ?? '';
  if (
    process.env.NODE_ENV !== 'test' ||
    !process.send ||
    !/^\/auction_ng_test_[a-f0-9]{16}$/.test(new URL(url).pathname)
  )
    throw new Error('Isolated browser test process required.');
  const app = await createApi({
    databaseUrl: url,
    mode: 'local',
    origins: ['http://localhost:3301'],
    emailProvider: { async sendCode() {} },
  });
  await app.listen(0, '127.0.0.1');
  const auth = app.get(AuthService);
  const support = app.get(SupportService);
  const tickets = app.get(SupportTicketService);
  const { db } = new LedgerService(url);
  const team = await db.supportTeam.findUniqueOrThrow({
    where: { key: 'support' },
  });

  async function person(name: string, role: string) {
    const token = randomBytes(32).toString('base64url');
    const device = randomUUID();
    const email = `${name.split(' ')[0]?.toLowerCase()}.${name.split(' ')[1]?.toLowerCase()}-${randomUUID().slice(0, 4)}@example.test`;
    const user = await db.user.create({
      data: {
        name,
        role,
        emailHash: hashPii(email, 'email'),
        emailCiphertext: encryptPii(email, 'email'),
        emailVerifiedAt: new Date(),
        ...(role === 'buyer'
          ? {}
          : {
              staffCredential: {
                create: { passwordHash: 'synthetic-not-a-login' },
              },
            }),
      },
    });
    await db.authSession.create({
      data: {
        userId: user.id,
        client: 'web',
        ...(role === 'buyer'
          ? { buyerMfa: true }
          : { staffAuthenticated: true }),
        familyId: randomUUID(),
        deviceHash: hashPii(`web:${device}`, 'auth-device'),
        accessHash: hashPii(token, 'auth-token'),
        refreshHash: hashPii(randomUUID(), 'refresh'),
        accessExpiresAt: new Date(Date.now() + 3600000),
        expiresAt: new Date(Date.now() + 3600000),
      },
    });
    await confirmStaffFixture(db, user.id);
    const identity = await auth.authenticate(token, device);
    return { token, device, id: user.id, email, identity };
  }
  const admin = await person('Olumide Sanni', 'admin');
  const tunde = await person('Tunde Adeyemi', 'support');
  const chika = await person('Chika Nwosu', 'support');
  const bisi = await person('Bisi Oke', 'support');
  // Everyone offline while seeding, so nothing is routed automatically.
  for (const who of [tunde, chika, bisi])
    await db.supportAgent.create({
      data: { userId: who.id, teamId: team.id, presence: 'offline' },
    });

  type Who = Awaited<ReturnType<typeof person>>;
  const key = () => randomUUID();
  const say = (who: Who, id: string, text: string, internal = false) =>
    support.send(who.identity, id, { text, internal, idempotencyKey: key() });
  const act = async (who: Who, id: string, action: Record<string, unknown>) =>
    tickets.action(who.identity, id, {
      ...action,
      expectedVersion: (
        await db.supportConversation.findUniqueOrThrow({ where: { id } })
      ).version,
      idempotencyKey: key(),
    });
  async function chat(
    buyer: Who,
    subject: string,
    topic: string,
    text: string,
    human = true,
  ) {
    return (
      await support.create(buyer.identity, {
        subject,
        topic,
        text,
        human,
        idempotencyKey: key(),
      })
    ).id;
  }
  const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000);

  // Zainab: the assistant answered; nobody was needed.
  const zainab = await person('Zainab Bello', 'buyer');
  const z = await chat(
    zainab,
    'How do I raise my bid limit?',
    'bidding',
    'How do I raise my bid limit?',
    false,
  );
  await support.action(zainab.identity, z, {
    action: 'resolve',
    expectedVersion: (
      await db.supportConversation.findUniqueOrThrow({ where: { id: z } })
    ).version,
    idempotencyKey: key(),
  });
  await db.supportConversation.update({
    where: { id: z },
    data: { rating: 5, ratedAt: new Date() },
  });

  // Funmi: email, Chika's, past its reply time.
  const funmi = await person('Funmi Lawal', 'buyer');
  const f = await chat(
    funmi,
    'When will my refund arrive?',
    'payments',
    'Finance approved my refund on Tuesday. When will it reach my wallet?',
  );
  await act(admin, f, { action: 'assign', assigneeId: chika.id });
  await act(chika, f, { action: 'category', category: 'refund' });
  await db.supportConversation.update({
    where: { id: f },
    data: { channel: 'email', slaFirstDueAt: minutesAgo(40) },
  });

  // Chiamaka: ticket, Tunde's, waiting on the buyer.
  const chiamaka = await person('Chiamaka Obi', 'buyer');
  const c = await chat(
    chiamaka,
    'Phone screen is cracked, photos didn’t show it',
    'condition',
    'I collected the Infinix yesterday and the screen is cracked. The photos didn’t show it.',
  );
  await act(tunde, c, { action: 'take' });
  await say(
    tunde,
    c,
    'Sorry about that. Can you bring it back on Saturday? I’ll hold a return slot for you at Ikeja.',
  );
  await act(tunde, c, { action: 'priority', priority: 'high' });
  await act(tunde, c, { action: 'state', state: 'waiting_buyer' });
  await db.supportConversation.update({
    where: { id: c },
    data: { channel: 'ticket' },
  });
  // 2026-12-07: her order is disputed on this ticket.
  const order = await db.invoice.create({
    data: {
      userId: chiamaka.id,
      hammerTotalKobo: 8_500_000n,
      premiumKobo: 0n,
      lotFeeKobo: 0n,
      vatKobo: 0n,
      totalKobo: 8_500_000n,
      status: 'paid',
      paidAt: new Date(),
    },
  });
  await db.invoiceDispute.create({
    data: { conversationId: c, invoiceId: order.id, openedById: tunde.id },
  });

  // Bola: email, Bisi's.
  const bola = await person('Bola Ahmed', 'buyer');
  const b = await chat(
    bola,
    'Changed my phone number',
    'account',
    'My old line was stolen, please help me change the number on my account.',
  );
  await act(admin, b, { action: 'assign', assigneeId: bisi.id });
  await say(
    bisi,
    b,
    'I can help. Please reply from your account email with your new number.',
  );
  await say(bola, b, 'Done, I have sent it.');
  await db.supportConversation.update({
    where: { id: b },
    data: { channel: 'email' },
  });

  // Emeka: live chat, Tunde's.
  const emeka = await person('Emeka Okonkwo', 'buyer');
  const e = await chat(
    emeka,
    'Rider says he can’t find my house',
    'other',
    'The rider called and said he can’t find my house in Gbagada.',
  );
  await act(tunde, e, { action: 'take' });
  await act(tunde, e, { action: 'category', category: 'delivery' });
  await act(tunde, e, { action: 'priority', priority: 'high' });
  await say(
    tunde,
    e,
    'I’ve sent him your landmark. The rider is 5 minutes away.',
  );

  // Aisha: live chat, waiting for a person for 9 minutes.
  const aisha = await person('Aisha Lawal', 'buyer');
  const a = await chat(
    aisha,
    'Can my brother collect for me?',
    'pickup',
    'Can my brother collect for me? I’m travelling on Friday.',
  );
  await db.supportConversation.update({
    where: { id: a },
    data: { waitingSince: minutesAgo(9), handedOverAt: minutesAgo(9) },
  });

  // Kelechi: live chat, Tunde's, the one open in the mockup.
  const kelechi = await person('Kelechi Uba', 'buyer');
  const k = await chat(
    kelechi,
    'Transferred ₦100,000 last night, not in wallet',
    'payments',
    'I transferred ₦100,000 last night and it’s not in my wallet',
  );
  await act(tunde, k, { action: 'take' });
  await say(
    tunde,
    k,
    'Good morning Kelechi, I’m Tunde. I can see your ₦100,000 in Paystack (ref PSK-7Y2K91). Our system missed it last night. Finance is crediting it now; it’ll show within 30 minutes.',
  );
  await say(
    kelechi,
    k,
    'Ok thanks. Will my bid on the Tecno still count? It ends tonight',
  );
  await say(
    tunde,
    k,
    'Credit requested in Reconciliation for 4 Dec. Ngozi please approve first thing.',
    true,
  );
  await act(tunde, k, { action: 'priority', priority: 'high' });
  await act(tunde, k, { action: 'tags', tags: ['missed-webhook'] });
  await db.supportConversation.update({
    where: { id: k },
    data: { slaNextDueAt: new Date(Date.now() + 38 * 60_000) },
  });

  // Part 3b: Kelechi's ₦100,000 transfer arrived last night but isn't in
  // the wallet yet, as in the buyer mockup (buyer-support-chat.png).
  const wallet = await new LedgerService(url).openWallet(kelechi.id);
  await db.payment.create({
    data: {
      userId: kelechi.id,
      walletId: wallet.id,
      provider: 'paystack',
      providerRef: 'test-dva-' + randomUUID(),
      amountKobo: 10_000_000n,
      fundingMethod: 'bank_transfer',
      feePolicy: 'paystack-dva-v1',
      feeKobo: 0n,
      creditKobo: 10_000_000n,
      status: 'pending',
      createdAt: new Date(Date.now() - 9 * 3600_000),
    },
  });

  // Then the team as in the mockup (set directly: no routing now).
  for (const [who, presence] of [
    [tunde, 'online'],
    [chika, 'online'],
    [bisi, 'away'],
  ] as const)
    await db.supportAgent.update({
      where: { userId: who.id },
      data: { presence, lastActiveAt: new Date() },
    });

  process.on('message', (message: { command: string }) => {
    if (message.command === 'stop') process.exit();
  });
  process.on('disconnect', () => process.exit());
  const session = (who: Who) => ({
    token: who.token,
    device: who.device,
    id: who.id,
  });
  process.send({
    ready: true,
    url: await app.getUrl(),
    sessions: {
      admin: session(admin),
      support: session(tunde),
      chika: session(chika),
      buyer: session(kelechi),
    },
    tickets: { kelechi: k, aisha: a, funmi: f },
  });
}
main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
