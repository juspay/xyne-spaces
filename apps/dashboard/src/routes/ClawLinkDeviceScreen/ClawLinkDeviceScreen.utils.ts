/**
 * The code as the data plane compares it: no case, dashes or spaces; O reads as 0 and I / L as 1
 * (Crockford base32 has no I, L, O or U).
 */
export const normalizeLinkCode = (input: string): string =>
  input.toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');

/* eslint-disable @typescript-eslint/naming-convention -- keyed by the data plane's reason codes */
const LINK_APPROVAL_ERRORS: Record<string, string> = {
  'link-code-wrong': "That code doesn't match. Check the desktop app and try again.",
  'link-already-approved': 'This desktop app is already approved. You can go back to it.',
  'link-device-key-refused': "Couldn't approve this request. Start again from the desktop app.",
  'passkey-cancelled': 'The passkey prompt was closed. Try again.',
  'no-passkey': 'Set up a passkey in this browser first, then approve.',
  'sign-in-again':
    'Setting up your first passkey needs a recent sign-in. Sign out and back in, then try again.',
  'passkeys-unsupported': "This browser can't use passkeys. Try Chrome, Safari or Edge.",
};
/* eslint-enable @typescript-eslint/naming-convention */

/** Plain copy for why approving the desktop app (or, first, setting up this browser) failed. */
export const linkApprovalErrorText = (reason: string, settingUpBrowser = false): string =>
  LINK_APPROVAL_ERRORS[reason] ??
  (reason.startsWith('signature-')
    ? "Couldn't check this request. Start again from the desktop app."
    : settingUpBrowser
      ? "Couldn't set up a passkey in this browser. Open Spaces in this browser once, then try again."
      : "Couldn't approve the desktop app. Try again.");
