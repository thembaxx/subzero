import { NextResponse } from "next/server";
import { clearRefreshCookieOptions, GOOGLE_REFRESH_COOKIE } from "@/lib/provider-token";

export const dynamic = "force-dynamic";

const noStore = { "Cache-Control": "no-store, private" };

function requestOrigin(request: Request): { protocol: string; origin: string } {
  const url = new URL(request.url);
  const protocol = request.headers.get("x-forwarded-proto") ?? url.protocol.replace(":", "");
  const host = request.headers.get("host") ?? url.host;
  return { protocol, origin: `${protocol}://${host}` };
}

/**
 * Clear the httpOnly Google refresh-token cookie on sign-out.
 * Browser script cannot expire an httpOnly cookie via document.cookie.
 */
export async function POST(request: Request) {
  const { protocol, origin: expectedOrigin } = requestOrigin(request);
  const origin = request.headers.get("origin");
  if (!origin || origin !== expectedOrigin) {
    return NextResponse.json(
      { error: "This request must come from Trace." },
      { status: 403, headers: noStore },
    );
  }
  const response = NextResponse.json({ signedOut: true }, { headers: noStore });
  response.cookies.set(GOOGLE_REFRESH_COOKIE, "", clearRefreshCookieOptions(protocol === "https"));
  return response;
}
