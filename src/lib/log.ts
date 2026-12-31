// No `server-only`: the logger writes one JSON line to the console and holds no
// secret, and dropping the guard keeps routes that import it unit-testable.
// Never import this into a client component: it would ship the log format and
// encourage passing user data to the browser console.

/**
 * Structured server logging for the operator. Emits one JSON object per line so
 * error trackers and log drains can index it.
 *
 * Never pass credentials, tokens, email addresses, or request bodies here: a
 * scan failure is recorded by source id, outcome and error class, which is what
 * an operator needs to tell a provider outage from a bad key, and nothing that
 * identifies the person.
 */

export type LogOutcome = "ok" | "failed" | "refused" | "unavailable" | "expired" | "skipped";

export type LogEvent = {
  /** Stable name, e.g. "discovery.source_failed". Never user-supplied. */
  event: string;
  /** Who or what it relates to, already opaque (a user id, a source id). */
  subject?: string;
  outcome?: LogOutcome;
  code?: string;
  durationMs?: number;
  detail?: string;
};

/**
 * Map a discovery source state to a log outcome without collapsing distinct
 * states (not-connected, expired) into "refused".
 */
export function discoverySourceOutcome(
  status: "complete" | "not-connected" | "expired" | "unavailable" | "error",
): LogOutcome {
  if (status === "complete") return "ok";
  if (status === "error") return "failed";
  if (status === "unavailable") return "unavailable";
  if (status === "expired") return "expired";
  return "skipped";
}

/** Error classes carry no user data; only the class name and a short code go out. */
function errorCode(error: unknown): string {
  if (error && typeof error === "object") {
    const record = error as Record<string, unknown>;
    if (typeof record.code === "string" && /^[a-z0-9_.-]{1,64}$/i.test(record.code)) {
      return record.code;
    }
    if (error instanceof Error && error.name) return error.name.slice(0, 64);
  }
  return "unknown";
}

export function logEvent(entry: LogEvent): void {
  const payload: Record<string, unknown> = {
    at: new Date().toISOString(),
    ...entry,
  };
  if (entry.detail) payload.detail = entry.detail.slice(0, 200);
  const line = JSON.stringify(payload);
  if (entry.outcome === "failed") {
    console.error(line);
    forwardErrorAlert(line);
  } else {
    console.info(line);
  }
}

/**
 * Optional server-only webhook sink for failed events (Slack/Discord/PagerDuty
 * bridge/generic log collector). Best-effort and non-blocking so an alerting
 * outage never affects user requests.
 */
function forwardErrorAlert(serializedPayload: string): void {
  const webhookUrl = process.env.ERROR_ALERT_WEBHOOK_URL?.trim();
  if (!webhookUrl) return;
  try {
    const parsed = new URL(webhookUrl);
    if (parsed.protocol !== "https:") return;
  } catch {
    return;
  }
  void fetch(webhookUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: serializedPayload,
    cache: "no-store",
    signal: AbortSignal.timeout(3000),
  }).catch(() => {
    // Deliberately swallowed: console.error already recorded the event.
  });
}

export function logError(event: string, subject: string | undefined, error: unknown): void {
  logEvent({
    event,
    subject,
    outcome: "failed",
    code: errorCode(error),
  });
}
