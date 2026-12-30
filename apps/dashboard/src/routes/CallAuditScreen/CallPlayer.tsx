import { useState, type ReactElement, type RefObject } from 'react';
import { PauseBig, PlayBig, Spinner } from '@xyne/icons';
import { Button } from '@/components/ui/Button';
import { useStopWhenCovered } from '@/hooks/usePageCoverage';
import { usePlatform } from '@/hooks/usePlatform';
import { cn } from '@/utils/classNames';
import { clock } from './auditResults.utils';
import { CALL_AUDIT_TRACK } from './callAudit.utils';

const SPEEDS = [1, 1.25, 1.5, 2] as const;

interface CallPlayerProps {
  /** The recording, for whatever else on the page plays from a moment of it. */
  audioRef: RefObject<HTMLAudioElement | null>;
  url: string;
  /** Where rules were broken, in seconds from the start. */
  marks: { ruleName: string; seconds: number }[];
  onPlayFrom: (seconds: number) => void;
  onError: () => void;
}

/** Plays a call's recording. The line shows where rules were broken. */
export const CallPlayer = ({
  audioRef,
  url,
  marks,
  onPlayFrom,
  onError,
}: CallPlayerProps): ReactElement => {
  const { isMobile } = usePlatform();
  const [isPlaying, setIsPlaying] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [position, setPosition] = useState(0);
  /** 0 while it isn't known, as for a recording that doesn't say. */
  const [length, setLength] = useState(0);
  const [speed, setSpeed] = useState(1);
  useStopWhenCovered(isPlaying, () => audioRef.current?.pause());

  const toggle = (): void => {
    const audio = audioRef.current;
    if (!audio) return;
    // A recording that can't be played is told by its error event.
    if (audio.paused) audio.play().catch(() => undefined);
    else audio.pause();
  };

  const seek = (seconds: number): void => {
    if (audioRef.current) audioRef.current.currentTime = seconds;
  };

  const goFaster = (): void => {
    const at = SPEEDS.findIndex(one => one === speed);
    if (audioRef.current) audioRef.current.playbackRate = SPEEDS[(at + 1) % SPEEDS.length] ?? 1;
  };

  const percentOf = (seconds: number): string =>
    `${length > 0 ? Math.min((seconds / length) * 100, 100) : 0}%`;

  return (
    <div
      role='group'
      aria-label='Recording of the call'
      className='flex items-center gap-3 rounded-lg border border-border bg-background px-4 py-3'
    >
      <audio
        ref={audioRef}
        preload='metadata'
        src={url}
        onPlay={() => setIsPlaying(true)}
        onPause={() => {
          setIsPlaying(false);
          setIsLoading(false);
        }}
        onWaiting={() => setIsLoading(true)}
        onPlaying={() => setIsLoading(false)}
        onDurationChange={({ currentTarget: { duration } }) =>
          setLength(Number.isFinite(duration) ? duration : 0)
        }
        onTimeUpdate={event => setPosition(event.currentTarget.currentTime)}
        onSeeking={event => setPosition(event.currentTarget.currentTime)}
        onRateChange={event => setSpeed(event.currentTarget.playbackRate)}
        onError={onError}
      >
        <track kind='captions' />
      </audio>
      <Button
        type='button'
        variant='outline'
        size='icon'
        className='rounded-full'
        onClick={toggle}
        aria-label={isPlaying ? 'Pause' : 'Play'}
        title={isPlaying ? 'Pause' : 'Play'}
        data-track-category={CALL_AUDIT_TRACK}
        data-track-name={isPlaying ? 'Pause_Recording' : 'Play_Recording'}
      >
        {isLoading && <Spinner className='animate-spin' aria-hidden />}
        {!isLoading &&
          (isPlaying ? (
            <PauseBig variant='Solid' aria-hidden />
          ) : (
            <PlayBig variant='Solid' aria-hidden />
          ))}
      </Button>
      <span className='min-w-8 shrink-0 text-right text-xs tabular-nums text-foreground'>
        {clock(position)}
      </span>
      <div className='relative flex h-6 min-w-0 flex-1 items-center'>
        <input
          type='range'
          min={0}
          max={length || 1}
          // Whole seconds: others the browser rounds by itself, which counts as one more change.
          value={length > 0 ? Math.floor(position) : 0}
          disabled={length === 0}
          onChange={event => seek(Number(event.target.value))}
          className='peer absolute inset-0 m-0 size-full cursor-pointer opacity-0 disabled:cursor-default'
          aria-label='Position in the recording'
          aria-valuetext={`${clock(position)} of ${clock(length)}`}
          data-track-category={CALL_AUDIT_TRACK}
          data-track-name='Seek_Recording'
        />
        <span className='pointer-events-none h-1.5 w-full overflow-hidden rounded-full bg-border'>
          <span className='block h-full bg-foreground' style={{ width: percentOf(position) }} />
        </span>
        <span
          className={cn(
            'pointer-events-none absolute z-10 size-3.5 -translate-x-1/2 rounded-full border-2 border-background bg-foreground shadow-sm',
            'peer-focus-visible:opacity-100 peer-focus-visible:ring-2 peer-focus-visible:ring-ring',
            // Before it plays it would only hide a mark near the start.
            position === 0 && 'opacity-0',
          )}
          style={{ left: percentOf(position) }}
        />
        {length > 0 &&
          marks.map(({ ruleName, seconds }) => (
            <button
              key={`${seconds} ${ruleName}`}
              type='button'
              // The keyboard has the same moments in the rules under the player.
              tabIndex={-1}
              onClick={() => onPlayFrom(seconds)}
              title={`${clock(seconds)} ${ruleName}`}
              aria-label={`Play from ${clock(seconds)}: ${ruleName}`}
              className={cn(
                'absolute size-2.5 -translate-x-1/2 cursor-pointer rounded-full bg-status-failure ring-2 ring-background',
                'transition-transform after:absolute after:-inset-2 motion-reduce:transition-none',
                !isMobile && 'hover:scale-125',
              )}
              style={{ left: percentOf(seconds) }}
              data-track-category={CALL_AUDIT_TRACK}
              data-track-name='Play_Mark'
            />
          ))}
      </div>
      <span className='min-w-8 shrink-0 text-xs tabular-nums text-muted-foreground'>
        {length > 0 ? clock(length) : '-:--'}
      </span>
      <Button
        type='button'
        variant='ghost'
        size='inline'
        className='-mr-2 h-7 w-12 shrink-0 justify-end px-2 text-xs tabular-nums text-muted-foreground'
        onClick={goFaster}
        aria-label={`Playback speed: ${speed}×`}
        title='Playback speed'
        data-track-category={CALL_AUDIT_TRACK}
        data-track-name='Recording_Speed'
      >
        {speed}×
      </Button>
    </div>
  );
};
