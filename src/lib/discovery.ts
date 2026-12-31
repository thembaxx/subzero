import { describeDomain, mergeAccounts, validDomain } from "./accounts";
import type { GoogleConnectionState } from "./google-token";
import { isXonCoolingDown, noteXonRateLimited } from "./xon-backoff";
import { isoDateOnly, loadXonCatalogue } from "./xon-catalogue";
import type { Account, BreachProvider, DiscoveryResult, SourceStatus } from "./types";

type Fetcher = typeof fetch;

class ProviderError extends Error {}

/** Provider payloads are untrusted: keep only bounded strings, never objects. */
function cleanStrings(value: unknown, maxItems = 50, maxLength = 120): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is string => typeof item === "string")
    .map((item) => item.trim().slice(0, maxLength))
    .filter(Boolean)
    .slice(0, maxItems);
}

function cleanText(value: unknown, maxLength = 200): string {
  return typeof value === "string" ? value.trim().slice(0, maxLength) : "";
}

/**
 * A refused HIBP key (401/403) is a configuration fault, not a transient outage.
 * Retrying it on every scan wastes a provider round trip and leaves a wasted
 * 401 in the ledger. Remember the refusal per key for a short window: long
 * enough that scans stop paying it, short enough that a corrected key starts
 * working without a redeploy.
 */
const HIBP_REFUSAL_TTL_MS = 10 * 60 * 1000;
let refusedHibpKey: { key: string; until: number } | null = null;

export function hibpKeyRecentlyRefused(key: string, now = Date.now()): boolean {
  return refusedHibpKey !== null && refusedHibpKey.key === key && refusedHibpKey.until > now;
}

function noteHibpRefusal(key: string, now = Date.now()): void {
  refusedHibpKey = { key, until: now + HIBP_REFUSAL_TTL_MS };
}

/** Test seam: clears the module-level refusal so cases stay independent. */
export function forgetHibpRefusal(): void {
  refusedHibpKey = null;
}

async function providerGet(url: string, headers: Record<string, string>, fetcher: Fetcher) {
  return fetcher(url, { headers, cache: "no-store", signal: AbortSignal.timeout(10_000) });
}

export async function scanMailbox(
  email: string,
  token: string,
  fetcher: Fetcher = fetch,
): Promise<Account[]> {
  const headers = { Authorization: `Bearer ${token}` };
  const profile = await providerGet(
    "https://gmail.googleapis.com/gmail/v1/users/me/profile",
    headers,
    fetcher,
  );
  if (!profile.ok) throw new ProviderError("Reconnect Google and allow read-only inbox access.");
  const identity: { emailAddress?: string } = await profile.json();
  if (identity.emailAddress?.toLowerCase() !== email.toLowerCase()) {
    throw new ProviderError("The connected inbox must match your verified email address.");
  }
  const query = encodeURIComponent(
    "{subject:welcome subject:registration subject:verify subject:verification subject:signup} -in:spam -in:trash",
  );
  const response = await providerGet(
    `https://gmail.googleapis.com/gmail/v1/users/me/messages?maxResults=24&q=${query}`,
    headers,
    fetcher,
  );
  if (!response.ok)
    throw new ProviderError("Your inbox could not be checked. Reconnect Google and try again.");
  const list: { messages?: { id: string }[] } = await response.json();
  const messages = list.messages?.slice(0, 24) ?? [];
  const accounts: Account[] = [];
  for (let start = 0; start < messages.length; start += 4) {
    const batch = await Promise.all(
      messages.slice(start, start + 4).map(async ({ id }) => {
        const message = await providerGet(
          `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(id)}?format=metadata&metadataHeaders=From`,
          headers,
          fetcher,
        );
        if (!message.ok)
          throw new ProviderError("Some inbox messages could not be checked. Try again.");
        const data: { payload?: { headers?: { name: string; value: string }[] } } =
          await message.json();
        const sender = data.payload?.headers?.find(
          (header) => header.name.toLowerCase() === "from",
        )?.value;
        const domain = sender
          ?.match(/[a-z0-9._%+-]+@([a-z0-9.-]+\.[a-z]{2,})/i)?.[1]
          ?.toLowerCase();
        if (!domain || !validDomain(domain)) return null;
        const brand = describeDomain(domain);
        return {
          id: `mailbox-${brand.domain}`,
          ...brand,
          sources: ["mailbox"],
          evidence:
            "A welcome or verification email suggests a possible account. Confirm it with the service.",
        } satisfies Account;
      }),
    );
    for (const account of batch) if (account) accounts.push(account);
  }
  return mergeAccounts(accounts);
}

