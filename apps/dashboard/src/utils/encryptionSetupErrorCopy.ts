import {
  TransitKeyUnavailableError,
  TransitKeyVerificationError,
  TransitRegistrationBlockedError,
} from '@xyne/shared';

/** The title and text of components/EncryptionSetupError for a failed encryption setup. */
export function encryptionSetupErrorCopy(error: Error): { title: string; body: string } {
  if (error instanceof TransitKeyUnavailableError) {
    return {
      title: "We couldn't secure this device",
      body: "Your workspace is encrypted, and this device couldn't finish setting up its secure key. Try again, or restart the app. If it keeps happening, contact support.",
    };
  }
  // A 403 that was not the server asking for a code: something on the way answered for it.
  if (error instanceof TransitRegistrationBlockedError) {
    return {
      title: 'Your network blocked a secure connection',
      body: 'Something between this device and Xyne, often a VPN, proxy or firewall, refused the connection. Turn it off or try another network, then try again. If it keeps happening, contact your IT admin or support.',
    };
  }
  // A code went out for this sign-in less than a minute ago.
  if (error instanceof TransitKeyVerificationError && error.code === 'TRANSIT_KEY_CODE_COOLDOWN') {
    return {
      title: 'A verification code was just sent',
      body: 'Wait a minute, then try again.',
    };
  }
  // This device needs an emailed code and none could be sent (today's limit, or the email failed).
  if (error instanceof TransitKeyVerificationError) {
    return {
      title: "We couldn't send your verification code",
      body: 'Try again later. If it keeps happening, contact support.',
    };
  }
  return {
    title: "We couldn't connect securely",
    body: 'Check your internet connection and try again. If it keeps happening, contact support.',
  };
}
