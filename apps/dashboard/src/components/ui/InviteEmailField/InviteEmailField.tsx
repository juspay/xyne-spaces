import { ReactElement, useEffect, useRef } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { AlertCircle, Check, Clock, Loader2, MailCheck, UserCheck, X } from 'lucide-react';
import { cn } from '../../../utils/classNames';
import {
  BulkInvite,
  InviteEntry,
  InviteEntryStatus,
  MAX_INVITES_PER_BATCH,
  getSummaryText,
} from '../../../hooks/useBulkInvite';

const STATUS_LABEL: Record<InviteEntryStatus, string> = {
  ready: 'Ready to invite',
  invalid: 'Not a valid email, click to fix',
  sending: 'Sending',
  sent: 'Invited',
  pending: 'Sent to an admin for approval',
  member: 'Already in this workspace',
  invited: 'Already invited',
  failed: 'Failed',
};

const SEPARATOR_KEYS = new Set(['Enter', ',', ';', ' ']);
const PASTED_EMAIL_PATTERN = /[^\s,;|<>()"[\]]+@[^\s,;|<>()"[\]]+/g;

const CHIP_TONE: Record<InviteEntryStatus, string> = {
  ready: 'border-border bg-muted/50 text-foreground',
  invalid: 'border-transparent bg-status-failure/10 text-status-failure',
  sending: 'border-border bg-muted/50 text-muted-foreground',
  sent: 'border-status-success/30 bg-status-success/10 text-foreground',
  pending: 'border-status-pending/30 bg-status-pending/10 text-foreground',
  member: 'border-dashed border-border bg-transparent text-muted-foreground',
  invited: 'border-dashed border-border bg-transparent text-muted-foreground',
  failed: 'border-status-failure/40 bg-status-failure/5 text-foreground',
};

const StatusIcon = ({ status }: { status: InviteEntryStatus }): ReactElement | null => {
  switch (status) {
    case 'sending':
      return <Loader2 className='size-3.5 shrink-0 animate-spin' aria-hidden />;
    case 'sent':
      return <Check className='size-3.5 shrink-0 text-status-success' aria-hidden />;
    case 'pending':
      return <Clock className='size-3.5 shrink-0 text-status-pending' aria-hidden />;
    case 'member':
      return <UserCheck className='size-3.5 shrink-0' aria-hidden />;
    case 'invited':
      return <MailCheck className='size-3.5 shrink-0' aria-hidden />;
    case 'failed':
      return <AlertCircle className='size-3.5 shrink-0 text-status-failure' aria-hidden />;
    default:
      return null;
  }
};

interface InviteEmailFieldProps {
  invite: BulkInvite;
  inputId: string;
  hintId: string;
  trackCategory: string;
  onSubmit: () => void;
}

