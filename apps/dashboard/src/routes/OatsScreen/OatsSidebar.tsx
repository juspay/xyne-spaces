import { useEffect, useMemo, useState, type ReactElement } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  ChatPlus,
  ChevronDown,
  Flag,
  PauseBig,
  PlayBig,
  SidebarMenu,
  StopSmall,
  VoiceRecording,
} from '@xyne/icons';
import AppNavigator from '../../components/AppNavigator/AppNavigator';
import { Button } from '../../components/ui/Button/Button';
import { useMarkMoment } from '../../hooks/useMarkMoment';
import { usePaginatedOatsRecordings } from '../../hooks/usePaginatedOatsRecordings';
import { sendRecordingEvent, useRecordingStore } from '../../hooks/useRecordingStore';
import { useScrollFade } from '../../hooks/useScrollFade';
import { useStopRecording } from '../../hooks/useStopRecording';
import { isOatsRecording } from '../../stores/recordingStore';
import { cn } from '../../utils/classNames';
import { groupItemsByDate } from '../../utils/dateGroupedList';
import {
  calculateRecordingElapsedMs,
  DEFAULT_RECORDING_TITLE,
  formatElapsedTime,
  isOatsRecordingRow,
} from '../../utils/recordingUtils';
import { startOatsRecording } from './OatsHome';

// Row, label and "show more" styles follow the Meet Bot sidebar (feature/meet-bot-module),
// so the two modules read as one family.
const SECTION_LABEL =
  'mb-1 mt-4 flex h-7 items-center gap-1.5 px-3 text-xs font-medium tracking-[0.48px] text-sidebar-foreground';
const GHOST_BAR = 'rounded-full bg-sidebar-border';
// New chat and New recording: one row style, hover gated to real pointers.
const ACTION_ROW =
  'h-9 w-full gap-3 rounded-[10px] px-3 tracking-[-0.14px] text-muted-foreground transition-[color,background-color,transform] duration-150 ease-out active:scale-[0.98] motion-reduce:active:scale-100 [@media(hover:hover)]:hover:bg-sidebar-accent [@media(hover:hover)]:hover:text-sidebar-accent-foreground';
const ARRIVE = 'transition-opacity duration-150 ease-out starting:opacity-0';

const CARD_BUTTON =
  'h-8 rounded-lg transition-[color,background-color,transform] duration-150 ease-out active:scale-[0.97] motion-reduce:active:scale-100';
// Pause and mark: raised keys the height of Stop (a surface, a hairline and a soft shadow),
// so they read as buttons beside it and not as loose icons.
const CARD_KEY =
  'min-w-8 shrink-0 border border-sidebar-border bg-background text-sidebar-accent-foreground shadow-[0_1px_2px_rgba(0,0,0,0.06)] hover:bg-background [@media(hover:hover)]:hover:border-muted-foreground/40';

/**
 * The recording in progress, pinned under the list: its name and clock (click to open it),
 * then stop, pause and mark. Add further live controls to the bottom row.
 */
