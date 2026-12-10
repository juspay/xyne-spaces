import type { ClawApprovalFailure } from '../../services/claw/clawDevice';

/* eslint-disable @typescript-eslint/naming-convention -- keyed by the device client's reason codes */
/** What to tell the user when approving this browser didn't work, and whether to offer it again. */
export const FAILURE_TEXT: Record<ClawApprovalFailure, { text: string; canRetry: boolean }> = {
  'passkey-cancelled': {
    text: 'The passkey prompt was closed. Approve again to send your message.',
    canRetry: true,
  },
  'sign-in-again': {
    text: 'Setting up your first passkey needs a recent sign-in. Sign out and back in to Spaces, then approve again.',
    canRetry: true,
  },
  'passkeys-unsupported': {
    text: "This app can't use passkeys yet. Open Ask AI in Chrome, Safari or Edge to use Claw.",
    canRetry: false,
  },
  'desktop-link-cancelled': {
    text: 'Approve this desktop app from your browser to send your message.',
    canRetry: true,
  },
  failed: {
    text: "Couldn't approve this browser. Try again.",
    canRetry: true,
  },
};
/* eslint-enable @typescript-eslint/naming-convention */
