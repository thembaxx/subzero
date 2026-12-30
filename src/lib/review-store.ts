import "server-only";
import {
  createReviewRecord,
  readReviewHistory,
  type ReviewInput,
  type ReviewRecord,
} from "./review-history";

/**
 * Mirrors the local store's ceiling. listReviews reads at most this many rows,
 * so a table that grew past it would silently drop the oldest reviews from
 * every response.
 */
const MAX_RECORDS = 200;
import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Server-side review history, keyed by the Supabase user id.
 *
 * Row level security on public.account_reviews restricts every statement to
 * auth.uid() = user_id, so this module passes the user's own session client and
 * never needs a service-role key.
 */

type Row = {
  domain: string;
  decision: string;
  next_step: string;
  note: string;
  reviewed_at: string;
};

function toRecord(row: Row): ReviewRecord | null {
  try {
    return createReviewRecord(
      {
        domain: row.domain,
        decision: row.decision as ReviewInput["decision"],
        nextStep: row.next_step as ReviewInput["nextStep"],
        note: row.note,
      },
      new Date(row.reviewed_at),
    );
  } catch {
    // A row that cannot pass the same validation as the local store is skipped
    // rather than returned half-validated.
    return null;
  }
}

export class ReviewStoreError extends Error {}

/** Same ceiling the local store enforces, so the two backends agree. */
export class ReviewLimitError extends Error {}

export async function listReviews(client: SupabaseClient, userId: string): Promise<ReviewRecord[]> {
  const { data, error } = await client
    .from("account_reviews")
    .select("domain, decision, next_step, note, reviewed_at")
    .eq("user_id", userId)
    .order("reviewed_at", { ascending: false })
    .range(0, 199);
  if (error) throw new ReviewStoreError(error.message);
  const records = (data ?? [])
    .map((row) => toRecord(row as Row))
    .filter((r): r is ReviewRecord => r !== null);
  // The list is already ordered newest-first; readReviewHistory's contract holds.
  readReviewHistory(JSON.stringify({ version: 1, records }));
  return records;
}

export async function saveReview(
  client: SupabaseClient,
  userId: string,
  input: ReviewInput,
): Promise<ReviewRecord[]> {
  const record = createReviewRecord(input);
  // Replacing an existing row for the same domain must not count against the
  // ceiling, so check whether this domain is already stored before counting.
  const existing = await listReviews(client, userId);
  const isNewDomain = !existing.some((item) => item.domain === record.domain);
  if (isNewDomain && existing.length >= MAX_RECORDS) {
    throw new ReviewLimitError(
      "This account has 200 saved reviews. Clear some before adding more.",
    );
  }
  const { error } = await client.from("account_reviews").upsert(
    {
      user_id: userId,
      domain: record.domain,
      decision: record.decision,
      next_step: record.nextStep,
      note: record.note,
      reviewed_at: record.reviewedAt,
    },
    { onConflict: "user_id,domain" },
  );
  if (error) throw new ReviewStoreError(error.message);
  return listReviews(client, userId);
}

export async function clearReviews(client: SupabaseClient, userId: string): Promise<void> {
  const { error } = await client.from("account_reviews").delete().eq("user_id", userId);
  if (error) throw new ReviewStoreError(error.message);
}

export async function exportUserData(client: SupabaseClient, userId: string) {
  const reviews = await listReviews(client, userId);
  return {
    exportedAt: new Date().toISOString(),
    format: "trace-account-export-v1",
    userId,
    reviews,
  };
}
