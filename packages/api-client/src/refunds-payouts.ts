import * as s from '@auction-ng/shared/refunds-payouts';
import { apiErrorFromResponse } from './auth';

type Query = Record<string, string | number | undefined>;
export type QueueAction =
  | 'approve'
  | 'reject'
  | 'send-back'
  | 'resubmit'
  | 'ask-for-id'
  | 'retry'
  | 'send-now'
  | 'levy-returned'
  | 'levy-kept'
  | 'id-received';

// Finance › Refunds and payouts (2026-12-04).
export function createRefundsPayoutsClient(
  baseUrl: string,
  credentials: { accessToken: string; deviceId: string },
) {
  async function json(path: string, query: Query = {}, body?: unknown) {
    const url = new URL('/admin/refunds-payouts' + path, baseUrl);
    for (const [k, v] of Object.entries(query))
      if (v !== undefined && v !== '') url.searchParams.set(k, String(v));
    const response = await fetch(url, {
      method: body === undefined ? 'GET' : 'POST',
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
    list: async (query: s.QueueQuery = {}) =>
      s.queuePageSchema.parse(await json('', query as Query)),
    detail: async (ref: string) =>
      s.queueDetailSchema.parse(await json('/' + encodeURIComponent(ref))),
    act: async (ref: string, action: QueueAction, body: s.QueueActionInput) =>
      s.queueActionResultSchema.parse(
        await json('/' + encodeURIComponent(ref) + '/' + action, {}, body),
      ),
    rules: async () => s.payoutRulesSchema.parse(await json('/rules')),
    saveRules: async (body: s.PayoutRulesUpdate) =>
      s.payoutRulesSchema.parse(await json('/rules', {}, body)),
  };
}
