import * as s from '@auction-ng/shared/support-tickets';
import * as c from '@auction-ng/shared/support-schemas';
import * as h from '@auction-ng/shared/help-articles';
import { supportTicketCheckSchema } from '@auction-ng/shared/support-playbook';
import * as n from '@auction-ng/shared/service-notice';
import { apiErrorFromResponse } from './auth';

type Query = Record<string, string | number | undefined>;

// Staff support tickets: Inbox, All tickets, ticket panel, team and settings
// (2026-12-05). Messages still go through the support conversation client.
export function createSupportTicketsClient(
  baseUrl: string,
  credentials: { accessToken: string; deviceId: string },
) {
  async function json(
    path: string,
    query: Query = {},
    body?: unknown,
    method?: 'POST' | 'PUT' | 'PATCH',
  ) {
    const url = new URL('/admin/support' + path, baseUrl);
    for (const [k, v] of Object.entries(query))
      if (v !== undefined && v !== '') url.searchParams.set(k, String(v));
    const response = await fetch(url, {
      method: body === undefined ? 'GET' : (method ?? 'POST'),
      headers: {
        Authorization: `Bearer ${credentials.accessToken}`,
        'X-Device-Id': credentials.deviceId,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
      cache: 'no-store',
    });
    if (!response.ok) throw await apiErrorFromResponse(response);
    return response.json() as Promise<unknown>;
  }
  return {
    list: async (query: s.SupportTicketListInput = {}) =>
      s.supportTicketPageSchema.parse(await json('/tickets', query as Query)),
    kpis: async () => s.supportKpisSchema.parse(await json('/kpis')),
    team: async () => s.supportTeamSchema.parse(await json('/team')),
    me: async () => s.supportMeSchema.parse(await json('/me')),
    /** Empty body: a heartbeat while the Inbox is open. */
    updateMe: async (
      body: {
        presence?: s.SupportAgentPresence;
        sound?: boolean;
        titleCount?: boolean;
      } = {},
    ) => s.supportMeSchema.parse(await json('/me', {}, body)),
    detail: async (id: string) =>
      s.supportTicketDetailSchema.parse(
        await json('/tickets/' + encodeURIComponent(id)),
      ),
    /** Read-only ticket check beside the ticket (2026-12-17). */
    check: async (id: string) =>
      supportTicketCheckSchema.parse(
        await json('/tickets/' + encodeURIComponent(id) + '/check'),
      ),
    /** Status message for buyers (2026-12-17). */
    serviceNotice: async () =>
      n.serviceNoticeStaffSchema.parse(await json('/service-notice')),
    saveServiceNotice: async (body: n.ServiceNoticeUpdate) =>
      n.serviceNoticeStaffSchema.parse(
        await json(
          '/service-notice',
          {},
          n.serviceNoticeUpdateSchema.parse(body),
          'PUT',
        ),
      ),
    act: async (id: string, body: s.SupportTicketAction) =>
      s.supportTicketDetailSchema.parse(
        await json('/tickets/' + encodeURIComponent(id) + '/actions', {}, body),
      ),
    bulk: async (body: {
      ids: string[];
      action: 'assign' | 'solve' | 'priority';
      assigneeId?: string | null;
      priority?: s.SupportPriority;
      idempotencyKey: string;
    }) =>
      s.supportBulkResultSchema.parse(await json('/tickets/bulk', {}, body)),
    settings: async () =>
      s.supportSettingsSchema.parse(await json('/settings')),
    saveSettings: async (body: s.SupportSettings) =>
      s.supportSettingsSchema.parse(await json('/settings', {}, body, 'PUT')),
    // Composer tools (part 2b).
    savedReplies: async (query: c.SupportSavedReplyListInput = {}) =>
      c.supportSavedReplyPageSchema.parse(
        await json('/saved-replies', query as Query),
      ),
    suggestReplies: async (ticket: string) =>
      c.supportSavedReplySuggestSchema.parse(
        await json('/saved-replies/suggest', { ticket }),
      ),
    createReply: async (body: c.SupportSavedReplyCreate) =>
      c.supportSavedReplySchema.parse(
        await json(
          '/saved-replies',
          {},
          c.supportSavedReplyCreateSchema.parse(body),
        ),
      ),
    updateReply: async (id: string, body: c.SupportSavedReplyUpdate) =>
      c.supportSavedReplySchema.parse(
        await json(
          '/saved-replies/' + encodeURIComponent(id),
          {},
          c.supportSavedReplyUpdateSchema.parse(body),
          'PATCH',
        ),
      ),
    linkSearch: async (ticket: string, q: string) =>
      c.supportLinkSearchSchema.parse(
        await json('/link-search', { ticket, q }),
      ),
    // Help articles and assistant settings (part 3a).
    helpArticles: async (query: h.HelpArticleStaffListInput = {}) =>
      h.helpArticleStaffPageSchema.parse(
        await json('/help-articles', query as Query),
      ),
    createHelpArticle: async (body: h.HelpArticleCreate) =>
      h.helpArticleStaffSchema.parse(
        await json('/help-articles', {}, h.helpArticleCreateSchema.parse(body)),
      ),
    updateHelpArticle: async (id: string, body: h.HelpArticleUpdate) =>
      h.helpArticleStaffSchema.parse(
        await json(
          '/help-articles/' + encodeURIComponent(id),
          {},
          h.helpArticleUpdateSchema.parse(body),
          'PATCH',
        ),
      ),
    assistant: async () =>
      c.supportAssistantPageSchema.parse(await json('/assistant')),
    updateAssistant: async (
      key: c.SupportAssistantFlow['key'],
      body: c.SupportAssistantUpdate,
    ) =>
      c.supportAssistantPageSchema.parse(
        await json(
          '/assistant/' + encodeURIComponent(key),
          {},
          c.supportAssistantUpdateSchema.parse(body),
          'PATCH',
        ),
      ),
  };
}
