import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Dashboard } from "@/components/Dashboard";
import { getServerClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: "Your digital footprint",
  robots: { index: false, follow: false },
};

export default async function DashboardPage({
  searchParams,
}: {
  searchParams: Promise<{ demo?: string }>;
}) {
  const demo = (await searchParams).demo === "1";
  if (demo)
    return (
      <Dashboard key="demo" demo identity="alex@yourworld.com · sample" breachEnabled={false} />
    );
  const client = await getServerClient();
  if (!client) redirect("/?auth=required");
  const {
    data: { user },
    error,
  } = await client.auth.getUser();
  if (error || !user || (!user.email_confirmed_at && !user.phone_confirmed_at))
    redirect("/?auth=required");
  return (
    <Dashboard
      key={user.id}
      demo={false}
      identity={user.email || user.phone || "Your verified identity"}
      // Breach checks run whenever a verified email exists: HIBP when its key
      // works, the free XposedOrNot source otherwise. The old HIBP-key-only
      // flag labelled a working feature "Not configured".
      breachEnabled={Boolean(user.email_confirmed_at)}
    />
  );
}
