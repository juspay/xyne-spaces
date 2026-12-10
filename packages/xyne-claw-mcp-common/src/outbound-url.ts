/**
 * assertSafeOutboundUrl: allows http(s) URLs whose host is not a private,
 * loopback, link-local or metadata address, or whose origin is in
 * OUTBOUND_PRIVATE_ORIGIN_ALLOWLIST. Allows loopback outside production.
 */
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { isBlockedIpAddress } from "xyne-claw-shared/mcp/safe-fetch";

/** True for private, loopback, link-local, metadata and other non-public addresses (one list: safe-fetch.ts). */
export const isBlockedAddress = isBlockedIpAddress;

function toOrigin(raw: string): string | null {
  try {
    return new URL(raw).origin;
  } catch {
    return null;
  }
}

function allowlistedOrigin(rawUrl: string): boolean {
  const origin = toOrigin(rawUrl);
  if (!origin) return false;
  return (process.env["OUTBOUND_PRIVATE_ORIGIN_ALLOWLIST"] ?? "")
    .split(",")
    .map((e) => toOrigin(e.trim()))
    .includes(origin);
}

export async function assertSafeOutboundUrl(rawUrl: string): Promise<void> {
  const isProd = process.env["NODE_ENV"] === "production";
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error("Invalid request URL");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new Error(`Unsupported URL protocol: ${parsed.protocol}`);
  const host = parsed.hostname.replace(/^\[|\]$/g, "");
  if (!host) throw new Error("Missing request hostname");
  const loopback = host === "localhost" || host === "::1" || /^127\./.test(host);
  if (!isProd && loopback) return;
  if (allowlistedOrigin(rawUrl)) return;
  if (isIP(host)) {
    if (isBlockedAddress(host)) throw new Error(`Blocked destination address: ${host}`);
    return;
  }
  const resolved = await lookup(host, { all: true, verbatim: true });
  if (resolved.length === 0) throw new Error(`Could not resolve hostname: ${host}`);
  for (const { address } of resolved) {
    if (!isProd && (/^127\./.test(address) || address === "::1")) continue;
    if (isBlockedAddress(address)) throw new Error(`Blocked destination address: ${address}`);
  }
}
