import { Queue, Worker, type ConnectionOptions } from 'bullmq';
import { WORKER_HEARTBEAT_KEY } from '@auction-ng/shared';

// Worker heartbeat (2026-12-14): a BullMQ job pings an outside monitor
// (Healthchecks.io) every minute, so the owner is alerted when the worker or
// its Redis queue stops. Running it as a queued job, not a timer, proves jobs
// are actually being processed. The URL is a secret: never log it.
// Each run also stores the time in Redis for the staff System health page.
export function heartbeatTarget(raw: string | undefined): URL | undefined {
  if (!raw) return undefined;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw Error('WORKER_HEARTBEAT_URL must be a valid https URL.');
  }
  if (url.protocol !== 'https:' || url.username || url.password)
    throw Error('WORKER_HEARTBEAT_URL must be https without credentials.');
  return url;
}

export async function startHeartbeatWorker(
  connection: ConnectionOptions,
  options: { url?: URL; queueName?: string; everyMs?: number },
) {
  const queue = new Queue(options.queueName ?? 'giddydeal-heartbeat', {
    connection,
  });
  queue.on('error', () => console.warn('Heartbeat queue unavailable.'));
  let worker: Worker | undefined;
  try {
    await queue.upsertJobScheduler(
      'heartbeat',
      { every: options.everyMs ?? 60_000 },
      {
        name: 'heartbeat',
        data: {},
        opts: { attempts: 1, removeOnComplete: 5, removeOnFail: 20 },
      },
    );
    worker = new Worker(
      queue.name,
      async (job) => {
        if (job.name !== 'heartbeat') throw Error('Unknown heartbeat job.');
        const client = await queue.client;
        await client.set(WORKER_HEARTBEAT_KEY, String(Date.now()), 'EX', 600);
        if (!options.url) return;
        const response = await fetch(options.url, {
          method: 'GET',
          redirect: 'error',
          signal: AbortSignal.timeout(10_000),
        });
        if (!response.ok) throw Error('Heartbeat failed: ' + response.status);
      },
      { connection, concurrency: 1 },
    );
    worker.on('error', () => console.warn('Heartbeat worker unavailable.'));
    worker.on('failed', () =>
      console.warn('Heartbeat not delivered; retrying in a minute.'),
    );
    await worker.waitUntilReady();
    const active = worker;
    return {
      close: async () => {
        await active.close();
        await queue.close();
      },
    };
  } catch (error) {
    await worker?.close();
    await queue.close();
    throw error;
  }
}