function LiveRecordingCard({
  recordingId,
  title,
}: {
  recordingId: string;
  title: string;
}): ReactElement {
  const navigate = useNavigate();
  const status = useRecordingStore(context => context.status);
  const startTime = useRecordingStore(context => context.startTime);
  const pauseStartedAt = useRecordingStore(context => context.pauseStartedAt);
  const accumulatedPausedMs = useRecordingStore(context => context.accumulatedPausedMs);
  const markedCount = useRecordingStore(context => context.markedMoments.length);
  const stopRecording = useStopRecording();
  const { markMoment } = useMarkMoment(recordingId);
  const isPaused = status === 'paused';
  // Starting and stopping: the card is already there, its controls wait.
  const isSettled = status === 'recording' || isPaused;
  const [elapsedMs, setElapsedMs] = useState(0);

  useEffect(() => {
    const tick = (): void =>
      setElapsedMs(calculateRecordingElapsedMs(startTime, pauseStartedAt, accumulatedPausedMs));
    tick();
    if (isPaused) return; // the clock is frozen while paused
    const interval = window.setInterval(tick, 1000);
    return (): void => window.clearInterval(interval);
  }, [accumulatedPausedMs, isPaused, pauseStartedAt, startTime]);

  const state =
    status === 'starting'
      ? 'Starting…'
      : status === 'stopping'
        ? 'Saving…'
        : isPaused
          ? 'Paused'
          : 'Recording';

  return (
    <section
      aria-label='Recording in progress'
      className='shrink-0 rounded-xl border border-sidebar-border bg-sidebar-accent p-1.5 shadow-[0_1px_2px_rgba(0,0,0,0.04)] transition-[opacity,transform] duration-200 ease-out starting:translate-y-1 starting:opacity-0 motion-reduce:starting:translate-y-0'
    >
      <Button
        variant='ghost'
        size='inline'
        onClick={() => void navigate(`/oats/${recordingId}`)}
        title='Open recording'
        className='w-full gap-2.5 rounded-lg px-2 py-1.5 text-left font-normal hover:bg-transparent [@media(hover:hover)]:hover:bg-sidebar-border/50'
        data-track-category='Oats'
        data-track-name='open_live_recording'
      >
        <span
          className={cn(
            'size-1.5 shrink-0 rounded-full',
            status === 'recording'
              ? 'animate-pulse bg-destructive motion-reduce:animate-none'
              : 'bg-muted-foreground/50',
          )}
          aria-hidden='true'
        />
        <span className='min-w-0 flex-1'>
          <span className='block truncate text-sm font-medium text-sidebar-accent-foreground'>
            {title}
          </span>
          <span className='block text-xs text-muted-foreground'>{state}</span>
        </span>
        {/* Fixed-width digits: the clock ticks every second and must not nudge the title. */}
        {isSettled && (
          <span className='shrink-0 text-sm font-medium tabular-nums text-sidebar-accent-foreground'>
            {formatElapsedTime(elapsedMs)}
          </span>
        )}
      </Button>
      <div role='toolbar' aria-label='Recording controls' className='mt-1 flex items-center gap-1'>
        <Button
          variant='destructive'
          size='sm'
          onClick={stopRecording}
          disabled={!isSettled}
          className={cn(CARD_BUTTON, 'flex-1')}
          data-track-category='Oats'
          data-track-name='stop_recording_sidebar'
        >
          {/* `size-5`: Button holds icons at 16px unless they carry a size class. */}
          <StopSmall size={20} variant='Solid' aria-hidden='true' className='size-6' />
          Stop
        </Button>
        <Button
          variant='ghost'
          size='iconSm'
          onClick={() =>
            sendRecordingEvent({ type: isPaused ? 'resumeRecording' : 'pauseRecording' })
          }
          disabled={!isSettled}
          aria-label={isPaused ? 'Resume recording' : 'Pause recording'}
          aria-pressed={isPaused}
          title={isPaused ? 'Resume' : 'Pause'}
          className={cn(CARD_BUTTON, CARD_KEY, isPaused)}
          data-track-category='Oats'
          data-track-name={isPaused ? 'resume_recording_sidebar' : 'pause_recording_sidebar'}
        >
          {isPaused ? (
            <PlayBig size={16} variant='Solid' aria-hidden='true' />
          ) : (
            <PauseBig size={16} variant='Solid' aria-hidden='true' strokeWidth={4} />
          )}
        </Button>
        <Button
          variant='ghost'
          size='sm'
          onClick={markMoment}
          disabled={!isSettled}
          aria-label='Mark this moment'
          title='Mark this moment'
          className={cn(CARD_BUTTON, CARD_KEY, markedCount > 0, 'gap-1.5 px-2')}
          data-track-category='Oats'
          data-track-name='mark_moment_sidebar'
        >
          <Flag
            size={16}
            aria-hidden='true'
            {...(markedCount > 0 ? { variant: 'Solid' as const } : {})}
          />
          {markedCount > 0 && (
            <span
              key={markedCount}
              className='text-xs font-semibold tabular-nums transition-transform duration-200 ease-out starting:scale-150 motion-reduce:starting:scale-100'
            >
              {markedCount}
            </span>
          )}
        </Button>
      </div>
    </section>
  );
}

