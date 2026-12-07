import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useSelector } from '@xstate/react';
import { AudioLines, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { roomActor } from '../../../machines/roomMachine';
import { callService } from '../../../services/Call/callService';
import { isVoiceAgentIdentity } from '../../../utils/livekitAgent';

/** Ming, the voice agent, in the People panel: any participant can add it or send it away. */
export function VoiceAgentCard({ callId }: { callId: string }): React.ReactElement | null {
  const inCall = useSelector(roomActor, s =>
    s.context.participants.some(p => isVoiceAgentIdentity(p.identity)),
  );
  const { data, refetch } = useQuery({
    queryKey: ['call-voice-agent', callId, inCall],
    queryFn: () => callService.getVoiceAgent(callId),
    retry: false,
  });
  const [busy, setBusy] = useState(false);
  if (!data?.available) return null;

  const toggle = async (): Promise<void> => {
    setBusy(true);
    try {
      await callService.setVoiceAgent(callId, !inCall);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Something went wrong with Ming');
    } finally {
      setBusy(false);
      void refetch();
    }
  };

  return (
    <div className='flex items-center gap-3 rounded-xl border border-border px-3 py-2.5'>
      <div className='flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-linear-to-br from-violet-500 to-blue-500 text-white'>
        <AudioLines className='h-4 w-4' />
      </div>
      <div className='min-w-0 flex-1'>
        <p className='truncate text-sm font-medium'>Ming</p>
        <p className='truncate text-xs text-muted-foreground'>
          {inCall ? 'In this call' : data.busyElsewhere ? 'In another call' : 'Voice agent'}
        </p>
      </div>
      {busy ? (
        <Loader2 className='h-4 w-4 shrink-0 animate-spin text-muted-foreground' />
      ) : (
        <button
          type='button'
          onClick={() => void toggle()}
          disabled={!inCall && data.busyElsewhere}
          className='h-8 shrink-0 rounded-full bg-primary px-3 text-xs font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50'
          data-track-category='CALLS'
          data-track-name={inCall ? 'VOICE_AGENT_REMOVE' : 'VOICE_AGENT_ADD'}
        >
          {inCall ? 'Remove' : 'Add'}
        </button>
      )}
    </div>
  );
}
