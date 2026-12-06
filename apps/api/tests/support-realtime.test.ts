import { expect, it } from 'vitest';
import { randomBytes, randomUUID } from 'node:crypto';
import { createClient } from 'redis';
import {
  connectSupport,
  connectSupportLive,
} from '../../../packages/api-client/src/support';
import { RealtimeApiError } from '../../../packages/api-client/src/realtime-api';
import { createRealtime } from '../../realtime/src/server';
it('routes support invalidations only to the owner and authorised staff, with no chat contents in events', async () => {
  const prefix = `test:support:${randomUUID()}:`,
    user = randomUUID(),
    other = randomUUID(),
    admin = randomUUID(),
    conversation = randomUUID();
  const sessions = new Map<
    string,
    {
      userId: string;
      sessionId: string;
      expiresAt: string;
      supportStaff?: boolean;
    }
  >();
  const token = (id: string, supportStaff = false) => {
    const key = randomBytes(32).toString('base64url');
    sessions.set(key, {
      userId: id,
      sessionId: randomUUID(),
      expiresAt: new Date(Date.now() + 60000).toISOString(),
      supportStaff,
    });
    return key;
  };
  const gateway = await createRealtime(
    process.env.REDIS_URL ?? 'redis://localhost:6379',
    {
      namespace: prefix,
      authenticate: async (value) => {
        const session = sessions.get(value.accessToken);
        if (!session) throw Error('Invalid fixture');
        return session;
      },
    },
  );
  await new Promise<void>((resolve) =>
    gateway.http.listen(0, '127.0.0.1', resolve),
  );
  const address = gateway.http.address();
  if (!address || typeof address === 'string') throw Error('No port');
  const publisher = createClient({
    url: process.env.REDIS_URL ?? 'redis://localhost:6379',
  });
  await publisher.connect();
  const events: unknown[][] = [[], [], []];
  const ready: Promise<void>[] = [];
  const clients = [token(user), token(other), token(admin, true)].map(
    (accessToken, index) => {
      let resolveReady = () => {};
      ready.push(
        new Promise<void>((resolve) => {
          resolveReady = resolve;
        }),
      );
      return connectSupport(
        `http://127.0.0.1:${address.port}`,
        { accessToken, deviceId: randomUUID() },
        (id) => {
          if (id) events[index]?.push({ conversationId: id });
        },
        (connected) => {
          if (connected) resolveReady();
        },
      );
    },
  );
  try {
    await Promise.all(ready);
    await publisher.publish(
      prefix + 'support-updates',
      JSON.stringify({
        conversationId: conversation,
        buyerId: user,
        staffOnly: false,
      }),
    );
    await expect.poll(() => events[0]?.length).toBe(1);
    await expect.poll(() => events[2]?.length).toBe(1);
    expect(events[1]).toHaveLength(0);
    expect(events[0]?.[0]).toEqual({ conversationId: conversation });
    await publisher.publish(
      prefix + 'support-updates',
      JSON.stringify({
        conversationId: conversation,
        buyerId: user,
        staffOnly: true,
      }),
    );
    await expect.poll(() => events[2]?.length).toBe(2);
    expect(events[0]).toHaveLength(1);
    expect(events[1]).toHaveLength(0);
    await publisher.publish(
      prefix + 'support-updates',
      JSON.stringify({
        conversationId: conversation,
        buyerId: user,
        staffOnly: false,
        text: 'Must not cross the bridge',
      }),
    );
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(events[0]).toHaveLength(1);
  } finally {
    for (const close of clients) close();
    await publisher.close();
    await gateway.close();
  }
});

