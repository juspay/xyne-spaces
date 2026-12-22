import type { LookupAddress, LookupAllOptions, LookupOneOptions, LookupOptions } from 'node:dns';

// The module object itself (not an import wrapper), so net and fetch see the patched lookup.
import dns = require('node:dns');

// Headed runs (run-test.sh --headed) run Gauge and the browser on the host, against the Docker
// test stack. The dashboard bundle and the stack's URLs use the compose service names
// (backend, dashboard, sync-engine, desk-mock-server...), and the runner publishes each of those
// services on the same port on the host. XYNE_HOST_MAP lists the names to send to 127.0.0.1, so
// Node (API calls, fetch) and Chromium reach the services as they do inside the stack.
// Unset (every Docker or remote run) changes nothing.

const LOOPBACK: LookupAddress = { address: '127.0.0.1', family: 4 };

function mappedHosts(): Set<string> {
  return new Set(
    (process.env.XYNE_HOST_MAP ?? '')
      .split(',')
      .map((host) => host.trim())
      .filter(Boolean)
  );
}

type LookupCallback = (
  error: NodeJS.ErrnoException | null,
  address: string | LookupAddress[],
  family?: number
) => void;

let installed = false;

/** Sends Node's lookups of the XYNE_HOST_MAP names to 127.0.0.1. Safe to call more than once. */
export function installHostMap(): void {
  const hosts = mappedHosts();
  if (installed || hosts.size === 0) return;
  installed = true;

  const lookup = dns.lookup;
  const patched = (
    hostname: string,
    options: number | LookupOptions | LookupCallback,
    callback?: LookupCallback
  ): void => {
    const done = typeof options === 'function' ? options : callback;
    if (!hosts.has(hostname) || !done) {
      Reflect.apply(
        lookup,
        dns,
        [hostname, options, callback].filter((arg) => arg !== undefined)
      );
      return;
    }
    const all = typeof options === 'object' && options.all === true;
    process.nextTick(() =>
      all ? done(null, [LOOPBACK]) : done(null, LOOPBACK.address, LOOPBACK.family)
    );
  };
  Object.assign(dns, { lookup: patched });

  const lookupPromise = dns.promises.lookup;
  Object.assign(dns.promises, {
    lookup: (hostname: string, options?: number | LookupOneOptions | LookupAllOptions) => {
      if (!hosts.has(hostname)) return lookupPromise(hostname, options as LookupOptions);
      const all = typeof options === 'object' && options.all === true;
      return Promise.resolve(all ? [LOOPBACK] : LOOPBACK);
    },
  });
}

/** Chromium's flag that resolves the XYNE_HOST_MAP names to 127.0.0.1, if any are set. */
export function hostResolverRulesArgs(): string[] {
  const hosts = [...mappedHosts()];
  if (hosts.length === 0) return [];
  return [`--host-resolver-rules=${hosts.map((host) => `MAP ${host} 127.0.0.1`).join(', ')}`];
}
