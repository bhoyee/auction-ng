import * as s from '@auction-ng/shared/support-tickets';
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
    method?: 'POST' | 'PUT',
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
  };
}