export async function scanBreaches(
  email: string,
  apiKey: string,
  fetcher: Fetcher = fetch,
): Promise<Account[]> {
  const response = await providerGet(
    `https://haveibeenpwned.com/api/v3/breachedaccount/${encodeURIComponent(email)}?truncateResponse=false`,
    {
      "hibp-api-key": apiKey,
      "user-agent": "Trace-Digital-Footprint",
    },
    fetcher,
  );
  if (response.status === 404) return [];
  if (response.status === 400) {
    throw new ProviderError(
      "The breach provider rejected this email format. Check the address and try again.",
    );
  }
  // 401 means the deployment's HIBP_API_KEY is wrong or expired. That is a
  // config problem, not "temporarily unavailable", and the operator needs to
  // see it rather than a vague retry-later message.
  if (response.status === 401) {
    noteHibpRefusal(apiKey);
    throw new ProviderError(
      "Breach lookups are not working: this deployment’s Have I Been Pwned key was refused.",
    );
  }
  if (response.status === 403) {
    noteHibpRefusal(apiKey);
    throw new ProviderError(
      "Breach lookups are not working: this deployment’s Have I Been Pwned plan does not include this request.",
    );
  }
  if (response.status === 429)
    throw new ProviderError("The breach provider is busy. Please try again later.");
  if (!response.ok) throw new ProviderError("Breach checks are temporarily unavailable.");
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new ProviderError("The breach provider sent an unexpected response.");
  }
  if (!Array.isArray(payload)) {
    throw new ProviderError("The breach provider sent an unexpected response.");
  }
  return payload
    .filter(
      (breach): breach is Record<string, unknown> =>
        Boolean(breach) &&
        typeof breach === "object" &&
        !Array.isArray(breach) &&
        typeof (breach as Record<string, unknown>).Domain === "string" &&
        validDomain((breach as Record<string, unknown>).Domain as string),
    )
    // Malformed items (missing Domain, wrong element types) must not throw and
    // lose every other breach in the list.
    .map((breach) => {
      const domain = breach.Domain as string;
      const title =
        cleanText(breach.Title) || cleanText(breach.Name) || describeDomain(domain).name;
      const name = cleanText(breach.Name) || title;
      return {
        id: `breach-${name}`,
        ...describeDomain(domain),
        sources: ["breach"] as Account["sources"],
        evidence:
          "Have I Been Pwned reports this verified email in a known breach. This does not confirm an active account.",
        exposure: {
          title: title.slice(0, 200),
          date: isoDateOnly(typeof breach.BreachDate === "string" ? breach.BreachDate : ""),
          dataClasses: cleanStrings(breach.DataClasses),
        },
      };
    });
}

