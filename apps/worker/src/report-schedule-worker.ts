import { serviceAuthorization } from '@auction-ng/shared';
import { Queue, Worker, type ConnectionOptions } from 'bullmq';
import { reportJobFailure } from './error-reporting';

// Scheduled reports (2026-12-11): every minute, asks the API to queue due
// scheduled reports and email them. Runs are kept in the database, so a
// missed run loses nothing.
export async function startReportScheduleWorker(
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
    throw Error('Use a private report schedule origin/token.');
  const queue = new Queue(options.queueName ?? 'giddydeal-report-schedules', {
    connection,
  });
  queue.on('error', () => console.warn('Report schedule queue unavailable.'));
  let worker: Worker | undefined;
  try {
    await queue.upsertJobScheduler(
      'send',
      { every: 60000 },
      {
        name: 'send',
        data: {},
        opts: { attempts: 1, removeOnComplete: 20, removeOnFail: 20 },
      },
    );
    worker = new Worker(
      queue.name,
      async (job) => {
        if (job.name !== 'send') throw Error('Unknown report schedule job.');
        const response = await fetch(
          new URL('/internal/report-schedules/run', origin),
          {
            method: 'POST',
            redirect: 'error',
            headers: {
              Authorization: await serviceAuthorization(
                options.token,
                '/internal/report-schedules/run',
              ),
            },
            // Each run renders a few small files and sends a few emails.
            signal: AbortSignal.timeout(600000),
          },
        );
        if (!response.ok)
          throw Error('Report schedule run failed: ' + response.status);
      },
      { connection, concurrency: 1 },
    );
    worker.on('error', () =>
      console.warn('Report schedule worker unavailable.'),
    );
    worker.on('failed', () =>
      console.warn('Scheduled reports continue on the next run.'),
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
