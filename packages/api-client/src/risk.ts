import {
  riskAccountActionSchema,
  riskAccountPageSchema,
  riskAccountSchema,
  riskCountsSchema,
  riskFlagPageSchema,
  riskFlagResolveSchema,
  riskRuleUpdateSchema,
  riskRulesSchema,
  riskStrikePageSchema,
  riskStrikeRevokeSchema,
  riskActionResultSchema,
  type RiskAccountAction,
  type RiskRuleUpdate,
  type RiskFlagResolve,
  type RiskStrikeRevoke,
} from '@auction-ng/shared/risk-schemas';
import { apiErrorFromResponse } from './auth';

// Fraud and risk (owner decisions 2026-11-30).
export function createRiskClient(
  baseUrl: string,
  credentials: { accessToken: string; deviceId: string },
) {
  async function request(path: string, method = 'GET', body?: unknown) {
    const response = await fetch(new URL(path, baseUrl), {
      method,
      headers: {
        Authorization: `Bearer ${credentials.accessToken}`,
        'X-Device-Id': credentials.deviceId,
        'Content-Type': 'application/json',
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(20000),
      cache: 'no-store',
    });
    if (!response.ok) throw await apiErrorFromResponse(response);
    return response.json() as Promise<unknown>;
  }
  const query = (input: Record<string, string | number | undefined>) => {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(input))
      if (v !== undefined && v !== '') q.set(k, String(v));
    return q.toString();
  };
  return {
    async counts() {
      return riskCountsSchema.parse(await request('/admin/risk/counts'));
    },
    async flags(
      input: {
        status?: 'open' | 'dismissed' | 'actioned';
        severity?: 'high' | 'medium' | 'low';
        rule?: string;
        userId?: string;
        q?: string;
        cursor?: string;
        limit?: number;
      } = {},
    ) {
      return riskFlagPageSchema.parse(
        await request('/admin/risk/flags?' + query(input)),
      );
    },
    async accounts(input: {
      view: 'watched' | 'suspended' | 'held';
      q?: string;
      cursor?: string;
      limit?: number;
    }) {
      return riskAccountPageSchema.parse(
        await request('/admin/risk/accounts?' + query(input)),
      );
    },
    async account(userId: string) {
      return riskAccountSchema.parse(
        await request('/admin/risk/accounts/' + encodeURIComponent(userId)),
      );
    },
    async strikes(input: { q?: string; cursor?: string; limit?: number } = {}) {
      return riskStrikePageSchema.parse(
        await request('/admin/risk/strikes?' + query(input)),
      );
    },
    async revokeStrike(input: RiskStrikeRevoke) {
      return riskActionResultSchema.parse(
        await request(
          '/admin/risk/strikes/revoke',
          'POST',
          riskStrikeRevokeSchema.parse(input),
        ),
      );
    },
    async rules() {
      return riskRulesSchema.parse(await request('/admin/risk/rules'));
    },
    async saveRule(input: RiskRuleUpdate) {
      return riskActionResultSchema.parse(
        await request(
          '/admin/risk/rules',
          'POST',
          riskRuleUpdateSchema.parse(input),
        ),
      );
    },
    async resolveFlag(input: RiskFlagResolve) {
      return riskActionResultSchema.parse(
        await request(
          '/admin/risk/flags/resolve',
          'POST',
          riskFlagResolveSchema.parse(input),
        ),
      );
    },
    async accountAction(input: RiskAccountAction) {
      return riskActionResultSchema.parse(
        await request(
          '/admin/risk/accounts/action',
          'POST',
          riskAccountActionSchema.parse(input),
        ),
      );
    },
  };
}
