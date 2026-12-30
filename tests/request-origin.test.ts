import { test } from "node:test";
import assert from "node:assert/strict";
import { isSameOrigin, requestOrigin } from "../src/lib/request-origin";

function request(url: string, headers: Record<string, string> = {}) {
  return new Request(url, { method: "POST", headers });
}

void test("a same-origin request is accepted and a foreign one is refused", () => {
  const same = request("https://trace.example/api/reviews", {
    origin: "https://trace.example",
    host: "trace.example",
  });
  assert.equal(isSameOrigin(same), true);

  const foreign = request("https://trace.example/api/reviews", {
    origin: "https://other.example",
    host: "trace.example",
  });
  assert.equal(isSameOrigin(foreign), false);
});

void test("a missing Origin is refused rather than waved through", () => {
  // A non-browser client omits Origin; it must not be treated as same-origin.
  assert.equal(isSameOrigin(request("https://trace.example/api/reviews")), false);
});

void test("the forwarded proto is authoritative behind a reverse proxy", () => {
  // The proxy terminates TLS and forwards to an http origin internally.
  const proxied = request("http://internal.local/api/account", {
    origin: "https://trace.example",
    host: "trace.example",
    "x-forwarded-proto": "https",
  });
  assert.equal(requestOrigin(proxied), "https://trace.example");
  assert.equal(isSameOrigin(proxied), true);

  // A forwarded header claiming https does not rescue a foreign origin.
  const foreign = request("http://internal.local/api/account", {
    origin: "http://trace.example",
    host: "trace.example",
    "x-forwarded-proto": "https",
  });
  assert.equal(isSameOrigin(foreign), false);
});

void test("the request host is used when no forwarded host is present", () => {
  const direct = request("https://trace.example/api/discovery", {
    origin: "https://trace.example",
  });
  assert.equal(isSameOrigin(direct), true);
});

void test("a lookalike origin that merely starts with the host is refused", () => {
  const lookalike = request("https://trace.example/api/reviews", {
    origin: "https://trace.example.evil.test",
    host: "trace.example",
  });
  assert.equal(isSameOrigin(lookalike), false);
});