export const InviteEmailField = ({
  invite,
  inputId,
  hintId,
  trackCategory,
  onSubmit,
}: InviteEmailFieldProps): ReactElement => {
  const {
    entries,
    statusOf,
    draft,
    setDraft: onDraftChange,
    addEntries: onAdd,
    removeEntry: onRemove,
    inputRef,
  } = invite;
  const disabled = invite.isInviting;
  const progress = invite.progress && invite.progress.done / invite.progress.total;
  const reduceMotion = useReducedMotion() ?? false;
  const scrollRef = useRef<HTMLLabelElement>(null);
  const entryCount = entries.length;

  useEffect(() => {
    const node = scrollRef.current;
    if (node) node.scrollTop = node.scrollHeight;
  }, [entryCount]);

  const { commitDraft } = invite;

  const editInvalid = (entry: InviteEntry): void => {
    commitDraft();
    onRemove(entry.id);
    onDraftChange(entry.label);
    requestAnimationFrame(() => inputRef.current?.focus());
  };

  return (
    <div className='space-y-3'>
      <div
        className={cn(
          'relative overflow-hidden rounded-[13px] border bg-background transition-[border-color,box-shadow] duration-150 focus-within:border-muted-foreground/60 focus-within:ring-2 focus-within:ring-ring/10',
          disabled ? 'border-border/70' : 'border-border',
        )}
      >
        <label
          htmlFor={inputId}
          ref={scrollRef}
          className='flex max-h-[176px] min-h-[88px] cursor-text flex-wrap content-start items-center gap-1.5 overflow-y-auto overscroll-contain p-1.5'
        >
          <AnimatePresence initial={false} mode='popLayout'>
            {entries.map(entry => {
              const status = statusOf(entry);
              const isInvalid = status === 'invalid';
              return (
                <motion.span
                  key={entry.id}
                  layout={!reduceMotion}
                  layoutDependency={entryCount}
                  initial={reduceMotion ? { opacity: 0 } : { opacity: 0, scale: 0.96 }}
                  animate={{ opacity: 1, scale: 1 }}
                  exit={reduceMotion ? { opacity: 0 } : { opacity: 0, scale: 0.96 }}
                  transition={{ duration: 0.15, ease: [0.22, 1, 0.36, 1] }}
                  aria-label={`${entry.email || entry.label}, ${entry.error ?? STATUS_LABEL[status]}`}
                  title={entry.error ?? (entry.label !== entry.email ? entry.email : undefined)}
                  className={cn(
                    'inline-flex h-7 max-w-full items-center gap-1.5 rounded-[8px] border pl-2 pr-1 text-[13px] font-medium transition-colors duration-150',
                    CHIP_TONE[status],
                  )}
                >
                  <StatusIcon status={status} />
                  {isInvalid ? (
                    <button
                      type='button'
                      onClick={event => {
                        event.stopPropagation();
                        editInvalid(entry);
                      }}
                      className='truncate decoration-dotted underline-offset-2 hover:underline'
                      data-track-category={trackCategory}
                      data-track-name='FixInvalidEmail'
                    >
                      {entry.label}
                    </button>
                  ) : (
                    <span className='truncate'>{entry.label}</span>
                  )}
                  {status === 'sending' ? (
                    <span className='w-1' />
                  ) : (
                    <button
                      type='button'
                      aria-label={`Remove ${entry.email || entry.label}`}
                      disabled={disabled}
                      onClick={event => {
                        event.stopPropagation();
                        onRemove(entry.id);
                      }}
                      className='relative inline-flex size-5 shrink-0 items-center justify-center rounded-[5px] text-muted-foreground transition-colors duration-150 after:absolute after:-inset-1 hover:bg-foreground/10 hover:text-foreground disabled:pointer-events-none'
                      data-track-category={trackCategory}
                      data-track-name='RemoveEmail'
                    >
                      <X className='size-3' aria-hidden />
                    </button>
                  )}
                </motion.span>
              );
            })}
          </AnimatePresence>
          <input
            ref={inputRef}
            id={inputId}
            type='text'
            value={draft}
            disabled={disabled}
            autoComplete='off'
            placeholder={entryCount === 0 ? 'Type or paste emails' : 'Add more'}
            aria-invalid={entries.some(entry => entry.status === 'invalid')}
            aria-describedby={hintId}
            className='h-7 min-w-[140px] flex-1 bg-transparent px-1.5 text-[15px] font-medium text-foreground outline-hidden placeholder:text-muted-foreground/70 disabled:cursor-not-allowed'
            data-track-category={trackCategory}
            data-track-name='EmailsInput'
            onChange={event => onDraftChange(event.target.value)}
            onPaste={event => {
              const emails = event.clipboardData.getData('text').match(PASTED_EMAIL_PATTERN);
              if (!emails) return;
              event.preventDefault();
              onAdd([draft, ...emails].join('\n'));
              onDraftChange('');
            }}
            onKeyDown={event => {
              if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
                event.preventDefault();
                onSubmit();
                return;
              }
              if (SEPARATOR_KEYS.has(event.key)) {
                if (
                  event.key === ' ' &&
                  draft.trim() &&
                  (!draft.includes('@') || (draft.includes('<') && !draft.includes('>')))
                ) {
                  return;
                }
                if (!draft.trim()) {
                  event.preventDefault();
                  if (event.key === 'Enter') onSubmit();
                  return;
                }
                event.preventDefault();
                commitDraft();
              } else if (event.key === 'Backspace' && !draft) {
                const last = entries[entries.length - 1];
                if (last && statusOf(last) !== 'sending') onRemove(last.id);
              }
            }}
            onBlur={commitDraft}
          />
        </label>
        {progress !== null && (
          <div className='absolute inset-x-0 bottom-0 h-0.5 bg-muted'>
            <div
              className='h-full bg-[#ff6368] transition-[width] duration-200 ease-out'
              style={{ width: `${Math.round(progress * 100)}%` }}
            />
          </div>
        )}
      </div>
      <div className='flex items-start gap-3'>
        <div
          id={hintId}
          role='status'
          aria-live='polite'
          className='min-h-[18px] min-w-0 flex-1 text-[13px] leading-[18px] text-pretty'
        >
          {invite.summary ? (
            <div className='space-y-0.5'>
              <p className='font-medium text-foreground tabular-nums'>
                {getSummaryText(invite.summary.counts, invite.summary.onlyEmail)}
                {invite.sendableCount > 0 && ` · ${invite.sendableCount} left to send`}
              </p>
              {invite.failureReasons.map(([reason, count]) => (
                <p key={reason} className='text-status-failure'>
                  {count > 1 ? `${count} × ${reason}` : reason}
                </p>
              ))}
            </div>
          ) : invite.sendableCount > MAX_INVITES_PER_BATCH ? (
            <p className='text-muted-foreground'>
              {`You can invite up to ${MAX_INVITES_PER_BATCH} at a time. The other ${invite.sendableCount - MAX_INVITES_PER_BATCH} stay here for the next batch.`}
            </p>
          ) : invite.invalidCount > 0 ? (
            <p className='text-status-failure'>
              {invite.invalidCount === 1
                ? "1 entry isn't a valid email and will be skipped. Click it to fix."
                : `${invite.invalidCount} entries aren't valid emails and will be skipped. Click one to fix.`}
            </p>
          ) : invite.alreadyCount > 0 ? (
            <p className='text-muted-foreground'>
              {invite.alreadyCount === 1
                ? '1 person is already in the workspace or invited, so they will be skipped.'
                : `${invite.alreadyCount} people are already in the workspace or invited, so they will be skipped.`}
            </p>
          ) : (
            <p className='text-muted-foreground'>
              Add as many as you like. Separate with commas, spaces or new lines, or paste a column
              from a sheet.
            </p>
          )}
        </div>
        {entries.length > 1 && !disabled && (
          <button
            type='button'
            onClick={invite.clearAll}
            className='relative shrink-0 rounded-[6px] px-1.5 text-[13px] font-medium leading-[18px] text-muted-foreground transition-colors duration-150 after:absolute after:-inset-x-1 after:-inset-y-2 hover:bg-muted hover:text-foreground'
            data-track-category={trackCategory}
            data-track-name='ClearAllEmails'
          >
            Clear all
          </button>
        )}
      </div>
    </div>
  );
};
