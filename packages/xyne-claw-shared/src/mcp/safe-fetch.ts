/**
 * SSRF-safe outbound HTTP, shared by claw-auth and the MCP service.
 *
 *   safeFetch           one request: resolve once, check every address, connect to the
 *                       checked address, follow redirects by hand and check each hop.
 *   createStreamingFetch  a fetch for long-lived connections (an MCP HTTP transport):
 *                       the address check runs inside the connection's own DNS lookup,
 *                       so the address checked is the address dialled, on every connect.
 *
 * Private origins in OUTBOUND_PRIVATE_ORIGIN_ALLOWLIST are trusted by configuration.
 */
import { lookup as dnsLookup } from "node:dns/promises";
import { BlockList, isIP, isIPv6 } from "node:net";
import { Agent } from "undici";
import { followChecked } from "./outbound.js";

export type SafeFetchErrorCode =
  | "invalid-url" | "blocked-scheme" | "blocked-userinfo" | "blocked-address"
  | "dns" | "too-many-redirects" | "response-too-large" | "not-config-origin";

export class SafeFetchError extends Error {
  constructor(message: string, readonly code: SafeFetchErrorCode, readonly url: string) {
    super(message);
    this.name = "SafeFetchError";
  }
}

interface ResolvedAddress {
  address: string;
  family: number;
}

export interface SafeFetchOptions {
  allowPrivate?: boolean;
  allowLoopbackInDev?: boolean;
  lookup?: ((hostname: string) => Promise<ResolvedAddress[]>) | undefined;
  maxRedirects?: number;
  maxResponseBytes?: number;
  timeoutMs?: number;
  /**
   * Return a successful response's body as a stream instead of buffering it (SSE, model
   * streams, large downloads). maxResponseBytes does not apply; the caller's signal and
   * timeoutMs (no default when streaming) bound it. Redirects are still followed and checked.
   */
  stream?: boolean;
}

const DEFAULT_MAX_RESPONSE_BYTES = 10 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_REDIRECTS = 5;

const SENSITIVE_HEADERS = new Set([
  "authorization", "proxy-authorization", "cookie", "x-service-assertion", "x-session-token", "x-api-key",
]);

function blockList(v4: Array<[string, number]>, v6: Array<[string, number]>): BlockList {
  const list = new BlockList();
  for (const [net, bits] of v4) list.addSubnet(net, bits, "ipv4");
  for (const [net, bits] of v6) list.addSubnet(net, bits, "ipv6");
  return list;
}

// fec0::/10 site-local. The IPv6 forms that carry an IPv4 address, which may be a private one:
// ::/96 IPv4-compatible (also :: and ::1), ::ffff:0:0:0/96 translated, 64:ff9b::/96 and
// 64:ff9b:1::/48 NAT64, 2001::/32 Teredo, 2002::/16 6to4. 168.63.129.16 is Azure's host endpoint.
const denied = blockList(
  [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16],
   ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15],
   ["198.51.100.0", 24], ["203.0.113.0", 24], ["168.63.129.16", 32], ["192.88.99.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4]],
  [["::", 96], ["::ffff:0:0:0", 96], ["fe80::", 10], ["fec0::", 10], ["fc00::", 7], ["ff00::", 8], ["2001:db8::", 32], ["100::", 64], ["64:ff9b::", 96], ["64:ff9b:1::", 48], ["2001::", 32], ["2002::", 16]],
);
const loopback = blockList([["127.0.0.0", 8]], [["::1", 128]]);

/** `::ffff:127.0.0.1` and `::ffff:7f00:1` are both 127.0.0.1 wearing a hat. */
function ipv4Mapped(ip: string): string | null {
  const bare = (ip.toLowerCase().split("%")[0] ?? "").replace(/^\[|\]$/g, "");
  const dotted = bare.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (dotted) return dotted[1] as string;
  const hex = bare.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (!hex) return null;
  const hi = Number.parseInt(hex[1] as string, 16);
  const lo = Number.parseInt(hex[2] as string, 16);
  return `${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`;
}

function checkList(list: BlockList, ip: string): boolean {
  const mapped = isIPv6(ip) ? ipv4Mapped(ip) : null;
  const target = mapped ?? ip;
  const family = isIP(target);
  if (family === 0) return true;
  return list.check(target, family === 4 ? "ipv4" : "ipv6");
}

