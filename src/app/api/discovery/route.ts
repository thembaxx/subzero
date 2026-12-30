import { NextResponse } from "next/server";
import { discoverFootprint } from "@/lib/discovery";
import { getServerClient } from "@/lib/supabase/server";
import { SharedFixedWindowLimiter } from "@/lib/rate-limit";
import { logEvent } from "@/lib/log";
import { requestOrigin } from "@/lib/request-origin";
import {
  GOOGLE_REFRESH_COOKIE,
  googleOAuthClient,
  readRefreshToken,
  refreshGoogleAccessToken,
} from "@/lib/provider-token";

export const maxDuration = 90;

/**
 * Per-identity scan budget. Each scan fans out to the paid breach provider and
 * up to 24 Gmail metadata reads, so one authenticated loop must not be able to
 * burn the deployment's provider quota for everyone else.
 * Uses Upstash Redis when configured, falling back to a process-local window.
 */
const scanLimiter = new SharedFixedWindowLimiter("discovery", {
  limit: 6,
  windowMs: 60 * 60 * 1000,
});

export async function POST(request: Request) {
  // Browsers send Origin on every same-origin POST, so a missing or foreign
  // Origin is refused rather than waved through.
  const origin = request.headers.get("origin");
  if (!origin || origin !== requestOrigin(request)) {
    return NextResponse.json(
      { error: "This request must come from Trace." },
      { status: 403, headers: { "Cache-Control": "no-store, private" } },
    );
  }
  const client = await getServerClient();
  if (!client)
    return NextResponse.json(
      { error: "Sign-in is not configured yet." },
      { status: 503, headers: { "Cache-Control": "no-store, private" } },
    );
  const {
    data: { user },
    error,
  } = await client.auth.getUser();
  if (error || !user || (!user.email_confirmed_at && !user.phone_confirmed_at)) {
    return NextResponse.json(
      { error: "Verify your email or phone before starting a scan." },
      { status: 401, headers: { "Cache-Control": "no-store, private" } },
    );
  }

  const budget = await scanLimiter.consume(user.id);
  if (!budget.allowed) {
    return NextResponse.json(
      {
        error: "You have run several scans in the last hour. Please try again shortly.",
      },
      {
        status: 429,
        headers: {
          "Cache-Control": "no-store, private",
          "Retry-After": String(budget.retryAfterSeconds),
          "X-RateLimit-Remaining": "0",
        },
      },
    );
  }

  // The identity always comes from the verified server session, never request input.
  const {
    data: { session },
  } = await client.auth.getSession();

  // Supabase holds the Google provider token only until the session refreshes;
  // the refresh grant does not reissue it. Fall back to the sealed refresh
  // token so a connected inbox keeps working instead of reading as "not
  // connected".
  let googleToken = session?.provider_token ?? null;
  let googleConnectionExpired = false;
  if (user.email_confirmed_at && !googleToken) {
    const sealed = request.headers
      .get("cookie")
      ?.split(";")
      .map((part) => part.trim())
      .find((part) => part.startsWith(`${GOOGLE_REFRESH_COOKIE}=`))
      ?.slice(GOOGLE_REFRESH_COOKIE.length + 1);
    // A cookie set by something else, or a truncated one, can carry invalid
    // percent-encoding; decodeURIComponent would throw and fail the whole scan
    // before it starts. An undecodable cookie is simply treated as absent.
    let decoded: string | undefined;
    if (sealed) {
      try {
        decoded = decodeURIComponent(sealed);
      } catch {
        decoded = undefined;
      }
    }
    const stored = await readRefreshToken(decoded, user.id);
    if (stored.status === "ok" && stored.token) {
      const refreshed = await refreshGoogleAccessToken(googleOAuthClient(), stored.token);
      googleToken = refreshed.ok ? refreshed.accessToken : null;
      // `expired` is a decision about the grant; `transient` is this attempt.
      googleConnectionExpired = !refreshed.ok && refreshed.reason === "expired";
    }
  }

  const startedAt = Date.now();
  const result = await discoverFootprint({
    email: user.email_confirmed_at ? user.email : undefined,
    googleToken,
    googleConnectionExpired,
    hibpKey: process.env.HIBP_API_KEY,
  });
  const durationMs = Date.now() - startedAt;

  // One line per scan: which source landed, how fast, and nothing that
  // identifies the person. A Gmail 401 and an HIBP 429 are otherwise
  // indistinguishable to an operator reading logs.
  for (const source of result.sources) {
    logEvent({
      event: "discovery.source",
      subject: user.id,
      outcome:
        source.status === "complete"
          ? "ok"
          : source.status === "unavailable"
            ? "unavailable"
            : source.status === "error"
              ? "failed"
              : "refused",
      code: source.status,
      durationMs,
      detail: source.id,
    });
  }
  logEvent({
    event: "discovery.scan",
    subject: user.id,
    outcome: "ok",
    code: String(result.accounts.length),
    durationMs,
  });

  return NextResponse.json(result, {
    headers: {
      "Cache-Control": "no-store, private",
      "X-RateLimit-Remaining": String(budget.remaining),
    },
  });
}
