import { useMemo, useState, type ReactElement, type ReactNode } from 'react';
import { startOfWeek } from 'date-fns';
import { useLocation, useNavigate } from 'react-router-dom';
import type { OatsCallState } from './MeetBotCallDetail';
import { SearchDefault } from '@xyne/icons';
import AvatarGroup from '../../components/ui/Avatar/AvatarGroup';
import { Button } from '../../components/ui/Button/Button';
import { SegmentedToggle } from '../../components/ui/SegmentedToggle';
import { usePaginatedCalls } from '../../hooks/usePaginatedCalls';
import { useSelf, useUsers } from '../../hooks/useUsers';
import { cn } from '../../utils/classNames';
import { buildDateGroupedRowsFromItems } from '../../utils/dateGroupedList';
import { isGoogleMeetCall } from '../../utils/meetNotetaker';
import { getUserDisplayName } from '../../utils/userDisplayName';
import { getPreviewParticipantUserIds } from '../CallHistoryScreen/callHistoryItem.utils';
import { MeetingActionsMenu } from './MeetingActionsMenu';
import { MeetLogo, time, titleOf, type MeetCall } from './MeetingsList';
import { ARRIVE, QUIET_LOGO, ROW, Recurring, STRETCH, firstLine, span } from './OatsTimeline';

type Filter = 'all' | 'recurring';

type PastCall = MeetCall & {
  id: string;
  startedAt: number;
  endedAt?: number | null;
  isRecurring?: boolean | null;
  recurringSeriesId?: string | null;
  aiSummary?: string | null;
  participantPreviewUserIds?: string | null;
};

const FILTERS = [
  { value: 'all' as const, label: 'All' },
  { value: 'recurring' as const, label: 'Recurring' },
];

const isRecurring = (call: PastCall): boolean => !!(call.isRecurring || call.recurringSeriesId);

/** How long the call ran, else how long it was booked for. */
function lengthOf(call: PastCall): number {
  if (call.endedAt) return call.endedAt - call.startedAt;
  if (call.startsAt && call.endsAt) return call.endsAt - call.startsAt;
  return 0;
}

const sameDay = (a: number, b: number): boolean =>
  new Date(a).toDateString() === new Date(b).toDateString();

/** Today and yesterday already say the day in their heading; older groups span days, so the row does. */
function whenOf(at: number, now: number): string {
  if (sameDay(at, now) || sameDay(at, now - 86_400_000)) return time(at);
  const day = new Date(at).toLocaleDateString([], { weekday: 'short', day: 'numeric' });
  return `${day} · ${time(at)}`;
}

const STRONG = 'font-medium tabular-nums text-foreground';

function Summary({ calls, now }: { calls: PastCall[]; now: number }): ReactElement {
  // Monday-start, the same week the list's "This week" heading uses.
  const weekStart = startOfWeek(now, { weekStartsOn: 1 }).getTime();
  const week = calls.filter(call => call.startedAt >= weekStart);
  if (week.length === 0) {
    return (
      <>
        Last call{' '}
        <span className={STRONG}>
          {new Date(calls[0]!.startedAt).toLocaleDateString([], {
            month: 'short',
            day: 'numeric',
          })}
        </span>
      </>
    );
  }
  const total = week.reduce((sum, call) => sum + lengthOf(call), 0);
  return (
    <>
      <span className={STRONG}>{week.length}</span> {week.length === 1 ? 'call' : 'calls'} this week
      {total > 0 && (
        <>
          <span aria-hidden='true' className='mx-2 text-muted-foreground/50'>
            ·
          </span>
          <span className={STRONG}>{span(total)}</span> in meetings
        </>
      )}
    </>
  );
}

