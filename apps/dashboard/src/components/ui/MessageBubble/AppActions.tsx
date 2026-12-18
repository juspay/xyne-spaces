import React, { useState } from 'react';
import type { AppAction, ActionedItem } from '../../../utils/markdownAppActions';
import { conversationService } from '../../../services/Chat/conversationService';
import { toast } from 'sonner';
import { CARD_PRIMARY_BUTTON } from '../../flowUI/nodes/cardPrimitives';

const formatActionedAt = (value: string): string => {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString(undefined, {
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
  });
};

interface AppActionsProps {
  appActions: AppAction[];
  actioned: ActionedItem[];
  messageId: string;
  conversationId: string;
}

export const AppActions: React.FC<AppActionsProps> = ({
  appActions,
  actioned,
  messageId,
  conversationId,
}) => {
  const [loadingAction, setLoadingAction] = useState<string | null>(null);

  const handleClick = async (action: AppAction) => {
    setLoadingAction(action.actionId);
    try {
      await conversationService.dispatchAppAction({
        actionId: action.actionId,
        actionableUrl: action.actionableUrl,
        context: action.context ?? {},
        messageId,
        conversationId,
      });
      toast.success(`"${action.label}" completed`);
    } catch (error) {
      toast.error(`Action failed: ${error instanceof Error ? error.message : 'Unknown error'}`);
    } finally {
      setLoadingAction(null);
    }
  };

  if (appActions.length === 0 && actioned.length === 0) return null;

  return (
    <div className='mt-1 flex flex-wrap items-center gap-2'>
      {actioned.map(item => (
        <span key={item.actionId} className='inline-flex items-center gap-2 text-xs'>
          <span
            className='rounded px-1.5 py-px font-medium leading-[18px]'
            style={{ backgroundColor: `${item.color}1a`, color: item.color }}
          >
            {item.label}
          </span>
          <span className='text-muted-foreground'>{formatActionedAt(item.actionedAt)}</span>
        </span>
      ))}

      {appActions.map(action => {
        const isLoading = loadingAction === action.actionId;

        return (
          <button
            key={action.actionId}
            onClick={() => void handleClick(action)}
            data-track-category='MESSAGE'
            data-track-name='CLICK_APP_ACTION'
            data-track-metadata={JSON.stringify({ actionId: action.actionId })}
            disabled={isLoading || loadingAction !== null}
            className={CARD_PRIMARY_BUTTON}
          >
            {isLoading ? 'Processing...' : action.label}
          </button>
        );
      })}
    </div>
  );
};
