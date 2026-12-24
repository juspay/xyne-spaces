import { useMemo } from 'react';
import { agentThreadsSince } from '@xyne/shared';
import { queries } from '../zero/queries';
import { toAgentThreadRows } from '../components/Chat/ChannelAgentThreads/ChannelAgentThreads.utils';
import type { AgentThreadRow } from '../components/Chat/ChannelAgentThreads/ChannelAgentThreads.types';
import { useQuery } from './useQuery';

const AGENT_THREADS_SINCE = agentThreadsSince(Date.now());

export const useChannelAgentThreads = (channelId: string, enabled: boolean) => {
  const [threads] = useQuery(
    queries.channelAgentThreads({ channelId, since: AGENT_THREADS_SINCE }),
    {
      enabled,
    },
  );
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
  const [participations] = useQuery(
    queries.myAgentThreadParticipations({ since: AGENT_THREADS_SINCE }),
    { enabled },
  );
  return useMemo(
    () => enabled && participations.some(participation => participation.channelId === channelId),
    [enabled, participations, channelId],
  );
};