/** True for private, loopback, link-local, metadata and other non-public addresses (and non-IPs). */
export function isBlockedIpAddress(ip: string): boolean {
  return checkList(denied, ip);
}

function isLoopbackAddress(ip: string): boolean {
  return isIP(ip) !== 0 && checkList(loopback, ip);
}

function stripBrackets(host: string): string {
  return host.replace(/^\[/, "").replace(/\]$/, "");
}

function isLoopbackHostname(host: string): boolean {
  const bare = stripBrackets(host).toLowerCase();
  if (bare === "localhost" || bare.endsWith(".localhost")) return true;
  return isLoopbackAddress(bare);
}

function loopbackAllowed(opts: SafeFetchOptions): boolean {
  if (opts.allowPrivate) return true;
  return opts.allowLoopbackInDev === true && process.env["NODE_ENV"] !== "production";
}

/**
 * The DNS-free half of the policy: scheme, userinfo and any literal address in
 * the host. `new URL()` canonicalises decimal/octal/hex/shortened IPv4 hosts
 * (`0x7f000001`, `2130706433`, `127.1`) to dotted-quad, so the deny list always
 * sees the real address and no numeric-host parser is needed here.
 */
function parseSafeUrl(rawUrl: string, opts: SafeFetchOptions): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new SafeFetchError("must be an absolute http(s) URL", "invalid-url", String(rawUrl));
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new SafeFetchError(`unsupported URL protocol ${parsed.protocol}`, "blocked-scheme", rawUrl);
  }
  if (parsed.username || parsed.password) {
    throw new SafeFetchError("must not embed credentials in the URL", "blocked-userinfo", rawUrl);
  }
  const host = stripBrackets(parsed.hostname);
  if (!host) throw new SafeFetchError("is missing a hostname", "invalid-url", rawUrl);

  const allowLoopback = loopbackAllowed(opts);
  if (isLoopbackHostname(host) && !allowLoopback) {
    throw new SafeFetchError(`points at loopback (${host})`, "blocked-address", rawUrl);
  }
  if (isIP(host) !== 0 && !opts.allowPrivate && isBlockedIpAddress(host) && !(allowLoopback && isLoopbackAddress(host))) {
    throw new SafeFetchError(`points at a blocked address (${host})`, "blocked-address", rawUrl);
  }
  // Plain http only to configured internal origins (in-cluster, over the mesh) and, outside
  // production, when the caller asked for loopback in development; anything a user, agent or
  // stored config names must be https.
  const internal = opts.allowPrivate === true || isAllowlistedPrivateOrigin(parsed.toString());
  if (parsed.protocol === "http:" && !internal && !allowLoopback) {
    throw new SafeFetchError("must use https (plain http is not allowed)", "blocked-scheme", rawUrl);
  }
  return parsed;
}

async function defaultLookup(hostname: string): Promise<ResolvedAddress[]> {
  const entries = await dnsLookup(hostname, { all: true, verbatim: true });
  return entries.map((entry) => ({ address: entry.address, family: entry.family }));
}

/**
 * Validate an outbound URL and resolve it to the exact addresses a connect may
 * use. Every answer is checked, so a multi-A name mixing a public and a private
 * address is refused.
 */
async function assertDestination(
  rawUrl: string,
  opts: SafeFetchOptions,
): Promise<{ url: URL; addresses: ResolvedAddress[] }> {
  const parsed = parseSafeUrl(rawUrl, opts);
  const host = stripBrackets(parsed.hostname);
  const allowLoopback = loopbackAllowed(opts);
  const allowPrivate = opts.allowPrivate === true || isAllowlistedPrivateOrigin(parsed.toString());

  const literal = isIP(host);
  if (literal !== 0) return { url: parsed, addresses: [{ address: host, family: literal }] };

  // A config origin is trusted by configuration, not by its address. DNS
  // pinning exists to defeat rebinding on an untrusted name, so skip both the
  // resolve and the pin here — it would only add a lookup (and, for in-cluster
  // or *.local service names, a slow one) to a destination we already trust.
  if (allowPrivate) return { url: parsed, addresses: [] };

  let resolved: ResolvedAddress[];
  try {
    resolved = await (opts.lookup ?? defaultLookup)(host);
  } catch {
    throw new SafeFetchError(`Could not resolve hostname: ${host}`, "dns", rawUrl);
  }
  if (resolved.length === 0) {
    throw new SafeFetchError(`Could not resolve hostname: ${host}`, "dns", rawUrl);
  }
  for (const entry of resolved) {
    if (allowLoopback && isLoopbackAddress(entry.address)) continue;
    if (isBlockedIpAddress(entry.address)) {
      throw new SafeFetchError(`Blocked destination address: ${entry.address}`, "blocked-address", rawUrl);
    }
  }
  return { url: parsed, addresses: resolved };
}

