import { test } from "node:test";
import assert from "node:assert/strict";
import { buildCsp, CSP_NONCE_HEADER } from "../src/lib/csp";

void test("production script-src uses a nonce and strict-dynamic, never unsafe-inline", () => {
  const csp = buildCsp("abc123", true);
  const scriptSrc = csp.split("; ").find((part) => part.startsWith("script-src")) ?? "";
  assert.match(scriptSrc, /'nonce-abc123'/, "the nonce must be present");
  assert.match(scriptSrc, /'strict-dynamic'/, "strict-dynamic is the trust anchor");
  assert.doesNotMatch(scriptSrc, /unsafe-inline/, "unsafe-inline must be gone in production");
  assert.doesNotMatch(scriptSrc, /unsafe-eval/, "unsafe-eval must not be in production");
});

void test("development keeps unsafe-eval for the React refresh runtime", () => {
  const csp = buildCsp("devnonce", false);
  const scriptSrc = csp.split("; ").find((part) => part.startsWith("script-src")) ?? "";
  assert.match(scriptSrc, /'unsafe-eval'/);
  assert.match(scriptSrc, /'nonce-devnonce'/);
  assert.doesNotMatch(scriptSrc, /unsafe-inline/);
});

void test("the nonce is echoed exactly and the directives stay tight", () => {
  const nonce = "a+b/c=d";
  const csp = buildCsp(nonce, true);
  assert.ok(csp.includes(`'nonce-${nonce}'`));
  for (const directive of [
    "default-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    "frame-src 'none'",
  ]) {
    assert.ok(csp.includes(directive), `missing ${directive}`);
  }
});

void test("upgrade-insecure-requests is production only", () => {
  assert.match(buildCsp("n", true), /upgrade-insecure-requests/);
  assert.doesNotMatch(buildCsp("n", false), /upgrade-insecure-requests/);
});

void test("dev connect-src is loose, production connect-src lists only the app's origins", () => {
  const prod = buildCsp("n", true);
  assert.match(prod, /connect-src 'self' https:\/\/\*\.supabase\.co/);
  assert.doesNotMatch(prod, /connect-src [^;]*http:/);
  const dev = buildCsp("n", false);
  assert.match(dev, /connect-src [^;]*ws:/);
});

void test("the header name constant is the one the proxy sets", () => {
  assert.equal(CSP_NONCE_HEADER, "x-nonce");
});
