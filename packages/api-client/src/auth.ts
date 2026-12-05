import {
  profileSchema,
  tokenResponseSchema,
  webRefreshSchema,
  type TokenResponse,
} from '@auction-ng/shared/auth-session-schemas';
import type { TwoFactorProof } from '@auction-ng/shared/two-factor-schemas';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code?: string,
    // For FIELD_ERROR: the form field and a plain-language message to show
    // next to it. A field of "form" means the message is for the whole form.
    readonly field?: string,
    readonly detail?: string,
  ) {
    super(detail ?? `The request failed (${status}).`);
  }
}
export async function apiErrorFromResponse(response: Response) {
  const value: unknown = await response.json().catch(() => undefined);
  const record =
    value && typeof value === 'object'
      ? (value as Record<string, unknown>)
      : {};
  if (
    record.code === 'FIELD_ERROR' &&
    typeof record.field === 'string' &&
    typeof record.message === 'string'
  )
    return new ApiError(
      response.status,
      'FIELD_ERROR',
      record.field,
      record.message,
    );
  const code = [
    'TWO_FACTOR_REQUIRED',
    'TWO_FACTOR_INVALID',
    'PURCHASE_UNLOCK_REQUIRED',
    'WITHDRAWAL_IN_PROGRESS',
    'BVN_ALREADY_LINKED',
    'BANK_ACCOUNT_ALREADY_LINKED',
    'WITHDRAWAL_ACCOUNT_HELD',
    'WITHDRAWAL_BUYER_SUSPENDED',
  ].includes(String(record.code))
    ? String(record.code)
    : undefined;
  return new ApiError(
    response.status,
    code,
    undefined,
    (code === 'PURCHASE_UNLOCK_REQUIRED' ||
      code === 'WITHDRAWAL_IN_PROGRESS' ||
      code === 'BVN_ALREADY_LINKED' ||
      code === 'BANK_ACCOUNT_ALREADY_LINKED' ||
      code === 'WITHDRAWAL_ACCOUNT_HELD' ||
      code === 'WITHDRAWAL_BUYER_SUSPENDED') &&
      typeof record.message === 'string'
      ? record.message
      : undefined,
  );
}
export type AuthClientOptions = {
  client: 'web' | 'mobile';
  deviceId: string;
  origin?: string;
};
export function createAuthClient(baseUrl: string, options: AuthClientOptions) {
  async function request(
    path: string,
    method: string,
    body?: unknown,
    accessToken?: string,
  ): Promise<unknown> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'X-Device-Id': options.deviceId,
    };
    if (options.client === 'web') headers['X-Auction-Client'] = 'web';
    if (options.origin) headers.Origin = options.origin;
    if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
    const response = await fetch(new URL(`/auth/${path}`, baseUrl), {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      credentials: options.client === 'web' ? 'include' : 'omit',
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) throw await apiErrorFromResponse(response);
    return response.status === 204 ? undefined : response.json();
  }
  const device = { client: options.client, deviceId: options.deviceId };
  const refreshInput = async (refreshToken?: string) => {
    if (options.client === 'web') return webRefreshSchema.parse(device);
    const { refreshSchema } = await import('@auction-ng/shared/auth-schemas');
    return refreshSchema.parse({ ...device, refreshToken });
  };
  function tokens(value: unknown): TokenResponse {
    const result = tokenResponseSchema.parse(value);
    if (options.client === 'mobile' && !result.refreshToken)
      throw new Error('Mobile refresh token missing.');
    return result;
  }
  return {
    async session(accessToken: string, activity = false) {
      const { buyerSessionStateSchema, buyerActivitySchema } =
        await import('@auction-ng/shared/buyer-session');
      return buyerSessionStateSchema.parse(
        await request(
          activity ? 'activity' : 'session',
          activity ? 'POST' : 'GET',
          activity ? buyerActivitySchema.parse({}) : undefined,
          accessToken,
        ),
      );
    },
    async requestCode(
      email: string,
      password?: string,
      purpose: 'login' | 'signup' | 'reset' = 'login',
      name = 'GiddyDeal buyer',
      website = '',
      newsAndOffers = false,
      phone = '',
    ) {
      const { codeRequestedSchema, requestCodeSchema } =
        await import('@auction-ng/shared/auth-schemas');
      return codeRequestedSchema.parse(
        await request(
          'request-code',
          'POST',
          requestCodeSchema.parse({
            ...device,
            email,
            purpose,
            ...(purpose === 'reset' ? {} : { password }),
            ...(purpose === 'signup'
              ? {
                  name,
                  phone,
                  website,
                  ...(newsAndOffers ? { newsAndOffers } : {}),
                }
              : {}),
          }),
        ),
      );
    },
    /** A fresh code for the open request; use the returned challengeId. */
    async resendCode(challengeId: string) {
      const { codeRequestedSchema, resendCodeSchema } =
        await import('@auction-ng/shared/auth-schemas');
      return codeRequestedSchema.parse(
        await request(
          'resend-code',
          'POST',
          resendCodeSchema.parse({ ...device, challengeId }),
        ),
      );
    },
    async verifyCode(
      challengeId: string,
      code: string,
      factor?: TwoFactorProof,
    ) {
      const { verifyCodeSchema } =
        await import('@auction-ng/shared/auth-schemas');
      return tokens(
        await request(
          'verify-code',
          'POST',
          verifyCodeSchema.parse({ ...device, challengeId, code, factor }),
        ),
      );
    },
    async resetPassword(
      challengeId: string,
      code: string,
      newPassword: string,
      factor?: TwoFactorProof,
    ) {
      const { resetPasswordSchema } =
        await import('@auction-ng/shared/auth-schemas');
      await request(
        'reset-password',
        'POST',
        resetPasswordSchema.parse({
          ...device,
          challengeId,
          code,
          newPassword,
          factor,
        }),
      );
    },
    async changePassword(
      accessToken: string,
      currentPassword: string,
      newPassword: string,
      security?: { securityChallengeId: string; factor: TwoFactorProof },
    ) {
      const { changePasswordSchema } =
        await import('@auction-ng/shared/auth-schemas');
      await request(
        'change-password',
        'POST',
        changePasswordSchema.parse({
          currentPassword,
          newPassword,
          ...security,
        }),
        accessToken,
      );
    },
    async refresh(refreshToken?: string) {
      return tokens(
        await request('refresh', 'POST', await refreshInput(refreshToken)),
      );
    },
    async logout(refreshToken?: string) {
      await request('logout', 'POST', await refreshInput(refreshToken));
    },
    async getProfile(accessToken: string) {
      return profileSchema.parse(
        await request('profile', 'GET', undefined, accessToken),
      );
    },
    async updateProfile(
      accessToken: string,
      value:
        | string
        | { name: string; phone?: string | null; address?: string | null },
    ) {
      const { profilePatchSchema } =
        await import('@auction-ng/shared/auth-schemas');
      return profileSchema.parse(
        await request(
          'profile',
          'PATCH',
          profilePatchSchema.parse(
            typeof value === 'string' ? { name: value } : value,
          ),
          accessToken,
        ),
      );
    },
  };
}
