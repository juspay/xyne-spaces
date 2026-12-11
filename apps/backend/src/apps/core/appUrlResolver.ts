import { config } from '@/config/env';
import { db } from '@/database/client';
import { logger } from '@/utils/logger';
import { assertWebhookUrlSafe } from '@/utils/ssrfGuard';
import { internalFetch } from '@/utils/outboundHttp';

export interface ResolvedAppWebhook {
  url: string;
  isInternal: boolean;
}

/**
 * Resolve an app's dispatch URL. If the webhookUrl's host is present in the
 * internal host map (config.apps.internalHostMap, parsed from the
 * INTERNAL_APP_HOST_MAP stringified-JSON env var), rewrite it to the in-cluster
 * pod URL; otherwise pass the stored webhookUrl through unchanged.
 */
/**
 * True when this host is rewritten to an in-cluster pod URL, which also means
 * the SSRF guard is skipped for it. Callers that accept a URL from anyone other
 * than the app itself must check this — see dispatchAppFetch.
 */
export function isInternalMappedHost(host: string): boolean {
  return Boolean(config.apps.internalHostMap[host.trim().toLowerCase()]);
}

export function resolveAppWebhookUrl(webhookUrl: string): ResolvedAppWebhook {
  let parsed: URL;
  try {
    parsed = new URL(webhookUrl);
  } catch {
    throw new Error(`[APP-URL-RESOLVER] Invalid webhook URL: ${webhookUrl}`);
  }

  const host = parsed.hostname.toLowerCase();
  const internalBase = config.apps.internalHostMap[host];
  if (!internalBase) {
    return { url: webhookUrl, isInternal: false };
  }

  const resolved = `${internalBase}${parsed.pathname}${parsed.search}${parsed.hash}`;
  logger.debug('[APP-URL-RESOLVER] Resolved internal app webhook', {
    externalHost: host,
    resolvedUrl: resolved,
  });
  return { url: resolved, isInternal: true };
}

/** fetch to an in-cluster app: `url` must be on the pod base `webhookUrl`'s host maps to. */
export function internalAppFetch(webhookUrl: string, url: string, init: RequestInit): Promise<Response> {
  const base = config.apps.internalHostMap[new URL(webhookUrl).hostname.toLowerCase()] ?? '';
  return internalFetch(base, url, init);
}

/**
 * Resolve + guard an outbound app-webhook dispatch. If the host maps to an
 * internal pod URL, skip the SSRF guard (host from trusted config) and attach
 * the S2S key; otherwise run the SSRF guard. Caller MUST pass `redirect:
 * 'manual'` on its fetch.
 */
export async function prepareAppWebhookDispatch(
  webhookUrl: string,
  headers: Record<string, string> = {},
): Promise<{ url: string; headers: Record<string, string>; isInternal: boolean }> {
  const { url, isInternal } = resolveAppWebhookUrl(webhookUrl);
  if (!isInternal) {
    await assertWebhookUrlSafe(url);
  }
  return { url, headers, isInternal };
}

/**
 * An install may point its webhook at an internally mapped host (dispatched in-cluster
 * with the S2S key, no SSRF guard) only when its app's own webhook URL uses that host.
 */
export async function isInstallWebhookHostAllowed(webhookUrl: string, appId: string): Promise<boolean> {
  let host: string;
  try {
    host = new URL(webhookUrl).hostname.toLowerCase();
  } catch {
    return false;
  }
  if (!isInternalMappedHost(host)) return true;
  const app = await db.apps.findUnique({ where: { id: appId }, select: { webhookUrl: true } });
  if (!app?.webhookUrl) return false;
  try {
    return new URL(app.webhookUrl).hostname.toLowerCase() === host;
  } catch {
    return false;
  }
}
