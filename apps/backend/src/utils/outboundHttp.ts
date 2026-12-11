/**
 * Outbound HTTP whose destination is fixed in code or config. Pick by where the URL comes from:
 *
 *   a user, an org setting, or a provider's reply  → ssrfGuard: safeWebhookFetch (any public
 *                                                    host) or safeProviderFetch (only the
 *                                                    provider's own hosts)
 *   one of our own services at a configured base   → internalFetch / internalAxios
 *   a provider API whose host is fixed in code     → hostFetch / hostAxios
 *
 * The last two check the final URL before sending, so an id or path built into it can't move
 * the call to another host. They keep the plain network path (no egress proxy), as before.
 */
import axios, { type AxiosInstance, type CreateAxiosDefaults } from 'axios';
import { SsrfBlockedError } from './ssrfGuard';

function parse(rawUrl: string): URL {
  try {
    return new URL(rawUrl);
  } catch {
    throw new SsrfBlockedError(rawUrl, null, 'invalid URL');
  }
}

/** Throws unless `rawUrl` is on `baseUrl`'s origin (scheme, host and port). */
export function assertSameOrigin(rawUrl: string, baseUrl: string): void {
  const url = parse(rawUrl);
  if (url.origin !== parse(baseUrl).origin) {
    throw new SsrfBlockedError(url.hostname, null, `not on ${parse(baseUrl).origin}`);
  }
}

/**
 * Throws unless `rawUrl` is https, carries no credentials, and its host is one of `hosts`. An
 * entry starting with "." matches any subdomain of it (".atlassian.net").
 */
export function assertKnownHost(rawUrl: string, hosts: readonly string[]): void {
  const url = parse(rawUrl);
  const host = url.hostname.toLowerCase();
  if (url.protocol !== 'https:') throw new SsrfBlockedError(host, null, 'not https');
  if (url.username || url.password) throw new SsrfBlockedError(host, null, 'URL carries credentials');
  const known = hosts.some((h) => {
    const entry = h.toLowerCase();
    return entry.startsWith('.') ? host.endsWith(entry) && host.length > entry.length : host === entry;
  });
  if (!known) throw new SsrfBlockedError(host, null, 'not one of the expected hosts');
}

/** fetch to one of our own services: `url` must be on `baseUrl`'s origin. */
export function internalFetch(baseUrl: string, url: string, init?: RequestInit): Promise<Response> {
  assertSameOrigin(url, baseUrl);
  return fetch(url, init);
}

/** fetch to a provider API on one of `hosts` (https only). */
export function hostFetch(url: string, hosts: readonly string[], init?: RequestInit): Promise<Response> {
  assertKnownHost(url, hosts);
  return fetch(url, init);
}

/** The full URL an axios request goes to (its baseURL, url and params). */
function requestUrl(instance: AxiosInstance, config: Parameters<AxiosInstance['getUri']>[0]): string {
  return instance.getUri(config);
}

/** An axios instance for one of our own services: every request must stay on `baseUrl`'s origin. */
export function internalAxios(baseUrl: string, defaults: CreateAxiosDefaults = {}): AxiosInstance {
  const instance = axios.create({ ...defaults, baseURL: defaults.baseURL ?? baseUrl });
  instance.interceptors.request.use((config) => {
    assertSameOrigin(requestUrl(instance, config), baseUrl);
    return config;
  });
  return instance;
}

/** An axios instance for a provider API: every request must go to one of `hosts` (https only). */
export function hostAxios(hosts: readonly string[], defaults: CreateAxiosDefaults = {}): AxiosInstance {
  const instance = axios.create(defaults);
  instance.interceptors.request.use((config) => {
    assertKnownHost(requestUrl(instance, config), hosts);
    return config;
  });
  return instance;
}
