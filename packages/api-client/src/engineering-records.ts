import {
  databaseBackupPageSchema,
  systemLogPageSchema,
  type DatabaseBackupPage,
  type DatabaseBackupQuery,
  type SystemLogPage,
  type SystemLogQuery,
} from '@auction-ng/shared/engineering-records';
import {
  mobileLogDetailSchema,
  mobileLogPageSchema,
  type MobileLogDetail,
  type MobileLogPage,
  type MobileLogQuery,
} from '@auction-ng/shared/mobile-logs';
import { apiErrorFromResponse } from './auth';

// Engineering › System logs, Mobile logs and Database backups (2026-12-15). Read-only,
// system.view only.
type Credentials = { accessToken: string; deviceId: string };

async function read(
  baseUrl: string,
  path: string,
  credentials: Credentials,
  query: Record<string, string | number | undefined> = {},
) {
  const url = new URL(path, baseUrl);
  for (const [key, value] of Object.entries(query))
    if (value !== undefined && value !== '')
      url.searchParams.set(key, String(value));
  const response = await fetch(url, {
    headers: {
      Authorization: `Bearer ${credentials.accessToken}`,
      'X-Device-Id': credentials.deviceId,
    },
    signal: AbortSignal.timeout(15_000),
    cache: 'no-store',
  });
  if (!response.ok) throw await apiErrorFromResponse(response);
  return (await response.json()) as unknown;
}

export async function readSystemLogs(
  baseUrl: string,
  credentials: Credentials,
  query: SystemLogQuery = {},
): Promise<SystemLogPage> {
  return systemLogPageSchema.parse(
    await read(baseUrl, '/admin/system-logs', credentials, {
      ...query,
      limit: query.limit === undefined ? undefined : Number(query.limit),
    }),
  );
}

export async function readDatabaseBackups(
  baseUrl: string,
  credentials: Credentials,
  query: DatabaseBackupQuery = {},
): Promise<DatabaseBackupPage> {
  return databaseBackupPageSchema.parse(
    await read(baseUrl, '/admin/database-backups', credentials, {
      ...query,
      limit: query.limit === undefined ? undefined : Number(query.limit),
    }),
  );
}

export async function readMobileLogs(
  baseUrl: string,
  credentials: Credentials,
  query: MobileLogQuery = {},
): Promise<MobileLogPage> {
  return mobileLogPageSchema.parse(
    await read(baseUrl, '/admin/mobile-logs', credentials, query),
  );
}

export async function readMobileLog(
  baseUrl: string,
  credentials: Credentials,
  id: string,
): Promise<MobileLogDetail> {
  return mobileLogDetailSchema.parse(
    await read(
      baseUrl,
      '/admin/mobile-logs/' + encodeURIComponent(id),
      credentials,
    ),
  );
}