export async function scanBreachesXon(email: string, fetcher: Fetcher = fetch): Promise<Account[]> {
  // A recent 429/challenge means the shared per-IP budget is spent. Failing
  // fast keeps the next scan from spending more of it for the same answer.
  if (isXonCoolingDown()) {
    throw new ProviderError("The free breach provider is busy right now. Try again shortly.");
  }
  const response = await providerGet(
    `https://api.xposedornot.com/v1/check-email/${encodeURIComponent(email)}?details=true`,
    { "user-agent": "Trace-Digital-Footprint" },
    fetcher,
  );
  // The free tier sits behind Cloudflare: a burst answers 429 with an HTML
  // challenge page, never JSON. Treat that as busy, never as "no breaches".
  const contentType = response.headers.get("content-type") ?? "";
  if (response.status === 429 || response.status === 403 || contentType.includes("text/html")) {
    noteXonRateLimited();
    throw new ProviderError("The free breach provider is busy right now. Try again shortly.");
  }
  if (!response.ok) throw new ProviderError("Breach checks are temporarily unavailable.");
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new ProviderError("The free breach provider sent an unexpected response.");
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new ProviderError("The free breach provider sent an unexpected response.");
  }
  const data = payload as {
    status?: string;
    Error?: string;
    breach_details?: {
      name?: string;
      breach_date?: string;
      exposed_data?: string[];
      company?: { name?: string };
    }[];
  };
  // A clean address is HTTP 200 with {"Error":"Not found"}, not a 404.
  if (data.Error === "Not found") return [];
  const details = data.breach_details;
  if (!Array.isArray(details) || !details.length) return [];
  // check-email leaves breach_date empty and returns "Unknown" as the company
  // for some breaches; the catalogue carries the real date and domain.
  const catalogue = await loadXonCatalogue(fetcher);
  const accounts: Account[] = [];
  for (const raw of details) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const breach = raw as {
      name?: unknown;
      breach_date?: unknown;
      exposed_data?: unknown;
      company?: unknown;
    };
    const name = cleanText(breach.name);
    if (!name) continue;
    const entry = catalogue?.get(name);
    const company =
      breach.company && typeof breach.company === "object" && !Array.isArray(breach.company)
        ? (breach.company as { name?: unknown }).name
        : undefined;
    // Prefer the catalogue's domain: check-email reports "Unknown" for some
    // breaches whose catalogue row has the real hostname. Records with no valid
    // domain from either source are skipped, as before — a fabricated domain
    // would render a dead "Visit the service" link.
    const domain =
      catalogueDomain(entry?.domain) ??
      catalogueDomain(typeof company === "string" ? company.toLowerCase() : undefined);
    if (!domain) continue;
    accounts.push({
      id: `breach-${name}`,
      ...describeDomain(domain),
      sources: ["breach"],
      evidence:
        "XposedOrNot reports this verified email in a known breach. This does not confirm an active account.",
      exposure: {
        title: name,
        date:
          isoDateOnly(typeof breach.breach_date === "string" ? breach.breach_date : "") ||
          isoDateOnly(entry?.breachedDate),
        dataClasses: cleanStrings(breach.exposed_data),
      },
    });
  }
  return accounts;
}

/** The catalogue's domain, when it is a real hostname rather than "Unknown". */
function catalogueDomain(value: string | undefined): string | undefined {
  const trimmed = value?.trim().toLowerCase();
  return trimmed && validDomain(trimmed) ? trimmed : undefined;
}

/**
 * Breach chain: Have I Been Pwned when its key works, then the free
 * XposedOrNot API. A broken HIBP key falls through instead of reading as "no
 * breaches", which is what left every scan looking empty when the key was
 * refused.
 */
export async function scanBreachChain(
  email: string,
  hibpKey: string | undefined,
  fetcher: Fetcher = fetch,
  allowXon = true,
): Promise<{ accounts: Account[]; provider: BreachProvider; failed: string[] }> {
  const failed: string[] = [];
  if (hibpKey && hibpKeyRecentlyRefused(hibpKey)) {
    // The key was tried and refused recently: don't spend another request on it,
    // but still attribute the failure if no fallback answers.
    failed.push("Have I Been Pwned is unavailable (the key was refused recently).");
  } else if (hibpKey) {
    try {
      return { accounts: await scanBreaches(email, hibpKey, fetcher), provider: "hibp", failed };
    } catch (error) {
      failed.push(error instanceof ProviderError ? error.message : "Have I Been Pwned failed.");
    }
  }
  if (allowXon) {
    try {
      return {
        accounts: await scanBreachesXon(email, fetcher),
        provider: "xposedornot",
        failed,
      };
    } catch (error) {
      failed.push(
        error instanceof ProviderError ? error.message : "XposedOrNot could not be reached.",
      );
    }
  }
  throw new ProviderError(
    failed.length
      ? `Breach checks failed: ${failed.join(" ")}`
      : "Breach checks are not configured for this deployment.",
  );
}

