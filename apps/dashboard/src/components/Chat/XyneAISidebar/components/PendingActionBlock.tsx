import { useEffect, useState } from 'react';
import type { ReactElement } from 'react';
import { Loader2, Check, CheckCheck, X, Shield } from 'lucide-react';
import type { PendingAction } from '../utils/XyneAITypes';
import { humanizeToolName } from './activityShared';
import {
  getStoredPendingActionResolution,
  subscribeToPendingActionResolutions,
} from '../../../../services/XyneAI/XyneAIPendingActionStore';
import { useUser } from '../../../../hooks/useUsers';
import { useChannel } from '../../../../hooks/useChannels';
import { useChannelDisplayName } from '../../../../hooks/useChannelDisplayName';
import { useAuthContextValues } from '../../../../hooks/useAuth';
import { getUserDisplayName } from '../../../../utils/userDisplayName';
import { isDMChannel } from '../../ChatDirectory/ChatDirectory.utils';

interface PendingActionBlockProps {
  actions: PendingAction[];
  onApprove?: (action: PendingAction, index: number) => Promise<void> | void;
  onDecline?: (action: PendingAction, index: number) => Promise<void> | void;
  onApproveAndContinue?: (action: PendingAction, index: number) => Promise<void> | void;
}

export function PendingActionBlock({
  actions,
  onApprove,
  onDecline,
  onApproveAndContinue,
}: PendingActionBlockProps): ReactElement {
  return (
    <div className='space-y-2'>
      {actions.map((action, i) => (
        <PendingActionItem
          key={action.id || `${action.serverType}-${action.tool}-${i}`}
          action={action}
          index={i}
          onApprove={onApprove}
          onDecline={onDecline}
          onApproveAndContinue={onApproveAndContinue}
        />
      ))}
    </div>
  );
}

/** The agent's own send: its parameters hold only ids. */
const BOT_SEND_TOOLS = ['apps-send-message', 'spaces-send-message'];

/** Who the agent's own message reaches: the first target that is set, as claw-auth sends it (lib/bot-send.ts botSendTarget). */
function BotSendRecipient({ params }: { params: PendingAction['params'] }): ReactElement {
  const id = (key: string): string => {
    const value = params[key];
    return typeof value === 'string' ? value.trim() : '';
  };
  const inThread = !id('targetUserId') && !id('targetChannelId') && !!id('conversationId');
  const channelId = id('targetUserId') || inThread ? '' : id('targetChannelId') || id('channelId');
  const { userID } = useAuthContextValues();
  const channel = useChannel(channelId);
  // Spaces takes a person's id as a channel too: the bot's DM with them.
  const person = useUser(id('targetUserId') || channelId);
  const isPerson = !!id('targetUserId') || (!channel && !!person);
  const { displayName } = useChannelDisplayName(channel, userID);
  const isDm = !!channel && isDMChannel(channel.scopeType);
  const channelName = channel ? `${isDm ? '' : '#'}${displayName}` : "a channel you can't see";
  const personName = person
    ? `${getUserDisplayName(person)} (${person.email})`
    : "a person who isn't in this workspace";
  return (
    <div className='mb-2 text-[11px] text-muted-foreground' data-testid='bot-send-recipient'>
      To:{' '}
      <span className='text-foreground'>
        {isPerson ? personName : inThread ? 'another thread' : channelName}
      </span>
    </div>
  );
}

interface PendingActionItemProps {
  action: PendingAction;
  index: number;
  onApprove?: ((action: PendingAction, index: number) => Promise<void> | void) | undefined;
  onDecline?: ((action: PendingAction, index: number) => Promise<void> | void) | undefined;
  onApproveAndContinue?:
    | ((action: PendingAction, index: number) => Promise<void> | void)
    | undefined;
}

