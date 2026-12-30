import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";

// Refresh the session cookies at the network boundary. Pages and API routes
// independently verify the user before returning any personal data.
export async function proxy(request: NextRequest) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  let response = NextResponse.next({ request });
  // Only the demo dashboard skips a refresh. A query string must not let an
  // API path opt out of session handling.
  const isDemo =
    request.nextUrl.pathname === "/dashboard" && request.nextUrl.searchParams.get("demo") === "1";
  if (!url || !key || isDemo) return response;
  const client = createServerClient(url, key, {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(values) {
        values.forEach(({ name, value }) => request.cookies.set(name, value));
        response = NextResponse.next({ request });
        values.forEach(({ name, value, options }) => response.cookies.set(name, value, options));
      },
    },
  });
  await client.auth.getClaims();
  response.headers.set("Cache-Control", "no-store, private");
  return response;
}

export const config = { matcher: ["/dashboard", "/api/discovery", "/api/reviews", "/api/account"] };
