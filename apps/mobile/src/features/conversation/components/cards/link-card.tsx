import { memo, type ReactElement } from 'react';

import { LinkPreviewCard } from '@/src/features/chat/v2/components/chat/link-preview-card';
import { useChatRenderTokens } from '@/src/features/chat/v2/components/chat/message-row';
import type { LinkPreview } from '@/src/features/chat/v2/paint/chatPaint.types';

type LinkCardProps = {
  preview: LinkPreview;
};

/**
 * A link in a message, as the classic card draws it but outside any bubble:
 * no own-message colours, and its own surface so it still reads as a card on
 * the flat layout.
 */
export const LinkCard = memo(function LinkCard({ preview }: LinkCardProps): ReactElement {
  const { ambientAccentColor, mutedForeground } = useChatRenderTokens();
  return (
    <LinkPreviewCard
      preview={preview}
      isCurrentUser={false}
      mutedForeground={mutedForeground}
      accentColor={ambientAccentColor}
      surfaceClassName='bg-spaces-surface'
    />
  );
});
