import { NextResponse } from "next/server";
import { getServerClient } from "@/lib/supabase/server";
import {
  clearReviews,
  listReviews,
  ReviewLimitError,
  ReviewStoreError,
  saveReview,
} from "@/lib/review-store";
import { logError } from "@/lib/log";
import { SharedFixedWindowLimiter } from "@/lib/rate-limit";

/** Messages the shared validator throws are fixed strings; anything else is internal. */
const VALIDATION_MESSAGES = [
  "The saved review history is invalid. Export or clear it before saving again.",
  "The saved review history cannot be read. Export or clear it before saving again.",
  "The saved review history format is invalid.",
  "The saved review history format or version is unsupported.",
  "The saved review history contains duplicate domains.",
  "The saved review history is too large.",
  "This device has 200 account reviews. Export and clear history before adding more.",
];

function isValidationMessage(message: string): boolean {
  return VALIDATION_MESSAGES.includes(message);
}
import { REVIEW_DECISIONS, REVIEW_NEXT_STEPS, type ReviewInput } from "@/lib/review-history";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

function sameOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return false;
  const protocol =
    request.headers.get("x-forwarded-proto") ?? new URL(request.url).protocol.replace(":", "");
  const host = request.headers.get("host") ?? new URL(request.url).host;
  return origin === `${protocol}://${host}`;
}

const noStore = { "Cache-Control": "no-store, private" };

/**
 * Review writes are cheap to loop (each one upserts and re-reads up to 200
 * rows), so they get the same shared-or-local limiter the scan endpoint uses.
 */
const reviewWriteLimiter = new SharedFixedWindowLimiter("reviews-write", {
  limit: 60,
  windowMs: 60 * 60 * 1000,
});
const reviewClearLimiter = new SharedFixedWindowLimiter("reviews-clear", {
  limit: 10,
  windowMs: 60 * 60 * 1000,
});

async function overBudget(
  limiter: SharedFixedWindowLimiter,
  userId: string,
): Promise<NextResponse | null> {
  const budget = await limiter.consume(userId);
  if (budget.allowed) return null;
  return NextResponse.json(
    { error: "Too many review changes. Please try again shortly." },
    {
      status: 429,
      headers: {
        ...noStore,
        "Retry-After": String(budget.retryAfterSeconds),
        "X-RateLimit-Remaining": "0",
      },
    },
  );
}

async function verifiedUser() {
  const client = await getServerClient();
  if (!client)
    return {
      response: NextResponse.json(
        { error: "Sign-in is not configured yet." },
        { status: 503, headers: noStore },
      ),
    };
  const {
    data: { user },
    error,
  } = await client.auth.getUser();
  if (error || !user || (!user.email_confirmed_at && !user.phone_confirmed_at)) {
    return {
      response: NextResponse.json(
        { error: "Verify your email or phone before managing reviews." },
        { status: 401, headers: noStore },
      ),
    };
  }
  return { client, user };
}

export async function GET() {
  const auth = await verifiedUser();
  if ("response" in auth) return auth.response;
  try {
    const reviews = await listReviews(auth.client, auth.user.id);
    return NextResponse.json({ reviews }, { headers: noStore });
  } catch (error) {
    if (error instanceof ReviewStoreError) {
      // The table is absent or RLS refused: say so instead of pretending empty.
      return NextResponse.json(
        { error: "Review storage is not ready for this deployment.", reviewsStored: false },
        { status: 503, headers: noStore },
      );
    }
    logError("reviews.list_failed", auth.user.id, error);
    return NextResponse.json(
      { error: "Reviews could not be loaded." },
      { status: 500, headers: noStore },
    );
  }
}

export async function PUT(request: Request) {
  if (!sameOrigin(request)) {
    return NextResponse.json(
      { error: "This request must come from Trace." },
      { status: 403, headers: noStore },
    );
  }
  const auth = await verifiedUser();
  if ("response" in auth) return auth.response;
  const limited = await overBudget(reviewWriteLimiter, auth.user.id);
  if (limited) return limited;
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: "Send a review as JSON." },
      { status: 400, headers: noStore },
    );
  }
  const input = body as Partial<ReviewInput> | null;
  if (
    !input ||
    typeof input.domain !== "string" ||
    !REVIEW_DECISIONS.includes(input.decision as ReviewInput["decision"]) ||
    !REVIEW_NEXT_STEPS.includes(input.nextStep as ReviewInput["nextStep"]) ||
    typeof input.note !== "string"
  ) {
    return NextResponse.json(
      { error: "That review is not valid." },
      { status: 400, headers: noStore },
    );
  }
  try {
    const reviews = await saveReview(auth.client, auth.user.id, {
      domain: input.domain,
      decision: input.decision as ReviewInput["decision"],
      nextStep: input.nextStep as ReviewInput["nextStep"],
      note: input.note,
    });
    return NextResponse.json({ reviews }, { headers: noStore });
  } catch (error) {
    if (error instanceof ReviewLimitError) {
      return NextResponse.json({ error: error.message }, { status: 409, headers: noStore });
    }
    // Validation failures carry fixed, user-safe text from the shared
    // validator; any other error is internal and its message never goes out.
    if (error instanceof Error && !(error instanceof ReviewStoreError)) {
      return NextResponse.json(
        {
          error: isValidationMessage(error.message) ? error.message : "That review is not valid.",
        },
        { status: 400, headers: noStore },
      );
    }
    logError("reviews.save_failed", auth.user.id, error);
    return NextResponse.json(
      {
        error:
          error instanceof ReviewStoreError
            ? "Review storage is not ready for this deployment."
            : "That review could not be saved.",
      },
      { status: error instanceof ReviewStoreError ? 503 : 500, headers: noStore },
    );
  }
}

export async function DELETE(request: Request) {
  if (!sameOrigin(request)) {
    return NextResponse.json(
      { error: "This request must come from Trace." },
      { status: 403, headers: noStore },
    );
  }
  const auth = await verifiedUser();
  if ("response" in auth) return auth.response;
  const limited = await overBudget(reviewClearLimiter, auth.user.id);
  if (limited) return limited;
  try {
    await clearReviews(auth.client, auth.user.id);
    return NextResponse.json({ reviews: [] }, { headers: noStore });
  } catch (error) {
    logError("reviews.clear_failed", auth.user.id, error);
    return NextResponse.json(
      { error: "Reviews could not be cleared." },
      { status: 500, headers: noStore },
    );
  }
}
