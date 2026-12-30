import { useEffect, useId, useRef, useState } from 'react';
import type { ReactElement, SyntheticEvent } from 'react';
import { toast } from 'sonner';
import { useCachedQuery } from '../../../hooks/useCachedQuery';
import { useAllChannels } from '../../../hooks/useChannels';
import {
  previewDlpAccessRequest,
  requestDlpAccess,
  type DlpAccessRequestContext,
  type DlpAccessRequestResult,
} from '../../../services/dlpService';
import { queries } from '../../../zero/queries';
import { Button } from '../Button/Button';
import { Dialog } from '../Dialog/Dialog';
import { Popover } from '../Popover/Popover';
import Textarea from '../Textarea/Textarea';
import {
  REQUEST_REASON_MAX,
  keepsRequestFormOpen,
  registerRequestAccessHost,
  requestAccessSubject,
  requestOutcomeView,
  requestReasonProblem,
} from './requestAccess';

interface RequestAccessFormProps {
  /** The full token the request is for. It is sent to the backend and kept nowhere. */
  token: string;
  /** The place the backend said this request is for (askBeforeOpening). */
  context: DlpAccessRequestContext;
  onDone: (result: DlpAccessRequestResult) => void;
  onCancel: () => void;
}

/** What is asked for, the reason, Send and Cancel: the body of the popover and of the dialog. */
function RequestAccessForm({
  token,
  context,
  onDone,
  onCancel,
}: RequestAccessFormProps): ReactElement {
  const [reason, setReason] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const reasonId = useId();
  const helpId = useId();
  const mounted = useRef(true);
  const channels = useAllChannels();
  const [boards] = useCachedQuery(queries.getAllBoardsList());

  useEffect(() => {
    mounted.current = true;
    return (): void => {
      mounted.current = false;
    };
  }, []);

  const placeName =
    context.type === 'CHANNEL'
      ? channels.find(channel => channel.id === context.id)?.name
      : context.type === 'BOARD'
        ? boards.find(board => board.id === context.id)?.name
        : null;
  const problem = requestReasonProblem(reason);
  const send = async (): Promise<void> => {
    if (problem || sending) {
      return;
    }
    setSending(true);
    setError(null);
    const result = await requestDlpAccess(token, reason);
    if (!mounted.current) {
      return;
    }
    setSending(false);
    if (keepsRequestFormOpen(result.outcome)) {
      setError(requestOutcomeView(result.outcome).text);
      return;
    }
    onDone(result);
  };

  return (
    <div className='flex w-72 max-w-full flex-col gap-3'>
      <div className='flex flex-col gap-1'>
        <h2 className='text-sm font-semibold text-foreground'>Request access</h2>
        <p className='text-sm text-muted-foreground'>
          You are asking an admin to let you see:{' '}
          <span className='font-medium text-foreground'>
            {requestAccessSubject(token, context, placeName)}
          </span>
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
          onChange={(event): void => {
            setReason(event.target.value);
            setError(null);
          }}
          onKeyDown={(event): void => {
            if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
              event.preventDefault();
              void send();
            }
          }}
        />
        <div id={helpId} className='flex justify-between gap-2 text-xs text-muted-foreground'>
          {error ? (
            <span className='text-destructive' role='alert'>
              {error}
            </span>
          ) : (
            <span>
              {problem ??
                'The admin sees this reason, and it is kept with the decision. Do not put personal details in it.'}
            </span>
          )}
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
  onDone: (result: DlpAccessRequestResult) => void;
}

/**
 * Asked before any form is shown: whether a request can be made for this chip and for which
 * place. Only a "yes" opens the form. "Already requested" and "not possible" go straight to
 * `onDone`, so no form flashes up for a request that cannot be sent.
 */
async function askBeforeOpening(
  token: string,
  onDone: (result: DlpAccessRequestResult) => void,
): Promise<DlpAccessRequestContext | null> {
  const answer = await previewDlpAccessRequest(token);
  if (answer.outcome === 'preview') {
    return answer.context;
  }
  onDone(answer);
  return null;
}

/** The "Request access" control beside a refused chip, with its form in a popover. */
export function RequestAccessPopover({ token, onDone }: RequestAccessPopoverProps): ReactElement {
  const [context, setContext] = useState<DlpAccessRequestContext | null>(null);
  const [checking, setChecking] = useState(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return (): void => {
      mounted.current = false;
    };
  }, []);

  const begin = async (): Promise<void> => {
    if (checking) {
      return;
    }
    if (context) {
      setContext(null);
      return;
    }
    setChecking(true);
    const place = await askBeforeOpening(token, onDone);
    if (mounted.current) {
      setChecking(false);
      setContext(place);
    }
  };

  return (
    <Popover
      open={context !== null}
      onOpenChange={(open): void => {
        if (!open) {
          setContext(null);
        }
      }}
      align='start'
      trigger={
        <button
          type='button'
          data-pii-request=''
          aria-busy={checking}
          // The label stays as it is while the backend is asked: the answer comes in a moment, and
          // a second wording in between only reads as a flicker. The control dims instead.
          className={`cursor-pointer rounded text-[0.92em] text-primary hover:underline focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring ${checking ? 'opacity-60' : ''}`}
          onClick={(event): void => {
            // The row or link behind must not get this click, nor follow its default action.
            // Radix skips its own toggle once the default is prevented, so it is done here.
            event.preventDefault();
            event.stopPropagation();
            void begin();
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
        {context && (
          <RequestAccessForm
            token={token}
            context={context}
            onCancel={(): void => setContext(null)}
            onDone={(result): void => {
              setContext(null);
              onDone(result);
            }}
          />
        )}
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
  const [open, setOpen] = useState<{ token: string; context: DlpAccessRequestContext } | null>(
    null,
  );
  useEffect(() => {
    const tell = ({ outcome }: DlpAccessRequestResult): void => {
      const { text } = requestOutcomeView(outcome);
      if (outcome === 'created' || outcome === 'pending') {
        toast.success(text);
      } else {
        toast.error(text);
      }
    };
    return registerRequestAccessHost(token => {
      if (!token) {
        setOpen(null);
        return;
      }
      // Asked first, as for a chip: the dialog opens only when a request can be made.
      void askBeforeOpening(token, tell).then(context => {
        if (context) {
          setOpen({ token, context });
        }
      });
    });
  }, []);
  if (!open) {
    return null;
  }
  return (
    <Dialog
      open
      onOpenChange={(isOpen): void => {
        if (!isOpen) {
          setOpen(null);
        }
      }}
      title='Request access'
      description='Ask an admin for access to a hidden value.'
      className='w-auto max-w-md'
    >
      <div className='p-6'>
        <RequestAccessForm
          token={open.token}
          context={open.context}
          onCancel={(): void => setOpen(null)}
          onDone={({ outcome }): void => {
            setOpen(null);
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