export async function assertSafeOutboundUrl(rawUrl: string, opts: SafeFetchOptions = {}): Promise<URL> {
  return (await assertDestination(rawUrl, opts)).url;
}

type ConnectCallback = (
  err: NodeJS.ErrnoException | null,
  address: string | Array<{ address: string; family: number }>,
  family?: number,
) => void;

/** Dial this exact address while the request keeps the original Host/SNI. */
function pinnedAgent(address: string, family: number): Agent {
  const lookup = (_host: string, options: { all?: boolean | undefined }, cb: ConnectCallback): void => {
    if (options?.all) cb(null, [{ address, family }]);
    else cb(null, address, family);
  };
  return new Agent({ connect: { lookup } });
}

function normalizeHeaders(source: RequestInit["headers"]): Record<string, string> {
  const out: Record<string, string> = {};
  if (!source) return out;
  if (source instanceof Headers) source.forEach((value, name) => { out[name] = value; });
  else if (Array.isArray(source)) for (const [name, value] of source) { if (name && value !== undefined) out[name] = value; }
  else for (const [name, value] of Object.entries(source)) { if (value !== undefined) out[name] = String(value); }
  return out;
}

function stripSensitiveHeaders(headers: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(headers).filter(([name]) => {
    const lower = name.toLowerCase();
    return !SENSITIVE_HEADERS.has(lower) && !/^x-(auth|claw|xyne-claw|usage)-/.test(lower) && !lower.includes("api-key");
  }));
}

/** Read the body under a byte cap and hand back a detached, replayable Response. */
/** The response as it streams; the pinned connection closes when the body ends or is cancelled. */
function streamThenClose(response: Response, agent: { close(): Promise<unknown> } | undefined): Response {
  if (!response.body || !agent) return response;
  const close = () => void agent.close().catch(() => undefined);
  const reader = (response.body as ReadableStream<Uint8Array>).getReader();
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) {
          controller.close();
          close();
        } else {
          controller.enqueue(value);
        }
      } catch (err) {
        controller.error(err);
        close();
      }
    },
    async cancel(reason) {
      await reader.cancel(reason).catch(() => undefined);
      close();
    },
  });
  return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
}

async function bufferCapped(response: Response, maxBytes: number, url: string): Promise<Response> {
  const { status, statusText, headers } = response;
  return new Response(await readCapped(response, maxBytes, url), { status, statusText, headers });
}

/** The whole body, or SafeFetchError `response-too-large` as soon as it passes `maxBytes`. */
export async function readCapped(response: Response, maxBytes: number, url: string): Promise<Buffer<ArrayBuffer>> {
  const chunks: Buffer[] = [];
  let total = 0;
  if (response.body) {
    // Already too large by what it says of itself: nothing is read.
    if (Number(response.headers.get("content-length")) > maxBytes) {
      await response.body.cancel().catch(() => undefined);
      throw new SafeFetchError(`Response exceeded ${maxBytes} bytes`, "response-too-large", url);
    }
    const reader = (response.body as ReadableStream<Uint8Array>).getReader();
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        if (!value) continue;
        total += value.byteLength;
        if (total > maxBytes) {
          throw new SafeFetchError(`Response exceeded ${maxBytes} bytes`, "response-too-large", url);
        }
        chunks.push(Buffer.from(value));
      }
    } finally {
      await reader.cancel().catch(() => undefined);
    }
  }
  return Buffer.concat(chunks);
}

