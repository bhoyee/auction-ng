import { createApi } from './app';
import { AuthService } from './auth/auth-service';
import { fillInboxHashes } from './auth/email-inbox';
import {
  flushErrorReports,
  reportError,
  startErrorReporting,
} from './error-reporting';
import { startStallWatch, traceDeprecations } from './stall-watch';

async function main() {
  startErrorReporting('api');
  traceDeprecations();
  startStallWatch();
  const app = await createApi();
  // Before taking sign-ups, so existing buyers' inboxes are already known.
  await fillInboxHashes(app.get(AuthService).db)
    .then((shared) => {
      if (shared)
        console.warn(
          `${shared} buyer accounts share an inbox with an older one.`,
        );
    })
    .catch(() => console.error('Could not fill buyer inboxes.'));
  await app.listen(Number(process.env.API_PORT ?? 4000), '0.0.0.0');
  // Zero-downtime deploys (2026-11-30): when the old copy is stopped, stop
  // taking new connections and let requests in progress finish (bounded),
  // while the new copy already serves traffic.
  let closing = false;
  for (const signal of ['SIGINT', 'SIGTERM'] as const)
    process.once(signal, () => {
      if (closing) return;
      closing = true;
      const force = setTimeout(() => process.exit(0), 25_000);
      force.unref();
      void app
        .close()
        .catch(() => undefined)
        .then(() => flushErrorReports())
        .finally(() => process.exit(0));
    });
}

main().catch(async (error: unknown) => {
  console.error(
    'API startup failed. Check configuration and port availability.',
  );
  reportError(error, { job: 'startup' });
  await flushErrorReports();
  process.exitCode = 1;
});
