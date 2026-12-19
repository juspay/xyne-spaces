import { useMemo } from 'react';
import { queries } from '../zero/queries';
import { toAgentThreadRows } from '../components/Chat/ChannelAgentThreads/ChannelAgentThreads.utils';
import type { AgentThreadRow } from '../components/Chat/ChannelAgentThreads/ChannelAgentThreads.types';
import { useQuery } from './useQuery';

export const useChannelAgentThreads = (channelId: string, enabled: boolean) => {
  const [threads] = useQuery(queries.channelAgentThreads({ channelId, isMember: true }), {
    enabled,
  });
  return threads;
};

export const useChannelAgentThreadRows = (
  channelId: string,
  enabled: boolean,
): { rows: AgentThreadRow[] } => {
  const threads = useChannelAgentThreads(channelId, enabled);
  const rows = useMemo(() => (enabled ? toAgentThreadRows(threads) : []), [enabled, threads]);
  return { rows };
};

export const useChannelHasAgentThreads = (channelId: string, enabled: boolean): boolean => {
  const [thread] = useQuery(queries.channelHasAgentThreads({ channelId }), { enabled });
  return enabled && thread !== undefined && thread !== null;
};
