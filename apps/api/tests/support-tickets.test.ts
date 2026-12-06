import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import {
  DEFAULT_SLA_TARGETS,
  DEFAULT_SUPPORT_HOURS,
  addSupportMinutes,
} from '@auction-ng/shared';
import { createApi } from '../src/app';
import { AuthService, type AuthIdentity } from '../src/auth/auth-service';
import { SupportService } from '../src/support/support-service';
import { SupportTicketService } from '../src/support/support-ticket-service';
import { LedgerService } from '../src/ledger/ledger-service';
import { encryptPii, hashPii } from '../src/security/pii';
import {
  hashStaffPassword,
  newTotpSecret,
  totpCode,
} from '../src/auth/staff-crypto';

// Support tickets (owner brief 2026-12-05): states, reply clocks in support
// hours, round-robin routing with chat limits, team-lead actions, the
// background tick, and the older buyer-app columns staying in step.

let app: Awaited<ReturnType<typeof createApi>>,
  auth: AuthService,
  support: SupportService,
  tickets: SupportTicketService,
  ledger: LedgerService,
  url: string;
const inbox = new Map<string, string>();
beforeAll(async () => {
  const databaseUrl = process.env.SUPPORT_TICKETS_TEST_DATABASE_URL;
  if (
    !databaseUrl ||
    !/^\/auction_ng_test_[a-f0-9]{16}$/.test(new URL(databaseUrl).pathname)
  )
    throw Error('Isolated support database required');
  app = await createApi({
    databaseUrl,
    mode: 'local',
    emailProvider: {
      async sendCode(email, code) {
        inbox.set(email, code);
      },
    },
  });
  auth = app.get(AuthService);
  support = app.get(SupportService);
  tickets = app.get(SupportTicketService);
  ledger = app.get(LedgerService);
  await app.listen(0, '127.0.0.1');
  url = await app.getUrl();
});
afterAll(async () => app?.close());
// Routing is global: nobody stays online between tests.
afterEach(async () => {
  await auth.db.supportAgent.updateMany({ data: { presence: 'offline' } });
});

type Account = Awaited<ReturnType<typeof account>>;
async function account(
  role: 'buyer' | 'support' | 'admin' | 'manager' | 'finance' = 'buyer',
  name = 'Synthetic person',
) {
  const email = randomUUID() + '@example.test',
    deviceId = randomUUID(),
    password = 'Synthetic support password 42';
  let tokens;
  if (role === 'buyer') {
    const request = await auth.requestCode(
      {
        email,
        deviceId,
        password,
        purpose: 'signup',
        phone: '080' + String(30000000 + Math.floor(Math.random() * 9999999)),
        name,
        client: 'mobile',
      },
      randomUUID(),
    );
    const code = inbox.get(email);
    if (!code) throw Error('Missing fixture');
    tokens = await auth.verifyCode(
      { challengeId: request.challengeId, code, deviceId, client: 'mobile' },
      randomUUID(),
    );
  } else {
    const secret = newTotpSecret();
    await auth.db.user.create({
      data: {
        name,
        role,
        emailHash: hashPii(email, 'email'),
        emailCiphertext: encryptPii(email, 'email'),
        emailVerifiedAt: new Date(),
        staffCredential: {
          create: {
            passwordHash: await hashStaffPassword(password),
            totpSecretCiphertext: encryptPii(secret, 'staff-totp'),
          },
        },
      },
    });
    tokens = await auth.staffSignIn(
      {
        email,
        password,
        deviceId,
        client: 'web',
        code: totpCode(secret, Math.floor(Date.now() / 30000)),
      },
      randomUUID(),
    );
  }
  return {
    email,
    deviceId,
    tokens,
    identity: await auth.authenticate(tokens.accessToken, deviceId),
  };
}
const headers = (who: Account) => ({
  Authorization: 'Bearer ' + who.tokens.accessToken,
  'X-Device-Id': who.deviceId,
  'Content-Type': 'application/json',
});
async function chat(buyer: Account, human = true) {
  return support.create(buyer.identity, {
    subject: 'Transferred ₦100,000 last night, not in wallet',
    topic: 'payments',
    text: 'I transferred ₦100,000 last night and it is not in my wallet',
    human,
    idempotencyKey: randomUUID(),
  });
}
const row = (id: string) =>
  auth.db.supportConversation.findUniqueOrThrow({ where: { id } });
