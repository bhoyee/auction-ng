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
import { SupportComposerService } from '../src/support/support-composer-service';
import { SupportTicketCheck } from '../src/support/support-ticket-check';
import { ServiceNoticeService } from '../src/support/service-notice-service';
import { limitedLogin } from './limited-login';
import { confirmStaffFixture } from './confirmed-staff';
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

describe('composer, cards and files (part 2b)', () => {
  const pdf = Buffer.from(
    '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[]/Count 0>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n',
    'latin1',
  );
  const take = async () => {
    const agent = await account('support', 'Kelechi Agent');
    const buyer = await account('buyer', 'Adaeze Okafor');
    const { id } = await chat(buyer);
    await act(agent.identity, id, { action: 'take' });
    return { agent, buyer, id };
  };

  it('keeps checked PDFs as downloads and refuses anything doubtful', async () => {
    const { agent, buyer, id } = await take();
    await support.send(agent.identity, id, {
      text: 'Here is your receipt.',
      files: [
        {
          mime: 'application/pdf',
          name: 'Receipt 12.pdf',
          data: pdf.toString('base64'),
        },
      ],
      idempotencyKey: randomUUID(),
    });
    const page = await support.messages(buyer.identity, id, 50);
    const file = page.items.flatMap((m) => m.attachments)[0];
    expect(file).toMatchObject({
      mime: 'application/pdf',
      name: 'Receipt 12.pdf',
      bytes: pdf.length,
      thumb: false,
    });
    const download = await fetch(`${url}/support/attachments/${file?.id}`, {
      headers: headers(buyer),
    });
    expect(download.status).toBe(200);
    expect(download.headers.get('content-type')).toBe('application/pdf');
    expect(download.headers.get('content-disposition')).toMatch(/^attachment;/);
    expect(download.headers.get('x-content-type-options')).toBe('nosniff');
    expect(Buffer.from(await download.arrayBuffer()).equals(pdf)).toBe(true);
    // Stored encrypted: the raw file never appears in the row.
    const stored = await auth.db.supportAttachment.findUniqueOrThrow({
      where: { id: file?.id },
    });
    expect(stored.kind).toBe('pdf');
    expect(
      Buffer.from(stored.contentCiphertext ?? []).includes(Buffer.from('%PDF')),
    ).toBe(false);

    // A real-sized statement (about 1 MB) is fine too.
    const big = Buffer.from(
      pdf
        .toString('latin1')
        .replace('trailer', '%' + 'x'.repeat(1_000_000) + '\ntrailer'),
      'latin1',
    );
    await support.send(agent.identity, id, {
      text: '',
      files: [
        {
          mime: 'application/pdf',
          name: 'Statement.pdf',
          data: big.toString('base64'),
        },
      ],
      idempotencyKey: randomUUID(),
    });
    expect(
      (await support.messages(agent.identity, id, 50)).items.some((m) =>
        m.attachments.some((a) => a.bytes === big.length),
      ),
    ).toBe(true);
    const refuse = async (bytes: Buffer, name = 'statement.pdf') =>
      expect(
        support.send(agent.identity, id, {
          text: '',
          files: [
            { mime: 'application/pdf', name, data: bytes.toString('base64') },
          ],
          idempotencyKey: randomUUID(),
        }),
      ).rejects.toThrow(/PDF could not be attached/);
    // A program renamed to .pdf, a PDF that runs a script, a cut-off PDF.
    await refuse(
      Buffer.concat([Buffer.from('MZ\x90\x00', 'latin1'), pdf]),
      'setup.pdf',
    );
    await refuse(
      Buffer.from(
        pdf
          .toString('latin1')
          .replace(
            '/Type/Catalog',
            '/Type/Catalog/OpenAction<</S/JavaScript/JS(app.alert(1))>>',
          ),
        'latin1',
      ),
    );
    await refuse(pdf.subarray(0, pdf.length - 8));
  });

  it('re-encodes images with a small preview, and hides files on private notes', async () => {
    const sharp = (await import('sharp')).default;
    const png = await sharp({
      create: { width: 1200, height: 900, channels: 3, background: '#1C2A6B' },
    })
      .png()
      .toBuffer();
    const { agent, buyer, id } = await take();
    await support.send(buyer.identity, id, {
      text: 'Photo of the box',
      images: [{ mime: 'image/png', data: png.toString('base64') }],
      idempotencyKey: randomUUID(),
    });
    const [image] = (
      await support.messages(agent.identity, id, 50)
    ).items.flatMap((m) => m.attachments);
    expect(image).toMatchObject({
      mime: 'image/webp',
      thumb: true,
      name: null,
    });
    const full = await support.attachment(agent.identity, image?.id ?? '');
    const thumb = await support.attachment(
      agent.identity,
      image?.id ?? '',
      'thumb',
    );
    const size = async (b: Buffer) => (await sharp(b).metadata()).width ?? 0;
    expect(await size(full.bytes)).toBe(1200);
    expect(await size(thumb.bytes)).toBe(320);
    expect(thumb.bytes.length).toBeLessThan(full.bytes.length);

    await support.send(agent.identity, id, {
      text: 'Private copy of the bank letter',
      internal: true,
      files: [
        {
          mime: 'application/pdf',
          name: 'bank.pdf',
          data: pdf.toString('base64'),
        },
      ],
      idempotencyKey: randomUUID(),
    });
    const note = (await support.messages(agent.identity, id, 50)).items.find(
      (m) => m.internal,
    );
    const noteFile = note?.attachments[0]?.id ?? '';
    await expect(
      support.attachment(buyer.identity, noteFile),
    ).rejects.toThrow();
    expect(
      (await support.messages(buyer.identity, id, 50)).items.some((m) =>
        m.attachments.some((a) => a.id === noteFile),
      ),
    ).toBe(false);
  });

  it('lets only the author change or delete a message, for five minutes, audited', async () => {
    const { agent, buyer, id } = await take();
    const colleague = await account('support');
    await support.send(agent.identity, id, {
      text: 'Your refund is ₦12,000.',
      idempotencyKey: randomUUID(),
    });
    const mine = (await support.messages(agent.identity, id, 50)).items.find(
      (m) => m.author === 'staff' && !m.internal,
    );
    if (!mine) throw Error('Missing fixture');
    expect(mine.editableUntil).not.toBeNull();
    // The buyer and colleagues see no edit window.
    expect(
      (await support.messages(buyer.identity, id, 50)).items.find(
        (m) => m.id === mine.id,
      )?.editableUntil,
    ).toBeNull();
    await expect(
      support.edit(colleague.identity, mine.id, { text: 'Hijacked' }),
    ).rejects.toThrow();
    await expect(
      support.edit(buyer.identity, mine.id, { text: 'Hijacked' }),
    ).rejects.toThrow();

    const edited = await support.edit(agent.identity, mine.id, {
      text: 'Your refund is ₦12,500.',
    });
    expect(edited).toMatchObject({
      text: 'Your refund is ₦12,500.',
      deleted: false,
    });
    expect(edited.editedAt).not.toBeNull();
    // The same change again is harmless and isn't audited twice.
    await support.edit(agent.identity, mine.id, {
      text: 'Your refund is ₦12,500.',
    });
    const audits = await auth.db.auditLog.findMany({
      where: { entityType: 'support_message', entityId: mine.id },
    });
    expect(audits.map((a) => a.action)).toEqual(['support.message_edited']);

    // Over HTTP, with strict input.
    const bad = await fetch(`${url}/support/messages/${mine.id}`, {
      method: 'PATCH',
      headers: headers(agent),
      body: JSON.stringify({ text: 'x', delete: true }),
    });
    expect(bad.status).toBe(400);
    const removed = await fetch(`${url}/support/messages/${mine.id}`, {
      method: 'PATCH',
      headers: headers(agent),
      body: JSON.stringify({ delete: true }),
    });
    expect(removed.status).toBe(200);
    expect(await removed.json()).toMatchObject({
      deleted: true,
      text: '',
      cards: [],
    });
    const seenByBuyer = (
      await support.messages(buyer.identity, id, 50)
    ).items.find((m) => m.id === mine.id);
    expect(seenByBuyer).toMatchObject({ deleted: true, text: '' });
    // Deleting again is fine; editing a deleted message isn't.
    await support.edit(agent.identity, mine.id, { delete: true });
    await expect(
      support.edit(agent.identity, mine.id, { text: 'Back again' }),
    ).rejects.toThrow(/deleted/);

    // After five minutes, no more changes.
    await support.send(agent.identity, id, {
      text: 'Old message',
      idempotencyKey: randomUUID(),
    });
    const old = (await support.messages(agent.identity, id, 50)).items.find(
      (m) => m.text === 'Old message',
    );
    await auth.db.supportMessage.update({
      where: { id: old?.id },
      data: { createdAt: new Date(Date.now() - 5 * 60_000 - 1000) },
    });
    await expect(
      support.edit(agent.identity, old?.id ?? '', { text: 'Too late' }),
    ).rejects.toThrow(/5 minutes/);
    expect(
      (await support.messages(agent.identity, id, 50)).items.find(
        (m) => m.id === old?.id,
      )?.editableUntil,
    ).toBeNull();
  });

  it('builds cards for the conversation buyer only: their invoice, wallet and bid position', async () => {
    const { agent, buyer, id } = await take();
    const other = await account();
    const mineInvoice = await ledger.db.invoice.create({
      data: {
        userId: buyer.identity.user.id,
        hammerTotalKobo: 1_200_000n,
        premiumKobo: 0n,
        lotFeeKobo: 0n,
        vatKobo: 0n,
        totalKobo: 1_200_000n,
        status: 'paid',
        paidAt: new Date(),
      },
    });
    const theirInvoice = await ledger.db.invoice.create({
      data: {
        userId: other.identity.user.id,
        hammerTotalKobo: 900_000n,
        premiumKobo: 0n,
        lotFeeKobo: 0n,
        vatKobo: 0n,
        totalKobo: 900_000n,
        status: 'paid',
        paidAt: new Date(),
      },
    });
    const category = await ledger.db.category.create({
      data: {
        name: `Support cards ${randomUUID().slice(0, 8)}`,
        slug: randomUUID(),
      },
    });
    const location = await ledger.db.location.create({
      data: {
        code: randomUUID().slice(0, 30),
        name: `Support cards ${randomUUID().slice(0, 8)}`,
        address: 'Lagos test',
        hours: {},
        capacityPerSlot: 20,
      },
    });
    const lot = await ledger.db.lot.create({
      data: {
        title: 'Samsung 55 inch TV, open box',
        description: 'Synthetic',
        condition: 'open_box',
        retailPriceKobo: 45_000_000n,
        startPriceKobo: 50_000n,
        status: 'open',
        startAt: new Date(Date.now() - 1000),
        endAt: new Date(Date.now() + 3_600_000),
        categoryId: category.id,
        locationId: location.id,
      },
    });
    await support.send(agent.identity, id, {
      text: `Your invoice https://giddydeal.ng/invoices/${mineInvoice.id} and the TV /lots/${lot.id}`,
      idempotencyKey: randomUUID(),
    });
    const sent = (await support.messages(buyer.identity, id, 50)).items.find(
      (m) => m.author === 'staff',
    );
    expect(sent?.cards).toEqual([
      { type: 'invoice', ref: mineInvoice.id },
      { type: 'lot', ref: lot.id },
    ]);
    const composer = app.get(SupportComposerService);
    const cards = await composer.cards(buyer.identity, id, {
      refs: `invoice:${mineInvoice.id},invoice:${theirInvoice.id},wallet:me,lot:${lot.id}`,
    });
    expect(cards.items[0]).toMatchObject({
      type: 'invoice',
      number: mineInvoice.number,
      totalKobo: 1_200_000,
    });
    // Someone else's invoice looks exactly like one that doesn't exist.
    expect(cards.items[1]).toEqual({ type: 'missing', ref: theirInvoice.id });
    expect(cards.items[2]).toMatchObject({ type: 'wallet', availableKobo: 0 });
    expect(cards.items[3]).toMatchObject({
      type: 'lot',
      title: 'Samsung 55 inch TV, open box',
      priceKobo: 50_000,
      state: 'live',
      position: null,
    });
    // Staff see the same cards, built for this conversation's buyer.
    const staffView = await composer.cards(agent.identity, id, {
      refs: `invoice:${mineInvoice.id}`,
    });
    expect(staffView.items[0]).toMatchObject({ type: 'invoice' });
    // Another buyer can't read cards from this conversation at all.
    const outsider = await fetch(
      `${url}/support/conversations/${id}/cards?refs=wallet:me`,
      { headers: headers(other) },
    );
    expect(outsider.status).toBe(404);
    const junk = await fetch(
      `${url}/support/conversations/${id}/cards?refs=user:${randomUUID()}`,
      { headers: headers(buyer) },
    );
    expect(junk.status).toBe(400);

    // Insert link: this buyer's invoices and wallet, never another buyer's.
    const found = await composer.linkSearch(agent.identity, {
      ticket: id,
      q: '',
    });
    expect(found.items.map((i) => i.path)).toContain(
      `/invoices/${mineInvoice.id}`,
    );
    expect(found.items.map((i) => i.path)).not.toContain(
      `/invoices/${theirInvoice.id}`,
    );
    expect(found.items.at(-1)).toMatchObject({
      type: 'wallet',
      path: '/wallet',
    });
    const byNumber = await composer.linkSearch(agent.identity, {
      ticket: id,
      q: lot.lotNumber,
    });
    expect(byNumber.items[0]).toMatchObject({ type: 'lot', label: lot.title });
  });

  it('keeps personal replies private, lets only leads share, and suggests by ticket', async () => {
    const agent = await account('support', 'Kelechi Agent');
    const colleague = await account('support', 'Bola Agent');
    const lead = await account('manager', 'Ngozi Lead');
    const composer = app.get(SupportComposerService);
    const title = 'Refund timeline ' + randomUUID().slice(0, 6);
    const personal = await composer.createReply(agent.identity, {
      title,
      body: 'Hi {first_name}, refunds reach your wallet within 24 hours.',
      categoryKey: 'refund',
    });
    expect(personal).toMatchObject({
      shared: false,
      canEdit: true,
      version: 0,
    });
    // A retry returns the same reply; a different text under the title doesn't.
    expect(
      (
        await composer.createReply(agent.identity, {
          title: title.toUpperCase(),
          body: 'Hi {first_name}, refunds reach your wallet within 24 hours.',
          categoryKey: 'refund',
        })
      ).id,
    ).toBe(personal.id);
    await expect(
      composer.createReply(agent.identity, { title, body: 'Something else' }),
    ).rejects.toThrow(/already exists/);
    // Colleagues never see it, and can't change it.
    const theirs = await composer.listReplies(colleague.identity, { q: title });
    expect(theirs.items).toHaveLength(0);
    await expect(
      composer.updateReply(colleague.identity, personal.id, {
        body: 'Changed',
        expectedVersion: 0,
      }),
    ).rejects.toThrow(/not found/i);

    // Sharing needs a team lead.
    await expect(
      composer.createReply(agent.identity, {
        title: 'Shared ' + title,
        body: 'For everyone',
        shared: true,
      }),
    ).rejects.toThrow(/team lead/);
    const shared = await composer.createReply(lead.identity, {
      title: 'Pickup hours ' + title,
      body: 'Pickup is open 9am to 5pm, Monday to Saturday.',
      categoryKey: 'pickup',
      shared: true,
    });
    const seen = await composer.listReplies(colleague.identity, {
      scope: 'shared',
      q: title,
    });
    expect(seen.items.map((r) => r.id)).toEqual([shared.id]);
    expect(seen.items[0]).toMatchObject({ canEdit: false, shared: true });
    expect(seen.canShare).toBe(false);
    await expect(
      composer.updateReply(colleague.identity, shared.id, {
        body: 'Changed',
        expectedVersion: 0,
      }),
    ).rejects.toThrow(/team lead/);
    // Version checks and archiving, audited.
    const changed = await composer.updateReply(agent.identity, personal.id, {
      body: 'Hi {first_name}, refunds reach your wallet within one day.',
      expectedVersion: 0,
    });
    expect(changed.version).toBe(1);
    await expect(
      composer.updateReply(agent.identity, personal.id, {
        archived: true,
        expectedVersion: 0,
      }),
    ).rejects.toThrow(/changed/);
    await composer.updateReply(agent.identity, personal.id, {
      archived: true,
      expectedVersion: 1,
    });
    expect(
      (await composer.listReplies(agent.identity, { scope: 'mine', q: title }))
        .items,
    ).toEqual([]);
    expect(
      (
        await composer.listReplies(agent.identity, {
          scope: 'archived',
          q: title,
        })
      ).items[0]?.id,
    ).toBe(personal.id);
    const trail = await auth.db.auditLog.findMany({
      where: { entityType: 'support_saved_reply', entityId: personal.id },
      orderBy: { createdAt: 'asc' },
    });
    expect(trail.map((a) => a.action)).toEqual([
      'support.saved_reply_created',
      'support.saved_reply_updated',
      'support.saved_reply_archived',
    ]);
    await composer.updateReply(agent.identity, personal.id, {
      archived: false,
      expectedVersion: 2,
    });

    // Suggestions: a refund ticket gets the refund reply first.
    const buyer = await account();
    const refundChat = await support.create(buyer.identity, {
      subject: 'Refund for my order',
      topic: 'wallet',
      text: 'When will my refund reach my wallet?',
      human: true,
      idempotencyKey: randomUUID(),
    });
    const suggested = await composer.suggest(agent.identity, refundChat.id);
    expect(suggested.items[0]?.id).toBe(personal.id);
    expect(suggested.items.length).toBeLessThanOrEqual(3);
    // Over HTTP, buyers can't reach saved replies.
    const denied = await fetch(`${url}/admin/support/saved-replies`, {
      headers: headers(buyer),
    });
    expect(denied.status).toBe(403);
  });
});

