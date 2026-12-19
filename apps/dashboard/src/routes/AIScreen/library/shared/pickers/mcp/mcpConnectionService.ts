import { clawApiRequest } from '@/services/claw/clawRequest';
import { appHandback } from '@/services/claw/clawOAuthHandback';
import { currentOAuthReturnTo } from './oauthReturnTo';
import { createMcpConnection } from '@/services/claw/clawMcpService';
import type { CredentialField, McpServer } from '@/services/claw/clawMcpTypes';
import { openOAuthConsent } from './openOAuthConsent';

export function getCredentialFields(): Promise<Record<string, CredentialField[]>> {
  return clawApiRequest<Record<string, CredentialField[]>>('/servers/credential-fields');
}

async function startOAuth(userId: string, serverType: string): Promise<{ authUrl: string }> {
  return clawApiRequest<{ authUrl: string }>(
    `/users/${encodeURIComponent(userId)}/oauth/${encodeURIComponent(serverType)}/authorize`,
    {
      method: 'POST',
      userId,
      body: JSON.stringify({ returnTo: currentOAuthReturnTo(), app: await appHandback() }),
    },
  );
}

export type ConnectStrategy = 'auto' | 'oauth' | 'credentials';

export function connectStrategyFor(server: McpServer): ConnectStrategy {
  if (server.type === 'xyne-spaces') return 'auto';
  if (server.type === 'google' || server.type === 'microsoft' || server.oauth) return 'oauth';
  return 'credentials';
}

export async function connectMcpServer(
  userId: string,
  server: McpServer,
  credentials: Record<string, string>,
): Promise<{ redirected: boolean }> {
  if (connectStrategyFor(server) === 'oauth') {
    const { authUrl } = await startOAuth(userId, server.type);
    openOAuthConsent(authUrl);
    return { redirected: true };
  }
  await createMcpConnection(userId, server.id, credentials);
  return { redirected: false };
}
