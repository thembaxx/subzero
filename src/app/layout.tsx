import type { Metadata, Viewport } from "next";
import { headers } from "next/headers";
import { Analytics } from "@vercel/analytics/next";
import { Providers } from "@/components/Providers";
import { CSP_NONCE_HEADER } from "@/lib/csp";
import "./globals.css";

// Reading the nonce header makes the layout dynamic, which is what lets the
// per-request CSP nonce be attached to inline scripts. Without it Next.js
// prerenders the page and there is no nonce to attach.
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: { default: "Trace — Your digital life, in your hands.", template: "%s · Trace" },
  description:
    "Meet your digital footprint. Verify your identity, discover possible accounts from your own data, and understand known exposures with Trace.",
  applicationName: "Trace",
  manifest: "/manifest.webmanifest",
  metadataBase: new URL(process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000"),
  appleWebApp: { capable: true, statusBarStyle: "default", title: "Trace" },
  icons: { icon: "/icon.svg", apple: "/apple-touch-icon.png" },
  openGraph: {
    title: "Trace — You’re online. Know where.",
    description: "A little clarity. A lot more control over your digital footprint.",
    type: "website",
    siteName: "Trace",
    images: [{ url: "/icon-512.png", width: 512, height: 512, alt: "Trace" }],
  },
  twitter: {
    card: "summary",
    title: "Trace — You’re online. Know where.",
    description: "A little clarity. A lot more control over your digital footprint.",
    images: ["/icon-512.png"],
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f7f8f4" },
    { media: "(prefers-color-scheme: dark)", color: "#171c18" },
  ],
};

export default async function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  const nonce = (await headers()).get(CSP_NONCE_HEADER) ?? undefined;
  return (
    <html lang="en" suppressHydrationWarning>
      <body>
        <Providers nonce={nonce}>{children}</Providers>
        <Analytics />
      </body>
    </html>
  );
}
