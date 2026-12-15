import { serviceAuthorization } from '@auction-ng/shared/service-key';
import { io } from 'socket.io-client';
import {
  supportActionSchema,
  supportAvailabilitySchema,
  supportConversationSchema,
  supportCreateSchema,
  supportStaffCreateSchema,
  supportMessageInputSchema,
  supportMessagePageSchema,
  supportMessagesInputSchema,
  supportListInputSchema,
  supportPageSchema,
  supportSignalSchema,
  supportSeenInputSchema,
  supportSeenResultSchema,
  supportSeenEventSchema,
  supportTypingEventSchema,
  supportTypingInputSchema,
  supportPresenceEventSchema,
  type SupportSeenEvent,
  type SupportTypingEvent,
  type SupportPresenceEvent,
  bidCancellationRequestSchema,
  bidCancellationStateSchema,
  type SupportCreate,
  type SupportMessageInput,
  type SupportAction,
  type SupportListInput,
  type BidCancellationRequestInput,
  supportCardsSchema,
  supportAssistantGreetingSchema,
  supportHomeSchema,
  supportUnreadSchema,
  supportChatStatusSchema,
  supportRatingInputSchema,
  type SupportRatingInput,
  supportMessageEditSchema,
  supportMessageSchema,
  type SupportMessageEdit,
} from '@auction-ng/shared/support-schemas';
import {
  supportCardKey,
  type SupportCardRef,
} from '@auction-ng/shared/support-composer';
import { apiErrorFromResponse } from './auth';
import { supportDeliveryReportSchema } from '@auction-ng/shared/support-schemas';
import {
  bidCancellationApprovalSchema,
  bidCancellationApprovalResultSchema,
  bidCancellationQuoteSchema,
  type BidCancellationApprovalInput,
} from '@auction-ng/shared';
export async function deliverSupportNotifications(
  baseUrl: string,
  token: string,
) {
  const origin = new URL(baseUrl);
  if (
    token.length < 32 ||
    origin.protocol !== 'http:' ||
    !['api', 'localhost', '127.0.0.1'].includes(origin.hostname) ||
    origin.username ||
    origin.password ||
    origin.pathname !== '/' ||
    origin.search ||
    origin.hash
  )
    throw Error('Use the private API origin and support-delivery token.');
  const response = await fetch(new URL('/internal/support/deliver', baseUrl), {
    method: 'POST',
    redirect: 'error',
    headers: {
      Authorization: await serviceAuthorization(
        token,
        '/internal/support/deliver',
        '{}',
      ),
      'Content-Type': 'application/json',
    },
    body: '{}',
    signal: AbortSignal.timeout(125000),
  });
  if (!response.ok) throw await apiErrorFromResponse(response);
  return supportDeliveryReportSchema.parse(await response.json());
}
export function createSupportClient(
  baseUrl: string,
  credentials: { accessToken: string; deviceId: string },
  staff = false,
  renew?: (
    failedToken: string,
  ) => Promise<{ accessToken: string; deviceId: string } | null>,
) {
  async function request(
    path: string,
    body?: unknown,
    method?: 'PATCH',
    timeout = 20000,
  ) {
    const url = new URL(
      path.startsWith('/admin/') ? path : '/support/' + path,
      baseUrl,
    );
    const response = await fetch(url, {
      method: body === undefined ? 'GET' : (method ?? 'POST'),
      headers: {
        Authorization: `Bearer ${credentials.accessToken}`,
        'X-Device-Id': credentials.deviceId,
        'Content-Type': 'application/json',
      },
      cache: 'no-store',
      redirect: 'error',
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(timeout),
    });
    if (response.status === 401 && renew) {
      const fresh = await renew(credentials.accessToken);
      if (fresh) {
        credentials = fresh;
        const retry = await fetch(url, {
          method: body === undefined ? 'GET' : (method ?? 'POST'),
          headers: {
            Authorization: `Bearer ${fresh.accessToken}`,
            'X-Device-Id': fresh.deviceId,
            'Content-Type': 'application/json',
          },
          cache: 'no-store',
          redirect: 'error',
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          signal: AbortSignal.timeout(timeout),
        });
        if (!retry.ok) throw await apiErrorFromResponse(retry);
        return retry;
      }
    }
    if (!response.ok) throw await apiErrorFromResponse(response);
    return response;
  }
  return {
    async cancellationQuote(id: string) {
      const response = await request(
        '/admin/bid-cancellations/' + encodeURIComponent(id),
      );
      return bidCancellationQuoteSchema.parse(await response.json());
    },
    async approveCancellation(id: string, input: BidCancellationApprovalInput) {
      const response = await request(
        '/admin/bid-cancellations/' + encodeURIComponent(id) + '/approve',
        bidCancellationApprovalSchema.parse(input),
      );
      return bidCancellationApprovalResultSchema.parse(await response.json());
    },
    async bidCancellation(lotId: string) {
      return bidCancellationStateSchema.parse(
        await (
          await request(`lots/${encodeURIComponent(lotId)}/bid-cancellation`)
        ).json(),
      );
    },
    async requestBidCancellation(
      lotId: string,
      input: BidCancellationRequestInput,
    ) {
      return bidCancellationStateSchema.parse(
        await (
          await request(
            `lots/${encodeURIComponent(lotId)}/bid-cancellation`,
            bidCancellationRequestSchema.parse(input),
          )
        ).json(),
      );
    },
    async list(input: SupportListInput) {
      const parsed = supportListInputSchema.parse(input);
      const q = new URLSearchParams(
        Object.entries(parsed)
          .filter(([, v]) => v !== undefined)
          .map(([k, v]) => [k, String(v)]),
      );
      return supportPageSchema.parse(
        await (await request('conversations?' + q)).json(),
      );
    },
    async get(id: string) {
      return supportConversationSchema.parse(
        await (await request('conversations/' + id)).json(),
      );
    },
    async create(input: SupportCreate & { buyerEmail?: string }) {
      return supportConversationSchema.parse(
        await (
          await request(
            staff ? 'staff/conversations' : 'conversations',
            (staff ? supportStaffCreateSchema : supportCreateSchema).parse(
              input,
            ),
          )
        ).json(),
      );
    },
    /** Newest page; older pages with `cursor`; or newer than `after`. */
    async messages(id: string, cursor?: string, after?: number) {
      const query = supportMessagesInputSchema.parse({
        limit: 50,
        ...(cursor ? { cursor } : {}),
        ...(after === undefined ? {} : { after }),
      });
      return supportMessagePageSchema.parse(
        await (
          await request(
            'conversations/' +
              id +
              '/messages?' +
              new URLSearchParams(
                Object.entries(query).map(([k, v]) => [k, String(v)]),
              ),
          )
        ).json(),
      );
    },
    async send(id: string, input: SupportMessageInput) {
      return supportConversationSchema.parse(
        await (
          await request(
            'conversations/' + id + '/messages',
            supportMessageInputSchema.parse(input),
            undefined,
            // Files can take a while on a slow connection.
            input.files?.length || input.images?.length ? 90000 : 20000,
          )
        ).json(),
      );
    },
    async seen(id: string, sequence: number) {
      return supportSeenResultSchema.parse(
        await (
          await request(
            'conversations/' + id + '/seen',
            supportSeenInputSchema.parse({ sequence }),
          )
        ).json(),
      );
    },
    async action(id: string, input: SupportAction) {
      return supportConversationSchema.parse(
        await (
          await request(
            'conversations/' + id + '/actions',
            supportActionSchema.parse(input),
          )
        ).json(),
      );
    },
    async availability() {
      return supportAvailabilitySchema.parse(
        await (await request('availability')).json(),
      );
    },
    async presence(accepting: boolean) {
      return supportAvailabilitySchema.parse(
        await (await request('presence', { accepting })).json(),
      );
    },
    /** `thumb`: the small chat preview of an image. */
    async attachment(id: string, size: 'full' | 'thumb' = 'full') {
      return (
        await request(
          'attachments/' + id + (size === 'thumb' ? '?size=thumb' : ''),
        )
      ).blob();
    },
    /** Change or delete your own staff message (within 5 minutes). */
    async edit(messageId: string, input: SupportMessageEdit) {
      return supportMessageSchema.parse(
        await (
          await request(
            'messages/' + encodeURIComponent(messageId),
            supportMessageEditSchema.parse(input),
            'PATCH',
          )
        ).json(),
      );
    },
    /** Part 3b: the buyer's Help home. */
    async home() {
      return supportHomeSchema.parse(await (await request('home')).json());
    },
    /** Replies not read yet, across the buyer's chats: the red count. */
    async unread() {
      return supportUnreadSchema.parse(await (await request('unread')).json());
    },
    /** Part 3a: the assistant's opening words for a new chat. */
    async greeting() {
      return supportAssistantGreetingSchema.parse(
        await (await request('assistant/greeting')).json(),
      );
    },
    /** Place in line, the closed-hours note and whether the buyer can rate. */
    async status(id: string) {
      return supportChatStatusSchema.parse(
        await (await request('conversations/' + id + '/status')).json(),
      );
    },
    async rate(id: string, input: SupportRatingInput) {
      return supportChatStatusSchema.parse(
        await (
          await request(
            'conversations/' + id + '/rating',
            supportRatingInputSchema.parse(input),
          )
        ).json(),
      );
    },
    /** Link cards for this conversation, built for its buyer. */
    async cards(id: string, refs: SupportCardRef[]) {
      return supportCardsSchema.parse(
        await (
          await request(
            'conversations/' +
              id +
              '/cards?' +
              new URLSearchParams({ refs: refs.map(supportCardKey).join(',') }),
          )
        ).json(),
      );
    },
  };
}
export type SupportLiveHandlers = {
  /** A conversation changed; '' after (re)connecting means "refetch all". */
  onChange: (id: string, type: 'message' | 'ticket' | 'any') => void;
  onStatus: (connected: boolean) => void;
  onTyping?: (event: SupportTypingEvent) => void;
  onSeen?: (event: SupportSeenEvent) => void;
  onPresence?: (event: SupportPresenceEvent) => void;
};
/**
 * The support socket with typing, seen and presence. Typing goes through
 * `typing()`; staff call `watch()` with the buyers on screen to get and
 * follow their online dots.
 */