export async function discoverFootprint({
  email,
  googleToken,
  googleConnectionExpired = false,
  googleConnectionState,
  hibpKey,
  fetcher = fetch,
}: {
  email?: string;
  googleToken?: string | null;
  /** The inbox was connected once and its grant can no longer be used. */
  googleConnectionExpired?: boolean;
  /**
   * Why a connected inbox did not produce a token this time. `expired` means
   * reconnect; `transient` and `unconfigured` mean the connection is still
   * there but could not be refreshed, and must not read as "not connected".
   */
  googleConnectionState?: GoogleConnectionState;
  hibpKey?: string;
  fetcher?: Fetcher;
}): Promise<DiscoveryResult> {
  const sources: SourceStatus[] = [];
  const accounts: Account[] = [];
  let breachProvider: BreachProvider | null = null;
  await Promise.all([
    (async () => {
      if (!email || !googleToken) {
        const state = email
          ? (googleConnectionState ?? (googleConnectionExpired ? "expired" : undefined))
          : undefined;
        sources.push(
          state === "expired"
            ? {
                id: "mailbox",
                name: "Connected inbox",
                status: "expired",
                message: "Your inbox connection has ended. Reconnect Google to check it again.",
              }
            : state === "transient"
              ? {
                  id: "mailbox",
                  name: "Connected inbox",
                  status: "error",
                  message:
                    "Your inbox connection could not be refreshed just now. Your connection is still saved; please try again in a moment.",
                }
              : state === "unconfigured"
                ? {
                    id: "mailbox",
                    name: "Connected inbox",
                    status: "error",
                    message:
                      "Your inbox connection could not be refreshed on this deployment. Reconnect Google, or ask the operator to check Google OAuth and token-store configuration.",
                  }
                : {
                    id: "mailbox",
                    name: "Connected inbox",
                    status: "not-connected",
                    message:
                      "Connect your verified Google inbox to discover possible accounts from up to 24 recent welcome or verification emails.",
                  },
        );
        return;
      }
      try {
        accounts.push(...(await scanMailbox(email, googleToken, fetcher)));
        sources.push({
          id: "mailbox",
          name: "Connected inbox",
          status: "complete",
          message:
            "Checked up to 24 matching welcome or verification emails. Older accounts may not appear.",
        });
      } catch (error) {
        sources.push({
          id: "mailbox",
          name: "Connected inbox",
          status: "error",
          message:
            error instanceof ProviderError
              ? error.message
              : "Your inbox could not be reached. Please try again.",
        });
      }
    })(),
    (async () => {
      if (!email) {
        sources.push({
          id: "breach",
          name: "Breach monitoring",
          status: "unavailable",
          message:
            "Breach discovery currently supports verified email addresses. Phone numbers are not searched.",
        });
        return;
      }
      try {
        const result = await scanBreachChain(email, hibpKey, fetcher);
        breachProvider = result.provider;
        accounts.push(...result.accounts);
        sources.push({
          id: "breach",
          name: "Breach monitoring",
          status: "complete",
          message:
            result.provider === "hibp"
              ? "Checked your verified email against known breaches through Have I Been Pwned. No match does not guarantee no exposure."
              : hibpKey
                ? // The key was configured and refused, or HIBP could not be reached.
                  "Checked your verified email against known breaches through XposedOrNot (free source; Have I Been Pwned was unavailable). No match does not guarantee no exposure."
                : // No key is configured: HIBP was never tried, so do not imply it failed.
                  "Checked your verified email against known breaches through XposedOrNot (free source). No match does not guarantee no exposure.",
        });
      } catch (error) {
        sources.push({
          id: "breach",
          name: "Breach monitoring",
          status: "error",
          message:
            error instanceof ProviderError
              ? error.message
              : "The breach provider could not be reached. Please try again.",
        });
      }
    })(),
  ]);
  return {
    accounts: mergeAccounts(accounts),
    sources: sources.sort((a, b) => a.id.localeCompare(b.id)),
    breachProvider,
    scannedAt: new Date().toISOString(),
  };
}
