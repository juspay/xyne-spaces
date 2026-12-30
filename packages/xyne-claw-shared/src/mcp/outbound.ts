/**
 * Outbound HTTP by what is being called, for code that runs in the claw runtime (its own
 * src/ and the shared tools). Built on safe-fetch.ts, which holds the address checks.
 *
 *   serviceFetch      a service the deployment configured: only the given origins.
 *   runCallbackFetch  a run's progress URL: only claw-auth's origins.
 *   providerFetch     a fixed third-party API: https on the provider's own hosts.
 *   publicFetch       a URL a stored config or a remote answer names: public https only.
 */
import { assertSafeOutboundUrl, configuredFetch, isAllowlistedPrivateOrigin, safeFetch, SafeFetchError } from "./safe-fetch.js";

const MAX_REDIRECTS = 5;

/** True when the deployment only lets traffic out through an egress proxy. */
export function proxyConfigured(): boolean {
  return Boolean(
    process.env["HTTPS_PROXY"] || process.env["https_proxy"] || process.env["HTTP_PROXY"] || process.env["http_proxy"],
  );
}

/**
 * Follow redirects by hand: `send` makes one request, checks its own target and returns a
 * redirect instead of following it, so every hop passes the same check as the first. A hop
 * to another origin keeps only the content headers (no token follows it).
 */
export async function followChecked(rawUrl: string, init: RequestInit, send: (url: string, init: RequestInit) => Promise<Response>): Promise<Response> {
  let url = rawUrl;
  let next = init;
  for (let hops = 0; ; hops++) {
    const res = await send(url, next);
    const location = res.status >= 300 && res.status < 400 && res.status !== 304 ? res.headers.get("location") : null;
    if (!location) return res;
    await res.body?.cancel().catch(() => undefined);
    if (hops >= MAX_REDIRECTS) throw new SafeFetchError("Too many redirects", "too-many-redirects", url);
    let target: URL;
    try {
      target = new URL(location, url);
    } catch {
      throw new SafeFetchError("Redirect to an invalid URL", "invalid-url", url);
    }
    if (target.origin !== new URL(url).origin) {
      const kept = new Headers();
      new Headers(next.headers).forEach((value, name) => {
        if (name === "content-type" || name === "accept") kept.set(name, value);
      });
      next = { ...next, headers: kept };
    }
    const method = (next.method ?? "GET").toUpperCase();
    if ((res.status === 303 && method !== "HEAD") || ((res.status === 301 || res.status === 302) && method === "POST")) {
      const { body: _body, ...rest } = next;
      next = { ...rest, method: "GET" };
    }
    url = target.toString();
  }
}

/**
 * Fetch a configured service: `rawUrl`, and every redirect from it, must be on one of
 * `origins` (env, never caller input). The reply streams and the caller's signal is the
 * only deadline, as with `fetch`.
 */
export function serviceFetch(origins: string | ReadonlyArray<string | undefined>, rawUrl: string, init: RequestInit = {}): Promise<Response> {
  const allowed = typeof origins === "string" ? [origins] : origins;
  return followChecked(rawUrl, init, (url, hop) => configuredFetch(url, hop, { origins: allowed, stream: true, maxRedirects: 0 }));
}

/** A run's progress URL, from a shared tool. The same origins as the runtime's callbackFetch. */
export function runCallbackFetch(rawUrl: string, init: RequestInit = {}): Promise<Response> {
  const origins = [
    process.env["XYNE_CLAW_AUTH_URL"] ?? "http://localhost:3003",
    ...(process.env["XYNE_CLAW_CALLBACK_ORIGINS"] ?? "").split(",").map((origin) => origin.trim()),
  ];
  return serviceFetch(origins, rawUrl, init);
}

export const GOOGLE_HOSTS = [".googleapis.com", "docs.google.com", ".googleusercontent.com"] as const;
/** Graph, and the storage hosts a OneDrive or SharePoint download is served from. */
export const MICROSOFT_HOSTS = [
  "graph.microsoft.com", ".sharepoint.com", ".svc.ms", ".1drv.com", ".livefilestore.com",
  ".microsoftpersonalcontent.com", "onedrive.live.com", ".storage.live.com",
] as const;

/** The URL, once it is https on a listed host. */
function assertProviderUrl(rawUrl: string, hosts: readonly string[]): string {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new SafeFetchError("Invalid URL", "invalid-url", rawUrl);
  }
  if (url.protocol !== "https:") throw new SafeFetchError("Only https is allowed", "blocked-scheme", rawUrl);
  if (url.username || url.password) throw new SafeFetchError("URL carries credentials", "blocked-userinfo", rawUrl);
  const host = url.hostname.toLowerCase();
  const listed = hosts.some((allowed) => (allowed.startsWith(".") ? host.endsWith(allowed.toLowerCase()) : host === allowed.toLowerCase()));
  if (!listed) throw new SafeFetchError(`${host} is not one of the provider's hosts`, "blocked-address", rawUrl);
  return url.toString();
}

/**
 * A call to a fixed third-party API: https on one of the provider's own hosts (".example.com"
 * lists its subdomains), through the egress proxy like any other outbound call. These requests
 * carry a token for the provider, so the host must be the provider's. A redirect is refused,
 * unless `followRedirects` is set: then every hop must be on the list too.
 */
export async function providerFetch(
  rawUrl: string,
  hosts: readonly string[],
  init: RequestInit = {},
  opts: { followRedirects?: boolean } = {},
): Promise<Response> {
  if (!opts.followRedirects) return fetch(assertProviderUrl(rawUrl, hosts), { ...init, redirect: "error" });
  return followChecked(rawUrl, init, async (url, hop) => fetch(assertProviderUrl(url, hosts), { ...hop, redirect: "manual" }));
}

/**
 * Set (to "true") only where the egress proxy itself refuses private and metadata
 * destinations. publicFetch then sends a name the pod cannot resolve and lets the proxy decide.
 */
function proxyChecksDestinations(): boolean {
  return process.env["XYNE_CLAW_EGRESS_PROXY_CHECKS_DESTINATIONS"] === "true";
}

/**
 * A URL a stored config names: public https only, on every redirect too. safeFetch connects
 * to the address it checked. Behind an egress proxy the pod cannot dial out itself: the URL
 * and the addresses its name resolves to are checked here, then the proxy resolves and
 * connects. A name the pod cannot resolve is refused, unless the deployment states that the
 * proxy checks destinations (it is then the only check on the address). `publicOnly` leaves out
 * the private origins the deployment lists for its connectors.
 */
export function publicFetch(rawUrl: string, init: RequestInit = {}, opts: { publicOnly?: boolean } = {}): Promise<Response> {
  if (!proxyConfigured() && !opts.publicOnly) return safeFetch(rawUrl, init, { stream: true });
  return followChecked(rawUrl, init, async (url, hop) => {
    if (opts.publicOnly && isAllowlistedPrivateOrigin(url)) throw new SafeFetchError("not a public address", "blocked-address", url);
    if (!proxyConfigured()) return safeFetch(url, hop, { stream: true, maxRedirects: 0 });
    await assertSafeOutboundUrl(url).catch((err: unknown) => {
      // The URL itself was still checked (scheme, credentials, literal addresses).
      if (!(proxyChecksDestinations() && err instanceof SafeFetchError && err.code === "dns")) throw err;
    });
    return fetch(url, { ...hop, redirect: "manual" });
  });
}
