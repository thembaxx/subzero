import type { Metadata, Viewport } from "next";
import { Analytics } from "@vercel/analytics/next";
import { Providers } from "@/components/Providers";
import "./globals.css";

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

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body>
        <Providers>{children}</Providers>
        <Analytics />
      </body>
    </html>
  );
}
