import { z } from 'zod';
import { twoFactorProofSchema } from './two-factor-schemas';
import {
  emailSchema,
  webRefreshSchema,
  profileSchema,
  tokenResponseSchema,
} from './auth-session-schemas';
export {
  emailSchema,
  profileSchema,
  tokenResponseSchema,
} from './auth-session-schemas';
export function normalizeNigerianPhone(input: string): string {
  const compact = input.replace(/[\s()-]/g, '');
  const phone = /^0[789]\d{9}$/.test(compact)
    ? `+234${compact.slice(1)}`
    : compact;
  if (!/^\+234[789]\d{9}$/.test(phone))
    throw new RangeError(
      'Enter a Nigerian mobile number, for example 0803 123 4567.',
    );
  return phone;
}
const device = { deviceId: z.uuid(), client: z.enum(['web', 'mobile']) };
export const buyerAuthRateLimits = {
  login: { ip: 10, device: 8 },
  signup: { ip: 10, device: 5 },
  reset: { ip: 5, device: 3 },
} as const;
export const buyerPasswordSchema = z.string().min(12).max(128);
/** Placeholder shown in phone fields. */
export const NIGERIAN_PHONE_EXAMPLE = '08031234567';
/**
 * A Nigerian mobile number as people write it: exactly 11 digits, no "+" or
 * spaces, starting 070, 080, 081, 090 or 091 (owner, 2026-12-02). The server
 * stores it as +234… (normalizeNigerianPhone).
 */
export const nigerianPhoneSchema = z
  .string()
  .regex(/^\d*$/, 'Use numbers only, for example 08031234567.')
  .regex(
    /^0[789][01]\d{8}$/,
    'Enter your 11-digit Nigerian phone number, for example 08031234567.',
  );
/**
 * What to show under the phone field as soon as the buyer leaves it, or
 * null when it is fine. Empty is left to the submit check.
 */
export function phoneFieldProblem(value: string): string | null {
  const digits = value.trim();
  if (!digits || nigerianPhoneSchema.safeParse(digits).success) return null;
  if (!/^\d*$/.test(digits))
    return 'Use numbers only, for example 08031234567.';
  if (digits.length < 11)
    return `A Nigerian mobile number has 11 digits. You have ${digits.length}.`;
  return 'This isn’t a valid Nigerian mobile number. It should start with 070, 080, 081, 090 or 091.';
}
/** As phoneFieldProblem, for the email field. */
export function emailFieldProblem(value: string): string | null {
  if (!value.trim() || emailSchema.safeParse(value).success) return null;
  return 'This email address isn’t valid. Check it, for example ada@gmail.com.';
}
export const requestCodeSchema = z.discriminatedUnion('purpose', [
  z
    .object({
      email: emailSchema,
      ...device,
      purpose: z.literal('login'),
      password: buyerPasswordSchema,
    })
    .strict(),
  z
    .object({
      email: emailSchema,
      ...device,
      purpose: z.literal('signup'),
      password: buyerPasswordSchema,
      name: z.string().trim().min(1).max(120),
      /** Required at sign-up (owner, 2026-12-02). */
      phone: nigerianPhoneSchema,
      website: z.string().max(200).optional(),
      /** "Send me news and offers", unticked by default (2026-12-01). */
      newsAndOffers: z.boolean().optional(),
    })
    .strict(),
  z
    .object({ email: emailSchema, ...device, purpose: z.literal('reset') })
    .strict(),
]);
export const verifyCodeSchema = z
  .object({
    challengeId: z.uuid(),
    factor: twoFactorProofSchema.optional(),
    code: z.string().regex(/^\d{6}$/),
    ...device,
  })
  .strict();
export const resetPasswordSchema = verifyCodeSchema
  .extend({ newPassword: buyerPasswordSchema })
  .strict();
export const changePasswordSchema = z
  .object({
    currentPassword: buyerPasswordSchema,
    newPassword: buyerPasswordSchema,
    securityChallengeId: z.uuid().optional(),
    factor: twoFactorProofSchema.optional(),
  })
  .strict();
export const refreshSchema = z.discriminatedUnion('client', [
  webRefreshSchema,
  z
    .object({
      client: z.literal('mobile'),
      deviceId: z.uuid(),
      refreshToken: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
    })
    .strict(),
]);
export const profilePatchSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    phone: z
      .string()
      .max(32)
      .transform((value, ctx) => {
        try {
          return value.trim() ? normalizeNigerianPhone(value) : null;
        } catch {
          ctx.addIssue({
            code: 'custom',
            message: 'Enter a Nigerian mobile number.',
          });
          return z.NEVER;
        }
      })
      .nullable()
      .optional(),
    address: z.string().trim().max(1000).nullable().optional(),
  })
  .strict();
export const codeRequestedSchema = z
  .object({
    challengeId: z.uuid(),
    expiresInSeconds: z.number().int().positive(),
    message: z.string(),
  })
  .strict();
export type RequestCodeInput = z.infer<typeof requestCodeSchema>;
export type VerifyCodeInput = z.infer<typeof verifyCodeSchema>;
export type RefreshInput = z.infer<typeof refreshSchema>;
export type Profile = z.infer<typeof profileSchema>;
export type TokenResponse = z.infer<typeof tokenResponseSchema>;
