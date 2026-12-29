import "server-only";
import { createServerClient } from "@supabase/ssr";
import { createClient } from "@supabase/supabase-js";
import { cookies } from "next/headers";

export async function getServerClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) return null;
  const store = await cookies();
  return createServerClient(url, key, {
    cookies: {
      getAll() {
        return store.getAll();
      },
      setAll(values) {
        try {
          values.forEach(({ name, value, options }) => store.set(name, value, options));
        } catch {
          // Server components cannot write cookies; route handlers can refresh them.
        }
      },
    },
  });
}

/**
 * Service-role client for the one operation that cannot run on the caller's own
 * session: deleting their auth user (right to erasure).
 *
 * Returns null when SUPABASE_SERVICE_ROLE_KEY is unset, so the deletion route
 * reports "not available" instead of failing in a confusing way. Never import
 * this into a component or expose the key to the browser: it bypasses row level
 * security. Only `/api/account` DELETE uses it, and only for the caller's own id
 * taken from their verified session.
 */
export function getAdminClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceKey) return null;
  return createClient(url, serviceKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}