function PastCallRow({
  call,
  now,
  selfId,
  names,
}: {
  call: PastCall;
  now: number;
  selfId?: string | undefined;
  names: Map<string, string>;
}): ReactElement {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const others = getPreviewParticipantUserIds(call.participantPreviewUserIds, selfId);
  const withLine = others.length
    ? `With ${others
        .slice(0, 3)
        .map(id => names.get(id) ?? 'someone')
        .join(', ')}${others.length > 3 ? ` and ${others.length - 3} more` : ''}`
    : null;
  const subline = firstLine(call.aiSummary) ?? withLine;
  const length = lengthOf(call);

  return (
    <li className={cn(ROW, 'flex items-start gap-3 px-3 py-2.5')}>
      <MeetLogo className={cn(QUIET_LOGO, 'mt-[5px]')} />
      <div
        className={cn(
          'min-w-0 flex-1',
          others.length === 0 &&
            'group-has-focus-visible:mask-[linear-gradient(to_left,transparent_1.5rem,black_3.5rem)] group-has-data-[state=open]:mask-[linear-gradient(to_left,transparent_1.5rem,black_3.5rem)] [@media(hover:hover)]:group-hover:mask-[linear-gradient(to_left,transparent_1.5rem,black_3.5rem)]',
        )}
      >
        <div className='flex items-center gap-2'>
          <button
            type='button'
            onClick={() =>
              void navigate(`../calls/${call.externalId}/detail`, {
                state: { backTo: pathname } satisfies OatsCallState,
              })
            }
            title={titleOf(call)}
            className={cn(STRETCH, 'text-[15px] leading-6 text-foreground')}
            data-track-category='meet-bot'
            data-track-name='past-calls-open'
          >
            {titleOf(call)}
          </button>
          {isRecurring(call) && <Recurring />}
        </div>
        {subline && (
          <p className='truncate text-[13px] leading-5 text-muted-foreground'>{subline}</p>
        )}
      </div>
      {/* Gives way to the sliding time, which passes over where it sits. */}
      {others.length > 0 && (
        <AvatarGroup
          userIds={others}
          size='xs'
          count={3}
          className='mt-1 hidden transition-opacity duration-150 ease-out group-has-focus-visible:opacity-0 group-has-data-[state=open]:opacity-0 sm:flex [@media(hover:hover)]:group-hover:opacity-0'
        />
      )}
      <div className='flex shrink-0 flex-col items-end text-[13px] leading-6 tabular-nums text-muted-foreground transition-transform duration-150 ease-out group-has-focus-visible:-translate-x-8 group-has-data-[state=open]:-translate-x-8 motion-reduce:transition-none [@media(hover:hover)]:group-hover:-translate-x-8'>
        <span>{whenOf(call.startedAt, now)}</span>
        {length > 0 && <span className='text-xs leading-5'>{span(length)}</span>}
      </div>
      <MeetingActionsMenu call={call} />
    </li>
  );
}

function Quiet({ title, children }: { title: string; children: ReactNode }): ReactElement {
  return (
    <div className={cn('mt-10 flex flex-col items-center text-center', ARRIVE)}>
      <p className='text-[15px] font-medium text-foreground'>{title}</p>
      <p className='mt-1 max-w-sm text-pretty text-sm text-muted-foreground'>{children}</p>
    </div>
  );
}

/** Laid out like the real rows, so nothing moves when the calls arrive. */
function Skeleton(): ReactElement {
  return (
    <div
      aria-label='Loading calls'
      aria-busy='true'
      className='mt-6 animate-pulse motion-reduce:animate-none'
    >
      <span className='block h-2 w-16 rounded-full bg-sidebar-border' />
      {['w-44', 'w-32', 'w-52', 'w-36'].map(width => (
        <div key={width} className='mt-5 flex items-center gap-3'>
          <span className='size-3.5 rounded bg-sidebar-border' />
          <span className={cn('h-2.5 rounded-full bg-sidebar-border', width)} />
          <span className='ml-auto h-2.5 w-14 rounded-full bg-sidebar-border' />
        </div>
      ))}
    </div>
  );
}

