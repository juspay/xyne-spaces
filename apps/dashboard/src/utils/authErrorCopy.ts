export const AUTH_ERROR_FALLBACK = "We couldn't sign you in. Please try again.";
export const AUTH_NETWORK_ERROR =
  "We couldn't reach Xyne Spaces. Check your connection and try again.";
export const AUTH_SERVER_ERROR = 'Something went wrong on our side. Please try again in a minute.';

const PROVIDER_LABELS: Record<string, string> = {
  GOOGLE: 'Google',
  MICROSOFT: 'Microsoft',
};

const INTERRUPTED = 'Sign-in took too long or was interrupted. Please try again.';

const AUTH_ERROR_COPY: Record<string, string> = {
  invalid_state: INTERRUPTED,
  missing_params: INTERRUPTED,
  code_reused: INTERRUPTED,
  code_already_used: INTERRUPTED,
  pkce_failed: INTERRUPTED,
  pkce_error: INTERRUPTED,
  email_domain_not_allowed:
    "Your email domain can't sign in to Xyne Spaces. Use your work email, or ask your admin to allow your domain.",
  email_not_verified:
    "Your sign-in provider hasn't verified this email address. Verify it with them, then sign in again.",
  microsoft_not_configured: "Microsoft sign-in isn't available here. Use another sign-in option.",
};

export const getAuthErrorMessage = (
  code: string | null | undefined,
  details: {
    existingProvider?: string | null | undefined;
    providerError?: string | null | undefined;
  } = {},
): string | undefined => {
  if (!code) return undefined;
  if (code === 'provider_mismatch') {
    if (details.existingProvider === 'EMAIL') {
      return 'This email signs in with a password. Use the email and password form to continue.';
    }
    const provider = details.existingProvider
      ? PROVIDER_LABELS[details.existingProvider]
      : undefined;
    return provider
      ? `This email is set up to sign in with ${provider}. Use the same ${provider} account you signed up with.`
      : 'This account uses a different sign-in method. Use the option you signed up with.';
  }
  if (code === 'oauth_error' && details.providerError === 'access_denied') {
    return "Sign-in was cancelled. Try again when you're ready.";
  }
  return AUTH_ERROR_COPY[code];
};
