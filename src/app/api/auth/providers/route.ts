import { NextResponse } from "next/server";
import { parseAuthProviders, type AuthProviders } from "@/lib/auth-providers";
import { SharedFixedWindowLimiter } from "@/lib/rate-limit";
import { clientAddress, createTtlCache } from "@/lib/ttl-cache";

export const dynamic = "force-dynamic";

const noStore = { "Cache-Control": "no-store" };
const providersLimiter = new SharedFixedWindowLimiter("auth-providers", {
  limit: 120,
  windowMs: 60_000,
});
const settingsCache = createTtlCache<AuthProviders>(60_000);

/** Expose only publicly documented auth-provider flags; never keys or secrets. */
export async function GET(request: Request) {
  const budget = await providersLimiter.consume(clientAddress(request));
  if (!budget.allowed) {
    return NextResponse.json(
      { providers: null },
      {
        status: 429,
        headers: { ...noStore, "Retry-After": String(budget.retryAfterSeconds) },
      },
    );
  }

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  const unavailable = () =>
    NextResponse.json({ providers: null }, { status: 503, headers: noStore });
  if (!url || !key) return unavailable();

  try {
    const endpoint = new URL("/auth/v1/settings", url);
    if (endpoint.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(endpoint.hostname)) {
      return unavailable();
    }
    const providers = await settingsCache.get(`${endpoint.href}|${key}`, async () => {
      const result = await fetch(endpoint, {
        headers: { apikey: key },
        cache: "no-store",
        signal: AbortSignal.timeout(5000),
      });
      if (!result.ok) throw new Error("Supabase settings unavailable");
      const parsed = parseAuthProviders(await result.json());
      if (!parsed) throw new Error("Invalid provider settings payload");
      return parsed;
    });
    // A provider can be enabled in Supabase while its Google OAuth client is invalid.
    // Keep it hidden when production explicitly marks OAuth setup as not ready.
    const available = {
      ...providers,
      google: providers.google && process.env.GOOGLE_OAUTH_READY !== "false",
    };
    return NextResponse.json({ providers: available }, { headers: noStore });
  } catch {
    return unavailable();
  }
}