const act = async (
  who: AuthIdentity,
  id: string,
  action: Record<string, unknown>,
) =>
  tickets.action(who, id, {
    ...action,
    expectedVersion: (await row(id)).version,
    idempotencyKey: randomUUID(),
  });

describe('a hand-over becomes a ticket with a reply clock', () => {
  it('numbers it, files it and starts the 5 minute chat clock in support hours', async () => {
    const buyer = await account();
    const before = new Date();
    const created = await chat(buyer);
    const c = await row(created.id);
    expect(c.state).toBe('waiting');
    expect(c.status).toBe('open');
    expect(c.mode).toBe('human');
    expect(c.channel).toBe('live_chat');
    expect(c.categoryKey).toBe('topup');
    expect(Number(c.ticketNo)).toBeGreaterThan(0);
    expect(c.waitingSince).not.toBeNull();
    expect(c.handedOverAt).not.toBeNull();
    const due = c.slaFirstDueAt?.getTime() ?? 0;
    const low = addSupportMinutes(
      before,
      DEFAULT_SLA_TARGETS.chatFirstReplyMinutes,
      DEFAULT_SUPPORT_HOURS,
    ).getTime();
    expect(due).toBeGreaterThanOrEqual(low - 1000);
    expect(due).toBeLessThanOrEqual(
      addSupportMinutes(
        new Date(),
        DEFAULT_SLA_TARGETS.chatFirstReplyMinutes,
        DEFAULT_SUPPORT_HOURS,
      ).getTime() + 1000,
    );
    // The buyer apps still read the same words as before.
    expect(created.status).toBe('open');
    expect(created.mode).toBe('human');
  });

  it('keeps assistant chats with the assistant and no clock', async () => {
    const buyer = await account();
    const c = await row((await chat(buyer, false)).id);
    expect(c.state).toBe('assistant');
    expect(c.slaFirstDueAt).toBeNull();
    // Asking for a person later hands it over.
    await support.send(buyer.identity, c.id, {
      text: 'I need to talk to a human',
      idempotencyKey: randomUUID(),
    });
    const after = await row(c.id);
    expect(after.state).toBe('waiting');
    expect(after.slaFirstDueAt).not.toBeNull();
  });

  it('keeps older code that writes status and mode in step with the state', async () => {
    const buyer = await account();
    const { id } = await chat(buyer);
    await auth.db.supportConversation.update({
      where: { id },
      data: { status: 'resolved' },
    });
    const solved = await row(id);
    expect(solved.state).toBe('solved');
    expect(solved.solvedAt).not.toBeNull();
    expect(solved.slaFirstDueAt).toBeNull();
    await auth.db.supportConversation.update({
      where: { id },
      data: { status: 'open', mode: 'human' },
    });
    expect((await row(id)).state).toBe('waiting');
    await expect(
      auth.db
        .$executeRaw`UPDATE support_conversations SET state='closed', status='open' WHERE id=${id}::uuid`,
    ).resolves.toBe(1);
    // The state wins and the older columns follow it.
    const closed = await row(id);
    expect(closed.status).toBe('resolved');
    expect(closed.closedAt).not.toBeNull();
  });
});

// Earlier tests leave chats waiting; routing takes the oldest first.
const clearQueue = () =>
  auth.db.supportConversation.updateMany({
    where: { state: 'waiting' },
    data: { state: 'solved' },
  });
