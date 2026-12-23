import { useEffect, useId, useRef, useState } from 'react';
import type { ReactElement, SyntheticEvent } from 'react';
import { toast } from 'sonner';
import { requestDlpAccess, type DlpAccessRequestOutcome } from '../../../services/dlpService';
import { Button } from '../Button/Button';
import { Dialog } from '../Dialog/Dialog';
import { Popover } from '../Popover/Popover';
import Textarea from '../Textarea/Textarea';
import {
  REQUEST_REASON_MAX,
  registerRequestAccessHost,
  requestAccessSubject,
  requestOutcomeView,
  requestReasonProblem,
} from './requestAccess';

interface RequestAccessFormProps {
  /** The full token the request is for. It is sent to the backend and kept nowhere. */
  token: string;
  onDone: (outcome: DlpAccessRequestOutcome) => void;
  onCancel: () => void;
}

/** What is asked for, the reason, Send and Cancel: the body of the popover and of the dialog. */
function RequestAccessForm({ token, onDone, onCancel }: RequestAccessFormProps): ReactElement {
  const [reason, setReason] = useState('');
  const [sending, setSending] = useState(false);
  const reasonId = useId();
  const helpId = useId();
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return (): void => {
      mounted.current = false;
    };
  }, []);

  const problem = requestReasonProblem(reason);
  const send = async (): Promise<void> => {
    if (problem || sending) {
      return;
    }
    setSending(true);
    const outcome = await requestDlpAccess(token, reason);
    if (mounted.current) {
      setSending(false);
    }
    onDone(outcome);
  };

  return (
    <div className='flex w-72 max-w-full flex-col gap-3'>
      <div className='flex flex-col gap-1'>
        <h2 className='text-sm font-semibold text-foreground'>Request access</h2>
        <p className='text-sm text-muted-foreground'>
          You are asking an admin to let you see:{' '}
          <span className='font-medium text-foreground'>{requestAccessSubject(token)}</span>
        </p>
      </div>
      <div className='flex flex-col gap-1.5'>
        <label htmlFor={reasonId} className='text-sm font-medium text-foreground'>
          Why do you need it?
        </label>
        <Textarea
          id={reasonId}
          value={reason}
          maxLength={REQUEST_REASON_MAX}
          rows={3}
          autoFocus
          aria-describedby={helpId}
          placeholder='For example: I am handling this customer’s refund'
          onChange={(event): void => setReason(event.target.value)}
          onKeyDown={(event): void => {
            if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
              event.preventDefault();
              void send();
            }
          }}
        />
        <div id={helpId} className='flex justify-between gap-2 text-xs text-muted-foreground'>
          <span>{problem ?? 'The admin sees this reason, and it is kept with the decision.'}</span>
          <span className='shrink-0'>
            {reason.trim().length}/{REQUEST_REASON_MAX}
          </span>
        </div>
      </div>
      <div className='flex justify-end gap-2'>
        <Button variant='outline' size='sm' onClick={onCancel}>
          Cancel
        </Button>
        <Button
          size='sm'
          disabled={problem !== null}
          loading={sending}
          onClick={(): void => void send()}
        >
          Send
        </Button>
      </div>
    </div>
  );
}

// The popover is drawn in a portal, but React events still travel up to the chip and the row
// the chip sits in. Nothing typed or clicked inside the form may act on them.
const keepInside = (event: SyntheticEvent): void => event.stopPropagation();

export interface RequestAccessPopoverProps {
  token: string;
  onDone: (outcome: DlpAccessRequestOutcome) => void;
}

/** The "Request access" control beside a refused chip, with its form in a popover. */
export function RequestAccessPopover({ token, onDone }: RequestAccessPopoverProps): ReactElement {
  const [open, setOpen] = useState(false);
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      align='start'
      trigger={
        <button
          type='button'
          data-pii-request=''
          className='cursor-pointer rounded text-[0.92em] text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'
          onClick={(event): void => {
            // Radix toggles the popover from this click; the row behind must not get it.
            event.stopPropagation();
          }}
          onKeyDown={keepInside}
        >
          Request access
        </button>
      }
    >
      {/* eslint-disable-next-line jsx-a11y/no-static-element-interactions */}
      <div
        onClick={keepInside}
        onKeyDown={keepInside}
        onMouseDown={keepInside}
        onPointerDown={keepInside}
      >
        <RequestAccessForm
          token={token}
          onCancel={(): void => setOpen(false)}
          onDone={(outcome): void => {
            setOpen(false);
            onDone(outcome);
          }}
        />
      </div>
    </Popover>
  );
}

/**
 * Mounted once for the app. Shows the same form in a dialog when code outside React asks for it
 * through `openRequestAccess(token)`: a chip inside an email body lives in an iframe, where no
 * popover can be anchored. With no chip to show the outcome on, it is told in a toast.
 */
export function RequestAccessHost(): ReactElement | null {
  const [token, setToken] = useState<string | null>(null);
  useEffect(() => registerRequestAccessHost(setToken), []);
  if (!token) {
    return null;
  }
  return (
    <Dialog
      open
      onOpenChange={(open): void => {
        if (!open) {
          setToken(null);
        }
      }}
      title='Request access'
      description='Ask an admin for access to a hidden value.'
      className='w-auto max-w-md'
    >
      <div className='p-6'>
        <RequestAccessForm
          token={token}
          onCancel={(): void => setToken(null)}
          onDone={(outcome): void => {
            setToken(null);
            const { text } = requestOutcomeView(outcome);
            if (outcome === 'created' || outcome === 'pending') {
              toast.success(text);
            } else {
              toast.error(text);
            }
          }}
        />
      </div>
    </Dialog>
  );
}
