import { test, expect } from "@playwright/test";

/**
 * Route-level coverage for the endpoints behind the session gate.
 *
 * These run against a server with no authenticated browser session, so each
 * test pins the *authorization boundary* rather than a happy path: a foreign
 * Origin is refused before auth is considered, and an unauthenticated caller
 * gets 401 (or 503 when sign-in is not configured) and never a body with data.
 */

const SAME_ORIGIN = { Origin: "http://localhost:3000" };
const FOREIGN_ORIGIN = { Origin: "https://other.example" };

test("mutating review and account routes refuse a foreign Origin before auth", async ({
  request,
}) => {
  const put = await request.put("/api/reviews", {
    headers: FOREIGN_ORIGIN,
    data: { domain: "spotify.com", decision: "confirmed", nextStep: "secure", note: "" },
  });
  expect(put.status()).toBe(403);

  const clear = await request.delete("/api/reviews", { headers: FOREIGN_ORIGIN });
  expect(clear.status()).toBe(403);

  const del = await request.delete("/api/account", { headers: FOREIGN_ORIGIN });
  expect(del.status()).toBe(403);

  const logout = await request.post("/api/auth/logout", { headers: FOREIGN_ORIGIN });
  expect(logout.status()).toBe(403);
});

test("mutating routes refuse a missing Origin rather than waving it through", async ({
  request,
}) => {
  expect((await request.put("/api/reviews", { data: {} })).status()).toBe(403);
  expect((await request.delete("/api/reviews")).status()).toBe(403);
  expect((await request.delete("/api/account")).status()).toBe(403);
  expect((await request.post("/api/auth/logout")).status()).toBe(403);
});

test("authenticated routes return no data to an unauthenticated caller", async ({ request }) => {
  const reviews = await request.get("/api/reviews");
  expect([401, 503]).toContain(reviews.status());
  expect(await reviews.text()).not.toContain("reviewedAt");

  const account = await request.get("/api/account");
  expect([401, 503]).toContain(account.status());
  expect(await account.text()).not.toContain("reviews");
});

test("a same-origin request with no session is unauthorized, not accepted", async ({ request }) => {
  const put = await request.put("/api/reviews", {
    headers: SAME_ORIGIN,
    data: { domain: "spotify.com", decision: "confirmed", nextStep: "secure", note: "" },
  });
  expect([401, 503]).toContain(put.status());

  const del = await request.delete("/api/account", { headers: SAME_ORIGIN });
  expect([401, 503]).toContain(del.status());
});

test("API responses carry no-store and never expose provider secrets", async ({ request }) => {
  for (const path of ["/api/reviews", "/api/account", "/api/health", "/api/auth/providers"]) {
    const response = await request.get(path);
    expect(response.headers()["cache-control"] ?? "", path).toContain("no-store");
    const body = await response.text();
    for (const secret of [
      "service_role",
      "SUPABASE_SERVICE_ROLE_KEY",
      "HIBP_API_KEY",
      "TRACE_TOKEN_KEY",
    ]) {
      expect(body, path).not.toContain(secret);
    }
  }
});

test("robots.txt keeps the session and API surfaces out of crawlers", async ({ request }) => {
  const response = await request.get("/robots.txt");
  expect(response.ok()).toBe(true);
  const body = await response.text();
  expect(body).toContain("Disallow: /dashboard");
  expect(body).toContain("Disallow: /api/");
  expect(body).toContain("Disallow: /auth/");
});

test("sitemap.xml lists only public pages", async ({ request }) => {
  const response = await request.get("/sitemap.xml");
  expect(response.ok()).toBe(true);
  const body = await response.text();
  expect(body).toContain("/privacy");
  expect(body).not.toContain("/dashboard");
});
