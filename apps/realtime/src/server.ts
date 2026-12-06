import { socketClientIp } from './client-ip';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { Server } from 'socket.io';
import { createAdapter } from '@socket.io/redis-adapter';
import { createClient } from 'redis';
import { publicMarket } from './public-market';
import { LivePresence, type LivePresencePeer } from './live-presence';
import {
  supportBridgeSchema,
  staffSignalSchema,
  supportPresenceEventSchema,
  supportPresenceWatchSchema,
  supportSeenBridgeSchema,
  supportTypingBridgeSchema,
  supportTypingInputSchema,
  SUPPORT_TYPING_IDLE_MS,
  SUPPORT_TYPING_THROTTLE_MS,
  type SupportLiveAccess,
} from '@auction-ng/shared';
import {
  liveMonitorPrefix,
  monitorSignalSchema,
  monitorPatchSchema,
  lotControlSignalSchema,
} from '@auction-ng/shared';
import {
  BID_STREAM_NAMESPACE,
  REALTIME_HEARTBEAT_MS,
  REALTIME_MAX_LOTS,
  realtimeCredentialsSchema,
  realtimeSessionSchema,
  subscribeLotSchema,
  liveLotSchema,
  realtimeEmptySchema,
  privateLotUpdateSchema,
  purchasedLotUpdateSchema,
  type RealtimeCredentials,
  type RealtimeSession,
  type LiveLot,
  auctionControlSignalSchema,
  auctionControlPrefix,
  auctionPauseStateSchema,
} from '@auction-ng/shared';
import {
  createRealtimeApiClient,
  RealtimeApiError,
} from '@auction-ng/api-client/realtime-api';

