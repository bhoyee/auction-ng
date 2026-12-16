import { serviceAuthorization } from '@auction-ng/shared';
import { Queue, Worker, type ConnectionOptions } from 'bullmq';
import { reportJobFailure } from './error-reporting';

// Buyers list (2026-12-01): recomputes buyer figures (spend, wins, strikes,
// last active, segment) that changed, every minute. Changes wait in the
// database, so a missed run loses nothing.
export async function startBuyerStatsWorker(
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
    throw Error('Use a private buyers maintenance origin/token.');
  const queue = new Queue(options.queueName ?? 'giddydeal-buyer-stats', {
    connection,
  });
  queue.on('error', () => console.warn('Buyer stats queue unavailable.'));
  let worker: Worker | undefined;
  try {
    await queue.upsertJobScheduler(
      'stats',
      { every: 60000 },
      {
        name: 'stats',
        data: {},
        opts: { attempts: 1, removeOnComplete: 20, removeOnFail: 20 },
      },
    );
    worker = new Worker(
      queue.name,
      async (job) => {
        if (job.name !== 'stats') throw Error('Unknown buyer stats job.');
        const response = await fetch(
          new URL('/internal/buyers/stats', origin),
          {
            method: 'POST',
            redirect: 'error',
            headers: {
              Authorization: await serviceAuthorization(
                options.token,
                '/internal/buyers/stats',
              ),
            },
            signal: AbortSignal.timeout(60000),
          },
        );
        if (!response.ok)
          throw Error('Buyer stats run failed: ' + response.status);
      },
      { connection, concurrency: 1 },
    );
    worker.on('error', () => console.warn('Buyer stats worker unavailable.'));
    worker.on('failed', () =>
      console.warn('Buyer figures will refresh again in a minute.'),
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
