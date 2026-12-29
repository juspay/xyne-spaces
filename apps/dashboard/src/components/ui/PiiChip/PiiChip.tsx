import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import type { KeyboardEvent, MouseEvent, ReactElement, ReactNode } from 'react';
import { Eye, EyeOff, Loader2, Lock } from 'lucide-react';
import { toast } from 'sonner';
import { parseDlpToken } from '@xyne/shared';
import {
  cancelDlpAccessRequest,
  revealDlpToken,
  type DlpAccessRequestResult,
} from '../../../services/dlpService';
import { cn } from '../../../utils/classNames';
import { Tooltip } from '../Tooltip';
import { cardLabel, piiTypeLabel } from './piiText';
import { RequestAccessPopover } from './RequestAccessPopover';
import {
  canCancelRequest,
  offersRequestAccess,
  requestOutcomeView,
  sitsInsideButton,
} from './requestAccess';

/** A revealed value is shown for this long, then hidden again. */
const REVEAL_VISIBLE_MS = 60_000;

export const PII_DENIED_MESSAGE = 'You do not have access to this value';
const MESSAGES = {
  denied: PII_DENIED_MESSAGE,
  // eslint-disable-next-line @typescript-eslint/naming-convention
  rate_limited: 'Too many values shown in a short time. Try again in a minute.',
  unavailable: 'The value could not be loaded. Try again.',
} as const;

type ChipState =
  | { status: 'hidden' }
  | { status: 'loading' }
  | { status: 'revealed'; value: string }
  | { status: keyof typeof MESSAGES };

const CHIP_CLASS =
  'pii-chip inline-flex max-w-full items-center gap-1 rounded border border-border bg-muted px-1.5 align-baseline text-[0.92em] leading-[1.45] text-foreground';

const PiiRevealContext = createContext(true);

/**
 * Turns the show-value control of every chip inside it on or off. Search results turn it off:
 * a chip there only names the type, and the value is shown where the message or ticket is opened.
 */
export function PiiRevealScope({
  allowed,
  children,
}: {
  allowed: boolean;
  children: ReactNode;
}): ReactElement {
  return <PiiRevealContext.Provider value={allowed}>{children}</PiiRevealContext.Provider>;
}

export interface PiiChipProps {
  /** The full token string, as it appears in the stored text. */
  token: string;
  /**
   * False where a value must not be shown in place (for example inside a dropdown option).
   * Default: what the nearest `PiiRevealScope` says, or true.
   */
  revealable?: boolean;
  className?: string;
}

/**
 * The stand-in for one hidden PII value: its type, and a control that shows the real value to
 * a user who may see it. The value lives in this component's state only. It is never cached or
 * stored, and it is dropped after a minute or when the chip leaves the screen.
 */
