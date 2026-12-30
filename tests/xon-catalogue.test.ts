import { test } from "node:test";
import assert from "node:assert/strict";
import { scanBreachesXon } from "../src/lib/discovery";
import { validDomain } from "../src/lib/accounts";
import { forgetXonCatalogue, isoDateOnly, loadXonCatalogue } from "../src/lib/xon-catalogue";
import { forgetXonBackoff } from "../src/lib/xon-backoff";

function json(value: unknown, status = 200) {
  return new Response(JSON.stringify(value), { status });
}

const CATALOGUE = {
  exposedBreaches: [
    {
      breachID: "LazadaRedmart",
      breachedDate: "2020-07-01T00:00:00+00:00",
      domain: "redmart.lazada.sg",
    },
    { breachID: "Adobe", breachedDate: "2013-10-04T00:00:00+00:00", domain: "adobe.com" },
    { breachID: "Mystery", breachedDate: "2019-01-01T00:00:00+00:00", domain: "Unknown" },
  ],
};

function fetcherFor(checkEmailBody: unknown): typeof fetch {
  return async (input) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("/v1/breaches")) return json(CATALOGUE);
    return json(checkEmailBody);
  };
}

void test("a breach date comes from the catalogue when check-email leaves it empty", async () => {
  forgetXonBackoff();
  forgetXonCatalogue();
  const accounts = await scanBreachesXon(
    "owner@example.com",
    fetcherFor({
      status: "success",
      breach_details: [
        {
          name: "Adobe",
          breach_date: "",
          exposed_data: ["Email addresses"],
          company: { name: "adobe.com" },
        },
      ],
    }),
  );
  assert.equal(accounts.length, 1);
  assert.equal(accounts[0].exposure?.date, "2013-10-04");
});

void test("the catalogue's domain rescues a breach whose company reads Unknown", async () => {
  forgetXonBackoff();
  forgetXonCatalogue();
  const accounts = await scanBreachesXon(
    "owner@example.com",
    fetcherFor({
      status: "success",
      breach_details: [
        {
          name: "LazadaRedmart",
          breach_date: "",
          exposed_data: ["Passwords"],
          company: { name: "Unknown" },
        },
      ],
    }),
  );
  assert.equal(accounts.length, 1);
  assert.equal(accounts[0].domain, "redmart.lazada.sg");
  assert.equal(accounts[0].exposure?.date, "2020-07-01");
});

void test("a breach with no usable domain in either source is still dropped", async () => {
  forgetXonBackoff();
  forgetXonCatalogue();
  const accounts = await scanBreachesXon(
    "owner@example.com",
    fetcherFor({
      status: "success",
      breach_details: [
        { name: "Mystery", breach_date: "", exposed_data: [], company: { name: "Unknown" } },
      ],
    }),
  );
  assert.deepEqual(accounts, []);
});

void test("a catalogue outage costs the date, never the scan", async () => {
  forgetXonBackoff();
  forgetXonCatalogue();
  const fetcher: typeof fetch = async (input) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("/v1/breaches"))
      return new Response("<html>Just a moment...</html>", {
        status: 429,
        headers: { "content-type": "text/html" },
      });
    return json({
      status: "success",
      breach_details: [
        {
          name: "Adobe",
          breach_date: "",
          exposed_data: ["Email addresses"],
          company: { name: "adobe.com" },
        },
      ],
    });
  };
  const accounts = await scanBreachesXon("owner@example.com", fetcher);
  assert.equal(accounts.length, 1);
  assert.equal(accounts[0].exposure?.date, "");
});

void test("the catalogue is fetched once and then served from memory", async () => {
  forgetXonCatalogue();
  let calls = 0;
  const fetcher: typeof fetch = async () => {
    calls += 1;
    return json(CATALOGUE);
  };
  await loadXonCatalogue(fetcher, 1_000_000);
  await loadXonCatalogue(fetcher, 1_000_001);
  assert.equal(calls, 1);
  forgetXonCatalogue();
});

void test("isoDateOnly keeps only a plain YYYY-MM-DD prefix", () => {
  assert.equal(isoDateOnly("2020-07-01T00:00:00+00:00"), "2020-07-01");
  assert.equal(isoDateOnly("2013-10-04"), "2013-10-04");
  assert.equal(isoDateOnly(""), "");
  assert.equal(isoDateOnly(undefined), "");
  assert.equal(isoDateOnly("not a date"), "");
});

void test("validDomain refuses non-strings instead of throwing", () => {
  // A provider payload without a Domain field arrives as undefined; the old
  // implementation threw a TypeError here and took down the mapping loop.
  for (const value of [undefined, null, 42, "", {}]) {
    assert.equal(validDomain(value as never), false);
  }
  assert.equal(validDomain("adobe.com"), true);
});
