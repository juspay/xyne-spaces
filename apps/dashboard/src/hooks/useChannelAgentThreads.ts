import { queries } from '../zero/queries';
import { useQuery } from './useQuery';

export const useChannelAgentThreads = (channelId: string, enabled: boolean) => {
  const [threads] = useQuery(queries.channelAgentThreads({ channelId, isMember: true }), {
    enabled,
  });
  return threads;
};
