type Fetcher = typeof fetch;

export type GoogleClient = { id: string; secret: string };

export type RefreshFailureReason = "expired" | "transient" | "unconfigured";

export type RefreshOutcome =
  | { ok: true; accessToken: string }
  | { ok: false; reason: RefreshFailureReason };

/**
 * Why a connected inbox could not produce an access token on this scan.
 * `expired` is a decision about the grant (the user must reconnect);
 * `transient` / `unconfigured` mean the connection exists but refresh failed.
 */
export type GoogleConnectionState = RefreshFailureReason;

/**
 * Exchange a stored Google refresh token for a fresh access token.
 *
 * `expired` is a decision about the grant itself: revoked, consent withdrawn,
 * or a client that no longer matches. The user has to reconnect. `transient`
 * is everything else: the connection is fine, this attempt was not, and the
 * inbox source should say so rather than claim it was never connected.
 */
export async function refreshGoogleAccessToken(
  client: GoogleClient | null,
  refreshToken: string,
  fetcher: Fetcher = fetch,
): Promise<RefreshOutcome> {
  if (!client) return { ok: false, reason: "unconfigured" };
  let response: Response;
  try {
    response = await fetcher("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: client.id,
        client_secret: client.secret,
        refresh_token: refreshToken,
        grant_type: "refresh_token",
      }),
      cache: "no-store",
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    return { ok: false, reason: "transient" };
  }
  // invalid_grant and invalid_client both mean this grant cannot be used as-is.
  if (response.status === 400 || response.status === 401) return { ok: false, reason: "expired" };
  if (response.status === 429 || response.status >= 500) return { ok: false, reason: "transient" };
  if (!response.ok) return { ok: false, reason: "transient" };
  const payload = (await response.json().catch(() => null)) as { access_token?: unknown } | null;
  if (typeof payload?.access_token !== "string" || !payload.access_token) {
    return { ok: false, reason: "transient" };
  }
  return { ok: true, accessToken: payload.access_token };
}
