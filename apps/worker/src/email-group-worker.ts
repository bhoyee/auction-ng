import { serviceAuthorization } from '@auction-ng/shared';
import { Queue, Worker, type ConnectionOptions } from 'bullmq';
import { reportJobFailure } from './error-reporting';

// Email a group (2026-12-01): every 15 seconds, starts scheduled group
// emails that are due and queues the next batch of each one. Progress is
// kept in the database, so a missed run loses nothing.
export async function startEmailGroupWorker(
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
    throw Error('Use a private email group origin/token.');
  const queue = new Queue(options.queueName ?? 'giddydeal-email-groups', {
    connection,
  });
  queue.on('error', () => console.warn('Email group queue unavailable.'));
  let worker: Worker | undefined;
  try {
    await queue.upsertJobScheduler(
      'send',
      { every: 15000 },
      {
        name: 'send',
        data: {},
        opts: { attempts: 1, removeOnComplete: 20, removeOnFail: 20 },
      },
    );
    worker = new Worker(
      queue.name,
      async (job) => {
        if (job.name !== 'send') throw Error('Unknown email group job.');
        const response = await fetch(
          new URL('/internal/email-groups/run', origin),
          {
            method: 'POST',
            redirect: 'error',
            headers: {
              Authorization: await serviceAuthorization(
                options.token,
                '/internal/email-groups/run',
              ),
            },
            signal: AbortSignal.timeout(60000),
          },
        );
        if (!response.ok)
          throw Error('Group email run failed: ' + response.status);
      },
      { connection, concurrency: 1 },
    );
    worker.on('error', () => console.warn('Email group worker unavailable.'));
    worker.on('failed', () =>
      console.warn('Group emails continue on the next run.'),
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
