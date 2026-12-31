"use client";

import { useEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowRight,
  ArrowUpRight,
  Check,
  ChevronRight,
  CircleAlert,
  CircleHelp,
  Download,
  Fingerprint,
  Grid2X2,
  Inbox,
  Layers,
  LoaderCircle,
  LogOut,
  Plus,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  X,
} from "lucide-react";
import { Logo, TraceMark } from "./Logo";
import { ThemeToggle } from "./ThemeToggle";
import { AccountTable } from "./AccountTable";
import { AccountDetail } from "./AccountDetail";
import {
  createReviewRecord,
  demoScope,
  readReviewHistory,
  reviewStorageKey,
  serializeReviewHistory,
  upsertReview,
  type ReviewRecord,
} from "@/lib/review-history";
import { DashboardSources } from "./DashboardSources";
import { Dialog } from "./Dialog";
import { demoAccounts } from "@/lib/demo";
import { importAccounts } from "@/lib/csv";
import { mergeAccounts } from "@/lib/accounts";
import { getBrowserClient } from "@/lib/supabase/client";
import type { Account, DiscoveryResult, SourceStatus } from "@/lib/types";

// The sign-in dialog (and with it libphonenumber-js + the Supabase browser
// client) is loaded only when someone actually opens it.
const AuthDialog = dynamic(() => import("./AuthDialog").then((mod) => mod.AuthDialog), {
  ssr: false,
});

type View = "overview" | "accounts" | "exposures" | "sources";

type ConfirmDialogState = {
  title: string;
  message: string;
  confirmLabel: string;
  onCancel: () => void;
  onConfirm: () => void | Promise<void>;
};
const navigation = [
  { id: "overview", label: "Overview", icon: Grid2X2 },
  { id: "accounts", label: "Your accounts", icon: Layers },
  { id: "exposures", label: "Data exposures", icon: ShieldCheck },
  { id: "sources", label: "Connections", icon: Inbox },
] as const;
const guides = {
  passwords: {
    title: "Give your passwords a fresh start.",
    text: "Start with any service linked to a known exposure. Visit the service directly, choose a unique password, and save it in a trusted password manager. If you reused that password elsewhere, update those accounts too.",
  },
  unused: {
    title: "Make a little space.",
    text: "See a service you no longer use? Visit it directly, check whether you still have an account, download anything you want to keep, then follow its account-deletion process. Trace does not close accounts for you.",
  },
  security: {
    title: "Add one more layer of you.",
    text: "Open the security settings of the accounts you keep. Turn on two-factor authentication using a passkey, security key, or authenticator app where possible. Store recovery codes somewhere safe.",
  },
  help: {
    title: "A little context goes a long way.",
    text: "Inbox results are clues from welcome or verification emails, not confirmation of an active account. Breach results come from historic public breach records. Imported accounts come from a CSV you own. Trace cannot see every account on the internet, and an empty result does not mean no data exists.",
  },
};

