import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createReviewRecord,
  readReviewHistory,
  reviewStorageKey,
  serializeReviewHistory,
  upsertReview,
} from "../src/lib/review-history";

function record(domain: string, note = "") {
  return createReviewRecord(
    { domain, decision: "confirmed", nextStep: "secure", note },
    new Date("2026-01-02T03:04:05.000Z"),
  );
}

void test("an empty or absent history reads as an empty list", () => {
  assert.deepEqual(readReviewHistory(null), []);
  assert.deepEqual(readReviewHistory(serializeReviewHistory([])), []);
});

void test("a history round-trips through serialization without losing records", () => {
  const records = [record("spotify.com", "Enable 2FA"), record("adobe.com")];
  const parsed = readReviewHistory(serializeReviewHistory(records));
  assert.deepEqual(parsed, records);
});

void test("records are normalised before they are stored", () => {
  const clean = createReviewRecord(
    { domain: "  Spotify.COM ", decision: "not-mine", nextStep: "close", note: "  gone  " },
    new Date("2026-01-02T03:04:05.000Z"),
  );
  assert.equal(clean.domain, "spotify.com");
  assert.equal(clean.note, "gone");
  assert.equal(clean.reviewedAt, "2026-01-02T03:04:05.000Z");
});

void test("malformed history is rejected rather than silently repaired", () => {
  for (const raw of [
    "not json",
    "[]",
    "null",
    JSON.stringify({ version: 2, records: [] }),
    JSON.stringify({ version: 1, records: "nope" }),
    JSON.stringify({ version: 1, records: [{}] }),
    JSON.stringify({ version: 1, records: [record("spotify.com"), record("spotify.com")] }),
    JSON.stringify({
      version: 1,
      records: [
        { domain: "spotify.com", decision: "wrong", nextStep: "keep", note: "", reviewedAt: "x" },
      ],
    }),
  ]) {
    assert.throws(() => readReviewHistory(raw), /history|invalid|unsupported|cannot be read/i);
  }
});

void test("records with control characters, an oversized note, or a bad domain are refused", () => {
  assert.throws(() => record("spotify.com", "bad\u0007bell"));
  assert.throws(() => record("spotify.com", "x".repeat(1_001)), /invalid/i);
  assert.throws(() =>
    createReviewRecord({
      domain: "not a domain",
      decision: "confirmed",
      nextStep: "keep",
      note: "",
    }),
  );
});

void test("history beyond the record cap or size cap is refused", () => {
  const many = JSON.stringify({
    version: 1,
    records: Array.from({ length: 201 }, (_, index) => ({
      ...record("spotify.com"),
      domain: `site${index}.example.com`,
    })),
  });
  assert.throws(() => readReviewHistory(many), /200|unsupported/i);
  assert.throws(() => readReviewHistory(" ".repeat(300_001)), /too large/i);
});

void test("an upsert replaces the existing record for that domain and keeps the order", () => {
  const first = record("spotify.com");
  const second = record("adobe.com");
  const updated = createReviewRecord(
    { domain: "spotify.com", decision: "unsure", nextStep: "investigate", note: "later" },
    new Date("2026-02-02T00:00:00.000Z"),
  );
  const next = upsertReview([first, second], updated);
  assert.equal(next.length, 2);
  assert.equal(next[0].domain, "spotify.com");
  assert.equal(next[0].decision, "unsure");
  assert.equal(next[1].domain, "adobe.com");
  assert.deepEqual(readReviewHistory(serializeReviewHistory(next)), next);
});

void test("an upsert refuses to exceed the record cap", () => {
  const full = Array.from({ length: 200 }, (_, index) => ({
    ...record("spotify.com"),
    domain: `site${index}.example.com`,
  }));
  assert.throws(() => upsertReview(full, record("new.example.com")), /200|Export and clear/i);
});

void test("storage keys are scoped per identity and never leak the identity itself", async () => {
  const a = await reviewStorageKey("Owner@Example.com", false);
  const aAgain = await reviewStorageKey("owner@example.com", false);
  const demo = await reviewStorageKey("owner@example.com", true);
  const other = await reviewStorageKey("someone@example.com", false);
  assert.equal(a, aAgain);
  assert.notEqual(a, demo);
  assert.notEqual(a, other);
  assert.ok(a.startsWith("trace-review-history:v1:"));
  assert.ok(!a.includes("owner") && !a.includes("example"));
  await assert.rejects(() => reviewStorageKey("   ", false), /identity/i);
  await assert.rejects(() => reviewStorageKey("x".repeat(321), false), /identity/i);
});
