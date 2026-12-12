import { z } from 'zod';
import { emailSchema } from './auth-session-schemas';
import { recoveryCodeSchema, twoFactorProofSchema } from './two-factor-schemas';
export const staffRecoveryStartSchema = z
  .object({
    email: emailSchema,
    password: z.string().min(1).max(128),
    deviceId: z.uuid(),
    client: z.literal('web'),
  })
  .strict();
export const staffRecoveryVerifySchema = z
  .object({
    challengeId: z.uuid(),
    code: z.string().regex(/^\d{6}$/),
    recoveryCode: recoveryCodeSchema,
    deviceId: z.uuid(),
    client: z.literal('web'),
  })
  .strict();
export const staffRoles = [
  'admin',
  'manager',
  'intake',
  'warehouse',
  'finance',
  'support',
] as const;
export const staffSignInSchema = z
  .object({
    email: emailSchema,
    password: z.string().min(1).max(128),
    code: z
      .string()
      .regex(/^\d{6}$/)
      .optional(),
    deviceId: z.uuid(),
    client: z.literal('web'),
  })
  .strict();
export const staffPasswordSchema = z.string().min(15).max(128);
export const staffPasswordChangeSchema = z
  .object({
    currentPassword: z.string().min(1).max(128),
    newPassword: staffPasswordSchema,
    securityChallengeId: z.uuid(),
    factor: twoFactorProofSchema.optional(),
  })
  .strict();
export type StaffPasswordChange = z.infer<typeof staffPasswordChangeSchema>;
// Staff password reset by email (2026-12-12): a single-use 30-minute link.
export const staffResetTokenSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
export const staffResetRequestSchema = z
  .object({ email: emailSchema, client: z.literal('web') })
  .strict();
export const staffResetCheckSchema = z
  .object({ token: staffResetTokenSchema })
  .strict();
export const staffResetCheckResultSchema = z
  .object({ twoFactor: z.boolean(), expiresAt: z.iso.datetime() })
  .strict();
export const staffResetFinishSchema = z
  .object({
    token: staffResetTokenSchema,
    newPassword: staffPasswordSchema,
    factor: twoFactorProofSchema.optional(),
  })
  .strict();
export type StaffResetFinish = z.infer<typeof staffResetFinishSchema>;
