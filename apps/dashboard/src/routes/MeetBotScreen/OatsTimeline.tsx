import { Fragment, type ReactElement } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowRight, CheckTickSingle, ExternalLink, RepeatRectangular } from '@xyne/icons';
import { cn } from '../../utils/classNames';
import { JOIN_EARLY, JoinButton, MeetLogo, time, titleOf, type MeetCall } from './MeetingsList';

export type DayCall = MeetCall & {
  startsAt: number;
  endsAt: number;
  status?: string | null;
  isRecurring?: boolean | null;
  aiSummary?: string | null;
};

type Phase = 'done' | 'live' | 'next' | 'later';

const MIN = 60_000;
const EASE_OUT = 'ease-[cubic-bezier(0.23,1,0.32,1)]';
// Rows fade up once when they mount; the 30s tick re-renders without replaying it.
export const ARRIVE = cn(
  'transition-[opacity,translate] duration-300 starting:translate-y-1 starting:opacity-0 motion-reduce:starting:translate-y-0',
  EASE_OUT,
);
export const QUIET_LOGO =
  'opacity-60 grayscale transition-[filter,opacity] duration-150 group-has-focus-visible:opacity-100 group-has-focus-visible:grayscale-0 [@media(hover:hover)]:group-hover:opacity-100 [@media(hover:hover)]:group-hover:grayscale-0';
export const ROW =
  'group relative rounded-[10px] transition-colors duration-150 has-focus-visible:bg-accent [@media(hover:hover)]:hover:bg-accent';
// Stretches the row's main button over the whole row, so other controls stay their own targets.
export const STRETCH =
  'min-w-0 truncate text-left outline-none after:absolute after:inset-0 after:rounded-[10px] after:content-[""]';

export const isLive = (call: DayCall, now: number): boolean =>
  call.status === 'ACTIVE' || (call.startsAt - JOIN_EARLY <= now && now < call.endsAt);

export function span(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / MIN));
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (!hours) return `${minutes} min`;
  return rest ? `${hours} h ${rest} min` : `${hours} h`;
}

export const firstLine = (summary?: string | null): string | null =>
  summary
    ?.trim()
    .split(/(?<=[.!?])\s|\n/)[0]
    ?.replace(/[.]$/, '') || null;

export function Recurring(): ReactElement {
  return (
    <RepeatRectangular
      size={13}
      aria-label='Repeats'
      role='img'
      className='shrink-0 text-muted-foreground'
    />
  );
}

