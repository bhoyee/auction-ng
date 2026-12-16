import { serviceAuthorization } from '@auction-ng/shared';
import { Queue, Worker, type ConnectionOptions } from 'bullmq';
import { reportJobFailure } from './error-reporting';

// Email service (2026-12-01): sends queued emails (staff and group emails)
// every 10 seconds within the provider's rate limit. Emails wait in the
// database, so a missed run loses nothing.
export async function startEmailWorker(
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
    throw Error('Use a private email maintenance origin/token.');
  const queue = new Queue(options.queueName ?? 'giddydeal-email', {
    connection,
  });
  queue.on('error', () => console.warn('Email queue unavailable.'));
  let worker: Worker | undefined;
  try {
    await queue.upsertJobScheduler(
      'send',
      { every: 10000 },
      {
        name: 'send',
        data: {},
        opts: { attempts: 1, removeOnComplete: 20, removeOnFail: 20 },
      },
    );
    worker = new Worker(
      queue.name,
      async (job) => {
        if (job.name !== 'send') throw Error('Unknown email job.');
        const response = await fetch(new URL('/internal/email/send', origin), {
          method: 'POST',
          redirect: 'error',
          headers: {
            Authorization: await serviceAuthorization(
              options.token,
              '/internal/email/send',
            ),
          },
          signal: AbortSignal.timeout(60000),
        });
        if (!response.ok) throw Error('Email run failed: ' + response.status);
      },
      { connection, concurrency: 1 },
    );
    worker.on('error', () => console.warn('Email worker unavailable.'));
    worker.on('failed', () =>
      console.warn('Email sending will retry shortly.'),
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
