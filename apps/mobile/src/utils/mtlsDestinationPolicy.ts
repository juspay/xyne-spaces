function parseUrl(url: string): URL | null {
  try {
    return new URL(url);
  } catch {
    return null;
  }
}

function isLoopbackHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  return host === 'localhost' || host === '127.0.0.1' || host === '::1';
}

/**
 * A `.` or `..` in the path, plain or encoded: an id put in the path can then pick another route.
 * A character below a space, or spaces at the end, can hide one, as URL parsers drop them.
 */
const DOT_SEGMENT = /[^ -\uffff]|[\\/](?:\.|%2e){1,2}(?=[\\/ ]|$)/i;

/**
 * Returns true only for destinations that are allowed to receive app transport
 * credentials and/or the device client certificate.
 *
 * The API origin is compared as an exact origin (scheme, host and port). Any
 * loopback port is allowed too, but only while the API itself is on loopback
 * (local development); never a non-loopback cleartext host. Queries and fragments do not change the decision.
 */
export function isApprovedTransportDestination(url: string, expectedApiOrigin: string): boolean {
  const parsedUrl = parseUrl(url);
  if (!parsedUrl || parsedUrl.username || parsedUrl.password) {
    return false;
  }

  if (DOT_SEGMENT.test(url.split(/[?#]/, 1)[0] ?? '')) {
    return false;
  }

  const apiOrigin = parseUrl(expectedApiOrigin);
  if (!apiOrigin) return false;
  if (isLoopbackHost(parsedUrl.hostname) && isLoopbackHost(apiOrigin.hostname)) {
    return parsedUrl.protocol === 'http:' || parsedUrl.protocol === 'https:';
  }

  return parsedUrl.origin === apiOrigin.origin;
}

/**
 * WebSocket counterpart of isApprovedTransportDestination. The API is configured as HTTPS,
 * while the WebSocket transport uses WSS; compare their origins after normalizing that scheme.
 */
export function isApprovedWebSocketDestination(url: string, expectedApiOrigin: string): boolean {
  const parsedUrl = parseUrl(url);
  if (!parsedUrl || parsedUrl.username || parsedUrl.password) {
    return false;
  }

  const apiOrigin = parseUrl(expectedApiOrigin);
  if (!apiOrigin) return false;
  if (isLoopbackHost(parsedUrl.hostname) && isLoopbackHost(apiOrigin.hostname)) {
    return parsedUrl.protocol === 'ws:' || parsedUrl.protocol === 'wss:';
  }

  if (parsedUrl.protocol !== 'wss:' || apiOrigin.protocol !== 'https:') {
    return false;
  }

  return `https://${parsedUrl.host}` === apiOrigin.origin;
}
