import { test } from "node:test";
import assert from "node:assert/strict";
import { openSecret, parseSealKey, sealSecret, SealError } from "../src/lib/cookie-crypto";
import { refreshGoogleAccessToken } from "../src/lib/google-token";
import { FixedWindowLimiter } from "../src/lib/rate-limit";

const KEY = new Uint8Array(32).fill(7);
const OTHER_KEY = new Uint8Array(32).fill(9);

void test("a sealed secret opens only with the same key and context", async () => {
  const sealed = await sealSecret("refresh-token-value", KEY, "google-refresh:user-1");
  assert.equal(await openSecret(sealed, KEY, "google-refresh:user-1"), "refresh-token-value");
  // Same key, another user: a copied cookie must not open.
  await assert.rejects(() => openSecret(sealed, KEY, "google-refresh:user-2"), SealError);
  await assert.rejects(() => openSecret(sealed, OTHER_KEY, "google-refresh:user-1"), SealError);
});

void test("a sealed secret never contains the plaintext and does not repeat its nonce", async () => {
  const first = await sealSecret("secret-value", KEY, "ctx");
  const second = await sealSecret("secret-value", KEY, "ctx");
  assert.notEqual(first, second);
  assert.ok(!first.includes("secret-value"));
  assert.equal(first.split(".").length, 2);
});

void test("a tampered or malformed sealed value is refused", async () => {
  const sealed = await sealSecret("secret-value", KEY, "ctx");
  const [iv, data] = sealed.split(".");
  const flipped = `${iv}.${data.slice(0, -2)}${data.slice(-2) === "AA" ? "AB" : "AA"}`;
  for (const value of ["no-dot", ".", "abc.def", flipped, `${iv}.`]) {
    await assert.rejects(() => openSecret(value, KEY, "ctx"), SealError);
  }
});

void test("seal keys must be exactly 32 bytes of base64url", () => {
  const good = Buffer.from(new Uint8Array(32).fill(1)).toString("base64url");
  assert.equal(parseSealKey(good)?.length, 32);
  for (const value of [undefined, "", "not base64url!!", Buffer.alloc(31).toString("base64url")]) {
    assert.equal(parseSealKey(value), null);
  }
});

void test("a declined Google grant is expired, not transient", async () => {
  const client = { id: "client-id", secret: "client-secret" };
  const outcome = await refreshGoogleAccessToken(
    client,
    "refresh",
    async () => new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 }),
  );
  assert.deepEqual(outcome, { ok: false, reason: "expired" });
});

void test("a Google outage stays transient so the inbox is not reported as disconnected", async () => {
  const client = { id: "client-id", secret: "client-secret" };
  for (const status of [429, 500, 503]) {
    const outcome = await refreshGoogleAccessToken(
      client,
      "refresh",
      async () => new Response("{}", { status }),
    );
    assert.deepEqual(outcome, { ok: false, reason: "transient" });
  }
  const thrown = await refreshGoogleAccessToken(client, "refresh", async () => {
    throw new TypeError("network down");
  });
  assert.deepEqual(thrown, { ok: false, reason: "transient" });
});

void test("refresh posts the refresh grant and reads the access token", async () => {
  const client = { id: "client-id", secret: "client-secret" };
  const outcome = await refreshGoogleAccessToken(client, "refresh-value", async (url, options) => {
    const target = url instanceof URL ? url.href : typeof url === "string" ? url : url.url;
    assert.equal(target, "https://oauth2.googleapis.com/token");
    assert.equal(options?.method, "POST");
    const body = options?.body;
    assert.ok(body instanceof URLSearchParams);
    assert.equal(body.get("grant_type"), "refresh_token");
    assert.equal(body.get("refresh_token"), "refresh-value");
    assert.equal(body.get("client_id"), "client-id");
    assert.equal(body.get("client_secret"), "client-secret");
    return new Response(JSON.stringify({ access_token: "fresh-token" }), { status: 200 });
  });
  assert.deepEqual(outcome, { ok: true, accessToken: "fresh-token" });
});

void test("a refresh without client credentials is unconfigured, not failed", async () => {
  const outcome = await refreshGoogleAccessToken(null, "refresh", async () => {
    throw new Error("should not fetch");
  });
  assert.deepEqual(outcome, { ok: false, reason: "unconfigured" });
});

void test("the scan limiter refuses past its limit and reopens after the window", () => {
  const limiter = new FixedWindowLimiter({ limit: 2, windowMs: 1000 });
  const start = 1_000_000;
  assert.equal(limiter.consume("user-1", start).allowed, true);
  assert.equal(limiter.consume("user-1", start + 10).allowed, true);
  const refused = limiter.consume("user-1", start + 20);
  assert.equal(refused.allowed, false);
  assert.equal(refused.remaining, 0);
  assert.equal(refused.retryAfterSeconds, 1);
  // Another user is unaffected.
  assert.equal(limiter.consume("user-2", start + 20).allowed, true);
  // Window elapsed: allowed again.
  assert.equal(limiter.consume("user-1", start + 1001).allowed, true);
});
