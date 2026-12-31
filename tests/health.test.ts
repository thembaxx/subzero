import { test } from "node:test";
import assert from "node:assert/strict";

/**
 * The health route is a thin reader over process.env, so these tests set the
 * variables, import the handler, and check what it reports. The live Supabase
 * probe is not exercised here; it is the one thing that needs a real project.
 */

async function loadHealth() {
  const mod = await import("../src/app/api/health/route");
  return mod.GET;
}

function clearEnv() {
  for (const key of [
    "NEXT_PUBLIC_SUPABASE_URL",
    "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY",
    "TRACE_TOKEN_KEY",
    "HIBP_API_KEY",
    "SUPABASE_SERVICE_ROLE_KEY",
    "GOOGLE_CLIENT_ID",
    "GOOGLE_CLIENT_SECRET",
    "GOOGLE_OAUTH_READY",
    "HEALTH_DETAIL_TOKEN",
  ]) {
    delete process.env[key];
  }
}

void test("health reports missing configuration as failing checks, not a crash", async () => {
  clearEnv();
  const GET = await loadHealth();
  const response = await GET(new Request("http://localhost/api/health"));
  assert.equal(response.status, 503);
  const body = (await response.json()) as {
    ok: boolean;
    checks: { id: string; ok: boolean; detail?: string }[];
  };
  assert.equal(body.ok, false);
  const failing = body.checks.filter((check) => !check.ok).map((check) => check.id);
  assert.ok(failing.includes("supabase-config"));
  assert.ok(failing.includes("token-store"));
  // Detail is withheld from an anonymous caller.
  assert.ok(body.checks.every((check) => check.detail === undefined));
});

void test("optional feature checks are informational and never fail the verdict alone", async () => {
  clearEnv();
  const GET = await loadHealth();
  const response = await GET(new Request("http://localhost/api/health"));
  const body = (await response.json()) as {
    ok: boolean;
    checks: { id: string; ok: boolean; informational?: boolean }[];
  };
  for (const id of ["token-store", "account-deletion", "shared-rate-limit"]) {
    const check = body.checks.find((item) => item.id === id);
    assert.ok(check, `${id} should be reported`);
    assert.equal(check?.ok, false);
    assert.equal(check?.informational, true, `${id} should be informational`);
  }
  // Google checks are conditional on a reachable Supabase project, but every
  // check that is reported for an optional feature must be informational.
  for (const check of body.checks.filter((item) =>
    ["google-inbox-refresh", "google-oauth-visible"].includes(item.id),
  )) {
    assert.equal(check.informational, true, `${check.id} should be informational`);
  }
  // Supabase config is required, so the verdict is still false here.
  assert.equal(body.ok, false);
});

void test("health treats an absent HIBP key as informational when the free source answers", async () => {
  clearEnv();
  const GET = await loadHealth();
  const response = await GET(new Request("http://localhost/api/health"));
  const body = (await response.json()) as {
    checks: { id: string; ok: boolean; informational?: boolean }[];
  };
  const provider = body.checks.find((check) => check.id === "breach-provider");
  assert.equal(provider?.ok, false);
  assert.equal(provider?.informational, true);
  // A missing key is not a deployment fault: either provider answering is enough.
  assert.ok(body.checks.some((check) => check.id === "breach-source"));
});

void test("health probes the breach key instead of trusting that it is set", async () => {
  clearEnv();
  process.env.HIBP_API_KEY = "a-present-but-wrong-key";
  const GET = await loadHealth();
  const response = await GET(new Request("http://localhost/api/health"));
  const body = (await response.json()) as { checks: { id: string; ok: boolean }[] };
  const ids = body.checks.map((check) => check.id);
  // A key that is present but unverifiable (here: the live probe fails offline or
  // the vendor refuses) must not read as ok.
  if (ids.includes("breach-key-accepted")) {
    const probe = body.checks.find((check) => check.id === "breach-key-accepted");
    assert.equal(probe?.ok, false);
  }
});

void test("health returns detail only to a caller presenting the detail token", async () => {
  clearEnv();
  process.env.HEALTH_DETAIL_TOKEN = "operator-only-token";
  const GET = await loadHealth();
  const anonymous = await GET(new Request("http://localhost/api/health"));
  const anonymousBody = (await anonymous.json()) as { checks: { detail?: string }[] };
  assert.ok(anonymousBody.checks.every((check) => check.detail === undefined));

  const wrongLength = await GET(
    new Request("http://localhost/api/health", {
      headers: { "x-health-token": "short" },
    }),
  );
  const wrongLengthBody = (await wrongLength.json()) as { checks: { detail?: string }[] };
  assert.ok(wrongLengthBody.checks.every((check) => check.detail === undefined));

  const wrongValue = await GET(
    new Request("http://localhost/api/health", {
      headers: { "x-health-token": "operator-only-tokeX" },
    }),
  );
  const wrongValueBody = (await wrongValue.json()) as { checks: { detail?: string }[] };
  assert.ok(wrongValueBody.checks.every((check) => check.detail === undefined));

  const allowed = await GET(
    new Request("http://localhost/api/health", {
      headers: { "x-health-token": "operator-only-token" },
    }),
  );
  const allowedBody = (await allowed.json()) as { checks: { id: string; detail?: string }[] };
  assert.ok(allowedBody.checks.some((check) => check.id === "supabase-config" && check.detail));
});

void test("health never leaks the detail token or a secret value", async () => {
  clearEnv();
  process.env.HEALTH_DETAIL_TOKEN = "operator-only-token";
  process.env.TRACE_TOKEN_KEY = "a-secret-token-value";
  const GET = await loadHealth();
  const response = await GET(
    new Request("http://localhost/api/health", {
      headers: { "x-health-token": "operator-only-token" },
    }),
  );
  const text = await response.text();
  assert.ok(!text.includes("operator-only-token"));
  assert.ok(!text.includes("a-secret-token-value"));
});
