import type { MetadataRoute } from "next";

/**
 * The marketing pages are public; everything behind a session, the auth
 * callback and the API are not for crawlers.
 */
export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      {
        userAgent: "*",
        allow: "/",
        disallow: ["/dashboard", "/api/", "/auth/", "/offline.html"],
      },
    ],
  };
}
