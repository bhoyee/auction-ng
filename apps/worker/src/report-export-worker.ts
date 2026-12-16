import { serviceAuthorization } from '@auction-ng/shared';
import { Queue, Worker, type ConnectionOptions } from 'bullmq';
import { reportJobFailure } from './error-reporting';

// Report exports (2026-12-11): every 5 seconds, asks the API to make queued
// export files and delete expired ones. Jobs are kept in the database, so a
// missed run loses nothing.
export async function startReportExportWorker(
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
    throw Error('Use a private report export origin/token.');
  const queue = new Queue(options.queueName ?? 'giddydeal-report-exports', {
    connection,
  });
  queue.on('error', () => console.warn('Report export queue unavailable.'));
  let worker: Worker | undefined;
  try {
    await queue.upsertJobScheduler(
      'send',
      { every: 5000 },
      {
        name: 'send',
        data: {},
        opts: { attempts: 1, removeOnComplete: 20, removeOnFail: 20 },
      },
    );
    worker = new Worker(
      queue.name,
      async (job) => {
        if (job.name !== 'send') throw Error('Unknown report export job.');
        const response = await fetch(
          new URL('/internal/report-exports/run', origin),
          {
            method: 'POST',
            redirect: 'error',
            headers: {
              Authorization: await serviceAuthorization(
                options.token,
                '/internal/report-exports/run',
              ),
            },
            // A million-row export takes a few minutes.
            signal: AbortSignal.timeout(900000),
          },
        );
        if (!response.ok)
          throw Error('Report export run failed: ' + response.status);
      },
      { connection, concurrency: 1 },
    );
    worker.on('error', () => console.warn('Report export worker unavailable.'));
    worker.on('failed', () =>
      console.warn('Report exports continue on the next run.'),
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
