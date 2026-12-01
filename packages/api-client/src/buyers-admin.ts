import * as s from '@auction-ng/shared/buyers-admin';
import * as d from '@auction-ng/shared/buyer-detail';
import { staffMutationResultSchema } from '@auction-ng/shared';
import { apiErrorFromResponse } from './auth';

type Query = Record<string, string | number | undefined>;

// Buyers list for staff (2026-12-01).
export function createBuyersAdminClient(
  baseUrl: string,
  credentials: { accessToken: string; deviceId: string },
) {
  async function json(
    path: string,
    query: Query = {},
    method: 'GET' | 'PUT' | 'POST' = 'GET',
    body?: unknown,
  ): Promise<unknown> {
    const url = new URL('/admin/buyers' + path, baseUrl);
    for (const [k, v] of Object.entries(query))
      if (v !== undefined && v !== '') url.searchParams.set(k, String(v));
    const response = await fetch(url, {
      method,
      headers: {
        Authorization: `Bearer ${credentials.accessToken}`,
        'X-Device-Id': credentials.deviceId,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(60_000),
      cache: 'no-store',
    });
    if (!response.ok) throw await apiErrorFromResponse(response);
    return response.json();
  }
  return {
    list: async (query: s.BuyerListQuery) =>
      s.buyerListPageSchema.parse(await json('', query as Query)),
    overview: async () => s.buyerOverviewSchema.parse(await json('/overview')),
    export: async (query: s.BuyerListQuery) =>
      s.buyerExportSchema.parse(await json('/export', query as Query)),
    preferences: async () =>
      s.buyerPreferencesSchema.parse(await json('/preferences')),
    savePreferences: async (value: s.BuyerPreferences) =>
      s.buyerPreferencesSchema.parse(
        await json('/preferences', {}, 'PUT', value),
      ),
    // Buyer page (2026-12-01).
    detail: async (id: string) =>
      d.buyerDetailSchema.parse(await json('/' + encodeURIComponent(id))),
    spend: async (id: string) =>
      d.buyerSpendSchema.parse(
        await json('/' + encodeURIComponent(id) + '/spend'),
      ),
    records: async <T extends d.BuyerRecordTab>(
      id: string,
      tab: T,
      query: { cursor?: string; limit?: number } = {},
    ): Promise<d.BuyerTabPage<T>> =>
      d.buyerTabPageSchemas[tab].parse(
        await json(
          '/' + encodeURIComponent(id) + '/records/' + tab,
          query as Query,
        ),
      ) as d.BuyerTabPage<T>,
    revealPhone: async (id: string) =>
      d.buyerPhoneRevealSchema.parse(
        await json(
          '/' + encodeURIComponent(id) + '/reveal-phone',
          {},
          'POST',
          {},
        ),
      ),
    mentionStaff: async (q?: string) =>
      d.buyerMentionStaffSchema.parse(await json('/mention-staff', { q })),
    addNote: async (id: string, input: d.BuyerNoteInput) =>
      staffMutationResultSchema.parse(
        await json(
          '/' + encodeURIComponent(id) + '/notes',
          {},
          'POST',
          d.buyerNoteInputSchema.parse(input),
        ),
      ),
  };
}
export type BuyersAdminClient = ReturnType<typeof createBuyersAdminClient>;
