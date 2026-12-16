import { Loader2, Volume2 } from 'lucide-react';
import { useSelector } from '@xstate/react';
import { roomActor } from '../../../machines/roomMachine';
import { cn } from '../../../utils/classNames';

/**
 * On a voice agent's tile (e.g. Xyne Colleague): what its work is doing, which it never says out
 * loud, and a button once a result waits with nobody talking to it. Whoever presses it first takes
 * control (the call bar's talk command), and the agent says the result to them.
 */
export function VoiceAgentTileStatus({
  identity,
  compact,
}: {
  identity: string;
  compact: boolean;
}): React.ReactElement | null {
  const status = useSelector(roomActor, s => s.context.voiceAgents[identity]?.status ?? null);
  if (!status || (!status.ready && !status.working)) return null;

  const position = cn(
    'absolute left-1/2 z-20 flex max-w-[calc(100%-1rem)] -translate-x-1/2 items-center rounded-full font-medium text-white shadow-md ring-1 ring-inset ring-white/20 backdrop-blur-md',
    compact
      ? 'bottom-5 gap-1 px-1.5 py-0.5 text-[8px]'
      : 'bottom-9 gap-1.5 px-2.5 py-1 text-[10px] sm:bottom-12 sm:text-xs',
  );
  const icon = compact ? 'h-2.5 w-2.5 shrink-0' : 'h-3.5 w-3.5 shrink-0';

  if (status.ready) {
    return (
      <button
        type='button'
        onClick={e => {
          e.stopPropagation();
          roomActor.send({ type: 'VOICE_AGENT_COMMAND', agent: identity, command: 'talk' });
        }}
        title='Take control and hear what its work came to'
        data-track-category='CALLS'
        data-track-name='VOICE_AGENT_HEAR_ANSWER'
        data-track-metadata={JSON.stringify({ agent: identity })}
        className={cn(
          position,
          'bg-purple-600/90 outline-hidden transition-colors hover:bg-purple-500 focus-visible:ring-2 focus-visible:ring-white/60',
        )}
      >
        <Volume2 className={icon} />
        <span className='truncate'>Hear result</span>
      </button>
    );
  }

  // A label can come with its own ending ("Reading the docs...", or cut short with "…").
  const activity = status.activity.replace(/[.…\s]+$/, '') || 'working';
  return (
    <div className={cn(position, 'pointer-events-none bg-black/60')} role='status'>
      <Loader2 className={cn(icon, 'animate-spin')} />
      <span className='truncate'>{activity.charAt(0).toUpperCase() + activity.slice(1)}…</span>
    </div>
  );
}
