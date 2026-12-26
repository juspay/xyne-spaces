import { clawApiRequest } from '@/services/claw/clawRequest';
import { createMcpConnection, startMcpOAuth } from '@/services/claw/clawMcpService';
import type { CredentialField, McpServer } from '@/services/claw/clawMcpTypes';
import { openOAuthConsent } from './openOAuthConsent';

export function getCredentialFields(): Promise<Record<string, CredentialField[]>> {
  return clawApiRequest<Record<string, CredentialField[]>>('/servers/credential-fields');
}

export type ConnectStrategy = 'oauth' | 'credentials';

export function connectStrategyFor(server: McpServer): ConnectStrategy {
  if (server.type === 'google' || server.type === 'microsoft' || server.oauth) return 'oauth';
  return 'credentials';
}

export async function connectMcpServer(
  userId: string,
  server: McpServer,
  credentials: Record<string, string>,
): Promise<{ redirected: boolean }> {
  if (connectStrategyFor(server) === 'oauth') {
    const authUrl = await startMcpOAuth(userId, server.type);
    openOAuthConsent(authUrl);
    return { redirected: true };
  }
  await createMcpConnection(userId, server.id, credentials);
  return { redirected: false };
}
