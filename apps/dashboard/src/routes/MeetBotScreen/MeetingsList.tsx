import {
  useEffect,
  useRef,
  useState,
  type ComponentType,
  type ReactElement,
  type ReactNode,
} from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  AlarmDefault,
  ArrowRight,
  CalendarTimer,
  ChevronDown,
  ReminderAnticlockwise,
  VoiceRecording,
  type PikaIconProps,
} from '@xyne/icons';
import { Loader2 } from 'lucide-react';
import { Button } from '../../components/ui/Button/Button';
import { useCachedQuery } from '../../hooks/useCachedQuery';
import { useScrollFade } from '../../hooks/useScrollFade';
import { cn } from '../../utils/classNames';
import { groupItemsByDate } from '../../utils/dateGroupedList';
import { MeetingActionsMenu } from './MeetingActionsMenu';
import { isGoogleMeetCall, meetNotetakerFallbackTitle } from '../../utils/meetNotetaker';
import { queries } from '../../zero/queries';

interface MeetCall {
  externalId: string;
  title?: string | null;
  roomLink?: string | null;
  callOrigin?: string | null;
  startsAt?: number | null;
  endsAt?: number | null;
  startedAt?: number | null;
  createdByUserId?: string | null;
}

const MIN = 60_000;
const DAY = 24 * 60 * MIN;
/** A meeting counts as live (shows "Join now") this long before it starts. */
const JOIN_EARLY = 5 * MIN;
const PAST_PAGE = 10;
const UPCOMING_PAGE = 5;
/** Each list starts this short so both fit; the first "Show more" opens a full page. */
const FIRST_SHOWN = 3;

// Only rows added after the list loaded grow in (the scroll box gets data-ready then), so
// opening the sidebar doesn't replay it. Hover colours keep their own quick 150ms.
const ENTER =
  '[interpolate-size:allow-keywords] overflow-clip [overflow-clip-margin:8px] [transition:height_250ms_cubic-bezier(0.32,0.72,0,1),opacity_250ms_cubic-bezier(0.32,0.72,0,1),color_150ms_ease,background-color_150ms_ease] [[data-ready]_&]:starting:h-0 [[data-ready]_&]:starting:opacity-0 motion-reduce:[[data-ready]_&]:starting:h-auto';

const titleOf = (call: MeetCall): string =>
  call.title || meetNotetakerFallbackTitle(call) || 'Google Meet';

const time = (ms: number): string =>
  new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

function dayLabel(ms: number, now: number): string {
  const startOfDay = (t: number): number => new Date(t).setHours(0, 0, 0, 0);
  const days = Math.round((startOfDay(ms) - startOfDay(now)) / DAY);
  if (days === 0) return 'Today';
  if (days === 1) return 'Tomorrow';
  if (days === -1) return 'Yesterday';
  return new Date(ms).toLocaleDateString([], { month: 'short', day: 'numeric' });
}

function MeetLogo({ className }: { className?: string }): ReactElement {
  return (
    <svg
      viewBox='0 0 87.5 72'
      aria-hidden='true'
      className={cn('h-3.5 w-[17px] shrink-0', className)}
    >
      <path fill='#00832d' d='M49.5 36l8.53 9.75 11.47 7.33 2-17.02-2-16.64-11.69 6.44z' />
      <path fill='#0066da' d='M0 51.5V66c0 3.315 2.685 6 6 6h14.5l3-10.96-3-9.54-9.95-3z' />
      <path fill='#e94235' d='M20.5 0L0 20.5l10.55 3 9.95-3 2.95-9.41z' />
      <path fill='#2684fc' d='M20.5 20.5H0v31h20.5z' />
      <path
        fill='#00ac47'
        d='M82.6 8.68L69.5 19.42v33.66l13.16 10.79c1.97 1.54 4.85.135 4.85-2.37V11c0-2.535-2.945-3.925-4.91-2.32zM49.5 36v15.5h-29V72h43c3.315 0 6-2.685 6-6V53.08z'
      />
      <path fill='#ffba00' d='M63.5 0h-43v20.5h29V36l20-16.57V6c0-3.315-2.685-6-6-6z' />
    </svg>
  );
}

function JoinButton({ call, className }: { call: MeetCall; className?: string }): ReactElement {
  return (
    <Button
      variant='secondary'
      size='sm'
      onClick={() => window.open(call.roomLink ?? '', '_blank', 'noopener,noreferrer')}
      className={cn('active:scale-[0.97] motion-reduce:active:scale-100', className)}
      data-track-category='meet-bot'
      data-track-name='meeting-join'
    >
      Join now
    </Button>
  );
}

