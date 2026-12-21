import { useState, type ReactElement } from 'react';
import * as PopoverPrimitive from '@radix-ui/react-popover';
import {
  CheckTickSingle as Check,
  FilterLines,
  MultipleCrossCancelDefault,
  SearchDefault as Search,
  VoiceRecording,
} from '@xyne/icons';
import Input from '../../../components/ui/Input/Input';
import { Switch } from '../../../components/ui/Switch';
import { summarize } from '../../../components/Tickets/TicketsHeader/filterChips';
import { cn } from '../../../utils/classNames';
import {
  ACTIONS,
  CALLS,
  callOf,
  NO_FILTER,
  type CallFilter,
  type TaskSheetState,
} from './useTaskSheet';

/** One half of the joined control; the border and radius live on the shared frame. */
const SEGMENT =
  'flex h-full items-center outline-hidden transition-colors duration-150 ease-out hover:bg-muted focus-visible:bg-muted';

/** The Tickets filter picker, for calls: search, pick several, optionally exclude them. */
function CallPicker({ sheet }: { sheet: TaskSheetState }): ReactElement {
  const [query, setQuery] = useState('');
  const { filter } = sheet;
  const exclude = filter.mode === 'exclude';
  const shown = CALLS.filter(call => call.title.toLowerCase().includes(query.trim().toLowerCase()));
  const allShown = shown.length > 0 && shown.every(call => filter.calls.includes(call.id));

  // Emptying the list drops "exclude", like the assignee filter does.
  const set = (calls: string[], mode: CallFilter['mode'] = filter.mode): void =>
    sheet.setFilter(calls.length === 0 ? NO_FILTER : { mode, calls });
  const toggle = (id: string): void =>
    set(filter.calls.includes(id) ? filter.calls.filter(c => c !== id) : [...filter.calls, id]);
  const shownIds = shown.map(call => call.id);
  const toggleAll = (): void =>
    set(
      allShown
        ? filter.calls.filter(id => !shownIds.includes(id))
        : [...new Set([...filter.calls, ...shownIds])],
    );

  const row = (selected: boolean): string =>
    cn(
      'flex w-full items-center gap-3 rounded-md px-3 py-2 outline-hidden transition-colors focus-visible:ring-2 focus-visible:ring-ring',
      selected ? 'bg-accent text-accent-foreground' : 'text-foreground hover:bg-muted',
    );

  return (
    <div className='flex w-80 flex-col overflow-hidden rounded-lg border border-border bg-background shadow-lg'>
      <div className='border-b border-border p-3'>
        <div className='relative'>
          <Search className='pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground' />
          <Input
            autoFocus
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder='Search calls...'
            className='h-9 pl-9'
            data-track-category='meet-bot'
            data-track-name='task-filter-search'
          />
        </div>
        <div className='mt-2.5 flex items-center justify-between px-0.5'>
          <span
            className={cn(
              'text-xs font-medium',
              filter.calls.length === 0 ? 'text-muted-foreground/60' : 'text-muted-foreground',
            )}
          >
            Exclude selected
          </span>
          <Switch
            checked={exclude}
            onCheckedChange={() => set(filter.calls, exclude ? 'include' : 'exclude')}
            aria-label='Exclude selected'
            disabled={filter.calls.length === 0}
          />
        </div>
      </div>
      <div className='max-h-80 space-y-0.5 overflow-y-auto p-1'>
        {shown.length === 0 ? (
          <p className='p-8 text-center text-sm text-muted-foreground'>No calls found</p>
        ) : (
          <>
            <button
              type='button'
              onClick={toggleAll}
              className={cn(row(allShown), 'border-b border-border/50')}
              data-track-category='meet-bot'
              data-track-name='task-filter-select-all'
            >
              <span className='flex-1 text-left text-sm font-medium text-primary'>
                {allShown ? 'Deselect all' : 'Select all'}
              </span>
              {allShown && <Check className='size-4 shrink-0 text-primary' aria-hidden='true' />}
            </button>
            {shown.map(call => {
              const selected = filter.calls.includes(call.id);
              const open = ACTIONS.filter(a => a.callId === call.id && !sheet.isDone(a.id)).length;
              return (
                <button
                  key={call.id}
                  type='button'
                  aria-pressed={selected}
                  onClick={() => toggle(call.id)}
                  className={row(selected)}
                  data-track-category='meet-bot'
                  data-track-name='task-filter-toggle-call'
                >
                  <VoiceRecording
                    className='size-4 shrink-0 text-muted-foreground'
                    aria-hidden='true'
                  />
                  <span className='min-w-0 flex-1 truncate text-left text-sm'>{call.title}</span>
                  <span className='shrink-0 text-xs tabular-nums text-muted-foreground'>
                    {open || ''}
                  </span>
                  <Check
                    className={cn('size-4 shrink-0 text-primary', !selected && 'invisible')}
                    aria-hidden='true'
                  />
                </button>
              );
            })}
          </>
        )}
      </div>
      {/* The one thing include and exclude disagree on: calls the bot records after today. */}
      {filter.calls.length > 0 && (
        <p className='border-t border-border bg-muted p-3 text-xs text-muted-foreground'>
          {exclude ? 'New calls will still show up' : 'New calls stay hidden until you add them'}
        </p>
      )}
    </div>
  );
}

