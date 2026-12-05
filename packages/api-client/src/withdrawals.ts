import {
  withdrawalIdSchema,
  type WithdrawalBankInput,
  type WithdrawalStartInput,
  type WithdrawalConfirmInput,
  type WithdrawalReviewInput,
  withdrawalBankInputSchema,
  withdrawalBankSchema,
  withdrawalConfirmSchema,
  withdrawalOverviewSchema,
  withdrawalAttentionSchema,
  withdrawalPageSchema,
  withdrawalQuoteSchema,
  withdrawalReviewSchema,
  withdrawalSchema,
  withdrawalStartSchema,
  bankChangeSchema,
  bankChangeStartSchema,
  type BankChangeStartInput,
} from '@auction-ng/shared/withdrawal-schemas';
import {
  pageInputSchema,
  type PageInput,
} from '@auction-ng/shared/page-schemas';
import { apiErrorFromResponse } from './auth';
export function createWithdrawalClient(
  baseUrl: string,
  options: { accessToken: string; deviceId: string },
) {
  async function request(path: string, body?: unknown): Promise<unknown> {
    const response = await fetch(new URL(path, baseUrl), {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        Authorization: `Bearer ${options.accessToken}`,
        'X-Device-Id': options.deviceId,
        'Content-Type': 'application/json',
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(30000),
    });
    if (!response.ok) throw await apiErrorFromResponse(response);
    return response.json();
  }
  return {
    async cancel(id: string) {
      withdrawalIdSchema.parse(id);
      return withdrawalSchema.parse(
        await request('/withdrawals/' + id + '/cancel', {}),
      );
    },
    async startBankChange(input: BankChangeStartInput) {
      return bankChangeSchema.parse(
        await request(
          '/withdrawals/bank-change/start',
          bankChangeStartSchema.parse(input),
        ),
      );
    },
    async confirmBankChange(input: WithdrawalConfirmInput) {
      return bankChangeSchema.parse(
        await request(
          '/withdrawals/bank-change/confirm',
          withdrawalConfirmSchema.parse(input),
        ),
      );
    },
    async getBankChange(id: string) {
      withdrawalIdSchema.parse(id);
      return bankChangeSchema.parse(
        await request('/withdrawals/bank-change/' + id),
      );
    },
    async retryBankChange(id: string) {
      withdrawalIdSchema.parse(id);
      return bankChangeSchema.parse(
        await request('/withdrawals/bank-change/' + id + '/retry', {}),
      );
    },
    async overview() {
      return withdrawalOverviewSchema.parse(
        await request('/withdrawals/overview'),
      );
    },
    /** Anything the buyer must do, like sending ID for a withdrawal. */
    async attention() {
      return withdrawalAttentionSchema.parse(
        await request('/withdrawals/attention'),
      );
    },
    async retryBank() {
      return withdrawalBankSchema.parse(
        await request('/withdrawals/bank/retry', {}),
      );
    },
    async verifyBank(input: WithdrawalBankInput) {
      return withdrawalBankSchema.parse(
        await request(
          '/withdrawals/bank',
          withdrawalBankInputSchema.parse(input),
        ),
      );
    },
    async quote(amountKobo: number) {
      return withdrawalQuoteSchema.parse(
        await request('/withdrawals/quote', { amountKobo }),
      );
    },
    async start(input: WithdrawalStartInput) {
      return withdrawalSchema.parse(
        await request('/withdrawals/start', withdrawalStartSchema.parse(input)),
      );
    },
    async confirm(input: WithdrawalConfirmInput) {
      return withdrawalSchema.parse(
        await request(
          '/withdrawals/confirm',
          withdrawalConfirmSchema.parse(input),
        ),
      );
    },
    async get(id: string) {
      withdrawalIdSchema.parse(id);
      return withdrawalSchema.parse(await request('/withdrawals/' + id));
    },
    async history(input: PageInput = {}) {
      const page = pageInputSchema.parse(input),
        query = new URLSearchParams({ limit: String(page.limit) });
      if (page.cursor) query.set('cursor', page.cursor);
      return withdrawalPageSchema.parse(await request('/withdrawals?' + query));
    },
    async review(id: string, input: WithdrawalReviewInput) {
      withdrawalIdSchema.parse(id);
      return withdrawalSchema.parse(
        await request(
          `/admin/withdrawals/${id}/review`,
          withdrawalReviewSchema.parse(input),
        ),
      );
    },
  };
}
