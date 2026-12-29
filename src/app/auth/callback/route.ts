import { NextResponse } from "next/server";
import { safeRedirectPath } from "@/lib/auth";
import { getServerClient } from "@/lib/supabase/server";
import {
  GOOGLE_REFRESH_COOKIE,
  refreshCookieOptions,
  sealRefreshToken,
} from "@/lib/provider-token";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const code = url.searchParams.get("code");
  const client = await getServerClient();
  if (code && client) {
    const { data, error } = await client.auth.exchangeCodeForSession(code);
    if (!error) {
      const response = new NextResponse(null, {
        status: 303,
        headers: { Location: safeRedirectPath(url.searchParams.get("next")) },
      });
      // Keep the Google refresh token sealed in an httpOnly cookie so the inbox
      // source survives Supabase's session refresh, which drops provider_token.
      const refreshToken = data.session?.provider_refresh_token;
      const userId = data.session?.user.id;
      if (refreshToken && userId) {
        const sealed = await sealRefreshToken(refreshToken, userId);
        if (sealed) {
          const secure =
            url.protocol === "https:" || url.hostname === "localhost"
              ? url.protocol === "https:"
              : true;
          response.cookies.set(GOOGLE_REFRESH_COOKIE, sealed, refreshCookieOptions(secure));
        }
      }
      return response;
    }
  }
  // Relative redirects preserve the public origin behind a reverse proxy.
  return new NextResponse(null, { status: 303, headers: { Location: "/?auth=expired" } });
}