/**
 * The toolbar's filter: "Filter" until calls are picked, then "Call is any of Hiring sync ×".
 * Sized like the Tickets toolbar buttons (30px), not its 26px filter-row chips, and the picker
 * anchors to the whole control so it lines up with its right edge, × included.
 */
export function TaskSheetCallFilter({ sheet }: { sheet: TaskSheetState }): ReactElement {
  const [open, setOpen] = useState(false);
  const { mode, calls } = sheet.filter;
  const active = calls.length > 0;
  const many = calls.length > 1;
  const operator =
    mode === 'exclude' ? (many ? 'is none of' : 'is not') : many ? 'is any of' : 'is';

  return (
    <PopoverPrimitive.Root open={open} onOpenChange={setOpen}>
      <PopoverPrimitive.Anchor asChild>
        <div
          className={cn(
            'inline-flex h-[30px] min-w-0 shrink-0 items-stretch overflow-hidden rounded-lg border bg-background text-[12.5px] transition-colors duration-150 ease-out',
            active || open ? 'border-foreground/20' : 'border-border',
          )}
        >
          <PopoverPrimitive.Trigger asChild>
            <button
              type='button'
              className={cn(SEGMENT, 'min-w-0 gap-1.5 px-3')}
              data-track-category='meet-bot'
              data-track-name='task-filter-open'
            >
              <FilterLines
                size={14}
                aria-hidden='true'
                className='shrink-0 text-muted-foreground'
              />
              {active ? (
                <>
                  <span className='shrink-0 whitespace-nowrap text-muted-foreground'>
                    Call {operator}
                  </span>
                  <span className='max-w-[180px] truncate font-semibold text-foreground'>
                    {summarize(
                      calls.map(id => callOf(id).title),
                      'calls',
                    )}
                  </span>
                </>
              ) : (
                <span className='font-semibold text-foreground'>Filter</span>
              )}
            </button>
          </PopoverPrimitive.Trigger>
          {active && (
            <button
              type='button'
              onClick={() => {
                setOpen(false);
                sheet.setFilter(NO_FILTER);
              }}
              aria-label='Clear call filter'
              title='Clear call filter'
              className={cn(
                SEGMENT,
                'w-[30px] shrink-0 justify-center border-l border-border text-muted-foreground hover:text-foreground',
              )}
              data-track-category='meet-bot'
              data-track-name='task-filter-clear'
            >
              <MultipleCrossCancelDefault size={13} aria-hidden='true' />
            </button>
          )}
        </div>
      </PopoverPrimitive.Anchor>
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content
          side='bottom'
          align='end'
          sideOffset={6}
          collisionPadding={12}
          onCloseAutoFocus={e => e.preventDefault()}
          // Grows from the control's corner, not its centre.
          className='z-60 origin-(--radix-popover-content-transform-origin) outline-hidden data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95'
        >
          <CallPicker sheet={sheet} />
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );
}
