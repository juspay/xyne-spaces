import { useQuery, UseQueryResult } from '@tanstack/react-query';
import { apiInstance } from '../services/clients/apiClient';
import { usePollWhenShown } from './usePageCoverage';

export interface AssignmentQueue {
  total: number;
  items: Array<{ ticketId: string; queuedAt: number }>;
}

export const useAssignmentQueue = (userGroupId: string): UseQueryResult<AssignmentQueue> => {
  const queryKey = ['assignment-queue', userGroupId];
  const shown = usePollWhenShown(queryKey);
  return useQuery({
    queryKey,
    queryFn: async (): Promise<AssignmentQueue> => {
      const res = await apiInstance.get<AssignmentQueue>(
        `/user-groups/${userGroupId}/assignment-queue`,
      );
      return res.data;
    },
    refetchInterval: () => (shown() ? 15_000 : false),
    refetchOnWindowFocus: () => shown(),
    refetchOnReconnect: () => shown(),
  });
};
