import { ApiError } from '@auction-ng/api-client/auth';

const RETRY_AFTER_MS = [3_000, 15_000, 60_000];

/**
 * Records a page visit for the activity log without ever interrupting the
 * person (owner report 2026-12-15: one failed visit left a red message on
 * every page). Retries reuse the same key, so a visit is never counted twice.
 */
export async function recordVisit(
  send: (key: string) => Promise<unknown>,
  wait = (ms: number) =>
    new Promise<void>((done) => {
      setTimeout(done, ms);
    }),
) {
  const key = crypto.randomUUID();
  for (let attempt = 0; ; attempt++) {
    try {
      await send(key);
      return true;
    } catch (cause) {
      // The API refused it, so asking again gives the same answer. A 401 is
      // an expired pass, renewed in the background.
      const refused =
        cause instanceof ApiError &&
        cause.status < 500 &&
        ![401, 429].includes(cause.status);
      const delay = RETRY_AFTER_MS[attempt];
      // The API reports its own failures to System logs.
      if (refused || delay === undefined) return false;
      await wait(delay);
    }
  }
}
