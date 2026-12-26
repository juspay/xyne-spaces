import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuth } from './useAuth';
import {
  deleteAgentMcpConnection,
  listAgentMcpConnections,
  syncAgentMcpConnectionTools,
  upsertAgentMcpConnection,
  type AgentMcpConnectionInput,
} from '../services/claw/clawMcpService';
import type { AgentMcpConnectionMeta } from '../services/claw/clawMcpTypes';

export const useClawAgentMcpConnections = (agent: { id: string; slug: string }) => {
  const agentSlug = agent.slug;
  const { user } = useAuth();
  const userId = user?.id;
  const queryClient = useQueryClient();
  const queryKey = ['claw-agent-mcp-connections', agentSlug, userId];
  const query = useQuery({
    queryKey,
    queryFn: () => listAgentMcpConnections(agentSlug, userId!),
    enabled: !!userId,
    staleTime: 60 * 1000,
  });
  const remove = useMutation({
    mutationFn: (connection: AgentMcpConnectionMeta) =>
      deleteAgentMcpConnection(agentSlug, userId!, connection.mcpServerType, connection.slug),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey });
    },
  });
  const save = useMutation({
    mutationFn: (input: AgentMcpConnectionInput) => upsertAgentMcpConnection(agent, userId!, input),
    onSuccess: saved => {
      void queryClient.invalidateQueries({ queryKey });
      // The new or replaced credentials' tools, into the catalog (silent, best-effort).
      void syncAgentMcpConnectionTools(agentSlug, userId!, saved.mcpServerType, saved.slug);
    },
  });
  return { ...query, remove, save };
};
