import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { logEvent } from "@/lib/log";
import { SharedFixedWindowLimiter } from "@/lib/rate-limit";
import { clientAddress, createTtlCache } from "@/lib/ttl-cache";
import { isXonCoolingDown, noteXonRateLimited } from "@/lib/xon-backoff";

export const dynamic = "force-dynamic";

const healthLimiter = new SharedFixedWindowLimiter("health", {
  limit: 120,
  windowMs: 60_000,
});
const PROBE_CACHE_TTL_MS = 60_000;
const SUPABASE_PROBE_TTL_MS = 30_000;
const supabaseProbeCache = createTtlCache<Check>(SUPABASE_PROBE_TTL_MS);
let cachedBreachProbe: { key: string; expiresAt: number; check: Check } | null = null;
/**
 * The free fallback provider is probed unauthenticated from /api/health, and
 * its free tier is per-IP behind Cloudflare: 2/second, 25/hour, 100/day for
 * check-email. Probing every 60s would spend 60 requests an hour against a
 * 25/hour cap, so the TTL is longer than the keyed probe's and a 429 pushes
 * the next probe further out. A short cache at 60s was not enough: the cap is
 * an hour, not a minute.
 */
const FALLBACK_PROBE_TTL_MS = 15 * 60 * 1000;
const FALLBACK_PROBE_BACKOFF_MS = 30 * 60 * 1000;
let cachedFallbackProbe: {
  expiresAt: number;
  ok: boolean;
  status?: number;
  challenged?: boolean;
  detail?: string;
} | null = null;

/**
 * `detail` names which capability is misconfigured, which is useful to the
 * operator and not something to hand an anonymous visitor. With
 * HEALTH_DETAIL_TOKEN set, detail is only returned to a caller that presents it
 * in `x-health-token`; the ok flags alone stay public, and carry no secret.
 */
function detailAllowed(request: Request): boolean {
  const expected = process.env.HEALTH_DETAIL_TOKEN;
  const given = request.headers.get("x-health-token");
  if (!expected || !given) return false;
  const expectedBytes = Buffer.from(expected);
  const givenBytes = Buffer.from(given);
  if (expectedBytes.length !== givenBytes.length) return false;
  return timingSafeEqual(expectedBytes, givenBytes);
}

/**
 * Deployment self-check for the operator.
 *
 * Reports whether each piece of configuration is present and usable, so a
 * misconfiguration is diagnosable from one request instead of from the shape of
 * an unrelated failure (a dead Supabase project reads as "no providers" and
 * looks identical to "sign-in is switched off").
 *
 * Never includes a secret, a token, or a user's data: only presence and the
 * result of a live, unauthenticated reachability probe against Supabase.
 */

type Check = {
  id: string;
  ok: boolean;
  /** Short, non-sensitive explanation of what is wrong when ok is false. */
  detail?: string;
  /**
   * Informational checks report a capability that has a working fallback, so
   * they do not decide the overall verdict.
   */
  informational?: boolean;
};

