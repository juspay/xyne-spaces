import { PASSKEY_SETUP_FAILURES } from '../../../../../packages/xyne-claw-shared/browser/device';
import { NotStarted } from '../../services/claw/clawAgentApproval';
import { isDesktopApp, type PasskeyFailure } from '../../services/claw/clawDevice';

/** What is being approved, in words. */
export const THIS = isDesktopApp() ? 'app' : 'browser';

/** What to say when it is approved and what comes after failed. */
export const afterApprovalText = (err: unknown): string =>
  err instanceof NotStarted
    ? err.message
    : `This ${THIS} is approved, but the last step didn't finish. Try again.`;

const setup = (reason: keyof typeof PASSKEY_SETUP_FAILURES): { text: string; canRetry: true } => ({
  text: PASSKEY_SETUP_FAILURES[reason],
  canRetry: true,
});

/* eslint-disable @typescript-eslint/naming-convention -- keyed by the device client's reason codes */
/** What to tell the user when approving this browser didn't work, and whether to offer it again. */
export const FAILURE_TEXT: Record<PasskeyFailure, { text: string; canRetry: boolean }> = {
  'passkey-cancelled': {
    text: 'The passkey prompt was closed. Approve again to continue.',
    canRetry: true,
  },
  'sign-in-again': {
    text: 'Your Spaces session has ended. Sign out and back in to Spaces, then approve again.',
    canRetry: true,
  },
  'passkeys-unsupported': {
    text: "This app can't use passkeys yet. Open Ask AI in Chrome, Safari or Edge to use Claw.",
    canRetry: false,
  },
  'code-expired': setup('code-expired'),
  'too-many-codes': setup('too-many-codes'),
  'email-not-sent': setup('email-not-sent'),
  'passkey-exists': setup('passkey-exists'),
  'vouch-no-email': setup('vouch-no-email'),
  'vouch-wrong-email': setup('vouch-wrong-email'),
  'vouch-wrong-person': setup('vouch-wrong-person'),
  failed: {
    text: "Couldn't approve this browser. Try again.",
    canRetry: true,
  },
};
/* eslint-enable @typescript-eslint/naming-convention */
