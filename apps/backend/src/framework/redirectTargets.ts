import type { Request } from 'express';
import { config } from '@/config/env';
import { googleOAuthOrigin } from '@/services/googleApiEndpoints';
import { getBackendUrl, getFrontendUrl, isTrustedOriginalHostname } from '@/utils/publicUrls';

/**
 * Where a typed route may send the browser (`redirect(url)`): stops a route from being used as an
 * open redirect to a look-alike site. The same functions that build the targets decide here, so
 * the check cannot drift from them:
 * - a path on this site (`/settings`, never `//host` or a backslash);
 * - this request's frontend or backend (getFrontendUrl / getBackendUrl), the configured frontends,
 *   the login's allowed return origins (ALLOWED_REDIRECT_ORIGINS, the `redirect_to` a login may
 *   come back to), and any host of a trusted domain (TRUSTED_ORIGINAL_HOST_DOMAINS);
 * - a sign-in page of an OAuth provider the app uses.
 */
const OAUTH_PROVIDER_HOSTS = new Set([
  'accounts.google.com',
  'login.microsoftonline.com',
  'slack.com',
  'www.facebook.com',
  'facebook.com',
  'api.instagram.com',
  'www.instagram.com',
]);

function originOf(url: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    return new URL(url).origin;
  } catch {
    return undefined;
  }
}

function sameSite(req: Request): Set<string> {
  const origins = new Set<string>();
  for (const url of [
    (() => { try { return getFrontendUrl(req); } catch { return undefined; } })(),
    (() => { try { return getBackendUrl(req); } catch { return undefined; } })(),
    config.frontendUrl,
    config.slackFrontendUrl,
    ...config.allowedRedirectOrigins.split(',').map((origin: string) => origin.trim()),
    // The Google sign-in page when GOOGLE_OAUTH_BASE_URL replaces accounts.google.com (test stack).
    googleOAuthOrigin(),
  ]) {
    const origin = originOf(url);
    if (origin) origins.add(origin);
  }
  return origins;
}

export function isAllowedRedirect(url: string, req: Request): boolean {
  if (url.startsWith('/')) return !url.startsWith('//') && !url.includes('\\') && !/[\r\n]/.test(url);
  let target: URL;
  try {
    target = new URL(url);
  } catch {
    return false;
  }
  if (target.protocol !== 'https:' && target.protocol !== 'http:') return false;
  if (target.username || target.password) return false;
  if (sameSite(req).has(target.origin)) return true;
  if (target.protocol === 'https:' && isTrustedOriginalHostname(target.hostname)) return true;
  return target.protocol === 'https:' && OAUTH_PROVIDER_HOSTS.has(target.hostname);
}