export function MeetLink({ call, quiet }: { call: DayCall; quiet?: boolean }): ReactElement | null {
  if (!call.roomLink) return null;
  const label = call.roomLink.replace(/^https?:\/\//, '').replace(/\/$/, '');
  return (
    <a
      href={call.roomLink}
      target='_blank'
      rel='noopener noreferrer'
      className='group/link relative z-10 inline-flex min-w-0 items-center gap-1.5 rounded-sm text-[13px] leading-5 text-muted-foreground underline-offset-2 transition-colors duration-150 hover:text-foreground hover:underline focus-visible:text-foreground focus-visible:underline focus-visible:outline-hidden [@media(hover:hover)]:group-hover:text-foreground [@media(hover:hover)]:group-hover:underline'
      data-track-category='meet-bot'
      data-track-name='home-meet-link'
    >
      <MeetLogo className={cn(quiet && QUIET_LOGO)} />
      <span className='truncate'>{label}</span>
      <ExternalLink
        size={12}
        aria-hidden='true'
        className='-translate-x-0.5 shrink-0 opacity-0 transition-[opacity,translate] duration-150 group-hover/link:translate-x-0 group-hover/link:opacity-100 group-focus-visible/link:translate-x-0 group-focus-visible/link:opacity-100 motion-reduce:translate-x-0 [@media(hover:hover)]:group-hover:translate-x-0 [@media(hover:hover)]:group-hover:opacity-100'
      />
      <span className='sr-only'>(opens in a new tab)</span>
    </a>
  );
}

function Dot({ phase }: { phase: Phase }): ReactElement {
  if (phase === 'done') {
    return (
      <span className='flex size-4 items-center justify-center rounded-full bg-muted text-muted-foreground'>
        <CheckTickSingle size={10} aria-hidden='true' />
      </span>
    );
  }
  if (phase === 'live') {
    return (
      <span className='relative flex size-4 items-center justify-center'>
        <span className='absolute inset-0.5 animate-ping rounded-full bg-primary/40 motion-reduce:hidden' />
        <span className='relative size-2 rounded-full bg-primary' />
      </span>
    );
  }
  return (
    <span className='flex size-4 items-center justify-center'>
      <span
        className={cn(
          'size-2 rounded-full border-[1.5px] bg-background',
          phase === 'next' ? 'border-foreground/60' : 'border-muted-foreground/40',
        )}
      />
    </span>
  );
}

const COLUMNS = 'grid grid-cols-[4.25rem_1rem_minmax(0,1fr)] gap-x-3';

const TITLE = 'text-[15px] leading-6';
const META = 'text-[13px] leading-5 text-muted-foreground';
// Hover-capable devices show it on hover or focus; touch screens have no hover, so it stays shown.
const REVEAL = cn(
  'translate-x-1 opacity-0 transition-[opacity,translate] duration-200 group-focus-within:translate-x-0 group-focus-within:opacity-100 motion-reduce:translate-x-0 [@media(hover:hover)]:group-hover:translate-x-0 [@media(hover:hover)]:group-hover:opacity-100 [@media(hover:none)]:translate-x-0 [@media(hover:none)]:opacity-100',
  EASE_OUT,
);

const TimeRange = ({ call }: { call: DayCall }): ReactElement => (
  <span className='flex items-center gap-1.5 tabular-nums'>
    {time(call.startsAt)}
    <ArrowRight size={12} aria-hidden='true' />
    {time(call.endsAt)}
  </span>
);

function LiveCall({ call, now }: { call: DayCall; now: number }): ReactElement {
  const started = call.startsAt <= now;
  return (
    <div className={cn(ROW, 'px-3 py-2')}>
      <p className='flex items-center gap-2'>
        <span
          className={cn(TITLE, 'min-w-0 truncate font-medium text-foreground')}
          title={titleOf(call)}
        >
          {titleOf(call)}
        </span>
        {call.isRecurring && <Recurring />}
        {started && (
          <span className='inline-flex h-[18px] shrink-0 items-center gap-1 rounded-full bg-primary/10 pl-1.5 pr-2 font-mono text-[10px] font-medium uppercase leading-none tracking-[0.08em] text-primary'>
            <span aria-hidden='true' className='size-1.5 rounded-full bg-primary' />
            Live
          </span>
        )}
        <span className={cn(META, 'ml-auto shrink-0 pl-3 tabular-nums')}>
          {started ? `${span(call.endsAt - now)} left` : `Starts in ${span(call.startsAt - now)}`}
        </span>
        <JoinButton
          call={call}
          className='relative z-10 -my-0.5 h-7 shrink-0 rounded-full bg-primary px-3.5 text-[13px] font-medium text-primary-foreground transition-[background-color,transform] duration-150 ease-out hover:bg-primary/90 active:scale-[0.97] motion-reduce:active:scale-100'
        />
      </p>
      <div className='mt-0.5 flex'>
        <MeetLink call={call} />
      </div>
    </div>
  );
}

function DoneCall({ call }: { call: DayCall }): ReactElement {
  const navigate = useNavigate();
  const summary = firstLine(call.aiSummary);
  return (
    <div className={cn(ROW, 'px-3 py-2')}>
      <div className='flex items-center gap-2'>
        <button
          type='button'
          onClick={() => void navigate(`../calls/${call.externalId}/detail`)}
          title={titleOf(call)}
          className={cn(STRETCH, TITLE, 'text-muted-foreground group-hover:text-foreground')}
          data-track-category='meet-bot'
          data-track-name='home-meeting-open'
        >
          {titleOf(call)}
        </button>
        {call.isRecurring && <Recurring />}
      </div>
      {summary && <p className={cn(META, 'truncate')}>{summary}</p>}
      <p className={cn(META, 'flex items-center gap-1.5')}>
        <span className='tabular-nums'>{span(call.endsAt - call.startsAt)}</span>
        <span
          aria-hidden='true'
          className='flex items-center gap-1 opacity-0 transition-opacity duration-150 group-has-focus-visible:opacity-100 [@media(hover:hover)]:group-hover:opacity-100'
        >
          · Open notes
          <ArrowRight
            size={12}
            className='-translate-x-0.5 transition-transform duration-150 [@media(hover:hover)]:group-hover:translate-x-0'
          />
        </span>
      </p>
    </div>
  );
}

/** No page for scheduled calls yet, so the Meet link is the action. */
function UpcomingCall({ call }: { call: DayCall }): ReactElement {
  return (
    <div className={cn(ROW, 'px-3 py-2')}>
      <p className='flex items-center gap-2'>
        <span className={cn(TITLE, 'min-w-0 truncate text-foreground')} title={titleOf(call)}>
          {titleOf(call)}
        </span>
        {call.isRecurring && <Recurring />}
        <span className={cn(META, 'ml-auto shrink-0 pl-3', REVEAL)}>
          <TimeRange call={call} />
        </span>
      </p>
      <div className='mt-0.5 flex'>
        <MeetLink call={call} />
      </div>
    </div>
  );
}

function Row({ call, phase, now }: { call: DayCall; phase: Phase; now: number }): ReactElement {
  return (
    <li className={cn(COLUMNS, ARRIVE)}>
      <p
        className={cn(
          'pt-2.5 text-right text-[13px] leading-5 tabular-nums',
          phase === 'done' ? 'text-muted-foreground' : 'font-medium text-foreground',
        )}
      >
        {time(call.startsAt)}
      </p>
      <div className='relative z-10 flex justify-center pt-3'>
        <Dot phase={phase} />
      </div>
      {phase === 'live' ? (
        <LiveCall call={call} now={now} />
      ) : phase === 'done' ? (
        <DoneCall call={call} />
      ) : (
        <UpcomingCall call={call} />
      )}
    </li>
  );
}

function NowLine({ now }: { now: number }): ReactElement {
  return (
    <li aria-label={`Now, ${time(now)}`} className={cn(COLUMNS, 'items-center py-1', ARRIVE)}>
      <span className='text-right text-[13px] font-medium tabular-nums text-destructive'>Now</span>
      <span className='relative z-10 flex justify-center'>
        <span className='size-2 rounded-full bg-destructive' />
      </span>
      <span aria-hidden='true' className='h-px bg-destructive/30' />
    </li>
  );
}

export function OatsTimeline({ calls, now }: { calls: DayCall[]; now: number }): ReactElement {
  const live = calls.find(call => isLive(call, now));
  const next = live ? undefined : calls.find(call => call.startsAt > now);
  const phaseOf = (call: DayCall): Phase => {
    if (call === live) return 'live';
    if (call === next) return 'next';
    // An overlapping second live call keeps its link and Join path as a plain upcoming row.
    return call.endsAt <= now || call.status === 'ENDED' ? 'done' : 'later';
  };
  // A live call marks now itself; otherwise the line sits before the first call still to come.
  const nowAt = live ? -1 : calls.findIndex(call => call.endsAt > now);

  return (
    <ol aria-label="Today's meetings" className='relative'>
      <span
        aria-hidden='true'
        className='absolute bottom-3 left-[calc(4.25rem+0.75rem+0.5rem-0.5px)] top-3 w-px bg-border'
      />
      {calls.map((call, i) => (
        <Fragment key={call.externalId}>
          {i === nowAt && <NowLine now={now} />}
          <Row call={call} phase={phaseOf(call)} now={now} />
        </Fragment>
      ))}
      {!live && nowAt === -1 && <NowLine now={now} />}
    </ol>
  );
}
