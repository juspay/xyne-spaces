import { useEffect } from 'react';
import { useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query';
import { useAuth } from './useAuth';
import {
  checkMcpHealth,
  listMcpAvailability,
  listMcpConnections,
  listMcpServers,
  syncMcpToolsAfterOAuthReturn,
  type McpAvailability,
} from '../services/claw/clawMcpService';
import { clawConnectionHeaders } from '../services/claw/clawDevice';
import type { HealthResult, McpServer, UserConnection } from '../services/claw/clawMcpTypes';

export interface ClawMcpData {
  servers: McpServer[];
  connections: UserConnection[];
  /** Per connector: your own credential, or one the org provides. */
  availability: McpAvailability[];
}

/**
 * Fetches the MCP catalog and the current user's connections from the claw-auth
 * backend in parallel (mirroring claw-auth's useMcpConnectors). "Connected" is
 * derived by cross-referencing connections against servers by `mcpServerId`.
 */
export const useClawMcp = (): UseQueryResult<ClawMcpData, Error> => {
  const { user } = useAuth();
  const userId = user?.id;
  const queryClient = useQueryClient();
  // An OAuth connect that landed back here: its connection's tools go into the catalog.
  useEffect(() => {
    if (!userId) return;
    void syncMcpToolsAfterOAuthReturn(userId).then(tried => {
      if (tried) void queryClient.invalidateQueries({ queryKey: ['claw-available-tools'] });
    });
  }, [userId, queryClient]);
  return useQuery({
    queryKey: ['claw-mcp', userId],
    queryFn: async (): Promise<ClawMcpData> => {
      const [servers, connections, availability] = await Promise.all([
        listMcpServers(),
        listMcpConnections(userId!),
        listMcpAvailability(userId!).catch(() => [] as McpAvailability[]),
      ]);
      return { servers, connections, availability };
    },
    enabled: !!userId,
    staleTime: 5 * 60 * 1000,
  });
};

/**
 * Health of one connected connector. A check evicts the connector's MCP session and
 * re-syncs its tools, so lists pass `check: false` and only show a cached result.
 * A live check needs the connector's `serverType`: this browser signs it (a `connection`
 * signature, owner "user"), without prompting; an unapproved browser fails with HttpError
 * "device-not-approved" (isClawDeviceNotApproved), approved from a click.
 */
export const useMcpHealth = (
  connectionId: string | undefined,
  { check = true, serverType }: { check?: boolean; serverType?: string | undefined } = {},
): UseQueryResult<HealthResult, Error> => {
  const { user } = useAuth();
  const userId = user?.id;
  return useQuery({
    queryKey: ['claw-mcp-health', connectionId],
    queryFn: async () =>
      checkMcpHealth(
        userId!,
        connectionId!,
        await clawConnectionHeaders({ server: serverType!, owner: 'user', action: 'health' }),
      ),
    enabled: check && !!userId && !!connectionId && !!serverType,
    staleTime: 60 * 1000,
    retry: false,
  });
};
