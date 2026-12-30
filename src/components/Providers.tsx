"use client";

import { ThemeProvider } from "next-themes";
import { useEffect } from "react";

export function Providers({
  children,
  nonce,
}: {
  children: React.ReactNode;
  /** Per-request CSP nonce, so the theme bootstrap script is allowed to run. */
  nonce?: string;
}) {
  useEffect(() => {
    if (process.env.NODE_ENV === "production" && "serviceWorker" in navigator) {
      navigator.serviceWorker.register("/sw.js").catch(() => {
        // The app remains usable if the browser blocks service workers.
      });
    }
  }, []);
  return (
    <ThemeProvider
      attribute="data-theme"
      defaultTheme="system"
      enableSystem
      disableTransitionOnChange
      nonce={nonce}
    >
      {children}
    </ThemeProvider>
  );
}
