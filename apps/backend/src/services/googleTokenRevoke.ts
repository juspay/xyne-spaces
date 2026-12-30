import type { UnreadableString } from '@xyne/spec';
import { sendExternal } from '@/services/encryption/egress';
import { runWithScopeParent } from '@/services/scopeContext';

/**
 * Revokes a desk mailbox's Google OAuth token (refresh or access), held sealed: it goes in the JSON body
 * (Google's revoke endpoint reads it there), opened only inside the seal. Only the status is read.
 * Throws on a non-2xx answer.
 */
export async function revokeGoogleToken(
  token: UnreadableString,
  source: { id: string; workspaceId: string },
): Promise<void> {
  const response = await runWithScopeParent({ kind: 'source', id: source.id }, () =>
    sendExternal({
      direct: { url: 'https://oauth2.googleapis.com/revoke', method: 'POST' },
      body: { token },
      workspaceId: source.workspaceId,
      timeoutMs: 15_000,
      operation: 'google-oauth.revoke',
    }),
  );
  if (response.status < 200 || response.status >= 300) {
    throw new Error(`Google token revoke answered ${response.status}`);
  }
}