/**
 * SSRF-safe replacement for `fetch`. Validates the URL, resolves DNS once,
 * re-checks every resolved address, then connects to the pinned address so the
 * name cannot be re-resolved to a private target between check and connect.
 * Redirects are followed manually and re-validated per hop; sensitive headers
 * and `allowPrivate` are dropped on any origin change. `maxRedirects: 0` (or `redirect: "manual"`) returns the redirect
 * response instead of following it.
 */
export async function safeFetch(
  rawUrl: string,
  init: RequestInit = {},
  opts: SafeFetchOptions = {},
): Promise<Response> {
  const maxRedirects = init.redirect === "manual" ? 0 : (opts.maxRedirects ?? DEFAULT_MAX_REDIRECTS);
  const maxBytes = opts.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES;
  // The caller's own signal sets the deadline; opts.timeoutMs (or the default, when
  // there is no signal) adds one.
  const timeoutMs = opts.timeoutMs ?? (init.signal || opts.stream ? undefined : DEFAULT_TIMEOUT_MS);
  const deadline = (): AbortSignal | undefined => {
    const timeout = timeoutMs === undefined ? undefined : AbortSignal.timeout(timeoutMs);
    if (init.signal && timeout) return AbortSignal.any([init.signal, timeout]);
    return init.signal ?? timeout;
  };

  let url = rawUrl;
  let method = (init.method ?? "GET").toUpperCase();
  let body = init.body;
  let headers = normalizeHeaders(init.headers);
  let redirects = 0;

  for (;;) {
    const { url: parsed, addresses } = await assertDestination(url, opts);
    // Pin the connection to the checked address of a DNS name (no rebinding). An IP literal
    // is already that address, so the caller's own dispatcher (stream timeouts) is kept.
    const pinned = isIP(stripBrackets(parsed.hostname)) === 0 ? addresses[0] : undefined;
    const agent = pinned ? pinnedAgent(pinned.address, pinned.family) : undefined;

    let response: Response;
    try {
      const requestInit: Record<string, unknown> = {
        ...init,
        method,
        headers,
        redirect: "manual",
        signal: deadline(),
        ...(agent ? { dispatcher: agent } : {}),
      };
      if (body === undefined || method === "GET" || method === "HEAD") delete requestInit["body"];
      else requestInit["body"] = body;
      response = await fetch(url, requestInit as RequestInit);
    } catch (err) {
      await agent?.close().catch(() => undefined);
      throw err;
    }

    const isRedirect = response.status >= 300 && response.status < 400 && response.status !== 304;
    if (opts.stream && !isRedirect) return streamThenClose(response, agent);

    let buffered: Response;
    try {
      buffered = await bufferCapped(response, maxBytes, url);
    } finally {
      await agent?.close().catch(() => undefined);
    }

    const status = response.status;
    if (status < 300 || status >= 400 || status === 304) return buffered;

    const location = response.headers.get("location");
    if (!location || maxRedirects === 0) return buffered;

    redirects += 1;
    if (redirects > maxRedirects) {
      throw new SafeFetchError("Too many redirects", "too-many-redirects", url);
    }
    const nextUrl = new URL(location, url).toString();
    if (new URL(nextUrl).origin !== parsed.origin) {
      headers = stripSensitiveHeaders(headers);
      opts = { ...opts, allowPrivate: false }; // It was given for the first origin only.
    }
    if (status === 303 || ((status === 301 || status === 302) && method === "POST")) {
      method = "GET";
      body = undefined;
    }
    url = nextUrl;
  }
}

export interface ConfiguredFetchOptions extends SafeFetchOptions {
  /** The configured base URLs (env, not caller input) this request may go to. */
  origins: ReadonlyArray<string | undefined>;
}

/**
 * Fetch a service the deployment configured (Spaces, Claw, Vespa): refused unless the
 * URL's origin is one of `origins`, then private addresses are allowed.
 */
export async function configuredFetch(rawUrl: string, init: RequestInit, opts: ConfiguredFetchOptions): Promise<Response> {
  const { origins, ...rest } = opts;
  const origin = toOrigin(rawUrl);
  if (!origin || !origins.some((o) => toOrigin(o) === origin)) {
    throw new SafeFetchError("Target is not a configured internal origin", "not-config-origin", rawUrl);
  }
  return safeFetch(rawUrl, init, { ...rest, allowPrivate: true });
}