describe('round-robin routing', () => {
  it('gives waiting chats to online agents with room, longest-idle first', async () => {
    await clearQueue();
    const a = await account('support', 'Tunde Adeyemi');
    const b = await account('support', 'Chika Nwosu');
    await tickets.updateMe(a.identity, {});
    await auth.db.supportAgent.update({
      where: { userId: a.identity.user.id },
      data: { chatLimit: 1 },
    });
    await tickets.updateMe(a.identity, { presence: 'online' });
    const buyer = await account();
    const first = await chat(buyer);
    const second = await chat(buyer);
    expect((await row(first.id)).assigneeId).toBe(a.identity.user.id);
    expect((await row(first.id)).state).toBe('open');
    // Agent A is full, nobody else is online: the second chat waits.
    expect((await row(second.id)).state).toBe('waiting');
    await tickets.updateMe(b.identity, { presence: 'online' });
    expect((await row(second.id)).assigneeId).toBe(b.identity.user.id);
    const joined = await auth.db.supportMessage.findMany({
      where: { conversationId: second.id, kind: 'system' },
    });
    expect(joined.length).toBeGreaterThan(0);
    const events = await auth.db.supportTicketEvent.findMany({
      where: { conversationId: second.id, type: 'assigned' },
    });
    expect(events).toHaveLength(1);
  });

  it('skips away agents and those without support access', async () => {
    const away = await account('support');
    const finance = await account('finance');
    await tickets.updateMe(away.identity, { presence: 'away' });
    await expect(
      tickets.updateMe(finance.identity, { presence: 'online' }),
    ).rejects.toMatchObject({ status: 403 });
    const buyer = await account();
    const { id } = await chat(buyer);
    expect((await row(id)).assigneeId).toBeNull();
  });

  it('never gives one chat to two agents when routing runs at once', async () => {
    await clearQueue();
    const agents = await Promise.all([
      account('support'),
      account('support'),
      account('support'),
    ]);
    const buyer = await account();
    const ids = await Promise.all([chat(buyer), chat(buyer), chat(buyer)]);
    await Promise.all(
      agents.map((a) => tickets.updateMe(a.identity, { presence: 'online' })),
    );
    await Promise.all([tickets.route(), tickets.route(), tickets.route()]);
    for (const { id } of ids) {
      const events = await auth.db.supportTicketEvent.count({
        where: { conversationId: id, type: 'assigned' },
      });
      expect(events).toBeLessThanOrEqual(1);
      expect((await row(id)).state).toBe('open');
    }
  });
});

describe('reply clocks', () => {
  it('stop on a reply, restart when the buyer writes, pause while waiting on the buyer', async () => {
    const agent = await account('support');
    const buyer = await account();
    const { id } = await chat(buyer);
    await act(agent.identity, id, { action: 'take' });
    await support.send(agent.identity, id, {
      text: 'Good morning, I can see your ₦100,000 in Paystack.',
      idempotencyKey: randomUUID(),
    });
    let c = await row(id);
    expect(c.firstRepliedAt).not.toBeNull();
    expect(c.slaFirstDueAt).toBeNull();
    expect(c.slaNextDueAt).toBeNull();
    await support.send(buyer.identity, id, {
      text: 'Ok thanks. Will my bid still count?',
      idempotencyKey: randomUUID(),
    });
    c = await row(id);
    expect(c.slaNextDueAt).not.toBeNull();
    await act(agent.identity, id, { action: 'state', state: 'waiting_buyer' });
    c = await row(id);
    expect(c.state).toBe('waiting_buyer');
    expect(c.status).toBe('in_progress');
    expect(c.slaNextDueAt).toBeNull();
    await support.send(buyer.identity, id, {
      text: 'Here is the receipt',
      idempotencyKey: randomUUID(),
    });
    c = await row(id);
    expect(c.state).toBe('open');
    expect(c.slaNextDueAt).not.toBeNull();
  });
});

