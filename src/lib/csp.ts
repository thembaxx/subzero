/**
 * Content Security Policy with a per-request script nonce.
 *
 * A nonce has to be unique per response, so the policy is built in the proxy
 * (src/proxy.ts) rather than as a static header in next.config.ts. The request
 * carries the policy in its Content-Security-Policy header, which is how
 * Next.js extracts the nonce and stamps it onto the framework scripts it
 * emits: the streaming payload, the runtime, and any <Script> tag. Pages that
 * want it for their own inline scripts read it via `headers().get("x-nonce")`.
 *
 * `'strict-dynamic'` makes the nonce the only trust anchor: a script that has
 * the nonce may load further scripts, and the host allowlists are ignored by
 * browsers that understand it. That is what lets the Vercel Analytics loader
 * (created by script from a nonce-signed bundle) still run.
 *
 * `style-src` keeps `'unsafe-inline'`: two React components set inline style
 * attributes and next-themes injects a <style> node for its transition-disable
 * trick, and style injection is a far weaker primitive than script injection.
 */

export const CSP_NONCE_HEADER = "x-nonce";

/** Origins the app talks to, split by directive so dev can be looser. */
const APP_CONNECT = [
  "'self'",
  "https://*.supabase.co",
  "wss://*.supabase.co",
  "https://vitals.vercel-insights.com",
  "https://va.vercel-scripts.com",
];

const DEV_CONNECT = ["'self'", "ws:", "http:", "https:"];

export function buildCsp(nonce: string, production: boolean): string {
  const script = production
    ? `'self' 'nonce-${nonce}' 'strict-dynamic'`
    : `'self' 'nonce-${nonce}' 'strict-dynamic' 'unsafe-eval'`;
  const connect = production ? APP_CONNECT.join(" ") : DEV_CONNECT.join(" ");
  return [
    "default-src 'self'",
    `script-src ${script}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self'",
    `connect-src ${connect}`,
    "frame-ancestors 'none'",
    "frame-src 'none'",
    "object-src 'none'",
    "worker-src 'self'",
    "manifest-src 'self'",
    "media-src 'self'",
    "base-uri 'self'",
    "form-action 'self'",
    ...(production ? ["upgrade-insecure-requests"] : []),
  ].join("; ");
}