export async function GET(request: Request) {
  const budget = await healthLimiter.consume(clientAddress(request));
  if (!budget.allowed) {
    return NextResponse.json(
      { ok: false, error: "Too many health checks. Please try again shortly." },
      {
        status: 429,
        headers: { "Cache-Control": "no-store", "Retry-After": String(budget.retryAfterSeconds) },
      },
    );
  }

  const checks: Check[] = [];
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;

  // 1. Supabase reachable and answering at all. Cached briefly and coalesced
  //    in-process so an anonymous burst cannot turn into a burst of upstream
  //    calls; a failed probe is still re-tried on the next request.
  let supabaseOk = false;
  if (!url || !key) {
    checks.push({
      id: "supabase-config",
      ok: false,
      detail: "NEXT_PUBLIC_SUPABASE_URL or NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY is missing.",
    });
  } else {
    try {
      const endpoint = new URL("/auth/v1/settings", url);
      const check = await supabaseProbeCache.get(`${endpoint.href}|${key}`, async () => {
        try {
          const result = await fetch(endpoint, {
            headers: { apikey: key },
            cache: "no-store",
            signal: AbortSignal.timeout(5000),
          });
          return {
            id: "supabase-reachable",
            ok: result.ok,
            detail: result.ok
              ? undefined
              : "The Supabase project did not answer. Its URL may point at a deleted or paused project.",
          };
        } catch {
          throw new Error("Supabase host unreachable");
        }
      });
      supabaseOk = check.ok;
      checks.push(check);
    } catch {
      checks.push({
        id: "supabase-reachable",
        ok: false,
        detail: "The Supabase host could not be reached at all. Check the project URL in env.",
      });
    }
  }

  // 2. For an enabled Google provider, its OAuth client must actually exist.
  if (supabaseOk) {
    const googleReady = process.env.GOOGLE_OAUTH_READY !== "false";
    const hasClient = Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET);
    checks.push({
      id: "google-inbox-refresh",
      ok: hasClient,
      informational: true,
      detail: hasClient
        ? undefined
        : "GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET are unset: a connected inbox works once and cannot refresh after sign-in.",
    });
    checks.push({
      id: "google-oauth-visible",
      ok: googleReady,
      informational: true,
      detail: googleReady
        ? undefined
        : "GOOGLE_OAUTH_READY=false hides Google sign-in by configuration.",
    });
  }

  // 3. Configuration that only affects one feature, reported regardless. These
  //    are informational: the app still runs with email sign-in, a local
  //    review fallback, and process-local rate limiting.
  checks.push({
    id: "token-store",
    ok: Boolean(process.env.TRACE_TOKEN_KEY),
    informational: true,
    detail: process.env.TRACE_TOKEN_KEY
      ? undefined
      : "TRACE_TOKEN_KEY is unset: a connected inbox cannot be refreshed.",
  });
  checks.push({
    id: "breach-provider",
    ok: Boolean(process.env.HIBP_API_KEY),
    informational: true,
    detail: process.env.HIBP_API_KEY
      ? undefined
      : "HIBP_API_KEY is unset: breach checks use the free XposedOrNot source.",
  });
  checks.push({
    id: "account-deletion",
    ok: Boolean(process.env.SUPABASE_SERVICE_ROLE_KEY),
    informational: true,
    detail: process.env.SUPABASE_SERVICE_ROLE_KEY
      ? undefined
      : "SUPABASE_SERVICE_ROLE_KEY is unset: account deletion reports not available.",
  });
  const hasSharedLimiter = Boolean(
    process.env.UPSTASH_REDIS_REST_URL && process.env.UPSTASH_REDIS_REST_TOKEN,
  );
  checks.push({
    id: "shared-rate-limit",
    ok: hasSharedLimiter,
    informational: true,
    detail: hasSharedLimiter
      ? undefined
      : "UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN are unset: rate limiting falls back to process-local memory.",
  });

  // 4. The breach key must actually be accepted, not merely present: a key that
  //    is wrong or expired reads as "temporarily unavailable" at scan time, so a
  //    presence-only check would report ok while every scan silently failed.
  //    `/breachedaccount` is the endpoint that validates a key (it answers 401 for
  //    a bad one; the public `/subscription` and `/breaches` routes answer 200 for
  //    anything). The probe address is a literal test domain, not a real person.
  const hibpKey = process.env.HIBP_API_KEY;
  let hibpAccepted: boolean | undefined;
  if (hibpKey) {
    const now = Date.now();
    if (
      cachedBreachProbe &&
      cachedBreachProbe.key === hibpKey &&
      cachedBreachProbe.expiresAt > now
    ) {
      hibpAccepted = cachedBreachProbe.check.ok;
      checks.push({ ...cachedBreachProbe.check, informational: true });
    } else {
      let check: Check;
      try {
        const res = await fetch(
          "https://haveibeenpwned.com/api/v3/breachedaccount/trace-health-probe@example.com?truncateResponse=true",
          {
            headers: {
              "hibp-api-key": hibpKey,
              "user-agent": "Trace-Digital-Footprint",
            },
            cache: "no-store",
            signal: AbortSignal.timeout(8000),
          },
        );
        // 200 (breached) or 404 (no match) both mean the key was accepted.
        const accepted = res.status === 200 || res.status === 404;
        // Log the status so an operator can tell a refused key (401) from a
        // rate-limited probe (429) without exposing the key.
        logEvent({
          event: "health.breach_key_probe",
          outcome: accepted ? "ok" : "failed",
          code: String(res.status),
        });
        check = {
          id: "breach-key-accepted",
          ok: accepted,
          detail: accepted
            ? undefined
            : res.status === 401
              ? "HIBP_API_KEY was refused by Have I Been Pwned (401). The key is wrong or expired."
              : res.status === 429
                ? "Have I Been Pwned rate-limited the probe; the key's status is unknown."
                : `Have I Been Pwned answered ${res.status} for this key.`,
        };
      } catch {
        check = {
          id: "breach-key-accepted",
          ok: false,
          detail: "Have I Been Pwned could not be reached to verify the key.",
        };
      }
      cachedBreachProbe = { key: hibpKey, expiresAt: now + PROBE_CACHE_TTL_MS, check };
      hibpAccepted = check.ok;
      checks.push({ ...check, informational: true });
    }
  }

  let fallbackUsable = false;
  // 5. The free fallback provider. No key required, so this only reports
  //    whether it is answering right now: its free tier is per-IP and sits
  //    behind Cloudflare, so a serverless deployment can get challenged.
  //    Long TTL (15 min, not 60s) because the published cap is 25/hour per IP
  //    and this probe shares that IP with every user scan.
  if (hibpAccepted === true) {
    // The keyed provider answered, so the free fallback is not needed for this
    // deployment to be healthy. Do not spend the shared per-IP XON budget on a
    // probe whose answer cannot change the verdict.
    fallbackUsable = true;
    checks.push({
      id: "breach-fallback",
      ok: true,
      informational: true,
      detail: "Not probed: Have I Been Pwned is accepted, so the fallback is not needed.",
    });
  } else if (isXonCoolingDown()) {
    // A scan just saw a 429: report the provider as busy without spending
    // another request from the same per-IP budget to confirm it.
    fallbackUsable = false;
    checks.push({
      id: "breach-fallback",
      ok: false,
      informational: true,
      detail:
        "XposedOrNot's free tier challenged this server (per-IP Cloudflare limit). The breach source may fail when HIBP is unavailable.",
    });
  } else if (cachedFallbackProbe && cachedFallbackProbe.expiresAt > Date.now()) {
    fallbackUsable = cachedFallbackProbe.ok;
    checks.push({
      id: "breach-fallback",
      ok: cachedFallbackProbe.ok,
      informational: true,
      detail: cachedFallbackProbe.detail,
    });
  } else {
    let probe: NonNullable<typeof cachedFallbackProbe>;
    try {
      const res = await fetch(
        "https://api.xposedornot.com/v1/check-email/trace-health-probe%40example.com",
        {
          headers: { "user-agent": "Trace-Digital-Footprint" },
          cache: "no-store",
          signal: AbortSignal.timeout(8000),
        },
      );
      const contentType = res.headers.get("content-type") ?? "";
      const challenged = contentType.includes("text/html");
      fallbackUsable = res.ok && !challenged;
      if (res.status === 429 || challenged) noteXonRateLimited();
      logEvent({
        event: "health.breach_fallback_probe",
        outcome: fallbackUsable ? "ok" : "failed",
        code: String(res.status),
      });
      probe = {
        // A 429 or challenge means the shared per-IP budget is spent; push the
        // next probe further out so the health check does not keep asking.
        expiresAt:
          Date.now() +
          (res.status === 429 || challenged ? FALLBACK_PROBE_BACKOFF_MS : FALLBACK_PROBE_TTL_MS),
        ok: fallbackUsable,
        status: res.status,
        challenged,
        detail: fallbackUsable
          ? undefined
          : res.status === 429 || challenged
            ? "XposedOrNot's free tier challenged this server (per-IP Cloudflare limit). The breach source may fail when HIBP is unavailable."
            : `XposedOrNot answered ${res.status}.`,
      };
    } catch {
      fallbackUsable = false;
      probe = {
        expiresAt: Date.now() + FALLBACK_PROBE_TTL_MS,
        ok: false,
        detail: "XposedOrNot could not be reached from this server.",
      };
    }
    cachedFallbackProbe = probe;
    checks.push({
      id: "breach-fallback",
      ok: probe.ok,
      informational: true,
      detail: probe.detail,
    });
  }

  // What actually matters is that the breach capability works at all, through
  // either provider. A refused or absent HIBP key no longer reads as a
  // deployment fault while the free source is answering.
  const breachAvailable = hibpAccepted === true || fallbackUsable;
  checks.push({
    id: "breach-source",
    ok: breachAvailable,
    detail: breachAvailable
      ? undefined
      : hibpKey
        ? "No breach provider answered: Have I Been Pwned is unavailable and the free XposedOrNot source was challenged or unreachable."
        : "No breach provider answered: no Have I Been Pwned key is configured and the free XposedOrNot source was challenged or unreachable.",
  });

  // Only required checks decide the overall verdict.
  const ok = checks.every((check) => check.ok || check.informational);
  const detailed = detailAllowed(request);
  return NextResponse.json(
    {
      ok,
      checkedAt: new Date().toISOString(),
      // Check ids stay public on purpose: the runbook and the readiness
      // monitor both curl this unauthenticated and read which id failed. Only
      // the human-readable detail is gated behind x-health-token.
      checks: detailed
        ? checks
        : checks.map(({ id, ok: passed, informational }) => ({
            id,
            ok: passed,
            ...(informational ? { informational: true } : {}),
          })),
    },
    { status: ok ? 200 : 503, headers: { "Cache-Control": "no-store" } },
  );
}