describe('ticket actions', () => {
  it('needs the version you saw and replays an exact retry once', async () => {
    const agent = await account('support');
    const buyer = await account();
    const { id } = await chat(buyer);
    const version = (await row(id)).version;
    const key = randomUUID();
    await tickets.action(agent.identity, id, {
      action: 'take',
      expectedVersion: version,
      idempotencyKey: key,
    });
    // Same key again: nothing changes, no error.
    await tickets.action(agent.identity, id, {
      action: 'take',
      expectedVersion: version,
      idempotencyKey: key,
    });
    expect(
      await auth.db.supportTicketEvent.count({
        where: { conversationId: id, type: 'assigned' },
      }),
    ).toBe(1);
    await expect(
      tickets.action(agent.identity, id, {
        action: 'priority',
        priority: 'high',
        expectedVersion: version,
        idempotencyKey: randomUUID(),
      }),
    ).rejects.toMatchObject({ status: 409 });
  });

  it('lets only team leads assign and transfer; agents take unassigned tickets', async () => {
    const agent = await account('support', 'Bisi Oke');
    const other = await account('support', 'Chika Nwosu');
    const lead = await account('manager', 'Ngozi Lead');
    const buyer = await account();
    const { id } = await chat(buyer);
    await expect(
      act(agent.identity, id, {
        action: 'assign',
        assigneeId: other.identity.user.id,
      }),
    ).rejects.toMatchObject({ status: 403 });
    await act(agent.identity, id, { action: 'take' });
    await expect(
      act(other.identity, id, { action: 'take' }),
    ).rejects.toMatchObject({ status: 409 });
    await expect(
      act(other.identity, id, { action: 'state', state: 'solved' }),
    ).rejects.toMatchObject({ status: 403 });
    const detail = await act(lead.identity, id, {
      action: 'assign',
      assigneeId: other.identity.user.id,
    });
    expect(detail.ticket.assigneeId).toBe(other.identity.user.id);
    expect(detail.events.some((e) => e.type === 'transferred')).toBe(true);
    // A buyer can never be given a ticket.
    await expect(
      act(lead.identity, id, {
        action: 'assign',
        assigneeId: buyer.identity.user.id,
      }),
    ).rejects.toMatchObject({ status: 400 });
    // Unassigning puts it back in the queue with its clock.
    await act(lead.identity, id, { action: 'assign', assigneeId: null });
    expect((await row(id)).state).toBe('waiting');
    const audit = await auth.db.auditLog.count({
      where: { entityId: id, action: 'support.assign' },
    });
    expect(audit).toBe(2);
  });

  it('changes priority, category and tags, and solves with a buyer email', async () => {
    const agent = await account('support');
    const buyer = await account();
    const { id } = await chat(buyer);
    await act(agent.identity, id, { action: 'take' });
    await act(agent.identity, id, { action: 'priority', priority: 'high' });
    await act(agent.identity, id, { action: 'category', category: 'refund' });
    const tagged = await act(agent.identity, id, {
      action: 'tags',
      tags: ['Missed-Webhook', 'missed-webhook'],
    });
    expect(tagged.ticket.tags).toEqual(['missed-webhook']);
    expect(tagged.ticket.priority).toBe('high');
    expect(tagged.ticket.category).toBe('refund');
    await act(agent.identity, id, { action: 'state', state: 'solved' });
    const c = await row(id);
    expect(c.state).toBe('solved');
    expect(c.status).toBe('resolved');
    expect(
      await auth.db.notification.count({
        where: { userId: buyer.identity.user.id, template: 'support-v1' },
      }),
    ).toBe(1);
    await expect(
      act(agent.identity, id, { action: 'state', state: 'waiting_buyer' }),
    ).rejects.toMatchObject({ status: 409 });
  });

  it('refuses unknown fields and bad values with a 400, and buyers with a 403', async () => {
    const agent = await account('support');
    const buyer = await account();
    const { id } = await chat(buyer);
    const bad = await fetch(url + '/admin/support/tickets/' + id + '/actions', {
      method: 'POST',
      headers: headers(agent),
      body: JSON.stringify({
        action: 'priority',
        priority: 'urgent',
        expectedVersion: 0,
        idempotencyKey: randomUUID(),
        extra: 1,
      }),
    });
    expect(bad.status).toBe(400);
    const list = await fetch(url + '/admin/support/tickets?tab=nope', {
      headers: headers(agent),
    });
    expect(list.status).toBe(400);
    const buyerList = await fetch(url + '/admin/support/tickets', {
      headers: headers(buyer),
    });
    expect(buyerList.status).toBe(403);
    const ok = await fetch(url + '/admin/support/tickets?tab=open', {
      headers: headers(agent),
    });
    expect(ok.status).toBe(200);
  });
});

