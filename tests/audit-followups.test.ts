import { test } from "node:test";
import assert from "node:assert/strict";
import { NextResponse } from "next/server";
import { finalizeProxyResponse } from "../src/lib/proxy-headers";
import { createTtlCache } from "../src/lib/ttl-cache";
import { discoverySourceOutcome } from "../src/lib/log";

void test("proxy finalization re-applies CSP and no-store after a cookie refresh", () => {
  const response = NextResponse.next();
  response.headers.set("Cache-Control", "public, max-age=60");
  finalizeProxyResponse(response, { csp: "default-src 'self'", noStore: true });
  assert.equal(response.headers.get("Content-Security-Policy"), "default-src 'self'");
  assert.equal(response.headers.get("Cache-Control"), "no-store, private");

  // Public pages keep the CSP but not no-store.
  const page = NextResponse.next();
  finalizeProxyResponse(page, { csp: "default-src 'self'", noStore: false });
  assert.equal(page.headers.get("Content-Security-Policy"), "default-src 'self'");
  assert.equal(page.headers.get("Cache-Control"), null);

  // API responses do not get the HTML CSP.
  const api = NextResponse.next();
  finalizeProxyResponse(api, { noStore: true });
  assert.equal(api.headers.get("Content-Security-Policy"), null);
  assert.equal(api.headers.get("Cache-Control"), "no-store, private");
});

void test("discovery log outcomes keep expired and skipped distinct from refused", () => {
  assert.equal(discoverySourceOutcome("complete"), "ok");
  assert.equal(discoverySourceOutcome("error"), "failed");
  assert.equal(discoverySourceOutcome("unavailable"), "unavailable");
  assert.equal(discoverySourceOutcome("expired"), "expired");
  assert.equal(discoverySourceOutcome("not-connected"), "skipped");
});

void test("the TTL cache coalesces concurrent loads and retries after a failure", async () => {
  const cache = createTtlCache<number>(50);
  let loads = 0;
  let release: (value: number) => void = () => {};
  const load = () =>
    new Promise<number>((resolve) => {
      loads += 1;
      release = resolve;
    });
  const first = cache.get("k", load);
  const second = cache.get("k", load);
  release(7);
  assert.equal(await first, 7);
  assert.equal(await second, 7);
  assert.equal(loads, 1);
  assert.equal(await cache.get("k", async () => 99), 7);

  let attempts = 0;
  await assert.rejects(
    cache.get("other", async () => {
      attempts += 1;
      throw new Error("boom");
    }),
  );
  assert.equal(
    await cache.get("other", async () => {
      attempts += 1;
      return 11;
    }),
    11,
  );
  assert.equal(attempts, 2);
});
