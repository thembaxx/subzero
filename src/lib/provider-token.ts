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