const SECTION_LABEL =
  'mb-1 mt-4 flex h-7 items-center gap-1.5 px-3 text-xs font-medium tracking-[0.48px] text-sidebar-foreground';

/** A group heading with its kind's icon; shared by the meetings list and the Task sheet. */
export function SectionLabel({
  icon: Icon,
  children,
  className,
}: {
  icon: ComponentType<PikaIconProps>;
  children: ReactNode;
  className?: string;
}): ReactElement {
  return (
    <h3 className={cn(SECTION_LABEL, ENTER, className)}>
      <Icon size={14} aria-hidden='true' className='shrink-0 text-muted-foreground' />
      {children}
    </h3>
  );
}

function MeetingRow({
  call,
  live,
  withMenu = false,
  selected = false,
  onOpen,
}: {
  call: MeetCall;
  live: boolean;
  /** Past meetings only: an upcoming one has no transcript yet. */
  withMenu?: boolean;
  selected?: boolean;
  onOpen: () => void;
}): ReactElement {
  return (
    <li
      data-selected={selected || undefined}
      className={cn(
        'group flex items-center rounded-[10px] has-focus-visible:bg-sidebar-accent has-data-[state=open]:bg-sidebar-accent data-selected:bg-sidebar-accent [@media(hover:hover)]:hover:bg-sidebar-accent',
        ENTER,
      )}
    >
      <Button
        variant='ghost'
        size='inline'
        onClick={onOpen}
        aria-current={selected ? 'page' : undefined}
        className='h-9 min-w-0 flex-1 gap-2.5 rounded-[10px] px-3 text-left font-normal hover:bg-transparent'
        data-track-category='meet-bot'
        data-track-name='meeting-open'
      >
        <MeetLogo
          className={cn(
            'transition-[filter,opacity] duration-150',
            !live &&
              'opacity-60 grayscale group-has-focus-visible:opacity-100 group-has-focus-visible:grayscale-0 group-has-data-[state=open]:opacity-100 group-has-data-[state=open]:grayscale-0 group-data-selected:opacity-100 group-data-selected:grayscale-0 [@media(hover:hover)]:group-hover:opacity-100 [@media(hover:hover)]:group-hover:grayscale-0',
          )}
        />
        <span className='min-w-0 flex-1 truncate text-sm text-muted-foreground transition-colors duration-150 group-has-focus-visible:text-sidebar-accent-foreground group-has-data-[state=open]:text-sidebar-accent-foreground group-data-selected:text-sidebar-accent-foreground [@media(hover:hover)]:group-hover:text-sidebar-accent-foreground'>
          {titleOf(call)}
        </span>
      </Button>
      {live && <JoinButton call={call} className='mr-1 h-6 rounded-md px-2 text-xs' />}
      {withMenu && <MeetingActionsMenu call={call} className='mr-1' />}
    </li>
  );
}

function MeetingTimes({
  call,
  live,
  now,
  className,
}: {
  call: MeetCall;
  live: boolean;
  now: number;
  className?: string;
}): ReactElement | null {
  if (typeof call.startsAt !== 'number') return null;
  return (
    <p className={cn('flex items-center gap-2 text-sm tabular-nums text-foreground', className)}>
      {time(call.startsAt)}
      {typeof call.endsAt === 'number' && (
        <>
          <ArrowRight size={14} aria-hidden='true' className='text-muted-foreground' />
          {time(call.endsAt)}
        </>
      )}
      {!live && (
        <span className='ml-auto text-xs text-muted-foreground'>
          {dayLabel(call.startsAt, now)}
        </span>
      )}
    </p>
  );
}

// UpcomingRow repeats this on its `before:` layer, spelled out since Tailwind can't see
// classes built at runtime.
export const CARD =
  'rounded-xl border border-sidebar-border bg-background shadow-[0_1px_2px_rgba(0,0,0,0.04),0_4px_12px_-6px_rgba(0,0,0,0.12)]';

