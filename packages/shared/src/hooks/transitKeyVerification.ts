import { TransitRegistrationBlockedError } from '../crypto/transit.js';
import type { TransitKeyResend, TransitKeyVerification } from '../crypto/transit.js';

/**
 * What the device verification screen shows after a verify or resend call: the dashboard's
 * components/TransitKeyVerification and the mobile app's TransitKeyVerificationScreen. Kept
 * apart from both so they say the same thing and the decisions are testable without a UI.
 */

export const CODE_LENGTH = 6;

/** The server's resend cooldown (encryption service RESEND_COOLDOWN_SECS), counted from when a code was sent. */
export const RESEND_COOLDOWN_MS = 60_000;

/** The server's code lifetime (encryption service CODE_TTL_SECS): a code was sent this long before it expires. */
export const CODE_TTL_MS = 10 * 60_000;

/**
 * When the server takes a resend for the code expiring at `expiresAt`: a minute after it was sent.
 * The screen counts down to it, so "Resend code" is offered only once a resend will go through.
 */
export function resendAvailableAt(expiresAt: number): number {
  return expiresAt - CODE_TTL_MS + RESEND_COOLDOWN_MS;
}

export interface VerificationNotice {
  tone: 'error' | 'info';
  text: string;
}

export interface VerificationOutcome {
  notice: VerificationNotice | null;
  /** The challenge takes no more codes (expired, locked): offer a new code in place of the field. */
  closed: boolean;
  /** Start the resend countdown. */
  cooldown: boolean;
  /** No more codes can be sent today. */
  resendBlocked: boolean;
  /** Empty the field: the code typed so far belongs to a challenge that was replaced. */
  clearCode: boolean;
}

const outcome = (fields: Partial<VerificationOutcome>): VerificationOutcome => ({
  notice: null,
  closed: false,
  cooldown: false,
  resendBlocked: false,
  clearCode: false,
  ...fields,
});

const error = (text: string): VerificationNotice => ({ tone: 'error', text });

export const ENTER_FULL_CODE = error(`Enter the ${CODE_LENGTH}-digit code.`);

/** Digits only, at most CODE_LENGTH: a pasted `482 913` or `482-913` becomes `482913`. */
export function normalizeCode(input: string): string {
  return input.replace(/\D/g, '').slice(0, CODE_LENGTH);
}

/** `0:42` for the resend countdown. */
export function formatCountdown(ms: number): string {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

/** A verify that did not pass (`verified` opens the app and needs nothing here). */
export function verifyOutcome(
  result: Exclude<TransitKeyVerification, { status: 'verified' }>,
): VerificationOutcome {
  switch (result.status) {
    case 'wrong_code':
      return outcome({ notice: error("That code isn't right.") });
    case 'expired':
      return outcome({ notice: error('This code has expired.'), closed: true });
    case 'locked':
      return outcome({
        notice: error('Too many incorrect attempts. Request a new code.'),
        closed: true,
      });
  }
}

export function resendOutcome(result: TransitKeyResend, maskedEmail: string): VerificationOutcome {
  switch (result.status) {
    case 'sent':
      return outcome({
        notice: { tone: 'info', text: `We sent a new code to ${maskedEmail}.` },
        cooldown: true,
        clearCode: true,
      });
    case 'cooldown':
      // Not offered before the cooldown ends (resendAvailableAt), so this is only clock skew:
      // keep counting down rather than telling the user off for a link the screen offered.
      return outcome({ cooldown: true });
    case 'limit':
      return outcome({
        notice: error(
          "You've requested too many codes today. Try again tomorrow, or contact support.",
        ),
        resendBlocked: true,
      });
    case 'email_failed':
      return outcome({ notice: error("We couldn't send the email. Try again in a moment.") });
    case 'expired':
      return outcome({ notice: error('This code has expired.'), closed: true });
  }
}

/** A verify or resend call that threw: a VPN or proxy refusing it, or the network or server. */
export function thrownNotice(err: unknown): VerificationNotice {
  return err instanceof TransitRegistrationBlockedError
    ? error(
        "Your network blocked this request. If you're on a VPN or proxy, turn it off or try another network.",
      )
    : error('Something went wrong. Check your connection and try again.');
}