describe('the support tick', () => {
  it('flags a late reply once, wakes snoozes and closes solved tickets after 72 hours', async () => {
    const agent = await account('support');
    const buyer = await account();
    const late = await chat(buyer);
    const snoozed = await chat(buyer);
    const solved = await chat(buyer);
    for (const t of [snoozed, solved])
      await act(agent.identity, t.id, { action: 'take' });
    await act(agent.identity, snoozed.id, {
      action: 'snooze',
      until: new Date(Date.now() + 3_600_000).toISOString(),
    });
    await act(agent.identity, solved.id, { action: 'state', state: 'solved' });
    const later = new Date(Date.now() + 80 * 3_600_000);
    const clock = new SupportTicketService(ledger, support, () => later);
    await clock.tick(true);
    await clock.tick(true);
    const l = await row(late.id);
    expect(l.slaBreachedAt).not.toBeNull();
    expect(
      await auth.db.staffActivityEvent.count({
        where: { entityId: late.id, kind: 'support.sla' },
      }),
    ).toBe(1);
    expect(
      await auth.db.supportTicketEvent.count({
        where: { conversationId: late.id, type: 'sla_breached' },
      }),
    ).toBe(1);
    const s = await row(snoozed.id);
    expect(s.state).toBe('open');
    expect(s.snoozedUntil).toBeNull();
    expect(s.slaNextDueAt).not.toBeNull();
    const done = await row(solved.id);
    expect(done.state).toBe('closed');
    expect(done.closedAt).not.toBeNull();
    // Closed is final.
    await expect(
      act(agent.identity, solved.id, { action: 'reopen' }),
    ).rejects.toMatchObject({ status: 409 });
  });

  it('marks agents away when their screen goes quiet', async () => {
    const agent = await account('support');
    await tickets.updateMe(agent.identity, { presence: 'online' });
    const later = new Date(Date.now() + 11 * 60_000);
    await new SupportTicketService(ledger, support, () => later).tick(true);
    expect(
      (
        await auth.db.supportAgent.findUniqueOrThrow({
          where: { userId: agent.identity.user.id },
        })
      ).presence,
    ).toBe('away');
  });
});

describe('lists, figures and the team', () => {
  it('filters by tab, finds a T-number and pages with Previous and Next', async () => {
    const agent = await account('support');
    const buyer = await account('buyer', 'Kelechi Uba');
    const made = [];
    for (let i = 0; i < 5; i++) made.push(await chat(buyer));
    await act(agent.identity, made[0]?.id ?? '', { action: 'take' });
    const mine = await tickets.list(agent.identity, { tab: 'mine' });
    expect(mine.items.map((i) => i.id)).toEqual([made[0]?.id]);
    expect(mine.counts.mine).toBe(1);
    const number = mine.items[0]?.ticketNo ?? '';
    expect(number).toMatch(/^T-\d{4,}$/);
    const found = await tickets.list(agent.identity, {
      tab: 'open',
      q: number,
    });
    expect(found.items.map((i) => i.id)).toEqual([made[0]?.id]);
    const byName = await tickets.list(agent.identity, {
      tab: 'open',
      q: 'kelechi',
      limit: 2,
    });
    expect(byName.total).toBe(5);
    expect(byName.items).toHaveLength(2);
    expect(byName.prevCursor).toBeNull();
    const page2 = await tickets.list(agent.identity, {
      tab: 'open',
      q: 'kelechi',
      limit: 2,
      cursor: byName.nextCursor ?? undefined,
    });
    expect(page2.items).toHaveLength(2);
    expect(
      page2.items.some((i) => byName.items.some((j) => j.id === i.id)),
    ).toBe(false);
    const back = await tickets.list(agent.identity, {
      tab: 'open',
      q: 'kelechi',
      limit: 2,
      cursor: page2.prevCursor ?? undefined,
    });
    expect(back.items.map((i) => i.id)).toEqual(byName.items.map((i) => i.id));
    // A cursor only works for the list it came from.
    await expect(
      tickets.list(agent.identity, {
        tab: 'mine',
        cursor: byName.nextCursor ?? undefined,
      }),
    ).rejects.toMatchObject({ status: 400 });
    const waiting = await tickets.list(agent.identity, {
      tab: 'waiting',
      q: 'kelechi',
    });
    // The waiting queue reads oldest first.
    const times = waiting.items.map((i) => i.waitingSince ?? '');
    expect([...times].sort()).toEqual(times);
  });

  it('reports the figures and the team right now', async () => {
    const agent = await account('support', 'Tunde Adeyemi');
    await tickets.updateMe(agent.identity, { presence: 'online' });
    const kpis = await tickets.kpis(agent.identity);
    expect(kpis.open).toBeGreaterThan(0);
    const team = await tickets.team(agent.identity);
    const me = team.members.find((m) => m.userId === agent.identity.user.id);
    expect(me?.presence).toBe('online');
    expect(team.hours.opensMinute).toBe(480);
    const detailBuyer = await account();
    const { id } = await chat(detailBuyer);
    const detail = await tickets.detail(agent.identity, id);
    expect(detail.buyer.id).toBe(detailBuyer.identity.user.id);
    expect(
      detail.can.take || detail.ticket.assigneeId === agent.identity.user.id,
    ).toBe(true);
    expect(detail.agents.some((a) => a.id === agent.identity.user.id)).toBe(
      true,
    );
  });

  it('lets only team leads change the support hours', async () => {
    const agent = await account('support');
    const lead = await account('manager');
    const settings = await tickets.settings(agent.identity);
    await expect(
      tickets.updateSettings(agent.identity, settings),
    ).rejects.toMatchObject({ status: 403 });
    const changed = await tickets.updateSettings(lead.identity, {
      ...settings,
      chatFirstReplyMinutes: 6,
    });
    expect(changed.chatFirstReplyMinutes).toBe(6);
    await tickets.updateSettings(lead.identity, settings);
    await expect(
      tickets.updateSettings(lead.identity, {
        ...settings,
        opensMinute: 1300,
        closesMinute: 1200,
      }),
    ).rejects.toMatchObject({ status: 400 });
  });
});

