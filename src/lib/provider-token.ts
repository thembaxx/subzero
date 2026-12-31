import "server-only";
import { openSecret, parseSealKey, sealSecret, SealError } from "./cookie-crypto";
import type { GoogleClient } from "./google-token";

export { refreshGoogleAccessToken } from "./google-token";

/**
 * Supabase keeps the Google provider token on the session only until the
 * session refreshes: the refresh grant does not reissue it. Without a store of
 * our own, a connected inbox silently falls back to "not connected" roughly an
 * hour after sign-in, which reads to the user as "I never connected that".
 *
 * The refresh token is sealed with AES-256-GCM under TRACE_TOKEN_KEY, bound to
 * the user id, and held in an httpOnly cookie so browser script never sees it.
 */

export const GOOGLE_REFRESH_COOKIE = "trace-gtoken";
export const GOOGLE_REFRESH_TTL_SECONDS = 60 * 60 * 24 * 30;

export type TokenStoreStatus = "ok" | "absent" | "unconfigured" | "invalid";

export function tokenStoreKey(): Uint8Array<ArrayBuffer> | null {
  return parseSealKey(process.env.TRACE_TOKEN_KEY);
}

export function googleOAuthClient(): GoogleClient | null {
  const id = process.env.GOOGLE_CLIENT_ID;
  const secret = process.env.GOOGLE_CLIENT_SECRET;
  return id && secret ? { id, secret } : null;
}

/** Sealed under the user id, so a cookie copied to another account never opens. */
export async function sealRefreshToken(
  refreshToken: string,
  userId: string,
): Promise<string | null> {
  const key = tokenStoreKey();
  if (!key) return null;
  return sealSecret(refreshToken, key, `google-refresh:${userId}`);
}

export async function readRefreshToken(
  sealed: string | undefined,
  userId: string,
): Promise<{ status: TokenStoreStatus; token?: string }> {
  if (!sealed) return { status: "absent" };
  const key = tokenStoreKey();
  if (!key) return { status: "unconfigured" };
  try {
    return { status: "ok", token: await openSecret(sealed, key, `google-refresh:${userId}`) };
  } catch (error) {
    if (error instanceof SealError) return { status: "invalid" };
    throw error;
  }
}

/** Extract and decode the sealed refresh cookie from a request, if present. */
export function sealedRefreshCookie(request: Request): string | undefined {
  const sealed = request.headers
    .get("cookie")
    ?.split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${GOOGLE_REFRESH_COOKIE}=`))
    ?.slice(GOOGLE_REFRESH_COOKIE.length + 1);
  if (!sealed) return undefined;
  // A cookie set by something else, or a truncated one, can carry invalid
  // percent-encoding; decodeURIComponent would throw before anything starts.
  try {
    return decodeURIComponent(sealed);
  } catch {
    return undefined;
  }
}

/**
 * Best-effort revocation of a Google OAuth refresh token. Called on sign-out
 * and account deletion so the grant does not outlive the Trace account. A
 * network failure or an already-revoked token never blocks sign-out/deletion.
 */
export async function revokeGoogleRefreshToken(
  token: string,
  fetcher: typeof fetch = fetch,
): Promise<boolean> {
  try {
    const response = await fetcher("https://oauth2.googleapis.com/revoke", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token }),
      cache: "no-store",
      signal: AbortSignal.timeout(5000),
    });
    return response.ok;
  } catch {
    return false;
  }
}

export function refreshCookieOptions(secure: boolean) {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure,
    path: "/",
    maxAge: GOOGLE_REFRESH_TTL_SECONDS,
  };
}

export function clearRefreshCookieOptions(secure: boolean) {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure,
    path: "/",
    maxAge: 0,
  };
}
