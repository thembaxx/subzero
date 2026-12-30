import type { Metadata } from "next";
import Link from "next/link";
import { ArrowLeft, ArrowUpRight } from "lucide-react";
import { Logo } from "@/components/Logo";
import { ThemeToggle } from "@/components/ThemeToggle";

export const metadata: Metadata = { title: "Your privacy" };

export default function Privacy() {
  return (
    <main className="legal-page">
      <header className="legal-header container">
        <Logo />
        <ThemeToggle />
      </header>
      <article className="legal-content">
        <span className="eyebrow">Private. By nature.</span>
        <h1>
          Your identity.
          <br />
          Your eyes only.
        </h1>
        <p>
          Trace helps you understand your own digital footprint. This page explains what the app
          processes, what leaves your browser, and the limits of each connection.
        </p>
        <h2>It starts with ownership.</h2>
        <p>
          Real lookups require an authenticated session with a verified email address or phone
          number. Supabase handles identity verification, sign-in delivery, and session cookies. A
          phone verification does not unlock a lookup of someone else’s email address.
        </p>
        <h2>Connections are your choice.</h2>
        <p>
          Basic Google sign-in verifies identity. Inbox discovery requires a separate Google consent
          for read-only mailbox access. Trace checks that the inbox matches your verified email,
          searches for welcome or verification emails, and requests sender metadata from up to 24
          matching messages. It does not fetch message bodies, send email, or delete messages.
        </p>
        <p>
          Google’s permission covers read access to your mailbox. The app uses that permission only
          for the discovery described above. You can remove access in{" "}
          <a
            href="https://myaccount.google.com/connections"
            target="_blank"
            rel="noopener noreferrer"
          >
            your Google Account connections
          </a>
          . Expired provider tokens require reconnection.
        </p>
        <h2>Breach records tell part of the story.</h2>
        <p>
          To check known breach records, your verified email address is sent to a third-party breach
          provider. Which one answers depends on the deployment and on availability:
        </p>
        <ul>
          <li>
            <strong>Have I Been Pwned</strong> (haveibeenpwned.com) when the deployment has a
            working API key for it.
          </li>
          <li>
            <strong>XposedOrNot</strong> (xposedornot.com), a free source, when no Have I Been Pwned
            key is configured, when the key is refused or expired, or when Have I Been Pwned cannot
            be reached. It receives the same email address and returns known breach records.
          </li>
        </ul>
        <p>
          Results can include affected services, breach dates, and data categories. A historic
          breach does not confirm an active account, and no match does not guarantee your
          information has never been exposed. Phone breach discovery is not supported. Both
          providers process the request under their own privacy policies.
        </p>
        <h2>Your CSV stays close.</h2>
        <p>
          CSV imports are processed in this browser. Trace extracts website domains and discards
          password, username, and note fields. The file is never uploaded. Imported account results
          remain in the current page session and disappear when the page is reloaded.
        </p>
        <h2>A little less to keep.</h2>
        <p>
          This app does not write raw scan results to an application database; discovered accounts
          remain in memory for the current visit. When review storage is configured, explicitly
          saved review decisions (account domain, decision, next step, note, and date) are stored in
          the deployment’s Supabase database protected by row level security so only your verified
          account can read or change them. If server review storage is unavailable, reviews fall
          back to this browser’s local storage, separately for each identity and the demo. Saved
          review notes are not encrypted; avoid passwords or sensitive details and clear them when
          using a shared browser.
        </p>
        <p>
          Signing in uses Supabase session cookies; your theme preference is stored locally. When
          you connect a Google inbox and token refresh is configured, Trace stores the Google
          refresh token encrypted (AES-256-GCM, bound to your user ID) in an <code>httpOnly</code>{" "}
          cookie so browser scripts cannot read it. Signing out or deleting your account clears this
          cookie on the server. The service worker caches only the public offline page and icons,
          never dashboard, authentication, or API responses.
        </p>
        <p>
          You can download a copy of the account data Trace holds with{" "}
          <strong>Export my data</strong> in the dashboard sidebar. When account deletion is enabled
          on the deployment, <strong>Delete my account</strong> removes your Trace account and
          cascades to your saved reviews.
        </p>
        <p>
          External data providers and the hosting service process requests under their own privacy
          policies. The app uses Vercel Analytics for aggregate page-view metrics and includes no
          advertising scripts. Downloading a report creates a file on your device, which you
          control.
        </p>
        <h2>The demo is a demo.</h2>
        <p>
          The demo uses clearly labeled sample accounts and exposures. It performs no personal
          lookup. Local CSV imports in the demo still stay in your browser.
        </p>
        <h2>Questions or privacy requests.</h2>
        <p>
          {process.env.NEXT_PUBLIC_CONTACT_EMAIL ? (
            <>
              For data access, correction, or erasure questions, contact the operator at{" "}
              <a href={`mailto:${process.env.NEXT_PUBLIC_CONTACT_EMAIL}`}>
                {process.env.NEXT_PUBLIC_CONTACT_EMAIL}
              </a>
              .
            </>
          ) : (
            <>
              For data access, correction, or erasure questions, contact the operator of this Trace
              deployment directly.
            </>
          )}
        </p>
        <Link href="/" className="button button-outline">
          <ArrowLeft size={16} />
          Back to Trace
        </Link>
        <Link href="/dashboard?demo=1" className="button button-link">
          Have a look around
          <ArrowUpRight size={16} />
        </Link>
      </article>
    </main>
  );
}
