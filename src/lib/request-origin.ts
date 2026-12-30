/**
 * Same-origin check for mutating requests.
 *
 * Browsers send Origin on every same-origin state-changing request, so a
 * missing or foreign Origin is refused rather than waved through. Behind a
 * reverse proxy the forwarded proto is authoritative; locally the request URL
 * carries it.
 */
export function requestOrigin(request: Request): string {
  const url = new URL(request.url);
  const protocol = request.headers.get("x-forwarded-proto") ?? url.protocol.replace(":", "");
  const host = request.headers.get("host") ?? url.host;
  return `${protocol}://${host}`;
}

export function isSameOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return false;
  return origin === requestOrigin(request);
}
