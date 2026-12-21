import { useState, type ComponentType, type ReactElement, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ArrowRight,
  ArrowTurnUpLeft,
  CheckTickSingle,
  Flag,
  TicketToken,
  VoiceRecording,
  type PikaIconProps,
} from '@xyne/icons';
import { Button } from '../../../components/ui/Button/Button';
import { cn } from '../../../utils/classNames';
import { CARD, SectionLabel } from '../MeetingsList';
import { CreateTicketModal } from '../../../components/Tickets/CreateTicketModal/CreateTicketModal';
import { Due, Initials } from './TaskSheetParts';
import {
  ACTIONS,
  DECISIONS,
  callOf,
  dueDate,
  dueInfo,
  whenLabel,
  type Action,
  type TaskSheetState,
} from './useTaskSheet';

const PRESS =
  'transition-[color,background-color,border-color,transform] duration-150 ease-out motion-reduce:active:scale-100';

/** The icon tile, title and subtitle that head each card in the detail pane. */
function CardHeading({
  icon: Icon,
  title,
  subtitle,
  children,
}: {
  icon: ComponentType<PikaIconProps>;
  title: string;
  subtitle: string;
  children?: ReactNode;
}): ReactElement {
  return (
    <div className='flex items-center gap-2.5 p-3'>
      <span className='grid size-8 shrink-0 place-items-center rounded-lg bg-secondary text-foreground'>
        <Icon size={16} aria-hidden='true' />
      </span>
      <div className='min-w-0 flex-1'>
        <p className='truncate text-sm font-medium tabular-nums text-foreground'>{title}</p>
        <p className='truncate text-xs text-muted-foreground'>{subtitle}</p>
      </div>
      {children}
    </div>
  );
}

/** The call an action came from, and the line that created it. */
function SourceCard({ action }: { action: Action }): ReactElement {
  const navigate = useNavigate();
  const call = callOf(action.callId);
  return (
    <section aria-label='From the call' className={CARD}>
      <CardHeading
        icon={VoiceRecording}
        title={call.title}
        subtitle={`${whenLabel(call.daysAgo)} · ${call.people.length} people`}
      >
        <div className='flex shrink-0'>
          {call.people.map(person => (
            <Initials
              key={person}
              name={person}
              className='-ml-1.5 ring-2 ring-background first:ml-0'
            />
          ))}
        </div>
      </CardHeading>
      <div className='flex gap-2.5 border-t border-sidebar-border p-3'>
        <Initials name={action.speaker} className='mt-0.5' />
        <div className='min-w-0'>
          <p className='text-[13px] font-medium leading-5 text-foreground'>{action.speaker}</p>
          <p className='text-sm leading-[22px] text-xyne-fg-secondary'>{action.quote}</p>
        </div>
      </div>
      <Button
        variant='ghost'
        size='inline'
        onClick={() => void navigate(`../calls/${call.id}/detail`, { relative: 'path' })}
        className='group/open h-9 w-full justify-between rounded-none rounded-b-xl border-t border-sidebar-border px-3 text-[13px] font-medium text-muted-foreground hover:text-foreground'
        data-track-category='meet-bot'
        data-track-name='task-open-call'
      >
        Open the call
        <ArrowRight
          size={14}
          aria-hidden='true'
          className='transition-transform duration-150 ease-out [@media(hover:hover)]:group-hover/open:translate-x-0.5'
        />
      </Button>
    </section>
  );
}

/** The action's ticket, or the slot to create one. */
function TicketSlot({ action, sheet }: { action: Action; sheet: TaskSheetState }): ReactElement {
  const [creating, setCreating] = useState(false);
  const ticket = sheet.ticketOf(action.id);
  if (!ticket) {
    const call = callOf(action.callId);
    return (
      <>
        <Button
          variant='ghost'
          size='inline'
          onClick={() => setCreating(true)}
          className={cn(
            PRESS,
            'h-11 w-full justify-start gap-2.5 rounded-xl border border-dashed border-xyne-border-strong px-3 text-sm font-normal text-muted-foreground hover:bg-background hover:text-foreground active:scale-[0.99]',
          )}
          data-track-category='meet-bot'
          data-track-name='task-create-ticket'
        >
          <TicketToken size={16} aria-hidden='true' />
          Create a ticket from this
        </Button>
        {/* The app's own ticket form, prefilled from the action; no channel here, so it asks for one. */}
        {creating && (
          <CreateTicketModal
            isOpen
            onClose={() => setCreating(false)}
            channelId=''
            allowChannelSelection
            useLocalAttachments
            trackSource='meet_bot_task'
            initialTitle={action.text}
            initialDescription={`${action.speaker}, in "${call.title}": "${action.quote}"`}
            initialEta={action.due === null ? null : dueDate(action.due)}
            onTicketCreated={created => {
              sheet.linkTicket(action.id, created.xyneId ?? created.id);
              setCreating(false);
            }}
          />
        )}
      </>
    );
  }
  return (
    <section
      aria-label='Ticket'
      className={cn(CARD, 'transition-opacity duration-200 ease-out starting:opacity-0')}
    >
      <CardHeading icon={TicketToken} title={ticket} subtitle='Created from this action' />
    </section>
  );
}

