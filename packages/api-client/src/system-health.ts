import {
  systemHealthSchema,
  type SystemHealth,
} from '@auction-ng/shared/system-health';
import { apiErrorFromResponse } from './auth';

// Engineering › System health (2026-12-14). Read-only, system.view only.
export async function readSystemHealth(
  baseUrl: string,
  credentials: { accessToken: string; deviceId: string },
): Promise<SystemHealth> {
  const response = await fetch(new URL('/admin/system-health', baseUrl), {
    headers: {
      Authorization: `Bearer ${credentials.accessToken}`,
      'X-Device-Id': credentials.deviceId,
    },
    signal: AbortSignal.timeout(15_000),
    cache: 'no-store',
  });
  if (!response.ok) throw await apiErrorFromResponse(response);
  return systemHealthSchema.parse(await response.json());
}
