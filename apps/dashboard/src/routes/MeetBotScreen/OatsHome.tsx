import { useEffect, useState, type ReactElement, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation, useQuery } from '@tanstack/react-query';
import { ArrowRight, CalendarEvent, CalendarTimer, ReminderAnticlockwise } from '@xyne/icons';
import GoogleLogo from '../../assets/icons/GoogleLogo';
import { Button } from '../../components/ui/Button/Button';
import { useCachedQuery } from '../../hooks/useCachedQuery';
import { getCalendarProvider, initCalendarOAuth } from '../../services/clients/calendarApi';
import { cn } from '../../utils/classNames';
import { isGoogleMeetCall } from '../../utils/meetNotetaker';
import { queries } from '../../zero/queries';
import { MeetLogo, SectionLabel, dayLabel, time, titleOf } from './MeetingsList';
import {
  ARRIVE,
  MeetLink,
  OatsTimeline,
  QUIET_LOGO,
  ROW,
  Recurring,
  STRETCH,
  firstLine,
  isLive,
  span,
  type DayCall,
} from './OatsTimeline';

const DAY = 24 * 60 * 60_000;
const PAST_SHOWN = 6;
const NEXT_SHOWN = 3;

const STRONG = 'font-medium text-foreground';
const TIME = 'tabular-nums text-foreground';

function Status({ calls, now }: { calls: DayCall[]; now: number }): ReactElement {
  const live = calls.find(call => isLive(call, now));
  if (live) {
    return (
      <>
        <span className={STRONG}>{titleOf(live)}</span> is on now, until{' '}
        <span className={TIME}>{time(live.endsAt)}</span>
      </>
    );
  }
  const next = calls.find(call => call.startsAt > now);
  if (next) {
    return (
      <>
        Your next call is <span className={STRONG}>{titleOf(next)}</span>, in{' '}
        <span className={TIME}>{span(next.startsAt - now)}</span>
      </>
    );
  }
  return <>{calls.length ? "That's all your meetings for today" : 'No meetings today'}</>;
}

function Section({
  icon,
  label,
  action,
  children,
}: {
  icon: Parameters<typeof SectionLabel>[0]['icon'];
  label: string;
  action?: ReactNode;
  children: ReactNode;
}): ReactElement {
  return (
    <section aria-label={label} className='mt-3'>
      <div className='-mx-3 flex items-center justify-between'>
        <SectionLabel icon={icon}>{label}</SectionLabel>
        {action}
      </div>
      {children}
    </section>
  );
}

const EmptyLine = ({ children }: { children: ReactNode }): ReactElement => (
  <p className={cn('text-[15px] leading-6 text-muted-foreground', ARRIVE)}>{children}</p>
);

