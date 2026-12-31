# Trace

**Trace** is a privacy-aware personal digital-footprint explorer. It helps a signed-in user gather evidence about **possible** online accounts and known data breaches tied to their own verified identity, organize review decisions, and export or delete the data Trace holds.

When external providers are not configured, Trace runs as a clearly labelled interactive demo at `/dashboard?demo=1` with sample data.

**Built with:** Next.js 16, React 19, TypeScript, Supabase (`@supabase/ssr`, `@supabase/supabase-js`), Vercel Analytics, GSAP, Three.js, and `libphonenumber-js`.

[View source](https://github.com/thembaxx/subzero) · [Run locally](#run) · [Production runbook](docs/RUNBOOK.md)

---

## What the app actually does

### 1. Identity & access

- **Supabase authentication** with email magic link/confirmation, optional SMS OTP (international numbers via a searchable country-code selector), and optional Google OAuth.
- `/api/auth/providers` reads enabled sign-in methods directly from Supabase so unavailable options stay hidden. Setting `GOOGLE_OAUTH_READY=false` hides Google even if Supabase marks it enabled.
- All authenticated routes (`/dashboard`, `/api/discovery`, `/api/reviews`, `/api/account`) independently verify the Supabase user and confirmed email/phone on the server.
- `src/proxy.ts` refreshes session cookies across `/dashboard`, `/api/discovery`, `/api/reviews`, and `/api/account`.
- Signing out calls `POST /api/auth/logout` while the session is still valid, revoking the connected Google grant and expiring the `httpOnly` `trace-gtoken` cookie server-side.

### 2. Footprint discovery (read-only evidence)

Trace accepts **no target email or phone number** from request payloads—lookups always use the identity from the verified server session.

- **Connected Gmail inbox (`gmail.readonly`, opt-in):**
  - Requires separate user consent after explaining the permission scope.
  - Verifies the connected inbox matches the user’s confirmed email before reading anything.
  - Searches up to **24** recent non-spam/non-trash messages matching welcome/registration/verify/verification/signup subjects and fetches **`From` header metadata only** in batches of 4 (never message bodies).
  - Extracts sender domains and deduplicates them as _possible_ accounts.
  - Seals the Google refresh token with **AES-256-GCM** (bound to the user ID as AAD) inside an `httpOnly` cookie (`trace-gtoken`) under `TRACE_TOKEN_KEY`, refreshing the access token server-side when Supabase drops `provider_token`. Revoked grants show as ended with a Reconnect option.
- **Known breach lookups (Have I Been Pwned, with a free XposedOrNot fallback):**
  - Queries HIBP v3 for the verified email address only (phone breach lookup is not supported).
  - When `HIBP_API_KEY` is unset, refused, or HIBP is unreachable, the verified email address is sent to **XposedOrNot** (`api.xposedornot.com`) instead, and the dashboard labels the source that actually answered.
  - Returns historical breach titles, dates, and exposed data classes.
  - Distinguishes configuration faults (refused/expired `401` key or `403` plan), rate limits (`429`), and clean (`404`) responses explicitly.
- **Browser-local CSV import:**
  - Parses `url`, `website`, `login_uri`, `login uri`, and `login_url` columns (such as password-manager exports) entirely in the browser.
  - Keeps only validated website domains; discards usernames, passwords, notes, and URL credentials.
  - Capped at **2 MB / 1,000 rows** and never uploaded to the server.
- **Interactive demo (`/dashboard?demo=1`):**
  - Uses sample accounts and exposures only. Never performs real personal lookups.

### 3. Review workflow, storage & account lifecycle

- **Account reviews:** mark discovered or imported domains as `confirmed`, `not-mine`, or `unsure`, with a next step (`keep`, `secure`, `close`, `investigate`) and a bounded note.
- **Server-side persistence:** saved reviews are stored in `public.account_reviews` in Supabase (`supabase/migrations/0001_review_history.sql`), protected by row level security (`auth.uid() = user_id`). If that table is unavailable, the dashboard falls back to per-identity browser `localStorage` and says so.
- **Raw scan results** are not persisted in a database—they stay in memory for the current visit.
- **Export:**
  - **Report export** downloads the current dashboard footprint and reviews as a local JSON file.
  - **Export my data** (`GET /api/account`) downloads the account identity metadata and server-stored reviews Trace holds.
- **Account deletion (`DELETE /api/account`):**
  - Requires a verified email or phone and is available when `SUPABASE_SERVICE_ROLE_KEY` is configured (server-only). Deletes the caller's own Supabase auth user (cascading to `public.account_reviews`), revokes any connected Google grant, and clears the `trace-gtoken` cookie with matching attributes.
- **Local review merge:** if reviews were saved to browser `localStorage` while the server table was unavailable and the table later comes back, the dashboard offers a one-time merge into the account instead of hiding the browser copy.

### 4. Operational hardening

- **Rate limiting:** `POST /api/discovery` allows **6 scans per identity per hour** using `SharedFixedWindowLimiter` (Upstash Redis REST `/pipeline` when configured, with automatic fallback to an in-memory fixed-window limiter).
- **Health check (`GET /api/health`):** reports public `ok` flags plus an `informational` marker for optional capabilities (Google inbox refresh, Google OAuth visibility, `TRACE_TOKEN_KEY`, HIBP key presence/acceptance, `breach-fallback`, `SUPABASE_SERVICE_ROLE_KEY`, `shared-rate-limit`). Only required checks (Supabase reachability/configuration and `breach-source`) decide the overall `ok` verdict. Upstream probes are cached briefly, coalesced in-process, and the endpoint is rate limited per client address. Plain-language failure details are returned only when `x-health-token` matches `HEALTH_DETAIL_TOKEN` (timing-safe comparison).
- **Structured logging & alerting:** `src/lib/log.ts` writes single-line JSON events without emails, tokens, or request bodies. Failed events can optionally be forwarded non-blockingly to `ERROR_ALERT_WEBHOOK_URL` (HTTPS).
- **Security headers & CSP:** configured in `next.config.ts` (`X-Content-Type-Options`, `X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy`, `HSTS`, `Content-Security-Policy`, and `no-store, private` on `/api/*` and `/dashboard`).
- **Analytics:** includes `@vercel/analytics` for aggregate page-view metrics; no advertising scripts.
- **PWA & accessibility:** includes a web app manifest, standard/maskable icons, install button, and service worker caching only `/offline.html` and public icons (never dashboard, auth, or API responses). Respects `prefers-reduced-motion` (the decorative Three.js sculpture only loads on wide viewports that have not asked for reduced motion), native dialog focus/Escape handling with in-page confirmation dialogs instead of `window.confirm`, keyboard-navigable country selector, and WebGL-safe Three.js cleanup.

---

## What Trace cannot do

- It **cannot prove an account is currently active**—welcome emails and historic breaches only show past association.
- It **cannot find every account** registered to an email address. There is no universal directory of email-to-account registrations, and Trace deliberately does **not** probe third-party login, signup, or password-reset forms.
- It **does not** fetch Gmail message bodies, send email, delete third-party accounts, change passwords, or submit data-removal requests on your behalf.
- It **does not** search phone numbers against breach databases.

---

## Run

Requires Node.js 26+ and pnpm 11.25 (see `.nvmrc` and `package.json`; CI runs Node 26).

```sh
pnpm install --frozen-lockfile
pnpm dev
```

Open `http://localhost:3000`, or go straight to `http://localhost:3000/dashboard?demo=1` for the no-credentials demo.

`pnpm dev` and `pnpm build` download missing Satoshi webfonts from Fontshare into ignored local assets (`public/fonts/satoshi-*.woff2`; Fontshare's licence text is kept at `public/fonts/LICENSE.txt`). Browser page loads use self-hosted fonts without contacting Fontshare.

---

## Environment variables

Copy `.env.example` to `.env.local` for local development, or configure them in your hosting environment. Rebuild/redeploy after changing any `NEXT_PUBLIC_*` variable.

| Variable                                              | Required        | Purpose                                                                          |
| ----------------------------------------------------- | --------------- | -------------------------------------------------------------------------------- |
| `NEXT_PUBLIC_SITE_URL`                                | Recommended     | Public HTTPS origin for canonical metadata, sitemap URLs, and `robots.txt`       |
| `NEXT_PUBLIC_SUPABASE_URL`                            | Yes (live auth) | Supabase project URL                                                             |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`                | Yes (live auth) | Supabase public publishable/anon key (never service-role)                        |
| `SUPABASE_SERVICE_ROLE_KEY`                           | Optional        | Server-only key enabling **Delete my account** (`DELETE /api/account`)           |
| `HIBP_API_KEY`                                        | Optional        | Server-only Have I Been Pwned API key for email breach checks                    |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET`           | Optional        | Google OAuth web client for refreshing connected Gmail access tokens             |
| `GOOGLE_OAUTH_READY`                                  | Optional        | Set to `false` to hide Google sign-in while OAuth is being fixed                 |
| `TRACE_TOKEN_KEY`                                     | Optional        | 32-byte base64url key sealing the `httpOnly` `trace-gtoken` cookie               |
| `HEALTH_DETAIL_TOKEN`                                 | Optional        | Secret header value (`x-health-token`) enabling failure details on `/api/health` |
| `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN` | Optional        | Shared serverless rate limiting (falls back to in-memory when unset)             |
| `ERROR_ALERT_WEBHOOK_URL`                             | Optional        | HTTPS webhook receiving structured JSON for `outcome: "failed"` events           |
| `NEXT_PUBLIC_CONTACT_EMAIL`                           | Optional        | Operator contact email shown on `/privacy` for privacy requests                  |

See [docs/RUNBOOK.md](docs/RUNBOOK.md) for the step-by-step production checklist and Supabase setup.

---

## Checks

```sh
pnpm format:check
pnpm typecheck
pnpm lint
pnpm test
pnpm build
```

End-to-end Playwright tests cover the main flows, responsive layouts, theme persistence, ownership gates, CSV import privacy, export, and offline caching:

```sh
pnpm exec playwright install chromium
pnpm test:e2e
```

For an existing system Chromium, set `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH=/usr/bin/chromium`. Browser tests make no live external lookups.

## Deployment

Deploy as a standard server-rendered Next.js app (`pnpm build` && `pnpm start`) with Node.js 26+ and HTTPS. Static export is not supported because identity verification, token refresh, discovery, review storage, and account deletion run on the server.
