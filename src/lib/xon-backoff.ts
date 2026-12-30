/**
 * Shared cooldown for the free XposedOrNot tier.
 *
 * Its published free limits are per IP address: 2/second, 25/hour, 100/day,
 * with HTTP 429 when a window is spent. On a serverless deployment every scan
 * and the health probe share one IP, so retrying a rate-limited call just
 * spends more of the same budget.
 *
 * When a 429 or a Cloudflare challenge is seen, remember it for a short window
 * and let callers fail fast with the "busy" message instead of probing again.
 * The window is deliberately short: it also absorbs the 2/second burst limit,
 * which clears within seconds.
 */
export const XON_BACKOFF_MS = 10 * 60 * 1000;

let until = 0;

export function isXonCoolingDown(now = Date.now()): boolean {
  return until > now;
}

export function xonBackoffUntil(): number {
  return until;
}

export function noteXonRateLimited(now = Date.now(), ttlMs = XON_BACKOFF_MS): number {
  // Never shorten an existing cooldown.
  until = Math.max(until, now + ttlMs);
  return until;
}

/** Test seam: clears the module-level cooldown so cases stay independent. */
export function forgetXonBackoff(): void {
  until = 0;
}
