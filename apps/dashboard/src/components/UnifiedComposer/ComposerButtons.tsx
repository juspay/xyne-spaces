import { forwardRef, type ComponentPropsWithoutRef, type ReactElement } from 'react';
import { ArrowUp, AudioWaveform, MicOn, PlusDefault, Spinner } from '@xyne/icons';
import { cn } from '@/utils/classNames';

/** The "+" that opens the add menu (or attaches straight away, given `onClick`). */
export const ComposerAttachButton = forwardRef<
  HTMLButtonElement,
  ComponentPropsWithoutRef<'button'>
>(function ComposerAttachButton({ className, ...props }, ref) {
  return (
    <button
      ref={ref}
      type='button'
      aria-label='Add to message'
      title='Add to message'
      className={cn(
        'grid size-8 place-items-center rounded-full text-foreground transition-colors [@media(hover:hover)]:hover:bg-secondary focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring data-[state=open]:bg-secondary',
        className,
      )}
      data-track-category='Composer'
      data-track-name='open-plus-menu'
      {...props}
    >
      <PlusDefault className='size-5' strokeWidth={1.75} aria-hidden />
    </button>
  );
});

/** Dictation: the mic, a spinner while the last words are transcribed, red while listening. */
export function ComposerMicButton({
  recording,
  transcribing,
  disabled,
  onClick,
}: {
  recording: boolean;
  transcribing: boolean;
  disabled?: boolean;
  onClick: () => void;
}): ReactElement {
  const label = transcribing ? 'Transcribing…' : recording ? 'Stop dictation' : 'Dictate';
  return (
    <button
      type='button'
      aria-label={label}
      title={label}
      aria-pressed={recording}
      onClick={onClick}
      disabled={disabled || transcribing}
      className={cn(
        'grid size-8 place-items-center rounded-full text-muted-foreground transition-colors [@media(hover:hover)]:hover:bg-secondary [@media(hover:hover)]:hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60',
        recording &&
          'bg-red-100 text-red-600 hover:bg-red-100 hover:text-red-600 dark:bg-red-900/30 dark:text-red-400 [[data-theme=midnight]_&]:bg-red-900/30 [[data-theme=midnight]_&]:text-red-400',
      )}
      data-track-category='Composer'
      data-track-name={recording ? 'stop-dictation' : 'start-dictation'}
    >
      {transcribing ? (
        <Spinner className='size-[18px] animate-spin' aria-hidden />
      ) : (
        <MicOn className='size-[18px]' aria-hidden />
      )}
    </button>
  );
}

type DataAttrs = Record<`data-${string}`, string | undefined>;

/**
 * Round send button: grey while the draft is empty, solid once there is something to
 * send. Given `onVoiceMode`, an empty draft offers voice mode in the same slot instead,
 * and the first character typed turns it into send. While `streaming` it is Stop.
 */
export function ComposerSendButton({
  hasContent,
  onClick,
  onVoiceMode,
  streaming = false,
  onStop,
  sendAttrs,
  stopAttrs,
}: {
  hasContent: boolean;
  onClick?: () => void;
  onVoiceMode?: () => void;
  /** A reply is streaming: the button stops it. */
  streaming?: boolean;
  onStop?: () => void;
  /** A host's own analytics/test attributes for the two states (over the defaults). */
  sendAttrs?: DataAttrs;
  stopAttrs?: DataAttrs;
}): ReactElement {
  const voice = Boolean(onVoiceMode) && !hasContent && !streaming;
  return (
    <div className='relative size-8 shrink-0'>
      {onVoiceMode && (
        <button
          type='button'
          aria-label='Voice mode'
          title='Voice mode'
          onClick={onVoiceMode}
          tabIndex={voice ? 0 : -1}
          aria-hidden={!voice}
          className={cn(
            'absolute inset-0 grid place-items-center rounded-full bg-foreground text-background transition-[opacity,scale,background-color] duration-150 ease-out [@media(hover:hover)]:hover:bg-foreground/85 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2',
            voice ? 'scale-100 opacity-100' : 'pointer-events-none scale-75 opacity-0',
          )}
          data-track-category='Composer'
          data-track-name='voice-mode'
        >
          <AudioWaveform className='size-[18px]' aria-hidden />
        </button>
      )}
      <button
        type='button'
        aria-label={streaming ? 'Stop generating' : 'Send'}
        title={streaming ? 'Stop' : 'Send'}
        onClick={streaming ? onStop : onClick}
        tabIndex={voice ? -1 : 0}
        aria-hidden={voice}
        className={cn(
          'absolute inset-0 grid place-items-center rounded-full text-background transition-[opacity,scale,background-color,box-shadow] duration-150 ease-out focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2',
          voice && 'pointer-events-none scale-75 opacity-0',
          hasContent || streaming
            ? 'bg-foreground [@media(hover:hover)]:hover:bg-foreground/85 in-data-tinted:bg-[color-mix(in_oklab,var(--composer-tint)_72%,hsl(var(--foreground)))] in-data-tinted:duration-[150ms,150ms,620ms,120ms] in-data-tinted:[@media(hover:hover)]:hover:bg-[color-mix(in_oklab,var(--composer-tint)_72%,hsl(var(--foreground)))] in-data-tinted:[@media(hover:hover)]:hover:shadow-[inset_0_0_0_2rem_color-mix(in_oklab,var(--composer-tint)_60%,hsl(var(--foreground)))]'
            : 'bg-muted-foreground/70 [@media(hover:hover)]:hover:bg-muted-foreground',
        )}
        data-track-category='Composer'
        data-track-name={streaming ? 'stop' : 'send'}
        {...(streaming ? stopAttrs : sendAttrs)}
      >
        {streaming ? (
          <span className='size-2.5 rounded-[2px] bg-current' aria-hidden />
        ) : (
          <ArrowUp className='size-[18px]' strokeWidth={2} aria-hidden />
        )}
      </button>
    </div>
  );
}
