import { z } from 'zod';

// Deleted items (owner 2026-12-12): a deleted lot, lot setup item, inventory
// batch or archived role can be restored for 30 or 60 days; after that the
// nightly clean-up removes it permanently. Records with sale, money or
// pickup history are always kept.

export const RECORD_RETENTION_DAYS = [30, 60] as const;
export type RecordRetentionDays = (typeof RECORD_RETENTION_DAYS)[number];
export const DEFAULT_RECORD_RETENTION_DAYS: RecordRetentionDays = 30;

const days = z.union([z.literal(30), z.literal(60)]);

export const recordRetentionSchema = z
  .object({
    days,
    revision: z.number().int().positive(),
    updatedAt: z.iso.datetime(),
    updatedBy: z.string().nullable(),
    /** Deleted items already 30 days old: what switching to 30 removes tonight. */
    dueAt30: z.number().int().nonnegative(),
  })
  .strict();
export type RecordRetention = z.infer<typeof recordRetentionSchema>;

export const recordRetentionUpdateSchema = z
  .object({
    days,
    expectedRevision: z.number().int().positive(),
    reason: z.string().trim().min(5, 'Say why you’re changing it.').max(240),
    idempotencyKey: z.uuid(),
  })
  .strict();
export type RecordRetentionUpdate = z.input<typeof recordRetentionUpdateSchema>;

export const recordPurgeResultSchema = z
  .object({
    days,
    removed: z.number().int().nonnegative(),
    kept: z.number().int().nonnegative(),
    skipped: z.number().int().nonnegative(),
  })
  .strict();
export type RecordPurgeResult = z.infer<typeof recordPurgeResultSchema>;

/** When a deleted item is removed permanently, unless restored first. */
export function removalDate(deletedAt: string | Date, retentionDays: number) {
  const at = typeof deletedAt === 'string' ? Date.parse(deletedAt) : +deletedAt;
  if (!Number.isFinite(at)) throw new RangeError('Invalid deletion time.');
  return new Date(at + retentionDays * 86_400_000);
}
