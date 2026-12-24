import { useCallback } from 'react';
import { toast } from 'sonner';
import { mutators } from '../zero/mutators';
import { useZero } from './useZero';
import { logger, Event } from '../utils/logger';

export function useUpdateThreadTitle(): (conversationId: string, title: string) => Promise<void> {
  const zero = useZero();

  return useCallback(
    async (conversationId: string, title: string): Promise<void> => {
      const trimmed = title.trim();
      try {
        const result = await zero.mutate(
          mutators.conversations.updateTitle({ conversationId, title: trimmed || null }),
        ).server;
        if (result.type === 'error') {
          throw new Error(result.error?.message ?? 'Failed to rename thread');
        }
      } catch (error) {
        logger.error(Event.THREAD_TITLE_UPDATE_FAILED, { conversationId, error });
        toast.error("Couldn't rename this thread. Try again.");
      }
    },
    [zero],
  );
}
