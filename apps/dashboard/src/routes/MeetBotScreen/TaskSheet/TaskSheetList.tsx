import { useState, type CSSProperties, type ReactElement } from 'react';
import { CheckTickCircle, Flag, TicketToken, VoiceRecording } from '@xyne/icons';
import { cn } from '../../../utils/classNames';
import { SectionLabel } from '../MeetingsList';
import { TaskSheetHeader } from './TaskSheetHeader';
import { Due, ROW, TaskCheck } from './TaskSheetParts';
import { DUE_GROUPS, callOf, whenLabel, type Action, type TaskSheetState } from './useTaskSheet';

function ActionRow({ action, sheet }: { action: Action; sheet: TaskSheetState }): ReactElement {
  const isDone = sheet.isDone(action.id);
  const ticket = sheet.ticketOf(action.id);
  const isSelected = sheet.selected?.id === action.id;
  return (
    <li className={cn(ROW, 'flex h-10 items-center gap-3 px-3', isSelected && 'bg-accent')}>
      <TaskCheck
        checked={isDone}
        onChange={() => sheet.toggleDone(action.id)}
        label={`Mark "${action.text}" done`}
      />
      <button
        type='button'
        aria-current={isSelected}
        onClick={() => sheet.select(action.id)}
        className='flex h-full min-w-0 flex-1 items-center gap-3 text-left outline-hidden'
        data-track-category='meet-bot'
        data-track-name='task-open'
      >
        <span
          className={cn(
            'min-w-0 flex-1 truncate text-sm transition-colors duration-200 ease-out',
            isDone
              ? 'text-muted-foreground line-through decoration-muted-foreground/40'
              : 'text-foreground',
          )}
        >
          {action.text}
        </span>
        {ticket && (
          <span className='flex shrink-0 items-center gap-1 text-xs tabular-nums text-muted-foreground transition-opacity duration-200 ease-out starting:opacity-0'>
            <TicketToken size={12} aria-hidden='true' />
            {ticket}
          </span>
        )}
        {/* The call is already the heading when the sheet is scoped to one. */}
        {sheet.scope === null && (
          <span className='hidden max-w-[180px] shrink-0 items-center gap-1 text-xs text-muted-foreground 2xl:flex'>
            <VoiceRecording size={12} aria-hidden='true' className='shrink-0' />
            <span className='truncate'>{callOf(action.callId).title}</span>
          </span>
        )}
        {!isDone && <Due due={action.due} className='w-[76px] text-right' />}
      </button>
    </li>
  );
}

function Decisions({ sheet }: { sheet: TaskSheetState }): ReactElement {
  return (
    <>
      <SectionLabel icon={Flag} className='mt-6'>
        Decided
      </SectionLabel>
      <ul className='grid gap-x-8 px-3 xl:grid-cols-2'>
        {sheet.decisions.map(decision => {
          const call = callOf(decision.callId);
          return (
            <li key={decision.id} className='border-t border-border py-3'>
              <p className='text-sm font-medium leading-5 text-foreground'>{decision.text}</p>
              <p className='mt-0.5 text-[13px] leading-5 text-muted-foreground'>{decision.why}</p>
              {sheet.scope === null && (
                <p className='mt-1.5 flex items-center gap-1 text-xs text-muted-foreground'>
                  <VoiceRecording size={12} aria-hidden='true' />
                  {call.title} · {whenLabel(call.daysAgo)}
                </p>
              )}
            </li>
          );
        })}
      </ul>
    </>
  );
}

/** How far rows take to fade out under the header, in px. */
const FADE = 44;

/**
 * The scroll edge under the header: the rows themselves fade (a mask, not a colour laid over
 * them), along eased stops so the ramp has no visible start or end. The mask is a fade plus a
 * solid run, one fade taller than the list; parked at -FADE the fade sits above the list and
 * nothing is masked, and sliding it to 0 brings the fade in once the list scrolls.
 */
const EDGE_STOPS = [
  'transparent 0px',
  'rgb(0 0 0 / 0.05) 6px',
  'rgb(0 0 0 / 0.16) 12px',
  'rgb(0 0 0 / 0.34) 18px',
  'rgb(0 0 0 / 0.56) 24px',
  'rgb(0 0 0 / 0.76) 30px',
  'rgb(0 0 0 / 0.91) 37px',
  `black ${FADE}px`,
].join(', ');
const SCROLL_EDGE: CSSProperties = {
  maskImage: `linear-gradient(to bottom, ${EDGE_STOPS})`,
  maskSize: `100% calc(100% + ${FADE}px)`,
  maskRepeat: 'no-repeat',
};

/** The sheet's middle pane: my actions by urgency, then what was decided. */
export function TaskSheetList({ sheet }: { sheet: TaskSheetState }): ReactElement {
  const [scrolled, setScrolled] = useState(false);
  return (
    <section aria-label='Actions' className='flex min-w-0 flex-1 flex-col'>
      <TaskSheetHeader sheet={sheet} />
      <div
        onScroll={e => setScrolled(e.currentTarget.scrollTop > 0)}
        style={{ ...SCROLL_EDGE, maskPosition: scrolled ? '0 0' : `0 -${FADE}px` }}
        className='min-h-0 flex-1 overflow-y-auto px-3 pb-6 transition-[mask-position] duration-200 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none'
      >
        {DUE_GROUPS.map(group => {
          const actions = sheet.pending.filter(group.match);
          if (actions.length === 0) return null;
          return (
            <div key={group.label}>
              <SectionLabel icon={group.icon}>{group.label}</SectionLabel>
              <ul>
                {actions.map(action => (
                  <ActionRow key={action.id} action={action} sheet={sheet} />
                ))}
              </ul>
            </div>
          );
        })}
        {sheet.pending.length === 0 && (
          <p className='px-3 pt-6 text-sm text-muted-foreground'>Nothing open here.</p>
        )}
        {sheet.completed.length > 0 && (
          // Closed by default: finished work is there when you look for it, not in the way.
          <details className='group/done'>
            <summary className='cursor-pointer list-none [&::-webkit-details-marker]:hidden'>
              <SectionLabel icon={CheckTickCircle}>
                {sheet.completed.length} done
                <span className='text-muted-foreground group-open/done:hidden'>· Show</span>
              </SectionLabel>
            </summary>
            <ul>
              {sheet.completed.map(action => (
                <ActionRow key={action.id} action={action} sheet={sheet} />
              ))}
            </ul>
          </details>
        )}
        {sheet.decisions.length > 0 && <Decisions sheet={sheet} />}
      </div>
    </section>
  );
}
