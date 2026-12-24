/**
 * The sign-in a logged-out user was approving when they were sent to log in:
 * an SDK's (`/sdk-sso/authorize?user_code=…`) or the Xyne Oats app's
 * (`/sdk-sso/app?request=…`). OAuth drops URL params, so the consent page's
 * path waits here and the login flow (AuthScreen or authMachine, whichever
 * finishes first) returns the user to it. Both read and clear it through these
 * helpers, so it is used at most once.
 *
 * Stored with a timestamp and ignored after the request's own 5-minute
 * lifetime, so an abandoned attempt never hijacks a later, unrelated login.
 */

const PENDING_KEY = 'pending_sdk_sso_path';

/** Only a consent page: what is stored is where the browser goes next. */
const CONSENT_PATH = /^\/sdk-sso\/(authorize\?user_code|app\?request)=[^&#\s]+$/;

/** Matches the backend's device-request TTL. */
const PENDING_TTL_MS = 5 * 60 * 1000;

interface PendingSdkSso {
  path: string;
  storedAt: number;
}

/** Remember the request before redirecting to login. */
export function storePendingSdkSso(path: string): void {
  const value: PendingSdkSso = { path, storedAt: Date.now() };
  localStorage.setItem(PENDING_KEY, JSON.stringify(value));
}

/** The consent page to return to, or null if there is none or it is older than 5 minutes. */
export function getPendingSdkSso(): string | null {
  const raw = localStorage.getItem(PENDING_KEY);
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<PendingSdkSso>;
    if (
      typeof value.path === 'string' &&
      CONSENT_PATH.test(value.path) &&
      typeof value.storedAt === 'number' &&
      Date.now() - value.storedAt < PENDING_TTL_MS
    ) {
      return value.path;
    }
  } catch {
    // Unparseable, e.g. the bare string an older build stored
  }
  localStorage.removeItem(PENDING_KEY);
  return null;
}

/** Forget the pending request. */
export function clearPendingSdkSso(): void {
  localStorage.removeItem(PENDING_KEY);
}

/** Take the pending path and clear it, so only one caller acts on it. */
export function takePendingSdkSso(): string | null {
  const path = getPendingSdkSso();
  clearPendingSdkSso();
  return path;
}
