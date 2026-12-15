import {
  staffConfirmChallengeSchema,
  staffConfirmFinishSchema,
  staffConfirmStartSchema,
  staffConfirmStatusSchema,
  type StaffConfirmFinish,
} from '@auction-ng/shared/staff-policy';
import { ApiError } from './auth';

/** Staff confirm it's them before sensitive actions. */
export function createStaffConfirmClient(
  baseUrl: string,
  credentials: { accessToken: string; deviceId: string },
) {
  async function request(path = '', body?: unknown): Promise<unknown> {
    const response = await fetch(
      new URL('/auth/staff/confirm' + path, baseUrl),
      {
        method: body === undefined ? 'GET' : 'POST',
        cache: 'no-store',
        redirect: 'error',
        headers: {
          Authorization: `Bearer ${credentials.accessToken}`,
          'X-Device-Id': credentials.deviceId,
          'Content-Type': 'application/json',
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(15000),
      },
    );
    if (!response.ok) {
      const value: unknown = await response.json().catch(() => undefined);
      const record =
        value && typeof value === 'object'
          ? (value as Record<string, unknown>)
          : {};
      const text = (key: string) =>
        typeof record[key] === 'string' ? record[key] : undefined;
      // These messages are written for staff: show them as they are.
      throw new ApiError(
        response.status,
        text('code'),
        text('field'),
        text('message'),
      );
    }
    return response.json();
  }
  return {
    async status() {
      return staffConfirmStatusSchema.parse(await request());
    },
    /** Without an authenticator: checks the password and emails a code. */
    async start(password: string) {
      return staffConfirmChallengeSchema.parse(
        await request('/start', staffConfirmStartSchema.parse({ password })),
      );
    },
    async finish(input: StaffConfirmFinish) {
      return staffConfirmStatusSchema.parse(
        await request('/finish', staffConfirmFinishSchema.parse(input)),
      );
    },
  };
}
