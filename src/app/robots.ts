import type { MetadataRoute } from "next";

/**
 * The marketing pages are public; everything behind a session, the auth
 * callback and the API are not for crawlers.
 */
export default function robots(): MetadataRoute.Robots {
  const site = process.env.NEXT_PUBLIC_SITE_URL?.replace(/\/+$/, "");
  return {
    rules: [
      {
        userAgent: "*",
        allow: "/",
        disallow: ["/dashboard", "/api/", "/auth/", "/offline.html"],
      },
    ],
    ...(site ? { sitemap: `${site}/sitemap.xml` } : {}),
  };
}