/** The Oats recordings list: the start action, then recordings grouped by date. */
export function OatsSidebar({ onToggleCollapse }: { onToggleCollapse: () => void }): ReactElement {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const selectedId = /\/oats\/([^/]+)/.exec(pathname)?.[1] ?? null;
  const liveId = useRecordingStore(context => context.externalId);
  const status = useRecordingStore(context => context.status);
  const isBusy = status !== 'idle' && status !== 'error';
  const fade = useScrollFade<HTMLDivElement>('y', 32);

  const { recordings, hasMoreRecordings, loadMoreRecordings, isLoading } =
    usePaginatedOatsRecordings('created', null);
  // ponytail: Scribe's recordings share this query, so a page of 20 can hold few Oats rows;
  // "Show older" pages on. Move the transport filter into the Zero query if that grates.
  // The recording in progress is the card under the list, so it is left out of the list.
  const cardId = isBusy && isOatsRecording() ? liveId : null;
  const groups = useMemo(
    () =>
      groupItemsByDate(
        recordings.filter(
          recording => isOatsRecordingRow(recording.metadata) && recording.externalId !== cardId,
        ),
      ),
    [recordings, cardId],
  );
  const isEmpty = groups.length === 0 && !cardId;

  return (
    <div className='flex h-full w-full flex-col'>
      <div className='h-[52px] w-full shrink-0'>
        <AppNavigator />
      </div>
      <div className='flex min-h-0 flex-1 flex-col gap-3 border-t border-sidebar-border-muted px-3 pb-12 pt-3 sm:pb-3'>
        <div className='flex shrink-0 items-center justify-between gap-2 px-3 py-1'>
          <h2 className='truncate text-base font-bold leading-7 tracking-[-0.32px] text-sidebar-accent-foreground'>
            Xyne Oats
          </h2>
          <Button
            variant='ghost'
            size='iconSm'
            onClick={onToggleCollapse}
            aria-label='Collapse sidebar'
            title='Collapse sidebar'
            aria-controls='oats-sidebar'
            className='group hidden size-7 rounded-lg text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground active:scale-[0.96] motion-reduce:active:scale-100 md:inline-flex'
            data-track-category='Oats'
            data-track-name='toggle_sidebar'
          >
            <SidebarMenu
              size={16}
              aria-hidden='true'
              className='[@media(hover:hover)]:group-hover:hidden'
            />
            <SidebarMenu
              size={16}
              aria-hidden='true'
              variant='Contrast'
              className='hidden [@media(hover:hover)]:group-hover:block'
            />
          </Button>
        </div>

        <nav aria-label='Oats actions' className='flex shrink-0 flex-col gap-0.5'>
          <Button
            variant='ghost'
            size='inline'
            onClick={() => void navigate('/oats')}
            className={ACTION_ROW}
            data-track-category='Oats'
            data-track-name='new_chat_sidebar'
          >
            <ChatPlus size={16} aria-hidden='true' className='shrink-0' />
            <span className='min-w-0 flex-1 truncate text-left'>New chat</span>
          </Button>
          <Button
            variant='ghost'
            size='inline'
            onClick={startOatsRecording}
            disabled={isBusy}
            className={ACTION_ROW}
            data-track-category='Oats'
            data-track-name='start_recording_sidebar'
          >
            {/* The Oats mark from the app nav, so the action reads as this module's. */}
            <VoiceRecording size={16} aria-hidden='true' className='shrink-0' />
            <span className='min-w-0 flex-1 truncate text-left'>New recording</span>
          </Button>
        </nav>

        <div
          ref={fade.ref}
          onScroll={fade.onScroll}
          style={fade.style}
          className='no-scrollbar min-h-0 flex-1 overflow-y-auto'
        >
          {groups.map(group => (
            <section key={group.id} aria-label={group.label}>
              <h3 className={SECTION_LABEL}>{group.label}</h3>
              <ul className='flex flex-col gap-0.5'>
                {group.items.map(recording => {
                  const selected = recording.externalId === selectedId;
                  const title = recording.title || DEFAULT_RECORDING_TITLE;
                  return (
                    <li
                      key={recording.id}
                      data-selected={selected || undefined}
                      className='group flex items-center rounded-[10px] has-focus-visible:bg-sidebar-accent data-selected:bg-sidebar-accent [@media(hover:hover)]:hover:bg-sidebar-accent'
                    >
                      <Button
                        variant='ghost'
                        size='inline'
                        onClick={() => void navigate(`/oats/${recording.externalId}`)}
                        aria-current={selected ? 'page' : undefined}
                        title={title}
                        className='h-9 min-w-0 flex-1 gap-2.5 rounded-[10px] px-3 text-left font-normal hover:bg-transparent'
                        data-track-category='Oats'
                        data-track-name='open_recording'
                      >
                        <span className='min-w-0 flex-1 truncate text-sm text-muted-foreground transition-colors duration-150 group-has-focus-visible:text-sidebar-accent-foreground group-data-selected:text-sidebar-accent-foreground [@media(hover:hover)]:group-hover:text-sidebar-accent-foreground'>
                          {title}
                        </span>
                      </Button>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}

          {isEmpty && (
            <section
              aria-label={isLoading ? 'Loading recordings' : undefined}
              aria-busy={isLoading || undefined}
              aria-labelledby={isLoading ? undefined : 'no-recordings-title'}
              className={cn(ARRIVE, isLoading && 'animate-pulse motion-reduce:animate-none')}
            >
              {isLoading ? (
                <div aria-hidden='true' className='mb-1 mt-4 flex h-7 items-center px-3'>
                  <span className={cn(GHOST_BAR, 'h-2 w-14')} />
                </div>
              ) : (
                <h3 className={SECTION_LABEL}>Recordings</h3>
              )}
              {isLoading ? (
                <ul aria-hidden='true' className='flex flex-col gap-0.5'>
                  {['w-32', 'w-24', 'w-36'].map(width => (
                    <li key={width} className='flex h-9 items-center px-3'>
                      <span className={cn(GHOST_BAR, 'h-2.5', width)} />
                    </li>
                  ))}
                </ul>
              ) : (
                <div className='rounded-xl border border-dashed border-sidebar-border p-3'>
                  <p
                    id='no-recordings-title'
                    className='text-sm font-medium text-sidebar-accent-foreground'
                  >
                    No recordings yet
                  </p>
                  <p className='mt-2.5 text-pretty text-[13px] leading-5 text-muted-foreground'>
                    Start a recording and it shows up here with its transcript and summary.
                  </p>
                </div>
              )}
            </section>
          )}

          {hasMoreRecordings && (
            <Button
              variant='ghost'
              size='inline'
              onClick={loadMoreRecordings}
              disabled={isLoading}
              aria-busy={isLoading}
              className='group mt-0.5 h-8 w-full justify-start gap-2.5 rounded-[10px] px-3 text-[13px] font-normal text-muted-foreground transition-[color,background-color,transform] duration-150 ease-out active:scale-[0.98] disabled:opacity-100 motion-reduce:active:scale-100 [@media(hover:hover)]:hover:bg-sidebar-accent [@media(hover:hover)]:hover:text-sidebar-accent-foreground'
              data-track-category='Oats'
              data-track-name='load_more_recordings'
            >
              <ChevronDown
                size={14}
                aria-hidden='true'
                className='shrink-0 transition-transform duration-150 ease-out [@media(hover:hover)]:group-hover:translate-y-px'
              />
              {isLoading ? 'Loading…' : 'Show older'}
            </Button>
          )}
        </div>

        {cardId && (
          <LiveRecordingCard
            recordingId={cardId}
            title={
              recordings.find(recording => recording.externalId === cardId)?.title ||
              DEFAULT_RECORDING_TITLE
            }
          />
        )}
      </div>
    </div>
  );
}
