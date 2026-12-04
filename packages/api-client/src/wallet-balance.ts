import { walletBalanceSchema } from '@auction-ng/shared/wallet-balance-schema';
import { walletStatusSchema } from '@auction-ng/shared/wallet-status';
import { ApiError } from './auth';

export async function readWalletBalance(
  baseUrl: string,
  credentials: { accessToken: string; deviceId: string },
) {
  const response = await fetch(new URL('/wallet', baseUrl), {
    cache: 'no-store',
    redirect: 'error',
    headers: {
      Authorization: `Bearer ${credentials.accessToken}`,
      'X-Device-Id': credentials.deviceId,
    },
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw new ApiError(response.status);
  return walletBalanceSchema.parse(await response.json());
}

/** Whether the buyer's wallet is on hold; never includes the staff reason. */
export async function readWalletStatus(
  baseUrl: string,
  credentials: { accessToken: string; deviceId: string },
) {
  const response = await fetch(new URL('/wallet/status', baseUrl), {
    cache: 'no-store',
    redirect: 'error',
    headers: {
      Authorization: `Bearer ${credentials.accessToken}`,
      'X-Device-Id': credentials.deviceId,
    },
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw new ApiError(response.status);
  return walletStatusSchema.parse(await response.json());
}
