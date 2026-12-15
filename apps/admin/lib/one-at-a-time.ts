/**
 * Runs a read one at a time (2026-12-15). Opening the portal signals a
 * refresh several times within a moment (page load, window focus, live
 * connection), which used to send every menu count three times at once. A
 * signal during a read asks for one more afterwards, so no change is missed.
 */
export function oneAtATime(read: () => Promise<unknown>) {
  let running = false;
  let again = false;
  return async function run(): Promise<void> {
    if (running) {
      again = true;
      return;
    }
    running = true;
    try {
      do {
        again = false;
        // Each read handles its own failure; one must not block the next.
        await read().catch(() => undefined);
      } while (again);
    } finally {
      running = false;
    }
  };
}
