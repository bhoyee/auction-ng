import { serviceAuthorization } from '@auction-ng/shared';
import { Queue, Worker, type ConnectionOptions } from 'bullmq';
import { reportJobFailure } from './error-reporting';

// Server disk alert (2026-12-02): checks disk use every hour; the API tells
// admins once a day when it passes 80% and again at 90%.
export async function startDiskCheckWorker(
  connection: ConnectionOptions,
  options: { token: string; apiUrl: string; queueName?: string },
) {
  const origin = new URL(options.apiUrl);
  if (
    origin.protocol !== 'http:' ||
    !['api', 'localhost', '127.0.0.1'].includes(origin.hostname) ||
    origin.username ||
    origin.password ||
    options.token.length < 32
  )
    throw Error('Use a private maintenance origin/token.');
  const queue = new Queue(options.queueName ?? 'giddydeal-disk-check', {
    connection,
  });
  queue.on('error', () => console.warn('Disk check queue unavailable.'));
  let worker: Worker | undefined;
  try {
    await queue.upsertJobScheduler(
      'disk',
      { every: 3_600_000 },
      {
        name: 'disk',
        data: {},
        opts: { attempts: 1, removeOnComplete: 20, removeOnFail: 20 },
      },
    );
    worker = new Worker(
      queue.name,
      async (job) => {
        if (job.name !== 'disk') throw Error('Unknown disk check job.');
        const response = await fetch(
          new URL('/internal/system/disk-check', origin),
          {
            method: 'POST',
            redirect: 'error',
            headers: {
              Authorization: await serviceAuthorization(
                options.token,
                '/internal/system/disk-check',
              ),
            },
            signal: AbortSignal.timeout(60000),
          },
        );
        if (!response.ok) throw Error('Disk check failed: ' + response.status);
      },
      { connection, concurrency: 1 },
    );
    worker.on('error', () => console.warn('Disk check worker unavailable.'));
    worker.on('failed', () =>
      console.warn('The disk will be checked again in an hour.'),
    );
    worker.on('failed', (_job, error) => reportJobFailure(queue.name, error));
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
