import type {
  SandboxEnvironmentRequest,
  SandboxEnvironmentRequestDetail,
} from '@/services/claw/sandboxEnvironmentRequestsService';

// What Approve does on the row of a sandbox request. An admin can only approve what they
// have in front of them, so the button needs the request's details: open, loaded, and
// drawn on the screen as they are now.

/** The details of the one open request as they are drawn (SandboxRequestDetail's onShown). */
export type ShownSandboxRequest = SandboxEnvironmentRequestDetail | null;

/**
 * The details a row has drawn and an approval may be for, out of its query. Nothing while they are read (the first time,
 * or again: what is drawn then is an earlier copy) and nothing when that failed.
 */
export const shownDetail = (query: {
  data: SandboxEnvironmentRequestDetail | undefined;
  isSuccess: boolean;
  isFetching: boolean;
}): ShownSandboxRequest => (query.isSuccess && !query.isFetching && query.data ? query.data : null);

export type SandboxApproveStep =
  /** Their own request: another admin approves it. */
  | { step: 'not-theirs' }
  /** The row is closed: Approve opens it. */
  | { step: 'open' }
  /** The row is open, and its details are not there yet or could not be read. */
  | { step: 'wait' }
  | { step: 'approve'; shown: SandboxEnvironmentRequestDetail };

export function sandboxApproveStep(
  request: Pick<SandboxEnvironmentRequest, 'id' | 'requestedByYou'>,
  isOpen: boolean,
  shown: ShownSandboxRequest,
): SandboxApproveStep {
  if (request.requestedByYou) return { step: 'not-theirs' };
  if (!isOpen) return { step: 'open' };
  return shown?.id === request.id ? { step: 'approve', shown } : { step: 'wait' };
}

/** Shown in a row that Approve opened. */
export const READ_BEFORE_APPROVING_TEXT =
  'Opened so that you can read it first. Approve works once the details below have loaded.';
