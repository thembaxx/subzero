/**
 * Fixed-window limiter for the metered endpoints.
 *
 * Per process only: on a serverless deployment each instance keeps its own
 * counters, so the effective limit is instances x limit. That is deliberate
 * for the single-operator cost guardrail it protects here (an authenticated
 * user looping the HIBP-backed scan). Move the counters to a shared store
 * before relying on this as a security control.
 */

export type RateLimitRule = { limit: number; windowMs: number };

export type RateLimitResult = {
  allowed: boolean;
  remaining: number;
  /** Seconds until the window resets; sent as Retry-After on refusal. */
  retryAfterSeconds: number;
};

export class FixedWindowLimiter {
  private readonly hits = new Map<string, { windowStart: number; count: number }>();

  constructor(private readonly rule: RateLimitRule) {}

  consume(key: string, now = Date.now()): RateLimitResult {
    const entry = this.hits.get(key);
    const windowStart =
      entry && now - entry.windowStart < this.rule.windowMs ? entry.windowStart : now;
    const count = entry && entry.windowStart === windowStart ? entry.count + 1 : 1;
    this.hits.set(key, { windowStart, count });
    this.sweep(now);
    const remaining = Math.max(0, this.rule.limit - count);
    return {
      allowed: count <= this.rule.limit,
      remaining,
      retryAfterSeconds: Math.max(1, Math.ceil((windowStart + this.rule.windowMs - now) / 1000)),
    };
  }

  /** Drop expired windows so a long-lived process cannot grow without bound. */
  private sweep(now: number) {
    if (this.hits.size < 512) return;
    for (const [key, entry] of this.hits) {
      if (now - entry.windowStart >= this.rule.windowMs) this.hits.delete(key);
    }
  }
}
