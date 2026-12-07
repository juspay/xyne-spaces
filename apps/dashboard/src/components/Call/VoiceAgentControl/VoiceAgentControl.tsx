import { useSelector } from '@xstate/react';
import { roomActor } from '../../../machines/roomMachine';
import { getAiControlState } from '../../../utils/callControls';

interface VoiceAgentControlProps {
  agent: string;
  agentName: string;
}

const BUTTON =
  'rounded-full bg-white/90 px-2.5 py-1 text-[11px] font-medium text-gray-900 shadow transition-colors hover:bg-white disabled:opacity-60';

/**
 * On a voice agent's tile (e.g. Ming): who talks to it, and taking, asking for or passing it on.
 * Xyne AI's control protocol, per agent (roomMachine VOICE_AGENT_*); the agent hears its controller only.
 */
export function VoiceAgentControl({
  agent,
  agentName,
}: VoiceAgentControlProps): React.ReactElement {
  const state = useSelector(roomActor, s => s.context.voiceAgents[agent]);
  const localId = useSelector(roomActor, s => s.context.room?.localParticipant.identity ?? null);
  const controller = state?.controller ?? null;
  const request = state?.request ?? null;
  const { isController, isControlledByOther, hasPendingRequestFromOther, isRequestingUser } =
    getAiControlState({
      localParticipantId: localId,
      aiController: controller,
      pendingControlRequest: request,
    });
  const send = (command: 'talk' | 'stop' | 'ask' | 'approve' | 'deny'): void => {
    roomActor.send({ type: 'VOICE_AGENT_COMMAND', agent, command });
  };
  const button = (
    command: Parameters<typeof send>[0],
    label: string,
    disabled = false,
  ): React.ReactElement => (
    <button
      type='button'
      className={BUTTON}
      disabled={disabled}
      onClick={e => {
        e.stopPropagation();
        send(command);
      }}
      data-track-category='CALLS'
      data-track-name={`VOICE_AGENT_${command.toUpperCase()}`}
    >
      {label}
    </button>
  );

  return (
    <div className='absolute left-1/2 top-2 flex -translate-x-1/2 flex-wrap items-center justify-center gap-1.5'>
      {controller && (
        <span className='rounded-full bg-black/60 px-2 py-0.5 text-[10px] text-white backdrop-blur-sm'>
          {isController ? 'Talking with you' : `Talking with ${controller.name}`}
        </span>
      )}
      {isController && hasPendingRequestFromOther ? (
        <>
          <span className='rounded-full bg-black/60 px-2 py-0.5 text-[10px] text-white'>
            {request?.requesterName} wants to talk
          </span>
          {button('approve', 'Allow')}
          {button('deny', 'Deny')}
        </>
      ) : isController ? (
        button('stop', 'Stop')
      ) : isControlledByOther ? (
        button(
          'ask',
          isRequestingUser ? 'Asked…' : 'Ask to talk',
          isRequestingUser || hasPendingRequestFromOther,
        )
      ) : (
        button('talk', `Talk to ${agentName}`)
      )}
    </div>
  );
}
