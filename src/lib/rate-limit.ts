/**
 * Fixed-window limiters for the metered endpoints.
 *
 * `FixedWindowLimiter` is per process only: on a serverless deployment each
 * instance keeps its own counters, so the effective limit is instances x limit.
 * That is the fallback used when no shared store is configured.
 * `SharedFixedWindowLimiter` is the one endpoints actually instantiate: it
 * uses Upstash Redis REST when configured and falls back to the process-local
 * window when it is not, or when Redis is unreachable.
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

export type UpstashRedisConfig = { url: string; token: string };

export function upstashConfigFromEnv(): UpstashRedisConfig | null {
  const url = process.env.UPSTASH_REDIS_REST_URL?.trim();
  const token = process.env.UPSTASH_REDIS_REST_TOKEN?.trim();
  if (!url || !token) return null;
  return { url: url.replace(/\/+$/, ""), token };
}

/**
 * Serverless-safe fixed-window limiter backed by Upstash Redis REST pipeline.
 * Falls back to the process-local FixedWindowLimiter when Redis is unconfigured
 * or temporarily unreachable, so metered endpoints stay protected without
 * turning a Redis outage into a hard outage.
 */
export class SharedFixedWindowLimiter {
  private readonly fallback: FixedWindowLimiter;

  constructor(
    private readonly namespace: string,
    private readonly rule: RateLimitRule,
    private readonly getConfig: () => UpstashRedisConfig | null = upstashConfigFromEnv,
    private readonly fetcher: typeof fetch = fetch,
  ) {
    this.fallback = new FixedWindowLimiter(rule);
  }

  async consume(key: string, now = Date.now()): Promise<RateLimitResult & { shared: boolean }> {
    const config = this.getConfig();
    if (!config) return { ...this.fallback.consume(key, now), shared: false };

    const bucket = Math.floor(now / this.rule.windowMs);
    const redisKey = `trace:rl:${this.namespace}:${key}:${bucket}`;
    const windowEndsAt = (bucket + 1) * this.rule.windowMs;
    const ttlMs = Math.max(1000, windowEndsAt - now);

    try {
      const response = await this.fetcher(`${config.url}/pipeline`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${config.token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify([
          ["INCR", redisKey],
          ["PEXPIRE", redisKey, ttlMs, "NX"],
        ]),
        cache: "no-store",
        signal: AbortSignal.timeout(3000),
      });
      if (!response.ok) return { ...this.fallback.consume(key, now), shared: false };
      const data = (await response.json()) as Array<{ result?: unknown }>;
      const count = Number(data?.[0]?.result);
      if (!Number.isFinite(count) || count < 1) {
        return { ...this.fallback.consume(key, now), shared: false };
      }
      return {
        allowed: count <= this.rule.limit,
        remaining: Math.max(0, this.rule.limit - count),
        retryAfterSeconds: Math.max(1, Math.ceil(ttlMs / 1000)),
        shared: true,
      };
    } catch {
      return { ...this.fallback.consume(key, now), shared: false };
    }
  }
}