function PastCalls({ calls, now }: { calls: DayCall[]; now: number }): ReactElement {
  const navigate = useNavigate();
  return (
    <ul className='-mx-3 flex flex-col gap-0.5'>
      {calls.map(call => {
        const summary = firstLine(call.aiSummary);
        const at = call.startsAt ?? call.startedAt ?? now;
        return (
          <li key={call.externalId} className={cn(ROW, 'px-3 py-2', ARRIVE)}>
            <div className='flex items-center gap-2.5'>
              <MeetLogo className={QUIET_LOGO} />
              <button
                type='button'
                onClick={() => void navigate(`../calls/${call.externalId}/detail`)}
                title={titleOf(call)}
                className={cn(STRETCH, 'text-[15px] leading-6 text-foreground')}
                data-track-category='meet-bot'
                data-track-name='home-past-open'
              >
                {titleOf(call)}
              </button>
              {call.isRecurring && <Recurring />}
              <span className='ml-auto shrink-0 pl-4 text-[13px] tabular-nums text-muted-foreground'>
                {dayLabel(at, now)} · {time(at)}
              </span>
            </div>
            {summary && (
              <p className='truncate pl-[27px] text-[13px] leading-5 text-muted-foreground'>
                {summary}
              </p>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** No page for scheduled calls yet, so the Meet link is the action. */
function NextCalls({ calls, now }: { calls: DayCall[]; now: number }): ReactElement {
  return (
    <ul className='-mx-3 flex flex-col gap-0.5'>
      {calls.map(call => (
        <li
          key={call.externalId}
          className={cn(
            'grid grid-cols-[6rem_4.5rem_minmax(0,1fr)_auto] items-center gap-x-3 px-3 py-2',
            ARRIVE,
          )}
        >
          <span className='text-[13px] text-muted-foreground'>{dayLabel(call.startsAt, now)}</span>
          <span className='text-[13px] tabular-nums text-muted-foreground'>
            {time(call.startsAt)}
          </span>
          <span className='flex min-w-0 items-center gap-2.5'>
            <MeetLogo />
            <span className='truncate text-[15px] leading-6 text-foreground' title={titleOf(call)}>
              {titleOf(call)}
            </span>
            {call.isRecurring && <Recurring />}
          </span>
          <span className='hidden sm:flex'>
            <MeetLink call={call} />
          </span>
        </li>
      ))}
    </ul>
  );
}

function LinkCalendar(): ReactElement {
  const link = useMutation({
    mutationFn: async () => {
      const electron = typeof window.electronAPI?.openExternal === 'function';
      const { authUrl } = await initCalendarOAuth(electron ? 'electron' : 'web');
      if (electron) window.electronAPI?.openExternal(authUrl);
      else window.location.href = authUrl;
    },
  });
  return (
    <div className={cn('mt-6 rounded-xl border border-dashed border-border p-5', ARRIVE)}>
      <p className='text-[15px] font-medium text-foreground'>Link your Google Calendar</p>
      <p className='mt-1.5 max-w-md text-pretty text-sm text-muted-foreground'>
        Oats joins the Google Meet calls on it and writes the notes.
      </p>
      <Button
        variant='outline'
        size='sm'
        onClick={() => link.mutate()}
        disabled={link.isPending}
        className='mt-4 gap-2 active:scale-[0.97] motion-reduce:active:scale-100'
        data-track-category='meet-bot'
        data-track-name='home-link-calendar'
      >
        <GoogleLogo className='size-4' />
        {link.isPending ? 'Opening Google…' : 'Link Google Calendar'}
      </Button>
      {link.isError && (
        <p role='alert' className='mt-2 text-xs text-destructive'>
          Couldn&apos;t open Google. Please try again.
        </p>
      )}
    </div>
  );
}

/** Laid out like the real rail, so nothing moves when the calls arrive. */
function Skeleton(): ReactElement {
  return (
    <div
      aria-label='Loading meetings'
      aria-busy='true'
      className='mt-6 animate-pulse motion-reduce:animate-none'
    >
      <span className='block h-2 w-14 rounded-full bg-sidebar-border' />
      {['w-40', 'w-28', 'w-48'].map(width => (
        <div key={width} className='mt-5 grid grid-cols-[4.25rem_1rem_minmax(0,1fr)] gap-x-3'>
          <span className='ml-auto h-2.5 w-10 rounded-full bg-sidebar-border' />
          <span className='mx-auto size-2 rounded-full bg-sidebar-border' />
          <span className={cn('ml-3 h-2.5 rounded-full bg-sidebar-border', width)} />
        </div>
      ))}
    </div>
  );
}

export function OatsHome(): ReactElement {
  const navigate = useNavigate();
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 30_000);
    return (): void => clearInterval(id);
  }, []);

  // Same numbers all day, so the queries only restart at midnight.
  const from = new Date(now).setHours(0, 0, 0, 0);
  const tomorrow = from + DAY;
  const [todayRows, todayDetails] = useCachedQuery(
    queries.userCallsInRange({ from, to: tomorrow }),
  );
  const [historyRows] = useCachedQuery(
    queries.userCallHistoryParticipantOnly({ limit: PAST_SHOWN * 2, start: null }),
  );
  const [upcomingRows] = useCachedQuery(
    queries.userUpcomingScheduledCalls({ startsBefore: from + 8 * DAY }),
  );
  const provider = useQuery({
    queryKey: ['calendar-provider'],
    queryFn: getCalendarProvider,
    staleTime: 5 * 60_000,
  });

  const meets = (rows: unknown): DayCall[] =>
    ((rows ?? []) as readonly DayCall[]).filter(isGoogleMeetCall);
  const today = meets(todayRows);
  // Today's calls already sit on the rail; this list starts at yesterday.
  const past = meets(historyRows)
    .filter(call => (call.startsAt ?? call.startedAt ?? 0) < from)
    .slice(0, PAST_SHOWN);
  const next = meets(upcomingRows)
    .filter(call => call.startsAt >= tomorrow)
    .slice(0, NEXT_SHOWN);

  const noCalendar = provider.isSuccess && provider.data === null;
  const loading = (today.length === 0 && todayDetails.type !== 'complete') || provider.isPending;

  return (
    <div className='h-full w-full overflow-y-auto bg-background '>
      <div className='mx-auto w-full max-w-3xl px-4 pt-6'>
        <header className='flex flex-col gap-1.5'>
          <h1 className='animate-fadeUp font-serif text-[26px] font-normal italic leading-tight text-foreground'>
            {new Date(now).toLocaleDateString([], {
              weekday: 'long',
              month: 'long',
              day: 'numeric',
            })}
          </h1>
          <p className='min-h-6 text-[15px] leading-6 text-muted-foreground'>
            {!loading && (
              <span className='transition-opacity duration-200 ease-out starting:opacity-0'>
                {noCalendar ? (
                  'Your calls and recordings, in one place'
                ) : (
                  <Status calls={today} now={now} />
                )}
              </span>
            )}
          </p>
        </header>

        {loading ? (
          <Skeleton />
        ) : (
          <>
            {noCalendar && <LinkCalendar />}
            {today.length > 0 && (
              <Section icon={CalendarEvent} label='Today'>
                <OatsTimeline calls={today} now={now} />
              </Section>
            )}
            <Section
              icon={ReminderAnticlockwise}
              label='Past calls'
              action={
                past.length > 0 && (
                  <Button
                    variant='ghost'
                    size='inline'
                    onClick={() => void navigate('../past-calls')}
                    className='group mt-4 h-7 gap-1.5 rounded-full pl-4 pr-3.5 text-[13px] font-normal text-muted-foreground transition-[color,background-color,transform] duration-150 ease-out active:scale-[0.97] motion-reduce:active:scale-100'
                    data-track-category='meet-bot'
                    data-track-name='home-past-view-all'
                  >
                    View all
                    <ArrowRight
                      aria-hidden='true'
                      className='size-3.5 transition-transform duration-200 ease-[cubic-bezier(0.23,1,0.32,1)]'
                    />
                  </Button>
                )
              }
            >
              {past.length > 0 ? (
                <PastCalls calls={past} now={now} />
              ) : (
                <EmptyLine>Your notes show here after each call.</EmptyLine>
              )}
            </Section>
            {next.length > 0 && (
              <Section icon={CalendarTimer} label='Next'>
                <NextCalls calls={next} now={now} />
              </Section>
            )}
          </>
        )}
      </div>
    </div>
  );
}
