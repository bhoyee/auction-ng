// After a server reboot the worker and the API start together, but the API
// needs longer. Waiting here avoids a burst of failed jobs and false alerts
// (2026-12-15). The wait is limited: jobs retry by themselves anyway.
export async function waitForApi(
  apiUrl: string,
  options: {
    timeoutMs?: number;
    everyMs?: number;
    request?: (url: URL, init: RequestInit) => Promise<{ ok: boolean }>;
  } = {},
): Promise<boolean> {
  const { timeoutMs = 90_000, everyMs = 1000, request = fetch } = options;
  const url = new URL('/health', apiUrl);
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      const response = await request(url, {
        redirect: 'error',
        signal: AbortSignal.timeout(5000),
      });
      if (response.ok) return true;
    } catch {
      // Not listening yet.
    }
    if (Date.now() + everyMs > deadline) return false;
    await new Promise((done) => setTimeout(done, everyMs));
  }
}
