// System health bid speed (2026-12-14): how long the API takes to run the
// accept script, kept in this process's memory only. Recording is a clock read
// and an array write, so it never adds Redis or database work to a bid.
const WINDOW_MS = 60 * 60 * 1000;
const MAX_SAMPLES = 5000;

export type BidTimingSummary = {
  samples: number;
  p50Ms: number | null;
  p95Ms: number | null;
  maxMs: number | null;
};

export class BidTimings {
  private readonly at: number[] = [];
  private readonly ms: number[] = [];
  constructor(private readonly now: () => number = Date.now) {}

  record(durationMs: number) {
    if (!Number.isFinite(durationMs) || durationMs < 0) return;
    this.at.push(this.now());
    this.ms.push(durationMs);
    if (this.at.length > MAX_SAMPLES) {
      this.at.shift();
      this.ms.shift();
    }
  }

  summary(): BidTimingSummary {
    const since = this.now() - WINDOW_MS;
    while (this.at.length && (this.at[0] ?? 0) < since) {
      this.at.shift();
      this.ms.shift();
    }
    const sorted = [...this.ms].sort((a, b) => a - b);
    const pick = (q: number) => {
      if (!sorted.length) return null;
      const i = Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1);
      return round(sorted[Math.max(0, i)] ?? 0);
    };
    return {
      samples: sorted.length,
      p50Ms: pick(0.5),
      p95Ms: pick(0.95),
      maxMs: sorted.length ? round(sorted[sorted.length - 1] ?? 0) : null,
    };
  }
}

const round = (value: number) => Math.round(value * 10) / 10;
export const BID_TIMING_WINDOW_MINUTES = WINDOW_MS / 60_000;

/** One per API process; the bid service records, System health reads. */
export const bidTimings = new BidTimings();
