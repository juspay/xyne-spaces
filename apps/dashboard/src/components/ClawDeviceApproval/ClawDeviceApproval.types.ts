import type { ClawApprovalFailure } from '../../services/claw/clawDevice';

export interface ClawDeviceApprovalProps {
  /** Runs once this browser is approved: sends the failed message again. */
  onApproved: () => Promise<void>;
  /** The button's text before it is clicked. */
  label?: string;
  /** Shown once onApproved has finished, in place of the button. */
  doneText?: string;
  className?: string | undefined;
}

export type ClawDeviceApprovalStatus =
  | 'idle'
  | 'approving'
  | 'sending'
  | 'sent'
  | ClawApprovalFailure;
