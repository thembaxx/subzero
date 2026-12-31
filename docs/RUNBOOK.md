# Trace production runbook

What must be true for Trace to work in production, in the order it has to be
fixed, and how to confirm each step.

## Check the deployment first

```
curl -s https://subzero.themba.dev/api/health
```

`ok: true` means every required capability is configured. Optional capabilities
are reported with `"informational": true` and never fail the overall verdict.
When `ok` is false the response lists which `id` failed. To see the
plain-language reason, set `HEALTH_DETAIL_TOKEN` in Vercel and call it again
with that value in `x-health-token`; the detail is deliberately withheld from
anonymous callers.

| Check id               | Required? | Failing means                                                                  |
| ---------------------- | --------- | ------------------------------------------------------------------------------ |
| `supabase-config`      | Yes       | `NEXT_PUBLIC_SUPABASE_URL` or `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` is unset  |
| `supabase-reachable`   | Yes       | the Supabase project URL is dead, paused, or wrong                             |
| `breach-source`        | Yes       | neither breach provider answered                                               |
| `token-store`          | No        | `TRACE_TOKEN_KEY` unset: a connected inbox cannot refresh                      |
| `google-inbox-refresh` | No        | `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` unset                              |
| `google-oauth-visible` | No        | `GOOGLE_OAUTH_READY=false` is hiding a broken Google client                    |
| `breach-provider`      | No        | `HIBP_API_KEY` unset (XposedOrNot covers it)                                   |
| `breach-key-accepted`  | No        | `HIBP_API_KEY` refused, 401                                                    |
| `breach-fallback`      | No        | XposedOrNot free tier challenged or unreachable (not probed when HIBP accepts) |
| `account-deletion`     | No        | `SUPABASE_SERVICE_ROLE_KEY` unset: Delete my account unavailable               |
| `shared-rate-limit`    | No        | `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN` unset (local fallback)   |

## Step 1 — a live Supabase project (blocking)

`NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` must point
at a project that exists and resolves. Set `NEXT_PUBLIC_SITE_URL` to the public
HTTPS origin (for example `https://subzero.themba.dev`, no trailing slash) so
canonical metadata, sitemap URLs and `robots.txt` point at the real deployment
instead of localhost. They are build-time public variables: change them in
Vercel (Production and Preview), then redeploy.

If the old project was deleted or paused, create a new one, then:

1. Enable email sign-in (magic link) with a production SMTP sender; keep the
   PKCE `ConfirmationURL` template.
   The branded templates live in `docs/emails/`:
   - `magic-link.html` → Supabase **Magic link** template (existing users)
   - `confirm-signup.html` → Supabase **Confirm sign-up** template (new users)

   Paste the whole file into the template body in Supabase → Authentication →
   Email Templates. Both carry `{{ .Token }}` (the code) **and**
   `{{ .ConfirmationURL }}` (the one-tap link), so either path works and the
   "Enter a code instead" flow has a code to accept. Supabase decides from the
   template alone whether a code exists: a template without `{{ .Token }}`
   sends a link only.

   The header logo is `https://subzero.themba.dev/icon-512.png` (served from the
   app, so it works wherever the app is deployed). If the site moves, update
   that one `src` in each file.

2. Add `https://subzero.themba.dev/auth/callback` (and the preview URLs) to the
   redirect allowlist and set the Site URL.
3. Optional: enable phone auth with an SMS provider.
4. Optional: enable Google OAuth with your own Google Cloud client (below).

Confirm: `curl -s https://subzero.themba.dev/api/auth/providers` returns
providers, not `{"providers":null}`.

## Step 2 — the review table

Run `supabase/migrations/0001_review_history.sql` against that project
(SQL editor or `supabase db push`). Without it `/api/reviews` answers 503 and
the dashboard falls back to per-browser local storage and says so.

Row level security restricts every row to its own `user_id`; the app never needs
a service-role key for reviews.

## Step 3 — provider token refresh

1. Create a **Web application** OAuth client in Google Cloud. Authorized
   redirect URI: `https://<project>.supabase.co/auth/v1/callback`.
2. Set `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`.
3. Generate `TRACE_TOKEN_KEY`: 32 random bytes, base64url. Per environment, never
   reused between environments.
   `node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"`
4. Redeploy.

`TRACE_TOKEN_KEY` is already set in Production on Vercel (added 2026-12-29).

## Step 4 — account deletion

`SUPABASE_SERVICE_ROLE_KEY` is server-only and used only by
`DELETE /api/account` to delete the caller's own auth user. If it is unset,
Delete my account answers "not available" rather than failing opaquely. Both
account export and deletion require a verified email or phone and reject
unverified sessions with 401. Deletion and server sign-out also best-effort
revoke the connected Google refresh grant. If the review table is missing,
`GET /api/account` answers 503 rather than a generic 500.

## Step 5 — scan behaviour

- `/api/discovery` is limited to 6 scans per identity per hour. Set
  `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` to enforce this across
  serverless instances; otherwise it falls back to a process-local counter.
- Set `ERROR_ALERT_WEBHOOK_URL` (HTTPS) to forward structured failed-event JSON
  (no emails, tokens, or request bodies) to your alerting sink.
- Set `NEXT_PUBLIC_CONTACT_EMAIL` so `/privacy` displays a contact address for
  data access, correction, or erasure requests.
- A connected inbox refreshes from the sealed refresh token when Supabase drops
  `provider_token`. A revoked grant shows "Connection ended" and offers Reconnect.
- Breach lookups try Have I Been Pwned when a key works, then the free
  XposedOrNot source. A refused HIBP key (401/403) is remembered for 10 minutes
  so scans stop paying a wasted round trip, while a corrected key is picked up
  without a redeploy. A 429 stays retryable.
- XposedOrNot's free tier is per IP, not per key: **2/second, 25/hour, 100/day**
  for `check-email`. A serverless deployment shares one IP across every scan and
  its health probe, so a 429 or Cloudflare challenge starts a 10-minute cooldown
  (`src/lib/xon-backoff.ts`) during which scans fail fast instead of spending
  more of the same budget. The `/api/health` fallback probe is cached 15 minutes
  (not 60s) for the same reason and pushes to 30 minutes after a 429. If you see
  `breach-fallback` failing repeatedly while `breach-source` is ok, the hourly
  cap is the likely cause; a paid xonAPI+ key or an HIBP key removes it.

## Local checks before deploying

```
pnpm typecheck && pnpm lint && pnpm format:check && pnpm test && pnpm test:e2e
```

All pass on `themes` at the time of writing.
