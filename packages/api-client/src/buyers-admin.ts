import * as s from '@auction-ng/shared/buyers-admin';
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
    method: 'GET' | 'PUT' = 'GET',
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
  };
}
export type BuyersAdminClient = ReturnType<typeof createBuyersAdminClient>;
