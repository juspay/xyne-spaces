// Asking for access to a hidden value: the words shown, the reason's rule, and the small store
// that lets code outside React (the email body's iframe handler) open the request form.
import { parseDlpToken } from '@xyne/shared';
import type {
  DlpAccessRequestContext,
  DlpAccessRequestOutcome,
} from '../../../services/dlpService';

export const REQUEST_REASON_MIN = 10;
export const REQUEST_REASON_MAX = 500;

const PLURALS: Record<string, string> = {
  PAN: 'PAN numbers',
  AADHAAR: 'Aadhaar numbers',
  PHONE: 'Phone numbers',
  EMAIL: 'Email addresses',
  UPI: 'UPI IDs',
};
/**
 * What a request from this token asks for, in plain words: "Phone numbers in this thread". The
 * place is the one the backend says the request is for (`context`), never a guess from the kind of
 * row: a ticket's value with no thread is asked for its whole channel or board, and the words say so.
 * Before the place is known only the kind of value is named.
 */
export function requestAccessSubject(
  token: string,
  context?: DlpAccessRequestContext | null,
  placeName?: string | null,
): string {
  const parsed = parseDlpToken(token);
  if (!parsed) {
    return 'This hidden value';
  }
  const what = PLURALS[parsed.type] ?? 'Hidden values';
  if (!context) {
    return what;
  }
  switch (context.type) {
    case 'CONVERSATION':
      return `${what} in this thread`;
    case 'CHANNEL':
      return `${what} in ${placeName ? `channel ${placeName}` : 'this channel'}`;
    case 'BOARD':
      return `${what} on ${placeName ? `board ${placeName}` : 'this board'}`;
    default:
      return `${what} in this workspace`;
  }
}

/** Why the reason cannot be sent yet, or null when it can. */
export function requestReasonProblem(reason: string): string | null {
  const length = reason.trim().length;
  if (length < REQUEST_REASON_MIN) {
    return `Say why you need it, in at least ${REQUEST_REASON_MIN} characters.`;
  }
  if (length > REQUEST_REASON_MAX) {
    return `Keep the reason under ${REQUEST_REASON_MAX} characters.`;
  }
  return null;
}

/** What is shown after a request was sent, and whether the user may send another. */
export function requestOutcomeView(outcome: DlpAccessRequestOutcome): {
  text: string;
  retry: boolean;
} {
  switch (outcome) {
    case 'created':
      return { text: 'Requested', retry: false };
    case 'pending':
      return { text: 'Already requested', retry: false };
    case 'not_possible':
      return { text: 'Access cannot be requested for this value', retry: false };
    case 'reason_has_pii':
      return { text: 'Remove personal details from the reason', retry: true };
    case 'unavailable':
      return { text: 'The request could not be checked right now. Try again.', retry: true };
    case 'rate_limited':
      return { text: 'Too many requests. Try again later.', retry: true };
    default:
      return { text: 'The request could not be sent. Try again.', retry: true };
  }
}

/**
 * Outcomes the form shows itself and stays open for, so the reason the user typed is not lost:
 * the reason must be reworded, or it could not be checked.
 */
export const keepsRequestFormOpen = (outcome: DlpAccessRequestOutcome): boolean =>
  outcome === 'reason_has_pii' || outcome === 'unavailable';

/** A request sent from this chip in this session can be taken back while its id is known. */
export const canCancelRequest = (
  result: { outcome: DlpAccessRequestOutcome; requestId?: string } | null,
): boolean => result?.outcome === 'created' && !!result.requestId;

/** A chip offers "Request access" only after a refusal, and only where values may be shown. */
export const offersRequestAccess = (
  canReveal: boolean,
  chipStatus: string,
  outcome: DlpAccessRequestOutcome | null,
): boolean =>
  canReveal && chipStatus === 'denied' && (outcome === null || requestOutcomeView(outcome).retry);

// ── opening the request form from outside a chip (the email body) ───────────────────────────

type Listener = (token: string | null) => void;
let hostListener: Listener | null = null;

/** Opens the request form for `token` in the app-level host. False when no host is mounted. */
export function openRequestAccess(token: string): boolean {
  if (!hostListener || !parseDlpToken(token)) {
    return false;
  }
  hostListener(token);
  return true;
}

/** The one mounted host registers here; returns the cleanup. */
export function registerRequestAccessHost(listener: Listener): () => void {
  hostListener = listener;
  return (): void => {
    if (hostListener === listener) {
      hostListener = null;
    }
  };
}

/**
 * Whether an element sits inside a `<button>`. A chip there shows no control of its own: a
 * control inside a button is not valid HTML, and its click or key press can act on the button.
 */
export const sitsInsideButton = (
  element: { parentElement: { closest(selector: string): unknown } | null } | null,
): boolean => Boolean(element?.parentElement?.closest('button'));
