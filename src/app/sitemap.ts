import type { MetadataRoute } from "next";

const BASE_URL = process.env.NEXT_PUBLIC_SITE_URL?.replace(/\/+$/, "") ?? "";

/** Only the publicly readable pages belong here; the dashboard is behind auth. */
export default function sitemap(): MetadataRoute.Sitemap {
  const paths = ["/", "/privacy", "/terms"];
  return paths.map((path) => ({
    url: BASE_URL ? `${BASE_URL}${path}` : path,
    changeFrequency: path === "/" ? "monthly" : "yearly",
    priority: path === "/" ? 1 : 0.4,
  }));
}
