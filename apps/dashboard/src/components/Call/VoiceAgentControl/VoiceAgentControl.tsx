import { useEffect } from 'react';
import { useSelector } from '@xstate/react';
import { toast } from 'sonner';
import { roomActor } from '../../../machines/roomMachine';
import { cn } from '../../../utils/classNames';
import {
  sendVoiceAgentCommand,
  useVoiceAgentControl,
  watchVoiceAgents,
  type VoiceAgentCommand,
} from '../../../stores/voiceAgentStore';

interface VoiceAgentControlProps {
  /** The agent's LiveKit identity (agent-voice-*). */
  agent: string;
  agentName: string;
  /** The local user hosts the call: they can take the agent without asking. */
  isHost: boolean;
}

const BUTTON =
  'flex h-7 items-center rounded-full px-2.5 text-xs font-medium text-white outline-hidden transition-colors hover:bg-white/15 focus-visible:ring-2 focus-visible:ring-white/60';

/**
 * Who a voice agent is talking with, on its tile: take it when it's free, ask the owner for it,
 * or (as the owner) let it go and answer requests. Only the owner is heard by the agent.
 */
export function VoiceAgentControl({
  agent,
  agentName,
  isHost,
}: VoiceAgentControlProps): React.ReactElement | null {
  const room = useSelector(roomActor, state => state.context.room);
  const control = useVoiceAgentControl(agent);

  useEffect(() => {
    if (room) watchVoiceAgents(room);
  }, [room]);

  const me = room?.localParticipant.identity;
  const owner = control?.owner ?? null;
  const pending = control?.pending ?? null;
  const isOwner = !!me && owner?.id === me;
  const pendingId = pending?.id;
  const pendingName = pending?.name;

  // The owner hears about a request even when the tile is small or off screen. One toast per
  // agent (the tile can be mounted in several views at once).
  useEffect(() => {
    if (!room || !isOwner || !pendingId) return undefined;
    const id = `voice-agent-request-${agent}`;
    toast(`${pendingName} wants to talk to ${agentName}`, {
      id,
      duration: Infinity,
      action: {
        label: 'Allow',
        onClick: () => sendVoiceAgentCommand(room, agent, { type: 'approve', to: pendingId }),
      },
      cancel: {
        label: 'Deny',
        onClick: () => sendVoiceAgentCommand(room, agent, { type: 'deny' }),
      },
    });
    return (): void => {
      toast.dismiss(id);
    };
  }, [room, agent, agentName, isOwner, pendingId, pendingName]);

  if (!room || !me || !control) return null;

  const action = (
    trackName: string,
    text: string,
    command: VoiceAgentCommand,
    primary = false,
  ): React.ReactElement => (
    <ActionButton
      key={trackName}
      agent={agent}
      trackName={trackName}
      primary={primary}
      onClick={() => sendVoiceAgentCommand(room, agent, command)}
    >
      {text}
    </ActionButton>
  );

  let label: string;
  let actions: React.ReactNode = null;
  if (!owner) {
    label = `Nobody is talking to ${agentName}`;
    actions = action('VOICE_AGENT_CLAIM', `Talk to ${agentName}`, { type: 'claim' }, true);
  } else if (isOwner) {
    label = `You're talking to ${agentName}`;
    actions = (
      <>
        {pending && (
          <>
            <span className='px-1 text-xs text-white/80'>{pending.name} wants to talk</span>
            {action('VOICE_AGENT_APPROVE', 'Allow', { type: 'approve', to: pending.id }, true)}
            {action('VOICE_AGENT_DENY', 'Deny', { type: 'deny' })}
          </>
        )}
        {action('VOICE_AGENT_RELEASE', 'Stop', { type: 'release' })}
      </>
    );
  } else {
    label = `${owner.name} is talking to ${agentName}`;
    if (pending?.id === me) {
      actions = <span className='px-2 text-xs text-white/80'>Request sent</span>;
    } else if (isHost) {
      actions = action('VOICE_AGENT_TAKE_OVER', 'Take over', { type: 'claim' });
    } else if (pending) {
      actions = <span className='px-2 text-xs text-white/80'>{pending.name} is waiting</span>;
    } else {
      actions = action('VOICE_AGENT_REQUEST', 'Ask to talk', { type: 'claim' });
    }
  }

  return (
    <div
      data-theme='midnight'
      data-testid='voice-agent-control'
      className={cn(
        'absolute inset-x-2 bottom-9 z-20 flex justify-center sm:bottom-11',
        'pointer-events-none',
      )}
    >
      <div
        className={cn(
          'pointer-events-auto flex max-w-full flex-wrap items-center justify-center gap-0.5 rounded-full p-0.5',
          'bg-black/60 shadow-md ring-1 ring-inset ring-white/15 backdrop-blur-md',
        )}
      >
        <span className='truncate px-2 text-xs text-white'>{label}</span>
        {actions}
      </div>
    </div>
  );
}

function ActionButton({
  agent,
  trackName,
  primary,
  onClick,
  children,
}: {
  agent: string;
  trackName: string;
  primary: boolean;
  onClick: () => void;
  children: React.ReactNode;
}): React.ReactElement {
  return (
    <button
      type='button'
      onClick={e => {
        e.stopPropagation();
        onClick();
      }}
      data-track-category='CALLS'
      data-track-name={trackName}
      data-track-metadata={JSON.stringify({ agent })}
      className={cn(BUTTON, primary && 'bg-blue-600 hover:bg-blue-500')}
    >
      {children}
    </button>
  );
}
