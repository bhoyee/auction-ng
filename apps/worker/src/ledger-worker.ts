import { serviceAuthorization } from '@auction-ng/shared';
import { Queue, Worker, type ConnectionOptions } from 'bullmq';
import { reportJobFailure } from './error-reporting';

// Finance › Wallets and ledger (2026-12-03): the customer wallet float is
// refreshed every minute and the six ledger integrity checks run every
// hour. Both are read-only API calls; a failed check alerts staff from the
// API, not from here.
export async function startLedgerWorker(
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
  const queue = new Queue(options.queueName ?? 'giddydeal-ledger', {
    connection,
  });
  queue.on('error', () => console.warn('Ledger queue unavailable.'));
  let worker: Worker | undefined;
  try {
    await queue.upsertJobScheduler(
      'ledger-float',
      { every: 60_000 },
      {
        name: 'float',
        data: {},
        opts: { attempts: 1, removeOnComplete: 20, removeOnFail: 20 },
      },
    );
    await queue.upsertJobScheduler(
      'ledger-integrity',
      { every: 3_600_000 },
      {
        name: 'integrity',
        data: {},
        opts: { attempts: 2, removeOnComplete: 20, removeOnFail: 50 },
      },
    );
    worker = new Worker(
      queue.name,
      async (job) => {
        if (job.name !== 'float' && job.name !== 'integrity')
          throw Error('Unknown ledger job.');
        const response = await fetch(
          new URL('/internal/finance/ledger/' + job.name, origin),
          {
            method: 'POST',
            redirect: 'error',
            headers: {
              Authorization: await serviceAuthorization(
                options.token,
                '/internal/finance/ledger/' + job.name,
              ),
            },
            // The checks read every entry; a large ledger takes a while.
            signal: AbortSignal.timeout(
              job.name === 'float' ? 30_000 : 600_000,
            ),
          },
        );
        if (!response.ok)
          throw Error('Ledger ' + job.name + ' failed: ' + response.status);
      },
      { connection, concurrency: 1 },
    );
    worker.on('error', () => console.warn('Ledger worker unavailable.'));
    worker.on('failed', (job) =>
      console.warn(
        job?.name === 'integrity'
          ? 'Ledger checks failed to run; they will run again within the hour.'
          : 'Wallet float refresh failed; it will try again in a minute.',
      ),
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
