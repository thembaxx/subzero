import { test } from "node:test";
import assert from "node:assert/strict";
import {
  discoverFootprint,
  forgetHibpRefusal,
  hibpKeyRecentlyRefused,
  scanBreaches,
  scanBreachesXon,
  scanBreachChain,
  scanMailbox,
} from "../src/lib/discovery";
import { forgetXonBackoff } from "../src/lib/xon-backoff";

function requestUrl(value: RequestInfo | URL) {
  return typeof value === "string" ? value : value instanceof URL ? value.href : value.url;
}

function json(value: unknown, status = 200) {
  return new Response(JSON.stringify(value), { status });
}

void test("mailbox discovery stops before reading messages if the identity differs", async () => {
  const calls: string[] = [];
  const fetcher: typeof fetch = async (url) => {
    calls.push(requestUrl(url));
    return json({ emailAddress: "someone-else@example.com" });
  };
  await assert.rejects(scanMailbox("owner@example.com", "test-token", fetcher), /must match/);
  assert.equal(calls.length, 1);
  assert.ok(calls[0].endsWith("/profile"));
});

void test("mailbox discovery requests sender metadata only and deduplicates domains", async () => {
  const urls: string[] = [];
  const fetcher: typeof fetch = async (url, options) => {
    const value = requestUrl(url);
    urls.push(value);
    assert.equal(options?.cache, "no-store");
    assert.equal(new Headers(options?.headers).get("Authorization"), "Bearer test-token");
    if (value.endsWith("/profile")) return json({ emailAddress: "OWNER@example.com" });
    if (value.includes("?maxResults=")) return json({ messages: [{ id: "one" }, { id: "two" }] });
    assert.ok(value.endsWith("?format=metadata&metadataHeaders=From"));
    return json({
      payload: { headers: [{ name: "From", value: "Spotify <welcome@mail.spotify.com>" }] },
      snippet: "PRIVATE_MESSAGE_BODY",
    });
  };
  const accounts = await scanMailbox("owner@example.com", "test-token", fetcher);
  assert.equal(accounts.length, 1);
  assert.equal(accounts[0].domain, "spotify.com");
  assert.ok(!JSON.stringify(accounts).includes("PRIVATE_MESSAGE_BODY"));
  assert.ok(!JSON.stringify(accounts).includes("owner@example.com"));
  assert.equal(urls.length, 4);
});

void test("phone-only sessions do not trigger email or mailbox discovery", async () => {
  forgetXonBackoff();
  const fetcher: typeof fetch = async () => {
    throw new Error("Should never fetch");
  };
  const result = await discoverFootprint({ googleToken: "token", hibpKey: "key", fetcher });
  assert.deepEqual(result.accounts, []);
  assert.equal(result.sources.find((source) => source.id === "breach")?.status, "unavailable");
  assert.ok(
    result.sources.some((source) => source.message.includes("Phone numbers are not searched")),
  );
});

void test("missing credentials are distinct from a successful empty result", async () => {
  forgetXonBackoff();
  // No email at all: nothing to look up, so no source may claim it checked anything.
  const result = await discoverFootprint({});
  assert.ok(result.sources.every((source) => source.status !== "complete"));
  const empty = await scanBreaches(
    "owner@example.com",
    "key",
    async () => new Response(null, { status: 404 }),
  );
  assert.deepEqual(empty, []);
});

void test("an expired inbox connection is called expired, never not-connected", async () => {
  const result = await discoverFootprint({
    email: "owner@example.com",
    googleConnectionExpired: true,
    fetcher: async () => {
      throw new Error("Should never fetch without a token");
    },
  });
  const mailbox = result.sources.find((source) => source.id === "mailbox");
  assert.equal(mailbox?.status, "expired");
  assert.match(mailbox?.message ?? "", /Reconnect Google/);
});

void test("a transient inbox refresh failure is an error, not disconnected or expired", async () => {
  const result = await discoverFootprint({
    email: "owner@example.com",
    googleConnectionState: "transient",
    fetcher: async () => {
      throw new Error("Should never fetch without a token");
    },
  });
  const mailbox = result.sources.find((source) => source.id === "mailbox");
  assert.equal(mailbox?.status, "error");
  assert.match(mailbox?.message ?? "", /still saved/);
  assert.doesNotMatch(mailbox?.message ?? "", /Reconnect Google/);
});

