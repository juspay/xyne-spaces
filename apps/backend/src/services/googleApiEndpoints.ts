/**
 * Where the Google clients used by Desk mailboxes send their requests. In production both
 * settings are empty and googleapis / google-auth-library use Google's own hosts; the test
 * stack points them at the Desk mock server (tools/xyne-automation/mock-server), so the real
 * connect, poll and send code runs against a fake Google.
 */

import type { OAuth2ClientOptions } from 'google-auth-library';
import { config } from '@/config/env';

function withoutTrailingSlash(url: string): string {
  return url.replace(/\/+$/, '');
}

/** The URL of a Gmail API path (e.g. /gmail/v1/users/me/messages/send), at GMAIL_API_BASE_URL when set. */
export function gmailApiUrl(path: string): string {
  const base = config.google.gmailApiBaseUrl;
  return `${base ? withoutTrailingSlash(base) : 'https://gmail.googleapis.com'}${path}`;
}

/** The Gmail API root when GMAIL_API_BASE_URL sets one; otherwise nothing. */
export function gmailRootUrlOption(): { rootUrl?: string } {
  const base = config.google.gmailApiBaseUrl;
  return base ? { rootUrl: `${withoutTrailingSlash(base)}/` } : {};
}

/** The OAuth endpoints when GOOGLE_OAUTH_BASE_URL sets a root, on Google's own paths; otherwise nothing. */
export function googleOAuthEndpointsOption(): Pick<OAuth2ClientOptions, 'endpoints'> {
  const base = config.google.oauthBaseUrl;
  if (!base) return {};
  const root = withoutTrailingSlash(base);
  return {
    endpoints: {
      oauth2AuthBaseUrl: `${root}/o/oauth2/v2/auth`,
      oauth2TokenUrl: `${root}/token`,
      oauth2RevokeUrl: `${root}/revoke`,
      tokenInfoUrl: `${root}/tokeninfo`,
      oauth2FederatedSignonPemCertsUrl: `${root}/oauth2/v1/certs`,
      oauth2FederatedSignonJwkCertsUrl: `${root}/oauth2/v3/certs`,
      oauth2IapPublicKeyUrl: `${root}/iap/verify/public_key`,
    },
  };
}

/** The origin of the configured Google sign-in page, when one is set: a redirect target like accounts.google.com. */
export function googleOAuthOrigin(): string | undefined {
  const base = config.google.oauthBaseUrl;
  if (!base) return undefined;
  try {
    return new URL(base).origin;
  } catch {
    return undefined;
  }
}
