import { withdrawalAttentionSchema } from '@auction-ng/shared/withdrawal-attention';
import { apiErrorFromResponse } from './auth';

/** Just the buyer's withdrawal to-dos, for the site-wide ID banner. */
export async function fetchWithdrawalAttention(
  baseUrl: string,
  options: { accessToken: string; deviceId: string },
) {
  const response = await fetch(new URL('/withdrawals/attention', baseUrl), {
    headers: {
      Authorization: `Bearer ${options.accessToken}`,
      'X-Device-Id': options.deviceId,
    },
    signal: AbortSignal.timeout(30000),
  });
  if (!response.ok) throw await apiErrorFromResponse(response);
  return withdrawalAttentionSchema.parse(await response.json());
}