export function OatsPastCalls(): ReactElement {
  const [now] = useState(Date.now);
  const [filter, setFilter] = useState<Filter>('all');
  const [query, setQuery] = useState('');
  const self = useSelf();
  const users = useUsers();
  const names = useMemo(
    () => new Map(users.map(user => [user.id, getUserDisplayName(user)])),
    [users],
  );
  const { calls, hasMoreCalls, loadMoreCalls, isLoading } = usePaginatedCalls({
    participantOnly: true,
  });

  const meets = useMemo(
    () => (calls as unknown as readonly PastCall[]).filter(isGoogleMeetCall),
    [calls],
  );
  const needle = query.trim().toLowerCase();
  const shown = meets.filter(
    call =>
      (filter === 'all' || isRecurring(call)) &&
      (!needle || titleOf(call).toLowerCase().includes(needle)),
  );
  const rows = useMemo(() => buildDateGroupedRowsFromItems(shown, new Date(now)), [shown, now]);

  return (
    <div className='h-full w-full overflow-y-auto bg-background'>
      <div className='mx-auto w-full max-w-3xl px-4 pb-16 pt-6'>
        <header>
          <h1 className='animate-fadeUp font-serif text-[26px] font-normal italic leading-tight text-foreground'>
            Past calls
          </h1>
          <p className='mt-1.5 min-h-6 text-[15px] leading-6 text-muted-foreground'>
            {!isLoading && (
              <span className='transition-opacity duration-200 ease-out starting:opacity-0'>
                {meets.length > 0 ? (
                  <Summary calls={meets} now={now} />
                ) : (
                  'Every Google Meet Oats joins with you, and what came out of it'
                )}
              </span>
            )}
          </p>
        </header>

        <div className='sticky top-0 z-20 -mx-4 mt-4 bg-background/90 px-4 py-3 backdrop-blur-md after:pointer-events-none after:absolute after:inset-x-0 after:top-full after:h-4 after:bg-linear-to-b after:from-background/90 after:to-transparent'>
          <div className='flex items-center gap-3'>
            <label className='relative min-w-0 flex-1'>
              <span className='sr-only'>Search past calls</span>
              <SearchDefault
                aria-hidden='true'
                size={16}
                className='pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground'
              />
              <input
                type='search'
                value={query}
                onChange={event => setQuery(event.target.value)}
                placeholder='Search calls'
                data-track-category='meet-bot'
                data-track-name='past-calls-search'
                className='h-9 w-full rounded-full border border-border bg-transparent pl-9 pr-4 text-sm text-foreground outline-hidden transition-[border-color,box-shadow] duration-150 placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/10'
              />
            </label>
            <SegmentedToggle
              options={FILTERS}
              value={filter}
              onChange={setFilter}
              tone='primary'
              className='h-9'
              trackCategory='meet-bot'
              trackPrefix='past-calls-filter'
            />
          </div>
        </div>

        {isLoading ? (
          <Skeleton />
        ) : meets.length === 0 ? (
          <Quiet title='No past calls yet'>
            When Oats joins a Google Meet with you, the call and its notes show here.
          </Quiet>
        ) : rows.length === 0 ? (
          <Quiet title={needle ? 'No calls match' : 'No recurring calls'}>
            {needle
              ? 'Try another title, or clear the search.'
              : 'Calls that repeat on your calendar show here.'}
          </Quiet>
        ) : (
          <ul className='-mx-3 flex flex-col'>
            {rows.map(row =>
              row.type === 'group' ? (
                <li
                  key={row.id}
                  className='mb-1 mt-5 flex h-7 items-center px-3 text-xs font-medium tracking-[0.48px] text-sidebar-foreground first:mt-1'
                >
                  <h2>{row.label}</h2>
                </li>
              ) : (
                <PastCallRow
                  key={row.id}
                  call={row.item}
                  now={now}
                  selfId={self?.id}
                  names={names}
                />
              ),
            )}
          </ul>
        )}

        {!isLoading && hasMoreCalls && (
          <div className='mt-6 flex justify-center'>
            <Button
              variant='ghost'
              size='inline'
              onClick={loadMoreCalls}
              className='h-8 rounded-full px-4 text-[13px] font-normal text-muted-foreground transition-[color,background-color,transform] duration-150 ease-out active:scale-[0.97] motion-reduce:active:scale-100'
              data-track-category='meet-bot'
              data-track-name='past-calls-load-older'
            >
              Show older calls
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