type SocketData = {
  credentials: RealtimeCredentials;
  identity: RealtimeSession;
  requests: number;
  resetAt: number;
  lots: Map<string, number>;
  /** Conversations this socket may type in, checked with the API. */
  support: Map<string, { access: SupportLiveAccess | null; at: number }>;
  typing: Map<
    string,
    { timer: ReturnType<typeof setTimeout>; note: boolean; sent: number }
  >;
  /** Buyers whose online dot this staff socket shows. */
  watching: Set<string>;
};
// Typing relays: how long an access answer is trusted, and caps per socket.
const SUPPORT_ACCESS_TTL_MS = 120_000;
const SUPPORT_ACCESS_MAX = 20;
const SUPPORT_TYPING_MAX = 10;
// A buyer counts as online while any socket refreshes this lease.
const SUPPORT_ONLINE_LEASE_MS = 15_000;
type RealtimeOptions = {
  namespace?: string;
  apiUrl?: string;
  origins?: string[];
  connectionLimit?: number;
  authenticate?: (credentials: RealtimeCredentials) => Promise<RealtimeSession>;
  snapshot?: (
    credentials: RealtimeCredentials,
    lotId: string,
  ) => Promise<LiveLot>;
  publicSnapshot?: (lotId: string) => Promise<LiveLot>;
  supportAccess?: (
    credentials: RealtimeCredentials,
    conversationId: string,
  ) => Promise<SupportLiveAccess>;
};
export async function createRealtime(
  redisUrl: string,
  options: RealtimeOptions = {},
) {
  const namespace = options.namespace ?? BID_STREAM_NAMESPACE;
  if (!/^[a-zA-Z0-9:_-]{1,160}$/.test(namespace))
    throw new Error('Invalid realtime namespace.');
  const api = createRealtimeApiClient(
    options.apiUrl ?? process.env.INTERNAL_API_URL ?? 'http://localhost:4000',
  );
  const authenticate = options.authenticate ?? api.authenticate;
  const snapshot = options.snapshot ?? api.snapshot;
  const supportAccess = options.supportAccess ?? api.supportAccess;
  const origins =
    options.origins ??
    (
      process.env.REALTIME_WEB_ORIGINS ??
      'http://localhost:3300,http://localhost:3301'
    )
      .split(',')
      .map((value) => value.trim());
  const publisher = createClient({
    url: redisUrl,
    commandOptions: { timeout: 5000 },
  });
  const subscriber = publisher.duplicate();
  const presence = new LivePresence(publisher, namespace);
  const presencePeer = (
    socket: Parameters<typeof data>[0],
  ): LivePresencePeer => ({
    socketId: socket.id,
    userId: data(socket).identity.userId,
    deviceId: data(socket).credentials.deviceId,
  });
  const updates = publisher.duplicate();
  let bootstrapped = false;
  let available = false,
    closing = false;
  const http = createServer((request, response) => {
    if (request.url !== '/health' || request.method !== 'GET') {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(available ? 200 : 503, {
      'Content-Type': 'application/json',
    });
    response.end(JSON.stringify({ status: available ? 'ok' : 'unavailable' }));
  });
  const io = new Server(http, {
    serveClient: false,
    maxHttpBufferSize: 4096,
    pingInterval: 10000,
    pingTimeout: 10000,
    cors: { origin: origins },
    allowRequest: (request, done) =>
      done(
        null,
        !request.headers.origin || origins.includes(request.headers.origin),
      ),
  });
  const localSockets = () => [...io.of('/').sockets.values()];
  const publicPrices = publicMarket(io, publisher, {
    prefix: namespace,
    available: () => available,
    snapshot: options.publicSnapshot ?? api.publicSnapshot,
  });
  function invalidate() {
    available = false;
    publicPrices.invalidate();
    for (const socket of localSockets()) {
      socket.emit('realtime:unavailable', {});
      socket.disconnect(true);
    }
  }
  for (const client of [publisher, subscriber, updates]) {
    client.on('error', () => {
      invalidate();
      console.error('Realtime Redis unavailable.');
    });
    client.on('reconnecting', invalidate);
    client.on('end', invalidate);
    client.on('ready', () => {
      if (
        bootstrapped &&
        !closing &&
        publisher.isReady &&
        subscriber.isReady &&
        updates.isReady
      )
        void restoreBridge().catch(invalidate);
    });
  }
  const data = (socket: ReturnType<typeof localSockets>[number]) =>
    socket.data as SocketData;
  async function validSockets(sockets: ReturnType<typeof localSockets>) {
    if (!sockets.length) return [];
    const revoked = await publisher.hmGet(
      `${namespace}revoked`,
      sockets.map((socket) => data(socket).identity.sessionId),
    );
    return sockets.filter((socket, index) => {
      if (
        revoked[index] ||
        Date.parse(data(socket).identity.expiresAt) <= Date.now()
      ) {
        socket.emit('session:expired', {});
        socket.disconnect(true);
        return false;
      }
      return socket.connected;
    });
  }
  io.use(async (socket, next) => {
    try {
      if (!available) throw new Error('Unavailable');
      const credentials = realtimeCredentialsSchema.parse(
        socket.handshake.auth,
      );
      const ip = socketClientIp(socket);
      const bucket = `auction:realtime:rate:${namespace}:${createHash('sha256').update(ip).digest('hex')}`;
      const count = await publisher.incr(bucket);
      if (count === 1) await publisher.pExpire(bucket, 60000);
      if (count > (options.connectionLimit ?? 2000))
        throw new Error('Rate limit');
      const identity = realtimeSessionSchema.parse(
        await authenticate(credentials),
      );
      const userBucket = `auction:realtime:user-rate:${namespace}:${identity.userId}`;
      const userCount = await publisher.incr(userBucket);
      if (userCount === 1) await publisher.pExpire(userBucket, 60000);
      if (userCount > 20) throw new Error('Rate limit');
      if (
        Date.parse(identity.expiresAt) <= Date.now() ||
        (await publisher.hExists(`${namespace}revoked`, identity.sessionId))
      )
        throw new RealtimeApiError(401);
      socket.data = {
        credentials,
        identity,
        requests: 0,
        resetAt: Date.now() + 60000,
        lots: new Map<string, number>(),
        support: new Map(),
        typing: new Map(),
        watching: new Set(),
      } satisfies SocketData;
      next();
    } catch (cause) {
      const code =
        (cause instanceof RealtimeApiError &&
          [401, 403].includes(cause.status)) ||
        !realtimeCredentialsSchema.safeParse(socket.handshake.auth).success
          ? 'unauthorized'
          : 'unavailable';
      const error = new Error(
        code === 'unauthorized' ? 'Sign in again.' : 'Realtime unavailable.',
      );
      Object.assign(error, {
        data: { code },
      });
      next(error);
    }
  });
  // ── Support live layer ──────────────────────────────────────────────
  const onlineKey = `${namespace}support:online`;
  const publishPresence = (buyerId: string, online: boolean) =>
    publisher.publish(
      `${namespace}support-presence`,
      JSON.stringify({ buyerId, online }),
    );
  async function buyerSeen(userIds: string[]) {
    if (!userIds.length) return;
    const until = Date.now() + SUPPORT_ONLINE_LEASE_MS;
    const ids = [...new Set(userIds)];
    const batch = publisher.multi();
    for (const value of ids) batch.zAdd(onlineKey, { score: until, value });
    const added = await batch.exec();
    // zAdd says 1 only for a buyer who wasn't already online.
    await Promise.all(
      ids.map((userId, i) =>
        Number(added[i]) > 0 ? publishPresence(userId, true) : undefined,
      ),
    );
  }
  async function expireOnline() {
    const gone = await publisher.zRangeByScore(onlineKey, '-inf', Date.now(), {
      LIMIT: { offset: 0, count: 200 },
    });
    for (const userId of gone)
      if ((await publisher.zRem(onlineKey, userId)) > 0)
        await publishPresence(userId, false);
  }
  async function accessFor(
    socket: ReturnType<typeof localSockets>[number],
    conversationId: string,
  ) {
    const current = data(socket);
    const cached = current.support.get(conversationId);
    if (cached && Date.now() - cached.at < SUPPORT_ACCESS_TTL_MS)
      return cached.access;
    if (!cached && current.support.size >= SUPPORT_ACCESS_MAX) {
      const oldest = current.support.keys().next().value;
      if (oldest) current.support.delete(oldest);
    }
    let access: SupportLiveAccess | null = null;
    try {
      access = await supportAccess(current.credentials, conversationId);
      if (access.conversationId !== conversationId) access = null;
    } catch (cause) {
      // Only a clear "no" is remembered; a hiccup is asked again next time.
      if (
        !(cause instanceof RealtimeApiError) ||
        ![403, 404].includes(cause.status)
      )
        return null;
    }
    current.support.set(conversationId, { access, at: Date.now() });
    return access;
  }
  async function relayTyping(
    socket: ReturnType<typeof localSockets>[number],
    conversationId: string,
    typing: boolean,
    note: boolean,
  ) {
    const access = await accessFor(socket, conversationId);
    if (!access) return;
    await publisher.publish(
      `${namespace}support-typing`,
      JSON.stringify({
        conversationId,
        buyerId: access.buyerId,
        by: access.by,
        userId: data(socket).identity.userId,
        name: access.name,
        typing,
        // Only staff write internal notes.
        note: access.by === 'staff' && note,
        socketId: socket.id,
      }),
    );
  }
  function stopTyping(
    socket: ReturnType<typeof localSockets>[number],
    conversationId: string,
  ) {
    const state = data(socket).typing.get(conversationId);
    if (!state) return;
    clearTimeout(state.timer);
    data(socket).typing.delete(conversationId);
    void relayTyping(socket, conversationId, false, state.note).catch(() => {});
  }
  io.on('connection', (socket) => {
    if (data(socket).identity.buyer) {
      const peer = presencePeer(socket);
      void presence.connect(peer).catch(() => {});
      void buyerSeen([data(socket).identity.userId]).catch(() => {});
      socket.on('disconnect', (reason) => {
        void presence.disconnect(peer, reason).catch(() => {});
        const userId = data(socket).identity.userId;
        // Offline only when this was the buyer's last socket here; another
        // server's socket puts them back within one heartbeat.
        if (
          !localSockets().some(
            (other) =>
              other.id !== socket.id &&
              other.connected &&
              data(other).identity.userId === userId,
          )
        )
          void publisher
            .zRem(onlineKey, userId)
            .then((removed) =>
              removed > 0 ? publishPresence(userId, false) : undefined,
            )
            .catch(() => {});
      });
    }
    socket.on('disconnect', () => {
      for (const conversationId of [...data(socket).typing.keys()])
        stopTyping(socket, conversationId);
    });
    socket.use((_packet, next) => {
      const current = data(socket);
      if (Date.now() >= current.resetAt) {
        current.resetAt = Date.now() + 60000;
        current.requests = 0;
      }
      current.requests++;
      if (current.requests > 240) {
        socket.disconnect(true);
        return;
      }
      next();
    });
    void socket.join(`user:${data(socket).identity.userId}`);
    if (data(socket).identity.supportStaff) void socket.join('support:staff');
    socket.emit('serverTime', { serverTime: new Date().toISOString() });
    socket.on('admin:live:subscribe', async (input: unknown, ack: unknown) => {
      if (typeof ack !== 'function') return;
      const reply = ack as (value: unknown) => void;
      if (!realtimeEmptySchema.safeParse(input).success || !available) {
        reply({ ok: false, code: 'unavailable' });
        return;
      }
      try {
        const identity = realtimeSessionSchema.parse(
          await authenticate(data(socket).credentials),
        );
        if (
          !identity.staffLive ||
          identity.sessionId !== data(socket).identity.sessionId
        ) {
          reply({ ok: false, code: 'forbidden' });
          return;
        }
        data(socket).identity = identity;
        await socket.join('admin:live');
        reply({ ok: true, serverTime: new Date().toISOString() });
      } catch {
        reply({ ok: false, code: 'unauthenticated' });
      }
    });
    socket.on('admin:live:unsubscribe', () => {
      void socket.leave('admin:live');
    });
    socket.on('lot:subscribe', async (input: unknown, ack: unknown) => {
      if (typeof ack !== 'function') return;
      const reply = ack as (value: unknown) => void;
      const parsed = subscribeLotSchema.safeParse(input);
      if (!parsed.success) {
        reply({ ok: false, code: 'invalid' });
        return;
      }
      const current = data(socket);
      if (
        !available ||
        (current.lots.size >= REALTIME_MAX_LOTS &&
          !current.lots.has(parsed.data.lotId))
      ) {
        reply({ ok: false, code: 'unavailable' });
        return;
      }
      const subscription = current.requests;
      current.lots.set(parsed.data.lotId, subscription);
      try {
        if (!(await validSockets([socket])).length) return;
        await socket.join(`lot:${parsed.data.lotId}`);
        const state = liveLotSchema.parse(
          await snapshot(current.credentials, parsed.data.lotId),
        );
        if (
          state.lotId !== parsed.data.lotId ||
          current.lots.get(parsed.data.lotId) !== subscription ||
          !(await validSockets([socket])).length
        )
          throw new Error('Invalid snapshot');
        reply({ ok: true, lot: state });
      } catch {
        if (current.lots.get(parsed.data.lotId) === subscription) {
          current.lots.delete(parsed.data.lotId);
          await socket.leave(`lot:${parsed.data.lotId}`);
        }
        reply({ ok: false, code: 'unavailable' });
      }
    });
    socket.on('lot:unsubscribe', (input: unknown) => {
      const parsed = subscribeLotSchema.safeParse(input);
      if (parsed.success) {
        data(socket).lots.delete(parsed.data.lotId);
        void socket.leave(`lot:${parsed.data.lotId}`);
      }
    });
    socket.on('support:typing', (input: unknown) => {
      const parsed = supportTypingInputSchema.safeParse(input);
      if (!parsed.success || !available) return;
      const { conversationId, typing, note } = parsed.data;
      const current = data(socket);
      const state = current.typing.get(conversationId);
      if (!typing) {
        stopTyping(socket, conversationId);
        return;
      }
      if (!state && current.typing.size >= SUPPORT_TYPING_MAX) return;
      if (state) clearTimeout(state.timer);
      // Stop by itself if the client goes quiet without saying so.
      const timer = setTimeout(
        () => stopTyping(socket, conversationId),
        SUPPORT_TYPING_IDLE_MS,
      );
      const now = Date.now();
      const due =
        !state ||
        state.note !== note ||
        now - state.sent >= SUPPORT_TYPING_THROTTLE_MS;
      current.typing.set(conversationId, {
        timer,
        note,
        sent: due ? now : state.sent,
      });
      if (due)
        void relayTyping(socket, conversationId, true, note).catch(() => {});
    });
    socket.on(
      'support:presence:watch',
      async (input: unknown, ack: unknown) => {
        if (typeof ack !== 'function') return;
        const reply = ack as (value: unknown) => void;
        const parsed = supportPresenceWatchSchema.safeParse(input);
        if (!parsed.success || !available) {
          reply({ ok: false, code: 'invalid' });
          return;
        }
        if (!data(socket).identity.supportStaff) {
          reply({ ok: false, code: 'forbidden' });
          return;
        }
        const ids = [...new Set(parsed.data.buyerIds)];
        data(socket).watching = new Set(ids);
        try {
          const scores = ids.length
            ? await publisher.zmScore(onlineKey, ids)
            : [];
          const now = Date.now();
          reply({
            ok: true,
            online: ids.filter((_, i) => (scores[i] ?? 0) > now),
          });
        } catch {
          reply({ ok: false, code: 'unavailable' });
        }
      },
    );
    socket.on('clock:sync', (input: unknown, ack: unknown) => {
      if (
        typeof ack === 'function' &&
        realtimeEmptySchema.safeParse(input).success
      )
        (ack as (value: unknown) => void)({
          serverTime: new Date().toISOString(),
        });
    });
  });
  const onUpdate = (raw: string) => {
    void (async () => {
      const event = privateLotUpdateSchema.parse(JSON.parse(raw));
      publicPrices.update(event);
      const monitors = await validSockets(
        localSockets().filter(
          (socket) =>
            data(socket).identity.staffLive && socket.rooms.has('admin:live'),
        ),
      );
      const patch = monitorPatchSchema.parse({
        lotId: event.lotId,
        currentPriceKobo: event.currentPriceKobo,
        endsAt: new Date(event.endsAt).toISOString(),
        serverTime: new Date(event.serverTime).toISOString(),
        streamId: event.streamId,
        leading: null,
      });
      for (const socket of monitors) socket.emit('admin:live:lot', patch);
      const candidates = localSockets().filter(
        (socket) =>
          socket.rooms.has(`lot:${event.lotId}`) ||
          data(socket).identity.userId === event.previousLeaderId ||
          data(socket).identity.userId === event.requesterId,
      );
      const sockets = await validSockets(candidates);
      for (const socket of sockets) {
        const isLeader = data(socket).identity.userId === event.leaderId;
        const publicState = {
          lotId: event.lotId,
          streamId: event.streamId,
          currentPriceKobo: event.currentPriceKobo,
          endsAt: new Date(event.endsAt).toISOString(),
          serverTime: new Date(event.serverTime).toISOString(),
        };
        if (socket.rooms.has(`lot:${event.lotId}`))
          socket.emit('lot:update', { ...publicState, isLeader });
        if (
          !isLeader &&
          (data(socket).identity.userId === event.previousLeaderId ||
            data(socket).identity.userId === event.requesterId)
        )
          socket.emit('user:outbid', publicState);
      }
    })().catch(invalidate);
  };
  const onLotControl = (raw: string) => {
    void (async () => {
      const event = lotControlSignalSchema.safeParse(JSON.parse(raw));
      if (!event.success) return;
      const body = { lotId: event.data.lotId };
      io.of('/public')
        .local.to('lot:' + body.lotId)
        .emit('lot:control', body);
      for (const socket of await validSockets(
        localSockets().filter((s) => s.rooms.has('lot:' + body.lotId)),
      ))
        socket.emit('lot:control', body);
    })().catch(invalidate);
  };
  const onPurchase = (raw: string) => {
    void (async () => {
      const event = purchasedLotUpdateSchema.parse(JSON.parse(raw));
      publicPrices.update(event);
      const sockets = await validSockets(
        localSockets().filter((socket) =>
          socket.rooms.has(`lot:${event.lotId}`),
        ),
      );
      for (const socket of sockets)
        socket.emit('lot:update', {
          lotId: event.lotId,
          streamId: event.streamId,
          currentPriceKobo: event.currentPriceKobo,
          endsAt: new Date(event.endsAt).toISOString(),
          serverTime: new Date(event.serverTime).toISOString(),
          isLeader: false,
        });
    })().catch(invalidate);
  };
  let restoring: Promise<void> | undefined;
  const onSupport = (raw: string) => {
    void (async () => {
      const parsed = supportBridgeSchema.safeParse(JSON.parse(raw));
      if (!parsed.success) return;
      const event = parsed.data;
      const sockets = await validSockets(
        localSockets().filter(
          (socket) =>
            socket.rooms.has('support:staff') ||
            (!event.staffOnly && socket.rooms.has(`user:${event.buyerId}`)),
        ),
      );
      for (const socket of sockets) {
        // Typed event first, so new clients can ignore the old one.
        socket.emit('support:' + event.type, {
          conversationId: event.conversationId,
        });
        socket.emit('support:changed', {
          conversationId: event.conversationId,
        });
      }
    })().catch(() => {});
  };
  const onTyping = (raw: string) => {
    void (async () => {
      const parsed = supportTypingBridgeSchema.safeParse(JSON.parse(raw));
      if (!parsed.success) return;
      const { buyerId, socketId, ...event } = parsed.data;
      const sockets = await validSockets(
        localSockets().filter(
          (socket) =>
            socket.id !== socketId &&
            (socket.rooms.has('support:staff') ||
              // Buyers see staff replies being typed, never notes.
              (event.by === 'staff' &&
                !event.note &&
                socket.rooms.has(`user:${buyerId}`))),
        ),
      );
      for (const socket of sockets) socket.emit('support:typing', event);
    })().catch(() => {});
  };
  const onSeen = (raw: string) => {
    void (async () => {
      const parsed = supportSeenBridgeSchema.safeParse(JSON.parse(raw));
      if (!parsed.success) return;
      const { buyerId, ...event } = parsed.data;
      const sockets = await validSockets(
        localSockets().filter(
          (socket) =>
            socket.rooms.has('support:staff') ||
            socket.rooms.has(`user:${buyerId}`),
        ),
      );
      for (const socket of sockets) socket.emit('support:seen', event);
    })().catch(() => {});
  };
  const onPresence = (raw: string) => {
    void (async () => {
      const parsed = supportPresenceEventSchema.safeParse(JSON.parse(raw));
      if (!parsed.success) return;
      const sockets = await validSockets(
        localSockets().filter(
          (socket) =>
            socket.rooms.has('support:staff') &&
            data(socket).watching.has(parsed.data.buyerId),
        ),
      );
      for (const socket of sockets)
        socket.emit('support:presence', parsed.data);
    })().catch(() => {});
  };
  const onStaff = (raw: string) => {
    void (async () => {
      const event = staffSignalSchema.safeParse(JSON.parse(raw));
      if (!event.success) return;
      const sockets = await validSockets(
        localSockets().filter(
          (socket) =>
            data(socket).identity.staffWorkspace &&
            (event.data.userId === null ||
              data(socket).identity.userId === event.data.userId),
        ),
      );
      for (const socket of sockets) socket.emit('staff:changed', {});
    })().catch(() => {});
  };
  const onMonitor = (raw: string) => {
    void (async () => {
      const event = monitorSignalSchema.safeParse(JSON.parse(raw));
      if (!event.success) return;
      const sockets = await validSockets(
        localSockets().filter(
          (socket) =>
            data(socket).identity.staffLive && socket.rooms.has('admin:live'),
        ),
      );
      for (const socket of sockets)
        socket.emit('admin:live:changed', event.data);
    })().catch(() => {});
  };
  const controlSignal = async () => {
    const raw = await publisher.get(auctionControlPrefix(namespace) + 'state');
    const state = auctionPauseStateSchema.parse(
      raw ? JSON.parse(raw) : { phase: 'live' },
    );
    return {
      paused: state.phase !== 'live',
      serverTime: new Date().toISOString(),
      revision: createHash('sha256')
        .update(
          JSON.stringify([
            state.phase === 'live' ? 'live' : 'paused',
            state.pauseId,
            state.phase === 'live' ? state.resumeId : undefined,
          ]),
        )
        .digest('hex'),
    };
  };
  const onAuctionControl = (raw: string) => {
    void (async () => {
      const value = JSON.parse(raw) as {
        paused?: unknown;
        serverTime?: unknown;
      };
      const event = auctionControlSignalSchema.safeParse({
        paused: value.paused,
        serverTime:
          typeof value.serverTime === 'number'
            ? new Date(value.serverTime).toISOString()
            : null,
      });
      if (!event.success) return;
      const signal = await controlSignal();
      for (const socket of await validSockets(localSockets()))
        socket.emit('auction:control', signal);
      io.of('/public').local.emit('auction:control', signal);
    })().catch(() => {});
  };
  function restoreBridge(): Promise<void> {
    if (restoring) return restoring;
    restoring = updates
      .subscribe(`${namespace}personal-updates`, onUpdate)
      .then(() => updates.subscribe(`${namespace}purchase-updates`, onPurchase))
      .then(() =>
        updates.subscribe(`${namespace}cancellation-updates`, onPurchase),
      )
      .then(() => updates.subscribe(`${namespace}support-updates`, onSupport))
      .then(() => updates.subscribe(`${namespace}support-typing`, onTyping))
      .then(() => updates.subscribe(`${namespace}support-seen`, onSeen))
      .then(() => updates.subscribe(`${namespace}support-presence`, onPresence))
      .then(() =>
        updates.subscribe(
          auctionControlPrefix(namespace) + 'lot-updates',
          onLotControl,
        ),
      )
      .then(() => updates.subscribe(`${namespace}staff-updates`, onStaff))
      .then(() =>
        updates.subscribe(
          auctionControlPrefix(namespace) + 'updates',
          onAuctionControl,
        ),
      )
      .then(() =>
        updates.subscribe(liveMonitorPrefix(namespace) + 'updates', onMonitor),
      )
      .then(() => {
        available =
          !closing &&
          publisher.isReady &&
          subscriber.isReady &&
          updates.isReady;
      })
      .finally(() => {
        restoring = undefined;
      });
    return restoring;
  }
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  let lease: ReturnType<typeof setInterval> | undefined;
  try {
    await Promise.all([
      publisher.connect(),
      subscriber.connect(),
      updates.connect(),
    ]);
    io.adapter(createAdapter(publisher, subscriber));
    await restoreBridge();
    bootstrapped = true;
    await presence.heartbeat([]).catch(() => {});

    heartbeat = setInterval(() => {
      void validSockets(localSockets())
        .then(async (sockets) => {
          const buyers = sockets.filter(
            (socket) => data(socket).identity.buyer,
          );
          void presence.heartbeat(buyers.map(presencePeer)).catch(() => {});
          void buyerSeen(buyers.map((socket) => data(socket).identity.userId))
            .then(expireOnline)
            .catch(() => {});
          if (available)
            sockets.forEach((socket) =>
              socket.emit('serverTime', {
                serverTime: new Date().toISOString(),
              }),
            );
          if (available) {
            const signal = await controlSignal();
            for (const socket of sockets)
              socket.emit('auction:control', signal);
            io.of('/public').local.emit('auction:control', signal);
          }
        })
        .catch(invalidate);
    }, REALTIME_HEARTBEAT_MS);
    lease = setInterval(() => {
      for (const socket of localSockets())
        void authenticate(data(socket).credentials)
          .then((identity) => {
            if (identity.sessionId !== data(socket).identity.sessionId)
              throw new RealtimeApiError(401);
            data(socket).identity = realtimeSessionSchema.parse(identity);
            if (identity.supportStaff) void socket.join('support:staff');
            else void socket.leave('support:staff');
            if (!identity.staffLive) void socket.leave('admin:live');
          })
          .catch((error) => {
            socket.emit(
              error instanceof RealtimeApiError &&
                [401, 403].includes(error.status)
                ? 'session:expired'
                : 'realtime:unavailable',
              {},
            );
            socket.disconnect(true);
          });
    }, 30000);
    return {
      http,
      io,
      async close() {
        closing = true;
        available = false;
        clearInterval(heartbeat);
        clearInterval(lease);
        publicPrices.close();
        await new Promise<void>((resolve) => io.close(() => resolve()));
        await Promise.all([
          publisher.close(),
          subscriber.close(),
          updates.close(),
        ]);
      },
    };
  } catch (error) {
    closing = true;
    clearInterval(heartbeat);
    clearInterval(lease);
    publicPrices.close();
    await new Promise<void>((resolve) => io.close(() => resolve()));
    for (const client of [publisher, subscriber, updates])
      if (client.isOpen) client.destroy();
    throw error;
  }
}
