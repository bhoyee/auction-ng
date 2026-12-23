import { z } from 'zod';

// Engineering › System health (2026-12-14). Read-only status of the services
// behind the marketplace, for staff with system.view.
export const systemHealthStatuses = ['ok', 'warning', 'down', 'off'] as const;
export type SystemHealthStatus = (typeof systemHealthStatuses)[number];

export const systemHealthCheckIds = [
  'api',
  'database',
  'redis',
  'search',
  'realtime',
  'worker',
  'bid-saving',
  'closing',
  'email',
  'payments',
  'storage',
] as const;
export type SystemHealthCheckId = (typeof systemHealthCheckIds)[number];

const count = z.number().int().nonnegative();
const ms = z.number().nonnegative().nullable();

export const systemHealthCheckSchema = z
  .object({
    id: z.enum(systemHealthCheckIds),
    status: z.enum(systemHealthStatuses),
    summary: z.string().max(120),
    detail: z.string().max(240).optional(),
    latencyMs: ms.optional(),
  })
  .strict();

export const systemHealthQueueSchema = z
  .object({
    id: z.string().max(60),
    label: z.string().max(60),
    waiting: count,
    active: count,
    delayed: count,
    /** Old failures kept for review: capped, and not cleared by recovery. */
    failed: count,
    /** The latest finished run failed. */
    failing: z.boolean(),
    lastFailedAt: z.iso.datetime().nullable(),
  })
  .strict();

export const systemHealthSchema = z
  .object({
    status: z.enum(systemHealthStatuses),
    checkedAt: z.iso.datetime(),
    checks: z.array(systemHealthCheckSchema),
    queues: z.array(systemHealthQueueSchema),
    bids: z
      .object({
        samples: count,
        p50Ms: ms,
        p95Ms: ms,
        maxMs: ms,
        targetMs: z.number().positive(),
        windowMinutes: z.number().int().positive(),
      })
      .strict(),
    server: z
      .object({
        diskUsedPercent: z.number().min(0).max(100).nullable(),
        diskFreeBytes: z.number().nonnegative().nullable(),
        diskTotalBytes: z.number().nonnegative().nullable(),
        memoryUsedPercent: z.number().min(0).max(100),
        memoryTotalBytes: z.number().nonnegative(),
        load: z.tuple([z.number(), z.number(), z.number()]),
        cpus: z.number().int().positive(),
        /** Share of all cores busy, measured over half a second. */
        cpuBusyPercent: z.number().min(0).max(100).nullable(),
        uptimeSeconds: z.number().nonnegative(),
        apiUptimeSeconds: z.number().nonnegative(),
      })
      .strict(),
  })
  .strict();
export type SystemHealth = z.infer<typeof systemHealthSchema>;
export type SystemHealthCheck = z.infer<typeof systemHealthCheckSchema>;
export type SystemHealthQueue = z.infer<typeof systemHealthQueueSchema>;

/** The worst status wins; switched-off parts never raise the page status. */
export function overallSystemStatus(
  statuses: readonly SystemHealthStatus[],
): SystemHealthStatus {
  if (statuses.includes('down')) return 'down';
  if (statuses.includes('warning')) return 'warning';
  return 'ok';
}

/** Redis key the worker refreshes every minute (milliseconds since epoch). */
export const WORKER_HEARTBEAT_KEY = 'giddydeal:worker:heartbeat';
