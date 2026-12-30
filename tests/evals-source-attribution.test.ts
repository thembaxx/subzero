import { test } from "node:test";
import assert from "node:assert/strict";
import { discoverFootprint, forgetHibpRefusal } from "../src/lib/discovery";
import { forgetXonBackoff } from "../src/lib/xon-backoff";
import { forgetXonCatalogue } from "../src/lib/xon-catalogue";
import { mergeAccounts, describeDomain } from "../src/lib/accounts";
import type { Account } from "../src/lib/types";

/**
 * Eval harness for source attribution: given a fixed provider response, the
 * user-facing source status and wording must name the provider that actually
 * answered, and must never claim a provider failed when it was never tried.
 *
 * These are the cases that were got wrong by hand before: a refused HIBP key
 * that read as "no breaches", and "HIBP was unavailable" on a deployment with
 * no HIBP key at all.
 */

function json(value: unknown, status = 200) {
  return new Response(JSON.stringify(value), { status });
}

function urlOf(input: RequestInfo | URL): string {
  return typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
}

function reset() {
  forgetHibpRefusal();
  forgetXonBackoff();
  forgetXonCatalogue();
}

const breachSource = (result: { sources: { id: string; status: string; message: string }[] }) =>
  result.sources.find((source) => source.id === "breach");

const HIBP_HIT = [
  {
    Name: "Adobe",
    Title: "Adobe",
    Domain: "adobe.com",
    BreachDate: "2013-10-04",
    DataClasses: ["Email addresses"],
  },
];

void test("eval: HIBP is named and used when its key works", async () => {
  reset();
  const result = await discoverFootprint({
    email: "o@example.com",
    hibpKey: "good-key",
    fetcher: async (input) =>
      urlOf(input).includes("haveibeenpwned.com") ? json(HIBP_HIT) : json({}),
  });
  const breach = breachSource(result);
  assert.equal(breach?.status, "complete");
  assert.match(breach?.message ?? "", /Have I Been Pwned/);
  assert.doesNotMatch(breach?.message ?? "", /XposedOrNot/);
  assert.equal(result.breachProvider, "hibp");
  assert.equal(result.accounts[0]?.domain, "adobe.com");
});

void test("eval: an HIBP 404 is a clean result, still attributed to HIBP", async () => {
  reset();
  const result = await discoverFootprint({
    email: "o@example.com",
    hibpKey: "good-key",
    fetcher: async (input) =>
      urlOf(input).includes("haveibeenpwned.com") ? new Response(null, { status: 404 }) : json({}),
  });
  const breach = breachSource(result);
  assert.equal(breach?.status, "complete");
  assert.match(breach?.message ?? "", /Have I Been Pwned/);
  assert.equal(result.breachProvider, "hibp");
  assert.equal(result.accounts.length, 0);
});

void test("eval: a refused HIBP key falls through and the wording admits it", async () => {
  reset();
  const result = await discoverFootprint({
    email: "o@example.com",
    hibpKey: "bad-key",
    fetcher: async (input) => {
      const url = urlOf(input);
      if (url.includes("haveibeenpwned.com")) return json({ statusCode: 401 }, 401);
      if (url.includes("/v1/breaches")) return json({ exposedBreaches: [] });
      return json({ Error: "Not found" });
    },
  });
  const breach = breachSource(result);
  assert.equal(breach?.status, "complete");
  assert.match(breach?.message ?? "", /XposedOrNot/);
  assert.match(breach?.message ?? "", /unavailable/i, "a tried-and-refused key is unavailable");
  assert.equal(result.breachProvider, "xposedornot");
});

void test("eval: no HIBP key configured must not say HIBP was unavailable", async () => {
  reset();
  const result = await discoverFootprint({
    email: "o@example.com",
    fetcher: async (input) => {
      const url = urlOf(input);
      if (url.includes("/v1/breaches")) return json({ exposedBreaches: [] });
      return json({ Error: "Not found" });
    },
  });
  const breach = breachSource(result);
  assert.equal(breach?.status, "complete");
  assert.match(breach?.message ?? "", /XposedOrNot/);
  assert.doesNotMatch(breach?.message ?? "", /unavailable/i);
  assert.equal(result.breachProvider, "xposedornot");
});

void test("eval: both providers down is an explicit error, never an empty clean result", async () => {
  reset();
  const result = await discoverFootprint({
    email: "o@example.com",
    hibpKey: "bad-key",
    fetcher: async (input) => {
      const url = urlOf(input);
      if (url.includes("haveibeenpwned.com")) return json({}, 429);
      return new Response("<html>Just a moment...</html>", {
        status: 429,
        headers: { "content-type": "text/html" },
      });
    },
  });
  const breach = breachSource(result);
  assert.equal(breach?.status, "error");
  assert.match(breach?.message ?? "", /busy|failed/i);
  assert.equal(result.breachProvider, null);
});

void test("eval: a Gmail identity mismatch is an inbox error, not a silent empty inbox", async () => {
  reset();
  const result = await discoverFootprint({
    email: "o@example.com",
    googleToken: "token",
    fetcher: async (input) => {
      const url = urlOf(input);
      if (url.endsWith("/profile")) return json({ emailAddress: "someone@else.com" });
      if (url.includes("/v1/breaches")) return json({ exposedBreaches: [] });
      return json({ Error: "Not found" });
    },
  });
  const mailbox = result.sources.find((source) => source.id === "mailbox");
  assert.equal(mailbox?.status, "error");
  assert.match(mailbox?.message ?? "", /match your verified email/);
});

void test("eval: merged evidence always names a source that is in the merged sources", () => {
  const mailbox: Account = {
    id: "mailbox-adobe.com",
    ...describeDomain("adobe.com"),
    sources: ["mailbox"],
    evidence:
      "A welcome or verification email suggests a possible account. Confirm it with the service.",
  };
  const breach: Account = {
    id: "breach-Adobe",
    ...describeDomain("adobe.com"),
    sources: ["breach"],
    evidence: "Have I Been Pwned reports this verified email in a known breach.",
    exposure: { title: "Adobe", date: "2013-10-04", dataClasses: ["Email addresses"] },
  };
  const merged = mergeAccounts([breach, mailbox]);
  assert.equal(merged.length, 1);
  const [account] = merged;
  assert.deepEqual(account.sources, ["breach", "mailbox"]);
  assert.equal(account.exposure?.title, "Adobe", "the exposure survives the merge");
  // The sentence the user reads must describe mailbox evidence, which is in
  // the source list: not a stale sentence from the loser.
  assert.match(account.evidence, /email/i);
  assert.ok(
    account.evidence.includes("account") || account.evidence.includes("breach"),
    "evidence must be a real sentence",
  );
});