function UpcomingRow({
  call,
  live,
  now,
  expanded,
  onToggle,
}: {
  call: MeetCall;
  live: boolean;
  now: number;
  expanded: boolean;
  onToggle: () => void;
}): ReactElement {
  const detailsId = `meeting-${call.externalId}-details`;
  return (
    <li
      className={cn(
        // One radius in both states, so the corners never jump.
        'group relative rounded-xl',
        ENTER,
        // Card surface on its own layer that only fades: animating the shadow made corners stutter.
        "before:pointer-events-none before:absolute before:inset-0 before:rounded-xl before:border before:border-sidebar-border before:bg-background before:shadow-[0_1px_2px_rgba(0,0,0,0.04),0_4px_12px_-6px_rgba(0,0,0,0.12)] before:opacity-0 before:transition-opacity before:duration-200 before:ease-[cubic-bezier(0.23,1,0.32,1)] before:content-['']",
        // Hover fill on in both states (the card covers it), or it flashes under the fading card.
        'has-focus-visible:bg-sidebar-accent [@media(hover:hover)]:hover:bg-sidebar-accent',
        expanded && 'before:opacity-100',
      )}
    >
      <Button
        variant='ghost'
        size='inline'
        onClick={onToggle}
        aria-expanded={expanded}
        aria-controls={detailsId}
        className='relative h-9 w-full gap-2.5 rounded-xl px-3 text-left font-normal hover:bg-transparent'
        data-track-category='meet-bot'
        data-track-name='meeting-expand'
      >
        <MeetLogo />
        {/* No weight change on open: a bolder title is wider and would re-truncate. */}
        <span className='min-w-0 flex-1 truncate text-sm text-foreground'>{titleOf(call)}</span>
        {typeof call.startsAt === 'number' && (
          <span
            aria-hidden={expanded}
            className={cn(
              'shrink-0 text-xs tabular-nums text-muted-foreground transition-opacity duration-150',
              expanded && 'opacity-0',
            )}
          >
            {live ? 'Now' : time(call.startsAt)}
          </span>
        )}
      </Button>
      {/* Grid rows 0fr → 1fr animates the height without measuring it. */}
      <div
        id={detailsId}
        className={cn(
          // `relative` keeps it above the card layer.
          'relative grid transition-[grid-template-rows,opacity] duration-200 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none',
          expanded ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0',
        )}
        {...(!expanded && { inert: true })}
      >
        <div className='overflow-hidden'>
          <div className='px-3 pb-3'>
            <MeetingTimes call={call} live={live} now={now} />
            {live && <JoinButton call={call} className='mt-3 h-9 w-full rounded-lg' />}
          </div>
        </div>
      </div>
    </li>
  );
}

function ShowMore({
  label,
  onClick,
  loading = false,
  trackName,
}: {
  label: string;
  onClick: () => void;
  loading?: boolean;
  trackName: string;
}): ReactElement {
  return (
    <Button
      variant='ghost'
      size='inline'
      onClick={onClick}
      disabled={loading}
      aria-busy={loading}
      className='group mt-0.5 h-8 w-full justify-start gap-2.5 rounded-[10px] px-3 text-[13px] font-normal text-muted-foreground transition-[color,background-color,transform] duration-150 ease-out active:scale-[0.98] disabled:opacity-100 motion-reduce:active:scale-100 [@media(hover:hover)]:hover:bg-sidebar-accent [@media(hover:hover)]:hover:text-sidebar-accent-foreground'
      data-track-category='meet-bot'
      data-track-name={trackName}
    >
      <span className='flex w-[17px] shrink-0 justify-center' aria-hidden='true'>
        {loading ? (
          <Loader2 className='size-3.5 animate-spin motion-reduce:animate-none' />
        ) : (
          <ChevronDown
            size={14}
            className='transition-transform duration-150 ease-out [@media(hover:hover)]:group-hover:translate-y-px'
          />
        )}
      </span>
      {loading ? 'Loading…' : label}
    </Button>
  );
}

const GHOST_BAR = 'rounded-full bg-sidebar-border';

const ARRIVE = 'transition-opacity duration-150 ease-out starting:opacity-0';