describe('assistant, help articles and ratings (part 3a)', () => {
  const messages = async (who: Account, id: string) =>
    (await support.messages(who.identity, id, 50)).items;
  const assistantSays = async (who: Account, id: string) =>
    (await messages(who, id)).filter((m) => m.author === 'assistant');
  async function topUp(buyer: Account, status: 'credited' | 'pending') {
    const wallet = await ledger.openWallet(buyer.identity.user.id);
    return auth.db.payment.create({
      data: {
        userId: buyer.identity.user.id,
        walletId: wallet.id,
        provider: 'paystack',
        providerRef: 'test-dva-' + randomUUID(),
        amountKobo: 10_000_000n,
        fundingMethod: 'bank_transfer',
        feePolicy: 'paystack-dva-v1',
        feeKobo: 0n,
        creditKobo: 10_000_000n,
        status,
        verifiedAt: new Date(),
      },
    });
  }
  const start = (buyer: Account, choice: string, text: string) =>
    support.create(buyer.identity, {
      subject: text,
      topic: 'payments',
      text,
      choice,
      idempotencyKey: randomUUID(),
    });

  it('greets the buyer by first name with the topics', async () => {
    const buyer = await account('buyer', 'Kelechi Uba');
    const res = await fetch(`${url}/support/assistant/greeting`, {
      headers: headers(buyer),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      text: string;
      actions: { id: string }[];
    };
    expect(body.text).toContain('Hi Kelechi');
    expect(body.actions.map((a) => a.id)).toContain('topup');
    // Staff don't get a buyer greeting.
    const agent = await account('support');
    expect(
      (
        await fetch(`${url}/support/assistant/greeting`, {
          headers: headers(agent),
        })
      ).status,
    ).toBe(403);
  });

  it('finds a credited top-up and shows it only to that buyer', async () => {
    const buyer = await account('buyer', 'Kelechi Uba');
    const payment = await topUp(buyer, 'credited');
    const { id } = await start(buyer, 'topup', 'Top-up not showing');
    const said = await assistantSays(buyer, id);
    expect(said[0]?.text).toContain('Hi Kelechi');
    const found = said.at(-1);
    expect(found?.text).toContain('₦100,000');
    expect(found?.cards).toEqual([
      { type: 'transfer', ref: 'p-' + payment.id },
    ]);
    expect(found?.actions.map((a) => a.id)).toEqual([
      'helped:yes',
      'helped:no',
    ]);
    const cards = await fetch(
      `${url}/support/conversations/${id}/cards?refs=transfer:p-${payment.id}`,
      { headers: headers(buyer) },
    );
    expect(
      ((await cards.json()) as { items: unknown[] }).items[0],
    ).toMatchObject({
      type: 'transfer',
      amountKobo: 10_000_000,
      credited: true,
    });
    // Another buyer naming the same transfer in their own chat sees nothing.
    const other = await account();
    const theirs = await start(other, 'other', 'Something else');
    const peek = await fetch(
      `${url}/support/conversations/${theirs.id}/cards?refs=transfer:p-${payment.id}`,
      { headers: headers(other) },
    );
    expect(((await peek.json()) as { items: unknown[] }).items[0]).toEqual({
      type: 'missing',
      ref: 'p-' + payment.id,
    });
    // Saying it helped solves it without a person.
    await support.send(buyer.identity, id, {
      text: '',
      choice: 'helped:yes',
      idempotencyKey: randomUUID(),
    });
    const solved = await row(id);
    expect(solved.state).toBe('solved');
    expect(solved.handedOverAt).toBeNull();
    const events = await auth.db.supportTicketEvent.findMany({
      where: { conversationId: id, type: 'assistant' },
    });
    expect(events.map((e) => e.data)).toEqual(
      expect.arrayContaining([
        { flow: 'topup', outcome: 'started' },
        { flow: 'topup', outcome: 'solved' },
      ]),
    );
  });

  it('flags money received but not credited, then hands over with it', async () => {
    const buyer = await account();
    await topUp(buyer, 'pending');
    const { id } = await start(buyer, 'topup', 'Top-up not showing');
    let c = await row(id);
    expect(c.state).toBe('assistant');
    expect(c.priority).toBe('high');
    expect(c.tags).toContain('missed-webhook');
    expect(c.categoryKey).toBe('topup');
    await support.send(buyer.identity, id, {
      text: '',
      choice: 'human',
      idempotencyKey: randomUUID(),
    });
    c = await row(id);
    expect(c.state).toBe('waiting');
    expect(c.slaFirstDueAt).not.toBeNull();
    // Place in line while waiting.
    const status = await support.chatStatus(buyer.identity, id);
    expect(status.queue?.position).toBeGreaterThanOrEqual(1);
    expect(status.rating.canRate).toBe(false);
  });

  // 2026-12-07: a refund chat about an order is a dispute on that order.
  it('opens a dispute when the refund flow hands over, once per order', async () => {
    const buyer = await account();
    const inv = await ledger.db.invoice.create({
      data: {
        userId: buyer.identity.user.id,
        hammerTotalKobo: 1_200_000n,
        premiumKobo: 0n,
        lotFeeKobo: 0n,
        vatKobo: 0n,
        totalKobo: 1_200_000n,
        status: 'paid',
        paidAt: new Date(),
      },
    });
    const refund = async () => {
      const { id } = await start(buyer, 'refund', 'Item problem');
      for (const choice of [
        'invoice:' + inv.id,
        'reason:damaged',
        'photos:skip',
      ])
        await support.send(buyer.identity, id, {
          text: '',
          choice,
          idempotencyKey: randomUUID(),
        });
      return id;
    };
    const id = await refund();
    expect((await row(id)).state).toBe('waiting');
    expect(
      await auth.db.invoiceDispute.findMany({ where: { invoiceId: inv.id } }),
    ).toEqual([
      expect.objectContaining({
        conversationId: id,
        openedById: buyer.identity.user.id,
      }),
    ]);
    expect(
      await auth.db.supportTicketEvent.count({
        where: { conversationId: id, type: 'dispute' },
      }),
    ).toBe(1);
    // Staff see the order on the ticket.
    const agent = await account('support');
    const detail = (await (
      await fetch(`${url}/admin/support/tickets/${id}`, {
        headers: headers(agent),
      })
    ).json()) as { dispute: { invoiceNumber: string; disputed: boolean } };
    expect(detail.dispute).toMatchObject({
      invoiceNumber: inv.number,
      disputed: true,
    });
    // A second chat about the same order while the first is open adds none.
    await refund();
    expect(
      await auth.db.invoiceDispute.count({ where: { invoiceId: inv.id } }),
    ).toBe(1);
  });

  it('only accepts a quick reply the assistant just offered', async () => {
    const buyer = await account();
    const { id } = await start(buyer, 'other', 'Something else');
    await expect(
      support.send(buyer.identity, id, {
        text: '',
        choice: 'invoice:' + randomUUID(),
        idempotencyKey: randomUUID(),
      }),
    ).rejects.toThrow('no longer available');
    // Account changes always go to a person.
    const other = await account();
    const acc = await start(other, 'account', 'My account');
    const c = await row(acc.id);
    expect(c.state).toBe('waiting');
    expect(c.categoryKey).toBe('account');
  });

  it('serves published help articles and searches them', async () => {
    const list = await fetch(`${url}/help/articles`);
    expect(list.status).toBe(200);
    expect(list.headers.get('cache-control')).toContain('max-age=60');
    const page = (await list.json()) as {
      items: { slug: string }[];
      topics: { id: string; count: number }[];
    };
    expect(page.items.length).toBeGreaterThan(10);
    expect(page.topics.find((t) => t.id === 'bidding')?.count).toBeGreaterThan(
      0,
    );
    const found = (await (
      await fetch(
        `${url}/help/articles?q=${encodeURIComponent('withdraw money')}`,
      )
    ).json()) as { items: { topic: string }[] };
    expect(found.items.length).toBeGreaterThan(0);
    const one = await fetch(`${url}/help/articles/${page.items[0]?.slug}`);
    expect(
      ((await one.json()) as { body: unknown[] }).body.length,
    ).toBeGreaterThan(0);
    expect((await fetch(`${url}/help/articles/no-such-article`)).status).toBe(
      404,
    );
  });

  it('lets team leads write help articles; drafts stay private', async () => {
    const agent = await account('support');
    const lead = await account('manager', 'Ngozi Lead');
    const article = {
      slug: 'test-article-' + randomUUID().slice(0, 8),
      topic: 'pickup',
      title: 'Can my brother collect for me?',
      body: [{ kind: 'text', text: 'Yes. Send us his full name first.' }],
      keywords: 'collect brother someone else',
    };
    const denied = await fetch(`${url}/admin/support/help-articles`, {
      method: 'POST',
      headers: headers(agent),
      body: JSON.stringify(article),
    });
    expect(denied.status).toBe(403);
    const created = await fetch(`${url}/admin/support/help-articles`, {
      method: 'POST',
      headers: headers(lead),
      body: JSON.stringify(article),
    });
    expect(created.status).toBe(200);
    const saved = (await created.json()) as {
      id: string;
      version: number;
      published: boolean;
    };
    expect(saved.published).toBe(false);
    expect((await fetch(`${url}/help/articles/${article.slug}`)).status).toBe(
      404,
    );
    const publish = await fetch(
      `${url}/admin/support/help-articles/${saved.id}`,
      {
        method: 'PATCH',
        headers: headers(lead),
        body: JSON.stringify({
          published: true,
          expectedVersion: saved.version,
        }),
      },
    );
    expect(publish.status).toBe(200);
    expect((await fetch(`${url}/help/articles/${article.slug}`)).status).toBe(
      200,
    );
    const stale = await fetch(
      `${url}/admin/support/help-articles/${saved.id}`,
      {
        method: 'PATCH',
        headers: headers(lead),
        body: JSON.stringify({
          title: 'Old copy',
          expectedVersion: saved.version,
        }),
      },
    );
    expect(stale.status).toBe(409);
    expect(
      await auth.db.auditLog.count({
        where: { entityType: 'help_article', entityId: saved.id },
      }),
    ).toBe(2);
    // The new article shows as a card in chat, and the assistant finds it.
    const buyer = await account();
    const { id } = await start(buyer, 'other', 'Something else');
    await support.send(buyer.identity, id, {
      text: 'can my brother collect',
      idempotencyKey: randomUUID(),
    });
    const said = await assistantSays(buyer, id);
    expect(said.flatMap((m) => m.cards)).toContainEqual({
      type: 'article',
      ref: article.slug,
    });
  });

  it('lets team leads switch flows and change words; agents only read', async () => {
    const agent = await account('support');
    const lead = await account('manager');
    const settings = (await (
      await fetch(`${url}/admin/support/assistant`, { headers: headers(agent) })
    ).json()) as {
      canEdit: boolean;
      items: { key: string; version: number }[];
    };
    expect(settings.canEdit).toBe(false);
    const pickup = settings.items.find((i) => i.key === 'pickup');
    expect(
      (
        await fetch(`${url}/admin/support/assistant/pickup`, {
          method: 'PATCH',
          headers: headers(agent),
          body: JSON.stringify({
            enabled: false,
            expectedVersion: pickup?.version,
          }),
        })
      ).status,
    ).toBe(403);
    const bad = await fetch(`${url}/admin/support/assistant/pickup`, {
      method: 'PATCH',
      headers: headers(lead),
      body: JSON.stringify({
        copy: { nonsense: 'x' },
        expectedVersion: pickup?.version,
      }),
    });
    expect(bad.status).toBe(409);
    const off = await fetch(`${url}/admin/support/assistant/pickup`, {
      method: 'PATCH',
      headers: headers(lead),
      body: JSON.stringify({
        enabled: false,
        expectedVersion: pickup?.version,
      }),
    });
    expect(off.status).toBe(200);
    const buyer = await account();
    const greeting = await support.assistantGreeting(buyer.identity);
    expect(greeting.actions.map((a) => a.id)).not.toContain('pickup');
    // Turn it back on for the other tests.
    const now = (await (
      await fetch(`${url}/admin/support/assistant`, { headers: headers(lead) })
    ).json()) as { items: { key: string; version: number }[] };
    await fetch(`${url}/admin/support/assistant/pickup`, {
      method: 'PATCH',
      headers: headers(lead),
      body: JSON.stringify({
        enabled: true,
        expectedVersion: now.items.find((i) => i.key === 'pickup')?.version,
      }),
    });
  });

  it('asks for a rating when solved and takes it once', async () => {
    const agent = await account('support', 'Tunde Adeyemi');
    const buyer = await account();
    const { id } = await chat(buyer);
    await act(agent.identity, id, { action: 'take' });
    const joined = (await messages(buyer, id)).find(
      (m) => m.author === 'system',
    );
    expect(joined?.text).toMatch(
      /^Tunde Adeyemi joined at \d\d:\d\d · waited /,
    );
    const early = await fetch(`${url}/support/conversations/${id}/rating`, {
      method: 'POST',
      headers: headers(buyer),
      body: JSON.stringify({ stars: 5, idempotencyKey: randomUUID() }),
    });
    expect(early.status).toBe(409);
    await act(agent.identity, id, { action: 'state', state: 'solved' });
    const asked = (await assistantSays(buyer, id)).at(-1);
    expect(asked?.text).toContain('How did we do?');
    expect((await support.chatStatus(buyer.identity, id)).rating.canRate).toBe(
      true,
    );
    const rate = (stars: number) =>
      fetch(`${url}/support/conversations/${id}/rating`, {
        method: 'POST',
        headers: headers(buyer),
        body: JSON.stringify({
          stars,
          comment: 'Quick and kind.',
          idempotencyKey: randomUUID(),
        }),
      });
    const first = await rate(5);
    expect(first.status).toBe(200);
    expect(((await first.json()) as { rating: unknown }).rating).toEqual({
      canRate: false,
      stars: 5,
    });
    expect((await rate(5)).status).toBe(200);
    expect((await rate(3)).status).toBe(409);
    const c = await row(id);
    expect(c.rating).toBe(5);
    expect(
      Buffer.from(c.ratingCommentCiphertext ?? []).includes(
        Buffer.from('kind'),
      ),
    ).toBe(false);
    // Nobody else can rate it.
    const other = await account();
    const theirs = await fetch(`${url}/support/conversations/${id}/rating`, {
      method: 'POST',
      headers: headers(other),
      body: JSON.stringify({ stars: 1, idempotencyKey: randomUUID() }),
    });
    expect(theirs.status).toBe(404);
  });

  it('emails replies at most once in ten minutes, and not while the buyer is online', async () => {
    const agent = await account('support', 'Tunde Adeyemi');
    const buyer = await account();
    const { id } = await chat(buyer);
    await act(agent.identity, id, { action: 'take' });
    const reply = (text: string) =>
      support.send(agent.identity, id, { text, idempotencyKey: randomUUID() });
    const notices = (channel: string) =>
      auth.db.notification.count({
        where: { reference: { startsWith: `support:${id}:` }, channel },
      });
    support.buyerOnline = async () => true;
    try {
      await reply('Checking now.');
      expect(await notices('email')).toBe(0);
    } finally {
      support.buyerOnline = async () => false;
    }
    await reply('Found it.');
    await reply('It will show in 30 minutes.');
    expect(await notices('email')).toBe(1);
    support.buyerOnline = undefined;
  });

  // 2026-12-07: a buyer with the site open on another page still hears.
  it('puts a reply in the bell while the buyer is online, once per ticket, cleared by reading', async () => {
    const agent = await account('support', 'Tunde Adeyemi');
    const buyer = await account();
    const { id } = await chat(buyer);
    await act(agent.identity, id, { action: 'take' });
    const reply = (text: string) =>
      support.send(agent.identity, id, { text, idempotencyKey: randomUUID() });
    const unread = async () =>
      (
        (await (
          await fetch(`${url}/support/unread`, { headers: headers(buyer) })
        ).json()) as { total: number }
      ).total;
    const before = await unread();
    support.buyerOnline = async () => true;
    try {
      await reply('Your top-up has landed. Check your wallet now please.');
      await reply('Anything else?');
    } finally {
      support.buyerOnline = undefined;
    }
    const rows = await auth.db.notification.findMany({
      where: { reference: { startsWith: `support:${id}:` } },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      channel: 'in_app',
      status: 'sent',
      template: 'support-v1',
      readAt: null,
    });
    // The bell says who replied and how it starts, and opens the chat.
    const bell = (await (
      await fetch(`${url}/buyers/notifications?limit=10`, {
        headers: headers(buyer),
      })
    ).json()) as { items: { title: string; href: string }[] };
    expect(bell.items[0]).toMatchObject({
      title:
        'Tunde replied: Your top-up has landed. Check your wallet now please.',
      href: `/customer-service?conversation=${id}`,
    });
    // Red count: both replies, only for this buyer.
    expect((await unread()) - before).toBe(2);
    const stranger = await account();
    expect(
      (
        (await (
          await fetch(`${url}/support/unread`, { headers: headers(stranger) })
        ).json()) as { total: number }
      ).total,
    ).toBe(0);
    expect(
      (await fetch(`${url}/support/unread`, { headers: headers(agent) }))
        .status,
    ).toBe(403);
    // Reading the whole chat clears the bell and the count.
    const { items } = await support.messages(buyer.identity, id, 50);
    const last = items.at(-1);
    if (!last) throw Error('Missing fixture');
    await support.seen(buyer.identity, id, last.sequence);
    expect(
      (
        await auth.db.notification.findFirstOrThrow({
          where: { id: rows[0]?.id },
        })
      ).readAt,
    ).not.toBeNull();
    // Their only chat is read, greeting included.
    expect(await unread()).toBe(0);
    // A new reply after reading gives a new notice.
    support.buyerOnline = async () => true;
    try {
      await reply('Glad it worked.');
    } finally {
      support.buyerOnline = undefined;
    }
    expect(
      await auth.db.notification.count({
        where: { reference: { startsWith: `support:${id}:` }, readAt: null },
      }),
    ).toBe(1);
  });
});

describe('buyer Help home (part 3b)', () => {
  type Home = {
    conversations: {
      id: string;
      subject: string;
      state: string;
      agentName: string | null;
      preview: string;
      previewFrom: string;
      unread: number;
    }[];
    replyMinutes: number | null;
    closedNote: string | null;
  };
  const home = async (who: Account) => {
    const response = await fetch(`${url}/support/home`, {
      headers: headers(who),
    });
    return { status: response.status, body: (await response.json()) as Home };
  };

  it('lists only my conversations, open first, with unread replies and the latest message', async () => {
    const agent = await account('support', 'Tunde Adeyemi');
    const buyer = await account();
    const other = await account();
    const theirs = await chat(other);
    const older = await chat(buyer);
    await act(agent.identity, older.id, { action: 'take' });
    await act(agent.identity, older.id, { action: 'state', state: 'solved' });
    const open = await chat(buyer);
    await act(agent.identity, open.id, { action: 'take' });
    await support.send(agent.identity, open.id, {
      text: 'Good morning, I can see your ₦100,000.',
      idempotencyKey: randomUUID(),
    });
    // Private notes are never shown or counted.
    await support.send(agent.identity, open.id, {
      text: 'Internal: check the webhook log.',
      internal: true,
      idempotencyKey: randomUUID(),
    });

    const { status, body } = await home(buyer);
    expect(status).toBe(200);
    const ids = body.conversations.map((c) => c.id);
    expect(ids).toEqual([open.id, older.id]);
    expect(ids).not.toContain(theirs.id);
    const first = body.conversations[0];
    expect(first?.agentName).toBe('Tunde');
    expect(first?.previewFrom).toBe('staff');
    expect(first?.preview).toContain('I can see your ₦100,000');
    expect(first?.preview).not.toContain('webhook');
    expect(first?.unread).toBeGreaterThanOrEqual(1);
    expect(body.conversations[1]?.state).toBe('solved');

    // Reading the chat clears the badge.
    const page = (await support.messages(buyer.identity, open.id, 50)).items;
    const last = page.at(-1);
    if (!last) throw Error('Missing fixture');
    await support.seen(buyer.identity, open.id, last.sequence);
    const after = await home(buyer);
    expect(after.body.conversations[0]?.unread).toBe(0);
  });

  it('is for buyers only, and empty for a new buyer', async () => {
    const agent = await account('support');
    expect((await home(agent)).status).toBe(403);
    const fresh = await home(await account());
    expect(fresh.status).toBe(200);
    expect(fresh.body.conversations).toEqual([]);
    expect((await fetch(`${url}/support/home`)).status).toBe(401);
  });

  it('includes article bodies only when asked', async () => {
    type Page = { items: { slug: string; body?: unknown[] }[] };
    const plain = (await (
      await fetch(`${url}/help/articles?limit=5`)
    ).json()) as Page;
    expect(plain.items[0]).not.toHaveProperty('body');
    const full = (await (
      await fetch(`${url}/help/articles?limit=5&full=1`)
    ).json()) as Page;
    expect(full.items.length).toBeGreaterThan(0);
    expect(Array.isArray(full.items[0]?.body)).toBe(true);
    expect((await fetch(`${url}/help/articles?full=yes`)).status).toBe(400);
  });
});

describe('clearing chats 2 years after they close (part 4)', () => {
  const pdf = Buffer.from(
    '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[]/Count 0>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n',
    'latin1',
  );
  // Close a ticket and move its closing date back.
  const closeAgo = async (id: string, days: number) => {
    await auth.db.$executeRaw`UPDATE support_conversations
      SET state = 'closed', closed_at = now() - make_interval(days => ${days}),
          solved_at = now() - make_interval(days => ${days})
      WHERE id = ${id}::uuid`;
  };
  const fullTicket = async () => {
    const sharp = (await import('sharp')).default;
    const png = await sharp({
      create: { width: 40, height: 30, channels: 3, background: '#1C2A6B' },
    })
      .png()
      .toBuffer();
    const agent = await account('support', 'Tunde Adeyemi');
    const buyer = await account('buyer', 'Chiamaka Eze');
    const { id } = await chat(buyer);
    await act(agent.identity, id, { action: 'take' });
    await support.send(buyer.identity, id, {
      text: 'My phone is 08031234567, the box arrived broken',
      images: [{ mime: 'image/png', data: png.toString('base64') }],
      idempotencyKey: randomUUID(),
    });
    await support.send(agent.identity, id, {
      text: 'Sorry Chiamaka, here is the receipt.',
      files: [
        {
          mime: 'application/pdf',
          name: 'Receipt.pdf',
          data: pdf.toString('base64'),
        },
      ],
      idempotencyKey: randomUUID(),
    });
    await support.send(agent.identity, id, {
      text: 'Internal: buyer sounded upset',
      internal: true,
      idempotencyKey: randomUUID(),
    });
    // A staff edit leaves the old text in the audit log.
    const mine = (await support.messages(agent.identity, id, 50)).items.find(
      (m) => m.text.startsWith('Sorry Chiamaka'),
    );
    if (!mine) throw Error('Missing fixture');
    await support.edit(agent.identity, mine.id, {
      text: 'Sorry Chiamaka, the receipt is attached.',
    });
    await act(agent.identity, id, { action: 'state', state: 'solved' });
    await fetch(`${url}/support/conversations/${id}/rating`, {
      method: 'POST',
      headers: headers(buyer),
      body: JSON.stringify({
        stars: 4,
        comment: 'Tunde was kind',
        idempotencyKey: randomUUID(),
      }),
    });
    // One file lives in private storage, as in production.
    const file = await auth.db.supportAttachment.findFirstOrThrow({
      where: { message: { conversationId: id }, kind: 'image' },
    });
    const key = `support/${id}/${file.id}`;
    await auth.db.supportAttachment.update({
      where: { id: file.id },
      data: { objectKey: key, contentCiphertext: null },
    });
    return { agent, buyer, id, key, editedId: mine.id };
  };
  const store = (failFirst = false) => {
    const deleted: string[] = [];
    let failed = !failFirst;
    return {
      deleted,
      store: {
        presign: async () => '',
        read: async () => Buffer.alloc(0),
        write: async () => '',
        async deletePrivate(key: string) {
          if (!failed) {
            failed = true;
            throw Error('R2 is down');
          }
          deleted.push(key);
        },
      },
    };
  };

  it('clears content, files and the buyer link; keeps the figures', async () => {
    const { buyer, agent, id, key, editedId } = await fullTicket();
    const recent = await fullTicket();
    const open = await chat(await account());
    const before = await row(id);
    await closeAgo(id, 731);
    await closeAgo(recent.id, 365);
    const { SupportRetentionService, SUPPORT_CLEARED_SUBJECT } =
      await import('../src/support/support-retention');
    const files = store();
    const retention = new SupportRetentionService(ledger, files.store);
    const result = await retention.run(true);
    expect(result?.cleared).toBe(1);
    expect(files.deleted).toEqual([key]);

    const after = await row(id);
    expect(after.anonymisedAt).not.toBeNull();
    expect(after.buyerId).toBeNull();
    expect(after.createdById).toBeNull();
    expect(after.ratingCommentCiphertext).toBeNull();
    expect(after.tags).toEqual([]);
    expect(after.assistantState).toEqual({});
    // Numbers stay.
    expect(after.number).toBe(before.number);
    expect(after.ticketNo).toBe(before.ticketNo);
    expect(after.rating).toBe(4);
    expect(after.categoryKey).toBe(before.categoryKey);
    expect(after.priority).toBe(before.priority);
    expect(after.firstRepliedAt).toEqual(before.firstRepliedAt);
    expect(after.createdAt).toEqual(before.createdAt);
    expect(after.assigneeId).toBe(before.assigneeId);

    const { decryptPii } = await import('../src/security/pii');
    expect(
      decryptPii(Buffer.from(after.subjectCiphertext), 'support-text'),
    ).toBe(SUPPORT_CLEARED_SUBJECT);
    const messages = await auth.db.supportMessage.findMany({
      where: { conversationId: id },
    });
    expect(messages.length).toBeGreaterThan(3);
    for (const m of messages) {
      expect(decryptPii(Buffer.from(m.bodyCiphertext), 'support-text')).toBe(
        '',
      );
      expect(m.cards).toEqual([]);
      expect(m.actions).toEqual([]);
    }
    expect(
      await auth.db.supportAttachment.count({
        where: { message: { conversationId: id } },
      }),
    ).toBe(0);
    const audit = await auth.db.auditLog.findFirstOrThrow({
      where: { entityType: 'support_message', entityId: editedId },
    });
    expect(audit.beforeCiphertext).toBeNull();
    expect(audit.afterCiphertext).toBeNull();
    expect(audit.actorId).toBe(agent.identity.user.id);
    const emails = await auth.db.notification.findMany({
      where: { reference: { startsWith: `support:${id}:` } },
    });
    expect(emails.length).toBeGreaterThan(0);
    for (const e of emails)
      expect(
        JSON.parse(
          decryptPii(Buffer.from(e.payloadCiphertext), 'notification'),
        ),
      ).toEqual({});
    for (const e of await auth.db.supportTicketEvent.findMany({
      where: { conversationId: id },
    }))
      expect(JSON.stringify(e.data)).not.toMatch(/upset|kind|Chiamaka|0803/);

    // Others are left alone.
    expect((await row(recent.id)).anonymisedAt).toBeNull();
    expect((await row(recent.id)).buyerId).toBe(recent.buyer.identity.user.id);
    expect((await row(open.id)).anonymisedAt).toBeNull();

    // The buyer no longer sees it; staff are told it was cleared.
    const home = (await (
      await fetch(`${url}/support/home`, { headers: headers(buyer) })
    ).json()) as { conversations: { id: string }[] };
    expect(home.conversations.map((c) => c.id)).not.toContain(id);
    expect(
      (
        await fetch(`${url}/support/conversations/${id}`, {
          headers: headers(buyer),
        })
      ).status,
    ).toBe(404);
    const staffView = await fetch(`${url}/admin/support/tickets/${id}`, {
      headers: headers(agent),
    });
    expect(staffView.status).toBe(410);
    const send = await fetch(`${url}/support/conversations/${id}/messages`, {
      method: 'POST',
      headers: headers(agent),
      body: JSON.stringify({ text: 'Hello?', idempotencyKey: randomUUID() }),
    });
    expect(send.status).toBe(410);
    const action = await fetch(`${url}/admin/support/tickets/${id}/actions`, {
      method: 'POST',
      headers: headers(agent),
      body: JSON.stringify({
        action: 'priority',
        priority: 'high',
        expectedVersion: after.version,
        idempotencyKey: randomUUID(),
      }),
    });
    expect(action.status).toBe(410);

    // Running again changes nothing.
    const again = await retention.run(true);
    expect(again?.cleared).toBe(0);
    expect((await row(id)).anonymisedAt).toEqual(after.anonymisedAt);
  });

  it('keeps figures counting cleared tickets', async () => {
    const agent = await account('support', 'Figures Agent');
    const figures = async () => {
      const k = await tickets.kpis(agent.identity);
      return {
        rating: k.rating,
        ratings: k.ratings,
        firstReplyChatSeconds: k.firstReplyChatSeconds,
        solvedByAssistantPercent: k.solvedByAssistantPercent,
      };
    };
    const { id } = await fullTicket();
    const before = await figures();
    const dates = await row(id);
    const { SupportRetentionService } =
      await import('../src/support/support-retention');
    // Clear it, then put its recent dates back so the 7- and 30-day
    // figures still include it.
    await closeAgo(id, 800);
    await new SupportRetentionService(ledger, store().store).run(true);
    expect((await row(id)).anonymisedAt).not.toBeNull();
    await auth.db.$executeRaw`UPDATE support_conversations
      SET closed_at = now(), solved_at = ${dates.solvedAt} WHERE id = ${id}::uuid`;
    expect(await figures()).toEqual(before);
  });

  it('waits while a refund request on the ticket is open', async () => {
    const { id, buyer, agent } = await fullTicket();
    await closeAgo(id, 731);
    const [invoice] = await auth.db.$queryRaw<{ id: string }[]>`
      INSERT INTO invoices (user_id, hammer_total_kobo, premium_kobo,
        lot_fee_kobo, vat_kobo, total_kobo)
      VALUES (${buyer.identity.user.id}::uuid, 0, 0, 0, 0, 0) RETURNING id`;
    if (!invoice) throw Error('Missing fixture');
    const requestId = randomUUID();
    await auth.db.$executeRaw`INSERT INTO refund_requests
      (id, invoice_id, requested_by_id, reason, amount_kobo, ticket_id)
      VALUES (${requestId}::uuid, ${invoice.id}::uuid,
        ${agent.identity.user.id}::uuid, 'damaged', 100, ${id}::uuid)`;
    const { SupportRetentionService } =
      await import('../src/support/support-retention');
    const retention = new SupportRetentionService(ledger, store().store);
    expect((await retention.run(true))?.cleared).toBe(0);
    expect((await row(id)).anonymisedAt).toBeNull();
    await auth.db.$executeRaw`UPDATE refund_requests SET status = 'rejected',
      decided_by_id = ${agent.identity.user.id}::uuid, decided_at = now()
      WHERE id = ${requestId}::uuid`;
    expect((await retention.run(true))?.cleared).toBe(1);
    expect((await row(id)).anonymisedAt).not.toBeNull();
  });

  it('tries a failed file delete again, and can be paused', async () => {
    const { id, key } = await fullTicket();
    await closeAgo(id, 740);
    const { SupportRetentionService } =
      await import('../src/support/support-retention');
    const files = store(true);
    const retention = new SupportRetentionService(ledger, files.store);
    const first = await retention.run(true);
    expect(first?.cleared).toBe(1);
    expect(first?.filesPending).toBe(1);
    expect(files.deleted).toEqual([]);
    const second = await retention.run(true);
    expect(second?.files).toBe(1);
    expect(files.deleted).toEqual([key]);

    const paused = await fullTicket();
    await closeAgo(paused.id, 740);
    process.env.SUPPORT_RETENTION_ENABLED = 'false';
    try {
      expect(await retention.run(true)).toBeNull();
      expect((await row(paused.id)).anonymisedAt).toBeNull();
    } finally {
      delete process.env.SUPPORT_RETENTION_ENABLED;
    }
  });
});

describe('ticket check (2026-12-17)', () => {
  const ids = (c: { findings: { id: string }[] }) =>
    c.findings.map((f) => f.id);
  // A namespace of its own, so a pause row here never meets another test.
  const checker = (ns = 'check-' + randomUUID()) =>
    new SupportTicketCheck(ledger, ns);
  let agent: Account, admin: Account;
  beforeAll(async () => {
    // Earlier tests in this file use up the sign-up limit; this database is
    // a throwaway one, so start the count again.
    await auth.db.$executeRaw`DELETE FROM auth_rate_limits`;
    agent = await account('support');
    admin = await account('admin');
  });

  it('says nothing is wrong for a buyer with no problems', async () => {
    const buyer = await account();
    const { id } = await chat(buyer);
    const check = await checker().check(agent.identity, id);
    expect(check.findings).toEqual([
      {
        id: 'clear',
        tone: 'green',
        text: 'Nothing unusual in our records for this buyer.',
        guide: null,
      },
    ]);
  });

  it('lists what the records show, linked to guides, without risk reasons', async () => {
    const buyer = await account();
    const { id } = await chat(buyer);
    const userId = buyer.identity.user.id;
    const wallet = await ledger.openWallet(userId);
    const lockedUntil = new Date(Date.now() + 30 * 60_000);
    await auth.db.buyerSignInGuard.create({
      data: {
        emailHash: hashPii(buyer.email, 'email'),
        deviceHash: 'synthetic-device',
        failedAttempts: 5,
        lockLevel: 1,
        lockedUntil,
        lastFailedAt: new Date(),
      },
    });
    await auth.db.user.update({
      where: { id: userId },
      data: { status: 'suspended', emailStatus: 'bounced' },
    });
    await auth.db.walletFreeze.create({
      data: {
        walletId: wallet.id,
        reason: 'Synthetic secret freeze reason',
        frozenById: admin.identity.user.id,
        freezeKey: randomUUID(),
      },
    });
    const day = new Date(Date.UTC(2026, 11, 16));
    await auth.db.reconciliationDay.upsert({
      where: { day },
      create: { day },
      update: {},
    });
    await auth.db.reconciliationException.create({
      data: {
        day,
        reference: 'synthetic-' + randomUUID(),
        direction: 'in',
        source: 'topup',
        kind: 'missing_ours',
        reason: 'Paystack received this payment, but it isn’t recorded here.',
        paystackKobo: 2_500_000n,
        userId,
      },
    });
    await auth.db.payment.create({
      data: {
        userId,
        walletId: wallet.id,
        provider: 'paystack',
        providerRef: 'test-card-' + randomUUID(),
        amountKobo: 1_000_000n,
        status: 'pending',
      },
    });

    const check = await checker().check(agent.identity, id);
    expect(ids(check)).toEqual([
      'unmatched',
      'suspended',
      'wallet-frozen',
      'sign-in-locked',
      'email-bounced',
      'top-up',
    ]);
    const byId = Object.fromEntries(check.findings.map((f) => [f.id, f]));
    expect(byId.unmatched?.text).toContain('₦25,000');
    expect(byId.unmatched?.guide).toBe('top-up-missing');
    expect(byId['sign-in-locked']?.guide).toBe('sign-in-locked');
    expect(byId['top-up']).toMatchObject({ tone: 'yellow' });
    expect(JSON.stringify(check)).not.toContain('Synthetic secret');
  });

  it('reports pauses for everyone', async () => {
    const buyer = await account();
    const { id } = await chat(buyer);
    const ns = 'check-' + randomUUID();
    await auth.db.auctionPauseCommand.create({
      data: {
        id: randomUUID(),
        namespace: ns,
        actorId: admin.identity.user.id,
        operation: 'pause_all',
        status: 'completed',
      },
    });
    const before = await auth.db.walletControls.findUniqueOrThrow({
      where: { id: 1 },
    });
    await auth.db.walletControls.update({
      where: { id: 1 },
      data: { depositsEnabled: false, withdrawalsEnabled: false },
    });
    try {
      const check = await checker(ns).check(agent.identity, id);
      expect(ids(check)).toEqual([
        'bidding-paused',
        'top-ups-paused',
        'withdrawals-paused',
      ]);
    } finally {
      await auth.db.walletControls.update({
        where: { id: 1 },
        data: {
          depositsEnabled: before.depositsEnabled,
          withdrawalsEnabled: before.withdrawalsEnabled,
        },
      });
    }
  });

  it('is for support staff only, read-only and never cached', async () => {
    const buyer = await account();
    const finance = await account('finance');
    const { id } = await chat(buyer);
    const path = url + '/admin/support/tickets/' + id + '/check';
    const ok = await fetch(path, { headers: headers(agent) });
    expect(ok.status).toBe(200);
    expect(ok.headers.get('cache-control')).toBe('no-store');
    expect(ids(await ok.json())).toEqual(['clear']);
    expect((await fetch(path, { headers: headers(buyer) })).status).toBe(403);
    expect((await fetch(path, { headers: headers(finance) })).status).toBe(403);
    const unknown = await fetch(
      url + '/admin/support/tickets/' + randomUUID() + '/check',
      { headers: headers(agent) },
    );
    expect(unknown.status).toBe(404);
    await auth.db.supportConversation.update({
      where: { id },
      data: { anonymisedAt: new Date() },
    });
    expect((await fetch(path, { headers: headers(agent) })).status).toBe(410);
  });
});

describe('status message for buyers (2026-12-17)', () => {
  let lead: Account, agent: Account, buyer: Account;
  beforeAll(async () => {
    await auth.db.$executeRaw`DELETE FROM auth_rate_limits`;
    lead = await account('manager');
    agent = await account('support');
    buyer = await account();
    // Showing a message to every buyer is a sensitive action: it needs a
    // confirmation from the last ten minutes.
    await confirmStaffFixture(ledger.db, lead.identity.user.id);
    await ledger.db.staffSignIn.updateMany({
      where: { userId: lead.identity.user.id },
      data: { confirmedUntil: new Date(Date.now() + 60 * 60_000) },
    });
  });
  const put = (who: Account, body: unknown) =>
    fetch(url + '/admin/support/service-notice', {
      method: 'PUT',
      headers: headers(who),
      body: JSON.stringify(body),
    });
  const current = async () =>
    (await auth.db.serviceNotice.findUniqueOrThrow({ where: { id: 1 } }))
      .revision;
  const show = async (message: string, extra = {}) => ({
    action: 'show',
    message,
    tone: 'warning',
    hours: 3,
    expectedRevision: await current(),
    idempotencyKey: randomUUID(),
    ...extra,
  });
  const publicNotice = async () => {
    const r = await fetch(url + '/service-notice');
    expect(r.status).toBe(200);
    expect(r.headers.get('cache-control')).toBe('public, max-age=30');
    return (await r.json()) as { notice: { message: string } | null };
  };
  // The public read keeps a few seconds' cache; a fresh service reads now.
  const fresh = () => new ServiceNoticeService(ledger).read();

  it('shows, replaces and takes down a message, safely retried and audited', async () => {
    expect((await fresh()).notice).toBeNull();
    const body = await show(
      'Bidding is paused for a short while. Your bids are safe.',
    );
    const first = await put(lead, body);
    expect(first.status).toBe(200);
    const view = await first.json();
    expect(view).toMatchObject({
      canEdit: true,
      notice: { tone: 'warning', message: body.message },
    });
    const hours =
      (new Date(view.notice.endsAt).getTime() - Date.now()) / 3_600_000;
    expect(hours).toBeGreaterThan(2.9);
    expect(hours).toBeLessThanOrEqual(3);
    // The same request again changes nothing twice.
    const again = await put(lead, body);
    expect(await again.json()).toEqual(view);
    expect(
      await auth.db.auditLog.count({
        where: { entityType: 'service_notice', entityId: body.idempotencyKey },
      }),
    ).toBe(1);
    // The same key with other words is refused.
    expect(
      (await put(lead, { ...body, message: 'Something else entirely here.' }))
        .status,
    ).toBe(409);
    expect((await publicNotice()).notice?.message).toBe(body.message);

    // A stale revision is refused.
    expect(
      (
        await put(lead, {
          ...(await show('A newer message for every buyer.')),
          expectedRevision: view.revision - 1,
        })
      ).status,
    ).toBe(409);
    const replaced = await put(
      lead,
      await show('Top-ups are paused for a short while.', { tone: 'info' }),
    );
    expect((await replaced.json()).notice.tone).toBe('info');

    const clear = await put(lead, {
      action: 'clear',
      expectedRevision: await current(),
      idempotencyKey: randomUUID(),
    });
    expect((await clear.json()).notice).toBeNull();
    expect((await fresh()).notice).toBeNull();
  });

  it('ends by itself', async () => {
    await put(lead, await show('Some pages are slow right now.', { hours: 1 }));
    const later = new ServiceNoticeService(
      ledger,
      () => new Date(Date.now() + 61 * 60_000),
    );
    expect((await later.read()).notice).toBeNull();
    expect((await fresh()).notice?.message).toBe(
      'Some pages are slow right now.',
    );
  });

  it('takes plain words only, for a set time', async () => {
    for (const message of [
      '<b>Bidding</b> is paused for now',
      'Read more at https://example.test/news',
      'See www.example.test for the update',
      'short',
      'x'.repeat(161),
    ])
      expect((await put(lead, await show(message))).status, message).toBe(400);
    expect(
      (await put(lead, await show('Valid words here.', { hours: 5 }))).status,
    ).toBe(400);
    expect(
      (await put(lead, { ...(await show('Valid words here.')), extra: 1 }))
        .status,
    ).toBe(400);
  });

  it('lets every support person read it; only leads and admins change it', async () => {
    const read = await fetch(url + '/admin/support/service-notice', {
      headers: headers(agent),
    });
    expect(read.status).toBe(200);
    expect(read.headers.get('cache-control')).toBe('no-store');
    expect((await read.json()).canEdit).toBe(false);
    expect(
      (await put(agent, await show('Agents cannot post this.'))).status,
    ).toBe(403);
    expect(
      (await put(buyer, await show('Buyers cannot post this.'))).status,
    ).toBe(403);
    expect(
      (
        await fetch(url + '/admin/support/service-notice', {
          headers: headers(buyer),
        })
      ).status,
    ).toBe(403);
    // A lead who hasn't confirmed it's them recently is asked to.
    const unconfirmed = await account('manager');
    expect(
      (await put(unconfirmed, await show('Not confirmed yet, so refused.')))
        .status,
    ).toBe(403);
  });

  it('works with the API’s limited database login', async () => {
    const owner = process.env.SUPPORT_TICKETS_TEST_DATABASE_URL ?? '';
    const login = await limitedLogin(owner);
    const limited = new LedgerService(login.url);
    try {
      const service = new ServiceNoticeService(limited);
      const saved = await service.update(lead.identity.user.id, {
        action: 'show',
        message: 'Withdrawals are paused for a short while.',
        tone: 'warning',
        hours: 1,
        expectedRevision: await current(),
        idempotencyKey: randomUUID(),
      });
      expect(saved.notice?.message).toBe(
        'Withdrawals are paused for a short while.',
      );
      expect((await service.read()).notice?.message).toBe(
        'Withdrawals are paused for a short while.',
      );
    } finally {
      await limited.close();
      await login.remove();
    }
  });
});
