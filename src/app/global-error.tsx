"use client";

import { useEffect } from "react";

/**
 * Last-resort boundary: catches a failure in the root layout itself, where the
 * normal error.tsx cannot render because the layout is gone. It must supply its
 * own html and body, and it must not depend on any app component or provider.
 */
export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    // A digest is the only identifier the server log shares with the browser.
    console.error("Trace application error", error.digest ?? "(no digest)");
  }, [error]);

  return (
    <html lang="en">
      <body
        style={{
          margin: 0,
          minHeight: "100vh",
          display: "grid",
          placeItems: "center",
          fontFamily: "system-ui, sans-serif",
          background: "#f7f8f4",
          color: "#171c18",
        }}
      >
        <main style={{ maxWidth: 420, padding: 32, textAlign: "center" }}>
          <h1 style={{ fontSize: 24, marginBottom: 12 }}>A little interruption.</h1>
          <p style={{ fontSize: 14, lineHeight: 1.7, color: "#5c665c", marginBottom: 24 }}>
            Trace couldn’t load. Your saved reviews on this device are untouched. Give it another
            try.
          </p>
          <button
            type="button"
            onClick={reset}
            style={{
              padding: "12px 20px",
              borderRadius: 10,
              border: "none",
              background: "#171c18",
              color: "#f7f8f4",
              fontSize: 14,
              cursor: "pointer",
            }}
          >
            Try again
          </button>
        </main>
      </body>
    </html>
  );
}