export function connectSupportLive(
  baseUrl: string,
  credentials: { accessToken: string; deviceId: string },
  handlers: SupportLiveHandlers,
) {
  const socket = io(baseUrl, {
    auth: credentials,
    transports: ['websocket', 'polling'],
    tryAllTransports: true,
    reconnection: true,
    reconnectionDelay: 1000,
    reconnectionDelayMax: 10000,
  });
  let watching: string[] = [];
  let onWatch: ((online: string[]) => void) | undefined;
  const sendWatch = () => {
    socket.emit(
      'support:presence:watch',
      { buyerIds: watching },
      (reply: unknown) => {
        if (
          reply &&
          typeof reply === 'object' &&
          'ok' in reply &&
          reply.ok === true &&
          'online' in reply &&
          Array.isArray(reply.online)
        )
          onWatch?.(
            reply.online.filter((v): v is string => typeof v === 'string'),
          );
      },
    );
  };
  socket.on('connect', () => {
    handlers.onStatus(true);
    handlers.onChange('', 'any');
    if (watching.length) sendWatch();
  });
  socket.on('disconnect', () => handlers.onStatus(false));
  socket.on('connect_error', () => handlers.onStatus(false));
  // Every server sends support:changed; newer ones also say what changed.
  // Listen to the typed events only, falling back for older servers.
  let typed = false;
  socket.on('support:changed', (value) => {
    const parsed = supportSignalSchema.safeParse(value);
    if (parsed.success && !typed)
      handlers.onChange(parsed.data.conversationId, 'any');
  });
  for (const type of ['message', 'ticket'] as const)
    socket.on('support:' + type, (value) => {
      const parsed = supportSignalSchema.safeParse(value);
      if (!parsed.success) return;
      typed = true;
      handlers.onChange(parsed.data.conversationId, type);
    });
  socket.on('support:typing', (value) => {
    const parsed = supportTypingEventSchema.safeParse(value);
    if (parsed.success) handlers.onTyping?.(parsed.data);
  });
  socket.on('support:seen', (value) => {
    const parsed = supportSeenEventSchema.safeParse(value);
    if (parsed.success) handlers.onSeen?.(parsed.data);
  });
  socket.on('support:presence', (value) => {
    const parsed = supportPresenceEventSchema.safeParse(value);
    if (parsed.success) handlers.onPresence?.(parsed.data);
  });
  return {
    typing(conversationId: string, typing: boolean, note = false) {
      if (!socket.connected) return;
      socket.emit(
        'support:typing',
        supportTypingInputSchema.parse({ conversationId, typing, note }),
      );
    },
    /** Follow these buyers' online dots; `online` gets who is on now. */
    watch(buyerIds: string[], online: (ids: string[]) => void) {
      watching = [...new Set(buyerIds)].slice(0, 60);
      onWatch = online;
      if (socket.connected) sendWatch();
    },
    close() {
      socket.removeAllListeners();
      socket.disconnect();
    },
  };
}
/** The plain "something changed" socket used by older screens. */
export function connectSupport(
  baseUrl: string,
  credentials: { accessToken: string; deviceId: string },
  onChange: (id: string) => void,
  onStatus: (connected: boolean) => void,
) {
  const live = connectSupportLive(baseUrl, credentials, {
    onChange: (id) => onChange(id),
    onStatus,
  });
  return () => live.close();
}
