/** Which hosts and addresses an outside request may reach. */
import { promises as dns } from 'node:dns';
import { BlockList, isIP } from 'node:net';

export class SsrfBlockedError extends Error {
  public override readonly name = 'SsrfBlockedError';
  public readonly host: string;
  public readonly resolvedAddress: string | null;
  public constructor(host: string, resolvedAddress: string | null, reason: string) {
    super(
      `Refusing to connect to ${host}${resolvedAddress ? ` (${resolvedAddress})` : ''}: ${reason}`,
    );
    this.host = host;
    this.resolvedAddress = resolvedAddress;
  }
}

const blockedV4 = new BlockList();
blockedV4.addRange('0.0.0.0', '0.255.255.255');
blockedV4.addRange('10.0.0.0', '10.255.255.255');
blockedV4.addRange('100.64.0.0', '100.127.255.255');
blockedV4.addRange('127.0.0.0', '127.255.255.255');
blockedV4.addRange('169.254.0.0', '169.254.255.255');
blockedV4.addRange('172.16.0.0', '172.31.255.255');
blockedV4.addRange('192.0.0.0', '192.0.0.255');
blockedV4.addRange('192.168.0.0', '192.168.255.255');
blockedV4.addRange('198.18.0.0', '198.19.255.255');
blockedV4.addRange('224.0.0.0', '239.255.255.255');
blockedV4.addRange('240.0.0.0', '255.255.255.255');

const blockedV6 = new BlockList();
blockedV6.addAddress('::', 'ipv6');
blockedV6.addAddress('::1', 'ipv6');
blockedV6.addSubnet('fc00::', 7, 'ipv6');
blockedV6.addSubnet('fe80::', 10, 'ipv6');
blockedV6.addSubnet('ff00::', 8, 'ipv6');
blockedV6.addSubnet('64:ff9b::', 96, 'ipv6');
blockedV6.addSubnet('64:ff9b:1::', 48, 'ipv6');
blockedV6.addSubnet('2002::', 16, 'ipv6');
blockedV6.addSubnet('::', 96, 'ipv6');
blockedV6.addSubnet('2001:db8::', 32, 'ipv6');
blockedV6.addSubnet('100::', 64, 'ipv6');

function ipv4FromMapped(addr: string): string | null {
  const lower = addr.toLowerCase();
  const dotted = lower.match(/^::ffff:((?:\d{1,3}\.){3}\d{1,3})$/);
  if (dotted?.[1]) return dotted[1];
  const hex = lower.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (!hex?.[1] || !hex[2]) return null;
  const upper = parseInt(hex[1], 16);
  const lowerGroup = parseInt(hex[2], 16);
  return `${upper >> 8}.${upper & 0xff}.${lowerGroup >> 8}.${lowerGroup & 0xff}`;
}

function isBlockedAddress(addr: string, family: 4 | 6): boolean {
  if (family === 4) return blockedV4.check(addr);
  const mapped = ipv4FromMapped(addr);
  return mapped ? blockedV4.check(mapped) : blockedV6.check(addr, 'ipv6');
}

export interface HostRules {
  /** Skips every host check. For local development only. */
  allowPrivateHosts: boolean;
  /** Lower-case host name endings to refuse. */
  blockedHostSuffixes: readonly string[];
  /** Lower-case host names to refuse. */
  blockedHosts: readonly string[];
}

function isBlockedHostname(host: string, rules: HostRules): boolean {
  const lower = host.toLowerCase().replace(/\.$/, '');
  if (lower === 'localhost' || lower === 'metadata.google.internal' || lower === 'instance-data') return true;
  if (lower.endsWith('.local')) return true;
  if (rules.blockedHosts.includes(lower)) return true;
  return rules.blockedHostSuffixes.some((suffix) => lower === suffix || lower.endsWith(suffix));
}

/** Addresses that passed the check: the only ones a connection may use. */
export interface PinnedHost {
  family: 4 | 6;
  addresses: string[];
}

/** `URL.hostname` keeps the brackets around an IPv6 literal. */
export function bareHost(hostname: string): string {
  return hostname.replace(/^\[(.*)\]$/, '$1');
}

/**
 * Checks `hostname` and returns the addresses that passed, so the caller can connect to exactly
 * those instead of resolving again (DNS rebinding). Null when the checks are off.
 */
export async function resolvePublicHost(hostname: string, rules: HostRules): Promise<PinnedHost | null> {
  if (rules.allowPrivateHosts) return null;

  const host = bareHost(hostname.trim());
  if (!host) throw new SsrfBlockedError(hostname, null, 'empty host');
  if (isBlockedHostname(host, rules)) {
    throw new SsrfBlockedError(host, null, 'hostname maps to an internal-only address');
  }

  const literal = isIP(host);
  if (literal === 4 || literal === 6) {
    if (isBlockedAddress(host, literal)) {
      throw new SsrfBlockedError(host, host, 'private / loopback / link-local address');
    }
    return { family: literal, addresses: [host] };
  }

  const [v4, v6] = await Promise.all([
    dns.resolve4(host).catch(() => [] as string[]),
    dns.resolve6(host).catch(() => [] as string[]),
  ]);
  if (v4.length === 0 && v6.length === 0) {
    throw new SsrfBlockedError(host, null, 'no DNS records (hostname does not resolve)');
  }
  // One internal address refuses the whole name.
  for (const [addresses, family] of [[v4, 4], [v6, 6]] as const) {
    const internal = addresses.find((address) => isBlockedAddress(address, family));
    if (internal) throw new SsrfBlockedError(host, internal, 'resolves to a private / loopback / link-local address');
  }
  return v4.length > 0 ? { family: 4, addresses: v4 } : { family: 6, addresses: v6 };
}
