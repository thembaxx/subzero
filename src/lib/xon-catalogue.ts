/**
 * XposedOrNot's `/v1/breaches` catalogue, cached in process memory.
 *
 * `check-email` does not return a breach date (the field is always empty) and
 * reports `company.name` as "Unknown" for some breaches. The catalogue has both:
 * one entry per breach with `breachID`, `breachedDate` and `domain`. Joining by
 * breach name gives the exposures a real date and recovers the records that
 * would otherwise be dropped for having no valid domain.
 *
 * The catalogue is 813 rows and changes rarely, so it is fetched at most once
 * per process per day. Its endpoint has its own free allowance (50/hour, 100/day
 * per IP) and shares the 2/second burst limit with check-email, so a failure to
 * load it must never take down the scan: callers fall back to the bare
 * `check-email` fields.
 */

export type CatalogueEntry = {
  breachID?: string;
  breachedDate?: string;
  domain?: string;
};

const CATALOGUE_TTL_MS = 24 * 60 * 60 * 1000;

let cached: { expiresAt: number; entries: Map<string, CatalogueEntry> } | null = null;

function entryMap(value: unknown): Map<string, CatalogueEntry> | null {
  const list = (value as { exposedBreaches?: unknown } | null)?.exposedBreaches;
  if (!Array.isArray(list) || !list.length) return null;
  const map = new Map<string, CatalogueEntry>();
  for (const raw of list) {
    const entry = raw as CatalogueEntry;
    if (typeof entry?.breachID === "string" && entry.breachID) map.set(entry.breachID, entry);
  }
  return map.size ? map : null;
}

/**
 * Returns the catalogue keyed by breach name, or null when it is unavailable.
 * Never throws: a missing catalogue only costs the date and domain fallbacks.
 */
export async function loadXonCatalogue(
  fetcher: typeof fetch = fetch,
  now = Date.now(),
): Promise<Map<string, CatalogueEntry> | null> {
  if (cached && cached.expiresAt > now) return cached.entries;
  try {
    const response = await fetcher("https://api.xposedornot.com/v1/breaches", {
      headers: { "user-agent": "Trace-Digital-Footprint" },
      cache: "no-store",
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) return cached?.entries ?? null;
    const contentType = response.headers.get("content-type") ?? "";
    if (contentType.includes("text/html")) return cached?.entries ?? null;
    const entries = entryMap(await response.json());
    if (!entries) return cached?.entries ?? null;
    cached = { expiresAt: now + CATALOGUE_TTL_MS, entries };
    return entries;
  } catch {
    return cached?.entries ?? null;
  }
}

/** Test seam: clears the cached catalogue so cases stay independent. */
export function forgetXonCatalogue(): void {
  cached = null;
}

/** The date part (YYYY-MM-DD) of an ISO timestamp, or "" when missing. */
export function isoDateOnly(value: string | undefined): string {
  if (!value) return "";
  const match = /^\d{4}-\d{2}-\d{2}/.exec(value.trim());
  return match ? match[0] : "";
}