function PendingActionItem({
  action,
  index,
  onApprove,
  onDecline,
  onApproveAndContinue,
}: PendingActionItemProps): ReactElement {
  const [state, setState] = useState<
    'idle' | 'running' | 'continuing' | 'approved' | 'declined' | 'error'
  >(action.resolution ?? 'idle');
  const busy = state === 'running' || state === 'continuing';
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const syncResolution = (): void => {
      setState(action.resolution ?? getStoredPendingActionResolution(action.id) ?? 'idle');
      setError(null);
    };
    syncResolution();
    return subscribeToPendingActionResolutions(syncResolution);
  }, [action.id, action.resolution]);

  const handleApprove = async (): Promise<void> => {
    if (!onApprove) return;
    setState('running');
    setError(null);
    try {
      await onApprove(action, index);
      setState('approved');
    } catch (err) {
      setState('error');
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleApproveAndContinue = async (): Promise<void> => {
    if (!onApproveAndContinue) return;
    setState('continuing');
    setError(null);
    try {
      await onApproveAndContinue(action, index);
      setState('approved');
    } catch (err) {
      setState('error');
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleDecline = async (): Promise<void> => {
    if (!onDecline) return;
    setState('running');
    setError(null);
    try {
      await onDecline(action, index);
      setState('declined');
    } catch (err) {
      setState('error');
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  if (state === 'approved') {
    return (
      <div className='flex items-center gap-2 py-1 text-[11px]'>
        <Check size={12} className='text-emerald-500' />
        <span className='text-muted-foreground'>{humanizeToolName(action.tool)}</span>
        <span className='text-emerald-600'>approved</span>
      </div>
    );
  }

  if (state === 'declined') {
    return (
      <div className='flex items-center gap-2 py-1 text-[11px]'>
        <X size={12} className='text-muted-foreground' />
        <span className='text-muted-foreground'>{humanizeToolName(action.tool)}</span>
        <span className='text-muted-foreground/70'>declined</span>
      </div>
    );
  }

  return (
    <div className='py-2'>
      {/* Header */}
      <div className='flex items-center gap-2 mb-2'>
        <Shield size={12} className='text-yellow-500' />
        <span className='text-[11px] text-muted-foreground'>
          The agent wants to{' '}
          <span className='text-foreground'>{humanizeToolName(action.tool)}</span>
        </span>
      </div>

      {BOT_SEND_TOOLS.includes(action.tool) && <BotSendRecipient params={action.params} />}

      {/* Params preview */}
      <pre className='mb-2 max-h-32 overflow-auto whitespace-pre-wrap break-all rounded bg-muted px-2 py-1.5 font-mono text-[10px] text-muted-foreground'>
        {JSON.stringify(action.params, null, 2)}
      </pre>

      {/* Error message */}
      {error && <div className='mb-2 text-[10px] text-destructive'>{error}</div>}

      {/* Action buttons */}
      <div className='flex items-center gap-2'>
        <button
          onClick={() => void handleApprove()}
          data-ph-capture-attribute-track-id='approve_pending_action'
          disabled={busy}
          className='inline-flex items-center gap-1 rounded bg-emerald-600 px-2.5 py-1 text-[10px] font-medium text-white transition hover:bg-emerald-700 disabled:opacity-50'
          type='button'
          data-track-category='XyneAI'
          data-track-name='approve-action'
          data-track-metadata={JSON.stringify({ tool: action.tool, serverType: action.serverType })}
        >
          {state === 'running' ? (
            <Loader2 size={10} className='animate-spin' />
          ) : (
            <Check size={10} />
          )}
          Approve
        </button>
        {onApproveAndContinue && (
          <button
            onClick={() => void handleApproveAndContinue()}
            data-ph-capture-attribute-track-id='approve_continue_pending_action'
            disabled={busy}
            className='inline-flex items-center gap-1 rounded border border-emerald-600/40 px-2.5 py-1 text-[10px] font-medium text-emerald-700 transition hover:bg-emerald-600/10 disabled:opacity-50 dark:text-emerald-400'
            type='button'
            data-track-category='XyneAI'
            data-track-name='approve-continue-action'
            data-track-metadata={JSON.stringify({
              tool: action.tool,
              serverType: action.serverType,
            })}
            data-testid='approve-continue-action'
          >
            {state === 'continuing' ? (
              <Loader2 size={10} className='animate-spin' />
            ) : (
              <CheckCheck size={10} />
            )}
            Approve and continue
          </button>
        )}
        <button
          onClick={() => void handleDecline()}
          data-ph-capture-attribute-track-id='decline_pending_action'
          disabled={busy}
          className='inline-flex items-center gap-1 rounded bg-secondary px-2.5 py-1 text-[10px] text-secondary-foreground transition hover:bg-secondary/80 disabled:opacity-50'
          type='button'
          data-track-category='XyneAI'
          data-track-name='decline-action'
          data-track-metadata={JSON.stringify({ tool: action.tool, serverType: action.serverType })}
        >
          <X size={10} />
          Decline
        </button>
      </div>
    </div>
  );
}