/** Loading skeleton, or the empty state once both queries say there are no meetings. */
function NoMeetings({ loading }: { loading: boolean }): ReactElement {
  return (
    <section
      {...(loading
        ? { 'aria-label': 'Loading meetings', 'aria-busy': true }
        : { 'aria-labelledby': 'no-meetings-title' })}
      // Laid out like the real list, so nothing moves when it arrives.
      className={cn(
        'min-h-0 flex-1 overflow-y-auto',
        ARRIVE,
        loading && 'animate-pulse motion-reduce:animate-none',
      )}
    >
      {loading ? (
        <div aria-hidden='true' className='mb-1 mt-4 flex h-7 items-center px-3'>
          <span className={cn(GHOST_BAR, 'h-2 w-14')} />
        </div>
      ) : (
        <h3 className={cn(SECTION_LABEL, ARRIVE)}>Meetings</h3>
      )}

      {/* Dashed outline, not a raised card: a filled one looked like the button above. */}
      <div className='rounded-xl border border-dashed border-sidebar-border p-3'>
        {loading ? (
          <div aria-hidden='true'>
            <div className='flex h-5 items-center gap-2.5'>
              <MeetLogo className='opacity-60 grayscale' />
              <span className={cn(GHOST_BAR, 'h-2.5 w-28')} />
            </div>
            <div className='mt-2.5 flex h-5 items-center gap-2'>
              <span className={cn(GHOST_BAR, 'h-2 w-11')} />
              <span className={cn(GHOST_BAR, 'h-2 w-11')} />
            </div>
          </div>
        ) : (
          <div className={ARRIVE}>
            <p className='flex items-center gap-2.5'>
              <MeetLogo />
              <span
                id='no-meetings-title'
                className='text-sm font-medium text-sidebar-accent-foreground'
              >
                No meetings yet
              </span>
            </p>
            <p className='mt-2.5 text-pretty text-[13px] leading-5 text-muted-foreground'>
              Add Xyne Automatic to a Google Meet and its notes show up here.
            </p>
          </div>
        )}
      </div>

      <ul
        aria-hidden='true'
        className='pointer-events-none mt-2 flex select-none flex-col gap-1 [mask-image:linear-gradient(to_bottom,black,transparent)]'
      >
        {['w-32', 'w-24', 'w-36'].map(width => (
          <li key={width} className='flex h-9 items-center gap-2.5 px-3'>
            <MeetLogo className='opacity-60 grayscale' />
            <span className={cn(GHOST_BAR, 'h-2.5', width)} />
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Meet Bot sidebar: the next meeting as a card, then upcoming and past Google Meets. */
export function MeetingsList({
  children,
}: {
  /** Shown after the meetings, in the same scroll area (the chat history). */
  children?: ReactNode;
}): ReactElement | null {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const [expanded, setExpanded] = useState<string | null>(null);
  const [upcomingLimit, setUpcomingLimit] = useState(FIRST_SHOWN);
  const [pastOpened, setPastOpened] = useState(false);
  const fade = useScrollFade<HTMLDivElement>('y', 32);
  // Ticks so "live" stays current while the page is open.
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(id);
  }, []);

  // Stable for the life of the list: a moving cutoff would restart the query every render.
  const [startsBefore] = useState(() => Date.now() + 3 * DAY);
  const [scheduled, scheduledDetails] = useCachedQuery(
    queries.userUpcomingScheduledCalls({ startsBefore }),
  );
  // "Show more" raises the limit on the same live query, so rows already here stay.
  const [pastLimit, setPastLimit] = useState(PAST_PAGE);
  const [fetchedHistory, historyDetails] = useCachedQuery(
    queries.userCallHistoryParticipantOnly({ limit: pastLimit, start: null }),
  );
  // While a larger page loads, keep the current rows: the new ones then land in one step,
  // not batch by batch as they sync.
  const shownHistory = useRef(fetchedHistory);
  const loadingMore = historyDetails.type !== 'complete' && pastLimit > PAST_PAGE;
  if (!loadingMore) shownHistory.current = fetchedHistory;
  const history = shownHistory.current;
  // Counted before the Meet filter, since the server pages over all calls. A page of only
  // non-Meet calls adds no rows; move the filter into the query if that becomes common.
  // While loading, the partial page is short, so it can't yet say there is nothing older.
  const hasOlder = loadingMore || (fetchedHistory?.length ?? 0) >= pastLimit;

  // Meet Bot only works in Google Meet.
  const upcoming = ((scheduled ?? []) as readonly MeetCall[]).filter(
    call => isGoogleMeetCall(call) && (call.endsAt ?? call.startsAt ?? 0) > now,
  );
  const recent = ((history ?? []) as readonly MeetCall[]).filter(isGoogleMeetCall);
  const hasMeetings = upcoming.length > 0 || recent.length > 0;
  // Set the commit after the first meetings render, so they don't count as arriving.
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (hasMeetings) setReady(true);
  }, [hasMeetings]);
  if (!hasMeetings) {
    // Skeleton until both queries answer, so "No meetings yet" never flashes by.
    const loaded = scheduledDetails.type === 'complete' && historyDetails.type === 'complete';
    return (
      <div className='no-scrollbar min-h-0 flex-1 overflow-y-auto'>
        <NoMeetings loading={!loaded} />
        {children}
      </div>
    );
  }

  // Relative child route, so this sidebar stays and the workspace prefix carries over.
  const open = (call: MeetCall): void => void navigate(`calls/${call.externalId}/detail`);
  const isLive = (call: MeetCall): boolean => (call.startsAt ?? Infinity) - JOIN_EARLY <= now;
  const live = upcoming.filter(isLive);
  const soon = upcoming.filter(call => !isLive(call));
  // Only cut when it hides at least two: hiding one costs as much room as showing it.
  const shownSoon = soon.length > upcomingLimit + 1 ? soon.slice(0, upcomingLimit) : soon;
  const nextUpcomingLimit =
    upcomingLimit === FIRST_SHOWN ? UPCOMING_PAGE : upcomingLimit + UPCOMING_PAGE;
  const nextSoon = soon.length > nextUpcomingLimit + 1 ? nextUpcomingLimit : soon.length;
  // Never cut the open meeting: its highlighted row would vanish.
  const isOpen = (call: MeetCall): boolean => pathname.endsWith(`/calls/${call.externalId}/detail`);
  const shownRecent =
    pastOpened || recent.length <= FIRST_SHOWN + 1 || recent.slice(FIRST_SHOWN).some(isOpen)
      ? recent
      : recent.slice(0, FIRST_SHOWN);
  const days = new Map<string, MeetCall[]>();
  for (const call of shownSoon) {
    const day = dayLabel(call.startsAt ?? now, now);
    days.set(day, [...(days.get(day) ?? []), call]);
  }
  const group = (
    label: string,
    icon: ComponentType<PikaIconProps>,
    calls: readonly MeetCall[],
    withCard: boolean,
  ): ReactElement => {
    const [first, ...rest] = calls;
    const rows = withCard ? rest : calls;
    return (
      <section key={label} aria-label={label}>
        <SectionLabel icon={icon}>{label}</SectionLabel>
        {withCard && first && (
          <div className={cn(CARD, 'p-3')}>
            <p className='flex items-center gap-2.5'>
              <MeetLogo />
              <span className='min-w-0 flex-1 truncate text-sm font-medium text-foreground'>
                {titleOf(first)}
              </span>
            </p>
            <MeetingTimes call={first} live={isLive(first)} now={now} className='mt-2.5' />
            {isLive(first) && <JoinButton call={first} className='mt-3 h-9 w-full rounded-lg' />}
          </div>
        )}
        {rows.length > 0 && (
          <ul className={cn('flex flex-col gap-1', withCard && 'mt-2')}>
            {rows.map(call => (
              <UpcomingRow
                key={call.externalId}
                call={call}
                live={isLive(call)}
                now={now}
                expanded={expanded === call.externalId}
                onToggle={() =>
                  setExpanded(id => (id === call.externalId ? null : call.externalId))
                }
              />
            ))}
          </ul>
        )}
      </section>
    );
  };

  return (
    <div
      ref={fade.ref}
      data-ready={ready || undefined}
      onScroll={fade.onScroll}
      style={fade.style}
      className='no-scrollbar min-h-0 flex-1 overflow-y-auto'
    >
      {live.length > 0 && group('Happening now', VoiceRecording, live, true)}
      {/* Calls arrive in start order, so each day's calls are already together. */}
      {[...days.entries()].map(([day, calls], i) =>
        day === 'Today'
          ? group('Up next', AlarmDefault, calls, live.length === 0 && i === 0)
          : group(day, CalendarTimer, calls, live.length === 0 && i === 0),
      )}
      {shownSoon.length < soon.length && (
        <ShowMore
          label={`Show ${nextSoon - shownSoon.length} more`}
          onClick={() => setUpcomingLimit(nextUpcomingLimit)}
          trackName='meetings-upcoming-show-more'
        />
      )}

      {groupItemsByDate(
        shownRecent.map(call => ({
          id: call.externalId,
          startedAt: call.startedAt ?? call.startsAt ?? now,
          call,
        })),
        new Date(now),
      ).map(group => (
        <section key={group.id}>
          <SectionLabel icon={ReminderAnticlockwise}>
            {group.label === 'Today' ? 'Earlier today' : group.label}
          </SectionLabel>
          <ul className='flex flex-col gap-0.5'>
            {group.items.map(({ call }) => (
              <MeetingRow
                key={call.externalId}
                call={call}
                live={false}
                withMenu
                selected={isOpen(call)}
                onOpen={() => open(call)}
              />
            ))}
          </ul>
        </section>
      ))}

      {recent.length > 0 && (shownRecent.length < recent.length || hasOlder) && (
        <ShowMore
          label={
            shownRecent.length < recent.length
              ? `Show ${recent.length - shownRecent.length} more`
              : 'Show older'
          }
          onClick={() => {
            if (shownRecent.length < recent.length) setPastOpened(true);
            else setPastLimit(limit => limit + PAST_PAGE);
          }}
          loading={loadingMore}
          trackName='meetings-show-more'
        />
      )}
      {children}
    </div>
  );
}