it('relays typing, seen and presence live, never showing notes or other buyers', async () => {
  const prefix = `test:support-live:${randomUUID()}:`,
    buyer = randomUUID(),
    other = randomUUID(),
    agent = randomUUID(),
    conversation = randomUUID();
  const sessions = new Map<
    string,
    {
      userId: string;
      sessionId: string;
      expiresAt: string;
      supportStaff?: boolean;
      buyer?: boolean;
    }
  >();
  const token = (id: string, staff = false) => {
    const key = randomBytes(32).toString('base64url');
    sessions.set(key, {
      userId: id,
      sessionId: randomUUID(),
      expiresAt: new Date(Date.now() + 60000).toISOString(),
      ...(staff ? { supportStaff: true } : { buyer: true }),
    });
    return key;
  };
  const accessCalls: string[] = [];
  const gateway = await createRealtime(
    process.env.REDIS_URL ?? 'redis://localhost:6379',
    {
      namespace: prefix,
      authenticate: async (value) => {
        const session = sessions.get(value.accessToken);
        if (!session) throw Error('Invalid fixture');
        return session;
      },
      // The API's answer: the owner and staff may type; nobody else.
      supportAccess: async (value, id) => {
        const session = sessions.get(value.accessToken);
        accessCalls.push(session?.userId ?? '');
        if (!session || id !== conversation) throw new RealtimeApiError(404);
        if (session.supportStaff)
          return {
            conversationId: id,
            buyerId: buyer,
            by: 'staff',
            name: 'Kelechi',
          };
        if (session.userId !== buyer) throw new RealtimeApiError(404);
        return {
          conversationId: id,
          buyerId: buyer,
          by: 'buyer',
          name: 'Tunde',
        };
      },
    },
  );
  await new Promise<void>((resolve) =>
    gateway.http.listen(0, '127.0.0.1', resolve),
  );
  const address = gateway.http.address();
  if (!address || typeof address === 'string') throw Error('No port');
  const url = `http://127.0.0.1:${address.port}`;
  const publisher = createClient({
    url: process.env.REDIS_URL ?? 'redis://localhost:6379',
  });
  await publisher.connect();
  type Seen = {
    typing: unknown[];
    seen: unknown[];
    presence: unknown[];
    changes: string[];
  };
  const connect = (accessToken: string) => {
    const got: Seen = { typing: [], seen: [], presence: [], changes: [] };
    let up = () => {};
    const ready = new Promise<void>((resolve) => {
      up = resolve;
    });
    const live = connectSupportLive(
      url,
      { accessToken, deviceId: randomUUID() },
      {
        onStatus: (connected) => connected && up(),
        onChange: (id, type) => id && got.changes.push(type),
        onTyping: (e) => got.typing.push(e),
        onSeen: (e) => got.seen.push(e),
        onPresence: (e) => got.presence.push(e),
      },
    );
    return { live, got, ready };
  };
  const staff = connect(token(agent, true));
  const owner = connect(token(buyer));
  const stranger = connect(token(other));
  try {
    await Promise.all([staff.ready, owner.ready, stranger.ready]);
    // Presence: staff watch the buyer and learn they're online now.
    const online = await new Promise<string[]>((resolve) =>
      staff.live.watch([buyer, randomUUID()], resolve),
    );
    expect(online).toEqual([buyer]);

    // Buyer types → staff see it fast; other buyers never do.
    const started = Date.now();
    owner.live.typing(conversation, true);
    await expect.poll(() => staff.got.typing.length).toBe(1);
    expect(Date.now() - started).toBeLessThan(500);
    expect(staff.got.typing[0]).toEqual({
      conversationId: conversation,
      by: 'buyer',
      userId: buyer,
      name: 'Tunde',
      typing: true,
      note: false,
    });
    // A second ping inside the throttle window isn't relayed again.
    owner.live.typing(conversation, true);
    owner.live.typing(conversation, false);
    await expect.poll(() => staff.got.typing.length).toBe(2);
    expect(staff.got.typing[1]).toMatchObject({ typing: false });

    // Staff typing a reply reaches the buyer; a note never does.
    staff.live.typing(conversation, true, true);
    await expect
      .poll(() => accessCalls.filter((u) => u === agent).length)
      .toBe(1);
    staff.live.typing(conversation, false, true);
    staff.live.typing(conversation, true, false);
    await expect.poll(() => owner.got.typing.length).toBe(1);
    expect(owner.got.typing[0]).toMatchObject({
      by: 'staff',
      note: false,
      typing: true,
    });
    // Auto-stop: the agent goes quiet without saying so.
    await expect.poll(() => owner.got.typing.length, { timeout: 8000 }).toBe(2);
    expect(owner.got.typing[1]).toMatchObject({ typing: false });

    // Someone else's conversation: refused, nothing relayed, and the
    // answer is remembered instead of asking the API every keystroke.
    stranger.live.typing(conversation, true);
    await new Promise((r) => setTimeout(r, 2200));
    stranger.live.typing(conversation, true);
    await new Promise((r) => setTimeout(r, 200));
    expect(accessCalls.filter((u) => u === other)).toHaveLength(1);
    expect(stranger.got.typing).toHaveLength(0);
    expect(
      staff.got.typing.every((e) => (e as { userId: string }).userId !== other),
    ).toBe(true);

    // Seen markers go to staff and the owner only.
    await publisher.publish(
      prefix + 'support-seen',
      JSON.stringify({
        conversationId: conversation,
        buyerId: buyer,
        by: 'buyer',
        sequence: 4,
        at: new Date().toISOString(),
      }),
    );
    await expect.poll(() => staff.got.seen.length).toBe(1);
    await expect.poll(() => owner.got.seen.length).toBe(1);
    expect(stranger.got.seen).toHaveLength(0);

    // Typed change events: one callback per change, not two.
    await publisher.publish(
      prefix + 'support-updates',
      JSON.stringify({
        conversationId: conversation,
        buyerId: buyer,
        staffOnly: false,
        type: 'message',
      }),
    );
    await expect.poll(() => owner.got.changes).toEqual(['message']);
    await new Promise((r) => setTimeout(r, 100));
    expect(owner.got.changes).toEqual(['message']);
    expect(stranger.got.changes).toEqual([]);

    // The buyer leaves → staff watching them see them go offline.
    owner.live.close();
    await expect
      .poll(() => staff.got.presence)
      .toContainEqual({ buyerId: buyer, online: false });
    expect(stranger.got.presence).toHaveLength(0);
  } finally {
    staff.live.close();
    owner.live.close();
    stranger.live.close();
    await publisher.close();
    await gateway.close();
  }
}, 30000);
