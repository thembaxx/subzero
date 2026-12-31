/**
 * Process-local TTL cache with single-flight for upstream probes.
 *
 * On serverless each instance has its own cache, but within an instance a
 * burst of unauthenticated requests for /api/health or /api/auth/providers
 * should share one upstream call instead of fanning out to Supabase, HIBP or
 * XposedOrNot. Failed loads are never cached.
 */
export function createTtlCache<T>(ttlMs: number) {
  let entry: { key: string; expiresAt: number; value: T } | null = null;
  let inFlight: { key: string; promise: Promise<T> } | null = null;

  return {
    async get(key: string, load: () => Promise<T>): Promise<T> {
      if (entry && entry.key === key && entry.expiresAt > Date.now()) return entry.value;
      if (inFlight && inFlight.key === key) return inFlight.promise;
      const promise = load().then(
        (value) => {
          entry = { key, expiresAt: Date.now() + ttlMs, value };
          if (inFlight?.promise === promise) inFlight = null;
          return value;
        },
        (error: unknown) => {
          if (inFlight?.promise === promise) inFlight = null;
          throw error;
        },
      );
      inFlight = { key, promise };
      return promise;
    },
    clear() {
      entry = null;
      inFlight = null;
    },
  };
}

/** Best-effort client address for an anonymous rate-limit key. */
export function clientAddress(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  const realIp = request.headers.get("x-real-ip")?.trim();
  return forwarded || realIp || "anonymous";
}
