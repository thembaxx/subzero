import { test } from "node:test";
import assert from "node:assert/strict";
import { scanBreachesXon } from "../src/lib/discovery";
import {
  forgetXonBackoff,
  isXonCoolingDown,
  noteXonRateLimited,
  XON_BACKOFF_MS,
} from "../src/lib/xon-backoff";

function json(value: unknown, status = 200) {
  return new Response(JSON.stringify(value), { status });
}

void test("a 429 from XposedOrNot starts a cooldown that ends on its own", () => {
  forgetXonBackoff();
  const now = 1_000_000;
  assert.equal(isXonCoolingDown(now), false);
  noteXonRateLimited(now);
  assert.equal(isXonCoolingDown(now + 1), true);
  assert.equal(isXonCoolingDown(now + XON_BACKOFF_MS - 1), true);
  assert.equal(isXonCoolingDown(now + XON_BACKOFF_MS), false);
});

void test("a second 429 extends the cooldown instead of shortening it", () => {
  forgetXonBackoff();
  const now = 2_000_000;
  noteXonRateLimited(now, 60_000);
  const first = isXonCoolingDown(now + 61_000);
  noteXonRateLimited(now, 30_000);
  // The longer window wins.
  assert.equal(first, false);
  assert.equal(isXonCoolingDown(now + 59_000), true);
});

void test("a cooling-down scan fails fast without calling the provider again", async () => {
  forgetXonBackoff();
  let calls = 0;
  const fetcher: typeof fetch = async () => {
    calls += 1;
    return new Response("<html>Just a moment...</html>", {
      status: 429,
      headers: { "content-type": "text/html" },
    });
  };
  await assert.rejects(scanBreachesXon("owner@example.com", fetcher), /busy/i);
  assert.equal(calls, 1);
  // Second call must not reach the network: the budget is already spent.
  await assert.rejects(scanBreachesXon("owner@example.com", fetcher), /busy/i);
  assert.equal(calls, 1);
  forgetXonBackoff();
});

void test("a successful scan is not blocked by an expired cooldown", async () => {
  forgetXonBackoff();
  const accounts = await scanBreachesXon("owner@example.com", async () =>
    json({ Error: "Not found", email: null }),
  );
  assert.deepEqual(accounts, []);
});
