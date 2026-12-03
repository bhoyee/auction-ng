import { buyerRemindersSchema } from '@auction-ng/shared/buyer-reminder-schemas';
import { ApiError } from './auth';

/** A signed-in buyer's reminder settings. */
export function createBuyerRemindersClient(
  baseUrl: string,
  credentials: { accessToken: string; deviceId: string },
) {
  const headers = {
    Authorization: `Bearer ${credentials.accessToken}`,
    'X-Device-Id': credentials.deviceId,
  };
  async function call(init: RequestInit = {}) {
    const response = await fetch(new URL('/buyers/reminders', baseUrl), {
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(10000),
      ...init,
      headers: { ...headers, ...(init.headers ?? {}) },
    });
    if (!response.ok) throw new ApiError(response.status);
    return buyerRemindersSchema.parse(await response.json());
  }
  return {
    get: () => call(),
    set: (endingSoon: boolean) =>
      call({
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(buyerRemindersSchema.parse({ endingSoon })),
      }),
  };
}
