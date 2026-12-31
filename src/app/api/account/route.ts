import { NextResponse } from "next/server";
import { getAdminClient, getServerClient } from "@/lib/supabase/server";
import { exportUserData, ReviewStoreError } from "@/lib/review-store";
import { logError, logEvent } from "@/lib/log";
import { SharedFixedWindowLimiter } from "@/lib/rate-limit";
import {
  clearRefreshCookieOptions,
  GOOGLE_REFRESH_COOKIE,
  readRefreshToken,
  revokeGoogleRefreshToken,
  sealedRefreshCookie,
} from "@/lib/provider-token";
import { isSameOrigin, requestOrigin } from "@/lib/request-origin";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

const noStore = { "Cache-Control": "no-store, private" };

/** Each export reads up to 200 review rows; each delete destroys an account. */
const exportLimiter = new SharedFixedWindowLimiter("account-export", {
  limit: 30,
  windowMs: 60 * 60 * 1000,
});
const deleteLimiter = new SharedFixedWindowLimiter("account-delete", {
  limit: 5,
  windowMs: 60 * 60 * 1000,
});

function limited(remaining: number, retryAfterSeconds: number): NextResponse {
  return NextResponse.json(
    { error: "Too many requests. Please try again shortly." },
    {
      status: 429,
      headers: {
        ...noStore,
        "Retry-After": String(retryAfterSeconds),
        "X-RateLimit-Remaining": String(Math.max(0, remaining)),
      },
    },
  );
}

/** Subject-access export: everything Trace holds about the signed-in identity. */
export async function GET() {
  const client = await getServerClient();
  if (!client) {
    return NextResponse.json(
      { error: "Sign-in is not configured yet." },
      { status: 503, headers: noStore },
    );
  }
  const {
    data: { user },
    error,
  } = await client.auth.getUser();
  if (error || !user || (!user.email_confirmed_at && !user.phone_confirmed_at)) {
    return NextResponse.json(
      { error: "Verify your email or phone before managing your account." },
      { status: 401, headers: noStore },
    );
  }
  const budget = await exportLimiter.consume(user.id);
  if (!budget.allowed) return limited(budget.remaining, budget.retryAfterSeconds);
  try {
    const exported = await exportUserData(client, user.id);
    const body = {
      ...exported,
      identity: {
        email: user.email ?? null,
        phone: user.phone ?? null,
        createdAt: user.created_at ?? null,
      },
    };
    logEvent({
      event: "account.exported",
      subject: user.id,
      outcome: "ok",
      code: String(exported.reviews.length),
    });
    return NextResponse.json(body, {
      headers: {
        ...noStore,
        "Content-Disposition": 'attachment; filename="trace-account-export.json"',
      },
    });
  } catch (cause) {
    if (cause instanceof ReviewStoreError) {
      return NextResponse.json(
        { error: "Review storage is not ready for this deployment." },
        { status: 503, headers: noStore },
      );
    }
    logError("account.export_failed", user.id, cause);
    return NextResponse.json(
      { error: "Your data could not be exported." },
      { status: 500, headers: noStore },
    );
  }
}

/** Right to erasure: delete the auth user, which cascades to their review history. */
export async function DELETE(request: Request) {
  if (!isSameOrigin(request)) {
    return NextResponse.json(
      { error: "This request must come from Trace." },
      { status: 403, headers: noStore },
    );
  }
  const client = await getServerClient();
  if (!client) {
    return NextResponse.json(
      { error: "Sign-in is not configured yet." },
      { status: 503, headers: noStore },
    );
  }
  const {
    data: { user },
    error,
  } = await client.auth.getUser();
  if (error || !user || (!user.email_confirmed_at && !user.phone_confirmed_at)) {
    return NextResponse.json(
      { error: "Verify your email or phone before managing your account." },
      { status: 401, headers: noStore },
    );
  }
  const budget = await deleteLimiter.consume(user.id);
  if (!budget.allowed) return limited(budget.remaining, budget.retryAfterSeconds);
  // The two client-side confirms are UX, not a control: a stale tab or an
  // injected fetch would skip them. Require an explicit confirmation token.
  const confirmation = await request
    .json()
    .then((body: unknown) => (body as { confirm?: unknown } | null)?.confirm)
    .catch(() => undefined);
  if (confirmation !== "delete") {
    return NextResponse.json(
      { error: 'Confirm account deletion by sending {"confirm":"delete"}.' },
      { status: 400, headers: noStore },
    );
  }
  const admin = getAdminClient();
  if (!admin) {
    return NextResponse.json(
      {
        error:
          "Account deletion is not available on this deployment yet. Contact the operator to remove your account.",
      },
      { status: 503, headers: noStore },
    );
  }
  // Only ever the caller's own id, taken from their verified session.
  const stored = await readRefreshToken(sealedRefreshCookie(request), user.id);
  const { error: deleteError } = await admin.auth.admin.deleteUser(user.id);
  if (deleteError) {
    logError("account.delete_failed", user.id, deleteError);
    return NextResponse.json(
      { error: "Your account could not be deleted. Please try again or contact the operator." },
      { status: 500, headers: noStore },
    );
  }
  // The account is gone, so revoke the Google grant that outlived it. Best
  // effort: a Google outage must not turn a completed deletion into an error.
  if (stored.status === "ok" && stored.token) {
    await revokeGoogleRefreshToken(stored.token);
  }
  logEvent({ event: "account.deleted", subject: user.id, outcome: "ok" });
  const response = NextResponse.json({ deleted: true }, { headers: noStore });
  const secure = requestOrigin(request).startsWith("https://");
  response.cookies.set(GOOGLE_REFRESH_COOKIE, "", clearRefreshCookieOptions(secure));
  return response;
}
