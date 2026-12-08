import { Bot } from 'lucide-react';
import { useSelector } from '@xstate/react';
import { roomActor, type VoiceAgentControlState } from '../../../machines/roomMachine';
import { useConfirmDialog } from '../../../hooks/useConfirmDialog';
import { getAiControlState, handleAiButtonClick } from '../../../utils/callControls';
import { isVoiceAgentIdentity } from '../../../utils/livekitAgent';
import { ControlRequestDialog } from '../CallModals/ControlRequestDialog';
import { ControlButton, type ControlSizing } from './ControlButton';

type Command = 'talk' | 'stop' | 'ask' | 'approve' | 'deny';

const NO_CONTROL: VoiceAgentControlState = { controller: null, request: null };

function title(
  name: string,
  state: ReturnType<typeof getAiControlState>,
  control: VoiceAgentControlState,
): string {
  if (state.hasPendingRequestFromOther) {
    return `${control.request?.requesterName ?? 'Someone'} is asking to talk to ${name}`;
  }
  if (state.isRequestingUser) return 'Your request is pending...';
  if (state.isControlledByOther)
    return `Ask ${control.controller?.name ?? 'them'} to talk to ${name}`;
  if (state.isController) return `Stop talking to ${name}`;
  return `Talk to ${name}`;
}

/**
 * The voice agent's button in the call bar (e.g. Xyne Colleague), as Xyne Automatic's was: talk to
 * it, stop, or ask whoever talks to it; they get the approve/deny dialog. The control state is
 * roomMachine's VOICE_AGENT_* (Xyne AI's control protocol, per agent). With transcription off the
 * agent has no call memory, so taking it says so first, once per call.
 */
export function ColleagueControl({
  sizing,
  callId,
}: {
  sizing: ControlSizing;
  callId: string;
}): React.ReactElement | null {
  const agent = useSelector(
    roomActor,
    s => s.context.participants.find(p => isVoiceAgentIdentity(p.identity)) ?? null,
  );
  const control = useSelector(roomActor, s =>
    agent ? (s.context.voiceAgents[agent.identity] ?? NO_CONTROL) : NO_CONTROL,
  );
  const localId = useSelector(roomActor, s => s.context.room?.localParticipant.identity ?? null);
  const isTranscriptionEnabled = useSelector(roomActor, s => s.context.isTranscriptionEnabled);
  const { confirm, ConfirmDialog } = useConfirmDialog();

  if (!agent) return null;
  const name = agent.name || 'Xyne Colleague';
  const state = getAiControlState({
    localParticipantId: localId,
    aiController: control.controller,
    pendingControlRequest: control.request,
  });
  const send = (command: Command): void => {
    roomActor.send({ type: 'VOICE_AGENT_COMMAND', agent: agent.identity, command });
  };
  const take = async (command: 'talk' | 'ask'): Promise<void> => {
    if (!isTranscriptionEnabled && !control.memoryNoticeShown) {
      const proceed = await confirm({
        title: 'Transcription is off',
        description: `${name} won't have this call's memory. It will only hear what you say to it.`,
        confirmLabel: 'Continue',
      });
      if (!proceed) return;
      roomActor.send({ type: 'VOICE_AGENT_MEMORY_NOTICE_SHOWN', agent: agent.identity });
    }
    send(command);
  };

  return (
    <>
      <ControlButton
        sizing={sizing}
        icon={Bot}
        label={title(name, state, control)}
        tone={state.isController ? 'active' : 'neutral'}
        inactive={state.hasPendingRequestFromOther}
        disabled={state.isRequestingUser}
        onClick={() =>
          handleAiButtonClick({
            hasPendingRequestFromOther: state.hasPendingRequestFromOther,
            isControlledByOther: state.isControlledByOther,
            onRequestControl: () => void take('ask'),
            onToggleAIAssistant: () => (state.isController ? send('stop') : void take('talk')),
          })
        }
        data-track-category='CALLS'
        data-track-name='VOICE_AGENT'
        data-track-metadata={JSON.stringify({
          callId,
          agent: agent.identity,
          isController: state.isController,
          isControlledByOther: state.isControlledByOther,
        })}
      >
        {state.isControlledByOther && !state.hasPendingRequestFromOther && (
          <span className='absolute right-1 top-1 h-2.5 w-2.5 rounded-full border-2 border-[#131314] bg-[#dc362e]' />
        )}
      </ControlButton>
      {state.isController && state.hasPendingRequestFromOther && control.request && (
        <ControlRequestDialog
          isOpen
          agentName={name}
          requesterName={control.request.requesterName}
          onApprove={() => send('approve')}
          onDeny={() => send('deny')}
          trackMetadata={{ callId, agent: agent.identity }}
        />
      )}
      <ConfirmDialog />
    </>
  );
}
