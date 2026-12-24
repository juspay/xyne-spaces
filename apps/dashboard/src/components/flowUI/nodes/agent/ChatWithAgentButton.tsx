import React from 'react';
import { MessageSquare } from 'lucide-react';
import { cn } from '../../../../utils/classNames';
import { useOpenAgentChat } from '../../../../hooks/useOpenAgentChat';
import { CARD_PRIMARY_BUTTON } from '../cardPrimitives';

export const ChatWithAgentButton: React.FC<{
  slug: string;
  label?: string;
  className?: string;
}> = ({ slug, label = 'Chat with agent', className }) => {
  const { canOpenAgentChat, openAgentChat } = useOpenAgentChat();

  if (!canOpenAgentChat) {
    return null;
  }

  return (
    <button
      type='button'
      onClick={(event): void => {
        event.stopPropagation();
        openAgentChat(slug);
      }}
      className={cn(CARD_PRIMARY_BUTTON, 'shrink-0', className)}
      data-track-category='AGENT_ARTIFACT'
      data-track-name='CLICK_CHAT_WITH_AGENT'
    >
      <MessageSquare size={14} className='shrink-0' aria-hidden />
      {label}
    </button>
  );
};
