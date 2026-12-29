import { test } from "node:test";
import assert from "node:assert/strict";
import { createReviewRecord } from "../src/lib/review-history";

/**
 * The RLS policies are what enforce isolation, and they only exist in Postgres.
 * What these tests pin is the app side of the contract: a row that cannot pass
 * validation is never handed back as a review, and a row that does round-trips
 * unchanged through the same validator the local store uses.
 */

void test("a stored row maps back to the same review record the client sent", () => {
  const sent = createReviewRecord(
    { domain: "spotify.com", decision: "confirmed", nextStep: "secure", note: "Enable 2FA" },
    new Date("2026-03-04T05:06:07.000Z"),
  );
  const row = {
    domain: sent.domain,
    decision: sent.decision,
    next_step: sent.nextStep,
    note: sent.note,
    reviewed_at: sent.reviewedAt,
  };
  const roundTripped = createReviewRecord(
    {
      domain: row.domain,
      decision: row.decision as typeof sent.decision,
      nextStep: row.next_step as typeof sent.nextStep,
      note: row.note,
    },
    new Date(row.reviewed_at),
  );
  assert.deepEqual(roundTripped, sent);
});

void test("a row carrying an invalid decision or domain is refused, not coerced", () => {
  const badRows = [
    { domain: "spotify.com", decision: "maybe", nextStep: "keep", note: "" },
    { domain: "spotify.com", decision: "confirmed", nextStep: "delete-everything", note: "" },
    { domain: "NOT A DOMAIN", decision: "confirmed", nextStep: "keep", note: "" },
    { domain: "spotify.com", decision: "confirmed", nextStep: "keep", note: "x".repeat(1001) },
  ];
  for (const row of badRows) {
    assert.throws(() =>
      createReviewRecord({
        domain: row.domain,
        decision: row.decision as never,
        nextStep: row.nextStep as never,
        note: row.note,
      }),
    );
  }
});
