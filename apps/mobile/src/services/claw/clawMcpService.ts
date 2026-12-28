import { clawApiRequest } from './clawRequest';
import type { McpServer, UserConnection } from './clawMcpTypes';

/** All registered MCP servers/connectors (the catalog). */
export function listMcpServers(): Promise<McpServer[]> {
  return clawApiRequest<McpServer[]>('/servers');
}

/** The current user's active MCP connections. */
export function listMcpConnections(userId: string): Promise<UserConnection[]> {
  return clawApiRequest<UserConnection[]>(`/users/${encodeURIComponent(userId)}/connections`, {
    userId,
  });
}
