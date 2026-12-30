import { test } from "node:test";
import assert from "node:assert/strict";
import { discoverFootprint, forgetHibpRefusal } from "../src/lib/discovery";
import { describeDomain } from "../src/lib/accounts";

function json(value: unknown, status = 200) {
  return new Response(JSON.stringify(value), { status });
}

void test("discovery reports which breach provider answered, so the UI can name it", async (t) => {
  t.after(() => forgetHibpRefusal());

  const hibpFetcher: typeof fetch = async () =>
    json([
      {
        Name: "Adobe",
        Title: "Adobe",
        Domain: "adobe.com",
        BreachDate: "2013-10-04",
        DataClasses: ["Email addresses"],
      },
    ]);
  const viaHibp = await discoverFootprint({
    email: "owner@example.com",
    hibpKey: "good-key",
    fetcher: hibpFetcher,
  });
  assert.equal(viaHibp.breachProvider, "hibp");
  assert.equal(viaHibp.accounts.length, 1);

  // A refused key falls through; the result must say which provider actually
  // produced the rows instead of implying HIBP did.
  forgetHibpRefusal();
  const fallbackFetcher: typeof fetch = async (input) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("haveibeenpwned.com")) return new Response("refused", { status: 401 });
    return json({
      breach_details: [
        {
          name: "SomeBreach",
          breach_date: "2020-01-01",
          exposed_data: ["Email addresses"],
          company: { name: "example.com" },
        },
      ],
    });
  };
  const viaFallback = await discoverFootprint({
    email: "owner@example.com",
    hibpKey: "refused-key",
    fetcher: fallbackFetcher,
  });
  assert.equal(viaFallback.breachProvider, "xposedornot");
  assert.equal(viaFallback.accounts[0]?.domain, "example.com");
});

void test("a phone-only identity reports no breach provider at all", async () => {
  // No email: the breach source is unavailable, so nothing names a provider.
  const result = await discoverFootprint({
    fetcher: async () => {
      throw new Error("should not fetch");
    },
  });
  assert.equal(result.breachProvider, null);
  assert.equal(result.sources.find((source) => source.id === "breach")?.status, "unavailable");
});

void test("country-code second-level domains take their name from the label before the suffix", () => {
  const cases: [string, string][] = [
    ["bbc.co.uk", "Bbc"],
    ["acme.com.au", "Acme"],
    ["shop.co.za", "Shop"],
    ["google.com", "Google"],
    ["notion.so", "Notion"],
    ["news.co.uk", "News"],
  ];
  for (const [domain, expected] of cases) {
    const brand = describeDomain(domain);
    assert.equal(brand.name, expected, domain);
  }
  // The domain itself is never rewritten.
  assert.equal(describeDomain("bbc.co.uk").domain, "bbc.co.uk");
});
