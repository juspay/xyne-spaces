/**
 * The way a request leaves a service.
 *
 * - `safeFetchExternal`: a full URL, checked so it cannot reach an internal address; through the
 *   forward proxy (Squid) when there is one, else connected to the checked address only.
 * - `safeFetchInternal`: one of our own services, by name, plus a path; always direct.
 * - `assertExternalUrl`: the check alone, for a request another component sends.
 *
 * Neither follows a redirect unless asked (external only, each step checked again).
 */
import { isIP } from 'node:net';
import { Agent, ProxyAgent, fetch as undiciFetch, type Dispatcher } from 'undici';
import { SsrfBlockedError, bareHost, resolvePublicHost, type HostRules, type PinnedHost } from './addresses.js';

export { SsrfBlockedError };

/** `streaming`: no header or body timeout, for a response that may stay quiet for minutes. */
export type ConnectionProfile = 'default' | 'streaming';

export interface SafeRequestInit extends Omit<RequestInit, 'redirect'> {
  /** Limit for the whole request, reading the body included. */
  timeoutMs?: number;
  /** Reading the body fails past this many bytes. */
  maxResponseBytes?: number;
  profile?: ConnectionProfile;
  /** For a streamed request body. */
  duplex?: 'half';
}

export interface ExternalRequestInit extends SafeRequestInit {
  /** Redirects to follow; 0 (the default) returns the 3xx as it is. */
  maxRedirects?: number;
}

export interface InternalService {
  url: string;
  /** Most connections kept open to this service. */
  connections?: number;
}

export interface SafeFetchConfig<S extends string> extends Partial<HostRules> {
  /** Forward proxy for outside requests. Empty: connect directly. */
  proxyUrl?: string;
  /** Hosts reached directly although there is a proxy: exact names, or `.suffix` / `*.suffix`. */
  noProxy?: readonly string[];
  /** Our own services. A service with an empty URL is not configured: calling it fails. */
  services?: Readonly<Record<S, InternalService>>;
  logger?: { warn(message: string, meta?: Record<string, unknown>): void };
}

export interface SafeFetch<S extends string> {
  safeFetchExternal(url: string, init?: ExternalRequestInit): Promise<Response>;
  safeFetchInternal(service: S, path: string, init?: SafeRequestInit): Promise<Response>;
  assertExternalUrl(url: string): Promise<void>;
}

/** Request headers that may follow a redirect to another origin: none of them can hold a secret. */
const CROSS_ORIGIN_HEADERS = new Set(['accept', 'accept-language', 'user-agent']);

const timeoutsFor = (profile: ConnectionProfile) =>
  profile === 'streaming' ? { headersTimeout: 0, bodyTimeout: 0 } : {};

function parseHttpUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new SsrfBlockedError(raw, null, 'invalid URL');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new SsrfBlockedError(url.hostname, null, `scheme ${url.protocol} is not allowed`);
  }
  return url;
}

function matchesNoProxy(hostname: string, noProxy: readonly string[]): boolean {
  const host = bareHost(hostname).toLowerCase();
  return noProxy.some((raw) => {
    const entry = raw.trim().toLowerCase().replace(/^\*/, '');
    if (!entry) return false;
    return entry.startsWith('.') ? host.endsWith(entry) : host === entry;
  });
}

/** An Agent that connects `hostname` to the checked addresses and nothing else. */
function pinnedAgent(hostname: string, pinned: PinnedHost, profile: ConnectionProfile): Agent {
  return new Agent({
    keepAliveTimeout: 1000,
    ...timeoutsFor(profile),
    connect: {
      lookup: ((host: string, _options: unknown, callback: (err: Error | null, address?: unknown) => void): void => {
        if (host !== hostname) {
          callback(new Error(`Refusing to resolve unexpected host "${host}"`));
          return;
        }
        callback(null, pinned.addresses.map((address) => ({ address, family: pinned.family })));
      }) as never,
    },
  });
}

/** `response` with its body failing past `limit` bytes. */
async function limitBody(response: Response, limit: number): Promise<Response> {
  const tooLarge = () => new Error(`Response is larger than ${limit} bytes`);
  if (Number(response.headers.get('content-length') ?? 0) > limit) {
    await response.body?.cancel();
    throw tooLarge();
  }
  if (!response.body) return response;
  let read = 0;
  const body = response.body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        read += chunk.byteLength;
        if (read > limit) controller.error(tooLarge());
        else controller.enqueue(chunk);
      },
    }),
  );
  return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
}

/**
 * A `FormData` body as its bytes. Node's `FormData` is not the one of the `undici` package, which
 * would send it as the text "[object FormData]".
 */
async function encodeForm(init: SafeRequestInit): Promise<SafeRequestInit> {
  if (!(init.body instanceof FormData)) return init;
  const encoded = new Response(init.body);
  const headers = new Headers(init.headers);
  headers.set('content-type', encoded.headers.get('content-type')!);
  return { ...init, headers, body: await encoded.arrayBuffer() };
}

async function send(url: string, init: SafeRequestInit, dispatcher: Dispatcher): Promise<Response> {
  const { timeoutMs, maxResponseBytes, profile: _profile, signal, ...rest } = init;
  const encoded = await encodeForm(rest);
  const signals = [signal, timeoutMs ? AbortSignal.timeout(timeoutMs) : null].filter((s): s is AbortSignal => !!s);
  // undici's own fetch: its Agent and Node's built-in fetch are different copies of undici.
  const response = (await undiciFetch(url, {
    ...encoded,
    ...(signals.length > 0 ? { signal: AbortSignal.any(signals) } : {}),
    redirect: 'manual',
    dispatcher,
  } as never)) as unknown as Response;
  return maxResponseBytes === undefined ? response : limitBody(response, maxResponseBytes);
}