void test("an unconfigured inbox refresh is an error that names configuration", async () => {
  const result = await discoverFootprint({
    email: "owner@example.com",
    googleConnectionState: "unconfigured",
    fetcher: async () => {
      throw new Error("Should never fetch without a token");
    },
  });
  const mailbox = result.sources.find((source) => source.id === "mailbox");
  assert.equal(mailbox?.status, "error");
  assert.match(mailbox?.message ?? "", /configuration/);
});

void test("malformed HIBP and XposedOrNot payloads are rejected or skipped, not thrown", async () => {
  forgetXonBackoff();
  await assert.rejects(
    scanBreaches(
      "owner@example.com",
      "key",
      async () => new Response(JSON.stringify({ not: "an array" })),
    ),
    /unexpected response/,
  );
  await assert.rejects(
    scanBreaches("owner@example.com", "key", async () => new Response("not json")),
    /unexpected response/,
  );

  const accounts = await scanBreaches("owner@example.com", "key", async () =>
    json([
      null,
      "string",
      { Domain: 42 },
      {
        Name: "Adobe",
        Title: { bad: true },
        Domain: "adobe.com",
        BreachDate: "2013-10-04",
        DataClasses: ["Email addresses", 7, { bad: true }],
      },
    ]),
  );
  assert.equal(accounts.length, 1);
  assert.equal(accounts[0].domain, "adobe.com");
  assert.equal(accounts[0].exposure?.title, "Adobe");
  assert.deepEqual(accounts[0].exposure?.dataClasses, ["Email addresses"]);

  const xon = await scanBreachesXon("owner@example.com", async () =>
    json({
      breach_details: [
        null,
        { name: { bad: true } },
        {
          name: "Adobe",
          breach_date: 123,
          exposed_data: ["Passwords", null],
          company: { name: "adobe.com" },
        },
      ],
    }),
  );
  assert.equal(xon.length, 1);
  assert.equal(xon[0].domain, "adobe.com");
  assert.deepEqual(xon[0].exposure?.dataClasses, ["Passwords"]);
});

void test("a fresh token still wins over an expired marker and the scan runs", async () => {
  const result = await discoverFootprint({
    email: "owner@example.com",
    googleToken: "fresh",
    googleConnectionExpired: true,
    fetcher: async (url) => {
      const value = requestUrl(url);
      if (value.endsWith("/profile")) return json({ emailAddress: "owner@example.com" });
      return json({ messages: [] });
    },
  });
  assert.equal(result.sources.find((source) => source.id === "mailbox")?.status, "complete");
});

void test("a refused HIBP key falls through to XposedOrNot instead of reporting no breaches", async () => {
  forgetXonBackoff();
  const result = await discoverFootprint({
    email: "owner@example.com",
    hibpKey: "bad-key",
    fetcher: async (url) => {
      const value = requestUrl(url);
      if (value.includes("haveibeenpwned.com")) return json({ statusCode: 401 }, 401);
      // XposedOrNot: one breach with a domain we can map.
      return json({
        status: "success",
        breach_details: [
          {
            name: "Adobe",
            breach_date: "2013-10-04",
            exposed_data: ["Email addresses", "Passwords"],
            company: { name: "adobe.com" },
          },
        ],
      });
    },
  });
  const breach = result.sources.find((source) => source.id === "breach");
  assert.equal(breach?.status, "complete");
  assert.match(breach?.message ?? "", /XposedOrNot/i);
  assert.equal(result.accounts.length, 1);
  assert.equal(result.accounts[0].domain, "adobe.com");
});

void test("a refused HIBP key is not retried on every scan, and a fixed key is picked up", async () => {
  forgetXonBackoff();
  forgetHibpRefusal();
  const calls: string[] = [];
  const fetcher: typeof fetch = async (url) => {
    const value = requestUrl(url);
    calls.push(value);
    if (value.includes("haveibeenpwned.com")) return json({ statusCode: 401 }, 401);
    return json({ Error: "Not found", email: null });
  };
  // First scan pays the 401, then falls through.
  const first = await scanBreachChain("owner@example.com", "bad-key", fetcher);
  assert.equal(first.provider, "xposedornot");
  assert.equal(calls.filter((u) => u.includes("haveibeenpwned.com")).length, 1);
  // A second scan with the same refused key skips HIBP entirely.
  await scanBreachChain("owner@example.com", "bad-key", fetcher);
  assert.equal(calls.filter((u) => u.includes("haveibeenpwned.com")).length, 1);
  // A different key is tried: a corrected deployment works without waiting.
  assert.equal(hibpKeyRecentlyRefused("bad-key"), true);
  assert.equal(hibpKeyRecentlyRefused("another-key"), false);
  forgetHibpRefusal();
});

