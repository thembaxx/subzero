import type { NextResponse } from "next/server";

/**
 * Per-request headers that must survive a Supabase cookie refresh. The refresh
 * replaces the response object with a new NextResponse, which starts with no
 * CSP and no Cache-Control; re-applying them here keeps the header present on
 * every page response, including the ones that rotated the session.
 */
export function finalizeProxyResponse<T extends NextResponse>(
  response: T,
  options: { csp?: string; noStore: boolean },
): T {
  if (options.csp) response.headers.set("Content-Security-Policy", options.csp);
  if (options.noStore) response.headers.set("Cache-Control", "no-store, private");
  return response;
}
