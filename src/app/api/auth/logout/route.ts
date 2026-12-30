import { NextResponse } from "next/server";
import { clearRefreshCookieOptions, GOOGLE_REFRESH_COOKIE } from "@/lib/provider-token";
import { isSameOrigin, requestOrigin } from "@/lib/request-origin";

export const dynamic = "force-dynamic";

const noStore = { "Cache-Control": "no-store, private" };

/**
 * Clear the httpOnly Google refresh-token cookie on sign-out.
 * Browser script cannot expire an httpOnly cookie via document.cookie.
 */
export async function POST(request: Request) {
  if (!isSameOrigin(request)) {
    return NextResponse.json(
      { error: "This request must come from Trace." },
      { status: 403, headers: noStore },
    );
  }
  const response = NextResponse.json({ signedOut: true }, { headers: noStore });
  const secure = requestOrigin(request).startsWith("https://");
  response.cookies.set(GOOGLE_REFRESH_COOKIE, "", clearRefreshCookieOptions(secure));
  return response;
}