/** The sheet's right pane: where the selected action came from, and what to do with it. */
export function TaskSheetDetail({
  action,
  sheet,
}: {
  action: Action;
  sheet: TaskSheetState;
}): ReactElement {
  const isDone = sheet.isDone(action.id);
  const { label, urgent } = dueInfo(action.due);
  const decisions = DECISIONS.filter(decision => decision.callId === action.callId);
  const siblings = ACTIONS.filter(item => item.callId === action.callId && item.id !== action.id);

  return (
    <aside
      aria-label='Action detail'
      className='hidden w-[380px] shrink-0 flex-col border-l border-border bg-xyne-surface-subtle lg:flex'
    >
      {/* Same 56px row as the list's toolbar, so both panes start on one line. */}
      <div className='flex h-14 shrink-0 items-center px-5'>
        <p
          className={cn(
            'text-xs font-medium',
            urgent && !isDone ? 'text-destructive' : 'text-muted-foreground',
          )}
        >
          {isDone
            ? 'Done'
            : action.due === null
              ? 'No due date'
              : action.due < -1
                ? label // "3 days late" already says it
                : // "Due today", but "Due Friday" keeps its capital.
                  `Due ${Math.abs(action.due) <= 1 ? label.toLowerCase() : label}`}
        </p>
      </div>
      <div className='flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 pb-4'>
        <h2 className='px-1 pb-1 text-lg font-semibold leading-6 tracking-[-0.2px] text-foreground'>
          {action.text}
        </h2>

        <SourceCard action={action} />
        <TicketSlot action={action} sheet={sheet} />

        {decisions.length > 0 && (
          <section aria-label='Decided in this call'>
            <SectionLabel icon={Flag} className='mt-2 px-1'>
              Decided in this call
            </SectionLabel>
            <ul className='flex flex-col gap-2 px-1 pt-1'>
              {decisions.map(decision => (
                <li key={decision.id} className='text-sm leading-5 text-foreground'>
                  {decision.text}
                  <span className='block text-[13px] text-muted-foreground'>{decision.why}</span>
                </li>
              ))}
            </ul>
          </section>
        )}

        {siblings.length > 0 && (
          <section aria-label='Also yours from this call'>
            <SectionLabel icon={VoiceRecording} className='mt-2 px-1'>
              Also yours from this call
            </SectionLabel>
            <ul>
              {siblings.map(item => (
                <li key={item.id}>
                  <Button
                    variant='ghost'
                    size='inline'
                    onClick={() => sheet.select(item.id)}
                    className='h-9 w-full justify-between gap-3 rounded-[10px] px-2 text-sm font-normal text-foreground hover:bg-background'
                    data-track-category='meet-bot'
                    data-track-name='task-open'
                  >
                    <span
                      className={cn(
                        'truncate',
                        sheet.isDone(item.id) && 'text-muted-foreground line-through',
                      )}
                    >
                      {item.text}
                    </span>
                    {!sheet.isDone(item.id) && <Due due={item.due} />}
                  </Button>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>

      <div className='shrink-0 border-t border-border p-3'>
        <Button
          variant='outline'
          onClick={() => sheet.toggleDone(action.id)}
          className={cn(
            PRESS,
            'w-full rounded-lg active:scale-[0.98]',
            !isDone &&
              'border-transparent bg-foreground text-background hover:bg-foreground/90 hover:text-background',
          )}
          data-track-category='meet-bot'
          data-track-name='task-toggle-done'
        >
          {isDone ? <ArrowTurnUpLeft aria-hidden='true' /> : <CheckTickSingle aria-hidden='true' />}
          {isDone ? 'Mark as not done' : 'Mark as done'}
        </Button>
      </div>
    </aside>
  );
}
