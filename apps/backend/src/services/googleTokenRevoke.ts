import { sendExternal } from '@/services/encryption/egress';

/**
 * Revokes a Google OAuth token (refresh or access) through the egress gateway when it is on. The
 * token goes in the JSON body, never the URL (Google's revoke endpoint reads it there too); only
 * the status is read. Throws on a non-2xx answer, as the SDK's revokeToken did.
 */
export async function revokeGoogleToken(token: string): Promise<void> {
  const response = await sendExternal({
    direct: { url: 'https://oauth2.googleapis.com/revoke', method: 'POST' },
    body: { token },
    timeoutMs: 15_000,
    operation: 'google-oauth.revoke',
  });
  if (response.status < 200 || response.status >= 300) {
    throw new Error(`Google token revoke answered ${response.status}`);
  }
}