export function PiiChip({ token, revealable, className }: PiiChipProps): ReactElement {
  const scopeAllows = useContext(PiiRevealContext);
  // A chip placed inside a button (a row that opens a ticket, a suggestion, a badge) only names
  // the type: a control inside a button is not valid, its click can go to the row instead, and a
  // keyboard cannot reach it. The value is shown where the row leads. Checked before the first
  // paint, so no control is ever drawn there.
  const outer = useRef<HTMLSpanElement>(null);
  const [insideButton, setInsideButton] = useState(false);
  useLayoutEffect(() => {
    setInsideButton(sitsInsideButton(outer.current));
  }, []);
  const canReveal = (revealable ?? scopeAllows) && !insideButton;
  const [state, setState] = useState<ChipState>({ status: 'hidden' });
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mounted = useRef(true);
  // Counts show requests and hides. An answer is used only if nothing happened since it was asked for.
  const requestId = useRef(0);
  const type = parseDlpToken(token)?.type ?? '';
  const label = piiTypeLabel(type) || 'Hidden value';

  const hide = useCallback((): void => {
    requestId.current += 1;
    if (hideTimer.current) {
      clearTimeout(hideTimer.current);
      hideTimer.current = null;
    }
    setState({ status: 'hidden' });
  }, []);

  useEffect(() => {
    mounted.current = true;
    return (): void => {
      mounted.current = false;
      if (hideTimer.current) {
        clearTimeout(hideTimer.current);
      }
    };
  }, []);

  // A different token in the same place must never show the previous token's value.
  useEffect(() => hide, [token, hide]);

  // What asking for access came to. Kept here only: after a reload the chip starts over, and
  // asking again answers "already requested".
  const [requested, setRequested] = useState<DlpAccessRequestResult | null>(null);
  const [cancelling, setCancelling] = useState(false);
  useEffect(() => setRequested(null), [token]);

  // Takes back the request this chip sent a moment ago; the chip then offers to ask again.
  const cancelRequest = async (): Promise<void> => {
    const requestIdToCancel = requested?.requestId;
    if (!requestIdToCancel || cancelling) {
      return;
    }
    setCancelling(true);
    try {
      await cancelDlpAccessRequest(requestIdToCancel);
      if (mounted.current) {
        setRequested(null);
      }
    } catch {
      toast.error('The request could not be cancelled. An admin may have decided it already.');
    } finally {
      if (mounted.current) {
        setCancelling(false);
      }
    }
  };

  const toggle = useCallback(async (): Promise<void> => {
    if (state.status === 'loading') {
      return;
    }
    if (state.status === 'revealed') {
      hide();
      return;
    }
    setState({ status: 'loading' });
    requestId.current += 1;
    const id = requestId.current;
    const result = await revealDlpToken(token);
    // The token changed, or the chip was hidden or removed, while the request was out: this
    // answer belongs to something no longer shown.
    if (!mounted.current || id !== requestId.current) {
      return;
    }
    if (result.status === 'revealed') {
      setState({ status: 'revealed', value: result.value });
      hideTimer.current = setTimeout(hide, REVEAL_VISIBLE_MS);
    } else {
      setState({ status: result.status });
    }
  }, [state.status, token, hide]);

  // Chips sit inside clickable rows, cards and links: a click on the chip must act on the chip only.
  const onClick = (event: MouseEvent): void => {
    event.preventDefault();
    event.stopPropagation();
    void toggle();
  };
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      event.stopPropagation();
      void toggle();
    }
  };

  if (!canReveal) {
    return (
      <span ref={outer} className={cn(CHIP_CLASS, className)} data-pii-chip=''>
        <Lock className='size-3 shrink-0 text-muted-foreground' aria-hidden />
        <span>{label}</span>
      </span>
    );
  }

  const revealed = state.status === 'revealed';
  const message = state.status in MESSAGES ? MESSAGES[state.status as keyof typeof MESSAGES] : null;
  const hint = revealed ? `Hide ${label}` : (message ?? `Show ${label}`);

  const chip = (
    <Tooltip content={hint} delayDuration={200}>
      <span
        role='button'
        tabIndex={0}
        aria-label={hint}
        aria-live='polite'
        data-pii-chip=''
        onClick={onClick}
        onKeyDown={onKeyDown}
        className={cn(
          CHIP_CLASS,
          'cursor-pointer select-none hover:bg-accent focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring',
          revealed && 'select-text',
          message && 'border-destructive/40',
          className,
        )}
      >
        {state.status === 'loading' ? (
          <Loader2 className='size-3 shrink-0 animate-spin text-muted-foreground' aria-hidden />
        ) : revealed ? (
          <EyeOff className='size-3 shrink-0 text-muted-foreground' aria-hidden />
        ) : message ? (
          <Lock className='size-3 shrink-0 text-destructive' aria-hidden />
        ) : (
          <Eye className='size-3 shrink-0 text-muted-foreground' aria-hidden />
        )}
        <span className='min-w-0 truncate'>{revealed ? state.value : label}</span>
        {message && state.status === 'denied' && (
          <span className='text-muted-foreground'>· No access</span>
        )}
      </span>
    </Tooltip>
  );

  const denied = state.status === 'denied';
  // The chip is always the first child of this one span, refused or not, so React keeps the same
  // element (and keyboard focus stays on it) when a click turns it into a refusal. Until then the
  // span takes no part in layout. Refused: the chip, then what the user can do about it or what
  // they already did; each control is its own button beside the chip, never inside it.
  return (
    <span
      ref={outer}
      className={denied ? 'inline-flex max-w-full flex-wrap items-baseline gap-x-1' : 'contents'}
    >
      {chip}
      {denied && requested && (
        <span className='text-[0.92em] text-muted-foreground' role='status'>
          · {requestOutcomeView(requested.outcome).text}
        </span>
      )}
      {denied && canCancelRequest(requested) && (
        <>
          <span className='text-[0.92em] text-muted-foreground' aria-hidden>
            ·
          </span>
          <button
            type='button'
            data-pii-request-cancel=''
            disabled={cancelling}
            className='cursor-pointer rounded text-[0.92em] text-primary hover:underline focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60'
            onClick={(event): void => {
              event.preventDefault();
              event.stopPropagation();
              void cancelRequest();
            }}
            onKeyDown={(event): void => event.stopPropagation()}
          >
            Cancel request
          </button>
        </>
      )}
      {offersRequestAccess(canReveal, state.status, requested?.outcome ?? null) && (
        <>
          <span className='text-[0.92em] text-muted-foreground' aria-hidden>
            ·
          </span>
          <RequestAccessPopover token={token} onDone={setRequested} />
        </>
      )}
    </span>
  );
}

/** A removed card number: only its last four digits were kept, so there is nothing to show. */
export function PiiCardNote({
  last4,
  className,
}: {
  last4: string | null | undefined;
  className?: string;
}): ReactElement {
  return (
    <span className={cn('text-muted-foreground', className)} data-pii-card=''>
      {cardLabel(last4)}
    </span>
  );
}
