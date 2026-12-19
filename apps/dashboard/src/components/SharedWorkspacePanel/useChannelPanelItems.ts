import { useMemo } from 'react';
import { queries } from '../../zero/queries';
import { useCachedQuery } from '../../hooks/useCachedQuery';
import type { ConversationArtifact } from '../../services/XyneAI/XyneAIArtifactsService';
import { channelFileItem, channelLinkItem } from './SharedWorkspacePanel.utils';
import { isWebUrl } from '../../utils/safeUrl';

const FILE_LIMIT = 50;

export interface ChannelPanelItems {
  items: ConversationArtifact[];
  isLoading: boolean;
}

export function useChannelPanelItems(channelId: string | null): ChannelPanelItems {
  const enabled = channelId !== null;
  const [files, filesDetails] = useCachedQuery(
    queries.getConversationAttachementsV2({
      channelId: channelId ?? '',
      limit: FILE_LIMIT,
      start: null,
      direction: 'forward',
    }),
    { enabled },
  );
  const [links, linksDetails] = useCachedQuery(
    queries.channelLinks({ channelId: channelId ?? '' }),
    { enabled },
  );
  const items = useMemo(
    () =>
      enabled
        ? [
            ...files.filter(file => !file.isDeleted).map(channelFileItem),
            ...links.filter(link => isWebUrl(link.url)).map(channelLinkItem),
          ]
        : [],
    [enabled, files, links],
  );
  const isLoading =
    enabled &&
    items.length === 0 &&
    (filesDetails.type !== 'complete' || linksDetails.type !== 'complete');
  return { items, isLoading };
}
