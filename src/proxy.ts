import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { buildCsp, CSP_NONCE_HEADER } from "@/lib/csp";
import { finalizeProxyResponse } from "@/lib/proxy-headers";

/**
 * Paths whose handlers read the session cookie and therefore need the cookie
 * refresh. Everything else still gets a CSP nonce, but no Supabase call and no
 * no-store header: public pages are allowed to be cached.
 */
const SESSION_PATHS = new Set([
  "/dashboard",
  "/api/discovery",
  "/api/reviews",
  "/api/account",
  "/api/auth/logout",
]);

/**
 * Refresh the session cookies at the network boundary and attach the
 * per-request Content Security Policy to page responses.
 *
 * Pages and API routes independently verify the user before returning any
 * personal data. The CSP is built here rather than in next.config.ts because
 * it carries a nonce, which must be unique per response; Next.js reads it off
 * the request's Content-Security-Policy header and stamps it onto the
 * framework scripts it renders.
 */
export async function proxy(request: NextRequest) {
  const production = process.env.NODE_ENV === "production";
  const pathname = request.nextUrl.pathname;
  const isApi = pathname.startsWith("/api/");
  const needsSession = SESSION_PATHS.has(pathname);

  // API routes carry JSON, not HTML: no nonce and no CSP header needed. They
  // keep their own Cache-Control headers from next.config.ts.
  if (isApi && !needsSession) return NextResponse.next();

  const nonce = Buffer.from(crypto.randomUUID()).toString("base64");
  const csp = buildCsp(nonce, production);

  // Forward the nonce to rendered pages so they can read it via headers().
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set(CSP_NONCE_HEADER, nonce);
  requestHeaders.set("Content-Security-Policy", csp);

  const finalize = (response: NextResponse) =>
    finalizeProxyResponse(response, {
      csp: isApi ? undefined : csp,
      noStore: needsSession,
    });

  let response = finalize(NextResponse.next({ request: { headers: requestHeaders } }));

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;

  // Only the demo dashboard skips a refresh. A query string must not let an
  // API path opt out of session handling.
  const isDemo = pathname === "/dashboard" && request.nextUrl.searchParams.get("demo") === "1";
  if (!url || !key || isDemo || !needsSession) return response;

  const client = createServerClient(url, key, {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(values) {
        values.forEach(({ name, value }) => request.cookies.set(name, value));
        // request.cookies mutates the live request's cookie header; the
        // detached copy forwarded below must be updated too, otherwise the
        // route or page handling this request still sees the old cookies.
        requestHeaders.set("cookie", request.headers.get("cookie") ?? "");
        response = finalize(NextResponse.next({ request: { headers: requestHeaders } }));
        values.forEach(({ name, value, options }) => response.cookies.set(name, value, options));
      },
    },
  });
  await client.auth.getClaims();
  return finalize(response);
}

export const config = {
  matcher: [
    /*
     * Every page gets a nonce, so every page is rendered per request; the
     * three session-backed API routes pass through for their cookie refresh.
     * Static assets and prefetches carry no HTML and are skipped.
     */
    {
      source: "/((?!_next/static|_next/image|_next/webpack-hmr|favicon.ico).*)",
      missing: [
        { type: "header", key: "next-router-prefetch" },
        { type: "header", key: "purpose", value: "prefetch" },
      ],
    },
  ],
};