export function Dashboard({
  demo,
  identity,
  breachEnabled,
}: {
  demo: boolean;
  identity: string;
  breachEnabled: boolean;
}) {
  const router = useRouter();
  const fileInput = useRef<HTMLInputElement>(null);
  const [view, setView] = useState<View>("overview");
  const [accounts, setAccounts] = useState<Account[]>(demo ? demoAccounts : []);
  const [sources, setSources] = useState<SourceStatus[]>(
    demo
      ? [
          {
            id: "mailbox",
            name: "Connected inbox",
            status: "complete",
            message: "Sample inbox evidence, for a look around the demo.",
          },
          {
            id: "breach",
            name: "Known breaches",
            status: "complete",
            message: "Sample historic exposures. No personal lookup has been performed.",
          },
        ]
      : [],
  );
  const [reviews, setReviews] = useState<ReviewRecord[]>([]);
  const [historyKey, setHistoryKey] = useState("");
  const [historyError, setHistoryError] = useState("");
  const [historyRaw, setHistoryRaw] = useState<string | null>(null);
  // Local reviews found when the server store starts answering: they must be
  // surfaced so a review saved during a fallback outage is not silently hidden.
  const [pendingLocal, setPendingLocal] = useState<ReviewRecord[]>([]);
  const [pendingLocalKey, setPendingLocalKey] = useState("");
  const [confirmDialog, setConfirmDialog] = useState<ConfirmDialogState | null>(null);
  // True when the server review store answered; false means this browser's
  // localStorage is the store instead (the demo, or a deployment whose database
  // table has not been created yet).
  const [serverStore, setServerStore] = useState(false);
  const reviewed = new Set(
    accounts
      .filter((account) => reviews.some((review) => review.domain === account.domain.toLowerCase()))
      .map((account) => account.id),
  );
  useEffect(() => {
    let active = true;
    setHistoryKey("");
    setReviews([]);
    setHistoryError("");
    setHistoryRaw(null);
    setServerStore(false);
    setPendingLocal([]);
    setPendingLocalKey("");

    // The demo's sample identity is one fixed string, so scope demo history to
    // this browser instead: two visitors on one machine must not share reviews.
    const scope = demo ? demoScope() : identity;

    const loadLocal = () =>
      reviewStorageKey(scope, demo)
        .then((key) => {
          if (!active) return;
          let raw: string | null = null;
          try {
            raw = localStorage.getItem(key);
            setReviews(readReviewHistory(raw));
            setHistoryKey(key);
          } catch {
            setHistoryRaw(raw);
            setHistoryError(
              "Saved reviews could not be loaded. The original is preserved. Export it before clearing this device’s history.",
            );
            setHistoryKey(key);
          }
        })
        .catch(() => {
          if (active)
            setHistoryError(
              "Review storage is unavailable. Export your report to retain your records.",
            );
        });

    if (!demo) {
      void fetch("/api/reviews", { cache: "no-store", credentials: "same-origin" })
        .then(async (response) => {
          if (!active) return;
          if (!response.ok) {
            void loadLocal();
            return;
          }
          let data: { reviews?: unknown };
          try {
            data = (await response.json()) as { reviews?: unknown };
          } catch {
            void loadLocal();
            return;
          }
          if (!active) return;
          const serverReviews = Array.isArray(data.reviews) ? (data.reviews as ReviewRecord[]) : [];
          setReviews(serverReviews);
          setServerStore(true);
          // Reviews saved while the table was missing live only in this
          // browser. Read them now and offer a one-time merge so they are not
          // orphaned behind the server store.
          const key = await reviewStorageKey(scope, demo).catch(() => "");
          if (!key || !active) return;
          let local: ReviewRecord[];
          try {
            local = readReviewHistory(localStorage.getItem(key));
          } catch {
            return;
          }
          const pending = local.filter((record) => {
            const serverRecord = serverReviews.find((item) => item.domain === record.domain);
            return (
              !serverRecord || Date.parse(record.reviewedAt) > Date.parse(serverRecord.reviewedAt)
            );
          });
          if (pending.length) {
            setPendingLocal(pending);
            setPendingLocalKey(key);
          }
        })
        .catch(() => {
          if (active) void loadLocal();
        });
      return () => {
        active = false;
      };
    }
    void loadLocal();
    return () => {
      active = false;
    };
  }, [identity, demo]);
  const [selected, setSelected] = useState<Account | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [auth, setAuth] = useState(false);
  const [guide, setGuide] = useState<keyof typeof guides | null>(null);
  const [connectDialog, setConnectDialog] = useState(false);
  const exposures = accounts.filter((account) => account.exposure);
  const reviewedCount = accounts.filter((account) => reviewed.has(account.id)).length;
  const activeLabel = navigation.find((item) => item.id === view)?.label;

  function askConfirm(options: {
    title: string;
    message: string;
    confirmLabel: string;
  }): Promise<boolean> {
    return new Promise((resolve) => {
      setConfirmDialog({
        ...options,
        onCancel: () => {
          setConfirmDialog(null);
          resolve(false);
        },
        onConfirm: () => {
          setConfirmDialog(null);
          resolve(true);
        },
      });
    });
  }

  async function scan() {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      if (demo) {
        setAccounts((previous) =>
          mergeAccounts([
            ...demoAccounts,
            ...previous.filter((account) => account.sources.includes("import")),
          ]),
        );
        setNotice("Sample data refreshed. No personal lookup was performed.");
      } else {
        const response = await fetch("/api/discovery", {
          method: "POST",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
        });
        const result = (await response.json().catch(() => null)) as
          | (DiscoveryResult & { error?: string })
          | null;
        if (!response.ok)
          throw new Error(result?.error ?? "The scan could not be completed. Please try again.");
        if (!result || !Array.isArray(result.accounts) || !Array.isArray(result.sources))
          throw new Error("The scan returned an unexpected response. Please try again.");
        // Keep what an earlier scan already found: a rescan that returns fewer
        // results (an expired inbox, a rate-limited breach provider) must not
        // silently delete accounts the user was looking at.
        setAccounts((previous) => mergeAccounts([...result.accounts, ...previous]));
        setSources(result.sources);
        const complete = result.sources.filter((source) => source.status === "complete").length;
        const failed = result.sources.filter((source) => source.status === "error");
        const incomplete = result.sources.filter(
          (source) => source.status === "error" || source.status === "expired",
        ).length;
        // When a source failed, say so with its own words rather than "no sources
        // could be checked": an empty table from a failed lookup reads as "nothing
        // found", which is the wrong conclusion to invite.
        if (failed.length) {
          setError(
            `${failed[0].name}: ${failed[0].message}${
              complete ? ` Checked ${complete} other ${complete === 1 ? "source" : "sources"}.` : ""
            }`,
          );
        } else {
          setNotice(
            complete
              ? `Checked ${complete} connected ${complete === 1 ? "source" : "sources"}.${
                  incomplete
                    ? ` ${incomplete} ${incomplete === 1 ? "source" : "sources"} could not be checked; earlier results are kept.`
                    : " Review each source for coverage and any limits."
                }`
              : "No sources could be checked. Open Connections to see what’s needed.",
          );
        }
      }
    } catch (scanError) {
      setError(
        scanError instanceof Error
          ? scanError.message
          : "We couldn’t reach your sources. Please try again.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function importFile(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    setError("");
    setNotice("");
    try {
      if (file.size > 2_000_000) throw new Error("Choose a CSV smaller than 2 MB.");
      const imported = importAccounts(await file.text());
      setAccounts((previous) => mergeAccounts([...previous, ...imported]));
      setNotice(
        `Imported ${imported.length} website ${imported.length === 1 ? "domain" : "domains"}. Your file stayed in this browser; passwords and other fields were discarded.`,
      );
    } catch (importError) {
      setError(importError instanceof Error ? importError.message : "That CSV could not be read.");
    } finally {
      event.target.value = "";
    }
  }

  async function connectGoogle() {
    if (demo) {
      setConnectDialog(false);
      setAuth(true);
      return;
    }
    const client = getBrowserClient();
    if (!client) {
      setError("Google sign-in is not configured for this deployment.");
      setConnectDialog(false);
      return;
    }
    setBusy(true);
    setError("");
    try {
      const { error: oauthError } = await client.auth.signInWithOAuth({
        provider: "google",
        options: {
          redirectTo: `${window.location.origin}/auth/callback`,
          scopes: "https://www.googleapis.com/auth/gmail.readonly",
          queryParams: { access_type: "offline", prompt: "consent" },
        },
      });
      if (oauthError) throw oauthError;
    } catch {
      setError("Google could not be connected. Please try again.");
      setBusy(false);
      setConnectDialog(false);
    }
  }

  function saveDownload(filename: string, contents: string) {
    const url = URL.createObjectURL(new Blob([contents], { type: "application/json" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    // Some browsers cancel a download if the object URL is revoked synchronously.
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function download() {
    const report = {
      name: "Trace footprint report",
      demo,
      exportedAt: new Date().toISOString(),
      accounts: accounts.map((account) => ({ ...account, reviewed: reviewed.has(account.id) })),
      sources,
      reviews,
      unreadableReviewHistory: historyRaw,
    };
    saveDownload("trace-footprint.json", JSON.stringify(report, null, 2));
    setNotice("Your report was downloaded to this device.");
  }

  async function signOut() {
    if (!demo) {
      // Call the server logout while the session and sealed cookie still exist:
      // the server needs the user id to decrypt and revoke the Google grant.
      await fetch("/api/auth/logout", { method: "POST", credentials: "same-origin" }).catch(
        () => undefined,
      );
      const result = await getBrowserClient()?.auth.signOut();
      if (result?.error) {
        setError("Sign-out couldn’t be completed. Please try again.");
        return;
      }
    }
    setAccounts([]);
    setReviews([]);
    router.push("/");
    router.refresh();
  }

  async function downloadAccountData() {
    setError("");
    setNotice("");
    try {
      const response = await fetch("/api/account", { credentials: "same-origin" });
      const data: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        const errorBody = (data ?? {}) as { error?: string };
        throw new Error(errorBody.error ?? "Your data could not be exported.");
      }
      if (!data || typeof data !== "object")
        throw new Error("The account export returned an unexpected response.");
      saveDownload("trace-account-export.json", JSON.stringify(data, null, 2));
      setNotice("A copy of your account data was downloaded to this device.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Your data could not be exported.");
    }
  }

  async function deleteAccount() {
    setError("");
    setNotice("");
    if (
      !(await askConfirm({
        title: "Delete your Trace account?",
        message:
          "Delete your Trace account and all your saved reviews? This cannot be undone. Export your data first if you want a copy.",
        confirmLabel: "Continue",
      }))
    )
      return;
    if (
      !(await askConfirm({
        title: "This is permanent.",
        message:
          "Your account, your saved reviews and your connections are removed. Delete anyway?",
        confirmLabel: "Delete my account",
      }))
    )
      return;
    try {
      const response = await fetch("/api/account", {
        method: "DELETE",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confirm: "delete" }),
      });
      const data = (await response.json().catch(() => ({}))) as { error?: string };
      if (!response.ok) throw new Error(data.error ?? "Your account could not be deleted.");
      // The server cascades the database rows; the browser copy written by the
      // local fallback is ours to remove. Erasure means erasure.
      try {
        const localKey = await reviewStorageKey(identity, false).catch(() => null);
        if (localKey) localStorage.removeItem(localKey);
      } catch {
        // Storage blocked or unavailable: nothing was written there to clear.
      }
      setNotice("Your account was deleted.");
      setAccounts([]);
      setReviews([]);
      router.push("/");
      router.refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Your account could not be deleted.");
    }
  }

  async function clearResults() {
    if (demo || !accounts.length) return;
    if (
      !(await askConfirm({
        title: "Clear scan results?",
        message:
          "Remove discovered and imported accounts from this visit? Saved reviews stay with your account.",
        confirmLabel: "Clear results",
      }))
    )
      return;
    setAccounts([]);
    setSources([]);
    setSelected(null);
    setError("");
    setNotice("Scan results were cleared from this visit. Saved reviews are unchanged.");
  }

  async function clearLocalReviews() {
    if (!historyKey) return;
    if (
      !(await askConfirm({
        title: "Clear device reviews?",
        message:
          "Clear review history for this account on this browser? Export your report first to keep a copy.",
        confirmLabel: "Clear device reviews",
      }))
    )
      return;
    try {
      localStorage.removeItem(historyKey);
      setReviews([]);
      setHistoryRaw(null);
      setHistoryError("");
      setNotice("This account’s review history was cleared from this browser.");
    } catch {
      setHistoryError(
        "Review history could not be cleared. Try your browser’s site-data settings.",
      );
    }
  }

  async function clearServerReviews() {
    if (
      !(await askConfirm({
        title: "Clear saved reviews?",
        message: "Clear all your saved reviews for this account?",
        confirmLabel: "Clear saved reviews",
      }))
    )
      return;
    try {
      const response = await fetch("/api/reviews", {
        method: "DELETE",
        credentials: "same-origin",
      });
      const data = (await response.json().catch(() => ({}))) as { error?: string };
      if (!response.ok) throw new Error(data.error ?? "Reviews could not be cleared.");
      setReviews([]);
      setNotice("Your saved reviews were cleared.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Reviews could not be cleared.");
    }
  }

  async function mergeLocalReviews() {
    if (!pendingLocal.length || !pendingLocalKey) return;
    setBusy(true);
    setError("");
    setNotice("");
    let latest = reviews;
    let remaining = pendingLocal;
    try {
      for (let index = 0; index < pendingLocal.length; index += 1) {
        const record = pendingLocal[index];
        const response = await fetch("/api/reviews", {
          method: "PUT",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            domain: record.domain,
            decision: record.decision,
            nextStep: record.nextStep,
            note: record.note,
          }),
        });
        const data = (await response.json().catch(() => ({}))) as {
          reviews?: ReviewRecord[];
          error?: string;
        };
        if (!response.ok) {
          remaining = pendingLocal.slice(index);
          throw new Error(
            data.error ??
              "Some local reviews could not be merged. The browser copy was kept; try again shortly.",
          );
        }
        latest = Array.isArray(data.reviews) ? data.reviews : latest;
      }
      remaining = [];
      try {
        localStorage.removeItem(pendingLocalKey);
      } catch {
        // The reviews are safely on the server; a blocked storage clear is harmless.
      }
      setReviews(latest);
      setNotice(
        `Merged ${pendingLocal.length} local ${pendingLocal.length === 1 ? "review" : "reviews"} into your account.`,
      );
    } catch (cause) {
      setReviews(latest);
      setError(
        cause instanceof Error
          ? cause.message
          : "Local reviews could not be merged. The browser copy was kept.",
      );
    } finally {
      setPendingLocal(remaining);
      if (!remaining.length) setPendingLocalKey("");
      setBusy(false);
    }
  }

  async function discardLocalReviews() {
    if (!pendingLocalKey) return;
    if (
      !(await askConfirm({
        title: "Discard browser copy?",
        message: `Discard ${pendingLocal.length} review${pendingLocal.length === 1 ? "" : "s"} saved only in this browser? They are not in your account.`,
        confirmLabel: "Discard browser copy",
      }))
    )
      return;
    try {
      localStorage.removeItem(pendingLocalKey);
    } catch {
      // Storage blocked: clearing the in-memory list still hides nothing new.
    }
    setPendingLocal([]);
    setPendingLocalKey("");
    setNotice("The browser copy of those reviews was discarded.");
  }

  function navItems() {
    return navigation.map((item) => (
      <button
        key={item.id}
        className={`app-nav-item${view === item.id ? " active" : ""}`}
        aria-current={view === item.id ? "page" : undefined}
        onClick={() => setView(item.id)}
      >
        <item.icon size={18} strokeWidth={1.65} />
        <span>{item.label}</span>
        {item.id === "exposures" && exposures.length > 0 && (
          <span className="nav-count">{exposures.length}</span>
        )}
      </button>
    ));
  }

  return (
    <div className="dashboard-shell">
      <a className="skip-link" href="#dashboard-content">
        Skip to dashboard
      </a>
      <aside className="app-sidebar">
        <Logo />
        <span className="sidebar-caption">Your little corner of clarity</span>
        <nav aria-label="Dashboard">{navItems()}</nav>
        <div className="sidebar-note">
          <TraceMark />
          <strong>A little less scattered.</strong>
          <p>A little more in your hands.</p>
          <Link href="/privacy">
            Private by nature
            <ArrowUpRight size={13} />
          </Link>
        </div>
        <button className="sidebar-exit" onClick={() => void signOut()}>
          <LogOut size={17} />
          {demo ? "Leave the demo" : "Sign out"}
        </button>
        {!demo && (
          <div className="sidebar-account">
            <button className="text-button" onClick={() => void downloadAccountData()}>
              Export my data
            </button>
            <button className="text-button danger-text" onClick={() => void deleteAccount()}>
              Delete my account
            </button>
          </div>
        )}
        <div className="sidebar-bottom">
          <span className="small-dot" />
          Only you can trace you.
        </div>
      </aside>
      <div className="app-main">
        <header className="app-topbar">
          <div className="mobile-app-logo">
            <Logo />
          </div>
          <div className="app-breadcrumb">
            Your space
            <ChevronRight size={13} />
            <span>{activeLabel}</span>
          </div>
          <div className="app-topbar-actions">
            <button
              className="icon-button"
              aria-label="Help with your footprint"
              onClick={() => setGuide("help")}
            >
              <CircleHelp size={18} />
            </button>
            <ThemeToggle />
            <div className="profile-chip">
              <span>{demo ? "a" : identity.charAt(0).toUpperCase()}</span>
              <div>
                <strong>{demo ? "A look around" : "Your personal space"}</strong>
                <small>{identity}</small>
              </div>
            </div>
            <button
              className="icon-button mobile-signout"
              aria-label={demo ? "Leave demo" : "Sign out"}
              onClick={() => void signOut()}
            >
              <LogOut size={18} />
            </button>
          </div>
        </header>
        <nav className="mobile-app-nav" aria-label="Mobile dashboard">
          {navItems()}
        </nav>
        <main className="app-content" id="dashboard-content" tabIndex={-1}>
          {demo && (
            <div className="demo-banner">
              <span>
                <Sparkles size={16} />
                <strong>A little preview.</strong> You’re exploring sample accounts and exposures.
              </span>
              <button onClick={() => setAuth(true)}>
                Make it yours
                <ArrowUpRight size={14} />
              </button>
            </div>
          )}
          <div className="dashboard-heading">
            <div>
              <span className="eyebrow">Your digital footprint</span>
              <h1>
                {view === "overview"
                  ? "A clearer picture of you."
                  : view === "accounts"
                    ? "All your little corners."
                    : view === "exposures"
                      ? "A little knowledge helps."
                      : "Your sources. Your choice."}
              </h1>
              <p>
                {view === "overview"
                  ? "Your digital life, a little less scattered."
                  : view === "accounts"
                    ? "Discover, review, and make room for what matters."
                    : view === "exposures"
                      ? "Understand the evidence, then take your next step."
                      : "Bring the pieces together, on your terms."}
              </p>
            </div>
            <div className="dashboard-heading-actions">
              {!demo && accounts.length > 0 && (
                <button
                  className="button button-outline"
                  onClick={() => void clearResults()}
                  disabled={busy}
                >
                  Clear results
                </button>
              )}
              {accounts.length > 0 && (
                <button className="button button-outline export-button" onClick={download}>
                  <Download size={16} />
                  Export report
                </button>
              )}
              <button className="button button-dark" onClick={() => void scan()} disabled={busy}>
                {busy ? <LoaderCircle className="spin" size={16} /> : <RefreshCw size={15} />}
                {busy ? "Checking sources…" : demo ? "Refresh demo" : "Run a scan"}
              </button>
            </div>
          </div>
          {historyError && (
            <p role="alert" className="app-notice notice-error">
              {historyError}
            </p>
          )}
          {historyKey && !serverStore && (
            <p className="app-notice">
              Reviews are saved only on this browser for this {demo ? "demo" : "account"}. Export
              the footprint report to keep a copy.{" "}
              <button className="button button-outline" onClick={() => void clearLocalReviews()}>
                Clear device reviews
              </button>
            </p>
          )}
          {serverStore && pendingLocal.length > 0 && (
            <p className="app-notice">
              {pendingLocal.length} {pendingLocal.length === 1 ? "review was" : "reviews were"}{" "}
              saved on this browser and {pendingLocal.length === 1 ? "is" : "are"} not in your
              account yet.{" "}
              <button
                className="button button-outline"
                onClick={() => void mergeLocalReviews()}
                disabled={busy}
              >
                Merge into account
              </button>{" "}
              <button className="text-button" onClick={() => void discardLocalReviews()}>
                Discard browser copy
              </button>
            </p>
          )}
          {serverStore && (
            <p className="app-notice">
              Reviews are saved to your account and follow you to another device.{" "}
              <button className="button button-outline" onClick={() => void clearServerReviews()}>
                Clear saved reviews
              </button>
            </p>
          )}
          {(notice || error) && (
            <div
              className={`app-notice ${error ? "notice-error" : ""}`}
              role={error ? "alert" : "status"}
            >
              {error ? <CircleAlert size={17} /> : <Check size={17} />}
              <span>{error || notice}</span>
              <button
                className="icon-button"
                aria-label="Dismiss notification"
                onClick={() => {
                  setNotice("");
                  setError("");
                }}
              >
                <X size={15} />
              </button>
            </div>
          )}
          {view === "overview" && (
            <>
              <div className="stats-grid">
                <div className="stat-card stat-primary">
                  <div className="stat-top">
                    <span>Your digital footprint</span>
                    <Fingerprint size={22} strokeWidth={1.4} />
                  </div>
                  <div className="stat-value">
                    {String(accounts.length).padStart(2, "0")}
                    <span>possible accounts</span>
                  </div>
                  <div className="stat-bottom">
                    <span className="small-dot" />
                    {demo ? "A sample of the bigger picture" : "From the sources you choose"}
                    <ArrowUpRight size={16} />
                  </div>
                </div>
                <button className="stat-card" onClick={() => setView("exposures")}>
                  <div className="stat-top">
                    <span>A little extra attention</span>
                    <ShieldCheck size={22} strokeWidth={1.4} />
                  </div>
                  <div className="stat-value">
                    {String(exposures.length).padStart(2, "0")}
                    <span>known exposures</span>
                  </div>
                  <div className="stat-bottom">
                    <span className="attention-dot" />
                    {exposures.length
                      ? "A good place to start"
                      : "Results depend on source coverage"}
                    <ArrowUpRight size={16} />
                  </div>
                </button>
                <div className="stat-card">
                  <div className="stat-top">
                    <span>One step at a time</span>
                    <Check size={22} strokeWidth={1.4} />
                  </div>
                  <div className="stat-value">
                    {String(reviewedCount).padStart(2, "0")}
                    <span>accounts reviewed</span>
                  </div>
                  <div className="stat-bottom">
                    <div className="review-progress">
                      <span
                        style={{
                          width: `${accounts.length ? (reviewedCount / accounts.length) * 100 : 0}%`,
                        }}
                      />
                    </div>
                    <span>
                      {accounts.length ? Math.round((reviewedCount / accounts.length) * 100) : 0}%
                    </span>
                  </div>
                </div>
              </div>
              <div className="overview-grid">
                <AccountTable
                  accounts={accounts}
                  reviewed={reviewed}
                  onSelect={setSelected}
                  compact
                  onViewAll={() => setView("accounts")}
                />
                <aside className="dashboard-aside">
                  <div className="housekeeping-card">
                    <span className="housekeeping-icon">
                      <Sparkles size={20} strokeWidth={1.5} />
                    </span>
                    <h2>A little housekeeping.</h2>
                    <p>
                      Small steps make a real difference.
                      <br />
                      Here are a few places to start.
                    </p>
                    {(
                      [
                        [
                          "passwords",
                          "Freshen up your passwords",
                          "Make every one a little more unique.",
                        ],
                        [
                          "unused",
                          "Let go of what you don’t use",
                          "A little less clutter feels good.",
                        ],
                        ["security", "Add an extra layer", "Two-factor is twice as reassuring."],
                      ] as const
                    ).map(([key, title, subtitle]) => (
                      <button key={key} className="housekeeping-step" onClick={() => setGuide(key)}>
                        <span>
                          <Check size={12} />
                        </span>
                        <div>
                          <strong>{title}</strong>
                          <small>{subtitle}</small>
                        </div>
                        <ChevronRight size={15} />
                      </button>
                    ))}
                  </div>
                  <div className="connection-card">
                    <span className="connection-dot" />
                    <strong>More dots, more clarity.</strong>
                    <p>Connect an inbox or import your own account list.</p>
                    <button className="text-button" onClick={() => setView("sources")}>
                      Manage connections
                      <ArrowRight size={15} />
                    </button>
                  </div>
                </aside>
              </div>
            </>
          )}
          {(view === "accounts" || view === "exposures") && (
            <AccountTable
              key={view}
              accounts={accounts}
              reviewed={reviewed}
              onSelect={setSelected}
              exposureOnly={view === "exposures"}
            />
          )}
          {view === "sources" && (
            <DashboardSources
              sources={sources}
              onConnect={() => setConnectDialog(true)}
              onImport={() => fileInput.current?.click()}
              breachEnabled={breachEnabled}
              demo={demo}
            />
          )}
          {view !== "sources" && (
            <div className="dashboard-bottom-note">
              <span>
                <ShieldCheck size={15} />
                {serverStore
                  ? "Scan results stay in this visit. Saved reviews are stored with your account and follow you to another device."
                  : "Scan results stay in this visit. Saved reviews remain on this browser until you clear them."}
              </span>
              <button className="text-button" onClick={() => fileInput.current?.click()}>
                <Plus size={14} />
                Import your account list
              </button>
            </div>
          )}
        </main>
        <footer className="app-footer">
          <span>Leave less to wonder.</span>
          <Link href="/privacy">
            Your privacy
            <ArrowUpRight size={12} />
          </Link>
        </footer>
      </div>
      <input
        ref={fileInput}
        type="file"
        accept=".csv,text/csv"
        className="sr-only"
        aria-label="Import account CSV"
        onChange={(event) => void importFile(event)}
      />
      {selected && (
        <AccountDetail
          account={selected}
          key={selected.domain}
          serverStore={serverStore}
          review={reviews.find((review) => review.domain === selected.domain.toLowerCase())}
          onSaveReview={async (input) => {
            if (!serverStore) {
              if (!historyKey || historyError)
                throw new Error(
                  "Review storage is unavailable. Export the report and resolve the storage warning before saving.",
                );
              const next = upsertReview(
                readReviewHistory(localStorage.getItem(historyKey)),
                createReviewRecord(input),
              );
              localStorage.setItem(historyKey, serializeReviewHistory(next));
              setReviews(next);
              setNotice(`${selected.name} review and next step saved on this browser.`);
              setSelected(null);
              return;
            }
            // Server store: the review follows the account to another device.
            const response = await fetch("/api/reviews", {
              method: "PUT",
              credentials: "same-origin",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(input),
            });
            const data = (await response.json().catch(() => ({}))) as {
              reviews?: ReviewRecord[];
              error?: string;
            };
            if (!response.ok) throw new Error(data.error ?? "That review could not be saved.");
            setReviews(Array.isArray(data.reviews) ? data.reviews : []);
            setNotice(`${selected.name} review and next step saved to your account.`);
            setSelected(null);
          }}
          onClose={() => setSelected(null)}
        />
      )}
      {guide && (
        <Dialog label={guides[guide].title} onClose={() => setGuide(null)} className="guide-dialog">
          <span className="guide-icon">
            <Sparkles size={28} />
          </span>
          <h2>{guides[guide].title}</h2>
          <p>{guides[guide].text}</p>
          <button className="button button-primary" onClick={() => setGuide(null)}>
            A little clearer
            <Check size={16} />
          </button>
        </Dialog>
      )}
      {connectDialog && (
        <Dialog
          label="Connect your Google inbox"
          onClose={() => setConnectDialog(false)}
          className="guide-dialog"
        >
          <span className="guide-icon">
            <Inbox size={28} />
          </span>
          <h2>A connection you choose.</h2>
          <p>
            Google will ask for read-only mailbox permission. Trace uses it to read sender metadata
            from up to 24 matching welcome or verification emails. It does not fetch message bodies,
            send emails, or delete anything.
          </p>
          <p>
            The inbox must match your verified email. You can revoke access any time in your Google
            Account permissions. Reconnect when the access token expires.
          </p>
          <button
            className="button button-primary"
            disabled={busy}
            onClick={() => void connectGoogle()}
          >
            {busy ? (
              <LoaderCircle className="spin" size={16} />
            ) : (
              <>
                {demo ? "Start with verified sign-in" : "Continue to Google"}
                <ArrowUpRight size={16} />
              </>
            )}
          </button>
        </Dialog>
      )}
      {confirmDialog && (
        <Dialog
          label={confirmDialog.title}
          onClose={confirmDialog.onCancel}
          className="guide-dialog confirm-dialog"
        >
          <span className="guide-icon">
            <CircleAlert size={26} />
          </span>
          <h2>{confirmDialog.title}</h2>
          <p>{confirmDialog.message}</p>
          <div className="confirm-actions">
            <button className="button button-outline" onClick={confirmDialog.onCancel}>
              Cancel
            </button>
            <button
              className="button button-primary"
              onClick={() => void confirmDialog.onConfirm()}
            >
              {confirmDialog.confirmLabel}
            </button>
          </div>
        </Dialog>
      )}
      {auth && <AuthDialog onClose={() => setAuth(false)} />}
    </div>
  );
}
