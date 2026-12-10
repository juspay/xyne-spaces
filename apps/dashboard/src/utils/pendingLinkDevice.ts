/**
 * The desktop link request a signed-out person was approving when they were sent to sign in
 * (/link-device?request=<id>, routes/ClawLinkDeviceScreen). Sign-in drops URL params, so the id
 * waits here and the sign-in flow (AuthScreen or authMachine, whichever finishes first) returns
 * the person to the page. Same pattern as pendingSdkSso.ts.
 *
 * Only the request id is kept (never the code), with a timestamp, and ignored after the
 * request's own 10-minute lifetime. Storage can be unavailable (private mode, blocked site
 * data): every read and write is guarded, and a failure reads as nothing pending.
 */

/** The browser page that approves a desktop link request (routes/ClawLinkDeviceScreen). */
export const CLAW_LINK_DEVICE_PATH = '/link-device';

const PENDING_KEY = 'pending_claw_link_device_request';

/** Matches the data plane's link request TTL. */
const PENDING_TTL_MS = 10 * 60 * 1000;

interface PendingLinkDevice {
  requestId: string;
  storedAt: number;
}

/** Remember the request before redirecting to sign in. */
export function storePendingLinkDevice(requestId: string): void {
  const value: PendingLinkDevice = { requestId, storedAt: Date.now() };
  try {
    localStorage.setItem(PENDING_KEY, JSON.stringify(value));
  } catch {
    // No storage: the person opens the link again after signing in.
  }
}

/** Forget the pending request. */
export function clearPendingLinkDevice(): void {
  try {
    localStorage.removeItem(PENDING_KEY);
  } catch {
    // No storage: nothing to clear.
  }
}

/** The pending request id, or null if there is none or it is older than 10 minutes. */
export function getPendingLinkDevice(): string | null {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(PENDING_KEY);
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<PendingLinkDevice>;
    if (
      typeof value.requestId === 'string' &&
      value.requestId &&
      typeof value.storedAt === 'number' &&
      Date.now() - value.storedAt < PENDING_TTL_MS
    ) {
      return value.requestId;
    }
  } catch {
    // Unparseable: drop it.
  }
  clearPendingLinkDevice();
  return null;
}

/** Take the pending request id and clear it, so only one caller acts on it. */
export function takePendingLinkDevice(): string | null {
  const requestId = getPendingLinkDevice();
  clearPendingLinkDevice();
  return requestId;
}

/** The page that approves `requestId`, on this origin. */
export const linkDevicePath = (requestId: string): string =>
  `${CLAW_LINK_DEVICE_PATH}?request=${encodeURIComponent(requestId)}`;