describe('live layer (part 2a): seen, catch-up and live access', () => {
  it('moves "seen" forward only, never past what that side can read', async () => {
    const agent = await account('support');
    const buyer = await account();
    const { id } = await chat(buyer);
    await act(agent.identity, id, { action: 'take' });
    await support.send(agent.identity, id, {
      text: 'Checking Paystack now.',
      idempotencyKey: randomUUID(),
    });
    await support.send(agent.identity, id, {
      text: 'Private: looks like a missed webhook.',
      internal: true,
      idempotencyKey: randomUUID(),
    });
    const all = await support.messages(agent.identity, id, 50);
    const top = Math.max(...all.items.map((m) => m.sequence));
    const publicTop = Math.max(
      ...all.items.filter((m) => !m.internal).map((m) => m.sequence),
    );
    expect(top).toBeGreaterThan(publicTop);
    // The buyer can't mark the private note as seen, even by asking.
    const first = await support.seen(buyer.identity, id, 999);
    expect(first).toMatchObject({ sequence: publicTop, moved: true });
    const back = await support.seen(buyer.identity, id, 0);
    expect(back).toMatchObject({ sequence: publicTop, moved: false });
    // Staff see everything and their marker is separate.
    expect(await support.seen(agent.identity, id, top)).toMatchObject({
      sequence: top,
      moved: true,
    });
    const page = await support.messages(agent.identity, id, 50);
    expect(page.buyerSeen?.sequence).toBe(publicTop);
    expect(page.staffSeen?.sequence).toBe(top);
    // Over HTTP too, with the read rate limit and strict input.
    const bad = await fetch(`${url}/support/conversations/${id}/seen`, {
      method: 'POST',
      headers: headers(buyer),
      body: JSON.stringify({ sequence: 1, extra: true }),
    });
    expect(bad.status).toBe(400);
    const stranger = await account();
    const theirs = await fetch(`${url}/support/conversations/${id}/seen`, {
      method: 'POST',
      headers: headers(stranger),
      body: JSON.stringify({ sequence: 1 }),
    });
    expect(theirs.status).toBe(404);
  });

  it('catches up with only newer messages, oldest first, and never shows notes to the buyer', async () => {
    const agent = await account('support');
    const buyer = await account();
    const { id } = await chat(buyer);
    await act(agent.identity, id, { action: 'take' });
    const before = await support.messages(buyer.identity, id, 50);
    const last = Math.max(...before.items.map((m) => m.sequence));
    await support.send(agent.identity, id, {
      text: 'Note for the team',
      internal: true,
      idempotencyKey: randomUUID(),
    });
    const key = randomUUID();
    await support.send(agent.identity, id, {
      text: 'Found it. Crediting you now.',
      idempotencyKey: key,
    });
    // A retry with the same client id is not a second message.
    await support.send(agent.identity, id, {
      text: 'Found it. Crediting you now.',
      idempotencyKey: key,
    });
    await support.send(buyer.identity, id, {
      text: 'Thank you!',
      idempotencyKey: randomUUID(),
    });
    const response = await fetch(
      `${url}/support/conversations/${id}/messages?after=${last}`,
      { headers: headers(buyer) },
    );
    expect(response.status).toBe(200);
    const page = (await response.json()) as Awaited<
      ReturnType<typeof support.messages>
    >;
    expect(page.items.map((m) => m.text)).toEqual([
      'Found it. Crediting you now.',
      'Thank you!',
    ]);
    expect(page.items[0]?.sequence).toBeLessThan(page.items[1]?.sequence ?? 0);
    expect(page.nextCursor).toBeNull();
    const staffPage = await support.messages(
      agent.identity,
      id,
      50,
      undefined,
      last,
    );
    expect(staffPage.items.map((m) => m.text)).toEqual([
      'Note for the team',
      'Found it. Crediting you now.',
      'Thank you!',
    ]);
    // Small pages: ask again from the last one received.
    const one = await support.messages(agent.identity, id, 1, undefined, last);
    expect(one.items).toHaveLength(1);
    const two = await support.messages(
      agent.identity,
      id,
      1,
      undefined,
      one.items[0]?.sequence,
    );
    expect(two.items[0]?.text).toBe('Found it. Crediting you now.');
    const mixed = await fetch(
      `${url}/support/conversations/${id}/messages?after=1&cursor=a.b`,
      { headers: headers(buyer) },
    );
    expect(mixed.status).toBe(400);
  });

  it('counts unread from what staff last saw', async () => {
    const agent = await account('support');
    const buyer = await account();
    const { id } = await chat(buyer);
    await support.send(buyer.identity, id, {
      text: 'Anyone there?',
      idempotencyKey: randomUUID(),
    });
    const unread = async () =>
      (
        await tickets.list(agent.identity, { tab: 'open', limit: 50 })
      ).items.find((r) => r.id === id)?.unread;
    expect(await unread()).toBeGreaterThanOrEqual(2);
    const page = await support.messages(agent.identity, id, 50);
    await support.seen(
      agent.identity,
      id,
      Math.max(...page.items.map((m) => m.sequence)),
    );
    expect(await unread()).toBe(0);
    await support.send(buyer.identity, id, {
      text: 'Hello?',
      idempotencyKey: randomUUID(),
    });
    expect(await unread()).toBe(1);
  });

  it('lets only the owner and support staff type in a conversation', async () => {
    const agent = await account('support', 'Kelechi Obi');
    const buyer = await account('buyer', 'Tunde Bakare');
    const stranger = await account();
    const finance = await account('finance');
    const { id } = await chat(buyer);
    const ask = (who: Account) =>
      fetch(`${url}/support/conversations/${id}/live-access`, {
        method: 'POST',
        headers: headers(who),
        body: '{}',
      });
    const mine = await ask(buyer);
    expect(mine.status).toBe(200);
    expect(await mine.json()).toEqual({
      conversationId: id,
      buyerId: buyer.identity.user.id,
      by: 'buyer',
      name: 'Tunde',
    });
    const staff = await ask(agent);
    expect(await staff.json()).toMatchObject({ by: 'staff', name: 'Kelechi' });
    expect((await ask(stranger)).status).toBe(404);
    expect([401, 403]).toContain((await ask(finance)).status);
  });

  it('saves the tab-title setting per agent', async () => {
    const agent = await account('support');
    expect((await tickets.me(agent.identity)).titleCount).toBe(true);
    const off = await tickets.updateMe(agent.identity, { titleCount: false });
    expect(off.titleCount).toBe(false);
    expect(off.sound).toBe(true);
  });
});
