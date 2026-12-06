// Support live layer helpers shared by the admin, web and mobile clients.
// No validation library here so buyer pages can use it cheaply.

/** At most one "typing" ping per this many ms while someone types. */
export const SUPPORT_TYPING_THROTTLE_MS = 2000;
/** Typing stops by itself after this long without a keystroke. */
export const SUPPORT_TYPING_IDLE_MS = 5000;
/** Receivers hide typing dots if no ping arrives for this long. */
export const SUPPORT_TYPING_SHOW_MS = SUPPORT_TYPING_IDLE_MS + 2000;
export const SUPPORT_PRESENCE_WATCH_MAX = 60;

type Clock = {
  now: () => number;
  setTimeout: (run: () => void, ms: number) => unknown;
  clearTimeout: (handle: unknown) => void;
};
const realClock: Clock = {
  now: () => Date.now(),
  setTimeout: (run, ms) => setTimeout(run, ms),
  clearTimeout: (handle) =>
    clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/**
 * Turns keystrokes into throttled typing pings and one "stopped" message,
 * sent on idle, on send or when the box empties.
 */
export function typingNotifier(
  send: (typing: boolean) => void,
  clock: Clock = realClock,
) {
  let typing = false;
  let sent = 0;
  let timer: unknown;
  const stop = () => {
    if (timer !== undefined) clock.clearTimeout(timer);
    timer = undefined;
    if (!typing) return;
    typing = false;
    send(false);
  };
  return {
    /** Call on every change to the message box. */
    input(text: string) {
      if (!text.trim()) {
        stop();
        return;
      }
      const now = clock.now();
      if (!typing || now - sent >= SUPPORT_TYPING_THROTTLE_MS) {
        typing = true;
        sent = now;
        send(true);
      }
      if (timer !== undefined) clock.clearTimeout(timer);
      timer = clock.setTimeout(stop, SUPPORT_TYPING_IDLE_MS);
    },
    stop,
  };
}

/** Highest sequence in a list, or null for an empty list. */
export function newestSequence(items: readonly { sequence: number }[]) {
  let top: number | null = null;
  for (const item of items)
    if (top === null || item.sequence > top) top = item.sequence;
  return top;
}

/** Merge newly fetched messages into the list: no duplicates, in order. */
export function mergeMessages<T extends { id: string; sequence: number }>(
  current: readonly T[],
  incoming: readonly T[],
): T[] {
  const byId = new Map<string, T>();
  for (const item of current) byId.set(item.id, item);
  for (const item of incoming) byId.set(item.id, item);
  return [...byId.values()].sort((a, b) => a.sequence - b.sequence);
}