/** A URL a connection names: as configured when it is on `trusted` (operator env), else public only. */
export function connectionFetch(
  rawUrl: string,
  init: RequestInit,
  opts: SafeFetchOptions & { trusted?: ReadonlyArray<string | undefined> } = {},
): Promise<Response> {
  const { trusted = [], ...rest } = opts;
  const origin = toOrigin(rawUrl);
  return origin && trusted.some((o) => toOrigin(o) === origin)
    ? configuredFetch(rawUrl, init, { ...rest, origins: trusted })
    : safeFetch(rawUrl, init, rest);
}

export interface StreamingFetchOptions {
  /** Hosts trusted by configuration (exact or subdomain): not address-checked. */
  allowHosts?: readonly string[];
  /** How long a reply may stay silent, before or within its body (undici's default: five minutes). */
  quietMs?: number;
  lookup?: ((hostname: string) => Promise<ResolvedAddress[]>) | undefined;
}

function hostListed(host: string, hosts: readonly string[]): boolean {
  const h = stripBrackets(host).toLowerCase();
  return hosts.some((a) => h === a || h.endsWith(`.${a}`));
}

/**
 * A `fetch` for streaming and long-lived connections. Bodies are not buffered and
 * there is no timeout (the caller owns both). Every connection the agent opens,
 * redirects included (followed here, at most five), resolves its host through a lookup that refuses blocked
 * addresses, so a name cannot pass the check and then connect somewhere private.
 * Literal-IP hosts never reach a lookup, so the URL itself is checked for every hop.
 */
export function createStreamingFetch(opts: StreamingFetchOptions = {}): typeof fetch {
  const hosts = (opts.allowHosts ?? []).map((h) => h.toLowerCase());
  const resolve = opts.lookup ?? defaultLookup;
  const lookup = (hostname: string, options: { all?: boolean | undefined }, cb: ConnectCallback): void => {
    resolve(hostname).then(
      (entries) => {
        const trusted = hostListed(hostname, hosts) || privateOrigins().some((o) => new URL(o).hostname === hostname);
        const blocked = trusted ? undefined : entries.find((e) => isBlockedIpAddress(e.address));
        const first = entries[0];
        if (blocked) cb(new SafeFetchError(`Blocked destination address: ${blocked.address}`, "blocked-address", hostname), "");
        else if (!first) cb(new SafeFetchError(`Could not resolve hostname: ${hostname}`, "dns", hostname), "");
        else if (options?.all) cb(null, entries);
        else cb(null, first.address, first.family);
      },
      (err: NodeJS.ErrnoException) => cb(err, ""),
    );
  };
  const agent = new Agent({ connect: { lookup }, ...(opts.quietMs ? { headersTimeout: opts.quietMs, bodyTimeout: opts.quietMs } : {}) });

  const send = async (url: string, init: RequestInit): Promise<Response> => {
    const trusted = hostListed(new URL(url).hostname, hosts) || isAllowlistedPrivateOrigin(url);
    if (!trusted) parseSafeUrl(url, {});
    const requestInit: Record<string, unknown> = { ...init, redirect: "manual", dispatcher: agent };
    return fetch(url, requestInit as RequestInit);
  };

  return async (input, init) => {
    if (!(input instanceof Request)) return followChecked(String(input), init ?? {}, send);
    const { method, headers, signal } = input;
    const body = input.body ? { body: await input.arrayBuffer() } : {};
    return followChecked(input.url, { method, headers, signal, ...body, ...init }, send);
  };
}

function toOrigin(value: string | undefined): string | null {
  if (!value) return null;
  try {
    return new URL(value).origin;
  } catch {
    return null;
  }
}

export function privateOrigins(): string[] {
  return (process.env["OUTBOUND_PRIVATE_ORIGIN_ALLOWLIST"] ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0)
    .map(toOrigin)
    .filter((origin): origin is string => origin !== null);
}

/**
 * Exact-origin match against operator-allowlisted private destinations, for
 * in-cluster services a connector is legitimately configured to reach. Trusted
 * by configuration, like a config origin — never by anything a caller supplies.
 */
export function isAllowlistedPrivateOrigin(rawUrl: string): boolean {
  const candidate = toOrigin(rawUrl);
  return candidate !== null && privateOrigins().includes(candidate);
}