/** The request for the next hop of a redirect, or null when it cannot be sent again. */
function redirected(init: SafeRequestInit, status: number, from: URL, to: URL): SafeRequestInit | null {
  const method = (init.method ?? 'GET').toUpperCase();
  const becomesGet = (status === 303 && method !== 'HEAD') || ((status === 301 || status === 302) && method === 'POST');
  // A stream was consumed by the first request.
  if (!becomesGet && init.body instanceof ReadableStream) return null;

  const headers = new Headers(init.headers);
  if (from.origin !== to.origin) {
    for (const name of [...headers.keys()]) {
      if (!CROSS_ORIGIN_HEADERS.has(name)) headers.delete(name);
    }
  }
  if (!becomesGet) {
    // A body is a secret too: it does not go to another origin.
    if (from.origin !== to.origin && init.body != null) return null;
    return { ...init, headers };
  }
  const { body: _body, duplex: _duplex, ...withoutBody } = init;
  headers.delete('content-type');
  headers.delete('content-length');
  return { ...withoutBody, method: 'GET', headers };
}

export function createSafeFetch<S extends string = never>(config: SafeFetchConfig<S> = {}): SafeFetch<S> {
  const rules: HostRules = {
    allowPrivateHosts: config.allowPrivateHosts ?? false,
    blockedHostSuffixes: config.blockedHostSuffixes ?? [],
    blockedHosts: config.blockedHosts ?? [],
  };
  const proxyUrl = config.proxyUrl ? new URL(config.proxyUrl).toString() : '';
  const noProxy = config.noProxy ?? [];
  const shared = new Map<string, Dispatcher>();

  function sharedDispatcher(key: string, create: () => Dispatcher): Dispatcher {
    let dispatcher = shared.get(key);
    if (!dispatcher) shared.set(key, (dispatcher = create()));
    return dispatcher;
  }

  function blocked(error: unknown): never {
    if (error instanceof SsrfBlockedError) {
      config.logger?.warn('[safe-fetch] refused an outside request', { host: error.host });
    }
    throw error;
  }

  /** Checks `url`, then picks how to reach it. */
  async function externalDispatcher(url: URL, profile: ConnectionProfile): Promise<Dispatcher> {
    const pinned = await resolvePublicHost(url.hostname, rules).catch(blocked);
    if (proxyUrl && !matchesNoProxy(url.hostname, noProxy)) {
      // The proxy resolves the name itself, so it is what holds the connection to a public address.
      return sharedDispatcher(`proxy:${profile}`, () => new ProxyAgent({ uri: proxyUrl, ...timeoutsFor(profile) }));
    }
    const host = bareHost(url.hostname);
    // A pinned Agent is per request, so an approved connection is never reused under a later verdict.
    if (pinned && !isIP(host)) return pinnedAgent(host, pinned, profile);
    return sharedDispatcher(`direct:${profile}`, () => new Agent(timeoutsFor(profile)));
  }

  async function safeFetchExternal(rawUrl: string, init: ExternalRequestInit = {}): Promise<Response> {
    const { maxRedirects = 0, timeoutMs, ...rest } = init;
    // One time limit for all the hops together.
    const signals = [rest.signal, timeoutMs ? AbortSignal.timeout(timeoutMs) : null].filter((s): s is AbortSignal => !!s);
    let request: SafeRequestInit = signals.length > 0 ? { ...rest, signal: AbortSignal.any(signals) } : rest;
    let url = parseHttpUrl(rawUrl);

    for (let hop = 0; ; hop++) {
      const response = await send(url.toString(), request, await externalDispatcher(url, request.profile ?? 'default'));
      const location = response.headers.get('location');
      if (maxRedirects === 0 || !location || ![301, 302, 303, 307, 308].includes(response.status)) return response;
      await response.body?.cancel();
      if (hop >= maxRedirects) throw new Error(`Too many redirects (> ${maxRedirects})`);
      const next = parseHttpUrl(new URL(location, url).toString());
      const nextRequest = redirected(request, response.status, url, next);
      if (!nextRequest) throw new Error(`Redirect ${response.status} would resend the request body: refused`);
      request = nextRequest;
      url = next;
    }
  }

  async function safeFetchInternal(name: S, path: string, init: SafeRequestInit = {}): Promise<Response> {
    const service = config.services?.[name];
    if (!service?.url) throw new Error(`Internal service "${name}" is not configured`);
    const base = new URL(service.url);
    const prefix = base.pathname.replace(/\/$/, '');
    const refuse = () => new SsrfBlockedError(base.hostname, null, `path leaves the service "${name}"`);
    if (path !== '' && !path.startsWith('/') && !path.startsWith('?')) throw refuse();
    const url = new URL(`${base.origin}${prefix}${path}`);
    // `..` is resolved by now: the result must still be under the service's own URL.
    if (url.origin !== base.origin || !`${url.pathname}/`.startsWith(`${prefix}/`)) throw refuse();

    const profile = init.profile ?? 'default';
    const dispatcher = sharedDispatcher(
      `internal:${name}:${profile}`,
      () => new Agent({ ...timeoutsFor(profile), ...(service.connections ? { connections: service.connections } : {}) }),
    );
    return send(url.toString(), init, dispatcher);
  }

  async function assertExternalUrl(rawUrl: string): Promise<void> {
    await resolvePublicHost(parseHttpUrl(rawUrl).hostname, rules).catch(blocked);
  }

  return { safeFetchExternal, safeFetchInternal, assertExternalUrl };
}
