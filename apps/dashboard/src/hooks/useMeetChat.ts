import { useQuery, type UseQueryResult } from '@tanstack/react-query';
import { recordingService, type MeetChatMessage } from '../services/Recording/recordingService';

/**
 * A call's Google Meet chat, opened in this browser (recordingService.openMeetChat). Kept in
 * memory only, keyed by the call and how many messages it has, so newly delivered messages load.
 */
export const useMeetChat = (
  externalId: string | undefined,
  messageCount: number,
  enabled: boolean,
): UseQueryResult<MeetChatMessage[]> =>
  useQuery({
    queryKey: ['meet-chat', externalId, messageCount],
    enabled: enabled && !!externalId && messageCount > 0,
    queryFn: () => recordingService.openMeetChat(externalId!),
    staleTime: Infinity,
    retry: 1,
  });
