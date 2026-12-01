import {
  buyerEmailPreferencesSchema,
  emailUnsubscribeResultSchema,
} from '@auction-ng/shared/email-schemas';
import { ApiError } from './auth';

/** A signed-in buyer's email choices (2026-12-01). */
export function createBuyerEmailClient(
  baseUrl: string,
  credentials: { accessToken: string; deviceId: string },
) {
  const headers = {
    Authorization: `Bearer ${credentials.accessToken}`,
    'X-Device-Id': credentials.deviceId,
  };
  async function call(init: RequestInit = {}) {
    const response = await fetch(
      new URL('/buyers/email-preferences', baseUrl),
      {
        cache: 'no-store',
        redirect: 'error',
        signal: AbortSignal.timeout(10000),
        ...init,
        headers: { ...headers, ...(init.headers ?? {}) },
      },
    );
    if (!response.ok) throw new ApiError(response.status);
    return buyerEmailPreferencesSchema.parse(await response.json());
  }
  return {
    get: () => call(),
    set: (newsAndOffers: boolean) =>
      call({
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          buyerEmailPreferencesSchema.parse({ newsAndOffers }),
        ),
      }),
  };
}

/** Unsubscribe from news and offers with the token from an email link. */
export async function unsubscribeFromNews(baseUrl: string, token: string) {
  const response = await fetch(new URL('/email/unsubscribe', baseUrl), {
    method: 'POST',
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.timeout(10000),
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token }),
  });
  if (!response.ok) throw new ApiError(response.status);
  return emailUnsubscribeResultSchema.parse(await response.json());
}
