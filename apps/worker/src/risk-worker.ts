import { serviceAuthorization } from '@auction-ng/shared';
import { Queue, Worker, type ConnectionOptions } from 'bullmq';
import { reportJobFailure } from './error-reporting';

// Fraud and risk, part 2 (2026-11-30): checks new sign-ins, bids, bid
// cancellations, refund requests and disputes against the risk rules every
// minute. The API keeps the scan position, so a missed run loses nothing.
export async function startRiskWorker(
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
    throw Error('Use a private risk maintenance origin/token.');
  const queue = new Queue(options.queueName ?? 'giddydeal-risk', {
    connection,
  });
  queue.on('error', () => console.warn('Risk queue unavailable.'));
  let worker: Worker | undefined;
  try {
    await queue.upsertJobScheduler(
      'scan',
      { every: 60000 },
      {
        name: 'scan',
        data: {},
        opts: { attempts: 1, removeOnComplete: 20, removeOnFail: 20 },
      },
    );
    worker = new Worker(
      queue.name,
      async (job) => {
        if (job.name !== 'scan') throw Error('Unknown risk job.');
        const response = await fetch(new URL('/internal/risk/scan', origin), {
          method: 'POST',
          redirect: 'error',
          headers: {
            Authorization: await serviceAuthorization(
              options.token,
              '/internal/risk/scan',
            ),
          },
          signal: AbortSignal.timeout(55000),
        });
        if (!response.ok) throw Error('Risk scan failed: ' + response.status);
      },
      { connection, concurrency: 1 },
    );
    worker.on('error', () => console.warn('Risk worker unavailable.'));
    worker.on('failed', () =>
      console.warn('Risk scan will run again in a minute.'),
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