void test("a rate-limited HIBP call is transient and stays retryable", async () => {
  forgetXonBackoff();
  forgetHibpRefusal();
  const calls: string[] = [];
  const fetcher: typeof fetch = async (url) => {
    const value = requestUrl(url);
    calls.push(value);
    if (value.includes("haveibeenpwned.com")) return json({}, 429);
    return json({ Error: "Not found", email: null });
  };
  await scanBreachChain("owner@example.com", "rate-limited-key", fetcher);
  await scanBreachChain("owner@example.com", "rate-limited-key", fetcher);
  // Two scans, two HIBP attempts: a 429 is an outage, not a config fault.
  assert.equal(calls.filter((u) => u.includes("haveibeenpwned.com")).length, 2);
  assert.equal(hibpKeyRecentlyRefused("rate-limited-key"), false);
  forgetHibpRefusal();
});

void test("breach rate limits become explicit source failures, never clean results", async () => {
  forgetXonBackoff();
  const result = await discoverFootprint({
    email: "owner@example.com",
    hibpKey: "not-a-real-key",
    fetcher: async (url) => {
      const value = requestUrl(url);
      if (value.includes("haveibeenpwned.com")) return json({}, 429);
      // XposedOrNot also busy: the source must end as an error, not empty.
      return new Response("<html>Just a moment...</html>", {
        status: 429,
        headers: { "content-type": "text/html" },
      });
    },
  });
  const breach = result.sources.find((source) => source.id === "breach");
  assert.equal(breach?.status, "error");
  assert.match(breach?.message ?? "", /busy|failed/i);
  assert.ok(!JSON.stringify(result).includes("not-a-real-key"));
});

void test("an XposedOrNot clean address is HTTP 200 with an Error field, read as no match", async () => {
  forgetXonBackoff();
  const accounts = await scanBreachesXon("clean-probe@example.com", async () =>
    json({ Error: "Not found", email: null }),
  );
  assert.deepEqual(accounts, []);
});

void test("an XposedOrNot Cloudflare challenge is a busy failure, never a clean result", async () => {
  forgetXonBackoff();
  await assert.rejects(
    scanBreachesXon(
      "owner@example.com",
      async () =>
        new Response("<html>Just a moment...</html>", {
          status: 429,
          headers: { "content-type": "text/html" },
        }),
    ),
    /busy/i,
  );
  // A 200 that is really an HTML challenge must not parse as data either.
  await assert.rejects(
    scanBreachesXon(
      "owner@example.com",
      async () =>
        new Response("<html>challenge</html>", {
          status: 200,
          headers: { "content-type": "text/html" },
        }),
    ),
    /busy/i,
  );
});

void test("XposedOrNot breaches map to Trace accounts and drop unsafe domains", async () => {
  forgetXonBackoff();
  const accounts = await scanBreachesXon("owner@example.com", async () =>
    json({
      status: "success",
      breach_details: [
        {
          name: "Adobe",
          breach_date: "2013-10-04",
          exposed_data: ["Email addresses"],
          company: { name: "adobe.com" },
        },
        {
          name: "Bad",
          breach_date: "",
          exposed_data: [],
          company: { name: "javascript:alert(1)" },
        },
        { name: "NoDomain", breach_date: "", exposed_data: [] },
      ],
    }),
  );
  assert.equal(accounts.length, 1);
  assert.equal(accounts[0].domain, "adobe.com");
  assert.equal(accounts[0].exposure?.title, "Adobe");
  assert.deepEqual(accounts[0].sources, ["breach"]);
});

void test("breach responses discard descriptions and unsafe domains", async () => {
  const accounts = await scanBreaches("owner+tag@example.com", "key", async (url, options) => {
    assert.ok(requestUrl(url).includes("owner%2Btag%40example.com"));
    assert.equal(new Headers(options?.headers).get("hibp-api-key"), "key");
    return json([
      {
        Name: "Adobe",
        Title: "Adobe",
        Domain: "adobe.com",
        BreachDate: "2013-10-04",
        DataClasses: ["Email addresses"],
        Description: "<script>unsafe</script>",
      },
      {
        Name: "Invalid",
        Title: "Invalid",
        Domain: "javascript:alert(1)",
        BreachDate: "2020-01-01",
        DataClasses: [],
      },
    ]);
  });
  assert.equal(accounts.length, 1);
  assert.ok(!JSON.stringify(accounts).includes("<script>"));
});
