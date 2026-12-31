import { NextResponse } from "next/server";
import { getServerClient } from "@/lib/supabase/server";
import {
  clearRefreshCookieOptions,
  GOOGLE_REFRESH_COOKIE,
  readRefreshToken,
  revokeGoogleRefreshToken,
  sealedRefreshCookie,
} from "@/lib/provider-token";
import { isSameOrigin, requestOrigin } from "@/lib/request-origin";

export const dynamic = "force-dynamic";

const noStore = { "Cache-Control": "no-store, private" };

/**
 * Revoke the connected Google grant and clear the httpOnly refresh-token
 * cookie on sign-out. Browser script cannot expire an httpOnly cookie via
 * document.cookie, and it cannot decrypt the sealed token to revoke it.
 *
 * Call this while the Supabase session still exists: the sealed cookie is
 * bound to the user id, which the server reads from the verified session.
 */
export async function POST(request: Request) {
  if (!isSameOrigin(request)) {
    return NextResponse.json(
      { error: "This request must come from Trace." },
      { status: 403, headers: noStore },
    );
  }
  const client = await getServerClient();
  if (client) {
    const {
      data: { user },
    } = await client.auth.getUser();
    if (user) {
      const stored = await readRefreshToken(sealedRefreshCookie(request), user.id);
      if (stored.status === "ok" && stored.token) {
        await revokeGoogleRefreshToken(stored.token);
      }
    }
  }
  const response = NextResponse.json({ signedOut: true }, { headers: noStore });
  const secure = requestOrigin(request).startsWith("https://");
  response.cookies.set(GOOGLE_REFRESH_COOKIE, "", clearRefreshCookieOptions(secure));
  return response;
}
